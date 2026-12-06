"""The welcome video: where it may come from, and how a bad source is refused.

A source is either ``bundled`` (the CorvinTV intro shipped in this plugin's ``assets/``) or an
``https://`` URL on a short allowlist of Corvin's own hosts (on raw.githubusercontent.com only under
``/CorvinLabs/`` - that host serves every GitHub user's files). Everything else - ``http://``,
``file://``, another host, a path - is refused before anything is fetched, so a request can
never make the console read a local file or reach into the network around it.

A fetched file is accepted only when it IS an MP4: at most 50 MB, and the ISO-BMFF ``ftyp``
box at byte 4, downloaded within :data:`TOTAL_DEADLINE_S` in total: every receive waits at most for the time that is
left (``TIMEOUT_S`` at most), so a server that trickles a byte at a time is cut at the deadline. Odd ports, backslashes and
percent-encoded separators are refused as invalid before anything is fetched. A source that is unreachable, times out, answers an error, or returns
something else raises :class:`VideoSourceError` with a sentence for the chat - the chat then
shows that sentence instead of an empty player.
"""
from __future__ import annotations

import os
import shutil
import posixpath
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable, Optional

BUNDLED_NAME = "daily-start-intro.mp4"
MAX_BYTES = 50 * 1024 * 1024
TIMEOUT_S = 15
#: The whole download, not one socket read: a server that trickles a byte every few seconds is cut here.
TOTAL_DEADLINE_S = 60
ALLOWED_HOSTS = frozenset({"corvin-labs.com", "www.corvin-labs.com", "raw.githubusercontent.com"})
#: raw.githubusercontent.com serves EVERY GitHub user's files: only CorvinLabs' own repositories are allowed there.
HOST_PATH_PREFIX = {"raw.githubusercontent.com": "/CorvinLabs/"}


class VideoSourceError(RuntimeError):
    """``str(exc)`` is the sentence shown in the chat. ``kind`` says whose fault it is, so a host never has to read the
    sentence to decide (R3-B7: "The video took too long to download" matched a text search for "too long" and was answered
    422 like a bad address): ``"invalid"`` - the source itself is refused before anything is fetched (the request is
    wrong, 422); ``"unreachable"`` - the source was allowed but did not deliver a usable MP4 (the far side or this
    installation, 502)."""

    KINDS = ("invalid", "unreachable")

    def __init__(self, message: str, kind: str = "unreachable") -> None:
        if kind not in self.KINDS:
            raise ValueError(f"kind must be one of {self.KINDS}")
        super().__init__(message)
        self.kind = kind


def _invalid(message: str) -> VideoSourceError:
    return VideoSourceError(message, kind="invalid")


def is_mp4_head(head: bytes) -> bool:
    return len(head) >= 12 and head[4:8] == b"ftyp"


def check_source(source: str) -> str:
    """Return ``"bundled"`` or the normalised https URL; raise for anything else."""
    if not isinstance(source, str) or not source.strip():
        raise _invalid("No video source given.")
    source = source.strip()
    if source == "bundled":
        return source
    if len(source) > 500:
        raise _invalid("The video source is too long.")
    if "\\" in source:
        raise _invalid("Invalid video source: a backslash is not allowed in the address.")
    try:
        u = urllib.parse.urlsplit(source)
        port = u.port                                   # ":abc" / ":99999" raise ValueError here (R2-B8: was a 500)
    except ValueError:
        raise _invalid("Invalid video source: the address is malformed (port).") from None
    if u.scheme != "https":
        raise _invalid("Invalid video source: only https addresses on corvin-labs.com or GitHub are allowed.")
    host = (u.hostname or "").lower()
    if host not in ALLOWED_HOSTS or u.username or u.password or (port not in (None, 443)):
        raise _invalid("Invalid video source: this server is not allowed.")
    path = u.path or "/"
    # conservative on every host: no encoded dot, slash, backslash or percent (double encoding), and the DECODED path
    # must already be normal - no "..", ".", "//" segments (R2-B8)
    low = path.lower()
    if any(x in low for x in ("%2e", "%2f", "%5c", "%25")):
        raise _invalid("Invalid video source: encoded path separators are not allowed.")
    decoded = urllib.parse.unquote(path)
    if "\\" in decoded or posixpath.normpath(decoded) + ("/" if decoded.endswith("/") and decoded != "/" else "") != decoded:
        raise _invalid("Invalid video source: this path is not allowed (not a plain path).")
    prefix = HOST_PATH_PREFIX.get(host)
    if prefix and not decoded.startswith(prefix):
        raise _invalid("Invalid video source: this GitHub path is not allowed (only CorvinLabs repositories).")
    return urllib.parse.urlunsplit(("https", host, path, u.query, ""))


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
    req = urllib.request.Request(url, headers={"User-Agent": "corvin-daily-start/1"})
    opener = urllib.request.build_opener(_CheckedRedirects)
    return opener.open(req, timeout=TIMEOUT_S)  # scheme and host checked above, every redirect hop checked again


def _socket_of(resp):
    """The socket under an ``http.client.HTTPResponse`` (or None for another file-like object)."""
    raw = getattr(getattr(resp, "fp", None), "raw", None)
    return getattr(raw, "_sock", None)


def _read_some(resp, n: int, left: float) -> bytes:
    """One read that never waits past ``left`` seconds: the socket's timeout is cut to the time that is left, and
    ``read1`` returns after ONE receive - ``read(n)`` keeps receiving until it has n bytes, so a server that trickles a byte
    at a time held it far past the total deadline (R2-B8: deadline 3 s, cut after 30 s)."""
    sock = _socket_of(resp)
    if sock is None:
        return resp.read(n)                             # not a socket-backed response (e.g. a test double)
    sock.settimeout(max(0.05, min(TIMEOUT_S, left)))
    return resp.read1(n)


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
                    raise VideoSourceError("The welcome video is missing from this installation of the plugin.")
                with path.open("rb") as fh:
                    shutil.copyfileobj(fh, out)
            else:
                try:
                    resp = (opener or _default_opener)(src)
                except urllib.error.HTTPError as exc:
                    raise VideoSourceError(f"The video is not reachable (HTTP {exc.code}).") from None
                except (urllib.error.URLError, OSError, ValueError) as exc:
                    raise VideoSourceError(f"The video is not reachable ({type(exc).__name__}).") from None
                deadline = time.monotonic() + TOTAL_DEADLINE_S
                with resp:
                    while True:
                        left = deadline - time.monotonic()
                        if left <= 0:
                            raise VideoSourceError(f"The video took too long to download (more than {TOTAL_DEADLINE_S} s).")
                        try:
                            chunk = _read_some(resp, 1 << 16, left)
                        except (TimeoutError, OSError) as exc:
                            if time.monotonic() >= deadline or isinstance(exc, TimeoutError):
                                raise VideoSourceError(
                                    f"The video took too long to download (more than {TOTAL_DEADLINE_S} s).") from None
                            raise VideoSourceError(f"The video is not reachable ({type(exc).__name__}).") from None
                        if not chunk:
                            break
                        size += len(chunk)
                        if size > MAX_BYTES:
                            raise VideoSourceError("The video is larger than 50 MB and is not taken over.")
                        out.write(chunk)
        with open(tmp, "rb") as fh:
            head = fh.read(16)
        size = os.path.getsize(tmp)
        if size == 0:
            raise VideoSourceError("The video source delivered an empty file.")
        if not is_mp4_head(head):
            raise VideoSourceError("The video source did not deliver an MP4 file.")
        os.replace(tmp, dest)
        return size
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
