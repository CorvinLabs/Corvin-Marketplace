"""IMAP and SMTP for one account. A connection lives for one operation; certificates are always verified."""
from __future__ import annotations

import base64
import contextlib
import imaplib
import re
import smtplib
import ssl
from typing import Iterator

from . import message as messages
from .accounts import MailError

TIMEOUT = 30
MAX_MESSAGE = 50 * 1024 * 1024
imaplib._MAXLINE = max(imaplib._MAXLINE, 20_000_000)  # one SEARCH answer is one line
_SIZE = re.compile(rb"RFC822\.SIZE (\d+)")
# Used only where a server marks no special folders.
_NAMES = {"sent": ("sent", "sent items", "sent messages", "gesendet", "gesendete objekte"),
          "trash": ("trash", "deleted items", "deleted messages", "papierkorb", "gel&apy-scht"),
          "archive": ("archive", "archiv"), "junk": ("junk", "spam"), "drafts": ("drafts", "entw&apw-rfe")}
_HEADERS = "BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID CONTENT-TYPE)]"
_LIST = re.compile(rb'\((?P<flags>[^)]*)\) (?P<sep>"[^"]*"|NIL) (?P<name>.+)')
_UID = re.compile(rb"UID (\d+)")
_FLAGS = re.compile(rb"FLAGS \(([^)]*)\)")
_ROLES = {"\\sent": "sent", "\\drafts": "drafts", "\\trash": "trash", "\\junk": "junk", "\\archive": "archive",
          "\\all": "archive"}


class TransportError(RuntimeError):
    """The server said no or could not be reached. The message never contains the password."""

    unknown = False  # True: the connection broke while sending, the mail may be out


def _utf7(name: str) -> str:
    """IMAP's modified UTF-7 folder names."""
    def decode(match: re.Match) -> str:
        chunk = match.group(1)
        if not chunk:
            return "&"
        data = chunk.replace(",", "/")
        try:
            return base64.b64decode(data + "=" * (-len(data) % 4)).decode("utf-16-be")
        except (ValueError, UnicodeDecodeError):
            return match.group(0)
    return re.sub(r"&([^-]*)-", decode, name)


def _quoted(value: str) -> str:
    if any(c in value for c in "\r\n\0"):
        raise MailError("a folder or search text cannot contain a line break")
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


@contextlib.contextmanager
def imap(account: dict, password: str) -> Iterator[imaplib.IMAP4]:
    if any(c in password for c in "\r\n\0"):
        raise MailError("the password cannot contain a line break")
    client = None
    try:
        context = ssl.create_default_context()
        if account["imap_security"] == "ssl":
            client = imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], ssl_context=context, timeout=TIMEOUT)
        else:
            client = imaplib.IMAP4(account["imap_host"], account["imap_port"], timeout=TIMEOUT)
            if account["imap_security"] == "starttls":
                client.starttls(ssl_context=context)
        if (account["username"] + password).isascii():
            client.login(_quoted(account["username"]), password)
        else:
            client.authenticate("PLAIN", lambda _: f"\0{account['username']}\0{password}".encode())
        # Servers such as Gmail announce MOVE and UIDPLUS only after the sign-in.
        status, data = client.capability()
        if status == "OK" and data and data[-1]:
            client.capabilities = tuple(data[-1].decode("ascii", "replace").upper().split())
        yield client
    except imaplib.IMAP4.error as exc:
        text = str(exc).replace(password, "***") if password else str(exc)
        raise TransportError(f"the mail server refused: {text[:200]}") from None
    except (OSError, ssl.SSLError) as exc:
        raise TransportError(f"the mail server could not be reached ({type(exc).__name__})") from None
    finally:
        if client is not None:
            with contextlib.suppress(Exception):
                client.logout()


