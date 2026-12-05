"""Turn one spoken or typed sentence into Tagesstart entries - deterministic, no LLM.

The same sentence always gives the same entries; nothing leaves the machine. German first,
English understood. What it knows:

=====================================================  ==========================================
Sentence                                               Result
=====================================================  ==========================================
"Erinnere mich morgen um neun an den Zahnarzt"         reminder "Zahnarzt", tomorrow 09:00
"Erinnere mich heute um halb drei, dass ich Oma anrufe" reminder "Oma anrufe(n)", today 14:30
"Remind me tomorrow at 9 to call the dentist"          reminder "Call the dentist", tomorrow 09:00
"Einkaufsliste: Milch, Brot und Eier"                  three shopping entries
"Kaufe Hafermilch" / "Setz Kaffee auf die Einkaufsliste"  shopping entry
"Ziel: 30 Minuten spazieren" / "Mein Ziel heute ..."  goal
"Notiz: ..." / "Notiere ..." / "Merke dir ..."         note
anything else                                          a note with the whole sentence
=====================================================  ==========================================

Times: "um 9", "um 9:30", "um 9.30 Uhr", "um neun", "um halb zehn" (09:30), "um 18 Uhr",
"um 7 abends" (19:00), "at 9", "at 7pm". Days: heute, morgen, übermorgen, am <Wochentag>,
today, tomorrow, on <weekday>. A time without a day is today when it is still ahead, else
tomorrow; a day without a time is 09:00. "am Morgen"/"morgens" means in the morning, not
tomorrow.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, time, timedelta
from typing import List, Optional

from .textsafe import InputError, clean_command, clean_title

KINDS = ("goal", "shopping", "reminder", "note")

_NUM_WORDS = {
    "null": 0, "eins": 1, "ein": 1, "eine": 1, "einer": 1, "zwei": 2, "drei": 3, "vier": 4, "fünf": 5, "fuenf": 5,
    "sechs": 6, "sieben": 7, "acht": 8, "neun": 9, "zehn": 10, "elf": 11, "zwölf": 12, "zwoelf": 12,
    "dreizehn": 13, "vierzehn": 14, "fünfzehn": 15, "fuenfzehn": 15, "sechzehn": 16, "siebzehn": 17,
    "achtzehn": 18, "neunzehn": 19, "zwanzig": 20, "einundzwanzig": 21, "zweiundzwanzig": 22,
    "dreiundzwanzig": 23,
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
    "ten": 10, "eleven": 11, "twelve": 12,
}
_NUM = r"(\d{1,2}|" + "|".join(sorted(_NUM_WORDS, key=len, reverse=True)) + r")"

_WEEKDAYS = {
    "montag": 0, "dienstag": 1, "mittwoch": 2, "donnerstag": 3, "freitag": 4, "samstag": 5, "sonnabend": 5,
    "sonntag": 6, "monday": 0, "tuesday": 1, "wednesday": 2, "thursday": 3, "friday": 4, "saturday": 5,
    "sunday": 6,
}

_REMIND = re.compile(r"^(?:bitte\s+)?(?:erinnere?|erinner)\s+mich\b[\s,:]*(?P<rest>.*)$|^(?:please\s+)?remind\s+me\b[\s,:]*(?P<rest_en>.*)$",
                     re.IGNORECASE)
_SHOP_LIST = re.compile(r"^(?:auf\s+die\s+)?(?:einkaufsliste|einkaufen|einkauf|shopping\s*list|shopping|groceries)\s*[:\-]\s*(?P<items>.+)$",
                        re.IGNORECASE)
_SHOP_PUT = re.compile(r"^(?:bitte\s+)?(?:setze?|setz|schreib(?:e)?|pack(?:e)?|füge?|fuege?|nimm|add|put)\s+(?P<items>.+?)\s+"
                       r"(?:auf|zur|zu\s+der|in\s+die|to|on)\s+(?:die\s+|meine\s+|the\s+|my\s+)?(?:einkaufsliste|shopping\s*list)"
                       r"(?:\s+(?:hinzu|dazu))?\s*$", re.IGNORECASE)
_SHOP_BUY = re.compile(r"^(?:bitte\s+)?(?:ich\s+muss\s+)?(?:kaufe?n?|kauf|buy)\s+(?P<items>.+?)(?:\s+kaufen)?$", re.IGNORECASE)
_GOAL = re.compile(r"^(?:(?:mein|das)\s+)?(?:tages)?ziel(?:\s+(?:für\s+)?heute|\s+des\s+tages)?\s*[:\-]?\s+(?P<t>.+)$"
                   r"|^(?:today'?s\s+|my\s+|daily\s+)?goal(?:\s+for\s+today|\s+today)?\s*[:\-]?\s+(?P<t_en>.+)$",
                   re.IGNORECASE)
_NOTE = re.compile(r"^(?:notiz|notiere(?:\s+dir)?|notier(?:\s+dir)?|merke?\s+dir|merk\s+dir|note|take\s+a\s+note)\s*[:\-]?\s+(?P<t>.+)$",
                   re.IGNORECASE)


@dataclass(frozen=True)
class Parsed:
    kind: str
    title: str
    due: Optional[datetime] = None          # timezone-aware when set


@dataclass(frozen=True)
class Result:
    entries: List[Parsed]
    understood: bool                        # False: the sentence was kept as a plain note


def _num(tok: str) -> int:
    tok = tok.lower()
    return int(tok) if tok.isdigit() else _NUM_WORDS[tok]


def _split_items(text: str) -> List[str]:
    parts = re.split(r"\s*(?:,|;|\bund\b|\band\b|\bsowie\b|&|\+)\s*", text, flags=re.IGNORECASE)
    out = []
    for p in parts:
        p = p.strip(" .!")
        if p:
            out.append(clean_title(p[:1].upper() + p[1:]))
    if not out:
        raise InputError("Die Einkaufsliste braucht mindestens einen Artikel.")
    if len(out) > 20:
        raise InputError("Höchstens 20 Artikel auf einmal.")
    return out


def _extract_time(rest: str):
    """Return (rest_without_time, hour, minute) or (rest, None, None)."""
    m = re.search(r"\b(?:um|gegen|at|by)\s+halb\s+" + _NUM + r"(?:\s+uhr)?\b", rest, re.IGNORECASE)
    if m:
        h = (_num(m.group(1)) - 1) % 24
        return rest[:m.start()] + " " + rest[m.end():], h, 30, m.group(0)
    m = re.search(r"\b(?:um|gegen|at|by)\s+" + _NUM + r"(?:\s*[:.]\s*(\d{2}))?\s*(?:uhr)?\s*(am|pm|a\.m\.|p\.m\.)?",
                  rest, re.IGNORECASE)
    if m:
        h = _num(m.group(1))
        mi = int(m.group(2)) if m.group(2) else 0
        ampm = (m.group(3) or "").lower().replace(".", "")
        if ampm == "pm" and h < 12:
            h += 12
        if ampm == "am" and h == 12:
            h = 0
        if h > 23 or mi > 59:
            raise InputError("Diese Uhrzeit gibt es nicht.")
        return rest[:m.start()] + " " + rest[m.end():], h, mi, m.group(0)
    return rest, None, None, ""


def _extract_day(rest: str, today):
    """Return (rest_without_day, date or None)."""
    pats = [
        (r"\bübermorgen\b|\buebermorgen\b|\bday\s+after\s+tomorrow\b", 2),
        (r"(?<!\bam\s)(?<!\bheute\s)\bmorgen\b(?!\s*früh)|\btomorrow\b", 1),
        (r"\bmorgen\s+früh\b", 1),
        (r"\bheute\b|\btoday\b", 0),
    ]
    for pat, delta in pats:
        m = re.search(pat, rest, re.IGNORECASE)
        if m:
            return rest[:m.start()] + " " + rest[m.end():], today + timedelta(days=delta)
    m = re.search(r"\b(?:am|on|next|nächsten|naechsten)\s+(" + "|".join(_WEEKDAYS) + r")\b", rest, re.IGNORECASE)
    if m:
        wd = _WEEKDAYS[m.group(1).lower()]
        delta = (wd - today.weekday()) % 7 or 7
        return rest[:m.start()] + " " + rest[m.end():], today + timedelta(days=delta)
    return rest, None


def _part_of_day(rest: str):
    m = re.search(r"\b(abends|am\s+abend|nachmittags|am\s+nachmittag|in\s+the\s+evening|in\s+the\s+afternoon|tonight)\b",
                  rest, re.IGNORECASE)
    if m:
        return rest[:m.start()] + " " + rest[m.end():], True
    m = re.search(r"\b(morgens|am\s+morgen|vormittags|am\s+vormittag|in\s+the\s+morning)\b", rest, re.IGNORECASE)
    if m:
        return rest[:m.start()] + " " + rest[m.end():], False
    return rest, None


def _subject(rest: str) -> str:
    s = " ".join(rest.split()).strip(" ,.;:!?")
    s = re.sub(r"^(?:bitte|please)\s+", "", s, flags=re.IGNORECASE)
    for pat in (r"^(?:,\s*)?(?:dass|daran,?\s+dass|daran)\s+(?:ich\s+)?(.+)$",
                r"^an\s+(?:den|die|das|dem|meinen|meine|mein|meinem)\s+(.+)$",
                r"^an\s+(.+)$",
                r"^(?:zu|zum|zur)\s+(.+)$",
                r"^(?:to|about|that\s+i|that)\s+(.+)$"):
        m = re.match(pat, s, re.IGNORECASE)
        if m:
            s = m.group(1)
            break
    s = re.sub(r"\s+(?:zu\s+)?(?:erinnern|denken)$", "", s, flags=re.IGNORECASE).strip(" ,.;:!?")
    if not s:
        raise InputError("Woran soll ich dich erinnern? Zum Beispiel: Erinnere mich morgen um neun an den Zahnarzt.")
    return clean_title(s[:1].upper() + s[1:])


def _reminder(rest: str, now: datetime) -> Parsed:
    rest, h, mi, token = _extract_time(rest)
    rest, day = _extract_day(rest, now.date())
    rest, evening = _part_of_day(rest)
    if h is not None and evening is True and h < 12:
        h += 12
    # "um halb drei", "um 4" without a part of the day: in everyday speech that is the afternoon,
    # nobody sets a reminder for 04:00 by saying "um vier"; an explicit "am"/"morgens" keeps it early
    explicit_am = bool(re.search(r"\b(?:am|a\.m\.)$", token.strip(), re.IGNORECASE))
    if h is not None and evening is None and 1 <= h <= 6 and not explicit_am:
        h += 12
    title = _subject(rest)
    if h is None and day is None:
        return Parsed("reminder", title, None)
    if h is None:
        h, mi = (18, 0) if evening else (9, 0)
    if day is None:
        cand = now.replace(hour=h, minute=mi, second=0, microsecond=0)
        day = now.date() if cand > now else now.date() + timedelta(days=1)
    due = datetime.combine(day, time(h, mi), tzinfo=now.tzinfo)
    return Parsed("reminder", title, due)


def parse_command(raw: object, now: datetime) -> Result:
    """Parse one sentence. ``now`` must be timezone-aware (the person's local time)."""
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    text = clean_command(raw)
    m = _REMIND.match(text)
    if m:
        rest = m.group("rest") if m.group("rest") is not None else (m.group("rest_en") or "")
        return Result([_reminder(rest, now)], True)
    for pat in (_SHOP_LIST, _SHOP_PUT):
        m = pat.match(text)
        if m:
            return Result([Parsed("shopping", t) for t in _split_items(m.group("items"))], True)
    m = _GOAL.match(text)
    if m:
        return Result([Parsed("goal", clean_title((m.group("t") or m.group("t_en")).strip(" .")))], True)
    m = _NOTE.match(text)
    if m:
        return Result([Parsed("note", clean_title(m.group("t").strip()))], True)
    m = _SHOP_BUY.match(text)
    if m:
        return Result([Parsed("shopping", t) for t in _split_items(m.group("items"))], True)
    return Result([Parsed("note", clean_title(text))], False)
