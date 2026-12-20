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
    });
  }

  for (const b of rating.querySelectorAll("button[data-rating]")) {
    b.addEventListener("click", () => {
      if (!lastRun) return;
      post({ type: "rate", plugin: win && win.plugin_id, run_id: lastRun.run_id, skill: lastRun.skill, rating: Number(b.dataset.rating) });
      rating.hidden = true;
      say("Thanks - the rating teaches this window what helps.", "ok");
    });
  }

  window.addEventListener("message", (ev) => {
    const m = ev.data || {};
    if (m.type === "surface" && m.window) show(m.window);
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
