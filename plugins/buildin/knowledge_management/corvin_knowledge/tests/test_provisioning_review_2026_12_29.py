"""Review of 2026-12-29: an interrupted knowledge-base creation recovers, foreign directories stay untouched, the
SDK sync uses its configured remote, and the version is the same everywhere it is stated."""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
INIT = SRC / "kb_init.py"


def _load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod            # dataclasses look their module up
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture()
def kb_init():
    return _load(INIT, "kb_init_under_test")


def git(repo: Path, *a: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", *a],
                          capture_output=True, text=True)


def init(target: Path, *flags: str) -> tuple[int, dict]:
    r = subprocess.run([sys.executable, str(INIT), "--target", str(target), *flags], capture_output=True, text=True)
    return r.returncode, json.loads(r.stdout)


def healthy(target: Path) -> None:
    assert git(target, "log", "--oneline").stdout.count("\n") == 1
    assert git(target, "status", "--porcelain").stdout == ""
    r = subprocess.run([sys.executable, str(target / "scripts" / "kb.py"), "--repo", str(target), "check"],
                       capture_output=True, text=True)
    assert r.returncode == 0 and json.loads(r.stdout)["blocking"] == 0, r.stdout + r.stderr
    assert init(target)[1]["status"] == "ok"
    assert [p.name for p in target.parent.iterdir() if ".kb-init-" in p.name] == []


class Killed(BaseException):
    """What a kill looks like to the code: nothing after this line runs."""


@pytest.mark.parametrize("step", ["_copy_engine", "_write_marker", "_init_repo", "_rename"])
def test_a_creation_that_dies_anywhere_leaves_no_target_and_the_next_run_succeeds(tmp_path, kb_init, monkeypatch, step):
    target = tmp_path / "knowledge"

    def die(*_a, **_k):
        raise Killed

    with monkeypatch.context() as m:
        m.setattr(kb_init, step, die)
        m.setattr(kb_init, "_rmtree", lambda _p: None)     # a killed process cleans nothing up
        with pytest.raises(Killed):
            kb_init.ensure(target)
    assert not target.exists()
    (left,) = [p for p in tmp_path.iterdir()]
    os.utime(left, (time.time() - 7200,) * 2)
    rc, out = init(target)
    assert rc == 0 and out["status"] == "created", out
    healthy(target)


def _partial(tmp_path: Path) -> Path:
    """What the earlier, in-place creation left when it was killed before the marker."""
    target = tmp_path / "knowledge"
    assert init(target)[0] == 0
    shutil.rmtree(target / ".git")
    (target / "kb" / "_meta" / "tenant_kb.json").unlink()
    data = (target / "scripts" / "kb_model.py").read_bytes()
    (target / "scripts" / "kb_model.py").unlink()
    (target / "scripts" / ".kb_model.py.ab12cd").write_bytes(data[:1000])
    return target


def test_a_leftover_without_a_marker_that_is_only_our_files_is_rebuilt(tmp_path):
    target = _partial(tmp_path)
    rc, out = init(target)
    assert rc == 0 and out["status"] == "created" and out["resumed"] is True, out
    healthy(target)


@pytest.mark.parametrize("change", ["extra_file", "extra_dir", "edited", "only_empty_file", "link"])
def test_anything_that_is_not_ours_alone_is_refused_and_left_as_it_is(tmp_path, change):
    target = _partial(tmp_path)
    if change == "extra_file":
        (target / "notes.txt").write_text("mine", encoding="utf-8")
    elif change == "extra_dir":
        (target / "photos").mkdir()
    elif change == "edited":
        (target / "README.md").write_text("my own readme", encoding="utf-8")
    elif change == "only_empty_file":
        shutil.rmtree(target)
        target.mkdir()
        (target / "README.md").touch()
    else:
        if os.name == "nt":
            pytest.skip("symlinks need a privilege on Windows")
        (target / "kb" / "x").symlink_to(tmp_path)
    before = {p.relative_to(target): p.read_bytes() for p in target.rglob("*") if p.is_file()}
    rc, out = init(target)
    assert rc == 2 and out["status"] == "refused", out
    assert {p.relative_to(target): p.read_bytes() for p in target.rglob("*") if p.is_file()} == before


