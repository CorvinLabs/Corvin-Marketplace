"""The protocol layer on its own: addresses, message text, building, calendar files. Standard library only."""
from __future__ import annotations

import datetime as dt
import sys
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