def folders(client) -> list[dict]:
    status, lines = client.list()
    if status != "OK":
        raise TransportError("the server did not list the folders")
    out = []
    for line in lines:
        match = _LIST.match(line) if isinstance(line, bytes) else None
        if not match:
            continue
        flags = match["flags"].decode("ascii", "replace").lower().split()
        if "\\noselect" in flags:
            continue
        raw = match["name"].strip()
        name = raw[1:-1].replace(b'\\"', b'"').replace(b"\\\\", b"\\") if raw.startswith(b'"') else raw
        identifier = name.decode("ascii", "replace")
        role = next((_ROLES[f] for f in flags if f in _ROLES), "inbox" if identifier.upper() == "INBOX" else "")
        out.append({"id": identifier, "name": _utf7(identifier), "role": role})
    for role, names in _NAMES.items():
        if not any(f["role"] == role for f in out):
            match = next((f for f in out if not f["role"] and re.split(r"[./]", f["id"])[-1].lower() in names), None)
            if match:
                match["role"] = role
    order = {"inbox": 0, "drafts": 1, "sent": 2, "archive": 3, "junk": 4, "trash": 5, "": 6}
    return sorted(out, key=lambda f: (order[f["role"]], f["name"].lower()))


def _select(client, folder: str, readonly: bool, validity: int = 0) -> int:
    """``validity``: the numbering the caller's message number belongs to. A server may renumber a folder; the old
    number then names another mail."""
    status, data = client.select(_quoted(folder), readonly=readonly)
    if status != "OK":
        raise TransportError(f"the folder {_utf7(folder)!r} cannot be opened")
    if validity and _validity(client) not in (0, int(validity)):
        raise TransportError("the server renumbered this folder; refresh the list and choose the mail again")
    return int(data[0] or 0)


def _validity(client) -> int:
    found = (client.untagged_responses.get("UIDVALIDITY") or [b"0"])[-1]
    return int(found) if found and found.isdigit() else 0


def _summaries(data) -> list[dict]:
    items = []
    for index, part in enumerate(data):
        if not isinstance(part, tuple):
            continue
        meta = part[0] + (data[index + 1] if index + 1 < len(data) and isinstance(data[index + 1], bytes) else b"")
        uid = _UID.search(meta)
        if not uid:
            continue
        flags = (_FLAGS.search(meta) or [None, b""])[1].decode("ascii", "replace").lower()
        if "\\deleted" in flags:  # moved away on a server that cannot remove it from here
            continue
        try:
            item = messages.summary(part[1])
        except Exception:  # noqa: BLE001 — one unreadable message never hides the others
            item = {"subject": "(unreadable header)", "from": [], "to": [], "cc": [], "date": None, "message_id": ""}
        item.update({"uid": int(uid[1]), "seen": "\\seen" in flags, "answered": "\\answered" in flags,
                     "flagged": "\\flagged" in flags, "has_attachment": b"multipart/mixed" in part[1].lower()})
        items.append(item)
    return sorted(items, key=lambda i: i["uid"], reverse=True)


def search(client, folder: str, query: str = "", limit: int = 50, unread_only: bool = False) -> dict:
    """Newest first: header summaries of up to ``limit`` messages."""
    exists = _select(client, folder, readonly=True)
    validity = _validity(client)
    limit = max(1, min(limit, 200))
    what = f"(UID FLAGS RFC822.SIZE {_HEADERS})"
    text = query.strip()[:200]
    if not text and not unread_only:  # no search: the last messages by position, however large the folder
        if not exists:
            return {"total": 0, "items": []}
        status, data = client.fetch(f"{max(1, exists - limit + 1)}:{exists}", what)
        if status != "OK":
            raise TransportError("the messages could not be read")
        return {"total": exists, "validity": validity, "items": _summaries(data)}
    criteria = ["UNSEEN"] if unread_only else []
    if text:
        if text.isascii():
            criteria += ["TEXT", _quoted(text)]
        else:
            client.literal = text.encode("utf-8")
            criteria = ["CHARSET", "UTF-8", *criteria, "TEXT"]
    status, data = client.uid("SEARCH", *(criteria or ["ALL"]))
    if status != "OK":
        raise TransportError("the search failed on the server")
    uids = data[0].split() if data and data[0] else []
    if not uids:
        return {"total": 0, "items": []}
    status, data = client.uid("FETCH", b",".join(uids[-limit:]).decode(), what)
    if status != "OK":
        raise TransportError("the messages could not be read")
    return {"total": len(uids), "validity": validity, "items": _summaries(data)}


