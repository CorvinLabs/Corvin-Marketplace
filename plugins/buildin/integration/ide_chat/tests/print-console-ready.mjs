// Prints the console-readiness verdict for a fixed list of cases, one line per case:
//   <platform>/<repair|norepair>/<case>\t<state>\t<kind>\t<status>\t<reason>\t<next>\t<repair>
// The JetBrains plugin prints the same lines from Java (jetbrains/src/test/.../PrintConsoleReady.java); jetbrains/test.sh diffs the two, so
// both IDEs decide "ready" the same way and say the same sentences.
import { classifyConsole } from "../shared/client/console-ready.mjs";

const N = null;
const cases = [
  ["ready", 200, N, 200, "text/html; charset=utf-8"],
  ["ready upper-case type", 200, N, 200, "TEXT/HTML"],
  ["api-only 404", 200, N, 404, "application/json"],
  ["build failed 503", 200, N, 503, "text/html; charset=utf-8"],
  ["json page", 200, N, 200, "application/json"],
  ["no content type", 200, N, 200, ""],
  ["page 500", 200, N, 500, "text/html"],
  ["page timeout", 200, N, N, ""],
  ["not mounted", 404, 200, N, ""],
  ["gateway 404 too", 404, 404, N, ""],
  ["health 500, gateway 200", 500, 200, N, ""],
  ["nothing answers", N, N, N, ""],
  ["health 404, gateway down", 404, N, N, ""],
];
// every case on each platform (the next step names platform-correct commands) and with / without the Repair action
for (const platform of ["linux", "darwin", "win32"]) {
  for (const repair of [false, true]) {
    for (const [name, health, gateway, page, type] of cases) {
      const v = classifyConsole({ health: { status: health }, gateway: gateway === N ? null : { status: gateway }, page: { status: page, contentType: type }, platform, repair });
      console.log([`${platform}/${repair ? "repair" : "norepair"}/${name}`, v.state, v.kind, v.status, v.reason, v.next, v.repair].join("\t"));
    }
  }
}
