"""
EventHub Chatbot (Eve) — Reproducible SFT Dataset Preparation Pipeline
======================================================================
1. Reads curated samples (ai/datasets/dataset.jsonl) and raw collected logs
   (ai/datasets/collected_chat_logs.jsonl).
2. Scrubs PII (emails, Vietnamese phone numbers) and strips bloated dynamic
   system prompts containing user profile details.
3. Filters low-quality/fallback/Chinese-leaked turns.
4. Deduplicates via SHA-256 on normalized conversation content.
5. Splits deterministically into train (80%), val (10%), test (10%) without leakage.
6. Writes statistics to ai/datasets/sft_stats.json.
"""

import hashlib
import json
import os
import random
import re
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATASETS_DIR = BASE_DIR / "datasets"
CURATED_PATH = DATASETS_DIR / "dataset.jsonl"
COLLECTED_PATH = DATASETS_DIR / "collected_chat_logs.jsonl"

CANONICAL_SYSTEM = (
    "Bạn là Eve – Trợ lý AI chuyên trách của nền tảng bán vé sự kiện EventHub. "
    "Hãy trả lời lịch sự, chính xác, dựa trên ngữ cảnh tri thức được cung cấp và kết quả công cụ hệ thống; "
    "tuyệt đối không bịa đặt sự kiện hoặc chính sách, và bảo vệ quyền riêng tư người dùng."
)

EMAIL_RE = re.compile(r"([a-zA-Z0-9_.-])[a-zA-Z0-9_.-]*@([a-zA-Z0-9_.-]+\.[a-zA-Z]{2,})")
PHONE_RE = re.compile(r"\b(0[35789])\d{4}(\d{4})\b")
CHINESE_RE = re.compile(r"[\u4e00-\u9fff]")

LOW_QUALITY_MARKERS = (
    "gián đoạn kết nối",
    "gián đoạn kỹ thuật",
    "hắt xì hơi",
    "sẵn sàng đồng hành cùng bạn để khám phá",
)


def mask_pii(text: str) -> str:
    if not text:
        return ""
    s = EMAIL_RE.sub(r"\1***@\2", text)
    s = PHONE_RE.sub(r"\1****\2", s)
    return s


def normalize_messages(raw_messages: list) -> list | None:
    if not isinstance(raw_messages, list) or len(raw_messages) < 2:
        return None

    cleaned = [{"role": "system", "content": CANONICAL_SYSTEM}]
    has_user = False
    has_assistant = False

    for msg in raw_messages:
        if not isinstance(msg, dict):
            continue
        role = msg.get("role")
        if role == "system":
            continue
        content = mask_pii(str(msg.get("content") or "")).strip()
        if not content and not msg.get("tool_calls"):
            continue
        if CHINESE_RE.search(content):
            return None
        if role == "assistant" and any(marker in content.lower() for marker in LOW_QUALITY_MARKERS):
            return None

        entry = {"role": role, "content": content}
        if role == "tool" and msg.get("name"):
            entry["name"] = msg["name"]
        if role == "assistant" and msg.get("tool_calls"):
            entry["tool_calls"] = msg["tool_calls"]

        cleaned.append(entry)
        if role == "user":
            has_user = True
        elif role == "assistant":
            has_assistant = True

    if not (has_user and has_assistant):
        return None
    if cleaned[-1]["role"] != "assistant":
        return None
    if len(cleaned[-1]["content"]) < 15:
        return None

    return cleaned


def conversation_hash(messages: list) -> str:
    # Hash user + final assistant content to prevent near-duplicate leakage across splits
    key_parts = [
        f"{m['role']}:{m.get('content', '')}"
        for m in messages
        if m["role"] in ("user", "assistant")
    ]
    raw = "\n".join(key_parts).lower().strip()
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def load_jsonl(path: Path, source_name: str) -> list:
    records = []
    if not path.exists():
        return records
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                records.append((source_name, obj))
            except json.JSONDecodeError:
                continue
    return records


def main():
    raw_records = load_jsonl(CURATED_PATH, "curated") + load_jsonl(COLLECTED_PATH, "collected_logs")

    seen_hashes = set()
    clean_samples = []
    stats = {
        "raw_total": len(raw_records),
        "dropped_quality_or_format": 0,
        "dropped_duplicates": 0,
        "by_source": {"curated": 0, "collected_logs": 0},
    }

    for source_name, obj in raw_records:
        norm = normalize_messages(obj.get("messages", []))
        if not norm:
            stats["dropped_quality_or_format"] += 1
            continue
        h = conversation_hash(norm)
        if h in seen_hashes:
            stats["dropped_duplicates"] += 1
            continue
        seen_hashes.add(h)
        clean_samples.append({
            "source": source_name,
            "hash": h[:16],
            "messages": norm,
        })
        stats["by_source"][source_name] += 1

    # Deterministic shuffle & 80/10/10 split
    rng = random.Random(42)
    rng.shuffle(clean_samples)

    n = len(clean_samples)
    n_train = int(n * 0.8)
    n_val = int(n * 0.1)

    splits = {
        "sft_train.jsonl": clean_samples[:n_train],
        "sft_val.jsonl": clean_samples[n_train:n_train + n_val],
        "sft_test.jsonl": clean_samples[n_train + n_val:],
    }

    DATASETS_DIR.mkdir(parents=True, exist_ok=True)
    for filename, rows in splits.items():
        out_path = DATASETS_DIR / filename
        with out_path.open("w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps({"messages": row["messages"], "source": row["source"]}, ensure_ascii=False) + "\n")

    stats["clean_total"] = n
    stats["splits"] = {k: len(v) for k, v in splits.items()}
    stats["pii_masked"] = True
    stats["version"] = "2.0.0"

    stats_path = DATASETS_DIR / "sft_stats.json"
    stats_path.write_text(json.dumps(stats, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(stats, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
