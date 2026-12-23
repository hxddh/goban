// assets/icon.svg → assets/icon.png(1024×1024,透明底)。改了图标就跑一次:node scripts/gen-icon.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
await page.setContent("<style>body{margin:0}svg{display:block}</style>" + fs.readFileSync(path.join(root, "assets/icon.svg"), "utf8"));
await page.screenshot({ path: path.join(root, "assets/icon.png"), omitBackground: true });
await browser.close();
