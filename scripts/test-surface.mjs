/**
 * v1.64 收口 browser regression:偏好与这一局分开(S1/S2)、复盘只有侧栏一个面(S3)、
 * 学习入口的层级(S4)、初见一句话(S5)。
 *
 * Run: node scripts/test-surface.mjs
 * Needs Playwright + Chromium (same discovery/skip contract as test-loop.mjs).
 */
import fs from "fs";
import os from "os";
import path from "path";
import http from "http";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(__dirname, "..", "src", "web");

const PW_MODULE =
  process.env.PLAYWRIGHT_MODULE || "/opt/node22/lib/node_modules/playwright/index.mjs";
const PW_CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM || "/opt/pw-browsers/chromium";

let chromium;
try {
  ({ chromium } = await import(PW_MODULE));
} catch (_) {
  const msg = "playwright not found at " + PW_MODULE + " (set PLAYWRIGHT_MODULE)";
  if (process.env.REQUIRE_PLAYWRIGHT === "1") {
    console.error("FAIL: " + msg + " — REQUIRE_PLAYWRIGHT=1 forbids skipping");
    process.exit(1);
  }
  console.log("SKIP: " + msg);
  process.exit(0);
}

// The worker bundle ships generated; serve it so the engine path is the real one.
const WORKER_SRC_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "goban-wsrc-"));
execFileSync(process.execPath, [path.join(__dirname, "gen-worker-src.mjs"), WORKER_SRC_DIR]);
const WORKER_SRC_FILE = path.join(WORKER_SRC_DIR, "worker-src.js");

const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  if (rel === "js/worker-src.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(fs.readFileSync(WORKER_SRC_FILE));
    return;
  }
  const file = path.join(webRoot, rel);
  if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end("not found"); return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ORIGIN = "http://127.0.0.1:" + server.address().port;

const browser = await chromium.launch({ executablePath: PW_CHROMIUM });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
// v12.0:棋盘画布是透明的(盘面是底下的 #surface)。要量「眼睛看到的颜色」,先把像素叠到这套主题的盘面色上
const BED = () => { window.__on = (d, th) => {
  const T = window.GobanDraw.THEMES[th || document.documentElement.dataset.theme || "wood"], hex = T.paper || T.boardMid, bed = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const o = new Array(d.length); for (let i = 0; i < d.length; i += 4) { const a = d[i + 3] / 255; for (let k = 0; k < 3; k++) o[i + k] = d[i + k] * a + bed[k] * (1 - a); o[i + 3] = 255; }
  return o; }; };
await ctx.addInitScript(BED);
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });

const results = [];
function report(name, ok, detail) {
  results.push({ name, ok });
  console.log((ok ? "PASS" : "FAIL") + " " + name + (detail ? "  " + detail : ""));
}

async function newPage() {
  const page = await ctx.newPage();
  page.__errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.__errors.push(m.text());
  });
  page.on("pageerror", (e) => page.__errors.push("PAGEERR " + e.message));
  await page.goto(ORIGIN + "/index.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    if (window.GobanHost) window.GobanHost.storageSet = function () {};
    localStorage.clear();
  });
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() =>
    typeof window.__gobanWorker === "function" &&
    !window.__gobanWorker().startsWith("init:") &&
    document.getElementById("board") && document.getElementById("board").width > 0
  );
  return page;
}

function clicker(page) {
  return (r, c) =>
    page.evaluate(({ r, c }) => {
      const cv = document.getElementById("board");
      const rect = cv.getBoundingClientRect();
      const g = window.GobanDraw.pitchFor(cv.width);
      const scale = rect.width / cv.width;
      const x = rect.left + (g.pad + c * g.step) * scale;
      const y = rect.top + (g.pad + r * g.step) * scale;
      cv.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: y, bubbles: true }));
    }, { r, c });
}

async function dismissConfirm(page) {
  if (await page.evaluate(() => document.getElementById("confirm-modal").classList.contains("show"))) {
    await page.click("#confirm-ok");
    await page.waitForTimeout(120);
  }
}

// v1.74:模式 / 难度 / 执子 / 思考住在「新局」卡片里,选好点「开始」才生效
async function setup(page, o) {
  await page.evaluate(() => { const s = document.getElementById("new-sheet"); if (s && s.hidden) document.getElementById("btn-new").click(); });
  await page.waitForTimeout(100);
  await page.evaluate((o) => {
    const q = (sel) => { const b = document.querySelector(sel); if (b) b.click(); };
    if (o.mode) q('#mode-seg [data-mode="' + o.mode + '"]');
    if (o.diff) q('#diff-seg [data-diff="' + o.diff + '"]');
    if (o.think) q('#think-seg [data-think="' + o.think + '"]');
    if (o.color) q('#color-seg [data-human="' + o.color + '"]');
    const st = document.getElementById("new-start"); if (st) st.click();
  }, o);
  await page.waitForTimeout(150);
  await dismissConfirm(page);
  await page.waitForTimeout(150);
}

async function toPvp(page) { await setup(page, { mode: "pvp" }); }

const text = (page, id) => page.evaluate((i) => { const e = document.getElementById(i); return e ? e.textContent.trim() : null; }, id);
const hidden = (page, id) => page.evaluate((i) => { const e = document.getElementById(i); return !e || e.hidden || getComputedStyle(e).display === "none"; }, id);
const save = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("goban.v12.save") || "null"));
const archive = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("goban.v12.games") || "[]"));

// 黑 H8 I8 J8 K8 L8 横排五连;白 H7 I7 J7 K7 从不挡 —— 第 8 手白是可证明的漏防
const GAME = [[7, 7], [7, 6], [7, 8], [8, 8], [7, 9], [8, 9], [7, 10], [8, 10], [7, 11]];

const settings = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("goban.v11.settings") || "{}"));
const active = (page, seg, attr) => page.evaluate(({ seg, attr }) => {
  const b = document.querySelector("#" + seg + " button.active");
  return b ? b.dataset[attr] : null;
}, { seg, attr });
async function finish(page) {
  const click = clicker(page);
  for (const [r, c] of GAME) { await click(r, c); await page.waitForTimeout(100); }
  await page.waitForTimeout(1300); // v3.0:终局卡在「赢的那一刻」之后(约 0.9 秒)才进来
}
async function newGame(page) { await setup(page, {}); await page.waitForTimeout(50); }

// ---- S1. 偏好与这一局分开(A):库里的双人旧局、重下,都不改侧栏偏好 ----
{
  const page = await newPage();
  // 下一局双人,留进对局库;再把偏好切回人机
  await toPvp(page);
  await finish(page);
  await newGame(page);
  await setup(page, { mode: "ai" });
  const prefBefore = (await settings(page)).mode;
  // 打开那局双人旧局 —— 这一局是双人
  await page.evaluate(() => document.getElementById("sgf-slots").click());
  await page.waitForTimeout(200);
  await page.evaluate(() => document.querySelector("#games-list .game-open").click());
  await page.waitForTimeout(500);
  await dismissConfirm(page);
  const gameMode = (await save(page)).mode;
  // 任何一次存设置(切音效)都不该把这一局的「双人」写成偏好
  await page.evaluate(() => document.getElementById("settings-btn").click());
  await page.waitForTimeout(150);
  await page.evaluate(() => document.getElementById("opt-sound").click());
  await page.evaluate(() => document.getElementById("settings-close").click());
  await page.waitForTimeout(150);
  const prefAfter = (await settings(page)).mode;
  await newGame(page);
  const newMode = await active(page, "mode-seg", "mode");
  report("S1 库里打开双人旧局再改设置:偏好仍是人机,新局仍是人机",
    prefBefore === "ai" && gameMode === "pvp" && prefAfter === "ai" && newMode === "ai",
    JSON.stringify({ prefBefore, gameMode, prefAfter, newMode, errs: page.__errors }));
  await page.close();
}

// ---- S2. 重下改的执子只属于这一局 ----
{
  const page = await newPage();
  await toPvp(page);
  await finish(page);
  await page.click("#end-card-retry");   // 第 8 手是白:重下时人执白、强制人机
  await page.waitForTimeout(400);
  const during = await save(page);
  await page.evaluate(() => document.getElementById("settings-btn").click());
  await page.waitForTimeout(150);
  await page.evaluate(() => document.getElementById("opt-coords").click());
  await page.evaluate(() => document.getElementById("settings-close").click());
  await page.waitForTimeout(150);
  const pref = await settings(page);
  // v1.67 起执子的默认偏好是 "auto"(低档执黑、高档轮流);要验的是重下强制的「白」没漏进偏好
  report("S2 重下时(强制人机、人执白)改设置:偏好里仍是双人、执子仍是默认",
    during.mode === "ai" && during.humanColor === "w" && pref.mode === "pvp" && pref.humanColor === "auto",
    JSON.stringify({ during: { mode: during.mode, human: during.humanColor }, pref: { mode: pref.mode, human: pref.humanColor }, errs: page.__errors }));
  await page.close();
}

/** v13.0:终局后要几秒找决定胜负的那一手,找到之前终局卡只说「正在找」 */
const sought = (page) => page.waitForFunction(() => { const d = window.GobanReview.getData(); return d && !d.seeking && (d.turning || d.deepened || d.deepening); }, null, { timeout: 25000 });

// ---- S3. 复盘只有侧栏一个面(B):局势波动默认折叠、头上的数只数站得住的 ----
{
  const page = await newPage();
  const P = (r, c) => String.fromCharCode(97 + c) + String.fromCharCode(97 + r);
  // 黑第 1 手已占 (4,8) 挡住第 8 列上端,白在第 8 列连成冲四(唯一赢点 9,8),第 9 手黑去下 (7,3) 不挡:可证明;第 3、7 手黑往角上丢子,只有曲线下滑(软)。
  const moves = [[4, 8], [7, 8], [14, 0], [6, 8], [14, 2], [8, 8], [14, 4], [5, 8], [7, 3], [9, 8]];
  const sgf = "(;GM[4]FF[4]SZ[15]" + moves.map(([r, c], i) => ";" + (i % 2 ? "W" : "B") + "[" + P(r, c) + "]").join("") + ")";
  await page.evaluate(async (x) => { await navigator.clipboard.writeText(x); }, sgf);
  await page.evaluate(() => document.getElementById("sgf-paste").click());
  await page.waitForTimeout(500);
  await dismissConfirm(page);
  await page.waitForTimeout(300);
  // 同一个 evaluate 里点开并读:第二遍引擎比较要 50ms 后才开始,此刻软失着都还在
  const st = await page.evaluate(() => {
    document.getElementById("sgf-review").click();
    const d = window.GobanReview.getData();
    const chips = [...document.querySelectorAll("#review-side-chips .review-chip[data-i]")].map((c) => Number(c.dataset.i));
    const soft = d.blunders.filter((b) => b.tier === "soft").map((b) => b.i);
    const firm = d.blunders.filter((b) => b.tier !== "soft").map((b) => b.i);
    const firmB = d.blunders.filter((b) => b.tier !== "soft" && b.color === "b").length;
    const firmW = d.blunders.filter((b) => b.tier !== "soft" && b.color === "w").length;
    return { chips, soft, firm, firmB, firmW, stat: document.getElementById("review-stat").textContent,
             modals: document.querySelectorAll("#review-modal").length };
  });
  await page.waitForTimeout(100);
  const spots = await page.evaluate(() => { const c = document.getElementById("review-curve").getBoundingClientRect();
    return [...document.querySelectorAll("#review-side-chips .review-chip")].map((e) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y); return { w: r.width, inside: x > c.left && x < c.right && y > c.top - 1 && y < c.bottom + 1, hit: !!top && top.classList.contains("review-chip"), name: e.getAttribute("aria-label") || "" }; }); });
  report("S3 复盘面板:每一处失着都是曲线上的一个点,按得到、读得出;头上只数可证明 / 引擎比较",
    st.modals === 0 && st.soft.length >= 1 && [...st.soft, ...st.firm].every((i) => st.chips.includes(i)) && spots.length >= 1
      && spots.every((s) => s.inside && s.hit && s.w >= 20 && /第 \d+ 手/.test(s.name)) // v13.0:没有另一排芯片
      && st.stat.replace(/\D+/g, " ").trim() === String(st.firmB), // v11.0:人机局只数自己(执黑)的
    JSON.stringify({ st, spots, errs: page.__errors }));
  await page.close();
}

// ---- S4. 学习入口(C,v1.74 改):复盘 / 练习 / 记录收进「⋯」;到期数挂在「⋯」与「练习」上,0 时不出现 ----
{
  const page = await newPage();
  const look = () => page.evaluate(() => {
    const b = document.getElementById("daily-badge"), m = document.getElementById("more-badge");
    return {
      inMenu: ["sgf-review", "open-practice", "sgf-slots"].every((id) => { const e = document.getElementById(id); return !!e && !!e.closest("#more-menu"); }),
      badge: b && !b.hidden ? b.textContent : null,
      more: m && !m.hidden ? m.textContent : null,
    };
  });
  const zero = await look();
  // 种一道今天到期的题
  await page.evaluate(() => {
    const P = window.GobanPractice;
    const key = P.progress.puzzleKey(P.puzzles.buildCandidates()[0]);
    localStorage.setItem("goban.v12.practice", JSON.stringify({ v: 2, items: { [key]: { n: 1, wrong: 0, ok: true, streak: 1, due: "2000-01-01", last: "1999-12-31" } } }));
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  const one = await look();
  report("S4 复盘 / 练习 / 记录在「⋯」里;到期数是「练习」与「⋯」上的徽标,0 时不出现",
    zero.inMenu && zero.badge === null && zero.more === null && one.badge === "1" && one.more === "1",
    JSON.stringify({ zero, one, errs: page.__errors }));
  await page.close();
}

// ---- S5. 初见一句话(D):只在第一次启动出现;落子、做题、× 都会让它走 ----
{
  const page = await newPage();         // localStorage 已清空 = 第一次启动
  const first = !(await hidden(page, "welcome-bar"));
  await clicker(page)(7, 7);
  await page.waitForTimeout(200);
  const afterMove = await hidden(page, "welcome-bar");
  await page.reload({ waitUntil: "networkidle" });   // 第二次启动:设置已存过
  await page.waitForTimeout(300);
  const second = await hidden(page, "welcome-bar");
  // 做题那条路:清空再来,点「先做今天的 5 道题」
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById("welcome-daily").click());
  await page.waitForTimeout(300);
  const dailyOpen = await page.evaluate(() => window.GobanPractice.isOpen() && /每日|Daily/.test(document.getElementById("practice-title").textContent));
  const goneAfterDaily = await hidden(page, "welcome-bar");
  report("S5 初见一句话:第一次启动在、落子即走、第二次启动不再出现;「先做题」直接打开每日",
    first && afterMove && second && dailyOpen && goneAfterDaily,
    JSON.stringify({ first, afterMove, second, dailyOpen, goneAfterDaily, errs: page.__errors }));
  await page.close();
}

// ---- S6. 精修的两条闸门(v1.65)----
// 一、(v1.74 退役:侧栏里不留空组 —— 侧栏整个退役了)
// 二、v6 改写:主按钮是墨,不是彩色 —— 底色饱和度低、与它所在的卡片对比 ≥ 7(v15.0:桌面是深的,主按钮在卡片上);朱(--bad)是唯一高饱和的颜色。
//    此前这条守的是「主按钮与强调色同一色相」(日间曾冷蓝、夜盘曾杏色),按钮不再有色相,守法跟着换。
{
  const page = await newPage();
  const inks = {};
  for (const th of ["wood", "notebook"]) {
    inks[th] = await page.evaluate((t) => {
      document.documentElement.setAttribute("data-theme", t);
      const css = (e, p) => getComputedStyle(e)[p].match(/[\d.]+/g).slice(0, 3).map(Number);
      const probe = document.createElement("i"); probe.style.color = "var(--bad)"; document.body.appendChild(probe);
      const L = (c) => { const f = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
      const chroma = (c) => Math.max(...c) - Math.min(...c);
      const btn = css(document.getElementById("settings-close"), "backgroundColor"), table = css(document.querySelector("#settings-modal .modal") || document.querySelector(".modal"), "backgroundColor"), bad = css(probe, "color");
      probe.remove();
      const a = L(btn), b = L(table);
      return { btn: chroma(btn), bad: chroma(bad), ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 10) / 10 };
    }, th);
  }
  const off = Object.entries(inks).filter(([, v]) => v.btn > 30 || v.bad < 90 || v.ratio < 7).map(([k]) => k);
  report("S6 主按钮是墨、朱是唯一的彩色(两套主题)", off.length === 0, JSON.stringify({ inks, errs: page.__errors }));
  await page.close();
}

// ---- S7.(v1.74 退役)侧栏「轮到谁」的两颗小棋子 —— 对阵行并进顶栏,小棋子随侧栏一起没有了 ----

// ---- S8. 棋子轮廓(v1.66)----
// 沿每颗子的边取 24 个方向,比较边内(边缘一带)与边外 3px 的亮度:差 ≥ 20 算这个方向「看得见」。
// 两套主题上每颗子至少 80% 的方向看得见。v1.65 夜盘黑子只有 54–71%(反光只在左上一角)。
// 在 2× 屏上量(Mac 视网膜屏是这个应用的主要屏幕;1× 下子的半径只有十几个像素,取样太粗)。
{
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await ctx2.addInitScript(BED);
  const page = await ctx2.newPage();
  page.__errors = [];
  page.on("pageerror", (e) => page.__errors.push("PAGEERR " + e.message));
  await page.goto(ORIGIN + "/index.html", { waitUntil: "networkidle" });
  await page.evaluate(() => { if (window.GobanHost) window.GobanHost.storageSet = function () {}; localStorage.clear(); });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(250);
  await toPvp(page);
  const click = clicker(page);
  for (const [r, c] of [[7, 7], [7, 8], [3, 3], [3, 4], [11, 11], [11, 10]]) { await click(r, c); await page.waitForTimeout(120); }
  await page.mouse.move(5, 5);
  const out = {};
  for (const th of ["notebook", "wood"]) {
    await page.evaluate((t) => { document.getElementById("settings-btn").click(); document.querySelector(`#theme-seg button[data-theme="${t}"]`).click(); document.getElementById("settings-close").click(); }, th);
    await page.waitForTimeout(600);
    out[th] = await page.evaluate(() => {
      const cv = document.getElementById("board"); const g = window.GobanDraw.pitchFor(cv.width); const ctx = cv.getContext("2d");
      const rr = g.step * window.GobanDraw.STONE_R; const Y = (d) => 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
      const px = (x, y) => window.__on(ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data);
      const res = {}, tri = document.documentElement.dataset.theme === "notebook", spans = [], rounds = [];
      for (const [r, c] of [[7, 7], [3, 3], [11, 11], [7, 8], [3, 4], [11, 10]]) {
        const { x, y } = window.GobanDraw.spot(r, c, g.pad, g.step); let ok = 0; // 子的实际落点(v8.0 起略偏格点),不是格点
        if (tri) {   // 练习本(v17.5)只有笔线:从中心往外,每个方向都撞得到。先手三角的远近差得多,后手圆圈差不多
          const first = r === c, far = [];
          for (let k = 0; k < 24; k++) {
            const a = (k / 24) * Math.PI * 2; let hit = 0;
            for (let q = rr * 0.3; q < rr * 1.5 && !hit; q++) if (Y(px(x + Math.cos(a) * q, y + (first ? g.step * 0.075 : 0) + Math.sin(a) * q)) < 150) hit = q;
            if (hit) { ok++; far.push(hit); }
          }
          (first ? spans : rounds).push(Math.max(...far) / Math.min(...far));
          res[r + "," + c] = Math.round((ok / 24) * 100);
          continue;
        }
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2, cx = Math.cos(a), sy = Math.sin(a);
          const o = Y(px(x + cx * (rr + 3), y + sy * (rr + 3)));
          const d = Math.max(Math.abs(Y(px(x + cx * (rr - 2), y + sy * (rr - 2))) - o), Math.abs(Y(px(x + cx * (rr - 0.6), y + sy * (rr - 0.6))) - o));
          if (d >= 20) ok++;
        }
        res[r + "," + c] = Math.round((ok / 24) * 100);
      }
      if (tri) res.triangle = Math.min(...spans) > 1.5 && Math.max(...rounds) < 1.25 ? 100 : 0;
      return res;
    });
  }
  const bad = Object.entries(out).flatMap(([th, v]) => Object.entries(v).filter(([, p]) => p < 80).map(([k, p]) => th + "@" + k + "=" + p + "%"));
  report("S8 棋子轮廓:两套主题上每颗子至少 80% 的边看得见,练习本先手是三角、后手是圆圈", bad.length === 0, JSON.stringify({ bad, out, errs: page.__errors }));
  await ctx2.close();
}

