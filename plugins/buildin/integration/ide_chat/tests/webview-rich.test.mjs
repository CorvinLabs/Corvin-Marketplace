// Attachments, generated media and background tasks in the built chat view, in a real Chromium with a fake host.
// Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }

const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8")
  .split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";

async function open(t, { canMove = false } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } });
  });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = () => page.evaluate(() => window.__posted);
  await send({ type: "state", conn: "connected", sid: "s1", canMove, sessions: [{ sid: "s1", title: "IDE chat" }, { sid: "s2", title: "Other" }] });
  return { page, send, posted, errors };
}
const stored = (name, size, mime, n = 0) => ({ name, size, mime, path: `attachments/${name}${n ? `_${n}` : ""}` });

test("Files and Folder ask the host; what it stored shows as chips that go with the next message", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  await page.click("#attach-files");
  assert.deepEqual((await posted()).at(-1), { type: "attachPick", kind: "files" });
  assert.match(await page.textContent("#attach-bar"), /Uploading/);
  await send({ type: "attached", files: [stored("report.csv", 12595, "text/csv"), stored("pixel.png", 70, "image/png")], failed: [] });
  assert.equal(await page.locator("#attach-bar .chip").count(), 2);
  assert.match(await page.textContent("#attach-bar"), /report\.csv.*12\.3 KB/);
  await page.fill("#input", "what is in these?");
  await page.press("#input", "Enter");
  const sent = (await posted()).filter((m) => m.type === "send").at(-1);
  assert.equal(sent.text, "what is in these?");
  assert.deepEqual(sent.attachments.map((a) => a.path), ["attachments/report.csv", "attachments/pixel.png"]);
  assert.equal(await page.locator("#attach-bar .chip").count(), 0, "the chips are spent once sent");
  assert.equal(await page.locator(".msg.user .chips .chip").count(), 2, "the sent message shows what it carried");
  await page.click("#attach-folder");
  assert.deepEqual((await posted()).at(-1), { type: "attachPick", kind: "folder" });
  await send({ type: "attached", files: [], failed: [] });          // the person cancelled the dialog
  assert.doesNotMatch(await page.textContent("#attach-bar"), /Uploading/);
  assert.deepEqual(errors, []);
});

test("a chip can be removed, a failed file is named, attachments alone can be sent", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "attached", files: [stored("a.txt", 10, "text/plain"), stored("b.txt", 10, "text/plain")], failed: [{ name: "big.bin", error: "is larger than 50 MB" }] });
  assert.match(await page.textContent("#attach-bar"), /big\.bin: is larger than 50 MB/);
  await page.locator("#attach-bar .chip-x").first().click();
  assert.equal(await page.locator("#attach-bar .chip").count(), 1);
  await page.press("#input", "Enter");                                // no text, one attachment: allowed
  const sent = (await posted()).filter((m) => m.type === "send").at(-1);
  assert.equal(sent.text, "");
  assert.deepEqual(sent.attachments.map((a) => a.name), ["b.txt"]);
});

test("while an answer runs the attachments wait; a command is sent without them", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "attached", files: [stored("a.txt", 10, "text/plain")], failed: [] });
  await page.fill("#input", "/engine");
  await page.press("#input", "Enter");
  const cmd = (await posted()).filter((m) => m.type === "send").at(-1);
  assert.deepEqual(cmd, { type: "send", text: "/engine", includeContext: true, attachments: [] });
  assert.equal(await page.locator("#attach-bar .chip").count(), 1, "the chip is kept for the next plain message");
  assert.match(await page.textContent("#log"), /next plain message, not with a command/);
  await send({ type: "event", event: { type: "done" } });
  await page.fill("#input", "go");
  await page.press("#input", "Enter");                                // a plain message starts an answer: now busy
  await send({ type: "attached", files: [stored("late.txt", 5, "text/plain")], failed: [] });
  const before = (await posted()).filter((m) => m.type === "send").length;
  await page.press("#input", "Enter");                                // empty text while busy: only the notice
  assert.equal((await posted()).filter((m) => m.type === "send").length, before);
  assert.match(await page.textContent("#log"), /go with your next message/);
});

