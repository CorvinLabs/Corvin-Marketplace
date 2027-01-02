"""iCalendar (RFC 5545), the part a calendar app needs: events with recurrence, invitations and replies."""
from __future__ import annotations

import calendar as months
import datetime as dt
import re
import uuid
from zoneinfo import ZoneInfo

MAX_EVENTS = 5000
MAX_LINE = 100_000
MAX_STEPS = 40_000
_DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]
# Outlook writes its own zone names instead of the IANA ones.
_WINDOWS = {
    "w. europe standard time": "Europe/Berlin", "central europe standard time": "Europe/Budapest",
    "romance standard time": "Europe/Paris", "central european standard time": "Europe/Warsaw",
    "gmt standard time": "Europe/London", "e. europe standard time": "Europe/Chisinau",
    "gtb standard time": "Europe/Athens", "fle standard time": "Europe/Helsinki",
    "russian standard time": "Europe/Moscow", "eastern standard time": "America/New_York",
    "central standard time": "America/Chicago", "mountain standard time": "America/Denver",
    "pacific standard time": "America/Los_Angeles", "india standard time": "Asia/Kolkata",
    "china standard time": "Asia/Shanghai", "tokyo standard time": "Asia/Tokyo",
    "singapore standard time": "Asia/Singapore", "aus eastern standard time": "Australia/Sydney",
    "utc": "UTC",
}


def zone(name: str) -> ZoneInfo | None:
    name = (name or "").strip().strip('"')
    if not name or len(name) > 100:
        return None
    try:
        return ZoneInfo(_WINDOWS.get(name.lower(), name))
    except Exception:  # noqa: BLE001 — unknown or malformed zone name
        return None


def _unfold(text: str) -> list[str]:
    return re.sub(r"\r?\n[ \t]", "", text.replace("\r\n", "\n")).split("\n")


def _split(line: str) -> tuple[str, list[str], str] | None:
    """(name, parameters, value), in one pass: colons and semicolons inside quotes belong to a parameter."""
    quoted, start, pieces = False, 0, []
    for index, char in enumerate(line):
        if char == '"':
            quoted = not quoted
        elif not quoted and char in ";:":
            pieces.append(line[start:index])
            start = index + 1
            if char == ":":
                return pieces[0].upper(), pieces[1:], line[start:]
    return None


def _unescape(value: str) -> str:
    return re.sub(r"\\([\\;,nN])", lambda m: "\n" if m[1] in "nN" else m[1], value)


def _escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\r", "").replace("\n", "\\n")


def _moment(value: str, params: dict) -> tuple[str, bool]:
    """(ISO text, all day)."""
    value = value.strip()
    if params.get("VALUE") == "DATE" or len(value) == 8:
        return dt.datetime.strptime(value[:8], "%Y%m%d").date().isoformat(), True
    utc = value.endswith("Z")
    when = dt.datetime.strptime(value.rstrip("Z")[:15], "%Y%m%dT%H%M%S")
    if utc:
        when = when.replace(tzinfo=dt.timezone.utc)
    else:
        named = zone(params.get("TZID", ""))
        when = when.replace(tzinfo=named) if named else when.astimezone()
    return when.isoformat(), False


def _duration(value: str) -> dt.timedelta:
    match = re.fullmatch(r"\+?P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,8})S)?)?", value.strip().upper())
    if not match:
        raise ValueError(value[:40])
    weeks, days, hours, minutes, seconds = (int(g or 0) for g in match.groups())
    return dt.timedelta(weeks=weeks, days=days, hours=hours, minutes=minutes, seconds=seconds)


def _ends(event: dict, length: dt.timedelta) -> str:
    if event.get("all_day"):
        return (dt.date.fromisoformat(event["start"][:10]) + max(length, dt.timedelta(1))).isoformat()
    return (_aware(event["start"]).astimezone(dt.timezone.utc) + length).isoformat()


def _person(value: str, params: dict) -> dict:
    return {"email": re.sub(r"(?i)^mailto:", "", value).strip()[:254], "name": params.get("CN", "").strip('"')[:120],
            "status": params.get("PARTSTAT", "NEEDS-ACTION")[:30]}


