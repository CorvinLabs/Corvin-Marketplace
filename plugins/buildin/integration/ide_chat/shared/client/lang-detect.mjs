// The language of a text, decided on this side: used only when the console is older than "lang auto" (it cannot read the answer's language
// itself) and would speak a German answer with the IDE's English voice. Same method as the console's own detector
// (corvin_operator/voice/scripts/detect_lang.py): function words per language; a word that several languages share is evidence for none of
// them; a script that names one language (kana, Hangul, Thai, Hebrew, Devanagari, Greek) decides by itself. It answers null when it is not
// sure - the caller then uses the IDE language, never a guess. The word table below is GENERATED from that Python file
// (scripts/gen-lang-words.py); change the Python lists, not this table.

const WORDS = {"en":["a","about","all","an","and","any","are","as","at","be","been","but","by","can","come","could","did","do","does","done","first","for","from","get","go","had","has","have","he","him","i","if","in","into","is","it","its","just","make","many","me","more","much","my","no","none","not","now","of","ok","okay","on","only","or","other","our","out","shall","she","should","some","than","that","the","their","them","then","there","these","they","this","those","time","to","up","very","want","was","way","we","what","when","which","who","will","with","would","yes","you","your"],"de":["aber","alle","alles","auch","auf","bei","bereit","bitte","daher","danke","dann","darum","das","dein","dem","den","der","des","dich","die","diesen","dir","doch","du","eben","ein","eine","einem","einen","einer","eines","er","es","etwas","euer","falsch","fertig","für","ganz","gar","genau","gerne","gut","haben","hat","hervorragend","ich","ihr","im","interessant","ist","ja","jenen","kann","kein","keine","klar","mal","man","mehr","mein","mich","mir","mit","möglich","nach","nein","nicht","nichts","noch","nur","oder","ok","okay","passt","perfekt","prima","richtig","schick","schon","schön","sehr","sein","sich","sie","sind","so","sondern","stimmt","super","toll","und","unmöglich","unser","verstanden","viel","viele","von","wahr","war","weil","wenn","werden","wichtig","wie","wir","wird","worden","wunderbar","wurde","zu","zwar","über"],"es":["a","aunque","como","con","cuando","dar","de","deber","debo","donde","el","ellas","ellos","en","eran","es","estaban","estamos","estar","estoy","está","estáis","están","fue","ha","habéis","habían","hacer","han","he","hemos","ir","iría","la","las","le","los","no","nosotros","parecer","pero","poder","poner","por","porque","puedo","que","querer","quiero","saber","se","ser","sería","si","sido","siendo","sino","son","su","tengo","tú","un","una","usted","ustedes","vamos","viene","vienen","vosotros","voy","vuelto","y","yo","él"],"fr":["ai","as","au","aurais","aurait","avaient","avec","avez","avoir","avons","ayant","c","ce","celle","celles","celui","ces","cet","cette","ceux","combien","comment","dans","de","des","du","elle","elles","en","est","et","eux","ici","il","je","la","le","les","leur","leurs","lui","là","m","ma","me","mes","mon","n","ne","nos","notre","nous","où","pas","pour","pourquoi","quand","que","quel","quelle","quelles","quels","qui","s","se","ses","son","sont","sur","t","ta","te","tes","ton","tu","un","une","vos","votre","vous","à","étaient","était","être"],"it":["a","abbiamo","anche","ancora","appena","avesse","avessero","avessi","avessimo","aveste","avete","avrebbe","avrebbero","avrei","avremmo","avreste","avresti","che","come","con","da","degli","dei","delle","di","e","era","erano","eravamo","eravate","fosse","fossero","fossi","fossimo","foste","già","gli","ha","hai","hanno","ho","i","il","in","la","le","lo","meno","mentre","molto","non","per","però","più","sarai","saranno","sarebbe","sarebbero","sarei","saremmo","saremo","sareste","sarete","sarà","sarò","sempre","sia","siamo","siate","solo","sono","un","una","uno","è"],"pt":["a","antes","aonde","as","até","com","como","da","das","de","depois","do","dos","durante","e","em","então","era","eram","eras","foi","fora","foram","fosse","fossem","fôramos","fôreis","na","nas","no","nos","o","onde","os","ou","para","pois","por","porque","portanto","quais","qual","quanta","quantas","quanto","quantos","que","se","seja","sejam","sem","seriam","serias","será","serão","seríamos","seríeis","sobre","sois","somos","sou","são","tem","temos","tendes","tenho","teria","teriam","terias","teríamos","teríeis","tinha","tinham","tinhas","tive","tiveste","têm","tínhamos","tínheis","um","uma","umas","uns","é","éramos","éreis"],"nl":["aan","als","altijd","ben","bent","daar","dat","de","deze","die","dit","durft","dus","echter","een","en","er","erg","gaat","gegaan","gehad","ging","haar","had","heb","hebben","hebt","heeft","heel","het","hier","hoe","hoef","hun","in","is","ja","jouw","kan","maar","mag","meer","met","mijn","minder","moet","naar","nee","nergens","nog","nooit","nu","of","om","onze","ooit","ook","op","overal","te","toch","uw","van","veel","voor","waar","waarom","wanneer","want","wat","welk","welke","werden","wie","wil","word","wordt","zal","zeer","zich","zijn","zou"],"pl":["a","ale","bez","był","była","byłam","byłem","byłeś","było","były","będzie","będziecie","będziemy","będziesz","będą","będę","ci","czy","dla","do","i","jak","je","jego","jej","jest","jestem","jesteś","jesteście","jesteśmy","ku","lub","mi","mnie","moja","moje","może","mój","na","nad","nasz","nasza","nasze","nie","o","obok","od","po","pod","poza","przeciwko","przed","przez","przy","się","sobie","sobą","są","ta","tego","tej","ten","to","twoja","twoje","twój","tym","tymi","w","wasz","wasza","wobec","wraz","z","zamiast","zaraz","że"],"ru":["а","больше","будем","будет","буду","бы","были","было","быть","в","вас","везде","во","все","всегда","всех","вы","где","да","два","до","другой","его","ее","ей","ему","же","за","зачем","здесь","и","иногда","к","как","какая","какой","когда","кто","куда","мне","можно","на","над","наконец","нами","нас","не","него","ней","ни","нигде","никогда","ними","них","но","о","он","она","от","откуда","по","после","почему","при","про","с","себе","со","так","там","тебе","то","только","тот","ты","у","хоть","через","что","эта","эти","это","этот","я"],"ja":["あっ","あり","あります","ある","い","いません","いる","から","が","くん","ぐらい","こと","この","さ","さま","さん","し","する","その","た","ため","だ","ちゃん","て","で","である","です","と","という","として","な","ない","なかっ","なさい","なっ","など","に","の","は","ました","ましょう","ましょうか","ます","ません","ませんでした","また","まで","も","もの","や","ゆく","よう","られ","れ","れる","を","ん"],"zh":["一","上","下","不","中","为","也","了","人","什么","从","他","以","们","会","作","你","其","出","分","到","动","可","同","向","和","哪","哪里","国","在","地","多","大","她","好","如","它","实","对","就","工","年","应","开","怎么","怎样","我","或","把","是","有","来","没","然","现","生","的","给","能","被","要","让","说","谁","这","进","那"],"ko":["가","거기","것","그","그것","그녀","그들","그리고","길다","꼭","나","나쁘다","내","내일","너","너희","누가","누구","는","당신","되","들","등","또는","로","로부터","를","말","매우","무엇","무척","및","수","않","어느","어디","어떤","어떻게","어제","언제","에","에서","여기","왜","우리","은","을","이","이것","이곳","있","작다","저","저것","저곳","저기","정말","좋다","지금","짧다","크다","하"],"ar":["أربعة","أم","أمس","أن","أنا","أنت","أنتم","أو","أيضا","أين","إلى","اثنين","ال","التي","الذي","بعد","تلك","ثلاثة","حتى","حيث","خمسة","ذلك","على","عن","غدا","ف","فقط","في","قبل","قد","كان","كانت","كل","كي","كيف","لأن","لا","لكن","لماذا","ما","ماذا","متى","مع","من","نحن","نعم","هذا","هذه","هم","هن","هنا","هناك","هنالك","هو","هي","و","واحد","ولكن","يكون","يوم"],"tr":["ama","ancak","aynı","bana","başında","ben","bir","biraz","biz","bize","bu","bulunmak","burada","böyle","da","değil","en","fakat","hangi","hepsi","ile","ise","için","kaç","kendisi","kimdir","kime","kimin","mi","mu","mı","nasıl","ne","neden","nedir","nerede","nereden","neresi","nereye","o","olarak","olmak","ona","onlar","onlara","orada","sana","sen","siz","size","sonra","sonunda","var","ve","yok","çok","çünkü","şu","şurada"],"sv":["andra","att","av","bara","behöva","bli","båda","de","dem","denna","det","detta","din","där","då","efter","eller","en","endast","er","fram","från","får","för","genom","hade","han","hans","har","hennes","hon","här","i","innan","inte","ja","kan","min","många","måste","ni","nu","och","om","på","redan","samma","se","senare","sina","ska","skulle","som","till","under","utan","var","vi","vilka","vilken","vill","vår","än","är","även","över"],"da":["af","at","blev","bort","de","dem","denne","der","deres","det","dine","disse","dit","eller","en","endnu","er","for","fra","han","hans","har","havde","helt","hende","hendes","hun","hvad","hvem","hvilke","hvilken","hvilket","hvor","hvordan","hvorfor","hvornår","i","ikke","jeg","jer","jeres","kan","kun","min","må","netop","når","og","om","os","på","sine","skal","slet","som","således","til","vi","ville","vores"],"no":["alt","at","av","bare","blir","da","de","dem","denne","der","dere","deres","det","dette","din","disse","eller","en","er","etter","for","fra","få","før","gjøre","hadde","han","hans","har","hennes","her","hun","hva","hvem","hvilke","hvilken","hvor","hvordan","hvorfor","i","ikke","ingen","jeg","kan","mange","meg","mens","min","må","noe","noen","nå","når","og","også","om","oss","over","på","se","skal","skulle","som","så","til","vi","ville","vår"],"fi":["ei","eivät","että","hän","hänelle","hänen","hänet","ja","jo","jonka","jotka","koska","kuinka","kuka","kun","me","meidän","meille","meitä","mihin","miksi","mikä","millainen","millaiset","milloin","minulle","minun","minut","minä","missä","mistä","miten","mutta","myös","niin","nyt","ole","olemme","olet","olette","oli","olivat","ollut","on","se","sekä","sellainen","sellaisia","siinä","siis","sinun","sinut","sinä","sitten","te","teidän","teille","teitä","tuo","tällainen","tällaisia","tämä","vain","vielä"],"el":["έχει","έχεις","έχετε","έχουμε","έχουν","έχω","ή","ήμαστε","ήμουν","ήσασταν","ήσουν","ήταν","αν","από","αυτές","αυτή","αυτοί","αυτό","αυτός","για","γιατί","είναι","εκείνες","εκείνη","εκείνο","εκείνοι","εκείνος","η","θα","κάθε","και","να","ο","ποια","ποιες","ποιο","ποιοι","που","πού","πόσα","πόσο","πότε","πώς","στη","στην","στο","στον","τι","το","όπως","όχι"],"cs":["a","aby","ale","aniž","ano","ačkoliv","až","bez","bych","byl","byla","byli","bylo","byly","být","během","co","což","daleko","dle","do","dovolte","dříve","ho","je","jeho","jej","jejíž","jemu","ještě","již","jsem","jsi","jsme","jste","kde","když","měl","měla","mělo","můžeš","nebo","pouze","protože","ta","také","tato","tedy","ten","tento","to","toto","těchto","těm","čeho","čemu","či","čili","čím","čímž"]};

