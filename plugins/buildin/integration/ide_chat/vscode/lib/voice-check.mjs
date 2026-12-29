// Did the voice that read the summary match the language of the answer? (docs/ADR-0015) Pure: no I/O, no `vscode`.
//   assess({lang, voice})  -> {ok: true} | {ok: false, kind, text}
// `voice` is what the console reports on every spoken summary (X-Corvin-TTS-* headers): {provider, voice, model, lastResort, skipped}.
// A voice of the wrong language is the most audible defect of the product - an English accent on a German answer - and the cause is almost
// never in the plugin: the online voice was unreachable, no offline voice of the language was installed, or the OpenAI key cannot use the
// model that takes an accent hint. The console says which; this says it in words, once, instead of leaving a person with a wrong voice and no idea why.
const NAMES = {
  de: "German", en: "English", fr: "French", es: "Spanish", it: "Italian", pt: "Portuguese", nl: "Dutch", pl: "Polish", ru: "Russian", ja: "Japanese",
  zh: "Chinese", ko: "Korean", ar: "Arabic", tr: "Turkish", sv: "Swedish", da: "Danish", no: "Norwegian", nb: "Norwegian", fi: "Finnish", el: "Greek",
  cs: "Czech", he: "Hebrew", hi: "Hindi", th: "Thai", hu: "Hungarian", ro: "Romanian", uk: "Ukrainian", vi: "Vietnamese", id: "Indonesian",
};

const withArticle = (name) => `${/^[AEIOU]/i.test(name) ? "an" : "a"} ${name}`;
const baseOf = (code) => String(code ?? "").trim().toLowerCase().replace(/_/g, "-").split("-")[0];

/** The language an edge (`de-DE-KatjaNeural`) or Piper (`de_DE-thorsten-medium`) voice name carries; "" for a name that names none (OpenAI's `nova`). */
export function voiceLanguage(name) {
  const m = /^([a-z]{2,3})[-_][A-Za-z]{2,4}(?:[-_]|$)/.exec(String(name ?? "").trim());
  return m ? m[1].toLowerCase() : "";
}

/** One skip token of `X-Corvin-TTS-Skipped` (`edge=TimeoutError`) as a reason in words. */
export function reasonOf(token) {
  const [tier, why = ""] = String(token).split("=");
  const t = `${tier}=${why}`;
  if (t === "edge=TimeoutError" || t === "edge=CancelledError") return "the online voice did not answer in time";
  if (tier === "edge" && /Error$|Exception$/.test(why) && why !== "TimeoutError") return `the online voice could not be reached (${why})`;
  if (t === "edge=not_installed") return "the online voice component (edge-tts) is not installed";
  if (t === "edge=no_voice") return "the online voices have none for this language";
  if (t === "edge=empty") return "the online voice returned no audio";
  if (t === "openai=no_key") return "no OpenAI key is set";
  if (tier === "openai" && /^model_unavailable_\d{3}$/.test(why)) return "the OpenAI key cannot use the model that speaks with the right accent (gpt-4o-mini-tts)";
  if (t === "openai=accent_deferred") return "";
  if (t === "openai=unreachable") return "the OpenAI endpoint is unreachable from this computer";
  if (tier === "openai") return `the OpenAI voice failed (${why})`;
  if (t === "piper=no_model") return "no offline voice for this language is installed";
  if (t === "piper=not_installed") return "the offline voice component (Piper) is not installed";
  if (t === "cloud=local_only") return "online voices are switched off (local-only mode)";
  return "";
}

/** The reasons of a skip list, in words, without repeats. */
export function reasons(skipped) {
  const out = [];
  for (const tok of String(skipped ?? "").split(";").map((s) => s.trim()).filter(Boolean)) {
    const r = reasonOf(tok);
    if (r && !out.includes(r)) out.push(r);
  }
  return out;
}

const HOW_TO = "Check that this computer can reach the internet (the online voices need it), or set up a voice for this language in the console under Settings > Voice.";

/**
 * @param {{lang?: string, voice?: {provider?: string, voice?: string, model?: string, lastResort?: string, skipped?: string}|null}} facts
 *        lang: the language the console spoke (X-Corvin-Lang); voice: what it reports about the voice that spoke it.
 */
export function assess({ lang, voice } = {}) {
  const want = baseOf(lang);
  const v = voice && typeof voice === "object" ? voice : null;
  if (!want || !v) return { ok: true };
  const name = NAMES[want] ?? want;
  const why = reasons(v.skipped);
  const because = why.length ? ` Why: ${why.join("; ")}.` : "";
  // 1. the console itself says it used a voice of another language (the documented last resort)
  if (v.lastResort) {
    return { ok: false, kind: "other_language_voice", lang: want, text: `The ${name} answer was read by an offline voice of another language, because no ${name} voice could be used.${because} ${HOW_TO}` };
  }
  // 2. the voice's own name carries a language: it must be the answer's
  const spoken = voiceLanguage(v.voice);
  if (spoken && spoken !== want && !(want === "no" && spoken === "nb") && !(want === "nb" && spoken === "no")) {
    return { ok: false, kind: "voice_language", lang: want, text: `The ${name} answer was read with ${withArticle(NAMES[spoken] ?? spoken)} voice.${because} ${HOW_TO}` };
  }
  // 3. an OpenAI voice without the accent hint (the tts-1 family) reads every language but English with an English accent
  const openai = /(?:^|:)openai$/.test(String(v.provider ?? ""));
  if (openai && want !== "en" && v.model && !/^gpt-4o/i.test(v.model)) {
    return { ok: false, kind: "accent", lang: want, text: `The ${name} answer was read by the OpenAI model ${v.model}, which has no accent control and speaks ${name} with an English accent.${because} Use gpt-4o-mini-tts (a key whose project has access) or an online voice of this language.` };
  }
  return { ok: true };
}
