// Attachments of a CorvinTV brief (VS Code host). The console takes the material of a video as text: up to 4 sources of 20,000 characters.
// Files are read here, under the same rules as the chat's attachments (attachments.js: links never followed, secrets in a folder left out);
// a folder, or more files than there are sources, becomes ONE source that names every file it holds. A PDF is read by the console.
// Pure Node, no vscode import, so it runs under `node --test`.
"use strict";
const path = require("path");
const { collect, readItem, MAX_FILES } = require("./attachments.js");

const SOURCE_CHARS = 20_000;
const MAX_SOURCES = 4;
const MAX_FILE_BYTES = 2 * 1024 * 1024;       // the console's own limit for one upload
const MIN_SHARE = 400;                        // a file in a bundle gets at least this much, or the rest of the files is only listed

/** The text of a file, or null when it is none. UTF-8, UTF-16 with its mark (PowerShell and Notepad write it) and the old Windows encoding. */
function textOf(data) {
  const tidy = (s) => s.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  const utf16 = data[0] === 0xff && data[1] === 0xfe ? "utf-16le" : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : null;
  if (utf16) { try { return tidy(new TextDecoder(utf16, { fatal: true }).decode(data)); } catch { return null; } }
  if (data.subarray(0, 8000).includes(0)) return null;
  try { return tidy(new TextDecoder("utf-8", { fatal: true }).decode(data)); } catch { /* not UTF-8 */ }
  // a binary file is full of control characters, a text in the old encoding has none
  if (data.subarray(0, 8000).some((b) => b < 32 && b !== 9 && b !== 10 && b !== 12 && b !== 13)) return null;
  return tidy(new TextDecoder("windows-1252").decode(data));
}

/** README first, then the files nearest to the top: what explains a folder stands before what it is made of. */
function rank(name) {
  const base = name.split("__").pop().toLowerCase();
  return (base.startsWith("readme") ? 0 : 1) * 1000 + name.split("__").length;
}

/** Many files as one text of at most `limit` characters: the list of files, then each one's text; short files whole, long ones cut. */
function bundle(files, limit = SOURCE_CHARS) {
  const sorted = [...files].sort((a, b) => rank(a.name) - rank(b.name) || (a.name < b.name ? -1 : 1));
  const label = (f) => f.name.split("__").join("/");
  let list = `Files (${sorted.length}):\n${sorted.map((f) => `- ${label(f)}`).join("\n")}`;
  const maxList = Math.floor(limit / 5);
  if (list.length > maxList) list = `${list.slice(0, maxList - 4)}\n...`;
  const head = (f) => `\n\n=== ${label(f)} ===\n`;
  let room = limit - list.length;
  const taken = [];
  for (const f of sorted) {
    if (room - head(f).length - 5 < MIN_SHARE) break;
    taken.push(f);
    room -= head(f).length + Math.min(MIN_SHARE, f.text.length) + 5;
  }
  // what is left is shared out, the short files first, so that one long file cannot crowd out the others
  const share = new Map(taken.map((f) => [f, Math.min(MIN_SHARE, f.text.length)]));
  const open = taken.filter((f) => f.text.length > MIN_SHARE).sort((a, b) => a.text.length - b.text.length);
  open.forEach((f, i) => {
    const more = Math.min(f.text.length - MIN_SHARE, Math.max(0, Math.floor(room / (open.length - i))));
    share.set(f, MIN_SHARE + more);
    room -= more;
  });
  const cut = (f) => (f.text.length <= share.get(f) ? f.text : `${f.text.slice(0, share.get(f))}\n...`);
  return list + taken.map((f) => head(f) + cut(f)).join("");
}

/** One source: {name, text, chars, files, truncated}. */
function single(f) {
  return { name: f.name.slice(-120), text: f.text.slice(0, SOURCE_CHARS), chars: f.text.length, files: 1, truncated: f.text.length > SOURCE_CHARS };
}
function group(name, files, leftOut = 0) {
  const chars = files.reduce((n, f) => n + f.text.length, 0);
  const text = bundle(files);
  return { name: name.slice(0, 120), text, chars, files: files.length, truncated: chars > text.length, ...(leftOut ? { leftOut } : {}) };
}

/** Reads items [{name, read: () => {data}}] into [{name, text}]; `readPdf(name, data)` asks the console. */
async function readTexts(items, readPdf, failed) {
  const out = [];
  for (const it of items) {
    try {
      const data = (await it.read()).data;
      if (!data.length) throw new Error("is empty");
      if (data.length > MAX_FILE_BYTES) throw new Error("is larger than 2 MB");
      const text = /\.pdf$/i.test(it.name) ? String(await readPdf(it.name, data) || "").trim() : textOf(data);
      if (text === null) throw new Error("is not a text file or PDF");
      if (!text) throw new Error("holds no text");
      out.push({ name: it.name, text });
    } catch (e) {
      failed.push({ name: it.name, error: e.message });
    }
  }
  return out;
}

/** Picked paths (files and folders) as sources: a folder is one source, single files are one each while there is room. */
async function sourcesFromPaths(paths, readPdf, room = MAX_SOURCES) {
  const sources = [];
  const failed = [];
  const single_ = [];
  const fs = require("fs");
  for (const p of paths) {
    const { items, skipped, truncated } = collect([p]);
    failed.push(...skipped);
    if (truncated) failed.push({ name: path.basename(p), error: `only the first ${MAX_FILES} files were read` });
    let isDir = false;
    try { isDir = fs.lstatSync(p).isDirectory(); } catch { /* collect has reported it */ }
    if (!isDir) { single_.push(...items.map((i) => ({ name: i.name, read: () => readItem(i) }))); continue; }
    // in a folder, what is no text (an image, a binary) is simply not part of a brief: it is counted, not reported file by file
    const quiet = [];
    const texts = await readTexts(items.filter((i) => !/\.pdf$/i.test(i.name)).map((i) => ({ name: i.name, read: () => readItem(i) })), readPdf, quiet);
    if (texts.length) sources.push(group(`${path.basename(path.resolve(p))}/`, texts, items.length - texts.length));
    else if (!skipped.length) failed.push({ name: path.basename(p), error: "holds no text files" });
  }
  const texts = await readTexts(single_, readPdf, failed);
  return { sources: [...sources, ...pack(texts, room - sources.length)], failed };
}

/** Files the view read itself (a drop): [{name, data, folder}]; `folder` says that the name carries a path ("src__app.ts"). */
async function sourcesFromData(files, readPdf, room = MAX_SOURCES) {
  const failed = [];
  const folders = new Map();
  const loose = [];
  for (const f of files) {
    const item = { name: f.name, read: () => ({ data: f.data }) };
    const top = f.folder === true && f.name.includes("__") ? f.name.split("__")[0] : "";
    if (top) folders.set(top, [...(folders.get(top) || []), item]); else loose.push(item);
  }
  const sources = [];
  for (const [top, items] of folders) {
    const texts = await readTexts(items.filter((i) => !/\.pdf$/i.test(i.name)), readPdf, []);
    if (texts.length) sources.push(group(`${top}/`, texts, items.length - texts.length)); else failed.push({ name: top, error: "holds no text files" });
  }
  const texts = await readTexts(loose, readPdf, failed);
  return { sources: [...sources, ...pack(texts, room - sources.length)], failed };
}

function pack(texts, room) {
  if (texts.length <= Math.max(1, room)) return texts.map(single);
  return [group(`${texts.length} files`, texts)];
}

module.exports = { sourcesFromPaths, sourcesFromData, bundle, textOf, SOURCE_CHARS, MAX_SOURCES, MAX_FILE_BYTES };