@pytest.mark.parametrize("git_state", ["none", "half", "no_commit", "locked"])
def test_a_marked_knowledge_base_without_a_commit_is_finished_in_place(tmp_path, git_state):
    # an enclosing repository must never receive the commit
    assert git(tmp_path, "init", "-q").returncode == 0
    target = tmp_path / "knowledge"
    assert init(target)[0] == 0
    shutil.rmtree(target / ".git")
    (target / ".gitattributes").unlink()
    (target / "README.md").write_text("edited by the operator", encoding="utf-8")
    (target / "my-notes").mkdir()
    (target / "my-notes" / "mine.md").write_text("mine", encoding="utf-8")
    if git_state == "half":
        (target / ".git" / "objects").mkdir(parents=True)       # no HEAD: git does not call this a repository
    elif git_state in ("no_commit", "locked"):
        assert git(target, "init", "-q").returncode == 0
    if git_state == "locked":
        lock = target / ".git" / "index.lock"
        lock.touch()
        os.utime(lock, (time.time() - 7200,) * 2)
    rc, out = init(target)
    assert rc == 0 and out["status"] == "created" and out["resumed"] is True, out
    assert (target / "README.md").read_text(encoding="utf-8") == "edited by the operator"
    assert (target / "my-notes" / "mine.md").read_text(encoding="utf-8") == "mine"
    healthy(target)
    assert git(tmp_path, "rev-parse", "HEAD").returncode != 0, "the enclosing repository got a commit"


def test_a_damaged_repository_with_history_is_never_initialised_again(tmp_path, kb_init):
    target = tmp_path / "knowledge"
    assert init(target)[0] == 0
    (target / ".git" / "HEAD").write_text("garbage", encoding="utf-8")
    assert git(target, "rev-parse", "HEAD").returncode != 0
    refs = (target / ".git" / "refs" / "heads" / "main").read_text(encoding="utf-8")
    assert init(target)[1].get("resumed") is None
    assert (target / ".git" / "refs" / "heads" / "main").read_text(encoding="utf-8") == refs
    assert (target / ".git" / "HEAD").read_text(encoding="utf-8") == "garbage"


def test_a_fresh_temporary_sibling_of_a_running_creation_is_not_removed(tmp_path):
    other = tmp_path / ".knowledge.kb-init-0123456789ab"
    other.mkdir()
    assert init(tmp_path / "knowledge")[0] == 0
    assert other.is_dir()


def test_a_plain_scaffold_never_gets_a_repository_of_its_own(tmp_path):
    target = tmp_path / "docs"
    assert init(target, "--no-engine", "--no-git")[0] == 0
    for flags in (("--no-engine", "--no-git"), ()):
        assert init(target, *flags)[1]["status"] == "ok"
        assert not (target / ".git").exists()


# ── the SDK sync ──────────────────────────────────────────────────────────────

@pytest.fixture()
def checkout(tmp_path):
    up, repo = tmp_path / "up", tmp_path / "repo"
    up.mkdir()
    git(up, "init", "-q")
    git(up, "symbolic-ref", "HEAD", "refs/heads/main")
    (up / "a").write_text("1", encoding="utf-8")
    git(up, "add", "-A")
    git(up, "commit", "-qm", "1")
    subprocess.run(["git", "clone", "-q", str(up), str(repo)], check=True, capture_output=True)
    git(repo, "remote", "set-url", "origin", str(tmp_path / "somewhere-else"))
    (up / "b").write_text("2", encoding="utf-8")
    git(up, "add", "-A")
    git(up, "commit", "-qm", "2")
    return up, repo


def test_the_sdk_syncs_with_the_configured_remote(checkout):
    up, repo = checkout
    sdk = _load(SRC / "plugin.py", "kg_sdk_under_test")
    assert sdk.KnowledgeMeshSDK(str(repo), str(up)).sync().status == "success"
    assert (repo / "b").is_file()
    assert sdk.KnowledgeMeshSDK(str(repo), "").sync().status == "error"      # no remote_url: its own (dead) origin


@pytest.mark.parametrize("url", ["ext::touch pwned", "--upload-pack=touch pwned"])
def test_the_sdk_refuses_a_remote_git_would_run(checkout, url):
    _up, repo = checkout
    sdk = _load(SRC / "plugin.py", "kg_sdk_under_test")
    assert sdk.KnowledgeMeshSDK(str(repo), url).sync().status == "error"
    assert not (repo / "pwned").exists()


def test_the_version_is_the_same_everywhere():
    want = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))["version"]
    assert f"\nversion: {want}\n" in (ROOT / "plugin.yaml").read_text(encoding="utf-8")
    assert f'    version = "{want}"\n' in (ROOT / "provider.py").read_text(encoding="utf-8")