def fetch(client, folder: str, uid: int, validity: int = 0) -> bytes:
    _select(client, folder, readonly=True, validity=validity)
    status, data = client.uid("FETCH", str(int(uid)), "(RFC822.SIZE)")
    size = _SIZE.search(b" ".join(d for d in data or [] if isinstance(d, bytes)))
    if size and int(size[1]) > MAX_MESSAGE:
        raise TransportError("that message is larger than 50 MB; open it at your provider")
    status, data = client.uid("FETCH", str(int(uid)), "(BODY.PEEK[])")
    raw = next((part[1] for part in data or [] if isinstance(part, tuple)), None)
    if status != "OK" or raw is None:
        raise TransportError("that message is no longer there")
    return raw


def set_flag(client, folder: str, uid: int, flag: str, on: bool) -> None:
    _select(client, folder, readonly=False)
    client.uid("STORE", str(int(uid)), "+FLAGS" if on else "-FLAGS", f"({flag})")


def move(client, folder: str, uid: int, target: str, validity: int = 0) -> None:
    _select(client, folder, readonly=False, validity=validity)
    number = str(int(uid))
    if "MOVE" in client.capabilities:
        status, _ = client.uid("MOVE", number, _quoted(target))
        if status != "OK":
            raise TransportError("the message could not be moved")
        return
    status, _ = client.uid("COPY", number, _quoted(target))
    if status != "OK":
        raise TransportError("the message could not be moved")
    status, _ = client.uid("STORE", number, "+FLAGS", "(\\Deleted)")
    # A plain EXPUNGE would also remove every other message marked as deleted.
    if status == "OK" and "UIDPLUS" in client.capabilities:
        client.uid("EXPUNGE", number)


def append(client, folder: str, raw: bytes) -> None:
    status, _ = client.append(_quoted(folder), "(\\Seen)", None, raw)
    if status != "OK":
        raise TransportError("the server did not store the copy")


def send(account: dict, password: str, message, recipients: list[str]) -> int:
    """To exactly ``recipients``, never to what a header parser makes of the message. Returns how many the server
    refused; if it refused all of them this raises."""
    server = None
    handing_over = False
    try:
        context = ssl.create_default_context()
        if account["smtp_security"] == "ssl":
            server = smtplib.SMTP_SSL(account["smtp_host"], account["smtp_port"], timeout=TIMEOUT, context=context)
        else:
            server = smtplib.SMTP(account["smtp_host"], account["smtp_port"], timeout=TIMEOUT)
        if account["smtp_security"] == "starttls":
            server.starttls(context=context)
        if (account["username"] + password).isascii():
            server.login(account["username"], password)
        else:
            token = base64.b64encode(f"\0{account['username']}\0{password}".encode()).decode()
            if server.docmd("AUTH", "PLAIN " + token)[0] != 235:
                raise smtplib.SMTPAuthenticationError(535, b"refused")
        handing_over = True
        return len(server.send_message(message, from_addr=account["email"], to_addrs=recipients))
    except smtplib.SMTPAuthenticationError:
        raise TransportError("the server did not accept the user name or password") from None
    except smtplib.SMTPRecipientsRefused:
        raise TransportError("the server refused every recipient; nothing was sent") from None
    except smtplib.SMTPNotSupportedError:
        raise TransportError("this mail server cannot send to an address with special letters; nothing was sent") from None
    except (smtplib.SMTPException, OSError, ssl.SSLError) as exc:
        error = TransportError(f"sending failed ({type(exc).__name__})")
        # An answer with a code is a clear no; a broken line or a time-out is not.
        error.unknown = handing_over and not isinstance(exc, smtplib.SMTPResponseException)
        if error.unknown:
            error.args = (f"the connection broke while sending ({type(exc).__name__}); look into Sent before you send again",)
        raise error from None
    finally:
        if server is not None:  # a failed goodbye after an accepted mail is not a failed send
            with contextlib.suppress(Exception):
                server.quit()
            server.close()
