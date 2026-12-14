# ADR-0006 - The IDE workbench: tasks, knowledge, projects and a full-screen chat inside the IDE

Status: accepted (2026-12-14)
Depends on: ADR-0001 (thin client), ADR-0004 (attachments, media, tasks, places, settings), ADR-0005 (diffs, navigation, one-click project)

## Context

**Conceptual.** A person who never opens the console still has to steer and follow a project: what is open, what is blocked, what was
decided and why, and where in the code a decision lives. The chat alone answers questions; it does not show the state. The IDE is where
that person already is, so the project's state belongs next to the chat, and every item of it must lead into the code in one click, the
way an IDE's own views do (problems, references, outline).

**Structural.** Everything needed is already served by the console, scoped per project, read-only:
`GET /v1/console/task-tracking/items?scope=project:<id>` (the project's KB board: initiatives, epics, tasks, with roll-ups),
`GET /v1/console/plugins/corvin-knowledge/graph?project=<id>` (entities and relations) and
`GET /v1/console/plugins/corvin-knowledge/doc/<uid>?project=<id>` (markdown, frontmatter, incoming and outgoing links).
Project templates, plan and create already exist (ADR-0003). No server change is needed, so no core ADR.

**Implementation.** Decisions below.

## Decisions

1. **One webview, four views.** A tab row under the header switches between Chat, Tasks, Knowledge and Projects. The chat keeps running
   (stream, voice, background tasks) while another view is shown; a dot on the Chat tab marks an answer that arrived meanwhile.
2. **The views read the console through the host's `api` relay only.** The allowlist grows by the three GET routes above, each with a
   validated project id (and a validated document key); nothing in these views writes. Moving a task stays a chat request or a console action
   (`kb task` is the state machine; a second writer is not added).
3. **Which project.** The views follow the project attached to the open chat; with none, the folder's project; the Projects view can show any
   registered project without attaching it.
4. **Tasks** show the board as initiative -> epic -> task with status counts, a progress bar per container, a filter (text, status) and
   the chat's own background tasks on top. A task opens in the reader.
5. **Knowledge** has a search over id and title, type filters and a graph. The graph is drawn on a canvas with a small force layout:
   the whole graph up to 250 nodes, otherwise the neighbourhood (two hops) of the selected entity, so a 2 000-entity base stays usable.
6. **The reader** renders an entity's markdown with the chat's own renderer, its status, its links in and out (each opens in the reader) and
   its `paths:` (each opens in the editor through `openAt`, which only resolves inside the open folders). "Open file" opens the entity's own
   Markdown file: the host resolves it under the registered project's knowledge-base folder only (the console's `repo_path`, type directory,
   file name, no `..`), so a crafted name cannot open anything else. "Ask in chat" fills the input with a reference to the entity.
7. **Ids in answers are links.** `ADR-NNNN`, `T-NNNN`, `E-NNN`, `CONCEPT-NNNN` and friends in an answer open the reader.
8. **Full screen.** A header button moves the chat into an editor tab and maximizes that editor group with the side bars hidden; pressed
   again, it restores the layout. In JetBrains the host does not advertise the capability yet and the button is hidden (`caps`).
9. **New project from a template** is reachable from the Projects view at any time (not only when no folder is open): name, template, and an
   optional parent folder chosen with the IDE's folder picker (`location`); the console plans, creates and the IDE opens it.

10. **A file named only by its name is found in the open folders.** The console shortens the file of every tool card (`Read`, `Edit`, `Write`)
    to its NAME (`_sanitize_tool_input`, a privacy rule of the core that stays as it is), so `limits.py` may be `src/auth/limits.py`. Both hosts
    look a bare name up in the open folders (build, VCS and tool folders skipped, at most 40 hits). When several files share the name and the change
    is known (a diff), only those that still hold it at the reported place are kept (the same check as the side-by-side view, `reverseApply`); of what
    is left the most recently changed file wins and the person is told. Nothing is invented: a name found nowhere is said, `..` is still refused.
11. **A folder in `paths:` is shown, not opened.** The view sends `revealPath`; the host resolves it by the same rules as `openAt` (inside the open
    folders, never `..`, never through a link) and selects it in the explorer / Project view.
12. **JetBrains has the same workbench.** The host answers `wbContext`, advertises `fullscreen`, `openKbFile` and `pickFolder`, maximizes the tool
    window with the IDE's own *Maximize Tool Window* action, opens a created project in a new window, and applies the same checks to a knowledge
    file as VS Code does (knowledge base and registered project folder, real paths).

## Consequences

- The host advertises what it can do in a `caps` message (`fullscreen`, `openKbFile`, `pickFolder`); a host that cannot do one leaves it out and the
  view hides that button.
- A change the console withholds because the file looks like a credential (`diff_withheld: "credential"`) has no diff to open; the card says why.
- A large graph costs one 1-2 MB read per refresh; the views read on open and on an explicit refresh, never on a timer.
- Not done here: moving tasks from the IDE, editing entities, the personal knowledge space (it needs the console's unlock).
