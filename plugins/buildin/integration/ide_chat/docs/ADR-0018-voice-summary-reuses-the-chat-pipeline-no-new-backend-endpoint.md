# ADR-0018: Voice Summary reuses the chat pipeline - no new backend endpoint

Status: accepted (2026-12-20)

**Amendment (2026-12-21, v0.6.48):** this ADR's model/backend path is unchanged, but the AUDIO
delivery for the Generate button and the inline Q&A answer (already shipped since 0.6.29/0.6.30,
superseding the "handed to the ordinary chat view" stub described below) no longer goes through
`ChatController.speak()`. That method posts audio to the chat webview's own `<audio>` element and
falls back to the native OS player only once that webview reports a blocked autoplay - so it was
silent whenever the chat view was not the one currently resolved, which is the normal case while
the Voice Summary panel itself is open. `ChatController.speakStandalone(text)` fetches the same TTS
audio and plays it through the native player directly, with no webview round-trip; the panel's own
Generate button and its Q&A answers use it, the chat's own megaphone button still uses `speak()`
unchanged. See `vscode/CHANGELOG.md` 0.6.48.

## Context

Corvin-Knowledge CONCEPT-0149 asks for a "Voice Summary" of the active file or ADR, shown in the editor (CodeLens + a sidebar
view), profile-driven (`beginner` / `practitioner`), with a collapsed question field underneath. The concept's Abschnitt 4
(data flow) describes a dedicated backend endpoint that builds context server-side and calls the model through "the console's
existing engine/model selection", and its Abschnitt 7 (privacy) requires every path from the plugin to a model to go through the
console's existing gates (data classification, L34 flow guard) - never a second, parallel route.

CorvinOS already HAS exactly that gated, audited, model-routed path, used by every ordinary chat turn
(`core/console/corvin_console/chat_runtime.py`, reached from this plugin through `shared/client/corvin-client.mjs`'s
`CorvinClient` + `ChatConnection`). Building a second server-side endpoint that embeds file content into a prompt and calls a
model directly - the shape two existing, explicitly NOT-WIRED modules in CorvinOS take (`voice_summary_orchestration.py`,
`core/skills/phase2_llm_generator.py`; both call the Anthropic SDK directly, bypassing the L34 gate and the priced engine span,
and are flagged as such in their own docstrings) - would duplicate model routing and gate enforcement in a second place, with a
second chance to get it wrong.

## Decision

Voice Summary sends every summary and every question as an ordinary chat turn, through the SAME `CorvinClient` +
`ChatConnection` the visible chat view uses:

- The plugin opens one dedicated, hidden chat session per VS Code window ("Voice Summary"), created lazily on first use and
  reused for every file and every question afterwards (`vscode/src/voiceSummary.js::VoiceSummarySession`). It is a real session
  the console's `/v1/console/chat/sessions` API returns like any other (it does not appear pinned anywhere in the chat list UI;
  that is a presentation choice for a later iteration, not a different transport).
- The prompt is built client-side (`buildPrompt`): profile instructions (CONCEPT-0149 Abschnitt 2) + fixed level-2 Markdown
  headings per CONCEPT-0149 Abschnitt 5 (`CODE_HEADINGS` / `ADR_HEADINGS`) + the file content, truncated above ~60k characters
  with an explicit note (never a silent cut).
- No new backend route, no new audit event type, no own API key, no hardcoded model: this reuses chat_runtime's model
  resolution, its L34 data-flow gate and its existing chat audit trail outright, rather than re-implementing any part of them.
- The question field (CONCEPT-0149 Abschnitt 6) is, for this first iteration, a stub: a question is handed to the ordinary chat
  view (`ChatController.reveal`), not answered inline in the Voice Summary panel. A dedicated per-file conversation thread with an
  inline answer is left to a later iteration (see CONCEPT-0149's open questions).
- The cache (CONCEPT-0149 Abschnitt 4: content hash + path + profile + format version) lives in the extension host's process
  memory only (`VoiceSummaryCache`, bounded, LRU-ish eviction) - not server-side, and not shared across windows or tenants. This
  is a smaller claim than the concept's "Tenant-Bereich der Console" persistence; revisit once the feature has real usage data
  to justify a server-side cache (concept open question 6).

## Consequences

### Positive
- Zero new attack surface in the console backend for this feature; every compliance property the chat turn already has
  (audit, L34, model routing, tenant isolation) is inherited, not re-derived.
- The E2E test for this feature (`tests/e2e-voice-summary.test.mjs`) is the SAME shape as the existing live chat E2E test
  (`e2e-live-project.test.mjs`): real login, a real `ChatConnection`, real model turns - proven against a sandboxed console
  instance (not the operator's live one; see that test's header for the exact command).

### Negative / Trade-offs
- A Voice Summary turn is indistinguishable from an ordinary chat turn in the console's own accounting (no dedicated
  `voice_summary.*` audit event, no distinct cost attribution). Acceptable for an MVP; a later iteration that wants to report
  "N summaries generated" as its own metric will need either a dedicated session title convention (already present: "Voice
  Summary") read back by a reporting query, or a small, additive audit event emitted from the SAME turn path (never a parallel one).
- The hidden session counts against the console's per-tenant chat limit (50) like any other - a long-lived VS Code
  window plus several other chats could, in principle, contend for that limit. Not observed in testing; worth a note if it ever is.
- The hidden session is never deleted automatically while the extension host runs; it is deleted by `VoiceSummarySession.dispose()`
  only on deactivation. A crash of the extension host leaves one orphaned chat session behind - cosmetic (titled "Voice Summary"),
  not a compliance issue, but worth a cleanup pass if the orphan count becomes visible to operators.

### Alternatives considered
- **A new `/v1/console/files/voice-summary` backend endpoint.** Rejected for this MVP: it would need its own model-routing call,
  its own L34 gate check and its own audit event, duplicating `chat_runtime.py`'s existing, tested implementation of all three -
  exactly the anti-pattern already named (and explicitly disclaimed) in `voice_summary_orchestration.py` and
  `phase2_llm_generator.py`. Revisit once/if Voice Summary needs its own cost accounting or a server-side shared cache, which a
  plain chat turn cannot give it.
- **Injecting the request into the person's own visible chat session.** Rejected: every file open or profile switch would spam
  the person's real conversation with summary requests, unrelated to whatever they are actually discussing there.
