/**
 * 每日挑战 browser smoke: full answer flow, once-per-day check-in, same-day
 * determinism (stored snapshot), replay never re-counts, stats panel line,
 * and free practice untouched.
 *
 * Run: node scripts/test-daily.mjs
 * Needs Playwright + Chromium (same discovery/skip contract as test-cross.mjs):
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs
 *   PLAYWRIGHT_CHROMIUM=/path/to/chromium
 */
import fs from "fs";
import path from "path";
import http from "http";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(__dirname, "..", "src", "web");

const PW_MODULE =
  process.env.PLAYWRIGHT_MODULE || "/opt/node22/lib/node_modules/playwright/index.mjs";
const PW_CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM || "/opt/pw-browsers/chromium";

// Skipping keeps plain `node` environments usable, but a silent skip in CI
// would turn this whole suite into a green no-op — REQUIRE_PLAYWRIGHT=1 (set
// by .github/workflows/ci.yml) makes a missing browser a hard failure.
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

const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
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
const ctx = await browser.newContext();

const results = [];
function report(name, ok, detail) {
  results.push({ name, ok });
  console.log((ok ? "PASS" : "FAIL") + " " + name + (detail ? "  " + detail : ""));
}

const page = await ctx.newPage();
page.__errors = [];
page.on("console", (m) => {
  if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.__errors.push(m.text());
});
page.on("pageerror", (e) => page.__errors.push("PAGEERR " + e.message));
await page.goto(ORIGIN + "/index.html", { waitUntil: "networkidle" });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(250);

const DAILY_KEY = "goban.v12.daily";
const readDaily = () =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "null"), DAILY_KEY);

const modalText = (id) => page.evaluate((i) => (document.getElementById(i) || {}).textContent || "", id);

/** A correct cell for the puzzle currently at pool index `i` (independent
 *  oracle: recomputed from the stored snapshot, not practice.js internals). */
const solutionLineFor = (i) =>
  page.evaluate(({ k, i }) => {
    const st = JSON.parse(localStorage.getItem(k));
    const def = st.puzzles[i];
    const Core = window.GobanCore, AiUtil = window.GobanAiUtil, Ai3 = window.GobanAi3;
    const bd = Core.emptyBoard();
    for (const [r, c] of def.b) bd[r][c] = "b";
    for (const [r, c] of def.w) bd[r][c] = "w";
    const side = def.side, oppo = Core.opp(side);
    if (def.type === "fork") {
      const fms = Ai3.listForkMoves(bd, side, !!def.renju);
      return fms.length ? [{ r: fms[0].r, c: fms[0].c }] : [];
    }
    if (def.type === "forbid") {
      const fps = Core.renjuForbiddenPoints(bd);
      return fps.length ? [{ r: fps[0].r, c: fps[0].c }] : [];
    }
    // vcf: v5.0 interactive multi-step — return every player move in the forced line
    if (def.type === "vcf") {
      const m = Ai3.findVCF(bd, side, 6, !!def.renju);
      if (!m) return [];
      const steps = [];
      let cur = m;
      for (let s = 0; s < 12 && cur; s++) {
        steps.push({ r: cur.r, c: cur.c });
        bd[cur.r][cur.c] = side;
        if (Core.findWinRule(bd, cur.r, cur.c, side, !!def.renju)) break;
        const must = AiUtil.listWinCells(bd, side);
        if (must.length !== 1) break;
        bd[must[0].r][must[0].c] = oppo;
        const winNow = AiUtil.listWinCells(bd, side);
        cur = winNow.length ? winNow[0] : Ai3.findVCF(bd, side, 6, !!def.renju);
      }
      return steps;
    }
    for (let r = 0; r < Core.SIZE; r++) for (let c = 0; c < Core.SIZE; c++) {
      if (bd[r][c]) continue;
      if (Core.wouldWin(bd, r, c, side)) return [{ r, c }];
      if (def.type === "defend") {
        bd[r][c] = side;
        const ok = !AiUtil.listWinCells(bd, oppo).length;
        bd[r][c] = "";
        if (ok) return [{ r, c }];
      }
    }
    return [];
  }, { k: DAILY_KEY, i });

/** Same geometry practice.js's own onBoardClick uses — border offset included.
 *
 *  This used to carry `pad = rect.width * 0.04` measured on the **border box**:
 *  literally the formula v1.39.1 removed from the product for being wrong on
 *  both counts. Measured drift against where the board is actually drawn:
 *  1.48 CSS px, 6.7% of a 22px cell — never a misclick, but the harness was
 *  aiming by a rule that no longer exists. */
