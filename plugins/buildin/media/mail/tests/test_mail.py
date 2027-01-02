"""The protocol layer on its own: addresses, message text, building, calendar files. Standard library only."""
from __future__ import annotations

import datetime as dt
import email
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from mail import accounts, ics, message  # noqa: E402


def test_tls_is_required_away_from_this_computer():
    with pytest.raises(accounts.MailError):
        accounts.account({"email": "a@b.de", "imap_host": "mail.example.com", "imap_security": "none",
                          "smtp_host": "mail.example.com"})
    assert accounts.account({"provider": "gmail", "email": "a@gmail.com"})["imap_host"] == "imap.gmail.com"


def test_html_is_text_without_scripts():
    text = message.html_to_text('<p>Hi <a href="https://x.test">there</a></p><script>steal()</script>')
    assert "steal" not in text and "there <https://x.test>" in text


def test_a_built_message_is_read_back():
    built = message.build(sender=("Me", "me@b.de"), to=["a@b.de"], cc=[], bcc=[], subject="Grüße", body="Hallo",
                          attachments=[("zahlen.csv", "text/csv", b"1;2")])
    read = message.parse(bytes(built))
    assert read["subject"] == "Grüße" and read["text"].strip() == "Hallo"
    assert [a["name"] for a in read["attachments"]] == ["zahlen.csv"]
    with pytest.raises(accounts.MailError):
        message.build(sender=("Me", "me@b.de"), to=["a@b.de\r\nBcc: x@y.de"], cc=[], bcc=[], subject="s", body="")


def test_calendar_round_trip_keeps_the_zone_of_a_series():
    event = {"uid": "1", "title": "Weekly; really", "start": "2027-03-01T10:00:00+01:00",
             "end": "2027-03-01T11:00:00+01:00", "rrule": "FREQ=WEEKLY", "tz": "Europe/Berlin"}
    back = ics.parse(ics.build([event]))["events"][0]
    assert back["title"] == event["title"] and back["tz"] == "Europe/Berlin"
    seen = ics.occurrences(back, dt.datetime(2027, 4, 1).astimezone(), dt.datetime(2027, 4, 8).astimezone())
    assert [e["start"][11:] for e in seen] == ["10:00:00+02:00"]


def test_outlook_zone_names():
    text = ("BEGIN:VEVENT\r\nDTSTART;TZID=\"Pacific Standard Time\":20270104T090000\r\nEND:VEVENT\r\n")
    assert ics.parse(text)["events"][0]["start"] == "2027-01-04T09:00:00-08:00"


# ── what the adversarial review of 2027-01-02 found ──────────────────────────

def mime(*lines: str) -> bytes:
    return "\r\n".join(lines).encode()


@pytest.mark.parametrize("raw", [
    b"From: " + b'"a" ' * 80_000 + b"<a@b.de>\r\n\r\nx",
    b"Content-Type: text/plain; " + b"a=b; " * 60_000 + b"\r\n\r\nx",
    b"To: " + b"(" * 300_000 + b"\r\n\r\nx",
    b"Subject: " + b"=?utf-8?q?a?= " * 30_000 + b"\r\n\r\nx",
    b"Content-Type: text/html\r\n\r\n" + b'<a href="https://x.test">y' * 30_000 + b"</a>" * 30_000,
], ids=["names", "parameters", "comments", "words", "links"])
def test_one_hostile_mail_stays_fast(raw):
    started = time.monotonic()
    message.summary(raw.split(b"\r\n\r\n")[0])
    message.parse(raw)
    assert time.monotonic() - started < 2


def test_nested_mails_are_one_attachment_and_endless_nesting_is_refused():
    inner = mime("Subject: inner", "Content-Type: multipart/mixed; boundary=i", "", "--i", "", "text", "--i",
                 "Content-Type: text/csv", "Content-Disposition: attachment; filename=deep.csv", "", "1;2", "--i--", "")
    raw = mime("Subject: outer", "Content-Type: multipart/mixed; boundary=o", "", "--o", "", "hello", "--o",
               "Content-Type: message/rfc822", "", "") + inner + b"\r\n--o--\r\n"
    read = message.parse(raw)
    assert read["text"].strip() == "hello" and [a["type"] for a in read["attachments"]] == ["message/rfc822"]
    assert b"deep.csv" in message.parts(raw)[0][2]
    started = time.monotonic()
    deep = message.parse(b"Subject: deep\r\n" + b"Content-Type: message/rfc822\r\n\r\n" * 5000)
    assert deep["subject"] == "deep" and "cannot be read" in deep["text"] and time.monotonic() - started < 2


def test_all_text_of_a_mail_is_shown():
    raw = mime("Content-Type: multipart/mixed; boundary=o", "", "--o", "Content-Type: text/html", "", "<p>the letter</p>",
               "--o", "Content-Type: text/plain", "", "list footer", "--o--", "")
    assert message.parse(raw)["text"] == "the letter\n\nlist footer"


