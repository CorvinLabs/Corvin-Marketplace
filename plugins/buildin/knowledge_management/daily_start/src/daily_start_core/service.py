"""Daily Start: goals, a shopping list, reminders and notes - one record, three places.

The plugin's JSON store (``store.py``) is the truth the panel shows. Every new entry is also
MIRRORED, through a host the console provides (:class:`Host`):

* into a knowledge base as a task (title, kind and due time in its body) - so it is on the
  Tasks board and in the Knowledge Graph; a deleted entry's task is CANCELLED (the only way a
  knowledge base forgets work: its history stays). The host decides which knowledge base (the
  console: only the project ``daily-start`` - never the tenant's or the operator's own KB); without
  one the entry stays in the plugin as ``unavailable`` and is written once the project exists;
* into the chat "Daily Start" as a turn - the place the console lists conversations ("Talks").

A mirror that fails does not lose the entry: the entry is saved first, its mirror is marked
``pending``/``failed``/``unavailable`` and :meth:`DailyStart.sync` (run by every seed, command, done,
delete and ``POST /daily-start/sync`` - the panel's "Retry" button) writes what is still owed. That is
also what makes an interrupted step resumable and a repeated one harmless: seeding twice, sending the
same ``request_id`` twice, or deleting twice never creates or removes anything twice.

Rules the mirror keeps (review round 1):

* a task is changed (cancelled, done) only in the knowledge base it was written to (``kb.where``) and
  only when that knowledge base still has it (``kb.uid``) - the host raises :class:`KbMismatch`
  otherwise, and the entry says why instead of touching another task;
* an entry that HAS a task is never written again: a failed "done" is ``done_state: failed`` and retried,
  never a second task;
* one sync at a time per store (``mirror_lock``), and each result is merged into the entry as it is
  NOW - a delete or "done" that arrives while its task is being created is carried out right after;
* every sync does a bounded amount of work (:data:`SYNC_MAX_KB_OPS`, :data:`SYNC_MAX_SECONDS`); what is
  left stays owed for the next one;
* an example seeded WITHOUT the person's time zone (a chat build runs on the server, which does not know the browser's
  zone) is ``floating``: its due time is a wall-clock hour ("15:00 wherever the person is"), not yet an instant. It is
  not written to the knowledge base until :meth:`DailyStart.pin_floating` fixes it in the person's zone - the panel does
  that on its first load (R3-B5: a UTC server put "15:00" at 16:00 for a person in Berlin).

No LLM is involved anywhere; ``parse.py`` is a deterministic sentence parser.
"""
from __future__ import annotations

import secrets
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Protocol, Tuple

from . import examples as ex
from . import overview as ov
from . import parse as ps
from .store import MAX_ENTRIES, Store
from .textsafe import InputError, clean_command, clean_title

KIND_LABEL_DE = {"goal": "Ziel", "shopping": "Einkauf", "reminder": "Erinnerung", "note": "Notiz"}
KIND_LABEL_EN = {"goal": "Goal", "shopping": "Shopping", "reminder": "Reminder", "note": "Note"}
EPIC_TITLES = {"goal": "Daily goals", "shopping": "Shopping list", "reminder": "Reminders", "note": "Notes"}
_REQUEST_ID_MAX = 80
#: The host protocol this service speaks (``kb_cancel(entry, reason)``, ``kb_done(entry)``, ``kb_create`` -> dict).
HOST_API = 2
#: Knowledge-base operations (create, cancel, done) one sync performs at most; the rest stays owed.
SYNC_MAX_KB_OPS = 12
#: Seconds one sync spends on the knowledge base at most (checked between operations).
SYNC_MAX_SECONDS = 25.0

_SETTLED = ("cancelled", "gone", "detached")


class HostUnavailable(RuntimeError):
    """The host cannot provide this mirror here (e.g. no Daily Start project): not an error, a state."""


class KbMismatch(RuntimeError):
    """The entry's task is not in the knowledge base the host can reach now, or that KB no longer has it.

    ``permanent``: it can never be reached again (the task is gone, or it lives in a knowledge base Daily Start no longer
    writes to) - the entry stops trying; otherwise the next sync tries again (the target may switch back)."""

    def __init__(self, message: str, permanent: bool = False) -> None:
        super().__init__(message)
        self.permanent = permanent


