// The webview's generic "api" relay and the CorvinTV "videoMedia" relay (ChatController.onMessage, vscode/src/extension.js) must
// answer with the same plain "CorvinOS is not connected" wording used elsewhere in this file when `this.client` is null (the
// console hasn't come up yet) - never let the TypeError from calling a method on null leak through as the error text (it did:
// "Cannot read properties of null (reading 'api')", reported from a real Windows run of the CorvinTV tab before a console existed).
// No Playwright needed: this runs the real ChatController class (vscode/src/extension.js) against the fake-vscode.cjs model, the
// same pattern tests/link-jump.test.mjs uses for the editor-open path.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { makeVscode } = require("./support/fake-vscode.cjs");

function host(dir) {
  const vs = makeVscode({ folders: [dir] });
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vs.vscode : realLoad.call(this, request, ...rest); };
  let ext;
  try {
    delete require.cache[require.resolve(join(root, "vscode/src/extension.js"))];
    ext = require(join(root, "vscode/src/extension.js"));
  } finally { Module._load = realLoad; }
  const posts = [];
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { post: (m) => posts.push(m), client: null, sid: null, sessions: [], nav: null });
  return { ctl, posts };
}

test('the "api" relay answers "CorvinOS is not connected" instead of a raw TypeError when the console is not up yet', async () => {
  const dir = mkdtempSync(join(tmpdir(), "ide-null-client-"));
  try {
    const { ctl, posts } = host(dir);
    await ctl.onMessage({ type: "api", id: "w1", method: "GET", path: "/v1/console/video/templates" });
    assert.equal(posts.length, 1);
    assert.equal(posts[0].type, "apiResult");
    assert.equal(posts[0].id, "w1");
    assert.equal(posts[0].ok, false);
    assert.equal(posts[0].error.message, "CorvinOS is not connected");
    assert.doesNotMatch(posts[0].error.message, /Cannot read propert/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the CorvinTV "videoMedia" relay answers the same way when the console is not up yet', async () => {
  const dir = mkdtempSync(join(tmpdir(), "ide-null-client-video-"));
  try {
    const { ctl, posts } = host(dir);
    await ctl.onMessage({ type: "videoMedia", id: "vm1", jobId: "job_deadbeef" });
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0], { type: "videoResult", id: "vm1", ok: false, error: "CorvinOS is not connected" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