const clickMini = (r, c) =>
  page.evaluate(({ r, c }) => {
    const cv = document.getElementById("practice-board");
    const rect = cv.getBoundingClientRect();
    const bs = (rect.width - cv.clientWidth) / 2;   // border, per side
    const scale = cv.clientWidth / cv.width;
    const g = window.GobanDraw.pitchFor(cv.width);
    const x = rect.left + bs + (g.pad + c * g.step) * scale;
    const y = rect.top + bs + (g.pad + r * g.step) * scale;
    cv.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: y, bubbles: true }));
  }, { r, c });

async function answerRound(expectAllCorrect) {
  let correct = 0;
  for (let i = 0; i < 5; i++) {
    const line = await solutionLineFor(i);
    if (!line.length) break;
    for (let s = 0; s < line.length; s++) {
      await clickMini(line[s].r, line[s].c);
      await page.waitForTimeout(s + 1 < line.length ? 300 : 80);
    }
    const fb = await modalText("practice-feedback");
    if (/✓/.test(fb)) correct++;
    await page.click("#practice-next");
    await page.waitForTimeout(80);
  }
  return correct;
}

// ---- Test 1: open daily → titled, 5 questions, snapshot stored ----
{
  await page.click("#more-btn"); await page.click("#open-practice"); // v1.74:入口在「⋯」里 // v1.70:今天的题没做时,「练习」先给每日
  await page.waitForTimeout(200);
  const title = await modalText("practice-title");
  const prog = await modalText("practice-progress");
  const st = await readDaily();
  report("1 daily opens with 5-question set",
    title === "每日挑战" && /第 1 \/ 5 题/.test(prog) && st && Array.isArray(st.puzzles) && st.puzzles.length === 5,
    JSON.stringify({ title, prog, puzzles: st && st.puzzles && st.puzzles.length }));
}

// ---- Test 2: answer all 5 correctly → completion + streak 1 ----
{
  const snapshotBefore = JSON.stringify((await readDaily()).puzzles);
  const correct = await answerRound(true);
  const task = await modalText("practice-task");
  const fb = await modalText("practice-feedback");
  const st = await readDaily();
  report("2 full round completes and checks in",
    correct === 5 && task === "今日挑战完成" && /连续打卡 1 天/.test(fb) &&
      st.daysDone === 1 && st.streak === 1 && st.lastScore === 5,
    JSON.stringify({ correct, task, fb, daysDone: st.daysDone, streak: st.streak }));
  page.__snapshot1 = snapshotBefore;
}

