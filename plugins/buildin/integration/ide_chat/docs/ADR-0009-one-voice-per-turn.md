# ADR-0009 - One voice per turn: the client that sent the turn speaks it

Status: accepted (2026-12-15). Decision record: Corvin-Knowledge ADR-2349 (`kb show ADR-2349`).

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
