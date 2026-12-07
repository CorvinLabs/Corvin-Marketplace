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
Tagen", "in einer Woche", "in 2 Stunden und 30 Minuten" - minutes and hours in real time from now, days and weeks on the
wall clock (the same time that many days on, also across a daylight-saving change; R5-B4).

Days: heute, morgen, übermorgen, am/nächsten/kommenden/diesen <Wochentag>; today, tomorrow, (the) day after tomorrow,
on/next/this/coming <weekday>, "next week Tuesday" / "Dienstag nächste Woche" (the Tuesday of next week), and a bare
weekday right before a time ("Friday 3pm") or at the start ("Friday at 3 ..."). Short names: Mon Tue Tues Wed Thu Thur
Thurs Fri Sat Sun and Mo Di Mi Do Fr Sa So - after a day preposition ("on Tue", "am Do") or right before a time ("Mon at
9", "Mo um 9"); "Wed"/"Sat"/"Sun" bare only with a capital, German ones always with a capital, "So" only after "am".
A time with one reading (13-23 o'clock, am/pm, a leading zero) without a day is today when it is still ahead, else
tomorrow; "midnight" without a day is the coming midnight (with a day it is ambiguous and not guessed). A clock time 1-12
alone has two readings - see ``_one_reading`` (principle (3), R5-B2): with a later day 1-6 is the afternoon, 7-11 the
morning, 12 noon; without one (or with "today") 1-6 / 12 is the afternoon / noon TODAY when that is ahead and the night
hour gone, and 7-11 is a note - never moved to tomorrow.

Parts of the day and their DEFAULT hours when no time is given (documented, tested):
morning / morgens / vormittags / "morgen früh" 09:00 - noon / mittags 12:00 - afternoon / nachmittags 15:00 -
evening / abends / tonight 18:00 - night / nachts 21:00. A day without a time and without a part of the day is 09:00.
With a time, a part of the day picks the half of the day: "um 7 abends" 19:00, "at 9 tonight" 21:00, "um 2 nachts" 02:00,
"um 11 nachts" 23:00, "um 1 mittags" 13:00, "um 7 morgens" 07:00, "morgen früh um 6" / "um 6 Uhr früh" 06:00. Without
one, 1-6 o'clock means the afternoon ("um halb drei" 14:30, "um 4" 16:00) - nobody sets a reminder for 04:00 by saying
"um vier". "tonight at 1" / "heute Nacht um 1" (0-3 o'clock) is 01:00 after this evening (today while it is still that
night, else tomorrow). "tomorrow" / "morgen" / "übermorgen" said between 00:00 and 04:00 is a note (R5-B5).

German "am" before a day or part of the day ("um 9 am Montag") is a preposition, never "a.m."; "5am"/"5 am" is. After
English "at"/"by" a number is a time only when a time-like word or the end follows ("at nine about ...", never "look at two
options"). Number words end at a word boundary ("vier" never matches the start of "viertel").

Nothing is guessed silently - rather not understood than wrong (review round 3, R3-B1). The whole sentence is kept as a
note and ``understood`` is False - never a reminder at a wrong time - when:

* a reminder that has a time still has a number (digit or number word) where a time could stand (review round 4,
  R4-B2): next to the time or day taken ("at 9 to 10", "tomorrow 10 call the bank"), after a time cue ("at 9 or 10",
  "at 9 and at 5", "bis 10", "after 11"), with a unit or clock word ("30 minutes before the meeting at 3", "3 o'clock",
  "16 Uhr"), as h:mm, or last in a title whose reminder has a day but no time ("tomorrow call the dentist 10"). Any
  other number is title: "review PR 123", "Ticket 4711", "deploy v2", "3 PRs", "buy 2 apples" ("ein"/"eine"... are
  articles, not numbers; a reminder WITHOUT a time keeps all its numbers: "Remind me to look at 2 options"). A dotted
  number ("Python 3.12", "Raum 2.04") is still taken for a possible time;
* a word of the title looks like a day or time word: within two edits of any word of ``TIME_VOCAB`` (one for words
  under 5 letters) - "tomrow", "wensday", "Donstag", "evning", "tmrw" (principle (2), R4-B1, R5-B1; real words that
  close are measured in ``near_words.py`` and stay title unless they stand where the day or time would);
* a clock time 1-12 without a day, am/pm or a part of the day that has two readings (7-11 o'clock, or 1-6 when the
  night reading is still ahead or the afternoon one gone; R5-B2), or whose reading contradicts the title ("at 3 to
  have breakfast", "tomorrow at 7 to cook dinner"; R4-B3); an English span "at 9 to 10", "at 5 to 6" (only
  "five/ten/twenty/twenty-five to" an hour that does not follow is a time: "at ten to nine" 08:50);
* a time-like word is left in the title ("at quarter-ish nine", "tomorrow at midnight", "at half nine", "at 9ish",
  "between 9 and 10", "after 9", "in about 10 minutes", "two hours from now", "at 9 UTC" / "9 Uhr MEZ");
* it names a calendar date - dates are not supported ("on the 15th", "am 15.", "24.12.", "12/24", "Dec 24", "Dezember",
  "on the first"), a holiday ("an Silvester", "on Christmas", "Christmas Eve", "Heiligabend"), an event ("before lunch", "nach dem Mittagessen"), a
  period ("next week", "Ende des Monats", "the weekend"), a repetition ("every Monday", "jeden Montag", "mittwochs",
  "täglich") or a weekday it does not take ("by Friday", "Tuesday or Wednesday", "Friday after next");
* the day is ambiguous: a weekday said on that same weekday ("on Monday" on a Monday - today or in a week?), "next
  Tuesday" when that Tuesday is still in this week, "this Monday" when it is already past, "tomorrow night at 2" (which
  night's early hours?), "tonight at 5" (05:00 or 17:00?);
* the part of the day contradicts the time ("tomorrow afternoon at 9", "um 21 Uhr morgens", "morning at 9pm");
* it is explicitly today and the time has passed ("today at 15:00" said at 16:00, "tonight" said at 22:00 without a
  time): a reminder that can never ring is never stored silently in the past, and "tomorrow" would be a guess;
* the time does not exist on the person's clock - the hour skipped when the clocks go forward ("tomorrow at 2:30am" on the
  last Saturday of March in Europe/Berlin; R3-B6). The hour that comes TWICE when the clocks go back is its first
  occurrence (``fold=0``, still summer time: "2:30am" on the last Sunday of October is 02:30+02:00).

Also understood (R4-B1): "in 30min", "in 2h", "in 2 Std.", "@ 9", "at 9 o'clock"; "in 30m", "in 2h30", "at ten-ish" are
notes - never a reminder without the time it named.

The full tables of what each of 262 + 130 sentences gives are ``tests/parser_table_r3.tsv`` and ``tests/parser_table_r4.tsv``;
``tests/test_parser_round5.py`` holds the parser to the documented grammar over a generated space (docs/README.md,
"Reminders that ring for sure").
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


# Where a part of the sentence was taken as a time or a day, ``_cut`` leaves this mark - so a number right next to a time
# the parser took ("at 9 to 10", "tomorrow 10 call") can be told from a number in the title ("at 9 to buy 2 apples";
# review round 4, R4-B2). It is a whitespace character (EM QUAD), so every ``\s`` in the patterns reads it as a space;
# one typed into a sentence is replaced by a plain space first (``_reminder``), and ``_subject`` removes it.
_MARK = "\u2001"


def _cut(rest: str, m: "re.Match[str]") -> str:
    return rest[:m.start()] + " " + _MARK + " " + rest[m.end():]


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
                   "hour": 60, "hours": 60, "hr": 60, "hrs": 60, "h": 60, "std": 60, "tag": 1440, "tagen": 1440, "tage": 1440, "day": 1440,
                   "days": 1440, "woche": 10080, "wochen": 10080, "week": 10080, "weeks": 10080}
_RELATIVE = re.compile(
    r"\bin\s+(?P<n>\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty|"
    r"forty-five|fifty|einer|einem|eins|ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|zwölf|fünfzehn|zwanzig|"
    r"dreißig|dreissig|vierzig|fünfundvierzig|fünfzig)(?:\s+|(?<=\d))(?P<u>minuten|minutes|minute|mins|min|stunden|stunde|"
    r"hours|hour|hrs|hr|h|std|tagen|tage|tag|days|day|wochen|woche|weeks|week)\b\.?", re.IGNORECASE)
_RELATIVE_WORDS = {"thirty": 30, "forty": 40, "forty-five": 45, "fifty": 50, "dreißig": 30, "dreissig": 30, "vierzig": 40,
                   "fünfundvierzig": 45, "fünfzig": 50, "a": 1, "an": 1, "einem": 1}
_RELATIVE_FIXED = re.compile(
    r"\bin\s+(?:(?P<half>half\s+an\s+hour|einer\s+halben\s+stunde)|(?P<quarter>a\s+quarter\s+of\s+an\s+hour|"
    r"einer\s+viertelstunde)|(?P<oneandhalf>an\s+hour\s+and\s+a\s+half|anderthalb\s+stunden|eineinhalb\s+stunden))\b",
    re.IGNORECASE)


def _extract_relative(rest: str) -> Tuple[str, Optional[Tuple[int, int]]]:
    """Return ``(rest_without_it, (days, minutes))`` or ``(rest, None)``. Days and weeks are counted on the wall clock,
    hours and minutes in real time (R5-B4: "in 1 day" across a daylight-saving change was 11:00 for a 10:00 now)."""
    m = _RELATIVE_FIXED.search(rest)
    if m:
        mins = 30 if m.group("half") else 15 if m.group("quarter") else 90
        return _cut(rest, m), (0, mins)
    m = _RELATIVE.search(rest)
    if not m:
        return rest, None
    n = _rel_count(m.group("n"))
    unit = _RELATIVE_UNITS[m.group("u").lower()]
    parts = [(n, unit)]
    # "in 3 hours and 20 minutes", "in 2 Stunden und 30 Minuten", "in 1 hour 30 minutes": a second, SMALLER unit right
    # after the first one is added (R3-B1: it was dropped and the reminder came 20 minutes early)
    m2 = _RELATIVE_MORE.match(rest, m.end())
    end = m.end()
    if m2:
        unit2 = _RELATIVE_UNITS[m2.group("u").lower()]
        if unit2 >= unit:
            raise _NotSure()                      # "in 2 minutes and 3 hours": not a sum anybody says
        parts.append((_rel_count(m2.group("n")), unit2))
        end = m2.end()
    days = sum(n * unit // 1440 for n, unit in parts if unit >= 1440)          # "day(s)", "week(s)": the wall clock
    minutes = sum(n * unit for n, unit in parts if unit < 1440)               # "24 hours" stays real time
    return rest[:m.start()] + " " + _MARK + " " + rest[end:], (days, minutes)


_RELATIVE_MORE = re.compile(
    r"\s*(?:,\s*)?(?:(?:and|und)\s+)?(?P<n>\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|"
    r"twenty|thirty|forty|forty-five|fifty|einer|einem|eins|ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|zwölf|"
    r"fünfzehn|zwanzig|dreißig|dreissig|vierzig|fünfundvierzig|fünfzig)(?:\s+|(?<=\d))(?P<u>minuten|minutes|minute|mins|"
    r"min|stunden|stunde|hours|hour|hrs|hr|h|std|tagen|tage|tag|days|day)\b\.?", re.IGNORECASE)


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
         r"(?:\s*uhr\b" + _UHR_MIN + r")?\s*(?P<ap>" + _MER + r")?(?:\s*o['’]?clock\b)?")


def _extract_time(rest: str):
    """Return ``(rest_without_time, hour, minute, meridiem, special)`` or ``(rest, None, None, "", None)``.

    ``special`` is "noon"/"midnight" for those words, "derived" for "halb/viertel/quarter ..." forms, "zero" for an hour
    written with a leading zero ("08:30")."""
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
        if m.group(2).lower() in ("to", "before") and "minute" not in m.group(0).lower() and (
                mins not in (5, 10, 20, 25) or named == mins + 1):
            # English "at 9 to 10" is a span, not 09:51; "at 5 to 6" is 17:00-18:00 or 17:55 - only "five/ten/twenty/
            # twenty-five to" an hour that does not follow it is a time ("at ten to nine" 08:50; review round 4)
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
        # "08:30", "um 09 Uhr": a written leading zero is the 24-hour clock - no second reading (R5-B2)
        return _cut(rest, m), h, mi, ampm, ("zero" if len(g["h"]) == 2 and g["h"].startswith("0") else None)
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
    return rest[:start] + " " + _MARK + " " + rest[end:], today + timedelta(days=delta)


def _extract_day(rest: str, today):
    """Return ``(rest_without_day, date or None, days from today or None)`` for heute / morgen / übermorgen / today /
    tomorrow."""
    pats = [
        (r"\bübermorgen\b|\buebermorgen\b|\b(?:the\s+)?day\s+after\s+tomorrow\b", 2),
        (r"(?<!\bam\s)(?<!\bheute\s)\bmorgen\b(?!\s*früh)|\btomorrow\b", 1),
        (r"\bmorgen\s+früh\b", 1),
        (r"\bheute\b|\btoday\b", 0),
    ]
    for pat, delta in pats:
        m = re.search(pat, rest, re.IGNORECASE)
        if m:
            return _cut(rest, m), today + timedelta(days=delta), delta
    return rest, None, None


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
    r"|\bin\s+\d+(?:[.,]\d+)?\s*(?:m|s|sec|secs|sek|d|w|wk|wks|t|mo|mon|mth|y|yr|yrs|j)\b|\bin\s+\d+[a-zäöü]"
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
    r"|^\d{1,2}\s+(?:to|an|about|that|dass|zu)\b|\b(?:\d{1,2}|" + _NUMWORD_TIME + r")\s*-?\s*ish\b"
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
# ... and once the reminder HAS a time, a number left in its title might be a time the parser did not take ("at 9 or 10",
# "30 minutes before the meeting at 3", "at 9 to 10"). Until review round 4 EVERY digit counted, and 32 of 33 clear
# developer reminders became notes ("review PR 123", "deploy v2", "3 PRs" - R4-B2). Now a number counts only where a time
# would stand (R4-B2):
#
# * right next to a part the parser took as a time or a day - nothing, a comma or one link word in between ("at 9 to 10",
#   "tomorrow 10 call the bank", "at 9, 10 at the latest");
# * after a word that introduces a time ("or 10", "and at 5", "bis 11", "after 3", "by 5", "um 9");
# * with a time unit or a clock word ("30 minutes", "21h", "3 o'clock", "8 Uhr", "5pm"), written h:mm ("10:30"), or as
#   half/quarter/halb/viertel;
# * at the very end of a title whose reminder has a day but no time of day ("tomorrow call the dentist 10").
#
# A number that is part of a token ("v2", "Q4", "#42", "5k", "PR-123", "1Password", "2026-118") or that names a thing
# ("PR 123", "3 PRs", "Team 2", "Python 3.12", "Raum 2.04") is title. German articles are no numbers ("an eine Sache").
_ARTICLES = ("ein", "eine", "einer", "einem", "einen", "eines")
_WORDNUM = r"(?:" + "|".join(sorted({w for w in list(_NUM_WORDS) + list(_RELATIVE_WORDS) + list(_MIN_WORDS)
                                     if w not in _ARTICLES and w not in ("a", "an")}, key=len, reverse=True)) + r")"
# a number standing on its own: not glued to a letter, "#", "-", "/" or another number ("v2", "#42", "PR-123", "5k")
_LONE_NUM = (r"(?<![\w#/\-.,:])(?:\d{1,4}(?:[.:]\d{2})?|" + _WORDNUM + r")(?![\w#/\-]|[.,:]\d)")
_LINK = r"(?:to|bis|or|oder|and|und|till|until|-|–|about|around|ca\.?|etwa|gegen)"
_NEXT_TO_TIME = re.compile(
    _MARK + r"\s*[,;]?\s*(?:" + _LINK + r"\s+)?" + _LONE_NUM
    + r"|" + _LONE_NUM + r"\s*[,;]?\s*(?:" + _LINK + r"\s+)?" + _MARK, re.IGNORECASE)
_CUE = (r"(?:at|um|by|or|oder|and|und|bis|before|after|vor|nach|until|till|than|from|ab|between|zwischen|around|gegen|"
        r"ca\.?|about|etwa|since|seit|spätestens|spaetestens|frühestens|fruehestens|latest|earliest)")
_TIME_NUMBER = re.compile(
    r"\b" + _CUE + r"\s+" + _LONE_NUM
    + r"|(?<![\w#/\-.,:])(?:\d+(?:[.,]\d+)?|" + _WORDNUM + r")\s*(?:hours?|minutes?|mins?|min|stunden?|minuten?|"
    r"seconds?|secs?|sekunden?|std|hrs?|h|uhr|am|pm|a\.m\.|p\.m\.|o['’]?clock)(?![\w])"
    r"|(?<![\w.])(?:\d{1,2}|" + _WORDNUM + r")\s*:\s*\d{2}(?!\d)"
    r"|\b(?:half|quarter|halb|halbe|halben|viertel|dreiviertel)\b"
    # "4 at the latest", "10 spätestens": a second time (R5 probe: "at 3 to call Bob, 4 at the latest" was 15:00)
    r"|" + _LONE_NUM + r"\s*,?\s*(?:at\s+the\s+(?:latest|earliest)|latest|earliest|spätestens|spaetestens|frühestens|"
    r"fruehestens)\b",
    re.IGNORECASE)
_TRAILING_NUM = re.compile(r"(?<![\w#/\-.,:])(?:[01]?\d|2[0-4])(?:[.:]\d{2})?\s*[.!?]*$|(?<![\w-])(?:"
                           + _NUMWORD_TIME + r")\s*[.!?]*$", re.IGNORECASE)


def _number_is_a_time(leftover: str, title: str, *, day_without_time: bool) -> bool:
    """True when a number in a timed reminder may be a time the parser did not take (R4-B2, rules above)."""
    if _NEXT_TO_TIME.search(leftover) or _TIME_NUMBER.search(title):
        return True
    return day_without_time and bool(_TRAILING_NUM.search(title))


# ── principle (2): the title holds nothing that looks like a day or time word (review round 5, R5-B1) ─────────────────
#
# Review rounds 4 and 5 each found a new class of misspelt day words saved at another time ("tomorow" one letter, then
# "tomrow" / "wensday" two letters: 280 of 287 such variants were stored TODAY). The rule is closed now: after the
# grammar has taken what it knows, no word of the title may be within ``_time_edits`` of ANY word of the time and day
# vocabulary below (DE/EN: day words, weekdays, parts of the day, clock and unit words, number words, months, holidays) -
# two edits (a letter missing, extra, wrong, or two swapped) for words of 5+ letters, one for shorter ones. Such a word
# is a typo of the time the person meant, so the sentence is kept as a note.
#
# Real words that close ("Leute", "light", "house", "for" ...) are measured, not guessed: ``near_words.py`` lists every
# word of ``/usr/share/dict/american-english`` + ``ngerman`` within that distance (``scripts/build_near_words.py``
# rebuilds it; ``test_round5_the_real_word_list_is_the_measured_one`` checks it). A real word stays in the title, except
# where a time or day would stand:
#
# * right after a time preposition ("at for", "in the mourning", "um echt", "on match"), or after "in" and a number
#   when it is near a unit ("in 2 ours");
# * near a DAY word by ONE edit ("Morgan", "Leute"), without an article in front: as the first or last word, after a
#   day preposition or next to the part taken ("Erinnere mich morgan um 11", "call Morgan"; "an die Leute" stays);
# * near a day word by TWO edits ("joggen", "Dienst", "Jürgen"): only after a day preposition, or - when the sentence
#   names no day - as the first word or next to the part taken ("Erinnere mich dienst um 16"; "Morgen um 7 joggen"
#   stays). A 4-letter word two edits from a day word ("mnay", "fray": beyond the one edit a 4-letter word gets) is
#   placed the same way, dictionary word or not ("Remind me mnay at 3pm", "on Fray at 9").
#
# A few dictionary entries are typos of a day themselves and are no real words here: ``_NOT_REAL``. Common chat
# spellings ("tmrw", "tonite") are typos too (``_DAY_SLANG``).
_DAY_WORDS = ("tomorrow", "today", "tonight", "heute", "morgen", "übermorgen", "uebermorgen", "montag", "dienstag",
              "mittwoch", "donnerstag", "freitag", "samstag", "sonnabend", "sonntag", "monday", "tuesday", "wednesday",
              "thursday", "friday", "saturday", "sunday")
#: every word of the time and day grammar, by kind - the vocabulary a title word is compared against
TIME_VOCAB = {
    "day": _DAY_WORDS,
    "part": ("morning", "afternoon", "evening", "night", "noon", "midday", "midnight", "morgens", "vormittag",
             "vormittags", "mittag", "mittags", "nachmittag", "nachmittags", "abend", "abends", "nacht", "nachts",
             "mitternacht", "früh", "frueh"),
    "clock": ("uhr", "oclock", "half", "quarter", "halb", "viertel", "dreiviertel"),
    "unit": ("minute", "minutes", "hour", "hours", "day", "days", "week", "weeks", "stunde", "stunden", "minuten", "tag",
             "tage", "tagen", "woche", "wochen"),
    "number": ("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "eins",
               "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn", "elf", "zwölf"),
    "calendar": ("januar", "februar", "märz", "april", "juni", "juli", "august", "september", "oktober", "november",
                 "dezember", "january", "february", "march", "june", "july", "october", "december", "weekend",
                 "wochenende", "christmas", "weihnachten", "silvester", "heiligabend", "ostern", "easter", "neujahr",
                 "pfingsten", "thanksgiving", "halloween"),
}
_DAY_SLANG = frozenset({"tmrw", "tmrow", "tmr", "tmw", "tomoz", "2moro", "2morow", "2morrow", "2mrw", "tonite", "2nite",
                        "2day", "tdy", "morgn", "mrgn", "hte"})
# dictionary entries that are a day mistyped, not a title: "Sontag" (a name, the most common way to write "Sonntag"
# wrong), "morrow" ("tomorrow" without "to"), "donnerst" (a rare verb form, "Donnerstag" cut short)
_NOT_REAL = frozenset({"sontag", "morrow", "donnerst"})
_TITLE_WORD = re.compile(r"[0-9A-Za-zÄÖÜäöüß]+")


def _time_edits(word: str) -> int:
    """How many edits a title word of this length may be from a vocabulary word and still count as its typo."""
    return 2 if len(word) >= 5 else 1


def _edits(a: str, b: str, cap: int) -> int:
    """Optimal string alignment distance (insert, delete, replace, swap two neighbours), at most ``cap``."""
    if abs(len(a) - len(b)) > cap:
        return cap + 1
    prev2, prev = None, list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] != b[j - 1]))
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
        if min(cur) > cap and (prev2 is None or min(prev) > cap):
            return cap + 1                        # every alignment already costs more than the cap
        prev2, prev = prev, cur
    return prev[len(b)]


