// The client's own language detector (used only for a console older than "lang auto"): one natural sentence per language, the same ones the
// console's HTTP test uses, plus the cases where it must say "not sure" instead of guessing.
import test from "node:test";
import assert from "node:assert/strict";
import { detectLanguage } from "../shared/client/lang-detect.mjs";

const ANSWERS = {
  de: "Ich habe die Datei geändert und die Tests laufen jetzt wieder durch, weil der Fehler in der Konfiguration lag.",
  en: "I changed the file and the tests are passing again, because the problem was in the configuration of the build.",
  fr: "J'ai modifié le fichier et les tests passent de nouveau, parce que le problème venait de la configuration.",
  es: "He cambiado el archivo y las pruebas vuelven a pasar, porque el problema estaba en la configuración del proyecto.",
  it: "Ho modificato il file e i test ora passano di nuovo, perché il problema era nella configurazione del progetto.",
  pt: "Eu alterei o arquivo e os testes voltaram a passar, porque o problema estava na configuração do projeto.",
  nl: "Ik heb het bestand gewijzigd en de tests slagen weer, omdat het probleem in de configuratie van het project zat.",
  pl: "Zmieniłem plik i testy znowu przechodzą, ponieważ problem leżał w konfiguracji projektu, a nie w kodzie.",
  ru: "Я изменил файл, и теперь тесты снова проходят, потому что проблема была в настройках проекта, а не в коде.",
  ja: "ファイルを変更したので、テストは再び成功しています。問題はプロジェクトの設定にありました。",
  zh: "我修改了这个文件，现在测试又通过了，因为问题出在项目的配置里，而不是代码本身。",
  ko: "파일을 수정했고 이제 테스트가 다시 통과합니다. 문제는 코드가 아니라 프로젝트 설정에 있었기 때문입니다.",
  ar: "لقد قمت بتعديل الملف والآن تنجح الاختبارات من جديد، لأن المشكلة كانت في إعدادات المشروع وليس في الشيفرة.",
  tr: "Dosyayı değiştirdim ve testler yeniden geçiyor, çünkü sorun kodda değil projenin yapılandırmasındaydı.",
  sv: "Jag har ändrat filen och testerna går igenom igen, eftersom problemet låg i projektets konfiguration och inte i koden.",
  da: "Jeg har ændret filen, og testene kører igennem igen, fordi problemet lå i projektets konfiguration og ikke i koden.",
  fi: "Muutin tiedostoa ja testit menevät taas läpi, koska ongelma oli projektin asetuksissa eikä itse koodissa.",
  el: "Άλλαξα το αρχείο και τα τεστ περνούν ξανά, επειδή το πρόβλημα ήταν στις ρυθμίσεις του έργου και όχι στον κώδικα.",
  cs: "Změnil jsem soubor a testy opět procházejí, protože problém byl v konfiguraci projektu a ne v samotném kódu.",
  th: "ฉันแก้ไขไฟล์แล้ว และตอนนี้การทดสอบผ่านอีกครั้ง เพราะปัญหาอยู่ที่การตั้งค่าของโปรเจกต์",
  he: "שיניתי את הקובץ ועכשיו הבדיקות עוברות שוב, כי הבעיה הייתה בהגדרות של הפרויקט ולא בקוד עצמו.",
  hi: "मैंने फ़ाइल बदल दी है और अब परीक्षण फिर से सफल हो रहे हैं, क्योंकि समस्या कोड में नहीं बल्कि प्रोजेक्ट की सेटिंग में थी।",
};

for (const [code, text] of Object.entries(ANSWERS)) {
  // Danish and Norwegian share their function words: the IDE language settles that one pair (see the last test)
  test(`detects ${code}`, () => assert.equal(detectLanguage(text, code === "da" ? "da" : ""), code));
}

test("short everyday answers: exact where the sentence carries enough words, never WRONG where it does not", () => {
  const exact = [["Hallo! Wie kann ich dir heute helfen?", "de"], ["Hello! How can I help you today?", "en"],
    ["Bonjour ! Comment puis-je vous aider aujourd'hui ?", "fr"], ["Hola, ¿en qué puedo ayudarte hoy?", "es"]];
  for (const [text, want] of exact) assert.equal(detectLanguage(text), want, text);
  // two short greetings with too few function words of their own: "not sure" (the IDE language is used), but never another language
  for (const [text, want] of [["Ciao! Come posso aiutarti oggi?", "it"], ["Olá! Como posso ajudar você hoje?", "pt"]]) {
    const got = detectLanguage(text);
    assert.ok(got === want || got === null, `${text} -> ${got}`);
  }
});

test("code does not decide the language of the prose around it", () => {
  const text = "Ich habe die Funktion angepasst, damit sie den Wert nicht mehr doppelt berechnet:\n```python\ndef total(items):\n    return sum(i.price for i in items if i.is_active)\n```\nDanach habe ich die Konfiguration geprüft und den Fehler gefunden.";
  assert.equal(detectLanguage(text), "de");
  assert.equal(detectLanguage("```js\nconst the = and + of;\n```"), null, "only code: no language");
});

test("it says null instead of guessing", () => {
  for (const t of ["", "   ", "OK", "OK 👍 42", "42 + 1 = 43", "Hallo", "```x```", "https://example.com/the/and/of"]) assert.equal(detectLanguage(t), null, JSON.stringify(t));
});

test("Danish and Norwegian share their words: without a hint it is not sure, the IDE language settles it", () => {
  const da = ANSWERS.da;
  assert.equal(detectLanguage(da), null);
  assert.equal(detectLanguage(da, "da"), "da");
  assert.equal(detectLanguage(da, "nb"), "no");
  assert.equal(detectLanguage(da, "en"), null, "an unrelated hint settles nothing");
});