// ---- S9. 执子轮流(v1.67)----
// 困难 / 极限默认每局轮流:玩家落过子的一局之后新局换色;一子没落(包括执白时电脑已先手)
// 就点新局,不换;在困难与极限之间换难度开新局,不打乱交替;偏好仍是 auto(卡片里亮「轮流」)。
{
  const page = await newPage();
  const click = clicker(page);
  // v1.74:对阵行并进顶栏(「你执黑 · 困难」):黑方是「你」还是「电脑」
  const role = async () => (/执黑|: Black/.test(await text(page, "match")) ? "你" : "电脑");
  const moves = () => page.evaluate(() => [...window.GobanSgfIo.buildSgf().matchAll(/;[BW]\[/g)].length);
  const waitMoves = async (n) => { for (let i = 0; i < 60 && (await moves()) < n; i++) await page.waitForTimeout(100); };
  await setup(page, { diff: "hard" });
  const seen = [];
  seen.push(await role());                                   // 第 1 局:执黑
  await click(3, 3); await waitMoves(2);                     // 人落一子,电脑应一手
  await newGame(page);
  seen.push(await role());                                   // 第 2 局:换成执白
  await waitMoves(1);                                        // 电脑先手
  await newGame(page);                                       // 人一子没落就重开
  seen.push(await role());                                   // 第 3 局:不换,仍执白
  await waitMoves(1);
  await click(3, 3); await waitMoves(3);                     // 执白落一子,再从卡片换到极限开新局
  await setup(page, { diff: "extreme" });
  seen.push(await role());                                   // 第 4 局:换回执黑
  const st = await settings(page);
  await page.evaluate(() => document.getElementById("btn-new").click()); await page.waitForTimeout(100);
  const act = await active(page, "color-seg", "human");
  await page.keyboard.press("Escape");
  const want = ["你", "电脑", "电脑", "你"];
  const ok = JSON.stringify(seen) === JSON.stringify(want) && st.humanColor === "auto" && st.lastHumanColor === "b" && act === "alt";
  report("S9 困难 / 极限每局轮流执子:落过子才换色,中途换难度不打乱", ok,
    JSON.stringify({ seen, want, stored: { humanColor: st.humanColor, last: st.lastHumanColor }, active: act, errs: page.__errors }));
  await page.close();
}

// ---- S10. 简洁(v1.68;v1.74 改)----
// 全新用户一打开:首次提示不压棋盘;可点的控件 ≤ 22;空棋盘时时间线不出现(占位不收起);
// 落下第一子后它在。规则在设置弹层里。
{
  const page = await newPage();
  const count = () => page.evaluate(() => [...document.querySelectorAll("button, [role=button], input, select")]
    .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== "hidden").length);
  const shown = (id) => page.evaluate((i) => { const e = document.getElementById(i);
    return !!e && e.offsetParent !== null && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== "hidden"; }, id);
  const overlap = await page.evaluate(() => {
    const w = document.getElementById("welcome-bar"), b = document.getElementById("slab");
    if (!w || w.hidden) return "no-welcome";
    const r1 = w.getBoundingClientRect(), r2 = b.getBoundingClientRect();
    return r1.left < r2.right && r1.right > r2.left && r1.top < r2.bottom && r1.bottom > r2.top;
  });
  const withWelcome = await count();
  const emptyHidden = !(await shown("timeline"));
  // v1.76:规则从设置挪进了「新局」卡片(是这一局怎么下,不是偏好)
  const ruleInSettings = await page.evaluate(() => { const r = document.getElementById("rule-field"); return !!r && !!r.closest("#new-sheet") && !document.querySelector("#settings-modal #rule-field"); });
  await clicker(page)(7, 7);
  await page.waitForTimeout(400);
  const afterMove = await shown("timeline");
  report("S10 一打开:提示不压棋盘、可点控件 ≤ 22、空棋盘不显示时间线,落子后在",
    overlap === false && withWelcome <= 22 && emptyHidden && afterMove && ruleInSettings,
    JSON.stringify({ overlap, withWelcome, emptyHidden, afterMove, ruleInSettings, errs: page.__errors }));
  await page.close();
}

// ---- S11. 侧栏只留下棋要用的(v1.70)----
// 首次打开(提示还在)可点控件 ≤ 21(v1.69 是 24);对局中除棋谱每一手外 ≤ 19(v1.69 是 24)。
// 挪走的都还在、两步之内够得着:存档 → 复制 / 导出 / 导入 / 粘贴;练习 → 今日。
// 一件信息只说一遍:顶栏没有手数、侧栏没有「已存」、人机时信息行不写档名。
{
  const page = await newPage();
  const count = () => page.evaluate(() => [...document.querySelectorAll("button, [role=button], input, select")]
    .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0 && !e.closest("#move-list")).length);
  const first = await count();
  const click = clicker(page);
  for (const [r, c] of [[7, 7], [6, 8], [8, 6]]) { await click(r, c); await page.waitForTimeout(900); }
  const mid = await count();
  const dup = await page.evaluate(() => ({
    movesChip: !!document.getElementById("moves"),
    saved: /已存|自动存档/.test(document.getElementById("app").innerText),
    // v1.74:难度只在顶栏说一次(「你执黑 · 相当」),难度格收进了「新局」卡片
    levelOnce: /相当/.test((document.getElementById("match") || {}).textContent || "") &&
      !(document.getElementById("diff-seg") || { offsetParent: null }).offsetParent,
  }));
  // v2.0:棋谱导入 / 粘贴在「对局」弹层底部,导出在复盘卡片上
  await page.evaluate(() => document.getElementById("sgf-slots").click());
  await page.waitForTimeout(150);
  const inSlots = await page.evaluate(() => ["sgf-import", "sgf-paste"]
    .every((id) => { const e = document.getElementById(id); return !!e && !!e.closest("#slots-modal") && e.offsetParent !== null; }) &&
    !!document.querySelector("#review-side #review-export"));
  await page.evaluate(() => document.getElementById("slots-close").click());
  await page.evaluate(() => document.getElementById("open-practice").click());
  await page.waitForTimeout(200);
  const pTitle = await page.evaluate(() => document.getElementById("practice-title").textContent.trim());
  const dailyChip = await page.evaluate(() => { const s = document.getElementById("practice-skill"); return !!s && s.offsetParent !== null && s.value === "daily"; });
  await page.evaluate(() => { const s = document.getElementById("practice-skill"); s.value = "all"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForTimeout(150);
  const freeTitle = await page.evaluate(() => document.getElementById("practice-title").textContent.trim());
  const ok = first <= 21 && mid <= 19 && !dup.movesChip && !dup.saved && dup.levelOnce &&
    inSlots && pTitle === "每日挑战" && dailyChip && freeTitle === "战术练习";
  report("S11 侧栏只留下棋要用的:控件 ≤ 21 / ≤ 19;文件操作在存档里、每日在练习里;信息不重复", ok,
    JSON.stringify({ first, mid, dup, inSlots, pTitle, dailyChip, freeTitle, errs: page.__errors }));
  await page.close();
}

// ---- S12. 再简一层,并把挖出来的 bug 钉死(v1.71)----
// 控件:首次打开 ≤ 16、对局中 ≤ 15、终局 ≤ 18(v1.70 是 21 / 19 / 24);弹层 5 种(v1.70 是 6)。
// 挪走的都还在:Home / End、? 与设置里的「快捷键」、「记录」里的战绩。
// B1 离开 swap2 提示条收起;B2 下完的局点新局不再确认;B3「练这一手」出现就一定有题;
// B4 不足两手不显示「复盘」;B5 文案不再提已不存在的东西;标准一局的提示条减半以上(v1.70 这段流程实测 4 条)。
{
  const page = await newPage();
  const click = clicker(page);
  const count = () => page.evaluate(() => [...document.querySelectorAll("button, [role=button], input, select")]
    .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0 && !e.closest("#move-list")).length);
  const toasts = [];
  await page.exposeFunction("__toastSeen", (x) => toasts.push(x));
  await page.evaluate(() => {
    const el = document.getElementById("toast");
    new MutationObserver(() => { const x = (el.textContent || "").trim(); if (x) window.__toastSeen(x); })
      .observe(el, { childList: true, characterData: true, subtree: true });
  });
  const first = await count();
  const reviewHiddenEmpty = await page.evaluate(() => { const e = document.getElementById("sgf-review"); return !e || e.hidden; }); // v1.74:在「⋯」里
  // 标准一局:换难度、落子、提示、看旧手再回来、换主题
  await setup(page, { diff: "easy" });
  for (const [r, c] of [[7, 7], [6, 8], [8, 6]]) { await click(r, c); await page.waitForTimeout(900); }
  await page.evaluate(() => (document.getElementById("btn-hint") || { click() {} }).click()); await page.waitForTimeout(900);
  await page.keyboard.press("ArrowLeft"); await page.waitForTimeout(100);
  await page.evaluate(() => (document.getElementById("rep-live") || { click() {} }).click()); await page.waitForTimeout(100);
  await page.evaluate(() => (document.getElementById("settings-btn") || { click() {} }).click()); await page.waitForTimeout(100);
  await page.evaluate(() => document.querySelector('#theme-seg [data-theme="notebook"]').click()); await page.waitForTimeout(100);
  await page.evaluate(() => (document.getElementById("settings-close") || { click() {} }).click()); await page.waitForTimeout(200);
  const mid = await count();
  const reviewShownMid = await page.evaluate(() => !document.getElementById("sgf-review").hidden);
  await page.keyboard.press("Home"); await page.waitForTimeout(100);
  const home = await page.evaluate(() => document.getElementById("replay-pos").textContent.trim());
  await page.keyboard.press("End"); await page.waitForTimeout(100);
  const end = await page.evaluate(() => document.getElementById("replay-pos").textContent.trim());
  const toastCount = toasts.length;
  // 下到终局
  for (let i = 0; i < 40; i++) {
    if (await page.evaluate(() => !document.getElementById("end-card").hidden)) break;
    await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(500);
  }
  const over = await page.evaluate(() => !document.getElementById("end-card").hidden);
  const endCount = await count();
  // B3:复盘面板里「练这一手」出现的每一手,点下去都真有题
  await page.evaluate(() => (document.getElementById("end-card-review") || { click() {} }).click()); await page.waitForTimeout(600);
  const n = await page.evaluate(() => Number(document.getElementById("replay-pos").textContent.split("/")[1]));
  let offered = 0, empty = 0;
  for (let ply = 1; ply <= n && offered < 3; ply++) {
    await page.evaluate((i) => { const e = document.getElementById("timeline"); e.value = String(i); e.dispatchEvent(new Event("input", { bubbles: true })); }, ply);
    await page.waitForTimeout(60);
    const vis = await page.evaluate(() => { const b = document.getElementById("review-side-practice"); return !!b && b.offsetParent !== null; });
    if (!vis) continue;
    offered++; toasts.length = 0;
    await page.evaluate(() => (document.getElementById("review-side-practice") || { click() {} }).click()); await page.waitForTimeout(300);
    if (toasts.some((x) => /没有可练/.test(x))) empty++;
    await page.evaluate(() => (document.getElementById("practice-close") || { click() {} }).click()); await page.waitForTimeout(100);
  }
  // B2:下完的局点新局不再确认
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.getElementById("new-start").click(); }); await page.waitForTimeout(250);
  const askedAfterEnd = await page.evaluate(() => document.getElementById("confirm-modal").classList.contains("show"));
  if (askedAfterEnd) await page.click("#confirm-ok");
  // 快捷键:「⋯」里有入口(v1.74,此前在设置里);? 直接开
  await page.evaluate(() => (document.getElementById("open-help") || { click() {} }).click()); await page.waitForTimeout(150);
  const helpViaSettings = await page.evaluate(() => document.getElementById("help-modal").classList.contains("show") && !document.getElementById("settings-modal").classList.contains("show"));
  const helpText = await page.evaluate(() => document.getElementById("help-modal").innerText);
  await page.keyboard.press("Escape"); await page.waitForTimeout(100);
  await page.keyboard.press("?"); await page.waitForTimeout(150);
  const helpViaKey = await page.evaluate(() => document.getElementById("help-modal").classList.contains("show"));
  await page.keyboard.press("Escape"); await page.waitForTimeout(100);
  // 战绩在「记录」里
  await page.evaluate(() => (document.getElementById("sgf-slots") || { click() {} }).click()); await page.waitForTimeout(200);
  const statsInSlots = await page.evaluate(() => { const b = document.getElementById("stats-body"); return !!b && !!b.closest("#slots-modal") && !b.hidden; });
  await page.evaluate(() => (document.getElementById("slots-close") || { click() {} }).click());
  const modalKinds = await page.evaluate(() => document.querySelectorAll(".modal-bg").length);
  // B1:双人下 swap2 → 自由,提示条收起
  await setup(page, { mode: "pvp" });
  for (const rule of ["swap2", "free"]) {
    // v1.76:规则在「新局」卡片里
    await page.evaluate(() => document.getElementById("btn-new").click()); await page.waitForTimeout(80);
    await page.click('#rule-seg button[data-rule="' + rule + '"]'); await page.waitForTimeout(80);
    await page.evaluate(() => document.getElementById("new-start").click()); await page.waitForTimeout(150);
    await dismissConfirm(page);
  }
  const swap2BarStale = await page.evaluate(() => !document.getElementById("swap2-bar").hidden);
  // B5:文案
  const stale = await page.evaluate(() => {
    const t = window.GobanI18n.t;
    return [t("practice.round.nextDue", { n: 1 })].concat([...document.querySelectorAll("#help-modal td")].map((e) => e.textContent))
      .filter((x) => /侧栏「棋谱」|「每日」|☰|统计 \/ 练习/.test(x));
  });
  const ok = first <= 16 && mid <= 15 && over && endCount <= 18 && modalKinds === 4 && /* v1.75:练习弹层退役,5 → 4 */
    home.startsWith("0 /") && end.split("/")[0].trim() === end.split("/")[1].trim() &&
    helpViaSettings && helpViaKey && statsInSlots && !swap2BarStale && !askedAfterEnd &&
    empty === 0 && reviewHiddenEmpty && reviewShownMid && stale.length === 0 && toastCount <= 2 &&
    !/侧栏「棋谱」/.test(helpText);
  report("S12 再简一层:控件 ≤ 16 / 15 / 18、弹层 5 种;挪走的都在;B1–B5 修好;提示条减半", ok,
    JSON.stringify({ first, mid, endCount, over, modalKinds, home, end, helpViaSettings, helpViaKey, statsInSlots,
      swap2BarStale, askedAfterEnd, offered, empty, reviewHiddenEmpty, reviewShownMid, stale, toastCount, errs: page.__errors }));
  await page.close();
}

// ---- S13. 继续减,拿掉重复与误导(v1.72)----
// 首次打开 ≤ 15(空棋盘不显示「新局」);复盘面板开着时不显示「复盘」;「记录」里没有「清除存档」、
// 没有命名存档、没有主按钮,打开时焦点在「关闭」;设置里没有「复盘分析」、关闭按钮写「完成」;
// 老用户的命名存档启动时并进「最近对局」(没下完的标「进行中」,打开能接着下),原键删除。
{
  const page = await newPage();
  const click = clicker(page);
  const count = () => page.evaluate(() => [...document.querySelectorAll("button, [role=button], input, select")]
    .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0 && !e.closest("#move-list")).length);
  const shownId = (id) => page.evaluate((i) => { const e = document.getElementById(i); return !!e && e.offsetParent !== null; }, id);
  const first = await count();
  const newOnEmpty = await shownId("btn-new");
  await click(7, 7); await page.waitForTimeout(900);
  const newAfterMove = await shownId("btn-new");
  // 下到终局,打开复盘
  for (let i = 0; i < 40; i++) {
    if (await page.evaluate(() => !document.getElementById("end-card").hidden)) break;
    await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(500);
  }
  await page.evaluate(() => (document.getElementById("end-card-review") || { click() {} }).click()); await page.waitForTimeout(600);
  const reviewOpen = await page.evaluate(() => !document.getElementById("review-side").hidden);
  const reviewBtnWhileOpen = await shownId("sgf-review");
  // 「记录」
  await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(250);
  const rec = await page.evaluate(() => {
    const m = document.getElementById("slots-modal");
    return { clearSave: !!document.getElementById("clear-save"), slotsList: !!document.getElementById("slots-list"),
      primary: [...m.querySelectorAll(".tool-btn.primary")].filter((e) => e.offsetParent !== null).length,
      focus: document.activeElement && document.activeElement.id };
  });
  await page.evaluate(() => document.getElementById("slots-close").click());
  // 设置
  await page.evaluate(() => document.getElementById("settings-btn").click()); await page.waitForTimeout(150);
  const set = await page.evaluate(() => ({ analysis: !!document.getElementById("opt-analysis"),
    close: document.getElementById("settings-close").textContent.trim(),
    rows: document.querySelectorAll("#settings-modal .setting-row").length,
    themes: document.querySelectorAll("#settings-modal .theme-row button").length }));
  await page.evaluate(() => document.getElementById("settings-close").click());
  // 迁移:放一个旧的命名存档(没下完的 3 手),重开
  await page.evaluate(() => {
    localStorage.setItem("goban.v12.slots", JSON.stringify([{ id: "s1", name: "old", savedAt: 5,
      snap: { v: 4, history: [{ r: 7, c: 7 }, { r: 6, c: 6 }, { r: 8, c: 8 }], result: "play", mode: "pvp",
        ruleSet: "free", humanColor: "b", elapsedBaseMs: 0 } }]));
    window.GobanHost.storageSet = function () { return true; }; // 别让卸载时的自动存档盖掉上面这一条之外的东西
  });
  await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(400);
  const mig = await page.evaluate(() => ({ key: localStorage.getItem("goban.v12.slots"),
    top: (JSON.parse(localStorage.getItem("goban.v12.games") || "[]")[0] || {}) }));
  await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(250);
  const rowText = await page.evaluate(() => (document.querySelector("#games-list .game-open") || {}).textContent || "");
  await page.evaluate(() => { const b = document.querySelector("#games-list .game-open"); if (b) b.click(); });
  await page.waitForTimeout(300);
  if (await page.evaluate(() => document.getElementById("confirm-modal").classList.contains("show"))) await page.click("#confirm-ok");
  await page.waitForTimeout(300);
  const opened = await page.evaluate(() => document.getElementById("replay-pos").textContent.trim());
  // v1.74:「新局」打开对局卡片(对手 / 难度 / 执子),空棋盘上也有用 —— 撤回 v1.72 的「空盘不显示」
  const ok = first <= 15 && newOnEmpty && newAfterMove && reviewOpen && !reviewBtnWhileOpen &&
    !rec.clearSave && !rec.slotsList && rec.primary === 0 && rec.focus === "slots-close" &&
    !set.analysis && set.close === "完成" && set.rows === 4 && set.themes === 2 &&
    mig.key === null && (mig.top.history || []).length === 3 && /未完/.test(rowText) && opened === "3 / 3";
  report("S13 继续减:首开 ≤ 15、复盘开着不显示复盘、记录里无清除存档 / 命名存档 / 主按钮、设置无复盘分析且写「完成」、旧存档并进最近对局", ok,
    JSON.stringify({ first, newOnEmpty, newAfterMove, reviewOpen, reviewBtnWhileOpen, rec, set,
      mig: { key: mig.key, n: (mig.top.history || []).length }, rowText, opened, errs: page.__errors }));
  await page.close();
}

// ---- S14. 修 B8 / B9,收掉此刻用不上的按钮(v1.73)----
// 对局中(在最新一手)≤ 13、终局 ≤ 15(按「真看得见」数:visibility:hidden 不算);
// 「回到最新」「下一手」在最新一手时不显示、看旧手时原位出现;终局不显示「提示」;
// 「新局」对局中不是主按钮、终局后是;B8:打开库里进行中的一局下完,库里仍一条;B9:打开时不展开复盘面板。
{
  const page = await newPage();
  const click = clicker(page);
  const count = () => page.evaluate(() => [...document.querySelectorAll("button, [role=button], input, select")]
    .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0 &&
      getComputedStyle(e).visibility !== "hidden" && !e.closest("#move-list")).length);
  const vis = (id) => page.evaluate((i) => { const e = document.getElementById(i);
    return !!e && e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden"; }, id);
  const rect = (id) => page.evaluate((i) => { const r = document.getElementById(i).getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y)]; }, id);
  const primary = () => page.evaluate(() => document.getElementById("btn-new").classList.contains("primary"));
  for (const [r, c] of [[7, 7], [6, 8], [8, 6]]) { await click(r, c); await page.waitForTimeout(900); }
  const mid = await count();
  // v1.74:翻页三键退役(由 S15 的时间线接替),这三项不再量
  const liveHidden = true;
  const posLive = [];
  const newPrimaryMid = await primary();
  await page.keyboard.press("ArrowLeft"); await page.waitForTimeout(100);
  const oldShown = true;
  const posOld = [];
  const samePos = JSON.stringify(posLive) === JSON.stringify(posOld);
  await page.keyboard.press("End"); await page.waitForTimeout(100);
  for (let i = 0; i < 40; i++) {
    if (await page.evaluate(() => !document.getElementById("end-card").hidden)) break;
    await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(500);
  }
  const over = await page.evaluate(() => !document.getElementById("end-card").hidden);
  const endCount = await count();
  const hintAtEnd = await vis("btn-hint");
  // v3.0:一局结束后的主按钮是终局卡上的「再来一局」(顶栏「新局」不再同时高亮)
  const newPrimaryEnd = await page.evaluate(() => { const b = document.getElementById("end-card-rematch");
    return !!b && !b.hidden && b.classList.contains("primary") && !document.getElementById("btn-new").classList.contains("primary"); });
  const balance = await page.evaluate(() => getComputedStyle(document.querySelector(".end-card-body")).textWrap || "");
  // B8 / B9:库里放一局没下完的双人局(黑三连,黑先),打开接着下完
  const seed = [[7, 7], [0, 0], [7, 8], [0, 1], [7, 9], [0, 2]].map(([r, c]) => ({ r, c }));
  await page.evaluate((h) => {
    localStorage.clear();
    localStorage.setItem("goban.v12.games", JSON.stringify([{ id: "g-play", history: h, ruleSet: "free", mode: "pvp",
      difficulty: null, humanColor: null, result: "play", startedAt: 1, endedAt: 2, durationMs: 0, lines: [] }]));
  }, seed);
  await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(300);
  const toasts = [];
  await page.exposeFunction("__toastSeen14", (x) => toasts.push(x));
  await page.evaluate(() => { const el = document.getElementById("toast");
    new MutationObserver(() => window.__toastSeen14(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true }); });
  await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(250);
  await page.evaluate(() => document.querySelector("#games-list .game-open").click()); await page.waitForTimeout(400);
  const reviewOnOpen = await page.evaluate(() => !document.getElementById("review-side").hidden);
  // v2.0:打开没下完的局不再弹「接着下」—— 座位亮着、停在最后一手,就是接着下
  const resumedToast = await page.evaluate(() => !!document.querySelector("#seats .seat.on") &&
    /^(\d+) \/ \1$/.test(document.getElementById("replay-pos").textContent));
  for (const [r, c] of [[7, 10], [0, 3], [7, 11]]) { await click(r, c); await page.waitForTimeout(300); }
  const lib = await page.evaluate(() => JSON.parse(localStorage.getItem("goban.v12.games") || "[]").map((g) => ({ id: g.id, result: g.result, n: g.history.length })));
  const ok = mid <= 13 && liveHidden && oldShown && samePos && !newPrimaryMid && over && endCount <= 15 && !hintAtEnd &&
    newPrimaryEnd && !reviewOnOpen && resumedToast &&
    lib.length === 1 && lib[0].id === "g-play" && lib[0].result === "b" && lib[0].n === 9;
  report("S14 对局中 ≤ 13、终局 ≤ 15;翻页原位出现;终局无提示;终局后主按钮是「再来一局」(v3.0);B8 库里仍一条;B9 接着下不开复盘", ok,
    JSON.stringify({ mid, liveHidden, oldShown, samePos, posLive, posOld, newPrimaryMid, over, endCount, hintAtEnd, newPrimaryEnd,
      balance, reviewOnOpen, toasts, lib, errs: page.__errors }));
  await page.close();
}

