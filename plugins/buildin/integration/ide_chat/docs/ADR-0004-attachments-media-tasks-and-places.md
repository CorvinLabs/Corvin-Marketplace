# ADR-0004 - Attachments, media, background tasks and the places the chat opens

Status: accepted (2026-12-13), implements the operator's request that the IDE chat match the console chat
Depends on: ADR-0001 (the IDE is a thin client of the console), ADR-0003 (product flow)

## Context

**Conceptual.** The IDE chat must be the console chat in another window, not a lookalike. Four things the console chat does were missing:
attaching files and folders, showing what the assistant generates (images, audio, video, text), showing background work and tasks for every
chat, and a chat that can sit on either side bar. The rule that keeps the plugin small stays: the console decides, the plugin relays.

**Structural.** The page (a webview, shared by VS Code and JetBrains) holds no credentials and may not call any server: its
Content-Security-Policy is `default-src 'none'` and the console's session cookie lives in the host. So every byte moves through the host.
The console already offers everything needed (`POST /chat/sessions/{sid}/attachments`, `GET /chat/sessions/{sid}/workdir/<path>`,
`GET /chat/sessions/{sid}/tasks?view=summary`, the WebSocket events `artifact`, `voice`, `bg_status`); the console has no folder concept and no
"attach" field in a turn: its own page uploads files, then puts a fixed block in front of the message text.

**Implementation.** Decisions 1 to 5 below.

## Decisions

1. **Attachments are uploaded by the host; the message carries the console's own block.** The page only collects (picker request, drop,
   paste) and shows chips. The host reads files (a native picker, or Node's file system, or VS Code's file API for remote windows), uploads in
   groups of ten (the console's limit), and answers once per request with what the console stored. On send the host prepends
   `[Files in the session workdir - read them with the Read or Bash tool]` and one line `- attachments/<name> (<KB> KB, <mime>)` per file,
   in front of the editor context (the server looks for the block at the very start of the message). A slash command is never sent with
   attachments (the console dispatches a command only as the whole message); the chips wait for the next plain message.
2. **A folder is flattened on the client, as in the console** (`src/app.ts` -> `src__app.ts`), skipping `.git`, `node_modules`, `.venv`, `venv`,
   `__pycache__`, `.idea`, `.vscode`, `.gradle`; links are never followed; at most 200 files; 50 MB a file. Removing a chip only drops it from the
   next message (the console has no delete route for an attachment; the file stays in the chat's folder).
3. **Media is fetched by the host and shown from a blob URL.** The page asks `media {id, path}`, the host fetches the file with the cookie and
   answers base64; the page shows it as `<img>`, `<audio>`, `<video>` or a text excerpt (10 000 characters). The policy gains `img-src blob:`
   only. Small files load by themselves, larger ones on a click, files over 25 MB never (a **Save...** dialog copies any file to disk). PDF,
   HTML and office files are offered for saving, not rendered: no frame is allowed by the policy. Recorded voice summaries load when played.
4. **Tasks of every chat are read by the host, slowly.** The open chat every 3 s while it has running or queued tasks (20 s otherwise), every other
   chat every 20 s, one request at a time; a chat the console no longer knows is dropped; nothing is read while no view is visible. The open
   chat's result is posted at once, the overview of all chats after it, and only when something changed. The in-answer background state
   (`bg_status`) is rendered from the WebSocket as the console does.
5. **One chat is live in one place.** The left view, the right (secondary) view and an editor tab are separate webviews. Exactly one holds the
   connection; the one the person opens, or comes back to, takes it over (a reconnect of the same chat) and the others say where it went. The
   place a command opens is the setting `corvinos.chat.location`, chosen in the view's Settings area (there is no Move button). JetBrains keeps
   its tool window (the IDE moves tool windows natively).
6. **Management actions live in one Settings area, buttons are symbols.** One sliders button opens the area: where the chat opens, the project
   the chat works in, set up the open folder, delete the chat, open the console. The project is chosen per chat from every project of the
   console (or none); that choice is kept per chat and the automatic connection to the open folder's project never overrides it. The main area
   keeps symbols (each with a tooltip and an aria-label) for what is done all the time: new chat, voice summary, files, folder, microphone, send.

## Consequences

- The webview contract grows (`PROTOCOL.md`): `attachPick`, `attachData`, `media`, `saveMedia`, `cancelTask`, `moveChat`, and the replies
  `attached`, `mediaResult`, `tasks`; `send` carries `attachments`.
- A thin client cannot show a file larger than 25 MB inline; it can save it.
- Task counts of other chats are at most 20 s old.
- Not done: a server-side delete of an attachment (the console has none), PDF and HTML preview, a tenant-wide task stream (`WS /tasks/progress`).

## Proof

Webview in Chromium (`tests/webview-rich.test.mjs`), host modules with the real file system (`tests/host-attachments-tasks.test.mjs`), the client
against a running console (`tests/e2e-live-attachments.test.mjs`) and the whole flow inside a real VS Code against a console
(`vscode/test/suite.js`: the chat in an editor tab and in the right side bar, upload of a file and a folder, the outgoing message, the media fetch).
