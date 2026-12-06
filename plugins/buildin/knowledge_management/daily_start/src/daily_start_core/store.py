"""The plugin's own record: one JSON file per tenant, written atomically.

Shape (schema 1)::

    {"schema": 1,
     "entries": [{"id", "kind", "title", "due", "done", "example", "example_key", "source",
                  "created_at", "deleted", "kb": {"state", "ref", "error"}, "talk": {"state"}}],
     "meta": {"examples_seeded": bool, "talk_sid": str|null,
              "video": {"state": "none|posted|failed", "name", "error", "at"},
              "requests": {"<request id>": ["<entry id>", ...]}}}

The file is the truth for the panel. The knowledge base and the chat ("Talks") are MIRRORS:
each entry records whether its mirror is written (``ok``), still owed (``pending``), failed
(``failed``, retried by the next sync) or impossible here (``unavailable``: no knowledge base).
A deleted entry stays as a tombstone (``deleted: true``) until its knowledge-base task is
cancelled, so an interrupted delete is finished by the next sync instead of being forgotten.

Writes go to a fresh temp file in the same folder, then ``os.replace`` (atomic on POSIX and
Windows). A file that cannot be parsed is moved aside (``store.json.corrupt-<ts>``) and a new,
empty record starts - the panel never stays broken, and nothing is silently overwritten.
"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict

SCHEMA = 1
#: Live (not deleted) entries a tenant may hold; a runaway script cannot fill the disk.
MAX_ENTRIES = 300
#: Idempotency keys remembered (oldest dropped first).
MAX_REQUESTS = 500

_locks: Dict[str, threading.RLock] = {}
_locks_guard = threading.Lock()


def _lock_for(path: Path) -> threading.RLock:
    key = str(path)
    with _locks_guard:
        return _locks.setdefault(key, threading.RLock())


def empty() -> Dict[str, Any]:
    return {"schema": SCHEMA, "entries": [],
            "meta": {"examples_seeded": False, "talk_sid": None,
                     "video": {"state": "none", "name": None, "error": None, "at": None},
                     "requests": {}}}


class Store:
    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self.lock = _lock_for(self.path)

    def load(self) -> Dict[str, Any]:
        with self.lock:
            if self.path.is_symlink():
                raise OSError(f"{self.path.name} is a link; the store is never read through one")
            try:
                raw = self.path.read_text(encoding="utf-8")
            except FileNotFoundError:
                return empty()
            try:
                data = json.loads(raw)
                if not isinstance(data, dict) or data.get("schema") != SCHEMA or not isinstance(data.get("entries"), list):
                    raise ValueError("unexpected shape")
            except ValueError:
                aside = self.path.with_name(f"{self.path.name}.corrupt-{int(time.time())}")
                os.replace(self.path, aside)
                return empty()
            base = empty()
            meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
            base["meta"].update({k: v for k, v in meta.items() if k in base["meta"]})
            base["entries"] = [e for e in data["entries"] if isinstance(e, dict) and e.get("id")]
            return base

    def save(self, data: Dict[str, Any]) -> None:
        with self.lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.chmod(self.path.parent, 0o700)
            except OSError:
                pass
            reqs = data["meta"].get("requests") or {}
            if len(reqs) > MAX_REQUESTS:
                for k in list(reqs)[: len(reqs) - MAX_REQUESTS]:
                    reqs.pop(k, None)
            fd, tmp = tempfile.mkstemp(prefix=".store-", suffix=".json", dir=str(self.path.parent))
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    json.dump(data, fh, ensure_ascii=False, indent=1)
                    fh.flush()
                    os.fsync(fh.fileno())
                try:
                    os.chmod(tmp, 0o600)
                except OSError:
                    pass
                os.replace(tmp, self.path)
            except BaseException:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
                raise