// ---- S15. 只剩一块棋盘(v1.74)----
// 侧栏退役:首开 ≤ 3、对局中 ≤ 6、终局 ≤ 8、复盘 ≤ 9(按「真看得见」数);挪走的每一样都还能到
// (新局卡片里的模式 / 难度 / 思考 / 执子、时间线翻页、⋯ 里的复盘 / 练习 / 记录 / 设置 / 快捷键、到期徽标);
// B10 终局卡「第 N 手」不断开;B11 打开复盘就有解释;B12 没有孤零零的翻页箭头;
// 四档窗口没有横向滚动,坞不压棋盘。
{
  const page = await newPage();
  const click = clicker(page);
  const count = () => page.evaluate(() => [...document.querySelectorAll("button, [role=button], input, select")]
    .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0 &&
      getComputedStyle(e).visibility !== "hidden" && !e.closest("#move-list")).length);
  const shown = (sel) => page.evaluate((q) => { const e = document.querySelector(q);
    return !!e && e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden"; }, sel);
  const clickId = (id) => page.evaluate((i) => { const e = document.getElementById(i); if (e) e.click(); return !!e; }, id);
  const first = await count();
  for (const [r, c] of [[7, 7], [6, 8], [8, 6]]) { await click(r, c); await page.waitForTimeout(900); }
  const mid = await count();
  // 时间线翻页
  const tl = await page.evaluate(() => {
    const e = document.getElementById("timeline");
    if (!e) return null;
    e.value = "2"; e.dispatchEvent(new Event("input", { bubbles: true }));
    const at2 = document.getElementById("replay-pos").textContent.trim();
    return { at2, label: e.getAttribute("aria-valuetext") || "" };
  });
  await page.keyboard.press("End"); await page.waitForTimeout(100);
  const b12 = await page.evaluate(() => ["rep-prev", "rep-live", "rep-next", "side", "toggle-panel"].filter((i) => document.getElementById(i)));
  // 新局卡片:四格都在,选困难出思考时长,选双人 + 开始 → 双人新局
  await clickId("btn-new"); await page.waitForTimeout(200);
  const sheet = await page.evaluate(() => {
    const vis = (id) => { const e = document.getElementById(id); return !!e && e.offsetParent !== null; };
    return { mode: vis("mode-seg"), diff: vis("diff-seg"), color: vis("color-seg"), start: vis("new-start") };
  });
  await page.evaluate(() => { const b = document.querySelector('#diff-seg [data-diff="hard"]'); if (b) b.click(); });
  // v2.0:「思考」一行退役 —— 选困难也不再出现,而且 DOM 里就没有它
  const thinkShown = !(await shown("#think-seg")) && !(await page.evaluate(() => !!document.getElementById("think-seg")));
  await page.evaluate(() => { const b = document.querySelector('#mode-seg [data-mode="pvp"]'); if (b) b.click(); });
  await clickId("new-start"); await page.waitForTimeout(300);
  if (await page.evaluate(() => document.getElementById("confirm-modal").classList.contains("show"))) await page.click("#confirm-ok");
  await page.waitForTimeout(300);
  const afterStart = await page.evaluate(() => ({ match: (document.getElementById("match") || {}).textContent || "",
    moves: document.getElementById("replay-pos").textContent.trim(), sheetOpen: !(document.getElementById("new-sheet") || { hidden: true }).hidden }));
  // ⋯ 菜单里的五样,各自打开各自的东西
  await clickId("more-btn"); await page.waitForTimeout(150);
  const menuItems = await page.evaluate(() => [...document.querySelectorAll("#more-menu .menu-item")].filter((e) => e.offsetParent !== null).map((e) => e.id));
  const opens = {};
  for (const [id, modal, close] of [["open-practice", "practice-modal", "practice-close"], ["sgf-slots", "slots-modal", "slots-close"],
    ["settings-btn", "settings-modal", "settings-close"], ["open-help", "help-modal", "help-close"]]) {
    await clickId("more-btn"); await page.waitForTimeout(100);
    await clickId(id); await page.waitForTimeout(250);
    opens[id] = await page.evaluate((m) => document.getElementById(m).classList.contains("show"), modal);
    await page.keyboard.press("Escape"); await page.waitForTimeout(100);
  }
  const badge = await page.evaluate(() => { const d = document.getElementById("daily-badge"), m = document.getElementById("more-badge");
    return { daily: d ? d.textContent : null, more: m ? (m.hidden ? "" : m.textContent) : null }; });
  // 回到人机下到终局
  await clickId("btn-new"); await page.waitForTimeout(150);
  await page.evaluate(() => { const b = document.querySelector('#mode-seg [data-mode="ai"]'); if (b) b.click();
    const d = document.querySelector('#diff-seg [data-diff="normal"]'); if (d) d.click(); });
  await clickId("new-start"); await page.waitForTimeout(300);
  for (let i = 0; i < 40; i++) {
    if (await page.evaluate(() => !document.getElementById("end-card").hidden)) break;
    await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(500);
  }
  await page.waitForTimeout(400);
  const over = await page.evaluate(() => !document.getElementById("end-card").hidden);
  const endCount = await count();
  await sought(page);
  const b10 = await page.evaluate(() => { const k = document.querySelector("#end-card .endcard-key");
    return { text: k ? k.textContent : "", wrap: k ? getComputedStyle(k).textWrap || "" : "" }; });
  const overlap = await page.evaluate(() => { const a = document.getElementById("slab").getBoundingClientRect();
    const b = document.getElementById("end-card").getBoundingClientRect();
    return !(b.right <= a.left || b.left >= a.right || b.bottom <= a.top || b.top >= a.bottom); });
  await clickId("end-card-review"); await page.waitForTimeout(1200);
  const reviewCount = await count();
  const b11 = await page.evaluate(() => ({ head: !!document.querySelector("#review-side-explain .rs-head"),
    blunders: (window.GobanReview.getData() || { blunders: [] }).blunders.length,
    curve: (() => { const c = document.getElementById("review-curve"); return !!c && c.offsetParent !== null && c.getBoundingClientRect().height > 30; })() }));
  // 四档窗口:无横向滚动
  const widths = {};
  for (const [w, h] of [[760, 600], [1024, 768], [1280, 800], [1440, 900]]) {
    await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(450);
    widths[w] = await page.evaluate(() => ({ hscroll: document.documentElement.scrollWidth > innerWidth,
      overlap: (() => { const a = document.getElementById("slab").getBoundingClientRect();
        const d = document.getElementById("review-side"); if (!d || d.hidden) return false; const b = d.getBoundingClientRect();
        return !(b.right <= a.left + 1 || b.left >= a.right - 1 || b.bottom <= a.top + 1 || b.top >= a.bottom - 1); })() }));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const ok = first <= 3 && mid <= 6 && !!tl && /^2 \/ /.test(tl.at2) && /2/.test(tl.label) && b12.length === 0 &&
    sheet.mode && sheet.diff && sheet.color && sheet.start && thinkShown &&
    /双人/.test(afterStart.match) && afterStart.moves === "0 / 0" && !afterStart.sheetOpen &&
    ["sgf-review", "open-practice", "sgf-slots", "settings-btn", "open-help"].every((i) => menuItems.includes(i) || i === "sgf-review") &&
    Object.values(opens).every(Boolean) && badge.more === badge.daily &&
    over && endCount <= 8 && /第 \d+ 手/.test(b10.text) && b10.wrap !== "balance" && !overlap &&
    reviewCount <= 9 && (b11.blunders === 0 || b11.head) && b11.curve &&
    Object.values(widths).every((v) => !v.hscroll && !v.overlap);
  report("S15 只剩一块棋盘:控件 ≤ 3 / 6 / 8 / 9;新局卡片、时间线、⋯ 都到得了;B10 B11 B12;四档窗口无横滚、坞不压棋盘", ok,
    JSON.stringify({ first, mid, tl, b12, sheet, thinkShown, afterStart, menuItems, opens, badge, over, endCount, b10, overlap,
      reviewCount, b11, widths, errs: page.__errors }));
  await page.close();
}

// ---- S16. 真正只剩一块棋盘,小窗口也一样(v1.75)----
// B15:横向窗口里坞放在棋盘旁边 —— 1024×600 首开 / 终局 / 复盘棋盘都 ≥ 460,760×600 都 ≥ 420;
// 练习画在主棋盘的位置上(同一处、同样大),练习时对局那一套让位、看得见的控件 ≤ 11,
// 「回到对局」回到原来那一手;弹层里的每一样都还在(六个题型、提示、看答案、错题本、回到对局);
// B13:卡片里焦点在选项上按回车是选它;B14:菜单开着按 Z 不悔棋。
{
  const page = await newPage();
  const click = clicker(page);
  const bw = () => page.evaluate(() => Math.round(document.getElementById("board").getBoundingClientRect().width));
  const toEnd = async () => { for (let i = 0; i < 40; i++) { if (await page.evaluate(() => !document.getElementById("end-card").hidden)) return; await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(500); } };
  const sizes = {};
  for (const [w, h, min] of [[1024, 600, 460], [760, 600, 420]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(400);
    const first = await bw();
    await toEnd(); await page.waitForTimeout(500);
    const end = await bw();
    await page.evaluate(() => { const b = document.getElementById("end-card-review"); if (b) b.click(); }); await page.waitForTimeout(900);
    const review = await bw();
    sizes[w + "x" + h] = { first, end, review, ok: Math.min(first, end, review) >= min };
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(400);
  for (const [r, c] of [[7, 7], [6, 8], [8, 6]]) { await click(r, c); await page.waitForTimeout(900); }
  await page.keyboard.press("ArrowLeft"); await page.waitForTimeout(150);
  const before = await page.evaluate(() => ({ pos: document.getElementById("replay-pos").textContent,
    rect: (() => { const r = document.getElementById("board").getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; })() }));
  await page.evaluate(() => document.getElementById("open-practice").click()); await page.waitForTimeout(800);
  const pr = await page.evaluate(() => {
    const vis = (e) => !!e && e.offsetParent !== null && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== "hidden";
    const pb = document.getElementById("practice-board"); const r = pb ? pb.getBoundingClientRect() : { x: 0, y: 0, width: 0 };
    return {
      boards: [...document.querySelectorAll("canvas")].filter((c) => c.id !== "review-curve" && c.getAttribute("aria-hidden") !== "true" && vis(c)).map((c) => c.id),
      rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width)],
      inWrap: !!(pb && pb.closest("#board-wrap")),
      game: ["undo", "btn-hint", "btn-new", "timeline"].filter((id) => vis(document.getElementById(id))),
      controls: [...document.querySelectorAll("button, [role=button], input, select")].filter(vis).length,
      // v2.0:题型是一个下拉 —— 今日 · 全部 · 四个题型 · 错题本,7 项
      skills: vis(document.getElementById("practice-skill")) ? document.querySelectorAll("#practice-skill option").length : 0,
      status: document.getElementById("status").textContent,
      modalBg: !!document.querySelector("#practice-modal.modal-bg, .modal-bg#practice-modal"),
    };
  });
  await page.evaluate(() => { const s = document.getElementById("practice-skill"); s.value = "all"; s.dispatchEvent(new Event("change", { bubbles: true })); }); await page.waitForTimeout(300);
  const free = await page.evaluate(() => ["practice-hint", "practice-reveal", "practice-close"].filter((id) => { const e = document.getElementById(id); return e && e.offsetParent !== null; })
    .concat(document.querySelector('#practice-skill option[value="wrong"]') ? ["wrong"] : []));
  await page.evaluate(() => document.getElementById("practice-close").click()); await page.waitForTimeout(600);
  const after = await page.evaluate(() => ({ pos: document.getElementById("replay-pos").textContent,
    practicing: document.getElementById("app").classList.contains("practicing"),
    boardShown: document.getElementById("board").offsetParent !== null }));
  // B13 / B14
  await page.evaluate(() => document.getElementById("btn-new").click()); await page.waitForTimeout(150);
  await page.focus('#mode-seg [data-mode="pvp"]'); await page.keyboard.press("Enter"); await page.waitForTimeout(250);
  const b13 = await page.evaluate(() => ({ open: !document.getElementById("new-sheet").hidden,
    picked: (document.querySelector("#mode-seg button.active") || {}).dataset.mode, pos: document.getElementById("replay-pos").textContent }));
  await page.keyboard.press("Escape"); await page.keyboard.press("End"); await page.waitForTimeout(100);
  const n0 = await page.evaluate(() => document.getElementById("replay-pos").textContent);
  await page.evaluate(() => document.getElementById("more-btn").click()); await page.waitForTimeout(150);
  await page.keyboard.press("z"); await page.waitForTimeout(300);
  const b14 = { before: n0, after: await page.evaluate(() => document.getElementById("replay-pos").textContent) };
  const ok = Object.values(sizes).every((v) => v.ok) &&
    pr.boards.length === 1 && pr.boards[0] === "practice-board" && pr.inWrap && JSON.stringify(pr.rect) === JSON.stringify(before.rect) &&
    pr.game.length === 0 && pr.controls <= 11 && pr.skills === 8 && /每日|练习/.test(pr.status) && !pr.modalBg &&
    free.length === 4 && after.pos === before.pos && !after.practicing && after.boardShown &&
    b13.open && b13.picked === "pvp" && b13.pos === before.pos.replace(/^\d+/, (m) => m) &&
    b14.before === b14.after;
  report("S16 小窗口棋盘 ≥ 460 / 420;练习在主棋盘上(一块棋盘、同位置同大小、≤ 11 个控件、回到对局原样);B13 B14", ok,
    JSON.stringify({ sizes, before, pr, free, after, b13, b14, errs: page.__errors }));
  await page.close();
}

// ---- S17. 每一层都进得去、出得来,出来时什么都没丢(v1.76)----
// 复盘:Esc / 关闭都能离开,离开后回到最后一手、终局卡回来、顶栏写结果;复盘时没有「悔棋」、Z 不悔;
// 终局 ↔ 复盘棋盘不动(1280×800、1024×600);翻看前面的手时顶栏不写「复盘」;
// 规则在「新局」卡片里、选了开始即生效;练习时换主题题盘换色(B16)、换语言卡片与顶栏换(B17)、
// 没下就看答案不说「✗ 这一手」(B18)、对局时钟停走(B19)。
{
  const page = await newPage();
  const click = clicker(page);
  const rect = (id) => page.evaluate((i) => { const r = document.getElementById(i).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(","); }, id);
  const st = () => page.evaluate(() => ({ status: document.getElementById("status").textContent, pos: document.getElementById("replay-pos").textContent,
    end: !document.getElementById("end-card").hidden, reviewing: document.getElementById("app").classList.contains("reviewing"),
    undo: (() => { const u = document.getElementById("undo"); return u.offsetParent !== null && getComputedStyle(u).visibility !== "hidden"; })() }));
  const toEnd = async () => { for (let i = 0; i < 40; i++) { if (await page.evaluate(() => !document.getElementById("end-card").hidden)) return; await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(450); } };
  // 翻看前面的手
  for (const [r, c] of [[7, 7], [6, 8]]) { await click(r, c); await page.waitForTimeout(900); }
  await page.keyboard.press("ArrowLeft"); await page.waitForTimeout(150);
  const browsing = (await st()).status;
  await page.keyboard.press("End");
  const still = {};
  for (const [w, h] of [[1280, 800], [1024, 600]]) {
    await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(400);
    await toEnd(); await page.waitForTimeout(600);
    const a = await rect("board");
    await page.evaluate(() => document.getElementById("end-card-review").click()); await page.waitForTimeout(1000);
    const b = await rect("board");
    still[w + "x" + h] = { end: a, review: b };
    if (w === 1280) break;
  }
  const inReview = await st();
  // 复盘在后台找到失着会跳到那一手(seekBlunder),慢机器上正好落在按 Z 前后;悔棋会让总手数变少,守总手数
  const n0 = inReview.pos, total = (pos) => +pos.split(" / ")[1];
  await page.keyboard.press("z"); await page.waitForTimeout(250);
  const afterZ = (await st()).pos;
  await page.keyboard.press("Escape"); await page.waitForTimeout(500);
  const afterEsc = await st();
  // 关闭按钮同样
  await page.evaluate(() => document.getElementById("end-card-review").click()); await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById("review-side-close").click()); await page.waitForTimeout(500);
  const afterClose = await st();
  // 1024×600 下终局 ↔ 复盘
  await page.setViewportSize({ width: 1024, height: 600 }); await page.waitForTimeout(500);
  const e2 = await rect("board");
  await page.evaluate(() => document.getElementById("end-card-review").click()); await page.waitForTimeout(1000);
  still["1024x600"] = { end: e2, review: await rect("board") };
  await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  await page.setViewportSize({ width: 1280, height: 800 }); await page.waitForTimeout(400);
  // 规则在卡片里,开始即生效
  await setup(page, { mode: "pvp" });
  await page.evaluate(() => document.getElementById("btn-new").click()); await page.waitForTimeout(100);
  await page.click('#rule-seg button[data-rule="renju"]'); await page.waitForTimeout(80);
  await page.evaluate(() => document.getElementById("new-start").click()); await page.waitForTimeout(250);
  const rule = await page.evaluate(() => ({ now: document.getElementById("app").dataset.rule, inSheet: !!document.querySelector("#new-sheet #rule-seg"),
    inSettings: !!document.querySelector("#settings-modal #rule-seg"), match: document.getElementById("match").textContent }));
  await setup(page, { mode: "ai" });
  await page.evaluate(() => document.getElementById("btn-new").click()); await page.waitForTimeout(100);
  await page.click('#rule-seg button[data-rule="free"]'); await page.evaluate(() => document.getElementById("new-start").click()); await page.waitForTimeout(250);
  // 练习:时钟、主题、语言、看答案
  for (const [r, c] of [[7, 7], [6, 8]]) { await click(r, c); await page.waitForTimeout(900); }
  const secs = () => page.evaluate(() => { const [m, s] = document.getElementById("clock").textContent.split(":").map(Number); return m * 60 + s; });
  const c0 = await secs();
  await page.evaluate(() => document.getElementById("open-practice").click()); await page.waitForTimeout(3500);
  await page.evaluate(() => document.getElementById("practice-close").click()); await page.waitForTimeout(200);
  const c1 = await secs();
  await page.evaluate(() => document.getElementById("open-practice").click()); await page.waitForTimeout(500);
  const px = () => page.evaluate(() => { const cv = document.getElementById("practice-board"), g = window.GobanDraw.pitchFor(cv.width);  // 天元旁的一颗星
    return [...cv.getContext("2d").getImageData(Math.round(g.pad + 3 * g.step), Math.round(g.pad + 3 * g.step), 1, 1).data].slice(0, 3).join(","); });
  const p0 = await px();
  await page.evaluate(() => { document.getElementById("settings-btn").click(); document.querySelector('#settings-modal [data-theme="notebook"]').click(); }); await page.waitForTimeout(300);
  const p1 = await px();
  await page.evaluate(() => document.querySelector('#lang-seg [data-lang="en"]').click()); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById("settings-close").click()); await page.waitForTimeout(200);
  const en = await page.evaluate(() => ({ status: document.getElementById("status").textContent, task: document.getElementById("practice-task").textContent }));
  await page.evaluate(() => document.getElementById("practice-reveal").click()); await page.waitForTimeout(300);
  const revealEn = await page.evaluate(() => document.getElementById("practice-feedback").textContent);
  await page.evaluate(() => document.querySelector('#lang-seg [data-lang="zh"]').click()); await page.waitForTimeout(300);
  const revealZh = await page.evaluate(() => document.getElementById("practice-feedback").textContent);
  const cjk = /[一-鿿]/;
  const ok =
    !/复盘|Review/.test(browsing) &&
    Object.values(still).every((v) => v.end === v.review) &&
    inReview.reviewing && !inReview.undo && total(afterZ) === total(n0) &&
    !afterEsc.reviewing && afterEsc.end && /胜|负|平/.test(afterEsc.status) && !/复盘/.test(afterEsc.status) && afterEsc.pos.split(" / ")[0] === afterEsc.pos.split(" / ")[1] &&
    !afterClose.reviewing && afterClose.end && afterClose.pos.split(" / ")[0] === afterClose.pos.split(" / ")[1] &&
    rule.now === "renju" && rule.inSheet && !rule.inSettings &&
    Math.abs(c1 - c0) <= 1 &&
    p0 !== p1 &&
    !cjk.test(en.status) && !cjk.test(en.task) &&
    !/✗|That move|That point/.test(revealEn) && !/✗|这一手|这一点/.test(revealZh) && /答案/.test(revealZh);
  report("S17 复盘进得去出得来(Esc / 关闭 → 最后一手 + 终局卡)、终局 ↔ 复盘棋盘不动、复盘无悔棋、翻看不写复盘、规则在新局卡片、B16–B19", ok,
    JSON.stringify({ browsing, still, inReview, afterZ, afterEsc, afterClose, rule, clock: [c0, c1], px: [p0, p1], en, revealEn, revealZh, errs: page.__errors }));
  await page.close();
}

