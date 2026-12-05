# Tagesstart

## Try it: the website prompt

Copy the prompt below into the chat of a fresh Corvin install (it is the same text corvin-labs.com shows at
`journey/try-tagesstart/`, Corvin-Website `journey/try-tagesstart/prompt.txt`). It first shows a preview with an
invented example task and stops until you write "weiter"; then it creates the project from the "Plugin and panel"
template, installs and enables this plugin, seeds the starter examples, posts the CorvinTV welcome video into the chat
"Tagesstart", runs one dictated sentence and checks that everything arrived. Every step can be repeated safely.
How it works step by step: [docs/WEBSITE-PROMPT.md](docs/WEBSITE-PROMPT.md).

````text
Richte für mich in Corvin den „Tagesstart“ ein – Schritt für Schritt.

So arbeitest du:
- Arbeite die Schritte unten der Reihe nach ab. Führe jeden Befehlsblock genau so aus, wie er dasteht (Bash), und sag mir danach in ein, zwei Sätzen, was passiert ist.
- Bei „HALT“ hältst du an und wartest, bis ich „weiter“ schreibe. Vorher wird nichts gebaut oder installiert.
- Schlägt ein Schritt fehl, nenne die Fehlermeldung wörtlich und versuche nicht, sie zu umgehen. Jeder Schritt darf wiederholt werden: schon Erledigtes wird erkannt und übersprungen, nichts entsteht doppelt.
- Läuft die Konsole nicht unter http://127.0.0.1:8765, setze vorher CORVIN_URL auf ihre Adresse.

## Schritt 0 – Vorschau an einem erfundenen Beispiel (ändert nichts)

```bash
C="${CORVIN_URL:-http://127.0.0.1:8765}"; PY="$(command -v python3 || command -v python)"; J="$(mktemp)"; trap 'rm -f "$J" "$J.out"' EXIT
curl -fsS -c "$J" -o /dev/null "$C/v1/console/auth/local-login" || { echo "FEHLER: Corvin-Konsole unter $C nicht erreichbar"; exit 1; }
T="$(curl -fsS -b "$J" "$C/v1/console/auth/whoami" | "$PY" -c 'import sys,json; print(json.load(sys.stdin)["csrf_token"])')"
api() { curl -sS -b "$J" -H "X-CSRF-Token: $T" -H 'Content-Type: application/json' -o "$J.out" -w '%{http_code}' -X "$1" "$C/v1/console$2" ${3:+--data "$3"}; }
echo "VORSCHAU – es wird nichts verändert."
echo "Erfundener Beispiel-Task: „Erinnere mich am Montag um acht an die Mülltonne“"
echo "  -> würde eine Erinnerung „Mülltonne“ für Montag 8:00 Uhr anlegen: im Tagesstart-Panel, als Aufgabe im Projekt „Tagesstart“ und als Eintrag im Chat „Tagesstart“."
code=$(api GET /api/v1/marketplace/plugins/plugin:buildin-knowledge_management-tagesstart)
[ "$code" = 200 ] && echo "Marketplace: Plugin „Tagesstart“ gefunden." || echo "Marketplace: Plugin „Tagesstart“ NICHT gefunden (HTTP $code)."
code=$(api GET /tagesstart/state)
[ "$code" = 200 ] && echo "Tagesstart ist bereits installiert und aktiv." || echo "Tagesstart ist noch nicht installiert."
code=$(api GET /projects/tagesstart)
[ "$code" = 200 ] && echo "Projekt „tagesstart“ gibt es bereits." || echo "Projekt „tagesstart“ gibt es noch nicht."
echo "Geplant: 1 Projekt aus der Vorlage „Plugin and panel“ · 2 Plugin installieren und aktivieren · 3 Beispiel-Einträge · 4 CorvinTV-Begrüßungsvideo · 5 Sprachbefehl · 6 Kontrolle"
```

**HALT** – Zeig mir die Vorschau und warte auf mein „weiter“. Danach führst du die Schritte 1 bis 6 ohne weitere Rückfrage aus.

## Schritt 1 – Projekt „Tagesstart“ aus der Projektvorlage anlegen

