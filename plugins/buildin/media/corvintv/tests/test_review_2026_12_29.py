"""Regression tests for the adversarial review of 2026-12-29 (plugin side).

The host side (submit route, orphaned jobs, project filing, YouTube egress) is in CorvinOS
``core/console/tests/test_video_review_2026_12_29.py``."""
import copy
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from src import deadline as dl
from src import environment as env
from src import skill
from src.async_runner import VideoProductionRunner
from src.cinematic import direction as dr
from src.cinematic import stage
from src.models import VideoJob
from src.storage import _job_process_gone, get_storage, reset_storage
from src.website import page as pg
from src.website import plan as pl
from src.website import render as rd
from tests.test_cinematic import GOOD

posix = pytest.mark.skipif(os.name != "posix", reason="POSIX process groups")


@pytest.fixture
def base(tmp_path):
    reset_storage()
    yield str(tmp_path / "tenant")
    reset_storage()


# ---- HIGH 1: a third party's page runs in a sandboxed browser, or not at all ------------------------------

class _Proxy:
    port = 9


def _fake_playwright(monkeypatch, calls, text):
    class Chromium:
        async def launch(self, **kw):
            calls.append(kw)
            raise RuntimeError(text)

    class Pw:
        chromium = Chromium()

        async def stop(self):
            pass

    class Starter:
        async def start(self):
            return Pw()

    api = pytest.importorskip("playwright.async_api")
    monkeypatch.setattr(api, "async_playwright", lambda: Starter())


def test_only_a_web_address_asks_for_the_sandbox():
    assert pg.Source("url", "https://a.example/", "https://a.example", proxy=_Proxy()).launch_kwargs["chromium_sandbox"] is True
    assert "chromium_sandbox" not in pg.Source("site", "http://127.0.0.1:1/", "http://127.0.0.1:1/").launch_kwargs


@pytest.mark.parametrize("step", ["outline", "frames"])
async def test_a_failing_sandbox_refuses_the_tour_and_never_retries_without_it(monkeypatch, step):
    calls = []
    _fake_playwright(monkeypatch, calls, "BrowserType.launch: closed\n[err] FATAL: No usable sandbox! try --no-sandbox")
    src = pg.Source("url", "https://a.example/", "https://a.example", proxy=_Proxy())
    with pytest.raises(pg.SiteError, match="sandbox.*No usable sandbox"):
        if step == "outline":
            await pg.outline_for(src)
        else:
            await rd.draw_frames(src, None, [], workers=1)
    assert [c["chromium_sandbox"] for c in calls] == [True]


@pytest.mark.skipif(not os.path.isdir("/proc"), reason="needs /proc (Linux)")
async def test_the_real_browser_of_a_web_address_has_no_no_sandbox_flag():
    api = pytest.importorskip("playwright.async_api")
    marker = f"--vp-test={os.getpid()}-{time.monotonic_ns()}"

    async def flags(kind):
        kw = dict(pg.Source(kind, "u", "o").launch_kwargs)
        async with api.async_playwright() as pw:
            try:
                b = await pw.chromium.launch(headless=True, **{**kw, "args": [*kw["args"], marker]})
            except Exception as e:  # noqa: BLE001
                pytest.skip(f"this host cannot launch it: {str(e)[:80]}")
            table = dl._proc_table()
            got = [table[p]["cmdline"] for p in dl.find_processes(marker) if p in table]
            await b.close()
        return got

    site, url = await flags("site"), await flags("url")
    assert site and any("--no-sandbox" in c for c in site), "positive control: Playwright's default is unsandboxed"
    assert url and not any("--no-sandbox" in c for c in url)


# ---- HIGH 2: a job can never stay open without a runner -------------------------------------------------

async def test_a_runner_that_cannot_schedule_gives_the_job_back(base):
    get_storage(base).save_job(VideoJob(id="job_00000001", task="t"))
    r = VideoProductionRunner(max_workers=1)
    r.executor.shutdown(wait=True)
    with pytest.raises(RuntimeError):
        await r.start_job("job_00000001", "t", {"storage_base": base})
    assert not r.is_job_running("job_00000001")
    assert _job_process_gone(get_storage(base).jobs_dir, "job_00000001", 0.0), "its lock is still held"


async def test_a_run_that_dies_before_the_orchestrator_is_closed_as_error(base, monkeypatch):
    import src.async_runner as ar

    async def boom(*a, **k):
        raise ImportError("no module")

    monkeypatch.setattr(ar, "start_video_production", boom)
    get_storage(base).save_job(VideoJob(id="job_00000002", task="t"))
    r = VideoProductionRunner(max_workers=1)
    await r.start_job("job_00000002", "t", {"storage_base": base})
    r.shutdown(wait=True)
    job = get_storage(base).get_job("job_00000002")
    assert (job.status, job.reason) == ("error", "child_exit")


