// The console's Storage page is a row of the Workspace group, and is offered nowhere else.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const Module = require("node:module");
const realLoad = Module._load;
class TreeItem { constructor(label) { this.label = label; } }
const vscode = {
  TreeItem, ThemeIcon: class {}, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  EventEmitter: class { event = () => ({ dispose() {} }); fire() {} },
  workspace: { getConfiguration: () => ({ get: () => undefined }) },
  window: {}, commands: {},
};
Module._load = function (request, ...rest) { return request === "vscode" ? vscode : realLoad.call(this, request, ...rest); };
const { WindowsTree } = require(join(root, "vscode/src/windowsTree.js"));
Module._load = realLoad;

const STORAGE = { id: "storage", route: "/app/storage", title: "Storage", group: "primary" };
const DASH = { id: "dashboard", route: "/app/dashboard", title: "Dashboard", group: "primary" };
const tree = (panels) => new WindowsTree({ onChange() {}, windows: new Map() }, null,
  { onChange() {}, open: new Map(), visible: () => ({ panels, held: [] }) });
const labels = (rows) => rows.map((r) => r.label);

test("Storage is a Workspace row when the console offers it, and not listed a second time", () => {
  const t = tree([STORAGE, DASH]);
  assert.ok(labels(t.getChildren({ id: "group:core" })).includes("Storage"));
  assert.deepEqual(labels(t.consoleItems("Overview")), ["Dashboard"]);
});

test("without the page there is no Storage row", () => {
  assert.ok(!labels(tree([DASH]).getChildren({ id: "group:core" })).includes("Storage"));
});
