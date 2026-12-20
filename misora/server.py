"""MISORA local web server (FastAPI). Run with: python -m misora"""
from __future__ import annotations

import os

os.environ.setdefault("DO_NOT_TRACK", "1")

import json
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import llm_runner
from .agent import Agent
from .chat import Chat
from .memory import Memory
from .settings import (SettingsError, cloud_ready, load_llm_settings, load_persona, load_raw_config,
                       save_local_config, save_persona)
from .system import stats as system_stats
from .voice import ALL_VOICES, Voice

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"

# Provider (local llama-server or a cloud API) comes from llm/config.json plus your
# git-ignored llm/config.local.json and .env; see misora/settings.py.
LLM_CFG = load_llm_settings(ROOT)
# Loopback only: the API can type, click and see your screen, so it never listens on the network.
HOST = "127.0.0.1"
PORT = int(os.environ.get("MISORA_PORT", "8765"))
DB_PATH = ROOT / "data" / "misora.db"


def load_system_prompt() -> str:
    return load_persona(ROOT)


memory = Memory(DB_PATH)
VOICE_CFG = load_raw_config(ROOT).get("voice", {})
voice = Voice(ROOT, VOICE_CFG)
chat = Chat(LLM_CFG, memory, load_system_prompt())
agent = Agent(ROOT, memory)


@asynccontextmanager
async def lifespan(app: FastAPI):
    yield
    await chat.aclose()


app = FastAPI(title="MISORA", lifespan=lifespan)


# A fresh secret each run. Only the page this server hands out knows it, so another
# website open in your browser cannot drive the API (chat, agent, screen) from outside.
API_TOKEN = secrets.token_urlsafe(32)
ALLOWED_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}", f"[::1]:{PORT}"}


def _forbidden(reason: str) -> JSONResponse:
    return JSONResponse({"error": reason}, status_code=403)


@app.middleware("http")
async def guard(request: Request, call_next):
    # Host check stops DNS-rebinding pages from reaching the server under another name.
    if request.headers.get("host", "") not in ALLOWED_HOSTS:
        return _forbidden("Unknown host.")
    path = request.url.path
    if path.startswith("/api/"):
        origin = request.headers.get("origin")
        if origin and origin.split("://", 1)[-1] not in ALLOWED_HOSTS:
            return _forbidden("Cross-site request blocked.")
        if request.headers.get("sec-fetch-site") == "cross-site":
            return _forbidden("Cross-site request blocked.")
        # /api/health stays open so the app can tell when its server is up (it shares no data).
        if path != "/api/health" and not secrets.compare_digest(
                request.headers.get("x-misora-token", ""), API_TOKEN):
            return _forbidden("Missing or wrong session token. Reload the page.")
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    if path == "/" or path.startswith("/web/"):
        # Recheck UI files on every load (a cheap 304 locally) instead of using a stale copy.
        response.headers["Cache-Control"] = "no-cache"
    return response
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")
app.mount("/web", StaticFiles(directory=WEB), name="web")


MAX_MESSAGE = 8000


class ChatIn(BaseModel):
    message: str = Field(max_length=MAX_MESSAGE)


@app.get("/")
async def index():
    html = (WEB / "index.html").read_text(encoding="utf-8")
    html = html.replace("__MISORA_TOKEN__", API_TOKEN, 1)
    return HTMLResponse(html, headers={"Cache-Control": "no-store"})


@app.get("/api/health")
async def health():
    return {"ok": True, "provider": LLM_CFG["provider"], "local": llm_runner.STATE}


@app.get("/api/system")
async def system_endpoint():
    return await run_in_threadpool(system_stats)


@app.get("/api/voice")
async def voice_info():
    return {
        "tts": voice.tts_available(),
        "speak_replies": bool(VOICE_CFG.get("speak_replies", True)),
        "voice": VOICE_CFG.get("tts_voice", "bf_emma"),
        "voices": [{"id": k, "name": v,
                    "kind": "female" if k.startswith("bf") else "male"}
                   for k, v in ALL_VOICES.items()],
    }