test("a dropped file and a pasted image are read and handed to the host", { skip }, async (t) => {
  const { page, posted, errors } = await open(t);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["hello world"], "notes.txt", { type: "text/plain" }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "attachData"));
  const drop = (await posted()).find((m) => m.type === "attachData");
  assert.equal(drop.files.length, 1);
  assert.equal(drop.files[0].name, "notes.txt");
  assert.equal(Buffer.from(drop.files[0].b64, "base64").toString(), "hello world");
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
    const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    document.getElementById("input").dispatchEvent(ev);
  }, PNG_B64);
  await page.waitForFunction(() => window.__posted.filter((m) => m.type === "attachData").length === 2);
  const paste = (await posted()).filter((m) => m.type === "attachData").at(-1);
  assert.match(paste.files[0].name, /^pasted-\d{4}-\d{2}-\d{2}T[\d-]+\.png$/);
  assert.equal(paste.files[0].mime, "image/png");
  assert.deepEqual(errors, []);
});

test("a dropped folder is walked, flattened like the console does, and never enters node_modules", { skip }, async (t) => {
  const { page, posted } = await open(t);
  await page.evaluate(() => {
    const file = (name, text) => ({ isFile: true, isDirectory: false, name, file: (ok) => ok(new File([text], name, { type: "text/plain" })) });
    const dir = (name, children) => ({
      isFile: false, isDirectory: true, name,
      createReader() { let done = false; return { readEntries: (ok) => { if (done) ok([]); else { done = true; ok(children); } } }; },
    });
    const tree = dir("src", [file("main.ts", "a"), dir("app", [file("view.ts", "b")]), dir("node_modules", [file("junk.js", "c")]), dir(".git", [file("HEAD", "d")])]);
    const ev = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", { value: { types: ["Files"], items: [{ webkitGetAsEntry: () => tree }], files: [] } });
    window.dispatchEvent(ev);
  });
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "attachData"));
  const names = (await posted()).find((m) => m.type === "attachData").files.map((f) => f.name).sort();
  assert.deepEqual(names, ["src__app__view.ts", "src__main.ts"]);
});

test("an image artifact is fetched through the host and shown; Save asks the host", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  await send({ type: "event", event: { type: "artifact", name: "chart.png", path: "outputs/chart.png", mime: "image/png", size: 70, label: "live" } });
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "media"));
  const req = (await posted()).find((m) => m.type === "media");
  assert.equal(req.path, "outputs/chart.png");
  await send({ type: "mediaResult", id: req.id, ok: true, mime: "image/png", b64: PNG_B64 });
  await page.waitForFunction(() => { const i = document.querySelector(".artifact-img"); return i && i.complete && i.naturalWidth === 1; });
  assert.match(await page.getAttribute(".artifact-img", "src"), /^blob:/);
  assert.match(await page.textContent(".artifact-head"), /chart\.png/);
  await page.click(".artifact-save");
  assert.deepEqual((await posted()).at(-1), { type: "saveMedia", path: "outputs/chart.png", name: "chart.png" });
  assert.deepEqual(errors, [], "the Content-Security-Policy allows the blob image");
});

