# CorvinTV — Create Narrated Videos with Animated Slides

> **CorvinTV was called "Video Producer" until version 1.6.0.** Same plugin, new name: the registry id (`video_producer`), the console API (`/v1/console/video/...`), the tenant data folder and every audit event name are unchanged, so existing installs, videos and automations keep working. The marketplace listing moved from `contributor/media/video_producer` to `buildin/media/corvintv`; a tenant that still carries the old listing is upgraded at the next boot (CorvinOS `default_plugins.yaml`, `replaces:`).

**What ships live today: turn a task description into a professional narrated MP4 with animated slides and expressive diagrams in the corvin-labs.com design language.**

> **Version 1.13.1 — website tours (4K, voice per tour, a frosted header intro, any page of a site folder) (a narrated tour of a web page as MP4 plus a page to put online; see `docs/WEBSITE-TOUR.md`), eleven video templates, native engines only. First-party (buildin) plugin, installed and enabled on every fresh CorvinOS installation.** The storyboard is written by the native Claude Code engine (the host's signed-in `claude` CLI) and nothing else - no local model, no API-key path, no fallback; every scene is narrated by the CorvinOS voice chain, the same one chat TTS uses (OpenAI → edge-tts → Piper). CorvinTV has no LLM SDK and no TTS engine of its own any more. Also new in 1.8.0: **cinematic films** (`mode: "cinematic"`: a few long animated acts with a moving camera, narrated beat by beat through the same CorvinOS voice chain, your Penpot SVG designs shown in them; see [docs/CINEMATIC.md](docs/CINEMATIC.md)); earlier: the `board` template (an imported Penpot design revealed step by step while the narration speaks) and `bento` (a grid of two to six tiles). See `RELEASE-NOTES.md`. **No "production ready" claim:** the ready gate (ADR-2247) has not reported a full pass; what is measured is in the gate rows and `RELEASE-NOTES.md`. See [ADR-2249](../../../../Corvin-Knowledge/decisions/ADR-2249-video-producer-expressive-scenes-pen-drawn-canvas.md) (expressive scenes), [ADR-2238](../../../../Corvin-Knowledge/decisions/ADR-2238-video-producer-deterministic-web-slide-renderer-html-css.md) (web slides) and [ADR-2211](../../../../Corvin-Knowledge/decisions/ADR-2211-video-producer-openai-tts-default-and-layout-collision-resolution.md) (narration).

## How it works

**Pipeline (all four steps happen automatically):**

1. **Storyboard** → the native Claude Code engine writes scenes + narration text: one tool-less `claude -p` call of the host's signed-in Claude Code CLI (the binary the console resolves, `CORVIN_CLAUDE_BIN`; the model the console routes this work to, Sonnet). It is the only engine: a host without the CLI has the job refused before it starts, and a CLI that fails mid-job ends the job `error` with `ClaudeEngineUnavailable` and the reason — never another engine. The CLI runs on the host's Claude Code subscription: it is started without `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`, and a failing call puts the CLI's own message (secrets scrubbed) into the job error
2. **Narration** → each scene is spoken by the **CorvinOS voice chain** (`corvin_console.native_tts` → `say.py`), exactly like chat TTS: OpenAI first, edge-tts when OpenAI declines, Piper (local, offline) last; the operator pin `CORVIN_TTS_PROVIDER`, the voice settings of the tenant profile and `CORVIN_TTS_LOCAL_ONLY` apply unchanged. The job report names the tier that spoke each scene and records `tts_tier_below` when it was not the chain's head (or the pin). If no tier speaks the job fails with a named error (`NoVoiceAvailable`, with the chain's reasons) — there is never a silent video
3. **Slides** → Animated web slides in **corvin-labs.com design** with 19 built-in templates whose reveals and focus follow the narration sentence by sentence (deterministic Chromium rendering, ambient loops, monotone curves, DAG graphs). Without a working Chromium the job is refused with the reason; plain Pillow slides are used instead only when the operator sets `CORVINTV_ALLOW_PILLOW=1`
4. **Assembly** → FFmpeg encodes MP4 at 1920×1080 / 30fps with audio synced to narration

**Result:** a narrated MP4 ready to share, as long as its brief needs (at most 60 minutes). **No subtitles** (ADR-2211 design decision).

