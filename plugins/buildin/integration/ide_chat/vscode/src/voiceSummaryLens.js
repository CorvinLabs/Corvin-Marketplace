"use strict";
// The "overall in VS Code" guarantee of CONCEPT-0149: one CodeLens above line 1 of every code file and every ADR markdown file,
// so the feature is reachable without opening the sidebar first. Modelled on LineAnchors (lineanchors.js): a thin provider that asks
// the shared engine for state and never does I/O itself.
const vscode = require("vscode");
const { detectKind, isExcluded } = require("./voiceSummary");

class VoiceSummaryLens {
  /** @param {{cacheKey: Function, cache: import("./voiceSummary").VoiceSummaryCache, profile: Function}} engine */
  constructor(engine) {
    this.engine = engine;
    this._changed = new vscode.EventEmitter();
    this.onDidChangeCodeLenses = this._changed.event;
  }

  invalidate() { this._changed.fire(); }
  dispose() { this._changed.dispose(); }

  provideCodeLenses(document) {
    if (document.uri.scheme !== "file") return [];
    const filePath = document.uri.fsPath;
    const content = document.getText();
    if (isExcluded(filePath) || !content.trim()) return [];
    const kind = detectKind(filePath, content);
    const profile = this.engine.profile();
    const key = this.engine.cacheKeyFor({ filePath, profile, content });
    const hit = this.engine.cache.get(key);
    const title = hit ? `Voice Summary: show (${profile})` : `Voice Summary: generate (${profile})`;
    const range = new vscode.Range(0, 0, 0, 0);
    return [new vscode.CodeLens(range, { title: `$(megaphone) ${title}`, command: "corvinos.voiceSummary.generateForActive", arguments: [document.uri, kind] })];
  }
}

module.exports = { VoiceSummaryLens };
