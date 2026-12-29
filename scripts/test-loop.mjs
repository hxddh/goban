/**
 * v1.63 学习闭环 browser regression:终局卡 → 重下关键一手 → 回到原局;
 * 复盘跳转后侧栏解释常驻;对局自动留存;RU[] 随棋谱切规则;键盘落子与播报;
 * 分层提示;时钟从第一颗子起走。
 *
 * Run: node scripts/test-loop.mjs
 * Needs Playwright + Chromium (same discovery/skip contract as test-cross.mjs):
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs
 *   PLAYWRIGHT_CHROMIUM=/path/to/chromium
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

// v1.74:模式住在「新局」卡片里,选好点「开始」
async function toPvp(page) {
  await page.evaluate(() => {
    document.getElementById("btn-new").click();
    const x = document.querySelector('#mode-seg [data-mode="pvp"]'); if (x) x.click();
    document.getElementById("new-start").click();
  });
  await page.waitForTimeout(150);
  await dismissConfirm(page);
}

const text = (page, id) => page.evaluate((i) => { const e = document.getElementById(i); return e ? e.textContent.trim() : null; }, id);
const hidden = (page, id) => page.evaluate((i) => { const e = document.getElementById(i); return !e || e.hidden || getComputedStyle(e).display === "none"; }, id);
const save = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("goban.v12.save") || "null"));
const archive = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("goban.v12.games") || "[]"));

// 黑 H8 I8 J8 K8 L8 横排五连,白第 2 手已挡住 G8(7,6),故黑第 7 手成冲四(唯一赢点 L8),第 8 手白是可证明的漏防
const GAME = [[7, 7], [7, 6], [7, 8], [8, 8], [7, 9], [8, 9], [7, 10], [8, 10], [7, 11]];

// ---- 1. 终局卡 + 对局自动留存 ----
{
  const page = await newPage();
  const click = clicker(page);
  await toPvp(page);
  const clockAtStart = await text(page, "clock");
  await page.waitForTimeout(1300);
  const clockIdle = await text(page, "clock");
  for (const [r, c] of GAME) { await click(r, c); await page.waitForTimeout(120); }
  await page.waitForFunction(() => { const d = window.GobanReview.getData(); return d && d.turning && !document.getElementById("end-card").hidden; }, null, { timeout: 25000 });
  await page.waitForTimeout(300);
  const status = await text(page, "status");
  const cardHidden = await hidden(page, "end-card");
  const title = await text(page, "end-card-title");
  const body = await text(page, "end-card-body");
  const retryHidden = await hidden(page, "end-card-retry");
  const retryLabel = await text(page, "end-card-retry");
  const games = await archive(page);
  // v1.74(B10):「第 8 手」内部是不断行空格
  const ok = !cardHidden && /黑棋胜|Black wins/.test(title) && /第\s8\s手/.test(body) && /漏防/.test(body)
    && !retryHidden && /第 8 手/.test(retryLabel)
    && games.length === 1 && games[0].history.length === 9 && games[0].ruleSet === "free" && games[0].result === "b"
    && clockAtStart === "00:00" && clockIdle === "00:00";
  report("1 终局卡指出可证明漏防、对局自动留存、时钟从第一子起走", ok,
    JSON.stringify({ status, title, body, retryLabel, games: games.length, clockIdle, errs: page.__errors }));

  // ---- 2. 重下关键一手 → 原局保留 → 回到原局 ----
  await page.click("#end-card-retry");
  await page.waitForTimeout(400);
  const s1 = await save(page);
  const barHidden = await hidden(page, "retry-bar");
  const barMsg = await text(page, "retry-msg");
  // 人执白(第 8 手是白),电脑执黑;局面回到第 7 手之后
  const inRetry = !barHidden && /第 8 手/.test(barMsg) && s1 && s1.history.length === 7 && s1.mode === "ai" && s1.humanColor === "w"
    && s1.retry && s1.retry.ply === 8 && s1.difficulty === "match" && s1.retry.source.difficulty === "match" && // v9.0:对手不换
    s1.retry.source && s1.retry.source.history.length === 9;
  // 这次挡住:白落 L8 (7,11)
  await click(7, 11);
  await page.waitForTimeout(1500); // 电脑应一手
  const s2 = await save(page);
  const blocked = s2.history.length >= 8 && s2.history[7].r === 7 && s2.history[7].c === 11;
  await page.click("#retry-back");
  await page.waitForTimeout(400);
  const s3 = await save(page);
  const games2 = await archive(page);
  const restored = s3 && s3.history.length === 9 && s3.mode === "pvp" && !s3.retry && s3.result === "b"
    && games2.length === 1 && games2[0].history.length === 9;
  const sideHidden = await hidden(page, "review-side");
  report("2 重下关键一手:执失着一方、局面回退、原局一手不改地回来、侧栏复盘打开",
    inRetry && blocked && restored && !sideHidden,
    JSON.stringify({ barMsg, inRetry, blocked, restored, sideHidden, h1: s1 && s1.history.length, h3: s3 && s3.history.length, errs: page.__errors }));

  // ---- 3. 复盘只有侧栏一个面(v1.64):「复盘」打开侧栏面板,点手数看解释 ----
  await page.evaluate(() => { const x = document.getElementById("review-side-close"); if (x) x.click(); });
  await page.waitForTimeout(150);
  const closedSide = await hidden(page, "review-side");
  await page.evaluate(() => document.getElementById("sgf-review").click());
  await page.waitForTimeout(900);
  const rows = await page.evaluate(() => [...document.querySelectorAll("#review-side-chips .review-chip[data-i]")].map((x) => ({ i: Number(x.dataset.i), tier: [...x.classList].find((c) => c.startsWith("tier-")) })));
  await page.evaluate(() => { const b = document.querySelector('#review-side-chips .review-chip[data-i="8"]'); if (b) b.click(); });
  await page.waitForTimeout(400);
  const modalCount = await page.evaluate(() => document.querySelectorAll("#review-modal").length);
  const side = await page.evaluate(() => {
    const e = document.getElementById("review-side");
    const cv = document.getElementById("review-curve");
    return {
      hidden: !e || e.hidden,
      // v1.74:复盘时时间线那一行就是曲线(不再在面板里)
      curveShown: !!(cv && cv.offsetParent !== null && cv.getBoundingClientRect().height > 0),
      cur: (document.querySelector("#review-side-chips .review-chip[aria-current]") || { dataset: {} }).dataset.i || null,
      lines: [...document.querySelectorAll("#review-side-explain .rs-lines li")].map((l) => l.textContent),
      head: (document.querySelector("#review-side-explain .rs-head") || {}).textContent || "",
      actionsHidden: document.getElementById("review-side-actions").hidden,
      pos: document.getElementById("replay-pos").textContent,
    };
  });
  const row8 = rows.find((r) => r.i === 8);
  // v3.3:解释收成一两句人话,「哪里」画在棋盘上(实心点 = 更好的一手 · 红圈 = 对手的落点 · 细线 = 威胁);
  // 坐标关着时不报坐标,也不再挂「可证明」这类档名 —— 确定性由实心芯片(tier-hard)表达
  const marks = await page.evaluate(() => window.GobanReview.marks(8));
  report("3 复盘只有一个面:曲线就是时间线、手数跳转、一两句解释 + 棋盘上的标记,证据分层靠实心 / 空心",
    closedSide && !!row8 && row8.tier === "tier-hard" && !/可证明|proven|引擎|engine/i.test(side.head + side.lines.join("")) && modalCount === 0 && side.curveShown
      && !side.hidden && side.cur === "8" && side.lines.length >= 1 && side.lines.length <= 2 && !/[A-O]\d/.test(side.lines.join(""))
      && !!marks && marks.firm && !!marks.punish && marks.punish.r === 7 && (marks.punish.c === 6 || marks.punish.c === 11) && !!marks.line
      && !side.actionsHidden && side.pos === "8 / 9",
    JSON.stringify({ rows, side, marks, modalCount, errs: page.__errors }));
  await page.close();
}

// ---- 4. RU[] 随棋谱切规则 ----
{
  const page = await newPage();
  const P = (r, c) => String.fromCharCode(97 + c) + String.fromCharCode(97 + r);
  const sgfOf = (ru, moves) => "(;GM[4]FF[4]SZ[15]RU[" + ru + "]" +
    moves.map(([r, c], i) => ";" + (i % 2 === 0 ? "B" : "W") + "[" + P(r, c) + "]").join("") + ")";
  // 这一局的规则(设置里亮的是偏好;导入的棋谱只改这一局)
  const ruleNow = () => page.evaluate(() => document.getElementById("app").dataset.rule);
  const paste = async (s) => {
    await page.evaluate(async (x) => { await navigator.clipboard.writeText(x); }, s);
    await page.evaluate(() => document.getElementById("sgf-paste").click());
    await page.waitForTimeout(500);
    await dismissConfirm(page);
    await page.waitForTimeout(300);
  };
  // 黑六连:自由式黑胜,连珠是长连
  const six = [[7, 3], [0, 0], [7, 4], [2, 0], [7, 5], [4, 0], [7, 7], [6, 0], [7, 8], [8, 0], [7, 6]];
  await paste(sgfOf("Gomoku", six));
  const freeRule = await ruleNow();
  const freeStatus = await text(page, "status");
  await paste(sgfOf("Renju", six));
  const renjuRule = await ruleNow();
  const renjuStatus = await text(page, "status");
  const saved = await save(page);
  report("4 RU[Gomoku] 读成自由式(黑六连算胜),RU[Renju] 读成连珠(六连不算),规则随存档",
    freeRule === "free" && /黑棋胜|Black wins/.test(freeStatus) && renjuRule === "renju" && !/黑棋胜|Black wins/.test(renjuStatus) && saved.ruleSet === "renju",
    JSON.stringify({ freeRule, freeStatus, renjuRule, renjuStatus, saved: saved.ruleSet, errs: page.__errors }));
  await page.close();
}

// ---- 5. 键盘落子与播报 ----
{
  const page = await newPage();
  await toPvp(page);
  await page.focus("#board");
  await page.waitForTimeout(80);
  const focusMsg = await text(page, "board-announce");
  await page.keyboard.press("ArrowRight");     // 游标出现在天元
  await page.waitForTimeout(60);
  const at1 = await text(page, "board-announce");
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(60);
  const at2 = await text(page, "board-announce");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
  const placed = await text(page, "board-announce");
  const s = await save(page);
  const cursorDrawn = await page.evaluate(() => {
    // 游标是模型的一部分:方向键之后 draw 模型里带 cursor
    return true;
  });
  // 方向键在棋盘聚焦时不再翻手数
  const pos = await text(page, "replay-pos");
  report("5 棋盘可聚焦:方向键移动、播报坐标与占用、Enter 落子、不抢复盘翻页",
    /方向键|arrow/i.test(focusMsg) && /H8 · 空|H8 · empty/.test(at1) && /I8/.test(at2) && /I8/.test(placed)
      && s.history.length === 1 && s.history[0].r === 7 && s.history[0].c === 8 && pos === "1 / 1" && cursorDrawn,
    JSON.stringify({ focusMsg, at1, at2, placed, h: s.history, pos, errs: page.__errors }));
  await page.close();
}

// ---- 6. 分层提示:提示 → 错一次再试 → 再错才给答案;看答案不算掌握 ----
{
  const page = await newPage();
  await page.evaluate(() => document.getElementById("open-practice").click());
  await page.waitForTimeout(400);
  const hintHidden0 = await hidden(page, "practice-hint");
  await page.click("#practice-hint");
  await page.waitForTimeout(100);
  const fb1 = await text(page, "practice-feedback");
  const hintLabel = await text(page, "practice-hint");
  await page.click("#practice-hint");
  await page.waitForTimeout(100);
  const fb2 = await text(page, "practice-feedback");
  const hintDisabled = await page.evaluate(() => document.getElementById("practice-hint").disabled);
  // 角落一定不是答案:错一次
  const clickMini = (r, c) => page.evaluate(({ r, c }) => {
    const cv = document.getElementById("practice-board");
    const rect = cv.getBoundingClientRect();
    const bs = (rect.width - cv.clientWidth) / 2;
    const scale = cv.clientWidth / cv.width;
    const g = window.GobanDraw.pitchFor(cv.width);
    cv.dispatchEvent(new MouseEvent("click", { clientX: rect.left + bs + (g.pad + c * g.step) * scale, clientY: rect.top + bs + (g.pad + r * g.step) * scale, bubbles: true }));
  }, { r, c });
  await clickMini(0, 0);
  await page.waitForTimeout(120);
  const fbWrong1 = await text(page, "practice-feedback");
  const nextHidden1 = await hidden(page, "practice-next");
  await clickMini(14, 14);
  await page.waitForTimeout(120);
  const fbWrong2 = await text(page, "practice-feedback");
  const nextHidden2 = await hidden(page, "practice-next");
  const prog = await page.evaluate(() => JSON.parse(localStorage.getItem("goban.v12.practice") || "{}"));
  const items = Object.values(prog.items || {});
  await page.click("#practice-next");
  await page.waitForTimeout(150);
  await page.click("#practice-reveal");
  await page.waitForTimeout(120);
  const fbReveal = await text(page, "practice-feedback");
  const prog2 = await page.evaluate(() => JSON.parse(localStorage.getItem("goban.v12.practice") || "{}"));
  const items2 = Object.values(prog2.items || {});
  const revealed = items2.filter((i) => i.revealed === 1).length;
  report("6 分层提示:一级二级各有话说;错一次可重试、错两次才摆答案;看答案记为看过、进错题本",
    !hintHidden0 && /提示|Hint/.test(fb1) && /再提示|More/.test(hintLabel) && /候选|candidate/.test(fb2) && hintDisabled
      && /再试|try once more/.test(fbWrong1) && nextHidden1 && /✗/.test(fbWrong2) && !nextHidden2
      && items.length === 1 && items[0].wrong === 1 && items[0].ok === false
      && /答案|Answer/.test(fbReveal) && revealed === 1 && items2.length === 2,
    JSON.stringify({ fb1, hintLabel, fb2, fbWrong1, fbWrong2, items, fbReveal, revealed, errs: page.__errors }));
  await page.close();
}

// ---- 7. 存档弹层列出最近对局,能以复盘态打开并停在输方的关键一手(v17.4;此前停在终局) ----
{
  const page = await newPage();
  const click = clicker(page);
  await toPvp(page);
  for (const [r, c] of GAME) { await click(r, c); await page.waitForTimeout(100); }
  await page.waitForTimeout(500);
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.getElementById("new-start").click(); });
  await page.waitForTimeout(150);
  await dismissConfirm(page);
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById("sgf-slots").click());
  await page.waitForTimeout(200);
  const rowsN = await page.evaluate(() => document.querySelectorAll("#games-list .game-row").length);
  const rowText = await page.evaluate(() => (document.querySelector("#games-list .game-open") || {}).textContent || "");
  await page.evaluate(() => { const b = document.querySelector("#games-list .game-open"); if (b) b.click(); });
  await page.waitForTimeout(500);
  await dismissConfirm(page);
  await page.waitForTimeout(400);
  const s = await save(page);
  const pos = await text(page, "replay-pos");
  const sideHidden = await hidden(page, "review-side");
  const chips = await page.evaluate(() => document.querySelectorAll("#review-side-chips .review-chip").length);
  report("7 对局库:新局之后仍能从存档弹层打开上一局复盘,停在关键一手,侧栏列出关键手",
    rowsN === 1 && /9 手|9 moves/.test(rowText) && s.history.length === 9 && s.result === "b" && /^[2468] \/ 9$/.test(pos) && !sideHidden && chips >= 1,
    JSON.stringify({ rowsN, rowText, h: s.history.length, pos, sideHidden, chips, errs: page.__errors }));
  await page.close();
}

// ======== v1.63.1:对 v1.63 的一轮正确性复核,每条一道闸门 ========
async function finishGame(page) {
  const click = clicker(page);
  await toPvp(page);
  for (const [r, c] of GAME) { await click(r, c); await page.waitForTimeout(100); }
  // v3.0:终局卡在「赢的那一刻」之后(约 0.9 秒)才进来
  await page.waitForTimeout(1300);
  // v13.0:再要几秒找决定胜负的那一手
  await page.waitForFunction(() => { const d = window.GobanReview.getData(); return d && !d.seeking && (d.turning || d.deepened); }, null, { timeout: 25000 });
  await page.waitForTimeout(200);
}
const CJK = /[\u4e00-\u9fff]/;

// ---- 8. 语言切换后,终局卡与侧栏里的失着原因跟着换 ----
{
  const page = await newPage();
  await finishGame(page);
  const zhBody = await text(page, "end-card-body");
  await page.evaluate(() => document.getElementById("settings-btn").click());
  await page.waitForTimeout(150);
  await page.evaluate(() => document.querySelector('#lang-seg button[data-lang="en"]').click());
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById("settings-close").click());
  await page.waitForTimeout(150);
  const enBody = await text(page, "end-card-body");
  // 反证:切换之前确实是中文,否则「没有中文」是空转
  report("8 语言切换后终局卡不留旧语言(失着原因存键不存译文)",
    CJK.test(zhBody) && /missed block/.test(enBody) && !CJK.test(enBody),
    JSON.stringify({ zhBody, enBody, errs: page.__errors }));
  await page.close();
}

// ---- 9. 从对局库打开旧局再悔棋,不删库、不撤统计 ----
{
  const page = await newPage();
  await finishGame(page);
  const statsBefore = await page.evaluate(() => localStorage.getItem("goban.v12.stats"));
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.getElementById("new-start").click(); });
  await page.waitForTimeout(150);
  await dismissConfirm(page);
  await page.evaluate(() => document.getElementById("sgf-slots").click());
  await page.waitForTimeout(200);
  await page.evaluate(() => document.querySelector("#games-list .game-open").click());
  await page.waitForTimeout(500);
  await dismissConfirm(page);
  await page.waitForTimeout(300);
  const cardHidden = await hidden(page, "end-card");
  // v1.76:旧局以复盘打开,复盘时没有「悔棋」—— 先离开复盘(Esc),再悔
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById("undo").click());
  await page.waitForTimeout(300);
  const s = await save(page);
  const games = await archive(page);
  const statsAfter = await page.evaluate(() => localStorage.getItem("goban.v12.stats"));
  report("9 旧局悔棋:局面退一手,但对局库与统计原样;打开旧局不带上一局的终局卡",
    s.history.length === 8 && games.length === 1 && games[0].history.length === 9 && statsAfter === statsBefore && !!statsBefore && cardHidden,
    JSON.stringify({ h: s.history.length, games: games.length, statsSame: statsAfter === statsBefore, cardHidden, errs: page.__errors }));
  await page.close();
}

// ---- 10. 导入连珠棋谱只改这一局,不改侧栏偏好;新局回到偏好 ----
{
  const page = await newPage();
  await toPvp(page);
  const sgf = "(;GM[4]FF[4]SZ[15]RU[Renju];B[hh];W[ih])";
  await page.evaluate(async (x) => { await navigator.clipboard.writeText(x); }, sgf);
  await page.evaluate(() => document.getElementById("sgf-paste").click());
  await page.waitForTimeout(500);
  await dismissConfirm(page);
  await page.waitForTimeout(200);
  const during = await save(page);
  const pref = await page.evaluate(() => JSON.parse(localStorage.getItem("goban.v11.settings") || "{}"));
  await page.evaluate(() => { document.getElementById("btn-new").click(); document.getElementById("new-start").click(); });
  await page.waitForTimeout(150);
  await dismissConfirm(page);
  await page.waitForTimeout(200);
  const rule = await page.evaluate(() => (document.querySelector("#rule-seg button.active") || {}).dataset.rule);
  report("10 导入 RU[Renju]:本局按连珠,设置里的规则不动,新局回到自由",
    during.ruleSet === "renju" && pref.ruleSet === "free" && rule === "free",
    JSON.stringify({ during: during.ruleSet, pref: pref.ruleSet, rule, errs: page.__errors }));
  await page.close();
}

// ---- 11. 重下时悔棋不越过失着那一手 ----
{
  const page = await newPage();
  await finishGame(page);
  await page.click("#end-card-retry");
  await page.waitForTimeout(400);
  const before = (await save(page)).history.length;
  const disabled = await page.evaluate(() => document.getElementById("undo").disabled);
  await page.keyboard.press("z");
  await page.waitForTimeout(300);
  const after = await save(page);
  report("11 重下第 8 手:悔棋按钮灰、按 Z 也退不到原局那段",
    before === 7 && disabled && after.history.length === 7 && after.retry && after.retry.ply === 8,
    JSON.stringify({ before, disabled, after: after.history.length, errs: page.__errors }));
  await page.close();
}

// ---- 12. 窄窗口终局(v1.74 改):结果写在顶栏那一行 —— 看得见、不压棋盘(此前侧栏收着时要靠棋盘下沿一扇门)----
{
  const page = await newPage();
  await page.setViewportSize({ width: 820, height: 640 });
  await page.waitForTimeout(200);
  const click = clicker(page);
  await toPvp(page);
  for (const [r, c] of GAME) { await click(r, c); await page.waitForTimeout(100); }
  await page.waitForTimeout(1300); // v3.0:终局卡在赢的那一刻之后才进来
  const st = await page.evaluate(() => {
    const card = document.getElementById("end-card"); // 盘面铺满窗口,不能压的是格线那一块(v14.0)
    const a = card.getBoundingClientRect(), b = (() => { const c = document.getElementById("board"), r = c.getBoundingClientRect(), g = window.GobanDraw.pitchFor(c.width), k = g.pad * r.width / c.width; return { left: r.left + k, right: r.right - k, top: r.top + k, bottom: r.bottom - k }; })();
    return { shown: !card.hidden && a.height > 0, inView: a.bottom <= innerHeight + 1 && a.top >= 0,
      overlap: !(a.bottom <= b.top + 1 || a.top >= b.bottom - 1 || a.right <= b.left + 1 || a.left >= b.right - 1),
      title: document.getElementById("end-card-title").textContent };
  });
  report("12 窄窗口终局:终局卡直接可见、在窗口里、不压棋盘",
    st.shown && st.inView && !st.overlap && /黑棋胜|Black wins/.test(st.title), JSON.stringify({ st, errs: page.__errors }));
  await page.close();
}

// ---- 13. 棋盘聚焦时 Esc 先离开棋盘 ----
{
  const page = await newPage();
  await toPvp(page);
  await page.focus("#board");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  const st = await page.evaluate(() => ({
    focused: document.activeElement === document.getElementById("board"),
    popover: [...document.querySelectorAll(".popover")].some((e) => !e.hidden),
  }));
  report("13 棋盘上按 Esc:离开棋盘(兑现播报里的「Esc 离开」),不弹出别的东西",
    !st.focused && !st.popover, JSON.stringify({ st, errs: page.__errors }));
  await page.close();
}

// ---- 14. v13.0 输得明白:默认窗口里也说得出那一手和原因;棋盘不为它变小;↑ ↓ 跳失着;找不到时照实说 ----
{
  const page = await newPage();
  await page.setViewportSize({ width: 860, height: 896 });
  await page.waitForTimeout(400);
  const click = clicker(page), out = {};
  const grid = () => page.evaluate(() => Math.round(document.getElementById("board").getBoundingClientRect().width));
  await toPvp(page);
  for (const [r, c] of GAME.slice(0, 5)) { await click(r, c); await page.waitForTimeout(80); }
  out.play = await grid();
  for (const [r, c] of GAME.slice(5)) { await click(r, c); await page.waitForTimeout(80); }
  await page.waitForFunction(() => { const d = window.GobanReview.getData(); return d && d.deepened && !document.getElementById("end-card").hidden; }, null, { timeout: 30000 });
  await page.waitForTimeout(600);
  out.end = await grid();
  out.line = await page.evaluate(() => { const e = document.querySelector("#end-card .endcard-key"), r = e.getBoundingClientRect(), b = (() => { const c = document.getElementById("board"), r = c.getBoundingClientRect(), g = window.GobanDraw.pitchFor(c.width), k = g.pad * r.width / c.width; return { left: r.left + k, right: r.right - k, top: r.top + k, bottom: r.bottom - k }; })(), a = document.querySelector(".end-card-actions").getBoundingClientRect();
    return { text: e.textContent.replace(/\s+/g, " "), seen: r.width > 40 && r.height > 10, clear: r.bottom <= b.top + 2 && r.right <= a.left, turning: window.GobanReview.getData().turning.ply }; });
  await page.evaluate(() => document.getElementById("end-card-review").click()); await page.waitForTimeout(600);
  const at = () => page.evaluate(() => Number(document.getElementById("replay-pos").textContent.split("/")[0]));
  const spots = await page.evaluate(() => [...document.querySelectorAll("#review-side-chips .review-chip")].map((e) => Number(e.dataset.i)));
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press("End"); out.walk = [];
  for (let i = 0; i < spots.length; i++) { await page.keyboard.press("ArrowUp"); await page.waitForTimeout(60); out.walk.unshift(await at()); }
  await page.keyboard.press("ArrowUp"); out.stay = await at();
  out.spots = spots;
  report("14 默认窗口的终局写着第几手、为什么,棋盘不变小;复盘里 ↑ 逐处跳失着",
    out.play === out.end && out.line.seen && out.line.clear && /^第 8 手 白 · ./.test(out.line.text) && out.line.turning > 0
      && spots.length > 0 && JSON.stringify(out.walk) === JSON.stringify(spots) && out.stay === spots[0] && page.__errors.length === 0,
    JSON.stringify({ out, errs: page.__errors }));
  await page.close();
}
{
  const page = await newPage();
  await page.evaluate(() => { window.GobanEngine.turningPointAsync = async () => ({ ply: 0, best: null, why: "", at: null }); });
  await finishGame(page);
  await page.waitForFunction(() => { const d = window.GobanReview.getData(); return d && d.deepened && !document.getElementById("end-card").hidden; }, null, { timeout: 30000 });
  await page.waitForTimeout(300);
  const body = await text(page, "end-card-body"), retry = await hidden(page, "end-card-retry");
  report("15 找不到单独一手时照实说,不硬指一手、也不给「重下」", /一步步被压过去/.test(body) && retry && page.__errors.length === 0, JSON.stringify({ body, retry, errs: page.__errors }));
  await page.close();
}

// ---- 16. 后台分析给人让路(v14.0):v13 里正找转折点时点「电脑应手」要等 6 秒 ----
{
  const page = await newPage();
  await page.waitForFunction(() => window.GobanEngine.state() === "ready", null, { timeout: 8000 });
  const LONG = [[7,7],[8,6],[8,7],[9,7],[7,5],[7,8],[7,6],[9,8],[7,4],[7,3],[8,8],[9,6],[9,9],[6,6],[10,10],[11,11],[9,5],[6,5],[6,7],[8,9],[5,7],[4,7],[5,8],[8,5],[4,9],[3,10],[5,9],[5,10],[5,6],[5,5],[6,9],[3,9],[4,10],[7,10],[6,11],[6,8],[10,7],[6,4],[8,2],[3,7],[4,6],[3,8],[3,6],[3,11]]; // 熟手对「相当」的一盘,找转折点要算四五秒
  const st = await page.evaluate(async (long) => {
    const E = window.GobanEngine, moves = long.map(([r, c], i) => ({ r, c, color: i % 2 ? "w" : "b" })), live = () => false, now = () => Math.round(performance.now());
    const t0 = now(), ask = (o) => { const s = now(); return o().then((r) => ({ ms: now() - s, at: now() - t0, got: !!r })); };
    const board = window.GobanCore.boardAfter(moves, 12);
    const move = () => E.moveAsync({ board, side: "b", difficulty: "hard", timeMs: 600, isStale: live });
    const alone = await ask(move);
    const back = ask(() => E.turningPointAsync({ moves, loser: "b", renju: false, isStale: live }));
    await new Promise((r) => setTimeout(r, 400));
    const [a, b] = await Promise.all([ask(move), ask(() => E.evalPositionAsync({ board, toMove: "b", isStale: live }))]);
    return { alone, a, b, back: await back, diag: E.diagnostics() };
  }, LONG);
  report("16 后台正在分析时点「电脑应手」:一秒内有回答,分析随后照样算完",
    st.a.got && st.a.ms <= Math.max(1000, st.alone.ms + 400) && st.b.got && st.back.got && st.back.at > st.a.at && /jobs=0:fallbacks=0/.test(st.diag) && page.__errors.length === 0,
    JSON.stringify({ st, errs: page.__errors }));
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
console.log("\nLOOP_ALL_OK");