test("text, audio, video, large and other artifacts each get the right treatment", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  const ev = (a) => send({ type: "event", event: { type: "artifact", ...a } });
  await ev({ name: "data.json", path: "outputs/data.json", mime: "application/json", size: 20 });
  await ev({ name: "clip.mp4", path: "outputs/clip.mp4", mime: "video/mp4", size: 12 * 1024 * 1024 });
  await ev({ name: "huge.mp4", path: "outputs/huge.mp4", mime: "video/mp4", size: 40 * 1024 * 1024 });
  await ev({ name: "paper.pdf", path: "outputs/paper.pdf", mime: "application/pdf", size: 900 });
  await ev({ name: "talk.mp3", path: "outputs/talk.mp3", mime: "audio/mpeg", size: 2048 });
  await page.waitForFunction(() => window.__posted.filter((m) => m.type === "media").length === 2);
  const media = (await posted()).filter((m) => m.type === "media");
  assert.deepEqual(media.map((m) => m.path).sort(), ["outputs/data.json", "outputs/talk.mp3"], "the 12 MB video waits for a click, the 40 MB one and the pdf never load");
  const json = media.find((m) => m.path.endsWith(".json"));
  await send({ type: "mediaResult", id: json.id, ok: true, mime: "application/json", b64: Buffer.from('{"a":1}').toString("base64") });
  await page.waitForSelector(".artifact-text");
  assert.equal(await page.textContent(".artifact-text"), '{"a":1}');
  const mp3 = media.find((m) => m.path.endsWith(".mp3"));
  await send({ type: "mediaResult", id: mp3.id, ok: true, mime: "audio/mpeg", b64: Buffer.from([0xff, 0xfb, 0x90, 0x00]).toString("base64") });
  await page.waitForSelector(".artifact audio");
  const log = await page.textContent("#log");
  assert.match(log, /Show \(12\.0 MB\)/);
  assert.match(log, /too large to show here/);
  assert.match(log, /Save\.\.\. to open this file on your computer/);
  await send({ type: "mediaResult", id: "nobody", ok: false, error: "x" });   // an unknown id is ignored
  assert.deepEqual(errors, []);
});

test("a failed fetch says so and points at Save", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "event", event: { type: "artifact", name: "a.png", path: "outputs/a.png", mime: "image/png", size: 10 } });
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "media"));
  const req = (await posted()).find((m) => m.type === "media");
  await send({ type: "mediaResult", id: req.id, ok: false, error: "The console is not reachable" });
  await page.waitForFunction(() => /not reachable/.test(document.getElementById("log").textContent));
  assert.match(await page.textContent("#log"), /Use Save\.\.\. to get it/);
});

test("history: files an answer made sit under it; the console's attachment block becomes chips", { skip }, async (t) => {
  const { page, send } = await open(t);
  const header = "[Files in the session workdir — read them with the Read or Bash tool]\n- attachments/a.csv (1.5 KB, text/csv)\n- attachments/b b.png (0.1 KB, image/png)\n\nplease look";
  await send({ type: "history", turns: [
    { role: "user", parts: [{ kind: "text", text: header }] },
    { role: "assistant", parts: [{ kind: "text", text: "Done." }, { kind: "artifact", name: "out.txt", path: "outputs/out.txt", mime: "text/plain", size: 4 }] },
  ] });
  const user = await page.textContent(".msg.user .body");
  assert.equal(user, "please look", "the block is not shown as text");
  assert.equal(await page.locator(".msg.user .chip").count(), 2);
  assert.match(await page.textContent(".msg.user .chips"), /a\.csv.*1\.5 KB/);
  assert.equal(await page.locator(".msg.assistant .artifact").count(), 1);
  assert.match(await page.textContent(".msg.assistant"), /out\.txt/);
});

