"""Live system stats for the HUD gauges: CPU, RAM and (if present) the NVIDIA GPU. Local only."""
from __future__ import annotations

import shutil
import subprocess
import time

try:
    import psutil
except ImportError:  # optional dependency
    psutil = None

_cache: dict = {"at": 0.0, "data": None}
_NVSMI = shutil.which("nvidia-smi")


def _gpu() -> dict | None:
    if not _NVSMI:
        return None
    try:
        out = subprocess.run(
            [_NVSMI, "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=2,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).stdout.strip().splitlines()
        name, util, used, total, temp = [x.strip() for x in out[0].split(",")]
        return {"name": name, "util": float(util), "vram_used_mb": float(used),
                "vram_total_mb": float(total), "temp_c": float(temp)}
    except Exception:
        return None


def stats() -> dict:
    """Cached for one second so several open pages do not hammer nvidia-smi."""
    now = time.monotonic()
    if _cache["data"] is not None and now - _cache["at"] < 1.0:
        return _cache["data"]
    data: dict = {"cpu": None, "ram_used_gb": None, "ram_total_gb": None, "gpu": _gpu()}
    if psutil is not None:
        vm = psutil.virtual_memory()
        data.update(cpu=psutil.cpu_percent(interval=None),
                    ram_used_gb=round((vm.total - vm.available) / 2**30, 1),
                    ram_total_gb=round(vm.total / 2**30, 1))
    _cache.update(at=now, data=data)
    return data
