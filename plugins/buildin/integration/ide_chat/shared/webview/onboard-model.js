// What the chat view shows while CorvinOS is set up, which connections it names once it runs, and which projects the chat can be
// attached to. Pure functions, no DOM: chat.js, onboard.js and workbench.js draw what this returns, and tests/onboard-model.test.mjs
// loads this file on its own (node --test). The hosts (VS Code, JetBrains) only send facts; every sentence the person reads is made here.
(function (root) {
  "use strict";

  const STEPS = [
    { id: "check", label: "Check this computer" },
    { id: "download", label: "Download CorvinOS" },
    { id: "install", label: "Install CorvinOS" },
    { id: "start", label: "Start the console" },
    { id: "connect", label: "Connect the chat" },
  ];

  /** "4 s", "2 min 05 s", "1 h 03 min". */
  function formatElapsed(ms) {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ${String(s % 60).padStart(2, "0")} s`;
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
  }

  const str = (v) => (typeof v === "string" ? v : "");

  /**
   * The onboarding view: null when there is nothing to show (connected and no setup ran in this view).
   * @param {object} a
   * @param {object|null} a.setup    the host's setup facts (state.setup): canStart, canInstall, busy, place, hint, startedAt, auto, terminal,
   *                                 platform, target, progress { checkout, serve, consoleUp }, autoInstall (the automatic setup is on:
   *                                 the host starts or installs CorvinOS by itself and tries again by itself, docs/ADR-0011 - the card shows states, never a Retry button),
   *                                 needsConsent (the host waits for the person's yes: untrusted folder, remote window), nextAttemptAt (ms: the
   *                                 host's next automatic attempt)
   * @param {string} a.conn          connecting | connected | reconnecting | offline | gone
   * @param {number} a.now           ms
   * @param {boolean} a.ran          this view saw a start or an install running (so "connecting" and "connected" finish the steps)
   */
  function onboardingView({ setup = null, conn = "connecting", now = Date.now(), ran = false, connectError = "", consoleUi } = {}) {
    const s = setup && typeof setup === "object" ? setup : null;
    const offline = conn === "offline";
    // What the host found out about the console's web interface (state.consoleUi, see shared/client/console-ready.mjs): undefined / null = the host
    // does not report it, or has not asked yet; { state: ready | ui_unavailable | down, kind, status, reason, next } = asked.
    const ui = consoleUi && typeof consoleUi === "object" ? consoleUi : null;
    const runBusy = !!(s && (s.busy === "installing" || s.busy === "starting" || s.busy === "confirming"));
    // A console that answers but does not serve its page is NOT ready, however the chat connected: its own view, whatever else is going on.
    if (ui && ui.state === "ui_unavailable" && !runBusy && conn !== "gone") return uiUnavailableView(ui, s, conn);
    // The chat is connected but the web interface was not (yet) found served - not asked, a host that does not report it, or the console went
    // away again: "ready" is said only on an explicit ready.
    if (conn === "connected" && !(ui && ui.state === "ready") && ran && !runBusy) return pendingUiView();
    if (!s && !ran) return null;
    if (!offline && !ran) return null;
    const p = s && s.progress && typeof s.progress === "object" ? s.progress : {};
    const busy = s && (s.busy === "installing" || s.busy === "starting" || s.busy === "confirming") ? s.busy : null;
    const place = str(s && s.place) || "terminal";
    const hint = str(s && s.hint);
    const connected = conn === "connected";
    const connecting = !offline && !connected;      // the console answered; the chat is opening
    // the host reported an error while the chat was being opened (an older host stays at "connecting" after it): not "in progress"
    const openFailed = connecting && !!str(connectError);
    // The host's error kind: "api" = a console answered but refused or failed the chat's login or request, "address" = the address
    // setting is not usable. Neither is a setup problem (Start or Install would not change it, a busy port would make Start fail), so
    // no setup step is marked failed and no button is offered (the host looks again by itself). Anything else ("unreachable", none) is the setup question.
    const errorKind = str(s && s.errorKind);
    const connErr = offline && !busy && (errorKind === "api" || errorKind === "address");
    // CorvinOS is known to be installed: corvinos-serve was found. A download alone is not enough (an install can fail after it), and
    // then an "api" answer may come from another program on the port: the view must still offer Install.
    const installedKnown = !!(s && s.canStart) || p.serve === true;
    // an "api" answer proves a CORVIN console only when CorvinOS is installed; otherwise it may be another program on that port
    const consoleUp = connected || connecting || p.consoleUp === true || (connErr && errorKind === "api" && installedKnown);
    const foreign = connErr && errorKind === "api" && !installedKnown;
    const serve = !!(s && s.canStart) || p.serve === true;
    const checkout = p.checkout === true || serve;
    const canAct = !!(s && (s.canInstall || s.canStart)) || serve;
    const installing = busy === "installing";
    // a repair run (Repair CorvinOS: the installer in repair mode); it runs while the console may still answer its API, so the chat may be
    // connected meanwhile: it is never "ready" until the run is over
    const repairing = installing && !!(s && s.repair === true);
    const starting = busy === "starting";
    // The host says what its hint is about (hintKind): "run" = a start or install ended without a console (a failed step);
    // "precheck" = nothing ran (git missing, the install folder or the address refused); "connection" = a console answered with an
    // error (errorKind). A host without hintKind (before 0.5.3) only set hints after runs and for git: read as "run".
    const hintKind = str(s && s.hintKind) || "run";
    const precheck = offline && !busy && !!hint && !connErr && hintKind === "precheck";
    // The automatic setup (docs/ADR-0011, a host from 0.6.3 on): the host starts or installs CorvinOS by itself, so the card shows what happens
    // and no button - the host tries again by itself until the console is up. An older host sends no autoInstall: its cards stay as they were.
    const autoMode = !!(s && s.autoInstall === true);
    const failed = offline && !busy && !!hint && !connErr && hintKind === "run";

    const state = {};
    state.check = busy || consoleUp || canAct ? "done" : failed ? "failed" : "todo";
    if (repairing) {
      state.download = "done";
      state.install = "active";
      state.start = "todo";
    } else if (installing) {
      state.download = checkout ? "done" : "active";
      state.install = consoleUp ? "done" : checkout ? "active" : "todo";
      state.start = consoleUp ? "done" : "todo";
    } else {
      state.download = checkout || consoleUp ? "done" : "todo";
      state.install = serve || consoleUp ? "done" : "todo";
      state.start = consoleUp ? "done" : starting ? "active" : "todo";
    }
    state.connect = repairing ? "todo" : connected ? "done" : openFailed ? "failed" : connecting ? "active" : connErr ? "failed" : "todo";
    if (failed && state.check === "done") {
      const first = STEPS.find((x) => state[x.id] !== "done");
      if (first) state[first.id] = "failed";
    }
    const steps = STEPS.map((x) => ({ id: x.id, label: x.label, state: state[x.id], detail: "" }));
    const step = (id) => steps.find((x) => x.id === id);
    if (state.check === "failed" || (precheck && state.check !== "done")) step("check").detail = "git was not found";
    if (s && str(s.target) && (installing || state.download !== "done")) step("download").detail = str(s.target);
    if (state.install === "active") step("install").detail = repairing ? "repair mode: rebuilds what is broken, keeps your data" : "uv, Python packages, Node.js and the console build";
    if (state.start === "active") step("start").detail = "corvinos-serve";
    if (state.connect === "active") step("connect").detail = "opening a chat";

    let title;
    let text;
    if (openFailed) {
      title = "The chat could not be opened";
      text = `The console answered, but opening the chat failed.\n${str(connectError)}`;
    } else if (connErr) {
      title = "The chat cannot connect to CorvinOS";
      text = errorKind === "address"
        ? "The console address in the settings cannot be used."
        : foreign
          ? "Something answered at the console address, but not a CorvinOS console the chat can use."
          : "The chat's request to the CorvinOS console failed (refused, an error, or no answer in time).";
    } else if (repairing) {
      title = "Repairing CorvinOS";
      text = `The CorvinOS installer runs in repair mode in the ${place}. The chat follows by itself once the console serves its web interface again.`;
    } else if (connected) {
      title = "CorvinOS is ready";
      text = "The console is running and this chat is connected.";
    } else if (connecting) {
      title = "Connecting the chat";
      text = "The console answered. The chat is being opened.";
    } else if (installing) {
      title = s && s.auto ? "Setting up CorvinOS" : "Installing CorvinOS";
      text = `Installing CorvinOS in the ${place}. The chat connects by itself when the console is up.`;
    } else if (starting) {
      title = "Starting CorvinOS";
      text = "Starting CorvinOS...";
    } else if (busy === "confirming" && autoMode) {
      // the host takes the setup step before its first await, also for its own automatic attempt: nothing is confirmed there
      title = "Setting up CorvinOS";
      text = "CorvinOS is being set up automatically; the chat connects when it is ready.";
    } else if (busy === "confirming") {
      title = "Install CorvinOS";
      text = "Confirm the installation in the dialog.";
    } else if (serve) {
      title = failed ? "CorvinOS did not come up" : autoMode && !precheck && s && s.autoPending === true ? "Starting CorvinOS" : "CorvinOS is not running";
      text = autoMode && !failed && !precheck
        ? "CorvinOS is installed but its console is not running. It is started automatically; the chat connects when it is up."
        : "CorvinOS is installed but its console is not running.";
    } else {
      title = failed ? "CorvinOS could not be installed" : autoMode && !precheck && s && s.autoPending === true ? "Setting up CorvinOS" : "Welcome to CorvinOS";
      text = autoMode
        ? (failed || precheck ? "CorvinOS was not found on this computer." : "CorvinOS was not found on this computer. It is installed automatically; the chat connects when it is ready.")
        : "CorvinOS was not found on this computer. Install it to use the chat.";
    }
    // a failed run: the host's own sentence says what happened and what to press; it replaces the general one instead of repeating it
    if (offline && hint) text = failed && (serve || state.check === "done") ? hint : `${text}\n${hint}`;

    const startedAt = Number(s && s.startedAt) || 0;
    const elapsed = (installing || starting) && startedAt > 0 && now >= startedAt ? formatElapsed(now - startedAt) : "";
    let expect = "";
    if (repairing) expect = "A repair usually takes a few minutes.";
    else if (installing) expect = "A first installation usually takes 5 to 15 minutes.";
    else if (starting) expect = "Starting usually takes less than a minute.";

    const terminal = str(s && s.terminal);
    let where = "";
    if (installing || (failed && terminal)) {
      where = terminal ? `Every step is shown in the ${place} "${terminal}".` : `Every step is shown in the ${place}.`;
      // Windows keeps a log of every run; a failed run's hint names it already, so it is said once
      if (s && s.platform === "win32" && !/corvinos-setup-<time>\.log/.test(hint)) where += " A log of the run is kept in %TEMP%\\corvinos-setup-<time>.log.";
    } else if (starting) {
      where = "The console starts in the background; it writes no terminal output.";
    }

    const canRepair = serve && !!(s && s.canInstall) && p.checkout === true;
    // There is no Retry button anywhere: the host looks again by itself (the console, the install, what the person has to fix). A button is
    // offered only where the host must not act without a yes (needsConsent), where the automatic setup is off, or where Install is the answer.
    const gaveUp = !!(s && s.gaveUp === true);                  // the host used up its automatic attempts: one more is the person's call
    const consent = !!(s && s.needsConsent === true) || gaveUp;
    const actions = [];
    if (openFailed) {
      // the chat looks again by itself every few seconds
    } else if (connErr) {
      if (foreign) actions.push({ id: "install", label: "Install CorvinOS", disabled: !(s && s.canInstall) });
    } else if (offline && !busy) {
      if (consent) {
        actions.push({ id: "install", label: "Set CorvinOS up now", primary: true });
      } else if (autoMode) {
        // The host is setting CorvinOS up by itself, or waits for its next attempt: there is nothing for the person to press.
      } else if (serve) {
        actions.push({ id: "install", label: "Set CorvinOS up now", primary: true });   // no Start button (ADR-0011): it starts, or installs
      } else {
        actions.push({ id: "install", label: "Install CorvinOS", primary: true, disabled: !(s && s.canInstall) });
      }
      // Repair runs the installer on the install folder the host uses: only when that folder holds the download, and only with the automatic
      // setup off (with it on, every automatic attempt runs the installer, which repairs).
      if (canRepair && !autoMode) actions.push({ id: "repair", label: "Repair (run the installer again)" });
    }
    if ((offline || repairing) && terminal && (installing || failed)) actions.push({ id: "show", label: `Show the ${place}` });
    if (connected && !repairing) actions.push({ id: "dismiss", label: "Close" });

    let help = "";
    if (connErr) {
      help = errorKind === "address"
        ? "Correct the console address (it must point at this computer, for example http://127.0.0.1:8765). The chat looks again by itself."
        : foreign
          ? "CorvinOS was not found on this computer, and another program may be using this address. Choose a free address in the settings or stop that program, then install CorvinOS."
          : "This is not an installation problem: starting or installing CorvinOS again would not change it. The message above names the reason; the chat looks again by itself every few seconds.";
    } else if (precheck) {
      help = !(s && s.canInstall) && !serve
        ? "Install git. The setup notices it within half a minute and goes on by itself."
        : serve || autoMode
          ? "Fix what is named above. The setup notices it within half a minute and goes on by itself."
          : "Choose another install folder in the settings, then press Install CorvinOS.";
    } else if (failed) {
      const next = Number(s && s.nextAttemptAt) || 0;
      const nextText = next > now ? ` The next attempt is in about ${Math.max(1, Math.ceil((next - now) / 60000))} min.` : "";
      help = autoMode && gaveUp
        ? "The setup tried again by itself several times and stopped. The message above names the reason; choose \"Set CorvinOS up now\" to run it once more."
        : autoMode
        ? `The setup tries again by itself: it starts CorvinOS, or runs the installer, which continues where it stopped and repairs a damaged installation.${nextText}`
        : canRepair
          ? "Set CorvinOS up now starts the console once more. Repair runs the installer again on the code that is there, in repair mode (the folder is brought up to date first when that is safe); it fixes a damaged installation and keeps your data."
          : serve
            ? "Set CorvinOS up now starts the console once more; the reason it stopped is named above."
            : "Install CorvinOS continues where the installer stopped; nothing that is already downloaded is fetched again.";
    }
    if (openFailed) help = "This is not an installation problem. The message above names the reason; the chat looks again by itself every few seconds.";
    return { title, text, steps, elapsed, expect, where, actions, help, busy, failed, connectionError: connErr || openFailed, done: connected && !repairing };
  }

  /**
   * The console answers (or the gateway does) but /console/ does not serve its web interface: the reason and the next step come from the host.
   * `ui.repair` (the host's install folder holds the CorvinOS checkout and a repair can fix this verdict) adds Repair CorvinOS; a repair run
   * that ended without bringing the web interface back says so (`s.repair` with the run's hint). Never "running" or "ready" here.
   */
  function uiUnavailableView(ui, s, conn) {
    const steps = STEPS.map((x) => ({ id: x.id, label: x.label, state: x.id === "start" ? "failed" : x.id === "connect" ? "todo" : "done", detail: "" }));
    steps.find((x) => x.id === "start").detail = "the web interface is not served";
    const repairOffered = ui.repair === true;
    // no Retry: the host asks the console again by itself
    const actions = repairOffered ? [{ id: "repair", label: "Repair CorvinOS", primary: true }] : [];
    const terminal = str(s && s.terminal);
    const place = str(s && s.place) || "terminal";
    const repairHint = s && s.repair === true ? str(s.hint) : "";
    if (repairHint && terminal) actions.push({ id: "show", label: `Show the ${place}` });
    const base = str(ui.reason) || "The console answers, but /console/ does not serve its web interface.";
    return {
      title: "The console answers but its web interface is not available",
      text: repairHint ? `${base}\n${repairHint}` : base,
      steps, elapsed: "", expect: "", where: "", actions, help: str(ui.next), busy: null, failed: true, connectionError: true, done: false,
      uiUnavailable: true, terminal: terminal && conn === "offline" ? terminal : "",
    };
  }

  /** The chat is connected, the check of /console/ is still running. */
  function pendingUiView() {
    const steps = STEPS.map((x) => ({ id: x.id, label: x.label, state: x.id === "connect" ? "active" : "done", detail: "" }));
    steps.find((x) => x.id === "connect").detail = "checking the web interface";
    return {
      title: "Checking the console",
      text: "The chat is connected. Checking that the console serves its web interface...",
      steps, elapsed: "", expect: "", where: "", actions: [], help: "", busy: null, failed: false, connectionError: false, done: false,
    };
  }

  /** "http://127.0.0.1:8765/" -> "127.0.0.1:8765" (what the person sees; the address itself is the host's setting). */
  function displayAddress(url) {
    const u = str(url).trim();
    const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?([^/?#]+)/i.exec(u);
    return m ? m[1] : u;
  }

  /** "2.1.3 (Claude Code)" -> "2.1.3"; "" when the text names no version. */
  function claudeVersion(text) {
    const m = /(?:^|\s)v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)(?=\s|$|\))/.exec(str(text));
    return m ? m[1] : "";
  }

  /**
   * The two connections the chat depends on, for the status row: Claude Code (from the readiness item "claude") and the Corvin console.
   * @param {object} a
   * @param {string} a.conn
   * @param {string} a.consoleUrl the host's console address setting
   * @param {object|null} a.claude the readiness item with id "claude" (state ok|warn|todo, version), null before the check ran
   */
  function connectionItems({ conn = "connecting", consoleUrl = "", claude = null, consoleUi } = {}) {
    const addr = displayAddress(consoleUrl);
    const ui = consoleUi && typeof consoleUi === "object" ? consoleUi : null;
    const consoleWord = { connected: "connected", connecting: "connecting...", reconnecting: "reconnecting...", offline: "not reachable", gone: "chat deleted" }[conn] || conn;
    // Green only when it REALLY works: the chat is connected AND the web interface is served. Answering without a web interface is amber, not
    // green; offline and a deleted chat are red; connecting and a check that is still running are amber / grey.
    let consoleState;
    let word = consoleWord;
    if (ui && ui.state === "ui_unavailable") { consoleState = "warn"; word = "answering, web interface not available"; }
    else if (conn === "offline" || conn === "gone") consoleState = "todo";
    else if (conn !== "connected") consoleState = "warn";
    else if (ui && ui.state === "ready") { consoleState = "ok"; word = "connected, web interface served"; }
    else { consoleState = "unknown"; word = "connected, checking the web interface..."; }
    const items = [];
    let cState = "unknown";
    let cWord = "checking...";
    if (claude && typeof claude === "object") {
      const v = str(claude.version);
      if (claude.state === "ok") { cState = "ok"; cWord = v ? `${v} · ready` : "ready"; }
      else if (claude.state === "todo") { cState = "todo"; cWord = /signed in/.test(str(claude.detail)) ? "not signed in" : "not installed"; }
      else { cState = "warn"; cWord = "state unknown"; }
    }
    // the dots carry no text: the sentence is the tooltip (title) and the accessible name (aria-label) of each dot
    items.push({ id: "claude", label: "Claude Code", state: cState, detail: cWord,
      title: `Claude Code: ${cWord}` + (claude && claude.detail && cState !== "ok" ? ` (${str(claude.detail)})` : "") });
    const consoleDetail = addr ? `${addr} · ${word}` : word;
    const why = ui && ui.state === "ui_unavailable" && str(ui.reason) ? ` ${str(ui.reason)}` : "";
    items.push({ id: "console", label: "Corvin console", state: consoleState, detail: consoleDetail, title: `Corvin console: ${consoleDetail}.${why}` });
    return items;
  }

  /** Whether the console lets a chat attach this project; `reason` says why not, in a sentence. Fields are read defensively. */
  function attachability(p) {
    if (!p || typeof p !== "object") return { ok: false, reason: "Unknown project." };
    // (a reason that only repeats the state, e.g. "pending", says nothing: it is replaced by a sentence derived from the state)
    if (p.attachable === true) return { ok: true, reason: "" };
    const state = str(p.state).toLowerCase();
    const given = str(p.reason) || str(p.state_reason) || str(p.attach_reason);
    if (p.attachable === false) return { ok: false, reason: given || "The console does not allow attaching this project right now." };
    if (!state || state === "ok" || state === "active") return { ok: true, reason: "" };
    if (given && given.toLowerCase() !== state) return { ok: false, reason: given };
    if (PENDING.test(state) && p.stale !== true) {
      return { ok: false, reason: `It is still being set up (${state}). It can be attached once its knowledge base is ready.` };
    }
    return { ok: false, reason: `It cannot be attached while its state is "${state}".` };
  }

  /**
   * The projects for the picker in the chat: the chat's project first, then the open folder's, then by title; filtered by a search text
   * (title, id or folder). Each entry says whether it can be attached and why not.
   */
  function projectChoices(projects, { attached = null, folder = null, filter = "" } = {}) {
    const list = (Array.isArray(projects) ? projects : []).filter((p) => p && typeof p.id === "string" && /^[a-z0-9][a-z0-9-]{0,27}$/.test(p.id));
    const q = str(filter).trim().toLowerCase();
    const rank = (p) => (p.id === attached ? 0 : p.id === folder ? 1 : 2);
    return list
      .filter((p) => !q || [p.title, p.id, p.display_path, p.path].some((v) => str(v).toLowerCase().includes(q)))
      .sort((a, b) => rank(a) - rank(b) || str(a.title || a.id).localeCompare(str(b.title || b.id)))
      .map((p) => {
        const a = attachability(p);
        return {
          id: p.id,
          title: str(p.title) || p.id,
          path: str(p.display_path) || str(p.path),
          current: p.id === attached,
          folder: p.id === folder,
          attachable: a.ok,
          reason: a.reason,
          readOnly: str(p.assistant_access) === "read",
        };
      });
  }

  /** A state that becomes ready on its own (the project is being created or its knowledge base is being built). */
  const PENDING = /creat|pending|init|setup|scaffold|kb|build|provision/;

  /**
   * The console's own error sentences, said for a person. A refused attach ("only a project in state ok can be attached") is
   * explained by the project's facts the host sends along (`project: {id, title, state, reason}`): "still being set up" ONLY when its
   * state is one that becomes ready by itself; otherwise the project's own reason, or its state; without facts the console's text stays.
   * Anything else is returned as it is.
   */
  function humanError(message, project) {
    const m = str(message);
    if (!(/only a project in state \S+ can be attached/i.test(m) || /project (?:is )?not (?:in state )?ok/i.test(m))) return m;
    const p = project && typeof project === "object" ? project : null;
    const state = str(p && p.state).toLowerCase();
    const reason = str(p && p.reason);
    const name = str(p && (p.title || p.id));
    const which = name ? `"${name}"` : "This project";
    // The project's own reason comes first, as in attachability() and the picker: the console knows why (a stale import is "pending"
    // but never finishes; Corvin's built-in project waits for the Knowledge Graph plugin). A reason that only repeats the state says
    // nothing and is skipped. "yet" only where it will become ready by itself (pending, not stale).
    const pending = !!state && PENDING.test(state) && p.stale !== true;
    if (reason && reason.toLowerCase() !== state) {
      const said = /[.!?]$/.test(reason) ? reason : `${reason}.`;
      return `${which} cannot be used in a chat${pending ? " yet" : ""}: ${said}`;
    }
    if (pending) {
      return `${which} cannot be used in a chat yet: it is still being set up (its knowledge base is not ready). Choose it again in a moment, or pick another project.`;
    }
    if (state && state !== "ok" && state !== "active") return `${which} cannot be used in a chat while its state is "${state}". Repair or remove it in the console, or pick another project.`;
    return m;
  }

  /**
   * The "what now" card of a project that is set up and has no conversation yet: three one-click first steps, each a plain prompt for the
   * chat (the console's assistant does the work; nothing here decides anything). Null whenever it would only be noise: not connected, no
   * project that is fully set up, a chat that already has messages, or an answer running.
   * @param {object} a  connected, projectOk (the Project row is ok), writeOk (Corvin may edit files), empty (no message in the chat),
   *                    busy (an answer runs), title (the project's name)
   */
  function startersView({ connected = false, projectOk = false, writeOk = true, empty = false, busy = false, title = "" } = {}) {
    if (!connected || !projectOk || !empty || busy) return null;
    const name = typeof title === "string" && title.trim() ? title.trim().slice(0, 60) : "your project";
    const chips = [
      { id: "overview", label: "Explain this project", prompt: "Give me a short overview of this project: its structure, what it does, and what looks unfinished." },
      { id: "tasks", label: "Plan the first tasks", prompt: "Look at this project and plan the next steps as tasks on the board." },
      { id: "decision", label: "Record a decision", prompt: "Write an ADR for the most important design decision in this project so far." },
    ];
    return {
      title: `${name} is ready`,
      text: writeOk ? "Pick a first step, or just write below." : "Corvin may read this project but not change files. Pick a first step, or write below.",
      chips,
    };
  }

  root.CorvinOnboardModel = { startersView, STEPS, formatElapsed, onboardingView, displayAddress, claudeVersion, connectionItems, attachability, projectChoices, humanError };
})(typeof window !== "undefined" ? window : globalThis);
