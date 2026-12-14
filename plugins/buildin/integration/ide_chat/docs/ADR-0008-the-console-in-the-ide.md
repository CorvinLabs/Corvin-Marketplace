# ADR-0008 - The whole console in the IDE: an editor tab (VS Code) and a tool window (PyCharm)

Status: accepted (2026-12-14), extends ADR-0001 and ADR-0006

## Context

**Conceptual.** The console has about eighty pages and the plugins cannot port them one by one without end. The fastest way to "every console feature works
in the IDE" is to show the real console there. Panels that are used all day (chat, tasks, knowledge, projects) stay native; the rest is the console itself.

**Structural.** The console's session cookie is `SameSite=Strict` (`routes/auth_routes.py`). A VS Code webview is a different site from `http://127.0.0.1:<port>`, so an iframe
of the console inside it never sends the cookie and stays at "Loading..." (measured: `tests/console-proxy.test.mjs`, last test). The console sends no frame-blocking headers, so
framing itself is allowed. A JetBrains tool window with a JCEF browser loads the console as an ordinary top-level page (first party).

**Implementation.** Decisions 1 to 4.

## Decisions

1. **VS Code: a loopback pass-through, `vscode/src/console-proxy.js`.** The extension host serves the console through a proxy on `127.0.0.1:<random port>` and the editor tab shows it in an
   iframe. The proxy keeps the console's cookies itself (a jar in the host process, never in the page), strips `Set-Cookie` from what the page receives and adds the jar to every request,
   WebSocket upgrades included. The console still decides login, CSRF and audit; no request is changed except cookies and hop-by-hop headers.
2. **What it does not widen.** The console already hands a credential-less session to any process on this computer (local-login, loopback peer and loopback host only). A process that can reach the
   proxy could log in directly anyway. The proxy still binds 127.0.0.1 only, answers only a loopback `Host` (DNS rebinding gets nothing: 421), refuses absolute-form and `//` request targets,
   refuses a WebSocket whose `Origin` is not the page it served, and refuses to front a console that is not `http` on this computer.
3. **PyCharm: a tool window with a `JBCefBrowser`.** No proxy is needed. Links to other hosts open in the system browser; nothing stays in the window but loopback pages.
4. **The Console button opens it** (VS Code: an editor tab, one at a time; PyCharm: the tool window). The setting `corvinos.console.openIn` = `browser` (PyCharm: the same choice in its settings) opens the
   system browser instead. A console that is not reachable, or not on this computer, always uses the browser.

5. **The console wears the IDE's colours.** The console draws from HSL design tokens and a `data-theme`; `shared/client/console-theme.cjs` maps the IDE's colours (background, foreground,
   muted, border, accent, accent text, error, input) to those tokens and sets them on `<html>` (inline, so they beat the stylesheet): light or dark follows the IDE's background, an accent
   text is chosen for contrast, a translucent border is flattened, data colours (`--viz-*`) are never touched. VS Code: the editor tab's page sends its own `--vscode-*` colours to the console
   (the proxy serves the bridge and adds one script tag to the console's HTML shell); PyCharm: the tool window runs the same file and passes colours from the same sources as the chat view. A change
   of the IDE theme while the console is open is applied at once (VS Code: a mutation observer in the tab page; PyCharm: a `LafManagerListener`). The chat view follows a live change too (`themeVars`).
   The console's font stays its own.

## Consequences

- Every console page and every plugin panel works in the IDE with its real behaviour, today and later.
- The console is built for a wide page: in a narrow side bar it is tight. The editor tab is the intended place; the native views stay for narrow use.
- Remote windows: the proxy port is forwarded with `asExternalUri`; this is not yet exercised in a real remote window.
- Pages that write credentials, licence or installations stay as secure as the console is; they are not new surface, but this ADR does not review them.

## Proof

`tests/console-proxy.test.mjs` (cookie jar, Strict cookie never given to the page, host and origin refusal, WebSocket both ways, and against a real console: logged out directly, fully
working through the proxy from a page of another site), the real VS Code suite (the tab loads the console: 63 answered requests and a WebSocket, read from the proxy's counters), and the real PyCharm run (see the release notes). Colours: `tests/console-theme.test.mjs` (the mapping for five real IDE themes incl. high contrast with contrast ratios, and the real console
taking colours through the proxy while the IDE theme changes) and the suite's check that the console took the IDE's light or dark.