// ---- S18. v2.0 一眼看懂 ----
// 对阵条:两个座位,轮到谁谁亮;空棋盘谁都不亮、顶栏不写「落子」;电脑思考时它的座位里三个点;终局赢的一方亮且写「胜」。
// 一句话只在一处说:一局普通对局走一遍 toast 0 条;toast 种类 ≤ 20;swap2 的说明只在提示条里。
// 「重下」只有一个名字;练习看得见的控件 ≤ 6;「对局」弹层只剩导入 / 粘贴 / 关闭 + 每局一行;快捷键 6 行;
// B22 B23 B24 B25 B26。
{
  const page = await newPage();
  const click = clicker(page);
  const toasts = [];
  await page.exposeFunction("__toast18", (x) => toasts.push(x));
  await page.evaluate(() => { const el = document.getElementById("toast");
    new MutationObserver(() => { if (el.classList.contains("show") && el.textContent) window.__toast18(el.textContent); })
      .observe(el, { attributes: true, childList: true, characterData: true, subtree: true }); });
  const seats = () => page.evaluate(() => {
    const q = (c) => { const e = document.getElementById("seat-" + c); return { on: e.classList.contains("on"), lose: e.classList.contains("lose"),
      name: document.getElementById("seat-" + c + "-name").textContent, tag: document.getElementById("seat-" + c + "-tag").hidden ? "" : document.getElementById("seat-" + c + "-tag").textContent,
      dots: !!e.querySelector(".seat-dots") }; };
    // 看得见的字:跳过只给读屏的 sr-only
    const chromeText = [...document.querySelectorAll("header.chrome *")].filter((e) => !e.closest(".sr-only") && e.children.length === 0 &&
      e.offsetParent !== null && e.getBoundingClientRect().width > 2).map((e) => e.textContent).join(" ");
    return { b: q("b"), w: q("w"), chromeText, statusShown: document.getElementById("status").getBoundingClientRect().width > 2, thinkDot: !!document.getElementById("think-dot") };
  });
  const empty = await seats();
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.querySelector('#diff-seg [data-diff="hard"]').click(); document.getElementById("new-start").click(); });
  await page.waitForTimeout(300);
  await click(7, 7); await page.waitForTimeout(120);
  const thinking = await seats();
  await page.waitForTimeout(3500);
  const yourTurn = await seats();
  // 翻看前面的手时点棋盘 → 回到最新一手(B24),不弹 toast
  await page.keyboard.press("ArrowLeft"); await page.waitForTimeout(100);
  await click(3, 3); await page.waitForTimeout(250);
  const b24 = await page.evaluate(() => document.getElementById("replay-pos").textContent);
  await page.evaluate(() => document.getElementById("btn-hint").click()); await page.waitForTimeout(2500);
  // 普通难度下到终局
  await setup(page, { diff: "normal" });
  for (let i = 0; i < 40; i++) { if (await page.evaluate(() => !document.getElementById("end-card").hidden)) break; await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(450); }
  await page.waitForTimeout(500);
  const end = await seats();
  const labels = {};
  await sought(page);
  labels.end = await page.evaluate(() => document.getElementById("end-card-retry").textContent.trim());
  await page.evaluate(() => document.getElementById("end-card-review").click()); await page.waitForTimeout(900);
  labels.review = await page.evaluate(() => document.getElementById("review-side-retry").textContent.trim());
  const practiceBtn = await page.evaluate(() => !!document.getElementById("review-side-practice"));
  await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById("end-card-retry").click()); await page.waitForTimeout(900);
  const retryBg = {}; // 重下提示跟着主题走。v6 起没有底色,量字色
  retryBg.wood = await page.evaluate(() => getComputedStyle(document.getElementById("retry-bar")).color);
  await page.evaluate(() => { document.getElementById("settings-btn").click(); document.querySelector('#settings-modal [data-theme="notebook"]').click(); document.getElementById("settings-close").click(); });
  await page.waitForTimeout(200);
  retryBg.notebook = await page.evaluate(() => getComputedStyle(document.getElementById("retry-bar")).color);
  await page.evaluate(() => { document.getElementById("settings-btn").click(); document.querySelector('#settings-modal [data-theme="wood"]').click(); document.getElementById("settings-close").click(); });
  await page.evaluate(() => document.getElementById("retry-back").click()); await page.waitForTimeout(700);
  await page.keyboard.press("Escape"); await page.waitForTimeout(200);
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.getElementById("new-start").click(); }); await page.waitForTimeout(400);
  const sessionToasts = toasts.slice();
  // swap2(人机):说明只在提示条里一处,不弹 toast,不和提示条重叠(B22)
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.querySelector('#rule-seg [data-rule="swap2"]').click(); document.getElementById("new-start").click(); });
  await page.waitForTimeout(400);
  const swap2 = await page.evaluate(() => {
    const vis = (e) => e.offsetParent !== null && e.getBoundingClientRect().width > 2 && getComputedStyle(e).visibility !== "hidden";
    const said = [...document.querySelectorAll("#app *")].filter((e) => vis(e) && e.children.length === 0 && /请落第|执子待定|挑边/.test(e.textContent)).length;
    return { said, toast: document.getElementById("toast").classList.contains("show"), bar: !document.getElementById("swap2-bar").hidden,
      aiWhite: /执白/.test(document.getElementById("swap2-msg").textContent) };
  });
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.querySelector('#rule-seg [data-rule="free"]').click(); document.getElementById("new-start").click(); });
  await page.waitForTimeout(300);
  // 练习:看得见的控件
  await page.evaluate(() => document.getElementById("open-practice").click()); await page.waitForTimeout(600);
  const practice = await page.evaluate(() => {
    const vis = (e) => !!e && e.offsetParent !== null && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== "hidden";
    return { controls: [...document.querySelectorAll("button, [role=button], input, select")].filter(vis).map((e) => e.id || e.className),
      label: document.getElementById("chrome-label").textContent, source: document.getElementById("practice-source").textContent };
  });
  await page.evaluate(() => document.getElementById("practice-close").click()); await page.waitForTimeout(300);
  // 「对局」弹层与设置
  await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(250);
  const games = await page.evaluate(() => {
    const m = document.getElementById("slots-modal");
    const vis = (e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0;
    return { buttons: [...m.querySelectorAll("button")].filter((e) => vis(e) && !e.closest(".game-row")).map((e) => e.id),
      gone: ["sgf-copy", "sgf-download", "stats-clear", "backup-export"].filter((id) => document.getElementById(id) && document.getElementById(id).closest("#slots-modal")),
      title: m.querySelector("h3").textContent, summary: document.getElementById("stats-body").textContent };
  });
  await page.evaluate(() => document.getElementById("slots-close").click());
  const misc = await page.evaluate(() => ({
    backupInSettings: !!document.querySelector("#settings-modal #backup-export") && !!document.querySelector("#settings-modal #backup-import"),
    helpRows: document.querySelectorAll("#help-modal tr").length,
  }));
  // toast 种类(静态):toast(t("…")) 里出现的键,禁手原因一族算一种
  const src = ["app.js", "sgfio.js", "engine.js", "practice.js"].map((f) => fs.readFileSync(path.join(webRoot, "js", f), "utf8")).join("\n");
  const kinds = new Set();
  for (const m of src.matchAll(/toast\((?:t|tr)\(([^;]*?)\)\s*\)?;/g)) for (const k of m[1].matchAll(/"([a-z][\w]*\.[\w.]*)"/g)) kinds.add(k[1].replace(/^renju\.blocked\..*/, "renju.blocked"));
  for (const m of src.matchAll(/toast\([a-z.]*error \|\| t\("([\w.]+)"\)/g)) kinds.add(m[1]);
  const ok =
    !empty.b.on && !empty.w.on && !/落子/.test(empty.chromeText) && !empty.statusShown && !empty.thinkDot &&
    thinking.w.on && thinking.w.dots && !thinking.b.on && thinking.b.name === "你" && thinking.w.name === "电脑" &&
    yourTurn.b.on && !yourTurn.w.on &&
    /^(\d+) \/ \1$/.test(b24) &&
    end.w.on && end.w.tag === "" && end.b.lose &&
    sessionToasts.every((x) => x === "已放下上一局撤销") && sessionToasts.length <= 1 && kinds.size <= 20 &&
    swap2.said === 1 && !swap2.toast && swap2.bar && swap2.aiWhite &&
    /^从第 \d+ 手重下$/.test(labels.end) && /^从第 \d+ 手重下$/.test(labels.review) && !practiceBtn &&
    practice.controls.length <= 6 && practice.label === "练习" && /^(来自你的对局.*)?$/.test(practice.source) && // v11.0:刚输的这一局若出得了题,排在「今日」第一题(S25 有确定的一局)
    
    games.title === "对局" && games.gone.length === 0 && JSON.stringify(games.buttons) === JSON.stringify(["sgf-import", "sgf-paste", "slots-close"]) &&
    misc.backupInSettings && misc.helpRows === 11 &&
    retryBg.wood !== retryBg.notebook;
  report("S18 v2.0 一眼看懂:座位 · 一局 0 条 toast(中途换局只有「撤销」) · toast ≤ 20 种 · swap2 一处 · 重下一个名字 · 练习 ≤ 6 控件 · 对局列表 · 快捷键 11 行 · B22–B26", ok,
    JSON.stringify({ empty, thinking, yourTurn, b24, end, labels, practiceBtn, retryBg, sessionToasts, kinds: [...kinds], swap2, practice, games, misc, errs: page.__errors }));
  await page.close();
}

// ---- S19. v2.1 界面精修 ----
// 字:看得见的字不小于 12px、没有 700 粗体;一屏上的「字号 × 字重」组合 ≤ 6;≥600 的字占比 ≤ 50%。
// 卡片:三种卡片(练习 · 终局 · 复盘)圆角 / 内边距 / 阴影 / 边框一模一样。
// 阴影:样式表里的 box-shadow 只有三档 token、描边环与棋盘自己的那一个。Retina 下边框是 0.5px。
// 细节:练习卡片没有空行;小标题不再拉字距、不大写;中点「·」两边都有空格。
{
  const census = (page) => page.evaluate(() => {
    const out = [];
    const walk = document.createTreeWalker(document.getElementById("app"), NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const txt = n.textContent.replace(/\s+/g, "");
      if (!txt || /^[×⋯✕]$/.test(txt)) continue; // 单个符号是图标,不算字
      const e = n.parentElement;
      if (!e || e.closest(".sr-only, canvas, svg")) continue;
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      if (r.width < 2 || r.height < 2 || cs.visibility === "hidden" || e.offsetParent === null || +cs.opacity === 0) continue;
      out.push({ t: txt.slice(0, 12), size: parseFloat(cs.fontSize), weight: +cs.fontWeight, n: txt.length, title: parseFloat(cs.fontSize) >= 17 || (!!e.closest(".practice-task") && parseFloat(cs.fontSize) >= 14) }); // 练习的题目每天不同,长短不该左右这条
    }
    return out;
  });
  const sum = (rows) => {
    const combos = new Set(rows.map((r) => r.size + "/" + r.weight));
    // 题目(17px)不算「粗字」,但一屏只许有一处
    const body = rows.filter((r) => !r.title);
    const all = body.reduce((a, r) => a + r.n, 0), heavy = body.filter((r) => r.weight >= 600).reduce((a, r) => a + r.n, 0);
    return { titles: rows.length - body.length, combos: [...combos], heavy: all ? Math.round((100 * heavy) / all) : 0,
      small: rows.filter((r) => r.size < 12).map((r) => r.t + "@" + r.size), bold: rows.filter((r) => r.weight >= 700).map((r) => r.t) };
  };
  const card = (page, id) => page.evaluate((id) => { const e = document.getElementById(id); if (!e || e.offsetParent === null) return null;
    const cs = getComputedStyle(e); return [cs.borderTopLeftRadius, cs.paddingTop + " " + cs.paddingLeft, cs.boxShadow, cs.borderTopWidth, cs.backgroundColor].join(" | "); }, id);
  const page = await newPage();
  const click = clicker(page);
  const screens = {}, cards = {};
  screens.empty = sum(await census(page));
  await page.evaluate(() => document.getElementById("open-practice").click()); await page.waitForTimeout(600);
  screens.practice = sum(await census(page));
  cards["practice-card"] = await card(page, "practice-modal");
  // 题目与按钮之间:没有空行占位,间距与卡片里别处一样(≤ 12px)
  const practiceGap = await page.evaluate(() => {
    const task = document.getElementById("practice-task").getBoundingClientRect();
    const btn = [...document.querySelectorAll("#practice-modal .practice-actions button")].find((b) => b.offsetParent !== null);
    return btn ? Math.round(btn.getBoundingClientRect().top - task.bottom) : -1;
  });
  await page.evaluate(() => document.getElementById("practice-close").click()); await page.waitForTimeout(300);
  await setup(page, { diff: "normal" });
  for (let i = 0; i < 40; i++) { if (await page.evaluate(() => !document.getElementById("end-card").hidden)) break; await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(450); }
  await page.waitForTimeout(500);
  screens.end = sum(await census(page));
  cards["end-card"] = await card(page, "end-card");
  await page.evaluate(() => document.getElementById("end-card-review").click()); await page.waitForTimeout(900);
  screens.review = sum(await census(page));
  cards["review-side"] = await card(page, "review-side");
  const sideH = await page.evaluate(() => { const cs = getComputedStyle(document.querySelector(".side-h")); return { ls: cs.letterSpacing, tt: cs.textTransform }; });
  await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById("end-card-retry").click()); await page.waitForTimeout(900);
  const dots = await page.evaluate(() => {
    const bad = [];
    for (const lang of ["zh", "en"]) for (const [k, v] of Object.entries(window.GobanI18n.DICT[lang])) if (typeof v === "string" && /[^ ]·|·[^ ]/.test(v)) bad.push(lang + ":" + k);
    return bad;
  });
  await page.close();
  // Retina:卡片描边是一个物理像素
  const rctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const rp = await rctx.newPage();
  await rp.goto(ORIGIN + "/index.html", { waitUntil: "networkidle" }); await rp.evaluate(() => localStorage.clear()); await rp.reload({ waitUntil: "networkidle" });
  await rp.waitForTimeout(250);
  // Chromium 把小于 1px 的边框算成 1px(WebKit 照画 0.5px),所以量 token 与它的用法,不量计算后的宽度
  const hair = await rp.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--hair").trim());
  await rctx.close();
  const css = fs.readFileSync(path.join(webRoot, "styles.css"), "utf8");
  const shadows = [...css.matchAll(/box-shadow:\s*([^;]+);/g)].map((m) => m[1].trim())
    .filter((v) => !/^(none|var\(--shadow-[a-z012]+\)|var\(--surface-edge\)|(inset )?0 0 0 [\d.]+px .*)$/.test(v));
  // 边框一律走 --hair,不再有写死的 1px 实线;卡片那一块也是
  const solid1 = [...css.matchAll(/border(?:-(?:top|bottom|left|right))?:\s*1px solid[^;]*;/g)].map((m) => m[0]);
  // v15.0:宽窗口里没有卡片了 —— 结果、复盘、练习都直接写在右边那一栏的桌面上,一个样
  const cardHair = Object.values(cards).every((v) => /\| none \| 0px \| rgba\(0, 0, 0, 0\)$/.test(v));
  const cardStyles = new Set(Object.values(cards));
  const ok =
    Object.values(screens).every((x) => x.small.length === 0 && x.bold.length === 0 && x.combos.length <= 6 && x.heavy <= 50 && x.titles <= 1) &&
    Object.values(cards).every(Boolean) && cardStyles.size === 1 &&
    shadows.length === 0 && /^0?\.5px$/.test(hair) && solid1.length === 0 && cardHair &&
    practiceGap >= 0 && practiceGap <= 12 && sideH.ls === "normal" && sideH.tt === "none" && dots.length === 0;
  report("S19 v2.1 界面精修:字 ≥12px · 无 700 · 一屏 ≤6 种字号字重 · 粗字 ≤50% · 结果、复盘、练习一个样(直接写在桌上) · 阴影三档 · Retina 0.5px 描边 · 练习卡片无空行 · 小标题不拉字距 · 中点两边留空", ok,
    JSON.stringify({ screens, cards, shadows, hair, solid1, cardHair, practiceGap, sideH, dots }));
}

// ---- S20. v3.0 一来一往 ----
// 节奏:入门 / 普通电脑最短 600ms 才落子。落子:一次落子整盘只重画一次(此前动画每帧整盘重画)。
// 赢的那一刻:连成五后终局卡先不出现、约 1 秒内进来;五颗子上各一粒朱点,没有红线。下完一键再来一局。
// 下棋时没有计时器、时间线收起;坞离窗口边 ≥ 20px;新局面板不压初见卡片;输家座位对比度 ≥ 4.5;
// 极限的说明里不再有已退役的「5–8 秒」。
{
  const out = {};
  // 1) 节奏
  out.reply = {};
  for (const diff of ["easy", "normal"]) {
    const page = await newPage();
    await page.evaluate((d) => { document.getElementById("btn-new").click(); document.querySelector(`#diff-seg [data-diff="${d}"]`).click(); document.getElementById("new-start").click(); }, diff);
    await page.waitForTimeout(200);
    out.reply[diff] = await page.evaluate(async () => {
      const cv = document.getElementById("board"); const rect = cv.getBoundingClientRect(); const g = window.GobanDraw.pitchFor(cv.width); const s = rect.width / cv.width;
      const ts = [];
      for (const [r, c] of [[7, 7], [4, 10], [10, 4]]) {
        const n0 = parseInt(document.getElementById("replay-pos").textContent) || 0;
        const t0 = performance.now();
        cv.dispatchEvent(new MouseEvent("click", { clientX: rect.left + (g.pad + c * g.step) * s, clientY: rect.top + (g.pad + r * g.step) * s, bubbles: true }));
        while ((parseInt(document.getElementById("replay-pos").textContent) || 0) < n0 + 2 && performance.now() - t0 < 6000) await new Promise((ok) => setTimeout(ok, 5));
        ts.push(Math.round(performance.now() - t0));
        await new Promise((ok) => setTimeout(ok, 150));
      }
      return ts;
    });
    await page.close();
  }
  // 2)–5) 双人局:落子重画、赢的那一刻、红线、再来一局
  {
    const page = await newPage();
    const click = clicker(page);
    await toPvp(page);
    await click(7, 3);
    // v8.0:精图到了会重画一次,那不是落子引起的;等它到齐再数
    await page.waitForFunction(() => window.GobanBake.pending() === 0, null, { timeout: 60000 }); await page.waitForTimeout(400);
    out.repaints = await page.evaluate(async () => {
      // v6:底板有缓存,数渐变已经数不出整盘重画;改数静态层的重画次数
      const n0 = window.GobanDraw.basePaints();
      const cv = document.getElementById("board"); const rect = cv.getBoundingClientRect(); const g = window.GobanDraw.pitchFor(cv.width); const s = rect.width / cv.width;
      cv.dispatchEvent(new MouseEvent("click", { clientX: rect.left + (g.pad + 9 * g.step) * s, clientY: rect.top + (g.pad + 4 * g.step) * s, bubbles: true }));
      await new Promise((ok) => setTimeout(ok, 400));
      return window.GobanDraw.basePaints() - n0;
    });
    for (const [r, c] of [[7, 4], [9, 5], [7, 5], [9, 6], [7, 6], [9, 7]]) { await click(r, c); await page.waitForTimeout(120); }
    out.beat = await page.evaluate(async () => {
      const cv = document.getElementById("board"); const rect = cv.getBoundingClientRect(); const g = window.GobanDraw.pitchFor(cv.width); const s = rect.width / cv.width;
      const t0 = performance.now();
      cv.dispatchEvent(new MouseEvent("click", { clientX: rect.left + (g.pad + 7 * g.step) * s, clientY: rect.top + (g.pad + 7 * g.step) * s, bubbles: true }));
      await new Promise((ok) => setTimeout(ok, 300));
      const at300 = !document.getElementById("end-card").hidden;
      while (document.getElementById("end-card").hidden && performance.now() - t0 < 3000) await new Promise((ok) => setTimeout(ok, 10));
      return { at300, shownAt: Math.round(performance.now() - t0) };
    });
    await page.waitForTimeout(600);
    // v12.0:五颗子上各一粒朱点;两颗子之间没有红线;别的子上没有朱点
    out.dots = await page.evaluate(() => { const cv = document.getElementById("board"), g = window.GobanDraw.pitchFor(cv.width), c = cv.getContext("2d");
      const red = (r, k) => { const p = window.GobanDraw.spot(r, k, g.pad, g.step), d = c.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data; return d[0] > 180 && d[1] < 130 && d[3] > 200; };
      return { on: [3, 4, 5, 6, 7].map((k) => red(7, k)), off: [[4, 9], [9, 5], [9, 6], [9, 7]].map(([r, k]) => red(r, k)) }; });
    out.center = await page.evaluate(() => { const cv = document.getElementById("board"); const g = window.GobanDraw.pitchFor(cv.width);
      return [...cv.getContext("2d").getImageData(Math.round(g.pad + 5.5 * g.step), Math.round(g.pad + 7.12 * g.step), 1, 1).data].slice(0, 3); });
    const main = await page.evaluate(() => { const b = [...document.querySelectorAll("#end-card .tool-btn.primary")].find((e) => !e.hidden); return b ? b.id : null; });
    if (main) await page.evaluate((id) => document.getElementById(id).click(), main);
    await page.waitForTimeout(300);
    out.rematch = await page.evaluate(() => ({ pos: document.getElementById("replay-pos").textContent, card: document.getElementById("end-card").hidden, rule: document.getElementById("app").dataset.rule }));
    out.rematch.main = main;
    // 6) 下棋时:计时器、时间线
    await click(7, 7); await page.waitForTimeout(150); await click(6, 6); await page.waitForTimeout(150);
    await page.mouse.move(640, 300);
    out.chrome = await page.evaluate(() => { const c = document.getElementById("clock"); const tl = document.getElementById("timeline-row");
      return { clock: !!c && c.offsetParent !== null && c.getBoundingClientRect().width > 0, tlOpacity: getComputedStyle(tl).opacity }; });
    await page.keyboard.press("ArrowLeft"); await page.waitForTimeout(300);
    out.chrome.tlBrowse = await page.evaluate(() => getComputedStyle(document.getElementById("timeline-row")).opacity);
    await page.close();
  }
  // 7) 坞的边距、8) 新局面板与初见卡片
  {
    const page = await newPage();
    out.edge = {};
    for (const [w, h] of [[1280, 800], [1440, 900], [1728, 1080]]) {
      await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(250);
      out.edge[w + "x" + h] = await page.evaluate(() => Math.round(document.getElementById("welcome-bar").getBoundingClientRect().left));
    }
    await page.setViewportSize({ width: 1280, height: 800 }); await page.waitForTimeout(250);
    await page.evaluate(() => document.getElementById("btn-new").click()); await page.waitForTimeout(250);
    out.sheet = await page.evaluate(() => { const a = document.getElementById("new-sheet").getBoundingClientRect(); const wb = document.getElementById("welcome-bar");
      const b = wb.getBoundingClientRect(); const seen = !wb.hidden && getComputedStyle(wb).visibility !== "hidden" && b.width > 0;
      return { welcomeSeen: seen, overlap: seen && !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom) }; });
    await page.close();
  }
  // 9) 输家座位(人机,人输)
  {
    const page = await newPage();
    await setup(page, { diff: "normal" });
    const click = clicker(page);
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => !document.getElementById("end-card").hidden)) break; await click(1 + (i % 13), 1 + ((i * 5) % 13)); await page.waitForTimeout(450); }
    await page.waitForTimeout(1200);
    out.lose = await page.evaluate(() => {
      const e = document.querySelector(".seat.lose .seat-name"); if (!e) return null;
      const rgb = (s) => s.match(/[\d.]+/g).map(Number);
      let op = 1; for (let n = e; n; n = n.parentElement) op *= parseFloat(getComputedStyle(n).opacity || "1");
      const fg = rgb(getComputedStyle(e).color), bg = rgb(getComputedStyle(document.body).backgroundColor);
      const mix = fg.slice(0, 3).map((v, i) => v * op * (fg[3] == null ? 1 : fg[3]) + bg[i] * (1 - op * (fg[3] == null ? 1 : fg[3])));
      const L = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const a = L(mix), b = L(bg); return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
    });
    out.extremeText = await page.evaluate(() => document.querySelector('#diff-seg [data-diff="extreme"]').title);
    await page.close();
  }
  const center = out.center;
  const redLine = center[0] > 140 && center[1] < 110;
  const ok =
    out.reply.easy.every((t) => t >= 600) && out.reply.normal.every((t) => t >= 600) &&
    out.repaints === 1 &&
    !out.beat.at300 && out.beat.shownAt >= 700 && out.beat.shownAt <= 1300 &&
    !redLine && out.dots.on.every(Boolean) && !out.dots.off.some(Boolean) &&
    out.rematch.main === "end-card-rematch" && out.rematch.pos === "0 / 0" && out.rematch.card &&
    !out.chrome.clock && out.chrome.tlOpacity === "0" && out.chrome.tlBrowse === "1" &&
    Object.values(out.edge).every((v) => v >= 20) &&
    !out.sheet.overlap &&
    out.lose != null && out.lose >= 4.5 &&
    !/5–8/.test(out.extremeText);
  report("S20 v3.0 一来一往:电脑 ≥ 600ms · 落子整盘只重画一次 · 赢后停一拍再出终局卡 · 五子各一粒朱点、无红线 · 一键再来一局 · 下棋时无计时器、时间线收起 · 坞边距 ≥ 20 · 新局面板不压初见卡片 · 输家座位 ≥ 4.5 · 极限说明照实", ok,
    JSON.stringify(Object.assign(out, { redLine })));
}