_VOCAB_BY_LEN: dict = {}
for _kind, _words in TIME_VOCAB.items():
    for _w in _words:
        _VOCAB_BY_LEN.setdefault(len(_w), []).append((_kind, _w, frozenset(_w)))


def near_time_word(low: str) -> Optional[str]:
    """The kind ("day", "part", "clock", "unit", "number", "calendar") of the vocabulary word ``low`` is a typo of (or
    equal to) - "day" first -, or None. Words of fewer than 3 letters are not compared (too short to tell)."""
    if len(low) < 3:
        return None
    cap = _time_edits(low)
    letters = frozenset(low)
    found = None
    for length in range(len(low) - cap, len(low) + cap + 1):
        for kind, word, word_letters in _VOCAB_BY_LEN.get(length, ()):
            # a letter one word has and the other has not at all costs an edit (a cheap lower bound)
            if len(letters - word_letters) > cap or len(word_letters - letters) > cap:
                continue
            if _edits(low, word, cap) <= cap:
                if kind == "day":
                    return kind
                found = found or kind
    return found


_ARTICLE_END = re.compile(r"\b(?:the|a|an|my|your|our|der|die|das|den|dem|des|ein|eine|einen|einem|einer|mein|meine|"
                          r"meinen|meinem|unsere|unseren|dein|deine)$", re.IGNORECASE)