```bash
C="${CORVIN_URL:-http://127.0.0.1:8765}"; PY="$(command -v python3 || command -v python)"; J="$(mktemp)"; trap 'rm -f "$J" "$J.out"' EXIT
curl -fsS -c "$J" -o /dev/null "$C/v1/console/auth/local-login" || { echo "FEHLER: Corvin-Konsole unter $C nicht erreichbar"; exit 1; }
T="$(curl -fsS -b "$J" "$C/v1/console/auth/whoami" | "$PY" -c 'import sys,json; print(json.load(sys.stdin)["csrf_token"])')"
api() { curl -sS -b "$J" -H "X-CSRF-Token: $T" -H 'Content-Type: application/json' -o "$J.out" -w '%{http_code}' -X "$1" "$C/v1/console$2" ${3:+--data "$3"}; }
if [ "$(api GET /projects/tagesstart)" = 200 ]; then echo "Projekt „tagesstart“ existiert schon – übersprungen."; exit 0; fi
for i in $(seq 1 60); do
  code=$(api POST /projects/plan '{"template":"plugin-and-panel","title":"Tagesstart","project_id":"tagesstart"}')
  case "$code" in 200|201) break ;; esac
  echo "Warte auf Projektvorlagen und Wissensbasis (HTTP $code) …"; sleep 3
done
case "$code" in 200|201) ;; *) echo "FEHLER: Projekt kann nicht geplant werden: $(head -c 400 "$J.out")"; exit 1 ;; esac
PLAN="$("$PY" -c 'import sys,json; print(json.load(open(sys.argv[1]))["plan_id"])' "$J.out")"
code=$(api POST /projects "{\"plan_id\":\"$PLAN\"}")
case "$code" in 200|201) echo "Projekt „Tagesstart“ angelegt – mit Wissensbasis (Initiative, Epic „Setup“, Start-Aufgaben) und Aufgaben-Board." ;;
  409) echo "Projekt „tagesstart“ existiert schon – übersprungen." ;;
  *) echo "FEHLER: Projekt nicht angelegt (HTTP $code): $(head -c 400 "$J.out")"; exit 1 ;; esac
```

## Schritt 2 – Plugin „Tagesstart“ installieren und aktivieren

```bash
C="${CORVIN_URL:-http://127.0.0.1:8765}"; PY="$(command -v python3 || command -v python)"; J="$(mktemp)"; trap 'rm -f "$J" "$J.out"' EXIT
curl -fsS -c "$J" -o /dev/null "$C/v1/console/auth/local-login" || { echo "FEHLER: Corvin-Konsole unter $C nicht erreichbar"; exit 1; }
T="$(curl -fsS -b "$J" "$C/v1/console/auth/whoami" | "$PY" -c 'import sys,json; print(json.load(sys.stdin)["csrf_token"])')"
api() { curl -sS -b "$J" -H "X-CSRF-Token: $T" -H 'Content-Type: application/json' -o "$J.out" -w '%{http_code}' -X "$1" "$C/v1/console$2" ${3:+--data "$3"}; }
if [ "$(api GET /tagesstart/state)" = 200 ]; then echo "Tagesstart ist schon installiert und aktiv – übersprungen."; exit 0; fi
code=$(api POST /api/v1/marketplace/plugins/plugin:buildin-knowledge_management-tagesstart/install '{"version":"1.0.0","wait":true,"enable_after_install":true}')
"$PY" -c 'import sys,json; d=json.load(open(sys.argv[1])); print("Installation:", d.get("status"), "| aktiviert:", d.get("enabled"), "|", d.get("error") or d.get("enable_error") or "")' "$J.out" 2>/dev/null || echo "Antwort (HTTP $code): $(head -c 400 "$J.out")"
for i in $(seq 1 20); do [ "$(api GET /tagesstart/state)" = 200 ] && { echo "Tagesstart ist aktiv – der Eintrag „Tagesstart“ erscheint in der Seitenleiste (spätestens nach 15 Sekunden)."; exit 0; }; sleep 1; done
echo "FEHLER: Tagesstart ist nach der Installation nicht aktiv: $(head -c 300 "$J.out")"; exit 1
```

## Schritt 3 – Beispiel-Einträge anlegen (klar als „Beispiel“ markiert, jederzeit löschbar)

```bash
C="${CORVIN_URL:-http://127.0.0.1:8765}"; PY="$(command -v python3 || command -v python)"; J="$(mktemp)"; trap 'rm -f "$J" "$J.out"' EXIT
curl -fsS -c "$J" -o /dev/null "$C/v1/console/auth/local-login" || { echo "FEHLER: Corvin-Konsole unter $C nicht erreichbar"; exit 1; }
T="$(curl -fsS -b "$J" "$C/v1/console/auth/whoami" | "$PY" -c 'import sys,json; print(json.load(sys.stdin)["csrf_token"])')"
api() { curl -sS -b "$J" -H "X-CSRF-Token: $T" -H 'Content-Type: application/json' -o "$J.out" -w '%{http_code}' -X "$1" "$C/v1/console$2" ${3:+--data "$3"}; }
code=$(api POST /tagesstart/examples)
[ "$code" = 201 ] || { echo "FEHLER (HTTP $code): $(head -c 400 "$J.out")"; exit 1; }
"$PY" -c 'import sys,json; d=json.load(open(sys.argv[1])); s=d["state"]; print("Neu angelegt:", d["created"], "| Beispiele insgesamt:", s["examples"], "| Wissensbasis:", s.get("kb_target") or "keine", "| noch offen:", s["owed"])' "$J.out"
```

