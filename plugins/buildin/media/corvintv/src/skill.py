"""TaskOrchestrator Skill — LLM Storyboarding + real audio/video assembly."""

import asyncio
import contextvars
import copy
import json
import logging
import math
import os
import re
import shutil
import subprocess
import tempfile
import time
from datetime import datetime
from pathlib import Path
from dataclasses import dataclass
from typing import Optional, Dict, Any, List, Tuple
import uuid

# No .env loading here: this module runs inside the host's shared console
# process, and a dotenv load would put every token in the host's .env into
# the environment of every tenant's request and every subprocess. Credentials
# reach this plugin only through the host's own service environment.

try:
    from .models import VideoJob, Storyboard, Scene, VideoOutput
    from .storage import get_storage, TERMINAL_STATUSES
    from .narration_validator import validate_storyboard_dict, validate_storyboard, CHAR_BUDGETS
    from .web_templates import TEMPLATES, THEMES, WebSceneError, load_tokens, validate_scene_data
    from .web_renderer import FPS_DEFAULT, MAX_SCENE_SECONDS, WebRenderError, WebSlideRenderer
    from .style_pack import Style, validate_style
    from .style_store import write_style_snapshot
    from .web_layout import format_issues
    from .web_templates import MAP_LAYERS, console_assets, scene_item_groups, scene_item_subs, scene_items, user_assets
    from . import asset_store
    from .web_timeline import AudioPauses, build_timeline, detect_pauses, split_sentences
    from .grounding import render_pack, validate_pack
    from . import grounded_storyboard as gsb
    from . import deadline as dl
    from . import audio_codec
    from . import media_probe
    from . import report as rp
    from . import signals as sg
    from . import canvas
    from . import penpot_import
    from . import corvinos_native as native
    from . import environment as host_env
    from . import video_templates as vt
except ImportError:  # standalone script use (no package context)
    from models import VideoJob, Storyboard, Scene, VideoOutput
    from storage import get_storage, TERMINAL_STATUSES
    from narration_validator import validate_storyboard_dict, validate_storyboard, CHAR_BUDGETS
    from web_templates import TEMPLATES, THEMES, WebSceneError, load_tokens, validate_scene_data
    from web_renderer import FPS_DEFAULT, MAX_SCENE_SECONDS, WebRenderError, WebSlideRenderer
    from style_pack import Style, validate_style
    from style_store import write_style_snapshot
    from web_layout import format_issues
    from web_templates import MAP_LAYERS, console_assets, scene_item_groups, scene_item_subs, scene_items, user_assets
    import asset_store
    from web_timeline import AudioPauses, build_timeline, detect_pauses, split_sentences
    from grounding import render_pack, validate_pack
    import grounded_storyboard as gsb
    import deadline as dl
    import audio_codec
    import media_probe
    import report as rp
    import signals as sg
    import canvas
    import penpot_import
    import corvinos_native as native
    import environment as host_env
    import video_templates as vt

logger = logging.getLogger(__name__)

def emit_job_progress(
    job_id: str,
    status: str,
    percent: int,
    message: str = None,
    error: str = None
):
    """Log a progress step (the persisted VideoJob is the source of truth the UI polls)."""
    logger.info("[%s] %s %s%% — %s", job_id, status, percent, message or "")


def _update_job_progress(
    storage,
    job: VideoJob,
    status: str,
    percent: int,
    message: str = None,
    current_scene: int = None,
    total_scenes: int = None,
):
    """Persist progress onto the VideoJob so the console panel can poll real state."""
    job.status = status
    job.percent = percent
    job.current_step = message
    if current_scene is not None:
        job.current_scene = current_scene
    if total_scenes is not None:
        job.total_scenes = total_scenes
    storage.save_job(job)
    emit_job_progress(job.id, status, percent, message)


# Every LLM step of a job is one call of the host's native Claude Code engine (corvinos_native). There is
# no second backend and no fallback (1.8.0): a host without a usable, signed-in CLI fails the job with
# ClaudeEngineUnavailable. The host passes the model it routes this work to (``storyboard_model``, the
# console's model_selector tier); standalone use takes CORVIN_VIDEO_STORYBOARD_MODEL, else "sonnet".
STORYBOARD_BACKEND = "claude_cli"
DEFAULT_STORYBOARD_MODEL = "sonnet"
_CLAUDE_CLI_TIMEOUT_S = 300
_CLAUDE_CLI_MAX_TIMEOUT_S = 1200
_DEFAULT_MAX_TOKENS = 6000
_CLAUDE_MODEL_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._\-\[\]]{0,79}")
_STORYBOARD_SYSTEM = ("You write didactic explainer-video storyboards. Follow the user's "
                      "format exactly and reply with one JSON object only.")

ClaudeEngineUnavailable = native.ClaudeEngineUnavailable


def claude_cli_path() -> Optional[str]:
    """The Claude Code CLI the host runs (CORVIN_CLAUDE_BIN, PATH, the host's resolver)."""
    return native.claude_cli_path()


def _storyboard_model(model: Optional[str]) -> str:
    return (model or os.environ.get("CORVIN_VIDEO_STORYBOARD_MODEL") or DEFAULT_STORYBOARD_MODEL).strip()


def _as_text(v: Any) -> str:
    if isinstance(v, bytes):
        return v.decode("utf-8", "replace")
    return v if isinstance(v, str) else ""


