"""Chat loop: persona + remembered history + your message, streamed from the model."""
from __future__ import annotations

import re
from typing import AsyncIterator

from openai import AsyncOpenAI

from .memory import Memory, estimate_tokens

# Reasoning models sometimes leave their scratchpad in the reply.
_THINK = re.compile(r"<think>.*?(</think>|$)", re.S | re.I)


def strip_thinking(text: str) -> str:
    return _THINK.sub("", text)


# Plain chat has no tools. Without this the model says "Opening YouTube now" and does nothing.
NO_TOOLS_NOTE = (
    "\n\nIn this conversation you cannot act on the computer: you cannot open apps, websites "
    "or YouTube, search the web, or use the mouse and keyboard. If the user asks for that, "
    "say you can't right now and that they can turn on \"Let MISORA use this PC\" in "
    "Settings. Never say you have done it."
)


class Chat:
    def __init__(self, llm_cfg: dict, memory: Memory, system_prompt: str):
        self.cfg = llm_cfg
        self.memory = memory
        self.system_prompt = system_prompt
        self.client = self._client(llm_cfg)

    @staticmethod
    def _client(cfg: dict) -> AsyncOpenAI:
        return AsyncOpenAI(base_url=cfg["base_url"], api_key=cfg["api_key"] or "none", timeout=300, max_retries=1)

    async def reconfigure(self, llm_cfg: dict) -> None:
        """Switch model or provider; history and persona stay."""
        old = self.client
        self.cfg = llm_cfg
        self.client = self._client(llm_cfg)
        await old.close()

    def _messages(self, user_text: str) -> list[dict]:
        budget = (
            int(self.cfg["context"])
            - int(self.cfg.get("max_reply_tokens", 1024))
            - estimate_tokens(self.system_prompt)
            - estimate_tokens(user_text)
        )
        history = self.memory.context_window(max(budget, 0))
        system = self.system_prompt + NO_TOOLS_NOTE
        return [{"role": "system", "content": system}, *history, {"role": "user", "content": user_text}]

    async def _complete(self, messages: list[dict]) -> AsyncIterator[str]:
        stream = await self.client.chat.completions.create(
            model=self.cfg["model"],
            messages=messages,
            stream=True,
            max_tokens=int(self.cfg.get("max_reply_tokens", 1024)),
            extra_body=dict(self.cfg.get("extra_body") or {}) or None,
        )
        async for chunk in stream:
            if chunk.choices and chunk.choices[0].delta.content:
                yield chunk.choices[0].delta.content

    async def stream(self, user_text: str) -> AsyncIterator[str]:
        parts: list[str] = []
        async for piece in self._complete(self._messages(user_text)):
            parts.append(piece)
            yield piece
        reply = strip_thinking("".join(parts)).strip()
        if reply:
            self.memory.add("user", user_text)
            self.memory.add("assistant", reply)

    async def proactive(self, idle_minutes: int) -> AsyncIterator[str]:
        """Speak first after you've been quiet for a while. Only the reply is remembered."""
        note = (
            f"(Private note, not from the user: they have been quiet for about {idle_minutes} minutes. "
            "Say one or two short, warm sentences to check in, offer help, or suggest a break. "
            "Use what you know about them if it fits. Do not mention this note or that you were prompted.)"
        )
        parts: list[str] = []
        async for piece in self._complete(self._messages(note)):
            parts.append(piece)
            yield piece
        reply = strip_thinking("".join(parts)).strip()
        if reply:
            self.memory.add("assistant", reply)

    async def aclose(self) -> None:
        await self.client.close()
