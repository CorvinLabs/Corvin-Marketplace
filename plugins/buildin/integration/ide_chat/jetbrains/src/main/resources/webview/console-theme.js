// The console, in the IDE's colours (plugin ADR-0008). The console draws everything from HSL design tokens (--background, --foreground, --card,
// --muted, --border, --primary, --accent, ...) and a data-theme (light|dark); this file maps the colours the IDE gives to those tokens, so the console
// inside the editor tab / tool window follows the IDE's theme - dark, light, high contrast, and a change of theme while it is open.
//
// One file, three users: the VS Code proxy injects it into the console page (the page applies what its parent sends), the PyCharm tool window
// runs it in its browser (Java passes the IDE's colours), and the tests load it in node. It needs no DOM to compute; `apply` needs one.
//
// ide = { background, foreground, muted, border, accent, accentForeground, error, input }: any CSS colour string (#rgb, #rrggbb, #rrggbbaa, rgb[a]()).
// Anything missing or unreadable is derived from the others or left to the console's own token; data colours (--viz-*) are never touched, they
// are validated for contrast on their own and a chart must read the same in every theme.
(function (root) {
  "use strict";

  function parseColor(input) {
    if (typeof input !== "string") return null;
    const s = input.trim().toLowerCase();
    let m = /^#([0-9a-f]{3,8})$/.exec(s);
    if (m) {
      let h = m[1];
      if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
      if (h.length !== 6 && h.length !== 8) return null;
      const n = (i) => parseInt(h.slice(i, i + 2), 16);
      return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
    }
    m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
    if (m) {
      const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      const c = [m[1], m[2], m[3]].map((v) => Math.max(0, Math.min(255, Math.round(parseFloat(v)))));
      return { r: c[0], g: c[1], b: c[2], a: Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1 };
    }
    return null;
  }

  /** A colour over an opaque background (the IDE often gives a translucent border). */
  function flatten(c, over) {
    if (!c || c.a >= 1) return c;
    const o = over || { r: 0, g: 0, b: 0, a: 1 };
    return { r: Math.round(c.r * c.a + o.r * (1 - c.a)), g: Math.round(c.g * c.a + o.g * (1 - c.a)), b: Math.round(c.b * c.a + o.b * (1 - c.a)), a: 1 };
  }
  function mix(a, b, t) {
    return { r: Math.round(a.r + (b.r - a.r) * t), g: Math.round(a.g + (b.g - a.g) * t), b: Math.round(a.b + (b.b - a.b) * t), a: 1 };
  }
  function luminance(c) {
    const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  /** "H S% L%" - the form the console's tokens use (they are wrapped in hsl() by its stylesheet). */
  function hslTriple(c) {
    const r = c.r / 255, g = c.g / 255, b = c.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    const one = (v) => String(Math.round(v * 10) / 10);          // one decimal: whole percents would shift a grey by a whole step (30 became 31)
    return `${one(h)} ${one(s * 100)}% ${one(l * 100)}%`;
  }
  /** Black or white, whichever reads better on `c`. */
  const onColor = (c) => (contrast(c, { r: 255, g: 255, b: 255 }) >= contrast(c, { r: 0, g: 0, b: 0 }) ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 });

  /**
   * ide -> { theme: "dark"|"light", tokens: { "--background": "H S% L%", ... } } or null when there is not even a readable background and foreground.
   */
  function consoleTokens(ide) {
    ide = ide || {};
    const bg = flatten(parseColor(ide.background));
    let fg = flatten(parseColor(ide.foreground), bg);
    if (!bg) return null;
    const dark = luminance(bg) < 0.5;
    if (!fg) fg = dark ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 };
    const pick = (k, fallback) => { const c = flatten(parseColor(ide[k]), bg); return c || fallback; };
    const card = mix(bg, fg, 0.05);
    const mutedBg = mix(bg, fg, 0.1);
    const mutedFg = pick("muted", mix(fg, bg, 0.35));
    const border = pick("border", mix(bg, fg, 0.16));
    const accent = pick("accent", mix(bg, fg, 0.55));
    const accentFg = pick("accentForeground", onColor(accent));
    const error = pick("error", dark ? { r: 244, g: 135, b: 113, a: 1 } : { r: 161, g: 38, b: 13, a: 1 });
    const input = pick("input", mutedBg);
    const t = {};
    const set = (k, c) => { t[`--${k}`] = hslTriple(c); };
    set("background", bg); set("foreground", fg);
    set("card", card); set("card-foreground", fg);
    set("popover", card); set("popover-foreground", fg);
    set("muted", mutedBg); set("muted-foreground", mutedFg.r === undefined ? fg : (contrast(mutedFg, bg) >= 3 ? mutedFg : mix(fg, bg, 0.2)));
    set("border", border); set("input", input);
    set("ring", accent);
    set("primary", accent); set("primary-foreground", contrast(accentFg, accent) >= 3 ? accentFg : onColor(accent));
    set("secondary", mutedBg); set("secondary-foreground", fg);
    set("accent", accent); set("accent-foreground", contrast(accentFg, accent) >= 3 ? accentFg : onColor(accent));
    set("destructive", error); set("destructive-foreground", onColor(error));
    return { theme: dark ? "dark" : "light", tokens: t };
  }

  /** Puts the tokens on <html> as inline style (it beats the stylesheet's [data-theme] rules) and sets data-theme. */
  function apply(doc, ide) {
    const r = consoleTokens(ide);
    if (!r) return false;
    const el = doc.documentElement;
    el.setAttribute("data-theme", r.theme);
    el.style.colorScheme = r.theme;
    for (const [k, v] of Object.entries(r.tokens)) el.style.setProperty(k, v);
    el.setAttribute("data-ide-theme", "1");
    return true;
  }

  /**
   * The "VS Code look" (plugin ADR-0030): the SAME React components, restyled to feel native in the editor - the IDE's font and size, no serif
   * headings, square corners, flat cards, tighter spacing, VS Code-like buttons, inputs and scrollbars. Only CSS on the page's own classes,
   * scoped to html[data-ide-look="vscode"]; "classic" removes it and the console looks as it always did (still in the IDE's colours).
   */
  const LOOK_CSS = [
    'html[data-ide-look="vscode"]{font-family:var(--ide-font-family,system-ui)!important;font-size:var(--ide-font-size,13px)!important;--radius:3px}',
    'html[data-ide-look="vscode"] body,html[data-ide-look="vscode"] button,html[data-ide-look="vscode"] input,html[data-ide-look="vscode"] select,html[data-ide-look="vscode"] textarea{font-family:inherit!important;letter-spacing:0!important}',
    'html[data-ide-look="vscode"] .font-serif,html[data-ide-look="vscode"] h1,html[data-ide-look="vscode"] h2,html[data-ide-look="vscode"] h3{font-family:inherit!important;letter-spacing:0!important}',
    'html[data-ide-look="vscode"] h1,html[data-ide-look="vscode"] [class*="text-4xl"],html[data-ide-look="vscode"] [class*="text-3xl"]{font-size:20px!important;line-height:1.3!important;font-weight:600!important}',
    'html[data-ide-look="vscode"] h2,html[data-ide-look="vscode"] [class*="text-2xl"]{font-size:16px!important;font-weight:600!important}',
    'html[data-ide-look="vscode"] h3,html[data-ide-look="vscode"] [class*="text-xl"],html[data-ide-look="vscode"] [class*="text-lg"]{font-size:14px!important;font-weight:600!important}',
    'html[data-ide-look="vscode"] [class*="text-sm"]{font-size:13px!important}html[data-ide-look="vscode"] [class*="text-xs"]{font-size:12px!important}',
    'html[data-ide-look="vscode"] [class*="shadow"]{box-shadow:none!important}',
    'html[data-ide-look="vscode"] [class*="rounded-xl"],html[data-ide-look="vscode"] [class*="rounded-2xl"],html[data-ide-look="vscode"] [class*="rounded-lg"],html[data-ide-look="vscode"] [class*="rounded-md"]{border-radius:3px!important}',
    'html[data-ide-look="vscode"] [class*="backdrop-blur"]{backdrop-filter:none!important}',
    'html[data-ide-look="vscode"] [class*="animate-"]{animation:none!important}',
    'html[data-ide-look="vscode"] main[data-embed]{padding:12px 16px!important}',
    'html[data-ide-look="vscode"] [class*="p-6"]{padding:12px!important}html[data-ide-look="vscode"] [class*="p-8"]{padding:16px!important}',
    'html[data-ide-look="vscode"] [class*="gap-6"]{gap:12px!important}html[data-ide-look="vscode"] [class*="gap-8"]{gap:16px!important}',
    'html[data-ide-look="vscode"] [class*="space-y-6"]>*+*{margin-top:12px!important}html[data-ide-look="vscode"] [class*="space-y-8"]>*+*{margin-top:16px!important}',
    'html[data-ide-look="vscode"] button{border-radius:2px!important}',
    'html[data-ide-look="vscode"] input:not([type="checkbox"]):not([type="radio"]),html[data-ide-look="vscode"] select,html[data-ide-look="vscode"] textarea{border-radius:2px!important;min-height:26px}',
    'html[data-ide-look="vscode"] [role="tablist"]{border-radius:0!important;background:transparent!important;border-bottom:1px solid hsl(var(--border));padding:0!important}',
    'html[data-ide-look="vscode"] [role="tab"]{border-radius:0!important;box-shadow:none!important}',
    'html[data-ide-look="vscode"] [role="tab"][data-state="active"],html[data-ide-look="vscode"] [role="tab"][aria-selected="true"]{background:transparent!important;border-bottom:2px solid hsl(var(--primary))!important}',
    'html[data-ide-look="vscode"] ::-webkit-scrollbar{width:10px;height:10px}html[data-ide-look="vscode"] ::-webkit-scrollbar-thumb{background:hsl(var(--muted-foreground)/.35)}html[data-ide-look="vscode"] ::-webkit-scrollbar-track{background:transparent}',
  ].join("\n");

  /** Switches the look ("vscode" | "classic") and the IDE's font. Returns the look now in effect. */
  function look(doc, which, font) {
    const el = doc.documentElement;
    const on = which === "vscode";
    el.setAttribute("data-ide-look", on ? "vscode" : "classic");
    let style = doc.getElementById("corvin-ide-look");
    if (on && !style) {
      style = doc.createElement("style");
      style.id = "corvin-ide-look";
      style.textContent = LOOK_CSS;
      (doc.head || el).appendChild(style);
    }
    if (font && typeof font.family === "string" && font.family.length < 300 && !/[;{}<>]/.test(font.family)) el.style.setProperty("--ide-font-family", font.family);
    if (font && /^\d{1,2}(\.\d+)?px$/.test(String(font.size || ""))) el.style.setProperty("--ide-font-size", font.size);
    return on ? "vscode" : "classic";
  }

  /** In the page: apply what the parent (the IDE's webview) sends, and ask for it once at the start. */
  function listen(win) {
    win.addEventListener("message", (e) => {
      if (e.source !== win.parent || !e.data || e.data.type !== "corvin-ide-colors") return;
      apply(win.document, e.data.colors);
      if (e.data.look === "vscode" || e.data.look === "classic") look(win.document, e.data.look, e.data.font);
    });
    try { win.parent.postMessage({ type: "corvin-ide-colors-request" }, "*"); } catch { /* not framed */ }
  }

  const api = { parseColor, consoleTokens, apply, look, listen, contrast, luminance, LOOK_CSS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.CorvinConsoleTheme = api;
})(typeof window !== "undefined" ? window : globalThis);
