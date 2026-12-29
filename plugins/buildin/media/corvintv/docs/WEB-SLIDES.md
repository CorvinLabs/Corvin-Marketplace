# Web slides

Scenes can be rendered as animated HTML slides in the visual language of
corvin-labs.com instead of the classic Pillow slide. Decision records: ADR-2238
(renderer) and ADR-2245 (narration-synced cues), both in Corvin-Knowledge;
implementation plans: PLAN-0940, PLAN-0944.

## How a scene becomes a web slide

A scene that carries a `template` is rendered as a web slide. Its `kind` keeps
its didactic meaning (title, problem, solution, ...). A scene without a
template renders on the Pillow path as before.

```json
{"id": "s2", "kind": "solution", "duration_ms": 12000,
 "narration_text": "...",
 "template": "diagram", "theme": "dark",
 "data": {"title": "Pipeline", "nodes": [{"label": "Storyboard"}, {"label": "MP4"}], "highlight": 1}}
```

Pipeline per web scene (`skill.orchestrate_video`):

1. `web_templates.build_document` validates `data` against the template's
   contract, escapes every string and builds one self-contained HTML document
   (fonts inlined, no script, no external URL).
2. `web_renderer.WebSlideRenderer` loads it in headless Chromium with
   JavaScript disabled and every network request aborted, waits until the
   bundled fonts have loaded (a font that fails stops the render instead of
   silently falling back), then pauses all Web Animations and steps
   `currentTime` frame by frame. Chromium runs with
   `--disable-threaded-animation --run-all-compositor-stages-before-draw`:
   without them the compositor thread could draw a frame that lagged the
   paused time (measured: up to 54 of 149 frames differing between two
   browser instances). With them, renders in separate browser instances were
   bit-identical in every run (tested per frame with SHA-256).
3. **Cues follow the narration (ADR-2245).** Before the slide is rendered the
   scene's narration has been synthesised, so its real audio exists. The
   narration is split into sentences (abbreviation-aware: `z. B.`, `ca. 30`,
   `3.5` do not end one), each sentence start is estimated by character share
   and snapped to the nearest pause `ffmpeg silencedetect` finds within ±1.2 s
   (each pause used once, order kept; a mostly silent clip — the offline mock
   voice — is not snapped). `web_timeline.build_timeline` then places the
   slide's items (bullets, nodes, bars, segments, steps, layers, events, flow
   columns, callouts — `web_templates.scene_items`):
   - with storyboard **beats** (one entry per sentence: the item index the
     sentence is about, a 1-3 word chip copied from it for `hero`/`quote`/`stat`,
     or `null`), an item appears 0.25 s before its sentence starts and the eye is
     led to it;
   - without beats (or when they do not fit the final narration), an item
     appears where the narration names it — its label, a compound part of it
     (`EventEmitter` matches "Emitter") or its sub-line; items nobody names are
     placed between their named neighbours;
   - an item named in the last words still gets 2.5 s on screen; focus moves at
     most every 2.5 s and only once two items are visible.
   **Focus:** one animation on the stage (`@keyframes fclock`) drives registered
   numbers `--fN`/`--gN` per item step; an item reads them in its `filter`
   (`opacity()` + a tight accent `drop-shadow`), so the focus never fights the
   item's own entrance animation. The named item glows, the others dim to 38 %;
   edge labels are never dimmed (a translucent pill would let the edge strike
   through it). **Chips** (sparse slides only) are revealed under the main text
   as their words are spoken. Every element's delay is its cue time (`--at`),
   set when the document is built; ambient motion starts per element, once that
   element has settled (`--amb-at`).
   Without a timeline (a direct `render()` call, older tests) the reveal is
   spread evenly over the first 55 % of the narration as before.