## Schritt 4 – CorvinTV-Begrüßungsvideo in den Chat

```bash
C="${CORVIN_URL:-http://127.0.0.1:8765}"; PY="$(command -v python3 || command -v python)"; J="$(mktemp)"; trap 'rm -f "$J" "$J.out"' EXIT
curl -fsS -c "$J" -o /dev/null "$C/v1/console/auth/local-login" || { echo "FEHLER: Corvin-Konsole unter $C nicht erreichbar"; exit 1; }
T="$(curl -fsS -b "$J" "$C/v1/console/auth/whoami" | "$PY" -c 'import sys,json; print(json.load(sys.stdin)["csrf_token"])')"
api() { curl -sS -b "$J" -H "X-CSRF-Token: $T" -H 'Content-Type: application/json' -o "$J.out" -w '%{http_code}' -X "$1" "$C/v1/console$2" ${3:+--data "$3"}; }
code=$(api POST /tagesstart/welcome-video '{}')
case "$code" in
  201) "$PY" -c 'import sys,json; d=json.load(open(sys.argv[1])); print("Video im Chat „Tagesstart“:", sys.argv[2] + "/console/app/chat/" + d["sid"], "(schon vorhanden)" if d.get("repeated") else "")' "$J.out" "$C" ;;
  *) echo "FEHLER: Video nicht verfügbar (HTTP $code) – im Chat steht stattdessen die Fehlermeldung: $(head -c 300 "$J.out")"; exit 1 ;;
esac
```

## Schritt 5 – Sprachbefehl ausprobieren

```bash
C="${CORVIN_URL:-http://127.0.0.1:8765}"; PY="$(command -v python3 || command -v python)"; J="$(mktemp)"; trap 'rm -f "$J" "$J.out"' EXIT
curl -fsS -c "$J" -o /dev/null "$C/v1/console/auth/local-login" || { echo "FEHLER: Corvin-Konsole unter $C nicht erreichbar"; exit 1; }
T="$(curl -fsS -b "$J" "$C/v1/console/auth/whoami" | "$PY" -c 'import sys,json; print(json.load(sys.stdin)["csrf_token"])')"
api() { curl -sS -b "$J" -H "X-CSRF-Token: $T" -H 'Content-Type: application/json' -o "$J.out" -w '%{http_code}' -X "$1" "$C/v1/console$2" ${3:+--data "$3"}; }
code=$(api POST /tagesstart/command '{"text":"Erinnere mich morgen um neun an den Zahnarzt","source":"prompt","request_id":"website-prompt-zahnarzt"}')
[ "$code" = 201 ] || { echo "FEHLER (HTTP $code): $(head -c 400 "$J.out")"; exit 1; }
"$PY" -c 'import sys,json; d=json.load(open(sys.argv[1])); print("Corvin:", d["reply"])' "$J.out"
```

## Schritt 6 – Kontrolle: ist alles überall angekommen?