def parse(text: str) -> dict:
    """{"method": str, "events": [...]}; unreadable events are left out. A moved or cancelled single appearance
    (RECURRENCE-ID) takes its place out of the series."""
    method, events, current, depth = "", [], None, 0
    for line in _unfold(text):
        found = _split(line) if len(line) <= MAX_LINE else None
        if not found:
            continue
        name, raw, value = found
        params = {k.upper(): v for k, v in (p.split("=", 1) for p in raw if "=" in p)}
        if name == "BEGIN":
            if value.upper() == "VEVENT" and current is None:
                current = {"attendees": [], "exdates": []}
            elif current is not None:
                depth += 1  # an alarm inside the event
            continue
        if name == "END":
            if value.upper() == "VEVENT" and current is not None and depth == 0:
                if current.get("start") and len(events) < MAX_EVENTS:
                    length = current.pop("duration", None)
                    if length is not None and not current.get("end"):
                        current["end"] = _ends(current, length)
                    current.setdefault("uid", str(uuid.uuid4()))
                    current.setdefault("title", "(no title)")
                    events.append(current)
                current = None
            elif depth:
                depth -= 1
            continue
        if name == "METHOD" and current is None:
            method = value.strip().upper()
        if current is None or depth:
            continue
        try:
            if name in ("DTSTART", "DTEND"):
                moment, all_day = _moment(value, params)
                current["start" if name == "DTSTART" else "end"] = moment
                current["all_day"] = all_day
                named = zone(params.get("TZID", ""))
                if name == "DTSTART" and named:
                    current["tz"] = named.key
            elif name == "DURATION":
                current["duration"] = _duration(value)
            elif name == "RDATE" and len(current.setdefault("rdates", [])) < 500:
                current["rdates"] += [_moment(v.split("/")[0], params)[0] for v in value.split(",")[:500]]
            elif name == "UID":
                current["uid"] = value.strip()[:300]
            elif name == "SUMMARY":
                current["title"] = _unescape(value)[:300]
            elif name == "LOCATION":
                current["location"] = _unescape(value)[:300]
            elif name == "DESCRIPTION":
                current["notes"] = _unescape(value)[:5000]
            elif name == "RRULE":
                current["rrule"] = value.strip()[:300]
            elif name == "EXDATE" and len(current["exdates"]) < 2000:
                current["exdates"] += [_moment(v, params)[0] for v in value.split(",")[:2000]]
            elif name == "RECURRENCE-ID":
                current["recurrence_id"] = _moment(value, params)[0]
            elif name == "STATUS" and value.upper() == "CANCELLED":
                current["cancelled"] = True
            elif name == "ORGANIZER":
                current["organizer"] = _person(value, params)
            elif name == "ATTENDEE" and len(current["attendees"]) < 200:
                current["attendees"].append(_person(value, params))
            elif name == "SEQUENCE":
                current["sequence"] = int(value)
        except (ValueError, OverflowError):
            continue
    series = {e["uid"]: e for e in events if e.get("rrule") and not e.get("recurrence_id")}
    for event in events:
        if event.get("recurrence_id") and event["uid"] in series:
            series[event["uid"]]["exdates"].append(event["recurrence_id"])
            event.pop("rrule", None)
    return {"method": method, "events": events}


