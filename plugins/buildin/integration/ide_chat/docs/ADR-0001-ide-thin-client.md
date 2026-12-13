# ADR-0001 — IDE clients are thin clients of the local console chat

**Status:** accepted (2026-12-13) · plugin `integration/ide_chat`

## Context

The operator wants the CorvinOS chat, with voice, inside VS Code and PyCharm. CorvinOS already has a
complete chat runtime behind the console (`routes/chat.py`, `routes/voice.py`): sessions, a streaming
WebSocket, `/btw`, history, speech in and out, all gates (L10, L34, L35, L44) and the audit chain.

## Decision

- **Conceptual:** the IDE shows the console chat; the server owns every decision. A plugin never
  calls a model, never runs a tool and never stores a credential.
- **Structural:** one chat view (`shared/webview`) for both IDEs; per IDE a small host that supplies
  editor context, the microphone, clipboard/insert and link opening. The console API is used as it
  is: no new core route, no new wire field (editor context is folded into the user text).
- **Implementation:** loopback-only console URL; localhost login (cookie + CSRF) like the browser;
  reconnect with backoff, re-login on 4401, a new chat on 4404; recording in the host (VS Code
  webviews cannot open the microphone): `arecord`/`ffmpeg` in VS Code, Java Sound in JetBrains.
  JetBrains: plain Java against the platform API, built without Gradle (`build.sh`), since-build 263
  because JCEF became the separate bundled plugin `com.intellij.modules.jcef` there.

## Consequences

- Tool calls run with the console chat's permission mode; the IDE shows each call and its diff but
  has no approval step of its own, because the console chat has none (headless CLI). A real
  approve/deny round trip needs a core protocol (an ADR in Corvin-Knowledge) and would then reach
  both IDEs through the shared view.
- Only a console on the same machine works. Remote development (SSH, containers) needs a token
  login in the console first.
- JetBrains IDEs before 2026.3 are not supported.
- The console's 50-chat limit deletes the oldest chat on create. The clients never create silently
  at the limit (no unasked create from 45 chats on, confirmation naming the likely victim on **New**; the
  console picks it and spares chats with a running turn). Concurrent creates by several clients at the very limit can still evict a chat; closing
  that needs an atomic create in the console (a core change, not made here). Learned the hard way: an early
  test run evicted three of the operator's chats (2026-12-13).

## Alternatives considered

- Each IDE with its own native UI (Swing / VS Code webview) — two UIs to keep in step; rejected.
- The view talking to the console directly from the browser context — the webview origin is not the
  console's, so the session cookie cannot be sent; rejected.
- A new token API in the core for IDE clients — not needed for local use; deferred.
