// The cost-and-efficiency chip of a chat (console GET /chat/sessions/{sid}/efficiency, Corvin-Knowledge ADR-2324). ONE implementation for the
// webview of both IDEs (inlined into chat.html by scripts/build.mjs). Pure functions, no I/O and no DOM: `chipModel` turns the console's answer
// into what the chip shows, so tests/cost-chip.test.mjs can pin every rule.
//
// What the two numbers are (the choice is documented in README.md, "Cost and efficiency"):
//   cost       = cost.total_all_usd: the CLI's own list-price total of every turn, subagents included, where the turn carries it, the rate-card
//                price of the main loop where it does not (cost.basis counts which). Delegated ACS workers and the voice-summary calls are NOT in it.
//   efficiency = cache.hit_rate: the share of the input tokens that were read from the prompt cache. It is the lever that moves the cost of a
//                long chat, it needs no judgement of which work was "worth" it, and it is known for every turn that reported its usage.
// Unknown is never zero: a figure the console did not give is shown as an en dash, and the detail rows say what is missing.
(function (root) {
  "use strict";

  const DASH = "–";
  const isNum = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

  /** "$12.34", "$0.42", "$0.0042" (below a cent four decimals, so a small chat is not "$0.00"), "$1.2k" from 1000 on; the dash for an unknown. */
  function usd(v) {
    if (!isNum(v)) return DASH;
    if (v === 0) return "$0.00";
    if (v < 0.01) return `$${v.toFixed(4)}`;
    if (v < 1000) return `$${v.toFixed(2)}`;
    return `$${(v / 1000).toFixed(1)}k`;
  }
  const pct = (v) => (isNum(v) ? `${Math.round(Math.min(v, 1) * 100)}%` : DASH);
  const int = (v) => (isNum(v) ? Math.round(v).toLocaleString("en-US") : DASH);

  const FAMILIES = ["Opus", "Sonnet", "Haiku"];
  const family = (id) => { const f = /(opus|sonnet|haiku|fable|mythos)/i.exec(id); return f ? f[1][0].toUpperCase() + f[1].slice(1).toLowerCase() : String(id).slice(0, 40); };

  /** Which model answered how often: one row per Claude tier (0% when unused), more for any other model. An older console has no
   *  `model_share`, so its `models` list (answers per model) is used and the cost comes from the CLI's per-model figures when it has them. */
  function distribution(eff) {
    let list = Array.isArray(eff.model_share) ? eff.model_share : null;
    if (!list) {
      const cli = Array.isArray(eff.cost.by_model_cli) ? eff.cost.by_model_cli : [];
      list = (Array.isArray(eff.models) ? eff.models : []).map((m) => m && { model: m.model, answers: m.turns, cost_usd: (cli.find((c) => c && c.model === m.model) || m).cost_usd });
    }
    const by = new Map();
    for (const m of list) {
      if (!m || typeof m.model !== "string" || m.model.startsWith("(")) continue;
      const name = family(m.model), b = by.get(name) || { answers: 0, cost: 0 };
      b.answers += isNum(m.answers) ? m.answers : 0;
      b.cost = b.cost !== null && isNum(m.cost_usd) ? b.cost + m.cost_usd : null;
      by.set(name, b);
    }
    const all = [...by.values()].reduce((n, b) => n + b.answers, 0);
    if (!all) return [];
    if (FAMILIES.some((f) => by.has(f))) for (const f of FAMILIES) if (!by.has(f)) by.set(f, { answers: 0, cost: 0 });
    return [...by].sort((a, b) => b[1].answers - a[1].answers || a[0].localeCompare(b[0]))
      .map(([name, b]) => [`Model ${name}`, `${pct(b.answers / all)} · ${int(b.answers)} ${b.answers === 1 ? "answer" : "answers"} · ${usd(b.cost)}`]);
  }

  /**
   * @param {object|null} eff the console's efficiency answer (or null when none was read)
   * @returns {object} { hidden, text, label, rows: [[name, value]], notes: [string], level }
   */
  function chipModel(eff) {
    if (!eff || typeof eff !== "object" || !eff.cost || !eff.coverage) {
      return { hidden: true, text: "", label: "", rows: [], notes: [], level: "none" };
    }
    const cost = eff.cost, cov = eff.coverage, tok = eff.tokens || {}, code = eff.code || {}, inc = eff.includes || {};
    // A console from before the complete total knows only the rate-card figure of the main loop: show that, as a lower bound.
    const oldConsole = cost.total_all_usd === undefined && isNum(cost.total_usd);
    const total = oldConsole ? cost.total_usd : isNum(cost.total_all_usd) ? cost.total_all_usd : null;
    const hit = isNum(eff.cache && eff.cache.hit_rate) ? eff.cache.hit_rate : null;
    const basis = cost.basis && typeof cost.basis === "object" ? cost.basis : {};
    const turns = isNum(cov.turns) ? cov.turns : 0;
    const text = turns === 0 ? "" : `${usd(total)} · ${pct(hit)} cache`;
    const rows = [];
    rows.push(["Cost, all answers", usd(total)]);
    rows.push(["Per answer", usd(oldConsole ? cost.per_turn_usd : cost.per_turn_all_usd)]);
    rows.push(...distribution(eff));
    rows.push(["Cache hit rate", pct(hit)]);
    if (isNum(cost.cache_saving_usd)) rows.push(["Saved by the cache (rate card)", usd(cost.cache_saving_usd)]);
    if (isNum(cost.per_1k_output_tokens_usd)) rows.push(["Per 1k output tokens (rate card, main loop)", usd(cost.per_1k_output_tokens_usd)]);
    if (isNum(code.lines_changed) && code.lines_changed > 0) {
      rows.push(["Lines changed", `${int(code.lines_changed)}${code.lines_lower_bound ? "+" : ""}`]);
      if (isNum(code.cost_per_changed_line_usd)) rows.push(["Per changed line (rate card, main loop)", usd(code.cost_per_changed_line_usd)]);
    }
    rows.push(["Tokens in / out", `${int((tok.input || 0) + (tok.cache_read || 0) + (tok.cache_write || 0))} / ${int(tok.output)}`]);
    const sub = cost.subagents && typeof cost.subagents === "object" ? cost.subagents : null;
    if (sub && isNum(sub.output_tokens) && sub.output_tokens > 0) rows.push([`Subagents (${int(sub.turns)} answers)`, `${int(sub.output_tokens)} output tokens`]);
    const notes = [];
    const cli = isNum(basis.cli_reported) ? basis.cli_reported : 0, rate = isNum(basis.rate_card) ? basis.rate_card : 0, un = isNum(basis.unpriced) ? basis.unpriced : 0;
    if (turns > 0 && oldConsole) notes.push("This CorvinOS is older than the extension: the cost is the main loop only. Update and restart CorvinOS for the complete figure.");
    else if (turns > 0) notes.push(`${cli} of ${turns} answers priced by the CLI (subagents included), ${rate} by the rate card (main loop only), ${un} without a price.`);
    if (rate > 0 || un > 0) notes.push("Answers recorded before this figure existed, or without usage, are not complete: the total is a lower bound.");
    if (inc.delegated_workers === false || inc.side_calls === false) notes.push("Not included: delegated ACS workers and the voice-summary calls.");
    if (eff.window && eff.window.history_truncated) notes.push("Only the newest part of a very long chat was read.");
    const level = turns === 0 ? "none" : (oldConsole || rate > 0 || un > 0 || total === null ? "partial" : "complete");
    const label = turns === 0 ? "" : `Cost ${usd(total)}, cache hit rate ${pct(hit)}${level === "partial" ? ", a lower bound" : ""}`;
    return { hidden: turns === 0, text, label, rows, notes, level };
  }

  root.CorvinCost = { chipModel, usd, pct };
  if (typeof module !== "undefined" && module.exports) module.exports = root.CorvinCost;
})(typeof window !== "undefined" ? window : globalThis);
