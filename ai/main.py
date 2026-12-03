"""
EventHub AI Service (FastAPI) — Seat Map YOLO11 Detection & Reconstruction.
Located at EventHub/ai/main.py.
Loads ai/models/seatmap_yolo_best.pt and serves /api/seatmap/predict on port 8001.
"""

from collections import deque
import ctypes
from ctypes import wintypes
import hmac
import json
import os
from pathlib import Path
import platform
import socket
import subprocess
import sys
import time
from typing import Any, Dict, List, Optional
import urllib.request
import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from ultralytics import YOLO

from src.seatmap.reconstructor import reconstruct_seatmap_from_yolo

BASE_DIR = Path(__file__).resolve().parent
MODELS_DIR = BASE_DIR / "models"
AI_PROFILE = os.environ.get("AI_PROFILE", "development").strip().lower()


def _resolve_default_model_path() -> Path:
    explicit = os.environ.get("SEATMAP_MODEL_PATH", "").strip()
    if explicit:
        return Path(explicit)
    if AI_PROFILE == "production":
        candidates = [
            MODELS_DIR / "seatmap_yolo11s.pt",
            MODELS_DIR / "seatmap_yolo11n.pt",
            MODELS_DIR / "seatmap_yolo_best.pt",
        ]
    else:
        candidates = [
            MODELS_DIR / "seatmap_yolo11s.pt",
            MODELS_DIR / "seatmap_yolo11n.pt",
            MODELS_DIR / "seatmap_yolo_best.pt",
        ]
    for p in candidates:
        if p.exists():
            return p
    return MODELS_DIR / "seatmap_yolo_best.pt"


MODEL_PATH = _resolve_default_model_path()
DEFAULT_IMGSZ = int(os.environ.get("SEATMAP_IMGSZ", "1024"))