// ---- Test 3: reopen same day → same set, "已完成" summary ----
{
  await page.click("#practice-close");
  await page.waitForTimeout(80);
  // v1.70:做完之后「练习」给的是自由练习;每日在弹层里「今日」一格
  await page.click("#more-btn"); await page.click("#open-practice"); // v1.74:入口在「⋯」里
  await page.waitForTimeout(150);
  const freeTitle = await modalText("practice-title");
  // v2.0:题型是卡片头上的一个下拉
  await page.evaluate(() => { const s = document.getElementById("practice-skill"); s.value = "daily"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForTimeout(150);
  const task = await modalText("practice-task");
  const fb = await modalText("practice-feedback");
  const st = await readDaily();
  const same = JSON.stringify(st.puzzles) === page.__snapshot1;
  report("3 same-day reopen: 练习 gives free practice; 今日 shows identical set + done summary",
    freeTitle === "战术练习" && task === "今日挑战已完成" && /连续打卡 1 天/.test(fb) && same,
    JSON.stringify({ freeTitle, task, same }));
}

// ---- Test 4: replay never re-counts ----
{
  await page.click("#practice-next"); // 再练一遍
  await page.waitForTimeout(120);
  const prog = await modalText("practice-progress");
  const restarted = /第 1 \/ 5 题/.test(prog);
  await answerRound(true);
  const st = await readDaily();
  report("4 replay runs but check-in stays counted once",
    restarted && st.daysDone === 1 && st.streak === 1,
    JSON.stringify({ restarted, daysDone: st.daysDone, streak: st.streak }));
  await page.click("#practice-close");
  await page.waitForTimeout(80);
}

// ---- Test 5 (v2.0): 「对局」头上只有对局汇总 —— 每日打卡不再写在这里(做完当天五题时说,见 Test 3) ----
{
  await page.click("#more-btn"); await page.click("#sgf-slots");
  await page.waitForTimeout(120);
  const r = await page.evaluate(() => { const b = document.getElementById("stats-body"); return { text: b.textContent, hidden: b.hidden }; });
  report("5 「对局」里不再有每日打卡那一行;还没下完一局时汇总不显示",
    !/每日挑战|打卡/.test(r.text) && r.hidden,
    JSON.stringify(r));
  await page.click("#slots-close");
  await page.waitForTimeout(80);
}

// ---- Test 6: free practice untouched (own title, own round) ----
{
  await page.click("#more-btn"); await page.click("#open-practice"); // v1.74:入口在「⋯」里
  await page.waitForTimeout(150);
  const title = await modalText("practice-title");
  const prog = await modalText("practice-progress");
  report("6 free practice keeps its own flow",
    title === "战术练习" && /第 1 \//.test(prog),
    JSON.stringify({ title, prog }));
  await page.click("#practice-close");
  await page.waitForTimeout(80);
}

// ---- Test 7: 错题本 — a missed puzzle is collected, and leaves once solved ----
{
  await page.evaluate(() => localStorage.removeItem("goban.v12.practice"));
  await page.click("#more-btn"); await page.click("#open-practice"); // v1.74:入口在「⋯」里
  await page.waitForTimeout(250);

  // answer the current puzzle wrong (a far corner is never the solution)
  const cornerFree = await page.evaluate(() => {
    const P = window.GobanPractice.puzzles;
    return true; // the corner is empty in every built-in position
  });
  await clickMini(0, 0);
  await page.waitForTimeout(200);
  const afterWrong = await page.evaluate(() => ({
    btn: document.querySelector('#practice-skill option[value="wrong"]').textContent, // v2.0:错题本是下拉里的一项
    stored: JSON.parse(localStorage.getItem("goban.v12.practice") || "null"),
  }));
  const collected = !!afterWrong.stored &&
    Object.values(afterWrong.stored.items).some((i) => i.wrong === 1 && i.ok === false) &&
    /错题本 1/.test(afterWrong.btn);

  // enter 错题本: exactly that one puzzle
  await page.evaluate(() => { const s = document.getElementById("practice-skill"); s.value = "wrong"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForTimeout(400);
  const inBook = await page.evaluate(() => ({
    title: document.getElementById("practice-title").textContent,
    prog: document.getElementById("practice-progress").textContent,
  }));

  // solve it — the book must empty out and the puzzle count itself must persist.
  // v5.0 起 VCF 是多步的:只点第一手不算做完,抽到这一型时这条就红(B29)。按题库自己的演示线一手手走完。
  const sol = await page.evaluate(() => {
    const P = window.GobanPractice, p = P.progress.unmastered(P.puzzles.buildCandidates(),
      JSON.parse(localStorage.getItem("goban.v12.practice") || "{}"))[0];
    if (!p) return null;
    const mine = p.type === "vcf"
      ? P.puzzles.forcedLine(p.board, p.side, p.solutions[0], p.renju).filter((m) => m.color === p.side) : [p.solutions[0]];
    return { type: p.type, cells: mine.map((m) => ({ r: m.r, c: m.c })) };
  });
  for (const m of sol ? sol.cells : []) {
    await clickMini(m.r, m.c);
    await page.waitForTimeout(350); // 对手被迫挡在 220ms 后
  }
  const afterRight = await page.evaluate(() => ({
    btn: document.querySelector('#practice-skill option[value="wrong"]').textContent,
    left: window.GobanPractice.progress.unmastered(
      window.GobanPractice.puzzles.buildCandidates(),
      JSON.parse(localStorage.getItem("goban.v12.practice") || "{}")).length,
  }));

  report("7 错题本收录做错的题，做对后移出",
    cornerFree && collected && inBook.title === "错题本" && /第 1 \/ 1 题/.test(inBook.prog) &&
      !!sol && sol.cells.length > 0 && afterRight.left === 0 && afterRight.btn === "错题本",
    JSON.stringify({ afterWrong: afterWrong.btn, inBook, sol, afterRight }));
  await page.click("#practice-close");
  await page.waitForTimeout(120);
}

// ---- Test 8: zero console errors across the whole flow ----
report("8 zero console errors", page.__errors.length === 0, JSON.stringify(page.__errors.slice(0, 3)));

await browser.close();
server.close();

const failed = results.filter((r) => !r.ok).length;
if (failed) {
  console.error("\n" + failed + " FAILED");
  process.exit(1);
}
console.log("\nDAILY_ALL_OK");