class Host(Protocol):
    host_api: int

    def kb_create(self, entry: Dict[str, Any]) -> Dict[str, Any]: ...    # {"ref": task id, "uid": ..., "where": ...}
    def kb_cancel(self, entry: Dict[str, Any], reason: str) -> None: ...
    def kb_done(self, entry: Dict[str, Any]) -> None: ...
    def talk(self, user_text: str, reply_text: str) -> str: ...          # returns the chat id


class NullHost:
    """No mirrors at all (unit use, or a host without a knowledge base and chat)."""

    host_api = HOST_API

    def kb_create(self, entry):
        raise HostUnavailable("no knowledge base")

    def kb_cancel(self, entry, reason):
        raise HostUnavailable("no knowledge base")

    def kb_done(self, entry):
        raise HostUnavailable("no knowledge base")

    def talk(self, user_text, reply_text):
        raise HostUnavailable("no chat")


@dataclass
class CommandResult:
    entries: List[Dict[str, Any]]
    reply: str
    understood: bool
    repeated: bool


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat(timespec="minutes") if dt else None


def _check_request_id(rid: Optional[str]) -> Optional[str]:
    if rid is None or rid == "":
        return None
    if not isinstance(rid, str) or len(rid) > _REQUEST_ID_MAX or not all(c.isalnum() or c in "-_.:" for c in rid):
        raise InputError("request_id: at most 80 characters of letters, digits and - _ . :")
    return rid


def _short(exc: BaseException) -> str:
    return f"{type(exc).__name__}: {str(exc)[:180]}"


