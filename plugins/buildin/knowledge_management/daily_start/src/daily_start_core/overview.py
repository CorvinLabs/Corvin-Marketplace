"""The day at a glance, as one paragraph a voice can read aloud.

Plain sentences, no markup, no emoji: the text goes to the console's text-to-speech route
as it is, and the panel shows the same text under the play button. Without entries it says
so instead of reading an empty list.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List

_DE_DAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"]
_DE_MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober",
              "November", "Dezember"]
_EN_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
_EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
              "November", "December"]


def _join(items: List[str], lang: str) -> str:
    if len(items) <= 1:
        return "".join(items)
    last = " und " if lang == "de" else " and "
    return ", ".join(items[:-1]) + last + items[-1]


def when_text(due: datetime, now: datetime, lang: str = "en") -> str:
    delta = (due.date() - now.date()).days
    hm = f"{due.hour}:{due.minute:02d}"
    if lang == "de":
        day = {0: "heute", 1: "morgen", 2: "übermorgen"}.get(delta)
        if day is None:
            day = f"am {_DE_DAYS[due.weekday()]}, {due.day}. {_DE_MONTHS[due.month - 1]}"
        return f"{day} um {hm} Uhr"
    day = {0: "today", 1: "tomorrow"}.get(delta)
    if day is None:
        day = f"on {_EN_DAYS[due.weekday()]}, {_EN_MONTHS[due.month - 1]} {due.day}"
    return f"{day} at {hm}"


def build(entries: List[Dict[str, Any]], now: datetime, lang: str = "en") -> str:
    lang = "de" if lang == "de" else "en"
    live = [e for e in entries if not e.get("deleted") and not e.get("done")]
    goals = [e["title"] for e in live if e.get("kind") == "goal"]
    shop = [e["title"] for e in live if e.get("kind") == "shopping"]
    notes = [e for e in live if e.get("kind") == "note"]
    rems = sorted((e for e in live if e.get("kind") == "reminder"), key=lambda e: e.get("due") or "9999")
    if lang == "de":
        head = (f"Guten Morgen. Hier ist dein Daily Start für {_DE_DAYS[now.weekday()]}, den {now.day}. "
                f"{_DE_MONTHS[now.month - 1]}.")
    else:
        head = f"Good morning. Here is your day for {_EN_DAYS[now.weekday()]}, {_EN_MONTHS[now.month - 1]} {now.day}."
    if not live:
        return head + (" Es ist noch nichts eingetragen. Sag zum Beispiel: Erinnere mich morgen um neun an den Zahnarzt."
                       if lang == "de" else " Nothing is planned yet. Try: Remind me tomorrow at nine about the dentist.")
    parts = [head]
    if goals:
        parts.append(("Deine Ziele: " if lang == "de" else "Your goals: ") + _join(goals, lang) + ".")
    if rems:
        bits = []
        for e in rems:
            due = e.get("due")
            if due:
                try:
                    dt = datetime.fromisoformat(due)
                    bits.append(f"{e['title']} {when_text(dt.astimezone(now.tzinfo), now, lang)}")
                    continue
                except ValueError:
                    pass
            bits.append(e["title"])
        parts.append(("Erinnerungen: " if lang == "de" else "Reminders: ") + _join(bits, lang) + ".")
    if shop:
        parts.append(("Auf der Einkaufsliste: " if lang == "de" else "On the shopping list: ") + _join(shop, lang) + ".")
    if notes:
        n = len(notes)
        if lang == "de":
            parts.append("Du hast eine Notiz." if n == 1 else f"Du hast {n} Notizen.")
        else:
            parts.append("You have one note." if n == 1 else f"You have {n} notes.")
    return " ".join(parts)
