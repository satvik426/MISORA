"""MISORA desktop app: starts the local model (if that is the chosen brain), runs the server
and opens MISORA in her own window. Entry point of MISORA.exe.

  MISORA.exe              the app
  MISORA.exe --overlay U  the desktop overlay window (started by the app itself)
"""
from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path

os.environ.setdefault("DO_NOT_TRACK", "1")
ROOT = Path(__file__).resolve().parent.parent


def _message(text: str) -> None:
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, text, "MISORA", 0x10)
    except Exception:
        print(text)


def _wait(url: str, seconds: float) -> bool:
    import httpx
    end = time.time() + seconds
    while time.time() < end:
        try:
            if httpx.get(url, timeout=1).status_code == 200:
                return True
        except Exception:
            pass
        time.sleep(0.25)
    return False


def _attach_log() -> None:
    """A windowed exe has no console (sys.stdout is None); uvicorn and print() need one."""
    if sys.stdout is None or sys.stderr is None:
        logs = ROOT / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        stream = open(logs / "app.log", "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stdout or stream
        sys.stderr = sys.stderr or stream


def main() -> None:
    _attach_log()
    if "--overlay" in sys.argv:
        from . import overlay
        sys.argv = [sys.argv[0], sys.argv[-1]]
        overlay.main()
        return

    from . import llm_runner
    from .settings import SettingsError, load_llm_settings

    try:
        provider = load_llm_settings(ROOT)["provider"]
    except SettingsError as e:
        _message(f"MISORA can't start: {e}")
        return

    host = "127.0.0.1"
    port = int(os.environ.get("MISORA_PORT", "8765"))
    url = f"http://{host}:{port}"
    already = _wait(url + "/api/health", 0.5)   # another MISORA is running: just open a window

    if provider == "local" and not already:
        llm_runner.prepare_in_background(ROOT)   # downloads the model on first run
    server = thread = None
    if not already:
        import uvicorn
        from .server import app
        server = uvicorn.Server(uvicorn.Config(app, host=host, port=port, log_level="warning"))
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        if not _wait(url + "/api/health", 60):
            _message("MISORA's server didn't start. Is another program using port 8765?")
            return

    import webview
    webview.create_window("MISORA", url + "/", width=1280, height=800, min_size=(720, 520),
                          background_color="#000000")
    store = ROOT / ".cache" / "app-webview"
    store.mkdir(parents=True, exist_ok=True)
    webview.start(private_mode=False, storage_path=str(store))

    # The window is closed. If the desktop overlay is open, keep serving it until it closes.
    if server:
        from . import server as srv
        proc = getattr(srv, "_overlay_proc", None)
        if proc is not None and proc.poll() is None:
            proc.wait()
        server.should_exit = True
        thread.join(timeout=5)
    llm_runner.stop()


def run() -> None:
    """main() with a crash log (logs/app-error.log) and a message box instead of a silent exit."""
    try:
        main()
    except BaseException as e:
        if isinstance(e, KeyboardInterrupt) or (isinstance(e, SystemExit) and not e.code):
            raise
        import traceback
        log = ROOT / "logs" / "app-error.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(traceback.format_exc(), encoding="utf-8")
        _message(f"MISORA stopped because of an error. Details: {log}")
        raise


if __name__ == "__main__":
    run()
