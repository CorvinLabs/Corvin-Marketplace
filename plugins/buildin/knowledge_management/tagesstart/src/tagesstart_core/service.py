"""Tagesstart: goals, a shopping list, reminders and notes - one record, three places.

The plugin's JSON store (``store.py``) is the truth the panel shows. Every new entry is also
MIRRORED, through a host the console provides (:class:`Host`):

* into a knowledge base as a task (title, kind and due time in its body) - so it is on the
  Tasks board and in the Knowledge Graph; a deleted entry's task is CANCELLED (the only way a
  knowledge base forgets work: its history stays);
* into the chat "Tagesstart" as a turn - the place the console lists conversations ("Talks").

A mirror that fails does not lose the entry: the entry is saved first, its mirror is marked
``pending``/``failed`` and :meth:`Tagesstart.sync` (run by every seed, every command and the
panel's refresh) writes what is still owed. That is also what makes an interrupted step
resumable and a repeated one harmless: seeding twice, sending the same ``request_id`` twice,
or deleting twice never creates or removes anything twice.

No LLM is involved anywhere; ``parse.py`` is a deterministic sentence parser.
"""
from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Protocol

from . import examples as ex
from . import overview as ov
from . import parse as ps
from .store import MAX_ENTRIES, Store
from .textsafe import InputError, clean_command, clean_title

KIND_LABEL_DE = {"goal": "Ziel", "shopping": "Einkauf", "reminder": "Erinnerung", "note": "Notiz"}
KIND_LABEL_EN = {"goal": "Goal", "shopping": "Shopping", "reminder": "Reminder", "note": "Note"}
EPIC_TITLES = {"goal": "Tagesziele", "shopping": "Einkaufsliste", "reminder": "Erinnerungen", "note": "Notizen"}
_REQUEST_ID_MAX = 80


class HostUnavailable(RuntimeError):
    """The host cannot provide this mirror here (e.g. no knowledge base): not an error, a state."""


class Host(Protocol):
    def kb_create(self, entry: Dict[str, Any]) -> str: ...                 # returns the kb reference (task id)
    def kb_cancel(self, ref: str, reason: str) -> None: ...
    def kb_done(self, ref: str) -> None: ...
    def talk(self, user_text: str, reply_text: str) -> str: ...            # returns the chat id


class NullHost:
    """No mirrors at all (unit use, or a host without a knowledge base and chat)."""

    def kb_create(self, entry):
        raise HostUnavailable("no knowledge base")

    def kb_cancel(self, ref, reason):
        raise HostUnavailable("no knowledge base")

    def kb_done(self, ref):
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
        raise InputError("request_id: höchstens 80 Zeichen aus Buchstaben, Ziffern und - _ . :")
    return rid


