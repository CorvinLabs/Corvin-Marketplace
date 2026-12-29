# ADR-0015 - A wrong-language voice is explained once, and the accented model goes last

Status: accepted (2026-12-17) · plugin `integration/ide_chat` 0.6.9 (VS Code; the JetBrains host does not show the notice yet)
Depends on: ADR-0011 (the plugin installs CorvinOS itself)
Related: the console's voice chain (`corvin_operator/voice/scripts/say.py`, `tts_voice_table.py`; CorvinOS `docs/claude-ref/layer-voice-ldd.md`)

## Context

**Conceptual.** After a fresh install on Windows a German answer was read with an English accent. The language decision was right in every case that could be
measured (the console resolves the answer's language first, whatever the profile pin or the IDE language says: `X-Corvin-Lang: de`). The defect is one level
lower, in WHICH VOICE speaks the language. Two chains lead to an English-accented German voice: (1) an OpenAI key whose project cannot use `gpt-4o-mini-tts`
(HTTP 400/404) falls back to `tts-1`, which takes no accent hint and has English-native voices; (2) the online voice is unreachable and no offline voice of
the language is installed, so an offline voice of ANOTHER language (English) reads it. Nothing told the person why, and the plugin could not tell either.

**Structural.** The fix has two owners. The console owns the chain: an accented model must not come before a native voice, and it must say which tiers it
passed over (`X-Corvin-TTS-Skipped`). The plugin owns the person: it must notice a voice that does not match the language and say so, with the console's reason,
instead of leaving a defect that sounds like a bug in the plugin.

**Implementation.** Console (CorvinOS): `tts_voice_table.defers_to_native`, `say.py` (a late pass for the accented model, the one-hour refusal marker, the
offline-voice prefetch), `routes/voice.py` (`_say_skips`, the in-process tier). Plugin: `shared/client/voice-check.mjs` (pure), `corvin-client.mjs` (`tts()` returns
`voice`), `vscode/src/extension.js` (`noteVoice`), `shared/webview/chat.js` (`voiceNotice`).

## Decision

1. **The accented model goes last.** For a language with a native edge voice, an OpenAI model without the `instructions` accent hint (the `tts-1` family) is used only
   after edge and an offline voice of that language, before an offline voice of another language. A model the operator pinned, and a pinned provider, are never stepped
   aside. English is never accented.
2. **The console says why.** `X-Corvin-TTS-Skipped` lists the tiers passed over in a closed vocabulary; the provider, voice, model and last-resort headers already existed.
3. **The plugin judges the voice, not the language.** `assess({lang, voice})` flags (a) the console's own last-resort marker, (b) a voice whose NAME carries another language
   (`en-US-AriaNeural`, `en_US-lessac-medium`) and (c) an OpenAI model without accent control for a language but English. Everything else, and an older console that
   sends no header, is silent.
4. **Once per language and kind, never a block.** The audio still plays. The explanation is one muted line in the chat and is told once per language and kind per window.
5. **The plugin cannot repair the voice.** It does not pin a provider or retry; it names the cause and the action (reach the internet, set up a voice under Settings > Voice).

## Consequences

- A person on a machine with such a key hears the native German voice, not the English-accented one, and learns the cause when none is available.
- With the current console (no `X-Corvin-TTS-Skipped`) the notice still works from provider, voice and model; the reason sentence is then missing.
- Not done (named, not hidden): the JetBrains host does not show the notice; the plugin has no "fix it" button; the Windows-only root cause of the original report was not
  reproduced on Windows (the chain was reproduced on Linux with stand-ins for the paid and networked tiers, see Evidence).

## Must NOT do

- Tell a person about a voice twice for the same language and kind, or block or delay the summary for a notice.
- Guess a reason: an unknown skip token is silent.
- Put the spoken text or a key into a notice or a header.

## Evidence

- CorvinOS `core/console/tests/test_voice_accent_fallback_e2e.py` (the real `say.py` subprocess with stand-in SDKs: native voice first, the accented model back after
  edge, pinned model and provider untouched, the refusal marker, the prefetch, the header on the real route) and the adjusted
  `test_voice_summary_native_language_e2e.py`.
- Plugin: `tests/voice-check.test.mjs`, `tests/host-attachments-tasks.test.mjs` (once per language and kind; a failing check never costs the summary),
  `tests/webview-audio.test.mjs` (the line in a real Chromium).
- A real console (sandbox) with the real plugin client and stand-in SDKs: a key without `gpt-4o-mini-tts` and a reachable online voice -> `say.py:edge`,
  `de-DE-KatjaNeural`, `tts-1` never asked; online voice unreachable and no offline voice -> the accented `tts-1` last, `X-Corvin-TTS-Skipped:
  openai=accent_deferred;edge=TimeoutError;piper=no_model`, and the notice names the cause.