def test_an_encoded_name_cannot_add_an_address_and_raw_umlauts_are_read():
    read = message.summary("From: =?utf-8?q?eve=40evil=2Etest=2C?= <ada@example.test>\r\nSubject: Grüße\r\n".encode())
    assert [p["email"] for p in read["from"]] == ["ada@example.test"] and read["subject"] == "Grüße"


def test_long_message_ids_are_written_as_they_are():
    ids = [f"<{c * 90}@eurprd01.prod.outlook.com>" for c in "ab"]
    built = bytes(message.build(sender=("Me", "me@b.de"), to=["a@b.de"], cc=[], bcc=[], subject="s", body="b",
                                in_reply_to=ids[1], references=ids[0]))
    assert b"=?" not in built.split(b"\r\n\r\n")[0]
    read = message.parse(built)
    assert read["references"].split() == ids


def test_a_mail_as_an_attachment_survives():
    built = bytes(message.build(sender=("Me", "me@b.de"), to=["a@b.de"], cc=[], bcc=[], subject="s", body="b",
                                attachments=[("old.eml", "message/rfc822", b"Subject: old\r\n\r\nold text")]))
    found = [p for p in email.message_from_bytes(built).walk() if p.get_filename() == "old.eml"]
    assert found[0].get_payload(decode=True) == b"Subject: old\r\n\r\nold text"


def test_a_head_without_an_end_does_not_hide_the_mail():
    assert message.html_to_text("<html><head><title>t</title><body><p>Hello</p>") == "Hello"


def test_a_foreign_domain_is_written_as_it_is_reached():
    assert accounts.address("info@bücher.de") == "info@xn--bcher-kva.de"
    assert accounts.address("x@p\u0430ypal.com").startswith("x@xn--")
    with pytest.raises(accounts.MailError):
        accounts.address("info@straße.de")
    with pytest.raises(accounts.MailError):
        accounts.account({"provider": "gmail", "email": "a@gmail.com", "username": "a\r\nA1 DELETE INBOX"})


def days(rule: str, start: str, first: str, last: str) -> list[str]:
    when = [dt.datetime.fromisoformat(d).astimezone() for d in (first, last)]
    return [e["start"][5:10] for e in ics.occurrences({"start": f"{start}T09:00:00+00:00", "tz": "UTC", "rrule": rule}, *when)]


