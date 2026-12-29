#!/usr/bin/env python3
"""Create — or bring up to date — a tenant's own knowledge base.

    python3 kb_init.py --target <CORVIN_HOME>/tenants/<tenant>/knowledge

The CorvinOS host runs this (as a subprocess, stdlib only) once the Knowledge Graph plugin is
enabled for a tenant; the board projector then reads the result like any Corvin-Knowledge
checkout: `scripts/kb.py` + `kb/_meta/sources.yaml` in a git repository.

* **created** — `target` did not exist or was an empty directory: the template
  (`kb_template/`) and the engine (`kb_engine/`) are copied, `git init -b main`, one commit.
* **ok** — a knowledge base this plugin created (marker `kb/_meta/tenant_kb.json`) whose
  engine already matches `kb_engine/ENGINE.json`: nothing is written.
* **upgraded** — same, but the engine differs: the engine files (and only those) are
  replaced and committed. The operator's entities are never touched.
* **refused** — `target` holds something this plugin did not create: nothing is written.

An interrupted creation recovers. The knowledge base is built in a temporary sibling directory
(`.<name>.kb-init-*`) and renamed into place, so a kill leaves no half-made `target`. What an older
version left behind is finished on the next run (**created**, ``"resumed": true``): a directory that
holds nothing but (possibly cut off) copies of this plugin's own files is rebuilt, and one that carries
the marker but no commit yet is completed in place without overwriting a single existing file.

Prints one JSON object; exit 0 for created/ok/upgraded, 2 for refused/error.

``--no-engine`` creates the scaffold WITHOUT an engine copy (``scripts/`` is not written; the marker
says ``"engine": "external"``). A CorvinOS PROJECT's ``docs/`` is run by the engine of the tenant's
bound knowledge base (``kb.py --repo <docs>``): the path gate pins ``kb.py`` to a few locations, so a
copy inside a project would be refused for agent sessions and would drift from the host's engine.
Such a scaffold is never "upgraded" (there is no engine to refresh). ``--no-git`` additionally leaves
version control to the caller (a project whose ``docs/`` lives in the project's own git root).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE / "kb_engine"
TEMPLATE = HERE / "kb_template"
MARKER = Path("kb") / "_meta" / "tenant_kb.json"
EXTERNAL = "external"   # marker value: the engine of the bound knowledge base runs this scaffold
CREATED_BY = "corvin_knowledge plugin"
_TMP_TAG = ".kb-init-"      # temporary siblings of the target: .<target name>.kb-init-<random>
_TMP_STALE_S = 3600.0       # a temporary sibling this old belongs to a killed run (the host allows one run 120 s)
_LOCK_STALE_S = 600.0       # the same for a git lock file in a repository that never got its first commit
_AUTHOR = ("-c", "user.name=kb-init", "-c", "user.email=kb@corvin.local",
           "-c", f"core.hooksPath={os.devnull}", "-c", "commit.gpgsign=false")


class InitError(Exception):
    pass


def _lf(data: bytes) -> bytes:
    """The committed (LF) form of an engine file. A Windows checkout with core.autocrlf=true
    (Git for Windows' default) has CRLF on disk; Python reads CRLF exactly as LF, so the
    CRLF->LF form IS the reviewed code. ENGINE.json and the CorvinOS path-gate pins are
    taken from the LF blob, and a tenant KB always receives the LF bytes."""
    return data.replace(b"\r\n", b"\n")


def _digest(path: Path) -> str:
    return hashlib.sha256(_lf(path.read_bytes())).hexdigest()


def engine_manifest() -> dict:
    m = json.loads((ENGINE / "ENGINE.json").read_text(encoding="utf-8"))
    for name, digest in m["files"].items():
        if _digest(ENGINE / name) != digest:
            raise InitError(f"kb_engine/{name} does not match ENGINE.json — refusing to install a modified engine")
    return m


def _git_run(repo: Path, *args: str) -> "subprocess.CompletedProcess[str]":
    env = {k: v for k, v in os.environ.items() if k not in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")}
    # never a repository ABOVE the target: with a half-made .git, git would otherwise walk up and
    # commit into whatever repository encloses the tenant home
    env.update(GIT_TERMINAL_PROMPT="0", GIT_CEILING_DIRECTORIES=str(repo.resolve().parent))
    return subprocess.run(["git", "-C", str(repo), *_AUTHOR, *args], capture_output=True, text=True,
                          env=env, encoding="utf-8", errors="replace")


def _git(repo: Path, *args: str) -> str:
    r = _git_run(repo, *args)
    if r.returncode != 0:
        raise InitError(f"git {args[0]} failed: {(r.stderr or r.stdout).strip()[:300]}")
    return r.stdout.strip()


def _copy_engine(target: Path, files: dict) -> None:
    (target / "scripts").mkdir(parents=True, exist_ok=True)
    for name in files:
        dst = target / "scripts" / name
        if dst.is_symlink():
            raise InitError(f"scripts/{name} is a symlink — refusing to write through it")
        fd, tmp = tempfile.mkstemp(dir=dst.parent, prefix=f".{name}.")
        with os.fdopen(fd, "wb") as fh:
            fh.write(_lf((ENGINE / name).read_bytes()))   # LF: byte-identical to the pinned blob
        os.replace(tmp, dst)


def _engine_matches(target: Path, files: dict) -> bool:
    for name, digest in files.items():
        p = target / "scripts" / name
        # exact bytes, not the LF-normalised form: a CRLF engine in a tenant KB is rewritten
        # to LF, so the path gate's byte pin always matches what the KB runs
        if not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest() != digest:
            return False
    return True


def _template_files() -> "dict[str, bytes]":
    """Target-relative path -> content (LF: a Windows checkout of the template is CRLF)."""
    out: dict[str, bytes] = {}
    for src in TEMPLATE.rglob("*"):
        if src.is_dir() or "__pycache__" in src.parts:
            continue
        name = src.relative_to(TEMPLATE).as_posix()
        out["." + name if name in ("gitignore", "gitattributes") else name] = _lf(src.read_bytes())
    return out


def _write_marker(target: Path, marker: dict) -> None:
    """Atomic: the marker is what makes a directory ours, so it is never half-written."""
    dst = target / MARKER
    fd, tmp = tempfile.mkstemp(dir=dst.parent, prefix=f".{dst.name}.")
    with os.fdopen(fd, "wb") as fh:
        fh.write((json.dumps(marker, indent=2, sort_keys=True) + "\n").encode("utf-8"))
    os.chmod(tmp, 0o644)
    os.replace(tmp, dst)


def _marker_for(m: dict, engine: bool) -> dict:
    return {"created_by": CREATED_BY, **({"engine_commit": m["source_commit"]} if engine else {"engine": EXTERNAL})}


def _init_repo(target: Path) -> None:
    # `git init -b` needs git >= 2.28; set the branch explicitly so older git works too
    _git(target, "init", "-q")
    _git(target, "symbolic-ref", "HEAD", "refs/heads/main")
    _git(target, "add", "-A")
    _git(target, "commit", "-q", "-m", "kb: initialise this tenant's knowledge base")


def _populate(target: Path, m: dict, *, engine: bool, git: bool) -> None:
    for name, data in _template_files().items():
        dst = target / name
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
    if engine:
        _copy_engine(target, m["files"])
    _write_marker(target, _marker_for(m, engine))
    if git:
        _init_repo(target)


def _rmtree(path: Path) -> None:
    """Remove a directory THIS plugin made (git's object files are read-only, which Windows refuses to delete)."""
    def _retry(func, p, _exc):
        try:
            os.chmod(p, stat.S_IWRITE | stat.S_IREAD)
            func(p)
        except OSError:
            pass
    shutil.rmtree(path, onerror=_retry)


def _temp_sibling(target: Path) -> Path:
    return target.with_name(f".{target.name}{_TMP_TAG}{uuid.uuid4().hex[:12]}")


def _drop_stale_temps(target: Path) -> None:
    prefix = f".{target.name}{_TMP_TAG}"
    for p in target.parent.iterdir():
        try:
            if p.name.startswith(prefix) and not p.is_symlink() and p.is_dir() \
                    and time.time() - p.stat().st_mtime > _TMP_STALE_S:
                _rmtree(p)
        except OSError:
            continue


def _rename(src: Path, dst: Path) -> None:
    for attempt in range(5):
        try:
            os.rename(src, dst)
            return
        except PermissionError:          # Windows: a virus scanner holds a file for a moment
            if attempt == 4:
                raise
            time.sleep(0.2)


def _create(target: Path, m: dict, *, engine: bool = True, git: bool = True) -> dict:
    """Build the knowledge base next to *target* and rename it into place. *target* is absent, empty, or an
    interrupted creation (:func:`_is_our_partial`), which is only removed once its replacement is complete."""
    target.parent.mkdir(parents=True, exist_ok=True)
    _drop_stale_temps(target)
    tmp = _temp_sibling(target)
    old = None
    tmp.mkdir()
    try:
        _populate(tmp, m, engine=engine, git=git)
        if target.exists():
            if any(target.iterdir()):
                if not _is_our_partial(target, m):
                    raise InitError("the directory was filled by somebody else meanwhile")
                old = _temp_sibling(target)
                _rename(target, old)
                if not _is_our_partial(old, m):      # somebody wrote into it meanwhile: theirs now
                    raise InitError("the directory changed while it was being repaired")
            else:
                target.rmdir()
        _rename(tmp, target)
    except BaseException:
        if old is not None and not target.exists():
            _rename(old, target)
        _rmtree(tmp)
        raise
    out = {"status": "created", "git": git}
    if old is not None:
        _rmtree(old)
        out["resumed"] = True
    out.update({"engine_commit": m["source_commit"]} if engine else {"engine": EXTERNAL})
    return out


def _is_our_partial(target: Path, m: dict) -> bool:
    """True when *target* holds nothing but what an interrupted creation writes: every file is one of the
    template's, engine's or marker's paths and its content is the beginning of (or all of) what this plugin
    writes there. Such a directory carries no information of anybody else's; anything more is not touched."""
    expected = {k: [v] for k, v in _template_files().items()}
    for name in m["files"]:
        expected[f"scripts/{name}"] = [_lf((ENGINE / name).read_bytes())]
    expected[MARKER.as_posix()] = [(json.dumps(_marker_for(m, e), indent=2, sort_keys=True) + "\n").encode("utf-8")
                                   for e in (True, False)]
    dirs = {p.as_posix() for k in expected for p in Path(k).parents}
    found = False
    for p in target.rglob("*"):
        rel = p.relative_to(target).as_posix()
        if p.is_symlink():
            return False
        if p.is_dir():
            if rel not in dirs:
                return False
            continue
        wants = expected.get(rel)
        if wants is None and rel.startswith("scripts/."):      # _copy_engine's temporary: .<name>.<random>
            wants = next((expected[f"scripts/{n}"] for n in m["files"] if p.name.startswith(f".{n}.")), None)
        if wants is None or not p.is_file():
            return False
        data = p.read_bytes()
        if not any(w.startswith(data) for w in wants):
            return False
        found = found or len(data) >= 40     # an empty file of the same name proves nothing
    return found


def _never_committed(target: Path) -> bool:
    """No repository, or one that never got its first commit. A repository with ANY history whose HEAD cannot be
    read (damaged, foreign owner) is not that: it is left exactly as it is."""
    g = target / ".git"
    if g.is_symlink() or g.is_file():
        return False
    if not g.exists():
        return True
    if (g / "packed-refs").exists():
        return False
    refs = g / "refs"
    if refs.is_dir() and any(p.is_file() and not p.name.endswith(".lock") for p in refs.rglob("*")):
        return False
    log = g / "logs" / "HEAD"
    if log.is_file() and log.stat().st_size:
        return False
    if (g / "reftable").exists() and _git_run(target, "for-each-ref").stdout.strip():
        return False
    return _git_run(target, "rev-parse", "--verify", "-q", "HEAD^{commit}").returncode != 0


def _finish(target: Path, m: dict, *, engine: bool) -> dict:
    """Complete a marked knowledge base that has no commit yet. Existing files are never overwritten (the
    operator may have written into it); only the engine is brought to the pinned bytes."""
    for name, data in _template_files().items():
        dst = target / name
        if dst.is_symlink() or dst.exists():
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
    if engine:
        _copy_engine(target, m["files"])
        _write_marker(target, _marker_for(m, True))
    for lock in ("index.lock", "HEAD.lock", "config.lock", "refs/heads/main.lock"):
        p = target / ".git" / lock          # left by a killed git; a running one is younger
        try:
            if time.time() - p.stat().st_mtime > _LOCK_STALE_S:
                p.unlink()
        except OSError:
            continue
    _init_repo(target)
    return {"status": "created", "git": True, "resumed": True, "path": str(target),
            **({"engine_commit": m["source_commit"]} if engine else {"engine": EXTERNAL})}


def _refused(target: Path) -> dict:
    return {"status": "refused", "path": str(target),
            "error": "the directory exists and was not created by the Knowledge Graph plugin"}


def ensure(target: Path, *, engine: bool = True, git: bool = True) -> dict:
    target = Path(target)
    m = engine_manifest()
    if target.is_symlink():
        raise InitError("target is a symlink")

    def create() -> dict:
        try:
            return {**_create(target, m, engine=engine, git=git), "path": str(target)}
        except (InitError, OSError):
            if (target / MARKER).is_file() and not _is_our_partial(target, m):
                return ensure(target, engine=engine, git=git)     # another process created it first
            raise

    if not target.exists() or (target.is_dir() and not any(target.iterdir())):
        return create()
    if not target.is_dir():
        return _refused(target)
    try:
        marker = json.loads((target / MARKER).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        marker = None
    if not isinstance(marker, dict):
        # no marker, or one that was cut off: only a directory made of our own files alone is rebuilt
        if _is_our_partial(target, m):
            return create()
        return _refused(target)
    ours = marker.get("created_by") == CREATED_BY
    if marker.get("engine") == EXTERNAL:
        if ours and git and not engine and not (target / ".git").exists():
            return _finish(target, m, engine=False)     # the caller asked for a repository of its own here
        # a scaffold without an engine copy: nothing to compare, nothing to refresh
        return {"status": "ok", "path": str(target), "engine": EXTERNAL}
    if ours and _never_committed(target):
        return _finish(target, m, engine=True)
    if not (target / ".git").exists():
        return _refused(target)
    if _engine_matches(target, m["files"]):
        return {"status": "ok", "path": str(target), "engine_commit": m["source_commit"]}
    _copy_engine(target, m["files"])
    marker["engine_commit"] = m["source_commit"]
    _write_marker(target, marker)
    paths = [f"scripts/{n}" for n in m["files"]] + [MARKER.as_posix()]
    _git(target, "add", "--", *paths)
    if not _git(target, "diff", "--cached", "--name-only", "--", *paths):
        # only the line endings differed (a CRLF engine rewritten to LF): same content, nothing to commit
        return {"status": "ok", "path": str(target), "engine_commit": m["source_commit"], "normalized": True}
    # pathspec commit: whatever else the operator has staged stays staged and out of this commit
    _git(target, "commit", "-q", "-m", f"kb: engine {m['source_commit'][:12]}", "--", *paths)
    return {"status": "upgraded", "path": str(target), "engine_commit": m["source_commit"]}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--target", required=True)
    ap.add_argument("--no-engine", action="store_true",
                    help="scaffold only: no scripts/ copy, the bound knowledge base's engine runs it")
    ap.add_argument("--no-git", action="store_true",
                    help="do not git init/commit (the caller's repository owns docs/)")
    a = ap.parse_args()
    if a.no_git and not a.no_engine:
        ap.error("--no-git is only valid together with --no-engine")
    try:
        out = ensure(Path(a.target), engine=not a.no_engine, git=not a.no_git)
    except (InitError, OSError, ValueError, KeyError) as exc:
        out = {"status": "error", "error": f"{type(exc).__name__}: {exc}"[:400]}
    print(json.dumps(out))
    return 0 if out["status"] in ("created", "ok", "upgraded") else 2


if __name__ == "__main__":
    sys.exit(main())
