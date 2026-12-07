"""Review round 5 (1.2.4): the parser follows a CLOSED principle, checked over a whole generated language space.

A reminder gets a time only when (1) every part of its time and day comes from the grammar, (2) no word left in its title
looks like a day or time word (two edits for words of 5+ letters, one for shorter ones, measured real words aside) and
(3) a clock time 1-12 without am/pm or a part of the day has exactly one reading. The property test below generates
every day word (DE/EN), its typos at edit distance 1 and 2, 12 sentence shapes, hours 1-23 and six "now" times, and holds
the parser to an oracle written from the documented grammar (docs/README.md, "Reminders that ring for sure"): never a
time the oracle does not give.
"""
import itertools
import sys
from datetime import datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from daily_start_core.parse import InputError, parse_command  # noqa: E402

BERLIN = ZoneInfo("Europe/Berlin")
NOWS = [datetime(2026, 12, 7, h, m, tzinfo=BERLIN) for h, m in ((0, 30), (7, 0), (10, 0), (13, 30), (18, 38), (22, 30))]
EN_DAYS = {"today": 0, "tomorrow": 1, "monday": "wd0", "tuesday": "wd1", "wednesday": "wd2", "thursday": "wd3",
           "friday": "wd4", "saturday": "wd5", "sunday": "wd6"}
DE_DAYS = {"heute": 0, "morgen": 1, "übermorgen": 2, "montag": "wd0", "dienstag": "wd1", "mittwoch": "wd2",
           "donnerstag": "wd3", "freitag": "wd4", "samstag": "wd5", "sonntag": "wd6", "sonnabend": "wd5"}
SHAPES = [  # template, language, only for a weekday, explicit pm
    ("Remind me {d} at {h} to call the bank", "en", False, False),
    ("Remind me at {h} {d} to call the bank", "en", False, False),
    ("Remind me {d} at {h}pm to call the bank", "en", False, True),
    ("{D} at {h} call the bank", "en", False, False),
    ("Remind me to call the bank {d} at {h}", "en", False, False),
    ("Remind me on {D} at {h} to call the bank", "en", True, False),
    ("Erinnere mich {d} um {h} an die Bank", "de", False, False),
    ("Erinnere mich um {h} {d} an die Bank", "de", False, False),
    ("Erinnere mich {d} um {h} Uhr an die Bank", "de", False, False),
    ("{D} um {h} Bank anrufen", "de", False, False),
    ("Erinnere mich am {D} um {h} an die Bank", "de", True, False),
    ("Erinnere mich an die Bank {d} um {h}", "de", False, False),
]
DAYLESS = [("Remind me at {h} to call the bank", False), ("Remind me at {h}pm to call the bank", True),
           ("Erinnere mich um {h} an die Bank", False), ("Erinnere mich um {h} Uhr an die Bank", False),
           ("At {h} call the bank", False), ("Um {h} Bank anrufen", False)]
GRAMMAR = set(EN_DAYS) | set(DE_DAYS) | {
    "uebermorgen", "tonight", "morgens", "abends", "nachts", "mittags", "morning", "evening", "night", "noon",
    "sonntags", "montags", "dienstags", "mittwochs", "donnerstags", "freitags", "samstags", "mondays", "tuesdays",
    "wednesdays", "thursdays", "fridays", "saturdays", "sundays"}


def oracle(day, h, pm, now):
    """The due time the documented grammar gives, or None (a note)."""
    today = now.date()
    if pm:
        hh, ambiguous = h % 12 + 12, False
    else:
        hh, ambiguous = h, 1 <= h <= 12
    if isinstance(day, str):
        delta = (int(day[2]) - today.weekday()) % 7
        if delta == 0:
            return None                                       # "on Monday" said on a Monday
        date, later_day = today + timedelta(days=delta), True
    elif day in (1, 2):
        if now.hour < 4:
            return None                                       # "tomorrow" said after midnight (R5-B5)
        date, later_day = today + timedelta(days=day), True
    else:
        date, later_day = None, False
    if ambiguous and later_day:                               # fixed rule: 1-6 afternoon, 7-11 morning, 12 noon
        return datetime.combine(date, time(12 if h == 12 else (h + 12 if h <= 6 else h)), tzinfo=BERLIN)
    if ambiguous:                                             # no day / today: only one reading may be meant (R5-B2)
        if 7 <= h <= 11:
            return None
        early = datetime.combine(today, time(h % 12), tzinfo=BERLIN)
        late = datetime.combine(today, time(h % 12 + 12), tzinfo=BERLIN)
        return late if early <= now < late else None
    if date is not None:
        return datetime.combine(date, time(hh), tzinfo=BERLIN)
    cand = datetime.combine(today, time(hh), tzinfo=BERLIN)
    if day == 0:
        return cand if cand > now else None
    return cand if cand > now else cand + timedelta(days=1)


