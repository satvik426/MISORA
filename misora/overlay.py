"""Desktop overlay: a transparent, frameless, always-on-top window that keeps the orb on your
desktop. It talks to the running MISORA server and stays open when you close the browser.

Run: python -m misora.overlay [url]   (the Settings sheet starts it for you)
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import webview

ROOT = Path(__file__).resolve().parent.parent
WIDTH, HEIGHT = 380, 620


def main() -> None:
    url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/?overlay=1"
    x = y = None
    try:
        s = webview.screens[0]
        x, y = s.x + s.width - WIDTH - 24, s.y + s.height - HEIGHT - 56  # bottom right, above the taskbar
    except Exception:
        pass
    window = webview.create_window(
        "MISORA", url, width=WIDTH, height=HEIGHT, x=x, y=y,
        frameless=True, easy_drag=False, on_top=True, transparent=True, shadow=False,
        background_color="#000000", min_size=(220, 300),
    )

    class Api:
        """Called from the page: drag the window, close it."""
        def move_by(self, dx: float, dy: float) -> None:
            window.move(int(window.x + dx), int(window.y + dy))

        def close(self) -> None:
            window.destroy()

        def toggle_on_top(self) -> bool:
            window.on_top = not window.on_top
            return window.on_top

    window.expose(Api().move_by, Api().close, Api().toggle_on_top)
    # Keep the page's settings (view, voice, wake word) between launches.
    store = ROOT / ".cache" / "overlay"
    store.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("DO_NOT_TRACK", "1")
    webview.start(private_mode=False, storage_path=str(store))


if __name__ == "__main__":
    main()