**Corvin explainers are grounded:** when the host passes a `grounding_pack` (the CorvinOS console builds one from Corvin-Knowledge decisions and the tracked code, for the knowledge base's own tenant, gated and audited), the storyboard may only state numbers, identifiers and paths from it, and can show real console screenshots (`console_still`) and a "you are here" layer strip (`map`). See [docs/WEB-SLIDES.md](docs/WEB-SLIDES.md#grounded-storyboards-adr-2240).

**Status per job:** stored in metadata (which TTS ran, which storyboard model, any rendering fallbacks, template repairs)

### Execution and deadlines

Each production runs in its own process; every external call (ffmpeg, ffprobe, the model, TTS, the browser) goes
through `src/deadline.py` and is stopped, with its process tree, when its deadline or the job's budget
(`min(3 x max_duration_minutes x 60, 2700)` s) runs out. The console can cancel a running job
(`POST /video/jobs/{id}/cancel`); the frames of a job that ended without a video are removed. A bare `subprocess.run` in
`src/` fails `tests/test_deadline.py`.

## How to use it

**From the Console:** Open `/video-producer` panel, paste a task description, click "Create Video"

**Via API (if integrating into another system):**
```bash
# Start a video job
# every call needs a console session: its cookie, and for POST/DELETE its CSRF token
curl -X POST http://localhost:8765/v1/console/video/jobs \
  -b "$SESSION_COOKIE" -H "X-CSRF-Token: $CSRF" -H "Content-Type: application/json" \
  -d '{"task": "Create a video explaining how cumulative probability distributions work in statistics. Show examples with visualizations. End with a summary. Keep it 2 minutes."}'
# Response: {"job_id": "job_1a2b3c4d", "status": "pending", "created_at": "..."}

# Check status
curl -b "$SESSION_COOKIE" http://localhost:8765/v1/console/video/jobs/job_1a2b3c4d
# Response: {"id": "job_1a2b3c4d", "status": "skills_running", "percent": 45, "current_step": "...", ...}

# Download finished video
curl -b "$SESSION_COOKIE" -OJ http://localhost:8765/v1/console/video/videos/job_1a2b3c4d/download

# Delete a finished video and all its files (a running job answers 409: cancel it first)
curl -X DELETE -b "$SESSION_COOKIE" -H "X-CSRF-Token: $CSRF" http://localhost:8765/v1/console/video/jobs/job_1a2b3c4d
```

**Storage:** each workspace's video store has a quota, `spec.video_producer.storage_quota_gb` in
its `tenant.corvin.yaml` (default 5 GB); beyond it new videos are refused until you delete some. A GDPR erasure
request removes every video job the person created or that names them (described
in CorvinOS, docs/claude-ref/layer-36-erasure.md).

**Tenant isolation:** the console loads this plugin only for a workspace that enabled it
(never at console start), and no storyboard can make the plugin fetch a page (a website tour or capture loads the
page the user named, through the workspace's egress policy) - a `screenshot` scene from any
source renders as an ordinary slide (since 1.4.1). Proof: CorvinOS
`core/console/tests/test_video_producer_tenant_isolation_e2e.py`.

**Quality signals:** every job's `report.json` carries named signals, among them `still_time`
(share of the runtime in which the slide stands still). The cue-to-word alignment (`cue_alignment`, whisper-1) runs
only when the operator asks for it (CorvinOS `POST /v1/console/video/jobs/{id}/measure`, gated like the job's TTS).
Store a German/English pair in Corvin-Videos with `scripts/store_video_pair.py`: it refuses a pair whose two
versions differ in scenes, templates or numbers (`language_parity`) and writes the result into `sources.md`.
Before a release: `python scripts/release_lint.py` (versions, placeholders, named tests and paths; also run by the
Marketplace workflow `video-producer-release-lint.yml`).

## Configuration & Customization

### Environment (on the host running CorvinOS)

**Required:**
- The Claude Code CLI, signed in (`claude` once in a terminal). The console finds it like its own chat does (`CORVIN_CLAUDE_BIN`, PATH, the known install locations, the Windows `claude.cmd` shim) and hands the job that exact binary. No `ANTHROPIC_API_KEY` is used.

**Narration** is configured where chat TTS is configured, because it is the same chain: an OpenAI TTS key (console Setup / `CORVIN_TTS_OPENAI_KEY` / `OPENAI_API_KEY`) for the best voice, edge-tts (installed with CorvinOS) without a key, Piper voice models for offline use; `CORVIN_TTS_PROVIDER` pins one, `CORVIN_TTS_LOCAL_ONLY=1` keeps the narration on Piper.

### Settings

**In the CorvinOS console** the Settings panel shows the narration chain (one engine, `auto` = the CorvinOS voice chain, with each tier's readiness) and whether Chromium is available on the host. The other options below are plugin API keys for a host that calls the plugin directly — the console passes none of them, so console jobs always use web slides with the default theme.

| Setting | Default | Options | Purpose |
|---------|---------|---------|---------|
| `tts_engine` | `auto` | `auto` | The CorvinOS voice chain (since 1.8.0 the only engine; a stored pre-1.8 `openai`/`gtts` also means `auto`) |
| `storyboard_backend` | `claude_cli` | `claude_cli` | API only: the native Claude Code engine (any other value is refused) |
| `storyboard_model` | `sonnet` | model id | API only: the model the host routes storyboards to (the console passes its Sonnet tier) |
| `web_slides` | `true` | boolean | API only: animated web slides (Chromium) vs. classic Pillow slides |
| `web_theme` | `dark` | `dark` \| `light` | API only: colour scheme of the web slides |
| `web_fps` | `30` | integer 12–60 | API only: render frame rate (higher = longer render time) |

### Your Own Look (Style Packs)

A *style* — palette, fonts, logo, wordmark, decoration — is a validated, per-workspace object created from a PowerPoint (`.pptx`/`.potx`) or a board exported from Penpot as SVG in the console panel. Without a style the CorvinOS look is used and its output is pinned byte-for-byte by golden tests. Details: [USER-GUIDE.md](USER-GUIDE.md) (Step 6). Logos are PNG-only (an SVG supplies colours and fonts, never a logo; a Penpot board can also be imported as an image, see [docs/PENPOT-IMPORT.md](docs/PENPOT-IMPORT.md)), the deck is never stored, and contrast rules are enforced when a style is saved.

### Web Slide Templates

The plugin ships with **19 built-in templates** (hero, content, line chart, donut, flow graph, timeline, cycle, layers, stat, diagram, compare, quote, code, chart, console still, canvas, still, bento, board). Each item of a slide appears when the narration names it and is highlighted while it is explained — see [docs/WEB-SLIDES.md](docs/WEB-SLIDES.md) for details. The storyboard LLM automatically picks templates based on the scene content; you don't need to specify them. A `canvas` template (hand-drawn sketch board, see [docs/WEB-SLIDES.md](docs/WEB-SLIDES.md)) is offered to the storyboard model for what no other template can show, and a scene can continue the board of an earlier one.

### Explain with a picture, outside a video (`src/explain_visual.py`)

The same canvas template also draws a single explanatory picture for any chat (Corvin-Knowledge CONCEPT-0151, PNG-only
first stage): `explain_visual.render(spec, out_dir, theme="light"|"dark", name=None)` validates a canvas scene (every
error at once, nothing written for an invalid one) and saves a 1920x1080 PNG of the finished drawing. CorvinOS exposes it
to the assistant as the built-in MCP tool `explain-visual` (CorvinOS `docs/explain-visual.md`), which writes into the
turn's `outputs/` so the console, the IDE chat and the messenger bridges deliver it. No animation yet. Tests:
`tests/test_explain_visual.py` here, `core/console/tests/test_explain_visual_artifact_e2e.py` in CorvinOS.

## Testing

**Live-path tests** (run these to verify the plugin works):
```bash
cd plugins/buildin/media/corvintv
# needs pytest, pytest-asyncio, playwright (+ `playwright install chromium`) and ffmpeg
python -m pytest tests/test_skill.py tests/test_models.py tests/test_storage.py \
        tests/test_web_charts.py tests/test_web_slides_e2e.py -q
```

Last run (2026-10-09, dev host): 91 passed in 160 s. `tests/test_web_slides_e2e.py` drives the real pipeline (fake `claude` binary, real Chromium, real ffmpeg) and is the end-to-end proof; there is no separate "job end to end" test.

Native engines (1.8.0): `tests/test_native_tts_and_no_subtitles.py` drives the narration through a real subprocess with the host's TTS surface; the live proof — a fresh CorvinOS home, a real console, the real `claude` CLI and the real voice chain producing a real MP4 — is CorvinOS `core/console/tests/test_corvintv_native_live_e2e.py` (`CLAUDE_LIVE_E2E=1`).

Known red tests: none since the 1.5.0 baseline work (ADR-2247 R0, `974bf30`). The four red status-code tests of that run tested a copy of the routes written inside their own test file; that file was deleted (the real routes are tested in CorvinOS), and `test_icon_renderer_is_called_from_render_slide_image` was made a behavioural test.

## Documentation

### For Using This Plugin
- **[docs/CINEMATIC.md](docs/CINEMATIC.md)** — Cinematic films: how to make one, what makes them beautiful, Penpot designs in a film, limits
- **[docs/PENPOT-IMPORT.md](docs/PENPOT-IMPORT.md)** — Penpot boards as styles and images: what is read, what is dropped, limits, audit
- **[docs/PENPOT-STACK-RUNBOOK.md](docs/PENPOT-STACK-RUNBOOK.md)** — Optional Penpot stack (strand B): start, stop, backup/restore, update path, failure patterns
- **[docs/PENPOT-STACK-RESULTS.md](docs/PENPOT-STACK-RESULTS.md)** — Measured results for the stack: setup time, RAM, UI text export, MCP verdict, CVE review
- **[docs/WEB-SLIDES.md](docs/WEB-SLIDES.md)** — All 19 slide templates, data contracts, narration-synced timing
- **[ADR-2238](../../Corvin-Knowledge/decisions/ADR-2238-video-producer-deterministic-web-slide-renderer-html-css.md)** — Web-slide renderer design (Chromium, deterministic frames, ambient loops)
- **[ADR-2211](../../Corvin-Knowledge/decisions/ADR-2211-video-producer-openai-tts-default-and-layout-collision-resolution.md)** — Narration quality (since 1.8.0 the CorvinOS voice chain carries it)

### For Developers / Contributing
- **[docs/PLUGIN-DEVELOPMENT-GUIDE.md](docs/PLUGIN-DEVELOPMENT-GUIDE.md)** — How to extend this plugin or build similar ones
- **[docs/README.md](docs/README.md)** — Navigation guide through all documentation

### Historical (not current)
- `docs/ADR-0001-director-mode.md` / `docs/ADR-0002-3tier-animation.md` / `docs/ADR-0003-didactic-storyboard.md` — 3-tier/director-mode architecture (never activated; kept for reference)

## License

Apache License 2.0