class TtsIn(BaseModel):
    text: str = Field(max_length=4000)
    voice: str | None = None
    speed: float | None = None


@app.post("/api/tts")
async def tts(body: TtsIn):
    if not voice.tts_available():
        return JSONResponse({"error": "Voice model not installed (voice/models)."}, status_code=503)
    wav = await run_in_threadpool(voice.speak, body.text[:1200], body.voice, body.speed)
    return Response(content=wav, media_type="audio/wav")


@app.post("/api/stt")
async def stt(request: Request):
    audio = await request.body()
    if len(audio) > 20 * 1024 * 1024:
        return JSONResponse({"error": "Recording too long."}, status_code=413)
    try:
        text = await run_in_threadpool(voice.transcribe, audio)
    except Exception as e:
        return JSONResponse({"error": f"Could not read the recording: {e}"}, status_code=400)
    return {"text": text}


@app.get("/api/history")
async def history(limit: int = 50):
    return memory.recent(limit)


@app.post("/api/chat")
async def chat_endpoint(body: ChatIn):
    text = body.message.strip()

    async def gen():
        if not text:
            return
        busy = _local_busy()
        if busy:
            yield busy
            return
        try:
            async for piece in chat.stream(text):
                yield piece
        except Exception as e:  # surface LLM errors in the chat instead of a dead stream
            yield f"\n[error: {type(e).__name__}: {e}]"

    return StreamingResponse(gen(), media_type="text/plain; charset=utf-8")


def _local_busy() -> str:
    """A friendly reply while the local model is still downloading or starting."""
    if LLM_CFG["provider"] != "local":
        return ""
    st = llm_runner.STATE
    if st["state"] == "downloading":
        pct = f" ({st['done'] * 100 // st['total']}%)" if st["total"] else ""
        return f"I'm still downloading my local model{pct}. It only happens once; try again in a few minutes."
    if st["state"] == "starting":
        return "My local model is starting up. Give it a few seconds."
    if st["state"] == "error":
        return st["error"]
    return ""


# ---------- settings panel ----------
class SettingsIn(BaseModel):
    persona: str | None = None
    max_reply_tokens: int | None = None
    provider: str | None = None


def _local_llm_up() -> bool:
    return llm_runner.is_running(ROOT)


def _start_local_llm() -> None:
    """Start llama-server in the background (downloading the model first if needed)."""
    llm_runner.prepare_in_background(ROOT)


def _settings_view() -> dict:
    local_persona = (ROOT / "persona.local.md").exists()
    return {
        "provider": LLM_CFG["provider"],
        "model": LLM_CFG["model"],
        "context": LLM_CFG["context"],
        "persona": chat.system_prompt,
        "persona_is_custom": local_persona,
        "max_reply_tokens": int(chat.cfg.get("max_reply_tokens", 1024)),
        "memory_count": memory.count(),
        "providers": {"local": True, "cloud": cloud_ready(ROOT)},
        "cloud_model": (load_raw_config(ROOT).get("cloud") or {}).get("model", ""),
        "local_running": _local_llm_up() if LLM_CFG["provider"] == "local" else None,
    }


@app.get("/api/settings")
async def get_settings():
    return await run_in_threadpool(_settings_view)


