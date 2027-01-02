"""Reading a message as text (HTML is never rendered) and building the ones we send."""
from __future__ import annotations

import datetime
import email
import email.policy
import html
import re
from email.header import decode_header
from email.message import EmailMessage
from email.utils import formataddr, formatdate, getaddresses, make_msgid, parsedate_to_datetime
from html.parser import HTMLParser

from .accounts import MailError

MAX_TEXT = 200_000
MAX_HEADER, MAX_ADDRESSES = 8_000, 64_000
MAX_NESTED, MAX_PARTS, MAX_WORK = 50, 500, 10_000_000  # WORK: containers times lines


class _Text(HTMLParser):
    """Visible text of an HTML mail: no script, no style, no remote content; link targets stay readable."""

    _BLOCK = {"p", "div", "br", "tr", "li", "h1", "h2", "h3", "h4", "table", "ul", "ol", "blockquote"}
    _SKIP = {"script", "style", "head", "title", "template", "noscript"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self._skip: list[str] = []
        self._href: tuple[str, int] | None = None

    def handle_starttag(self, tag, attrs):
        if self._skip == ["head"] and (tag == "body" or tag in self._BLOCK):
            self._skip = []  # </head> may be left out
        if tag in self._SKIP:
            self._skip.append(tag)
        elif tag in self._BLOCK:
            self.out.append("\n")
        if tag == "a":
            self._close_link()
            href = (dict(attrs).get("href") or "").strip()
            self._href = (href if href.lower().startswith(("http://", "https://", "mailto:")) else "", len(self.out))

    def _close_link(self) -> None:
        """One link is open at a time, as in a browser; nested ones would read the same text again and again."""
        if self._href:
            href, at = self._href
            self._href = None
            if href and href.removeprefix("mailto:") not in "".join(self.out[at:]):
                self.out.append(f" <{href[:300]}>")

    def handle_endtag(self, tag):
        if tag in self._skip:
            self._skip.remove(tag)
        elif tag in self._BLOCK:
            self.out.append("\n")
        if tag == "a":
            self._close_link()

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


class _Policy(email.policy.Compat32):
    """Headers stay plain text and have a maximum length: the structured parser takes time that grows with the square
    of a header's length, so one hostile mail would stop a whole folder from loading."""

    def header_source_parse(self, sourcelines):
        name, value = super().header_source_parse(sourcelines)
        return name, value[:MAX_ADDRESSES if name.lower() in ("to", "cc") else MAX_HEADER]

    def header_fetch_parse(self, name, value):
        return value if isinstance(value, str) else str(value)


_POLICY = _Policy()


def _header(message, name: str) -> str:
    """One header as it arrived, on one line; bytes outside ASCII are read as UTF-8."""
    value = str(message.get(name) or "")
    value = value.encode("utf-8", "surrogateescape").decode("utf-8", "replace")
    return _clean(re.sub(r"[\r\n]+[ \t]*", " ", value)).strip()


def _decoded(value: str) -> str:
    """Encoded words (=?utf-8?q?...?=) as text."""
    if "=?" not in value:
        return value
    try:
        out = ""
        for chunk, charset in decode_header(value):
            if isinstance(chunk, str):
                out += chunk
                continue
            try:
                out += chunk.decode(charset or "ascii", "replace")
            except LookupError:
                out += chunk.decode("utf-8", "replace")
        return _clean(" ".join(out.split()))
    except Exception:  # noqa: BLE001 — shown as it arrived
        return value


def _people(message, header: str) -> list[dict]:
    """The addresses are read first and the names decoded afterwards: an encoded name cannot add an address."""
    raw = _header(message, header)
    try:
        return [{"name": _decoded(name)[:200], "email": addr[:320]} for name, addr in getaddresses([raw]) if addr][:200]
    except Exception:  # noqa: BLE001 — hostile headers raise all sorts of things
        return [{"name": "", "email": raw[:320]}] if raw else []


def _when(message) -> str | None:
    try:
        when = parsedate_to_datetime(_header(message, "date"))
        return (when if when.tzinfo else when.replace(tzinfo=datetime.timezone.utc)).isoformat()
    except Exception:  # noqa: BLE001
        return None


def _summary(message) -> dict:
    return {"subject": _decoded(_header(message, "subject"))[:500], "from": _people(message, "from"),
            "to": _people(message, "to"), "cc": _people(message, "cc"), "date": _when(message),
            "message_id": _header(message, "message-id")[:1000]}


def summary(raw_headers: bytes) -> dict:
    return _summary(email.message_from_bytes(raw_headers, policy=_POLICY))


def _read(raw: bytes):
    """(message, readable). A structure built to exhaust the reader is not taken apart; its headers still show."""
    lowered = raw.lower()
    nested, parts_ = lowered.count(b"message/rfc822"), lowered.count(b"multipart/")
    if nested <= MAX_NESTED and parts_ * raw.count(b"\n") <= MAX_WORK:
        try:
            return email.message_from_bytes(raw, policy=_POLICY), True
        except RecursionError:
            pass
    head = re.split(rb"\r?\n\r?\n", raw[:1_000_000], maxsplit=1)[0]
    return email.message_from_bytes(head + b"\r\n\r\n", policy=_POLICY), False


def _kind(part) -> str:
    return part.get_content_type()


def _disposition(part) -> str:
    return _header(part, "content-disposition").split(";")[0].strip().lower()


def _filename(part) -> str:
    try:
        name = (part.get_filename() or "").encode("utf-8", "surrogateescape").decode("utf-8", "replace")
        return _decoded(name)
    except Exception:  # noqa: BLE001
        return ""


def _leaves(message) -> list:
    """Every part that is not a container, in order. A mail attached to a mail is one part."""
    found, stack = [], [message]
    while stack and len(found) < MAX_PARTS:
        part = stack.pop()
        if part.is_multipart() and _kind(part) != "message/rfc822":
            stack.extend(reversed(part.get_payload()))
        else:
            found.append(part)
    return found


def _body(part, depth: int = 0) -> tuple[str, str] | None:
    """(type, text) of what the sender wrote: plain text where both are offered."""
    kind = _kind(part)
    if depth > 50 or kind == "message/rfc822":
        return None
    if part.is_multipart():
        choices = (_body(p, depth + 1) for p in part.get_payload())
        if kind == "multipart/alternative":
            offered = [c for c in choices if c]
            return next((c for c in offered if c[0] == "text/plain"), offered[0] if offered else None)
        return next((c for c in choices if c), None)
    if kind not in ("text/plain", "text/html") or _disposition(part) == "attachment":
        return None
    data = part.get_payload(decode=True) or b""
    try:
        return kind, data.decode(part.get_content_charset() or "utf-8", "replace")
    except (LookupError, ValueError, TypeError, AttributeError):
        return kind, data.decode("utf-8", "replace")


def _parts(message) -> list[tuple[str, str, bytes, str]]:
    found = []
    for index, part in enumerate(_leaves(message)):
        kind, name = _kind(part), _filename(part)
        if _disposition(part) != "attachment" and not name and kind in ("text/plain", "text/html"):
            continue
        try:
            if kind == "message/rfc822" and part.is_multipart():
                data, name = part.get_payload(0).as_bytes(policy=email.policy.compat32), name or f"mail-{index}.eml"
            else:
                data = part.get_payload(decode=True) or b""
        except Exception:  # noqa: BLE001 — one broken part never hides the others
            data = b""
        name = re.sub(r"[\x00-\x1f/\\]+", "_", name or f"part-{index}.{kind.split('/')[-1]}").strip(" .")[:120]
        found.append((name or f"part-{index}", kind, data, _header(part, "content-id").strip("<>")))
    return found


def parts(raw: bytes) -> list[tuple[str, str, bytes, str]]:
    """Every attachment: (file name, content type, bytes, content id)."""
    return _parts(_read(raw)[0])


def parse(raw: bytes) -> dict:
    message, readable = _read(raw)
    text = "" if readable else "(this message is built in a way that cannot be read here; open it at your provider)"
    try:
        body = _body(message) if readable else None
        if body:
            text = html_to_text(body[1]) if body[0] == "text/html" else body[1]
    except Exception:  # noqa: BLE001 — a broken structure must still open
        text = "(this message could not be decoded)"
    result = _summary(message)
    found = _parts(message) if readable else []
    result.update({
        "text": _clean(text).replace("\r\n", "\n")[:MAX_TEXT], "reply_to": _people(message, "reply-to"),
        "references": _header(message, "references")[-4000:],
        "attachments": [{"index": i, "name": n, "type": t, "size": len(d)} for i, (n, t, d, _) in enumerate(found)],
        "invite": next((d.decode("utf-8", "replace") for _, t, d, _ in found if t == "text/calendar"), None),
    })
    return result


class _SendPolicy(email.policy.EmailPolicy):
    """Message ids are written as they are: encoded, no mail program finds the conversation again."""

    def _fold(self, name, value, refold_binary=False):
        if name.lower() in ("in-reply-to", "references", "message-id"):
            return f"{name}: " + f"{self.linesep} ".join(str(value).split()) + self.linesep
        return super()._fold(name, value, refold_binary)


def _ids(value: str) -> list[str]:
    return re.findall(r"<[!-;=?-~]{1,900}>", value)


def build(*, sender: tuple[str, str], to: list[str], cc: list[str], bcc: list[str], subject: str, body: str,
          attachments: list[tuple[str, str, bytes]] = (), inline: list[tuple[str, str, bytes]] = (),
          in_reply_to: str = "", references: str = "", calendar: tuple[str, str] | None = None) -> EmailMessage:
    """``inline``: pictures shown inside the text; ``calendar``: (ics text, METHOD) of an invitation or reply."""
    for value in (subject, in_reply_to, references, sender[0], *to, *cc, *bcc):
        if "\n" in value or "\r" in value:
            raise MailError("a header cannot contain a line break")
    if not (to or cc or bcc):
        raise MailError("there is no recipient")
    message = EmailMessage(policy=_SendPolicy(linesep="\r\n"))
    message["From"] = formataddr(sender)
    for header, values in (("To", to), ("Cc", cc), ("Bcc", bcc)):
        if values:
            message[header] = ", ".join(values)
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = make_msgid(domain=sender[1].split("@")[-1])
    answered = _ids(in_reply_to)[:1]
    if answered:
        message["In-Reply-To"] = answered[0]
        message["References"] = " ".join(dict.fromkeys(_ids(references)[-20:] + answered))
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
        # A mail as an attachment travels as a plain file: as message/rfc822 it must not be base64 (RFC 2046).
        main, _, sub = ("application/octet-stream" if kind.startswith("message/") else kind.split(";")[0]).partition("/")
        message.add_attachment(data, maintype=main or "application", subtype=sub or "octet-stream", filename=name)
    return message