4. A timeline render samples the **whole narration**: `[0, max(audio, last
   animation)]` at the job's fps, within a budget of `MAX_SCENE_SECONDS · fps`
   (a cue past it is an error, never a silent hold) and a timeout of
   `30 s + 3 × duration`. A frame is captured only when some finite animation,
   a focus fade or ambient motion is active; every other output frame repeats
   the last capture (`FrameSequence.schedule`), and the assembler always reads
   the clip from a contiguous hard-linked `seq/%05d.png` built from the schedule
   (the image demuxer stops at the first missing number).
5. Without a timeline, frames cover the complete entrance animation. If the narration is
   shorter, the audio is padded with silence, so a reveal (e.g. the rolling
   digits of `stat`) is never cut off mid-way (`_assemble_frames_clip`). If it
   is longer, the slide keeps moving when it has **ambient motion** (data
   pulses on `flow`/`diagram` edges, the orbit on `cycle`, the pulse ring on
   `line`/`timeline`, the shine on the highlighted `layers` slab): the renderer
   samples exactly one ambient period after everything has started
   (`FrameSequence.loop_start`) and the assembler repeats that period, via hard
   links, until the narration ends. Ambient animations loop with a duration
   that divides 4 s, so frame `loop_start + period` equals frame `loop_start`
   and the repeat has no jump (tested pixel-exact in `test_web_charts.py`).
   A slide without ambient motion holds its last frame. The frame directory is
   deleted as soon as the clip is encoded.

Every clip is 1920x1080, 30 fps, H.264 + AAC with identical parameters, so web,
classic and screenshot scenes concatenate without re-encoding. Reported
duration is measured on the encoded file. Videos carry no subtitles: no caption
file is written and the spoken text is never drawn on a slide (the classic slide
shows only its label and icon).

## Templates

All text is plain text. Limits are characters; `?` marks optional fields.
Every template accepts `eyebrow?` (40), a small mono label above the title.