test("background work of the answer and the tasks of every chat are shown", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "event", event: { type: "bg_status", open: 2, children: [
    { id: "b1", kind: "bash", state: "running", age_s: 12, label: "npm test" },
    { id: "b2", kind: "agent", state: "running", age_s: 130, label: "research" }] } });
  const act = await page.textContent("#activity");
  assert.match(act, /Background: 2 running/);
  assert.match(act, /npm test/);
  assert.match(act, /2 min/);
  await send({ type: "tasks", sid: "s1", now: 1000, tasks: [
    { task_id: "t1", status: "running", instruction_preview: "build the report", started_at: 990 },
    { task_id: "t2", status: "completed", instruction_preview: "old job", ended_at: 100 },
    { task_id: "t3", status: "failed", instruction_preview: "recent failure", ended_at: 950 }],
  overview: { s2: { running: 1, pending: 2, failed: 0 } } });
  const text = await page.textContent("#activity");
  assert.match(text, /build the report/);
  assert.match(text, /recent failure/);
  assert.doesNotMatch(text, /old job/, "a task that ended long ago is not shown");
  assert.match(await page.locator("#chats option[value=s2]").textContent(), /Other\s+\[1 running, 2 queued\]/);
  assert.equal(await page.locator("#chats option[value=s1]").textContent(), "🟢 IDE chat", "its running task marks it");
  await page.click(".act-cancel");
  assert.deepEqual((await posted()).at(-1), { type: "cancelTask", sid: "s1", taskId: "t1" });
  // another chat's change must not empty the open chat's list
  await send({ type: "tasks", sid: "s1", overview: { s2: { running: 0, pending: 0, failed: 1 } } });
  assert.match(await page.textContent("#activity"), /build the report/);
  assert.match(await page.locator("#chats option[value=s2]").textContent(), /\[1 failed\]/);
  // a refreshed chat list (a state message) keeps the suffix
  await send({ type: "state", sessions: [{ sid: "s1", title: "IDE chat" }, { sid: "s2", title: "Other" }] });
  assert.match(await page.locator("#chats option[value=s2]").textContent(), /\[1 failed\]/);
});

test("when the chat moves to another place this view says so, and is usable again when it comes back", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "moved" });
  assert.equal(await page.evaluate(() => document.body.classList.contains("moved")), true);
  await send({ type: "active" });
  assert.equal(await page.evaluate(() => document.body.classList.contains("moved")), false);
});

test("the main area has no management buttons of its own: they live behind Settings", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  for (const id of ["move-chat", "delete-chat"]) {
    assert.equal(await page.locator(`header #${id}`).count(), 0, `${id} is not in the header`);
  }
  assert.equal(await page.locator("#move-chat").count(), 0, "the Move button is gone");
  assert.equal(await page.isHidden("#settings"), true);
  assert.equal(await page.isVisible("#delete-chat"), false, "Delete lives inside the closed panel");
  await page.click("#open-settings");
  assert.deepEqual((await posted()).at(-1), { type: "settingsOpen" });
  assert.equal(await page.isVisible("#delete-chat"), true);
  await send({ type: "settings", location: "right", canPlace: true, project: { id: "calc", title: "Calc" }, folderIsProject: false, hasFolder: true });
  assert.equal(await page.isVisible("#set-place-row"), true);
  assert.match(await page.textContent("#set-project"), /Calc/);
  assert.equal(await page.isVisible("#set-detach"), true);
  assert.equal(await page.isVisible("#set-setup"), true);
  // where the chat opens is no longer an inline picker here - one consolidated settings button for it instead (ADR-2368, T-0671)
  await page.click("#set-open-settings");
  assert.deepEqual((await posted()).at(-1), { type: "openSettings" });
  await page.click("#open-settings");
  await page.click("#set-attach");
  assert.deepEqual((await posted()).at(-1), { type: "attachProjectPick" });
  await page.click("#set-detach");
  assert.deepEqual((await posted()).at(-1), { type: "detachProject" });
  await page.click("#delete-chat");
  assert.deepEqual((await posted()).at(-1), { type: "deleteChat", sid: "s1" });
  await page.click("#open-settings");
  assert.equal(await page.locator("#settings #open-console").count(), 0, "the console button is not inside Settings");
  assert.equal(await page.locator("header #open-console").count(), 1, "it is in the header, always visible");
  await page.click("#open-console");
  assert.deepEqual((await posted()).at(-1), { type: "openConsole" });
});

