# ADR-0003 — The product flow: Claude Code, voice summary, project, commit

**Status:** accepted (2026-12-13) · plugin `integration/ide_chat` · core side: ADR-2344, ADR-2345 (Corvin-Knowledge)

## Context

A person installs the extension from a store and expects a working product: the chat, the spoken voice summary (the signature
feature), every slash command, and projects with knowledge base and tasks that run without errors in the console. Everything Corvin
writes is the company's and must be committed.

## Decision

- **Claude Code first.** The chat is a Claude Code session on the person's computer. The view checks `installed` and `loggedIn`
  (`claude --version`, `claude auth status`) and shows one action per gap: install (Anthropic's installer; since 0.6.1 without a second
  question, the row names the command - ADR-0006) and `claude auth login`, re-checked every 5 seconds for 15 minutes. Only the two booleans are read: `claude auth
  status` also prints an e-mail address and an organisation, which never leave the checking function.
- **Voice summary on by default** (`corvinos.voice.summary`, the **Voice summary** button). Every answer is spoken through the
  console's `/voice/tts`, which condenses it; the chat id is passed so the console keeps the audio with the chat.
- **Slash commands are the console's.** The view lists the console's own palette (pinned to it by a test), performs `/new` and `/stop`
  itself like the console's composer and sends every other command as typed. Context is never added to a text that starts with `/`.
- **Projects through the console's project API only.** One generic relay (`api`) with an allowlist per host: templates, plan, create,
  adopt, features, settings, health, repair. No delete, no "save" (it would commit the person's own work). The assistant wizard lives
  in the shared view: adopt, features of the template, and - on an explicit tick - `assistant_access: write` with `confirm: true`.
  The host attaches every chat it opens to the project of the open folder.
- **Commit what Corvin writes** is a console rule (ADR-2345), not plugin logic: after each turn, files the assistant wrote into the
  attached project are committed; the person's own edits never are.
- **Publishing from this repository** (no separate repository): tag `ide-chat-v<version>`, `.github/workflows/publish-ide-chat.yml`,
  environment approval. `docs/PUBLISHING.md` has the account steps only a person can do.

## Consequences

- The plugin needs a CorvinOS console with ADR-2345 for the automatic commit; with an older console everything else works and files
  the assistant writes are committed by it as the project rules tell it to, or by Save.
- A folder that is not a git repository gets its knowledge base committed by the engine, nothing else.
- The extension runs on the UI side (`extensionKind: ["ui"]`): in a remote window it still reaches the local console and microphone.

## Alternatives considered

- Doing the commit in the plugin: no benefit for the web console, git logic twice. Rejected.
- Offering "Save" as the commit button: commits everything including unrelated work. Rejected.
- Bundling Claude Code and CorvinOS inside the extension: both stores forbid installing software silently, and both change fast.