def _due(text, now):
    """The due time the parser stores, None for a note; "nodue" for a reminder without a time."""
    try:
        r = parse_command(text, now)
    except InputError:
        return None
    e = r.entries[0]
    if not r.understood or e.kind != "reminder":
        return None
    return e.due if e.due is not None else "nodue"


def _osa(a, b):
    prev2, prev = None, list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] != b[j - 1]))
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
        prev2, prev = prev, cur
    return prev[len(b)]


def _edits1(w, alpha):
    out = set()
    for i in range(len(w) + 1):
        if i < len(w):
            out.add(w[:i] + w[i + 1:])
            out.update(w[:i] + c + w[i + 1:] for c in alpha)
        if i < len(w) - 1:
            out.add(w[:i] + w[i + 1] + w[i] + w[i + 2:])
        out.update(w[:i] + c + w[i:] for c in alpha)
    out.discard(w)
    return out


def _typos(word):
    """Every one-edit variant (any letter), and every two-edit variant made of the word's own letters (missing, doubled,
    swapped, one in place of another: "tomrow", "wensday", "Donstag") - within the principle's distance: two edits only
    for typos of 5+ letters."""
    one = {v for v in _edits1(word, "abcdefghijklmnopqrstuvwxyzäöü") if len(v) >= 3}
    small = word
    two = set()
    for v in _edits1(word, small):
        two |= _edits1(v, small)
    two = {v for v in two if len(v) >= 5 and _osa(v, word) == 2}
    return sorted((one | two) - GRAMMAR)


def _wrong(got, want):
    return (isinstance(got, datetime) or got == "nodue") and (want is None or got != want)


def test_round5_every_correct_sentence_in_the_space_gets_the_documented_time_or_a_note():
    """Shapes x day words x hours 1-23 x six "now" times: never a time the grammar does not give."""
    wrong, n = [], 0
    for shape, lang, weekday_only, pm in SHAPES:
        for word, day in (EN_DAYS if lang == "en" else DE_DAYS).items():
            if weekday_only and not isinstance(day, str):
                continue
            for h in range(1, 13 if pm else 24):
                for now in NOWS:
                    text = shape.format(d=word, D=word.capitalize(), h=h)
                    got, want = _due(text, now), oracle(day, h, pm, now)
                    n += 1
                    if _wrong(got, want):
                        wrong.append((f"{now:%H:%M}", text, got, want))
    for shape, pm in DAYLESS:
        for h in range(1, 13 if pm else 24):
            for now in NOWS:
                text = shape.format(h=h)
                got, want = _due(text, now), oracle(None, h, pm, now)
                n += 1
                if _wrong(got, want):
                    wrong.append((f"{now:%H:%M}", text, got, want))
    assert n > 15000
    assert wrong == []