# ---- HIGH 3: a static page can be toured ----------------------------------------------------------------

STATIC = [{"key": "k1", "tag": "header", "heading": "A", "text": "a", "animated": 0},
          {"key": "k2", "tag": "section", "heading": "B", "text": "b", "animated": 0}]


def test_the_prompt_names_the_animated_sections():
    moving = [STATIC[0], {**STATIC[1], "animated": 3}]
    assert "animated: k2. Prefer them" in pl.build_prompt("b", moving, ["en"], 2)
    assert "no section of this page is animated" in pl.build_prompt("b", STATIC, ["en"], 2)


@pytest.mark.e2e
@pytest.mark.skipif(not os.path.isdir("/proc"), reason="needs /proc (Linux)")
async def test_a_tour_the_model_wrote_for_a_static_page_is_produced_and_reported(tmp_path):
    pytest.importorskip("playwright")
    from tests.test_website_tour_e2e import run_job, tour

    reset_storage()
    b = tmp_path / "tenant"
    site = b / "websites" / "orbit"
    site.mkdir(parents=True)
    (site / "index.html").write_text("<html><body><header><h1>Plain</h1><p>One idea.</p></header><section><h2>More</h2>"
                                     "<p style='height:900px'>Text.</p></section></body></html>", encoding="utf-8")
    doc = {"animation": "required", "outro_style": "none", "scenes": [
        {"id": "s1", "target": "k1", "view": "top", "sentences": [{"en": "This page holds one idea."}]}]}
    llm = tmp_path / "llm"
    llm.mkdir()
    (llm / "job_st.tour.json").write_text(json.dumps(doc), encoding="utf-8")
    try:
        _job, out, _log = await run_job(str(b), tmp_path, "job_st", task="Explain it", website_langs=["en"],
                                        storyboard_backend="claude_cli", storyboard_model="fake", env={"VP_FAKE_LLM_DIR": str(llm)})
    finally:
        reset_storage()
    assert tour  # the shared helper module is the real job path
    assert json.loads((out / "report.json").read_text(encoding="utf-8"))["media"]["static_scenes"] == 1


# ---- MED 5: a job never downloads a browser -------------------------------------------------------------

def test_the_check_of_a_job_never_installs_anything(monkeypatch):
    env._LAST.clear()
    monkeypatch.delenv(env.NO_REPAIR_ENV, raising=False)
    monkeypatch.setattr(env, "check_chromium", lambda *a, **k: {"ok": False, "reason": "x", "needs_install": True, "fix": "f"})
    monkeypatch.setattr(env, "repair_chromium", lambda *a, **k: pytest.fail("a job downloaded a browser"))
    res = env.ensure_chromium_cached()
    assert not res["ok"] and "Settings" in env.describe(res)
    assert env.ALLOW_PILLOW_ENV in env.describe(res) and env.ALLOW_PILLOW_ENV not in env.describe(res, pillow_hint=False)


# ---- MED 7: frames of a job that did not finish ----------------------------------------------------------

@pytest.mark.skipif(not os.path.isdir("/proc"), reason="needs /proc (Linux)")
async def test_a_cancelled_job_leaves_no_frames_and_keeps_the_rest(base, tmp_path):
    from tests.test_process_runner import mkjob, stub_runner, wait_for

    r = stub_runner(tmp_path, "sleep")
    await r.start_job("job_fr", "t", mkjob(base, "job_fr"))
    assert wait_for(lambda: get_storage(base).get_job("job_fr").status == "skills_running", 15)
    out = Path(base) / "videos" / "job_fr"
    for d in ("website/frames/shared", "website/seq/en", "cinematic/frames", "scenes/scene_001_frames"):
        (out / d).mkdir(parents=True)
        (out / d / "000001.jpg").write_bytes(b"x")
    for f in ("output.mp4", "website/tour.json", "scenes/scene_001.png"):
        (out / f).write_bytes(b"keep")
    assert r.cancel_job("job_fr")
    assert wait_for(lambda: get_storage(base).get_job("job_fr").status == "cancelled", 15)
    assert not list(out.rglob("*.jpg"))
    assert sorted(p.name for p in out.rglob("*") if p.is_file()) == ["output.mp4", "scene_001.png", "tour.json"]


def test_a_link_in_place_of_the_frames_is_not_followed(base, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "x").write_text("x")
    st = get_storage(base)
    (st.videos_dir / "job_l" / "website").mkdir(parents=True)
    (st.videos_dir / "job_l" / "website" / "frames").symlink_to(outside)
    st.drop_intermediate_frames("job_l")
    assert (outside / "x").exists()


# ---- MED 9: a POSIX host without /proc -------------------------------------------------------------------