def _stamp(iso: str, all_day: bool) -> str:
    if all_day:
        return dt.date.fromisoformat(iso[:10]).strftime("%Y%m%d")
    return _aware(iso).astimezone(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def _fold(line: str) -> str:
    out, chunk, size = [], "", 0
    for char in line:
        width = len(char.encode("utf-8"))
        if size + width > 73:
            out.append(chunk)
            chunk, size = " ", 1
        chunk += char
        size += width
    out.append(chunk)
    return "\r\n".join(out)


def build(events: list[dict], method: str = "PUBLISH") -> str:
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CorvinOS//Mail and Calendar//EN", f"METHOD:{method}"]
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    for event in events:
        all_day = bool(event.get("all_day"))
        named = None if all_day else zone(event.get("tz", ""))

        def moment(key: str, iso: str) -> str:
            # A series keeps its zone, or it would move by an hour at the change to summer time.
            if len(iso) == 10 or (all_day and key in ("DTSTART", "DTEND")):  # one timed day may have become all-day
                return f"{key};VALUE=DATE:{_stamp(iso, True)}"
            if named and event.get("rrule"):
                return f"{key};TZID={named.key}:{_aware(iso).astimezone(named):%Y%m%dT%H%M%S}"
            return f"{key}:{_stamp(iso, False)}"

        lines += ["BEGIN:VEVENT", f"UID:{_escape(str(event['uid']))}", f"DTSTAMP:{now}",
                  f"SEQUENCE:{int(event.get('sequence', 0))}", moment("DTSTART", event["start"])]
        if event.get("end"):
            end = event["end"]
            if all_day:  # DTEND is the day after the last day
                end = max(dt.date.fromisoformat(end[:10]), dt.date.fromisoformat(event["start"][:10]) + dt.timedelta(1)).isoformat()
            lines.append(moment("DTEND", end))
        if event.get("recurrence_id"):  # without it, an answer about one day speaks for the whole series
            lines.append(moment("RECURRENCE-ID", event["recurrence_id"]))
        lines += [moment("EXDATE", each) for each in event.get("exdates", [])[:500]]
        lines += [moment("RDATE", each) for each in event.get("rdates", [])[:500]]
        lines.append(f"SUMMARY:{_escape(event.get('title', ''))}")
        for key, name in (("location", "LOCATION"), ("notes", "DESCRIPTION")):
            if event.get(key):
                lines.append(f"{name}:{_escape(event[key])}")
        if event.get("rrule") and not any(c in event["rrule"] for c in "\r\n"):
            lines.append(f"RRULE:{event['rrule']}")
        for role, person in [("ORGANIZER", event.get("organizer"))] + [("ATTENDEE", a) for a in event.get("attendees", [])]:
            if not person or not person.get("email") or any(c in person["email"] for c in "\r\n;:"):
                continue
            name = re.sub(r'[\r\n";:]', " ", person.get("name", ""))
            params = f';CN="{name}"' if name.strip() else ""
            if role == "ATTENDEE":
                status = re.sub(r"[^A-Z-]", "", str(person.get("status", ""))) or "NEEDS-ACTION"
                params += f";PARTSTAT={status};RSVP=TRUE"
            lines.append(f"{role}{params}:mailto:{person['email']}")
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"


def _aware(iso: str) -> dt.datetime:
    when = dt.datetime.fromisoformat(iso)
    return when if when.tzinfo else when.astimezone()


def _number(value: str | None, default: int) -> int:
    try:
        return max(0, min(int(value), 10_000)) if value else default
    except ValueError:
        return default


def _monthly(start: dt.datetime, year: int, month: int, byday: list[str], bymonthday: list[int]) -> list[dt.datetime]:
    """The days of one month a rule names: the start's day, BYMONTHDAY, or BYDAY like 2TU / -1FR."""
    last = months.monthrange(year, month)[1]
    days: list[int] = []
    for entry in dict.fromkeys(byday):
        match = re.fullmatch(r"([+-]?[1-5])?(MO|TU|WE|TH|FR|SA|SU)", entry)
        if not match:
            continue
        hits = [d for d in range(1, last + 1) if dt.date(year, month, d).weekday() == _DAYS.index(match[2])]
        nth = int(match[1] or 0)
        if not nth:
            days += hits
        elif -len(hits) <= nth <= len(hits):
            days.append(hits[nth - 1 if nth > 0 else nth])
    if bymonthday or not byday:
        dates = [d if d > 0 else last + 1 + d for d in (bymonthday or [start.day])]
        days = [d for d in dates if d in days] if byday else dates  # both: "Friday the 13th"
    return [start.replace(year=year, month=month, day=d) for d in sorted(set(days)) if 1 <= d <= last]


_KNOWN = {"FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST"}


def _rule(event: dict) -> dict:
    return dict(p.split("=", 1) for p in (event.get("rrule") or "").upper().split(";") if "=" in p)


def unreadable_rule(event: dict) -> bool:
    """A repeat rule with parts this calendar does not know: only the first day is shown, never wrong ones."""
    rule = _rule(event)
    if not rule:
        return False
    numbered = any(d[:-2] for d in rule.get("BYDAY", "").split(","))
    return (rule.get("FREQ") not in ("DAILY", "WEEKLY", "MONTHLY", "YEARLY") or bool(set(rule) - _KNOWN)
            or (rule["FREQ"] == "YEARLY" and "BYDAY" in rule and "BYMONTH" not in rule)
            or (rule["FREQ"] in ("DAILY", "WEEKLY") and (numbered or "BYMONTHDAY" in rule)))


def _numbers(value: str | None, limit: int) -> list[int]:
    return [int(n) for n in dict.fromkeys((value or "").split(",")) if re.fullmatch(r"[+-]?\d{1,3}", n) and 0 < abs(int(n)) <= limit]


def occurrences(event: dict, first: dt.datetime, last: dt.datetime, limit: int = 500) -> list[dict]:
    """The event's appearances that overlap [first, last): DAILY, WEEKLY, MONTHLY, YEARLY with INTERVAL, COUNT,
    UNTIL, BYDAY, BYMONTHDAY, BYMONTH and BYSETPOS, plus RDATE. A series with a time zone keeps its clock time across daylight-saving changes."""
    start = _aware(event["start"])
    end = _aware(event.get("end") or event["start"])
    named = None if event.get("all_day") else zone(event.get("tz", ""))
    if named:
        start = start.astimezone(named)
    if event.get("all_day"):
        end = max(end, start + dt.timedelta(1))
    length = max(end - start, dt.timedelta(0))
    rule = _rule(event)
    # All-day appearances are days, whatever offset the clock had on them.
    day = (lambda when: when.date()) if event.get("all_day") else (lambda when: when)
    skip = {day(_aware(x)) for x in event.get("exdates", [])}
    freq = rule.get("FREQ")
    out: list[dict] = []

    def add(when: dt.datetime) -> None:
        if day(when) not in skip and when < last and (when + length > first or when >= first):
            out.append({**event, "start": when.date().isoformat() if event.get("all_day") else when.isoformat(),
                        "end": (when + length).date().isoformat() if event.get("all_day") else (when + length).isoformat()})

    for extra in {day(_aware(x)): _aware(x) for x in event.get("rdates", [])[:500]}.values():
        extra = extra.astimezone(named) if named else extra
        if day(extra) != day(start):
            add(extra)
            skip.add(day(extra))  # the rule may name the same day
    if freq is None or unreadable_rule(event):
        add(start)
        return out
    interval = max(1, _number(rule.get("INTERVAL"), 1))
    count = _number(rule.get("COUNT"), 0)
    until, whole_day = None, False
    if rule.get("UNTIL"):
        until = _aware(_moment(rule["UNTIL"], {})[0])
        if len(rule["UNTIL"]) == 8:
            until, whole_day = until + dt.timedelta(1), True
    byday = [d for d in dict.fromkeys(rule.get("BYDAY", "").split(",")) if d[-2:] in _DAYS]
    bymonthday = _numbers(rule.get("BYMONTHDAY"), 31)
    bymonth = sorted(_numbers(rule.get("BYMONTH"), 12))
    positions = _numbers(rule.get("BYSETPOS"), 366)
    weekdays = sorted({_DAYS.index(d[-2:]) for d in byday})
    week_start = _DAYS.index(rule["WKST"]) if rule.get("WKST") in _DAYS else 0
    opening = start - dt.timedelta(days=(start.weekday() - week_start) % 7)
    # An old series without COUNT starts near the asked range instead of walking there step by step.
    skipped = 0
    if not count and freq in ("DAILY", "WEEKLY"):
        period = dt.timedelta(days=interval * (1 if freq == "DAILY" else 7))
        skipped = max(0, (first - start - length) // period - 1)
    elif not count:
        since = (first - length).astimezone(start.tzinfo)
        gap = (since.year - start.year) * 12 + since.month - start.month
        skipped = max(0, gap // (interval * (1 if freq == "MONTHLY" else 12)) - 1)
    made = 0
    for step in range(skipped, skipped + MAX_STEPS):
        try:
            if freq == "DAILY":
                opens = start + dt.timedelta(days=step * interval)
                batch = [opens]
                if weekdays:
                    batch = [d for d in batch if d.weekday() in weekdays]
            elif freq == "WEEKLY":
                opens = opening + dt.timedelta(weeks=step * interval)
                batch = sorted(opens + dt.timedelta(days=(d - week_start) % 7) for d in (weekdays or [start.weekday()]))
            elif freq == "MONTHLY":
                year, month = divmod(start.month - 1 + step * interval, 12)
                opens = start.replace(year=start.year + year, month=month + 1, day=1)
                batch = _monthly(start, start.year + year, month + 1, byday, bymonthday)
            else:
                opens = start.replace(year=start.year + step * interval, month=1, day=1)
                batch = [d for m in (bymonth or (range(1, 13) if bymonthday else [start.month]))
                         for d in _monthly(start, start.year + step * interval, m, byday, bymonthday)]
        except (ValueError, OverflowError):
            return out  # past the last year there is
        if opens >= last:  # also where a rule names a day that never comes
            return out
        if bymonth:
            batch = [d for d in batch if d.month in bymonth]
        if positions:
            batch = sorted({batch[p - 1 if p > 0 else p] for p in positions if -len(batch) <= p <= len(batch)})
        for when in batch:
            if when < start:
                continue
            made += 1
            if (count and made > count) or (until and (when.date() >= until.date() if whole_day else when > until)) or when >= last or len(out) >= limit:
                return out
            add(when)
    return out
