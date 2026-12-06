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

Times of day: "um 9", "um 9:30", "um 9.30 Uhr", "9 Uhr", "um 18 Uhr 30" / "18 Uhr dreißig" (18:30), "um neun", "um halb
zehn" (09:30), "halb sieben abends" (18:30), "um viertel nach neun" (09:15), "um viertel vor zehn" / "dreiviertel zehn"
(09:45), "viertel zehn" (09:15), "zehn nach neun" (09:10), "um 18 Uhr", "um 7 abends" (19:00), "mittags" / "am Mittag"
(12:00), "Mitternacht"; "at 9", "at 7pm", "3pm", "9:30", "at 6 30pm" (18:30), "at noon", "at midnight", "at half past
nine", "at quarter past nine", "at quarter to ten", "at ten past nine".

Relative: "in 2 hours", "in 30 minutes", "in an hour", "in half an hour", "in 3 days", "in a week", "in 3 hours and 20
minutes"; "in 2 Stunden", "in 10 Minuten", "in einer Stunde", "in einer halben Stunde", "in einer Viertelstunde", "in 3
Tagen", "in einer Woche", "in 2 Stunden und 30 Minuten" - counted in real time from now (a daylight-saving change in
between is respected).

Days: heute, morgen, übermorgen, am/nächsten/kommenden/diesen <Wochentag>; today, tomorrow, (the) day after tomorrow,
on/next/this/coming <weekday>, "next week Tuesday" / "Dienstag nächste Woche" (the Tuesday of next week), and a bare
weekday right before a time ("Friday 3pm") or at the start ("Friday at 3 ..."). Short names: Mon Tue Tues Wed Thu Thur
Thurs Fri Sat Sun and Mo Di Mi Do Fr Sa So - after a day preposition ("on Tue", "am Do") or right before a time ("Mon at
9", "Mo um 9"); "Wed"/"Sat"/"Sun" bare only with a capital, German ones always with a capital, "So" only after "am".
A time without a day is today when it is still ahead, else tomorrow; "midnight" without a day is the coming midnight
(with a day it is ambiguous and not guessed).

Parts of the day and their DEFAULT hours when no time is given (documented, tested):
morning / morgens / vormittags / "morgen früh" 09:00 - noon / mittags 12:00 - afternoon / nachmittags 15:00 -
evening / abends / tonight 18:00 - night / nachts 21:00. A day without a time and without a part of the day is 09:00.
With a time, a part of the day picks the half of the day: "um 7 abends" 19:00, "at 9 tonight" 21:00, "um 2 nachts" 02:00,
"um 11 nachts" 23:00, "um 1 mittags" 13:00, "um 7 morgens" 07:00, "morgen früh um 6" / "um 6 Uhr früh" 06:00. Without
one, 1-6 o'clock means the afternoon ("um halb drei" 14:30, "um 4" 16:00) - nobody sets a reminder for 04:00 by saying
"um vier". "tonight at 1" / "heute Nacht um 1" (0-3 o'clock) is 01:00 after this evening (today while it is still that
night, else tomorrow).

German "am" before a day or part of the day ("um 9 am Montag") is a preposition, never "a.m."; "5am"/"5 am" is. After
English "at"/"by" a number is a time only when a time-like word or the end follows ("at nine about ...", never "look at two
options"). Number words end at a word boundary ("vier" never matches the start of "viertel").

Nothing is guessed silently - rather not understood than wrong (review round 3, R3-B1). The whole sentence is kept as a
note and ``understood`` is False - never a reminder at a wrong time - when:

* a reminder that has a time still has a number (digit or number word) in its title: "at 9 or 10", "at 9 and at 5",
  "30 minutes before the meeting at 3", "at 8 am Montag" ("ein"/"eine"... are articles, not numbers; a reminder WITHOUT a
  time keeps its numbers: "Remind me to look at 2 options");
* a time-like word is left in the title ("at quarter-ish nine", "tomorrow at midnight", "at half nine", "at 9ish",
  "between 9 and 10", "after 9", "in about 10 minutes", "two hours from now", "at 9 UTC" / "9 Uhr MEZ");
* it names a calendar date - dates are not supported ("on the 15th", "am 15.", "24.12.", "12/24", "Dec 24", "Dezember",
  "on the first"), a holiday ("an Silvester", "on Christmas"), an event ("before lunch", "nach dem Mittagessen"), a
  period ("next week", "Ende des Monats", "the weekend"), a repetition ("every Monday", "jeden Montag", "mittwochs",
  "täglich") or a weekday it does not take ("by Friday", "Tuesday or Wednesday", "Friday after next");
* the day is ambiguous: a weekday said on that same weekday ("on Monday" on a Monday - today or in a week?), "next
  Tuesday" when that Tuesday is still in this week, "this Monday" when it is already past, "tomorrow night at 2" (which
  night's early hours?), "tonight at 5" (05:00 or 17:00?);
* the part of the day contradicts the time ("tomorrow afternoon at 9", "um 21 Uhr morgens", "morning at 9pm");
* it is explicitly today and the time has passed ("today at 9" said at 10, "heute um 8", "tonight" said at 22:00 without
  a time): a reminder that can never ring is never stored silently in the past, and "tomorrow" or "pm" would be a guess;
* the time does not exist on the person's clock - the hour skipped when the clocks go forward ("tomorrow at 2:30am" on the
  last Saturday of March in Europe/Berlin; R3-B6). The hour that comes TWICE when the clocks go back is its first
  occurrence (``fold=0``, still summer time: "2:30am" on the last Sunday of October is 02:30+02:00).

The full table of what each of 262 sentences gives is ``tests/parser_table_r3.tsv``.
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
_NUM_RAW = r"(?:\d{1,2}(?!\d)|(?:" + "|".join(sorted(_NUM_WORDS, key=len, reverse=True)) + r")(?![" + _L + r"-]))"
_NUM = "(" + _NUM_RAW + ")"

_WEEKDAYS = {
    "montag": 0, "dienstag": 1, "mittwoch": 2, "donnerstag": 3, "freitag": 4, "samstag": 5, "sonnabend": 5,
    "sonntag": 6, "monday": 0, "tuesday": 1, "wednesday": 2, "thursday": 3, "friday": 4, "saturday": 5,
    "sunday": 6,
}
_WD = "|".join(_WEEKDAYS)
# Short weekday names (R3-B1). English ones that are also words ("wed", "sat", "sun") count bare only when capitalised;
# German ones always need their capital ("Do" Donnerstag, never English "do") and "So" only after a day preposition
# ("so um 9" is "about nine"). A short name counts after a day preposition ("on Tue", "am Mo") or right before a time
# ("Mon at 9", "Mo um 9", "Fri 3pm") - never anywhere else.
_WD_EN_ABBR = {"mon": 0, "tue": 1, "tues": 1, "wed": 2, "weds": 2, "thu": 3, "thur": 3, "thurs": 3, "fri": 4, "sat": 5,
               "sun": 6}
_WD_EN_CAPS_ONLY = frozenset({"wed", "weds", "sat", "sun"})
_WD_DE_ABBR = {"Mo": 0, "Di": 1, "Mi": 2, "Do": 3, "Fr": 4, "Sa": 5, "So": 6}
_WD_PREP_EN = frozenset({"on", "next", "this", "coming"})
_WD_PREP_DE = frozenset({"am", "nächsten", "naechsten", "nächster", "naechster", "nächste", "naechste", "kommenden",
                         "diesen"})
_NEXT_WORDS = frozenset({"next", "nächsten", "naechsten", "nächster", "naechster", "nächste", "naechste"})
_THIS_WORDS = frozenset({"this", "diesen"})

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
_MER = r"(?:am(?!\s+" + _DAYISH + r"\b)|pm|a\.m\.|p\.m\.)(?![" + _L + r"])"
_MERIDIEM = "(" + _MER + ")"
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
    n = _rel_count(m.group("n"))
    unit = _RELATIVE_UNITS[m.group("u").lower()]
    total = n * unit
    # "in 3 hours and 20 minutes", "in 2 Stunden und 30 Minuten", "in 1 hour 30 minutes": a second, SMALLER unit right
    # after the first one is added (R3-B1: it was dropped and the reminder came 20 minutes early)
    m2 = _RELATIVE_MORE.match(rest, m.end())
    end = m.end()
    if m2:
        unit2 = _RELATIVE_UNITS[m2.group("u").lower()]
        if unit2 >= unit:
            raise _NotSure()                      # "in 2 minutes and 3 hours": not a sum anybody says
        total += _rel_count(m2.group("n")) * unit2
        end = m2.end()
    return rest[:m.start()] + " " + rest[end:], timedelta(minutes=total)


_RELATIVE_MORE = re.compile(
    r"\s*(?:,\s*)?(?:(?:and|und)\s+)?(?P<n>\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|"
    r"twenty|thirty|forty|forty-five|fifty|einer|einem|eins|ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|zwölf|"
    r"fünfzehn|zwanzig|dreißig|dreissig|vierzig|fünfundvierzig|fünfzig)\s+(?P<u>minuten|minutes|minute|mins|min|stunden|"
    r"stunde|hours|hour|hrs|hr|tagen|tage|tag|days|day)\b", re.IGNORECASE)


def _rel_count(tok: str) -> int:
    tok = tok.lower()
    n = int(tok) if tok.isdigit() else _RELATIVE_WORDS.get(tok, _NUM_WORDS.get(tok))
    if not n:
        raise _NotSure()
    return n


# Minutes said after "Uhr": "18 Uhr 30", "18 Uhr dreißig" (R3-B1: the minutes stayed in the title and the reminder came at
# 18:00). Only two digits or a minute word, and only before a word that ends the time - "um 9 Uhr 2 Brote" is no 09:02.
_MIN_WORDS = {"fünf": 5, "fuenf": 5, "zehn": 10, "fünfzehn": 15, "fuenfzehn": 15, "zwanzig": 20, "fünfundzwanzig": 25,
              "fuenfundzwanzig": 25, "dreißig": 30, "dreissig": 30, "fünfunddreißig": 35, "fuenfunddreissig": 35,
              "vierzig": 40, "fünfundvierzig": 45, "fuenfundvierzig": 45, "fünfzig": 50, "fuenfzig": 50,
              "fünfundfünfzig": 55, "fuenfundfuenfzig": 55}
_UHR_MIN = (r"(?:\s+(?P<m3>\d{2}|" + "|".join(sorted(_MIN_WORDS, key=len, reverse=True)) + r")(?![" + _L + r"\d-])"
            r"(?=\s*(?:$|[,.;!?]|(?:an|am|um|zu|zum|zur|dass|daran|für|fuer|heute|morgen|übermorgen|uebermorgen|abends|"
            r"morgens|nachts|nachmittags|vormittags|mittags|früh|bitte|und|to|about)\b)))?")
_BODY = (r"(?P<h>" + _NUM_RAW + r")(?:\s*[:.]\s*(?P<m>\d{2})(?!\d)|\s+(?P<m2>\d{2})(?=\s*" + _MER + r"))?"
         r"(?:\s*uhr\b" + _UHR_MIN + r")?\s*(?P<ap>" + _MER + r")?")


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
        if m is None and needs_prep:
            # "halb sieben abends", "viertel zehn Uhr": without "um" only right before "Uhr" or a part of the day
            m = re.search(r"\b" + pat + r"(?=\s+(?:uhr|abends|morgens|nachts|nachmittags|vormittags|mittags|früh)\b)"
                          r"(?:\s+uhr)?", rest, re.IGNORECASE)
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
    # "um 9", "um 9:30 Uhr", "um 18 Uhr 30", "at 7pm", "at 6 30pm", "at nine about ..."
    m = re.search(r"\b(?:um|gegen)\s+" + _BODY, rest, re.IGNORECASE) \
        or re.search(r"\b(?:at|by|around)\s+" + _BODY + _EN_AFTER, rest, re.IGNORECASE)
    if not m:
        # bare forms that are unmistakably a time: "3pm", "5 a.m.", "9 Uhr", "9:30" - with the "at"/"um" in front of them
        # when there is one ("Next Monday at 8:15 standup" was titled "At standup")
        pre = r"(?:\b(?:um|gegen|at|by|around)\s+)?"
        m = (re.search(pre + r"\b(?P<h>\d{1,2})(?:\s*[:.]\s*(?P<m>\d{2})|\s+(?P<m2>\d{2})(?=\s*" + _MER + r"))?\s*(?P<ap>"
                       + _MER + r")", rest, re.IGNORECASE)
             or re.search(pre + r"\b(?P<h>\d{1,2})(?:\s*[:.]\s*(?P<m>\d{2}))?\s*uhr\b" + _UHR_MIN, rest, re.IGNORECASE)
             or re.search(pre + r"\b(?P<h>\d{1,2})\s*:\s*(?P<m>\d{2})\b", rest, re.IGNORECASE))
    if m:
        g = m.groupdict()
        h = _num(g["h"])
        mins = g.get("m") or g.get("m2") or g.get("m3")
        mi = (int(mins) if mins.isdigit() else _MIN_WORDS[mins.lower()]) if mins else 0
        ampm = (g.get("ap") or "").lower().replace(".", "")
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


# ── days ─────────────────────────────────────────────────────────────────────

_NUMWORD_TIME = "|".join(w for w in _NUM_WORDS if not w.startswith(("ein", "null")))
# what makes a bare weekday a day: a time right after it ("Friday 3pm", "Friday at 3", "Freitag um 3")
_TIME_AHEAD_ANY = re.compile(r"\s*,?\s*(?:(?:at|by|around|um|gegen)\s+)?(?:\d|(?:noon|midday|midnight|mittag|half|quarter|"
                             r"halb|viertel|dreiviertel|" + _NUMWORD_TIME + r")\b)", re.IGNORECASE)
_TIME_AHEAD_EN = re.compile(r"\s*,?\s*(?:(?:at|by|around)\s+)?(?:\d|(?:noon|midday|midnight|half|quarter|"
                            + _NUMWORD_TIME + r")\b)", re.IGNORECASE)
_TIME_AHEAD_DE = re.compile(r"\s*,?\s*(?:(?:um|gegen)\s+)?(?:\d|(?:mittag|halb|viertel|dreiviertel|" + _NUMWORD_TIME
                            + r")\b)", re.IGNORECASE)
_PREP_BEFORE = re.compile(r"\b(on|next|this|coming|am|nächsten|naechsten|nächster|naechster|nächste|naechste|kommenden|"
                          r"diesen)\s+$", re.IGNORECASE)
_WORD = re.compile(r"(?<![\w'’-])([A-Za-zÄÖÜäöüß]+)(\.)?(?![\w'’-])")


def _find_weekday(rest: str):
    """The weekday the sentence names, as ``(start, end, weekday, preposition)`` - or None.

    A full name counts after a day preposition, right before a time, or at the very start; a short one only after a day
    preposition or right before a time (see ``_WD_EN_ABBR``)."""
    for m in _WORD.finditer(rest):
        tok, low = m.group(1), m.group(1).lower()
        before, after = rest[:m.start()], rest[m.end():]
        pm = _PREP_BEFORE.search(before)
        prep = pm.group(1).lower() if pm else None
        start = pm.start() if pm else m.start()
        if low in _WEEKDAYS:
            if m.group(2):
                continue                                           # "Friday." ends a sentence, it is no "Fri."
            if prep or _TIME_AHEAD_ANY.match(after) or not before.strip():
                return start, m.end(), _WEEKDAYS[low], prep
        elif low in _WD_EN_ABBR:
            if low in _WD_EN_CAPS_ONLY and not tok[:1].isupper() and prep not in _WD_PREP_EN:
                continue
            if prep in _WD_PREP_EN or _TIME_AHEAD_EN.match(after):
                return (start if prep in _WD_PREP_EN else m.start()), m.end(), _WD_EN_ABBR[low], \
                    (prep if prep in _WD_PREP_EN else None)
        elif tok in _WD_DE_ABBR:
            if prep in _WD_PREP_DE or (tok != "So" and _TIME_AHEAD_DE.match(after)):
                return (start if prep in _WD_PREP_DE else m.start()), m.end(), _WD_DE_ABBR[tok], \
                    (prep if prep in _WD_PREP_DE else None)
    return None


# "next week Monday", "Monday next week", "nächste Woche Montag": the weekday IN the next calendar week
_NEXT_WEEK = r"(?:next\s+week|(?:nächste|naechste|kommende)[nr]?\s+woche)"
_NEXT_WEEK_WD = re.compile(r"\b" + _NEXT_WEEK + r"\s+(?:on\s+|am\s+)?(" + _WD + r")\b(?!['’])|\b(?:on\s+|am\s+)?(" + _WD
                           + r")\s+(?:in\s+der\s+)?" + _NEXT_WEEK + r"\b", re.IGNORECASE)


def _extract_weekday(rest: str, today):
    """Return ``(rest_without_weekday, date or None)``; raises :class:`_NotSure` for a weekday that has two readings."""
    m = _NEXT_WEEK_WD.search(rest)
    if m:
        wd = _WEEKDAYS[(m.group(1) or m.group(2)).lower()]
        return _cut(rest, m), today + timedelta(days=7 - today.weekday() + wd)
    found = _find_weekday(rest)
    if found is None:
        return rest, None
    start, end, wd, prep = found
    delta = (wd - today.weekday()) % 7
    if delta == 0:
        if prep not in _NEXT_WORDS and prep not in ("coming", "kommenden"):
            raise _NotSure()                    # "on Monday" said on a Monday: today or in a week?
        delta = 7
    elif prep in _NEXT_WORDS and today.weekday() + delta <= 6:
        raise _NotSure()                        # "next Tuesday" said on a Monday: tomorrow or in eight days?
    elif prep in _THIS_WORDS and today.weekday() + delta > 6:
        raise _NotSure()                        # "this Monday" said on a Wednesday: the one gone or the one coming?
    return rest[:start] + " " + rest[end:], today + timedelta(days=delta)


def _extract_day(rest: str, today):
    """Return ``(rest_without_day, date or None, explicit_today)`` for heute / morgen / übermorgen / today / tomorrow."""
    pats = [
        (r"\bübermorgen\b|\buebermorgen\b|\b(?:the\s+)?day\s+after\s+tomorrow\b", 2),
        (r"(?<!\bam\s)(?<!\bheute\s)\bmorgen\b(?!\s*früh)|\btomorrow\b", 1),
        (r"\bmorgen\s+früh\b", 1),
        (r"\bheute\b|\btoday\b", 0),
    ]
    for pat, delta in pats:
        m = re.search(pat, rest, re.IGNORECASE)
        if m:
            return _cut(rest, m), today + timedelta(days=delta), delta == 0
    return rest, None, False


#: Default hour of a part of the day when no time is given (documented in the module docstring and the README).
PART_DEFAULT_HOUR = {"morning": 9, "noon": 12, "afternoon": 15, "evening": 18, "night": 21}
_PARTS = [
    ("evening", r"abends|am\s+abend|in\s+the\s+evening|tonight|this\s+evening"),
    ("afternoon", r"nachmittags|am\s+nachmittag|in\s+the\s+afternoon|this\s+afternoon"),
    ("night", r"nachts|in\s+der\s+nacht|at\s+night|in\s+the\s+night|during\s+the\s+night"),
    ("noon", r"mittags|am\s+mittag"),
    ("morning", r"morgens|am\s+morgen|vormittags|am\s+vormittag|in\s+the\s+morning|this\s+morning"),
]
# the hours a part of the day can name: a time outside them contradicts it and is not guessed (R3-B1)
_PART_HOURS = {"morning": lambda h: 0 <= h <= 11, "noon": lambda h: 11 <= h <= 14, "afternoon": lambda h: 12 <= h <= 18,
               "evening": lambda h: 17 <= h <= 23, "night": lambda h: h >= 20 or h <= 5}
# "tonight", "this evening", "heute Nacht" ...: a part of TODAY - when it is already over, never silently tomorrow
_THIS_PART = re.compile(r"\b(?:tonight|this\s+(?:morning|afternoon|evening|night))\b", re.IGNORECASE)
# "tonight at 1", "heute Nacht um 1": the early hours after this evening, never 13:00 and never 01:00 of today (R3-B1)
_TONIGHT = re.compile(r"\b(?:tonight|this\s+night|heute\s+nacht)\b", re.IGNORECASE)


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
    # "morgen früh um 6", "um 6 Uhr früh": the morning - "um 6" alone would be 18:00 (R3-B1)
    rest = re.sub(r"\bmorgen\s+früh\b", "morgen morgens", rest, flags=re.IGNORECASE)
    rest = re.sub(r"(\d|\buhr)\s+früh\b", r"\1 morgens", rest, flags=re.IGNORECASE)
    return _DAY_THEN_PART_EN.sub(lambda m: f"{m.group(1)} " + ("at night" if m.group(2).lower() == "night"
                                                               else f"in the {m.group(2)}"), rest)


# ── what the parser does NOT take: the sentence is kept as a note (R3-B1: rather not understood than silently wrong) ──

# A calendar date in any form: "15th", "am 15.", "24.12.", "12/24", "2026-12-24", "Dec 24", "24 December", "Dezember".
# Dates are not supported - a reminder that names one is never set on another day.
_MONTHS_FULL = (r"januar|jänner|jaenner|februar|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember|"
                r"january|february|june|july|october|december")
_MONTHS_ANY = _MONTHS_FULL + r"|jan|feb|mar|march|apr|may|jun|jul|aug|sep|sept|oct|okt|nov|dec|dez"
_DATE = re.compile(
    r"\b\d{1,2}\s*(?:st|nd|rd|th)\b"
    r"|\b\d{4}-\d{1,2}-\d{1,2}\b"
    r"|\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b"
    r"|\b(?:am|zum|den|dem|vom|ab\s+dem|bis\s+zum)\s+\d{1,2}\.(?!\d)"
    r"|\b(?:" + _MONTHS_FULL + r")\b"
    r"|\b(?:" + _MONTHS_ANY + r")\.?\s+\d"
    r"|\b\d{1,2}\.?\s+(?:of\s+)?(?:" + _MONTHS_ANY + r")\b"
    r"|\b(?:the|am|zum|den|on)\s+(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|"
    r"\w+teenth|twentieth|twenty-\w+|thirtieth|thirty-first|ersten|zweiten|dritten|vierten|fünften|fuenften|sechsten|"
    r"siebten|siebenten|achten|neunten|zehnten|elften|zwölften|zwoelften|\w+zehnten|zwanzigsten|\w+zwanzigsten|"
    r"dreißigsten|dreissigsten|einunddreißigsten|einunddreissigsten)\b",
    re.IGNORECASE)
_DOTTED_DATE = re.compile(r"\b(\d{1,2})\.(\d{1,2})\.(?:\d{2,4})?")


def _names_a_date(rest: str) -> bool:
    if _DATE.search(rest):
        return True
    return any(1 <= int(m.group(1)) <= 31 and 1 <= int(m.group(2)) <= 12 for m in _DOTTED_DATE.finditer(rest))


# Anything time-like still in a reminder's title after parsing means the parser did not take all of it: not guessed.
_RESIDUE = re.compile(
    r"\b(?:noon|midday|midnight|mitternacht|o'?clock|half\s+past|quarter\s+(?:past|to|after|before)|dreiviertel|"
    r"tomorrow|today|tonight|heute|übermorgen|uebermorgen|morgens|abends|nachts|nachmittags|vormittags|mittags)\b"
    r"|\b(?:viertel|halb)\s+(?:nach\s+|vor\s+)?" + _NUM
    + r"|\b\d{1,2}\s*(?:[:.]\s*\d{2}|am|pm|a\.m\.|p\.m\.|h|uhr)\b"
    r"|\bum\s+\d{1,2}\b"
    r"|\bin\s+(?:\d+(?:[.,]\d+)?|an?|einer?|einem|half|a\s+few|a\s+couple\s+of|ein\s+paar|einigen|wenigen|several)\s+"
    r"(?:hours?|minutes?|mins?|stunden?|minuten?|days?|tagen?|weeks?|wochen?|months?|monaten?)\b"
    r"|\b(?:in\s+the\s+(?:morning|afternoon|evening)|at\s+night|am\s+(?:abend|morgen|nachmittag|vormittag|mittag))\b"
    # a repeating reminder is not supported - a single one would be silently wrong
    r"|\b(?:every|each|jeden|jede|jedes|täglich|taeglich|daily|weekly|wöchentlich|woechentlich|monthly|monatlich|hourly|"
    r"stündlich|stuendlich|weekdays|werktags)\b"
    # a period without a day: next week, the weekend, the end of the month
    r"|\b(?:next|this|coming)\s+(?:week|month|year|weekend)\b"
    r"|\b(?:nächste|naechste|nächsten|naechsten|kommende|kommenden|diese|dieses|diesem)\s+(?:woche|monat|monats|jahr|"
    r"wochenende)\b|\bend\s+of\s+(?:the\s+)?(?:day|week|month|year)\b|\bende\s+(?:des|der|dieser|diesen|nächster|"
    r"naechster)\b|\b(?:weekend|wochenende)\b"
    # a weekday that was not taken: a second one, "by Friday", "jeden Montag"
    r"|\b(?:" + _WD + r")\b(?!['’])"
    r"|\b(?:on|next|this|by|until|till|or|and|am|bis|oder|und|nächsten|kommenden)\s+(?-i:Mon|Tue|Tues|Wed|Thu|Thur|Thurs|"
    r"Fri|Sat|Sun|Mo|Di|Mi|Do|Fr|Sa|So)\b"
    # a weekly habit ("mittwochs", "on Wednesdays"), "Friday after next", "übernächsten", "in 10 minutes or so", a time
    # zone ("9 Uhr MEZ", "9 UTC" - the person's zone is the browser's), a span ("in 2 oder 3 Stunden", "2 days from now")
    r"|\b(?:montags|dienstags|mittwochs|donnerstags|freitags|samstags|sonntags|mondays|tuesdays|wednesdays|thursdays|"
    r"fridays|saturdays|sundays)\b|\bafter\s+next\b|\bübernächste[nrm]?\b|\buebernaechste[nrm]?\b|\b(?:or|oder)\s+so\b|\bfrom\s+now\b|\bab\s+jetzt\b"
    r"|\b(?:utc|gmt|cet|cest|mez|mesz|est|edt|cst|cdt|mst|mdt|pst|pdt|bst)\b|\btime\s*zone\b|\bzeitzone\b"
    r"|(?:\d+|\b(?:" + _NUMWORD_TIME + r"|an?|einer?|einem))\s+(?:hours?|minutes?|mins?|days?|weeks?|stunden?|minuten?|tagen?|"
    r"tage|wochen?)\b(?!-)"
    r"|\b(?:after|before|until|till|bis|vor|nach|ab|from|than)\s+\d{1,2}(?:[:.]\d{2})?(?![\d.,])"
    # "Remind me 7 to wake up", "at half nine", "at 7 30", "between 9 and 10", "at 9ish": a number where the time would be
    r"|^\d{1,2}\s+(?:to|an|about|that|dass|zu)\b|\b\d{1,2}\s*-?\s*ish\b"
    r"|^(?:at|um|around|gegen|between|zwischen|by|from|ab|about|ca\.?)\s+(?:about\s+|ca\.?\s+|etwa\s+|half\s+|quarter\s+)?"
    r"(?:\d|(?:" + _NUMWORD_TIME + r")(?![" + _L + r"]))",
    re.IGNORECASE)
# Checked on the WHOLE sentence (the title loses its "an"/"on"): a time named by an event ("before lunch", "nach dem
# Mittagessen") or a holiday, which is a date ("an Silvester", "on Christmas").
_NAMED_TIME = re.compile(
    r"\b(?:before|after|until|till|bis|vor|nach)\s+(?:the\s+|my\s+|dem\s+|der\s+|den\s+|meinem\s+|meiner\s+|zum\s+|zur\s+)?"
    r"(?:lunch|dinner|breakfast|meeting|work|school|class|gym|mittagessen|frühstück|fruehstueck|abendessen|termin|"
    r"feierabend|arbeit|schule|mittagspause)\b"
    r"|\b(?:on|at|an|am|zu|zum|bis|vor|nach|before|after|until|for|für|fuer|über|ueber)\s+(?:the\s+)?(?:silvester|"
    r"neujahr|weihnachten|heiligabend|ostern|pfingsten|christmas|xmas|new\s+year'?s?|easter|thanksgiving|halloween)\b",
    re.IGNORECASE)
# ... and once the reminder HAS a time: any number left in its title might be a time the parser did not take ("at 9 or 10",
# "30 minutes before the meeting at 3", "at 8 am Montag") - German articles are no numbers ("an eine Sache")
_ARTICLES = ("ein", "eine", "einer", "einem", "einen", "eines")
_RESIDUE_TIMED = re.compile(
    r"\d|(?<![\w-])(?:" + "|".join(sorted({w for w in list(_NUM_WORDS) + list(_RELATIVE_WORDS) + list(_MIN_WORDS)
                                           if w not in _ARTICLES and w not in ("a", "an")}, key=len, reverse=True))
    + r")(?![\w-])|\b(?:half|quarter|halb|halbe|halben|viertel|hours?|minutes?|mins?|stunden?|minuten?|seconds?|sekunden?)\b",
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


def _wall_clock(day, h: int, mi: int, tz) -> datetime:
    """``day h:mi`` on the person's wall clock. A time that does not exist there - the hour skipped when the clocks go
    forward (02:30 on the last Sunday of March in Europe/Berlin) - is not guessed (R3-B6). The hour that comes twice when
    the clocks go back is its FIRST occurrence (``fold=0``, still summer time)."""
    due = datetime.combine(day, time(h, mi), tzinfo=tz)
    if due.astimezone(timezone.utc).astimezone(tz).replace(tzinfo=None) != due.replace(tzinfo=None):
        raise _NotSure()
    return due


def _reminder(rest: str, now: datetime) -> Tuple[Parsed, bool]:
    """``(reminder, has_time)``; raises :class:`_NotSure` for a time it cannot place for certain."""
    if _names_a_date(rest) or _NAMED_TIME.search(rest):
        raise _NotSure()                          # "on the 15th", "am 24.12.", "Dec 24", "an Silvester": no dates
    today = now.date()
    tonight = bool(_TONIGHT.search(rest))
    this_part = bool(_THIS_PART.search(rest))
    rest = _normalise_parts(rest)
    rest, rel = _extract_relative(rest)
    rest, wd_day = _extract_weekday(rest, today)
    rest, h, mi, ampm, special = _extract_time(rest)
    rest, day, explicit_today = _extract_day(rest, today)
    if wd_day is not None:
        if day is not None:
            raise _NotSure()                      # "tomorrow Friday": two days
        day = wd_day
    rest, part = _part_of_day(rest)
    title = _subject(rest)
    if _RESIDUE.search(title):
        raise _NotSure()
    if (rel is not None or h is not None or day is not None or part is not None) and _RESIDUE_TIMED.search(title):
        raise _NotSure()
    if rel is not None:
        if h is not None or day is not None or part is not None:
            raise _NotSure()                      # "tomorrow in 2 hours", "in 2 hours at 9": two answers, none guessed
        base = now.astimezone(timezone.utc).replace(second=0, microsecond=0)
        return Parsed("reminder", title, (base + rel).astimezone(now.tzinfo)), True
    if this_part or tonight:
        if day is not None and not explicit_today:
            raise _NotSure()                      # "tomorrow tonight"
        day, explicit_today = today, True         # "tonight", "this evening": today - never silently tomorrow
    early = False
    if special == "midnight":
        if day is not None or part is not None:
            raise _NotSure()                      # "tomorrow at midnight": the start or the end of tomorrow?
        day = today + timedelta(days=1)
    elif h is not None and special != "noon":
        if tonight and h in (4, 5) and not ampm:
            raise _NotSure()                      # "tonight at 5": five in the morning or in the afternoon?
        if tonight and h < 6 and ampm != "pm":
            early = True                          # "tonight at 1", "heute Nacht um 1": 01:00 after this evening
        elif part is not None:
            if part in ("evening", "afternoon", "night") and h < 12 and ampm != "am" and not (part == "night" and h < 6):
                h += 12                           # "um 7 abends" 19:00, "um 11 nachts" 23:00, "at 3 in the afternoon" 15:00
            elif part == "noon" and 1 <= h <= 5 and not ampm:
                h += 12                           # "um 1 mittags" 13:00
            if not _PART_HOURS[part](h):
                raise _NotSure()                  # "tomorrow afternoon at 9", "um 21 Uhr morgens", "morning at 9pm"
            if part == "night" and h < 6 and day is not None:
                raise _NotSure()                  # "morgen Nacht um 2", "Friday night at 1": which night's early hours?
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
    if early:
        # tonight's early hours: today only while it is still that night (it is 00:30, "tonight at 1"), else tomorrow
        still_tonight = now.hour < 6 and _wall_clock(today, h, mi, now.tzinfo) > now
        day, explicit_today = (today if still_tonight else today + timedelta(days=1)), False
    if day is None:
        cand = datetime.combine(today, time(h, mi), tzinfo=now.tzinfo)
        day = today if cand > now else today + timedelta(days=1)
    due = _wall_clock(day, h, mi, now.tzinfo)
    if explicit_today and due <= now:
        # "today at 9" said at 10, "heute um 8": the time has passed - a reminder that can never ring is never saved
        # silently in the past, and the person may have meant tomorrow or the evening: not guessed (R3-B1)
        raise _NotSure()
    return Parsed("reminder", title, due), has_time


# A sentence that STARTS with a time ("In 2 hours call mum", "Tomorrow at noon lunch", "Morgen um 9 Zahnarzt") is a reminder
# when that time is a time of day or a relative time - a bare day ("Morgen ist ein schöner Tag") is not enough.
_LEADING_TIME = re.compile(r"^(?:in\s+\S+\s+(?:\S+\s+)?\S+|tomorrow|today|tonight|heute|morgen|übermorgen|uebermorgen|at\s|um\s|"
                           r"on\s|am\s|next\s|this\s|nächsten\s|naechsten\s|" + _WD + r"|(?:mon|tue|tues|thu|thur|thurs|fri)\.?\s+(?:at\s|\d)"
                           r"|(?-i:Wed|Weds|Sat|Sun)\.?\s+(?:at\s|\d)|(?-i:Mo|Di|Mi|Do|Fr|Sa)\.?\s+(?:um\s|\d))", re.IGNORECASE)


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