test("settings: no project shows none; a folder that already is a project offers no set-up; the place row is for hosts that can place the chat", { skip }, async (t) => {
  const { page, send } = await open(t);
  await page.click("#open-settings");
  await send({ type: "settings", location: "left", canPlace: false, project: null, folderIsProject: true, hasFolder: true });
  assert.equal(await page.isHidden("#set-place-row"), true);
  assert.equal((await page.textContent("#set-project")).trim(), "none");
  assert.equal(await page.isHidden("#set-detach"), true);
  assert.equal(await page.isHidden("#set-setup"), true);
  await send({ type: "settings", location: "left", canPlace: false, project: null, folderIsProject: false, hasFolder: false });
  assert.equal(await page.isHidden("#set-setup"), true, "no folder open: nothing to set up");
  await page.click("#open-settings");
  assert.equal(await page.isHidden("#settings"), true, "the gear toggles");
});

test("switching chats while Settings is open asks for that chat's project again", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await page.click("#open-settings");
  const before = (await posted()).filter((m) => m.type === "settingsOpen").length;
  await send({ type: "state", sid: "s2", sessions: [{ sid: "s1", title: "IDE chat" }, { sid: "s2", title: "Other" }] });
  assert.equal((await posted()).filter((m) => m.type === "settingsOpen").length, before + 1);
});

// ---- findings of the independent review (2026-12-13), each pinned ------------------------------------------------------------------

test("files that arrive for another chat are not carried into this one; a switch drops what waits; unsent files come back", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "attached", sid: "s2", files: [stored("x.txt", 5, "text/plain")], failed: [] });     // s1 is open
  assert.equal(await page.locator("#attach-bar .chip").count(), 0);
  assert.match(await page.textContent("#attach-bar"), /attached to another chat/);
  await send({ type: "attached", sid: "s1", files: [stored("y.txt", 5, "text/plain")], failed: [] });
  assert.equal(await page.locator("#attach-bar .chip").count(), 1);
  await send({ type: "state", sid: "s2", sessions: [{ sid: "s1", title: "IDE chat" }, { sid: "s2", title: "Other" }] });
  assert.equal(await page.locator("#attach-bar .chip").count(), 0, "a chat switch drops the other chat's waiting files");
  // a message that could not be sent hands its (already uploaded) files back
  await send({ type: "restoreAttachments", sid: "s2", attachments: [stored("z.txt", 7, "text/plain")] });
  assert.equal(await page.locator("#attach-bar .chip").count(), 1);
  await send({ type: "restoreAttachments", sid: "s1", attachments: [stored("nope.txt", 7, "text/plain")] });
  assert.equal(await page.locator("#attach-bar .chip").count(), 1, "files of another chat are not restored here");
});

test("sending waits for an upload in progress; a host-started upload counts too", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "attaching" });                                   // the Explorer menu started an upload
  assert.match(await page.textContent("#attach-bar"), /Uploading/);
  await page.fill("#input", "go now");
  await page.press("#input", "Enter");
  assert.equal((await posted()).filter((m) => m.type === "send").length, 0, "nothing is sent while files are on their way");
  assert.match(await page.textContent("#log"), /still being uploaded/);
  await send({ type: "attached", sid: "s1", files: [stored("late.txt", 5, "text/plain")], failed: [] });
  await page.press("#input", "Enter");
  const sent = (await posted()).filter((m) => m.type === "send").at(-1);
  assert.deepEqual(sent.attachments.map((a) => a.name), ["late.txt"], "the upload is part of the message once it is done");
});

test("an empty dropped file is named and does not stop the others; a paste that carries text still pastes it", { skip }, async (t) => {
  const { page, posted, errors } = await open(t);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([""], "empty.txt", { type: "text/plain" }));
    dt.items.add(new File(["data"], "full.txt", { type: "text/plain" }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "attachData"));
  const data = (await posted()).find((m) => m.type === "attachData");
  assert.deepEqual(data.files.map((f) => f.name), ["full.txt"]);
  assert.match(await page.textContent("#attach-bar"), /empty\.txt \(is empty\)/);
  const prevented = await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([1, 2, 3])], "cell.png", { type: "image/png" }));
    dt.setData("text/plain", "A1");
    const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    document.getElementById("input").dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  assert.equal(prevented, false, "text on the clipboard is not swallowed");
  await page.waitForFunction(() => window.__posted.filter((m) => m.type === "attachData").length === 2);
  assert.deepEqual(errors, []);
});

