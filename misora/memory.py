"""Persistent conversation memory for MISORA (SQLite, stdlib only)."""
from __future__ import annotations

import sqlite3
import threading
import time
from pathlib import Path


def estimate_tokens(text: str) -> int:
    # Rough and deliberately pessimistic (~3 chars per token) so we never overflow num_ctx.
    return len(text) // 3 + 4


class Memory:
    def __init__(self, db_path: str | Path):
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._db = sqlite3.connect(str(db_path), check_same_thread=False)
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS messages ("
            " id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " role TEXT NOT NULL CHECK (role IN ('user','assistant')),"
            " content TEXT NOT NULL,"
            " ts REAL NOT NULL)"
        )
        self._db.commit()

    def add(self, role: str, content: str) -> None:
        with self._lock:
            self._db.execute(
                "INSERT INTO messages (role, content, ts) VALUES (?, ?, ?)", (role, content, time.time())
            )
            self._db.commit()

    def recent(self, limit: int = 50) -> list[dict]:
        with self._lock:
            rows = self._db.execute(
                "SELECT role, content, ts FROM messages ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [{"role": r, "content": c, "ts": t} for r, c, t in reversed(rows)]

    def context_window(self, token_budget: int) -> list[dict]:
        """Newest messages that fit in token_budget, oldest first."""
        picked: list[dict] = []
        used = 0
        with self._lock:
            cur = self._db.execute("SELECT role, content FROM messages ORDER BY id DESC")
            for role, content in cur:
                cost = estimate_tokens(content)
                if used + cost > token_budget:
                    break
                picked.append({"role": role, "content": content})
                used += cost
        picked.reverse()
        # A window must not start with an orphaned assistant reply.
        while picked and picked[0]["role"] != "user":
            picked.pop(0)
        return picked

    def count(self) -> int:
        with self._lock:
            return int(self._db.execute("SELECT COUNT(*) FROM messages").fetchone()[0])

    def clear(self) -> int:
        """Delete every saved message. Returns how many were removed."""
        with self._lock:
            n = int(self._db.execute("SELECT COUNT(*) FROM messages").fetchone()[0])
            self._db.execute("DELETE FROM messages")
            self._db.commit()
        return n

    def search(self, query: str = "", limit: int = 50, before_id: int | None = None) -> dict:
        """Newest first. Optional text filter (case-insensitive) and paging by id."""
        where, args = [], []
        if query:
            where.append("content LIKE ? ESCAPE '\\'")
            q = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            args.append(f"%{q}%")
        if before_id:
            where.append("id < ?")
            args.append(int(before_id))
        clause = (" WHERE " + " AND ".join(where)) if where else ""
        with self._lock:
            rows = self._db.execute(
                f"SELECT id, role, content, ts FROM messages{clause} ORDER BY id DESC LIMIT ?", (*args, int(limit))
            ).fetchall()
            total = int(self._db.execute(
                f"SELECT COUNT(*) FROM messages{' WHERE ' + where[0] if query else ''}", tuple(args[:1]) if query else ()
            ).fetchone()[0])
        return {"items": [{"id": i, "role": r, "content": c, "ts": t} for i, r, c, t in rows], "total": total}

    def delete(self, message_id: int) -> bool:
        with self._lock:
            cur = self._db.execute("DELETE FROM messages WHERE id = ?", (int(message_id),))
            self._db.commit()
        return cur.rowcount > 0
