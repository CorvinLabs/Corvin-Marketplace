// The one-time request for a Marketplace rating: asked once, after the first answer that finished without an
// error, and never again (whatever the answer). Off with the setting corvinos.reviewPrompt. Nothing is sent
// anywhere: a person who chooses "Rate" gets the listing opened in the browser, nothing else happens.
"use strict";

const KEY_REVIEW_ASKED = "corvinos.reviewAsked";
const SETTING = "reviewPrompt";
const LISTING_URL = "https://marketplace.visualstudio.com/items?itemName=corvinos.corvinos-chat&ssr=false#review-details";
const QUESTION = "Your first CorvinOS answer is done. If the extension helps you, a rating on the Marketplace helps others find it.";
const RATE = "Rate CorvinOS";
const NO = "No thanks";

/** Follows one chat connection's events and says when a turn of its own finished successfully:
 *  a `done` that is not a replayed (attached) turn, with an answer and no error in between. */
class TurnWatch {
  constructor() { this.reset(); }
  reset() { this.answered = false; this.failed = false; }
  /** @returns {boolean} true exactly when `ev` ends a successful turn */
  onEvent(ev) {
    if (!ev || typeof ev.type !== "string") return false;
    switch (ev.type) {
      case "delta":
        if (typeof ev.text === "string" && ev.text.trim()) this.answered = true;
        return false;
      case "result":
        if (ev.is_error === true) this.failed = true;
        else if (typeof ev.text === "string" && ev.text.trim()) this.answered = true;
        return false;
      case "error":
        this.failed = true;
        return false;
      case "done": {
        const ok = this.answered && !this.failed && !ev.attached && !ev.error && !ev.interrupted;
        this.reset();
        return ok;
      }
      default:
        return false;
    }
  }
}

/**
 * Asks once. `deps`: { state: {get, update} (globalState), enabled: () => boolean, isVsCode: () => boolean,
 * ask: (question, ...buttons) => Promise<string|undefined>, open: (url) => Promise<unknown> }.
 * The flag is stored BEFORE the question is shown, so two windows or a crash cannot ask twice.
 * @returns {Promise<"off"|"asked-before"|"other-editor"|"rated"|"declined">}
 */
async function maybeAskForReview(deps) {
  if (!deps.enabled()) return "off";
  if (deps.state.get(KEY_REVIEW_ASKED, false)) return "asked-before";
  // The link leads to the VS Code Marketplace; VSCodium, Cursor and the like install from elsewhere, so they are not asked.
  if (!deps.isVsCode()) return "other-editor";
  await deps.state.update(KEY_REVIEW_ASKED, true);
  const choice = await deps.ask(QUESTION, RATE, NO);
  if (choice === RATE) {
    await deps.open(LISTING_URL);
    return "rated";
  }
  return "declined";
}

module.exports = { TurnWatch, maybeAskForReview, KEY_REVIEW_ASKED, SETTING, LISTING_URL, QUESTION, RATE, NO };