test("two cards for one file share one request; a file the assistant rewrites is fetched again", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  const ev = (a) => send({ type: "event", event: { type: "artifact", name: "c.png", path: "outputs/c.png", mime: "image/png", size: 70, ...a } });
  await ev({});
  await ev({});
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "media"));
  assert.equal((await posted()).filter((m) => m.type === "media").length, 1, "one request for two cards");
  const first = (await posted()).find((m) => m.type === "media");
  await send({ type: "mediaResult", id: first.id, ok: true, mime: "image/png", b64: PNG_B64 });
  await page.waitForFunction(() => document.querySelectorAll(".artifact-img").length === 2);
  await ev({});                                                     // the same path written again in this answer
  await page.waitForFunction(() => window.__posted.filter((m) => m.type === "media").length === 2);
});

test("a finished task leaves the strip on time even when nothing else changes", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "tasks", sid: "s1", now: 1000, tasks: [{ task_id: "t1", status: "completed", instruction_preview: "just done", ended_at: 950 }], overview: {} });
  assert.match(await page.textContent("#activity"), /just done/);
  await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 120_000; });      // two minutes later, by this page's clock
  await send({ type: "tasks", sid: "s1", overview: { s2: { running: 1, pending: 0, failed: 0 } } });   // an overview-only message re-renders
  assert.equal(await page.isHidden("#activity"), true, "the old finish is gone");
});

test("a view that is not live offers to take the chat back", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  assert.equal(await page.isHidden("#moved"), true);
  await send({ type: "moved" });
  assert.equal(await page.isVisible("#moved"), true);
  await page.click("#moved-here");
  assert.deepEqual((await posted()).at(-1), { type: "useHere" });
  await send({ type: "active" });
  assert.equal(await page.isHidden("#moved"), true);
});

// ---- the project assistant and a docs/ folder the person already has ------------------------------------------------------------------

async function openWizard(page, send, posted, workspace) {
  await send({ type: "readiness", items: [{ id: "project", label: "Project", state: "warn", detail: "x", action: { id: "project", label: "Set up project" } }], workspace });
  const apiSeen = (await posted()).filter((m) => m.type === "api").length;
  await page.click("#onboard .ob-row button");
  return apiSeen;
}

test("a folder with its own docs/ is explained in the banner before anything is registered; nothing is asked of the console", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  const before = (await posted()).filter((m) => m.type === "api").length;
  await send({ type: "readiness", items: [{ id: "project", label: "Project", state: "warn", detail: "x", action: { id: "recheck", label: "Check again" } }], workspace: { name: "CorvinOS", path: "/p/CorvinOS", projectId: null, docsOccupied: true, canConvert: false } });
  assert.equal(await page.isVisible("#convert"), true);
  assert.match(await page.textContent("#convert .cv-text"), /already has its own docs\/ folder/);
  assert.equal(await page.isHidden("#convert .cv-opts"), true, "no consent question for something that cannot be done");
  assert.equal((await posted()).filter((m) => m.type === "api").length, before, "no template list, no adopt");
  assert.equal(await page.textContent("#convert-run"), "Move docs/ to documentation/");
  await page.click("#convert-alt");
  assert.deepEqual((await posted()).at(-1), { type: "fix", id: "recheck" });
  await page.click("#convert-run");
  assert.deepEqual((await posted()).at(-1), { type: "moveDocs" }, "one click asks the host to move it; the host asks the person to confirm");
});

