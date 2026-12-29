# Knowledge Graph — release notes

## 1.4.7 (2026-12-29)

- A knowledge base whose creation was interrupted (power cut, full disk) is finished or built again instead of being refused for good.
- Sync uses the configured remote and stops when the fetch failed. On Windows it finds git's own files.

## 1.4.6 (2026-12-17) - closing work that was delivered before its task was started

- `kb task T done --retroactive --reason R --evidence ...` closes a code task that was NEVER started, directly from `open`. For a human
  only (a named actor, not an agent), with a reason, and with evidence that is not older than the task. Everything else of the done
  evidence stays required. The closure is marked (`done_evidence.retroactive`, `retroactive_reason`, an audit record with no invented
  start). Corvin-Knowledge ADR-2356.

## 1.4.5 (2026-12-03) - the audit log is read again when hard-linked

- 1.4.4 also refused a hard-linked `kb/audit.jsonl`. That blinded every reader of the log - including the autonomy
  budgets and circuit breakers - while writes kept landing, so a hard-link backup (`cp -al`) let agent limits fail
  open. Only the team register refuses a hard link now (Corvin-Knowledge 1b14e4a5).

## 1.4.4 (2026-12-03) - hard links

- A team register or audit log that is hard-linked to another file is never read (it could be another knowledge
  base's), like a symlinked one already was.

## 1.4.3 (2026-12-03) - robustness of history and week

- `kb history` / `kb week` never read `kb/audit.jsonl` through a symlink, and a malformed line (a bare number, a
  list where an id belongs) no longer crashes them; member ids and logins are matched in full (Corvin-Knowledge 7d61b4a7).

## 1.4.2 (2026-12-03) - review fixes, and two limits stated plainly

- A member is never assignee and collaborator of the same item at once; an `assignee:` written by hand as a list is
  reported by `kb check` (W03) and never shown as text on the board (Corvin-Knowledge 69606baa).
- **Erase and git history:** `kb member erase` removes the login and name from the CURRENT register. The register's
  own git history (`kb/_meta/members.yaml`, pushed to every clone of a shared knowledge base) still holds them; a full
  erasure from history is a rewrite of that one file. Work items and the audit log hold ids only.
- **"verified" is a flag, not a proof:** the console sets it after asking GitHub who a token belongs to, but anyone
  with write access to the knowledge base can also set it with `kb member verify` (audited with its actor).

## 1.4.1 (2026-12-03) - review fixes for team members

- `kb week` no longer credits the previous assignee for a task that was started and handed over in the same
  second (Corvin-Knowledge bdd7443b).
- **Upgrade note for 1.4.x:** once a knowledge base runs this engine, the console's projection replaces an assignee
  that was set on a knowledge-base card directly on the board with the knowledge base's own (cleared where the item
  has none). The old value stays readable in the card's history; re-assign the card in its drawer. 1.4.0's notes said
  "nothing else to do" - that missed this.

## 1.4.0 (2026-12-03) - team members, assignment, history and the week view

The kb engine (Corvin-Knowledge 9b7f4a6d, ADR-2337) now knows who works on what:

- `kb member add|list|verify|unverify|deactivate|activate|erase` keeps the knowledge base's team register in
  `kb/_meta/members.yaml`. Work items store the member id (`assignee: M-0007`), never the GitHub login.
- `kb assign REF WHO|-` / `kb new ... --assignee WHO` set the assignee and collaborators of an initiative, epic
  or task; `kb history REF` lists who changed what; `kb week --week YYYY-Www` derives who worked on which task.
- `kb member erase` removes a login from the current register; items keep the id and read "former member".
- The console uses it for the Team view, the assignee picker and the change timeline of a card (CorvinOS).
- The engine carries the windows-binary-io patch upstream now, so this plugin, Corvin-Knowledge and the
  CorvinOS path-gate pin are the same bytes again (until 1.3.0 the plugin shipped a different kb.py than the
  one pinned, so an agent session could not run its own tenant KB's kb.py).

Existing installs get the new engine when the plugin is updated: the next projector tick refreshes the tenant
knowledge base's engine (`kb.tenant_upgraded`). Nothing else to do.

## 1.3.0 (2026-11-03) — the tenant knowledge base works on Windows and on multi-tenant installs

Until 1.2.0 a fresh Windows install never got its knowledge base, and no install with more than one
tenant ever loaded the plugin. Fixed:

* **CRLF checkout refused the engine.** Git for Windows (`core.autocrlf=true`) checks the vendored
  engine out with CRLF, its sha256 no longer matched `ENGINE.json`, and `kb_init.py` refused to install
  "a modified engine" — every tick, on every Windows install. `kb_init.py` now verifies the committed
  (LF) form, always installs LF bytes (byte-identical to the CorvinOS path-gate pin), writes the
  template LF, ships a `.gitattributes` (`eol=lf`) into every tenant KB, and normalises a CRLF engine
  in an existing KB without an empty commit. The plugin directory pins `eol=lf` for the engine too.
* **The engine corrupted `.git/index` on Windows.** `os.open()` is text mode on Windows: the index kb
  swaps in was written with `\n` → `\r\n` (the next write was refused as "unmerged paths") and the
  `index.lock` body never matched its own pattern, so the lock was never released. Every raw fd is now
  opened `O_BINARY`; audit lines are written LF; `kb/graph/*.jsonl` is UTF-8 + LF (non-ASCII titles).
  `ENGINE.json` records this as `local_patch` on top of Corvin-Knowledge `133f985` — Corvin-Knowledge
  must carry the same change before the next `vendor_kb_engine.py` run.
* **Refused a provider slot on multi-tenant installs.** As `plugin_type: context_retriever` the loader
  treated the plugin as a process-wide provider (CorvinOS ADR-0250) and refused it
  (`multi_tenant_provider_slot`) as soon as a second tenant directory existed. It takes no slot: it is
  now a `web_surface`, like CorvinTV.

CorvinOS side (same day): the standalone console host (every Windows install, `corvinos-serve`) now
starts the board projector at all; the KB binding, the Tasks board, the Knowledge Graph panel, Quality
Gates and the path-gate pin are per tenant; the ADR/Concept gate skills name the tenant's own `kb.py`.
`default_plugins.yaml` requires 1.3.0.

Version: `plugin.json`, `plugin.yaml`, `provider.py` and the four `index/plugins.json` blocks.

## 1.2.0 (2026-10-17)

First-party buildin plugin, installed and enabled at first boot without a consent step (ADR-2265).
