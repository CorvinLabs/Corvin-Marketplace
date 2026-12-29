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
    // The master on/off switch (user feedback 2026-12-24): invalidate() is called wherever the setting
    // changes (extension.js's status bar item), so toggling it off removes this lens live, not just on reload.
    if (vscode.workspace.getConfiguration("corvinos").get("voiceSummary.enabled") === false) return [];
    const filePath = document.uri.fsPath;
    const content = document.getText();
    if (isExcluded(filePath) || !content.trim()) return [];
    const kind = detectKind(filePath, content);
    const profile = this.engine.profile();
    const key = this.engine.cacheKeyFor({ filePath, profile, content, lengthMinutes: this.engine.lengthMinutes() });
    const hit = this.engine.cache.get(key);
    const title = hit ? `Voice Summary: show (${profile})` : `Voice Summary: generate (${profile})`;
    const range = new vscode.Range(0, 0, 0, 0);
    return [new vscode.CodeLens(range, { title: `$(megaphone) ${title}`, command: "corvinos.voiceSummary.generateForActive", arguments: [document.uri, kind] })];
  }
}

module.exports = { VoiceSummaryLens };
