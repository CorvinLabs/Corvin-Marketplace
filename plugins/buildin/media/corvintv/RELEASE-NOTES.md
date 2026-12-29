# CorvinTV (formerly Video Producer) — Release Notes

## 1.13.1 (2026-12-29) — fixes from an adversarial review

- **A tour of a web address opens the page in a sandboxed browser** and is refused, with the reason, on a host where the sandbox cannot start.
- **A static page can be toured.** Scenes without motion are counted in the report (`static_scenes`); only a tour you supply with `"animation": "required"` is refused for them. The default of that key is now `"preferred"`.
- **A job never downloads Chromium.** The console's Settings or `scripts/corvintv_doctor.py` installs it; films check their browser before the screenplay is paid for.
- **A cancelled or failed job removes its intermediate frames**, and a job that dies before it could record anything ends as `error` instead of staying open.
- **macOS:** cancelling a job also reaches its helper processes (no `/proc` needed).
- **Films:** every number of a screenplay is checked (finite, bounded), and a frame that never finishes ends the render after 30 s.
- `plugin.yaml` declares all hosts, also those for the Piper voice models, the YouTube channel list and the browser download.
- Tests: `tests/test_review_2026_12_29.py` (33).

## 1.13.0 — one screen, a channel you can fold, one settings window

The CorvinTV page of the console (CorvinOS `main`, 2026-12-19) changed; this release carries it.

- **One stage.** A video picked from the CorvinTV YouTube channel plays on the same large stage as your own videos, so there is one player on the page. Opening one of your own videos takes the stage back; a close button returns to it.
- **The channel list is open on first use and shows how many videos the channel has**, and can be folded away to keep your own videos in view.
- **Quality, learning, code, canvas, images, styles and settings are grouped in one window**, opened with "Settings" in the header, instead of sitting at the bottom of the page.
- **Escape in the hotspot dialog stays with that dialog**, so unsaved hotspots are not lost.
- Tests: the CorvinOS console suite for the page (124 video tests); the plugin's own code did not change.

## 1.12.2 — a dropped connection no longer ends a video

Found on Windows on 2026-12-19: Microsoft's speech host reset 4 of 15 connections, no offline voice of the language was on disk yet, and the job failed at its first scene.

- **The narration asks the voice chain up to four times with growing pauses** (1.5 s, 6 s, 13.5 s; was twice). The first run starts fetching the offline voice, so a later one finds it.
- **Reading a job record waits out the swap on Windows.** A progress read in the moment the record was being replaced got "permission denied" and was answered with an error, although the job was fine.
- Tests: `tests/test_storage.py` (+1).

## 1.12.1 — long-form website tours

- **A scene may carry up to twelve sentences** (was six), so a section explained in a few minutes of speech stays one scene with its own camera stop. Tests: `tests/test_website_tour.py` (42).

## 1.12.0 — a website tour can end on the page itself

- **`outro_style: "none"`** removes the end card: the video ends on the page, `outro` is not required. The default stays `"card"`. Without an end card the AI-voice notice is not on the picture, so the page itself or the upload text must carry it.
- Tests: `tests/test_website_tour.py` (41).

## 1.11.0 — website tours open on the page and explain through animation

- **No opening card by default.** `intro_style: "page"` (the new default) starts the video on the finished page itself, its top with the title; `intro` is no longer required. `"plain"` and `"header"` keep the card.
- **Animation first.** `animation: "required"` (the default) refuses a tour whose scene targets a section with no running animation (`pl.enforce_animation`); `"off"` allows a static page. The report lists `static_scenes` and `intro_style`.
- Tests: `tests/test_website_tour.py` (40), `tests/test_website_tour_e2e.py` (7; the new one opens a page tour and refuses a static page, mutation-checked).

## 1.10.2 — the end card names the voice provider that really spoke

A tour whose narration clips came from an earlier run (cached by text) could not know which provider had spoken them, so its end card said "various Text-to-Speech".

- **Each narration clip gets a `.prov` sidecar** with the provider that produced it; the AI disclosure on the end card is built from those sidecars (`disclosure()` in `src/website/produce.py`) and names no provider when the clips disagree or are unknown.
- Tests: `tests/test_website_tour.py` (+1).

## 1.10.1 — long 4K tours: a budget that grows with the resolution, and a restart that redraws nothing

Found on the first 4K tour (3:15 minutes, 6537 frames at 1.5 frames per second): the job stopped at 88 percent of its frames because the wall-clock budget was the one
of a 1080p job (24 minutes for an 8-minute limit), although the narration and 5811 frames were done.

- **The budget scales with the resolution** (x1 for 1080p, x2 for 1440p, x4 for 2160p; `src/website/produce.py`).
- **Frames are written atomically** (a temp file, then `os.replace`), and a restart of a job whose work folder holds finished frames **redraws none of them**
  (`render.frame_done`); the narration clips are cached by text, so the timeline is identical. To resume a stopped job, start a new job whose `website/` work folder is the old one
  (the video project `corvintv-website-tour-amplifier/source/resume.py` does exactly that).
- Tests: `tests/test_website_tour.py` (37). The test count of 1.10.0 below is 35 + 2.

## 1.10.0 — website tours: 4K, a voice per tour, a frosted header intro, any page of a site folder

- **Resolution:** `website_resolution` `1080p` (default), `1440p` or `2160p`. The page is always laid out at 1422 x 800 css px (so the layout never changes);
  only the device scale factor rises, frames are cropped to exactly the output size. CLI: `--resolution 2160p`. 4K is about three times slower
  (measured: 1.5 frames per second with six workers, a 3:15 tour takes about 75 minutes).
- **Voice:** `website_voice` (an OpenAI voice name) and `website_tts_model` (`tts-1` or `tts-1-hd`) change the OpenAI tier of the CorvinOS chain for THIS tour
  only, through a ContextVar (`skill.set_tts_override`): the operator's voice profile is untouched, concurrent jobs never see each other's choice, edge-tts and
  Piper ignore it. The chain's own default OpenAI voice is `nova` (female); `onyx` is a male voice. CLI: `--voice onyx --tts-model tts-1-hd`. A test proves the override
  reaches every speaking thread of a real job process.
- **Frosted header intro:** a tour may set `"intro_style": "header"`: the intro card lies over the page's own header (the page shows through, blurred) instead of a flat colour.
- **Any page of a site folder:** `website_path` (CLI `--site-path learn/amplifier/`) starts the tour at a page inside the folder under `websites/<name>`; the local server
  redirects a folder to its slash form (`/learn/amp` -> `/learn/amp/`) so relative links on the page resolve, and answers HTTP range requests.
- **Pages with a strict content-security policy:** the recording browser bypasses the page's CSP (it injects a style sheet and overlay elements into a page the operator chose
  to film; `style-src 'self'` made the load fail). The network stays bounded by the site origin or the capture proxy. The test fixture now carries a strict CSP; without the fix
  `tests/test_website_tour_e2e.py` fails.
- Tests: `tests/test_website_tour.py` (35), `tests/test_website_tour_e2e.py` (6, one new for resolution + voice + header intro + start path).

## 1.9.1 — website tour: readable intro and end cards, and a steadier voice start

Found on the first real tour of corvin-labs.com (2026-11-22):

- **Intro and end card text was dark on dark.** The cards took the text colour of `body`, but many pages set their text colour on a
  wrapper, so `body` still had the browser's default black. The cards now check the contrast against the page's own background
  (and the background of `html` when `body` is transparent) and use white or near-black when the page's colour would not read
  (`src/website/effects.py::card_colours`). `tests/fixtures/website_tour_site` now sets its text colour the same way, and
  `tests/test_website_tour_e2e.py` measures that the intro text is clearly lighter or darker than its background; it fails
  without the fix.
- **Voice chain import race.** Four threads imported the host's voice modules at the same moment and one saw a half-initialised
  module ("the CorvinOS TTS chain is not available"). The first sentence is now spoken alone, which warms the imports up.
- **Outline lists figures** (`figure` elements with their label or caption) as targets of their own, so a tour can stop at the
  feedback-loop figure and not only at the section around it. `scripts/website_tour.py --print-outline` prints the keys,
  `--allow-host` lets a `--url` page load its fonts or script CDN (every other host stays blocked).

## 1.9.0 — website tours: a narrated, smoothly scrolling video of a web page, and a page to put online

A third job mode, **website**, chosen through the new video template **Website tour** (CONCEPT-0139, ADR-2336). It films the
REAL page: the camera scrolls while a voice explains it, the page's own CSS animations run in time with the spoken
sentences, and restrained effects (spot, reveal, soft zoom, vignette) lift what is being talked about. See `docs/WEBSITE-TOUR.md`.

