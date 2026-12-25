/**
 * Windows 上用系统的 Edge(与 WebView2 同一内核)加载 frontend/dist,跑 webview-probe.js。
 * 用法:node scripts/webview-win.mjs frontend/dist   (CHANNEL= 留空时用 Playwright 自带的 Chromium)
 */
import fs from "fs";
import path from "path";
import http from "http";
import { fileURLToPath, pathToFileURL } from "url";
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2]);
const mod = process.env.PLAYWRIGHT_MODULE;
const { chromium } = await import(mod ? pathToFileURL(mod).href : "playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".json": "application/json" };
const srv = http.createServer((q, s) => {
  const f = path.join(dist, new URL(q.url, "http://x").pathname);
  if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" });
  s.end(fs.readFileSync(f));
}).listen(0);
await new Promise((r) => srv.once("listening", r));
const channel = process.env.CHANNEL === undefined ? "msedge" : process.env.CHANNEL;
const b = await chromium.launch(channel ? { channel } : { executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
const p = await b.newPage();
await p.goto(`http://localhost:${srv.address().port}/index.html`);
const out = JSON.parse(await p.evaluate(`(async () => { ${fs.readFileSync(path.join(here, "webview-probe.js"), "utf8")} })()`));
console.log(out);
await b.close();
srv.close();
process.exit(/^ready/.test(out.worker) && out.kernel && out.legal ? 0 : 1);