| Template | Data | Motion |
|---|---|---|
| `hero` | `badge?` (60), `title` (70), `accent?` (60, italic amber line), `subtitle?` (220) | staggered rise, accent rule |
| `content` | `title` (80), `bullets` 1-5 (110 each) | bullets rise one by one |
| `stat` | `value` (number, below 1e9), `decimals?` 0-2, `prefix?` (4), `suffix?` (8), `label` (80), `caption?` (200), `locale?` de/en | rolling odometer digits |
| `diagram` | `title` (80), `nodes` 2-6 of `{label (28), sub? (48)}`, `highlight?` index | nodes appear, arrows draw |
| `chart` | `title` (80), `bars` 2-8 of `{label (24), value >= 0}`, `unit?` (8), `decimals?`, `highlight?`, `locale?` | bars grow |
| `compare` | `title` (80), `left`/`right` each `{title (40), points 1-4 (90)}` | cards rise; right card is accented |
| `quote` | `quote` (220), `attribution?` (80), `locale?` (typographic quotes) | rise |
| `code` | `title` (80), `language?` (24), `lines` 1-12 (90 each); **Code v2** (opt in with `highlight: true`, 1.6.0): `lines` 1-24, `groups?` (`{lines: [first, last], label?}`, one narrated sentence each), `diff?`, `annotations?` 1-4 of `{line, cols?: [first, last], label (36), mark?: "underline" or "circle"}` (a note beside the line; `mark` needs `cols` and a seeded hand-drawn pen stroke draws on exactly those columns at the annotation's beat), `output?` (text you write, never executed) | lines type in; v2: groups reveal and focus, annotations and output are beats |
| `line` | `title` (80), `labels` 3-12 (12 each), `series` 1-3 of `{name (24, required with 2+ series), values: one number per label}`, `unit?`, `decimals?`, `highlight?` index, `locale?` | grid fades in, monotone curve draws, points pop along it, end values and a callout appear; ambient pulse ring on the last point |
| `donut` | `title` (80), `segments` 2-6 of `{label (28), value >= 0}`, `center_value?` (10), `center_label?` (28), `unit?`, `decimals?`, `highlight?`, `locale?` | segments sweep in one after another; the highlighted one is wider and glows; legend with shares (with `unit: "%"` the value column is dropped) |
| `flow` | `title` (80), `nodes` 2-8 of `{id ([a-z0-9_]{1,16}), label (24), sub? (36)}`, `edges` 1-12 of `{from, to, label? (18)}`, `highlight?` node id | layered left-to-right graph (no cycles, max 5 columns x 4 nodes); columns appear in order, curved edges draw; ambient data pulses travel every edge Node height and type size follow the text (a node grows first, the type shrinks only when its column has no room); the gap between columns widens for a long edge label, and the label of an edge that skips a column sits in the first free gap along the curve instead of on the node in between. |
| `timeline` | `title` (80), `events` 2-6 of `{when (16), label (28), sub? (60)}`, `current?` index | progress line draws up to `current`, milestones pop; ambient pulse ring on `current` |
| `cycle` | `title` (60), `caption?` (180), `center?` (24), `steps` 3-6 of `{label (22), sub? (40)}`, `highlight?` | text left, loop right: numbered nodes pop, arcs with arrowheads draw; ambient orbit around the loop |
| `layers` | `title` (80), `layers` 2-6 of `{label (32), sub? (64), tag? (12)}` (first = top), `highlight?` | a slightly tilted stack builds from the bottom up; ambient shine sweeps the highlighted slab |
| `console_still` | `title` (80), `asset` (a key of `src/web/assets/console/catalog.json`), `caption?` (120), `callouts?` 0-3 of `{spot, label (32)}`, `zoom?` `{spot, scale 1-1.6}` | a real console screenshot rises, slowly pushes in toward the zoom spot, callout rings pop with labels. `spot` must be a hotspot the catalogue measured for that asset (the storyboard model never sees the image); assets without spots take no callouts or zoom |
| `canvas` (1.6.0) | `title` (80), `eyebrow?`, `sketch?`, `pen?`, `continue_from?` (an earlier canvas scene id), `elements` 1-40 (see below) | a sketch board: shapes and arrows are drawn on stroke by stroke as the narration names them (`step` = one beat), an optional pen dot follows each stroke |

Every web template also accepts a scene-level `map: {"focus": channels|agents|engines|compute|data|audit}`:
a small "you are here" strip at the right edge listing Corvin's layers as the website's
architecture diagram draws them, the focus layer lit amber. A storyboard whose scenes all
share one focus loses the strip (it only teaches when the focus moves).

Unknown templates, unknown fields, wrong types and over-long text are
rejected. `stat`, `chart`, `line` and `donut` show numbers: the storyboard
prompt tells the LLM to use them only for figures that appear in the task.

The chart geometry is what D3 would compute — "nice" 1/2/5 axis ticks
(`web_geometry.nice_ticks`), monotone cubic interpolation without overshoot
(`monotone_path`, d3.curveMonotoneX), longest-path layering with one
barycentre sweep for graphs (`layer_dag`, `order_layers`) — computed in
Python, so a slide stays a static document and renders deterministically
with JavaScript disabled. D3 or Recharts in the page were rejected: both
animate with `requestAnimationFrame` timers that timeline seeking does not
control, and both would need script execution (and Recharts a React build).
Categorical colours (`c0`..`c5`: amber, slate, green, cream, light amber,
faint) are identities, not a value ramp.

Reveal timing follows the narration: each item appears and is focused when
the narration names it (ADR-2245, see "How a scene becomes a web slide").

## Configuration (job config)

| Key | Default | Meaning |
|---|---|---|
| `web_slides` | `true` | `false` renders every scene on the Pillow path (configuration, not reported as a fallback) |
| `web_theme` | `dark` | default theme; a scene's own `theme` wins |
| `web_fps` | `30` | sampling rate of the animation (12-60) |
| `web_tokens_path` | bundled file | alternative design-token file, validated like the bundled one |
| `storyboard` | — | an operator-written storyboard; skips the LLM, same validation, web-slide contract enforced strictly (an invalid scene fails the job before any work) |
| `storyboard_backend` | `claude_cli` | the only storyboard engine since 1.8.0: the host's Claude Code login, `claude -p` with no tools, no MCP, no settings, no saved session, prompt over stdin, run in an empty temp dir; binary from `CORVIN_CLAUDE_BIN` (the console pins the one it resolved), PATH or the host's resolver; a Windows `claude.cmd` goes through CorvinOS's cmd.exe-safe launcher. Any other value is refused (ValueError); a failing CLI fails the job with `ClaudeEngineUnavailable` - there is no fallback. The job's `storyboard_llm` metadata is `claude_cli:<model>` |
| `storyboard_model` | `sonnet` | the model the host routes storyboards to (the console passes its Sonnet tier); standalone: `CORVIN_VIDEO_STORYBOARD_MODEL` |

These are plugin API keys, set by the host in the job config. The CorvinOS
console route passes only `storyboard_backend`/`storyboard_model`: always
`claude_cli`, and only when the CLI exists, L35 admits api.anthropic.com and
L34 admits the task under the `claude_code` engine — otherwise the job is
refused before it starts. Measured on the real prompt (2026-10-08): Sonnet 5.5
~14 s / ~$0.03 and Opus 5.5 ~17-42 s / ~$0.06 with 8 of 8 valid and 7-8
distinct templates — hence Sonnet. The model may write up to 8 scenes. Everything else runs with the defaults (web slides on, dark
theme). A host
that starts passing `storyboard` must run its narration text through the same
pre-spawn gates as the task text (L44 acceptable use, L34 classification),
because that text is sent to the TTS service. `web_tokens_path` is a host-side
setting, never tenant input; it must be a regular JSON file of at most 64 KB.

LLM-written storyboards are untrusted: an invalid web-slide spec is never
passed through. When the model (`claude_cli`) wrote it, the
scenes that failed go back to the same model once, with their exact
validation errors and the template contract; a repaired spec is kept only if
it passes the same validation, and the repair may touch only the scenes that
failed. Whatever still fails renders on the classic slide. The job metadata
records both: `storyboard_template_repairs` (count) and
`storyboard_template_warnings` (what stayed classic, and why). In the first
live run Sonnet produced 1 invalid spec in 8 scenes; that scene became the
plain classic slide, which is what the repair pass exists to prevent.
Bidi overrides, zero-width characters and lone surrogates are stripped or
rejected, and any unexpected error in a web scene falls back to the classic
slide instead of failing the job.

## Grounded storyboards (ADR-2240)

When the host passes `grounding_pack` (built by `src/grounding.py`, gated and audited by
the host — the console does this only for the knowledge base's own tenant), the storyboard
prompt carries the pack as fenced quoted data and allows up to 10 scenes plus
`console_still` and `map`. After generation `src/grounded_storyboard.py` checks every
number (> 10, decimal or with a unit), code identifier, decision id and file path in the
narration and slide text against the pack; failing scenes go back once to the same remote
model with the pack and are kept only if they validate and have fewer unsupported details.
Job metadata `grounding` records `status` (`grounded`, `grounded_with_unverified`,
`refused`, `unavailable`, `not_applicable`), the decisions used with their truth labels,
and counts — never pack or claim text. A local backend never receives a pack.

Rebuild the screenshot catalogue from a Corvin-Website checkout with
`python scripts/build_console_assets.py <website>`; hotspots are measured by hand in that
script.

## Fallback

If Playwright/Chromium is missing or cannot start, the job is refused before the
storyboard is written; only with `CORVINTV_ALLOW_PILLOW=1` does every web scene
render on the Pillow path instead. If a single render fails or times out (120 s),
that scene falls back (a timeline render's timeout grows with the narration).
Each fallback is listed in the output metadata
(`web_render_fallbacks: [{scene, reason}]`), emitted as a `web_render_fallback`
feedback event and shown in the job's progress message. `renderers` lists the
renderer that produced each scene.

Requirement: `pip install playwright && playwright install chromium`
(already listed in `requirements.txt` for screenshot scenes).

## Design tokens

`src/web/design_tokens.json` holds both themes (colours taken from
corvin-labs.com), the three font families and the entrance timing. Values are
validated strictly before use, because they are written into CSS: colours
must be `#rrggbb` or `rgba(r, g, b, a)`, families must be one of the bundled
fonts (Newsreader, Instrument Sans, JetBrains Mono — OFL, licences in
`src/web/fonts/`), the easing must be a `cubic-bezier(...)`.

The older `video-producer-orchestrator/design_system.json` (blue, Inter) and
the colours in CONCEPT-0093 are not used by web slides.

## Figma

Figma is an optional token source, not a render dependency:

```bash
vault get figma_token | python -m src.figma_sync --file-key <FILE_KEY> --token-stdin --dry-run
vault get figma_token | python -m src.figma_sync --file-key <FILE_KEY> --token-stdin
```

It reads the file's local Variables (REST `GET /v1/files/:key/variables/local`),
maps them by name (see the module docstring: theme colours by mode name
light/dark, `heading_family`/`body_family`/`mono_family`, `rise_ms`),
resolves aliases, lists every variable it ignored, prints a diff and writes
the file atomically (keeping its file mode) only if the merged result passes
token validation. The token is read from stdin only, never printed, and HTTP
redirects are refused so the token header is never sent to another host. Exit codes: 0 ok, 2 usage,
3 refused by Figma (token scope or plan — the Variables API is plan-gated),
4 file not found, 5 network/HTTP, 6 result failed validation, 7 nothing
matched.

Not built: exporting Figma frames as illustrations into slides.
Not verified live: no Figma token exists on the development host (the vault
holds none), so the sync has only run against a local server that answers
like the Variables API. A live run needs a token with `file_variables:read`
on a plan that exposes the Variables REST API.

### Canvas vocabulary (1.6.0, ADR-2249 D1)

Closed vocabulary, 40 elements at most, 400 characters of text in total, 12 steps at most. Anything outside it
is an error, and **all** errors of a scene are reported at once (one repair round).

- Shapes (`box`, `round`, `circle`, `diamond`, `cylinder`, `cloud`, `person`): `text?` (40), `tone?`, `emphasis?`,
  placement by `at: {col 0-11, row 0-5, w, h}` on a 12x6 grid or by one of `right_of|left_of|below|above|inside`
  (an element id) with `gap: s|m|l`; `size: {w, h}` in cells.
- `label`: `text` (60), `style: title|body|note`, `font: s|m|l`, same placement. `group`: a frame around `members`.
- Connectors `arrow`/`line`: `from`, `to` (ids), `from_anchor`/`to_anchor` (`n|e|s|w|c`), `route: straight|elbow|curved`,
  `text?` (24). Marks `brace`, `bracket`, `underline`, `circle-highlight`: `target` (or `targets`), `side`, `text?` (30).
  `freehand`: 2-40 `[x, y]` points in grid units.
- Every element: `step` (1-12, default = the previous one), `erase_at` (a later step: fades the element out, and everything attached to it - an arrow, a mark, an element placed inside it - fades with it; an element may not appear at or after the step what it is attached to is erased, and a connector is lifted to the step of its endpoints before that is checked), `tone`
  (`accent|accent_hi|text|muted|success`: palette roles, never a colour value).

The validator proves what the data decides (grid bounds, attached arrows, shapes sharing cells, text that cannot
fit its box at 20 px). The render gate (`canvas.PROBE_JS`, run by `web_renderer` on the settled page next to the
generic probe) measures what only a drawn page shows: text over a foreign shape, text leaving its shape, text over
text, strokes through text or a shape, arrows not touching their endpoints, anything outside the canvas. Each
finding is a layout issue with the type prefix `cv-` and leads to the usual retry ladder (see Overlaps).

**`continue_from`** names an EARLIER canvas scene of the same storyboard. What is on that board when its scene
ends (erased elements and anything pointing at them excluded) is already drawn at the first frame of this scene,
with its own wobble; this scene's elements are drawn on top at their steps and may use the earlier ids (arrows,
marks, relative placement). Board and scene share the limits: 40 elements and 400 characters in total, no shared
grid cells, no duplicate ids. A `continue_from` that names no earlier canvas is refused like any other error.

The storyboard model is offered `canvas` (one entry in the template guide: only for what no other template can
show). `sketch` is a seeded wobble, not handwriting.

## Overlaps

The settled slide is measured in the browser (`web_layout.py`). A colliding
slide is retried, in this order, with what keeps the most content: without its
keyword chips, as the compact variant of the same template (`flow`, `diagram`,
`cycle`, `timeline`, `content`: smaller labels, no sub-lines), as bullets that
keep every item (graphs with at most 5 items), and only then as a quote of the
narration's first sentence. Cues are rebuilt for every replacement; the job
metadata says which one was used (`layout_collisions[].action`).

A `canvas` walks ADR-2249's ladder first, every rung measured after layout: **repair** (the connectors the probe
names are rerouted - straight, elbow, curved over the top or underneath - and the marks it names move to the
other side; each candidate is measured on a fresh page without frames and only a clean one is rendered),
**compact** (connector and mark labels off, no wobble), **content slide** (one bullet per step), then the quote.
Every walked rung is a `canvas_degraded` entry in `report.json` (`reason`: rung and result - `clean`, `collided`,
`not_applicable`, `failed`), and the layout log keeps the measured candidates (`layout_collisions[].ladder`,
`.measured`). Nothing clean leaves the original in the video as `collision_kept`.

## Measuring how much a video stands still

`scripts/measure_engagement.py <tenant>/video_producer/videos <job>...` reports
per scene the **still stretches** — the per-pixel median over ±1 s (removes
ambient dots, orbits, pulse rings: motion without information) compared with
the state 1 s earlier — as `dead_share` (time in stretches of 5 s or more) and
the longest one, plus the longest gap between scheduled cues from the job
metadata (`cues`). `--whisper` adds cue alignment against OpenAI whisper-1
word times (an independent clock). ffmpeg `freezedetect` is reported for
comparison only: it compares consecutive frames, so a 0.9 s fade-in counts as
frozen.

## Tests

```bash
pytest tests/test_web_templates.py tests/test_web_charts.py tests/test_web_renderer.py tests/test_figma_sync.py tests/test_web_slides_e2e.py tests/test_web_timeline.py
```

`test_web_slides_e2e.py` drives `start_video_production` (the function the
console's job runner calls) with real Chromium and ffmpeg and checks the MP4
with ffprobe; only the TTS cloud and, in one case, the storyboard LLM are
replaced; the `claude_cli` backend is driven through a stand-in executable
at the real process boundary (argv, stdin, cwd recorded). `test_web_charts.py`
checks the geometry, every refusal path, and — in real Chromium — that the
ambient period is pixel-seamless and actually moves. `test_figma_sync.py` runs the CLI as a subprocess against a local
server that answers like the Figma API; a live call needs a real token.
`test_web_timeline.py` covers the sentence splitter, pause snapping on real
generated audio, beats validation, the fallback mapping, a 45 s scene whose
last cue (38 s, past the old 900-frame cap, after a skipped quiet stretch)
must appear in the encoded clip, and the focus dimming in real Chromium.


## Gap chips and compare points (still_time)

`web_timeline.CHIP_TEMPLATES` lists where keyword chips may appear. On `SPARSE_TEMPLATES` (`hero`, `quote`, `stat`) they
always may; on `GAP_CHIP_TEMPLATES` a chip is kept only when no other reveal, focus move or chip happens within
`CHIP_MIN_GAP_S` (3 s) before it. `compare` reveals the left card, its points, the right card, then its points
(`scene_items` / `reveal_steps` in `web_templates.py`).