_DAY_PREP_END = re.compile(r"\b(?:on|next|this|coming|by|until|till|am|bis|nächsten|naechsten|nächster|naechster|"
                           r"nächste|naechste|kommenden|diesen)$", re.IGNORECASE)
# a word right after one of these stands where a time or a day would: "at for", "in the mourning", "um echt"
_TIME_PREP_END = re.compile(r"(?:\b(?:at|um|gegen|by|around|on|am|this|next|coming|kommenden|nächsten|naechsten|diesen|"
                            r"ca)|\bin\s+(?:the|der|den)|@)$", re.IGNORECASE)
_IN_NUMBER_END = re.compile(r"\bin\s+(?:\d+|" + "|".join(sorted(_NUM_WORDS, key=len, reverse=True)) + r")$", re.IGNORECASE)


def _real_near_words():
    from .near_words import NEAR_DAY, NEAR_OTHER
    return frozenset(NEAR_DAY.split()) - _NOT_REAL, frozenset(NEAR_OTHER.split()) - _NOT_REAL


_REAL_NEAR_DAY, _REAL_NEAR_OTHER = _real_near_words()


def _short_near_day(low: str) -> bool:
    """A 4-letter word two edits from a day word ("mnay", "fray", "Mona" - monday/friday): beyond the one edit a 4-letter
    word gets, so never a typo by itself - but where a day stands it is treated like a real word near a day."""
    return any(_edits(low, day, 2) <= 2 for day in _DAY_WORDS if len(day) <= 6)