class DailyStart:
    def __init__(self, store_path: Path, host: Optional[Host] = None,
                 now: Optional[Callable[[], datetime]] = None,
                 locks: Optional[Tuple[Any, Any]] = None) -> None:
        """``locks``: ``(store_lock, mirror_lock)`` - both re-entrant - kept by the host for this store path, so a reload of
        this package never hands two requests two different locks for one file (B11). Without them, module-local ones."""
        store_lock, mirror_lock = locks if locks else (None, None)
        self.store = Store(store_path, lock=store_lock)
        self.mirror_lock = mirror_lock if mirror_lock is not None else _mirror_lock_for(str(store_path))
        self.host = host or NullHost()
        self._now = now or (lambda: datetime.now(timezone.utc).astimezone())

    # ── reading ──────────────────────────────────────────────────────────────
    def now(self, tz=None) -> datetime:
        n = self._now()
        return n.astimezone(tz) if tz is not None else n

    def entries(self) -> List[Dict[str, Any]]:
        return [e for e in self.store.load()["entries"] if not e.get("deleted")]

    def state(self) -> Dict[str, Any]:
        data = self.store.load()
        live = [e for e in data["entries"] if not e.get("deleted")]
        kb_states: Dict[str, int] = {}
        for e in live:
            s = (e.get("kb") or {}).get("state", "pending")
            kb_states[s] = kb_states.get(s, 0) + 1
        meta = data["meta"]
        kb_owed = [e for e in data["entries"] if self._kb_owed(e)]
        status_owed = [e for e in kb_owed if (e.get("kb") or {}).get("ref")]
        return {"entries": live, "examples_seeded": bool(meta.get("examples_seeded")),
                "floating": sum(1 for e in live if e.get("floating")),
                "examples": sum(1 for e in live if e.get("example")),
                "talk_sid": meta.get("talk_sid"), "video": meta.get("video"), "kb": kb_states,
                "owed": sum(1 for e in data["entries"] if self._owed(e)),
                "kb_errors": sum(1 for e in data["entries"] if self._owed(e) and (e.get("kb") or {}).get("error")
                                 and (e.get("kb") or {}).get("state") != "unavailable"),
                # what is owed, told apart for the panel (R2-B3): tasks still to WRITE (to the current target) and status
                # changes (cancel / done) still to make where the task lives; and finished entries whose task could not
                # be marked done for good (its project or task is gone)
                "owed_new": len(kb_owed) - len(status_owed),
                "owed_status": len(status_owed),
                "owed_status_where": sorted({str((e.get("kb") or {}).get("where") or "") for e in status_owed} - {""}),
                "status_detached": sum(1 for e in live if (e.get("kb") or {}).get("done_state") == "detached")}

    def overview(self, tz=None, lang: str = "en") -> str:
        return ov.build(self.entries(), self.now(tz), lang)

    # ── writing ──────────────────────────────────────────────────────────────
    def _new_entry(self, kind: str, title: str, due: Optional[datetime], source: str,
                   example_key: Optional[str] = None) -> Dict[str, Any]:
        if kind not in ps.KINDS:
            raise InputError(f"Unknown kind: {kind!r}")
        return {"id": "e_" + secrets.token_hex(6), "kind": kind, "title": clean_title(title), "due": _iso(due),
                "done": False, "example": example_key is not None, "example_key": example_key, "source": source,
                "created_at": _iso(self.now()), "deleted": False,
                "kb": {"state": "pending", "ref": None, "error": None}, "talk": {"state": "pending"}}

    def _room(self, data: Dict[str, Any], n: int) -> None:
        live = sum(1 for e in data["entries"] if not e.get("deleted"))
        if live + n > MAX_ENTRIES:
            raise InputError(f"Daily Start keeps at most {MAX_ENTRIES} entries; delete finished ones or the examples.")

    def add(self, kind: str, title: str, due: Optional[datetime] = None, source: str = "panel",
            request_id: Optional[str] = None) -> CommandResult:
        rid = _check_request_id(request_id)
        with self.store.lock:
            data = self.store.load()
            if rid and rid in data["meta"]["requests"]:
                return self._repeat(data, rid)
            self._room(data, 1)
            e = self._new_entry(kind, title, due, source)
            if rid:
                data["meta"]["requests"][rid] = [e["id"]]
            data["entries"].append(e)
            self.store.save(data)
        reply = self._reply([e])
        self._mirror([e["id"]], user_text=f"{KIND_LABEL_EN[kind]}: {e['title']}", reply=reply)
        return CommandResult([self._get(e["id"])], reply, True, False)

    def command(self, text: str, tz=None, source: str = "panel", request_id: Optional[str] = None,
                lang: str = "en") -> CommandResult:
        rid = _check_request_id(request_id)
        result = ps.parse_command(text, self.now(tz))
        clean = " ".join(str(text).split())
        with self.store.lock:
            data = self.store.load()
            if rid and rid in data["meta"]["requests"]:
                return self._repeat(data, rid)
            self._room(data, len(result.entries))
            new = [self._new_entry(p.kind, p.title, p.due, source) for p in result.entries]
            data["entries"].extend(new)
            if rid:
                data["meta"]["requests"][rid] = [e["id"] for e in new]
            self.store.save(data)
        reply = self._reply(new, tz=tz, understood=result.understood, lang=lang)
        self._mirror([e["id"] for e in new], user_text=clean_command(clean), reply=reply)
        return CommandResult([self._get(e["id"]) for e in new], reply, result.understood, False)

    def _repeat(self, data: Dict[str, Any], rid: str) -> CommandResult:
        ids = data["meta"]["requests"][rid]
        got = [e for e in data["entries"] if e["id"] in ids and not e.get("deleted")]
        return CommandResult(got, "Already done: this request was carried out before.", True, True)

    def _reply(self, new: List[Dict[str, Any]], tz=None, understood: bool = True, lang: str = "en") -> str:
        now = self.now(tz)
        en = lang == "en"
        labels = KIND_LABEL_EN if en else KIND_LABEL_DE
        verb = "added" if en else "angelegt"
        bits = []
        for e in new:
            label = labels[e["kind"]]
            if e["kind"] == "reminder" and e.get("due"):
                when = ov.when_text(datetime.fromisoformat(e["due"]).astimezone(now.tzinfo), now, "en" if en else "de")
                bits.append(f"{label} {verb}: {e['title']} – {when}.")
            else:
                bits.append(f"{label} {verb}: {e['title']}.")
        text = " ".join(bits)
        if not understood:
            text += " (Saved the sentence as a note.)" if en else " (Ich habe den Satz als Notiz gespeichert.)"
        return text

    def set_done(self, entry_id: str, done: bool) -> Dict[str, Any]:
        with self.store.lock:
            data = self.store.load()
            e = self._find(data, entry_id)
            if bool(e.get("done")) == bool(done):
                return e
            e["done"] = bool(done)
            kb = e.setdefault("kb", {"state": "pending", "ref": None, "error": None})
            if done and kb.get("ref") and kb.get("done_state") not in ("done", "detached"):
                kb["done_state"] = "pending"
            elif not done and kb.get("done_state") in ("pending", "failed"):
                # reopened before its task was set done: nothing is owed any more (R2-B4). A task already done stays
                # done - in a knowledge base done is terminal - and the entry keeps saying so (done_state "done").
                kb["done_state"], kb["error"] = None, None
            self.store.save(data)
        self.sync()
        return self._get(entry_id)

    def delete(self, entry_id: str) -> bool:
        """Delete one entry. False when it was already gone (a repeated delete is not an error)."""
        with self.store.lock:
            data = self.store.load()
            e = next((x for x in data["entries"] if x["id"] == entry_id), None)
            if e is None or e.get("deleted"):
                return False
            self._tombstone(e)
            self.store.save(data)
        self.sync()
        return True

    def delete_examples(self) -> int:
        with self.store.lock:
            data = self.store.load()
            n = 0
            for e in data["entries"]:
                if e.get("example") and not e.get("deleted"):
                    self._tombstone(e)
                    n += 1
            self.store.save(data)
        self.sync()
        return n

    @staticmethod
    def _tombstone(e: Dict[str, Any]) -> None:
        e["deleted"] = True
        kb = e.setdefault("kb", {"state": "pending", "ref": None, "error": None})
        kb["state"] = "cancel_pending" if kb.get("ref") else "gone"

    def seed_examples(self, tz=None) -> Dict[str, Any]:
        """Create the starter entries once. Idempotent: a second call creates nothing; a call after an
        interrupted first one creates only what is missing and finishes the mirrors. ``tz``: the person's zone - the
        example reminder is at 15:00 THERE, not where the server runs (R2-B10). Without ``tz`` the reminder is
        ``floating`` (R3-B5): 15:00 in the server's zone for now, fixed in the person's zone by :meth:`pin_floating`,
        and not written to the knowledge base before that."""
        created = 0
        with self.store.lock:
            data = self.store.load()
            have = {e.get("example_key") for e in data["entries"] if e.get("example_key")}
            if not data["meta"].get("examples_seeded"):
                now = self.now(tz)
                todo = [x for x in ex.EXAMPLES if x[0] not in have]
                self._room(data, len(todo))
                for key, kind, title, hour in todo:
                    e = self._new_entry(kind, ex.PREFIX + title, ex.due_for(hour, now), "example", example_key=key)
                    if tz is None and hour is not None:
                        e["floating"], e["floating_hour"] = True, hour
                    data["entries"].append(e)
                    created += 1
                data["meta"]["examples_seeded"] = True
                self.store.save(data)
        out = self.sync(intro=created > 0)
        return {"created": created, **out}

    def pin_floating(self, tz) -> int:
        """Fix every floating example in the person's zone ``tz`` (the next ``floating_hour`` there) and write what that
        makes owed. Returns how many were fixed; 0 when there is nothing floating (then nothing is written)."""
        if tz is None:
            raise ValueError("pin_floating needs the person's time zone")
        n, changed = 0, False
        with self.store.lock:
            data = self.store.load()
            now = self.now(tz)
            for e in data["entries"]:
                if not e.get("floating"):
                    continue
                changed = True
                if not e.get("deleted"):
                    e["due"] = _iso(ex.due_for(int(e.get("floating_hour") or 15), now))
                    n += 1
                e.pop("floating", None)
                e.pop("floating_hour", None)
            if changed:
                self.store.save(data)
        if n:
            self.sync()
        return n

    # ── mirrors ──────────────────────────────────────────────────────────────
    @staticmethod
    def _kb_owed(e: Dict[str, Any]) -> bool:
        kb = e.get("kb") or {}
        if e.get("deleted"):
            return kb.get("state") == "cancel_pending"
        if e.get("floating") and not kb.get("ref"):
            return False                                   # its time is not fixed yet: written once pinned (R3-B5)
        if not kb.get("ref"):
            return kb.get("state", "pending") in ("pending", "failed", "unavailable")
        return kb.get("done_state") in ("pending", "failed")

    @classmethod
    def _owed(cls, e: Dict[str, Any]) -> bool:
        return cls._kb_owed(e) or (not e.get("deleted") and (e.get("talk") or {}).get("state") == "pending")

    def _locked_mirror(self, timeout: float = SYNC_MAX_SECONDS + 5):
        """Acquire the per-store mirror lock (one sync at a time). Returns True when held - release with ``_unlock``."""
        return self.mirror_lock.acquire(timeout=timeout)

    def _mirror(self, ids: List[str], user_text: str, reply: str) -> None:
        """Record the conversation turn for exactly these entries, then write their KB mirrors."""
        if not self._locked_mirror():
            return  # another sync holds the mirrors past its budget: everything stays owed, nothing is lost
        try:
            with self.store.lock:
                data = self.store.load()
                still = [e["id"] for e in data["entries"] if e["id"] in ids and (e.get("talk") or {}).get("state") == "pending"]
            if still:
                try:
                    self.host.talk(user_text, reply)
                    talk_state = "ok"
                except HostUnavailable:
                    talk_state = "skipped"
                except Exception:  # noqa: BLE001 - the entry is saved; the turn is owed and retried by sync
                    talk_state = "pending"
                with self.store.lock:
                    data = self.store.load()
                    for e in data["entries"]:
                        if e["id"] in still:
                            e["talk"] = {"state": talk_state}
                    self.store.save(data)
            self.sync()
        finally:
            self.mirror_lock.release()

    def _sync_talk(self, intro: bool, done: Dict[str, Any]) -> None:
        with self.store.lock:
            data = self.store.load()
            owed_talk = [dict(e) for e in data["entries"]
                         if not e.get("deleted") and (e.get("talk") or {}).get("state") == "pending"]
        if not owed_talk:
            return
        if intro and all(e.get("example") for e in owed_talk):
            user = "Set up Daily Start"
            reply = ("I added a few example entries so you can see what Daily Start looks like: "
                     + "; ".join(f"{KIND_LABEL_EN[e['kind']]}: {e['title']}" for e in owed_talk)
                     + ". All of them are marked as examples and can be removed with one click.")
        else:
            user = "Added: " + "; ".join(e["title"] for e in owed_talk)
            reply = self._reply(owed_talk)
        try:
            sid = self.host.talk(user, reply)
            state = "ok"
        except HostUnavailable:
            sid, state = None, "skipped"
        except Exception:  # noqa: BLE001
            sid, state = None, "pending"
        with self.store.lock:
            data = self.store.load()
            ids = {e["id"] for e in owed_talk}
            for e in data["entries"]:
                if e["id"] in ids and (e.get("talk") or {}).get("state") == "pending":
                    e["talk"] = {"state": state}
            if sid:
                data["meta"]["talk_sid"] = sid
            self.store.save(data)
        if state == "ok":
            done["talk_written"] = len(owed_talk)

    def _kb_step(self, e: Dict[str, Any], no_target: bool) -> Tuple[str, Dict[str, Any]]:
        """Carry out ONE owed knowledge-base operation for a snapshot of the entry. Returns ``(op, outcome)``;
        the outcome is merged into the entry as it is when the operation has finished (:meth:`_apply`)."""
        kb = e.get("kb") or {}
        if getattr(self.host, "host_api", 1) < HOST_API:
            exc: Exception = HostUnavailable("the console is older than this Daily Start (update CorvinOS)")
            return ("create" if not kb.get("ref") else "skip"), {"unavailable": str(exc)}
        if e.get("deleted"):
            try:
                self.host.kb_cancel(e, "Removed in Daily Start")
                return "cancel", {"ok": True}
            except KbMismatch as exc:
                return "cancel", {"mismatch": str(exc)[:200], "permanent": exc.permanent}
            except HostUnavailable as exc:
                return "cancel", {"wait": str(exc)[:200]}
            except Exception as exc:  # noqa: BLE001 - recorded, retried by the next sync
                return "cancel", {"error": _short(exc)}
        if not kb.get("ref"):
            if no_target:
                return "create", {"unavailable": kb.get("error") or "no knowledge base", "skipped": True}
            try:
                res = self.host.kb_create(e)
            except HostUnavailable as exc:
                return "create", {"unavailable": str(exc)[:200]}
            except Exception as exc:  # noqa: BLE001
                return "create", {"error": _short(exc)}
            if isinstance(res, str):            # a host that returns only the id
                res = {"ref": res}
            return "create", {"ref": res.get("ref"), "uid": res.get("uid"), "where": res.get("where")}
        if not e.get("done"):
            return "done", {"reopened": True}           # reopened meanwhile: never set its task done (R2-B4)
        try:
            self.host.kb_done(e)
            return "done", {"ok": True}
        except KbMismatch as exc:
            return "done", {"mismatch": str(exc)[:200], "permanent": exc.permanent}
        except HostUnavailable as exc:
            return "done", {"wait": str(exc)[:200]}
        except Exception as exc:  # noqa: BLE001
            return "done", {"error": _short(exc)}

    @staticmethod
    def _apply(cur: Dict[str, Any], op: str, out: Dict[str, Any], done: Dict[str, Any]) -> None:
        """Merge one outcome into the entry AS IT IS NOW (it may have been deleted or done meanwhile)."""
        kb = cur.setdefault("kb", {"state": "pending", "ref": None, "error": None})
        if op == "create":
            if kb.get("ref"):
                return                                         # cannot happen under the mirror lock; never overwrite a task
            if out.get("ref"):
                kb.update(ref=out["ref"], uid=out.get("uid"), where=out.get("where"), error=None)
                done["kb_written"] += 1
                if cur.get("deleted"):
                    kb["state"] = "cancel_pending"             # deleted while its task was being written: cancel it next
                else:
                    kb["state"] = "ok"
                    if cur.get("done"):
                        kb["done_state"] = "pending"
            elif "unavailable" in out:
                kb["state"] = "gone" if cur.get("deleted") else "unavailable"
                kb["error"] = out["unavailable"]
            else:
                kb["state"] = "gone" if cur.get("deleted") else "failed"
                kb["error"] = out.get("error")
                done["kb_failed"] += 1
        elif op == "cancel":
            if not cur.get("deleted"):
                return
            if out.get("ok"):
                kb["state"], kb["error"] = "cancelled", None
                done["kb_cancelled"] += 1
            elif "mismatch" in out:
                kb["error"] = out["mismatch"]
                if out.get("permanent"):
                    kb["state"] = "detached"                   # the task is out of reach for good: it is left as it is
                else:
                    done["kb_failed"] += 1
            else:
                kb["error"] = out.get("wait") or out.get("error")
                if "error" in out:
                    done["kb_failed"] += 1
        elif op == "done":
            if out.get("reopened"):
                if not cur.get("done") and kb.get("done_state") in ("pending", "failed"):
                    kb["done_state"], kb["error"] = None, None
            elif out.get("ok"):
                kb["done_state"], kb["error"] = "done", None
            elif "mismatch" in out:
                kb["error"] = out["mismatch"]
                kb["done_state"] = "detached" if out.get("permanent") else "failed"
                if not out.get("permanent"):
                    done["kb_failed"] += 1
            else:
                kb["done_state"] = "failed"                    # never the task's state: it keeps its ref (B2)
                kb["error"] = out.get("wait") or out.get("error")
                if "error" in out:
                    done["kb_failed"] += 1

    @staticmethod
    def _drop_settled(data: Dict[str, Any]) -> bool:
        before = len(data["entries"])
        data["entries"] = [x for x in data["entries"]
                           if not (x.get("deleted") and (x.get("kb") or {}).get("state") in _SETTLED)]
        return len(data["entries"]) != before

    def sync(self, intro: bool = False, max_ops: int = SYNC_MAX_KB_OPS, max_seconds: float = SYNC_MAX_SECONDS) -> Dict[str, Any]:
        """Write every mirror that is still owed, within a budget. Never raises; returns what it did.

        ``more_owed`` is True when the budget ran out (the next sync continues); ``busy`` when another sync held the
        mirrors for longer than this one waits."""
        done: Dict[str, Any] = {"kb_written": 0, "kb_cancelled": 0, "kb_failed": 0, "talk_written": 0,
                                "more_owed": False, "busy": False}
        if not self.mirror_lock.acquire(timeout=max_seconds + 5):
            done["busy"] = True
            return done
        try:
            self._sync_talk(intro, done)
            deadline = time.monotonic() + max_seconds
            attempted: set = set()
            ops = 0
            no_target = False
            while True:
                with self.store.lock:
                    data = self.store.load()
                    snap = next((dict(x, kb=dict(x.get("kb") or {})) for x in data["entries"]
                                 if x["id"] not in attempted and self._kb_owed(x)), None)
                if snap is None:
                    break
                skippable = no_target and not snap.get("deleted") and not (snap.get("kb") or {}).get("ref")
                if not skippable and (ops >= max_ops or time.monotonic() > deadline):
                    done["more_owed"] = True
                    break
                attempted.add(snap["id"])
                op, out = self._kb_step(snap, no_target)
                if not out.get("skipped") and op != "skip":
                    ops += 1
                if op == "create" and "unavailable" in out:
                    no_target = True                           # the same answer for every other new entry in this sync
                with self.store.lock:
                    data = self.store.load()
                    cur = next((x for x in data["entries"] if x["id"] == snap["id"]), None)
                    if cur is not None and op != "skip":
                        self._apply(cur, op, out, done)
                    self._drop_settled(data)
                    self.store.save(data)
            with self.store.lock:
                data = self.store.load()
                if self._drop_settled(data):
                    self.store.save(data)
        finally:
            self.mirror_lock.release()
        return done

    def record_video(self, state: str, name: Optional[str] = None, error: Optional[str] = None) -> Dict[str, Any]:
        with self.store.lock:
            data = self.store.load()
            data["meta"]["video"] = {"state": state, "name": name, "error": error, "at": _iso(self.now())}
            self.store.save(data)
            return data["meta"]["video"]

    def set_talk_sid(self, sid: Optional[str]) -> None:
        with self.store.lock:
            data = self.store.load()
            data["meta"]["talk_sid"] = sid
            self.store.save(data)

    def talk_sid(self) -> Optional[str]:
        return self.store.load()["meta"].get("talk_sid")

    # ── helpers ──────────────────────────────────────────────────────────────
    @staticmethod
    def _find(data: Dict[str, Any], entry_id: str) -> Dict[str, Any]:
        e = next((x for x in data["entries"] if x["id"] == entry_id and not x.get("deleted")), None)
        if e is None:
            raise KeyError(entry_id)
        return e

    def _get(self, entry_id: str) -> Dict[str, Any]:
        data = self.store.load()
        return next((x for x in data["entries"] if x["id"] == entry_id), {})


_mirror_locks: Dict[str, Any] = {}
_mirror_guard = threading.Lock()


def _mirror_lock_for(key: str):
    with _mirror_guard:
        return _mirror_locks.setdefault(key, threading.RLock())


def kb_body(entry: Dict[str, Any]) -> str:
    """The body of an entry's knowledge-base task: what the entry is, never more."""
    lines = [f"Daily Start entry ({entry['kind']}).", "", f"- kind: {entry['kind']}"]
    if entry.get("due"):
        lines.append(f"- due: {entry['due']}")
    if entry.get("example"):
        lines.append("- example: yes (a starter entry; remove it in the Daily Start panel)")
    lines.append(f"- daily start id: {entry['id']}")
    return "\n".join(lines) + "\n"