app = FastAPI(
    title="EventHub Unified AI Service",
    description="YOLO11 Seat Map Object Detection & Reconstruction API for EventHub",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

PROCESS_START_TIME = time.time()
LATENCY_SAMPLES: deque[float] = deque(maxlen=50)
_prev_cpu_sample: Optional[tuple[int, int, float]] = None
_last_cpu_percent: Optional[float] = None


@app.middleware("http")
async def track_app_latency(request: Request, call_next):
    if request.url.path.rstrip("/") == "/internal/metrics":
        return await call_next(request)
    t0 = time.perf_counter()
    response = await call_next(request)
    LATENCY_SAMPLES.append((time.perf_counter() - t0) * 1000.0)
    return response


def _get_ram_usage_percent() -> float:
    if sys.platform.startswith("linux"):
        try:
            meminfo = Path("/proc/meminfo").read_text(encoding="utf-8")
            total_kb = avail_kb = 0
            for line in meminfo.splitlines():
                if line.startswith("MemTotal:"):
                    total_kb = int(line.split()[1])
                elif line.startswith("MemAvailable:"):
                    avail_kb = int(line.split()[1])
            if total_kb > 0:
                return round(((total_kb - avail_kb) / total_kb) * 100.0, 1)
        except Exception:
            pass
    elif sys.platform == "win32":
        try:
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return float(stat.dwMemoryLoad)
        except Exception:
            pass
    return 0.0


def _read_linux_cpu_totals() -> Optional[tuple[int, int]]:
    try:
        first_line = Path("/proc/stat").read_text(encoding="utf-8").splitlines()[0]
        parts = [int(x) for x in first_line.split()[1:]]
        idle = parts[3] + (parts[4] if len(parts) > 4 else 0)
        return (sum(parts), idle)
    except Exception:
        return None


def _read_windows_cpu_totals() -> Optional[tuple[int, int]]:
    try:
        idle_ft = wintypes.FILETIME()
        kernel_ft = wintypes.FILETIME()
        user_ft = wintypes.FILETIME()
        if not ctypes.windll.kernel32.GetSystemTimes(
            ctypes.byref(idle_ft), ctypes.byref(kernel_ft), ctypes.byref(user_ft)
        ):
            return None

        def _ft_to_int(ft: wintypes.FILETIME) -> int:
            return (ft.dwHighDateTime << 32) | ft.dwLowDateTime

        idle = _ft_to_int(idle_ft)
        # Note: GetSystemTimes kernelTime already includes idleTime
        total = _ft_to_int(kernel_ft) + _ft_to_int(user_ft)
        return (total, idle)
    except Exception:
        return None


def _read_cpu_totals() -> Optional[tuple[int, int]]:
    if sys.platform.startswith("linux"):
        return _read_linux_cpu_totals()
    if sys.platform == "win32":
        return _read_windows_cpu_totals()
    return None


def _get_cpu_metrics() -> tuple[float, float, int]:
    global _prev_cpu_sample, _last_cpu_percent
    cores = os.cpu_count() or 1
    cpu_percent = 0.0
    now = time.time()

    curr = _read_cpu_totals()
    if curr is not None:
        if (
            _prev_cpu_sample is not None
            and _last_cpu_percent is not None
            and (now - _prev_cpu_sample[2]) < 0.5
        ):
            cpu_percent = _last_cpu_percent
        elif _prev_cpu_sample is not None and (now - _prev_cpu_sample[2]) <= 15.0:
            total_delta = curr[0] - _prev_cpu_sample[0]
            idle_delta = curr[1] - _prev_cpu_sample[1]
            if total_delta > 0:
                cpu_percent = round(
                    max(0.0, min(100.0, ((total_delta - idle_delta) / total_delta) * 100.0)), 1
                )
            _prev_cpu_sample = (curr[0], curr[1], now)
            _last_cpu_percent = cpu_percent
        else:
            start_snap = curr
            time.sleep(0.15)
            end_snap = _read_cpu_totals() or start_snap
            total_delta = end_snap[0] - start_snap[0]
            idle_delta = end_snap[1] - start_snap[1]
            if total_delta > 0:
                cpu_percent = round(
                    max(0.0, min(100.0, ((total_delta - idle_delta) / total_delta) * 100.0)), 1
                )
            _prev_cpu_sample = (end_snap[0], end_snap[1], time.time())
            _last_cpu_percent = cpu_percent

    if sys.platform != "win32" and hasattr(os, "getloadavg"):
        load_1m = round(os.getloadavg()[0], 2)
    else:
        load_1m = round((cpu_percent / 100.0) * cores, 2)
    return cpu_percent, load_1m, cores


def _get_gpu_metrics() -> Optional[Dict[str, Any]]:
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
                "--format=csv,noheader,nounits",
            ],
            stderr=subprocess.DEVNULL,
            timeout=1.0,
            text=True,
        ).strip()
        if not out:
            return None
        first = out.splitlines()[0]
        parts = [p.strip() for p in first.split(",")]
        if len(parts) < 4:
            return None
        name = parts[0]
        util = float(parts[1])
        mem_used = float(parts[2])
        mem_total = float(parts[3])
        temp = float(parts[4]) if len(parts) > 4 and parts[4] not in ("", "N/A", "[N/A]") else None
        mem_pct = round((mem_used / mem_total) * 100.0, 1) if mem_total > 0 else 0.0
        return {
            "name": name,
            "utilizationPercent": round(util, 1),
            "memoryUsedMb": round(mem_used),
            "memoryTotalMb": round(mem_total),
            "memoryUsagePercent": mem_pct,
            "temperatureC": round(temp) if temp is not None else None,
        }
    except Exception:
        return None


def _get_local_ollama_summary() -> Dict[str, Any]:
    base_url = os.environ.get("OLLAMA_LOCAL_URL", "http://127.0.0.1:11434").rstrip("/")
    models_count: Optional[int] = None
    loaded_models: List[Dict[str, Any]] = []
    try:
        with urllib.request.urlopen(f"{base_url}/api/tags", timeout=0.4) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if isinstance(data.get("models"), list):
                models_count = len(data["models"])
    except Exception:
        pass
    try:
        with urllib.request.urlopen(f"{base_url}/api/ps", timeout=0.4) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if isinstance(data.get("models"), list):
                loaded_models = [
                    {
                        "name": m.get("name"),
                        "sizeVramMb": round(float(m.get("size_vram", 0)) / (1024 * 1024)),
                    }
                    for m in data["models"]
                    if m.get("name")
                ]
    except Exception:
        pass
    return {"modelsCount": models_count, "loadedModels": loaded_models}