def _looks_like_a_time_word(leftover: str, *, has_day: bool) -> bool:
    """True when a word left over in a reminder's title may be a day or time word the grammar did not take (principle
    (2), see above). ``leftover`` still carries the ``_MARK`` of every part the parser took."""
    for m in _TITLE_WORD.finditer(leftover):
        tok = m.group(0)
        low = tok.lower()
        if low in _DAY_SLANG:
            return True
        if any(c.isdigit() for c in low) or low in _WEEKDAYS or low in ("today", "tomorrow", "tonight", "heute", "morgen"):
            continue                              # tokens like "v2"; exact day words are the residue check's
        kind = near_time_word(low)
        if kind != "day" and len(low) == 4 and _short_near_day(low):
            kind = "short-day"                    # "mnay", "fray", "neue": two letters off a day word - placed below
        if kind is None or (kind == "number" and low in _NUM_WORDS):
            continue                              # a number word is the number rules' ("look at two options")
        real = low in _REAL_NEAR_DAY or low in _REAL_NEAR_OTHER
        if kind != "short-day" and not real:
            return True                           # "tomrow", "wensday", "evning", "nachmitags": a typo
        before, after = leftover[:m.start()].rstrip(" "), leftover[m.end():].strip(" .,;:!?")
        if _TIME_PREP_END.search(before) or (kind in ("day", "short-day") and _DAY_PREP_END.search(before)):
            return True                           # "at for", "in the mourning", "on Fray": where the time would stand
        if kind == "unit" and _IN_NUMBER_END.search(before):
            return True                           # "in 2 ours"
        if kind not in ("day", "short-day") or _ARTICLE_END.search(before):
            continue                              # "order a sundae", "an die Leute", "fix the light"
        first_or_next = not before or before.endswith(_MARK) or after.startswith(_MARK)
        if kind == "day" and _near_day_word_1(low):
            if first_or_next or not after:
                return True                       # one edit, where a day stands: "morgan um 11", "an die Bank leute"
        elif not has_day and first_or_next:
            return True                           # two edits, where the missing day would stand: "dienst um 16", "mnay at 3"
    return False


