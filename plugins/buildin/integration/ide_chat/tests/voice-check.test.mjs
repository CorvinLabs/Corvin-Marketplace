// A voice that does not match the answer's language is explained, once (docs/ADR-0015): the rules of shared/client/voice-check.mjs, and the real
// client carrying the console's X-Corvin-TTS-* headers into them. The scenarios are the ones a fresh install meets.
import test from "node:test";
import assert from "node:assert/strict";
import { assess, voiceLanguage, reasons, reasonOf } from "../shared/client/voice-check.mjs";

const GERMAN = "Hallo! Wie kann ich dir heute helfen? Ich habe die Datei geändert und die Tests laufen jetzt wieder durch.";

test("voiceLanguage: edge and Piper names carry a language, OpenAI's names do not", () => {
  for (const [name, want] of [["de-DE-KatjaNeural", "de"], ["en_US-lessac-medium", "en"], ["de_DE-thorsten-medium", "de"], ["zh-CN-XiaoxiaoNeural", "zh"], ["nb-NO-PernilleNeural", "nb"],
    ["nova", ""], ["shimmer", ""], ["", ""], [null, ""], ["onyx", ""]]) assert.equal(voiceLanguage(name), want, String(name));
});

test("reasons: the console's skip tokens in words, each once, never the raw token", () => {
  const w = reasons("openai=model_unavailable_404;openai=accent_deferred;edge=TimeoutError;piper=no_model;edge=TimeoutError");
  assert.deepEqual(w, ["the OpenAI key cannot use the model that speaks with the right accent (gpt-4o-mini-tts)", "the online voice did not answer in time",
    "no offline voice for this language is installed"]);
  assert.deepEqual(reasons(""), []);
  assert.deepEqual(reasons(null), []);
  assert.equal(reasonOf("edge=not_installed"), "the online voice component (edge-tts) is not installed");
  assert.match(reasonOf("edge=ClientConnectorCertificateError"), /could not be reached \(ClientConnectorCertificateError\)/);
  assert.equal(reasonOf("something=else"), "", "an unknown token is silent, not guessed");
});

test("assess: a fresh Windows install whose online voice cannot be reached and has no German offline voice - the English offline voice read German", () => {
  const a = assess({ lang: "de", voice: { provider: "say.py:piper", voice: "en_US-lessac-medium", model: "", lastResort: "piper-other-language", skipped: "edge=TimeoutError;piper=no_model" } });
  assert.equal(a.ok, false);
  assert.equal(a.kind, "other_language_voice");
  assert.match(a.text, /The German answer was read by an offline voice of another language/);
  assert.match(a.text, /the online voice did not answer in time/);
  assert.match(a.text, /no offline voice for this language is installed/);
  assert.match(a.text, /Settings > Voice/);
});

test("assess: an OpenAI key without gpt-4o-mini-tts - tts-1 reads German with an English accent", () => {
  const a = assess({ lang: "de", voice: { provider: "say.py:openai", voice: "nova", model: "tts-1", skipped: "openai=model_unavailable_404;edge=TimeoutError" } });
  assert.equal(a.ok, false);
  assert.equal(a.kind, "accent");
  assert.match(a.text, /OpenAI model tts-1, which has no accent control and speaks German with an English accent/);
  assert.match(a.text, /the online voice did not answer in time/);
});

test("assess: a voice whose own name is another language is caught, also without the console's last-resort marker", () => {
  const a = assess({ lang: "fr", voice: { provider: "say.py:edge", voice: "en-US-AriaNeural", model: "" } });
  assert.deepEqual([a.ok, a.kind], [false, "voice_language"]);
  assert.match(a.text, /^The French answer was read with an English voice\./);
  assert.match(assess({ lang: "de", voice: { provider: "say.py:edge", voice: "fr-FR-DeniseNeural" } }).text, /^The German answer was read with a French voice\./);
});

test("assess: everything that is right stays silent", () => {
  const ok = [
    { lang: "de", voice: { provider: "say.py:edge", voice: "de-DE-KatjaNeural", model: "" } },
    { lang: "de-AT", voice: { provider: "say.py:edge", voice: "de-AT-IngridNeural" } },
    { lang: "de", voice: { provider: "say.py:openai", voice: "nova", model: "gpt-4o-mini-tts" } },
    { lang: "en", voice: { provider: "say.py:openai", voice: "shimmer", model: "tts-1" } },
    { lang: "en-GB", voice: { provider: "say.py:piper", voice: "en_US-lessac-medium" } },
    { lang: "de", voice: { provider: "say.py:piper", voice: "de_DE-thorsten-medium" } },
    { lang: "no", voice: { provider: "say.py:edge", voice: "nb-NO-PernilleNeural" } },
    { lang: "zh-Hans", voice: { provider: "say.py:edge", voice: "zh-CN-XiaoxiaoNeural" } },
    { lang: "de", voice: null },                                  // an older console sends no header: nothing to judge
    { lang: "de", voice: { provider: "", voice: "", model: "", lastResort: "", skipped: "" } },
    { lang: "", voice: { provider: "say.py:edge", voice: "en-US-AriaNeural" } },
    {},
  ];
  for (const f of ok) assert.deepEqual(assess(f), { ok: true }, JSON.stringify(f));
});

// ---- the real client, a console that answers with those headers ----------------------------------------------------------------------

function console_(headers, lang = "de") {
  return async (url, init) => {
    if (String(url).endsWith("/v1/console/version")) return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), text: async () => '{"version":"2","features":["voice.tts.lang_auto"]}', json: async () => ({ version: "2", features: ["voice.tts.lang_auto"] }) };
    return { ok: true, status: 200, headers: new Headers({ "content-type": "audio/mpeg", "x-corvin-lang": lang, ...headers }), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  };
}

test("the client hands the console's voice headers to the check: the Windows scenario end to end", async () => {
  const { CorvinClient } = await import("../shared/client/corvin-client.mjs");
  const c = new CorvinClient({ fetchImpl: console_({ "x-corvin-tts-provider": "say.py:piper", "x-corvin-tts-voice": "en_US-lessac-medium", "x-corvin-tts-last-resort": "piper-other-language", "x-corvin-tts-skipped": "edge=TimeoutError;piper=no_model", "x-corvin-lang-source": "answer_text" }) });
  c.cookie = "x"; c.csrf = "y";
  const heard = await c.tts(GERMAN, "auto", undefined, undefined, "en");
  assert.deepEqual(heard.voice, { provider: "say.py:piper", voice: "en_US-lessac-medium", model: "", lastResort: "piper-other-language", skipped: "edge=TimeoutError;piper=no_model", langSource: "answer_text" });
  assert.equal(heard.lang, "de");
  const a = assess(heard);
  assert.equal(a.ok, false);
  assert.equal(a.kind, "other_language_voice");
});

test("the client with an older console (no voice headers) is silent", async () => {
  const { CorvinClient } = await import("../shared/client/corvin-client.mjs");
  const c = new CorvinClient({ fetchImpl: console_({}) });
  c.cookie = "x"; c.csrf = "y";
  const heard = await c.tts(GERMAN, "auto");
  assert.deepEqual(heard.voice, { provider: "", voice: "", model: "", lastResort: "", skipped: "", langSource: "" });
  assert.deepEqual(assess(heard), { ok: true });
});
