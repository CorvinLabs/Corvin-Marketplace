// Renders the shared SVG icon to the PNG sizes the stores need. Needs Playwright
// (PLAYWRIGHT_DIR points at a node_modules that has it). Output is committed.
import { createRequire } from "node:module";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"));
const { chromium } = req("playwright");
const svg = readFileSync(join(root, "shared/icon/corvinos-chat.svg"), "utf8");
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [size, out] of [[128, "vscode/media/icon.png"], [256, "shared/icon/corvinos-chat-256.png"]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('width="128" height="128"', `width="${size}" height="${size}"`)}</body></html>`);
  mkdirSync(dirname(join(root, out)), { recursive: true });
  await page.locator("body > svg").screenshot({ path: join(root, out), omitBackground: true });
  console.log(`icon: ${out}`);
}
await browser.close();
