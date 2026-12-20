"""
EventHub Chatbot (Eve) — Stage 2 Alignment: DPO Training Script (TRL DPOTrainer)
==============================================================================
Aligns the Stage 1 SFT LoRA model (Qwen/Qwen3-8B or Qwen/Qwen3-4B) using
Direct Preference Optimization (DPO) on (prompt, chosen, rejected) pairs from
ai/datasets/dpo_train.jsonl & dpo_val.jsonl.

Purpose: Eliminates hallucination & enforces [ACTION:...] protocol.
Requires CUDA GPU (Colab T4 16GB with --max-length 512 --batch-size 1, or L4/A100 24GB+).
"""

import argparse
import inspect
import json
import sys
from pathlib import Path

import torch

BASE_DIR = Path(__file__).resolve().parent.parent
DATASETS_DIR = BASE_DIR / "datasets"
DEFAULT_SFT_ADAPTER = BASE_DIR / "checkpoints" / "eve_qwen3_sft" / "final_adapter"
DPO_CHECKPOINTS_DIR = BASE_DIR / "checkpoints" / "eve_qwen3_dpo"


def load_jsonl(path: Path) -> list:
    rows = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def main():
    parser = argparse.ArgumentParser(description="Stage 2 DPO Alignment for EventHub Eve Chatbot")
    parser.add_argument("--model-id", default="Qwen/Qwen3-8B", help="Base Qwen3 model ID")
    parser.add_argument("--sft-adapter", default=str(DEFAULT_SFT_ADAPTER), help="Path to Stage 1 SFT LoRA adapter")
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=8)
    parser.add_argument("--lr", type=float, default=5e-5)
    parser.add_argument("--beta", type=float, default=0.1)
    parser.add_argument("--max-length", type=int, default=768)
    parser.add_argument("--max-prompt-length", type=int, default=384)
    args = parser.parse_args()

    import transformers
    ver_parts = tuple(int(x) for x in transformers.__version__.split(".")[:2])
    if ver_parts < (4, 51):
        print(
            f"[ERROR] transformers>=4.51 is required for Qwen3, found {transformers.__version__}. "
            "Install via: pip install -r ai/requirements-qwen3-gpu.txt",
            file=sys.stderr,
        )
        sys.exit(2)

    if not torch.cuda.is_available():
        print(
            "[ERROR] CUDA GPU not detected (torch.cuda.is_available() == False).\n"
            "Stage 2 DPO requires an NVIDIA GPU (Colab T4 16GB or L4/A100 24GB+).\n"
            "Run on Google Colab:\n"
            "  python ai/scripts/generate_dpo_dataset.py\n"
            "  python ai/scripts/train_qwen3_dpo.py --model-id Qwen/Qwen3-8B --epochs 2",
            file=sys.stderr,
        )
        sys.exit(2)

    from datasets import Dataset
    from peft import LoraConfig, PeftModel, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    import trl
    from trl import DPOConfig, DPOTrainer

    train_path = DATASETS_DIR / "dpo_train.jsonl"
    val_path = DATASETS_DIR / "dpo_val.jsonl"
    if not train_path.exists() or not val_path.exists():
        print("[ERROR] Run generate_dpo_dataset.py first to generate dpo_train.jsonl & dpo_val.jsonl.", file=sys.stderr)
        sys.exit(1)

    tokenizer = AutoTokenizer.from_pretrained(args.model_id, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    cc_major = torch.cuda.get_device_capability()[0]
    use_bf16 = cc_major >= 8 and torch.cuda.is_bf16_supported()
    compute_dtype = torch.bfloat16 if use_bf16 else torch.float16

    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=compute_dtype,
        bnb_4bit_use_double_quant=True,
    )

    base_model = AutoModelForCausalLM.from_pretrained(
        args.model_id,
        quantization_config=bnb_config,
        torch_dtype=compute_dtype,
        device_map="auto",
        trust_remote_code=True,
    )
    base_model = prepare_model_for_kbit_training(base_model)

    sft_adapter_path = Path(args.sft_adapter)
    peft_config = None
    if sft_adapter_path.exists():
        print(f"[INFO] Loading Stage 1 SFT adapter from {sft_adapter_path} for Stage 2 DPO...")
        model = PeftModel.from_pretrained(base_model, str(sft_adapter_path), is_trainable=True)
    else:
        print(f"[WARN] Stage 1 SFT adapter not found at {sft_adapter_path}; initializing fresh LoRA for DPO.")
        model = base_model
        peft_config = LoraConfig(
            r=16,
            lora_alpha=32,
            lora_dropout=0.05,
            bias="none",
            task_type="CAUSAL_LM",
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        )

    train_ds = Dataset.from_list(load_jsonl(train_path)).select_columns(["prompt", "chosen", "rejected"])
    val_ds = Dataset.from_list(load_jsonl(val_path)).select_columns(["prompt", "chosen", "rejected"])

    DPO_CHECKPOINTS_DIR.mkdir(parents=True, exist_ok=True)
    cfg_params = inspect.signature(DPOConfig.__init__).parameters
    cfg_kwargs = {
        "output_dir": str(DPO_CHECKPOINTS_DIR),
        "num_train_epochs": args.epochs,
        "per_device_train_batch_size": args.batch_size,
        "gradient_accumulation_steps": args.grad_accum,
        "learning_rate": args.lr,
        "bf16": use_bf16,
        "fp16": False,
        "optim": "paged_adamw_8bit",
        "gradient_checkpointing": True,
        "logging_steps": 5,
        "save_strategy": "epoch",
        "save_total_limit": 2,
        "report_to": "none",
    }
    if "beta" in cfg_params:
        cfg_kwargs["beta"] = args.beta
    if "max_length" in cfg_params:
        cfg_kwargs["max_length"] = args.max_length
    if "max_prompt_length" in cfg_params:
        cfg_kwargs["max_prompt_length"] = args.max_prompt_length
    if "eval_strategy" in cfg_params:
        cfg_kwargs["eval_strategy"] = "epoch"
    elif "evaluation_strategy" in cfg_params:
        cfg_kwargs["evaluation_strategy"] = "epoch"

    dpo_args = DPOConfig(**cfg_kwargs)

    trainer_params = inspect.signature(DPOTrainer.__init__).parameters
    trainer_kwargs = {
        "model": model,
        "ref_model": None,
        "args": dpo_args,
        "train_dataset": train_ds,
        "eval_dataset": val_ds,
    }
    if "processing_class" in trainer_params:
        trainer_kwargs["processing_class"] = tokenizer
    elif "tokenizer" in trainer_params:
        trainer_kwargs["tokenizer"] = tokenizer
    if peft_config is not None and "peft_config" in trainer_params:
        trainer_kwargs["peft_config"] = peft_config

    trainer = DPOTrainer(**trainer_kwargs)
    trainer.train()
    eval_metrics = trainer.evaluate()
    print("[DPO_EVAL_METRICS]", json.dumps(eval_metrics, indent=2))
    final_dir = DPO_CHECKPOINTS_DIR / "final_adapter"
    trainer.save_model(str(final_dir))
    tokenizer.save_pretrained(str(final_dir))
    print(f"[SUCCESS] Saved Stage 2 DPO adapter to {final_dir}")


if __name__ == "__main__":
    main()
