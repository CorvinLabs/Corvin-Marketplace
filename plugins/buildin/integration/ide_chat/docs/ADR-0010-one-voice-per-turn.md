# ADR-0010 - One voice per turn: the client that sent the turn speaks it

Status: accepted (2026-12-15). Decision record: Corvin-Knowledge ADR-2349 (`kb show ADR-2349`).

**Amendment (2026-12-26, 0.6.108): every summary has a player, and a watcher asks too.**

- The view asks for the summary of every answer that finishes in it. A turn it did not send is asked with `origin: false`, so the console's
  rule above decides. Before, only the view that sent the turn asked: a chat opened again while the answer ran stayed silent. The host
  announces `voiceClaims: true` in `state`; without it, without a turn id, or with a console that has no claims, a watcher stays silent.
- The summary is made from the closing `result.text`. The console files the recording under a hash of that text; narration before a tool
  call made another hash, and the recording was not found again (115 of 148 recordings on one installation).
- The player is shown open, under its answer, when the audio arrives; playing it is a second step. Outdated, muted and held summaries are
  shown without being played. The element that plays IS the player; a history reload puts it back, also while it plays.
- The `voice` event names its `turn_id`, so a recording lands under the answer it was made for. `voice_recap` announces a finished task's
  voice summary: it is shown where the answer has no player, and played when speaking that answer failed here.
- An answer that ended while the connection was lost is asked for from the reloaded record.
- Who sounds: the player in the chat, wherever the view may start audio. A view nobody has clicked into since it opened may not, not even
  muted (measured in VS Code); there the host speaks and the player is its remote control: it runs along and has a Stop button, and the
  first click or drag on it hands the sound over to the player.
- Histories are read with `voice_recaps=true`: an answer without its own recording brings its task's voice summary.

## Context

A chat's finished answer is spoken by every client of that chat with Voice on: this plugin's chat, the console tab on the same
chat, and the console inside the editor tab. Measured with a real console: two plays and two syntheses for one turn.

## Decision

- The console arbitrates. `POST /v1/console/voice/tts` takes `turn_id` (the `result.turn_id` of the turn) and `origin` (this client sent
  the turn). The first request per turn is synthesised; later ones get `204` with `X-Corvin-Voice-Owner: other`.
- This plugin sends `origin: true` for the summaries of turns it asked (the `turn_started` / `result` events name the turn).
- A client that did not send the turn is refused while the sender is connected; if the sender left, the first watcher with Voice on speaks.
- A refused summary shows no audio and no error; the transcript and the player of the turn are shown by everybody.
- A muted sender (`voiceOut` off) does not own the voice.

## Consequences

- `shared/client/corvin-client.mjs` `tts(text, lang, sid, claim)` returns `null` for a refused summary.
- An older console ignores the new fields and speaks as before (no regression).
- Tests: `tests/e2e-voice-single-owner.test.mjs` (two real clients against a sandbox console: `CORVIN_URL`, `VOICE_SB_SYNTH_LOG`).
