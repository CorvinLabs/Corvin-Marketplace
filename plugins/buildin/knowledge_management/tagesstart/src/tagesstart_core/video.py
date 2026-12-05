"""The welcome video: where it may come from, and how a bad source is refused.

A source is either ``bundled`` (the CorvinTV intro shipped in this plugin's ``assets/``) or an
``https://`` URL on a short allowlist of Corvin's own hosts. Everything else - ``http://``,
``file://``, another host, a path - is refused before anything is fetched, so a request can
never make the console read a local file or reach into the network around it.

A fetched file is accepted only when it IS an MP4: at most 50 MB, and the ISO-BMFF ``ftyp``
box at byte 4. A source that is unreachable, times out, answers an error, or returns
something else raises :class:`VideoSourceError` with a sentence for the chat - the chat then
shows that sentence instead of an empty player.
"""
from __future__ import annotations

import os
import shutil
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable, Optional

BUNDLED_NAME = "tagesstart-intro.mp4"
MAX_BYTES = 50 * 1024 * 1024
TIMEOUT_S = 15
ALLOWED_HOSTS = frozenset({"corvin-labs.com", "www.corvin-labs.com", "raw.githubusercontent.com"})


class VideoSourceError(RuntimeError):
    """``str(exc)`` is the sentence shown in the chat."""


def is_mp4_head(head: bytes) -> bool:
    return len(head) >= 12 and head[4:8] == b"ftyp"


def check_source(source: str) -> str:
    """Return ``"bundled"`` or the normalised https URL; raise for anything else."""
    if not isinstance(source, str) or not source.strip():
        raise VideoSourceError("Keine Videoquelle angegeben.")
    source = source.strip()
    if source == "bundled":
        return source
    if len(source) > 500:
        raise VideoSourceError("Die Videoquelle ist zu lang.")
    u = urllib.parse.urlsplit(source)
    if u.scheme != "https":
        raise VideoSourceError("Ungültige Videoquelle: nur https-Adressen von corvin-labs.com oder GitHub sind erlaubt.")
    if (u.hostname or "").lower() not in ALLOWED_HOSTS or u.username or u.password or (u.port not in (None, 443)):
        raise VideoSourceError("Ungültige Videoquelle: dieser Server ist nicht freigegeben.")
    return urllib.parse.urlunsplit(("https", u.hostname.lower(), u.path or "/", u.query, ""))


class _CheckedRedirects(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only to a source that passes :func:`check_source` itself - an allowed host must not be able
    to send the console to another host or into the local network (adversarial review: redirect-based SSRF)."""

    max_redirections = 3

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        try:
            check_source(newurl)
        except VideoSourceError:
            raise urllib.error.HTTPError(newurl, code, "redirect to a host that is not allowed", headers, fp) from None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _default_opener(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "corvin-tagesstart/1"})
    opener = urllib.request.build_opener(_CheckedRedirects)
    return opener.open(req, timeout=TIMEOUT_S)  # scheme and host checked above, every redirect hop checked again


def fetch_to(source: str, plugin_dir: Path, dest: Path, *, opener: Optional[Callable] = None) -> int:
    """Copy the video named by ``source`` to ``dest`` (atomically). Returns its size in bytes."""
    src = check_source(source)
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".video-", suffix=".mp4", dir=str(dest.parent))
    size = 0
    try:
        with os.fdopen(fd, "wb") as out:
            if src == "bundled":
                path = Path(plugin_dir) / "assets" / BUNDLED_NAME
                if not path.is_file() or path.is_symlink():
                    raise VideoSourceError("Das Begrüßungsvideo fehlt in dieser Installation des Plugins.")
                with path.open("rb") as fh:
                    shutil.copyfileobj(fh, out)
            else:
                try:
                    resp = (opener or _default_opener)(src)
                except urllib.error.HTTPError as exc:
                    raise VideoSourceError(f"Das Video ist nicht erreichbar (HTTP {exc.code}).") from None
                except (urllib.error.URLError, OSError, ValueError) as exc:
                    raise VideoSourceError(f"Das Video ist nicht erreichbar ({type(exc).__name__}).") from None
                with resp:
                    while True:
                        chunk = resp.read(1 << 16)
                        if not chunk:
                            break
                        size += len(chunk)
                        if size > MAX_BYTES:
                            raise VideoSourceError("Das Video ist größer als 50 MB und wird nicht übernommen.")
                        out.write(chunk)
        with open(tmp, "rb") as fh:
            head = fh.read(16)
        size = os.path.getsize(tmp)
        if size == 0:
            raise VideoSourceError("Die Videoquelle hat eine leere Datei geliefert.")
        if not is_mp4_head(head):
            raise VideoSourceError("Die Videoquelle hat keine MP4-Datei geliefert.")
        os.replace(tmp, dest)
        return size
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
