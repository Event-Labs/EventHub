"""
EventHub Chatbot (Eve) — Reproducible Qwen3 QLoRA SFT Training Script
=====================================================================
Trains a LoRA adapter on Qwen3 (e.g. Qwen/Qwen3-4B or Qwen/Qwen3-8B) using
the PII-scrubbed sft_train.jsonl / sft_val.jsonl splits produced by
prepare_chatbot_sft.py.

Requires a CUDA GPU (minimum 12GB VRAM for 4B QLoRA, 16GB+ for 8B QLoRA).
If no CUDA GPU is available, exits gracefully with hardware instructions.
"""

import argparse
import json
import sys
from pathlib import Path

import torch

BASE_DIR = Path(__file__).resolve().parent.parent
DATASETS_DIR = BASE_DIR / "datasets"
CHECKPOINTS_DIR = BASE_DIR / "checkpoints" / "eve_qwen3_sft"


def load_jsonl(path: Path) -> list:
    rows = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def main():
    parser = argparse.ArgumentParser(description="Train Qwen3 QLoRA SFT for EventHub Eve Chatbot")
    parser.add_argument("--model-id", default="Qwen/Qwen3-8B", help="HuggingFace Qwen3 base model ID")
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--batch-size", type=int, default=2)
    parser.add_argument("--grad-accum", type=int, default=8)
    parser.add_argument("--lr", type=float, default=2e-4)
    parser.add_argument("--max-seq-len", type=int, default=2048)
    parser.add_argument("--max-steps", type=int, default=-1, help="Optional max optimizer steps (-1 for full epochs)")
    parser.add_argument("--resume-from-checkpoint", default=None, help="Path to checkpoint dir or 'auto'")
    args = parser.parse_args()

    import transformers
    ver_parts = tuple(int(x) for x in transformers.__version__.split(".")[:2])
    if ver_parts < (4, 51):
        print(
            f"[ERROR] transformers>={4}.{51} is required for Qwen3 ('qwen3' arch), "
            f"found {transformers.__version__}. Install via: pip install -r ai/requirements-qwen3-gpu.txt",
            file=sys.stderr,
        )
        sys.exit(2)

    if not torch.cuda.is_available():
        print(
            "[ERROR] CUDA GPU not detected (torch.cuda.is_available() == False).\n"
            "Qwen3 QLoRA SFT requires an NVIDIA GPU (T4 16GB for Qwen3-4B, L4/RTX 3090 24GB for Qwen3-8B).\n"
            "Run on Google Colab / GPU server:\n"
            "  pip install -r ai/requirements-qwen3-gpu.txt\n"
            "  python ai/scripts/prepare_chatbot_sft.py\n"
            "  python ai/scripts/train_qwen3_chatbot_sft.py --model-id Qwen/Qwen3-4B --epochs 2",
            file=sys.stderr,
        )
        sys.exit(2)

    from datasets import Dataset
    from peft import LoraConfig, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, TrainingArguments
    import trl
    from trl import SFTTrainer

    train_path = DATASETS_DIR / "sft_train.jsonl"
    val_path = DATASETS_DIR / "sft_val.jsonl"
    if not train_path.exists() or not val_path.exists():
        print("[ERROR] Run prepare_chatbot_sft.py first to generate sft_train.jsonl and sft_val.jsonl.", file=sys.stderr)
        sys.exit(1)

    tokenizer = AutoTokenizer.from_pretrained(args.model_id, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    cc_major = torch.cuda.get_device_capability()[0]
    use_bf16 = cc_major >= 8 and torch.cuda.is_bf16_supported()
    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.bfloat16 if use_bf16 else torch.float16,
        bnb_4bit_use_double_quant=True,
    )

    model = AutoModelForCausalLM.from_pretrained(
        args.model_id,
        quantization_config=bnb_config,
        torch_dtype=torch.bfloat16 if use_bf16 else torch.float16,
        device_map="auto",
        trust_remote_code=True,
    )
    model = prepare_model_for_kbit_training(model)

    lora_config = LoraConfig(
        r=16,
        lora_alpha=32,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )

    def format_sample(row):
        return {"text": tokenizer.apply_chat_template(row["messages"], tokenize=False, add_generation_prompt=False)}

    train_ds = Dataset.from_list(load_jsonl(train_path)).map(format_sample)
    val_ds = Dataset.from_list(load_jsonl(val_path)).map(format_sample)

    import inspect
    CHECKPOINTS_DIR.mkdir(parents=True, exist_ok=True)
    ConfigCls = getattr(trl, "SFTConfig", TrainingArguments)
    cfg_params = inspect.signature(ConfigCls.__init__).parameters
    cfg_kwargs = {
        "output_dir": str(CHECKPOINTS_DIR),
        "num_train_epochs": args.epochs,
        "per_device_train_batch_size": args.batch_size,
        "gradient_accumulation_steps": args.grad_accum,
        "learning_rate": args.lr,
        "bf16": use_bf16,
        "fp16": False,
        "optim": "paged_adamw_8bit",
        "gradient_checkpointing": True,
        "max_steps": args.max_steps,
        "logging_steps": 10,
        "save_strategy": "steps",
        "save_steps": 50,
        "save_total_limit": 2,
        "report_to": "none",
    }
    if "eval_strategy" in cfg_params:
        cfg_kwargs["eval_strategy"] = "epoch"
    elif "evaluation_strategy" in cfg_params:
        cfg_kwargs["evaluation_strategy"] = "epoch"
    if "dataset_text_field" in cfg_params:
        cfg_kwargs["dataset_text_field"] = "text"
    if "max_length" in cfg_params:
        cfg_kwargs["max_length"] = args.max_seq_len
    elif "max_seq_length" in cfg_params:
        cfg_kwargs["max_seq_length"] = args.max_seq_len

    training_args = ConfigCls(**cfg_kwargs)

    trainer_params = inspect.signature(SFTTrainer.__init__).parameters
    trainer_kwargs = {
        "model": model,
        "train_dataset": train_ds,
        "eval_dataset": val_ds,
        "peft_config": lora_config,
        "args": training_args,
    }
    if "processing_class" in trainer_params:
        trainer_kwargs["processing_class"] = tokenizer
    elif "tokenizer" in trainer_params:
        trainer_kwargs["tokenizer"] = tokenizer
    if "dataset_text_field" in trainer_params and "dataset_text_field" not in cfg_params:
        trainer_kwargs["dataset_text_field"] = "text"
    if "max_seq_length" in trainer_params and "max_seq_length" not in cfg_params and "max_length" not in cfg_params:
        trainer_kwargs["max_seq_length"] = args.max_seq_len

    trainer = SFTTrainer(**trainer_kwargs)
    resume_arg = args.resume_from_checkpoint
    if resume_arg == "auto":
        resume_arg = True
    trainer.train(resume_from_checkpoint=resume_arg)
    eval_metrics = trainer.evaluate()
    print("[EVAL_METRICS]", json.dumps(eval_metrics, indent=2))
    trainer.save_model(str(CHECKPOINTS_DIR / "final_adapter"))
    print(f"[SUCCESS] Saved LoRA adapter to {CHECKPOINTS_DIR / 'final_adapter'}")


if __name__ == "__main__":
    main()
