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
2. **Only the editor tab may use the proxy (corrected 2026-12-14).** The first version said the proxy "does not widen" anything because any local process could log in
   directly. That was wrong for BROWSERS: a web page cannot use the console's credential-less login (the browser never sends the Strict cookie cross-site), but the proxy
   adds the cookie itself, so any website open in the person's browser could frame `http://127.0.0.1:<proxy port>/console/` and got the logged-in console
   (measured: an attacker page on another site saw "OPERATOR CONSOLE" and the proxy logged in for it). The rule now:
   - **Capability.** The proxy makes a random token at start (`crypto.randomBytes(24)`, base64url). Only the editor tab knows it: its iframe starts at
     `/__ide/enter?t=<token>&to=/console/`. That page sets the proxy's own cookie `corvin_ide_cap_<port>` (named after the proxy's port: a browser sends a cookie to every port of
     127.0.0.1, so the proxy accepts only its own name and ignores a capability under any other; `HttpOnly; Secure; SameSite=None; Partitioned; Path=/` - Chromium
     accepts `Secure` on `http://127.0.0.1`, a potentially trustworthy origin, and sends `SameSite=None` in the webview's cross-site iframe; `Partitioned` keeps it under the
     webview's top-level site only) and goes on with `location.replace`, so the next request is made by the proxy's own origin (a redirect would carry the webview's
     cross-site initiator). Every other request, WebSocket upgrades and the proxy's own `/__ide/*` paths included, needs that cookie; without it: 403, nothing reaches the
     console, nobody is logged in. The cookie is never forwarded to the console.
   - **No other site.** A request with `Sec-Fetch-Site: cross-site` or `same-site` (another port on 127.0.0.1 is the same site) is refused even WITH the cookie; only
     `/__ide/enter` with the right token is accepted from another site.
   - **frame-ancestors.** Every HTML answer (the refusals too) carries `Content-Security-Policy: frame-ancestors vscode-webview: vscode-file: https://*.vscode-cdn.net`,
     merged into the console's own CSP (its other directives kept; a `frame-ancestors` the console sets itself is kept as it is). `vscode-file:` is there because
     frame-ancestors checks every ancestor and VS Code desktop nests the webview's frames in the `vscode-file://` workbench. So even a leaked token does not let
     another site frame it.
   - **No CORS.** The console's `Access-Control-*` answers are not passed on.
   - **Lifetime.** The proxy ends when the console tab is closed and starts with a new token when it is opened again; a changed `corvinos.consoleUrl` closes the proxy to
     the old address and reloads the open tab through a new one (or closes the tab, with a message, when the new address does not answer).
   - Unchanged: 127.0.0.1 only, a loopback `Host` only (DNS rebinding: 421), no absolute-form or `//` request targets, a WebSocket only from the page it served, and
     only an `http` console on this computer is fronted.
3. **PyCharm: a tool window with a `JBCefBrowser`.** No proxy is needed. Links to other hosts open in the system browser; nothing stays in the window but loopback pages. A link or a new window goes
   out only after the person's own mouse click in the console (a key press does not count, and CEF's own gesture flag alone is not enough), and one
   click opens at most one outside page (`ConsoleTarget.Gesture`). A sub frame's own navigation never leaves the window: it loads only pages of this
   machine and inline content. A link with `target=_top` in a same-origin, non-sandboxed sub frame navigates the main frame, and CEF reports that as a
   main-frame navigation, so it is judged by the main-frame rule above: an outside address opens in the system browser only after the person's own
   click (seen in the 0.4.0 acceptance run in a real PyCharm; a page cannot do it without that click).
4. **The Console button opens it** (VS Code: an editor tab, one at a time; PyCharm: the tool window). The setting `corvinos.console.openIn` = `browser` (PyCharm: the same choice in its settings) opens the
   system browser instead. VS Code: the address is always the setting `corvinos.consoleUrl` (checked: on this machine), also while no chat is connected; before anything opens,
   the console's `/v1/console/healthz` is asked. A console that does not answer, or cannot be put through the proxy, is reported in a notification (visible without the chat view)
   and the browser is OFFERED ("Open in browser"), never opened blindly; an address that is not on this machine is reported and nothing opens.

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

`tests/console-proxy.test.mjs` (cookie jar, Strict cookie never given to the page, host and origin refusal, WebSocket both ways; the capability: every path refused without it,
the enter page and its cookie attributes, cross-site/same-site refused even with it, frame-ancestors merged into the console's CSP, no `Access-Control-*`, a new token per start; and
against a real console in Chromium: an attacker page on 127.0.0.2 framing the proxy gets nothing and nobody is logged in for it, before and after the webview logged in, even with the
leaked token, while the webview stand-in on localhost with the token gets the whole console), the real VS Code suite (the tab loads the console through the capability under the frame-ancestors above: 63 answered requests and a WebSocket, nothing refused, read from the
proxy's counters; the bare port answers 403; after an address change the tab loads again through a new proxy with a new token and the old port is closed; closing the tab ends the proxy), and the real PyCharm run (see the release notes). Colours: `tests/console-theme.test.mjs` (the mapping for five real IDE themes incl. high contrast with contrast ratios, and the real console
taking colours through the proxy while the IDE theme changes) and the suite's check that the console took the IDE's light or dark.
