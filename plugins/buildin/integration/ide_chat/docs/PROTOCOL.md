# IDE Chat protocol

## Console API used (CorvinOS, unchanged)

| Call | Purpose |
|---|---|
| `GET /v1/console/auth/local-login` (no redirect follow) | Session cookie `corvin_console_sid` from the 302; loopback peer and Host only |
| `GET /v1/console/auth/whoami` | `csrf_token`, `tenant_id` |
| `GET/POST /v1/console/chat/sessions`, `PATCH/DELETE …/{sid}` | List, create (`{title}`), rename, delete chats |
| `GET …/{sid}/turns?limit=` | History: `turns[].role`, `parts[]` (`kind: text|tool`) |
| `WS …/{sid}/stream` (Cookie header) | Send `{type:user,text,voice_on}`, `{type:cancel}`, `{type:ping}`; receive `ready`, `delta`, `tool_use`, `tool_diff`, `result`, `error`, `notice`, `info`, `btw_status`, `artifact`, `done`, `pong`. Close 4401 = session expired (log in again), 4404 = chat gone |
| `POST …/{sid}/btw` `{instruction, via}` | Note to the running answer |
| `POST /v1/console/voice/transcribe` (multipart `audio`, `lang`) | Speech to text |
| `POST /v1/console/voice/tts` `{text, lang}` | Text to speech (audio body); the console condenses long text |
| `GET /v1/console/healthz` | Poll while installing or starting |
| `GET /v1/console/voice/status`, `GET /v1/console/setup/status` | Readiness of speech engines |
| `GET /v1/console/projects`, `/projects/templates`, `/projects/{id}`, `/{id}/health` | Is this folder a Corvin project, which templates exist |
| `POST /projects/plan`, `POST /projects`, `POST /projects/adopt`, `POST /{id}/repair`, `PUT /{id}/features`, `PUT /{id}/settings` | Set a project up (`settings` with `assistant_access: write` needs `confirm: true`) |
| `POST /projects/{id}/attach {session_id}` | Connect a chat to the project: the assistant then sees its rules and, with write access, its files |
| `POST /v1/console/voice/tts {text, lang, sid}` | The voice summary; `sid` makes the console keep the audio with the chat |

Every mutating call carries `x-csrf-token`. The Java client forces HTTP/1.1: the JDK's default h2c
upgrade makes the console answer 400 to a POST with a body.

**Chat limit.** The console keeps at most 50 chats per tenant; creating one at the limit permanently
deletes the oldest chat. The clients therefore create a chat on their own only below 45 chats (several
windows starting together stay below the limit) and otherwise open the most recent one. At the limit,
**New** asks first: the console then deletes its least recently used chat that is not answering
right now (it skips running turns, which the clients cannot see for other windows); the dialog names
the most likely one. Remaining edge: several clients creating at the very same
moment at the limit can still make the console evict a chat; only an atomic "create if there is room"
in the console closes that. The live test suites refuse to run when a test
chat could evict a real one, and never use a chat that existed before the run.

Editor context travels inside the user text, in front of the question:

```
<ide-context>
Active file: src/a.py (python)
Selected text lines 3-9:
```python
…
```
Open editors: src/a.py, README.md
</ide-context>

<question>
```

The selection fence is longer than any backtick run inside the selection; single-line fields have
their line breaks removed; the selection is capped at 20 000 characters and the list at 20 files.

## Host ↔ view messages

View → host (setup and projects): `checkSetup`, `fix {id}` (`claude_install`, `claude_login`, `allow_write`), `api {id, method, path,
body}` (a relay for the console's project and status routes; the host refuses everything outside a fixed allowlist, see
`isAllowedApi`), `projectDone`, `openFolder {path}`.

Host → view (setup and projects): `readiness {items:[{id, label, state ok|warn|todo, detail, action:{id,label}}], workspace:{name,
path}}`, `apiResult {id, ok, data | error:{message, detail:{message, reason_class}}}`, `wizard` (open the project assistant).

View → host: `ready`, `send {text, includeContext}`, `cancel`, `btw {text}`, `newChat`,
`switchChat {sid}`, `deleteChat {sid}`, `refreshChats`, `recordStart`, `recordStop`,
`setVoiceOut {on}`, `setContext {on}`, `speak {text}`, `copy {text}`, `insert {text}`,
`openLink {url}`, `openConsole`, `retry`, `installCorvin`, `startCorvin`.

Host → view: `state {conn, sid, sessions, recording, transcribing, voiceOut, voiceIn,
includeContext, setup}`, `history {turns}`, `event {event}`, `transcript {text, autoSend}`,
`audio {mime, base64}`, `context {file, selectionLines}`, `prefill {text}`, `error {message}`,
`info {message}`.

VS Code delivers these with `postMessage`; JetBrains injects `window.corvinHostPost(json)`
(JBCefJSQuery) and dispatches `MessageEvent`s into the page. Both hosts validate every field.
