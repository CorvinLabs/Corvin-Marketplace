"""E2E: the panel in a real browser, inside a sandboxed iframe like the console's host (no allow-same-origin).

Needs playwright and an installed Chromium or Edge; skipped otherwise. Run: python -m pytest plugin/tests
"""
from __future__ import annotations

import base64
from pathlib import Path

import pytest

sync_api = pytest.importorskip("playwright.sync_api", reason="needs playwright")

PANEL = Path(__file__).resolve().parents[1] / "panel" / "index.html"
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as p:
        b = None
        for kwargs in ({"channel": "msedge"}, {"channel": "chrome"}, {}):
            try:
                b = p.chromium.launch(**kwargs)
                break
            except Exception:  # noqa: BLE001 - try the next browser
                continue
        if b is None:
            pytest.skip("no Chromium, Edge or Chrome available")
        yield b
        b.close()


@pytest.fixture
def host(browser, tmp_path):
    host_html = tmp_path / "host.html"
    host_html.write_text(
        '<!doctype html><body><iframe id="f" sandbox="allow-scripts" width="900" height="1400" '
        f'src="{PANEL.as_uri()}"></iframe><script>window.got=[];'
        'addEventListener("message",function(e){got.push(e.data)});</script></body>', encoding="utf-8")
    page = browser.new_page()
    requests: list[str] = []
    page.on("request", lambda r: requests.append(r.url))
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(host_html.as_uri())
    page.wait_for_selector("iframe")
    yield page, page.frame_locator("#f"), requests, errors, tmp_path
    page.close()


def _visible_state(frame) -> str:
    seen = [s for s in ("empty", "loading", "failed", "filled") if frame.locator(f"#{s}").is_visible()]
    assert len(seen) == 1, seen
    return seen[0]


def test_the_four_states_are_reached_by_real_actions(host):
    page, f, requests, errors, tmp = host
    assert _visible_state(f) == "empty"
    f.locator("#explain").click()                                   # no question -> failed
    f.locator("#failed").wait_for(state="visible")
    assert _visible_state(f) == "failed"
    f.locator("#question").fill("Warum hat ein alter PC eine Batterie auf dem Mainboard?")
    f.locator("#grade").select_option("8")
    f.locator("#explain").click()
    f.locator("#filled").wait_for(state="visible")
    prompt = f.locator("#prompt").inner_text()
    assert "Batterie auf dem Mainboard" in prompt and "Klassenstufe: 8" in prompt
    assert "Bauernhof" in prompt                                    # default interests flow into the examples
    f.locator("#clear").click()
    assert _visible_state(f) == "empty"
    assert errors == []


def test_video_request_names_corvintv_and_the_attached_media(host):
    page, f, requests, errors, tmp = host
    img = tmp / "traktor.png"
    img.write_bytes(PNG)
    f.locator("#question").fill("Wie funktioniert ein Dieselmotor?")
    f.locator("#media").set_input_files(str(img))
    assert f.locator("#mediaList li img").count() == 1              # previewed locally
    assert f.locator("#mediaList li").inner_text().strip() == "traktor.png"
    f.locator("#video").click()
    f.locator("#filled").wait_for(state="visible")
    prompt = f.locator("#prompt").inner_text()
    assert "CorvinTV" in prompt and "traktor.png" in prompt and "Dieselmotor" in prompt
    assert errors == []


def test_language_toggle_and_grade_depth(host):
    page, f, requests, errors, tmp = host
    f.locator("#grade").select_option("10")
    assert "Klasse 10" in f.locator("#depth").inner_text()
    f.locator("#lang").click()
    assert f.locator("#lang").inner_text() == "DE"
    assert "Grade 10" in f.locator("#depth").inner_text()
    assert "adult" in f.locator("#safety").inner_text().lower()


def test_console_handshake_and_no_network(host):
    page, f, requests, errors, tmp = host
    page.wait_for_function("got.length > 0")
    assert page.evaluate("got[0]") == {"type": "corvin:panel:ready", "protocolVersion": "1"}
    page.evaluate("document.getElementById('f').contentWindow.postMessage("
                  "{type:'corvin:host:hello',ctx:{baseUrl:'x',theme:'light'}},'*')")
    f.locator("html").wait_for()
    f.locator("html[data-theme=light]").wait_for(state="attached")
    assert all(u.startswith("file:") or u.startswith("blob:") or u.startswith("data:") for u in requests), requests