class Tagesstart:
    def __init__(self, store_path: Path, host: Optional[Host] = None,
                 now: Optional[Callable[[], datetime]] = None) -> None:
        self.store = Store(store_path)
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
        return {"entries": live, "examples_seeded": bool(meta.get("examples_seeded")),
                "examples": sum(1 for e in live if e.get("example")),
                "talk_sid": meta.get("talk_sid"), "video": meta.get("video"), "kb": kb_states,
                "owed": sum(1 for e in data["entries"] if self._owed(e))}

    def overview(self, tz=None, lang: str = "de") -> str:
        return ov.build(self.entries(), self.now(tz), lang)

    # ── writing ──────────────────────────────────────────────────────────────
    def _new_entry(self, kind: str, title: str, due: Optional[datetime], source: str,
                   example_key: Optional[str] = None) -> Dict[str, Any]:
        if kind not in ps.KINDS:
            raise InputError(f"Unbekannte Art: {kind!r}")
        return {"id": "e_" + secrets.token_hex(6), "kind": kind, "title": clean_title(title), "due": _iso(due),
                "done": False, "example": example_key is not None, "example_key": example_key, "source": source,
                "created_at": _iso(self.now()), "deleted": False,
                "kb": {"state": "pending", "ref": None, "error": None}, "talk": {"state": "pending"}}

    def _room(self, data: Dict[str, Any], n: int) -> None:
        live = sum(1 for e in data["entries"] if not e.get("deleted"))
        if live + n > MAX_ENTRIES:
            raise InputError(f"Tagesstart hält höchstens {MAX_ENTRIES} Einträge; lösche erledigte oder Beispiele.")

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
        self._mirror([e["id"]], user_text=f"{KIND_LABEL_DE[kind]}: {e['title']}", reply=reply)
        return CommandResult([self._get(e["id"])], reply, True, False)

    def command(self, text: str, tz=None, source: str = "panel", request_id: Optional[str] = None,
                lang: str = "de") -> CommandResult:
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
        return CommandResult(got, "Schon erledigt: dieser Befehl wurde bereits ausgeführt. / Already done: this request was carried out before.", True, True)

    def _reply(self, new: List[Dict[str, Any]], tz=None, understood: bool = True, lang: str = "de") -> str:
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
            if done and (e.get("kb") or {}).get("state") == "ok":
                e["kb"]["done_state"] = "pending"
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

    def seed_examples(self) -> Dict[str, Any]:
        """Create the starter entries once. Idempotent: a second call creates nothing; a call after an
        interrupted first one creates only what is missing and finishes the mirrors."""
        created = 0
        with self.store.lock:
            data = self.store.load()
            have = {e.get("example_key") for e in data["entries"] if e.get("example_key")}
            if not data["meta"].get("examples_seeded"):
                now = self.now()
                todo = [x for x in ex.EXAMPLES if x[0] not in have]
                self._room(data, len(todo))
                for key, kind, title, hour in todo:
                    data["entries"].append(self._new_entry(kind, ex.PREFIX + title, ex.due_for(hour, now), "example",
                                                           example_key=key))
                    created += 1
                data["meta"]["examples_seeded"] = True
                self.store.save(data)
        out = self.sync(intro=created > 0)
        return {"created": created, **out}

    # ── mirrors ──────────────────────────────────────────────────────────────
    @staticmethod
    def _owed(e: Dict[str, Any]) -> bool:
        kb = e.get("kb") or {}
        if e.get("deleted"):
            return kb.get("state") == "cancel_pending"
        return kb.get("state") in ("pending", "failed") or kb.get("done_state") == "pending" \
            or (e.get("talk") or {}).get("state") == "pending"

    def _mirror(self, ids: List[str], user_text: str, reply: str) -> None:
        """Record the conversation turn for exactly these entries, then write their KB mirrors."""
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
                if e["id"] in ids:
                    e["talk"] = {"state": talk_state}
            self.store.save(data)
        self.sync()

    def sync(self, intro: bool = False) -> Dict[str, Any]:
        """Write every mirror that is still owed. Never raises; returns what it did."""
        done = {"kb_written": 0, "kb_cancelled": 0, "kb_failed": 0, "talk_written": 0}
        with self.store.lock:
            data = self.store.load()
            owed_talk = [e for e in data["entries"] if not e.get("deleted") and (e.get("talk") or {}).get("state") == "pending"]
        if owed_talk:
            if intro and all(e.get("example") for e in owed_talk):
                user = "Tagesstart einrichten"
                reply = ("Ich habe dir ein paar Beispiel-Einträge angelegt, damit du siehst, wie Tagesstart aussieht: "
                         + "; ".join(f"{KIND_LABEL_DE[e['kind']]}: {e['title']}" for e in owed_talk)
                         + ". Alle sind als „Beispiel“ markiert und lassen sich mit einem Klick entfernen.")
            else:
                user = "Nachgetragen: " + "; ".join(e["title"] for e in owed_talk)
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
        with self.store.lock:
            data = self.store.load()
            work = [dict(e) for e in data["entries"] if self._owed(e)]
        results: Dict[str, Dict[str, Any]] = {}
        for e in work:
            kb = dict(e.get("kb") or {})
            try:
                if e.get("deleted"):
                    self.host.kb_cancel(kb["ref"], "Removed in Tagesstart")
                    kb["state"] = "cancelled"
                    done["kb_cancelled"] += 1
                elif kb.get("state") in ("pending", "failed"):
                    kb["ref"] = self.host.kb_create(e)
                    kb["state"], kb["error"] = "ok", None
                    done["kb_written"] += 1
                    if e.get("done"):
                        kb["done_state"] = "pending"
                if not e.get("deleted") and kb.get("done_state") == "pending" and kb.get("ref"):
                    self.host.kb_done(kb["ref"])
                    kb["done_state"] = "done"
            except HostUnavailable as exc:
                if e.get("deleted"):
                    kb["state"] = "gone"
                else:
                    kb["state"], kb["error"] = "unavailable", str(exc)[:200]
            except Exception as exc:  # noqa: BLE001 - recorded, retried by the next sync
                kb["state"] = kb.get("state") if e.get("deleted") else "failed"
                kb["error"] = f"{type(exc).__name__}: {str(exc)[:180]}"
                done["kb_failed"] += 1
            results[e["id"]] = kb
        if results:
            with self.store.lock:
                data = self.store.load()
                for x in data["entries"]:
                    if x["id"] in results:
                        x["kb"] = results[x["id"]]
                # a tombstone whose mirror is settled is dropped for good
                data["entries"] = [x for x in data["entries"]
                                   if not (x.get("deleted") and (x.get("kb") or {}).get("state") in ("cancelled", "gone"))]
                self.store.save(data)
        else:
            with self.store.lock:
                data = self.store.load()
                before = len(data["entries"])
                data["entries"] = [x for x in data["entries"]
                                   if not (x.get("deleted") and (x.get("kb") or {}).get("state") in ("cancelled", "gone"))]
                if len(data["entries"]) != before:
                    self.store.save(data)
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


def kb_body(entry: Dict[str, Any]) -> str:
    """The body of an entry's knowledge-base task: what the entry is, never more."""
    lines = [f"Tagesstart entry ({entry['kind']}).", "", f"- kind: {entry['kind']}"]
    if entry.get("due"):
        lines.append(f"- due: {entry['due']}")
    if entry.get("example"):
        lines.append("- example: yes (a starter entry; remove it in the Tagesstart panel)")
    lines.append(f"- tagesstart id: {entry['id']}")
    return "\n".join(lines) + "\n"
