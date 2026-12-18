"""Start the local llama-server (llama.cpp) with the same settings as llm/start-llm.ps1, and
download the model on first run if it is missing. Used by the desktop app and the Brain switch."""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from pathlib import Path

import httpx

from .settings import load_raw_config


# What the local model is doing, for /api/health and the status chip in the page.
STATE = {"state": "idle", "done": 0, "total": 0, "error": ""}
_lock = threading.Lock()
_proc: subprocess.Popen | None = None


def model_file(root: Path) -> Path:
    return root / "llm" / load_raw_config(root)["model_path"]


def download_model(root: Path) -> bool:
    """Fetch the GGUF named by model_url in llm/config.json. Resumes a partial download."""
    url = load_raw_config(root).get("model_url")
    dest = model_file(root)
    if not url:
        STATE.update(state="error", error="No model_url in llm/config.json.")
        return False
    part = dest.with_name(dest.name + ".part")
    dest.parent.mkdir(parents=True, exist_ok=True)
    have = part.stat().st_size if part.exists() else 0
    STATE.update(state="downloading", done=have, total=0, error="")
    try:
        headers = {"Accept-Encoding": "identity", **({"Range": f"bytes={have}-"} if have else {})}
        with httpx.stream("GET", url, headers=headers, follow_redirects=True, timeout=60) as r:
            r.raise_for_status()
            if r.status_code != 206:
                have = 0
            STATE.update(done=have, total=have + int(r.headers.get("content-length", 0)))
            with open(part, "ab" if have else "wb") as f:
                for chunk in r.iter_bytes(1 << 20):
                    f.write(chunk)
                    STATE["done"] += len(chunk)
        part.replace(dest)
        return True
    except Exception as e:
        STATE.update(state="error", error=f"Model download failed: {e}. Restart MISORA to resume.")
        return False


def prepare(root: Path) -> None:
    """Download the model if needed, then start llama-server. Safe to call more than once."""
    global _proc
    if not _lock.acquire(blocking=False):
        return
    try:
        if is_running(root):
            STATE.update(state="ready")
            return
        if not model_file(root).is_file() and not download_model(root):
            return
        STATE.update(state="starting")
        _proc = start(root)
        for _ in range(240):   # loading the model into VRAM takes a few seconds
            if is_running(root):
                STATE.update(state="ready")
                return
            if _proc is None or _proc.poll() is not None:
                break
            time.sleep(0.5)
        STATE.update(state="error", error="The local model could not start. See llm/logs/llama-server.log.")
    finally:
        _lock.release()


def prepare_in_background(root: Path) -> None:
    threading.Thread(target=prepare, args=(root,), daemon=True).start()


def stop() -> None:
    if _proc is not None and _proc.poll() is None:
        _proc.terminate()


def health_url(root: Path) -> str:
    cfg = load_raw_config(root)
    return f"http://{cfg.get('host', '127.0.0.1')}:{cfg.get('port', 8080)}/health"


def is_running(root: Path) -> bool:
    try:
        return httpx.get(health_url(root), timeout=1.5).status_code == 200
    except Exception:
        return False


def start(root: Path) -> subprocess.Popen | None:
    """Start llama-server in the background (no console window). Returns None if it is
    already running or not installed."""
    if is_running(root):
        return None
    cfg = load_raw_config(root)
    llm = root / "llm"
    exe, gguf = llm / cfg["server_exe"], llm / cfg["model_path"]
    if not exe.is_file() or not gguf.is_file():
        return None
    logs = llm / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    args = [
        str(exe), "-m", str(gguf), "--alias", cfg["model_alias"],
        "-ngl", str(cfg.get("n_gpu_layers", 99)), "-c", str(cfg.get("ctx", 8192)), "-fa", "on", "--jinja",
        "--cache-type-k", "q8_0", "--cache-type-v", "q8_0",
        "--host", str(cfg.get("host", "127.0.0.1")), "--port", str(cfg.get("port", 8080)),
        "--chat-template-kwargs", json.dumps({"enable_thinking": bool(cfg.get("thinking", False))}),
    ]
    env = {**os.environ, "DO_NOT_TRACK": os.environ.get("DO_NOT_TRACK", "1")}
    with open(logs / "llama-server.log", "ab") as log:
        proc = subprocess.Popen(args, cwd=str(llm), env=env, stdout=log, stderr=subprocess.STDOUT,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    (llm / "llama-server.pid").write_text(str(proc.pid))
    return proc
