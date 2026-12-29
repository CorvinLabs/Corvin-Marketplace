// E2E against a RUNNING CorvinOS console (CORVIN_URL, a sandbox console - never the operator's own): the voice summary speaks the
// language of the ANSWER, whatever the IDE language says. Real local login, the real client the VS Code and
// JetBrains hosts use, the real console route and the real speech chain (say.py: OpenAI, edge-tts or piper).
// Nothing is mocked; it needs a console that knows `lang: "auto"` and a network or local voice. It creates no chat.
// Skipped without a console. Run against a sandbox console, never the operator's live one, when you can:
//   CORVIN_URL=http://127.0.0.1:8799 node --test tests/e2e-live-voice-language.test.mjs
// (a console that predates lang "auto" answers with the IDE language: the test then fails on purpose)
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CorvinClient } from "../shared/client/corvin-client.mjs";

const require = createRequire(import.meta.url);
const liveConsole = require("./live-console.cjs");
// only a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 (tests/live-console.cjs)
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base ?? "";
const up = base ? await fetch(`${base}/v1/console/healthz`).then((r) => r.ok, () => false) : false;
const skip = target.skip || (!up && "no console running at CORVIN_URL");

// Answers in the language they are written in; `hint` is deliberately a DIFFERENT language (the IDE's display language).
const CASES = [
  { want: "de", hint: "en", text: "Ich habe die Datei geändert und die Tests laufen jetzt wieder durch, weil der Fehler in der Konfiguration lag." },
  { want: "en", hint: "de", text: "I changed the file and the tests are passing again, because the problem was in the configuration of the build." },
  { want: "fr", hint: "en", text: "J'ai modifié le fichier et les tests passent de nouveau, parce que le problème venait de la configuration." },
  { want: "es", hint: "en", text: "He cambiado el archivo y las pruebas vuelven a pasar, porque el problema estaba en la configuración del proyecto." },
  { want: "pt", hint: "en", text: "Eu alterei o arquivo e os testes voltaram a passar, porque o problema estava na configuração do projeto." },
  { want: "ru", hint: "en", text: "Я изменил файл, и теперь тесты снова проходят, потому что проблема была в настройках проекта, а не в коде." },
  { want: "ja", hint: "en", text: "ファイルを変更したので、テストは再び成功しています。問題はプロジェクトの設定にありました。" },
  { want: "zh", hint: "en", text: "我修改了这个文件，现在测试又通过了，因为问题出在项目的配置里，而不是代码本身。" },
  { want: "ko", hint: "en", text: "파일을 수정했고 이제 테스트가 다시 통과합니다. 문제는 코드가 아니라 프로젝트 설정에 있었기 때문입니다." },
  { want: "ar", hint: "en", text: "لقد قمت بتعديل الملف والآن تنجح الاختبارات من جديد، لأن المشكلة كانت في إعدادات المشروع وليس في الشيفرة." },
  { want: "tr", hint: "en", text: "Dosyayı değiştirdim ve testler yeniden geçiyor, çünkü sorun kodda değil projenin yapılandırmasındaydı." },
  { want: "pl", hint: "en", text: "Zmieniłem plik i testy znowu przechodzą, ponieważ problem leżał w konfiguracji projektu, a nie w kodzie." },
];

async function client() {
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  return c;
}

for (const { want, hint, text } of CASES) {
  test(`the voice summary of a ${want} answer is spoken in ${want}, not in the IDE language (${hint})`, { skip, timeout: 120000 }, async () => {
    const c = await client();
    const r = await c.tts(text, "auto", undefined, undefined, hint);
    // the console reports a normalised code ("zh-Hans" for Chinese): the language family is what matters here
    assert.equal(r.lang.toLowerCase().split("-")[0], want, `the console spoke ${r.lang || "(unreported)"}`);
    assert.ok(r.mime.startsWith("audio/"), r.mime);
    assert.ok(r.data.length > 2000, `audio of ${r.data.length} bytes is too small to be speech`);
  });
}

// The fallbacks (a text that names no language: the hint, the configured default, English) and an explicit language as a hint are not driven
// here: a real summarizer answers a near-empty text in any language, and the voice rightly follows the text it speaks, so the result would not
// be deterministic. They are asserted against a fixed summarizer in core/console/tests/test_voice_tts_auto_language_e2e.py.