def _call_claude_cli(prompt: str, model: str, timeout_s: Optional[float] = None) -> str:
    """One tool-less, settings-less ``claude -p`` call (the host's Claude Code login).

    The prompt goes over stdin, never argv; the call runs in an empty temp dir with
    no tools, no MCP servers, no settings files and no saved session, so the model
    only ever sees the storyboard prompt. Every failure is a ClaudeEngineUnavailable
    naming the cause (never the prompt)."""
    exe = claude_cli_path()
    if not exe:
        raise ClaudeEngineUnavailable(
            "CorvinTV writes its storyboard with the native Claude Code engine, but no `claude` CLI was found "
            "(CORVIN_CLAUDE_BIN, PATH). Install Claude Code and sign in (`claude` once in a terminal), then retry.")
    if not isinstance(model, str) or not _CLAUDE_MODEL_RE.fullmatch(model):
        raise ValueError("invalid model id for the claude CLI")
    argv = native.spawnable(
        [exe, "-p", "--model", model, "--output-format", "json", "--tools", "",
         "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence",
         "--disable-slash-commands", "--system-prompt", _STORYBOARD_SYSTEM])
    # The subscription CorvinOS itself runs on: an API key in the environment would make the CLI bill
    # that key instead of the signed-in Claude Code login.
    env = {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")}
    try:
        with tempfile.TemporaryDirectory(prefix="vp-storyboard-") as cwd:
            proc = dl.run_process(argv, input=prompt, text=True, deadline_s=timeout_s or _CLAUDE_CLI_TIMEOUT_S,
                                  cwd=cwd, env=env, what="claude CLI storyboard call")
    except (dl.DeadlineExceeded, dl.JobCancelled):
        raise
    except OSError as e:
        raise ClaudeEngineUnavailable(f"the Claude Code CLI could not be started ({type(e).__name__}: {e})") from None
    out = None
    try:
        out = json.loads(proc.stdout)
    except (TypeError, ValueError):
        pass
    if isinstance(out, dict):
        rp.note_llm_usage(out.get("usage"))
    if proc.returncode != 0 or not isinstance(out, dict) or out.get("is_error") or not isinstance(out.get("result"), str):
        # The job log is not always reachable (Windows service host): the CLI's own words go into the error.
        why = ""
        if isinstance(out, dict):
            why = str(out.get("result") or out.get("terminal_reason") or out.get("subtype") or "")
        if not why:
            why = " ".join(_as_text(proc.stderr).split()) or " ".join(_as_text(proc.stdout).split())
        why = _scrub_secrets(why) if why else ""
        raise ClaudeEngineUnavailable(
            f"the Claude Code CLI failed (claude CLI exited {proc.returncode}){': ' + why if why else ''}. "
            "Check that Claude Code is signed in (`claude` in a terminal) and online.")
    return out["result"]


def _call_storyboard_llm(prompt: str, backend: str = STORYBOARD_BACKEND, model: Optional[str] = None,
                         report: Optional[Dict[str, Any]] = None, max_tokens: int = _DEFAULT_MAX_TOKENS) -> str:
    """
    Turn the prompt into a storyboard JSON string with the native Claude Code engine.

    ``backend`` must be "claude_cli", the only engine since 1.8.0; a job config naming any
    other backend (an older host) is refused with a ValueError, never rerouted. ``model`` is
    the host's routing decision; absent, the standalone default.
    Real inference only — no mocked or fabricated storyboard content, and no fallback: a failed
    call raises ClaudeEngineUnavailable. ``report["backend"]`` receives ``claude_cli:<model>``.
    ``max_tokens`` is the size of the expected answer (the cinematic director asks for a long screenplay):
    the CLI has no output cap flag, so it only widens the call's deadline.
    """
    if backend != STORYBOARD_BACKEND:
        raise ValueError(f"unknown storyboard backend {backend!r}: CorvinTV uses only the native "
                         f"Claude Code engine ({STORYBOARD_BACKEND!r})")
    if report is None:
        report = {}
    model = _storyboard_model(model)
    if max_tokens > _DEFAULT_MAX_TOKENS:
        # ~40 output tokens/s is a slow but normal CLI rate; never shorter than the storyboard deadline
        text = _call_claude_cli(prompt, model, timeout_s=min(_CLAUDE_CLI_MAX_TIMEOUT_S,
                                                             _CLAUDE_CLI_TIMEOUT_S + max_tokens / 40))
    else:
        text = _call_claude_cli(prompt, model)
    report["backend"] = f"{STORYBOARD_BACKEND}:{model}"
    return text


_SYSTEM_KEYWORDS = ("system", "architecture", "pipeline", "flow", "layer", "chain", "stack", "kette", "architektur")
_CONCEPT_KEYWORDS = ("concept", "loop", "why", "how", "principle", "algorithm", "konzept", "warum", "prinzip")


def detect_didactic_strategy(task: str) -> str:
    """
    Auto-detect "minimal_visual" (concept-first: narration carries the
    content, 150-250 chars/scene) vs "rich_visual" (system/architecture:
    diagrams carry the content, 300-400 chars/scene).

    Heuristic derived from measuring /home/shumway/projects/videos: the
    adscale-LDD series (concept explainers) averaged 1.6 shapes/slide and
    177 chars/slide; the Compliance series (system/architecture) averaged
    16-20 shapes/slide and 335-345 chars/slide. Task keywords are the only
    signal available before a single scene exists.
    """
    task_lower = task.lower()
    if any(kw in task_lower for kw in _SYSTEM_KEYWORDS):
        return "rich_visual"
    if any(kw in task_lower for kw in _CONCEPT_KEYWORDS):
        return "minimal_visual"
    return "rich_visual"  # default: most tasks describe a system/process


_TEMPLATE_GUIDE = """WEB SLIDES (preferred visual for every scene): add "template" and "data".
Templates and their data (plain text only, never HTML; keep texts short):
- "hero":    {"badge"?, "title", "accent"?, "subtitle"?}  (title slide; accent = italic highlight line)
- "content": {"eyebrow"?, "title", "bullets": [1-5 short strings]}
- "stat":    {"eyebrow"?, "value": number, "decimals"?: 0-2, "prefix"?, "suffix"?, "label", "caption"?, "locale"?: "de"|"en"}
             (only for a number stated in the task or narration; never invent figures)
- "diagram": {"eyebrow"?, "title", "nodes": [2-6 {"label", "sub"?}], "highlight"?: index}  (left-to-right flow)
- "chart":   {"eyebrow"?, "title", "bars": [2-8 {"label", "value": number >= 0}], "unit"?, "decimals"?, "highlight"?, "locale"?}
             (only with real numbers from the task; never invent data)
- "compare": {"eyebrow"?, "title", "left": {"title", "points": [1-4]}, "right": {"title", "points": [1-4]}}
- "quote":   {"eyebrow"?, "quote", "attribution"?, "locale"?}
- "code":    {"eyebrow"?, "title", "language"?, "lines": [1-12 strings]}
             Code v2, only when you explain code line by line: add "highlight": true (then up to 24 "lines");
             "groups"?: [{"lines": [first, last], "label"?}] (one narrated sentence = one group, in order, no overlap);
             "diff"?: true (every line then starts with "+", "-" or a space); "annotations"?: [1-4 {"line", "cols"?: [first, last],
             "label", "mark"?: "underline"|"circle"}] (a note beside the line; "mark" needs "cols" and a pen draws it on those
             columns); "output"?: {"lines": [text YOU write, it is never executed]}.
- "flow":    {"eyebrow"?, "title", "nodes": [2-8 {"id": "a-z0-9_", "label", "sub"?}],
              "edges": [1-12 {"from": id, "to": id, "label"?}], "highlight"?: id}
             (a graph with branches/merges, laid out left to right; no cycles; at most 5 columns
              and 4 nodes per column; data pulses run along the edges)
- "cycle":   {"eyebrow"?, "title", "caption"?, "center"?, "steps": [3-6 {"label", "sub"?}], "highlight"?: index}
             (a loop: feedback, learning, iteration)
- "layers":  {"eyebrow"?, "title", "layers": [2-6 {"label", "sub"?, "tag"?}], "highlight"?: index}
             (a stack, first = top: architecture layers, tiers)
- "bento":   {"eyebrow"?, "title"?, "tiles": [2-6 tiles], "featured"?: index}
             (a grid of tiles; tile kinds: {"kind":"number","value","decimals"?,"unit"?,"label"},
              {"kind":"statement","text"}, {"kind":"icon","name": one of check|shield|bolt|chart|lock|users|cloud|chain|magnifier|document|warning|arrow|loop,"label"},
              {"kind":"spark","values": [3-12 numbers],"label"}; "featured" only with 3, 4 or 5 tiles;
              only real numbers from the task)
- "timeline": {"eyebrow"?, "title", "events": [2-6 {"when", "label", "sub"?}], "current"?: index}
             (history, roadmap, phases)
- "line":    {"eyebrow"?, "title", "labels": [3-12 x-axis labels], "series": [1-3 {"name", "values": [numbers, one per label]}],
              "unit"?, "decimals"?, "highlight"?: index, "locale"?}  (a trend; only with real numbers from the task)
- "donut":   {"eyebrow"?, "title", "segments": [2-6 {"label", "value": number >= 0}], "center_value"?, "center_label"?,
              "unit"?, "decimals"?, "highlight"?: index, "locale"?}  (shares of a whole; only real numbers)
- "canvas":  {"eyebrow"?, "title", "sketch"?: true|false, "continue_from"?: id of an EARLIER canvas scene,
              "elements": [1-40 elements]}  (a whiteboard drawn with a pen; ONLY for what no template above can show)
             grid of 12 columns x 6 rows; every element: "type", "id"?: "a-z0-9_", "step": 1-12 (what appears together),
             "tone"?: "accent"|"accent_hi"|"text"|"muted"|"success";
             shapes "box"|"round"|"circle"|"diamond"|"cylinder"|"cloud"|"person": "text"?, and "at": {"col", "row", "w", "h"}
             or one of "right_of"|"left_of"|"below"|"above"|"inside": id; "label": "text", "at";
             "arrow"|"line": "from": id, "to": id, "text"?; "brace"|"bracket"|"underline"|"circle-highlight": "target": id, "text"?;
             "freehand": "points": [2-40 [x, y] in grid units]. Shapes never share grid cells; at most 400 characters of text.
             "continue_from" keeps that canvas on the board and draws this scene's elements on top (they may use its ids).
Limits: title 70-80 chars (cycle 60), bullet 110, node label 28 (flow 24), bar label 24, layer label 32.
Optional per scene: "theme": "dark" (default) or "light".

BEATS (recommended for every web scene): "beats" = one entry per sentence of narration_text,
in order, telling the slide what to show while that sentence is spoken:
- an integer k = this sentence is about item k of the data (bullet, node, bar, segment, step,
  layer, event, flow node in "nodes" order; compare: 0 = left, 1 = right; canvas: the k-th step; bento: the k-th tile; board: the k-th step): it appears now
  and the eye is led to it;
- a string = 1-3 words copied verbatim from that sentence, shown as a keyword chip while it is said.
  Use it for "hero", "quote", "stat" and, on any other template, for a sentence that names no item but
  carries a claim or a term worth seeing (a chip is shown only where the slide is otherwise unchanged
  for a few seconds, so a busy slide ignores it) - never words that are not in the sentence;
- null = nothing new (e.g. an introduction, a transition or a summary sentence).
Name the item in the sentence that introduces it; walk through the items in the order the
narration explains them, so something new appears every few seconds.
Example: narration "Alles beginnt mit einem Fehler. Daraus wird ein Loss-Signal. Das ADR-Gate prüft es." with
nodes ["Fehler", "Loss-Signal", "ADR-Gate"] -> "beats": [0, 1, 2].

CHOOSING A VISUAL — pick the template that SHOWS the idea instead of listing it:
- branching process / architecture with several parts -> "flow"; a straight 2-6 step pipeline -> "diagram"
- feedback loop / iteration -> "cycle"; layered architecture / tiers -> "layers"; history / roadmap -> "timeline"
- several parallel facts or figures side by side (2-6) -> "bento"
- a trend over time -> "line"; parts of a whole -> "donut"; quantities side by side -> "chart"; one key number -> "stat"
- before/after or option A vs. B -> "compare"; a command or config -> "code"; one memorable sentence -> "quote"
- a metaphor, an annotated sketch, a whiteboard that builds up over several scenes -> "canvas" (never for what a
  flow, diagram, cycle or layers slide already shows: their layout is computed, a canvas is placed by you)
- "content" (bullets) only when nothing above fits — at most once per video; "hero" for the title scene. Scene 1 MUST be the "hero" scene: the CorvinOS mark is shown large on it at the start of every video.
- Never invent numbers: "line", "donut", "chart" and "stat" only with figures stated in the task.
- Write template text in the same language as the narration ("locale": "de" for German numbers).
"""


def _still_guide() -> str:
    """The `still` template, offered only when the tenant has uploaded images (ADR-2249 D3). The
    catalogue is what the user typed and clicked - captions and hotspot names - never image content."""
    assets = user_assets()
    if not assets:
        return ""
    listing = "\n".join(f"  {k}: {v}" for k, v in assets.items())
    return (
        '- "still":   {"eyebrow"?, "title", "asset", "caption"?, "callouts"?: [0-4 {"spot", "label", "mark"?, "tone"?}],\n'
        '              "zoom"?: {"spot", "scale": 1-1.6}}  (an image the user uploaded; you cannot see it. "asset" is one\n'
        '              of the ids below; callouts and zoom may only name a listed spot of that asset; "label" max 32\n'
        '              characters; "mark": "circle"|"underline" lets a pen draw on the spot; "tone": "accent"|"accent_hi"|\n'
        '              "success"|"text". Use it when the task is about what one of these images shows.)\n'
        "  Uploaded images (id: caption - spots):\n" + listing + "\n"
    )


def _board_guide() -> str:
    """The `board` template, offered only for designs that are BOARD-READY (a valid stored model within every board
    bound, with reveal steps assigned) - built per job from the tenant's store, so the model can place an attached
    board but never invent one (ADR-2260 decision 6). Labels are what the user typed or the design's own text."""
    store = asset_store.current()
    boards = store.board_catalogue() if store is not None else {}
    if not boards:
        return ""
    rows = []
    for aid, b in boards.items():
        steps = "; ".join(f"{k}: {lb}" if lb else f"{k}: (no label)" for k, lb in enumerate(b["labels"]))
        rows.append(f"  {aid}: {b['caption']} - {b['steps']} steps ({steps})")
    return (
        '- "board":   {"eyebrow"?, "title"?, "asset"}  (an imported design revealed step by step; you cannot see it.\n'
        '              "asset" is one of the ids below and nothing else. Its steps appear in the listed order; name a\n'
        '              step\'s label in the sentence that introduces it, or give "beats" with the step index k.)\n'
        "  Boards (id: caption - steps):\n" + "\n".join(rows) + "\n"
    )


_NEUTRAL_SWAPS = (
    ("the CorvinOS mark is shown large on it at the start of every video", "the brand mark is shown large on it at the start of the video"),
    ('"narration_text": "Welcome to Corvin"', '"narration_text": "Welcome"'),
    ('"visual_description": "Corvin logo on dark background"', '"visual_description": "title card with the brand mark"'),
    ('"data": {"title": "Welcome to Corvin", "accent": "The agentic OS"}', '"data": {"title": "Welcome", "accent": "A short subtitle"}'),
    # a styled video renders every scene in the style's default theme, so the model must not choose one
    ('Optional per scene: "theme": "dark" (default) or "light".\n', ""),
)


def _brand_neutral_prompt(prompt: str) -> str:
    for old, new in _NEUTRAL_SWAPS:
        prompt = prompt.replace(old, new)
    return prompt


def _parse_storyboard_json(raw: str) -> Optional[Dict[str, Any]]:
    """The model's reply as a dict, tolerating a code fence; None when it is not a JSON object."""
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\n?", "", text)
        text = re.sub(r"\n?```$", "", text)
    try:
        data = json.loads(text)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _conform_to_template(raw: str, tpl: "vt.VideoTemplate", base_prompt: str, backend: str,
                         model: Optional[str], report: Dict[str, Any]) -> str:
    """Check the reply against the video template; on a template ERROR ask the model ONCE to fix exactly
    those problems. A reply that is still wrong after that fails the job (the caller's validation or
    the final check below) instead of shipping a video that breaks its template. Warnings never block;
    they are kept in ``report['template_issues']``."""
    data = _parse_storyboard_json(raw)
    if data is None:
        return raw  # the existing parser reports the malformed JSON
    issues = vt.check_storyboard(tpl, data)
    if vt.errors(issues):
        retry = _call_storyboard_llm(base_prompt + "\n\n" + vt.repair_instruction(issues) + "\n\nPrevious reply:\n" + raw,
                                     backend=backend, model=model, report=report)
        again = _parse_storyboard_json(retry)
        if again is not None:
            data, raw = again, retry
            issues = vt.check_storyboard(tpl, data)
        report["template_repaired"] = True
        if vt.errors(issues):
            raise ValueError("The storyboard breaks the '%s' video template: %s"
                             % (tpl.id, "; ".join(i.message for i in vt.errors(issues))))
    report["template_issues"] = [i.to_dict() for i in issues]
    report["video_template"] = tpl.id
    return raw


async def generate_storyboard_with_llm(
    task: str,
    max_duration_minutes: int = 60,
    backend: str = STORYBOARD_BACKEND,
    model: Optional[str] = None,
    didactic_strategy: Optional[str] = None,
    grounding: Optional[Dict[str, Any]] = None,
    brand_neutral: bool = False,  # a user's own style: no CorvinOS wording in the prompt
    video_template: Optional[str] = None,  # CONCEPT-0137/ADR video template id; None = the standard one
) -> Storyboard:
    """
    LLM: Task → Storyboard (JSON)


    Generates a detailed video storyboard from natural language task.
    Enforces constraints: max duration, max scenes, per-scene text budget,
    per-scene timing — all via narration_validator.validate_storyboard_dict(),
    the single validation primitive (ADR-0004). This function no longer
    duplicates those checks inline.
    """
    # A hard ceiling of 100 exists for the API contract, but the *requested* count
    # stays small and duration-independent: max_duration_minutes is a ceiling the
    # storyboard must not exceed, not a target.
    max_scenes = 8
    # PLAN-0942: a host-gated grounding pack (the native engine is the only one, so always usable).
    grounded = grounding is not None
    if grounded:
        max_scenes = gsb.GROUNDED_MAX_SCENES

    tpl = vt.usable(video_template)  # raises TemplateError for an unknown or unavailable template
    if tpl.mode != "slides":  # ADR-2336: a template with another mode is its own job (website tour), never a slide storyboard
        raise vt.TemplateError("the '%s' template is a %s job, not a slide video" % (tpl.id, tpl.mode))
    strategy = didactic_strategy or tpl.didactic_strategy or detect_didactic_strategy(task)
    budget = CHAR_BUDGETS.get(strategy, CHAR_BUDGETS["rich_visual"])
    max_duration_minutes = vt.effective_max_minutes(tpl, max_duration_minutes)  # a template only lowers the ceiling
    dur_txt = ("8000-20000 ms (8-20 seconds)" if tpl.id == vt.DEFAULT_TEMPLATE_ID
               else "%d-%d ms" % (tpl.scene_ms_min, tpl.scene_ms_max))  # the standard prompt stays byte-identical
    if tpl.id != vt.DEFAULT_TEMPLATE_ID:
        max_scenes = min(max_scenes, tpl.scene_max)

    prompt = f"""
You are a didactic video storyboard generator. Given a task, generate a detailed,
pedagogically effective video storyboard as JSON.

Task: {task}
Max Duration: {max_duration_minutes} minutes (~{max_duration_minutes * 60000} ms)
Didactic strategy: {strategy} — target {budget['min']}-{budget['max']} characters of
narration per scene (sweet spot {budget['target']}).

Generate scenes of types: "title", "opening", "problem", "solution", "example",
"summary", "anchor".

DESIGN RULES (measured from real didactic videos, apply them):
- Scene 1 is "title" (short hook, under {budget['min']}ch).
- Scene 2 is "opening" or "problem": set context, state why this matters.
- Middle scenes are "solution"/"example": one idea per scene.
- Last scene is "summary" or "anchor": a memorable one-sentence takeaway.
- Each scene duration: {dur_txt} — long enough to read,
  short enough to hold attention.
- Narration per scene: {budget['min']}-{budget['max']} characters (hard ceiling 500).
- Write narration_text in the SAME language as the Task above.
- visual_description should name a concrete icon or diagram concept (e.g.
  "shield icon" for security, "chain with four links" for a 4-step process),
  not a vague mood description.

{vt.prompt_block(tpl)}{_TEMPLATE_GUIDE}{_still_guide()}{_board_guide()}

CONSTRAINTS (MUST ENFORCE):
- Total duration ≤ {max_duration_minutes * 60000} ms
- Maximum {max_scenes} scenes
- Each scene must have: id, kind, duration_ms, narration_text, visual_description

OUTPUT FORMAT (valid JSON only, no markdown):
{{
  "id": "sb_{uuid.uuid4().hex[:8]}",
  "didactic_strategy": "{strategy}",
  "scenes": [
    {{
      "id": "s1",
      "kind": "title",
      "duration_ms": 8000,
      "narration_text": "Welcome to Corvin",
      "visual_description": "Corvin logo on dark background",
      "template": "hero",
      "data": {{"title": "Welcome to Corvin", "accent": "The agentic OS"}}
    }},
    ...
  ]
}}

RETURN ONLY THE JSON, NO EXPLANATIONS.
"""
    if brand_neutral:
        prompt = _brand_neutral_prompt(prompt)

    report: Dict[str, Any] = {}
    pack_text = ""
    if grounded:
        pack_text = render_pack(grounding)
        grounded_prompt = prompt.replace(
            "\nCONSTRAINTS (MUST ENFORCE):",
            gsb.build_sources_block(pack_text, console_assets(), task) + "\nCONSTRAINTS (MUST ENFORCE):", 1,
        )
        try:
            raw = _call_storyboard_llm(grounded_prompt, backend=backend, model=model, report=report)
        except (ClaudeEngineUnavailable, ValueError, dl.DeadlineExceeded, dl.JobCancelled):
            raise  # no engine, a refused backend or the job's end: nothing a second, ungrounded call could fix
        except Exception as e:  # noqa: BLE001 — a grounded call that failed otherwise: recorded as unavailable
            logger.warning("grounded storyboard unavailable (%s); writing an ungrounded one", type(e).__name__)
            sb = await generate_storyboard_with_llm(task, max_duration_minutes, backend=backend, model=model,
                                                    didactic_strategy=didactic_strategy,
                                                    brand_neutral=brand_neutral, video_template=video_template)
            sb.grounding = {"status": "unavailable", "reason": "remote_storyboard_failed"}
            rp.note_degradation("grounding_lost", reason="remote_storyboard_failed")
            return sb
        base_prompt = grounded_prompt
    else:
        base_prompt = prompt
        raw = _call_storyboard_llm(prompt, backend=backend, model=model, report=report)

    if tpl.id != vt.DEFAULT_TEMPLATE_ID:
        raw = _conform_to_template(raw, tpl, base_prompt, backend, model, report)

    try:
        raw = raw.strip()
        # Tolerate an LLM wrapping the JSON in a ```json fence despite instructions.
        if raw.startswith("```"):
            raw = re.sub(r"^```[a-zA-Z]*\n?", "", raw)
            raw = re.sub(r"\n?```$", "", raw)
        storyboard_json = json.loads(raw)
        storyboard_json.setdefault("didactic_strategy", strategy)

        if not storyboard_json.get("scenes"):
            raise ValueError("No scenes in storyboard")

        # Single validation primitive (ADR-0004): structural errors (scene
        # count, total duration, hard char/duration ceilings) raise here.
        # Didactic warnings (soft text-budget/timing/flow) do not block
        # generation — they are returned to the caller via emit_feedback()
        # in orchestrate_video() so the operator sees them without the
        # pipeline refusing a usable-but-imperfect storyboard.
        validation = validate_storyboard_dict(storyboard_json, max_duration_minutes)
        validation.raise_if_invalid()

        # LLM output is untrusted: an invalid web-slide spec is dropped (the
        # scene then renders on the Pillow path), never passed through. A remote
        # model gets one chance to repair exactly the scenes that failed.
        template_warnings = _repair_web_scenes(storyboard_json["scenes"], report, model)
        for warning in template_warnings:
            logger.warning("storyboard web-slide warning: %s", warning)
        if report.get("repaired"):
            rp.note_degradation("storyboard_repaired", count=report["repaired"], reason="web_specs")
        if template_warnings:
            report["degraded_to_quote"] = _degrade_to_web_slides(storyboard_json["scenes"])
        grounding_info = (
            _ground_storyboard(storyboard_json, grounding, pack_text, report, model, max_duration_minutes)
            if grounded else None
        )

        scenes = [Scene.from_dict(s) for s in storyboard_json["scenes"]]
        return Storyboard(
            id=storyboard_json.get("id", f"sb_{uuid.uuid4().hex[:8]}"),
            task=task,
            scenes=scenes,
            generated_at=datetime.now(),
            didactic_strategy=storyboard_json["didactic_strategy"],
            llm_backend=report.get("backend", backend),
            template_warnings=template_warnings,
            template_repairs=report.get("repaired", 0),
            grounding=grounding_info,
            canvas_authoring=report.get("canvas_authoring"),
        )

    except json.JSONDecodeError as e:
        logger.error(f"Failed to parse LLM storyboard: {e}")
        raise ValueError(f"Invalid JSON from LLM: {e}")


# --------------------------------------------------------------------------
# Real audio/image/video pipeline (ffmpeg + the CorvinOS TTS chain)
# --------------------------------------------------------------------------

_DE_WORDS = frozenset("""
der die das den dem des und ist sind für ein eine einen einem einer nicht mit von zu zum zur wir
sie ich es sich auch auf bei hier sehen unser unsere wird werden hat haben wie was oder aber noch
nur schon im über unter durch kann können dass jeder jede jedes sein seine seinen ihr ihre eigenen
eigene heute dann wenn weil denn diese dieser dieses man mehr kein keine alle""".split())
_EN_WORDS = frozenset("""
the and is are for a an not with of to we you it this that these those on at here see our will be
has have how what or but only already in by can into from each every its their today then when
because there more no all""".split())
_WORD_RE = re.compile(r"[a-zäöüß]+")


def _detect_lang(text: str) -> str:
    """'de' or 'en' by counting function words (umlauts count double). Call it on as much text as
    there is - ``_storyboard_lang`` uses the whole narration: one short sentence like "Jeder Agent
    bekommt seinen eigenen Kontext." used to come out English and was voiced/hyphenated as such."""
    words = _WORD_RE.findall((text or "").lower())
    de = sum(w in _DE_WORDS for w in words) + 2 * sum(ch in "äöüß" for ch in (text or "").lower())
    en = sum(w in _EN_WORDS for w in words)
    return "de" if de > en else "en"


def _storyboard_lang(texts: List[str]) -> str:
    """One language per video, from all its narration (review 2026-10-10: per-scene guessing
    mixed English phonetics, hyphenation and keyword chips into German videos)."""
    return _detect_lang(" ".join(t for t in texts if t))


# --------------------------------------------------------------------------
# Narration: the CorvinOS TTS chain (1.8.0). CorvinTV has no voice of its own: every scene is
# spoken by the chain chat TTS uses (corvin_console.native_tts -> say.py: openai -> edge ->
# piper), so the operator pin CORVIN_TTS_PROVIDER, the tenant profile's provider/voice,
# CORVIN_TTS_LOCAL_ONLY, the per-provider and whole-chain deadlines and offline Piper behave
# exactly as in chat. The host prepares the command; the job runs it under its own budget.
# --------------------------------------------------------------------------

_SECRET_RE = re.compile(r"(sk-[A-Za-z0-9_\-]{6,}|Bearer\s+\S+)")


def _scrub_secrets(text: str) -> str:
    """Remove anything key-shaped from a message before it can reach a job record."""
    return _SECRET_RE.sub("<redacted>", str(text))[:300]


class NoVoiceAvailable(RuntimeError):
    """The CorvinOS TTS chain produced no audio: the job fails instead of shipping a silent video."""


def _audio_kind(path: Path) -> str:
    """mp3 | ogg | wav | flac | "" by magic bytes - the providers write different formats whatever
    the file is called (OpenAI: Ogg-Opus, edge-tts: MP3, Piper: WAV)."""
    try:
        with open(path, "rb") as fh:
            head = fh.read(16)
    except OSError:
        return ""
    if head[:4] == b"OggS":
        return "ogg"
    if head[:3] == b"ID3" or (len(head) >= 2 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0):
        return "mp3"
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    if head[:4] == b"fLaC":
        return "flac"
    return ""


def _to_mp3(src: Path, dst: Path) -> None:
    """Normalise a scene's narration to MP3 (the scene artifact format since 1.0)."""
    dl.run_process(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", "24000",
                    "-c:a", "libmp3lame", "-q:a", "3", str(dst)],
                   deadline_s=_FFMPEG_TIMEOUT_S, check=True, what="ffmpeg narration to mp3")