@posix
def test_without_proc_a_child_stays_in_the_jobs_group_and_its_tree_is_killed(monkeypatch, tmp_path):
    monkeypatch.setattr(dl, "_PROC_DIR", str(tmp_path / "no-proc"))
    monkeypatch.setattr(dl, "_SHARE_JOB_GROUP", True)
    assert dl._shares_group()
    pids = tmp_path / "pids"
    code = ("import os,subprocess,sys,time\n"
            "c = subprocess.Popen(['sleep', '300'])\n"
            "open(sys.argv[1], 'w').write(f'{os.getpgid(0)} {c.pid}')\n"
            "time.sleep(300)\n")
    script = tmp_path / "child.py"
    script.write_text(code, encoding="utf-8")
    with pytest.raises(dl.DeadlineExceeded):
        dl.run_process([sys.executable, str(script), str(pids)], deadline_s=3)
    pgid, grandchild = map(int, pids.read_text().split())
    assert pgid == os.getpgid(0), "the host's group kill would not reach it"
    end = time.monotonic() + 5
    while time.monotonic() < end and subprocess.run(["ps", "-o", "stat=", "-p", str(grandchild)], capture_output=True).stdout.strip()[:1] not in (b"", b"Z"):
        time.sleep(0.05)
    assert subprocess.run(["ps", "-o", "stat=", "-p", str(grandchild)], capture_output=True).stdout.strip()[:1] in (b"", b"Z")


# ---- MED 10: numbers and the frame timeout ----------------------------------------------------------------

@pytest.mark.parametrize("prop, value", [("par", float("nan")), ("x", float("inf")), ("x", 1e300), ("x", 10 ** 400), ("s", "1e9"),
                                         ("mx", [1, float("nan")]), ("ms", {"a": 1})])
def test_a_number_the_stage_cannot_use_is_a_finding(prop, value):
    doc = copy.deepcopy(GOOD)
    doc["acts"][0]["actors"][0][prop] = value
    assert any(f"{prop} of actor sky" in f for f in dr.check(doc, 1, ["en"], ["board"]))


@pytest.mark.parametrize("n", [1e9, "1e9", True, None, [5]])
def test_a_loop_count_must_be_a_small_real_number(n):
    doc = copy.deepcopy(GOOD)
    doc["acts"][0]["actors"].append({"id": "p", "type": "particles", "n": n})
    assert any("n of actor p" in f for f in dr.check(doc, 1, ["en"], ["board"]))
    doc["acts"][0]["actors"][-1]["n"] = 60
    assert dr.check(doc, 1, ["en"], ["board"]) == []


@pytest.mark.parametrize("change", [{"to": float("inf")}, {"at": float("nan")}, {"at": 1e12}, {"at": "b1+99999999"}, {"at": "b1+1.2.3"},
                                    {"d": float("nan")}])
def test_tween_numbers_are_bounded(change):
    doc = copy.deepcopy(GOOD)
    doc["acts"][0]["tweens"][0].update(change)
    assert dr.check(doc, 1, ["en"], ["board"])


def test_the_json_words_nan_and_infinity_do_not_get_through():
    raw = json.dumps(GOOD).replace('"zoom", "to": 1.1', '"zoom", "to": Infinity')
    assert "Infinity" in raw
    with pytest.raises(dr.DirectionError, match="finite"):
        dr.validate(raw, 1, ["en"], ["board"])


@pytest.mark.e2e
async def test_a_frame_that_never_finishes_ends_the_render(monkeypatch, tmp_path):
    pytest.importorskip("playwright")
    monkeypatch.setattr(stage, "FRAME_TIMEOUT_S", 1.0)
    page = tmp_path / "page.html"
    page.write_text("<canvas id=cv></canvas><script>window.preload=async()=>{};window.show=()=>{for(;;){}};</script>", encoding="utf-8")
    t0 = time.monotonic()
    with pytest.raises(stage.CinematicError, match="act 0 at 0.50 s was not drawn within 1 s"):
        await stage.capture_frames(page, [{"s": 0, "t": 0.5, "l": "en", "f": str(tmp_path / "a.jpg")}], workers=1)
    assert time.monotonic() - t0 < 45


# ---- MED 11: the film checks its browser before it pays for a screenplay -----------------------------------

async def test_a_film_without_a_browser_ends_before_the_model_call(base, monkeypatch):
    get_storage(base).save_job(VideoJob(id="job_00000003", task="t"))
    monkeypatch.setattr(skill.shutil, "which", lambda n: "ffmpeg")
    monkeypatch.setattr(skill.host_env, "ensure_chromium_cached",
                        lambda *a, **k: {"ok": False, "reason": "gone", "needs_install": True, "fix": "f"})
    called = []
    monkeypatch.setattr(skill, "_call_storyboard_llm", lambda *a, **k: called.append(1) or "{}")
    with pytest.raises(RuntimeError, match="Chromium"):
        await skill.start_video_production("job_00000003", "t", {"storage_base": base, "mode": "cinematic"})
    job = get_storage(base).get_job("job_00000003")
    assert job.status == "error" and "Chromium" in job.error_message and called == []
