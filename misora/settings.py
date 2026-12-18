"""MISORA settings: shared defaults in git, personal settings and secrets outside it.

Load order (later wins):
  1. llm/config.json         committed defaults, no secrets
  2. llm/config.local.json   your own overrides (git-ignored)
  3. environment variables   MISORA_PROVIDER, and the API key variable
  4. .env in the repo root   KEY=VALUE lines (git-ignored), used only for unset variables

API keys are never read from a committed file: only from the environment or .env.
"""
from __future__ import annotations

import json
import os
from pathlib import Path


class SettingsError(RuntimeError):
    pass


def _merge(base: dict, extra: dict) -> dict:
    out = dict(base)
    for key, value in extra.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def load_dotenv(path: Path) -> None:
    """Minimal .env reader: KEY=VALUE per line, # comments, optional quotes. Never overrides real env vars."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key, value)


def load_raw_config(root: Path) -> dict:
    cfg = json.loads((root / "llm" / "config.json").read_text(encoding="utf-8-sig"))
    local = root / "llm" / "config.local.json"
    if local.exists():
        # utf-8-sig tolerates the BOM that Notepad and Windows PowerShell often add.
        cfg = _merge(cfg, json.loads(local.read_text(encoding="utf-8-sig")))
    return cfg


def cloud_ready(root: Path) -> bool:
    """True when a cloud provider is configured and its key is available."""
    load_dotenv(root / ".env")
    cloud = load_raw_config(root).get("cloud") or {}
    key_env = cloud.get("api_key_env") or "MISORA_API_KEY"
    return bool(cloud.get("base_url") and cloud.get("model") and os.environ.get(key_env, "").strip())


def load_llm_settings(root: Path, provider: str | None = None) -> dict:
    load_dotenv(root / ".env")
    cfg = load_raw_config(root)
    provider = (provider or os.environ.get("MISORA_PROVIDER") or cfg.get("provider") or "local").strip().lower()

    if provider == "local":
        return {
            "provider": "local",
            "base_url": cfg["base_url"],
            "model": cfg["model_alias"],
            "context": int(cfg["ctx"]),
            "max_reply_tokens": int(cfg.get("max_reply_tokens", 1024)),
            "api_key": "local",  # llama-server needs no key; the SDK wants a non-empty one
            # llama-server applies this to the model's chat template on every request.
            "extra_body": {"chat_template_kwargs": {"enable_thinking": bool(cfg.get("thinking", False))}},
        }

    if provider == "cloud":
        cloud = cfg.get("cloud") or {}
        key_env = cloud.get("api_key_env") or "MISORA_API_KEY"
        api_key = os.environ.get(key_env, "").strip()
        missing = [name for name, val in (("cloud.base_url", cloud.get("base_url")), ("cloud.model", cloud.get("model"))) if not val]
        if missing:
            raise SettingsError(f"provider is 'cloud' but {', '.join(missing)} is empty. Set it in llm/config.local.json.")
        if not api_key:
            raise SettingsError(f"provider is 'cloud' but no API key found. Set {key_env} in your environment or in .env.")
        return {
            "provider": "cloud",
            "base_url": cloud["base_url"],
            "model": cloud["model"],
            "context": int(cloud.get("context", 8192)),
            "max_reply_tokens": int(cloud.get("max_reply_tokens", cfg.get("max_reply_tokens", 1024))),
            "api_key": api_key,
            "extra_body": dict(cloud.get("extra_body") or {}),
        }

    raise SettingsError(f"Unknown provider '{provider}'. Use 'local' or 'cloud'.")


def load_persona(root: Path) -> str:
    """persona.local.md (git-ignored, your own) wins over the shared persona.md."""
    for name in ("persona.local.md", "persona.md"):
        path = root / name
        if path.exists():
            return path.read_text(encoding="utf-8").strip()
    return "You are MISORA, a helpful assistant."


def save_local_config(root: Path, changes: dict) -> dict:
    """Merge changes into llm/config.local.json (git-ignored) and return the new local file."""
    path = root / "llm" / "config.local.json"
    current = json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else {}
    merged = _merge(current, changes)
    path.write_text(json.dumps(merged, indent=2) + "\n", encoding="utf-8")
    return merged


def save_persona(root: Path, text: str) -> None:
    """Your persona goes to persona.local.md (git-ignored); an empty text restores persona.md."""
    path = root / "persona.local.md"
    text = text.strip()
    if text:
        path.write_text(text + "\n", encoding="utf-8")
    elif path.exists():
        path.unlink()