// ---- S21. v3.2.1 对局库的两处状态错 ----
// B5:从库里打开一局没下完的、下完再悔棋 —— 退回「进行中」,原条目(连同重下分支)还在;v3.2.0 整条删掉。
// B4:接着导入一份棋谱续下到终局 —— 写成新的一条,不覆盖库里先前打开的那一局。
{
  const page = await newPage();
  const click = clicker(page);
  const seed = [[7, 7], [0, 0], [7, 8], [0, 1], [7, 9], [0, 2]].map(([r, c]) => ({ r, c }));
  await page.evaluate((h) => {
    localStorage.clear();
    localStorage.setItem("goban.v12.games", JSON.stringify([{ id: "g-play", history: h, ruleSet: "free", mode: "pvp",
      difficulty: null, humanColor: null, result: "play", startedAt: 1, endedAt: 2, durationMs: 0,
      lines: [{ ply: 3, moves: [{ r: 5, c: 5 }], at: 3 }] }]));
  }, seed);
  await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(300);
  const lib = () => page.evaluate(() => JSON.parse(localStorage.getItem("goban.v12.games") || "[]")
    .map((g) => ({ id: g.id, result: g.result, n: g.history.length, lines: (g.lines || []).length })));
  await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(250);
  await page.evaluate(() => document.querySelector("#games-list .game-open").click()); await page.waitForTimeout(400);
  for (const [r, c] of [[7, 10], [0, 3], [7, 11]]) { await click(r, c); await page.waitForTimeout(300); }
  const won = await lib();
  await page.waitForTimeout(1200); // 终局卡演完
  await page.evaluate(() => document.getElementById("board").blur());
  await page.keyboard.press("z"); await page.waitForTimeout(400);
  const undone = await lib();
  // B4:库里那一局此刻又是打开着的「进行中」;导入一份只差一手成五的双人棋谱,续下到终局
  const P = (r, c) => String.fromCharCode(97 + c) + String.fromCharCode(97 + r);
  const mv = [[3, 3], [10, 0], [3, 4], [10, 1], [3, 5], [10, 2], [3, 6], [10, 3]];
  const sgf = "(;GM[4]FF[4]SZ[15]" + mv.map(([r, c], i) => ";" + (i % 2 ? "W" : "B") + "[" + P(r, c) + "]").join("") + ")";
  await page.evaluate(async (x) => { await navigator.clipboard.writeText(x); }, sgf);
  await page.evaluate(() => document.getElementById("sgf-paste").click());
  await page.waitForTimeout(500); await dismissConfirm(page); await page.waitForTimeout(300);
  await page.evaluate(() => { const b = document.getElementById("sgf-continue"); if (b) b.click(); });
  await page.waitForTimeout(200);
  await click(3, 7); await page.waitForTimeout(500);
  const imported = await lib();
  const orig = imported.find((g) => g.id === "g-play");
  const ok = won.length === 1 && won[0].result === "b" &&
    undone.length === 1 && undone[0].id === "g-play" && undone[0].result === "play" && undone[0].lines === 1 &&
    imported.length === 2 && !!orig && orig.result === "play" && orig.lines === 1 &&
    imported.some((g) => g.id !== "g-play" && g.result === "b" && g.n === 9) && page.__errors.length === 0;
  report("S21 v3.2.1 对局库:接着下完再悔棋退回进行中(分支还在);导入棋谱续下不覆盖先前打开的那一局", ok,
    JSON.stringify({ won, undone, imported, errs: page.__errors }));
  await page.close();
}

// ---- S22. v6.0 一张桌子 ----
// 新局面板四档选项都不折行(B30:三手交换只有 42px,要 52);开着设置时棋盘不被蒙住、
// 露出一半以上;整盘画第二遍比第一遍快(底板与棋子有缓存);落子时子从上方落下、最后落定在原位。
{
  const page = await newPage();
  const out = {};
  out.wrap = {};
  for (const lang of ["zh", "en"]) {
    await page.evaluate((l) => document.querySelector(`#lang-seg [data-lang="${l}"]`).click(), lang);
    await page.evaluate(() => document.getElementById("btn-new").click()); await page.waitForTimeout(250);
    out.wrap[lang] = await page.evaluate(() => [...document.querySelectorAll("#new-sheet .pill button")].filter((b) => {
      const g = document.createRange(); g.selectNodeContents(b); const t = g.getBoundingClientRect(), r = b.getBoundingClientRect();
      return t.height > 24 || t.width > r.width - 4;
    }).map((b) => b.textContent));
    await page.keyboard.press("Escape"); await page.waitForTimeout(150);
  }
  await page.evaluate(() => document.querySelector('#lang-seg [data-lang="zh"]').click());
  await toPvp(page);
  const click = clicker(page);
  await click(7, 7); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById("settings-btn").click()); await page.waitForTimeout(300);
  out.settings = await page.evaluate(() => {
    const m = document.querySelector("#settings-modal .modal").getBoundingClientRect(), b = document.getElementById("board").getBoundingClientRect();
    const cs = getComputedStyle(document.getElementById("settings-modal"));
    return { seen: Math.round((100 * (Math.min(m.left, b.right) - b.left)) / b.width), veil: cs.backgroundColor, blur: cs.backdropFilter || "none" };
  });
  await page.evaluate(() => document.getElementById("settings-close").click());
  // 同一盘画第二遍要比第一遍快:底板与棋子都有缓存
  out.fast = await page.evaluate(() => {
    const D = window.GobanDraw, cv = document.createElement("canvas"); cv.width = cv.height = 1200;
    const g = cv.getContext("2d"), q = D.pitchFor(1200), b = window.GobanCore.emptyBoard();
    for (let i = 0; i < 60; i++) b[(i * 7) % 15][(i * 4 + ((i / 15) | 0)) % 15] = i % 2 ? "w" : "b";
    const run = (coords) => { const t = performance.now(); D.paintPosition(g, { board: b, themeId: "wood", w: 1200, pad: q.pad, step: q.step, dpr: 2, coords }); g.getImageData(0, 0, 1, 1); return performance.now() - t; };
    const first = run(false); const again = [1, 2, 3, 4, 5].map(() => run(false)).sort((x, y) => x - y)[2];
    return { first: Math.round(first), again: Math.round(again * 10) / 10 };
  });
  await page.evaluate(() => { const c = document.getElementById("board").getContext("2d"); window.__draws = []; const o = c.drawImage;
    c.drawImage = function () { const m = c.getTransform(); window.__draws.push([m.a, m.f]); return o.apply(this, arguments); }; });
  await click(6, 6); await page.waitForTimeout(400);
  out.fall = await page.evaluate(() => { const lifted = window.__draws.filter(([a]) => a > 1.001); const last = window.__draws[window.__draws.length - 1];
    return { frames: lifted.length, landed: !!last && last[0] === 1 && last[1] === 0 }; });
  const ok = out.wrap.zh.length === 0 && out.wrap.en.length === 0 && out.settings.seen >= 50 && out.settings.veil === "rgba(0, 0, 0, 0)" && out.settings.blur === "none" &&
    out.fast.again < out.fast.first && out.fall.frames >= 1 && out.fall.landed && page.__errors.length === 0;
  report("S22 v6.0 一张桌子:新局选项中英都不折行(B30) · 开着设置棋盘不蒙、露出 ≥ 50% · 棋子用贴图重画 · 落子从上方落下", ok, JSON.stringify(Object.assign(out, { errs: page.__errors })));
  await page.close();
}

// ---- S23. v7.0 棋逢对手 ----
// 新用户默认「相当」;终局按输赢改执黑那一条、悔棋放回去、用过提示的赢不算;界面上不出现级数、没有「试试下一档」;
// 默认窗口(app.zon)里对局 ↔ 终局棋盘不缩;棋盘缩放途中不重画,停下只画一次(B32)。
{
  const out = {};
  const zon = fs.readFileSync(new URL("../app.zon", import.meta.url), "utf8");
  const W = Number(/\.width = (\d+)/.exec(zon)[1]), H = Number(/\.height = (\d+)/.exec(zon)[1]);
  const page = await newPage();
  await page.setViewportSize({ width: W, height: H }); await page.waitForTimeout(500);
  // 第一局(没点过「新局」)就得是「相当」,不只是卡片上亮着
  await clicker(page)(7, 7); await page.waitForTimeout(1200);
  out.firstSeat = await page.evaluate(() => document.getElementById("seat-w-sub").textContent.trim());
  out.fresh = await page.evaluate(() => { document.getElementById("btn-new").click(); const d = document.querySelector("#diff-seg .active").dataset.diff;
    document.getElementById("btn-new").click(); return d; });
  // 存储在这套测试里被架空,接回一个内存里的
  await page.evaluate(() => { const H = window.GobanHost, m = window.__mem = {}; const g = H.storageGet.bind(H);
    H.storageSet = (k, v) => { m[k] = v; return true; }; H.storageGet = (k) => (k in m ? m[k] : g(k)); });
  const entry = () => page.evaluate(() => JSON.parse(window.__mem["goban.v12.match"] || "{}"));
  // 让电脑乱下,人连五:换掉引擎的出手
  await page.evaluate(() => { const E = window.GobanEngine; let i = 0; const far = [[0, 0], [0, 4], [0, 8], [0, 12], [2, 0], [2, 4], [2, 8]];
    window.__far = () => { i = 0; }; const real = E.moveAsync; window.__real = real;
    E.moveAsync = async (o) => (o && o.side ? real(o) : { r: far[i % 7][0], c: far[i++ % 7][1] }); });
  const click = clicker(page);
  const size = () => page.evaluate(() => { const r = document.getElementById("board").getBoundingClientRect(); return Math.round(r.width); });
  const winOne = async (hint) => {
    await page.evaluate(() => window.__far());
    for (let c = 3; c < 8; c++) {
      if (hint && c === 5) { await page.evaluate(() => document.getElementById("btn-hint").click()); await page.waitForTimeout(2600); }
      await click(7, c);
      await page.waitForFunction((n) => parseInt(document.getElementById("replay-pos").textContent) >= n, c < 7 ? (c - 2) * 2 : 9, { timeout: 8000 });
      await page.waitForTimeout(80);
    }
  };
  await setup(page, { diff: "match", color: "b" });
  await click(7, 3); await page.waitForTimeout(1500); out.play = await size();
  await setup(page, { diff: "match", color: "b" });
  await winOne(false); await page.waitForTimeout(1900);
  out.end = await size();
  out.won = await entry();
  out.card = await page.evaluate(() => ({ next: !!document.querySelector(".endcard-next"), text: document.getElementById("end-card").textContent, seat: document.getElementById("seat-w-sub").textContent }));
  await page.keyboard.press("z"); await page.waitForTimeout(400);
  out.undone = await entry();
  await click(7, 7); await page.waitForTimeout(1500);
  out.rewon = await entry();
  await setup(page, { diff: "match", color: "b" });
  await winOne(true); await page.waitForTimeout(300);
  out.hinted = await entry();
  // v9.0:输就是输 —— 电脑连五,人乱下;输了再悔棋那次输还在,接着再输不多记一次
  const loseOne = async (stop) => {
    await page.evaluate(() => { const E = window.GobanEngine; let i = 0; E.moveAsync = async (o) => (o && o.side ? window.__real(o) : { r: 14, c: 3 + i++ }); });
    for (let i = 0; i < stop; i++) { await click([0, 2, 0, 2, 0][i], i * 3); await page.waitForFunction((n) => parseInt(document.getElementById("replay-pos").textContent) >= n, (i + 1) * 2, { timeout: 8000 }); await page.waitForTimeout(80); }
  };
  await page.evaluate(() => { delete window.__mem["goban.v12.match"]; });
  await setup(page, { diff: "match", color: "b" });
  await loseOne(5); await page.waitForTimeout(300); out.lost = await entry();
  await page.keyboard.press("z"); await page.waitForTimeout(400); out.lostUndo = await entry();
  await page.waitForTimeout(200);
  // 挡不住了(电脑活四)开新局 = 输;才下几手就开新局 = 不算
  await page.evaluate(() => { delete window.__mem["goban.v12.match"]; });
  await setup(page, { diff: "match", color: "b" });
  await loseOne(2); await setup(page, { diff: "match", color: "b" }); out.quitEarly = await entry();
  await loseOne(4); await setup(page, { diff: "match", color: "b" }); out.quitLost = await entry();
  // 接着给 B32 备一局下完的
  await page.evaluate(() => { let i = 0; const far = [[0, 0], [0, 4], [0, 8], [0, 12], [2, 0], [2, 4], [2, 8]]; window.__far = () => { i = 0; }; window.GobanEngine.moveAsync = async (o) => (o && o.side ? window.__real(o) : { r: far[i % 7][0], c: far[i++ % 7][1] }); });
  await winOne(false); await page.waitForTimeout(300);
  // B32:放不下卡片的宽窗口里收起终局卡,棋盘要挪回正中 —— 途中不重画
  await page.setViewportSize({ width: 1060, height: 740 }); await page.waitForTimeout(2200); // 等终局卡进来、棋盘缩定
  out.b32 = await page.evaluate(async () => {
    const b = document.getElementById("board"), px0 = b.width; const seen = new Set(); let paints0 = window.GobanDraw.basePaints();
    document.getElementById("end-card-rematch").click();
    const t0 = performance.now(); let mid = 0, wide = new Set();
    while (performance.now() - t0 < 250) { await new Promise(requestAnimationFrame); seen.add(b.width); wide.add(Math.round(b.getBoundingClientRect().left)); }
    mid = window.GobanDraw.basePaints() - paints0;
    await new Promise((ok) => setTimeout(ok, 500));
    const r = b.getBoundingClientRect();
    return { cssSteps: wide.size, bitmapDuring: seen.size, mid, grew: b.width >= px0, crisp: b.width === Math.round(r.width * Math.min(devicePixelRatio, 2)) };
  });
  const L = (o) => (o.free && o.free.b ? o.free.b.l : null);
  const ok = out.fresh === "match" && out.firstSeat === "相当" && out.play === out.end && L(out.won) === 7 && L(out.undone) === null && L(out.rewon) === null && L(out.hinted) === null &&
    L(out.lost) === 3 && L(out.lostUndo) === 3 && L(out.quitEarly) === null && L(out.quitLost) === 3 &&
    !out.card.next && !/级|Lv|level/i.test(out.card.text) && out.card.seat.trim() === "相当" &&
    out.b32.cssSteps === 1 && out.b32.bitmapDuring === 1 && out.b32.mid <= 1 && out.b32.grew && out.b32.crisp && page.__errors.length === 0;
  report("S23 v7.0 棋逢对手:新用户默认「相当」· 赢了升级、悔棋放回、提示过的赢不算 · 输了悔棋、挡不住弃局照记(v9.0) · 界面无级数 · 默认窗口终局、再来一局棋盘都不动不缩 · 不重画", ok,
    JSON.stringify(Object.assign(out, { errs: page.__errors })));
  await page.close();
}

// ---- S24. v8.0 一副真的棋 ----
// 按下是拿起、松手才落;拖开或 Esc 收回;精图从后台到齐且木纹不动;黑白对盘面都立得住;顶栏的子与盘上同款。
{
  const page = await newPage();
  const out = {};
  await toPvp(page);
  const n = () => page.evaluate(() => parseInt(document.getElementById("replay-pos").textContent.split("/")[1]) || 0);
  const at = (r, c) => page.evaluate(([r, c]) => { const cv = document.getElementById("board"), q = cv.getBoundingClientRect(), g = window.GobanDraw.pitchFor(cv.width), s = q.width / cv.width;
    return [q.left + (g.pad + c * g.step) * s, q.top + (g.pad + r * g.step) * s]; }, [r, c]);
  const snap = () => page.evaluate(() => { const cv = document.getElementById("board"), g = window.GobanDraw.pitchFor(cv.width);
    const d = window.__on(cv.getContext("2d").getImageData(Math.round(g.pad + 6.4 * g.step), Math.round(g.pad + 6.2 * g.step), 1, 1).data); return d[0] + d[1] + d[2]; });
  await page.waitForFunction(() => window.GobanBake.pending() === 0, null, { timeout: 30000 }); await page.waitForTimeout(250);
  await page.mouse.move(5, 300);
  const p = await at(6, 6), q = await at(9, 10);
  const bare = await snap();
  await page.mouse.move(...p); await page.mouse.down(); await page.waitForTimeout(60);
  out.held = [await n(), (await snap()) < bare - 60];             // 拿在手里:还没落,盘上看得见
  await page.mouse.move(...q); await page.waitForTimeout(60);
  await page.mouse.up(); await page.waitForTimeout(80);
  out.away = await n();                                          // 拖开松手:没落
  await page.mouse.move(...p); await page.mouse.down(); await page.keyboard.press("Escape"); await page.mouse.up(); await page.waitForTimeout(80);
  out.esc = await n();
  await page.mouse.down(); await page.mouse.move(...q); await page.mouse.move(...p); await page.mouse.up(); await page.waitForTimeout(80);
  out.back = await n();                                          // 拖回来再松手:落下
  await page.mouse.click(...q); await page.waitForTimeout(300);
  out.click = await n();
  // 黑白对盘面的对比(取子心与旁边的盘面)
  out.contrast = await page.evaluate(() => {
    const D = window.GobanDraw, L = (d) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); };
    const res = {};
    for (const th of ["wood", "notebook"]) {
      const cv = document.createElement("canvas"); cv.width = cv.height = 1000; const g = cv.getContext("2d"), k = D.pitchFor(1000), b = window.GobanCore.emptyBoard();
      b[7][5] = "b"; b[7][9] = "w";
      D.paintPosition(g, { board: b, themeId: th, w: 1000, pad: k.pad, step: k.step, dpr: 2 });
      const mean = (x, y, w) => { const d = window.__on(g.getImageData(Math.round(x - w / 2), Math.round(y - w / 2), w, w).data, th); let s = 0; for (let i = 0; i < d.length; i += 4) s += L([d[i], d[i + 1], d[i + 2]]); return s / (d.length / 4); };
      const c = (a, z) => (Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05), bd = mean(k.pad + 7.5 * k.step, k.pad + 7.5 * k.step, 30);
      if (th === "notebook") {       // v17.5:练习本的子只有线,量笔线最深的那些像素
        const ink = (col) => { const e = Math.round(k.step), d = window.__on(g.getImageData(Math.round(k.pad + col * k.step - e / 2), Math.round(k.pad + 7 * k.step - e / 2), e, e).data, th), v = []; for (let i = 0; i < d.length; i += 4) v.push(L([d[i], d[i + 1], d[i + 2]])); v.sort((a, b) => a - b); const n = Math.round(v.length * 0.05); return v.slice(0, n).reduce((a, b) => a + b, 0) / n; };
        res[th] = [c(ink(5), bd), c(ink(9), bd)].map((v) => Math.round(v * 100) / 100); continue;
      }
      res[th] = [c(mean(k.pad + 5 * k.step, k.pad + 7 * k.step, 24), bd), c(mean(k.pad + 9 * k.step, k.pad + 7 * k.step, 24), bd)].map((v) => Math.round(v * 100) / 100);
    }
    return res;
  });
  // v12.0:画布不画盘面(空处全透明);精图比盘上画的大,不会糊
  out.clear = await page.evaluate(() => { const cv = document.getElementById("board"), g = window.GobanDraw.pitchFor(cv.width), im = window.GobanBake.stone("b", 0);
    return { alpha: cv.getContext("2d").getImageData(Math.round(g.pad + 1.5 * g.step), Math.round(g.pad + 1.5 * g.step), 1, 1).data[3], sharp: (im.width || im.canvas.width) >= g.step }; });
  out.seats = await page.evaluate(() => [...document.querySelectorAll("canvas.seat-stone")].map((cv) => cv.getContext("2d").getImageData(cv.width / 2, cv.height / 2, 1, 1).data[0]));
  const c = out.contrast;
  const ok = out.held[0] === 0 && out.held[1] && out.away === 0 && out.esc === 0 && out.back === 1 && out.click === 2 &&
    c.wood[0] >= 5 && c.notebook[0] >= 5 && c.notebook[1] >= 4.5 && c.wood[1] >= 1.6 && out.clear.alpha === 0 && out.clear.sharp && out.seats.length === 2 && out.seats[0] < 80 && out.seats[1] > 200 && page.__errors.length === 0;
  report("S24 v8.0 一副真的棋:按下拿起、松手落下、拖开或 Esc 收回 · 黑白对盘面都立得住 · 画布透明、棋子不糊 · 顶栏同款棋子", ok,
    JSON.stringify(Object.assign(out, { errs: page.__errors })));
  await page.close();
}

