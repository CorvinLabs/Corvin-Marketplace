// The one-time Marketplace rating request (vscode/src/review.js): when a turn counts as successful, that it is asked
// at most once, that the setting switches it off, and that only VS Code itself is asked.
import "./sandbox-state.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { TurnWatch, maybeAskForReview, KEY_REVIEW_ASKED, LISTING_URL, RATE, NO } = require("../vscode/src/review.js");

function fakeState(init = {}) {
  const m = new Map(Object.entries(init));
  return { get: (k, d) => (m.has(k) ? m.get(k) : d), update: async (k, v) => { m.set(k, v); }, m };
}
function deps(over = {}) {
  const calls = { ask: 0, open: [] };
  const d = {
    state: fakeState(), enabled: () => true, isVsCode: () => true,
    ask: async () => { calls.ask++; return over.answer; },
    open: async (u) => { calls.open.push(u); },
    ...over,
  };
  return { d, calls };
}

test("a turn with an answer and no error is a success; errors, empty and replayed turns are not", () => {
  const w = new TurnWatch();
  assert.equal(w.onEvent({ type: "delta", text: "Hello" }), false);
  assert.equal(w.onEvent({ type: "done" }), true);
  // empty turn
  assert.equal(w.onEvent({ type: "done" }), false);
  // error inside the turn
  w.onEvent({ type: "delta", text: "x" });
  w.onEvent({ type: "error", message: "boom" });
  assert.equal(w.onEvent({ type: "done" }), false);
  // result flagged as error
  w.onEvent({ type: "result", text: "x", is_error: true });
  assert.equal(w.onEvent({ type: "done" }), false);
  // a turn this view only joined (reconnect replay)
  w.onEvent({ type: "delta", text: "x" });
  assert.equal(w.onEvent({ type: "done", attached: true }), false);
  // a result-only answer counts
  w.onEvent({ type: "result", text: "final" });
  assert.equal(w.onEvent({ type: "done" }), true);
  // junk never throws
  assert.equal(w.onEvent(null), false);
  assert.equal(w.onEvent({}), false);
});

test("asks once, stores the flag before asking, opens the listing on Rate", async () => {
  const { d, calls } = deps({ answer: RATE });
  assert.equal(await maybeAskForReview(d), "rated");
  assert.equal(d.state.m.get(KEY_REVIEW_ASKED), true);
  assert.deepEqual(calls.open, [LISTING_URL]);
  assert.equal(await maybeAskForReview(d), "asked-before");
  assert.equal(calls.ask, 1);
});

test("declining or dismissing also counts as asked", async () => {
  for (const answer of [NO, undefined]) {
    const { d, calls } = deps({ answer });
    assert.equal(await maybeAskForReview(d), "declined");
    assert.equal(calls.open.length, 0);
    assert.equal(await maybeAskForReview(d), "asked-before");
  }
});

test("the setting switches it off and nothing is stored", async () => {
  const { d, calls } = deps({ enabled: () => false });
  assert.equal(await maybeAskForReview(d), "off");
  assert.equal(calls.ask, 0);
  assert.equal(d.state.m.has(KEY_REVIEW_ASKED), false);
});

test("other editors (VSCodium, Cursor) are not asked and keep the chance for later", async () => {
  const { d, calls } = deps({ isVsCode: () => false });
  assert.equal(await maybeAskForReview(d), "other-editor");
  assert.equal(calls.ask, 0);
  assert.equal(d.state.m.has(KEY_REVIEW_ASKED), false);
});

test("the setting is declared in package.json, defaults to on, and the host wires the watcher into the chat connection", () => {
  const pkg = JSON.parse(readFileSync(new URL("../vscode/package.json", import.meta.url)));
  const allProps = Object.assign({}, ...[pkg.contributes.configuration].flat().map((c) => c.properties));
  const p = allProps["corvinos.reviewPrompt"];
  assert.equal(p.type, "boolean");
  assert.equal(p.default, true);
  const host = readFileSync(new URL("../vscode/src/extension.js", import.meta.url), "utf8");
  assert.match(host, /require\("\.\/review"\)/);
  assert.match(host, /if \(turnWatch\.onEvent\(ev\)\) this\.askForReviewOnce\(\);/);
});