// word -> the languages whose list holds it
const OWNERS = new Map();
for (const [lang, list] of Object.entries(WORDS)) for (const w of list) {
  const k = w.toLowerCase();
  if (!OWNERS.has(k)) OWNERS.set(k, []);
  OWNERS.get(k).push(lang);
}

const SCRIPTS = [
  ["ja", /[\u3040-\u30ff]/gu],     // kana: Japanese only
  ["ko", /[\uac00-\ud7af]/gu],     // Hangul
  ["th", /[\u0e00-\u0e7f]/gu],     // Thai
  ["he", /[\u0590-\u05ff]/gu],     // Hebrew
  ["hi", /[\u0900-\u097f]/gu],     // Devanagari
  ["el", /[\u0370-\u03ff]/gu],     // Greek
  ["zh", /[\u4e00-\u9fff]/gu],     // Han with no kana around it (kana is tried first)
];

/** Code (fenced blocks, inline spans, URLs, paths) says nothing about the language of the prose around it. */
function prose(text) {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/(?:[A-Za-z]:)?[\\/][\w.\-\\/]+/g, " ");
}

/** The language family the text is written in ("de", "en", "ja" ...) or null. `hint` only settles a tie of languages that share their words (da/no). */
export function detectLanguage(text, hint = "") {
  const t = prose(text).slice(0, 6000);
  const letters = (t.match(/\p{L}/gu) ?? []).length;
  if (!letters) return null;
  for (const [lang, re] of SCRIPTS) {
    const hits = (t.match(re) ?? []).length;
    if (hits && hits * 3 >= letters) return lang;                       // at least a third of the letters
  }
  const tokens = t.toLowerCase().match(/[\p{L}\p{M}']+/gu) ?? [];
  const score = {};
  const own = {};
  for (const w of tokens) {
    const langs = OWNERS.get(w);
    if (!langs) continue;
    for (const l of langs) score[l] = (score[l] ?? 0) + 1;
    if (langs.length === 1) own[langs[0]] = (own[langs[0]] ?? 0) + 1;     // a word only one language has
  }
  const ranked = Object.entries(own).sort((x, y) => y[1] - x[1]);
  const twinOf = (near) => {
    const h = String(hint).toLowerCase().split("-")[0];
    const twin = h === "nb" || h === "nn" ? "no" : h;
    return near.includes(twin) && near.every((l) => l === "da" || l === "no") ? twin : null;
  };
  if (ranked.length) {
    const [top, topOwn] = ranked[0];
    const second = ranked[1]?.[1] ?? 0;
    const near = ranked.filter(([, n]) => n === topOwn).map(([l]) => l);
    if (near.length > 1) return twinOf(near);
    // one distinctive word is enough for a short text; a longer one needs more evidence than a stray word
    if (topOwn - second >= 1 && topOwn >= (tokens.length <= 8 ? 1 : 2)) return top;
  }
  // No language has enough words of its own (Italian and Portuguese share many with their neighbours): the clear leader of ALL the hits
  // counts, but only with a real lead - the same second stage the console's voice route has.
  const all = Object.entries(score).sort((x, y) => y[1] - x[1]);
  if (!all.length || all[0][1] < 4) return null;
  const tied = all.filter(([, n]) => n === all[0][1]).map(([l]) => l);
  if (tied.length > 1) return twinOf(tied);
  return all[0][1] - (all[1]?.[1] ?? 0) >= 2 ? all[0][0] : null;
}
