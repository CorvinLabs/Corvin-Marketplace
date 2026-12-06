"""Turn one spoken or typed sentence into Daily Start entries - deterministic, no LLM.

The same sentence always gives the same entries; nothing leaves the machine. English and German. What it knows:

=====================================================  ==========================================
Sentence                                               Result
=====================================================  ==========================================
"Remind me tomorrow at 9 to call the dentist"          reminder "Call the dentist", tomorrow 09:00
"Erinnere mich morgen um neun an den Zahnarzt"         reminder "Zahnarzt", tomorrow 09:00
"Erinnere mich heute um halb drei, dass ich Oma anrufe" reminder "Oma anrufe", today 14:30
"In 2 hours call mum" / "Tomorrow at noon lunch"       reminder (a sentence that STARTS with a time)
"Einkaufsliste: Milch, Brot und Eier"                  three shopping entries
"Kaufe Hafermilch" / "Setz Kaffee auf die Einkaufsliste"  shopping entry
"Ziel: 30 Minuten spazieren" / "Mein Ziel heute ..."  goal
"Notiz: ..." / "Notiere ..." / "Merke dir ..."         note
anything else                                          a note with the whole sentence, ``understood=False``
=====================================================  ==========================================

Times of day: "um 9", "um 9:30", "um 9.30 Uhr", "9 Uhr", "um neun", "um halb zehn" (09:30), "um viertel nach neun"
(09:15), "um viertel vor zehn" / "dreiviertel zehn" (09:45), "viertel zehn" (09:15), "zehn nach neun" (09:10), "um 18 Uhr",
"um 7 abends" (19:00), "mittags" / "am Mittag" (12:00), "Mitternacht"; "at 9", "at 7pm", "3pm", "9:30", "at noon",
"at midnight", "at half past nine", "at quarter past nine", "at quarter to ten", "at ten past nine".

Relative: "in 2 hours", "in 30 minutes", "in an hour", "in half an hour", "in 3 days", "in a week"; "in 2 Stunden",
"in 10 Minuten", "in einer Stunde", "in einer halben Stunde", "in einer Viertelstunde", "in 3 Tagen", "in einer Woche" -
counted in real time from now (a daylight-saving change in between is respected).

Days: heute, morgen, übermorgen, am/nächsten/kommenden <Wochentag>; today, tomorrow, day after tomorrow, on/next/this
<weekday>, and a bare weekday right before a time ("Friday 3pm") or at the start ("Friday at 3 ..."). A time without a day
is today when it is still ahead, else tomorrow; "midnight" without a day is the coming midnight (with a day it is
ambiguous and not guessed).

Parts of the day and their DEFAULT hours when no time is given (documented, tested):
morning / morgens / vormittags / "morgen früh" 09:00 - noon / mittags 12:00 - afternoon / nachmittags 15:00 -
evening / abends / tonight 18:00 - night / nachts 21:00. A day without a time and without a part of the day is 09:00.
With a time, a part of the day picks the half of the day: "um 7 abends" 19:00, "at 9 tonight" 21:00, "um 2 nachts" 02:00,
"um 11 nachts" 23:00, "um 1 mittags" 13:00, "um 7 morgens" 07:00. Without one, 1-6 o'clock means the afternoon ("um halb
drei" 14:30, "um 4" 16:00) - nobody sets a reminder for 04:00 by saying "um vier".

German "am" before a day or part of the day ("um 9 am Montag") is a preposition, never "a.m."; "5am"/"5 am" is. After
English "at"/"by" a number is a time only when a time-like word or the end follows ("at nine about ...", never "look at two
options"). Number words end at a word boundary ("vier" never matches the start of "viertel").

Nothing is guessed silently: when a reminder sentence still contains a time-like expression the parser did not take
(e.g. "at quarter-ish nine", two different times, "tomorrow at midnight"), the whole sentence is kept as a note and
``understood`` is False - never a reminder at a wrong time.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from typing import List, Optional, Tuple

from .textsafe import InputError, clean_command, clean_title

KINDS = ("goal", "shopping", "reminder", "note")

_NUM_WORDS = {
    "null": 0, "eins": 1, "ein": 1, "eine": 1, "einer": 1, "zwei": 2, "drei": 3, "vier": 4, "fünf": 5, "fuenf": 5,
    "sechs": 6, "sieben": 7, "acht": 8, "neun": 9, "zehn": 10, "elf": 11, "zwölf": 12, "zwoelf": 12,
    "dreizehn": 13, "vierzehn": 14, "fünfzehn": 15, "fuenfzehn": 15, "sechzehn": 16, "siebzehn": 17,
    "achtzehn": 18, "neunzehn": 19, "zwanzig": 20, "einundzwanzig": 21, "zweiundzwanzig": 22,
    "dreiundzwanzig": 23,
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
    "ten": 10, "eleven": 11, "twelve": 12, "fifteen": 15, "twenty": 20, "twenty-five": 25,
}
_L = r"a-zäöüß"
# A number: digits not followed by another digit, or a whole number word ("vier" never matches inside "viertel" - R2-B7).
_NUM = r"(\d{1,2}(?!\d)|(?:" + "|".join(sorted(_NUM_WORDS, key=len, reverse=True)) + r")(?![" + _L + r"-]))"

_WEEKDAYS = {
    "montag": 0, "dienstag": 1, "mittwoch": 2, "donnerstag": 3, "freitag": 4, "samstag": 5, "sonnabend": 5,
    "sonntag": 6, "monday": 0, "tuesday": 1, "wednesday": 2, "thursday": 3, "friday": 4, "saturday": 5,
    "sunday": 6,
}
_WD = "|".join(_WEEKDAYS)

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


class _NotSure(Exception):
    """The sentence names a time the parser cannot place for certain: keep it as a note, never guess."""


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
        raise InputError("The shopping list needs at least one item.")
    if len(out) > 20:
        raise InputError("At most 20 items at once.")
    return out


def _cut(rest: str, m: "re.Match[str]") -> str:
    return rest[:m.start()] + " " + rest[m.end():]


# German "am" before a day or a part of the day ("um 9 am Montag", "um 3 am Abend") is a preposition, never a meridiem;
# a meridiem is a whole word ("5am", "5 am", "5 a.m."), not the start of one ("at 5 amazing").
_DAYISH = r"(?:" + _WD + r"|morgen|abend|nachmittag|vormittag|mittag|wochenende|\d)"
_MERIDIEM = r"(am(?!\s+" + _DAYISH + r"\b)|pm|a\.m\.|p\.m\.)(?![" + _L + r"])"
# After English "at"/"by" a number is a time only when a time-like word or the end follows: "at nine about the dentist",
# "at 7pm to stretch" - never "look at two options". German "um"/"gegen" + number is always a time.
_EN_AFTER = (r"(?=\s*(?:$|[,.;!?]|(?:to|about|that|for|tomorrow|today|tonight|on|in|and|o'?clock|this|next|please"
             r"|morning|evening|afternoon|at|" + _WD + r")\b))")
_PREP = r"(?:\b(?:um|gegen|at|by|around|ca\.?)\s+)?"

_RELATIVE_UNITS = {"minute": 1, "minuten": 1, "minutes": 1, "min": 1, "mins": 1, "stunde": 60, "stunden": 60,
                   "hour": 60, "hours": 60, "hr": 60, "hrs": 60, "tag": 1440, "tagen": 1440, "tage": 1440, "day": 1440,
                   "days": 1440, "woche": 10080, "wochen": 10080, "week": 10080, "weeks": 10080}
_RELATIVE = re.compile(
    r"\bin\s+(?P<n>\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty|"
    r"forty-five|fifty|einer|einem|eins|ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|zwölf|fünfzehn|zwanzig|"
    r"dreißig|dreissig|vierzig|fünfundvierzig|fünfzig)\s+(?P<u>minuten|minutes|minute|mins|min|stunden|stunde|hours|hour|"
    r"hrs|hr|tagen|tage|tag|days|day|wochen|woche|weeks|week)\b", re.IGNORECASE)
_RELATIVE_WORDS = {"thirty": 30, "forty": 40, "forty-five": 45, "fifty": 50, "dreißig": 30, "dreissig": 30, "vierzig": 40,
                   "fünfundvierzig": 45, "fünfzig": 50, "a": 1, "an": 1, "einem": 1}
_RELATIVE_FIXED = re.compile(
    r"\bin\s+(?:(?P<half>half\s+an\s+hour|einer\s+halben\s+stunde)|(?P<quarter>a\s+quarter\s+of\s+an\s+hour|"
    r"einer\s+viertelstunde)|(?P<oneandhalf>an\s+hour\s+and\s+a\s+half|anderthalb\s+stunden|eineinhalb\s+stunden))\b",
    re.IGNORECASE)


def _extract_relative(rest: str) -> Tuple[str, Optional[timedelta]]:
    m = _RELATIVE_FIXED.search(rest)
    if m:
        mins = 30 if m.group("half") else 15 if m.group("quarter") else 90
        return _cut(rest, m), timedelta(minutes=mins)
    m = _RELATIVE.search(rest)
    if not m:
        return rest, None
    tok = m.group("n").lower()
    n = int(tok) if tok.isdigit() else _RELATIVE_WORDS.get(tok, _NUM_WORDS.get(tok))
    if not n:
        raise _NotSure()
    return _cut(rest, m), timedelta(minutes=n * _RELATIVE_UNITS[m.group("u").lower()])


def _extract_time(rest: str):
    """Return ``(rest_without_time, hour, minute, meridiem, special)`` or ``(rest, None, None, "", None)``.

    ``special`` is "noon"/"midnight" for those words, "derived" for "halb/viertel/quarter ..." forms."""
    # noon / midnight
    m = re.search(_PREP + r"\b(noon|midday|mittags?zeit|midnight|mitternacht)\b", rest, re.IGNORECASE)
    if m and not re.search(r"\bzu\s+$", rest[:m.start()], re.IGNORECASE):
        word = m.group(1).lower()
        if word in ("midnight", "mitternacht"):
            return _cut(rest, m), 0, 0, "", "midnight"
        return _cut(rest, m), 12, 0, "", "noon"
    # quarter / half past / to; viertel / halb / dreiviertel; "zehn nach neun", "ten past nine"
    # (pattern, hour offset, minute, needs "um/at/...") - "halb zwei Brote" and "viertel zwei" need the preposition
    forms = [
        (r"(?:a\s+)?quarter\s+(?:past|after)\s+" + _NUM, 0, 15, False),
        (r"(?:a\s+)?quarter\s+(?:to|before|of)\s+" + _NUM, -1, 45, False),
        (r"half\s+past\s+" + _NUM, 0, 30, False),
        (r"viertel\s+nach\s+" + _NUM, 0, 15, False),
        (r"viertel\s+vor\s+" + _NUM, -1, 45, False),
        (r"(?:drei\s*viertel|dreiviertel)\s+" + _NUM, -1, 45, False),
        (r"viertel\s+" + _NUM, -1, 15, True),
        (r"halb\s+" + _NUM, -1, 30, True),
    ]
    for pat, dh, mi, needs_prep in forms:
        prep = r"\b(?:um|gegen|at|by|around)\s+" if needs_prep else _PREP
        m = re.search(prep + r"\b" + pat + r"(?:\s+uhr)?\b", rest, re.IGNORECASE)
        if m:
            named = _num(m.group(1))
            if not 1 <= named <= 12:
                raise _NotSure()
            return _cut(rest, m), (named + dh) % 24, mi, "", "derived"
    m = re.search(_PREP + r"\b" + _NUM + r"\s+(?:minuten\s+|minutes\s+)?(nach|vor|past|after|to|before)\s+" + _NUM
                  + r"(?:\s+uhr)?\b", rest, re.IGNORECASE)
    if m and m.group(0).lower().startswith(("um", "gegen", "at", "by", "around")):  # "ten to nine people" is no time
        mins, named = _num(m.group(1)), _num(m.group(3))
        if not 1 <= mins <= 29 or not 1 <= named <= 12:
            raise _NotSure()
        before = m.group(2).lower() in ("vor", "to", "before")
        return _cut(rest, m), (named - 1) % 24 if before else named, 60 - mins if before else mins, "", "derived"
    # "um 9", "um 9:30 Uhr", "at 7pm", "at nine about ..."
    body = _NUM + r"(?:\s*[:.]\s*(\d{2}))?\s*(?:uhr\b)?\s*(?:" + _MERIDIEM + r")?"
    m = re.search(r"\b(?:um|gegen)\s+" + body, rest, re.IGNORECASE) \
        or re.search(r"\b(?:at|by|around)\s+" + body + _EN_AFTER, rest, re.IGNORECASE)
    if not m:
        # bare forms that are unmistakably a time: "3pm", "5 a.m.", "9 Uhr", "9:30"
        m = (re.search(r"\b(\d{1,2})(?:\s*[:.]\s*(\d{2}))?\s*" + _MERIDIEM, rest, re.IGNORECASE)
             or re.search(r"\b(\d{1,2})(?:\s*[:.]\s*(\d{2}))?\s*uhr\b()", rest, re.IGNORECASE)
             or re.search(r"\b(\d{1,2})\s*:\s*(\d{2})\b()", rest, re.IGNORECASE))
    if m:
        h = _num(m.group(1))
        mi = int(m.group(2)) if m.group(2) else 0
        ampm = (m.group(3) or "").lower().replace(".", "")
        if ampm and not 1 <= h <= 12:
            raise InputError("This time does not exist.")
        if ampm == "pm" and h < 12:
            h += 12
        if ampm == "am" and h == 12:
            h = 0
        if h > 23 or mi > 59:
            raise InputError("This time does not exist.")
        return _cut(rest, m), h, mi, ampm, None
    return rest, None, None, "", None


# a bare weekday counts only right before a time ("Friday 3pm", "Friday at 3") or at the very start ("Friday at ...")
_BARE_WD_BEFORE_TIME = re.compile(r"\b(" + _WD + r")\b(?!['’])(?=\s+(?:at\s+|um\s+|gegen\s+|by\s+)?(?:\d|noon|midday|"
                                  r"midnight|mittag|half|quarter|halb|viertel|dreiviertel|" + "|".join(
                                      w for w in _NUM_WORDS if not w.startswith(("ein", "null"))) + r")\b)",
                                  re.IGNORECASE)
_BARE_WD_START = re.compile(r"^\s*(" + _WD + r")\b(?!['’])", re.IGNORECASE)


def _bare_weekday(rest: str) -> Optional[str]:
    m = _BARE_WD_START.search(rest) or _BARE_WD_BEFORE_TIME.search(rest)
    return m.group(1) if m else None


def _extract_day(rest: str, today, bare: Optional[str] = None):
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
            return _cut(rest, m), today + timedelta(days=delta)
    m = re.search(r"\b(?:am|on|next|this|coming|nächsten|naechsten|kommenden|diesen)\s+(" + _WD + r")\b", rest, re.IGNORECASE)
    if m is None and bare:
        m = re.search(r"\b(" + re.escape(bare) + r")\b", rest, re.IGNORECASE)
    if m:
        wd = _WEEKDAYS[m.group(1).lower()]
        delta = (wd - today.weekday()) % 7 or 7
        return _cut(rest, m), today + timedelta(days=delta)
    return rest, None


#: Default hour of a part of the day when no time is given (documented in the module docstring and the README).
PART_DEFAULT_HOUR = {"morning": 9, "noon": 12, "afternoon": 15, "evening": 18, "night": 21}
_PARTS = [
    ("evening", r"abends|am\s+abend|in\s+the\s+evening|tonight|this\s+evening"),
    ("afternoon", r"nachmittags|am\s+nachmittag|in\s+the\s+afternoon|this\s+afternoon"),
    ("night", r"nachts|in\s+der\s+nacht|at\s+night"),
    ("noon", r"mittags|am\s+mittag"),
    ("morning", r"morgens|am\s+morgen|vormittags|am\s+vormittag|in\s+the\s+morning|this\s+morning"),
]


def _part_of_day(rest: str):
    for key, pat in _PARTS:
        m = re.search(r"\b(?:" + pat + r")\b", rest, re.IGNORECASE)
        if m:
            return _cut(rest, m), key
    return rest, None


# "heute Abend", "morgen Nachmittag", "Montag Abend", "heute Morgen", "tomorrow morning", "Friday night": a day word
# followed by a part of the day. Only right after a day word - "an den Abend mit Anna" keeps its "Abend".
_DAY_THEN_PART = re.compile(r"\b(heute|morgen|übermorgen|uebermorgen|" + _WD + r")\s+(abend|nachmittag|vormittag|mittag|nacht)\b",
                            re.IGNORECASE)
_HEUTE_MORGEN = re.compile(r"\b(heute|" + _WD + r")\s+morgen\b", re.IGNORECASE)
_DAY_FRUEH = re.compile(r"\b(heute|übermorgen|uebermorgen|" + _WD + r")\s+früh\b", re.IGNORECASE)
_DAY_THEN_PART_EN = re.compile(r"\b(today|tomorrow|" + _WD + r")\s+(morning|afternoon|evening|night)\b", re.IGNORECASE)


def _normalise_parts(rest: str) -> str:
    rest = _DAY_THEN_PART.sub(lambda m: f"{m.group(1)} {m.group(2)}s", rest)
    rest = _HEUTE_MORGEN.sub(lambda m: f"{m.group(1)} morgens", rest)
    rest = _DAY_FRUEH.sub(lambda m: f"{m.group(1)} morgens", rest)
    return _DAY_THEN_PART_EN.sub(lambda m: f"{m.group(1)} " + ("at night" if m.group(2).lower() == "night"
                                                               else f"in the {m.group(2)}"), rest)


# Anything time-like still in a reminder's title after parsing means the parser did not take all of it: not guessed.
_RESIDUE = re.compile(
    r"\b(?:noon|midday|midnight|mitternacht|o'?clock|half\s+past|quarter\s+(?:past|to|after|before)|dreiviertel|"
    r"tomorrow|today|tonight|heute|übermorgen|uebermorgen|morgens|abends|nachts|nachmittags|vormittags|mittags)\b"
    r"|\b(?:viertel|halb)\s+(?:nach\s+|vor\s+)?" + _NUM
    + r"|\b\d{1,2}\s*(?:[:.]\s*\d{2}|am|pm|a\.m\.|p\.m\.|h|uhr)\b"
    r"|\bum\s+\d{1,2}\b"
    r"|\bin\s+(?:\d+|an?|einer?|einem)\s+(?:hours?|minutes?|stunden?|minuten?|days?|tagen?|weeks?|wochen?)\b"
    r"|\b(?:in\s+the\s+(?:morning|afternoon|evening)|at\s+night|am\s+(?:abend|morgen|nachmittag|vormittag|mittag))\b",
    re.IGNORECASE)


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
        raise InputError("What should I remind you about? For example: Remind me tomorrow at nine about the dentist.")
    return clean_title(s[:1].upper() + s[1:])


def _reminder(rest: str, now: datetime) -> Tuple[Parsed, bool]:
    """``(reminder, has_time)``; raises :class:`_NotSure` for a time it cannot place for certain."""
    rest = _normalise_parts(rest)
    rest, rel = _extract_relative(rest)
    bare = _bare_weekday(rest)
    rest, h, mi, ampm, special = _extract_time(rest)
    rest, day = _extract_day(rest, now.date(), bare)
    rest, part = _part_of_day(rest)
    title = _subject(rest)
    if _RESIDUE.search(title):
        raise _NotSure()
    if rel is not None:
        if h is not None or day is not None or part is not None:
            raise _NotSure()                      # "tomorrow in 2 hours", "in 2 hours at 9": two answers, none guessed
        base = now.astimezone(timezone.utc).replace(second=0, microsecond=0)
        return Parsed("reminder", title, (base + rel).astimezone(now.tzinfo)), True
    if special == "midnight":
        if day is not None or part is not None:
            raise _NotSure()                      # "tomorrow at midnight": the start or the end of tomorrow?
        day = now.date() + timedelta(days=1)
    elif h is not None and special != "noon":
        if part in ("evening", "afternoon") and h < 12 and ampm != "am":
            h += 12
        elif part == "night" and 6 <= h < 12 and ampm != "am":
            h += 12
        elif part == "noon" and 1 <= h <= 5 and not ampm:
            h += 12
        elif part is None and not ampm and (1 <= h <= 6 or (special == "derived" and h == 0)):
            # "um halb drei", "um 4", "um halb eins": in everyday speech the afternoon; nobody sets a reminder for 04:00 by
            # saying "um vier" - an explicit "am"/"morgens" keeps it early
            h = 12 if h == 0 else h + 12
    elif special == "noon" and part not in (None, "noon"):
        raise _NotSure()                          # "noon in the evening"
    if h is None and day is None and part is None:
        return Parsed("reminder", title, None), False
    has_time = h is not None
    if h is None:
        h, mi = PART_DEFAULT_HOUR.get(part or "morning"), 0
    if day is None:
        cand = datetime.combine(now.date(), time(h, mi), tzinfo=now.tzinfo)
        day = now.date() if cand > now else now.date() + timedelta(days=1)
    due = datetime.combine(day, time(h, mi), tzinfo=now.tzinfo)
    return Parsed("reminder", title, due), has_time


# A sentence that STARTS with a time ("In 2 hours call mum", "Tomorrow at noon lunch", "Morgen um 9 Zahnarzt") is a reminder
# when that time is a time of day or a relative time - a bare day ("Morgen ist ein schöner Tag") is not enough.
_LEADING_TIME = re.compile(r"^(?:in\s+\S+\s+(?:\S+\s+)?\S+|tomorrow|today|tonight|heute|morgen|übermorgen|uebermorgen|at\s|um\s|"
                           r"on\s|am\s|next\s|this\s|nächsten\s|naechsten\s|" + _WD + r")", re.IGNORECASE)


def parse_command(raw: object, now: datetime) -> Result:
    """Parse one sentence. ``now`` must be timezone-aware (the person's local time)."""
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    text = clean_command(raw)
    m = _REMIND.match(text)
    if m:
        rest = m.group("rest") if m.group("rest") is not None else (m.group("rest_en") or "")
        try:
            return Result([_reminder(rest, now)[0]], True)
        except _NotSure:
            return Result([Parsed("note", clean_title(text))], False)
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
    if _LEADING_TIME.match(text):
        try:
            p, has_time = _reminder(text, now)
            if has_time and p.due is not None:
                return Result([p], True)
        except (_NotSure, InputError):
            pass
    return Result([Parsed("note", clean_title(text))], False)
