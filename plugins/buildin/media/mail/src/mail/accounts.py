"""Server presets and the rules an account has to meet. No password is kept here."""
from __future__ import annotations

import re

PRESETS: dict[str, dict] = {
    "gmail": {"label": "Gmail", "imap_host": "imap.gmail.com", "smtp_host": "smtp.gmail.com", "smtp_port": 465,
              "smtp_security": "ssl", "saves_sent": True,
              "help": "Turn on 2-step verification in your Google account and create an app password."},
    "icloud": {"label": "iCloud", "imap_host": "imap.mail.me.com", "smtp_host": "smtp.mail.me.com", "smtp_port": 587,
               "smtp_security": "starttls", "help": "Create an app-specific password at account.apple.com."},
    "gmx": {"label": "GMX", "imap_host": "imap.gmx.net", "smtp_host": "mail.gmx.net", "smtp_port": 587,
            "smtp_security": "starttls", "help": "Allow POP3/IMAP access in the GMX settings first."},
    "webde": {"label": "WEB.DE", "imap_host": "imap.web.de", "smtp_host": "smtp.web.de", "smtp_port": 587,
              "smtp_security": "starttls", "help": "Allow POP3/IMAP access in the WEB.DE settings first."},
    "yahoo": {"label": "Yahoo", "imap_host": "imap.mail.yahoo.com", "smtp_host": "smtp.mail.yahoo.com",
              "smtp_port": 465, "smtp_security": "ssl", "help": "Create an app password in your Yahoo account."},
    "fastmail": {"label": "Fastmail", "imap_host": "imap.fastmail.com", "smtp_host": "smtp.fastmail.com",
                 "smtp_port": 465, "smtp_security": "ssl", "help": "Create an app password in the Fastmail settings."},
    "custom": {"label": "Other server", "imap_host": "", "smtp_host": "", "smtp_port": 465, "smtp_security": "ssl",
               "help": "The IMAP and SMTP server names your provider gives you."},
}
LOOPBACK = ("127.0.0.1", "localhost", "::1")
# Nothing a header parser reads as a comment, group, quoted or encoded word: what is shown is where it goes.
_PLAIN = r"[^@\s<>\",;:()\[\]\\\x00-\x1f\x7f]"
_ADDRESS = re.compile(rf"{_PLAIN}{{1,64}}@{_PLAIN}{{1,253}}\.{_PLAIN}{{2,63}}")
_HOST = re.compile(r"[A-Za-z0-9.\-:]{1,253}")


class MailError(ValueError):
    """A request that breaks a rule; the message says which."""


def address(value: str) -> str:
    value = (value or "").strip()
    if not _ADDRESS.fullmatch(value) or "=?" in value:
        raise MailError(f"not an e-mail address: {value[:80]!r}")
    local, _, domain = value.rpartition("@")
    if not domain.isascii():
        # The technical form is where the mail goes, and a look-alike letter shows in it.
        try:
            if any(c in domain for c in "\u00df\u03c2\u200c\u200d"):  # Python's encoder would change the domain
                raise UnicodeError
            domain = domain.encode("idna").decode("ascii")
        except UnicodeError:
            raise MailError(f"write the domain of {value[:80]!r} in its technical form (xn--...)") from None
    return f"{local}@{domain}"


def _no_control(value: str, what: str) -> str:
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise MailError(f"the {what} contains a control character")
    return value


def account(data: dict) -> dict:
    """A clean account record from what the person typed. TLS is required, except for a server on this machine."""
    provider = str(data.get("provider") or "custom")
    if provider not in PRESETS:
        raise MailError("unknown provider")
    preset = PRESETS[provider]
    record = {
        "provider": provider,
        "email": address(data.get("email", "")),
        "name": " ".join(str(data.get("name") or "").split())[:120],
        "username": _no_control(str(data.get("username") or data.get("email") or "").strip()[:200], "user name"),
        "imap_host": str(data.get("imap_host") or preset["imap_host"]).strip().lower(),
        "imap_port": int(data.get("imap_port") or 993),
        "imap_security": str(data.get("imap_security") or "ssl"),
        "smtp_host": str(data.get("smtp_host") or preset["smtp_host"]).strip().lower(),
        "smtp_port": int(data.get("smtp_port") or preset["smtp_port"]),
        "smtp_security": str(data.get("smtp_security") or preset["smtp_security"]),
        "signature": str(data.get("signature") or "")[:2000],
        "saves_sent": bool(preset.get("saves_sent")),
    }
    for side in ("imap", "smtp"):
        host, port, security = record[f"{side}_host"], record[f"{side}_port"], record[f"{side}_security"]
        if not _HOST.fullmatch(host):
            raise MailError(f"the {side.upper()} server name is missing or not a host name")
        if not 0 < port < 65536:
            raise MailError(f"the {side.upper()} port must be between 1 and 65535")
        if security not in ("ssl", "starttls", "none"):
            raise MailError("security is ssl, starttls or none")
        if security == "none" and host not in LOOPBACK:
            raise MailError("an unencrypted connection is only allowed to a server on this computer")
    return record