- **Result is a bundle:** `output.mp4` (and `output.<lang>.mp4`), `site/index.html` (a self-contained player page with chapters,
  language switch and transcript, strict content-security policy, no request to any other site), `site/` media and tracks, and
  `website-bundle.zip` to send or upload. The panel's globe button downloads it (`GET /v1/console/video/videos/{id}/bundle`).
- **Smoother scrolling:** one global monotone cubic camera curve (continuous speed, no stop at every scene, 900 px/s cap) with
  the sub-pixel part of each position applied when cropping. The report records `max_step_px` and `max_accel_px`;
  `tests/test_website_tour_e2e.py` measures the real shift between frames of the finished MP4.
- **Same voice chain:** every sentence goes through `_synthesize_narration_chain` (OpenAI, then edge-tts, then Piper); a test
  counts the calls. The end card says the voice is AI-generated.
- **One capture policy:** a page address is fetched under exactly the website-capture rules (workspace switch, enabled
  egress policy, L35 gate, `precheck_host`, the capture proxy); a local `websites/<name>` folder is served on loopback and the
  browser may reach nothing else. `capture_started` / `capture_finished` carry the host and a hash prefix only.
- **Templates:** `video_templates` gains the strictly validated keys `mode` (`slides` | `website`) and `input`. A website
  template is never a slide storyboard, a revision or the remembered default.
- **CLI:** `scripts/website_tour.py` runs the same job entry without the console.
- Tests: `tests/test_website_tour.py` (30), `tests/test_website_tour_e2e.py` (5, real process, browser, ffmpeg), console
  `core/console/tests/test_video_producer_website_e2e.py` (5), `video-film-lib.test.ts` and `video-templates-lib.test.ts`.

## 1.9.0 — video templates: pick the kind of video

A **video template** is a whole-video recipe (length, audience, tone, scene plan, checks). Eleven ship: Standard (the
previous behaviour), Short (9:16, opens with a question), Marketing, Code debugging, Research, Understanding + didactic,
Tutorial, Release notes, Executive brief, Case study / postmortem, and Questions and answers. See `docs/VIDEO-TEMPLATES.md`.

- **Panel:** a *Template* chip in the composer lists them grouped, with length, format and scene count. The choice is
  remembered for the next video (`PUT /v1/console/video/templates/default`, audited as `video_producer.template_default_changed`).
  A film and a revision turn the picker off.
- **Job:** `video_template` in the job request reaches `generate_storyboard_with_llm`; `job_started` records it. A reply that
  breaks a template error rule is repaired once, then fails the job; warnings are recorded and never block.
- **Not producible yet:** *Short* needs a vertical 1080x1920 renderer. It is listed disabled with that reason and refused with 409.
- **Unchanged:** with no template (or `standard`) the storyboard prompt is byte-identical to 1.8.0.
- Tests: `tests/test_video_templates.py` (42), console `core/console/tests/test_video_producer_templates_e2e.py` (6, real HTTP), panel
  `video-producer-templates.test.tsx` (7) and `video-templates-lib.test.ts`.

## 1.9.0 — a fresh host makes web-quality video, or says why it cannot

**Found 2026-11-12:** the host's Playwright wanted Chromium build 1254 while only 1248 was installed. Every web slide
failed to launch and every scene silently became a plain Pillow slide - "the videos look bad", with no message naming
the cause. The prerequisites lived only in `requirements.txt`; nothing checked or repaired them.

- **Self-check and self-repair (`src/environment.py`).** Before the storyboard (so before any LLM or TTS cost) a job now
  proves Chromium by really launching it, not by looking for a file. A missing or mismatched browser build is installed
  automatically with `playwright install chromium` into the user's own cache - no admin rights, any OS. Repair is
  single-flight, bounded (15 min) and a success is cached for 10 minutes. `CORVINTV_NO_AUTO_REPAIR=1` switches the
  download off for offline hosts (the check still runs).
- **No more silent Pillow video.** If Chromium still cannot run, the job ends `error` with the reason and the exact fix.
  `CORVINTV_ALLOW_PILLOW=1` restores the old behaviour (plain slides, reported as `web_to_pillow` degradation).
- **ffmpeg adoption.** When PATH has no ffmpeg, a copy in `~/.corvin/bin` or the `imageio-ffmpeg` wheel is put on the
  process's PATH. ffmpeg is deliberately not downloaded (an unpinned binary is a supply-chain step); the error names the fix.
- **`scripts/corvintv_doctor.py [--no-repair] [--json]`** - the same check from a terminal, exit 0 = web quality available.
- `provider.health_check` reports a known-broken renderer. Penpot (container runtime) is unchanged and optional: only the
  `board` template needs it.

## 1.8.0 — cinematic films, and native engines only: Claude Code writes, the CorvinOS voice chain speaks

One release with two parts: a second kind of video (cinematic films), and CorvinTV no longer bringing an LLM or a
voice of its own - both come from CorvinOS, the same as in chat, for slide videos and films alike.

### Cinematic films, with your Penpot designs in them

CorvinTV makes a second kind of video: a **cinematic film**. Instead of a sequence of slides, a few long continuous acts
built from moving figures (a coast at night, a knowledge map, ribbons of light, gates, gears, terrain, and your own
designs), narrated beat by beat (every beat spoken by the CorvinOS voice chain, see below), with the camera drifting
through every shot and every visual event on the word that causes it. It is the look of the seven-part series *From Spark to Foundation*, now reachable by every user.

- **How:** Video panel → *Cinematic film*, length 2-10 minutes; or `POST /v1/console/video/jobs` with `mode: "cinematic"`
  (`cinematic_minutes`, `cinematic_langs`, `designs`). Details and the rules that make the result look good:
  [docs/CINEMATIC.md](docs/CINEMATIC.md).
- **Penpot:** attach SVG exports as *designs*; the film shows them with the `art` figure (left-to-right wipe, glow, rounded
  corners, camera moves) and may use only the names you supplied. Designs pass the closed Penpot importer and reach the
  browser as `data:` images only.
- **Safety:** the screenplay is validated (every finding at once, one repair round); screenplay text and designs are
  JSON data in the page with `<`, `>`, `&` and line separators escaped; the capture browser may load nothing but the
  page and `data:` URLs; fonts are bundled so a film looks the same everywhere.
- **Two languages, one picture:** a shared timeline keeps the languages identical in length (`language_sync_diff_ms` is
  recorded); only acts with visible text are drawn once per language.
- **Engines:** the film's screenplay is written by the native Claude Code engine (the same `claude -p` call as the
  slide storyboard; `max_tokens` only widens the call's deadline, since the CLI has no output cap) and every beat is
  narrated through the CorvinOS voice chain (`skill._synthesize_narration_chain` -> `corvin_console.native_tts`); the
  film's metadata carries `tts_chain: "corvinos"` and `storyboard_llm: "claude_cli:<model>"`.
- **Changed elsewhere:** `skill._call_storyboard_llm` takes `max_tokens` (the slide storyboard keeps 6 000); the console
  job request gains `mode`, `cinematic_minutes`, `cinematic_langs`, `designs` and the `job_started` audit record carries
  `mode`. A plain request is unchanged.
- **Not in this release:** revising a film in place (a new brief makes a new film); the quality signals of the slide
  pipeline (layout collisions, cue timing) do not apply to films; Capture (website screenshots) is not offered in films.
- **Tests:** `tests/test_cinematic.py` (24), `tests/test_cinematic_job_e2e.py` (3: real job process, Chromium, ffmpeg, Penpot
  design visible in the frames, per-language captions, repair round, failure case); the console endpoint is covered by
  four tests in CorvinOS.

### Native engines only

