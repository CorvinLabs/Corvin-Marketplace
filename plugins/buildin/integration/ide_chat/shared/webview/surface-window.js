// The page of one Corvin plugin window in the IDE (CONCEPT-0152, ADR-2365; T-0661). It draws what the host hands it (a `spec` with
// surface-spec.js, or a host tool such as the sketch) and sends back only intents: `invoke` (a button), `rate` (a rating of the last
// run). It holds no credentials and calls nothing itself; the host relays to the console. Message contract: docs/PROTOCOL.md.
(function () {
  "use strict";
  const vscode = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : { postMessage() {} };
  const post = (m) => vscode.postMessage(m);
  const $ = (id) => document.getElementById(id);
  const host = $("surface-host");
  const status = $("surface-status");
  const rating = $("surface-rating");
  let win = null;
  let mounted = null;
  let lastRun = null;

  function say(text, tone) {
    status.textContent = text || "";
    status.className = `surface-status tone-${tone || "info"}`;
    status.hidden = !text;
  }

  function specOf(w) {
    if (w.content && w.content.kind === "spec") return w.content.spec;
    // a whole-window tool: the tool, then one button per declared action
    return { sections: [{ type: "tool", tool: w.content && w.content.tool, id: "value" },
      ...(w.actions || []).map((a) => ({ type: "button", action: a.id, label: a.label || a.id }))] };
  }

  function show(w) {
    // the host sends an open window's description again on every list refresh (a reconnect, a new window elsewhere): an unchanged
    // window keeps what is typed and drawn in it - redrawing would wipe the person's (or Corvin's) input
    const same = (a, b) => JSON.stringify([a.content, a.actions, a.title]) === JSON.stringify([b.content, b.actions, b.title]);
    if (mounted && win && win.plugin_id === w.plugin_id && same(win, w)) { win = w; return; }
    win = w;
    lastRun = null;
    rating.hidden = true;
    say("");
    if (mounted) mounted.destroy();
    host.textContent = "";
    document.title = w.title || "Corvin window";
    $("surface-title").textContent = w.title || "";
    mounted = window.CorvinSurfaceSpec.mount(host, specOf(w), {
      tools: { sketch: window.CorvinDrawingCanvas },
      onInvoke: ({ action, values }) => {
        say("Sending...", "info");
        post({ type: "invoke", plugin: w.plugin_id, action, values });
      },
      onControl: (text) => say(text, "info"),        // "Corvin filled ..." - the person sees what Corvin did (ADR-2367)
    });
  }

  /** The host relays one element operation the person allowed (ADR-2367); the page answers what really happened. */
  async function onControl(m) {
    const id = String(m.id || "");
    try {
      if (!mounted) throw new Error("the window is not drawn yet");
      const result = await mounted.control(String(m.op || ""), m.args || {});
      post({ type: "controlResult", id, ok: true, result });
    } catch (e) {
      post({ type: "controlResult", id, ok: false, error: String((e && e.message) || e).slice(0, 300) });
    }
  }

  for (const b of rating.querySelectorAll("button[data-rating]")) {
    b.addEventListener("click", () => {
      if (!lastRun) return;
      post({ type: "rate", plugin: win && win.plugin_id, run_id: lastRun.run_id, skill: lastRun.skill, rating: Number(b.dataset.rating) });
      rating.hidden = true;
      say("Thanks - the rating teaches this window what helps.", "ok");
    });
  }

  document.addEventListener("click", (e) => {
    const a = e.target.closest ? e.target.closest("a.md-link") : null;
    if (!a) return;
    e.preventDefault();
    const m = a.dataset.kbid ? { type: "openRef", ref: a.dataset.kbid } : window.CorvinMarkdown.linkMessage(a);
    if (m) post(m);
  });

  window.addEventListener("message", (ev) => {
    const m = ev.data || {};
    if (m.type === "surface" && m.window) show(m.window);
    else if (m.type === "control") onControl(m);
    else if (m.type === "invokeResult") {
      if (!m.ok) { say(m.error || "The window's action failed.", "error"); return; }
      say(m.kind === "chat_prompt" ? "The message is in the chat box - check it and press Enter to send." : "Done.", "ok");
      if (m.run_id && m.learning_skill) {
        lastRun = { run_id: m.run_id, skill: m.learning_skill };
        rating.hidden = false;
      }
    } else if (m.type === "offline") say("CorvinOS is not reachable - this window shows its last state.", "warn");
    else if (m.type === "error") say(m.message || "Something went wrong.", "error");
  });
  post({ type: "ready" });
})();
