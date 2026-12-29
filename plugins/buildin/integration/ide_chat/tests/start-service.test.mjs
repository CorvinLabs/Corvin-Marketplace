// A registered service is started through its service manager, never doubled by corvinos-serve on the same port.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeVscode } from "./support/fake-vscode.cjs";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const realLoad = Module._load;
const { vscode } = makeVscode({ folders: [] });
Module._load = function (request, ...rest) { return request === "vscode" ? vscode : realLoad.call(this, request, ...rest); };
const { startRegisteredService } = require("../vscode/src/extension.js");
Module._load = realLoad;

function homeWith(rel) {
  const home = mkdtempSync(join(tmpdir(), "svc-"));
  if (rel) { mkdirSync(dirname(join(home, rel)), { recursive: true }); writeFileSync(join(home, rel), ""); }
  return home;
}

function recorder(status = 0) {
  const calls = [];
  return { calls, run: (file, args) => { calls.push([file, ...args].join(" ")); return { status }; } };
}

test("linux with the unit: systemctl starts it", async () => {
  const r = recorder();
  assert.equal(await startRegisteredService(8765, r.run, "linux", homeWith(".config/systemd/user/corvin-webui.service")), true);
  assert.equal(r.calls.at(-1), "systemctl --user start corvin-webui.service");
});

test("no unit, another port, or systemctl failing: corvinos-serve is left to start it", async () => {
  const r = recorder();
  assert.equal(await startRegisteredService(8765, r.run, "linux", homeWith()), false);
  assert.equal(await startRegisteredService(9000, r.run, "linux", homeWith(".config/systemd/user/corvin-webui.service")), false);
  assert.equal(r.calls.length, 0);
  assert.equal(await startRegisteredService(8765, recorder(1).run, "linux", homeWith(".config/systemd/user/corvin-webui.service")), false);
});