- **Storyboard: the native Claude Code engine, and nothing else.** Every LLM step (storyboard, web-slide repair,
  grounded-claims repair) is one tool-less `claude -p` call of the host's signed-in Claude Code CLI, with the
  model the console routes this work to (its Sonnet tier). The local-model backend, its constants and its silent
  fallback are **removed**, and so is the API-key backend (`anthropic` SDK). There is no fallback of any kind:
  - the console refuses a job before it starts when no `claude` CLI is found (HTTP 503 with the reason);
  - a CLI that fails during a job (not signed in, offline, an error answer) ends the job `error` with the typed
    `ClaudeEngineUnavailable` and the CLI's reason - visible in the job and as `error_class` in `report.json`;
  - a job config naming any other backend (from an older host) is refused with a `ValueError`, never rerouted.
  The console pins the binary it resolved for its own chat (`CORVIN_CLAUDE_BIN` in the job's environment), so a
  service PATH without `claude` no longer matters (standalone, the CLI is found like the host finds it: pin, PATH,
  the host's resolver, the known install directories incl. the Windows npm and installer paths); the CLI is started
  without `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` so it runs on the Claude Code subscription (1.7.2), and a
  failing call reports the CLI's own message (secrets scrubbed); a Windows `claude.cmd` shim is spawned through CorvinOS's
  cmd.exe-safe launcher (`agents/_win_shim.py`), the prompt always over stdin.
- **Narration: the CorvinOS voice chain.** Each scene is spoken through `corvin_console.native_tts`, the same
  `say.py` chain chat TTS uses: OpenAI → edge-tts → Piper (local, offline), the operator pin `CORVIN_TTS_PROVIDER`,
  the tenant profile's provider and voice, `CORVIN_TTS_LOCAL_ONLY`, the length-scaled per-provider and whole-chain
  deadlines and the console's own OpenAI key/endpoint resolution - all unchanged from chat. The job runs the
  prepared command under its own budget (cancel kills it), reads the tier from say.py's `provider=` marker and
  normalises the audio to MP3. CorvinTV's own tiers (OpenAI SDK, edge-tts, gTTS) are **removed**; gTTS is gone
  entirely (it is not part of the CorvinOS chain). The report records the chain (`configured.tts_chain:
  "corvinos"`), each scene's tier, and `tts_tier_below` when a scene was not spoken by the chain's head (or the
  pin). No voice → `NoVoiceAvailable` with say.py's per-tier reasons (key-shaped strings redacted), never a mute
  video.
- **One narration engine.** `tts_engine` has one value, `auto` (= the CorvinOS chain). A record that stored
  `openai` or `gtts` keeps validating and means `auto`; the console's Settings panel offers only the chain and
  shows each tier's readiness (`tts_chain` in `GET /video/settings`).
- **Manifest and dependencies.** `egress_hosts`: `api.anthropic.com` (the storyboard), `api.openai.com` and
  `speech.platform.bing.com` (the chain's network tiers); `translate.google.com` is gone. `requirements.txt` /
  `setup.py` drop `anthropic`, `openai`, `edge-tts` and `gTTS` - CorvinOS provides the engines.
- **Fresh install.** CorvinOS `default_plugins.yaml` now requires `min_version: "1.8.0"`, so a fresh installation
  installs and enables this release (a stale marketplace cache with an older one is skipped and retried).

**Needs CorvinOS with `corvin_console.native_tts`** (the CorvinOS change shipped together with this release; an
older console still works through its chat route's helpers). Measured: a fresh CorvinOS home on a real console
produced a real MP4 with the real `claude` CLI and the real voice chain - CorvinOS
`core/console/tests/test_corvintv_native_live_e2e.py` (`CLAUDE_LIVE_E2E=1`). The tests of the removed engines
(the default-chain, fallback-chain, edge-in-running-loop, gTTS-deadline and OpenAI-default modules) are deleted;
their subtitle checks moved to the new `tests/test_native_tts_and_no_subtitles.py`.

## 1.7.2 — storyboard runs on the host's Claude Code subscription; the error says why

CorvinTV now uses the Claude Code login CorvinOS itself runs on: the console prefers the CLI over an
`ANTHROPIC_API_KEY`, and the CLI is started without that key so it cannot bill it. The CLI is found the way the host
finds it (pin, PATH, the known install directories incl. the Windows npm and installer paths) instead of by PATH only.
A failed storyboard call now reports the CLI's own message (exit code and a scrubbed stderr tail) in the job error, so an
operator without log access can see the cause. No change to rendering or narration. The version is raised so an instance
that compares versions sees the new code.

## Ollama removed; CorvinTV needs to be online with Claude Code (1.7.1 line)

The local Ollama storyboard fallback (`qwen3:1.7b` on `localhost:11434`) is gone. The storyboard is written by Claude
only: the Anthropic API with a key, else the host's Claude Code login (`storyboard_backend` `anthropic` /
`claude_cli`, default `claude_cli`). The console refuses a job up front (503) when neither is available and (403)
when the L35/L34 gates refuse the route; a call that fails mid-job (offline, Claude Code not running) ends the job
with "needs an internet connection and a running Claude Code". A pack-grounded storyboard is no longer degraded to a
local model, so `grounding.reason: local_storyboard_model` and the Ollama usage shape are gone too.

## 1.7.1 — CorvinTV declares its learning loop (CorvinOS ADR-0906)

`plugin.yaml` gains a `learning_loops:` entry, `scene_feedback`, owned by the skill `os.video_producer` under
which the console records the operator's per-scene approvals and 1-5 ratings. CorvinOS validates the entry when
the plugin is installed or updated and copies it onto the plugin's registry record; the Learning Loops panel then
lists the loop and measures it from those events (executions and ratings of `os.video_producer`). Nothing about
rendering, narration or the job runner changes in this release.

An installed CorvinTV 1.7.0 gets the declaration through Update in the console's Plugins panel; the update keeps the
settings and the enabled state. `tests/test_learning_loop_declaration.py` checks the entry against the schema
CorvinOS enforces, because the host drops an invalid entry silently.

## 1.7.0 fixes (2026-10-19) — jobs on Windows and after a marketplace resync

A 1.7.0 job on Windows ended "The job process ended unexpectedly (exit code 2)" or "[WinError 2] The system cannot
find the file specified". Measured on the reporting host (Windows 11, console from the uv tool install) and fixed:
- **Exit code 2.** A console that had loaded the plugin before the move to `buildin/media/corvintv` kept starting
  `job_main.py` from the old marketplace-cache path after the cache was resynced. The console now reloads the plugin
  from where it is (CorvinOS `video_producer_api`), and the runner refuses to start a job whose entry point is gone
  instead of spawning a process that can only die. A dying job process's last stderr lines now reach the console log.
- **No ffprobe.** The console provides ffmpeg from the `imageio-ffmpeg` wheel, which ships no `ffprobe`; every job
  died at its first scene. Durations and stream facts now come from ffprobe when it exists, else from ffmpeg alone
  (`src/media_probe.py`).
- **Classic slide on Windows.** The fallback slide loaded a Linux font path and died `OSError: cannot open resource`;
  it now uses the platform's sans font (Segoe UI/Arial) or Pillow's built-in one.
- **Windows job lifecycle.** The host's budget kill now runs on Windows too; a job record write retries while a reader
  holds the file (`os.replace` → WinError 5); a queued job that cannot start ends `error` instead of staying `pending`
  (`start_failed` was not an accepted reason); the job's stderr is UTF-8; the ffmpeg concat list is written as UTF-8.

Known limits, unchanged: Chromium that hangs on Windows is not force-killed by the renderer (no `/proc`); under
`auto` a single OpenAI failure can switch one scene to the edge-tts voice.

## 1.7.0 — CorvinTV: first-party plugin, OpenAI first and edge-tts second, board and bento (ADR-2267, ADR-2260)

**The Video Producer is now called CorvinTV.** It is a first-party plugin of the marketplace's `buildin` tier and a
fresh CorvinOS installation installs **and enables** it (and the Knowledge Graph) at first boot, with no operator step.
**No "production ready" claim:** the ready gate (ADR-2247) has not reported a full pass; what is measured is in the gate
rows and below.

What changed for you:
- **Name and place.** Display name, sidebar entry and marketplace listing say CorvinTV; the listing moved from
  `contributor/media/video_producer` to `buildin/media/corvintv` (index id `plugin:buildin-media-corvintv`). **Nothing
  you built on breaks:** the registry id (`video_producer`), the console API (`/v1/console/video/...`), the panel route
  (`/video-producer`), your data folder and every audit event name are unchanged. An install that still carries the
  1.6 record is upgraded at the next boot and enabled; an operator who had uninstalled it keeps it uninstalled.
- **Narration is OpenAI first, edge-tts second - by default.** `tts_engine: auto` is the default. Each scene is spoken
  by OpenAI TTS; when OpenAI declines (no key, an invalid or exhausted key, a rate limit, a timeout) that scene is spoken
  by edge-tts and the job report records `tts_tier_below`. If both decline the job fails with a named error - never a
  silent video. `openai` stays selectable and means OpenAI only. **Piper is gone** (its quality was too poor).
  Measured against the real services: OpenAI speaks; a fake key is answered `401` by OpenAI and edge-tts takes over;
  without a key edge-tts speaks (`tests/test_tts_default_chain.py`, opt-in `CORVIN_LIVE_TTS=1`).
- **The manifest now tells the truth.** It declared Google's translate host while the code talks to OpenAI and Microsoft.
  Declared egress is now `api.openai.com`, `speech.platform.bing.com`, `api.anthropic.com` (optional storyboard backend)
  and `translate.google.com` (only the legacy `gtts` engine), `pii_risk: medium` (the narration text, derived from your
  task, goes to the narration host; never your files). Each host is still gated per job by the console's L34/L35 checks;
  nothing is contacted at boot.
- **Dependencies.** `edge-tts` needs 7.3.1 or newer (older releases get HTTP 403 from Microsoft); `setup.py` now lists
  `openai` and `edge-tts`. `piper-tts` is no longer required.
- **`board`** - an imported Penpot design revealed step by step while the narration speaks. The import now stores the
  validated design beside its picture (`design.json`, re-validated on every load); the steps are assigned by hand in the
  console (**Assets → Board steps**). Only designs with saved steps are offered to the storyboard. A board that cannot be
  shown becomes a still of the same image (`board_to_still`, never the classic slide). Board limits were measured so the
  worst allowed design renders within twice the median frame time. Automatic step grouping is **not** included: its
  measurement (S1) needs real boards and their intended steps from their owner.
- **`bento`** - a grid of two to six tiles (number, statement, icon, small trend line) laid out from a fixed table; no
  coordinates. Fixed before release (found by a seven-scene end-to-end tech demo, `tests/test_penpot_techdemo_e2e.py`):
  a bento scene used to fall back to the classic slide because its validated data did not survive the job's second
  validation; ten of 32 worst-case layouts overflowed into the title (`tests/test_bento_layout.py` now holds every
  layout to the browser); and with an imported (sans-serif) style the title slide's two lines overlapped.
  The icon tile now draws every icon of the classic slide set (check, shield, chain, magnifier, document, warning, arrow,
  loop) plus bolt, chart, lock, users and cloud - 13 in all (`tests/test_bento_dod.py`).
- Ready gate: rows for board determinism and bounds, the bento matrix, the console board routes, and `board_fallback`
  (zero `board_to_still` on the release corpus).
- Figma: an SVG export goes through the same importer but is **unverified** (no real Figma export in the tests).

Known limits: the ready gate has not given a full verdict (`still_time` was the last open row); the hand-assigned board
steps have no automatic grouping; `security_audit` is `audited: false` (internal adversarial reviews only, no formal
audit).

## 1.7.0 (also) — fewer dead stretches in the slides (ADR-2245 / ADR-2247 still_time)

Measured on the 9-video gate corpus (79 scenes, silent mock voice, same `still_time` function the gate uses): dead share
26.0 % -> 14.4 %, scenes with a stretch over 8 s 14 -> 4. Three changes:
- `compare` reveals every point as its own step (card, then its points), so a long narration keeps changing the slide.
- Keyword chips are also shown on `chart`, `compare`, `console_still`, `still`, `diagram`, `flow`, `layers` and `content`,
  but only inside a stretch where nothing else on the slide changes for at least 3 s (`CHIP_MIN_GAP_S`). Sentences the
  storyboard gives no beat get a fallback keyword from the sentence itself. Chips stay verbatim words of the narration.
- The storyboard prompt now asks for a chip string on sentences that carry a claim but name no item.

Found on the real corpus 3 (2026-10-14): a `compare` point named before its own card was revealed inside a still
invisible card, so the slide did not change (10 s unchanged); a card now appears no later than its earliest point
(`scene_item_groups`). Keyword chips were a thin outline on a dark card and moved fewer than 0.15 % of the pixels, which
the `still_time` metric does not count; they are now larger and filled (inline style, `base.css` untouched), and up to
6 per scene (`MAX_CHIPS`).

Corpus 4 (2026-10-14) found two more causes:
- A `console_still` whose first callout is named late (17.6 s of 20.4 s) started its push-in late and ran it for the
  whole remaining length of `--tend` (an absolute time that `base.css` reads as a duration): the animation ended at
  36 s and the clip grew to 36.4 s, 17 s of frozen tail past the narration. The push now ends with the last callout
  (inline `animation-duration`, only when a timeline drives the slide).
- A sentence the storyboard points at an item that is already on screen produced no keyword, so a long tail of the
  narration could stay unchanged. Such sentences now supply filler keywords, tried after the storyboard's own
  (same quiet-stretch and spacing rules, up to `MAX_CHIPS`).

The golden hashes of `compare` slides change on purpose. The gate may still report `not_demonstrated` for `still_time`:
the offline projection puts the upper confidence bounds at 20.3 % (limit 20 %) and 8.25 s (limit 8 s).

## Unreleased — Website capture (ADR-2249 D4, T-0113 + T-0194; not in any release)

**What it is:** a user-initiated action that captures a website once and stores the picture as an image asset for
`still` scenes. Off per workspace by default (a Settings switch, audited), and unavailable where the workspace has no
egress policy. See USER-GUIDE Step 6b.

**Capture module (`src/capture.py`):** one worker process per capture (`python -I capture.py --worker`, own session,
killed as a group at 12 s). Chrome is driven over `--remote-debugging-pipe` (no port); the capture is ok only when the
frame SHOWN at the end is an http(s) document the proxy actually connected to ON THE NAMED SITE (the host or a
dot-bounded sub/parent domain, e.g. acme.com → www.acme.com) — a redirect, meta refresh or script navigation to a
refused address or to another site, a top-frame navigation during the screenshot, and every Chrome error page end
without a picture. The Corvin-owned proxy admits the
named host (checked by the workspace's real L35 gate before the worker starts) and any other host only when a PAGE
session announced the request (`Network.requestWillBeSent`, iframes and workers auto-attached), the workspace's egress
rules allow it, it is on port 80/443 and every resolved address passes the allow-by-global address policy (pinned
connect, no rebinding; this host's own addresses AND its on-link networks — the neighbours behind the same firewall, at least the /56 a
router delegates or the /24 around a v4 address, whatever prefix the interface reports — are refused, as are SIIT, site-local, ORCHIDv2 and 6to4-relay ranges). Chrome's own background traffic (safe browsing, `clients2/accounts.google.com`, … — measured
despite the flags) is therefore refused. One capture per workspace, two per host. This host's addresses come from
`ip` / `ifconfig` / the UDP-connect source address; when none answers, capture is refused as unsupported.

**Console (CorvinOS):** `POST /v1/console/video/capture` and `PATCH /v1/console/video/assets/{id}` (caption and
hotspots after a capture, or later from the image list). Every failure that depends on the target answers the same
422 at 14 s; the workspace's capture slot stays taken until then and `capture_finished` is written at that instant
(its timestamp is readable in the audit tail); a host the
workspace's own policy forbids is refused at once (403). Caption, hotspots and the quota are checked before anything
is fetched. A trailing dot (`example.com.`, also as `。`/`．`) is the same host for the egress gate and the proxy; a
name without a dot (`localhost`, `intranet`) is not a website and is refused as input. Audit: `capture_started` / `capture_finished` (host, sha256 prefix of the URL, final host, connected /
refused host counts — never the URL, path or query) and `asset_updated`.

**Asset store:** `update()` (caption/hotspots, audit-first), `validate_meta()`, `has_room()`; the re-encoded image
cap rose from 2 to 4 MiB (a 1920×1080 photo-heavy page is about 2 MB).

**Ready gate:** two new A rows carry the ADR-2249 signal `capture_policy`:
`capture_policy_hostile_corpus_reaches_nothing` (tests/test_capture_policy.py, 40 tests) and
`capture_policy_route_uniform_failures_and_audit` (CorvinOS capture E2E, 6 tests); a row whose tests were skipped
(no Chrome, no /proc) is `not_demonstrated`, never `pass`.

**Known limits:** a page can show an error text of its own (e.g. a full-size frame of a refused host) — it is
captured as shown and carries no information; `same_site` has no public-suffix list (a named `a.github.io` accepts
`github.io`; only the named site's owner or an open redirect on it can use that); `forbidden_hosts` is matched by name (an IP literal or another name for a forbidden host is not
caught by it; the address policy still applies); a router's public address reached by hairpin NAT is not known to
the host; viewport screenshots only; cookie banners are captured as shown; no Windows host (the DevTools pipe
needs `posix_spawn`); the egress rules handed to the proxy are the static `forbidden/allowed/default` lists, an
ADR-0167 ratchet descriptor is not consulted for sub-resource hosts.

## 1.6.0 — Expressive Scenes (ADR-2249 / PLAN-0947; release candidate)

**Canvas Template (ADR-2249 D1, T-0110):** Storyboard can now render bounded-vocabulary hand-drawn diagrams with pen sprites, degrade ladder for collision recovery, and pen-drawn annotation marks. Canvas validate blocks overfull, circles over id references, and measures collisions post-layout. Reveals follow narration beats; wobble is seeded for determinism. Tests: 15 E2E across collision, degrade, and real-video rendering.

**Code Annotations (ADR-2249 D1, T-0110):** Code v2 scenes now carry pen-drawn underlines and loops over code regions. Shared `pen_path()` vocabulary with still callouts ensures one mark style across templates. Storyboard prompt offers Code v2 when grounding includes code paths. Tests: real-video E2E proves pen marks render at callout beat time only.

**Asset Store (ADR-2249 D3/D5, T-0111):** Per-tenant PNG store with EXIF stripping, hotspot and caption markup, and user quota (50 assets/tenant). Upload / list / delete routes with CSRF. Audit-first: `asset_uploaded` event written before asset becomes visible. Still template supports callout assets with named hotspots and zoom. Per-user erasure (L36). Signal: `asset_hygiene` (PNG metadata scan). Tests: unit asset_store, E2E upload/list/delete, still render with asset callout.

**Panel (T-0114, console):** the studio's details section has Code, Canvas and Assets tabs next to Quality and Learning. Code and Canvas list the selected video's code / canvas scenes with the canvas signals and authoring counts the job recorded; Assets lists, uploads (PNG, caption, source, hotspots) and deletes the workspace's images through the `/video/assets` routes.

**Penpot import (ADR-2257, strand A):** a board exported from Penpot as SVG becomes a style (palette and fonts, same derivation and contrast rules as the PowerPoint import) or a rendered image asset for `still` scenes. The SVG is reduced to a closed shape model (`src/penpot_import.py`, standard library only, DOCTYPE/ENTITY refused, size/shape/nesting/time limits) and only that model is rendered, JavaScript off and network aborted. Components, constraints, auto-layout, animations, images, gradients and filters are not part of an SVG export or are dropped and counted. A file without a Penpot shape id (`shape-<uuid>`) is refused as `Unknown Penpot structure`. Audit: `format: pptx | penpot_svg` on `style_imported` and `asset_uploaded`. Tests: 20 unit (hostile inputs, real export, Chromium pixel comparison), 3 console HTTP E2E, UI unit tests, fresh-install test 6d. Docs: `docs/PENPOT-IMPORT.md`.

**Gradients in the Penpot import (ADR-2260, T-0196):** linear and radial fill gradients are now kept (typed numbers and `#rrggbb` stops only; the SVG is written from those fields, never from the upload); a full-canvas gradient is no longer flattened into a flat page background; gradient routes that used to be dropped silently (inherited from a group, on the root element, through a style sheet class, on a `<tspan>`) are typed or counted and named in the draft's notes. Each shape also remembers the top-level element it came from (`group`), which the planned `board` template needs.

**Canvas fixes from the first adversarial round over the 1.6.0 increment (REVIEW-0044, T-0181):** a normalised canvas form nested inside another can no longer smuggle in a carried-over board that no earlier scene produced; an `erase_at` that falls before the step a connector is lifted to is refused instead of validating a connector that erases before it appears; what is attached to an erased element is erased with it, so the last frame of a scene is the first frame of the one that continues from it; a continuing scene keeps the ids the model authored (only auto ids are renamed); the repair rung no longer re-routes the carried-over board. Ten tests, seven of them red on the old code.

**Flow slides fit their text (readiness corpus 2026-10-14):** in the first real corpus of nine videos 5 of the 10 `flow` scenes collided in the layout check (three were replaced by a quote or content slide, two made compact): the node height was fixed while long labels wrapped to three lines, and an edge label pill up to 200 px wide sat between nodes 116 px apart or, on an edge that skips a column, on top of the node in between. Nodes now grow to the text they hold and shrink the type only when their column has no room; the gap widens for a long edge label; the label of a column-skipping edge moves to the first free gap along the curve. Replayed offline on the same ten scenes: 9 clean on the first render, 1 clean after the compact rung, none replaced. A graph that always fitted renders byte-for-byte as before (the 90 golden hashes of the built-in look are unchanged; 1487 of 1487 random short-label graphs identical to the old output).

**Optional Penpot stack (ADR-2257, strand B):** `scripts/penpot_stack/` (pinned Penpot 2.18.3 compose file and `penpot_stack.py`: `detect | up | down | status | health`, Docker or Podman, secrets generated locally at mode 0600, never committed). No part of the producer offers or starts it yet: there is no UI or skill call for the stack. `detect` exits 3 without a usable runtime, and videos render without it. Measured (rootless Podman, fresh directory): 35.5 s to healthy on the first run, about 3.2 GB RAM, backup/restore of the Postgres data played through for real. Measured results, CVE review (CVE-2026-17613 assessed as not affecting 2.18.3; the vendor patch commit was not read) and the MCP verdict (not part of the first cut) are in `docs/PENPOT-STACK-RESULTS.md`; operations in `docs/PENPOT-STACK-RUNBOOK.md`. Not tested: the Docker path on a real daemon, the update path, a cold image pull.

**Ready-Gate (ADR-2247, T-0097):** `scripts/ready_gate.py` (A operations, B quality bootstrap, C hygiene) runs on demand. No corpus produced yet: verdict is "not assessed" (Staged Release: use 1.6.0 internally, no "production ready" claim).

**Known Limits:** Capture (website screenshot → asset) is not in 1.6.0. The S3 policy spike (T-0112, `spike_capture_policy/`) measured GO on 2026-10-13 (146 hostile URLs, 0 reached); the product path (P4, T-0113) is not built. Release gate: the fresh-install Playwright spec (CorvinOS web-next, fresh-install config, test 6c) installs this release from GitHub and produces a video with a canvas scene; Linux only (headless Chromium, ffmpeg).

---

## 1.5.0 (unreleased, staged release — use for internal experiments only)

- **`scripts/ready_gate.py` computes the readiness verdict** (A operations as pytest runs in a sandbox, B quality from the `report.json` of a produced corpus with a 90 % cluster bootstrap, C hygiene). It exits 1 on any miss; `skip`, `not_assessed` and `not_demonstrated` are misses, a TTS fallback makes a run `invalid`, and without `--with-alignment` the verdict never carries the words "production ready". `tests/test_ready_gate.py` covers the verdict logic and the exit codes. No corpus has been produced and no verdict has been attached yet: 1.5.0 stays unreleased.
- **Every job runs in its own process** (host default since R1a go; `ProcessJobRunner`, `src/job_main.py`). The
  console kills the job's process group on cancel, on budget expiry and when the console dies. Measured on the
  spike tests: first progress after 0.54 s, cap of 3 with a FIFO queue, 0 zombies after 20 jobs, a killed console
  leaves 0 processes after 0.22 s and the next store open closes the job.
- **`src/deadline.py` is the only way to run external work.** `run_process` (own session or, inside a job process,
  the job's group; SIGTERM, SIGKILL after 0.5 s; output capped), `run_blocking` / `run_sync` (the deadline holds with
  and without a running event loop; an SDK call that cannot be killed is abandoned), `await_with_deadline` (a hung
  browser cannot hold its own cancellation), `JobBudget`. ffmpeg, ffprobe, the Claude CLI, git, the storyboard and
  TTS calls and Chromium all go through it; `tests/test_deadline.py` fails on a bare `subprocess.run`.
- **A hung Chromium is ended.** Every launch carries a marker flag; on a render deadline the browser is found by it
  and killed together with the Playwright driver (SIGSTOPped real Chromium: gave up after 3.5 s on a 3 s deadline,
  0 processes left).
- **Job budget** `min(3 x max_duration_minutes x 60, 2700)` s; expiry ends the job `error` naming the step; the
  host adds a last-resort group kill 60 s later.
- **Cancel.** `POST /video/jobs/{id}/cancel` on the console (and so on the gateway, which mounts it); the panel
  shows **Cancel production**. Thread mode (fallback) cancels through the job's budget and abandons what cannot
  be killed.
- **The renderer never rewinds a page** (`_ForwardClock` in `src/web_renderer.py`). The capture used to seek to the
  END for its layout measurement and then rewind to 0 on the same page. Chromium keeps state from the first pass:
  an animation with `fill: none` (a pen sprite) is gone on the way back. Measured on a 40-element scene: 48 of 101
  frames visibly differed from a fresh render, up to 9 050 pixels; in ascending order two browser launches were
  bit-identical in 101 of 101 frames. The layout is now measured on a fresh page, every frame page only moves
  forward, and a rewind raises. Existing templates were affected at the noise level only (1 of 51 frames).
- **One Production Report per job** (`videos/<job>/report.json`, schema 1, at most 64 KB; `src/report.py`). Written
  on completion AND on failure or in-process cancel (a failed job's report names the stage that failed and the
  exception class, never its message). It holds stage timings, one record per scene (TTS tier, narrated seconds,
  renderer, template, beats source), the storyboard model's token usage as the backend reported it (`llm_usage`;
  0 calls for an operator storyboard), tool versions, and every degradation, recorded by the code that takes the
  fallback (`web_to_pillow`, `no_template`, `template_to_quote`, `collision_replaced`/`collision_kept`,
  `tts_tier_below` per scene, `storyboard_backend_fallback`, `grounding_lost`, `storyboard_repaired`). It never holds
  the task or narration text: the writer refuses a report containing any 24-character window of either.
- **Named runtime signals** (`src/signals.py`): `degradation_rate`, `layout_clean`, `fact_support`, `mux_integrity`,
  `plan_estimate_error` (information), `beats_provenance` (information), `style_fidelity`; each record carries value,
  unit, threshold, verdict (`pass|warn|fail|skip|info`) and its basis (`n of N`). A failing `degradation_rate` marks
  the gated signals `valid: false`. A template registers its own signals (`register(..., templates={"canvas"})`) and
  they run only where the template is used; post-hoc signals register with `kind="posthoc"`. Tests:
  `tests/test_report_signals.py` (a positive control per gating signal, real ffmpeg fixtures),
  `tests/test_report_e2e.py` (a real job process writes the report).
- **The host audits each job's lifecycle (R2b, T-0090; CorvinOS).** The console, never the plugin, writes
  `video_producer.job_started`, exactly one terminal `job_completed` / `job_failed` / `job_cancelled`, and
  `job_degraded` for a completed job with degradations, into the tenant's hash-chained audit log - ids, counts,
  durations and closed names from `report.json`, never task or narration text; best-effort (a failed chain write
  is logged and counted, the video is unaffected). For this, `VideoStorage.mark_interrupted_jobs` returns the ids
  it closed (was: a count) and `take_interrupted_ids()` hands them to the host once, so a console killed mid-job
  yields exactly one `job_failed reason=interrupted`, written at the next console start.
- **The console reads the report (R2c, T-0091; CorvinOS).** `GET /video/jobs/{id}/quality-metrics` merges
  `report.json` with the ffprobe facts under `report` (`state`: `present` / `missing` for jobs without one /
  `not_written` / `unreadable`; tenant store only, symlinks not followed, 64 KB cap). The Quality tab shows each
  signal's value, threshold, verdict and `n of N`. The console's `timing` and `runtime` checks are removed: they
  compared the storyboard estimate with the voiced length and failed on every real video; `plan_estimate_error`
  carries that number as information.
- **Data lifecycle (R3, T-0092; CorvinOS).** The console writes `owners.json` (job id -> creating principal; a
  console job is `console-owner:<tenant>`, the console has no per-user login) next to `revisions.json`, both through
  one locked read-modify-write (`corvin_operator/bridges/shared/video_job_store.py`). `DELETE /video/jobs/{id}`
  removes a finished job whole - record and locks, `videos/<id>/` (scenes, audio, posters, caches, MP4, metadata,
  `report.json`), run directory, thumbnails, sidecar entries - after recording `video_producer.job_deleted` (audit-first;
  a running job is 409, another workspace's job 404). The erasure layer `L-video-producer` deletes whole every job
  owned by the subject or whose record names them under an identity key, and leaves the others; a matching job that
  is still running fails the layer instead of being deleted under it. Per-workspace storage quota
  `spec.video_producer.storage_quota_gb` (default 5 GB, whole store): a new job is refused while the store is at or
  above it; usage in `GET /video/overview` (`storage`) and in the panel. The panel deletes with a confirmation.
  Plugin code is unchanged by this: the layout it writes is what the host deletes.
- **Tenant isolation (R4, T-0093; CorvinOS).** F1 - the cross-tenant console capture of <= 1.4.0 (a model-written
  `screenshot_url` opened on the console's loopback, where `local-login` hands out a `_default` owner session) - is
  now reproduced through the real console route with two tenants and a real loopback console
  (`core/console/tests/test_video_producer_tenant_isolation_e2e.py`): red against 1.4.0 (the job's Chromium called
  `local-login` and got a `_default` session cookie; the URL was stored in the job record), green against this
  plugin (no request reaches the console, no URL stored, the video completes). The fix itself shipped in 1.4.1
  (`Scene.from_dict` drops `screenshot_url` always; no capture path). F3 - the console no longer imports plugin code
  at start: it loads the source on the first request of a workspace that has the plugin enabled and never for one
  that has not (`core/console/tests/test_video_producer_plugin_import_e2e.py`, including a fresh-interpreter import
  with the plugin directory absent). Plugin code is unchanged by this.
- **Post-hoc signals and release lint (R5, T-0094).**
  - `still_time` moved from `scripts/measure_engagement.py` into `src/signals.py` and runs at the end of every
    job (dead share = time in still stretches >= 5 s; `warn` above 20 % or above an 8 s p90 longest still;
    `skip` without numpy); the script now calls it. `scripts/still_time_agreement.py` measured it on the nine
    corpus videos of `tests/corpus/baseline.json` (2026-10-12): 0.0 points from the pre-move script and from the
    recorded baseline on all 9, 2.32-2.92 s per minute of video (pooled 2.58 s; limit 15 s). Result:
    `tests/corpus/still_time_agreement.json`.
  - `cue_alignment` (`kind="posthoc"`): median and p90 seconds from a reveal to the spoken word (whisper-1 word
    times) plus **coverage** - items of a scene that fell back to a classic slide, uncued items and unheard items
    count as unmatched. The spoken time is the first occurrence after the start of the sentence that names the
    item (its beat sentence), no longer the first mention in the scene. It runs only on the host's request
    (`measure_posthoc`; the CorvinOS route `POST /video/jobs/{id}/measure` gates it like the job's OpenAI TTS and
    audits it) and is merged into `report.json`; a refused measurement is stored as `skip` with the reason.
    Tested on a recorded whisper-1 response (`tests/fixtures/whisper/`, provenance inside; no network in tests).
  - `revision_locality` (information): the share of the base video's scenes a revision kept word-identical; the
    host passes `revision_base_narrations`.
  - `language_parity` + the storage step `scripts/store_video_pair.py`: scene count within one, >= 80 % identical
    template positions, the same numeric facts in both narrations (locale-normalised); the block goes into the
    video's `sources.md`, and only a passing pair is copied into Corvin-Videos. Positive control: the published
    LDD pair fails it (4 of 10 template positions; 1.5, 2 and 4.5 only in German, 4 only in English).
  - `scripts/release_lint.py` + the Marketplace workflow `video-producer-release-lint.yml`: one version in
    `plugin.json`, `plugin.yaml`, `provider.py`, `setup.py` and the four index blocks; no placeholder token; every
    backticked test and plugin path in README, user guide and the current release notes exists. Its fixtures
    (`tests/fixtures/release_lint/`) reproduce the three historical defects and each is caught; the plugin as it is
    passes. It found two real stale lines in this README (a deleted test file named as "known red", an ADR path
    without its file name) - fixed. Not checked yet: limits quoted in a guide.
- Honest limits: jobs made before 1.5.0 have no owner entry, so a per-user erasure removes them only when their
  record names the subject (the task text is never searched); no retention period (`retention_days`) yet; the job
  process still inherits the console's whole environment (REVIEW-0039 F6).

## Unreleased (toward 1.6.0 - ADR-2249)

- **`canvas` template (D1, PLAN-0947 P2, T-0110).** `src/canvas.py`, registered in `web_templates` like the others
  (no monkeypatch): 7 shapes, arrows/lines, 4 marks, freehand, labels, groups on a 12x6 semantic grid, strokes that
  draw on, an optional pen sprite, seeded `sketch` wobble, `erase_at`. Colours only through five palette roles;
  `validate_style` is unchanged and the other templates render byte-identically (golden tests). The validator
  collects every error of a scene. **Render gate:** `PROBE_JS` is run in the normal capture path and its findings
  (`cv-text-shape`, `cv-text-overflow`, `cv-text-text`, `cv-stroke-text`, `cv-stroke-shape`, `cv-detached`, `cv-oob`,
  `cv-shape-shape`) join the layout issues. Reason (spike S1, 46 canvas scenes): the generic probe found defects in
  2 scenes, the canvas probe in 14.
  Tests: `tests/test_canvas.py` (contract), `tests/test_canvas_e2e.py` (real Chromium frames: ink drawn on, pen sprite
  visible, narration cues, a faulty canvas failing the gate).
- **Canvas through the job, `continue_from`, signals (T-0110).** Until now no canvas reached a video: the storyboard
  contract stored the validated form, every later step validated it again and refused it, and the scene fell back to
  the classic slide. The validated form now keeps its source spec and is re-validated from it (nothing derived is
  trusted). The storyboard model is offered `canvas` (only for what no other template shows). **`continue_from`**: a
  scene continues the board of an earlier canvas scene - drawn at its first frame with its own wobble, same ids,
  shared 40-element / 400-character limits; erased elements and what pointed at them are not carried. **Signals:**
  `canvas_clean` counts the storyboard's canvas scenes by index (it used to match scene ids against indices and
  report every canvas clean); `canvas_authoring` reports the model's first-try and after-repair share (`info`;
  skipped for an operator storyboard). Tests: `tests/test_canvas_job_e2e.py` (real job process, fake storyboard
  model, real MP4 + report), `tests/test_canvas_p2.py`. 
- **Canvas degrade ladder (T-0110).** A canvas that collides after layout (`LAYOUT_JS` + the canvas probe) walks, in
  the job's render path (`_WebRendererSession._resolve_collision`): repair (reroute the connectors / move the marks
  the probe names; each candidate measured without frames via `WebSlideRenderer.measure`), compact (no floating
  labels, no wobble), content slide (one bullet per step), quote. Each walked rung is a `canvas_degraded`
  degradation in `report.json`; `canvas_clean` fails a scene that needed the ladder. Test:
  `test_a_colliding_canvas_walks_the_degrade_ladder_inside_the_job` (real job, real MP4).
- **Pen-drawn code annotations (T-0110 annotation layer).** A Code v2 annotation may carry `mark: "underline"|"circle"`:
  a seeded hand-drawn stroke (no render-time randomness) draws on over exactly its `cols`, anchored in `ch` units to the
  code's own monospace run, at the annotation's beat; an annotation without `mark` renders as before. The storyboard prompt
  now offers Code v2 (`highlight`, `groups`, `diff`, `annotations`, `output`), which a model could not request before.
  Test: `tests/test_code_pen_job_e2e.py` (real job, real MP4: the frames differ exactly at the stroke, only after its
  beat; red on the previous `code_v2.py`). Not yet: the same layer over a `still` scene (needs T-0111 assets/hotspots).
- **Spike S2 (pen under time-seek): GO, with a contract.** The "no-go" of the first run measured a rewind, not
  the pen. With forward-only seeks the pen is drawn, and two independent browser launches agree bit for bit.
  Bit-identity with a *fresh* page holds for 91 of 101 frames; the other 10 differ by at most 16/255 in the
  blur of a focus glow (raster noise, no state). Rule for every new canvas feature: time moves forward only.

- **Pinned code lexer (spike S4, not wired yet).** `src/code_lexer.py` tokenizes Python, shell, JSON, YAML and plain
  text with one fixed, fragment-tolerant scanner (no Pygments, no `tokenize`, no dependence on the Python version).
  Its contract - the joined tokens equal the input byte for byte, for any input - is enforced by
  `tests/test_code_lexer.py` (stdlib files, fragments cut at random offsets, fuzz, hostile linear-time inputs). Nothing
  calls it yet: the `code` template is unchanged until Code v2 (task T-0109) wires it in behind `highlight: true`.

## Version 1.4.1 (2026-10-10)

Fixes from an adversarial review (two independent reviewers, every finding reproduced or traced in code).

### Security
- **No scene can make the host fetch a page.** A storyboard scene of kind `screenshot` carried a URL that a browser
  on the console's own loopback opened. Because the console's local login trusts any loopback caller, one
  workspace's video could contain another workspace's console (reproduced). The live capture path, its two modules
  and the `screenshot_url`/`highlight_selector` fields are removed; a `screenshot`/`screencast` scene now renders as
  an ordinary slide. Website captures come back only as a user-initiated, proxied asset (central ADR-2249 D4).

### Correctness
- **No silent videos.** When every narration voice declined (OpenAI, edge-tts, Piper), the job used to fall back to
  a silent placeholder and still end `complete`. That tier is gone from the production chain; the job now fails
  with "No narration voice is available". The console's quality panel fails the voice check for older silent jobs.
- **One language per video.** The language was guessed per scene from eight German words, so short German
  sentences were voiced, hyphenated and chipped as English. It is now decided once per video from all of its
  narration (function-word count) and stored in the output metadata (`language`); a revision names it in its brief.
- **Bounded external calls.** ffmpeg (30 min), ffprobe (60 s) and each TTS call (90 s, OpenAI with two retries)
  have timeouts; a hung step no longer holds one of the three job workers for good. A job-wide deadline and a
  cancel button are not built yet (PLAN-0946 R1b).
- **Job status cannot be closed by another host.** The job's lock is now taken by the host's runner when it accepts
  the job and released only after the record is terminal, on the thread runner too. Before, a second console on the
  same store could mark a running job "interrupted" and the finished video was then never shown as complete.

### Internal (not active by default)
- `ProcessJobRunner` (each job in its own process group, `src/job_main.py`) and the R0 baseline/honesty corpus
  (`tests/corpus/`) ship as the PLAN-0946 R1a spike. The console still runs jobs on threads (`_JOB_RUNNER = "thread"`
  in the host route); the process runner's cancel kills the job's group, and Chromium, which Playwright starts in its
  own group, exits with its driver.

### Correction to the 1.2.0 notes
- "A colliding slide is swapped for a clean quote slide" was too strong: when no variant renders clean, the original
  slide is kept and recorded as `action: "kept"` in `layout_collisions`. Since 1.4.1 the console's quality panel
  fails a job that shipped such a slide.

### Known limits
- Art. 17 erasure of a workspace does not stop a job that is running at that moment; its files can reappear after
  the purge. Cancel the job's production first (or restart the console) before erasing.

## Version 1.4.0 (2026-10-10)

### What's new
- **Your own look.** Import a PowerPoint (`.pptx`/`.potx`) as a *style*: palette, fonts (mapped to the three bundled
  families), logo, wordmark and decoration. Pick it in the composer's **Style** chip; set one as the workspace
  default; a revision keeps the original video's style. Without a style nothing changes — the CorvinOS look is
  pinned byte-for-byte by 90 golden hashes. A custom-styled video never shows the CorvinOS mark unless you switch on
  the "made with CorvinOS" credit.
- **Safe by construction.** The deck is read in memory with a hardened, dependency-free reader (zip and XML limits,
  no DTD/entities, no network, macros refused, logos re-encoded as PNG — SVG is dropped), never stored, and slide
  text/notes/author names are never read. Palettes must meet contrast rules before they can be saved; a palette that
  does not is repaired at import or refused.
- **Honest about default colours.** 18 of 29 real decks measured here carry PowerPoint's default palette. Those
  imports get a flagged neutral accent and ask you to choose one instead of silently producing "default blue".
- **Reproducible.** The style is copied next to each video (`videos/<job>/style/`);
  `scripts/style_sources_section.py` prints the Style section for a `sources.md` in Corvin-Videos.
- **Audited and erasable.** Style import/save/delete/use are audit events; the workspace's Video Producer store is
  covered by the GDPR Art. 17 erasure layer (see Known limits).

### Known limits
- Background artwork of slide masters is not reproduced: a spike over 29 decks found layouts to be plain fills plus an
  occasional small logo, so only colours and the logo are taken. (A background-plate mode was evaluated and not built.)
- One look per video: a styled video uses the style's default theme for every scene.
- Fonts map to Newsreader / Instrument Sans / JetBrains Mono only; font files cannot be uploaded (licensing).
- Erasure: jobs and styles carry no per-user owner, so the erasure layer removes the whole workspace store only when the
  subject is the workspace itself.
- Videos grounded on the CorvinOS knowledge base can still use the CorvinOS console screenshot and layer-strip templates.
- Two hosts cap request bodies for the import routes (25 MB deck, 8 MB for save/preview); the gateway host got a cap
  for these paths in this release.

### Verified by
`tests/test_style_pack.py`, `test_style_store.py`, `test_style_import.py` (hostile corpus: zip/XML bombs, traversal,
macros, SVG, image bombs), `test_style_review_fixes.py` (defects found by two independent adversarial reviews),
`test_style_sources_section.py`, `test_style_e2e.py` (real Chromium + ffmpeg: the style's accent reaches the frames,
the Corvin gold does not); console `test_video_producer_styles_e2e.py` (two workspaces, audit chain, erasure).

## Version 1.3.1 (2026-10-10)

### What's new
- **The CorvinOS mark opens every video.** The first slide of every video now carries the mark large
  (150 px on the title slide, above the badge; 120 px as a corner mark when the first slide is not a hero
  slide), fading in at the start. The small mark in the footer stays on every slide. The storyboard prompt now
  requires scene 1 to be the `hero` scene, so the large mark normally sits on the title slide.
- No setting is needed: it is part of the renderer (`INTRO_MARK_PX`, `INTRO_MARK_CORNER_PX` in
  `src/web_templates.py`), so every video produced by this version has it.

### Known limits
- Only the web renderer draws it; the Pillow fallback (used when a slide cannot be rendered as a web slide)
  has no large mark.

### Verified by
`tests/test_web_templates.py` (large mark on the first scene only, on every template; none on later scenes),
`tests/test_layout_check.py` (the longest title slide and four other first slides stay free of overlaps).

## Version 1.3.0 (2026-10-09)

### What's new
- **The slide follows the voice (ADR-2245).** Before, every slide revealed all of its content within the
  first half of its narration and then stood still while the voice kept explaining. Now each item — a bullet,
  a node, a bar, a step, a layer — appears when the narration names it, and the eye is led to it: the named
  item glows in the accent colour, the others step back. Sentence starts are located in the real narration
  audio (pauses found with ffmpeg, no extra TTS call), so the timing follows what is actually spoken.
- **Beats in the storyboard.** The storyboard model may add `beats` per scene — one entry per sentence: the
  item the sentence is about, a 1-3 word keyword chip (title, quote and number slides), or nothing. Beats are
  checked against the final narration when the slide is rendered; where they do not fit, the plugin finds the
  items in the narration itself (labels, compound parts, sub-lines). The job metadata says which way each
  scene went (`cues[].beats_source`, `beats_fallback_rate`).
- **Collisions keep the content.** A slide whose text collides is retried without chips, then as a compact
  variant, then as bullets that keep every item — before it falls back to a one-line quote.
- **Measured.** `scripts/measure_engagement.py` reports how long a video stands still (still stretches of
  the content, with ambient dots filtered out), the gaps between cues and, with `--whisper`, how close each
  cue is to the spoken word.

### Results
The seven tasks of the 1.2.0 baseline, produced again through the live console (`measure_engagement.py`):

| | 1.2.0 | 1.3.0 |
|---|---|---|
| Dead share (time in still stretches of 5 s or more) | 57 % | 19 % |
| Longest still stretch per scene, median | 8.5 s | 4.0 s |
| Longest still stretch, maximum | 23 s | 18.75 s |
| Scenes with a still stretch of 5 s or more | 52 of 61 | 21 of 59 |

Not yet reached: cue-to-word alignment, measured with `--whisper` on two of the seven jobs (36 items), is
0.87 s at the median but 4.5 s at p90 (goal: 1.5 s). Part of it is the fallback placing an item the
narration names late, part is the measurement matching the first mention of a word part. The remaining
still stretches sit inside long sentences (one cue per sentence) and on screenshot slides without items.

### Known limits
- Slides with ambient motion (flow, diagram, cycle, timeline, layers, line) are captured frame by frame for
  the whole narration; rendering takes longer than before on those.
- When the narration never names a slide's items, the fallback can only place them between the ones it
  finds; the storyboard model's beats are what makes such scenes precise.
- The focus glow is kept tight on purpose: a wide soft glow bands into dark contour rings once encoded as
  8-bit H.264.

### Verified by
`tests/test_web_timeline.py` (sentence splitting, pause snapping on generated audio, beats validation, a 45 s
scene whose last cue must reach the encoded clip, focus dimming in Chromium), an E2E through
`start_video_production` with beats, the plugin suite, a re-run of the seven baseline tasks through the live
console, and the console's fresh-install lifecycle spec against this repository on GitHub.

## Version 1.2.0 (2026-10-09)

### What's new
- **One look across every slide.** The footer carries the real CorvinOS mark (chevron, underscore bar, gold dot). A slide the model describes badly is now rebuilt as a web quote slide from its own narration — the plain "EXAMPLE" placeholder slide no longer appears in LLM-written videos.
- **Overlap detection.** Every web slide is measured in the browser once its animation has settled (`src/web_layout.py`): text over text, text across a box edge, boxes overlapping, clipped text and text off the stage are reported. A colliding slide is swapped for a clean quote slide and listed in the job metadata (`layout_collisions`). Templates were fixed where the check found real defects (chart labels wrap, dense diagrams use compact cards, long words break instead of leaving their card).
- **Grounded explainers (ADR-2240, host-gated).** For Corvin topics the console can hand the storyboard a fact pack from the knowledge base and the code (`src/grounding.py`, `src/grounded_storyboard.py`); claims in the storyboard are checked against it. New `console_still` template (bundled console screenshots with hotspots) and a "you are here" layer strip. This only runs where the host builds a pack; elsewhere the plugin behaves as before.
- **Softer background glow** on every slide.

### Known limits
- A diagram with six or more nodes shrinks its labels to fit; they stay readable but small.
- If every field of a slide is at its maximum length the slide can still collide; it is then replaced by a quote slide (see above).
- The storyboard model's duration guesses and the real narration length can differ by more than 10 %; the video follows the narration.

### Verified by
`tests/test_layout_check.py` (collision kinds with positive controls, all templates, a pipeline E2E with a real collision), the plugin suite, and the console's fresh-install lifecycle spec: install from this repository on GitHub, panel in the sidebar, a video produced through the panel and checked (h264 1920x1080, audio, no subtitles, every scene a web slide, the gold dot of the mark present, motion over time), uninstall.

## Version 1.1.0 (2026-10-09)

**Production readiness: not claimed — see the ready-gate (ADR-2247) once it exists.** The plugin was stabilized, documented, and tested end-to-end in this release.

### 🎉 What's New

#### Web-Slide Rendering (ADR-2238)
- **14 built-in slide templates** with smooth animations (line charts, donuts, flow graphs, timelines, cycles, 3D layers, stats, diagrams, comparisons, quotes, code blocks)
- **Deterministic rendering:** Headless Chromium with timeline seeking produces bit-identical frames every run
- **Ambient motion loops:** Infinite CSS animations (pulses, orbits, shine effects) seamlessly repeat without jumps
- **D3-equivalent geometry in Python:** Nice axis ticks, monotone cubic curves, DAG graph layout — all computed deterministically without JavaScript
- **Fallback to Pillow:** If Chromium is unavailable, videos still render with classic static slides

#### OpenAI TTS Default (ADR-2211)
- **Natural narration:** OpenAI TTS (`tts-1-hd`, voice `onyx`) is now the default
- **Fallback chain:** If OpenAI key is absent or API fails, automatically falls back to edge-tts → Piper (until 1.4.1 a silent mock came last; since 1.4.1 the job fails instead of shipping a mute video)
- **Quality metadata:** Every job records which TTS engine actually ran (`tts_provider_used`)

#### Claude Storyboard (new default)
- **Repair pass:** invalid web-slide specs go back to the model once with the exact errors
- **Faster & better:** Claude Sonnet generates storyboards in ~14s with 8/8 valid templates (vs. qwen3's ~65s with some failures)
- **Gated by L35/L34:** Only runs if egress policy allows `api.anthropic.com` and data classification permits `claude_code` engine
- **Fallback to Ollama:** removed (see Unreleased) — there is no local storyboard model any more
- **Model choice:** Automatically uses newest Claude Sonnet version via `model_selector.tier_model("sonnet")`

#### Documentation Overhaul
- **USER-GUIDE.md** — Step-by-step for Marketplace users (examples, troubleshooting, tips)
- **README.md updated** — Reflects the live implementation (storyboard → TTS → web slides → MP4)
- **WEB-SLIDES.md** — Comprehensive template reference with data contracts and animation specs

### ✅ What Works Now

- ✅ Post a task description, get a narrated video in 2–3 minutes
- ✅ 14 slide templates with smooth animations
- ✅ Professional design in corvin-labs.com brand language (Newsreader font, Amber accent, dark/light themes)
- ✅ Natural human-sounding narration (OpenAI TTS by default)
- ✅ 1920×1080 MP4 output at 30fps
- ✅ Job metadata tracks which AI models and TTS engines ran
- ✅ E2E tests verify the full pipeline

### ⚠️ What's Not Done

- **Figma integration:** Token sync is implemented but never verified live (no Figma token on dev host)
- **Subtitles:** Deliberately not included (ADR-2211 design decision — optimized for narration-only)
- **Custom templates:** Slide templates are fixed (but AI picks the best one per scene)

### 🔄 Breaking Changes

None. Version 1.1.0 is fully backward-compatible with 1.0.0.

### 📦 Dependencies

- Python 3.11+
- `playwright` (for Chromium headless rendering) — optional but recommended
- `openai` (for TTS) — required if using `tts_engine: "openai"` (default)
- `ffmpeg` (for video assembly)

### 🧪 Testing

91 tests passed on the development host (2026-10-09): `tests/test_skill.py`, `test_models.py`, `test_storage.py`, `test_web_charts.py`, `test_web_slides_e2e.py` (see README, Testing). Pre-existing red tests: four in `test_api_routes.py` and one icon call-site test.

### 📝 Migration from 1.0.0

No action needed. The plugin is 100% backward-compatible. Existing job configs still work; new jobs will use the improved features automatically.

### 🔗 Related ADRs

- **[ADR-2238](../../Corvin-Knowledge/decisions/ADR-2238-video-producer-deterministic-web-slide-renderer-html-css.md)** — Web-slide renderer design
- **[ADR-2211](../../Corvin-Knowledge/decisions/ADR-2211-video-producer-openai-tts-default-and-layout-collision-resolution.md)** — OpenAI TTS + quality improvements

---

## Version 1.0.0 — Initial Release (2026-10-03)

- Basic storyboard → TTS → Pillow slides → MP4 pipeline
- Placeholder documentation (refers to never-activated 3-tier architecture)
- No web-slide rendering
- No quality improvements

---


**Questions?** See [USER-GUIDE.md](USER-GUIDE.md) or contact the plugin maintainers.