@app.post("/api/settings")
async def update_settings(body: SettingsIn):
    if body.provider and body.provider != LLM_CFG["provider"]:
        try:
            cfg = load_llm_settings(ROOT, body.provider)
        except SettingsError as e:
            return JSONResponse({"error": str(e)}, status_code=400)
        if cfg["provider"] == "local" and not await run_in_threadpool(_local_llm_up):
            await run_in_threadpool(_start_local_llm)
        await chat.reconfigure(cfg)
        LLM_CFG.clear(); LLM_CFG.update(cfg)
        save_local_config(ROOT, {"provider": cfg["provider"]})
    if body.persona is not None:
        if len(body.persona) > 8000:
            return JSONResponse({"error": "Persona is too long (8000 characters max)."}, status_code=400)
        save_persona(ROOT, body.persona)
        chat.system_prompt = load_system_prompt()
    if body.max_reply_tokens is not None:
        n = max(64, min(4096, int(body.max_reply_tokens)))
        key = "cloud" if LLM_CFG["provider"] == "cloud" else None
        save_local_config(ROOT, {key: {"max_reply_tokens": n}} if key else {"max_reply_tokens": n})
        chat.cfg["max_reply_tokens"] = n
    return await run_in_threadpool(_settings_view)


@app.delete("/api/memory")
async def clear_memory():
    return {"removed": memory.clear()}


# ---------- proactive chat ----------
class ProactiveIn(BaseModel):
    idle_minutes: int = 10


@app.post("/api/proactive")
async def proactive(body: ProactiveIn):
    minutes = max(1, min(240, int(body.idle_minutes)))

    async def gen():
        try:
            async for piece in chat.proactive(minutes):
                yield piece
        except Exception as e:
            yield f"\n[error: {type(e).__name__}: {e}]"

    return StreamingResponse(gen(), media_type="text/plain; charset=utf-8")


# ---------- memory browser ----------
@app.get("/api/memory")
async def memory_list(q: str = "", limit: int = 50, before_id: int | None = None):
    return memory.search(q.strip()[:200], max(1, min(200, limit)), before_id)


@app.delete("/api/memory/{message_id}")
async def memory_delete(message_id: int):
    if not memory.delete(message_id):
        return JSONResponse({"error": "Message not found."}, status_code=404)
    return {"deleted": message_id}


# ---------- agent: acts on this PC (see misora/agent.py) ----------
class AgentIn(BaseModel):
    message: str = Field(max_length=MAX_MESSAGE)
    share_screen: bool = False
    tools: bool = True


@app.post("/api/agent")
async def agent_endpoint(body: AgentIn):
    text = body.message.strip()

    async def gen():
        if not text:
            return
        async for ev in agent.run(LLM_CFG, chat.system_prompt, text, body.share_screen, body.tools):
            yield json.dumps(ev) + "\n"

    return StreamingResponse(gen(), media_type="application/x-ndjson")


class ApproveIn(BaseModel):
    id: str
    ok: bool


@app.post("/api/agent/approve")
async def agent_approve(body: ApproveIn):
    return {"ok": agent.approve(body.id, body.ok)}


@app.post("/api/agent/stop")
async def agent_stop():
    agent.stop()
    return {"ok": True}


@app.get("/api/screen")
async def screen_preview():
    """A small preview of the shared screen, for the composer thumbnail."""
    url, w, h = await run_in_threadpool(agent.screenshot)
    return {"url": url, "width": w, "height": h}


# ---------- desktop overlay (pywebview window that stays on the desktop) ----------
_overlay_proc = None


@app.post("/api/overlay")
async def open_overlay():
    import subprocess
    import sys
    global _overlay_proc
    if _overlay_proc and _overlay_proc.poll() is None:
        return {"ok": True, "running": True}
    url = f"http://{HOST}:{PORT}/?overlay=1"
    # In MISORA.exe the same executable opens the overlay; from source, run the module.
    cmd = [sys.executable, "--overlay", url] if getattr(sys, "frozen", False) else [sys.executable, "-m", "misora.overlay", url]
    _overlay_proc = subprocess.Popen(cmd, cwd=str(ROOT), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return {"ok": True, "running": False}


@app.delete("/api/overlay")
async def close_overlay():
    global _overlay_proc
    if _overlay_proc and _overlay_proc.poll() is None:
        _overlay_proc.terminate()
    _overlay_proc = None
    return {"ok": True}