// ---- S25. v15.0 桌面和板 ----
// 桌面铺满窗口、比板暗得多、几乎是一片素色(不抢眼);板薄(露出来的厚度 ≤ 4px)、小圆角、有落影;
// 枫木有真木纹,但只是细纹:相邻处不许跳,从头到尾也差不多亮(没有条纹)。棋盘用满窗口高度,边线上放得下整颗子。
{
  const page = await newPage();
  await toPvp(page);
  const out = {};
  await page.setViewportSize({ width: 1180, height: 860 }); await page.waitForTimeout(500);
  for (const th of ["wood", "notebook"]) {
    await page.evaluate((t) => document.querySelector('#theme-seg [data-theme="' + t + '"]').click(), th);
    await page.waitForTimeout(250);
    const shot = (await page.screenshot({ clip: { x: 0, y: 0, width: 1180, height: 860 } })).toString("base64");
    out[th] = await page.evaluate(async (shot) => {
      const V = (k) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(k));
      const sf = document.getElementById("surface").getBoundingClientRect(), el = document.getElementById("slab"), sl = el.getBoundingClientRect(), cs = getComputedStyle(el);
      const img = new Image(); img.src = "data:image/png;base64," + shot; await img.decode();
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0);
      const Y = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      const spread = (v) => ({ jump: Math.round(10 * Math.max(...v.slice(1).map((q, i) => Math.abs(q - v[i])))) / 10, range: Math.round(Math.max(...v) - Math.min(...v)), mean: Math.round(v.reduce((a, b) => a + b, 0) / v.length) });
      const pitch = V("--pitch"), gx = V("--grid-x"), gy = V("--grid-y");
      // 桌:左边空着的地方竖着一列;板:第一、二路线之间横着一条(横过木纹),每处取 8 行的平均,避开刻线
      const t = g.getImageData(20, 220, 1, 600).data, table = []; for (let y = 0; y < 600; y++) table.push(Y(t, y * 4));
      const y0 = Math.round(sl.top + gy + pitch / 2), b = g.getImageData(0, y0, img.width, 8).data, board = [];
      for (let x = Math.ceil(sl.left) + 20; x < sl.right - 20; x++) { const q = (((x - sl.left - gx) % pitch) + pitch) % pitch; if (q < 3 || q > pitch - 3) continue; let s = 0; for (let y = 0; y < 8; y++) s += Y(b, (y * img.width + x) * 4) / 8; board.push(s); }
      const drops = [...cs.boxShadow.matchAll(/rgb\([^)]*\) 0px (\d+)px 0px 0px/g)].map((m) => +m[1]);   // 板的侧面:几层不带模糊的影
      return { cover: Math.round((100 * sf.width * sf.height) / (innerWidth * innerHeight)), radius: parseFloat(cs.borderRadius), thick: Math.max(0, ...drops), cast: /rgba\([^)]*\) \d+px \d+px [1-9]\d*px/.test(cs.boxShadow),
        photo: /maple\.jpg/.test(cs.backgroundImage), table: spread(table), board: spread(board) };
    }, shot);
  }
  const size = await page.evaluate(() => { const c = document.getElementById("board"), g = window.GobanDraw.pitchFor(c.width), q = c.getBoundingClientRect(), s = q.width / c.width, f = document.getElementById("slab").getBoundingClientRect();
    return { grid: Math.round(14 * g.step * s), rim: Math.round((Math.min(q.left - f.left, q.top - f.top) + g.pad * s) / (g.step * s) * 100) / 100, loaded: performance.getEntriesByType("resource").filter((r) => /\/img\//.test(r.name)).map((r) => r.name.split("/").pop() + ":" + (r.decodedBodySize > 1000)).sort().join() }; });
  const ok = size.grid >= 756 && size.rim >= 0.462 && size.loaded === "grain.png:true,maple.jpg:true" && out.wood.photo && !out.notebook.photo &&
    Object.values(out).every((o) => o.cover === 100 && o.radius >= 3 && o.radius <= 16 && o.thick >= 2 && o.thick <= 4 && o.cast && o.table.jump <= 5 && o.table.range <= 14 && o.board.mean - o.table.mean >= 90 && o.board.jump <= 8 && o.board.range <= 20) && page.__errors.length === 0;
  report("S25 v15.0 桌面和板:桌面铺满、素、比板暗得多 · 板薄、小圆角、有落影 · 木纹细、没有条纹 · 棋盘用满窗口高度", ok, JSON.stringify(Object.assign(out, { size, errs: page.__errors })));
  await page.close();
}

// ---- S26. v10.0 落子的手感 ----
// 落子声在子碰到盘面的那一刻响(此前一出现就响,电脑的子还要 0.26 秒才落定);电脑应完手,鼠标停着不动
// 也看得见手里那一颗;还没应手就收回不算悔棋,应了手再退才算;悔棋的子是拿起来的。
{
  const page = await newPage();
  await page.evaluate(() => { window.__src = []; const P = window.AudioContext.prototype, make = P.createBufferSource;
    P.createBufferSource = function () { const n = make.call(this), ctx = this, go = n.start; n.start = function (at, ...r) { window.__src.push(Math.round((at - ctx.currentTime + Math.min(0.12, (ctx.baseLatency || 0) + (ctx.outputLatency || 0))) * 1000)); return go.call(n, at, ...r); }; return n; }; });
  await setup(page, { mode: "ai", diff: "match", color: "b" });
  const at = (r, c) => page.evaluate(([r, c]) => { const cv = document.getElementById("board"), b = cv.getBoundingClientRect(), g = window.GobanDraw.geometry(), k = b.width / cv.width; return { x: b.left + (g.pad + c * g.step) * k, y: b.top + (g.pad + r * g.step) * k }; }, [r, c]);
  const dark = (r, c) => page.evaluate(([r, c]) => { const cv = document.getElementById("board"), g = window.GobanDraw.geometry(), q = Math.round(g.step * 0.2); return window.__on(cv.getContext("2d").getImageData(g.pad + c * g.step + q, g.pad + r * g.step + q, 1, 1).data)[0]; }, [r, c]);
  const put = async (r, c, to) => { const p = await at(r, c); await page.mouse.move(p.x, p.y); await page.waitForTimeout(40); await page.mouse.down(); await page.mouse.up(); if (to) { const q = await at(to[0], to[1]); await page.mouse.move(q.x, q.y); } };
  const plies = (n) => page.waitForFunction((n) => parseInt(document.getElementById("replay-pos").textContent.split("/")[1]) === n, n, { timeout: 8000 });
  const out = { empty: await dark(12, 2) };
  await put(7, 7, [12, 2]); await plies(2); await page.waitForTimeout(400);
  out.ghost = await dark(12, 2);
  out.late = await page.evaluate(() => window.__src.slice(0, 2));
  out.land = await page.evaluate(() => [window.GobanDraw.placeDur({}), window.GobanDraw.placeDur({ ai: true })]);
  await put(2, 12); await plies(3); await page.keyboard.press("z"); await page.waitForTimeout(300);
  out.slip = await page.evaluate(() => { const s = JSON.parse(localStorage.getItem("goban.v12.save")); return [s.history.length, s.assisted]; });
  await put(2, 12, [12, 2]); await plies(4); await page.waitForTimeout(300); await page.keyboard.press("z"); await page.waitForTimeout(300);
  out.undo = await page.evaluate(() => { const s = JSON.parse(localStorage.getItem("goban.v12.save")); return [s.history.length, s.assisted]; });
  const near = (a, b) => Math.abs(a - b) <= 45; // 设备报的延迟会跟着变,留一点余量
  const ok = out.land[0] > 0 && out.land[1] > out.land[0] && near(out.late[0], out.land[0]) && near(out.late[1], out.land[1]) && out.ghost < out.empty - 60 &&
    out.slip.join() === "2,false" && out.undo.join() === "2,true" && page.__errors.length === 0;
  report("S26 v10.0 落子的手感:声音等子落定 · 轮到你时虚子一直在 · 手滑收回不算悔棋,应了手再退才算", ok, JSON.stringify(Object.assign(out, { errs: page.__errors })));
  await page.close();
}

// ---- S28. v11.0 第一眼就位 · 面板不压棋盘 · 自己的失误自己练 ----
{
  const page = await newPage();
  const out = { boot: {}, panels: {} };
  await page.addInitScript(() => {
    window.__rects = [];
    const f = () => {
      const e = document.getElementById("board");
      if (e && getComputedStyle(e).visibility === "visible") {
        const r = e.getBoundingClientRect(), k = [r.x, r.y, r.width].map(Math.round).join();
        if (window.__rects[window.__rects.length - 1] !== k) window.__rects.push(k);
      }
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  for (const [w, h] of [[1360, 860], [1000, 820], [760, 860]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.reload({ waitUntil: "load" }); await page.waitForTimeout(900);
    out.boot[w] = await page.evaluate(() => window.__rects);
  }
  for (const [w, h] of [[1360, 860], [1280, 800], [1600, 1000]]) {
    await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(500);
    out.panels[w] = [];
    for (const [btn, sel, close] of [["btn-new", "#new-sheet", "btn-new"], ["settings-btn", "#settings-modal .modal", "settings-close"], ["sgf-slots", "#slots-modal .modal", "slots-close"], ["open-help", "#help-modal .modal", "help-close"]]) {
      await page.evaluate((b) => document.getElementById(b).click(), btn); await page.waitForTimeout(260);
      out.panels[w].push(await page.evaluate((q) => {
        const r = document.querySelector(q).getBoundingClientRect(), b = document.getElementById("board").getBoundingClientRect();
        return { at: [r.left, r.top, r.width].map(Math.round).join(), clear: r.left >= b.right - b.width * 0.04, inside: r.right <= innerWidth && r.bottom <= innerHeight };
      }, sel));
      await page.evaluate((b) => document.getElementById(b).click(), close); await page.waitForTimeout(80);
    }
  }
  // 一局存进对局库:白执人,第 6 手没管黑的活三
  await page.evaluate(() => {
    const h = [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5], [2, 2], [7, 4], [7, 3], [7, 8]].map(([r, c]) => ({ r, c }));
    GobanArchive.add({ history: h, ruleSet: "free", mode: "ai", difficulty: "normal", humanColor: "w", result: "b", startedAt: 1, endedAt: 2, durationMs: 1 });
  });
  await page.evaluate(() => document.getElementById("open-practice").click()); await page.waitForTimeout(600);
  out.daily = await page.evaluate(() => [document.getElementById("practice-source").textContent, document.getElementById("practice-task").textContent]);
  await page.evaluate(() => document.getElementById("practice-source-open").click());
  await page.waitForFunction(() => GobanReview.getData() && GobanReview.getData().deepened, null, { timeout: 60000 }).catch(() => {}); await page.waitForTimeout(200); // 等复核真的做完,不猜几秒
  out.chips = await page.evaluate(() => [...document.querySelectorAll("#review-side-chips .review-chip[data-i]")].map((c) => [Number(c.dataset.i), c.classList.contains("theirs")]));
  out.stat = await page.evaluate(() => document.getElementById("review-stat").textContent);
  const ok = Object.values(out.boot).every((l) => l.length === 1)
    && Object.values(out.panels).every((l) => l.length === 4 && new Set(l.map((p) => p.at)).size === 1 && l.every((p) => p.clear && p.inside))
    && /第 6 手/.test(out.daily[0]) && out.daily[1] === "白先 · 对方有杀，挡住它"
    && out.chips.some(([i, t]) => i === 6 && !t) && out.chips.every(([i, t]) => t === (i % 2 === 1)) && /^你的失着 \d+$/.test(out.stat)
    && page.__errors.length === 0;
  report("S28 v11.0 启动第一眼就是最终位置 · 四张面板同位同宽、不压棋盘的格子 · 自己的失误排「今日」第一题 · 复盘把电脑的失着收成灰的", ok, JSON.stringify(Object.assign(out, { errs: page.__errors })));
  await page.close();
}

// ---- S29 v15.1 右边一栏松开:一段一行、不贴边 · 胜负只写一处 · 预览不变形 · 提示圈不压线 ----
{
  const page = await newPage();
  const out = {};
  // 自己的失误排「今日」第一题:多出「来自你的对局 / 回到原局」一行。字体换成更宽的(没有就用系统的),CI 上量到过 1px
  await page.evaluate(() => GobanArchive.add({ history: [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5], [2, 2], [7, 4], [7, 3], [7, 8]].map(([r, c]) => ({ r, c })),
    ruleSet: "free", mode: "ai", difficulty: "normal", humanColor: "w", result: "b", startedAt: 1, endedAt: 2, durationMs: 1 }));
  await page.addStyleTag({ content: '* { font-family: "DejaVu Sans", Verdana, system-ui, sans-serif !important; }' });
  const read = () => page.evaluate(() => {
    const slab = document.getElementById("slab").getBoundingClientRect(), bad = [], card = [...document.querySelectorAll("#end-card, #review-side, #practice-modal")].find((e) => e.checkVisibility());
    let room = 99;
    const w = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const n = w.currentNode, e = n.parentElement;
      if (!n.textContent.trim() || !e.checkVisibility() || e.closest(".sr-only, select")) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      for (const q of r.getClientRects()) if (q.width > 1 && q.left >= slab.right - 1) room = Math.min(room, q.left - slab.right, innerWidth - q.right);
      if (/·/.test(n.textContent) && e.closest(".end-card-body, .rs-head, .practice-task, .practice-progress")) bad.push(n.textContent);
    }
    return { room: Math.round(room), bad };
  });
  for (const w of [1200, 1100]) for (const la of ["zh", "en"]) {
    await page.setViewportSize({ width: w, height: 896 });
    await page.evaluate((l) => {
      document.querySelector('#lang-seg [data-lang="' + l + '"]').click();
      document.getElementById("btn-new").click(); document.querySelector('#mode-seg [data-mode="pvp"]').click(); document.getElementById("new-start").click();
    }, la);
    await page.waitForTimeout(450);
    for (const [r, c] of [[7, 7], [6, 8], [8, 8], [6, 6], [6, 7], [8, 7], [9, 9], [10, 10], [5, 7], [4, 7], [9, 7], [7, 9], [9, 8], [9, 6], [10, 7], [7, 10], [11, 6], [8, 9], [9, 10], [3, 7], [9, 11]]) {
      await page.evaluate(([r, c]) => {
        const cv = document.getElementById("board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width;
        cv.dispatchEvent(new MouseEvent("click", { clientX: q.left + (g.pad + c * g.step) * s, clientY: q.top + (g.pad + r * g.step) * s, bubbles: true }));
      }, [r, c]);
      await page.waitForTimeout(50);
    }
    await page.waitForFunction(() => document.querySelector("#end-card .endcard-key") && !document.getElementById("end-card").hidden, null, { timeout: 15000 });
    const o = out[w + la] = { end: await read(), tag: await page.evaluate(() => document.getElementById("seat-b-tag").hidden && !!document.getElementById("end-card-title").textContent) };
    await page.evaluate(() => document.getElementById("end-card-review").click()); await page.waitForTimeout(900);
    o.review = await read();
    await page.keyboard.press("Escape"); await page.waitForTimeout(200);
    await page.evaluate(() => document.getElementById("open-practice").click()); await page.waitForTimeout(600);
    o.practice = await read();
    await page.keyboard.press("Escape"); await page.waitForTimeout(200);
  }
  await page.evaluate(() => document.getElementById("settings-btn").click()); await page.waitForTimeout(300);
  out.swatch = await page.evaluate(() => [...document.querySelectorAll(".theme-swatch")].map((c) => { const r = c.getBoundingClientRect(); return +((r.width / r.height) / (c.width / c.height)).toFixed(3); }));
  const src = fs.readFileSync(path.join(webRoot, "js/practice.js"), "utf8");
  out.ring = /step \/ 2 - lw \/ 2/.test(src);
  const ok = Object.entries(out).filter(([k]) => /^1/.test(k)).every(([, o]) => o.tag && [o.end, o.review, o.practice].every((x) => x.room >= 5 && !x.bad.length))
    && out.swatch.every((v) => Math.abs(v - 1) < 0.01) && out.ring && page.__errors.length === 0;
  report("S29 v15.1 右边一栏:一段一行、离两边至少 5px(1200、1100,中英)· 胜负只写一处 · 主题预览不变形 · 提示圈不压线", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S30 v16.0 三手交换的话不压棋盘 · 两边落在棋盘的横线上 · 名字不钻到板下 · 面板和桌面同色 · 对局的日期写全 ----
{
  const page = await newPage();
  const out = {};
  await page.addStyleTag({ content: '* { font-family: "DejaVu Sans", Verdana, system-ui, sans-serif !important; }' });
  await page.evaluate(() => { for (let i = 0; i < 4; i++) GobanArchive.add({ history: [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5], [2, 2], [7, 4], [7, 3], [7, 8]].map(([r, c]) => ({ r, c })),
    ruleSet: "renju", mode: "ai", difficulty: "normal", humanColor: "w", result: "b", startedAt: 1, endedAt: 2 + i, durationMs: 1 }); });
  for (const [w, h] of [[1200, 896], [1100, 896], [1280, 720], [860, 896], [560, 700]]) for (const la of ["zh", "en"]) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((l) => { document.querySelector('#lang-seg [data-lang="' + l + '"]').click();
      document.getElementById("btn-new").click(); document.querySelector('#mode-seg [data-mode="ai"]').click(); document.querySelector('#rule-seg [data-rule="free"]').click(); document.getElementById("new-start").click(); }, la);
    await page.waitForTimeout(450);
    const o = out[w + la] = await page.evaluate(() => {
      const mid = (e) => { const q = e.getBoundingClientRect(); return q.top + q.height / 2; }, cv = document.getElementById("board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width;
      const row = (e) => { const v = (mid(e) - q.top - g.pad * s) / (g.step * s); return Math.abs(v - Math.round(v)) * g.step * s; };
      const slab = document.getElementById("slab").getBoundingClientRect(), col = document.getElementById("app").classList.contains("col");
      return { size: q.width, off: col ? Math.max(...["seat-b", "seat-w", "btn-new", "more-btn"].map((i) => row(document.getElementById(i)))) : 0,
        names: col ? Math.round(slab.left - Math.max(...["seat-b-name", "seat-w-name"].map((i) => document.getElementById(i).getBoundingClientRect().right))) : 9 };
    });
    await page.evaluate(() => { document.getElementById("btn-new").click(); document.querySelector('#mode-seg [data-mode="pvp"]').click(); document.querySelector('#rule-seg [data-rule="swap2"]').click(); document.getElementById("new-start").click(); });
    await page.waitForTimeout(450);
    const read = () => page.evaluate(() => {
      const cv = document.getElementById("board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width, bar = document.getElementById("swap2-bar").getBoundingClientRect(); let hit = 0;   // 最下一路偏下四分之一格也得点得着
      for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) if (document.elementFromPoint(q.left + (g.pad + c * g.step) * s, q.top + (g.pad + (r + (r === 14 ? 0.25 : 0)) * g.step) * s) !== cv) hit++;
      const over = [...document.querySelectorAll("#seats, .chrome-actions")].filter((e) => { const k = e.getBoundingClientRect(); return e.checkVisibility() && k.left < bar.right - 1 && k.right > bar.left + 1 && k.top < bar.bottom - 1 && k.bottom > bar.top + 1; }).map((e) => e.className);
      return { hit, over, size: q.width, in: bar.width > 20 && bar.left >= 0 && bar.right <= innerWidth && bar.top >= 0 };
    });
    o.place = await read();
    for (const m of [[7, 7], [6, 8], [9, 6]]) { await page.evaluate(([r, c]) => { const cv = document.getElementById("board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width;
      cv.dispatchEvent(new MouseEvent("click", { clientX: q.left + (g.pad + c * g.step) * s, clientY: q.top + (g.pad + r * g.step) * s, bubbles: true })); }, m); await page.waitForTimeout(60); }
    await page.waitForTimeout(150);
    o.choose = await read(); o.btns = await page.evaluate(() => document.querySelectorAll(".swap2-btn").length);
    await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(250);
    o.dates = await page.evaluate(() => [...document.querySelectorAll(".game-when")].every((e) => e.scrollWidth <= e.clientWidth + 1 && /\d\d:\d\d$/.test(e.textContent)));
    o.panel = await page.evaluate(() => { const v = (e) => getComputedStyle(e).backgroundColor.match(/\d+/g).slice(0, 3).map(Number), a = v(document.querySelector("#slots-modal .modal")), b = v(document.body); return Math.max(...a.map((x, i) => Math.abs(x - b[i]))); });
    await page.evaluate(() => document.getElementById("slots-close").click()); await page.waitForTimeout(100);
    await page.evaluate(() => { document.getElementById("btn-new").click(); document.querySelector('#rule-seg [data-rule="free"]').click(); document.getElementById("new-start").click(); }); await page.waitForTimeout(120);
    await page.evaluate(() => { const m = document.getElementById("confirm-modal"); if (m.classList.contains("show")) document.getElementById("confirm-ok").click(); }); await page.waitForTimeout(200);
  }
  const ok = Object.values(out).every((o) => o.off <= 1.5 && o.names >= 2 && [o.place, o.choose].every((x) => x.hit === 0 && !x.over.length && x.in && x.size === o.size) && o.btns === 3 && o.dates && o.panel <= 24) && page.__errors.length === 0;
  report("S30 v16.0 三手交换的话不压棋盘 · 两边落在棋盘的横线上 · 名字不钻到板下 · 面板和桌面同色 · 日期写全(五种窗口,中英)", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S31 v17.0 来去都轻:不再弹框问 · 撤销原样回来(连「相当」的级别) · 不压棋盘 · 面板渐隐 · 清盘一颗颗拿起 · 落子声一碰就响 ----
{
  const page = await newPage();
  const out = {};
  const M = "goban.v12.match", S = "goban.v12.save";
  const st = () => page.evaluate((M) => ({ pos: document.getElementById("replay-pos").textContent, offer: document.getElementById("toast").classList.contains("show") && document.getElementById("toast").textContent,
    ask: document.getElementById("confirm-modal").classList.contains("show"), match: localStorage.getItem(M) }), M);
  // 白有活四、轮到黑:开新局算输,「相当」要退;撤销要连级别一起回来
  const hist = [[0, 0], [7, 4], [0, 14], [7, 5], [14, 0], [7, 6], [14, 14], [7, 7]].map(([r, c]) => ({ r, c }));
  await page.evaluate(([M, S, hist]) => {
    localStorage.setItem(M, JSON.stringify({ free: { b: { l: 5, k: 4 } } }));
    localStorage.setItem(S, JSON.stringify({ v: 4, history: hist, mode: "ai", difficulty: "match", humanColor: "b", ruleSet: "free", matchGame: { l: 5, rule: "free", color: "b" }, assisted: false, matchDone: false, elapsedBaseMs: 1000 }));
    GobanHost.storageSet = function () {}; // 离开时的自动保存别把它盖掉
  }, [M, S, hist]);
  await page.reload({ waitUntil: "load" }); await page.waitForTimeout(600);
  out.before = await st();
  await page.keyboard.press("n"); await page.waitForTimeout(400);
  out.left = await st();
  out.hit = await page.evaluate(() => { const cv = document.getElementById("board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width; let n = 0;
    for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) if (document.elementFromPoint(q.left + (g.pad + c * g.step) * s, q.top + (g.pad + r * g.step) * s) !== cv) n++; return n; });
  await page.evaluate(() => document.querySelector("#toast .toast-act").click()); await page.waitForTimeout(500);
  out.back = await st();
  // Z 也行;新局里落了子就不再给撤销
  await page.keyboard.press("n"); await page.waitForTimeout(150); await page.keyboard.press("z"); await page.waitForTimeout(500);
  out.z = await st();
  await page.keyboard.press("n"); await page.waitForTimeout(1500); // 轮流执子:这一局可能是电脑先手,等它走完
  out.aiFirst = await st();
  await page.evaluate(() => { const cv = document.getElementById("board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width;
    cv.dispatchEvent(new MouseEvent("click", { clientX: q.left + (g.pad + 2 * g.step) * s, clientY: q.top + (g.pad + 3 * g.step) * s, bubbles: true })); });
  await page.waitForTimeout(100); out.moved = await st();
  // 对局列表:删除直接删、撤销放回原位;打开旧局直接打开
  await page.evaluate(() => { for (let i = 0; i < 3; i++) GobanArchive.add({ history: [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5], [2, 2], [7, 4], [7, 3], [7, 8]].map(([r, c]) => ({ r, c })), ruleSet: "free", mode: "pvp", result: "b", startedAt: 1, endedAt: 10 + i }); });
  await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(250);
  const ids = () => page.evaluate(() => GobanArchive.load().map((g) => g.id).join());
  const all = await ids();
  await page.evaluate(() => document.querySelectorAll(".game-del")[1].click()); await page.waitForTimeout(100);
  out.del = { n: (await ids()).split(",").length, ask: (await st()).ask };
  await page.evaluate(() => document.querySelector("#toast .toast-act").click()); await page.waitForTimeout(100);
  out.del.same = (await ids()) === all;
  await page.evaluate(() => document.querySelector(".game-open").click()); await page.waitForTimeout(500);
  out.open = Object.assign(await st(), { reviewing: await page.evaluate(() => !document.getElementById("review-side").hidden) });
  await page.keyboard.press("Escape"); await page.waitForTimeout(700); // v17.4:关掉复盘就回到原来那盘,不用撤销
  out.openBack = Object.assign(await st(), { reviewing: await page.evaluate(() => !document.getElementById("review-side").hidden) });
  // 面板:关上之后先变淡再消失;消失后点得到底下
  await page.evaluate(() => document.getElementById("settings-btn").click()); await page.waitForTimeout(350);
  out.fade = await page.evaluate(async () => { const m = document.getElementById("settings-modal"); document.getElementById("settings-close").click(); const seen = [];
    for (let i = 0; i < 24; i++) { await new Promise(requestAnimationFrame); const c = getComputedStyle(m); seen.push(c.display === "none" ? 0 : +c.opacity); } return { mid: seen.filter((v) => v > 0.02 && v < 0.98).length, end: seen[seen.length - 1] }; });
  // 落子声:真的放出去的那一段,到最响不到 1.5 毫秒;两手不一样
  out.snd = await page.evaluate(() => { const got = [], P = AudioBufferSourceNode.prototype, o = P.start; P.start = function () { got.push(this.buffer); return o.apply(this, arguments); };
    GobanAudio.init(() => true); GobanAudio.playMove("b"); GobanAudio.playMove("b"); P.start = o;
    const peak = (b) => { const d = b.getChannelData(0); let k = 0; for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > Math.abs(d[k])) k = i; return +(k / b.sampleRate * 1000).toFixed(2); };
    return { ms: got.map(peak), differ: got.length === 2 && got[0].getChannelData(0)[60] !== got[1].getChannelData(0)[60] }; });
  const src = fs.readFileSync(path.join(webRoot, "js/app.js"), "utf8");
  out.asks = (src.match(/await confirmNative\(/g) || []).length;
  const lost = JSON.parse(out.left.match || "{}");
  const ok = out.before.pos === "8 / 8" && out.left.pos === "0 / 0" && !!out.left.offer && !out.left.ask && lost.free.b.l < 5 && out.hit === 0 &&
    out.back.pos === "8 / 8" && !out.back.offer && out.back.match === out.before.match && out.z.pos === "8 / 8" && out.z.match === out.before.match && !!out.aiFirst.offer && !out.moved.offer &&
    out.del.n === 2 && !out.del.ask && out.del.same && /^\d \/ 9$/.test(out.open.pos) && !out.open.ask && out.open.reviewing && !out.open.offer && !out.openBack.reviewing && out.openBack.pos !== "9 / 9" &&
    out.fade.mid >= 3 && out.fade.end === 0 && out.snd.ms.length === 2 && out.snd.ms.every((v) => v < 1.5) && out.snd.differ && out.asks === 1 && page.__errors.length === 0;
  report("S31 v17.0 不再弹框问 · 撤销原样回来(连「相当」的级别)· 撤销不压棋盘 · 面板渐隐 · 落子声一碰就响", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S32 v17.1 赢了说胜势从哪开始,不挑错 · 复盘停在那一手 · 「撤销」还在时 Z 就是撤销 · 画面交替时照样落子 ----
{
  const page = await newPage();
  const out = {}, S = "goban.v12.save";
  const H = [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5], [7, 4], [6, 6], [5, 5], [8, 6], [9, 6], [5, 7], [4, 8], [8, 4], [9, 3], [4, 7], [3, 7], [6, 7], [9, 7]];
  const xy = (r, c) => page.evaluate(([r, c]) => { const cv = document.getElementById("board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width;
    return [q.left + (g.pad + c * g.step) * s, q.top + (g.pad + r * g.step) * s]; }, [r, c]);
  const pos = () => page.evaluate(() => document.getElementById("replay-pos").textContent);
  const win = async (ply) => {
    await page.evaluate(([S, H]) => { GobanHost.storageSet = function () {};
      localStorage.removeItem("goban.v17.reviews");   // 同一局要喂两个不同的转折:别用上一次记下来的
      localStorage.setItem(S, JSON.stringify({ v: 4, history: H.map(([r, c]) => ({ r, c })), mode: "ai", difficulty: "normal", humanColor: "b", ruleSet: "free", elapsedBaseMs: 1000 })); }, [S, H]);
    await page.reload({ waitUntil: "load" }); await page.waitForTimeout(600);
    // 转折点本身由 bench-turning 量;按时间算的东西不放进这里
    await page.evaluate((ply) => { GobanEngine.turningPointAsync = async (o) => { window.__loser = o.loser; return { ply: ply, best: { r: 0, c: 0 }, why: "", at: null }; }; }, ply);
    await page.mouse.click(...(await xy(8, 7)));
    await page.waitForFunction(() => { const d = GobanReview.getData(); return d && d.seal != null && !document.getElementById("end-card").hidden; }, null, { timeout: 20000 });
    await page.waitForTimeout(200);
    const card = await page.evaluate(() => ({ title: document.getElementById("end-card-title").textContent, body: document.getElementById("end-card-body").textContent.replace(/\s+/g, " "), retry: !document.getElementById("end-card-retry").hidden, loser: window.__loser }));
    await page.mouse.click(...(await page.evaluate(() => { const r = document.getElementById("end-card-review").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })));
    await page.waitForTimeout(500);
    return Object.assign(card, { at: await pos(), says: await page.evaluate(() => document.getElementById("review-side-explain").textContent.replace(/\s+/g, " ")), chips: await page.evaluate(() => [document.querySelectorAll("#review-side-chips .seal").length, document.querySelectorAll("#review-side-chips .review-chip:not(.seal)").length]) });
  };
  out.won = await win(16);
  out.plain = await win(18); // 只是漏挡一个四:不说
  // 电脑先手的新局里,Z 是撤销,不是悔棋
  await page.evaluate(([S, H]) => { GobanHost.storageSet = function () {}; localStorage.setItem(S, JSON.stringify({ v: 4, history: H.slice(0, 6).map(([r, c]) => ({ r, c })), mode: "ai", difficulty: "easy", humanColor: "b", ruleSet: "free", elapsedBaseMs: 1000 })); }, [S, H]);
  await page.reload({ waitUntil: "load" }); await page.waitForTimeout(600);
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.querySelector('#color-seg [data-human="w"]').click(); document.getElementById("new-start").click(); });
  await page.waitForFunction(() => document.getElementById("replay-pos").textContent === "1 / 1", null, { timeout: 5000 });
  await page.keyboard.press("z"); await page.waitForTimeout(500);
  out.z = await pos();
  // 对局列表里刚删的那一局
  await page.evaluate(() => { for (let i = 0; i < 2; i++) GobanArchive.add({ history: [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5], [2, 2], [7, 4], [7, 3], [7, 8]].map(([r, c]) => ({ r, c })), ruleSet: "free", mode: "pvp", result: "b", startedAt: 1, endedAt: 10 + i }); document.getElementById("sgf-slots").click(); });
  await page.waitForTimeout(300);
  const n = () => page.evaluate(() => GobanArchive.load().length);
  await page.evaluate(() => document.querySelector(".game-del").click()); out.del = [await n()];
  await page.keyboard.press("z"); await page.waitForTimeout(100); out.del.push(await n());
  await page.keyboard.press("Escape"); await page.waitForTimeout(250);
  // 换主题的零点几秒里真鼠标点棋盘
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.querySelector('#mode-seg [data-mode="pvp"]').click(); document.getElementById("new-start").click(); });
  await page.waitForTimeout(700);
  out.soft = [];
  for (const [i, d] of [[0, 20], [1, 120], [2, 220]]) {
    const [x, y] = await xy(2 + i, 2); await page.mouse.move(x, y);
    await page.evaluate((i) => document.querySelectorAll(".theme-swatch, .theme-row [data-theme]").length && document.querySelector('.theme-row [data-theme="' + (i % 2 ? "wood" : "notebook") + '"]').click(), i);
    await page.waitForTimeout(d); await page.mouse.down(); await page.waitForTimeout(40); await page.mouse.up(); await page.waitForTimeout(450);
    out.soft.push(await pos());
  }
  const ok = out.won.title === "你赢了" && /第.17.手.*胜势从这里开始/.test(out.won.body) && !out.won.retry && out.won.loser === "w" && out.won.at === "17 / 19" && /胜势从这里开始/.test(out.won.says) && out.won.chips[0] === 1 && out.won.chips[1] > 0 &&
    out.plain.body.trim() === "" && !out.plain.retry && out.plain.at === "19 / 19" && out.plain.chips[0] === 0 &&
    out.z === "6 / 6" && out.del[1] === out.del[0] + 1 && out.soft.join() === "1 / 1,2 / 2,3 / 3" && page.__errors.length === 0;
  report("S32 v17.1 赢了说胜势从哪一手开始、不挑错 · 复盘停在那一手 · 「撤销」还在时 Z 就是撤销 · 画面交替时照样落子", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S33 v17.2 对局库留 500 局 · 满了写明 · 往年带年份 · 列表底下淡出 · 库大时点「练习」不扫整个库 ----
{
  const page = await newPage();
  const out = {};
  const seed = (n) => page.evaluate((n) => {
    const a = [];
    for (let i = 0; i < n; i++) {
      const h = [], u = new Set(); let s = i + 1; const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
      while (h.length < 40) { const r = Math.floor(R() * 15), c = Math.floor(R() * 15); if (u.has(r * 15 + c)) continue; u.add(r * 15 + c); h.push({ r, c }); }
      a.push({ id: "x" + i, history: h, ruleSet: "free", mode: "ai", difficulty: "match", humanColor: "b", result: "w", startedAt: 1, endedAt: Date.now() - i * 864e5 * 2, durationMs: 1, lines: [] });
    }
    localStorage.setItem("goban.v12.games", JSON.stringify(a));
  }, n);
  const list = () => page.evaluate(async () => {
    document.getElementById("sgf-slots").click(); await new Promise((r) => setTimeout(r, 300));
    const l = document.getElementById("games-list"), full = () => { const f = l.querySelector(".games-full"); return f ? f.textContent : ""; };
    const o = { rows: l.querySelectorAll(".game-row").length, first: l.querySelectorAll(".game-when")[2].textContent, last: [...l.querySelectorAll(".game-when")].pop().textContent, more: l.classList.contains("more"), full: full() };
    l.scrollTop = 1e9; await new Promise((r) => setTimeout(r, 150)); o.end = l.classList.contains("more");
    document.getElementById("slots-close").click(); await new Promise((r) => setTimeout(r, 250)); return o;
  });
  await seed(499); await page.reload({ waitUntil: "load" }); await page.waitForTimeout(400);
  out.near = await list();
  out.add = await page.evaluate(() => { const g = (e) => GobanArchive.add({ history: [{ r: 7, c: 7 }], result: "b", mode: "pvp", endedAt: e }); const L = () => { const a = GobanArchive.load(); return [a.length, a[a.length - 1].id]; }; g(1); const o = L(); g(2); return o.concat(L()); });
  out.at = await list();
  // 一次点击里最多现算一局,其余的在后台补上:数扫了几局,不看钟
  await seed(60); await page.evaluate(() => localStorage.removeItem("goban.v12.daily")); await page.reload({ waitUntil: "load" });
  out.scan = await page.evaluate(async () => {
    const before = GobanCore.boardAfter, seen = new Set(); GobanCore.boardAfter = function (h) { if (h.length === 40) seen.add(JSON.stringify(h)); return before.apply(this, arguments); };
    document.getElementById("open-practice").click(); const now = seen.size; await new Promise((r) => setTimeout(r, 5000)); return { click: now, later: seen.size };
  });
  const ok = out.near.rows === 499 && !out.near.full && out.near.more && !out.near.end && !/^\d{4}-/.test(out.near.first) && /^20\d\d-\d\d-\d\d /.test(out.near.last)
    && JSON.stringify(out.add) === '[500,"x498",500,"x497"]' && /500/.test(out.at.full) && out.scan.click <= 1 && out.scan.later > 5 && !page.__errors.length;
  report("S33 v17.2 对局库留 500 局 · 满了写明 · 往年带年份 · 列表底下淡出 · 点「练习」不现扫整个库", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S34 v17.3 做杀:先冲四再绝杀也算对 · 挡杀:先冲一手四不算错 · 反馈的记号不单独占一行 ----
{
  const page = await newPage();
  const out = {};
  const B = (rows) => { const o = { b: [], w: [] }; rows.forEach((r, y) => [...r].forEach((x, c) => { if (x !== ".") o[x].push([y, c]); })); return o; };
  const E15 = ".".repeat(15);
  const FORK = Object.assign({ side: "b", type: "fork", sol: [[7, 6]] }, B([E15, E15, E15, E15, E15, ".........w.....", "......wbbw.....", "....ww.b.......", "...wbbbbw......", "....bw.w.......", "....b.........."]));
  const at = (r, c) => page.evaluate(([r, c]) => { const cv = document.getElementById("practice-board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width;
    return [q.left + (g.pad + c * g.step) * s, q.top + (g.pad + r * g.step) * s]; }, [r, c]);
  const start = async (q) => {
    await page.evaluate((q) => { const d = new Date(), z = (n) => String(n).padStart(2, "0"); localStorage.removeItem("goban.v12.practice");
      const p = Object.assign({ source: "practice.src.bank", renju: false, gameId: null, ply: null, mine: false }, q);
      localStorage.setItem("goban.v12.daily", JSON.stringify({ date: d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate()), puzzles: [p, p] })); }, q);
    await page.reload({ waitUntil: "load" }); await page.waitForTimeout(400);
    await page.evaluate(() => document.getElementById("open-practice").click()); await page.waitForTimeout(500);
  };
  const go = async (r, c) => { await page.mouse.click(...(await at(r, c))); await page.waitForTimeout(450);
    return page.evaluate(() => { const f = document.getElementById("practice-feedback"), it = Object.values((JSON.parse(localStorage.getItem("goban.v12.practice") || "{}").items) || {}); return { cls: f.className.split(" ")[1] || "", t: f.textContent, next: !document.getElementById("practice-next").hidden, ok: it.map((x) => x.ok + "/" + x.wrong).join() }; }); };
  await start(FORK); out.four = await go(5, 7); out.win = await go(7, 6);
  await start(FORK); out.bad = await go(2, 2);
  // 白有一条活三(行 7),黑先;黑在行 3 有现成的冲四
  const HOLD = Object.assign({ side: "b", type: "hold" }, B([E15, E15, E15, ".wbb.b.........", E15, E15, E15, ".....www.......", E15, E15, ".........b.b..."]));
  HOLD.sol = await page.evaluate((h) => { const P = GobanPractice.puzzles; return P.solutionsFor(P.boardOf(h), "b", "hold", false).map((m) => [m.r, m.c]); }, HOLD);
  out.sols = HOLD.sol.length;
  await start(HOLD); out.trade = await go(3, 4); out.block = await go(...HOLD.sol[0]);
  const ok = out.four.cls === "hint" && !out.four.next && !out.four.ok && out.win.cls === "good" && out.win.next && out.win.ok === "true/0"
    && out.bad.cls === "bad" && /^✗\u00a0/.test(out.bad.t) && out.bad.ok === "false/1"
    && out.sols > 0 && out.trade.cls === "hint" && !out.trade.ok && out.block.cls === "good" && out.block.ok === "true/0" && !page.__errors.length;
  report("S34 v17.3 做杀先冲四再绝杀也算对 · 挡杀先冲一手四不算错 · 真错照样记", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S35 v17.4 看旧局:正在下的棋放在一边,关掉复盘原样回来 · 停在关键那一手 · 重下永远执自己的颜色 · 没看完不写「失着 0」 · 列表对齐 ----
{
  const page = await newPage();
  const out = {};
  const OLD = [[7,7],[7,6],[8,6],[6,8],[8,7],[6,7],[8,5],[8,8],[8,4],[8,3],[7,8],[6,9],[6,6],[5,7],[6,10],[5,8],[4,9],[5,5],[5,6],[4,6],[3,5],[3,7],[6,4],[2,8],[1,9],[3,8],[4,8],[3,9],[3,10],[4,7],[2,7],[7,10],[3,6],[8,11]];
  await page.evaluate((h) => { GobanArchive.add({ history: h.map(([r, c]) => ({ r, c })), ruleSet: "free", mode: "ai", difficulty: "match", humanColor: "b", result: "w", startedAt: 1, endedAt: Date.now() - 864e5, durationMs: 1 }); }, OLD);
  await page.reload({ waitUntil: "load" }); await page.waitForTimeout(400);
  const move = async (r, c) => { const xy = await page.evaluate(([r, c]) => { const cv = document.getElementById("board"), g = GobanDraw.pitchFor(cv.width), q = cv.getBoundingClientRect(), s = q.width / cv.width; return [q.left + (g.pad + c * g.step) * s, q.top + (g.pad + r * g.step) * s]; }, [r, c]); await page.mouse.click(...xy); };
  const save = () => page.evaluate(() => { const s = JSON.parse(localStorage.getItem("goban.v12.save")); return { n: s.history.length, sig: s.history.slice(0, 2).map((m) => m.r + "," + m.c).join(" "), res: s.result, aside: !!s.aside, me: s.humanColor, retry: s.retry && s.retry.ply }; });
  const open = async () => { await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(250); };
  const pick = async () => { await open(); await page.evaluate(() => document.querySelector("#games-list .game-open").click()); };
  const ui = () => page.evaluate(() => ({ rev: document.getElementById("app").classList.contains("reviewing"), at: document.querySelector(".timeline-pos").textContent.trim(), retry: document.getElementById("review-side-retry").hidden ? "" : document.getElementById("review-side-retry").textContent, stat: document.getElementById("review-stat").textContent, toast: (document.querySelector(".toast.show") || {}).textContent || "" }));
  await move(7, 7); await page.waitForFunction(() => JSON.parse(localStorage.getItem("goban.v12.save")).history.length === 2, null, { timeout: 15000 });
  out.live = await save();
  await open();
  out.cols = await page.evaluate(() => { const b = (q) => Math.round(document.querySelector("#games-list " + q).getBoundingClientRect().left); return [b(".game-res"), b(".game-meta")]; });   // v17.6:左边是小棋盘,两行字同一个左缘
  await page.evaluate(() => document.querySelector("#games-list .game-open").click());
  out.first = await ui(); out.viewing = await save();
  // 停在最后一手(电脑赢的那一手)时,重下的是它前面自己的那一手
  await page.waitForFunction(() => GobanReview.getData() && GobanReview.getData().deepened, null, { timeout: 60000 }); await page.waitForTimeout(200);
  out.key = Object.assign(await ui(), { want: (await page.evaluate(() => GobanReview.keyMoves("b")[0] || {})).i });
  await page.keyboard.press("End"); await page.waitForTimeout(150); out.end = await ui();
  // 重下、回到原局、关掉复盘:一路回到正在下的那盘
  await page.evaluate(() => document.getElementById("review-side-retry").click()); await page.waitForTimeout(200); out.retry = await save();
  await page.evaluate(() => document.getElementById("retry-back").click()); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById("review-side-close").click()); await page.waitForTimeout(700);
  out.back = await save(); out.backUi = await ui();
  // 看着旧局时关掉应用,再打开还是正在下的那盘
  await pick(); await page.waitForTimeout(200); await page.reload({ waitUntil: "load" }); await page.waitForTimeout(500);
  out.reboot = await ui(); out.rebootSeen = await page.evaluate(() => document.getElementById("undo").disabled);
  // 看着旧局时开新局:撤销回到旧局,放着的那盘还在
  await pick(); await page.waitForTimeout(200); await page.evaluate(() => { document.activeElement.blur(); }); await page.keyboard.press("n"); await page.waitForTimeout(500);
  out.fresh = await save(); out.freshUi = await ui();
  await page.keyboard.press("z"); await page.waitForTimeout(700); out.undone = await save();
  await page.keyboard.press("Escape"); await page.waitForTimeout(700); out.home = await save();
  const L = OLD.length, same = (x) => x.n === 2 && x.sig === out.live.sig && x.res === "play" && !x.aside;
  const ok = same(out.live) && out.cols[0] === out.cols[1] && out.first.rev && !out.first.toast && !/0/.test(out.first.stat) && out.viewing.n === L && out.viewing.aside
    && out.key.want > 0 && out.key.want < L && out.key.at.startsWith(out.key.want + " /") && out.key.retry.includes(String(out.key.want)) && /\d/.test(out.key.stat)
    && out.end.at.startsWith(L + " /") && out.end.retry.includes(String(L - 1)) && out.retry.me === "b" && out.retry.retry === L - 1
    && same(out.back) && !out.backUi.rev && !out.reboot.rev && !out.rebootSeen
    && !out.fresh.aside && /已放下上一局/.test(out.freshUi.toast) && out.undone.n === L && out.undone.aside && same(out.home) && !page.__errors.length;
  report("S35 v17.4 看旧局不丢正在下的棋 · 停在关键那一手 · 重下执自己的颜色 · 没看完不写失着 0 · 列表对齐", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S36 v17.5 练习本:蓝三角、红褐圆圈 · 方格印到纸边、不出纸 · 赢了划一道线 · 红叉代替红圈(话也跟着改) · 铅笔声和笔一起走 · 枫木不变 ----
{
  const page = await newPage();
  const out = {};
  const click = clicker(page), theme = (t) => page.evaluate((t) => document.querySelector('.theme-row [data-theme="' + t + '"]').click(), t);
  // 某一块里最深的笔线是什么颜色;没有笔线就是 null
  const ink = (r, c, f = 0.55) => page.evaluate(([r, c, f]) => { const cv = document.getElementById("board"), g = GobanDraw.geometry(), e = Math.round(g.step * f), d = cv.getContext("2d").getImageData(Math.round(g.pad + c * g.step - e / 2), Math.round(g.pad + r * g.step - e / 2), e, e).data, v = [];
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 170) v.push([d[i], d[i + 1], d[i + 2]]); if (v.length < 6) return null; return [0, 1, 2].map((k) => Math.round(v.reduce((a, x) => a + x[k], 0) / v.length)); }, [r, c, f]);
  await toPvp(page); await theme("notebook"); await page.waitForTimeout(400);
  const opening = [[7, 3], [9, 5], [7, 4], [9, 6], [7, 5], [9, 7], [7, 6]];
  for (const m of opening) { await click(...m); await page.waitForTimeout(60); }
  await page.mouse.move(2, 2); await page.waitForTimeout(400);
  out.first = await ink(7, 4, 0.9); out.second = await ink(9, 5, 0.9);
  // 方格:纸边里面有线,纸外面什么也没有
  out.grid = await page.evaluate(() => { const cv = document.getElementById("board"), g = GobanDraw.geometry(), a = cv.getBoundingClientRect(), b = document.getElementById("slab").getBoundingClientRect(), k = cv.width / a.width, over = Math.round((b.left - a.left) * k), x = cv.getContext("2d");
    const any = (y0, y1) => { const d = x.getImageData(Math.round(g.pad + 5 * g.step) - 2, y0, 5, Math.max(1, y1 - y0)).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++; return n; };
    return { over, inside: any(over + 1, over + 6), outside: over > 1 ? any(0, over - 1) : 0 }; });
  // 声音:画多久响多久,从落笔就响
  out.snd = await page.evaluate(() => { const got = [], P = AudioBufferSourceNode.prototype, o = P.start; P.start = function (at) { got.push([this.buffer.duration, at - this.context.currentTime]); return o.apply(this, arguments); };
    const d = GobanDraw.placeDur({}); GobanAudio.playMove("b", undefined, d); GobanAudio.playMove("w", "win", d); P.start = o; 
    return { d, got: got.map((v) => v.map((x) => Math.round(x * 1000))) }; });
  await theme("wood"); await page.waitForTimeout(500);
  out.knock = await page.evaluate(() => { let n = 0; const P = AudioBufferSourceNode.prototype, o = P.start; P.start = function () { n = this.buffer.duration; return o.apply(this, arguments); }; GobanAudio.playMove("b", undefined, 70); P.start = o; return Math.round(n * 1000); });
  await theme("notebook"); await page.waitForTimeout(500);
  // 赢:一道线从头划到尾,两颗子之间也有;枫木上还是五粒朱点
  await click(9, 8); await page.waitForTimeout(60); await click(7, 7); await page.waitForTimeout(1700); await page.mouse.move(2, 2);
  out.strike = [await ink(7, 4.5, 0.12), await ink(7, 2.45, 0.12), await ink(7, 7.55, 0.12)];
  await theme("wood"); await page.waitForTimeout(500); out.wood = await ink(7, 2.45, 0.12); await theme("notebook"); await page.waitForTimeout(500);
  // 复盘:红叉
  const OLD = [[7,7],[7,6],[8,6],[6,8],[8,7],[6,7],[8,5],[8,8],[8,4],[8,3],[7,8],[6,9],[6,6],[5,7],[6,10],[5,8],[4,9],[5,5],[5,6],[4,6],[3,5],[3,7],[6,4],[2,8],[1,9],[3,8],[4,8],[3,9],[3,10],[4,7],[2,7],[7,10],[3,6],[8,11]];
  await page.evaluate((h) => { GobanArchive.add({ history: h.map(([r, c]) => ({ r, c })), ruleSet: "free", mode: "ai", difficulty: "match", humanColor: "b", result: "w", startedAt: 1, endedAt: Date.now(), durationMs: 1 }); document.getElementById("sgf-slots").click(); document.querySelector("#games-list .game-open").click(); }, OLD);
  await page.waitForFunction(() => GobanReview.getData() && GobanReview.getData().deepened, null, { timeout: 60000 }); await page.waitForTimeout(300);
  const at = await page.evaluate(() => { const d = GobanReview.getData().blunders.find((b) => b.punish && !(b.best && b.best.r === b.punish.r && b.best.c === b.punish.c)); return d && { i: d.i, p: d.punish }; });
  if (at) {
    const go = () => page.evaluate((i) => document.querySelector('#review-side-chips [data-i="' + i + '"]').click(), at.i), said = () => page.evaluate(() => document.getElementById("review-side-explain").textContent);
    await go(); await page.waitForTimeout(300); out.cross = [await ink(at.p.r, at.p.c, 0.2), await said()];
    await theme("wood"); await page.waitForTimeout(600); out.ring = [await ink(at.p.r, at.p.c, 0.2), await said()];
  }
  const blue = (c) => !!c && c[2] > c[0] + 40, red = (c) => !!c && c[0] > c[2] + 60, grey = (c) => !!c && Math.max(...c) - Math.min(...c) < 40;
  const [tri, win] = out.snd.got;
  const ok = blue(out.first) && red(out.second) && out.grid.inside > 0 && out.grid.outside === 0 && out.strike.every(grey) && !out.wood
    && out.snd.d >= 180 && out.snd.d <= 300 && Math.abs(tri[0] - out.snd.d) < 80 && win[0] > out.snd.d + 500 && tri[1] <= 5 && out.knock === 300
    && !!at && red(out.cross[0]) && /红叉/.test(out.cross[1]) && !/红圈/.test(out.cross[1]) && /红圈/.test(out.ring[1]) && !page.__errors.length;
  report("S36 v17.5 练习本:蓝三角、红褐圆圈 · 方格印到纸边 · 赢了划一道线 · 红叉和说法一致 · 铅笔声和笔一起走", ok, JSON.stringify(Object.assign(out, { at, errors: page.__errors })));
  await page.close();
}

// ---- S37 对局列表:每局前面一块终局小棋盘 · 画的就是那一局 · 滚到才画 · 两行字不叠 · 两套主题各画各的 ----
{
  const page = await newPage();
  const out = {};
  await page.evaluate(() => {
    const a = []; for (let i = 0; i < 300; i++) a.push({ id: "t" + i, history: [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5 - (i % 3)]].map(([r, c]) => ({ r, c })), ruleSet: "free", mode: "ai", difficulty: "normal", humanColor: "b", result: "w", startedAt: 1, endedAt: Date.now() - i * 864e5, durationMs: 1, lines: [] });
    localStorage.setItem("goban.v12.games", JSON.stringify(a));
  });
  await page.reload({ waitUntil: "load" });
  for (const [th, w, lang] of [["wood", 1360, "zh"], ["notebook", 1360, "en"], ["notebook", 760, "zh"]]) {
    await page.setViewportSize({ width: w, height: 860 }); await page.evaluate((l) => document.querySelector('#lang-seg [data-lang="' + l + '"], button[data-lang="' + l + '"]').click(), lang);
    await page.evaluate((t) => document.querySelector('.theme-row [data-theme="' + t + '"]').click(), th); await page.waitForTimeout(500);
    await page.evaluate(() => document.getElementById("sgf-slots").click()); await page.waitForTimeout(400);
    out[th + w] = await page.evaluate(async () => {
      const l = document.getElementById("games-list"), cvs = [...l.querySelectorAll(".game-thumb")];
      const ink = (cv) => { const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 60) n++; return n; };
      // 5 颗子裁到 9 路:第一手在第几格就该在那一格有颜色;最深的蓝减红,分得出是笔线还是黑子
      const px = (cv, r, c) => { const s = cv.width / 9, d = cv.getContext("2d").getImageData(Math.round(c * s), Math.round(r * s), Math.round(s), Math.round(s)).data; let b = null; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && (!b || d[i] < b[0])) b = [d[i], d[i + 1], d[i + 2]]; return b; };
      const g = GobanArchive.load()[0].history, cs = g.map((m) => m.c), rs = g.map((m) => m.r), o = (v) => Math.round((Math.min(...v) + Math.max(...v) - 8) / 2);
      const cells = g.map((m) => px(cvs[0], m.r - o(rs), m.c - o(cs)));
      const drawn = cvs.filter((c) => c.width === 104).length, before = ink(cvs[299]);
      const row = l.querySelector(".game-row"), R = (q) => row.querySelector(q).getBoundingClientRect(), t = R(".game-thumb"), a = R(".game-res"), m = R(".game-meta");
      const res = { drawn, cells, thumb: [t.width, t.height], gap: Math.round(a.left - t.right), under: m.top >= a.bottom - 1, inside: R(".game-open").right <= l.getBoundingClientRect().right + 1, hidden: cvs[0].getAttribute("aria-hidden") };
      l.scrollTop = 1e9; await new Promise((r) => setTimeout(r, 300)); res.last = [before, ink(cvs[299])]; l.scrollTop = 0;
      document.getElementById("slots-close").click(); await new Promise((r) => setTimeout(r, 250)); return res;
    });
  }
  const good = (o) => o.drawn > 3 && o.drawn < 40 && o.cells.every(Boolean) && o.thumb.join() === "52,52" && o.gap >= 8 && o.under && o.inside && o.hidden === "true" && o.last[0] === 0 && o.last[1] > 100;
  const n = out.notebook1360, ok = Object.values(out).every(good) && n.cells[0][2] > n.cells[0][0] + 40 && n.cells[1][0] > n.cells[1][2] + 60 && out.wood1360.cells[0][0] < 60 && out.wood1360.cells[1][0] > 200 && !page.__errors.length;
  report("S37 对局列表:每局前面一块终局小棋盘 · 画的就是那一局 · 滚到才画 · 两行字不叠", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S38 v17.6 复盘按算的量停:忙不忙一个答案 · 算过的记下来,再开即到、换版本重算 · 窄窗口棋盘不跳 · 对局来的题点出对方刚下的一手 · 小棋盘留深连成的五颗 ----
{
  const page = await newPage();
  const out = {};
  const G = [[7,7],[7,6],[8,6],[6,8],[8,7],[6,7],[8,5],[8,8],[8,4],[8,3],[7,8],[6,9],[6,6],[5,7],[6,10],[5,8],[4,9],[5,5],[5,6],[4,6],[3,5],[3,7],[6,4],[2,8],[1,9],[3,8],[4,8],[3,9],[3,10],[4,7],[2,7],[7,10],[3,6],[8,11]];
  await page.evaluate((h) => GobanArchive.add({ history: h.map(([r, c]) => ({ r, c })), ruleSet: "free", mode: "ai", difficulty: "match", humanColor: "b", result: "w", startedAt: 1, endedAt: Date.now(), durationMs: 1 }), G);
  const open = (busy) => page.evaluate(async (busy) => {
    const url = URL.createObjectURL(new Blob(["for(;;){}"])), ws = Array.from({ length: busy }, () => new Worker(url)), calls = []; let n = 0;
    const o = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m) { if (m && m.id) n++; return o.apply(this, arguments); };
    document.getElementById("sgf-slots").click(); document.querySelector("#games-list .game-open").click();
    for (let i = 0; i < 2400; i++) { const d = GobanReview.getData(); if (d && d.len === 34 && d.deepened) break; await new Promise((r) => setTimeout(r, 50)); }
    await new Promise((r) => setTimeout(r, 250)); ws.forEach((w) => w.terminate()); Worker.prototype.postMessage = o;
    const d = GobanReview.getData(), res = { say: document.getElementById("review-side-explain").textContent + document.getElementById("review-stat").textContent, list: JSON.stringify(d.blunders.map((b) => [b.i, b.color, b.tier, b.reason, b.best, b.punish, b.gap, b.motif])), n };
    document.getElementById("review-side-close").click(); await new Promise((r) => setTimeout(r, 400)); return res;
  }, busy);
  const forget = () => page.evaluate(() => localStorage.removeItem("goban.v17.reviews"));
  const fresh = async () => { await page.reload({ waitUntil: "load" }); await page.waitForTimeout(400); };
  const a = await open(0); await fresh(); const kept = await open(0);
  await forget(); await fresh(); const b = await open(6);
  await page.evaluate(() => { const o = JSON.parse(localStorage.getItem("goban.v17.reviews")); o.v = "0"; localStorage.setItem("goban.v17.reviews", JSON.stringify(o)); }); await fresh(); const old = await open(0);
  // 被时间打断的结论不记下来
  await forget(); await fresh();
  await page.evaluate(() => { GobanEngine.turningPointAsync = async () => ({ ply: 9, best: { r: 5, c: 8 }, why: "", at: null, cut: true }); });
  await open(0); out.cutKept = await page.evaluate(() => !!localStorage.getItem("goban.v17.reviews"));
  await fresh();
  out.same = [a.list === b.list, a.say === b.say, a.list === kept.list, a.say === kept.say, a.list === old.list]; out.jobs = [a.n, kept.n, old.n]; out.say = a.say;
  // 小棋盘:连成的那几颗不透明,别的淡
  out.thumb = await page.evaluate(async () => { document.getElementById("sgf-slots").click(); await new Promise((r) => setTimeout(r, 400)); const cv = document.querySelector(".game-thumb"), d = cv.getContext("2d").getImageData(0, 0, 104, 104).data; let solid = 0, faint = 0; for (let i = 3; i < d.length; i += 4) { if (d[i] > 245) solid++; else if (d[i] > 80 && d[i] < 110) faint++; } document.getElementById("slots-close").click(); await new Promise((r) => setTimeout(r, 300)); return [solid, faint]; });
  // 对局来的题:对方刚下的那一手有点,答过就收
  out.came = await page.evaluate(async () => {
    const hits = [], o = GobanDraw.paintDot; GobanDraw.paintDot = function (g, x, y, step, s) { if (g.canvas.id === "practice-board") { const p = GobanDraw.pitchFor(g.canvas.width); hits.push([Math.round((y - p.pad) / p.step), Math.round((x - p.pad) / p.step), s].join()); } return o.apply(this, arguments); };
    document.getElementById("open-practice").click(); await new Promise((r) => setTimeout(r, 700));
    const src = document.getElementById("practice-source").textContent, n = Number((src.match(/第.?(\d+).?手/) || [])[1]), h = GobanArchive.load()[0].history[n - 2], shown = hits[hits.length - 1]; hits.length = 0;
    document.getElementById("practice-reveal").click(); await new Promise((r) => setTimeout(r, 300)); hits.length = 0; GobanPractice.redraw(); GobanDraw.paintDot = o; const after = hits.length;
    document.getElementById("practice-close").click(); await new Promise((r) => setTimeout(r, 300));
    return { src, shown, want: h && [h.r, h.c, (n - 2) % 2 ? "w" : "b"].join(), after };
  });
  // 窄窗口:空盘、下着、复盘,棋盘一个位置
  out.still = {};
  for (const [w, h] of [[760, 860], [560, 700]]) {
    await page.setViewportSize({ width: w, height: h }); await page.evaluate(() => { localStorage.removeItem("goban.v12.save"); }); await fresh();
    const at = () => page.evaluate(() => { const r = document.getElementById("board").getBoundingClientRect(); return [r.x, r.y, r.width].map(Math.round).join(); });
    const l = [await at()]; await clicker(page)(7, 7); await page.waitForTimeout(600); l.push(await at());
    await page.evaluate(() => { document.getElementById("sgf-slots").click(); document.querySelector("#games-list .game-open").click(); }); await page.waitForTimeout(900); l.push(await at()); out.still[w] = l;
  }
  const ok = out.same.every(Boolean) && out.jobs[0] > 2 && out.jobs[1] === 0 && out.jobs[2] > 2 && out.cutKept === false && out.thumb[0] > 100 && out.thumb[1] > 300
    && out.came.shown && out.came.shown === out.came.want && out.came.after === 0 && Object.values(out.still).every((l) => new Set(l).size === 1) && !page.__errors.length;
  report("S38 v17.6 复盘忙不忙一个答案、再开即到、换版本重算 · 窄窗口棋盘不跳 · 题上点出对方刚下的一手 · 小棋盘留深连成的五颗", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

// ---- S39 v17.7 固定档输过的谱不再走第二遍 · 升级后记下的复盘还在 · 刚跨年时上个月的棋不带年份 ----
{
  const page = await newPage();
  const out = {}, H = [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5], [7, 4], [6, 6], [5, 5], [8, 6], [9, 6], [5, 7], [4, 8], [8, 4], [9, 3], [4, 7], [3, 7], [6, 7], [9, 7]].map(([r, c]) => ({ r, c }));
  const boot = async (h, diff, human) => {
    await page.evaluate(([h, diff, human]) => { const keep = localStorage.getItem("goban.v17.lost"); GobanHost.storageSet = () => true; localStorage.clear(); if (keep) localStorage.setItem("goban.v17.lost", keep);
      localStorage.setItem("goban.v12.save", JSON.stringify({ v: 4, history: h, mode: "ai", difficulty: diff, humanColor: human, ruleSet: "free", elapsedBaseMs: 1000 })); }, [h, diff, human]);
    await page.reload({ waitUntil: "load" }); await page.waitForTimeout(500);
  };
  const lost = () => page.evaluate(() => JSON.parse(localStorage.getItem("goban.v17.lost") || "{}"));
  // 走到第 n 手前,落下 m:看发给引擎的「避开」是什么
  const asked = async (n, diff) => {
    await boot(H.slice(0, n), diff, "b");
    await page.evaluate(() => { window.__avoid = undefined; const o = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m) { if (m && m.id && m.board && window.__avoid === undefined) window.__avoid = m.avoid || null; return o.apply(this, arguments); }; });
    await clicker(page)(H[n].r, H[n].c); await page.waitForTimeout(900);
    return page.evaluate(() => window.__avoid);
  };
  const end = async (diff, human, m) => { await boot(human === "b" ? H : H.slice(0, 17), diff, human); await clicker(page)(m[0], m[1]); await page.waitForTimeout(900); };
  out.before = await asked(2, "normal");
  await end("easy", "b", [8, 7]); out.easy = Object.keys(await lost());
  await end("normal", "b", [8, 7]); const st = await lost(); out.normal = [Object.keys(st), Object.keys(st.normal || {}).length];
  await end("normal", "b", [8, 7]); out.twice = Math.max(...Object.values((await lost()).normal).flatMap((o) => Object.values(o)));
  out.after = await asked(2, "normal"); out.hard = await asked(2, "hard");
  // 复盘:记下时的版本号与应用的版本号无关
  out.kept = await page.evaluate(async () => { localStorage.setItem("goban.v17.reviews", JSON.stringify({ v: "17.6.0", list: [] })); const s = await (await fetch("js/review.js")).text(); return !/GOBAN_VERSION/.test(s) && /KEPT_REV = "\d+\.\d+\.\d+"/.test(s); });
  // 日期:钟拨到元旦
  out.when = await page.evaluate(async () => {
    const real = Date.now, at = new Date(2027, 0, 1, 12).getTime(), D = Date; window.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(at); } static now() { return at; } };
    localStorage.removeItem("goban.v12.games"); for (const d of [400, 20, 3]) GobanArchive.add({ history: [{ r: 7, c: 7 }], ruleSet: "free", mode: "pvp", result: "b", endedAt: at - d * 864e5 });
    document.getElementById("sgf-slots").click(); await new Promise((r) => setTimeout(r, 300)); const l = [...document.querySelectorAll(".game-when")].slice(0, 3).map((e) => e.textContent); window.Date = D; return l;
  });
  const ok = !(out.before || []).length && out.easy.length === 0 && out.normal[0].join() === "normal" && out.normal[1] > 4
    && Array.isArray(out.after) && out.after.some((m) => m.r === H[3].r && m.c === H[3].c) && out.twice === 2 && out.after.every((m) => m.n === 1) && !(out.hard || []).length && out.kept
    && /^12-29 /.test(out.when[0]) && /^12-12 /.test(out.when[1]) && /^2025-11-27 /.test(out.when[2]) && !page.__errors.length;
  report("S39 v17.7 固定档输过的谱不再走第二遍 · 升级后记下的复盘还在 · 刚跨年时上个月的棋不带年份", ok, JSON.stringify(Object.assign(out, { errors: page.__errors })));
  await page.close();
}

await browser.close();
server.close();
fs.rmSync(WORKER_SRC_DIR, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok).length;
if (failed) {
  console.error("\n" + failed + " FAILED");
  process.exit(1);
}
console.log("\nSURFACE_ALL_OK");