def _read_env_file_key(key_name: str) -> str:
    for env_path in (BASE_DIR / ".env", BASE_DIR.parent / "backend" / ".env"):
        try:
            if not env_path.exists():
                continue
            for raw_line in env_path.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                if k.strip() == key_name:
                    return v.strip().strip('"').strip("'")
        except Exception:
            continue
    return ""


def _resolve_internal_metrics_key() -> str:
    return (
        os.environ.get("INTERNAL_METRICS_KEY")
        or _read_env_file_key("INTERNAL_METRICS_KEY")
        or os.environ.get("AI_INTERNAL_KEY")
        or _read_env_file_key("AI_INTERNAL_KEY")
        or ""
    ).strip()


@app.get("/internal/metrics")
def internal_metrics(request: Request):
    provided_key = (request.headers.get("x-internal-key") or "").strip()
    expected_key = _resolve_internal_metrics_key()
    if not provided_key or not expected_key or not hmac.compare_digest(provided_key, expected_key):
        return JSONResponse(status_code=403, content={"success": False, "message": "Forbidden"})

    cpu_pct, load_1m, cores = _get_cpu_metrics()
    avg_latency = round(sum(LATENCY_SAMPLES) / len(LATENCY_SAMPLES), 2) if LATENCY_SAMPLES else 0.0
    ollama_info = _get_local_ollama_summary()

    return JSONResponse(
        status_code=200,
        headers={"Cache-Control": "no-store"},
        content={
            "uptimeSec": int(time.time() - PROCESS_START_TIME),
            "ramUsagePercent": _get_ram_usage_percent(),
            "cpuLoad1m": load_1m,
            "cpuUsagePercent": cpu_pct,
            "cpuCores": cores,
            "platform": sys.platform,
            "hostname": socket.gethostname() or platform.node(),
            "avgAppLatencyMs": avg_latency,
            "gpu": _get_gpu_metrics(),
            "modelsCount": ollama_info["modelsCount"],
            "loadedModels": ollama_info["loadedModels"],
        },
    )

model: YOLO | None = None


def get_model() -> YOLO:
    global model
    if model is None:
        if not MODEL_PATH.exists():
            raise RuntimeError(f"Model file not found at {MODEL_PATH}")
        model = YOLO(str(MODEL_PATH))
    return model


@app.on_event("startup")
def on_startup() -> None:
    if MODEL_PATH.exists():
        get_model()


@app.get("/health")
def health_check() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "eventhub-seatmap-ai",
        "profile": AI_PROFILE,
        "imgsz": DEFAULT_IMGSZ,
        "model_loaded": model is not None,
        "model_path": str(MODEL_PATH),
    }


@app.post("/api/seatmap/predict")
async def predict_seatmap(
    file: UploadFile = File(...),
    conf: float = 0.18,
    iou: float = 0.38,
) -> Dict[str, Any]:
    """
    Accept a seat map image (PNG/JPG/WEBP), run YOLO11 detection,
    and reconstruct the full EventHub SeatMapEditor structure.
    """
    t0 = time.perf_counter()
    contents = await file.read()
    if not contents:
        raise HTTPException(status_code=400, detail="File ảnh rỗng hoặc không hợp lệ.")

    nparr = np.frombuffer(contents, np.uint8)
    image_bgr = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if image_bgr is None:
        raise HTTPException(status_code=400, detail="Không thể giải mã định dạng file ảnh.")

    yolo_model = get_model()
    reconstructed = reconstruct_seatmap_from_yolo(
        image_bgr,
        yolo_model,
        imgsz=DEFAULT_IMGSZ,
        conf=conf,
        iou=iou,
    )
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    reconstructed["detectionSummary"]["inferenceTimeMs"] = elapsed_ms

    if reconstructed.get("isValidSeatMap") is False:
        raise HTTPException(
            status_code=422,
            detail=reconstructed.get("invalidReason")
            or "Hình ảnh tải lên không phải là sơ đồ ghế hoặc sơ đồ sân khấu hợp lệ.",
        )

    return {
        "success": True,
        "message": "Đã phân tích và tái tạo sơ đồ ghế bằng AI thành công.",
        "data": reconstructed,
    }


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8001"))
    uvicorn.run(app, host="0.0.0.0", port=port)

