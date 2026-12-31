"""Reading a message as text (HTML is never rendered) and building the ones we send."""
from __future__ import annotations

import datetime
import email
import email.policy
import html
import re
from email.message import EmailMessage
from email.utils import formataddr, formatdate, getaddresses, make_msgid, parsedate_to_datetime
from html.parser import HTMLParser

from .accounts import MailError

MAX_TEXT = 200_000


class _Text(HTMLParser):
    """Visible text of an HTML mail: no script, no style, no remote content; link targets stay readable."""

    _BLOCK = {"p", "div", "br", "tr", "li", "h1", "h2", "h3", "h4", "table", "ul", "ol", "blockquote"}
    _SKIP = {"script", "style", "head", "title", "template", "noscript"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self._skip = 0
        self._href: list[tuple[str, int]] = []

    def handle_starttag(self, tag, attrs):
        if tag in self._SKIP:
            self._skip += 1
        elif tag in self._BLOCK:
            self.out.append("\n")
        if tag == "a":
            href = (dict(attrs).get("href") or "").strip()
            self._href.append((href if href.lower().startswith(("http://", "https://", "mailto:")) else "", len(self.out)))

    def handle_endtag(self, tag):
        if tag in self._SKIP:
            self._skip = max(0, self._skip - 1)
        elif tag in self._BLOCK:
            self.out.append("\n")
        if tag == "a" and self._href:
            href, at = self._href.pop()
            label = "".join(self.out[at:]).strip()
            if href and href.removeprefix("mailto:") not in label:
                self.out.append(f" <{href[:300]}>")

    def handle_data(self, data):
        if not self._skip:
            self.out.append(data)


def html_to_text(source: str) -> str:
    parser = _Text()
    try:
        parser.feed(source[:2_000_000])
        parser.close()
    except Exception:  # noqa: BLE001 — a broken page must still show something
        return re.sub(r"<[^>]*>", " ", source)[:MAX_TEXT]
    # Line by line: a pattern that spans lines backtracks for hours on a hostile mail.
    out: list[str] = []
    for line in "".join(parser.out).split("\n"):
        line = " ".join(line.split())
        if line or (out and out[-1]):
            out.append(line)
    return "\n".join(out).strip()


def _clean(value: str) -> str:
    """Text that can be written as UTF-8 (a broken encoded word leaves surrogates)."""
    return value.encode("utf-8", "replace").decode("utf-8")


def _header(message, name: str) -> str:
    """One header as text; a header the parser cannot read is shown as it arrived."""
    try:
        return _clean(str(message.get(name) or ""))
    except Exception:  # noqa: BLE001 — hostile headers raise all sorts of things
        raw = next((v for k, v in message.raw_items() if k.lower() == name.lower()), "")
        return _clean(" ".join(str(raw).split()))


def _people(message, header: str) -> list[dict]:
    try:
        values = [str(v) for v in message.get_all(header, [])]
        return [{"name": _clean(name)[:200], "email": _clean(addr)[:320]} for name, addr in getaddresses(values) if addr][:200]
    except Exception:  # noqa: BLE001 — hostile headers raise all sorts of things
        raw = _header(message, header)
        return [{"name": "", "email": raw[:320]}] if raw else []


def _when(message) -> str | None:
    try:
        when = parsedate_to_datetime(str(message.get("date")))
        return (when if when.tzinfo else when.replace(tzinfo=datetime.timezone.utc)).isoformat()
    except Exception:  # noqa: BLE001
        return None


def summary(raw_headers: bytes) -> dict:
    message = email.message_from_bytes(raw_headers, policy=email.policy.default)
    return {"subject": _header(message, "subject")[:500], "from": _people(message, "from"),
            "to": _people(message, "to"), "cc": _people(message, "cc"), "date": _when(message),
            "message_id": _header(message, "message-id")[:500]}


def parts(raw: bytes) -> list[tuple[str, str, bytes, str]]:
    """Every attachment: (file name, content type, bytes, content id)."""
    message = email.message_from_bytes(raw, policy=email.policy.default)
    found = []
    for index, part in enumerate(message.walk()):
        kind = part.get_content_type()
        if part.is_multipart() and kind != "message/rfc822":
            continue
        disposition = part.get_content_disposition()
        try:
            name = part.get_filename()
        except Exception:  # noqa: BLE001
            name = None
        if disposition != "attachment" and not name and kind in ("text/plain", "text/html"):
            continue
        if kind == "message/rfc822":  # a mail attached to a mail
            data, name = part.get_payload(0).as_bytes(), name or f"mail-{index}.eml"
        else:
            data = part.get_payload(decode=True) or b""
        name = name and _clean(name)
        name = re.sub(r"[\x00-\x1f/\\]+", "_", name or f"part-{index}.{kind.split('/')[-1]}").strip(" .")[:120]
        found.append((name or f"part-{index}", kind, data, str(part.get("content-id") or "").strip("<>")))
    return found


def parse(raw: bytes) -> dict:
    message = email.message_from_bytes(raw, policy=email.policy.default)
    text = ""
    try:
        body = message.get_body(preferencelist=("plain", "html"))
        if body is not None:
            try:
                content = body.get_content()
            except (LookupError, ValueError):
                content = (body.get_payload(decode=True) or b"").decode("utf-8", "replace")
            text = html_to_text(content) if body.get_content_type() == "text/html" else content
    except Exception:  # noqa: BLE001 — a broken structure must still open
        text = "(this message could not be decoded)"
    result = summary(raw)
    found = parts(raw)
    result.update({
        "text": _clean(text).replace("\r\n", "\n")[:MAX_TEXT], "reply_to": _people(message, "reply-to"),
        "references": _header(message, "references")[:2000],
        "attachments": [{"index": i, "name": n, "type": t, "size": len(d)} for i, (n, t, d, _) in enumerate(found)],
        "invite": next((d.decode("utf-8", "replace") for _, t, d, _ in found if t == "text/calendar"), None),
    })
    return result


def build(*, sender: tuple[str, str], to: list[str], cc: list[str], bcc: list[str], subject: str, body: str,
          attachments: list[tuple[str, str, bytes]] = (), inline: list[tuple[str, str, bytes]] = (),
          in_reply_to: str = "", references: str = "", calendar: tuple[str, str] | None = None) -> EmailMessage:
    """``inline``: pictures shown inside the text; ``calendar``: (ics text, METHOD) of an invitation or reply."""
    for value in (subject, in_reply_to, references, sender[0], *to, *cc, *bcc):
        if "\n" in value or "\r" in value:
            raise MailError("a header cannot contain a line break")
    if not (to or cc or bcc):
        raise MailError("there is no recipient")
    message = EmailMessage(policy=email.policy.SMTP)
    message["From"] = formataddr(sender)
    for header, values in (("To", to), ("Cc", cc), ("Bcc", bcc)):
        if values:
            message[header] = ", ".join(values)
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = make_msgid(domain=sender[1].split("@")[-1])
    if in_reply_to:
        message["In-Reply-To"] = in_reply_to
        message["References"] = f"{references} {in_reply_to}".strip()
    message.set_content(body or " ")
    ids = [make_msgid()[1:-1] for _ in inline]
    paragraphs = "".join(f"<p>{html.escape(p).replace(chr(10), '<br>')}</p>" for p in (body or "").split("\n\n") if p.strip())
    pictures = "".join(f'<p><img src="cid:{cid}" alt="{html.escape(name)}" style="max-width:100%"></p>'
                       for cid, (name, _, _) in zip(ids, inline))
    message.add_alternative(f"<!doctype html><html><body>{paragraphs}{pictures}</body></html>", subtype="html")
    page = message.get_payload()[1]
    for cid, (name, kind, data) in zip(ids, inline):
        main, _, sub = kind.partition("/")
        page.add_related(data, maintype=main, subtype=sub or "octet-stream", cid=f"<{cid}>", filename=name)
    if calendar:
        message.add_alternative(calendar[0], subtype="calendar", params={"method": calendar[1]})
    for name, kind, data in attachments:
        main, _, sub = kind.split(";")[0].partition("/")
        message.add_attachment(data, maintype=main or "application", subtype=sub or "octet-stream", filename=name)
    return message