# A job may ask the chain's OpenAI tier for another voice or model (website tours: a male voice, tts-1-hd) WITHOUT touching the
# operator's voice profile: ``say.py`` takes the voice as its fourth positional argument and the model from CORVIN_TTS_OPENAI_MODEL.
# The override lives in a ContextVar so concurrent jobs of one process never see each other's choice, and it reaches the
# ``asyncio.to_thread`` workers that speak (threads started that way copy the context). edge-tts and Piper ignore it.
_TTS_OVERRIDE: "contextvars.ContextVar[tuple]" = contextvars.ContextVar("vp_tts_override", default=("", ""))


def set_tts_override(voice: str, model: str):
    return _TTS_OVERRIDE.set((voice or "", model or ""))


def reset_tts_override(token) -> None:
    _TTS_OVERRIDE.reset(token)


def _apply_tts_override(argv: List[str], env: Dict[str, str]) -> Tuple[List[str], Dict[str, str]]:
    """``say.py <out> <text> <lang> <voice> [<provider>]``: replace the voice slot (found from the ``say.py`` element) and set the model."""
    voice, model = _TTS_OVERRIDE.get()
    if not voice and not model:
        return argv, env
    argv, env = list(argv), dict(env)
    if voice:
        for i, a in enumerate(argv):
            if str(a).endswith("say.py") and len(argv) > i + 4:
                argv[i + 4] = voice
                break
    if model:
        env["CORVIN_TTS_OPENAI_MODEL"] = model
    return argv, env


# Four runs with growing pauses (1.5 s, 6 s, 13.5 s): when no offline voice of the language is on disk, the first run of
# say.py starts fetching it in the background, and the later runs find it - so an unreachable edge-tts no longer ends the job.
_TTS_CHAIN_ATTEMPTS = 4
_TTS_CHAIN_RETRY_PAUSE_S = 1.5


def _tts_native(text: str, out_path: Path, lang: str) -> str:
    """Synthesize ``text`` into ``out_path`` (MP3) through the CorvinOS TTS chain. Returns the
    provider that spoke ("openai" | "edge" | "piper"). Raises NoVoiceAvailable when the chain
    cannot run or no provider produced audio, with say.py's content-free reasons."""
    safe = (text or "").strip() or "..."
    # the same target suffix chat TTS hands say.py; the provider decides the real format (sniffed below)
    raw = out_path.with_name(out_path.stem + ".tts.opus")
    try:
        plan = native.plan_tts(safe, raw, lang)
        plan.argv, plan.env = _apply_tts_override(plan.argv, plan.env)
    except Exception as e:  # noqa: BLE001 - NativeTTSMissing / a broken host: name it, no fallback voice
        raise NoVoiceAvailable(f"The CorvinOS TTS chain is not available: {_scrub_secrets(e)}") from None
    try:
        for attempt in range(1, _TTS_CHAIN_ATTEMPTS + 1):
            try:
                proc = dl.run_process(plan.argv, env=plan.env, deadline_s=plan.timeout_s, what="corvinos tts")
            except OSError as e:
                raise NoVoiceAvailable(f"The CorvinOS TTS chain could not start ({type(e).__name__})") from None
            err = proc.stderr.decode("utf-8", "replace") if isinstance(proc.stderr, bytes) else str(proc.stderr or "")
            out = proc.stdout.decode("utf-8", "replace") if isinstance(proc.stdout, bytes) else str(proc.stdout or "")
            reasons = plan.api.reasons_from_stderr(err)
            spoke = proc.returncode == 0 and out.strip() and raw.exists() and raw.stat().st_size > 0
            if spoke or attempt == _TTS_CHAIN_ATTEMPTS:
                break
            # The whole chain came up empty once - on a flaky link edge-tts fails its connect now and then
            # (measured here: 2 of 6 calls ClientConnectorError). Chat can shrug that off; a video cannot.
            # The SAME chain runs again, same order and pins - never another engine.
            logger.warning("tts chain: no audio on attempt %d (%s), running the chain again", attempt,
                           "; ".join(_scrub_secrets(r) for r in reasons)[:300])
            b = dl.current_budget()
            if b is not None:
                b.check("narration")
            time.sleep(_TTS_CHAIN_RETRY_PAUSE_S * attempt * attempt)
        if not spoke:
            detail = "; ".join(_scrub_secrets(r) for r in reasons) or f"say.py exit {proc.returncode}, no audio"
            raise NoVoiceAvailable(
                "No narration voice is available: the CorvinOS TTS chain (openai -> edge -> piper, the same as "
                f"chat) produced no audio ({detail}). Configure an OpenAI TTS key, check the network for edge-tts, "
                "or install a Piper voice for offline narration.")
        provider = plan.api.provider_from_stderr(err) or "unknown"
        if _audio_kind(raw) == "mp3":
            os.replace(raw, out_path)
        else:
            _to_mp3(raw, out_path)
        for r in reasons:
            logger.info("tts chain: %s", _scrub_secrets(r))
        return provider
    finally:
        try:
            raw.unlink()
        except OSError:
            pass
        try:
            raw.with_suffix(".wav").unlink()  # a Piper attempt's scratch WAV
        except OSError:
            pass