def test_repeat_rules_of_real_calendars():
    assert days("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "2027-01-29", "2027-01-01", "2027-04-01") == ["01-29", "02-26", "03-31"]
    assert days("FREQ=YEARLY;BYMONTH=3,10;BYDAY=-1SU", "2026-03-29", "2027-01-01", "2028-01-01") == ["03-28", "10-31"]
    assert days("FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,MO", "2027-01-03", "2027-01-01", "2027-01-20") == ["01-03", "01-04", "01-17", "01-18"]
    assert days("FREQ=MONTHLY", "2001-05-15", "2027-01-01", "2027-03-01") == ["01-15", "02-15"]
    assert days("FREQ=YEARLY;BYWEEKNO=20", "2026-05-11", "2026-01-01", "2028-01-01") == ["05-11"]
    assert ics.unreadable_rule({"rrule": "FREQ=YEARLY;BYWEEKNO=20"}) and not ics.unreadable_rule({"rrule": ""})


def test_a_rule_that_names_no_day_ends():
    started = time.monotonic()
    for freq in ("MONTHLY", "YEARLY;BYMONTH=2"):
        days(f"FREQ={freq};BYDAY=" + ",".join(["6MO"] * 2000), "2027-01-04", "2027-01-01", "2027-02-01")
    assert time.monotonic() - started < 0.5


def test_duration_extra_dates_and_the_single_day_of_a_series():
    event = ics.parse("BEGIN:VEVENT\r\nUID:1\r\nDTSTART:20270104T090000Z\r\nDURATION:PT4H\r\nRDATE:20270106T090000Z\r\nEND:VEVENT\r\n")["events"][0]
    assert event["end"].startswith("2027-01-04T13:00")
    seen = ics.occurrences(event, dt.datetime(2027, 1, 1).astimezone(), dt.datetime(2027, 1, 9).astimezone())
    assert sorted(e["start"][8:10] for e in seen) == ["04", "06"]
    answer = ics.build([{**event, "rdates": [], "recurrence_id": "2027-01-11T09:00:00+00:00", "exdates": ["2027-01-18T09:00:00+00:00"]}], "REPLY")
    assert "RECURRENCE-ID:20270111T090000Z" in answer and "EXDATE:20270118T090000Z" in answer


@pytest.mark.parametrize("line, emails", [
    ("jo@x.de <jo@x.de>", ["jo@x.de"]), ("Jo Doe [EXT] <a@b.de>", ["a@b.de"]), ("Jo (HR, EU) <a@b.de>, c@d.de", ["a@b.de", "c@d.de"]),
    ("a@b.de,", ["a@b.de"]), ("a@b.de; c@d.de", ["a@b.de", "c@d.de"]), ("Doe, Jo <a@b.de>", ["a@b.de"]),
    ('"Doe, \\\\"Jo\\\\"" <a@b.de>, c@d.de (Carl)', ["a@b.de", "c@d.de"]), ("Team: a@b.de, c@d.de;", ["a@b.de", "c@d.de"]),
    ("evil@evil.de (<ceo@bank.de>)", ["evil@evil.de"]), ("Ceo <evil@evil.de> (<ceo@bank.de>)", ["evil@evil.de"]),
    ("evil@evil.de ((x), <ceo@bank.de>)", ["evil@evil.de"]), ('"<ceo@bank.de>" <evil@evil.de>', ["evil@evil.de"]),
    ("evil@evil.de ( <ceo@bank.de>", ["evil@evil.de"]), ('evil@evil.de " <ceo@bank.de>', ["evil@evil.de"]),
    ("Jo :( <a@b.de>, Al (x) <c@d.de>", ["a@b.de", "c@d.de"]),
    ("undisclosed-recipients:;", []), ('"open <a@b.de>, c@d.de', ["a@b.de", "c@d.de"]), ("<a@b.de>", ["a@b.de"]),
])
def test_address_lines_as_they_really_are(line, emails):
    assert [p["email"] for p in message.summary(f"To: {line}\r\n".encode())["to"]] == emails


def test_every_recipient_of_a_long_list_is_kept():
    people = ", ".join(f'"{"n" * 700} {n}" <u{n}@example.test>' for n in range(95))
    raw = f"To: {people}\r\nTo: last@example.test\r\nSubject: Grüße =?utf-8?q?f=C3=BCr?= =?utf-8?q?_dich?=\r\n".encode()
    read = message.summary(raw)
    assert len(read["to"]) == 96 and read["to"][-1]["email"] == "last@example.test" and read["subject"] == "Grüße für dich"


def test_work_limits_hold_for_other_shapes():
    started = time.monotonic()
    nested = b"".join(b"Content-Type: multipart/mixed; boundary=b%d\r\n\r\n--b%d\r\n" % (n, n) for n in range(200))
    message.parse(nested + b"x\r" * 2_000_000)
    message.html_to_text("<template>" * 60_000 + "</p>" * 60_000)
    message.summary(b'To: ' + b'"\\"' * 60_000 + b"\r\n")
    for shape in (b"<(", b"(", b'("', b"\\(", b"(),", b'"(" '):
        message.summary(b"To: " + shape * (250_000 // len(shape)) + b"\r\n")
    assert time.monotonic() - started < 4


def test_rules_that_name_a_weekday_and_a_date():
    assert days("FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13", "2026-11-13", "2026-11-01", "2027-09-01") == ["11-13", "08-13"]
    assert days("FREQ=YEARLY;BYMONTH=11;BYDAY=TU;BYMONTHDAY=2,3,4,5,6,7,8", "2026-11-03", "2026-01-01", "2028-01-01") == ["11-03", "11-02"]
    assert len(days("FREQ=YEARLY;BYMONTHDAY=1", "2027-01-01", "2027-01-01", "2028-01-01")) == 12


def test_against_the_reference_library():
    rrule = pytest.importorskip("dateutil.rrule")
    import random

    pick, start = random.Random(7), dt.datetime(2026, 1, 31, 9, tzinfo=dt.timezone.utc)
    first, last = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc), dt.datetime(2027, 1, 31, tzinfo=dt.timezone.utc)
    compared = 0
    for _ in range(1500):
        freq = pick.choice(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"])
        rule = [f"FREQ={freq}", f"INTERVAL={pick.randint(1, 4)}"]
        if pick.random() < .5:
            numbered = freq in ("MONTHLY", "YEARLY") and pick.random() < .5
            rule.append("BYDAY=" + ",".join((str(pick.choice([1, 2, -1])) if numbered else "") + d for d in pick.sample(ics._DAYS, 2)))
        if freq in ("MONTHLY", "YEARLY") and pick.random() < .5:
            rule.append(f"BYMONTHDAY={pick.choice(['1', '13', '-1', '5,20'])}")
        if pick.random() < .3:
            rule.append(f"BYMONTH={pick.choice(['2', '3,11'])}")
        # In the first, partial week dateutil counts positions from the start day; RFC 5545 counts the whole week.
        if "BYDAY" in "".join(rule) and freq in ("MONTHLY", "YEARLY") and pick.random() < .3:
            rule.append(f"BYSETPOS={pick.choice(['1', '-1'])}")
        rule.append(pick.choice(["", "COUNT=5", "UNTIL=20260901T090000Z"]))
        text = ";".join(r for r in rule if r)
        if ics.unreadable_rule({"rrule": text}):
            continue
        compared += 1
        theirs = [d.isoformat() for d in rrule.rrulestr(text, dtstart=start).between(first, last, inc=True)]
        ours = [e["start"] for e in ics.occurrences({"start": start.isoformat(), "tz": "UTC", "rrule": text}, first, last, 10_000)]
        assert ours == theirs, text
    assert compared > 1000