def test_round5_no_typo_of_a_day_word_is_ever_stored_at_another_time():
    """R5-B1: "tomrow at 11" and "wensday at 3pm" were stored TODAY - 280 of 287 two-letter typos were. Every typo of
    every day word in the principle's space (~112 000), each in one shape of its language, shape, hour and "now"
    rotating: the meant time or a note, never another."""
    wrong, n, k = [], 0, 0
    for lang, days in (("en", EN_DAYS), ("de", DE_DAYS)):
        shapes = [s for s in SHAPES if s[1] == lang]
        for word, day in days.items():
            usable = [s for s in shapes if not s[2] or isinstance(day, str)]
            for typo in _typos(word):
                k += 1
                shape, _, _, pm = usable[k % len(usable)]
                h = 1 + k % 12 if pm else 1 + k % 23
                now = NOWS[(k // 7) % len(NOWS)]
                text = shape.format(d=typo, D=typo.capitalize(), h=h)
                got = _due(text, now)
                n += 1
                if _wrong(got, oracle(day, h, pm, now)):
                    wrong.append((f"{now:%H:%M}", text, got))
    assert n > 100000
    assert wrong == []


@pytest.mark.parametrize("word,template", [
    ("tomorrow", "Remind me {} at 11 to call the bank"), ("wednesday", "Remind me {} at 11 to call the bank"),
    ("thursday", "Remind me {} at 11 to call the bank"), ("saturday", "Remind me {} at 11 to call the bank"),
    ("übermorgen", "Erinnere mich {} um 11 an die Bank"), ("donnerstag", "Erinnere mich {} um 11 an die Bank"),
    ("mittwoch", "Erinnere mich {} um 11 an die Bank"), ("dienstag", "Erinnere mich {} um 11 an die Bank"),
    ("freitag", "Erinnere mich {} um 11 an die Bank"), ("samstag", "Erinnere mich {} um 11 an die Bank"),
])
def test_round5_two_missing_letters_the_review_probe(word, template):
    """The review's probe (typo2.py): every variant with two letters missing (287 in all, 280 stored today in 1.2.3)."""
    now = datetime(2026, 12, 7, 10, 0, tzinfo=BERLIN)
    variants = {word[:i] + word[i + 1:j] + word[j + 1:] for i, j in itertools.combinations(range(len(word)), 2)}
    understood = [v for v in sorted(variants) if len(v) >= 4 and parse_command(template.format(v), now).understood]
    assert understood == []


@pytest.mark.parametrize("now,text,due", [
    # R5-B2: said in the evening, 7-11 o'clock was moved to the next MORNING
    ("2026-12-07T18:38", "Remind me at 8 to call mum", None),
    ("2026-12-07T20:15", "Erinnere mich um halb 10 an die Tabletten", None),
    ("2026-12-07T18:00", "Remind me at 9 to take out the trash", None),
    ("2026-12-07T22:30", "Remind me at 11 to turn off the heater", None),
    ("2026-12-07T19:30", "Erinnere mich um 8 an die Wäsche", None),
    ("2026-12-07T16:00", "Remind me at 7 to feed the cat", None),
    ("2026-12-07T21:00", "Remind me at 10 to go to bed", None),
    # ... and in the morning, both readings ahead
    ("2026-12-07T08:00", "Remind me at 9 to call", None),
    ("2026-12-07T10:00", "Erinnere mich um 9 an den Zahnarzt", None),
    # what places them: a day, am/pm, a part of the day, 13-23, a leading zero
    ("2026-12-07T18:38", "Remind me at 8pm to call mum", "2026-12-07T20:00"),
    ("2026-12-07T18:38", "Remind me tonight at 8 to call mum", "2026-12-07T20:00"),
    ("2026-12-07T20:15", "Erinnere mich heute Abend um halb 10 an die Tabletten", "2026-12-07T21:30"),
    ("2026-12-07T20:15", "Erinnere mich um 21:30 an die Tabletten", "2026-12-07T21:30"),
    ("2026-12-07T18:38", "Remind me tomorrow at 8 to call mum", "2026-12-08T08:00"),
    ("2026-12-07T05:00", "Erinnere mich um 08:00 an den Bus", "2026-12-07T08:00"),
    # 1-6 o'clock: the afternoon reading when the night one is gone ("at 3" at 10:00); never moved to tomorrow
    ("2026-12-07T10:00", "Remind me at 3 to call", "2026-12-07T15:00"),
    ("2026-12-07T10:00", "Erinnere mich um halb drei an Oma", "2026-12-07T14:30"),
    ("2026-12-07T10:00", "Remind me at 12 to eat", "2026-12-07T12:00"),
    ("2026-12-07T16:00", "Remind me at 3 to call", None),
    ("2026-12-07T00:30", "Remind me at 3 to call", None),
    ("2026-12-07T10:00", "Remind me today at 4 to call", "2026-12-07T16:00"),
    ("2026-12-07T10:00", "Remind me today at 9 to call", None),
    # "tonight at 5" stays a note (05:00 after tonight or 17:00?) - consistent now with "at 5" at 18:00
    ("2026-12-07T15:00", "Remind me tonight at 5 to call", None),
])
def test_round5_a_clock_time_with_two_readings_is_never_guessed(now, text, due):
    r = parse_command(text, datetime.fromisoformat(now).replace(tzinfo=BERLIN))
    got = r.entries[0].due.isoformat()[:16] if r.understood and r.entries[0].due else None
    assert got == due, (text, got)
    if due is None:
        assert not r.understood and r.entries[0].title == text


def test_round5_days_and_weeks_are_counted_on_the_wall_clock():
    """R5-B4: "in 1 day" said at 10:00 the day before daylight saving started was 11:00 (24 hours of real time). Days
    and weeks keep the wall time; hours and minutes are real time; a wall time the clock skips is not guessed."""
    def due(text, now):
        r = parse_command(text, now)
        return r.entries[0].due.isoformat() if r.understood else None
    spring, autumn = datetime(2027, 3, 27, 10, 0, tzinfo=BERLIN), datetime(2027, 10, 30, 10, 0, tzinfo=BERLIN)
    assert due("Remind me in 1 day to check the clocks", spring) == "2027-03-28T10:00:00+02:00"
    assert due("Erinnere mich in 3 Tagen an die Steuer", spring) == "2027-03-30T10:00:00+02:00"
    assert due("Remind me in a week to water the plants", spring) == "2027-04-03T10:00:00+02:00"
    assert due("Remind me in 1 day to check the clocks", autumn) == "2027-10-31T10:00:00+01:00"
    assert due("Remind me in 1 day and 2 hours to check", autumn) == "2027-10-31T12:00:00+01:00"
    assert due("Remind me in 24 hours to check", autumn) == "2027-10-31T09:00:00+01:00"            # real time
    assert due("Remind me in 2 hours to check", datetime(2027, 3, 28, 1, 30, tzinfo=BERLIN)) == "2027-03-28T04:30:00+02:00"
    assert due("Remind me in 1 day to check", datetime(2027, 3, 27, 2, 30, tzinfo=BERLIN)) is None  # 02:30 is skipped


@pytest.mark.parametrize("text", ["Remind me tomorrow at 9 to call", "Erinnere mich morgen um 9 an den Bus",
                                  "Remind me tomorrow to call the bank", "Erinnere mich übermorgen an die Steuer",
                                  "Tomorrow at noon lunch with Ben", "Erinnere mich morgen früh an den Arzt"])
def test_round5_tomorrow_said_after_midnight_is_a_note(text):
    """R5-B5: at 00:10 "tomorrow" is, for many, the day that has just begun. Between 00:00 and 04:00 it is a note (the
    panel cannot ask back); a weekday names the day exactly and is taken."""
    late = datetime(2026, 12, 8, 0, 10, tzinfo=BERLIN)
    assert not parse_command(text, late).understood
    assert parse_command(text, datetime(2026, 12, 8, 4, 0, tzinfo=BERLIN)).understood
    assert parse_command("Remind me on Wednesday at 9 to call", late).entries[0].due.isoformat()[:16] == "2026-12-09T09:00"


def test_round5_a_second_time_named_after_the_first_is_never_dropped():
    now = datetime(2026, 12, 7, 10, 0, tzinfo=BERLIN)
    for text in ("Remind me at 3 to call Bob, 4 at the latest", "Erinnere mich morgen um 9, spätestens 10, an den Bericht",
                 "Remind me tomorrow at 9 to send it, 10 latest"):
        assert not parse_command(text, now).understood, text


def test_round5_real_words_close_to_a_day_stay_titles_where_no_day_is_missing():
    """Two edits from a day word, a real word is a title unless it stands where the missing day would ("Erinnere mich
    dienst um 16" - Dienstag cut short); a non-word is always a typo; one edit keeps the round-4 placement."""
    now = datetime(2026, 12, 7, 10, 0, tzinfo=BERLIN)
    assert parse_command("Morgen um 7 joggen", now).entries[0].title == "Joggen"
    assert parse_command("Remind me at 3pm to call Jürgen", now).understood
    for text in ("Erinnere mich dienst um 16 an die Bank", "Remind me mnay at 3pm to call the bank",
                 "Remind me on Fray at 9 to call", "Remind me at 9 in the mourning to call", "Remind me tomorrow at for",
                 "Remind me at 3pm in the evning to call", "Erinnere mich um 3 nachmitags an Oma",
                 # dictionary entries that are a day mistyped (_NOT_REAL) are typos anywhere, also last
                 "Remind me at 3pm to call the bank morrow", "Erinnere mich um 15 Uhr an die Bank Sontag",
                 "Erinnere mich um 15 Uhr an die Bank, donnerst"):
        assert not parse_command(text, now).understood, text


def test_round5_goal_and_note_titles_start_with_a_capital():
    now = datetime(2026, 12, 7, 10, 0, tzinfo=BERLIN)
    assert parse_command("Goal: close 5 tickets today", now).entries[0].title == "Close 5 tickets today"
    assert parse_command("Note: server 3 needs a reboot after 6pm", now).entries[0].title \
        == "Server 3 needs a reboot after 6pm"
    assert parse_command("Ziel: zehn Minuten lesen", now).entries[0].title == "Zehn Minuten lesen"