```bash
C="${CORVIN_URL:-http://127.0.0.1:8765}"; PY="$(command -v python3 || command -v python)"; J="$(mktemp)"; trap 'rm -f "$J" "$J.out" "$J.chats"' EXIT
curl -fsS -c "$J" -o /dev/null "$C/v1/console/auth/local-login" || { echo "FEHLER: Corvin-Konsole unter $C nicht erreichbar"; exit 1; }
T="$(curl -fsS -b "$J" "$C/v1/console/auth/whoami" | "$PY" -c 'import sys,json; print(json.load(sys.stdin)["csrf_token"])')"
api() { curl -sS -b "$J" -H "X-CSRF-Token: $T" -H 'Content-Type: application/json' -o "$J.out" -w '%{http_code}' -X "$1" "$C/v1/console$2" ${3:+--data "$3"}; }
[ "$(api POST /tagesstart/sync)" = 200 ] || { echo "FEHLER: Tagesstart antwortet nicht: $(head -c 300 "$J.out")"; exit 1; }
curl -fsS -b "$J" "$C/v1/console/chat/sessions" -o "$J.chats" || { echo "FEHLER: Chats nicht lesbar"; exit 1; }
"$PY" - "$J.out" "$J.chats" "$C" <<'PYEOF'
import json, sys
s = json.load(open(sys.argv[1]))["state"]; chats = json.load(open(sys.argv[2]))["sessions"]; c = sys.argv[3]
zahn = [e for e in s["entries"] if e["kind"] == "reminder" and e["title"] == "Zahnarzt"]
checks = [
    ("Panel: Erinnerung „Zahnarzt“ vorhanden", len(zahn) == 1),
    ("Panel: Beispiel-Einträge angelegt (" + str(s["examples"]) + " sichtbar)", s["examples_seeded"]),
    ("Aufgaben-Board: alle Einträge in der Wissensbasis (" + str(s.get("kb_target")) + ")", s.get("kb_target") is not None and s["kb"].get("ok", 0) == len(s["entries"])),
    ("Chats: Unterhaltung „Tagesstart“ vorhanden", any(x["sid"] == s.get("talk_sid") and x["title"] == "Tagesstart" for x in chats)),
    ("Chats: Begrüßungsvideo gepostet", (s.get("video") or {}).get("state") == "posted"),
    ("Nichts mehr offen", s["owed"] == 0),
]
for name, ok in checks:
    print(("OK    " if ok else "FEHLT ") + name)
print("Panel:", c + "/console/app/tagesstart")
print("Chat:", c + "/console/app/chat/" + str(s.get("talk_sid")))
print("Aufgaben:", c + "/console/app/initiatives?scope=project:tagesstart")
sys.exit(0 if all(ok for _, ok in checks) else 1)
PYEOF
```

Zum Schluss: Sag mir, wo ich Tagesstart finde (Seitenleiste → „Tagesstart“), dass ich dort tippen oder diktieren kann (zum Beispiel „Erinnere mich morgen um neun an den Zahnarzt“), dass „Read my day aloud“ mir den Tag vorliest und dass „Remove examples“ die Beispiele wieder entfernt.
````

## What it is

First-party CorvinOS plugin (`buildin`, vetted, no consent needed): a daily helper in the console sidebar.

- **Today's goals, shopping list, reminders, notes** - one field takes a typed or dictated sentence:
  `Erinnere mich morgen um neun an den Zahnarzt` becomes a reminder for tomorrow 09:00.
  `Einkaufsliste: Milch, Brot und Eier`, `Ziel: 30 Minuten spazieren`, `Notiz: ...` and English
  (`Remind me tomorrow at 9 to call the dentist`) work too; anything else is kept as a note.
- **Voice, but never required** - the microphone button uses the console's own dictation (Web Speech API,
  else `POST /v1/console/voice/transcribe`); "Read my day aloud" uses the console's own text-to-speech
  (`POST /v1/console/voice/tts`). Without a microphone or speech provider everything works by typing, and the
  overview is shown as text.
- **One entry, three places** - the plugin's record (the panel), a task in a knowledge base (the Tasks board and
  the Knowledge Graph: the project `tagesstart` when it exists, else the tenant's own KB), and a turn in the chat
  "Tagesstart" (the console's Chats list). Deleting an entry cancels its task (`kb task ... cancelled`).
- **Inhabited from the start** - "Add examples" (or `POST /v1/console/tagesstart/examples`) creates six starter
  entries, every one titled `Beispiel: ...` and flagged `example`; "Remove examples" deletes exactly those.
- **Welcome video** - a short CorvinTV video (`assets/tagesstart-intro.mp4`, rendered with CorvinTV's web-slide
  renderer and narrated in CorvinTV's voice, onyx on tts-1-hd, by `scripts/build_intro_video.py`) is put into the chat "Tagesstart"; a bad or unreachable source shows
  a sentence in the chat instead of an empty player.

Deterministic: no LLM, no telemetry, no network (except an operator-chosen https video source on corvin-labs.com
or raw.githubusercontent.com).

| Piece | Where |
|---|---|
| Implementation (parser, store, mirrors, overview, video source rule) | `src/tagesstart_core/` |
| Console routes `/v1/console/tagesstart/*` (host: KB, chat, audit) | CorvinOS `core/console/corvin_console/routes/tagesstart_api.py` |
| Console panel `TagesstartPage` | CorvinOS `web-next/src/pages/tagesstart.tsx` |
| Design and decisions | [docs/README.md](docs/README.md), [docs/ADR-0001-console-host-routes.md](docs/ADR-0001-console-host-routes.md) |
| The copyable website prompt that installs it on a fresh system | [docs/WEBSITE-PROMPT.md](docs/WEBSITE-PROMPT.md) |

Tests: `python -m pytest plugins/buildin/knowledge_management/tagesstart/tests` (unit, fake host). The end-to-end
proof on a fresh install is CorvinOS `web-next/tests/e2e-fresh/tagesstart-website-prompt.spec.ts`.