def _tts_tier_mock(text: str, out_path: Path, lang: str) -> bool:
    """Test seam only (never in ``_TTS_CHAIN``): a silent placeholder WAV, duration estimated
    from text length (~150 words/minute), so an offline test drives the real pipeline."""
    import wave
    import struct

    word_count = max(1, len((text or "").split()))
    duration_s = max(1.0, word_count / 150.0 * 60.0)
    sample_rate = 16000
    n_frames = int(duration_s * sample_rate)

    with wave.open(str(out_path), "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(struct.pack(f"<{n_frames}h", *([0] * n_frames)))
    logger.warning("tts chain: test seam wrote %.1fs silent mock", duration_s)
    return True


# Every external step of a job is bounded: a hung ffmpeg or TTS call used to hold one of the
# three job workers for good (review 2026-10-10). A job-wide deadline + cancel is PLAN-0946 R1b.
_FFPROBE_TIMEOUT_S = 60
_FFMPEG_TIMEOUT_S = 1800

# The production chain is ONE entry: the CorvinOS chain, which runs its own provider order. Tests
# swap it (monkeypatch ``_TTS_CHAIN``) for the silent mock; a tier returns the provider name or a
# bool (True = spoke under its own name), and declines with False.
_TTS_CHAIN = (
    ("native", _tts_native),
)


def _expected_tts_provider() -> str:
    """The tier a healthy native chain speaks with (the operator/profile pin, else openai)."""
    try:
        return native.tts_api().expected_provider()
    except Exception:  # noqa: BLE001
        return "openai"


def _synthesize_narration_chain(text: str, out_path: Path, lang: str) -> str:
    """Narrate one scene; returns the provider that actually produced ``out_path``."""
    for provider_name, tier_fn in _TTS_CHAIN:
        spoke = tier_fn(text, out_path, lang)
        if spoke:
            name = spoke if isinstance(spoke, str) else provider_name
            logger.info("tts chain: success with %s", name)
            return name
        b = dl.current_budget()
        if b is not None:
            b.check("narration")  # a declined tier on a cancelled/exhausted job must not fall to the next
    raise NoVoiceAvailable("No narration voice is available: the CorvinOS TTS chain produced no audio.")


def _ffprobe_duration(path: Path) -> float:
    # ffprobe when the host has it; the console's bundled imageio-ffmpeg ships ffmpeg only (media_probe)
    return media_probe.duration_s(path, deadline_s=_FFPROBE_TIMEOUT_S, what="ffprobe")


def _wrap_text(text: str, width: int = 46) -> List[str]:
    words = (text or "").split()
    lines: List[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if len(candidate) > width and current:
            lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines[:8]  # cap to keep the slide readable


_FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
_FONT_BOLD_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
_WIN_FONTS = Path(os.environ.get("WINDIR") or "C:/Windows") / "Fonts"
# DejaVu is a Linux path: on Windows/macOS every classic slide died "OSError: cannot open resource" (2026-10-19)
_FONT_CANDIDATES = {
    False: (_FONT_PATH, "/usr/share/fonts/dejavu/DejaVuSans.ttf", str(_WIN_FONTS / "segoeui.ttf"),
            str(_WIN_FONTS / "arial.ttf"), "/System/Library/Fonts/Supplemental/Arial.ttf", "/Library/Fonts/Arial.ttf"),
    True: (_FONT_BOLD_PATH, "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf", str(_WIN_FONTS / "segoeuib.ttf"),
           str(_WIN_FONTS / "arialbd.ttf"), "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
           "/Library/Fonts/Arial Bold.ttf"),
}


def _slide_font(size: int, bold: bool = False):
    """The classic slide's font on this host: DejaVu where it exists, else the platform's sans, else Pillow's
    built-in scalable default - never an exception for a missing file."""
    from PIL import ImageFont

    for path in _FONT_CANDIDATES[bold]:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    try:
        return ImageFont.load_default(size=size)  # Pillow >= 10.1
    except TypeError:
        return ImageFont.load_default()


# Color-to-meaning system (ADR-0004, measured from /home/shumway/projects/videos
# Compliance series): orange/trust=solution, red=risk/problem, steel=neutral.
_COLOR_NAVY = (29, 42, 68)
_COLOR_NAVY_DARK = (18, 32, 43)
_COLOR_ICE = (232, 238, 247)
_COLOR_STEEL = (91, 107, 130)
_COLOR_RISK = (214, 69, 80)
_COLOR_TRUST = (0, 168, 150)
_COLOR_WARN = (224, 160, 50)

_KIND_ACCENT = {
    "problem": _COLOR_RISK,
    "solution": _COLOR_TRUST,
    "summary": _COLOR_TRUST,
    "anchor": _COLOR_TRUST,
    "opening": _COLOR_WARN,
    "example": _COLOR_STEEL,
}

# Vector icon keywords → drawing function name. DejaVuSans has NO emoji
# glyphs (verified: U+1F512 lock, U+26D3 chains, U+1F6E1 shield, U+1F50D
# magnifier, U+1F4CB clipboard are all MISSING — they would render as empty
# tofu boxes). Icons are therefore drawn as PIL vector primitives, not text
# glyphs, so they render identically regardless of font coverage.
_ICON_KEYWORDS = {
    "shield": "shield", "security": "shield", "identity": "shield",
    "chain": "chain", "link": "chain", "kette": "chain",
    "audit": "magnifier", "search": "magnifier", "review": "magnifier",
    "policy": "document", "document": "document", "rule": "document",
    "warning": "warning", "risk": "warning", "danger": "warning",
    "check": "check", "success": "check", "solved": "check", "trust": "check",
    "arrow": "arrow", "process": "arrow", "flow": "arrow",
    "loop": "loop", "cycle": "loop",
}


def _detect_icon(visual_description: str) -> Optional[str]:
    """Parse visual_description for a known icon keyword (English or German)."""
    desc_lower = (visual_description or "").lower()
    for keyword, icon_name in _ICON_KEYWORDS.items():
        if keyword in desc_lower:
            return icon_name
    return None


def _draw_vertical_gradient(img: "Image.Image", top_color: tuple, bottom_color: tuple) -> None:
    """Paint a vertical gradient in place (flat fills read as a slide
    template placeholder, not a produced video — the /home/shumway/projects/videos
    reference series never uses flat single-color backgrounds)."""
    from PIL import ImageDraw

    w, h = img.size
    draw = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        row = tuple(int(top_color[c] + (bottom_color[c] - top_color[c]) * t) for c in range(3))
        draw.line([(0, y), (w, y)], fill=row)


def _draw_progress_dots(draw: "ImageDraw.ImageDraw", w: int, h: int, scene_index: int, total_scenes: int, accent_color: tuple) -> None:
    """Small dot row near the bottom edge showing position in the storyboard
    (filled = current/passed, hollow = upcoming) — the one orientation cue a
    viewer otherwise only gets from counting narration beats."""
    if total_scenes <= 1:
        return
    dot_r = 5
    gap = 22
    total_width = (total_scenes - 1) * gap
    start_x = (w - total_width) // 2
    y = h - 28
    for i in range(total_scenes):
        cx = start_x + i * gap
        if i < scene_index:
            draw.ellipse([cx - dot_r, y - dot_r, cx + dot_r, y + dot_r], fill=accent_color)
        else:
            draw.ellipse([cx - dot_r, y - dot_r, cx + dot_r, y + dot_r], outline=accent_color, width=2)


_ICON_SUPERSAMPLE = 4  # shared by _draw_icon and _draw_icon_primitives' stroke widths


def _draw_icon(draw_unused: "ImageDraw.ImageDraw", icon_name: str, cx: int, cy: int, size: int, color: tuple) -> None:
    """Draw a vector icon centered at (cx, cy), roughly `size` px across,
    anti-aliased via 4x supersampling (PIL's draw primitives have no AA —
    at native resolution icon edges/curves came out visibly jagged) then
    alpha-composited onto the caller's image. `draw_unused` kept so the
    call site in _render_slide_image doesn't need to change."""
    from PIL import Image, ImageDraw

    img = draw_unused._image  # the Image.Image backing the caller's ImageDraw
    ss = _ICON_SUPERSAMPLE
    r = (size * ss) // 2
    layer = Image.new("RGBA", (size * ss, size * ss), (0, 0, 0, 0))
    ldraw = ImageDraw.Draw(layer)
    ccx = ccy = (size * ss) // 2
    rgba = color + (255,) if len(color) == 3 else color
    _draw_icon_primitives(ldraw, icon_name, ccx, ccy, r, rgba)
    layer = layer.resize((size, size), Image.LANCZOS)
    img.paste(layer, (cx - size // 2, cy - size // 2), layer)


def _draw_icon_primitives(draw: "ImageDraw.ImageDraw", icon_name: str, cx: int, cy: int, r: int, color: tuple) -> None:
    """The actual icon geometry, parameterized by radius `r` (half of the
    target bounding box). Stroke widths are scaled by _ICON_SUPERSAMPLE since
    this always runs at supersampled resolution (called only from _draw_icon)."""
    size = r * 2
    ss = _ICON_SUPERSAMPLE
    if icon_name == "shield":
        pts = [
            (cx, cy - r), (cx + r, cy - r // 2), (cx + r, cy + r // 4),
            (cx, cy + r), (cx - r, cy + r // 4), (cx - r, cy - r // 2),
        ]
        draw.polygon(pts, outline=color, width=6 * ss)
    elif icon_name == "chain":
        link_r = size // 5
        for i, dx in enumerate((-2, -1, 0, 1)):
            lx = cx + dx * link_r * 2
            draw.ellipse([lx - link_r, cy - link_r, lx + link_r, cy + link_r], outline=color, width=6 * ss)
    elif icon_name == "magnifier":
        glass_r = int(r * 0.7)
        draw.ellipse([cx - glass_r, cy - glass_r - r // 4, cx + glass_r, cy + glass_r - r // 4], outline=color, width=6 * ss)
        draw.line([cx + glass_r // 2, cy + glass_r - r // 4, cx + r, cy + r], fill=color, width=8 * ss)
    elif icon_name == "document":
        draw.rectangle([cx - r // 2, cy - r, cx + r // 2, cy + r], outline=color, width=5 * ss)
        for i in range(3):
            ly = cy - r // 2 + i * (r // 2)
            draw.line([cx - r // 3, ly, cx + r // 3, ly], fill=color, width=4 * ss)
    elif icon_name == "warning":
        draw.polygon([(cx, cy - r), (cx + r, cy + r), (cx - r, cy + r)], outline=color, width=6 * ss)
        draw.line([cx, cy - r // 3, cx, cy + r // 4], fill=color, width=6 * ss)
        draw.ellipse([cx - 3 * ss, cy + r // 2, cx + 3 * ss, cy + r // 2 + 6 * ss], fill=color)
    elif icon_name == "check":
        draw.line([cx - r, cy, cx - r // 4, cy + r // 2], fill=color, width=10 * ss)
        draw.line([cx - r // 4, cy + r // 2, cx + r, cy - r // 2], fill=color, width=10 * ss)
    elif icon_name == "arrow":
        draw.line([cx - r, cy, cx + r // 2, cy], fill=color, width=8 * ss)
        draw.polygon([(cx + r, cy), (cx + r // 3, cy - r // 2), (cx + r // 3, cy + r // 2)], fill=color)
    elif icon_name == "loop":
        draw.arc([cx - r, cy - r, cx + r, cy + r], start=30, end=300, fill=color, width=8 * ss)
        draw.polygon([(cx + r, cy - r // 3), (cx + int(r * 1.3), cy - r // 2), (cx + int(r * 0.9), cy - int(r * 0.9))], fill=color)
    else:
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=color, width=6 * ss)


def _render_slide_image(
    scene: Scene,
    out_path: Path,
    w: int = 1280,
    h: int = 720,
    strategy: Optional[str] = None,
    scene_index: Optional[int] = None,
    total_scenes: Optional[int] = None,
    style: Optional["Style"] = None,
) -> None:
    """
    Render a real 1280x720 PNG slide via Pillow (this ffmpeg static build ships
    without the drawtext filter — confirmed via `ffmpeg -filters`).

    ``strategy`` ("minimal_visual" | "rich_visual", ADR-0004) selects the
    layout: rich_visual draws a vector icon derived from visual_description
    plus a kind-colored accent bar; minimal_visual stays text-first (the
    narration carries the content, per the video-production analysis of
    /home/shumway/projects/videos — the adscale-LDD series averaged 1.6
    shapes/slide vs. the Compliance series' 16-20).

    ``scene_index``/``total_scenes`` (both 1-based, optional) draw a
    progress-dot row — omitted entirely when the caller doesn't have them
    (e.g. a standalone test rendering a single scene), so this stays
    backward compatible.

    ``style`` (a user's own look) replaces the Corvin navy/teal with the style's default-theme
    palette and draws its wordmark/logo; ``None`` keeps the original output byte for byte.
    """
    import io

    from PIL import Image, ImageDraw, ImageFont

    kind_label = {
        "title": "TITLE",
        "opening": "OPENING",
        "problem": "PROBLEM",
        "solution": "SOLUTION",
        "example": "EXAMPLE",
        "summary": "SUMMARY",
        "anchor": "ANCHOR",
        "narration": "NARRATION",
        "animation": "ANIMATION (placeholder)",
    }.get(scene.kind, scene.kind.upper())

    # The spoken text is never drawn on a slide — that would be a burned-in subtitle.
    # Only the placeholder kinds show their visual_description (a description, not narration).
    body_source = scene.visual_description if scene.kind == "animation" else ""
    body_lines = _wrap_text(body_source) if body_source else []

    bg_top = _COLOR_NAVY_DARK if scene.kind == "title" else tuple(c + 6 for c in _COLOR_NAVY)
    bg_bottom = (8, 14, 22) if scene.kind == "title" else _COLOR_NAVY_DARK
    accent_color = _KIND_ACCENT.get(scene.kind, (138, 180, 255))
    text_color = _COLOR_ICE
    if style is not None:
        pal = style.tokens[style.default_theme]
        rgb = lambda h: tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))  # noqa: E731 - validated #rrggbb
        bg_top, bg_bottom = rgb(pal["bg"]), rgb(pal["bg_card"])
        accent_color, text_color = rgb(pal["accent"]), rgb(pal["text"])

    img = Image.new("RGB", (w, h))
    _draw_vertical_gradient(img, bg_top, bg_bottom)
    draw = ImageDraw.Draw(img)

    title_font = _slide_font(40, bold=True)
    body_font = _slide_font(30)

    def centered_x(text: str, font: "ImageFont.FreeTypeFont") -> int:
        bbox = draw.textbbox((0, 0), text, font=font)
        return (w - (bbox[2] - bbox[0])) // 2

    def draw_label_with_divider(y: int) -> None:
        # Kind label plus a short accent-colored rule beneath it — the one
        # hierarchy cue the flat-text layout was missing entirely (label and
        # body previously read as the same visual weight once narration ran
        # past one line).
        draw.text((centered_x(kind_label, title_font), y), kind_label, font=title_font, fill=accent_color)
        bbox = draw.textbbox((0, y), kind_label, font=title_font)
        divider_y = bbox[3] + 10
        divider_half_w = min(90, (bbox[2] - bbox[0]) // 2)
        draw.line([(w // 2 - divider_half_w, divider_y), (w // 2 + divider_half_w, divider_y)], fill=accent_color, width=3)

    icon_name = _detect_icon(scene.visual_description or "")

    if strategy == "rich_visual" and icon_name:
        # Icon-rich layout: icon top, label below icon, narration at bottom.
        _draw_icon(draw, icon_name, w // 2, 180, 140, accent_color)
        draw_label_with_divider(280)
        line_height = 42
        total_height = line_height * len(body_lines)
        y = h - 80 - total_height
        for line in body_lines:
            draw.text((centered_x(line, body_font), y), line, font=body_font, fill=text_color)
            y += line_height
    else:
        # Minimal/default layout: the kind label, large and centred, plus any placeholder text.
        draw_label_with_divider(90 if body_lines else (h - 100) // 2 - 20)
        line_height = 42
        total_height = line_height * len(body_lines)
        y = (h - total_height) // 2 + 20
        for line in body_lines:
            draw.text((centered_x(line, body_font), y), line, font=body_font, fill=text_color)
            y += line_height

    if scene_index is not None and total_scenes is not None:
        _draw_progress_dots(draw, w, h, scene_index, total_scenes, accent_color)

    if style is not None:
        x = 40
        if style.mark_png:
            logo = Image.open(io.BytesIO(style.mark_png)).convert("RGBA")
            logo.thumbnail((56, 56), Image.LANCZOS)
            img.paste(logo, (x, 28), logo)
            x += logo.width + 14
        if style.wordmark:
            draw.text((x, 34), style.wordmark, font=_slide_font(28, bold=True),
                      fill=rgb(pal["text_muted"]))

    img.save(out_path)


def _ground_storyboard(storyboard_json: Dict[str, Any], pack: Dict[str, Any], pack_text: str,
                       report: Dict[str, Any], model: Optional[str], max_duration_minutes: int) -> Dict[str, Any]:
    """Claims check + one repair round (PLAN-0942 D9). Returns the job-safe grounding
    record: entity ids/titles/truth labels and counts — never pack or claim text."""
    scenes = storyboard_json["scenes"]
    failures = gsb.check_claims(scenes, pack_text)
    repaired = 0
    used = str(report.get("backend", ""))
    if failures and used.startswith(f"{STORYBOARD_BACKEND}:"):
        backend, _, used_model = used.partition(":")

        def _scene_ok(scene: Dict[str, Any]) -> bool:
            return not _apply_web_scene_contract([copy.deepcopy(scene)], strict=False,
                                                 canvases=_canvas_context(scenes, before=scene.get("id")))

        for attempt in range(2):   # a second, stricter round when the first left (or swapped) an unsupported detail
            repaired += gsb.repair_grounded_scenes(
                storyboard_json, failures, pack_text, console_assets(),
                call_llm=lambda p: _call_storyboard_llm(p, backend=backend, model=used_model or model,
                                                        report={}),
                validate_storyboard=lambda sb: validate_storyboard_dict(sb, max_duration_minutes).valid,
                validate_scene=_scene_ok,
                strict=bool(attempt),
            )
            if repaired:
                # the repaired scenes' web specs are normalised exactly like the first pass
                _apply_web_scene_contract(storyboard_json["scenes"], strict=False)
            failures = gsb.check_claims(storyboard_json["scenes"], pack_text)
            if not failures:
                break
    unverified = gsb.summarise(failures, [str(s.get("id")) for s in storyboard_json["scenes"]])
    _drop_constant_map(storyboard_json["scenes"])
    if repaired:
        rp.note_degradation("storyboard_repaired", count=repaired, reason="claims")
    return {
        "status": "grounded" if not failures else "grounded_with_unverified",
        "entities": [{"id": s["id"], "title": s["title"], "truth": s["truth"]} for s in pack["sections"]],
        "claim_repairs": repaired,
        "unverified": unverified,
    }


def _drop_constant_map(scenes: List[Dict[str, Any]]) -> None:
    """The "you are here" strip only teaches when the focus moves (PLAN-0942 D11)."""
    foci = {(s.get("map") or {}).get("focus") for s in scenes if isinstance(s, dict) and s.get("map")}
    if len(foci) <= 1:
        for s in scenes:
            if isinstance(s, dict):
                s.pop("map", None)


def _degrade_to_web_slides(scenes: List[Dict[str, Any]]) -> int:
    """LLM scenes that still have no valid web spec get a quote slide built from
    their own narration, so no scene falls back to the plain placeholder slide
    (which looks nothing like the rest of the video). Returns how many."""
    n = 0
    lang = _storyboard_lang([str(s.get("narration_text") or "") for s in scenes if isinstance(s, dict)])
    for index, scene in enumerate(scenes, start=1):
        if not isinstance(scene, dict) or scene.get("template") is not None:
            continue
        text = " ".join(str(scene.get("narration_text") or "").split())
        if not text:
            continue
        trial = _quote_trial(text, lang)
        if not _apply_web_scene_contract([trial], strict=False):
            scene["template"], scene["data"] = trial["template"], trial["data"]
            scene.pop("beats", None)
            n += 1
            rp.note_degradation("template_to_quote", scene=index)
    return n


def _first_sentence(text: str) -> str:
    spans = split_sentences(text)
    first = text[spans[0][0]:spans[0][1]].strip() if spans else text
    return first if len(first) <= 200 else first[:197].rstrip() + "..."


def _board_still_trial(scene: Any) -> Optional[Dict[str, Any]]:
    """The still that stands in for a board (ADR-2260 decisions 6 and 9): the SAME asset as a picture, with the
    board's own eyebrow and title (or the narration's first sentence). None when the asset is no uploaded image of
    this tenant either - then the board is not substituted, it walks the ordinary ladder."""
    if isinstance(scene, Scene):
        data, narration = scene.data or {}, scene.narration_text or ""
    else:
        data, narration = scene.get("data") or {}, str(scene.get("narration_text") or "")
    if not isinstance(data, dict):
        return None
    title = data.get("title") if isinstance(data.get("title"), str) and data.get("title").strip() else None
    if title is None:
        first = _first_sentence(" ".join(narration.split()))
        title = (first if len(first) <= 80 else first[:77].rstrip() + "...") or "Design"
    trial = {"title": title, "asset": data.get("asset")}
    if isinstance(data.get("eyebrow"), str) and data["eyebrow"].strip():
        trial["eyebrow"] = data["eyebrow"]
    try:
        return validate_scene_data("still", trial)
    except (WebSceneError, ValueError, TypeError):
        return None


def _quote_trial(text: str, lang: Optional[str] = None) -> Dict[str, Any]:
    return {"template": "quote", "data": {"quote": _first_sentence(text), "locale": lang or _detect_lang(text)}}


def _repair_web_scenes(scenes: List[Dict[str, Any]], report: Dict[str, Any], model: Optional[str]) -> List[str]:
    """Validate LLM web-slide specs; when a remote model wrote them, send the
    scenes that failed back once with their exact validation errors and keep
    the repaired specs that now pass. Returns the warnings that remain.

    The repair answer is as untrusted as the first one: it is validated by the
    same contract, may only touch the failed scenes' template/data, and any
    failure of the repair call leaves those scenes on the classic slide."""
    originals = {s.get("id"): (s.get("template"), s.get("data")) for s in scenes if isinstance(s, dict)}
    canvas_ids = [sid for sid, (t, _) in originals.items() if t == "canvas"]
    warnings = _apply_web_scene_contract(scenes, strict=False)
    if canvas_ids:  # canvas_authoring (ADR-2249 D5): how the model's canvases fared, first try
        report["canvas_authoring"] = {"total": len(canvas_ids), "first_try": _canvas_count(scenes, canvas_ids),
                                      "after_repair": _canvas_count(scenes, canvas_ids)}
    used = str(report.get("backend", ""))
    if not warnings or not used.startswith(f"{STORYBOARD_BACKEND}:"):
        return warnings
    failed = []
    for s in scenes:
        sid = s.get("id") if isinstance(s, dict) else None
        tmpl, data = originals.get(sid, (None, None))
        if sid is not None and tmpl is not None and s.get("template") is None:
            err = next((w for w in warnings if w.startswith(f"scene {sid}: ")), "")
            failed.append({"id": sid, "template": tmpl, "data": data, "error": err})
    if not failed:
        return warnings
    prompt = (
        "Some web-slide specs in a video storyboard failed validation. Fix ONLY these scenes: keep "
        "their meaning and language, satisfy the contract below exactly (field names, list sizes, "
        "character limits), or switch to a template that fits better. Never invent numbers.\n\n"
        + _TEMPLATE_GUIDE + _still_guide() + _board_guide()
        + "\nFAILED SCENES (JSON):\n" + json.dumps(failed, ensure_ascii=False)
        + '\n\nReturn ONLY JSON: {"scenes": [{"id": "...", "template": "...", "data": {...}}]}'
    )
    backend, _, used_model = used.partition(":")
    try:
        raw = _call_storyboard_llm(prompt, backend=backend, model=used_model or model, report={})
        raw = re.sub(r"^```[a-zA-Z]*\n?|\n?```$", "", raw.strip())
        fixes = {f.get("id"): f for f in json.loads(raw).get("scenes", []) if isinstance(f, dict)}
    except Exception as e:  # noqa: BLE001 — a failed repair keeps the classic slide
        logger.warning("web-slide repair call failed (%s)", type(e).__name__)
        return warnings
    remaining = list(warnings)
    for s in scenes:
        fix = fixes.get(s.get("id")) if isinstance(s, dict) else None
        if not fix or s.get("template") is not None or s.get("id") not in {f["id"] for f in failed}:
            continue
        trial = {"id": s["id"], "template": fix.get("template"), "data": fix.get("data")}
        if not _apply_web_scene_contract([trial], strict=False, canvases=_canvas_context(scenes, before=s["id"])):
            s["template"], s["data"] = trial["template"], trial["data"]
            remaining = [w for w in remaining if not w.startswith(f"scene {s['id']}: ")]
            report["repaired"] = report.get("repaired", 0) + 1
    if canvas_ids:
        report["canvas_authoring"]["after_repair"] = _canvas_count(scenes, canvas_ids)
    return remaining


def _canvas_count(scenes: List[Dict[str, Any]], ids: List[Any]) -> int:
    """How many of the scenes the model wrote as ``canvas`` are a valid canvas now."""
    return sum(1 for s in scenes if isinstance(s, dict) and s.get("id") in ids and s.get("template") == "canvas")


def _canvas_context(scenes: List[Dict[str, Any]], before: Any = None) -> Dict[str, Dict[str, Any]]:
    """Scene id -> validated data of the canvas scenes (in storyboard order, up to ``before``): what
    a ``continue_from`` may name (ADR-2249 D1)."""
    out: Dict[str, Dict[str, Any]] = {}
    for s in scenes:
        if not isinstance(s, dict) or (before is not None and s.get("id") == before):
            break
        if s.get("template") == "canvas" and isinstance(s.get("data"), dict) and "steps" in s["data"]:
            out[s.get("id")] = s["data"]
    return out


def _apply_web_scene_contract(scenes: List[Dict[str, Any]], strict: bool,
                              canvases: Optional[Dict[str, Dict[str, Any]]] = None) -> List[str]:
    """Validate each scene's web-slide fields (template/data/theme) in place.

    strict=True (operator-supplied storyboard): the first violation raises
    ValueError before any work starts. strict=False (LLM output): an invalid
    spec is removed from the scene, which then renders on the Pillow path;
    the returned warnings say what was dropped and why.

    A canvas scene's ``continue_from`` is resolved here, against the canvas scenes validated
    before it (``canvases`` seeds that for a caller validating single scenes): the settled board
    of the named scene becomes the base of this one (``canvas.attach_base``).
    """
    warnings: List[str] = []
    canvases = dict(canvases or {})
    for scene in scenes:
        if not isinstance(scene, dict):
            continue
        sid = scene.get("id", "?")
        template, data, theme = scene.get("template"), scene.get("data"), scene.get("theme")
        mp = scene.get("map")
        if mp is not None and not (isinstance(mp, dict) and set(mp) == {"focus"} and mp.get("focus") in MAP_LAYERS):
            if strict:
                raise ValueError(f"scene {sid}: map must be {{'focus': one of {', '.join(MAP_LAYERS)}}}")
            warnings.append(f"scene {sid}: invalid map overlay (dropped)")
            scene.pop("map", None)
        beats = scene.get("beats")
        if beats is not None and not (
                isinstance(beats, list) and len(beats) <= 20
                and all(b is None or (isinstance(b, int) and not isinstance(b, bool) and 0 <= b < 20)
                        or (isinstance(b, str) and len(b) <= 40) for b in beats)):
            if strict:
                raise ValueError(f"scene {sid}: beats must be a list of item indices, short strings or null")
            warnings.append(f"scene {sid}: invalid beats (dropped)")
            scene.pop("beats", None)
        if template is not None and scene.get("kind") in ("screenshot", "screencast"):
            # a web template never triggers live capture (PLAN-0942 D10)
            scene["kind"] = "example"
        try:
            if theme is not None and theme not in THEMES:
                raise WebSceneError(f"unknown theme {theme!r}")
            if template is None:
                if data is not None:
                    raise WebSceneError("'data' given without a 'template'")
                continue
            if template == "canvas":
                data = canvas.attach_base(data, canvases, err=WebSceneError)
            scene["data"] = validate_scene_data(template, data if data is not None else {})
            if template == "canvas":
                canvases[sid] = scene["data"]
        except (WebSceneError, ValueError, TypeError, OverflowError) as e:
            if strict:
                raise ValueError(f"scene {sid}: {e}") from None
            # Degrade ladder (strict=False only): for code template with v2 opt-in, try to degrade to v1
            degraded = False
            if template == "code" and isinstance(data, dict) and data.get("highlight") is True:
                try:
                    from . import code_v2
                except ImportError:
                    import code_v2
                v1_data = code_v2.strip_v2(data)
                if v1_data is not None:
                    try:
                        scene["data"] = validate_scene_data(template, v1_data)
                        warnings.append(f"scene {sid}: code v2 dropped ({e})")
                        degraded = True
                    except (WebSceneError, ValueError, TypeError, OverflowError):
                        pass  # Degradation failed too, fall through to removal
            if not degraded and template == "board":
                still = _board_still_trial(scene)
                if still is not None:
                    scene["template"], scene["data"] = "still", still
                    scene.pop("beats", None)  # beats counted the board's steps, not the still's callouts
                    warnings.append(f"scene {sid}: {e} (shown as a still of the same image)")
                    degraded = True
            if not degraded:
                warnings.append(f"scene {sid}: {e} (rendered without web template)")
                for key in ("template", "data", "theme"):
                    scene.pop(key, None)
    return warnings


def _video_args() -> List[str]:
    """Encoder settings shared by every scene clip, so the concat demuxer can
    stream-copy them: 1920x1080, 30 fps, yuv420p, H.264 CRF 18, MP3 160k (audio_codec: a webview has no AAC decoder)."""
    return [
        "-c:v", "libx264", "-crf", "18", "-preset", "slow", "-pix_fmt", "yuv420p", "-r", "30",
        *audio_codec.args(160),
    ]


def _link_or_copy(src: Path, dst: Path) -> None:
    try:
        os.link(src, dst)
    except OSError:  # filesystem without hard links
        shutil.copyfile(src, dst)


def _assemble_frames_clip(frames_dir: Path, n_frames: int, audio_path: Path, audio_duration: float,
                          out_path: Path, fps: int, loop_start: Optional[int] = None,
                          schedule: Optional[List[int]] = None) -> float:
    """Animated frame sequence + narration -> scene clip; returns the clip length.

    The sequence ends with the slide's entrance animation. If the narration is
    longer, the last frame is held — or, when the slide has ambient motion
    (``loop_start``), frames[loop_start:] repeat seamlessly until the narration
    ends. If it is shorter, the audio is padded with silence so the reveal is
    never cut off mid-animation.

    A timeline render (ADR-2245) passes ``schedule`` (output frame -> captured
    frame): the clip is always read from a contiguous hard-linked sequence built
    from it, because the image demuxer stops at the first missing number."""
    if schedule is not None:
        total = max(audio_duration, len(schedule) / fps)
        seq = frames_dir / "seq"
        seq.mkdir(exist_ok=True)
        needed = math.ceil(total * fps) + 1
        for j in range(needed):
            src = schedule[min(j, len(schedule) - 1)]
            _link_or_copy(frames_dir / f"{src:05d}.png", seq / f"{j:05d}.png")
        n_frames, loop_start = needed, None
        frames_dir = seq
    total = max(audio_duration, n_frames / fps)
    pattern = frames_dir / "%05d.png"
    needed = math.ceil(total * fps) + 1
    if loop_start is not None and 0 < loop_start < n_frames and needed > n_frames:
        # Hard links, not copies: a 60 s scene is 1800 entries pointing at ~150 files.
        seq = frames_dir / "seq"
        seq.mkdir(exist_ok=True)
        period = n_frames - loop_start
        for j in range(needed):
            src = j if j < n_frames else loop_start + (j - loop_start) % period
            _link_or_copy(frames_dir / f"{src:05d}.png", seq / f"{j:05d}.png")
        pattern = seq / "%05d.png"
    cmd = [
        "ffmpeg", "-y",
        "-framerate", str(fps), "-i", str(pattern),
        "-i", str(audio_path),
        "-filter_complex",
        f"[0:v]tpad=stop_mode=clone:stop_duration={total + 1.0:.3f},fps=30,format=yuv420p[v];"
        f"[1:a]apad=whole_dur={total:.3f}[a]",
        "-map", "[v]", "-map", "[a]",
        *_video_args(),
        "-t", f"{total:.3f}",
        str(out_path),
    ]
    dl.run_process(cmd, text=True, check=True, deadline_s=_FFMPEG_TIMEOUT_S, what="ffmpeg")
    return total


def _assemble_scene_clip(image_path: Path, audio_path: Path, out_path: Path) -> None:
    """Combine one still image + narration audio into a scene mp4 (real ffmpeg encode).

    CRF 18 + preset slow adopted from video_ffmpeg.py (ADR-0953 Phase B review) — the
    only piece of that dead cluster worth keeping; its PNG-sequence+single-audio-track
    architecture was not (this function's per-scene-clip-then-concat design handles
    variable per-scene durations, which a single shared audio track cannot)."""
    cmd = [
        "ffmpeg", "-y",
        "-loop", "1", "-i", str(image_path),
        "-i", str(audio_path),
        "-vf", "scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,"
               "pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p",
        *_video_args(),
        "-tune", "stillimage",
        "-shortest",
        str(out_path),
    ]
    dl.run_process(cmd, text=True, check=True, deadline_s=_FFMPEG_TIMEOUT_S, what="ffmpeg")


def _concat_clips(clip_paths: List[Path], out_path: Path, work_dir: Path) -> None:
    """Concat pre-encoded scene clips (same codec/params) via ffmpeg's concat demuxer."""
    filelist = work_dir / "concat.txt"
    with open(filelist, "w", encoding="utf-8") as f:  # ffmpeg reads the list as UTF-8, not the locale's cp1252
        for p in clip_paths:
            path = str(p.resolve())
            if "\n" in path or "\r" in path:
                raise ValueError("clip path contains a line break")
            quoted = path.replace("'", "'\\''")
            f.write(f"file '{quoted}'\n")

    cmd = [
        "ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(filelist),
        "-c", "copy", str(out_path),
    ]
    dl.run_process(cmd, text=True, check=True, deadline_s=_FFMPEG_TIMEOUT_S, what="ffmpeg")


def emit_feedback(job_id: str, event_type: str, metrics: Dict[str, Any]):
    """Emit learning feedback for optimizer tuning (ADR-0314). Phase 2.2: wire to corvin_learning."""
    event = {
        "job_id": job_id,
        "event_type": event_type,
        "metrics": metrics,
        "timestamp": datetime.now().isoformat(),
    }
    logger.info(f"[{job_id}] Feedback: {event_type} | {metrics}")


# One narration engine since 1.8.0: "auto" = the CorvinOS TTS chain (the same as chat). The provider
# order and any pin come from CorvinOS (CORVIN_TTS_PROVIDER, the tenant profile), never from this plugin.
SUPPORTED_TTS_ENGINES = ("auto",)
DEFAULT_TTS_ENGINE = "auto"
# Values a pre-1.8 host or a stored plugin setting may still carry: each means the native chain now.
LEGACY_TTS_ENGINES = ("openai", "gtts", "native")


def _normalise_tts_engine(tts_engine: Any) -> str:
    if tts_engine in SUPPORTED_TTS_ENGINES:
        return tts_engine
    if tts_engine in LEGACY_TTS_ENGINES:
        logger.info("tts_engine %r is a pre-1.8 setting: narration uses the CorvinOS TTS chain", tts_engine)
        return DEFAULT_TTS_ENGINE
    raise ValueError(f"TTS engine {tts_engine!r} is not available (supported: {', '.join(SUPPORTED_TTS_ENGINES)})")


def _storyboard_from_operator(raw: Any, task: str, max_duration_minutes: int) -> Storyboard:
    """An operator-supplied storyboard skips the LLM but not a single check:
    the same validation primitive as LLM output, plus a strict web-slide contract."""
    if not isinstance(raw, dict) or not isinstance(raw.get("scenes"), list) or not raw["scenes"]:
        raise ValueError("storyboard must be an object with a non-empty 'scenes' list")
    sb = json.loads(json.dumps(raw))  # deep copy, JSON types only
    sb.setdefault("didactic_strategy", "rich_visual")
    validate_storyboard_dict(sb, max_duration_minutes).raise_if_invalid()
    _apply_web_scene_contract(sb["scenes"], strict=True)
    return Storyboard(
        id=str(sb.get("id") or f"sb_{uuid.uuid4().hex[:8]}"),
        task=task,
        scenes=[Scene.from_dict(sc) for sc in sb["scenes"]],
        generated_at=datetime.now(),
        didactic_strategy=sb["didactic_strategy"],
    )


@dataclass
class _SceneCues:
    """What a scene's timeline is built from (ADR-2245): the final narration, the
    pauses in its real audio, and the storyboard's beats for the original template."""
    narration: str
    pauses: AudioPauses
    lang: str
    chips_allowed: bool = True
    beats: Any = None

    def timeline(self, template: str, data: Dict[str, Any], use_beats: bool = True):
        d = validate_scene_data(template, data)
        return build_timeline(template, scene_items(template, d), self.narration, self.pauses,
                              beats=self.beats if use_beats else None, lang=self.lang,
                              chips_allowed=self.chips_allowed, subs=scene_item_subs(template, d),
                              groups=scene_item_groups(template, d))


_COMPACTABLE = ("diagram", "flow", "cycle", "timeline", "content")


def _content_trial(template: str, data: Dict[str, Any], title_fallback: str) -> Optional[Dict[str, Any]]:
    """A colliding graphic as bullets that keep every item (≤ 5), each with its sub-line."""
    try:
        d = validate_scene_data(template, data)
        items = scene_items(template, d)
    except (WebSceneError, ValueError, TypeError):
        return None
    if template == "canvas":  # ADR-2249 D1 ladder, rung 3: one bullet per drawing step
        bullets = canvas.step_bullets(d)
        if not 2 <= len(bullets) <= 5:
            return None
        trial = {"template": "content", "data": {"title": d.get("title") or title_fallback[:80], "bullets": bullets}}
        if d.get("eyebrow"):
            trial["data"]["eyebrow"] = d["eyebrow"]
        return trial
    # numbers (chart, donut, line, stat) and side-by-side points (compare) do not survive as bullets
    if not 2 <= len(items) <= 5 or template not in ("diagram", "flow", "cycle", "timeline", "layers"):
        return None
    subs = {"diagram": d.get("nodes"), "flow": d.get("nodes"), "cycle": d.get("steps"),
            "timeline": d.get("events"), "layers": d.get("layers")}.get(template) or [{}] * len(items)
    bullets = []
    for (label, _), extra in zip(items, subs):
        sub = extra.get("sub") if isinstance(extra, dict) else None
        text = f"{label} — {sub}" if sub else label
        bullets.append(text if len(text) <= 110 else text[:107].rstrip() + "...")
    trial = {"template": "content", "data": {"title": d.get("title") or title_fallback[:80], "bullets": bullets}}
    if d.get("eyebrow"):
        trial["data"]["eyebrow"] = d["eyebrow"]
    return trial


class _WebRendererSession:
    """Opens the browser on the first web scene and keeps it for the job.
    A browser that cannot start disables web rendering for the rest of the job;
    every affected scene is reported as a fallback, never silently swapped."""

    def __init__(self, enabled: bool, fps: int, tokens: Optional[Dict[str, Any]], style: Any = None):
        self.enabled = bool(enabled)
        self.fps = fps
        self.tokens = tokens
        self.style = style
        self._renderer: Optional[WebSlideRenderer] = None
        self._unavailable: Optional[str] = None
        self.layout_log: List[Dict[str, Any]] = []  # one entry per scene whose layout collided
        self.board_fallbacks: List[Dict[str, Any]] = []  # board scenes shown as a still (ADR-2260 decision 9)

    async def render(self, scene: Scene, duration_s: float, out_dir: Path,
                     cues: Optional[_SceneCues] = None, **kw) -> tuple:
        """(frames, None) on success; (None, reason) on a fallback; (None, None) when
        web slides are switched off for the job (configuration, not a fallback)."""
        if not self.enabled:
            return None, None
        if self._unavailable:
            return None, self._unavailable
        if duration_s > MAX_SCENE_SECONDS:
            return None, f"narration longer than {MAX_SCENE_SECONDS:.0f}s"
        if self._renderer is None:
            renderer = WebSlideRenderer(fps=self.fps, tokens=self.tokens, style=self.style)
            try:
                self._renderer = await renderer.__aenter__()
            except WebRenderError as e:
                self._unavailable = f"browser unavailable: {e}"
                logger.warning("web slides disabled for this job: %s", e)
                return None, self._unavailable
        try:
            tl = cues.timeline(scene.template, scene.data or {}) if cues is not None else None
            frames = await self._renderer.render(scene.template, scene.data or {}, duration_s, out_dir,
                                                 timeline=tl, **kw)
            frames.timeline, frames.template, frames.data = tl, scene.template, scene.data or {}
            if frames.layout_issues:
                frames = await self._resolve_collision(scene, frames, duration_s, out_dir, kw, cues)
            return frames, None
        except dl.JobCancelled:
            raise
        except Exception as e:  # noqa: BLE001 — specs may come from an LLM: any failure = classic slide
            if scene.template == "board":
                # ADR-2260 decision 9: a failing board never leaves a hole and is never the classic slide
                still = await self._board_to_still(scene, duration_s, out_dir, kw, cues, f"render:{type(e).__name__}")
                if still is not None:
                    return still, None
            logger.warning("web slide render failed (%s), using classic slide", type(e).__name__)
            shutil.rmtree(out_dir, ignore_errors=True)
            b = dl.current_budget()
            if b is not None:
                b.check("web render")  # an exhausted budget ends the job, it is not a fallback
            if self._renderer is not None and self._renderer.dead:
                # the browser was killed: every later scene would wait for it again
                self._unavailable = f"browser stopped: {self._renderer.dead}"
            return None, f"{type(e).__name__}: {e}"[:200]

    async def _resolve_collision(self, scene: Scene, frames, duration_s: float, out_dir: Path, kw: dict,
                                 cues: Optional[_SceneCues] = None):
        """Text, shapes or boxes collide (web_layout). Try, in order, what keeps the most
        content (ADR-2245 §7): the same slide without keyword chips, its compact variant,
        the items as bullets, and only then a quote of the narration's first sentence.
        Cues are rebuilt for every replacement. Nothing clean = keep the original, say so."""
        template, data = scene.template, scene.data or {}
        entry = {"scene": scene.id, "index": kw.get("scene_index"), "template": template,
                 "issues": format_issues(frames.layout_issues)[:6], "action": "kept"}
        if template == "board":
            # ADR-2260 decision 9: a board's own shapes are never measured (they overlap by design); a collision of
            # what is left (frame vs header) is answered with the same asset as a still - never content or quote
            still = await self._board_to_still(scene, duration_s, out_dir, kw, cues, "collision")
            if still is not None and not still.layout_issues:
                entry["action"] = "board_to_still"
                self.layout_log.append(entry)
                return still
            self.layout_log.append(entry)
            if isinstance(kw.get("scene_index"), int):
                rp.note_degradation("collision_kept", scene=kw["scene_index"])
            return frames
        text = " ".join((scene.narration_text or "").split())
        tl = getattr(frames, "timeline", None)
        attempts = []
        if template == "canvas":
            # ADR-2249 D1: repair -> compact -> content slide (-> quote), each rung measured after
            # layout and recorded (``canvas_degraded``), never shipped silently
            attempts += await self._canvas_rungs(data, frames.layout_issues, duration_s, kw, cues, entry)
        if tl is not None and tl.chips:
            attempts.append(("dropped_chips", template, data, {"chips": False}, True))
        if template in _COMPACTABLE:
            attempts.append(("compact", template, data, {"compact": True}, True))
        content = _content_trial(template, data, _first_sentence(text)) if text else None
        if content and not _apply_web_scene_contract([content], strict=False):
            attempts.append(("replaced_with_content", "content", content["data"], {}, False))
        if text and template != "quote":
            quote = _quote_trial(text, cues.lang if cues is not None else None)
            if not _apply_web_scene_contract([quote], strict=False):
                attempts.append(("replaced_with_quote", "quote", quote["data"], {}, False))
        for action, tmpl, tdata, opts, use_beats in attempts:
            if tmpl is None:  # a canvas rung without a candidate: ``tdata`` says why
                self._canvas_rung(entry, kw, action, tdata)
                continue
            alt_dir = out_dir.parent / (out_dir.name + "_alt")
            shutil.rmtree(alt_dir, ignore_errors=True)
            try:
                alt_tl = cues.timeline(tmpl, tdata, use_beats=use_beats) if cues is not None else None
                alt = await self._renderer.render(tmpl, tdata, duration_s, alt_dir, timeline=alt_tl, **opts, **kw)
            except Exception:  # noqa: BLE001 — try the next option; the original frames stay
                shutil.rmtree(alt_dir, ignore_errors=True)
                self._canvas_rung(entry, kw, action, "failed")
                continue
            if alt.layout_issues:
                shutil.rmtree(alt_dir, ignore_errors=True)
                self._canvas_rung(entry, kw, action, "collided")
                continue
            self._canvas_rung(entry, kw, action, "clean")
            shutil.rmtree(out_dir, ignore_errors=True)
            alt_dir.rename(out_dir)
            moved = type(alt)(out_dir / f.name for f in alt)
            moved.loop_start, moved.schedule, moved.layout_issues = alt.loop_start, alt.schedule, []
            moved.timeline, moved.template, moved.data = alt_tl, tmpl, tdata
            entry["action"] = action
            self.layout_log.append(entry)
            if action.startswith("replaced_with_") and isinstance(kw.get("scene_index"), int):
                rp.note_degradation("collision_replaced", scene=kw["scene_index"], reason=action)
            return moved
        self.layout_log.append(entry)
        if isinstance(kw.get("scene_index"), int):
            rp.note_degradation("collision_kept", scene=kw["scene_index"])
        return frames

    async def _board_to_still(self, scene: Scene, duration_s: float, out_dir: Path, kw: dict,
                              cues: Optional["_SceneCues"], reason: str):
        """Render a board scene as a still of the same asset. Records ``board_to_still`` (not ``web_render_fallback``,
        which stays the classic-slide event, and not ``collision_replaced``) and returns the frames, or None."""
        trial = _board_still_trial(scene)
        if trial is None:
            return None
        alt_dir = out_dir.parent / (out_dir.name + "_still")
        shutil.rmtree(alt_dir, ignore_errors=True)
        try:
            alt_tl = cues.timeline("still", trial, use_beats=False) if cues is not None else None
            alt = await self._renderer.render("still", trial, duration_s, alt_dir, timeline=alt_tl, **kw)
        except dl.JobCancelled:
            raise
        except Exception:  # noqa: BLE001 — the board walks the classic path; the caller records it
            shutil.rmtree(alt_dir, ignore_errors=True)
            return None
        shutil.rmtree(out_dir, ignore_errors=True)
        alt_dir.rename(out_dir)
        moved = type(alt)(out_dir / f.name for f in alt)
        moved.loop_start, moved.schedule, moved.layout_issues = alt.loop_start, alt.schedule, alt.layout_issues
        moved.timeline, moved.template, moved.data = alt_tl, "still", trial
        if isinstance(kw.get("scene_index"), int):
            rp.note_degradation("board_to_still", scene=kw["scene_index"], reason=reason)
        self.board_fallbacks.append({"scene": kw.get("scene_index"), "reason": reason})
        return moved

    @staticmethod
    def _canvas_rung(entry: Dict[str, Any], kw: dict, action: str, result: str) -> None:
        """Record one walked rung of a canvas scene's ladder (report + layout log)."""
        if entry.get("template") != "canvas":
            return
        entry.setdefault("ladder", []).append({"rung": action, "result": result})
        if isinstance(kw.get("scene_index"), int):
            rp.note_degradation("canvas_degraded", scene=kw["scene_index"], reason=f"{action} {result}")

    async def _canvas_rungs(self, data: Dict[str, Any], issues: List[Dict[str, Any]], duration_s: float,
                            kw: dict, cues: Optional["_SceneCues"], entry: Dict[str, Any]) -> list:
        """The canvas rungs before the generic ones: (1) repair - the connectors/marks the probe named
        are rerouted, each candidate MEASURED on a fresh page (no frames) and only a clean one is
        rendered; (2) compact - floating labels off, no wobble. Content and quote follow generically."""
        out: list = []
        try:
            d = validate_scene_data("canvas", data)
        except (WebSceneError, ValueError, TypeError):
            return out
        variants = canvas.repair_variants(d, issues)
        for label, cand in variants:
            try:
                cd = validate_scene_data("canvas", cand)
                ctl = cues.timeline("canvas", cd) if cues is not None else None
                found = await self._renderer.measure("canvas", cd, duration_s, timeline=ctl, **kw)
            except dl.JobCancelled:
                raise
            except Exception:  # noqa: BLE001 — a candidate that does not even build is not a repair
                continue
            entry.setdefault("measured", []).append({"candidate": label, "issues": len(found)})
            if not found:
                out.append(("repaired", "canvas", cd, {}, True))
                break
        if not out:  # a rung with nothing to render is still walked, and recorded when it is reached
            out.append(("repaired", None, "collided" if variants else "not_applicable", None, None))
        compact = canvas.compact_variant(d)
        try:
            out.append(("compact", "canvas", validate_scene_data("canvas", compact), {}, True) if compact is not None
                       else ("compact", None, "not_applicable", None, None))
        except (WebSceneError, ValueError, TypeError):
            out.append(("compact", None, "failed", None, None))
        return out

    async def close(self) -> None:
        if self._renderer is not None:
            await self._renderer.__aexit__(None, None, None)
            self._renderer = None


async def orchestrate_video(
    job_id: str,
    task: str,
    storage_base: str,
    tts_engine: str = DEFAULT_TTS_ENGINE,
    max_duration_minutes: int = 60,
    storyboard_backend: str = STORYBOARD_BACKEND,
    storyboard_model: Optional[str] = None,
    storyboard: Optional[Dict[str, Any]] = None,
    web_slides: bool = True,
    web_theme: str = "dark",
    web_fps: int = FPS_DEFAULT,
    web_tokens_path: Optional[str] = None,
    grounding_pack: Optional[Dict[str, Any]] = None,
    grounding_status: Optional[Dict[str, Any]] = None,
    web_style: Optional["Style"] = None,
    revision_base_narrations: Optional[List[str]] = None,
    video_template: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Main orchestrator Skill:
    1. LLM: Task → Storyboard (JSON)
    2. Real synthesis per scene: narration (CorvinOS TTS chain) + slide (web or Pillow) + scene clip
    3. Real ffmpeg concat → final MP4 (no subtitles: no caption file, nothing burned in)
    4. Collect feedback → Learning (ADR-0314)
    """
    storage = get_storage(storage_base)
    job = storage.get_job(job_id)
    if not job:
        # Nothing to persist an error onto: the host created the job before
        # scheduling it, so this is a host/plugin contract violation.
        raise ValueError(f"Job {job_id} not found")
    if job.status in TERMINAL_STATUSES:
        raise ValueError(f"Job {job_id} is already {job.status}")

    job.started_at = job.started_at or datetime.now()
    # One wall-clock budget for the whole job (ADR-2247): every external call below is clamped to
    # what is left of it, and the scene loop checks it. Expiry ends the job `error` with the cause.
    budget_s = dl.job_budget_seconds(max_duration_minutes) if isinstance(max_duration_minutes, int) else dl.MAX_JOB_BUDGET_S
    budget = dl.JobBudget(budget_s)
    _budget_token = dl.set_current_budget(budget)
    dl.register_job_budget(job_id, budget)
    # ADR-2247: one Production Report per job, written on completion AND on failure. Code deep in the
    # storyboard/render path records its own fallbacks on it through rp.note_degradation.
    report = rp.ProductionReport(job_id, configured_tts=tts_engine if tts_engine in SUPPORTED_TTS_ENGINES else str(tts_engine),
                                 storyboard_backend="operator" if storyboard is not None else storyboard_backend,
                                 style_id=getattr(web_style, "id", None))
    _report_token = rp.set_current(report)
    report_texts: List[str] = [task]  # what report.json must never contain (validated on write)
    out_root = storage.videos_dir / job_id

    # Everything that can fail — including setup — runs inside the try, so the
    # stored job (what the UI polls) always ends in "error" on failure instead
    # of staying "pending" forever.
    try:
        report.begin("setup")
        tts_engine = _normalise_tts_engine(tts_engine)
        report.configured_tts = tts_engine
        if storyboard is None and storyboard_backend != STORYBOARD_BACKEND:
            raise ValueError(f"storyboard backend {storyboard_backend!r} is not supported: CorvinTV uses only the "
                             f"native Claude Code engine ({STORYBOARD_BACKEND!r})")
        if not isinstance(max_duration_minutes, int) or not 1 <= max_duration_minutes <= 60:
            raise ValueError("max_duration_minutes must be an integer between 1 and 60")
        ff = host_env.ensure_ffmpeg()  # adopts ~/.corvin/bin or the imageio wheel onto PATH when PATH has none
        if not ff["ok"] or shutil.which("ffmpeg") is None:
            raise RuntimeError(f"ffmpeg binary not found on PATH — required for real video assembly "
                               f"({ff.get('reason')}; fix: {ff.get('fix')})")
        if web_theme not in THEMES:
            raise ValueError(f"web_theme must be one of {THEMES}")
        if isinstance(web_fps, bool) or not isinstance(web_fps, int) or not 12 <= web_fps <= 60:
            raise ValueError("web_fps must be an integer between 12 and 60")
        if web_slides:
            # Preflight BEFORE the storyboard costs an LLM call: a host whose Chromium cannot start used to
            # render every scene as a plain Pillow slide without a word. Repairs in user space, else names why.
            chrome = await asyncio.to_thread(host_env.ensure_chromium_cached)
            if not chrome["ok"] and not host_env.pillow_allowed():
                raise RuntimeError(host_env.describe(chrome))
            if chrome.get("repaired"):
                _update_job_progress(storage, job, "storyboard_generating", 0,
                                     "Web renderer repaired automatically (Chromium installed)")
        web_tokens = load_tokens(Path(web_tokens_path)) if web_tokens_path else None
        if web_style is not None:
            # the host resolved it from the tenant's own store; validated again here, never trusted
            web_style = validate_style(web_style)
            web_theme = web_style.default_theme

        # Output always lives in this store's own directory — the host cannot
        # be talked into writing a tenant's video anywhere else.
        out_root = storage.videos_dir / job_id
        scenes_dir = out_root / "scenes"
        scenes_dir.mkdir(parents=True, exist_ok=True)
        if web_style is not None:
            write_style_snapshot(web_style, out_root / "style")  # reproducibility: the look travels with the video

        # Step 1: Generate Storyboard via LLM
        report.begin("storyboard")
        _update_job_progress(storage, job, "storyboard_generating", 0, "Analyzing task...")

        # PLAN-0942: the host built and gated the pack; anything malformed is ignored.
        pack = validate_pack(grounding_pack) if grounding_pack is not None else None
        if storyboard is not None:
            storyboard = _storyboard_from_operator(storyboard, task, max_duration_minutes)
            storyboard.grounding = {"status": "not_applicable", "reason": "operator_storyboard"} if pack else None
        else:
            storyboard = await generate_storyboard_with_llm(
                task, max_duration_minutes, backend=storyboard_backend, model=storyboard_model,
                grounding=pack, brand_neutral=web_style is not None, video_template=video_template,
            )
            if storyboard.grounding is None:
                if isinstance(grounding_status, dict) and grounding_status.get("status") in ("refused", "unavailable"):
                    storyboard.grounding = {"status": grounding_status["status"],
                                            "reason": str(grounding_status.get("reason", ""))[:60]}
                    if grounding_status["status"] == "unavailable":
                        rp.note_degradation("grounding_lost", reason="host_pack_unavailable")
        if storyboard.grounding and storyboard.grounding.get("status") in ("grounded", "grounded_with_unverified"):
            g_info = storyboard.grounding
            note = f"Grounded in {len(g_info['entities'])} knowledge-base decisions"
            if g_info["status"] == "grounded_with_unverified":
                note += f"; {g_info['unverified']['count']} detail(s) not found in the sources"
            _update_job_progress(storage, job, "storyboard_generating", 100, note)
        job.storyboard = storyboard
        report.storyboard_llm = storyboard.llm_backend or "operator"
        report_texts += [t for sc in storyboard.scenes for t in (sc.narration_text, sc.visual_description) if t]
        report_texts += [str(t) for t in (revision_base_narrations or []) if t]
        grounding_requested = pack is not None or (
            isinstance(grounding_status, dict) and grounding_status.get("status") == "unavailable")
        budget.check("storyboard")
        _update_job_progress(
            storage, job, "storyboard_generating", 100,
            f"Generated {len(storyboard.scenes)} scenes",
            total_scenes=len(storyboard.scenes),
        )

        # Didactic validation (ADR-0004): re-runs the same cheap, LLM-free
        # primitive generate_storyboard_with_llm() already used for the hard
        # gate, this time to surface soft warnings (text-budget, timing,
        # narrative flow) into the audit/feedback trail. Never raises here —
        # a storyboard that passed the hard gate is usable; warnings inform,
        # they don't block.
        didactic_validation = validate_storyboard(storyboard, max_duration_minutes)

        emit_feedback(
            job_id=job_id,
            event_type="storyboard_generated",
            metrics={
                "scenes_count": len(storyboard.scenes),
                "total_duration_ms": sum(s.duration_ms for s in storyboard.scenes),
                "quality_score": 0.8,
                "didactic_strategy": storyboard.didactic_strategy,
                "didactic_warnings": len(didactic_validation.warnings),
                **didactic_validation.metrics,
            }
        )
        if didactic_validation.warnings:
            logger.info(
                "[%s] Didactic warnings (%d): %s", job_id, len(didactic_validation.warnings),
                "; ".join(f"{w.scene_id}:{w.rule}" for w in didactic_validation.warnings),
            )

        _snapshot_assets(storyboard, out_root)
        # Step 2: Real per-scene synthesis (audio + slide + clip)
        report.begin("scenes")
        _update_job_progress(storage, job, "skills_running", 0, "Starting scene production...")

        total = len(storyboard.scenes)
        clip_paths: List[Path] = []
        scene_audio_s: List[float] = []
        tts_providers_used: List[str] = []
        expected_tier: Optional[str] = None
        renderers_used: List[str] = []
        web_fallbacks: List[Dict[str, Any]] = []
        web = _WebRendererSession(enabled=web_slides, fps=web_fps, tokens=web_tokens, style=web_style)
        cue_log: List[Dict[str, Any]] = []
        # ADR-2245 §6: no keyword chips on a scene whose claims the grounding check could not verify
        unverified_scenes = set(((storyboard.grounding or {}).get("unverified") or {}).get("scenes") or [])

        try:
            video_lang = _storyboard_lang([sc.narration_text or "" for sc in storyboard.scenes])
            for i, scene in enumerate(storyboard.scenes, start=1):
                budget.check(f"scene {i}")
                pct = int(((i - 1) / total) * 90)  # 0..90% spans scene production
                _update_job_progress(
                    storage, job, "skills_running", pct,
                    f"Scene {i}/{total}: synthesizing narration...",
                    current_scene=i, total_scenes=total,
                )

                audio_path = scenes_dir / f"scene_{i:03d}.mp3"
                image_path = scenes_dir / f"scene_{i:03d}.png"
                clip_path = scenes_dir / f"scene_{i:03d}.mp4"

                narration = scene.narration_text or scene.visual_description or scene.id
                lang = video_lang  # one language per video, from all of its narration
                tts_provider_used = _synthesize_narration_chain(narration, audio_path, lang)
                audio_duration = _ffprobe_duration(audio_path)
                if expected_tier is None:
                    expected_tier = _expected_tts_provider()  # the pin, else the head of the chain
                if tts_provider_used != expected_tier:
                    rp.note_degradation("tts_tier_below", scene=i, tier=tts_provider_used)
                report.scene(i, tts_tier=tts_provider_used, audio_s=round(audio_duration, 3),
                             planned_s=round(scene.duration_ms / 1000.0, 3))

                _update_job_progress(
                    storage, job, "skills_running", pct,
                    f"Scene {i}/{total}: rendering slide...",
                    current_scene=i, total_scenes=total,
                )
                frames: Optional[List[Path]] = None
                if scene.template:
                    cues = _SceneCues(
                        narration=narration, pauses=detect_pauses(audio_path, audio_duration), lang=lang,
                        chips_allowed=i not in unverified_scenes, beats=scene.beats,
                    )
                    t_render = datetime.now()
                    frames, reason = await web.render(
                        scene, audio_duration, scenes_dir / f"scene_{i:03d}_frames", cues=cues,
                        # one look per video: a style fixes the theme, a scene's own "theme" is ignored
                        theme=web_theme if web_style is not None else (scene.theme or web_theme), scene_index=i, total_scenes=total, lang=lang,
                        map_focus=(scene.map or {}).get("focus") if isinstance(scene.map, dict) else None,
                    )
                    if scene.template == "board" and frames is not None and getattr(frames, "template", None) == "still":
                        _update_job_progress(
                            storage, job, "skills_running", pct,
                            f"Scene {i}/{total}: the board could not be shown step by step - showing its picture instead",
                            current_scene=i, total_scenes=total,
                        )
                    tl = getattr(frames, "timeline", None) if frames else None
                    if tl is not None:
                        final_t = getattr(frames, "template", scene.template)
                        final_items = scene_items(final_t, validate_scene_data(final_t, frames.data))
                        cue_log.append({
                            "scene": i, "template": final_t,
                            "beats_source": tl.source, "notes": tl.notes[:2],
                            "reveals": len(tl.step_times), "focus_moves": len(tl.focus),
                            "chips": len(tl.chips),
                            # cue times (s): what the measurement script aligns with the spoken words
                            "items": [{"label": lb[:40], "at": tl.step_times.get(st)} for lb, st in final_items],
                            "focus_at": [t for t, _ in tl.focus], "chips_at": [t for t, _ in tl.chips],
                            "captured_frames": len(frames),
                            "render_s": round((datetime.now() - t_render).total_seconds(), 1),
                        })
                    if frames is None and reason:
                        rp.note_degradation("web_to_pillow", scene=i, reason=reason)
                        web_fallbacks.append({"scene": i, "reason": reason})
                        emit_feedback(job_id=job_id, event_type="web_render_fallback",
                                      metrics={"scene": i, "reason": reason})
                        _update_job_progress(
                            storage, job, "skills_running", pct,
                            f"Scene {i}/{total}: web slide unavailable ({reason}) — using classic slide",
                            current_scene=i, total_scenes=total,
                        )
                elif web.enabled:
                    rp.note_degradation("no_template", scene=i)  # nothing failed, but no web slide either
                if frames:
                    loop_start = getattr(frames, "loop_start", None)
                    shutil.copyfile(frames[loop_start - 1] if loop_start else frames[-1], image_path)
                    renderers_used.append("web")
                    tl_src = getattr(getattr(frames, "timeline", None), "source", None)
                    report.scene(i, renderer="web", template=getattr(frames, "template", scene.template),
                                 beats_source=tl_src)
                else:
                    report.scene(i, renderer="pillow", template=None)
                    _render_slide_image(
                        scene, image_path, strategy=storyboard.didactic_strategy,
                        scene_index=i, total_scenes=total, style=web_style,
                    )
                    renderers_used.append("pillow")

                _update_job_progress(
                    storage, job, "skills_running", pct,
                    f"Scene {i}/{total}: encoding clip...",
                    current_scene=i, total_scenes=total,
                )
                if frames:
                    try:
                        _assemble_frames_clip(frames[0].parent, len(frames), audio_path, audio_duration,
                                              clip_path, web_fps, loop_start=getattr(frames, "loop_start", None),
                                              schedule=getattr(frames, "schedule", None))
                    finally:
                        # ~0.5-1 MB per frame; the clip is the artifact, the frames are scratch
                        shutil.rmtree(frames[0].parent, ignore_errors=True)
                else:
                    _assemble_scene_clip(image_path, audio_path, clip_path)

                clip_paths.append(clip_path)
                scene_audio_s.append(audio_duration)
                tts_providers_used.append(tts_provider_used)
        finally:
            await web.close()

        measured_s = sum(scene_audio_s)
        if measured_s > max_duration_minutes * 60:
            raise ValueError(
                f"Narrated length {measured_s:.0f}s exceeds the {max_duration_minutes}-minute limit"
            )

        # Step 3: Concat scenes
        report.begin("assemble")
        _update_job_progress(storage, job, "skills_running", 92, "Assembling final video...")

        video_path = out_root / "output.mp4"
        _concat_clips(clip_paths, video_path, out_root)

        # The artifact is the truth: report what ffprobe measures on the final file.
        duration_seconds = round(_ffprobe_duration(video_path))
        file_size_mb = round(video_path.stat().st_size / (1024 * 1024), 2)

        # ADR-2211 auditability: record which tier of the CorvinOS chain actually spoke each
        # scene, not just which engine was configured — the single provider name when every
        # scene used the same one, "mixed" when the chain fell through on some scenes.
        distinct_providers = set(tts_providers_used)
        provider_used = distinct_providers.pop() if len(distinct_providers) == 1 else "mixed"

        video_output = VideoOutput(
            job_id=job_id,
            video_path=str(video_path),
            metadata={
                "duration_seconds": duration_seconds,
                "resolution": "1920x1080",
                "fps": 30,
                "file_size_mb": file_size_mb,
                "scenes": total,
                "tts_engine": tts_engine,
                "tts_chain": "corvinos",
                "tts_provider_used": provider_used,
                "language": video_lang,
                "renderers": renderers_used,
                "layout_collisions": web.layout_log,
                # ADR-2245: how each web scene's cues were built
                "cues": cue_log,
                "beats_fallback_rate": (round(sum(c["beats_source"] == "fallback" for c in cue_log) / len(cue_log), 2)
                                        if cue_log else None),
                "web_scenes": renderers_used.count("web"),
                "web_render_fallbacks": web_fallbacks,
                "board_fallbacks": web.board_fallbacks,  # board scenes shown as a still (ADR-2260 decision 9)
                "storyboard_llm": storyboard.llm_backend or "operator",
                "storyboard_template_repairs": storyboard.template_repairs,
                "storyboard_template_warnings": storyboard.template_warnings,
                "grounding": storyboard.grounding,
                "canvas_authoring": storyboard.canvas_authoring,
            },
        )
        # ADR-2247 runtime signals over the finished files, then the report - before the job reads
        # "complete", so a panel that sees the status also finds the report.
        report.begin("signals")
        report.language = video_lang
        report.media = {"duration_s": duration_seconds, "file_size_mb": file_size_mb, "scenes": total}
        report.tools = rp.tool_versions()
        report.signals = sg.run(sg.SignalContext(
            job_dir=out_root, report=report.to_dict(), metadata=video_output.metadata,
            plan_ms=[sc.duration_ms for sc in storyboard.scenes], grounding_requested=grounding_requested,
            style_accent=(web_style.tokens.get(web_theme, {}).get("accent") if web_style is not None else None),
            # what was rendered AND what the storyboard asked for: a canvas replaced by a content slide
            # is still a canvas scene its signals must count (ADR-2249 D5)
            templates={c["template"] for c in cue_log if c.get("template")}
            | {sc.template for sc in storyboard.scenes if sc.template},
            storyboard_scenes=sg.storyboard_scene_dicts(storyboard),
            narrations=[sc.narration_text or "" for sc in storyboard.scenes],
            # a revision: the host hands over the base video's narrations (revision_locality, information)
            base_narrations=([str(t or "") for t in revision_base_narrations]
                             if isinstance(revision_base_narrations, list) else None),
        ))
        report.finish("complete")
        video_output.metadata["report"] = rp.REPORT_NAME if _write_report(report, out_root, report_texts) else None
        storage.save_video_output(video_output)

        emit_feedback(
            job_id=job_id,
            event_type="video_produced",
            metrics={
                "duration_seconds": duration_seconds,
                "resolution": video_output.metadata["resolution"],
                "quality_score": 0.85,
            }
        )

        # Step 4: Update job status
        job.status = "complete"
        job.completed_at = datetime.now()
        job.video_output_path = str(video_path)
        _update_job_progress(storage, job, "complete", 100, "Video production complete!")

        return {
            "success": True,
            "job_id": job_id,
            "video_path": str(video_path),
            "duration_seconds": duration_seconds,
            "metadata": video_output.metadata,
        }

    except dl.JobCancelled:
        # thread-mode cancel (process mode is closed `cancelled` by the host's runner after the kill)
        logger.info("[%s] cancelled", job_id)
        report.finish("cancelled", error=dl.JobCancelled())
        _write_report(report, out_root, report_texts)
        job.status = "cancelled"
        job.error_message = "Cancelled."
        job.completed_at = datetime.now()
        storage.save_job(job)
        emit_job_progress(job_id, "cancelled", job.percent, error="cancelled")
        return {"success": False, "job_id": job_id, "cancelled": True}

    except subprocess.CalledProcessError as e:
        error_msg = f"{e.cmd[0]} failed: {e.stderr.strip()[-500:] if e.stderr else e}"
        logger.error(f"[{job_id}] Orchestration failed: {error_msg}")
        report.finish("error", error=e)
        _write_report(report, out_root, report_texts)
        job.status = "error"
        job.error_message = error_msg
        job.completed_at = datetime.now()
        storage.save_job(job)
        emit_job_progress(job_id, "error", job.percent, error=error_msg)
        emit_feedback(job_id=job_id, event_type="orchestration_failed", metrics={"error": error_msg})
        raise

    except Exception as e:
        error_msg = str(e)
        logger.error(f"[{job_id}] Orchestration failed: {error_msg}", exc_info=True)
        report.finish("error", error=e)
        _write_report(report, out_root, report_texts)

        job.status = "error"
        job.error_message = error_msg
        job.completed_at = datetime.now()
        storage.save_job(job)

        emit_job_progress(job_id, "error", job.percent, error=error_msg)
        emit_feedback(job_id=job_id, event_type="orchestration_failed", metrics={"error": error_msg})

        raise

    finally:
        dl.unregister_job_budget(job_id)
        dl.reset_current_budget(_budget_token)
        rp.reset_current(_report_token)


def _write_report(report: "rp.ProductionReport", job_dir: Path, forbidden: List[str]) -> bool:
    """Write report.json; a report that breaks its contract is not written (and logged), never
    allowed to fail or hold up the video."""
    try:
        report.write(job_dir, forbidden_texts=forbidden)
        return True
    except Exception as e:  # noqa: BLE001
        logger.error("[%s] production report not written (%s)", report.job_id, type(e).__name__)
        return False


# Async orchestrator wrapper
def _snapshot_assets(storyboard, out_root: Path) -> List[str]:
    """Copy every uploaded image a `still` or `board` scene uses into ``<video>/source/assets/`` (image + its
    public record, never ``uploaded_by``; for a board also ``design.json`` and the record's ``steps``): the video
    keeps what it showed even when the asset is deleted later, and the asset_hygiene signal measures exactly these
    files. A missing asset is not copied - its scene fails validation/render and walks the degrade ladder."""
    store = asset_store.current()
    used = sorted({sc.data.get("asset") for sc in storyboard.scenes
                   if sc.template in ("still", "board") and isinstance(sc.data, dict)
                   and isinstance(sc.data.get("asset"), str)})
    if store is None or not used:
        return []
    dest = out_root / "source" / "assets"
    copied = []
    for aid in used:
        try:
            doc = store.get(aid)
            model = store.design(aid)
        except (KeyError, ValueError):
            continue
        dest.mkdir(parents=True, exist_ok=True)
        (dest / f"{aid}.png").write_bytes(doc["png"])
        keys = ("id", "caption", "source", "hotspots", "width", "height", "bytes", "created", "steps")
        public = {k: doc[k] for k in keys if k in doc}
        (dest / f"{aid}.json").write_text(json.dumps(public, indent=2, sort_keys=True), encoding="utf-8")
        if model is not None:
            (dest / f"{aid}.design.json").write_text(
                json.dumps(penpot_import.design_to_dict(model), separators=(",", ":"), sort_keys=True), encoding="utf-8")
        copied.append(aid)
    return copied


async def start_video_production(
    job_id: str,
    task: str,
    config: Dict[str, Any]
) -> Dict[str, Any]:
    """Wrapper for async orchestration. The tenant's asset store is bound for the whole job: `still`
    scenes resolve their image through it, and nothing else can (ADR-2249 D3)."""
    with asset_store.bound(config["storage_base"]):
        return await _orchestrate_from_config(job_id, task, config)


async def _orchestrate_from_config(job_id: str, task: str, config: Dict[str, Any]) -> Dict[str, Any]:
    if config.get("mode") == "website":  # a narrated tour of a web page + a page to put online (website/produce.py, ADR-2336)
        try:
            from .website.produce import produce_website  # noqa: PLC0415
        except ImportError:
            from website.produce import produce_website  # noqa: PLC0415
        return await produce_website(job_id, task, config)
    if config.get("mode") == "cinematic":  # a film of animated acts instead of slides (cinematic/produce.py)
        try:
            from .cinematic.produce import produce_cinematic  # noqa: PLC0415
        except ImportError:
            from cinematic.produce import produce_cinematic  # noqa: PLC0415
        return await produce_cinematic(job_id, task, config)
    return await orchestrate_video(
        job_id=job_id,
        task=task,
        storage_base=config["storage_base"],
        tts_engine=config.get("tts_engine", DEFAULT_TTS_ENGINE),
        max_duration_minutes=config.get("max_duration_minutes", 60),
        storyboard_backend=config.get("storyboard_backend") or STORYBOARD_BACKEND,
        storyboard_model=config.get("storyboard_model"),
        storyboard=config.get("storyboard"),
        web_slides=config.get("web_slides", True),
        web_theme=config.get("web_theme", "dark"),
        web_fps=config.get("web_fps", FPS_DEFAULT),
        web_tokens_path=config.get("web_tokens_path"),
        grounding_pack=config.get("grounding_pack"),
        grounding_status=config.get("grounding_status"),
        web_style=config.get("web_style"),
        revision_base_narrations=config.get("revision_base_narrations"),
        video_template=config.get("video_template"),
    )