test("the CorvinOS source folder is not asked to rename its docs/: it explains and offers the built-in project", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "readiness", items: [{ id: "project", label: "Project", state: "warn", detail: "x" }], workspace: { name: "CorvinOS", path: "/p/CorvinOS", projectId: null, docsOccupied: true, canConvert: false, corvinSource: true } });
  assert.equal(await page.isVisible("#convert"), true);
  assert.match(await page.textContent("#convert .cv-text"), /CorvinOS source folder itself/);
  assert.doesNotMatch(await page.textContent("#convert .cv-text"), /Move your docs/);
  assert.equal(await page.isHidden("#convert-alt"), true);
  assert.equal(await page.textContent("#convert-run"), "Attach the Corvin project");
  await page.click("#convert-run");
  assert.deepEqual((await posted()).at(-1), { type: "attachBuiltin" });
  assert.equal(await page.locator("#onboard .ob-row").count(), 0, "the card does not repeat the project step");
});

test("a scaffold refusal that still comes back is put in plain words", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await openWizard(page, send, posted, { name: "App", path: "/p/App", projectId: null, docsOccupied: false });
  const answer = async (match, reply) => {
    await page.waitForFunction((p) => window.__posted.some((m) => m.type === "api" && m.path.includes(p) && !m.__done), match);
    const req = (await posted()).filter((m) => m.type === "api" && m.path.includes(match)).at(-1);
    await send({ type: "apiResult", id: req.id, ...reply });
  };
  await answer("/templates", { ok: true, data: { templates: [{ id: "software-development", title: "Software engineering", features: ["core", "kb"] }] } });
  await page.waitForFunction(() => !document.getElementById("wizard-run").disabled);
  await page.click("#wizard-run");
  await answer("/adopt", { ok: true, data: { id: "app" } });
  await answer("/features", { ok: false, error: { message: "knowledge base scaffold failed: the directory exists and was not created by the Knowledge Graph plugin" } });
  await page.waitForFunction(() => /already has its own docs\/ folder/.test(document.getElementById("wizard-log").textContent));
  assert.doesNotMatch(await page.textContent("#wizard-log"), /scaffold failed/);
});

// ---- native controls (the voice summary's audio player) follow the IDE's brightness -------------------------------------------------------

async function openThemed(t, vars) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => { window.acquireVsCodeApi = () => ({ postMessage() {} }); });
  const themed = html.split("testnonce123").join("testnonce123");   // the template is already filled except the theme
  const css = ":root{" + Object.entries(vars).map(([k, v]) => `--vscode-${k}:${v};`).join("") + "}";
  const page_html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join(css);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: page_html }));
  await page.goto("http://corvin.test/");
  return page;
}

test("the page tells the browser whether the IDE is dark or light, so the audio player is drawn to match", { skip }, async (t) => {
  const dark = await openThemed(t, { "sideBar-background": "#252526", foreground: "#cccccc" });
  assert.equal(await dark.evaluate(() => document.documentElement.style.colorScheme), "dark");
  const light = await openThemed(t, { "sideBar-background": "#f3f3f3", foreground: "#616161" });
  assert.equal(await light.evaluate(() => document.documentElement.style.colorScheme), "light");
  // a theme change while the page is open (VS Code changes the body's classes and variables): re-read
  await light.evaluate(() => { document.documentElement.style.setProperty("--vscode-sideBar-background", "#1f1f1f"); document.body.className = "vscode-dark"; });
  await light.waitForFunction(() => document.documentElement.style.colorScheme === "dark");
  // a voice summary's player really is built, and carries the scheme
  await dark.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "x" }] } })));
  await dark.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "event", event: { type: "voice", name: "v.mp3", path: "voice/v.mp3", mime: "audio/mpeg", size: 100 } } })));
  assert.equal(await dark.locator(".artifact.voice audio").count(), 1);
});

test("the CorvinOS source folder with the built-in project attached shows no banner and no setup row to click", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "readiness", items: [{ id: "project", label: "Project", state: "ok", detail: "attached" }], workspace: { name: "CorvinOS", path: "/p/CorvinOS", projectId: "corvin", docsOccupied: false, canConvert: false, corvinSource: true } });
  assert.equal(await page.isHidden("#convert"), true, "the explanation is gone once the project is attached");
  assert.equal(await page.locator("#onboard .ob-row").count(), 1, "the project row is shown again as a status");
});