def _near_day_word_1(low: str) -> bool:
    return any(_edits(low, day, 1) <= 1 for day in _DAY_WORDS)


def _subject(rest: str) -> str:
    s = " ".join(rest.replace(_MARK, " ").split()).strip(" ,.;:!?")
    s = re.sub(r"^(?:bitte|please)\s+", "", s, flags=re.IGNORECASE)
    for pat in (r"^(?:,\s*)?(?:dass|daran,?\s+dass|daran)\s+(?:ich\s+)?(.+)$",
                r"^an\s+(?:den|die|das|dem|meinen|meine|mein|meinem)\s+(.+)$",
                r"^an\s+(.+)$",
                r"^(?:ans|ins)\s+(.+)$",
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


# A holiday is a date, with or without a preposition (R4-B1: "Remind me Christmas Eve to call grandma" was stored as a
# reminder without a time): at the start, before a part of the day ("Christmas morning") or one that IS a day
# ("Heiligabend", "Silvester", "New Year's Eve") - a title that only mentions one keeps it ("buy Christmas presents").
_HOLIDAY = (r"(?:silvester|neujahr|weihnachten|heiligabend|ostern|pfingsten|christmas|xmas|new\s+year['’]?s?|easter|"
            r"thanksgiving|halloween|nikolaus|valentine['’]?s?(?:\s+day)?)")
_HOLIDAY_AS_DAY = re.compile(
    r"^\s*(?:the\s+|on\s+|am\s+|an\s+)?" + _HOLIDAY + r"\b"
    r"|\b" + _HOLIDAY + r"\s+(?:eve|day|morning|evening|night|abend|morgen|nacht|tag|früh)\b"
    r"|\b(?:heiligabend|silvester|neujahr|christmas\s+eve|new\s+year['’]?s?\s+(?:eve|day))\b", re.IGNORECASE)

# 7-11 o'clock without am/pm or a part of the day is the next 7-11 o'clock - the morning when the evening is still ahead
# the same day. When the title names an evening thing ("Abendessen", "Elternabend", "dinner", "Kino") that reading is a
# guess (R4-B3: "um halb 8 an das Abendessen" was stored for 07:30) - not guessed; the same for 1-6 o'clock, read as the
# afternoon, next to a morning thing ("um 6 ans Frühstück").
_EVENING_THING = re.compile(r"abend|\b(?:dinner|supper|kino|cinema|movies?|theat(?:er|re)|konzert|concert|evening|nights?|"
                            r"cocktails?|drinks)\b|(?<![\w-])party\b|nacht", re.IGNORECASE)
_MORNING_THING = re.compile(r"frühstück|fruehstueck|\b(?:breakfast|brunch|morning|aufstehen|wecker|wake\s+up)\b"
                            r"|\bmorgen[a-zäöüß]+", re.IGNORECASE)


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
    rest = rest.replace(_MARK, " ")
    if _names_a_date(rest) or _NAMED_TIME.search(rest) or _HOLIDAY_AS_DAY.search(rest):
        raise _NotSure()                          # "on the 15th", "am 24.12.", "Dec 24", "an Silvester": no dates
    rest = re.sub(r"(?<!\S)@\s*(?=\d)", "at ", rest)   # "@ 9", "@9" is "at 9" (R4-B1: it was a reminder without a time)
    today = now.date()
    tonight = bool(_TONIGHT.search(rest))
    this_part = bool(_THIS_PART.search(rest))
    rest = _normalise_parts(rest)
    rest, rel = _extract_relative(rest)
    rest, wd_day = _extract_weekday(rest, today)
    rest, h, mi, ampm, special = _extract_time(rest)
    rest, day, day_delta = _extract_day(rest, today)
    explicit_today = day_delta == 0
    if day_delta in (1, 2) and now.hour < _SMALL_HOURS_END:
        # "tomorrow" said at 00:30 is, for many, the day that has just begun (R5-B5): which one is not guessed - there is
        # no question back in the panel, so the sentence stays a note; a weekday or "today" names the day exactly
        raise _NotSure()
    if wd_day is not None:
        if day is not None:
            raise _NotSure()                      # "tomorrow Friday": two days
        day = wd_day
    rest, part = _part_of_day(rest)
    leftover = rest
    title = _subject(rest)
    if _RESIDUE.search(title) or _looks_like_a_time_word(leftover, has_day=day is not None):
        raise _NotSure()
    if (rel is not None or h is not None or day is not None or part is not None) and _number_is_a_time(
            leftover, title, day_without_time=(h is None and rel is None)):
        raise _NotSure()
    if rel is not None:
        if h is not None or day is not None or part is not None:
            raise _NotSure()                      # "tomorrow in 2 hours", "in 2 hours at 9": two answers, none guessed
        days, minutes = rel
        base = now.replace(second=0, microsecond=0)
        if days:
            # days and weeks on the wall clock: "in 3 days" said at 10:00 is 10:00 three days on, also across a
            # daylight-saving change (R5-B4); a wall time the clock skips on that day is not guessed
            base = _wall_clock(today + timedelta(days=days), base.hour, base.minute, now.tzinfo)
        due = (base.astimezone(timezone.utc) + timedelta(minutes=minutes)).astimezone(now.tzinfo)
        return Parsed("reminder", title, due), True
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
        elif not ampm and special != "zero" and (1 <= h <= 12 or (special == "derived" and h == 0)):
            h = _one_reading(h, mi, title, now, future_day=day is not None and not explicit_today)
            if day is None:
                day = today                       # the reading is today's - never moved to tomorrow (R5-B2)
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


#: "tomorrow" / "morgen" / "übermorgen" said before this hour is a note (R5-B5)
_SMALL_HOURS_END = 4


def _one_reading(h: int, mi: int, title: str, now: datetime, *, future_day: bool) -> int:
    """The hour a clock time 1-12 means when nothing says which half of the day - no am/pm, no part of the day, no
    leading zero - principle (3), review round 5 (R5-B2: "at 8" said at 18:38 was tomorrow 08:00). It has two readings,
    ``h`` and ``h + 12`` (12: 00 and 12; "halb eins": 00:30 and 12:30). It is placed only when exactly one reading can be
    meant:

    * without a day, or with "today": both readings TODAY, never tomorrow. It is the later one when that one is still
      ahead and the earlier one is gone AND the earlier one is a night hour nobody means without saying so (1-6 o'clock,
      00:xx): "at 3" at 10:00 is 15:00, "um halb drei" 14:30, "at 12" at 10:00 is 12:00. 7-11 o'clock is a note: the
      morning reading, once gone, may still be meant for tomorrow morning and the evening reading for tonight ("at 8" at
      18:38: tonight 20:00 or tomorrow 08:00?; "um 9 an den Zahnarzt" at 10:00), and before it both are ahead ("at 9" at
      08:00: 09:00 or 21:00?). Both readings ahead ("at 3" at 00:30) or both gone ("at 3" at 16:00): a note;
    * with a later day ("tomorrow", "Friday", "übermorgen") "now" cannot decide, so a fixed, documented rule does:
      1-6 the afternoon, 7-11 the morning, 12 noon ("tomorrow at 9" 09:00, "Friday at 3" 15:00) - "abends"/"in the
      evening", pm or 19:00 for the other half;
    * a title that names the other half of the day keeps it a note ("at 3 to have breakfast" read as 15:00, "tomorrow
      at 7 to cook dinner" read as 07:00, "morgen um halb 8 an das Abendessen"; R4-B3).
    """
    base = h % 12
    if future_day:
        hour = 12 if base == 0 else (base + 12 if base <= 6 else base)
    else:
        if base >= 7:
            raise _NotSure()
        ahead = []
        for cand in (base, base + 12):
            try:
                if _wall_clock(now.date(), cand, mi, now.tzinfo) > now:
                    ahead.append(cand)
            except _NotSure:
                continue                          # a reading the clock skips today (DST) is no reading
        if ahead != [base + 12]:
            raise _NotSure()
        hour = base + 12
    if (hour >= 12 and _MORNING_THING.search(title)) or (hour < 12 and _EVENING_THING.search(title)):
        raise _NotSure()
    return hour


# A sentence that STARTS with a time ("In 2 hours call mum", "Tomorrow at noon lunch", "Morgen um 9 Zahnarzt") is a reminder
# when that time is a time of day or a relative time - a bare day ("Morgen ist ein schöner Tag") is not enough.
_LEADING_TIME = re.compile(r"^(?:in\s+\S+\s+(?:\S+\s+)?\S+|tomorrow|today|tonight|heute|morgen|übermorgen|uebermorgen|at\s|um\s|"
                           r"on\s|am\s|next\s|this\s|nächsten\s|naechsten\s|" + _WD + r"|(?:mon|tue|tues|thu|thur|thurs|fri)\.?\s+(?:at\s|\d)"
                           r"|(?-i:Wed|Weds|Sat|Sun)\.?\s+(?:at\s|\d)|(?-i:Mo|Di|Mi|Do|Fr|Sa)\.?\s+(?:um\s|\d))", re.IGNORECASE)


def _capital(title: str) -> str:
    """A goal's or note's title starts with a capital like a reminder's and a shopping item's ("Close 5 tickets today")."""
    return clean_title(title[:1].upper() + title[1:])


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
        return Result([Parsed("goal", _capital((m.group("t") or m.group("t_en")).strip(" .")))], True)
    m = _NOTE.match(text)
    if m:
        return Result([Parsed("note", _capital(m.group("t").strip()))], True)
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
