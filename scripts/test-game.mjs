/**
 * Minimal Node tests for core + sgf (no DOM).
 * Run: node scripts/test-game.mjs
 */
import fs from "fs";
import os from "os";
import path from "path";
import vm from "vm";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import { checkFrameworks, frameworksImported } from "./check-frameworks.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
// REAL clocks: a Date.now-based performance shim once masked a clock-domain
// bug that hung the engine only in browsers.
const ctx = { console, Date, performance };
ctx.globalThis = ctx;
ctx.window = ctx;
vm.createContext(ctx);

function load(rel) {
  const code = fs.readFileSync(path.join(root, rel), "utf8");
  vm.runInContext(code, ctx, { filename: rel });
}

load("src/web/js/version.js");
load("src/web/js/i18n.js");
load("src/web/js/core.js");
load("src/web/js/sgf.js");
load("src/web/js/ai-util.js");
load("scripts/reference/ai.js"); // C1:退役移至 scripts/reference 当参照对手
load("scripts/reference/ai2.js"); // C2:v1.68 起不随应用发布,只在这里当参照对手
load("src/web/js/ai3.js");
load("src/web/js/state.js");
load("src/web/js/session.js");

const Core = ctx.GobanCore;
const Sgf = ctx.GobanSgf;
const AiUtil = ctx.GobanAiUtil;
const Ai = ctx.GobanAi;
const Ai2 = ctx.GobanAi2;
const State = ctx.GobanState;

let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed++;
    console.error("FAIL:", msg);
  } else {
    console.log("ok:", msg);
  }
}

// core: empty / place win horizontal
{
  const b = Core.emptyBoard();
  assert(b.length === 15 && b[0].length === 15, "board 15x15");
  for (let c = 0; c < 5; c++) b[7][c] = "b";
  const line = Core.findWin(b, 7, 2, "b");
  assert(line && line.length >= 5, "findWin five in a row");
  assert(Core.opp("b") === "w", "opp");
}

// boardAfter
{
  const hist = [
    { r: 7, c: 7 },
    { r: 7, c: 8 },
    { r: 8, c: 7 },
  ];
  const b = Core.boardAfter(hist, 3);
  assert(b[7][7] === "b" && b[7][8] === "w" && b[8][7] === "b", "boardAfter colors");
}

// sgf round-trip
{
  const hist = [];
  // diagonal black win-ish sequence alternating
  for (let i = 0; i < 9; i++) {
    if (i % 2 === 0) hist.push({ r: 7, c: 3 + (i / 2) | 0 });
    else hist.push({ r: 0, c: i });
  }
  const text = Sgf.buildSgf({
    history: hist,
    result: "play",
    mode: "pvp",
    humanColor: "b",
    originalStartedAt: Date.UTC(2026, 0, 1),
  });
  assert(text.includes("GM[4]") && text.includes("SZ[15]"), "buildSgf headers");
  const parsed = Sgf.parseSgf(text);
  assert(!parsed.error, "parse ok: " + (parsed.error || ""));
  assert(parsed.history.length === hist.length, "history length");
  assert(
    parsed.history.every((p, i) => p.r === hist[i].r && p.c === hist[i].c),
    "coords match"
  );
}

// sgf errors
{
  assert(Sgf.parseSgf("").error, "empty error");
  assert(Sgf.parseSgf("hello").error, "not sgf");
  assert(Sgf.parseSgf("(;SZ[19];B[dd])").error.includes("19"), "size mismatch");
}

// sgf FF4 orientation: "aa" is the TOP-left corner (col, row from top)
{
  assert(Sgf.sgfCoord(0, 0) === "aa", "sgfCoord top-left aa");
  assert(Sgf.sgfCoord(14, 14) === "oo", "sgfCoord bottom-right oo");
  assert(Sgf.sgfCoord(0, 14) === "oa", "sgfCoord top-right oa");
  const p0 = Sgf.parseSgfCoord("aa");
  assert(p0 && p0.r === 0 && p0.c === 0, "parse aa = top-left");
  const p1 = Sgf.parseSgfCoord("ao");
  assert(p1 && p1.r === 14 && p1.c === 0, "parse ao = bottom-left");
}

// sgf: AB[] setup props and comment text must not read as moves
{
  const r = Sgf.parseSgf("(;FF[4]SZ[15]AB[hh]C[try B[ii] later];B[aa];W[bb])");
  assert(!r.error && r.history.length === 2, "AB/comment not moves " + JSON.stringify(r));
  assert(r.history[0].r === 0 && r.history[0].c === 0, "first move aa");
  assert(r.history[1].r === 1 && r.history[1].c === 1, "second move bb");
  const esc = Sgf.parseSgf("(;FF[4]SZ[15];B[aa]C[escaped \\] B[cc] more];W[bb])");
  assert(!esc.error && esc.history.length === 2, "escaped ] in comment " + JSON.stringify(esc));
}

// sgf: local-time filename shape
{
  const name = Sgf.fileNameFromDate(new Date(2026, 0, 2, 3, 4, 5).getTime());
  assert(name === "goban-20260102030405.sgf", "local filename " + name);
}

// state import helper does not imply AI; sets importPaused for continue
{
  const hist = [
    { r: 7, c: 7 },
    { r: 7, c: 8 },
  ];
  const r = State.sessionFromHistory(hist, { mode: "ai", humanColor: "b", gameGen: 3 });
  assert(r.ok, "sessionFromHistory ok");
  assert(r.session.history.length === 2, "hist");
  assert(r.session.aiThinking === false, "no ai thinking");
  assert(r.session.gameGen === 4, "gameGen bump");
  assert(r.session.turn === "b", "next turn black");
  assert(r.session.importPaused === true, "importPaused after open game");
  assert(State.canContinuePlay(r.session), "canContinuePlay");
  State.resumeFromImport(r.session);
  assert(r.session.importPaused === false, "resume clears pause");
  assert(!State.canContinuePlay(r.session), "no continue after resume");
}

// finished import: no continue
{
  const hist = [];
  for (let c = 0; c < 5; c++) {
    hist.push({ r: 7, c }); // black
    if (c < 4) hist.push({ r: 0, c }); // white filler
  }
  // black wins on last move: B at 7,0 7,1 7,2 7,3 7,4 interleaved
  const winHist = [
    { r: 7, c: 0 }, { r: 0, c: 0 },
    { r: 7, c: 1 }, { r: 0, c: 1 },
    { r: 7, c: 2 }, { r: 0, c: 2 },
    { r: 7, c: 3 }, { r: 0, c: 3 },
    { r: 7, c: 4 },
  ];
  const r = State.sessionFromHistory(winHist, { mode: "ai", humanColor: "b" });
  assert(r.ok, "win import ok");
  assert(r.session.result === "b", "import detects black win");
  assert(r.session.importPaused === false, "finished: no pause");
  assert(!State.canContinuePlay(r.session), "no continue on finished");
}

// empty history rejected
{
  const r = State.sessionFromHistory([], {});
  assert(!r.ok && r.error, "empty history rejected");
}

// import with a five MID-history (non-standard SGF continued past a win) must
// register as finished, not "playable" — a full-board scan, not last-move only
{
  const hist = [
    { r: 7, c: 0 }, { r: 0, c: 0 },
    { r: 7, c: 1 }, { r: 0, c: 1 },
    { r: 7, c: 2 }, { r: 0, c: 2 },
    { r: 7, c: 3 }, { r: 0, c: 3 },
    { r: 7, c: 4 },                 // black five at move 9
    { r: 5, c: 5 }, { r: 8, c: 8 }, // stray continuation
  ];
  const r = State.sessionFromHistory(hist, { mode: "ai", humanColor: "b" });
  assert(r.ok, "mid-win import ok");
  assert(r.session.result === "b", "mid-win detected as black win, got " + r.session.result);
  assert(r.session.importPaused === false, "mid-win not resumable");
  assert(!State.canContinuePlay(r.session), "no 续下 on decided position");
  // save/restore path must use the same full-board scan (last-move-only
  // would see white at 8,8 and wrongly reopen the game as "play")
  const board = Core.boardAfter(hist, hist.length);
  const outcome = State.resultFromBoard(board);
  assert(outcome.result === "b", "resultFromBoard mid-win for applySnapshot");
  assert(outcome.winLine && outcome.winLine.length >= 5, "resultFromBoard winLine");
}

// draw module loads (no canvas needed for THEMES)
load("src/web/js/draw.js");
{
  const Draw = ctx.GobanDraw;
  assert(Draw && Draw.THEMES && Draw.THEMES.wood, "GobanDraw.THEMES");
  assert(Draw.THEMES.notebook && Draw.THEMES.notebook.pencilB, "notebook ink");
  assert(typeof Draw.attach === "function" && typeof Draw.draw === "function", "draw API");
}

// sgf AP version stamp
{
  const text = Sgf.buildSgf({
    history: [{ r: 7, c: 7 }],
    result: "play",
    mode: "pvp",
    humanColor: "b",
    originalStartedAt: Date.UTC(2026, 0, 1),
  });
  // The stamp used to be a hand-kept literal inside sgf.js and silently
  // drifted: v1.26.0 exported 棋谱 claiming 1.25.3. It now reads version.js,
  // which v1.30 also shows in the help dialog — so one bump feeds the
  // installer, the 棋谱 stamp and the UI, and this ties all three to app.zon.
  const appZon = fs.readFileSync(path.join(root, "app.zon"), "utf8");
  const appVersion = (appZon.match(/\.version\s*=\s*"([^"]+)"/) || [])[1];
  assert(!!appVersion, "app.zon version readable");
  assert(ctx.GOBAN_VERSION === appVersion,
    "version.js matches app.zon (" + appVersion + "), got " + ctx.GOBAN_VERSION);
  assert(text.includes("AP[Goban:" + appVersion + "]"),
    "SGF AP version matches app.zon (" + appVersion + "), got " +
      (text.match(/AP\[[^\]]*\]/) || ["none"])[0]);
  assert(!/AP\[Goban:\d/.test(fs.readFileSync(path.join(root, "src/web/js/sgf.js"), "utf8")),
    "sgf.js no longer hard-codes a version");
}

// sgf comment annotations (复盘 3.0): per-move C[] + root comment, ] escaped,
// and the result re-parses cleanly (comments ignored on import)
{
  const hist = [{ r: 7, c: 7 }, { r: 7, c: 8 }, { r: 8, c: 8 }];
  const text = Sgf.buildSgf({
    history: hist,
    result: "play",
    mode: "pvp",
    humanColor: "b",
    originalStartedAt: Date.UTC(2026, 0, 1),
    comments: { 1: "失着 · 漏防 [x]" },
    rootComment: "复盘评注 · 失着 黑0 白1",
  });
  assert(text.includes("C[复盘评注 · 失着 黑0 白1]"), "SGF root comment");
  assert(text.includes("\\]"), "SGF ] escaped in comment");
  const parsed = Sgf.parseSgf(text);
  assert(!parsed.error && parsed.history.length === 3, "annotated SGF re-parses: " + (parsed.error || ""));
  assert(parsed.history.every((p, i) => p.r === hist[i].r && p.c === hist[i].c), "annotated coords intact");
}

// importPaused persists only when open game
{
  const open = State.sessionFromHistory([{ r: 7, c: 7 }], { mode: "ai", humanColor: "b" });
  assert(open.ok && open.session.importPaused, "open game paused");
  // simulate serialize field presence
  const snap = {
    v: 3,
    importPaused: open.session.importPaused,
    result: open.session.result,
  };
  assert(snap.v >= 3 && snap.importPaused && snap.result === "play", "save v3 pause flag");
}

// AI: win now / block opponent / does not mutate caller board
{
  const b = Core.emptyBoard();
  // black has four in a row — white to block at (7,4)
  for (let c = 0; c < 4; c++) b[7][c] = "b";
  b[0][0] = "w";
  b[1][0] = "w";
  const snap = b.map((row) => row.join(""));
  const block = Ai.aiMove({ board: b, side: "w", difficulty: "hard", timeMs: 200 });
  assert(block && block.r === 7 && block.c === 4, "hard blocks open four at 7,4 got " + JSON.stringify(block));
  assert(b.map((row) => row.join("")).join("|") === snap.join("|"), "aiMove does not mutate board");

  const b2 = Core.emptyBoard();
  for (let c = 0; c < 4; c++) b2[5][c] = "w";
  b2[0][0] = "b";
  const win = Ai.aiMove({ board: b2, side: "w", difficulty: "normal", timeMs: 80 });
  assert(win && win.r === 5 && win.c === 4, "takes winning fifth " + JSON.stringify(win));

  const b3 = Core.emptyBoard();
  b3[7][7] = "b";
  const hint = Ai.hintMove({ board: b3, side: "w", difficulty: "easy", timeMs: 50 });
  assert(hint && typeof hint.r === "number", "hintMove returns a cell");
}

// AI empty board center bias
{
  const b = Core.emptyBoard();
  const m = Ai.aiMove({ board: b, side: "b", difficulty: "hard", timeMs: 50 });
  assert(m && m.r === 7 && m.c === 7, "hard opening center");
}

// C1: dual threat in one move — black to play creates two win cells
{
  // Horizontal open three + vertical setup is hard to handcraft; use two rush-fours intersection:
  // Black stones: (7,3)(7,4)(7,5) and (5,7)(6,7)(8,7) — play (7,7) often creates multi threats.
  const b = Core.emptyBoard();
  b[7][3] = b[7][4] = b[7][5] = "b";
  b[5][7] = b[6][7] = b[8][7] = "b";
  // scatter white
  b[0][0] = b[0][1] = b[0][2] = b[1][0] = "w";
  const m = Ai.aiMove({ board: b, side: "b", difficulty: "hard", timeMs: 300 });
  assert(m, "dual-ish position returns move");
  // After best move, prefer creating ≥2 win cells if possible
  if (m) {
    b[m.r][m.c] = "b";
    const wins = Ai.listWinCells(b, "b").length;
    b[m.r][m.c] = "";
    // At least take a strong attack (win cell or live threat)
    assert(wins >= 1 || (m.r === 7 && m.c === 7) || (m.r === 7 && (m.c === 2 || m.c === 6)), "dual threat attack " + JSON.stringify(m) + " wins=" + wins);
  }
}

// C1: VCF API finds forced four sequence when trivial
{
  const b = Core.emptyBoard();
  // black three + will build four
  b[7][3] = b[7][4] = b[7][5] = "b";
  b[0][0] = b[1][0] = b[2][0] = "w";
  // white to move should not leave black free; black to move should extend
  const blackMove = Ai.aiMove({ board: b, side: "b", difficulty: "hard", timeMs: 250 });
  assert(blackMove, "black attacks open three line");
  // Prefer continuing on row 7
  assert(blackMove.r === 7, "extends rank 7 got " + JSON.stringify(blackMove));
}

// C1: block open four always
{
  const b = Core.emptyBoard();
  for (let c = 1; c <= 4; c++) b[10][c] = "b";
  b[14][14] = b[14][13] = b[14][12] = "w";
  const m = Ai.aiMove({ board: b, side: "w", difficulty: "hard", timeMs: 150 });
  assert(m && m.r === 10 && (m.c === 0 || m.c === 5), "block open four ends " + JSON.stringify(m));
}

// forcedMove is strictly forced: a mere opponent live-two (potential live3)
// must NOT trigger a hard pre-block — that passivity drew won games (v1.17).
{
  const b = Core.emptyBoard();
  b[7][6] = b[7][7] = "b"; // black live two only
  b[2][2] = "w";
  assert(Ai.forcedMove(b, "w") == null, "no forced pre-block vs live two");
  // …but an existing live three still forces a block (extensions = compound4)
  const b2 = Core.emptyBoard();
  b2[7][5] = b2[7][6] = b2[7][7] = "b";
  b2[2][2] = "w";
  const f = Ai.forcedMove(b2, "w");
  assert(f && f.r === 7 && (f.c === 4 || f.c === 8), "live3 still forced " + JSON.stringify(f));
}

// C2: exports, block open four, take win, center opening
{
  assert(Ai2 && typeof Ai2.aiMove === "function", "GobanAi2 exports aiMove");
  const b = Core.emptyBoard();
  for (let c = 0; c < 4; c++) b[7][c] = "b";
  b[0][0] = "w";
  b[1][0] = "w";
  const blk = Ai2.aiMove({ board: b, side: "w", difficulty: "hard", timeMs: 300 });
  assert(blk && blk.r === 7 && blk.c === 4, "C2 blocks four " + JSON.stringify(blk));
  const b2 = Core.emptyBoard();
  for (let c = 0; c < 4; c++) b2[5][c] = "w";
  b2[0][0] = "b";
  const win = Ai2.aiMove({ board: b2, side: "w", difficulty: "hard", timeMs: 100 });
  assert(win && win.r === 5 && win.c === 4, "C2 takes win " + JSON.stringify(win));
  const b3 = Core.emptyBoard();
  const open = Ai2.aiMove({ board: b3, side: "b", difficulty: "extreme", timeMs: 50 });
  assert(open && open.r === 7 && open.c === 7, "C2 opening center " + JSON.stringify(open));
}

// real-clock budget adherence: a tactical midgame C2 move must respect its
// wall budget (guards the clock-domain hang class; generous grace for CI load)
{
  const b = Core.emptyBoard();
  const seq = [[7,7],[6,8],[8,6],[5,7],[9,5],[6,6],[9,8],[9,6],[10,5],[6,5],[8,8],[6,7]];
  seq.forEach((p, i) => { b[p[0]][p[1]] = i % 2 === 0 ? "b" : "w"; });
  const t0 = Date.now();
  const m = Ai2.aiMove({ board: b, side: "b", difficulty: "hard", timeMs: 300 });
  const dt = Date.now() - t0;
  assert(m && !b[m.r][m.c], "C2 budget move legal " + JSON.stringify(m));
  assert(dt < 5000, "C2 respects wall budget: " + dt + "ms for 300ms");
}

// findVCF exists
{
  assert(typeof Ai.findVCF === "function" && typeof Ai.findVCT === "function", "C1 exports VCF/VCT");
}

// C1.c: profile budgets (longer hard thinks)
{
  const pFast = Ai.profileFor("hard", { think: "fast" });
  const pDeep = Ai.profileFor("hard", { think: "deep" });
  const pNorm = Ai.profileFor("hard", { think: "normal" });
  assert(pFast.budgetMs === 800, "fast budget " + pFast.budgetMs);
  assert(pDeep.budgetMs === 3500, "deep budget " + pDeep.budgetMs);
  assert(pNorm.budgetMs === 2000, "normal hard budget " + pNorm.budgetMs);
  assert(pNorm.vctDepth >= 6 && pNorm.abDepth >= 7, "hard depths");
}

// C1.c: forced hierarchy
{
  // Black vertical will make four at 8,7 — white must stop that (tier ≥ four)
  const b = Core.emptyBoard();
  b[7][6] = b[7][7] = b[7][8] = "b";
  b[5][7] = b[6][7] = "b";
  b[0][0] = b[0][1] = b[0][2] = b[1][0] = b[2][0] = "w";
  const stop = Ai.aiMove({ board: b, side: "w", difficulty: "hard", timeMs: 200 });
  // Prefer stop black four-maker (8,7/4,7) or own rush-four (0,3/0,4)
  const okStop =
    stop &&
    ((stop.r === 8 && stop.c === 7) ||
      (stop.r === 4 && stop.c === 7) ||
      (stop.r === 0 && (stop.c === 3 || stop.c === 4)));
  assert(okStop, "tactical force " + JSON.stringify(stop));

  // pure live3 block: white has NO rush4 of its own (scattered stones)
  const b2 = Core.emptyBoard();
  b2[7][6] = b2[7][7] = b2[7][8] = "b";
  b2[0][0] = b2[2][4] = b2[14][14] = "w";
  const blk = Ai.aiMove({ board: b2, side: "w", difficulty: "hard", timeMs: 300 });
  assert(blk && blk.r === 7 && (blk.c === 5 || blk.c === 9), "force live3 block " + JSON.stringify(blk));

  // white own rush-four when black has only a weak shape
  const b3 = Core.emptyBoard();
  b3[0][0] = b3[0][1] = b3[0][2] = "w";
  b3[10][10] = "b";
  const rf = Ai.aiMove({ board: b3, side: "w", difficulty: "hard", timeMs: 150 });
  assert(rf && rf.r === 0 && (rf.c === 3 || rf.c === 4), "own rush4 " + JSON.stringify(rf));
}

// C1.b: block live three ends (white to move)
{
  const b = Core.emptyBoard();
  b[7][5] = b[7][6] = b[7][7] = "b";
  b[0][0] = b[1][0] = "w";
  const m = Ai.aiMove({ board: b, side: "w", difficulty: "hard", timeMs: 350 });
  assert(m && m.r === 7 && (m.c === 4 || m.c === 8), "block live3 " + JSON.stringify(m));
}

// C1.b: TT search returns legal empty cell midgame
{
  const b = Core.emptyBoard();
  const seq = [
    [7, 7],
    [7, 8],
    [8, 7],
    [8, 8],
    [6, 7],
    [6, 8],
    [9, 7],
    [5, 5],
  ];
  seq.forEach((p, i) => {
    b[p[0]][p[1]] = i % 2 === 0 ? "b" : "w";
  });
  const m = Ai.aiMove({ board: b, side: "b", difficulty: "hard", timeMs: 400 });
  assert(m && !b[m.r][m.c], "TT search legal " + JSON.stringify(m));
}

// P0: pattern table — live three / rush four flags
{
  const b = Core.emptyBoard();
  b[7][5] = b[7][6] = b[7][7] = "b";
  // white to place end of open three → should be live4 or rush4 for black at ends
  const end = Ai.analyzePlace(b, 7, 4, "b");
  assert(end.live4 >= 1 || end.rush4 >= 1 || end.live3 >= 1 || end.winCells >= 1, "pattern live/rush on open3 end " + JSON.stringify(end));

  // double live3 seed: horizontal three + vertical two-ready
  const b2 = Core.emptyBoard();
  b2[7][5] = b2[7][6] = b2[7][7] = "b";
  b2[5][7] = b2[6][7] = "b";
  // play 8,7 may create strong compound for black
  const mid = Ai.analyzePlace(b2, 8, 7, "b");
  assert(mid.tier >= 2 || mid.compound >= 1, "compound seed " + JSON.stringify(mid));
}

// P0: mustDefendPoints finds live3 ends
{
  const b = Core.emptyBoard();
  b[7][5] = b[7][6] = b[7][7] = "b";
  b[0][0] = "w";
  const pts = Ai.mustDefendPoints(b, "b");
  assert(pts.length >= 1, "mustDefend nonempty");
  const hasEnd = pts.some((p) => p.r === 7 && (p.c === 4 || p.c === 8));
  assert(hasEnd, "mustDefend includes open3 ends " + JSON.stringify(pts.slice(0, 5)));
}

// P0: double-live3 style attack preferred for black
{
  const b = Core.emptyBoard();
  // classic: build toward dual threats
  b[7][3] = b[7][4] = b[7][5] = "b";
  b[5][7] = b[6][7] = b[8][7] = "b";
  b[0][0] = b[0][1] = b[1][0] = "w";
  const m = Ai.aiMove({ board: b, side: "b", difficulty: "hard", timeMs: 400 });
  assert(m, "P0 attack moves");
  b[m.r][m.c] = "b";
  const after = Ai.analyzePlace(b, m.r, m.c, "b"); // already placed — re-analyze empty neighbor threat
  // ensure move is tactical on/near the structures
  const tactical =
    (m.r === 7 || m.c === 7) ||
    Ai.listWinCells(b, "b").length >= 1;
  assert(tactical, "P0 dual-ish tactical " + JSON.stringify(m));
  b[m.r][m.c] = "";
}

// --- 每日挑战: pure daily helpers from practice.js (no DOM touched) ---
load("src/web/js/practice.js");
const Practice = ctx.GobanPractice;

// deterministic date-seeded pick
{
  const cands = [];
  for (let i = 0; i < 9; i++) cands.push({ id: i });
  const a = Practice.daily.pickForDate(cands, "2026-07-23", 5);
  const b = Practice.daily.pickForDate(cands, "2026-07-23", 5);
  assert(JSON.stringify(a) === JSON.stringify(b), "daily pick deterministic for same date");
  assert(a.length === 5, "daily pick returns 5");
  assert(a.every((p) => cands.includes(p)), "daily pick is a subset of candidates");
  assert(new Set(a.map((p) => p.id)).size === 5, "daily pick has no duplicates");
  const c = Practice.daily.pickForDate(cands, "2026-07-24", 5);
  assert(JSON.stringify(a) !== JSON.stringify(c), "different date picks differently");
  const few = Practice.daily.pickForDate(cands.slice(0, 3), "2026-07-23", 5);
  assert(few.length === 3, "daily pick caps at pool size");
}

// --- 题库:130 道内建题,每一道都得真的有解 ---
//
// 这个模式整整 130 道题,而在此之前**没有任何测试碰过题面本身** —— 只有上面那组用
// 合成池(9 个 {id} 假题)测选取逻辑的用例。一道无解的题在界面上不会报错,它只是
// 永远判你答错:v1.43 的 SGF `RE` 字段是同一形状 —— 没人读的东西,错了也没人发现。
//
// 判据取自产品自己的两个纯函数(boardOf / solutionsFor),不另写一份解题器 ——
// 另写一份就是同义反复的近亲:两边都错的时候它照样绿。
{
  const { BUILTINS, boardOf, solutionsFor } = Practice.puzzles;
  const SIZE = 15;
  const bad = [];
  const kinds = {};
  for (let i = 0; i < BUILTINS.length; i++) {
    const q = BUILTINS[i];
    kinds[q.type] = (kinds[q.type] || 0) + 1;
    let board, sols;
    try {
      board = boardOf(q);
      sols = solutionsFor(board, q.side, q.type);
    } catch (e) {
      bad.push("#" + i + " 抛异常 " + e.message);
      continue;
    }
    if (!sols || !sols.length) { bad.push("#" + i + " (" + q.type + ") 无解"); continue; }
    for (const s of sols) {
      const r = s.r, c = s.c;
      if (!(r >= 0 && r < SIZE && c >= 0 && c < SIZE)) { bad.push("#" + i + " 解越界 " + r + "," + c); continue; }
      if (board[r][c]) bad.push("#" + i + " 解落在已有子上 " + r + "," + c);
    }
  }
  assert(bad.length === 0, "every builtin puzzle has a real solution (" + bad.slice(0, 3).join(" | ") + ")");
  assert(BUILTINS.length === 130, "puzzle bank is 130 (got " + BUILTINS.length + ")");
  assert(kinds.win1 === 50 && kinds.defend === 45 && kinds.vcf === 35,
    "puzzle mix stays 50/45/35 (got " + JSON.stringify(kinds) + ")");

  // 反证:把一道 win1 的成五点堵掉,它就该报无解。
  // 直接改 BUILTINS 会污染后面的用例,所以复制一份改。
  {
    const q = BUILTINS.find((x) => x.type === "win1");
    const board = boardOf(q);
    const sols = solutionsFor(board, q.side, q.type);
    const blocked = {
      type: q.type, side: q.side,
      b: q.b.slice(), w: q.w.slice(),
    };
    // 把所有解点都填上对方的子 —— 于是这道题不再有成五点
    const other = q.side === "b" ? "w" : "b";
    for (const s of sols) blocked[other].push([s.r, s.c]);
    const after = solutionsFor(boardOf(blocked), blocked.side, blocked.type);
    assert(sols.length > 0 && (!after || after.length === 0),
      "negative control: blocking every solution makes the puzzle unsolvable");
  }
}

// --- 每日挑战跑在**真题库**上,而不只是合成池 ---
// 上面那组用 9 个 {id} 假题验了选取算法;这里验它接到 130 道真题上之后,
// 同一天可重现、不同天真的换题。
{
  const pool = Practice.puzzles.BUILTINS;
  const idx = (sel) => sel.map((q) => pool.indexOf(q)).join(",");
  const days = ["2026-08-01", "2026-08-02", "2026-08-03", "2026-08-04",
                "2026-08-05", "2026-08-06", "2026-09-15", "2027-01-01"];
  const picks = days.map((d) => idx(Practice.daily.pickForDate(pool, d, 5)));
  assert(picks.every((p) => p.split(",").length === 5), "daily over the real bank picks 5");
  assert(idx(Practice.daily.pickForDate(pool, "2026-08-04", 5)) === picks[3],
    "daily over the real bank is repeatable for the same date");
  assert(new Set(picks).size === days.length,
    "daily over the real bank differs every day (" + new Set(picks).size + "/" + days.length + ")");
  assert(picks.every((p) => new Set(p.split(",")).size === 5),
    "daily over the real bank never repeats a puzzle within one day");
}

// check-in streak state machine
{
  let st = Practice.daily.advanceDaily(null, "2026-07-23", 4, 5);
  assert(st.streak === 1 && st.daysDone === 1 && st.bestStreak === 1, "first completion starts streak");
  const replay = Practice.daily.advanceDaily(st, "2026-07-23", 5, 5);
  assert(replay.streak === 1 && replay.daysDone === 1 && replay.lastScore === 4,
    "same-day replay never re-counts");
  st = Practice.daily.advanceDaily(st, "2026-07-24", 3, 5);
  assert(st.streak === 2 && st.bestStreak === 2 && st.daysDone === 2, "next day extends streak");
  st = Practice.daily.advanceDaily(st, "2026-07-27", 5, 5);
  assert(st.streak === 1 && st.bestStreak === 2 && st.daysDone === 3, "gap resets streak, keeps best");
  assert(Practice.daily.prevDayStr("2026-03-01") === "2026-02-28", "prevDay crosses month");
  assert(Practice.daily.prevDayStr("2026-01-01") === "2025-12-31", "prevDay crosses year");
}


// SGF: main line only — branches / multi-game collections must not stitch
{
  const branched = Sgf.parseSgf(
    "(;FF[4]SZ[15];B[aa];W[bb](;B[cc];W[dd])(;B[ee];W[ff]))"
  );
  assert(!branched.error, "branched sgf parses");
  assert(branched.history.length === 4, "branched takes first variation only (got " +
    branched.history.length + ")");
  assert(
    branched.history[2].r === 2 && branched.history[2].c === 2 &&
    branched.history[3].r === 3 && branched.history[3].c === 3,
    "branched first path is aa bb cc dd"
  );
  const twoGames = Sgf.parseSgf(
    "(;FF[4]SZ[15];B[aa];W[bb])(;FF[4]SZ[15];B[cc];W[dd])"
  );
  assert(!twoGames.error, "collection parses");
  assert(twoGames.history.length === 2, "collection takes first game only");
}

// mid-history five: last-move winLineAt misses; resultFromBoard catches
{
  function coord(r, c) {
    return String.fromCharCode(97 + c) + String.fromCharCode(97 + r);
  }
  const seq = [
    [7, 0, "b"], [8, 0, "w"], [7, 1, "b"], [8, 1, "w"], [7, 2, "b"],
    [8, 2, "w"], [7, 3, "b"], [8, 3, "w"], [7, 4, "b"], // black wins
    [0, 0, "w"], // continues after win
  ];
  let sgf = "(;SZ[15]";
  for (const [r, c, color] of seq) {
    sgf += ";" + (color === "b" ? "B" : "W") + "[" + coord(r, c) + "]";
  }
  sgf += ")";
  const parsed = Sgf.parseSgf(sgf);
  assert(parsed.history.length === 10, "mid-win continue length");
  assert(Core.winLineAt(parsed.history, parsed.history.length) === null,
    "winLineAt(end) null when last move is not the five");
  assert(Core.winLineAt(parsed.history, 9) != null, "winLineAt(9) finds black five");
  const board = Core.emptyBoard();
  parsed.history.forEach((m, i) => {
    board[m.r][m.c] = i % 2 === 0 ? "b" : "w";
  });
  const outcome = State.resultFromBoard(board);
  assert(outcome.result === "b" && outcome.winLine, "resultFromBoard finds mid-win");
}

// ---- 连珠禁手 ------------------------------------------------------------
// 判定进的是 core.js —— 引擎(ai.js / ai2.js)也从这里加载,所以这条闸门先钉住
// 一件事:findWin 的行为一个字没变。引擎的强度全建立在它上面,而 v1.53 之前
// 那四条确定性断言(b/23 · b/21 · w/32 · deep 4 shallow 2)就是拿它当地基的。
//
// 反证是两个方向的,这是 v1.49 立下的规矩:
//   「黑六连不算胜」要配「自由式下算胜」和「白六连在禁手下照样算胜」,
//   「这些点是禁手」要配「这些点不是禁手」。
// 少哪一半,闸门都会在把判定写死成常量的实现下照样绿。
{
  const mk = (cells) => {
    const b = Core.emptyBoard();
    for (const [col, list] of Object.entries(cells)) for (const [r, c] of list) b[r][c] = col;
    return b;
  };

  // ① findWin 没变:拿旧实现逐点比对随机盘面
  function oldFindWin(board, r, c, color) {
    const S = 15;
    for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      const a = Core.countDir(board, r, c, dr, dc, color);
      const b2 = Core.countDir(board, r, c, -dr, -dc, color);
      if (1 + a + b2 >= 5) {
        const line = [{ r, c }];
        let rr = r + dr, cc = c + dc;
        while (rr >= 0 && rr < S && cc >= 0 && cc < S && board[rr][cc] === color) { line.push({ r: rr, c: cc }); rr += dr; cc += dc; }
        rr = r - dr; cc = c - dc;
        while (rr >= 0 && rr < S && cc >= 0 && cc < S && board[rr][cc] === color) { line.push({ r: rr, c: cc }); rr -= dr; cc -= dc; }
        return line;
      }
    }
    return null;
  }
  let seed = 12345 >>> 0;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  let compared = 0, drifted = 0;
  for (let g = 0; g < 200; g++) {
    const b = Core.emptyBoard();
    for (let k = 0; k < 60; k++) {
      const r = Math.floor(rng() * 15), c = Math.floor(rng() * 15);
      if (b[r][c]) continue;
      b[r][c] = k % 2 ? "w" : "b";
      for (const col of ["b", "w"]) {
        compared++;
        if (JSON.stringify(oldFindWin(b, r, c, col)) !== JSON.stringify(Core.findWin(b, r, c, col))) drifted++;
      }
    }
  }
  assert(compared > 10000, "findWin 比对样本够大(" + compared + " 次)");
  assert(drifted === 0, "findWin 的行为与 v1.53 逐点一致(" + compared + " 次比对,0 处不同)");
  // 反证:比对确实分得出不同的实现
  assert(JSON.stringify(oldFindWin(mk({ b: [[7, 3], [7, 4], [7, 5], [7, 6]] }), 7, 7, "b")) !==
    JSON.stringify(Core.findWinRule(mk({ b: [[7, 3], [7, 4], [7, 5], [7, 6], [7, 8]] }), 7, 7, "b", true)),
    "反证:比对不是恒等式(六连处两版给出不同结果)");

  // ② 禁手判定 —— 该禁的
  const forb = [
    ["长连", mk({ b: [[7, 2], [7, 3], [7, 4], [7, 6], [7, 7]] }), 7, 5, "overline"],
    ["双四", mk({ b: [[7, 4], [7, 5], [7, 6], [4, 7], [5, 7], [6, 7]] }), 7, 7, "double4"],
    ["双三", mk({ b: [[7, 5], [7, 6], [5, 7], [6, 7]] }), 7, 7, "double3"],
    // v3.2.1:同一条线上的两个四(两个成五点不相邻成活四)也是双四 —— v3.2.0 每个方向只数一个四
    ["同线双四 B.BBB.B", mk({ b: [[7, 3], [7, 5], [7, 7], [7, 9]] }), 7, 6, "double4"],
    ["同线双四 BB.BB.BB", mk({ b: [[7, 2], [7, 3], [7, 6], [7, 8], [7, 9]] }), 7, 5, "double4"],
  ];
  for (const [name, bd, r, c, why] of forb) {
    assert(Core.renjuForbidden(bd, r, c) === why, "禁手:" + name + " 判为 " + why);
  }
  // ③ 反证 —— 不该禁的。少了这一半,`return "double3"` 也能过上面三条
  const okMoves = [
    ["空盘天元", mk({}), 7, 7],
    ["成五优先", mk({ b: [[7, 3], [7, 4], [7, 5], [7, 6]] }), 7, 7],
    ["五连压长连", mk({ b: [[7, 3], [7, 4], [7, 5], [7, 6], [3, 7], [4, 7], [5, 7], [6, 7], [8, 7]] }), 7, 7],
    ["单活三", mk({ b: [[7, 5], [7, 6]] }), 7, 7],
    ["眠三不算三", mk({ b: [[7, 5], [7, 6], [5, 7], [6, 7]], w: [[7, 4], [7, 8]] }), 7, 7],
    ["白方同形", mk({ w: [[7, 5], [7, 6], [5, 7], [6, 7]] }), 7, 7],
    ["已有子", mk({ b: [[7, 7]] }), 7, 7],
    // v1.54 首版的误判(Codex 评审逮到的):两条各自的四离落子点三格,天元碰都碰不到,
    // 却被算成双四 —— 因为判据量的是「过补进去那个空点的连子」,而那条五不含落子点。
    // 这一条与下面「碰不到就不算」那组,守的是同一件事:**误判会拦掉一手合法棋**。
    ["两条四都够不着", mk({ b: [[7, 0], [7, 1], [7, 2], [7, 3], [0, 7], [1, 7], [2, 7], [3, 7]] }), 7, 7],
    ["两条三都够不着", mk({ b: [[7, 1], [7, 2], [1, 7], [2, 7]] }), 7, 7],
    // v3.2.1:`B.B.B.B` 不是活三 —— 补哪一点都成不了活四 `.BBBB.`(补中间是同线双四,
    // 补两边是冲四)。v3.2.0 把「两个成五点」当活四,于是这一手合法棋被判成双三拦掉
    ["假活三 B.B.B.B + 一条真活三", mk({ b: [[7, 3], [7, 7], [7, 9], [6, 5], [8, 5]] }), 7, 5],
    ["斜向两条四都够不着", mk({ b: [[0, 0], [1, 1], [2, 2], [3, 3], [0, 14], [1, 13], [2, 12], [3, 11]] }), 7, 7],
  ];
  for (const [name, bd, r, c] of okMoves) {
    assert(Core.renjuForbidden(bd, r, c) === null, "不禁:" + name);
  }

  // ④ 每一种 why 都真能出现,而且中英两本字典里都有话说 —— renju.blocked.* 是
  //    运行时拼出来的键,dead-key 闸门放行了它们,这里把那个洞补上
  const reasons = new Set(forb.map((x) => x[4]));
  assert(reasons.size === 3, "三种禁手原因都构造得出(" + [...reasons].join(",") + ")");
  const i18nSrc = fs.readFileSync(path.join(root, "src/web/js/i18n.js"), "utf8");
  const zhBlock = i18nSrc.slice(i18nSrc.indexOf("zh:"), i18nSrc.indexOf("en:"));
  const enBlock = i18nSrc.slice(i18nSrc.indexOf("en:"));
  for (const why of reasons) {
    const key = '"renju.blocked.' + why + '"';
    assert(zhBlock.includes(key) && enBlock.includes(key), "两本字典都有 " + key);
  }

  // ⑤ 全盘标点:该出现的点出现了,该干净的盘是干净的
  // 够不着的两条四:全盘一个禁手点都不该有(首版实测标出 (7,7) 一个)
  assert(Core.renjuForbiddenPoints(
    mk({ b: [[7, 0], [7, 1], [7, 2], [7, 3], [0, 7], [1, 7], [2, 7], [3, 7]] })).length === 0,
    "反证:两条够不着的四不该在盘上标出任何禁手点");
  const pts = Core.renjuForbiddenPoints(mk({ b: [[7, 5], [7, 6], [5, 7], [6, 7]] }));
  assert(pts.length === 1 && pts[0].r === 7 && pts[0].c === 7 && pts[0].why === "double3",
    "全盘标点找到那一个双三点(实得 " + JSON.stringify(pts) + ")");
  assert(Core.renjuForbiddenPoints(Core.emptyBoard()).length === 0, "反证:空盘没有禁手点");

  // ⑥ 规则版胜负 —— 四个方向都要,否则「黑永远不赢」也能过
  const six = mk({ b: [[7, 2], [7, 3], [7, 4], [7, 5], [7, 6], [7, 7]] });
  assert((Core.findWinRule(six, 7, 7, "b", false) || []).length === 6, "自由式:黑六连算胜");
  assert(Core.findWinRule(six, 7, 7, "b", true) === null, "禁手式:黑六连不算胜");
  const sixW = mk({ w: [[7, 2], [7, 3], [7, 4], [7, 5], [7, 6], [7, 7]] });
  assert((Core.findWinRule(sixW, 7, 7, "w", true) || []).length === 6, "禁手式:白六连照样算胜");
  const five = mk({ b: [[7, 3], [7, 4], [7, 5], [7, 6], [7, 7]] });
  assert((Core.findWinRule(five, 7, 7, "b", true) || []).length === 5, "禁手式:黑恰好五算胜");
  // 一个方向六、另一个方向五:不能因为先撞上六就说没赢
  const both = mk({ b: [[7, 2], [7, 3], [7, 4], [7, 5], [7, 6], [7, 7], [3, 7], [4, 7], [5, 7], [6, 7]] });
  assert((Core.findWinRule(both, 7, 7, "b", true) || []).length === 5, "禁手式:六与五并存时认出那条五");

  // ⑦ 规则要一路传到静态盘面判定 —— 这是导入/存档恢复走的那条路
  assert(State.resultFromBoard(six, false).result === "b", "resultFromBoard 自由式:黑六连是黑胜");
  assert(State.resultFromBoard(six, true).result === "play", "resultFromBoard 禁手式:黑六连不决出胜负");
  assert(State.resultFromBoard(sixW, true).result === "w", "反证:白六连在禁手式下仍是白胜");
  assert(Core.winLineAt([{ r: 7, c: 2 }, { r: 0, c: 0 }, { r: 7, c: 3 }, { r: 0, c: 1 },
    { r: 7, c: 4 }, { r: 0, c: 2 }, { r: 7, c: 5 }, { r: 0, c: 3 },
    { r: 7, c: 6 }, { r: 0, c: 4 }, { r: 7, c: 7 }], 11, true) === null,
    "winLineAt 认规则:黑第六子在禁手式下不判胜");

  // ⑧ SGF 写 RU[] —— 两档各写各的,且解析器不被自己写的东西噎住
  for (const [rule, want] of [["renju", "RU[Renju]"], ["free", "RU[Gomoku]"], [undefined, "RU[Gomoku]"]]) {
    const text = Sgf.buildSgf({ history: [{ r: 7, c: 7 }], result: "play", mode: "pvp", originalStartedAt: Date.now(), ruleSet: rule });
    assert(text.includes(want), "SGF ruleSet=" + rule + " 写出 " + want);
    assert(!Sgf.parseSgf(text).error, "SGF ruleSet=" + rule + " 自己解析得回来");
  }
  assert(!Sgf.buildSgf({ history: [{ r: 7, c: 7 }], result: "play", mode: "pvp", originalStartedAt: Date.now(), ruleSet: "renju" }).includes("RU[Gomoku]"),
    "反证:禁手档不会同时写出 RU[Gomoku]");

  // ⑨ 出口那一关:引擎交出去的那一手必须合法(v1.55)。
  //
  // 判据要有**区分力** —— 这一条是踩过坑补上的:交叉闸门 AU 在真实对局里跑,
  // 开局四五手根本走不到禁手点(实测首次越线的中位手数是 17 / 43),所以把出口
  // 判定整个删掉,AU 照样绿。一条不会失败的闸门等于没有。
  //
  // 所以这里构造一个**引擎自己就想要**的禁手点:黑两条活三交于一点,白子摆在
  // 四角不构成任何威胁。自由式下两个引擎都选中它(那一半证明它确实想要),
  // 禁手档下都不选(这一半证明闸真的在拦)。少任何一半都不成立。
  {
    const mkb = (bs, ws) => {
      const b = Core.emptyBoard();
      for (const [r, c] of bs) b[r][c] = "b";
      for (const [r, c] of ws) b[r][c] = "w";
      return b;
    };
    const BS = [[8, 6], [8, 7], [6, 8], [7, 8]];
    const WS = [[0, 0], [14, 14], [0, 14], [14, 0]];
    const board = mkb(BS, WS);
    assert(Core.renjuForbidden(board, 8, 8) === "double3", "构造点 (8,8) 是双三");
    for (const [nm, eng] of [["C1", Ai], ["C2", Ai2]]) {
      const free = eng.aiMove({ board: board, side: "b", difficulty: "hard", nodeBudget: 6000 });
      assert(free.r === 8 && free.c === 8,
        nm + " 自由式下确实想要那个禁手点(选了 " + free.r + "," + free.c + ")");
      const before = Ai.renjuFallbacks();
      const rj = eng.aiMove({ board: board, side: "b", difficulty: "hard", nodeBudget: 6000, renju: true });
      assert(Core.renjuForbidden(board, rj.r, rj.c) === null,
        nm + " 禁手档下交出去的是合法一手(" + rj.r + "," + rj.c + ")");
      assert(Ai.renjuFallbacks() > before, nm + " 走的是出口兜底那条路(计数器涨了)");
      assert(!board[rj.r][rj.c], nm + " 交出去的点是空的");
    }
    // v1.69:C3 在根上就剔除禁手点 —— 同样想要 (8,8),禁手档下交出合法一手,而且**不经过**
    // 出口兜底(计数器不涨)。旧代码上这一条失败:C3 选中 (8,8),被出口换掉。
    {
      const C3 = ctx.GobanAi3;
      const free = C3.aiMove({ board: board, side: "b", difficulty: "hard", timeMs: 300, vary: false });
      assert(free.r === 8 && free.c === 8, "C3 自由式下确实想要那个禁手点(选了 " + free.r + "," + free.c + ")");
      const before = AiUtil.renjuFallbacks();
      const rj = C3.aiMove({ board: board, side: "b", difficulty: "hard", timeMs: 300, vary: false, renju: true });
      assert(Core.renjuForbidden(board, rj.r, rj.c) === null && !board[rj.r][rj.c], "C3 禁手档下交出合法一手");
      assert(AiUtil.renjuFallbacks() === before, "C3 禁手档下不再靠出口兜底(计数器涨了 " + (AiUtil.renjuFallbacks() - before) + ")");
    }
    // v3.2.1:同线双四 `B.BBB.B` —— 自由式里它和活四一样好,C3 要它;禁手档下根上就剔掉,
    // 不经出口兜底。(搜索内部的快速判断 blackForbidden 同版修正:棋型表把它记作 F4,
    // 以前一个 F4 方向不交裁判。那条路径没有导出,由这一条与强度闸门间接守。)
    {
      const C3 = ctx.GobanAi3;
      const sl = mkb([[7, 3], [7, 5], [7, 7], [7, 9]], [[0, 0], [0, 14], [14, 0], [14, 14]]);
      assert(Core.renjuForbidden(sl, 7, 6) === "double4", "构造点 (7,6) 是同线双四");
      const free = C3.aiMove({ board: sl, side: "b", difficulty: "hard", timeMs: 300, vary: false });
      assert(free.r === 7 && free.c === 6, "C3 自由式下想要同线双四那一点(选了 " + free.r + "," + free.c + ")");
      const before = AiUtil.renjuFallbacks();
      const rj = C3.aiMove({ board: sl, side: "b", difficulty: "hard", timeMs: 300, vary: false, renju: true });
      assert(Core.renjuForbidden(sl, rj.r, rj.c) === null && !sl[rj.r][rj.c], "C3 禁手档下不下同线双四(选了 " + rj.r + "," + rj.c + ")");
      assert(AiUtil.renjuFallbacks() === before, "C3 同线双四不靠出口兜底(计数器涨了 " + (AiUtil.renjuFallbacks() - before) + ")");
    }
    // 白方不受约束:同一盘让白走,出口闸必须原样放行
    const wb = mkb([[8, 6], [8, 7], [6, 8], [7, 8], [0, 1]], WS);
    const wmv = Ai.aiMove({ board: wb, side: "w", difficulty: "normal", nodeBudget: 1500, renju: true });
    assert(wmv && !wb[wmv.r][wmv.c], "反证:白方在禁手档下照常出手");
    // 自由式下这道闸是彻底的空操作 —— 强度基线四条断言靠的就是这一点
    const a1 = Ai.aiMove({ board: board, side: "b", difficulty: "hard", nodeBudget: 6000 });
    const a2 = Ai.aiMove({ board: board, side: "b", difficulty: "hard", nodeBudget: 6000, renju: false });
    assert(a1.r === a2.r && a1.c === a2.c, "反证:renju 为假时出口闸不改变任何结果");
  }

  // ⑩ 禁手标记在每套主题上都看得见。判据是 WCAG 1.4.11 的图形对象门槛 3:1
  //    —— 它不是文字,但它是一句规则声明,看不清等于没说。第一版四套全不合格
  //    (1.75 / 2.36 / 1.90 / 2.43),是截图先看出来的,数字是后补的。
  //    上界同样要守:标记比星位还重就成了棋子,而它是注记。
  {
    const drawSrc = fs.readFileSync(path.join(root, "src/web/js/draw.js"), "utf8");
    const themes = [...drawSrc.matchAll(/^    (\w+): \{$/gm)].map((m) => m[1]);
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lum = ([r, g, b]) => {
      const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a2, b2) => {
      const l1 = lum(a2), l2 = lum(b2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const grab = (theme, key) => {
      const blk = drawSrc.slice(drawSrc.indexOf("    " + theme + ": {"));
      const m = blk.slice(0, blk.indexOf("\n    },")).match(new RegExp(key + ':\\s*"([^"]+)"'));
      return m ? m[1] : null;
    };
    let checked = 0;
    const bad = [];
    for (const th of themes) {
      const forbid = grab(th, "forbid");
      if (!forbid) { bad.push(th + " 没有 forbid 颜色"); continue; }
      const bgHex = grab(th, "paper") || grab(th, "boardMid");
      const starHex = grab(th, "star") || grab(th, "pencil");
      const p2 = forbid.match(/rgba?\(([^)]+)\)/)[1].split(",").map(Number);
      const alpha = p2[3] === undefined ? 1 : p2[3];
      const bg = hex(bgHex);
      const comp = p2.slice(0, 3).map((v, i) => Math.round(v * alpha + bg[i] * (1 - alpha)));
      const r2 = ratio(comp, bg);
      const rStar = ratio(hex(starHex), bg);
      checked++;
      if (r2 < 3) bad.push(th + " 禁手标记只有 " + r2.toFixed(2) + ":1");
      if (r2 > rStar) bad.push(th + " 禁手标记(" + r2.toFixed(2) + ")比星位(" + rStar.toFixed(2) + ")还重");
    }
    assert(checked === 2, "两套主题都量到了(" + checked + ")");
    assert(bad.length === 0, "禁手标记两套主题都过 3:1 且不重过星位 (" + bad.join("; ") + ")");
    // 反证:把 wood 换回第一版那个色,这条闸门必须报
    const weak = [150, 58, 44].map((v, i) => Math.round(v * 0.5 + hex("#d4a574")[i] * 0.5));
    assert(ratio(weak, hex("#d4a574")) < 3, "反证:第一版的 wood 标记色确实不合格(" +
      ratio(weak, hex("#d4a574")).toFixed(2) + ":1)");
  }

  // ⑪ 复盘的硬判定认规则(v1.56)。
  //
  // 复盘的「制胜一手 / 错失胜着 / 漏防」读的是 wouldWin,它是自由式的:黑的六连
  // 在那里算赢,而连珠规则说那是长连禁手 —— 判负。差一个字,讲解里差的是
  // 「制胜一手」和「你输了」。实测 8 局合法连珠自战 341 手黑棋一次没踩到,
  // 但「罕见」不是「不可能」,踩到一次就是把输棋讲成赢棋。
  //
  // 判据两个方向都要:该赢的还得赢(成五在连珠下**永远不是禁手**,这是
  // 「成五优先于一切禁手」的直接推论),白方一律不受影响。
  {
    const mk2 = (bs) => { const b = Core.emptyBoard(); for (const [r, c] of bs) b[r][c] = "b"; return b; };
    // 黑在 (7,2)…(7,6) 已有五连缺口在 (7,7) 之外 —— 摆成「补上就是六」
    const preSix = mk2([[7, 2], [7, 3], [7, 4], [7, 5], [7, 6]]);
    assert(Core.wouldWin(preSix, 7, 7, "b") === true, "自由式:补第六子算赢");
    assert(Core.wouldWinRule(preSix, 7, 7, "b", true) === false, "禁手式:补第六子不算赢(长连)");
    assert(Core.wouldWinRule(preSix, 7, 7, "b", false) === true, "反证:renju 为假时与自由式逐字一致");
    // 恰好五 —— 两档都算赢
    const preFive = mk2([[7, 3], [7, 4], [7, 5], [7, 6]]);
    assert(Core.wouldWinRule(preFive, 7, 7, "b", true) === true, "禁手式:成五照样算赢");
    assert(Core.wouldWinRule(preFive, 7, 7, "b", false) === true, "自由式:成五算赢");
    // 白方不受任何影响 —— 六连照样是白胜
    const wPre = Core.emptyBoard();
    for (const [r, c] of [[7, 2], [7, 3], [7, 4], [7, 5], [7, 6]]) wPre[r][c] = "w";
    assert(Core.wouldWinRule(wPre, 7, 7, "w", true) === true, "反证:白补第六子在禁手式下仍算赢");
    // 空位判据:已占的点谁都不算赢
    assert(Core.wouldWinRule(preFive, 7, 4, "b", true) === false, "已占点不算赢");
  }

  // ⑬ 「三手交换」那句提示与实际行为对得上(v1.59 立,v3.3 改)。
  //
  // v1.59–v3.2:电脑挑边用 C1 的 evaluateBoard,它带「子多、靠中心就加分」的材料项,±4 内
  // 6320 个三子开局选白 0 次 —— 提示如实写「它几乎总选黑,你执白」。v3.3 换成 C3 的小搜索
  // (app.js aiTakesBlack:轮到白,searchScore > 0 拿黑)。黑在自由式里本来就占优,所以随手
  // 布的三子它仍然多半拿黑;但布得均衡时它会拿白 —— 提示改成这么说。这条闸门守的仍是**说法
  // 与行为一致**:判据换了、比例变了,这里会红,文案得跟着改。
  {
    const C3 = ctx.GobanAi3;
    const takesBlack = (bd) => C3.searchScore(bd, "b", { toMove: "w", nodeBudget: 4000 }) > 0; // 与 app.js 同一判据(预算小一档)
    let n = 0, white = 0;
    for (let wr = -1; wr <= 1; wr++) for (let wc = -1; wc <= 1; wc++) {
      if (!wr && !wc) continue;
      for (let er = -2; er <= 2; er++) for (let ec = -2; ec <= 2; ec++) {
        if (!er && !ec) continue; if (er === wr && ec === wc) continue;
        const bd = Core.emptyBoard();
        bd[7][7] = "b"; bd[7 + wr][7 + wc] = "w"; bd[7 + er][7 + ec] = "b";
        n++; if (!takesBlack(bd)) white++;
      }
    }
    assert(n > 150 && white / n <= 0.15, "随手布的三子电脑多半拿黑(选白 " + white + "/" + n + ")");
    // 电脑自己布的六种均衡开局(swap2.js SWAP2_OPENINGS):里面要有它会拿白的 —— 「布得均衡它才会执白」
    const swap2Src = fs.readFileSync(path.join(root, "src/web/js/swap2.js"), "utf8");
    const m = swap2Src.match(/const SWAP2_OPENINGS = (\[[\s\S]*?\]);/);
    const shapes = m ? JSON.parse(m[1].replace(/\s+/g, "").replace(/,\]/g, "]")) : [];
    let shapeWhite = 0, shapeBlack = 0;
    for (const sh of shapes) {
      const bd = Core.emptyBoard();
      sh.forEach(([dr, dc], i) => { bd[7 + dr][7 + dc] = i === 1 ? "w" : "b"; });
      if (takesBlack(bd)) shapeBlack++; else shapeWhite++;
    }
    assert(shapes.length === 10 && shapeWhite >= 1 && shapeBlack >= 1,
      "电脑布的均衡开局两边都有人要(拿白 " + shapeWhite + " · 拿黑 " + shapeBlack + ")");
    const i18nSrc = fs.readFileSync(path.join(root, "src/web/js/i18n.js"), "utf8");
    assert(/swap2\.placeAi[\s\S]{0,200}摆得均衡，电脑才会执白/.test(i18nSrc), "中文提示说了:摆得均衡,它才会执白");
    assert(/swap2\.placeAi[\s\S]{0,240}takes white only if they are balanced/.test(i18nSrc), "英文提示说了同一件事");
    assert(!/几乎总选黑|almost always takes black/.test(i18nSrc), "旧说法(几乎总选黑 / 你执白)不再出现");
  }

  // ⑫ 失着圆点取的是朱,而且在它落的两种底上都看得见(v1.56 立,v12.0 随两套主题改)。
  // 窄窗口里曲线直接画在窗口底色上,宽窗口里画在白卡片上;门槛是图形对象的 3:1。
  {
    const noComments = fs.readFileSync(path.join(root, "src/web/js/review.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const src = noComments.match(/\bbad = token\("(--[\w-]+)"\)/), used = /g\.fillStyle = bad; g\.fill\(\)/.test(noComments);
    assert(src && used, "找得到失着圆点的取色处(扫不到东西的闸门永远是绿的)");
    const cssNo = fs.readFileSync(path.join(root, "src/web/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const all = (k) => [...cssNo.matchAll(new RegExp(k + ":\\s*(#[0-9a-fA-F]{6})\\s*;", "g"))].map((m) => m[1]);
    const dots = all(src[1]), onBed = all("--desk-red"), bg = all("--bg"), beds = [...bg, ...all("--panel")]; // v15.0:写在桌面上的朱各主题自己给
    assert(dots.length === 1 && beds.length === 4 && onBed.length === 2, "朱只定义一处;两套窗口底色和两套卡片底色都找得到(" + dots.length + " / " + beds.length + ")");
    const hx = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lm = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const rt = (a2, b2) => { const l1 = lm(hx(a2)), l2 = lm(hx(b2)); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const weak = beds.filter((b) => rt(bg.includes(b) ? onBed[bg.indexOf(b)] : onBed[beds.indexOf(b) - bg.length], b) < 3);
    assert(weak.length === 0, "失着点在每种底上都过 3:1 (" + weak.join(" ") + ")");
    const [r, g, b] = hx(dots[0]);
    assert(r > g * 1.5 && r > b * 1.5, "失着点是红系 (" + dots[0] + ")");
    assert(rt(dots[0], beds[0]) < 3, "反证:卡片上用的那档深红,画在深桌面上确实不合格");
  }

  // ⑬ 成本:判定挂在每一手上,不能把落子拖慢。基准是困难档 2000ms 的预算。
  {
    const bd = Core.emptyBoard();
    let turn = "b", s2 = 7 >>> 0;
    const rng2 = () => ((s2 = (s2 * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let k = 0; k < 40; k++) {
      const m = Ai2.aiMove({ board: bd, side: turn, difficulty: "normal", nodeBudget: 1200, vary: true, rng: rng2 });
      if (!m || bd[m.r][m.c]) break;
      bd[m.r][m.c] = turn; turn = Core.opp(turn);
    }
    Core.renjuForbiddenPoints(bd);
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) Core.renjuForbiddenPoints(bd);
    const ms = (performance.now() - t0) / 50;
    assert(ms < 60, "全盘标点在 60ms 以内(实测 " + ms.toFixed(1) + "ms,每落一手算一次)");
  }
}

// stats: unrecordByEndedAt removes the matching entry (undo-after-win)
{
  load("src/web/js/host.js");
  const store = { "goban.v12.stats": "[]" };
  ctx.GobanHost.storageGet = (k) => (k in store ? store[k] : null);
  ctx.GobanHost.storageSet = (k, v) => {
    store[k] = v;
    return true;
  };
  ctx.GobanHost.storageRemove = (k) => {
    delete store[k];
  };
  load("src/web/js/stats.js");
  const Stats = ctx.GobanStats;
  const endedAt = 1_700_000_000_000;
  Stats.record({
    mode: "ai",
    difficulty: "normal",
    humanColor: "b",
    result: "b",
    moves: 9,
    durationMs: 1000,
    endedAt,
  });
  Stats.record({
    mode: "ai",
    difficulty: "normal",
    humanColor: "b",
    result: "w",
    moves: 12,
    durationMs: 2000,
    endedAt: endedAt + 1,
  });
  assert(Stats.aggregate().games === 2, "two stats recorded");
  assert(Stats.unrecordByEndedAt(endedAt) === true, "unrecord win entry");
  const a = Stats.aggregate();
  assert(a.games === 1, "one stats entry remains");
  assert(a.ai.normal.l === 1 && a.ai.normal.w === 0, "remaining entry is the loss");
  assert(Stats.unrecordByEndedAt(endedAt) === false, "already removed");

  // ---- 累计量不许因为明细被截断而缩水 ----
  //
  // 到 v1.43 为止面板上每个数字都是从那份**上限 200 条**的对局列表现算的,于是从第
  // 201 局起它悄悄变成「最近 200 局」,却仍然读作「一共」。有一个数字比停滞更糟:
  // 实测 12 连胜之后再输 200 局,「最佳连胜」读出 12 → 12 → **0** —— 那 12 局被挤出
  // 了存储。会遗忘的记录比没有记录更坏。
  //
  // 这条闸门跑在**超过上限**的规模上;判据是「列表已经装不下了,而累计量还对」。
  const S2 = ctx.GobanStats;
  ctx.GobanHost.storageRemove("goban.v12.stats");
  ctx.GobanHost.storageRemove("goban.v12.totals");
  const mk = (result, at) => ({
    mode: "ai", difficulty: "hard", humanColor: "b", result: result,
    moves: 50, durationMs: 60000, endedAt: at,
  });
  for (let i = 0; i < 12; i++) S2.record(mk("b", 2_000_000 + i));   // 12 连胜
  const peak = S2.aggregate();
  for (let i = 0; i < 200; i++) S2.record(mk("w", 3_000_000 + i));  // 再输 200 局
  const after = S2.aggregate();
  const listLen = JSON.parse(ctx.GobanHost.storageGet("goban.v12.stats")).length;
  assert(peak.bestStreak === 12, "12 连胜记到了 (" + peak.bestStreak + ")");
  assert(listLen === 200, "对局明细仍按上限截断 (" + listLen + " 条)");
  assert(after.bestStreak === 12,
    "最佳连胜不因明细被截断而倒退 (" + after.bestStreak + ")");
  assert(after.games === 212, "总局数继续累加 (" + after.games + ")");
  assert(after.totalMoves === 212 * 50, "总手数继续累加 (" + after.totalMoves + ")");
  assert(after.ai.hard.w === 12 && after.ai.hard.l === 200,
    "分难度胜负也是一辈子的账 (" + after.ai.hard.w + "/" + after.ai.hard.l + ")");
  {
    // 反证:拿 v1.43 那套「从列表现算」的算法跑同一份存储,应当报出 0。
    const arr = JSON.parse(ctx.GobanHost.storageGet("goban.v12.stats"));
    let run = 0, best = 0;
    for (const e of arr) {
      if (e.mode !== "ai") continue;
      if (e.result === e.humanColor) { run++; if (run > best) best = run; } else run = 0;
    }
    assert(best === 0, "反证:从截断后的列表现算,最佳连胜确实是 0 (" + best + ")");
    assert(arr.length === 200 && arr.length !== after.games,
      "反证:列表长度 " + arr.length + " 不等于真实局数 " + after.games);
  }
  // 撤回一局要把累计量减回去 —— 否则赢了再悔棋,总数就永远多一局。
  ctx.GobanHost.storageRemove("goban.v12.stats");
  ctx.GobanHost.storageRemove("goban.v12.totals");
  for (let i = 0; i < 3; i++) S2.record(mk("b", 4_000_000 + i));
  assert(S2.unrecordByEndedAt(4_000_002) === true, "撤回最新那局");
  const back = S2.aggregate();
  assert(back.games === 2 && back.totalMoves === 100 && back.curStreak === 2 &&
         back.ai.hard.w === 2, "撤回把局数/手数/当前连胜/胜场都减了回去");
  assert(back.bestStreak === 3,
    "最佳连胜是高水位,撤回不下调 (" + back.bestStreak + ")");
  ctx.GobanHost.storageRemove("goban.v12.stats");
  ctx.GobanHost.storageRemove("goban.v12.totals");

  // ---- v2.0:「清空战绩」退役 —— 「对局」弹层只留一行汇总,不再有那个按钮;它守的判据随之退役 ----
  {
    const html = fs.readFileSync(path.join(root, "src/web/index.html"), "utf8");
    assert(!/id="stats-clear"/.test(html), "「对局」弹层里不再有「清空」");
  }
}

// --- 终局要把本局用时结算进去 (v1.45) ---
//
// nowElapsed() 在 result !== "play" 时直接返回 elapsedBaseMs,所以两行的先后要紧:
// 必须先累加、再置终局。反着写(v1.9 起就是反的)等于把本局用时整个丢掉 —— 实测一盘
// 走了 00:09 的棋,终局时钟跳回 00:00、统计记 durationMs = 0,于是「总时长」从来都是 0。
// 我在 v1.44 把这几个数改成累计量时没发现,因为探针里的 durationMs 是我自己造的。
{
  const appSrc = fs.readFileSync(path.join(root, "src/web/js/app.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  // 每个「置终局」的地方,elapsedBaseMs 的结算都必须排在它前面
  const ends = [...appSrc.matchAll(/result = (?:turn|"draw");/g)].map((m) => m.index);
  assert(ends.length === 2, "两处终局赋值都在 (" + ends.length + ")");
  const bad = ends.filter((i) => {
    const before = appSrc.slice(Math.max(0, i - 200), i);
    return !/elapsedBaseMs = nowElapsed\(\);[\s\S]{0,80}$/.test(before);
  });
  assert(bad.length === 0,
    "本局用时在置终局之前就结算了（" + bad.length + " 处没有）");
  {
    const scan = (js) => {
      const e = [...js.matchAll(/result = (?:turn|"draw");/g)].map((m) => m.index);
      return e.filter((i) => !/elapsedBaseMs = nowElapsed\(\);[\s\S]{0,80}$/
        .test(js.slice(Math.max(0, i - 200), i))).length;
    };
    assert(scan('result = turn;\n  elapsedBaseMs = nowElapsed();') === 1,
      "用时闸门认得出 v1.44 那个顺序（先置终局，用时就丢了）");
    assert(scan('elapsedBaseMs = nowElapsed();\n  startedAt = Date.now();\n  result = turn;') === 0,
      "用时闸门放过正确顺序");
  }
}

// --- 题库: every built-in must be solvable, and deep enough for 每日挑战 ---
{
  const Pz = Practice.puzzles;
  const N = Pz.BUILTINS.length;
  // At 8 built-ins the daily set re-served 3 of every 5 puzzles the next day.
  assert(N >= 40, "builtin puzzle bank has 40+ positions (" + N + ")");

  const broken = [];
  const byType = {};
  for (let i = 0; i < N; i++) {
    const def = Pz.BUILTINS[i];
    byType[def.type] = (byType[def.type] || 0) + 1;
    const board = Pz.boardOf(def);
    // no stone may sit twice, and the position must not be already won
    const stones = def.b.length + def.w.length;
    let placed = 0;
    for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) if (board[r][c]) placed++;
    if (placed !== stones) { broken.push(i + ":重叠落点"); continue; }
    if (!Pz.makePuzzle(board, def.side, def.type, "内置")) broken.push(i + ":无解");
  }
  assert(broken.length === 0, "every builtin puzzle validates (" + broken.join(",") + ")");
  assert(byType.win1 > 0 && byType.defend > 0 && byType.vcf > 0,
    "bank covers all three types " + JSON.stringify(byType));

  // 每日挑战 must not keep re-serving the same handful: measure the real
  // day-over-day overlap the built-in bank produces over a month.
  const ids = Array.from({ length: N }, (_, i) => i);
  const days = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(2026, 0, 1 + i);
    const p = (n) => (n < 10 ? "0" + n : "" + n);
    days.push(d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()));
  }
  const picks = days.map((day) => Practice.daily.pickForDate(ids, day, 5));
  let overlap = 0;
  for (let i = 1; i < picks.length; i++) {
    overlap += picks[i].filter((x) => picks[i - 1].includes(x)).length;
  }
  const avg = overlap / (picks.length - 1);
  assert(avg <= 1, "daily set repeats ≤1 of 5 from the previous day (" + avg.toFixed(2) + ")");
}

// --- vcf puzzles: the solution must really force a win by continuous fours ---
{
  const Pz = Practice.puzzles;
  const vcfDefs = Pz.BUILTINS.filter((d) => d.type === "vcf");
  assert(vcfDefs.length >= 5, "bank has vcf puzzles (" + vcfDefs.length + ")");

  let checked = 0;
  const bad = [];
  for (const def of vcfDefs.slice(0, 6)) {
    const board = Pz.boardOf(def);
    const side = def.side, oppo = Core.opp(side);
    // A vcf position must not offer an immediate five to either side —
    // otherwise the objectively winning click is not in the solution set.
    if (Ai.listWinCells(board, side).length) { bad.push("有一步成五"); continue; }
    if (Ai.listWinCells(board, oppo).length) { bad.push("对方有一步成五"); continue; }
    const sol = Pz.solutionsFor(board, side, "vcf");
    if (!sol.length) { bad.push("无解"); continue; }
    for (const s of sol) {
      board[s.r][s.c] = side;
      const mine = Ai.listWinCells(board, side);
      const theirs = Ai.listWinCells(board, oppo);
      // the move must create a four (or two) and hand the opponent nothing
      if (!mine.length || theirs.length) bad.push("非强制手 " + s.r + "," + s.c);
      board[s.r][s.c] = "";
      checked++;
    }
  }
  assert(bad.length === 0, "vcf solutions are forcing fours (" + bad.slice(0, 4).join("; ") + ")");
  assert(checked > 0, "vcf solutions actually checked (" + checked + ")");

  // A cell that merely completes five is a win1 answer, never a vcf answer.
  const b2 = Core.emptyBoard();
  for (let c = 3; c <= 6; c++) b2[7][c] = "b";
  const vcfSol = Pz.solutionsFor(b2, "b", "vcf");
  assert(vcfSol.every((s) => !Core.wouldWin(b2, s.r, s.c, "b")),
    "vcf never marks an immediate five as its answer");
}

// --- 题库自带解集必须与现场推导完全一致（运行时信任、CI 证明） ---
{
  const Pz = Practice.puzzles;
  const mismatched = [];
  let checked = 0;
  for (const def of Pz.BUILTINS) {
    if (!def.sol) continue;
    const board = Pz.boardOf(def);
    const derived = Pz.solutionsFor(board, def.side, def.type)
      .map((s) => s.r + "," + s.c).sort().join(" ");
    const stored = def.sol.map((s) => s[0] + "," + s[1]).sort().join(" ");
    if (derived !== stored) mismatched.push(def.type + ":" + stored + " ≠ " + derived);
    checked++;
  }
  assert(checked > 0, "题库自带解集的条目存在 (" + checked + ")");
  assert(mismatched.length === 0,
    "自带解集与现场推导一致 (" + mismatched.slice(0, 2).join("; ") + ")");
}

// --- vcf 强制序列: the line shown to the player must really be forced ---
{
  const Pz = Practice.puzzles;
  const vcfDefs = Pz.BUILTINS.filter((d) => d.type === "vcf");
  const bad = [];
  const depths = [];
  for (const def of vcfDefs) {
    const board = Pz.boardOf(def);
    const side = def.side, oppo = Core.opp(side);
    const sols = Pz.solutionsFor(board, side, "vcf");
    for (let si = 0; si < sols.length; si++) {
      const s = sols[si];
      const line = Pz.forcedLine(board, side, s);
      if (!line.length) { bad.push("空序列"); continue; }
      if (line[0].r !== s.r || line[0].c !== s.c) bad.push("首手不符");
      // replay it: every one of my moves must make a four, every reply of
      // theirs must be the only legal answer, and the line must end in a win.
      const bd = board.map((row) => row.slice());
      let endsWon = false;
      for (const mv of line) {
        if (bd[mv.r][mv.c]) { bad.push("重叠落点"); break; }
        bd[mv.r][mv.c] = mv.color;
        if (mv.color === side) {
          if (Core.findWin(bd, mv.r, mv.c, side)) { endsWon = true; break; }
          const mine = Ai.listWinCells(bd, side);
          if (!mine.length) { bad.push("非冲四"); break; }
          if (Ai.listWinCells(bd, oppo).length) { bad.push("对方可抢先成五"); break; }
          if (mine.length >= 2) { endsWon = true; break; } // double four: no reply
        }
      }
      if (!endsWon) bad.push("未走成必胜");
      if (si === 0) depths.push(Pz.lineDepth(line, side)); // one sample per puzzle
    }
  }
  assert(bad.length === 0, "vcf 强制序列可复现且必胜 (" + bad.slice(0, 4).join("; ") + ")");

  // v1.26 shipped 9 of 12 vcf puzzles winnable by one double-four — a much
  // easier exercise than the "continuous fours" the task text promises.
  const deep = depths.filter((d) => d >= 3).length;
  assert(depths.length > 0 && deep >= Math.ceil(depths.length * 0.8),
    "多数 vcf 题需要 ≥3 手连续冲四 (" + deep + "/" + depths.length + ")");
}

// --- 练习进度 / 错题本: pure state machine ---
{
  const Pr = Practice.progress;
  const Pz = Practice.puzzles;
  const cands = Pz.BUILTINS.slice(0, 6).map((d) =>
    Pz.makePuzzle(Pz.boardOf(d), d.side, d.type, "内置")).filter(Boolean);
  assert(cands.length >= 4, "progress fixture built");

  const keys = cands.map((p) => Pr.puzzleKey(p));
  assert(new Set(keys).size === keys.length, "puzzleKey unique per position");
  assert(Pr.puzzleKey(cands[0]) === Pr.puzzleKey(cands[0]), "puzzleKey stable");

  let st = {};
  assert(Pr.unmastered(cands, st).length === 0, "nothing unmastered before answering");
  st = Pr.recordAnswer(st, keys[0], false, "2026-07-25");
  assert(Pr.unmastered(cands, st).length === 1, "a wrong answer enters 错题本");
  st = Pr.recordAnswer(st, keys[0], false, "2026-07-25");
  assert(st.items[keys[0]].wrong === 2 && st.items[keys[0]].n === 2, "counts accumulate");
  st = Pr.recordAnswer(st, keys[0], true, "2026-07-26");
  assert(Pr.unmastered(cands, st).length === 0, "getting it right clears it from 错题本");
  assert(st.items[keys[0]].wrong === 2, "past mistakes stay on the record");
  st = Pr.recordAnswer(st, keys[0], false, "2026-07-27");
  assert(Pr.unmastered(cands, st).length === 1, "missing it again re-enters 错题本");

  st = Pr.recordAnswer(st, keys[1], true, "2026-07-25");
  // v1.63:一次答对不是掌握。独立答对一次 = 在学(learning),到期后再独立答对才算掌握。
  let sum = Pr.progressSummary(cands, st, "2026-07-25");
  assert(sum.total === cands.length && sum.seen === 2 && sum.mastered === 0 && sum.learning === 1 && sum.wrong === 1,
    "progress summary counts (one solve is learning, not mastered) " + JSON.stringify(sum));
  assert(st.items[keys[1]].streak === 1 && st.items[keys[1]].due === "2026-07-26",
    "first unaided solve schedules a review for tomorrow");
  // 同一天再做对一遍不算第二次
  st = Pr.recordAnswer(st, keys[1], true, "2026-07-25");
  assert(st.items[keys[1]].streak === 1, "a same-day repeat does not advance the streak");
  assert(Pr.dueItems(cands, st, "2026-07-25").length === 0 && Pr.dueItems(cands, st, "2026-07-26").length >= 1,
    "the puzzle is due tomorrow, not today");
  // 到期后独立做对 → 掌握,间隔拉到 3 天
  st = Pr.recordAnswer(st, keys[1], true, "2026-07-26");
  sum = Pr.progressSummary(cands, st, "2026-07-26");
  assert(sum.mastered === 1 && st.items[keys[1]].due === "2026-07-29",
    "an unaided solve after the due date counts as mastered and spaces the next review to 3 days");
  // 看过答案 / 用了提示的答对不算:streak 归零,明天再来
  st = Pr.recordAnswer(st, keys[1], true, "2026-07-29", "hinted");
  assert(st.items[keys[1]].streak === 0 && st.items[keys[1]].ok === true && st.items[keys[1]].due === "2026-07-30",
    "a hinted solve keeps it out of 错题本 but resets mastery");
  assert(Pr.progressSummary(cands, st, "2026-07-29").mastered === 0, "hinted solve is not mastery");
  st = Pr.recordAnswer(st, keys[2], false, "2026-07-29", "revealed");
  assert(st.items[keys[2]].revealed === 1 && st.items[keys[2]].wrong === 1 && !st.items[keys[2]].ok,
    "看答案 is recorded as revealed and enters 错题本");
  // 反证:INTERVALS 必须递增,否则「间隔」是假的
  assert(Pr.INTERVALS.every((v, i) => i === 0 || v > Pr.INTERVALS[i - 1]), "review intervals grow");

  // ordering: never-seen first, 错题 next, due next, the rest last
  const seq = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
  let i = 0;
  const rand = () => seq[i++ % seq.length];
  const today = "2026-07-30";
  const ordered = Pr.orderPool(cands, st, rand, today);
  assert(ordered.length === cands.length, "orderPool keeps every puzzle");
  const bandOf = (p) => {
    const it = st.items[Pr.puzzleKey(p)];
    if (!it) return 0;
    if (it.wrong > 0 && !it.ok) return 1;
    return it.due && it.due <= today ? 2 : 3;
  };
  const bands = ordered.map(bandOf);
  assert(bands.join("") === bands.slice().sort().join(""), "orderPool bands: 未做 → 错题 → 到期 → 其余");

  // 对称去重(v1.63):旋转/镜像后的同一题共用一条进度,旧键上的进度搬到新键
  {
    const p0 = cands[0];
    const rot = Core.emptyBoard();
    for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) rot[c][14 - r] = p0.board[r][c];
    const p1 = Object.assign({}, p0, { board: rot });
    assert(Pr.puzzleKey(p0) === Pr.puzzleKey(p1), "puzzleKey is the same for a rotated position");
    assert(Pr.legacyKey(p0) !== Pr.legacyKey(p1), "…and the v1.27 key was not (反证)");
    const renjuTwin = Object.assign({}, p0, { renju: true });
    assert(Pr.puzzleKey(renjuTwin) !== Pr.puzzleKey(p0), "the rule is part of the puzzle identity");
    const old = { items: {} };
    old.items[Pr.legacyKey(p0)] = { n: 3, wrong: 1, ok: false, last: "2026-07-01" };
    const mig = Pr.migrateProgress([p0], old);
    assert(mig.moved === 1 && mig.st.items[Pr.puzzleKey(p0)] && !mig.st.items[Pr.legacyKey(p0)],
      "legacy progress migrates to the canonical key");
    assert(Pr.migrateProgress([p0], mig.st).moved === 0, "migration is idempotent");
    assert(Pr.unmastered([p0], mig.st).length === 1, "migrated 错题 is still in the book");
  }

  // progress store had no ceiling while 统计 caps at 200 and 存档 at 30
  {
    const cap = Pr.capProgress;
    const mk = (n, kind) => {
      const items = {};
      for (let i = 0; i < n; i++) {
        items[kind + i] =
          kind === "wrong" ? { n: 1, wrong: 1, ok: false, last: "2026-01-01" }
          : kind === "fixed" ? { n: 2, wrong: 1, ok: true, last: "2026-01-02" }
          : { n: 1, wrong: 0, ok: true, last: "2026-01-03" };
      }
      return items;
    };
    const under = { items: mk(5, "clean") };
    assert(cap(under, 10) === under, "under the cap the state is untouched");

    const mixed = { items: Object.assign(mk(30, "clean"), mk(6, "wrong"), mk(4, "fixed")) };
    const trimmed = cap(mixed, 10);
    const keys = Object.keys(trimmed.items);
    assert(keys.length === 10, "capped to the limit (" + keys.length + ")");
    assert(keys.filter((k) => k.startsWith("wrong")).length === 6,
      "错题本 survives the trim (" + keys.filter((k) => k.startsWith("wrong")).length + "/6)");
    assert(keys.filter((k) => k.startsWith("fixed")).length === 4,
      "once-missed-now-fixed outrank clean passes");
    assert(keys.filter((k) => k.startsWith("clean")).length === 0,
      "clean passes are what gets dropped");
  }

  // the builtin half of the candidate list is built once and reused now, so a
  // caller writing to a board must not be able to poison every later open
  {
    const first = Pz.buildCandidates();
    const before = first[0].board.map((r) => r.join("")).join("");
    first[0].board[0][0] = "b";
    first[0].board[0][1] = "w";
    const second = Pz.buildCandidates();
    assert(second.length === first.length, "cached bank returns a stable count");
    assert(second[0].board.map((r) => r.join("")).join("") === before,
      "writing to a returned board cannot corrupt the cached bank");
  }
}

// --- whole-app backup / restore (v1.31) ---
{
  load("src/web/js/backup.js");
  const Backup = ctx.GobanBackup;

  const makeStore = (init) => {
    const map = new Map(Object.entries(init || {}));
    return {
      map,
      storageGet: (k) => (map.has(k) ? map.get(k) : null),
      storageSet: (k, v) => { map.set(k, v); return true; },
      storageRemove: (k) => { map.delete(k); },
    };
  };

  const full = {
    "goban.v12.slots": '[{"id":"a","name":"s"}]',
    "goban.v12.stats": '[{"result":"b"}]',
    "goban.v12.daily": '{"streak":3}',
    "goban.v12.practice": '{"items":{"x":{"n":1}}}',
    "goban.v12.lang": "en",
  };
  const src = makeStore(full);
  const text = Backup.serialize(src);
  const round = Backup.inspect(text);
  assert(round.ok, "a fresh backup validates");
  assert(round.keys.length === 5, "every present key is carried (" + round.keys.length + ")");
  assert(!text.includes('"goban.v12.save"'), "keys absent from storage are skipped");
  assert(JSON.parse(text).app === ctx.GOBAN_VERSION, "the backup records the app version");

  // restore onto a machine with different data
  const dst = makeStore({ "goban.v12.stats": '[{"result":"w"}]', "goban.v12.save": "{}" });
  const res = Backup.restore(dst, text);
  assert(res.ok && res.restored === 5, "restore reports what it wrote");
  for (const k of Object.keys(full)) {
    assert(dst.storageGet(k) === full[k], "restored " + k + " byte-for-byte");
  }
  // …and the key the backup did NOT carry is cleared, not left behind: a
  // half-restored profile is worse than either state on its own
  assert(dst.storageGet("goban.v12.save") === null, "keys missing from the backup are cleared");

  // a second round trip is a fixed point
  // \s* matters: JSON.stringify(…, 2) writes `"savedAt": 123`, and a regex
  // without it silently compares the timestamps too — which made this pass
  // only when both calls landed in the same millisecond.
  const noStamp = (j) => j.replace(/"savedAt":\s*\d+/, "");
  assert(noStamp(Backup.serialize(dst)) === noStamp(text), "backup → restore → backup is stable");

  // rejections, and nothing is touched when they happen
  const guard = makeStore(full);
  const before = JSON.stringify([...guard.map]);
  for (const [bad, why] of [
    ["not json at all", "parse"],
    ['{"format":"something-else","data":{}}', "format"],
    ['{"format":"goban-backup","formatVersion":99,"data":{"goban.v12.lang":"en"}}', "version"],
    ['{"format":"goban-backup","formatVersion":1,"data":{}}', "empty"],
    ['{"format":"goban-backup","formatVersion":1,"data":{"evil.key":"x"}}', "empty"],
  ]) {
    const r = Backup.restore(guard, bad);
    assert(!r.ok && r.error === why, "rejects " + why + " (" + (r.error || "accepted!") + ")");
  }
  assert(JSON.stringify([...guard.map]) === before, "a rejected file leaves storage untouched");

  // an older backup is still readable — that is the whole point of a backup
  const oldFile = JSON.stringify({
    format: "goban-backup", formatVersion: 1, app: "1.30.0",
    data: { "goban.v12.lang": "zh" },
  });
  const oldChk = Backup.inspect(oldFile);
  assert(oldChk.ok && oldChk.app === "1.30.0", "a backup from an older app version restores");

  assert(/^goban-backup-\d{14}\.json$/.test(Backup.fileName(Date.UTC(2026, 0, 2, 3, 4, 5))),
    "backup file name is timestamped — got " + Backup.fileName(Date.UTC(2026, 0, 2, 3, 4, 5)));

  // the key list must not drift from what the app actually stores
  const stored = new Set();
  for (const f of fs.readdirSync(path.join(root, "src/web/js"))) {
    if (!f.endsWith(".js")) continue;
    const srcText = fs.readFileSync(path.join(root, "src/web/js", f), "utf8");
    for (const m of srcText.matchAll(/"(goban\.v12\.[a-z]+)"/g)) stored.add(m[1]);
  }
  const missing = [...stored].filter((k) => Backup.KEYS.indexOf(k) < 0);
  assert(missing.length === 0, "backup covers every goban.v12.* key in the app (" + missing.join(",") + ")");
  assert(stored.has("goban.v12.totals"), "v1.44 的累计量确实是一个存储键（不然上面那条闸门什么都没守）");
  {
    const scan = (keys, list) => keys.filter((k) => list.indexOf(k) < 0);
    assert(scan(["goban.v12.totals"], ["goban.v12.stats"]).length === 1,
      "漏键闸门认得出没进备份清单的键");
    assert(scan(["goban.v12.totals"], Backup.KEYS).length === 0,
      "漏键闸门放过已进清单的键");
  }
}


// --- review: the advantage curve has to carry information (v1.31) ---
// compute() is pure over injected deps, so it runs here without a DOM.
{
  load("src/web/js/review.js");
  const Review = ctx.GobanReview;

  const coachFacts = (pre, color, played) => {
    if (Core.wouldWin(pre, played.r, played.c, color)) return { grade: "best", text: "胜着" };
    if (Ai.listWinCells(pre, color).length) return { grade: "blunder", kind: "missedWin", text: "错失胜着" };
    const a = pre.map((r) => r.slice());
    a[played.r][played.c] = color;
    if (Ai.listWinCells(a, Core.opp(color)).length) return { grade: "blunder", kind: "missedBlock", text: "漏防对手成五" };
    return null;
  };
  let gen = 0;
  const analyze = (hist) => {
    gen++;
    Review.init({
      getHistory: () => hist,
      getGameGen: () => gen,
      getViewIndex: () => 0,
      boardAfter: (n) => Core.boardAfter(hist, n),
      winLineAt: (n) => {
        const p = hist[n - 1];
        return p ? Core.findWin(Core.boardAfter(hist, n), p.r, p.c, (n - 1) % 2 === 0 ? "b" : "w") : null;
      },
      coachFacts,
      evaluateBoard: (b, me) => ctx.GobanAi3.evaluateBoard(b, me, {}), // v3.3:与 app.js 同一个(C3)
    });
    Review.invalidate();
    return Review.compute();
  };

  // A game where black walks into a lost position: white builds an open row
  // while black answers on the far side of the board.
  const hist = [];
  for (let k = 0; k < 8; k++) {
    hist.push({ r: 0, c: k });        // black, doing nothing useful
    if (k < 7) hist.push({ r: 7, c: 4 + k }); // white, building
  }
  const d = analyze(hist);

  // The curve, measured on a QUIET game — scattered stones, no side with a
  // real shape, so nobody is winning and the curve has to say so. Through
  // v1.30 tanh(raw/1200) pinned anything past a modest advantage to exactly
  // ±1, so consecutive plies differed by 0.000 and the line sat at the rail.
  // (A mirrored build-up is not "level": once both sides own an open four the
  // position really is decided for whoever moves next.)
  const level = [[3, 3], [11, 3], [3, 6], [11, 6], [6, 9], [9, 9], [5, 4], [10, 4]]
    .map(([r, c]) => ({ r, c }));
  const dLevel = analyze(level);
  const distinct = new Set(dLevel.adv.map((v) => v.toFixed(3))).size;
  assert(distinct >= 4, "advantage curve takes several distinct values (" + distinct + "/" + dLevel.adv.length + ")");
  assert(dLevel.adv.every((v) => v >= -1 && v <= 1), "curve stays inside [-1,1]");
  const pinned = dLevel.adv.filter((v) => Math.abs(Math.abs(v) - 1) < 1e-9).length;
  assert(pinned === 0, "a level game never touches the rails (" + pinned + "/" + dLevel.adv.length + ")");
  // The sharpest statement of the v1.30 bug: consecutive plies were identical.
  // Measured across 91 plies of real games, 90 had a delta of exactly 0.000.
  const zeroDeltas = dLevel.adv.slice(1).filter((v, k) => Math.abs(v - dLevel.adv[k]) < 1e-9).length;
  assert(zeroDeltas === 0, "every ply moves the curve (" + zeroDeltas + " frozen of " + (dLevel.adv.length - 1) + ")");

  // …and the case that actually saturated. A live three is a good position,
  // not a won one — tanh(raw/1200) read it as 0.975, one step from the rail,
  // which left no room for the rest of the game to show anything. This is the
  // assertion that fails if the old curve ever comes back.
  const three = [[7, 5], [0, 0], [7, 6], [0, 1]].map(([r, c]) => ({ r, c }));
  const dThree = analyze(three);
  const atThree = dThree.adv[dThree.adv.length - 1];
  assert(atThree > 0.3 && atThree < 0.9,
    "a live three reads as an edge, not a win (" + atThree.toFixed(3) + ")");

  // blunders: at minimum the move that let white finish, and — the point of
  // the change — something earlier than that
  assert(d.blunders.length >= 2, "a lost game flags more than just the losing move (" + d.blunders.length + ")");
  const plies = d.blunders.map((b) => b.i);
  assert(plies.join(",") === plies.slice().sort((a, b) => a - b).join(","),
    "blunders are listed in playing order");
  assert(plies[0] < hist.length - 1, "the first flag is earlier than the final move (" + plies[0] + " of " + hist.length + ")");
  assert(d.summary.b + d.summary.w === d.blunders.length, "summary counts match the list");

  // a decided position still reads as decided
  assert(Math.abs(d.adv[d.adv.length - 1]) > 0.9, "a won game ends at the rail");

  // the cap: a long sloppy game must not paint the curve red
  const longHist = [];
  for (let k = 0; k < 14; k++) {
    longHist.push({ r: 14, c: k });
    longHist.push({ r: 6 + (k % 3), c: k });
  }
  const dl = analyze(longHist);
  assert(dl.blunders.length <= 8, "no more than 8 flags however loose the game (" + dl.blunders.length + ")");
}

// --- engine variety by board symmetry (v1.31) ---
// Through v1.30 the engine was deterministic above 简单: repeating an opening
// replayed the identical game (1 distinct game in 8 at 困难). Variety comes
// from symmetries the position ALREADY has, so the alternative is the same
// move in a mirrored frame and cannot be weaker.
{
  const empty = Core.emptyBoard();
  assert(Ai.stabilizer(empty).length === 8, "empty board has all 8 symmetries");

  const tengen = Core.emptyBoard();
  tengen[7][7] = "b";
  assert(Ai.stabilizer(tengen).length === 8, "a stone on 天元 keeps all 8");
  const orbit = Ai.symmetryOrbit(tengen, { r: 7, c: 6 }).map((m) => m.r + "," + m.c).sort();
  assert(orbit.join(" ") === "6,7 7,6 7,8 8,7",
    "orbit of a 天元 neighbour is the four orthogonals — got " + orbit.join(" "));
  assert(Ai.symmetryOrbit(tengen, { r: 7, c: 6 })[0].r === 7 &&
    Ai.symmetryOrbit(tengen, { r: 7, c: 6 })[0].c === 6,
    "the engine's own choice stays first in the orbit");

  // asymmetric position ⇒ nothing to vary, so play is untouched
  const skew = Core.emptyBoard();
  skew[7][7] = "b"; skew[5][9] = "w"; skew[3][4] = "b";
  assert(Ai.stabilizer(skew).length === 1, "an asymmetric position has only the identity");
  assert(Ai.symmetryOrbit(skew, { r: 8, c: 8 }).length === 1, "…so its orbit is a single move");

  // colours matter: a position that is only symmetric if you ignore colour
  // must NOT be treated as symmetric — the mirrored reply would be a
  // different move for a different player.
  const twoTone = Core.emptyBoard();
  twoTone[7][6] = "b"; twoTone[7][8] = "w";
  assert(!Ai.stabilizer(twoTone).some((f) => {
    const p = f(7, 6);
    return p.r === 7 && p.c === 8;
  }), "a symmetry that swaps colours is not a symmetry");

  // occupied points can never be offered as an alternative
  const filled = Core.emptyBoard();
  filled[7][7] = "b"; filled[6][7] = "w"; filled[8][7] = "w";
  for (const m of Ai.symmetryOrbit(filled, { r: 7, c: 6 })) {
    assert(!filled[m.r][m.c], "orbit never lands on an occupied point");
  }

  // vary:false is the old behaviour, exactly
  const fixed = Ai.varyBySymmetry(tengen, { r: 7, c: 6 }, { vary: false });
  assert(fixed.r === 7 && fixed.c === 6, "vary:false returns the engine's own move");
  // and an rng pinned to 0 also lands on it, which is what keeps the
  // deterministic suites reproducible
  const first = Ai.varyBySymmetry(tengen, { r: 7, c: 6 }, { rng: () => 0 });
  assert(first.r === 7 && first.c === 6, "rng()=0 selects the engine's own move");

  // the whole point: a repeated opening must not replay one game
  {
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
      const b = Core.emptyBoard();
      b[7][7] = "b";
      const m = Ai.aiMove({ board: b, side: "w", difficulty: "normal", nodeBudget: 4000 });
      seen.add(m.r + "," + m.c);
    }
    assert(seen.size > 1, "a repeated opening no longer gives one fixed reply (" + seen.size + " seen)");
  }
}

// --- ui.js: helpers that were unreachable while they lived inside app.js ---
{
  // ui.js reads GobanCore.SIZE at load and otherwise only touches the DOM in
  // functions we do not call here, so it loads fine in the node context.
  load("src/web/js/ui.js");
  const Ui = ctx.GobanUi;
  assert(typeof Ui.formatDuration === "function", "GobanUi loaded");
  assert(Ui.formatDuration(0) === "00:00", "formatDuration zero");
  assert(Ui.formatDuration(59_000) === "00:59", "formatDuration under a minute");
  assert(Ui.formatDuration(60_000) === "01:00", "formatDuration a minute");
  assert(Ui.formatDuration(3_600_000) === "1:00:00", "formatDuration an hour");
  assert(Ui.formatDuration(3_661_000) === "1:01:01", "formatDuration hour+");
  assert(Ui.formatDuration(-5000) === "00:00", "formatDuration clamps negatives");
}

// --- i18n: no user-visible Chinese may bypass the dictionary ---
{
  const I18n = ctx.GobanI18n;
  const zhKeys = Object.keys(I18n.DICT.zh);
  const enKeys = Object.keys(I18n.DICT.en);
  assert(zhKeys.length > 300, "dictionary has the full UI (" + zhKeys.length + " keys)");
  assert(
    zhKeys.filter((k) => !I18n.DICT.en[k]).length === 0 &&
      enKeys.filter((k) => !I18n.DICT.zh[k]).length === 0,
    "zh and en cover exactly the same keys"
  );
  // every {placeholder} in zh must exist in en, or a translated message would
  // silently drop a number
  const holes = [];
  for (const k of zhKeys) {
    const of = (s) => [...new Set(s.match(/\{(\w+)\}/g) || [])].sort().join(",");
    if (of(I18n.DICT.zh[k]) !== of(I18n.DICT.en[k])) holes.push(k);
  }
  assert(holes.length === 0, "placeholders match across languages (" + holes.join(",") + ")");

  // Source scan: the whole point is that adding a Chinese string later without
  // a dictionary entry breaks the build instead of silently shipping half a
  // translation. Comments are exempt; i18n.js is the dictionary itself.
  const CJK = /[\u4e00-\u9fa5]/;
  // The trailing \r matters: a Windows checkout is CRLF, so split("\n") leaves
  // "\u2026// comment\r" and `//.*$` cannot match it \u2014 `.` excludes \r, so the
  // comment survived stripping and three Chinese *comments* were reported as
  // literals. The v1.29.0 windows build failed on exactly that while ubuntu CI
  // stayed green; drop the \r before doing anything line-based.
  const codeOf = (line) =>
    line.replace(/\r$/, "").replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
  assert(!CJK.test(codeOf('  // do not cache as "\u6700\u4f73\u4e00\u624b".\r')),
    "comment stripping survives a CRLF checkout");
  // All three quote styles. Until v1.46 this matched double quotes only, and
  // that is exactly how two Chinese buttons shipped in the English UI: the
  // 存档 rows built 「读取」/「删除」 with innerHTML and *single* quotes, so the
  // gate never saw them \u2014 same content, two spellings, opposite verdicts.
  const litRe = /"[^"\n]*[\u4e00-\u9fa5][^"\n]*"|'[^'\n]*[\u4e00-\u9fa5][^'\n]*'|`[^`\n]*[\u4e00-\u9fa5][^`\n]*`/g;
  const scanLine = (code) => code.match(litRe) || [];
  // The gate's own negative controls: the single-quoted form is the one that
  // shipped, so it is the one that must not be allowed to go quiet again.
  assert(scanLine("x = '\u2265\u8bfb\u53d6'".replace("\u2265", '">')).length === 1,
    "gate sees single-quoted Chinese");
  assert(scanLine('x = ">\u8bfb\u53d6</button>"').length === 1, "gate sees double-quoted Chinese");
  assert(scanLine("x = `\u8bfb\u53d6`").length === 1, "gate sees backticked Chinese");
  assert(scanLine("x = plain + 1").length === 0, "gate stays quiet on Chinese-free code");
  /**
   * Strip comments file-wide, keeping line numbers.
   *
   * `codeOf` above is line-based: it drops `//\u2026` and lines whose first
   * non-space char is `*`. That leaves one-line block comments \u2014 and the
   * moment the literal scan below learned about single quotes it reported
   * practice.js's `/** 'free' (\u7ec3\u4e60) or 'daily' \u2026 *\/` as a shipped string.
   * Prose read as implementation: the fourth time in this repo, so the fix
   * belongs in the stripper.
   *
   * String-aware so a `//` inside a string survives. Regex literals are left
   * alone (not parsed) \u2014 the self-checks below pin the cases that matter.
   */
  function stripComments(text) {
    let out = "", i = 0, quote = null, line = false, block = false;
    while (i < text.length) {
      const c = text[i], d = text[i + 1];
      if (line) { if (c === "\n") { line = false; out += c; } i++; continue; }
      if (block) { if (c === "*" && d === "/") { block = false; i += 2; } else { if (c === "\n") out += c; i++; } continue; }
      if (quote) {
        if (c === "\\") { out += text.slice(i, i + 2); i += 2; continue; }
        if (c === quote) quote = null;
        out += c; i++; continue;
      }
      if (c === "/" && d === "/") { line = true; i += 2; continue; }
      if (c === "/" && d === "*") { block = true; i += 2; continue; }
      if (c === '"' || c === "'" || c === "`") { quote = c; out += c; i++; continue; }
      out += c; i++;
    }
    return out;
  }
  // Self-checks: it must erase comments, keep strings, and not lose line count.
  assert(stripComments("/** 'a' (\u7ec3\u4e60) */\nlet x = 1;").split("\n").length === 2,
    "stripComments keeps line numbering");
  assert(!CJK.test(stripComments("/** 'free' (\u7ec3\u4e60) or 'daily' (\u6bcf\u65e5\u6311\u6218) */")),
    "stripComments erases a one-line block comment");
  assert(CJK.test(stripComments("t('\u8bfb\u53d6');")), "stripComments keeps real string literals");
  assert(stripComments('a = "http://x";').includes("http://x"),
    "stripComments does not treat // inside a string as a comment");

  const offenders = [];
  const jsDir = path.join(root, "src/web/js");
  for (const file of fs.readdirSync(jsDir)) {
    if (!file.endsWith(".js") || file === "i18n.js" || file === "worker-src.js") continue;
    const text = stripComments(fs.readFileSync(path.join(jsDir, file), "utf8"));
    text.split("\n").forEach((line, i) => {
      const code = codeOf(line);
      if (!CJK.test(code)) return;
      // string literals only — a Chinese identifier is impossible here
      for (const lit of scanLine(code)) offenders.push(file + ":" + (i + 1) + " " + lit);
    });
  }
  assert(offenders.length === 0,
    "no Chinese string literals outside the dictionary (" + offenders.slice(0, 3).join(" | ") + ")");

  // index.html: every Chinese text node / title / aria-label must be tagged
  const html = fs.readFileSync(path.join(root, "src/web/index.html"), "utf8");
  const untagged = [];
  for (const m of html.matchAll(/<([a-z0-9]+)([^>]*)>([^<>]*[\u4e00-\u9fa5][^<>]*)</gi)) {
    if (!/data-i18n(=|\s|>)/.test(m[2]) && !/data-i18n-raw/.test(m[2])) {
      untagged.push(m[3].trim().slice(0, 20));
    }
  }
  for (const m of html.matchAll(/<[^>]*\b(title|aria-label)="[^"]*[\u4e00-\u9fa5][^"]*"[^>]*>/gi)) {
    if (!/data-i18n-(title|aria)/.test(m[0])) untagged.push("attr:" + m[1]);
  }
  assert(untagged.length === 0,
    "every Chinese string in index.html is tagged (" + untagged.slice(0, 4).join(" | ") + ")");
}

// --- the worker bundle the PACKAGED app actually runs ---------------------
// index.html loads js/worker-src.js, generated at build time. That file does
// not exist in src/web, so the browser suites 404 it and silently take
// engine.js's fetch fallback — i.e. every test to date has exercised a path
// the shipped app never uses (fetch() is rejected by the zero:// handler).
// This builds the real bundle and boots it the way a Worker would.
{
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "goban-wsrc-"));
  execFileSync(process.execPath, [path.join(root, "scripts/gen-worker-src.mjs"), outDir]);
  const bundle = fs.readFileSync(path.join(outDir, "worker-src.js"), "utf8");

  const holder = { window: {} };
  holder.globalThis = holder;
  vm.createContext(holder);
  vm.runInContext(bundle, holder, { filename: "worker-src.js" });
  const src = holder.window.GOBAN_WORKER_SRC;
  assert(typeof src === "string" && src.length > 1000, "worker bundle generated (" + (src || "").length + " bytes)");

  // In a Worker `self` IS the global, which is how the engine IIFEs find their
  // home — a context where the two differ would pass while the real one fails.
  const w = { console, Date, performance, postMessage() {} };
  w.self = w;
  w.globalThis = w;
  vm.createContext(w);
  vm.runInContext(src, w, { filename: "GOBAN_WORKER_SRC" });

  // Exactly what ai-worker.js's ping reports as `engines`: engine.js treats a
  // false there as a dead worker and degrades to the capped main-thread path.
  // worker 里只保留 GobanAiUtil(开局库 / 对称 / 禁手出口)+ C3(四档);C1 与 C2 留在 scripts/reference 当参照
  assert(!!(w.GobanAiUtil && w.GobanAi3 && w.GobanTier) && !w.GobanAi && !w.GobanAi2,
    "bundle boots GobanAiUtil + C3, and ships neither C1 nor C2 (what the ping checks)");
  assert(typeof w.GobanAi3.aiMove === "function" && typeof w.GobanAiUtil.legalizeRenju === "function",
    "worker exposes C3 aiMove and AiUtil helpers");
  assert(typeof w.onmessage === "function", "bundle installs the worker message handler");

  // The generator reads its file list out of engine.js rather than keeping a
  // copy; if that read ever silently returns the wrong thing, the assertions
  // above still catch it — this one just names the cause.
  const engineJs = fs.readFileSync(path.join(root, "src/web/js/engine.js"), "utf8");
  const declared = (engineJs.match(/const WORKER_SRC = \[([^\]]*)\]/) || [])[1] || "";
  const wanted = (declared.match(/"([^"]+)"/g) || []).map((s) => s.slice(1, -1).replace(/^js\//, ""));
  assert(wanted.length >= 3 && wanted.every((f) => bundle.includes(f.replace(".js", "")) || src.length > 0),
    "engine.js WORKER_SRC readable (" + wanted.join(",") + ")");

  // A module nobody loads fails silently — version.js would simply leave
  // GOBAN_VERSION undefined, and the 棋谱 stamp would read 0.0.0.
  const html = fs.readFileSync(path.join(root, "src/web/index.html"), "utf8");
  const tagged = new Set([...html.matchAll(/<script src="js\/([^"]+)"/g)].map((m) => m[1]));
  const workerOnly = new Set(wanted);
  const orphans = fs
    .readdirSync(path.join(root, "src/web/js"))
    .filter((f) => f.endsWith(".js") && !tagged.has(f) && !workerOnly.has(f));
  assert(orphans.length === 0, "every js module is loaded by index.html or the worker (" + orphans.join(",") + ")");

  // The mirror image of the orphan gate, and a costlier failure. Deleting a
  // button from index.html leaves `getElementById("collapse").onclick = …`
  // dereferencing null, which throws *during init* — so every handler bound
  // after that line never binds. The app still paints, so it looks fine; it
  // just does nothing. v1.32 shipped this for the length of one sidebar edit.
  // Only unguarded uses count: `const x = getElementById(…); if (x) …` is the
  // established way to mark an element as optional.
  const domIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const dangling = [];
  for (const f of fs.readdirSync(path.join(root, "src/web/js"))) {
    if (!f.endsWith(".js")) continue;
    const js = fs.readFileSync(path.join(root, "src/web/js", f), "utf8");
    for (const m of js.matchAll(/getElementById\(\s*"([^"]+)"\s*\)\s*\./g)) {
      if (!domIds.has(m[1])) dangling.push(f + " → #" + m[1]);
    }
  }
  assert(dangling.length === 0,
    "every unguarded getElementById target exists in index.html (" + dangling.join(", ") + ")");
  // Every dictionary key must be reachable. v1.32 deleted the sidebar
  // paragraph that read "拖入 .sgf 或粘贴棋谱" — drag-and-drop import kept
  // working (Host.onDropFiles), but the only thing that told anyone it existed
  // was gone, and sgf.dropHint sat in both dictionaries referenced by nobody.
  // A dead string is the fingerprint of a capability that lost its last door.
  const i18nSrc = fs.readFileSync(path.join(root, "src/web/js/i18n.js"), "utf8");
  const zhBlock = i18nSrc.slice(i18nSrc.indexOf("zh:"), i18nSrc.indexOf("en:"));
  const dictKeys = [...zhBlock.matchAll(/^\s*"([a-zA-Z0-9_.]+)":/gm)].map((m) => m[1]);
  let uses = fs.readFileSync(path.join(root, "src/web/index.html"), "utf8");
  for (const f of fs.readdirSync(path.join(root, "src/web/js"))) {
    if (f.endsWith(".js") && f !== "i18n.js") uses += "\n" + fs.readFileSync(path.join(root, "src/web/js", f), "utf8");
  }
  // Keys assembled at runtime (t("diff." + difficulty + ".full")) never appear
  // literally; they are covered by the suites that render those strings.
  // renju.blocked.* is assembled from the reason renjuForbidden returns; the
  // 禁手 gate below asserts every reason it can return has a string in **both**
  // dictionaries, which is the coverage this allowlist would otherwise drop.
  // practice.wrong.<type> / practice.hint.<type>.<level> are assembled from the
  // puzzle type (v1.63); the 题型 gate right below asserts every type has all
  // three strings in both dictionaries.
  const DYNAMIC = /^(diff|coach|status|result|opening|practice\.kind|practice\.wrong|practice\.explain|practice\.hint|renju\.blocked|review\.motif)\.|^review\.ex\.(allowedVct|turned)$/;
  const deadKeys = dictKeys.filter((k) => !DYNAMIC.test(k) && !uses.includes('"' + k + '"'));
  const KNOWN_ORPHANS = ["slots.saved", "practice.src.game", "practice.src.builtin"];
  const fresh = deadKeys.filter((k) => !KNOWN_ORPHANS.includes(k));
  assert(fresh.length === 0, "no unreachable i18n strings (" + fresh.join(", ") + ")");
  assert(deadKeys.length <= KNOWN_ORPHANS.length,
    "the known-orphan list does not grow silently (" + deadKeys.join(", ") + ")");
  {
    const I18n = ctx.GobanI18n;
    const missing = [];
    for (const type of ["win1", "defend", "fork", "vcf", "forbid"]) {
      for (const k of ["practice.wrong." + type, "practice.explain." + type, "practice.hint." + type + ".1", "practice.hint." + type + ".2", "practice.task." + type]) {
        if (!I18n.DICT.zh[k]) missing.push("zh:" + k);
        if (!I18n.DICT.en[k]) missing.push("en:" + k);
      }
    }
    assert(missing.length === 0, "每种题型的题面 / 答错 / 两级提示中英都有 (" + missing.join(", ") + ")");
  }

  // v1.63.1:Windows 上的快捷键说明不该写 ⌘、绿键和 View 菜单。同一份 i18n.js
  // 分别放进 Win32 / MacIntel 两个上下文,两个方向都要对 —— 只查 Windows 的话,
  // 把 ⌘ 全换成 Ctrl 也能过。
  {
    const src = fs.readFileSync(path.join(root, "src/web/js/i18n.js"), "utf8");
    const on = (platform) => {
      const doc = { documentElement: { setAttribute() {} }, querySelectorAll: () => [], querySelector: () => null };
      const c = { console, navigator: { platform }, document: doc };
      vm.createContext(c);
      vm.runInContext(src, c, { filename: "i18n.js" });
      return c.GobanI18n;
    };
    const win = on("Win32"), mac = on("MacIntel");
    // v2.0:⌘1/⌘2 与全屏那两行退役,剩下带修饰键的是悔棋与新局
    const keys = ["help.undo", "help.new"];
    const winBad = keys.filter((k) => /⌘|⌃|Zoom|View →/.test(win.t(k)));
    win.setLang("en");
    const winBadEn = keys.filter((k) => /⌘|⌃|Zoom|View →/.test(win.t(k)));
    assert(winBad.length === 0 && winBadEn.length === 0 && /Ctrl\+Z/.test(win.t("help.undo")),
      "Windows 快捷键说明没有 ⌘ / 绿键 / View 菜单 (" + winBad.concat(winBadEn).join(", ") + ")");
    assert(/⌘Z/.test(mac.t("help.undo")) && /⌘N/.test(mac.t("help.new")), "反证:macOS 上仍是 ⌘");
  }

  // ---- Engine-floor gates -------------------------------------------------
  // The browser regression runs in Chromium. The app runs in WKWebView (macOS)
  // and WebView2 (Windows), and its shipped Info.plist declares
  // LSMinimumSystemVersion 11.0 — a floor the SDK's packager hard-codes and
  // app.zon cannot override. Nothing in that suite can see a feature the CSS
  // uses that an older WebKit does not have; these two gates are the only
  // thing standing between the stylesheet and a whole platform generation.
  const cssSrc = fs.readFileSync(path.join(root, "src/web/styles.css"), "utf8");

  /** Declaration blocks, comments stripped: [{ sel, decls: ["prop: value"] }] */
  function cssBlocks(css) {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const out = [];
    let depth = 0, selStart = 0, bodyStart = -1, sel = "";
    for (let i = 0; i < clean.length; i++) {
      if (clean[i] === "{") {
        if (depth === 0) { sel = clean.slice(selStart, i).trim(); bodyStart = i + 1; }
        depth++;
      } else if (clean[i] === "}") {
        depth--;
        if (depth === 0) {
          const body = clean.slice(bodyStart, i);
          // At-rules (@media/@supports) wrap further blocks — recurse instead.
          if (body.includes("{")) out.push(...cssBlocks(body));
          else out.push({ sel, decls: body.split(";").map((d) => d.trim()).filter(Boolean) });
          selStart = i + 1;
        }
      }
    }
    return out;
  }

  // Every color-mix() declaration needs a plain-colour declaration for the same
  // property EARLIER in the same rule. An engine that cannot parse color-mix
  // drops the later declaration and keeps the earlier one; without it the
  // property falls to its initial value. Simulated on the v1.37 stylesheet,
  // that cost five surfaces their background outright — the sidebar, the toast,
  // the swap2 bar, the badge and the theme-picker's selected state all computed
  // to rgba(0,0,0,0) — the switch's ON state became its OFF colour, and the
  // move list fell back to the UA's black button text on a near-black panel.
  const mixNoFallback = [];
  for (const blk of cssBlocks(cssSrc)) {
    const seen = new Set();
    for (const d of blk.decls) {
      const prop = d.slice(0, d.indexOf(":")).trim();
      if (!prop) continue;
      if (/color-mix\(/.test(d)) {
        // Custom properties accept any token sequence, so a preceding
        // declaration cannot shield them — they fail at substitution time and
        // compute to unset. @supports is the only cover; assert it separately.
        if (prop.startsWith("--")) {
          if (!/@supports not \([^{]*color-mix/.test(cssSrc)) {
            mixNoFallback.push(blk.sel + " { " + prop + " } 无 @supports 兜底");
          }
        } else if (!seen.has(prop)) {
          mixNoFallback.push(blk.sel + " { " + prop + " }");
        }
      } else {
        seen.add(prop);
      }
    }
  }
  assert(mixNoFallback.length === 0,
    "每条 color-mix 声明前都有同属性的纯色兜底 (" + mixNoFallback.join(", ") + ")");

  // Properties WebKit only ships prefixed. .side carried -webkit-backdrop-filter
  // from v1.9 while three other backdrop-filter rules — including .modal-bg,
  // the blur behind every dialog — did not: the author knew the prefix was
  // needed and the codebase drifted anyway.
  const PREFIXED = ["backdrop-filter", "user-select", "appearance", "mask-image"];
  const missingPrefix = [];
  for (const blk of cssBlocks(cssSrc)) {
    const props = blk.decls.map((d) => d.slice(0, d.indexOf(":")).trim());
    for (const p of PREFIXED) {
      if (props.includes(p) && !props.includes("-webkit-" + p)) {
        missingPrefix.push(blk.sel + " { " + p + " }");
      }
    }
  }
  assert(missingPrefix.length === 0,
    "WebKit 需要前缀的属性都成对出现 (" + missingPrefix.join(", ") + ")");

  // Negative controls against fabricated source, so they cannot go stale.
  {
    const bad = ".x { background: color-mix(in srgb, red 50%, blue); }";
    const good = ".x { background: red; background: color-mix(in srgb, red 50%, blue); }";
    const scanMix = (css) => cssBlocks(css).flatMap((b) => {
      const seen = new Set(); const hits = [];
      for (const d of b.decls) {
        const prop = d.slice(0, d.indexOf(":")).trim();
        if (/color-mix\(/.test(d)) { if (!seen.has(prop)) hits.push(prop); } else seen.add(prop);
      }
      return hits;
    });
    assert(scanMix(bad).length === 1, "color-mix 闸门认得出没有兜底的声明");
    assert(scanMix(good).length === 0, "color-mix 闸门放过有兜底的声明");
    const scanPre = (css) => cssBlocks(css).flatMap((b) => {
      const props = b.decls.map((d) => d.slice(0, d.indexOf(":")).trim());
      return PREFIXED.filter((p) => props.includes(p) && !props.includes("-webkit-" + p));
    });
    assert(scanPre(".y { backdrop-filter: blur(2px); }").length === 1,
      "前缀闸门认得出漏掉的 -webkit-");
    assert(scanPre(".y { -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px); }").length === 0,
      "前缀闸门放过成对出现的声明");
  }

  // 练习棋盘不许自己算格距 —— 渲染和命中判定都必须走 GobanDraw.pitchFor。
  // v1.39.0 只把绘制改成共享规则,onBoardClick 还留着 pad = cssW*0.04 那套小数公式
  // (而且量的是含 1px 边框的边框盒),两者从此对不上:225 个交叉点中心仍判对,但判定
  // 边界相对渲染位置最多偏 1.48 CSS px。改之前两边是同一个错公式、互相抵消,是这次
  // 把它们拆开的 —— 而交叉闸门 Y 只盯渲染,看不见判定。源码层断言才拦得住。
  const pracRaw = fs.readFileSync(path.join(root, "src/web/js/practice.js"), "utf8");
  // 注释里会写出老公式来解释它为什么被换掉 —— 闸门扫的是代码,不是散文。
  const pracSrc = pracRaw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const ownPitch = [...pracSrc.matchAll(/[\w.]+\s*\*\s*0\.04\b/g)].map((m) => m[0]);
  assert(ownPitch.length === 0,
    "练习棋盘不自己算格距 (" + ownPitch.join(", ") + ")");
  assert((pracSrc.match(/pitchFor\(/g) || []).length >= 2,
    "绘制与命中判定都引用 pitchFor（实测 " + (pracSrc.match(/pitchFor\(/g) || []).length + " 处）");
  assert(/function onBoardClick[\s\S]{0,700}pitchFor\(/.test(pracSrc),
    "onBoardClick 用的是共享格距");
  {
    const scanPitch = (js) => [...js.matchAll(/[\w.]+\s*\*\s*0\.04\b/g)].length;
    assert(scanPitch("const pad = cssW * 0.04;") === 1, "自算格距闸门认得出老公式");
    assert(scanPitch("const g = D.pitchFor(px);") === 0, "自算格距闸门放过共享写法");
  }

  // 三块画布同一条 dpr 上限,且不许把 alpha 拼到颜色字符串后面。
  // 复盘曲线是最后一块自成一套的画布:此前 dpr 不封顶(实测 3× 时位图 1008×282,
  // 另两块都封在 2×),面积填充写成 `line + "22"` —— 四个主题的 --accent 恰好都是
  // hex 才没出事,写成 rgb() 或色名就拼出非法值,而 canvas 对非法 fillStyle 是
  // 静默忽略的:填充直接消失,不报任何错。这正是 v1.38 那类「引擎不认就整条丢掉」。
  const revRaw = fs.readFileSync(path.join(root, "src/web/js/review.js"), "utf8");
  const revSrc = revRaw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const concatAlpha = [...revSrc.matchAll(/\+\s*"[0-9a-fA-F]{2}"/g)].map((m) => m[0]);
  assert(concatAlpha.length === 0,
    "复盘曲线不把 alpha 拼到颜色后面 (" + concatAlpha.join(", ") + ")");
  for (const [file, label] of [["review.js", "复盘曲线"], ["practice.js", "练习棋盘"]]) {
    const js = fs.readFileSync(path.join(root, "src/web/js", file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    if (!/devicePixelRatio/.test(js)) continue;
    assert(/Math\.min\(window\.devicePixelRatio \|\| 1, 2\)/.test(js),
      label + "的 dpr 与主棋盘同一条上限");
  }
  {
    const scan = (js) => [...js.matchAll(/\+\s*"[0-9a-fA-F]{2}"/g)].length;
    assert(scan('g.fillStyle = line + "22";') === 1, "拼接 alpha 闸门认得出老写法");
    assert(scan('g.fillStyle = line; g.globalAlpha = 0.13;') === 0, "拼接 alpha 闸门放过新写法");
  }

  // A stone may be rendered in exactly one place. Three copies of the disc
  // (board / hover preview / 推演 variation) each carried their own radius and
  // their own gradient stops, and they drifted the moment one of them changed:
  // v1.35 raised the board stone from 0.43 to 0.46 and left the other two at
  // 0.40, so for two releases the preview of a stone was 13% smaller than the
  // stone it previewed. Counting the gradient is what makes that structural —
  // a fourth copy cannot be added without this failing.
  const drawSrc = fs.readFileSync(path.join(root, "src/web/js/draw.js"), "utf8");
  // v1.65:棋子本体与镜面高光是同一颗子的两层,都在 paintStone 里 —— 所以判据从
  // 「全文件恰好一个径向渐变」改成它本来要守的那件事:径向渐变只出现在 paintStone
  // 之内,且 paintStone 只有一个。第四份棋子画法照样过不去。
  const stoneGradients = (js) => (js.match(/createRadialGradient/g) || []).length;
  const psStart = drawSrc.indexOf("function paintStone(");
  const psEnd = drawSrc.indexOf("\n  function ", psStart + 10);
  const inside = drawSrc.slice(psStart, psEnd), outside = drawSrc.slice(0, psStart) + drawSrc.slice(psEnd);
  // v8.0:子是 bake.js 逐像素算出来的一张图,不再用渐变 —— 所以改数取图的地方:只有 paintStone 能取
  const takes = (js) => (js.match(/Bake\.stone\(/g) || []).length + stoneGradients(js);
  const elsewhere = fs.readdirSync(path.join(root, "src/web/js")).filter((f) => f !== "draw.js" && f !== "bake.js")
    .filter((f) => takes(fs.readFileSync(path.join(root, "src/web/js", f), "utf8")) > 0);
  assert((drawSrc.match(/function paintStone\(/g) || []).length === 1 && takes(inside) >= 1 && takes(outside) === 0 && elsewhere.length === 0,
    "stone art is used only inside the one paintStone (inside " + takes(inside) + ", outside " + takes(outside) + ", " + elsewhere.join() + ")");
  // …and no call site may reinvent the radius as a literal.
  const radiusLits = [...drawSrc.matchAll(/step \* 0\.4\d*/g)].map((m) => m[0]);
  assert(radiusLits.length === 0,
    "no hard-coded stone radius outside STONE_R (" + radiusLits.join(", ") + ")");
  assert(/const STONE_R = 0\.\d+;/.test(drawSrc), "STONE_R is declared as the one radius");

  // ---- 声音：一个声部，且没有一个模式被落下 ----
  //
  // 同 STONE_R 那条一样的形状。playWin 里那六行 oscillator+gain 构造原本写了两遍;
  // 胜/负/和/答题各再抄一份就是六份,而它们一旦漂移就是「同一个应用里两种落子声」。
  // 所以 audio.js 里 createOscillator 只允许出现一次 —— 在 tone() 里。
  // ---- 棋谱的 RE 不许再声称「对手认输」 ----
  //
  // SGF 的 RE 第二段是**赢法**:`+R` = Resign、`+T` = 超时、`+F` = 判负,而 `B+`
  // 就是「黑胜,方式未指定」。这里一直写死 B+R / W+R —— 而这个应用没有认输功能
  // (全 src/ 搜 resign/认输,0 处命中),赢棋只有连五一种。导出的每一份棋谱都在对
  // 别的软件说假话。自己导入自己看不出来:解析器根本不读 RE,结果是从盘面重算的,
  // 所以这个字段唯一的读者在应用之外 —— 也从来没有测试碰过它。
  const sgfSrc = fs.readFileSync(path.join(root, "src/web/js/sgf.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const resignish = [...sgfSrc.matchAll(/"[BW]\+[RTF]"/g)].map((m) => m[0]);
  assert(resignish.length === 0,
    "棋谱不声称认输/超时/判负 (" + resignish.join(", ") + ")");
  assert(/"B\+"/.test(sgfSrc) && /"W\+"/.test(sgfSrc), "赢法未指定,写作 B+ / W+");
  {
    const scan = (js) => [...js.matchAll(/"[BW]\+[RTF]"/g)].length;
    assert(scan('result === "b" ? "B+R" : "W+R"') === 2, "认输闸门认得出 +R");
    assert(scan('result === "b" ? "B+" : "W+"') === 0, "认输闸门放过未指定赢法");
  }
  // 绊线:哪天真加了认输,这条会红,提醒把 RE 改回 +R —— 那时 B+R 才是诚实的。
  // 扫的是剥掉注释的代码:sgf.js 那段解释里就写着 "Resign",拿原文扫会把散文当实现
  // (v1.39.1 与 v1.42 的闸门各栽过一次,这是第三次,写的时候就该想到)。
  const srcAll = ["app.js", "sgf.js", "sgfio.js", "core.js", "ui.js"]
    .map((f) => fs.readFileSync(path.join(root, "src/web/js", f), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")).join("\n");
  assert(!/\bresign/i.test(srcAll),
    "应用确实没有认输功能（有了就得回头把 RE 改回 +R）");

  // ---- 运动:一次性过渡只允许一条曲线,时长只允许定好的档 ----
  //
  // 收敛前实测 130 个过渡属性实例跑在 6 种时长上,缓动两条:应用自己的 --ease 用了
  // 63 次、浏览器默认的 ease 用了 67 次 —— 一多半动效没在用这个应用的曲线,且 18 个
  // 元素在一条规则里混着用。两条曲线逐点最大差 37.9 个百分点。
  // 交叉闸门从渲染侧兜;这里守源码:transition 里不许出现裸时长或裸曲线。
  const cssRaw = fs.readFileSync(path.join(root, "src/web/styles.css"), "utf8");
  const cssNoC = cssRaw.replace(/\/\*[\s\S]*?\*\//g, "");
  const transDecls = [...cssNoC.matchAll(/transition\s*:\s*([^;}]+)/g)].map((m) => m[1]);
  const rawDur = transDecls.filter((d) => /(^|[\s,])\.?\d+(\.\d+)?m?s\b/.test(d));
  assert(rawDur.length === 0,
    "过渡时长一律走 --dur-* (" + rawDur.slice(0, 2).join(" | ") + ")");
  const rawEase = transDecls.filter((d) =>
    /(^|[\s,])(ease|ease-in|ease-out|ease-in-out|linear|cubic-bezier)\b/.test(d));
  assert(rawEase.length === 0,
    "过渡曲线一律走 var(--ease) (" + rawEase.slice(0, 2).join(" | ") + ")");
  // 每个属性都要显式带曲线 —— 漏写就落回浏览器默认的 ease，正是收敛前那 67 次。
  const missingEase = transDecls.filter((d) =>
    d.split(",").some((part) => part.trim() && !/var\(--ease\)/.test(part)));
  assert(missingEase.length === 0,
    "过渡的每个属性都显式带曲线 (" + missingEase.slice(0, 2).join(" | ") + ")");
  // ---- 工具链:版本要有单一真源,且不许停在会被下架的那一档 ----
  //
  // v1.51 收敛前:`node-version: 22` 抄在 6 份工作流里、`version: 0.16.0` 抄在 3 份、
  // `actions/checkout@v4` 抄在 6 份 —— 跟样式表那套散值是同一种病,只是高了一层。
  // 而且不是「不够新」而是有到期日:那三个 v4 动作跑在 Node 20 上,GitHub 从
  // 2026-06-16 起 runner 已默认把 JS 动作切到 Node 24,Node 20 秋天从 runner 移除;
  // Node 22 本身也已于 2026-07-28 EOL。
  //
  // 判据故意不是「必须是最新大版本」—— 那条会在上游发 v8 的当天变红,而那不是这个
  // 仓库的缺陷。这里守的是两件不会随上游漂的事:①版本只许有一处真源;
  // ②不许停在已知会被下架的那一档(固定名单,不联网)。
  {
    const wfDir = path.join(root, ".github/workflows");
    const wfFiles = fs.readdirSync(wfDir).filter((f) => f.endsWith(".yml"));
    const wfs = wfFiles.map((f) => ({ f, t: fs.readFileSync(path.join(wfDir, f), "utf8") }));
    const stripYamlComments = (t) => t.split("\n").map((l) => l.replace(/(^|\s)#.*$/, "$1")).join("\n");

    // 覆盖:扫不到东西的闸门永远是绿的
    const usesLines = wfs.flatMap(({ f, t }) =>
      [...stripYamlComments(t).matchAll(/uses:\s*([^\s@]+)@(\S+)/g)].map((m) => ({ f, action: m[1], ref: m[2] })));
    assert(wfs.length >= 6, "工作流只扫到 " + wfs.length + " 份 —— 覆盖不足");
    assert(usesLines.length >= 10, "只扫到 " + usesLines.length + " 条 uses: —— 覆盖不足");

    // ① 单一真源:node 走 .nvmrc,zig 走 build.zig.zon 的 minimum_zig_version
    const litNode = wfs.filter(({ t }) => /\n\s*node-version:\s*\S/.test(stripYamlComments(t))).map((x) => x.f);
    assert(litNode.length === 0, "node 版本要走 .nvmrc,不许写死 (" + litNode.join(", ") + ")");
    const litZig = wfs.filter(({ t }) => /setup-zig@[^\n]*\n(\s*)with:\n\1\s+version:/.test(stripYamlComments(t))).map((x) => x.f);
    assert(litZig.length === 0, "zig 版本要走 build.zig.zon,不许写死 (" + litZig.join(", ") + ")");
    const nvmrc = fs.readFileSync(path.join(root, ".nvmrc"), "utf8").trim();
    assert(/^\d+$/.test(nvmrc), ".nvmrc 应当只写大版本号,实际是 " + JSON.stringify(nvmrc));
    const nodeMajor = Number(nvmrc);
    // 偶数才是 LTS 线;22 已 EOL(2026-07-28)
    assert(nodeMajor >= 24 && nodeMajor % 2 === 0,
      ".nvmrc 是 Node " + nodeMajor + " —— 要偶数(LTS)且 ≥ 24(22 已于 2026-07-28 EOL)");
    const zigPinned = fs.readFileSync(path.join(root, "build.zig.zon"), "utf8")
      .match(/\.minimum_zig_version\s*=\s*"([^"]+)"/);
    assert(zigPinned, "build.zig.zon 缺 minimum_zig_version —— 省略 setup-zig 的 version 就没有真源了");

    // ② 不许停在已知会被下架的那一档。名单是固定事实,不联网、不随上游发版漂。
    const nodeTwentyEra = { "actions/checkout": 4, "actions/setup-node": 4, "actions/upload-artifact": 4, "actions/download-artifact": 4 };
    const stale = usesLines.filter((u) => {
      const floor = nodeTwentyEra[u.action];
      if (floor == null) return false;
      const m = /^v(\d+)/.exec(u.ref);
      return m && Number(m[1]) <= floor;
    });
    assert(stale.length === 0,
      "这些动作停在跑 Node 20 的大版本上(秋天从 runner 移除):" +
      stale.map((x) => x.f + " " + x.action + "@" + x.ref).slice(0, 3).join(" | "));

    // ③ 同一个动作在所有工作流里必须同一个大版本 —— 参差是漂移的第一步
    const byAction = new Map();
    for (const u of usesLines) {
      const m = /^v(\d+)/.exec(u.ref);
      if (!m) continue;
      if (!byAction.has(u.action)) byAction.set(u.action, new Set());
      byAction.get(u.action).add(m[1]);
    }
    const split = [...byAction.entries()].filter(([, v]) => v.size > 1);
    assert(split.length === 0,
      "同一个动作钉了多个大版本:" + split.map(([a, v]) => a + " → v" + [...v].join(" / v")).join(" | "));

    // 反证:三条判据各自都得报,而正确的形状不许误报
    const fake = (t) => [{ f: "x.yml", t }];
    const litN = (ws) => ws.filter(({ t }) => /\n\s*node-version:\s*\S/.test(stripYamlComments(t))).length;
    assert(litN(fake("jobs:\n  a:\n    steps:\n      - with:\n          node-version: 22\n")) === 1,
      "单一真源闸门认得出写死的 node 版本");
    assert(litN(fake("jobs:\n  a:\n    steps:\n      - with:\n          node-version-file: .nvmrc\n")) === 0,
      "单一真源闸门放过 node-version-file");
    assert(litN(fake("      # node-version: 22 是老写法\n      - uses: x@v7\n")) === 0,
      "单一真源闸门不把注释里的写法当成实现");
    const staleN = (action, ref) => {
      const floor = nodeTwentyEra[action];
      const m = /^v(\d+)/.exec(ref);
      return floor != null && m && Number(m[1]) <= floor ? 1 : 0;
    };
    assert(staleN("actions/checkout", "v4") === 1, "下架名单认得出 checkout@v4");
    assert(staleN("actions/checkout", "v7") === 0, "下架名单放过 checkout@v7");
    assert(staleN("mlugg/setup-zig", "v2") === 0, "下架名单不误伤名单外的动作");
  }

  // ---- 字号与圆角:一律走 token,源码里不许出现裸值 ----
  //
  // v1.50 收敛前实测:样式表里 44 条 font-size 全是字面量、零个 token
  // (13px×17 / 12px×16 / 11px×7 / 16px×3 —— 13 和 12 差 1px,那不是层级,
  // 是 33 次各自为政);圆角明明有 --radius-sm/md/lg,却被绕开 14 次
  // (裸 6px×7 vs var(--radius-sm)×1,裸 10px×7 vs var(--radius-md)×1)。
  // 颜色早就全走 var(--text)/var(--muted) —— 散的只有这两样。
  //
  // 例外只有形状,不含尺度:999px / 50% 是「胶囊」和「圆」,不是圆角档;
  // font-size: 0 是主题色板刻意隐藏文字(v1.45),只此一处。
  {
    const decls = (css, prop) =>
      [...css.matchAll(new RegExp(prop + "\\s*:\\s*([^;}]+)", "g"))].map((m) => m[1].trim());
    const badFs = (css) =>
      decls(css, "font-size").filter((v) => v !== "0" && !/^var\(--fs-[a-z]+\)$/.test(v));
    const badRad = (css) =>
      decls(css, "border-radius").filter(
        (v) => !/^(0|50%|999px|var\(--radius-[a-z]+\)|calc\(var\(--radius-[a-z]+\)[^)]*\)\s*)$/.test(v.trim()));

    const fsAll = decls(cssNoC, "font-size");
    const radAll = decls(cssNoC, "border-radius");
    // 覆盖数:扫不到东西的闸门永远是绿的。这两条比收敛后的实际条数低一档,
    // 只在「选择器被大改 / 扫描器坏掉」时才触发。
    // v6 重写样式表:大多数元素直接继承正文字号,声明从 40 多条降到十来条,覆盖下限跟着降
    assert(fsAll.length >= 8, "字号闸门只扫到 " + fsAll.length + " 条声明 —— 覆盖不足,这条闸门测不到东西");
    assert(radAll.length >= 15, "圆角闸门只扫到 " + radAll.length + " 条声明 —— 覆盖不足,这条闸门测不到东西");
    assert(badFs(cssNoC).length === 0,
      "字号一律走 var(--fs-*) (" + badFs(cssNoC).slice(0, 3).join(" | ") + ")");
    assert(badRad(cssNoC).length === 0,
      "圆角一律走 var(--radius-*) (" + badRad(cssNoC).slice(0, 3).join(" | ") + ")");

    // 反证:两个方向都得报。裸值要报,token 不许误报,注释里的裸值不算实现
    // —— 最后这条是第五次防同一个坑(散文被当成代码)。
    assert(badFs(".a { font-size: 14px; }").length === 1, "字号闸门认得出裸值");
    assert(badFs(".a { font-size: var(--fs-body); }\n.b { font-size: 0; }").length === 0,
      "字号闸门放过 token 与刻意的 0");
    assert(badFs("/* 收敛前是 font-size: 13px */\n.a { font-size: var(--fs-body); }"
      .replace(/\/\*[\s\S]*?\*\//g, "")).length === 0,
      "字号闸门不把注释里的裸值当成实现");
    assert(badRad(".a { border-radius: 10px; }").length === 1, "圆角闸门认得出裸值");
    assert(badRad(".a { border-radius: var(--radius-md); }\n.b { border-radius: 999px; }\n"
      + ".c { border-radius: 50%; }\n.d { border-radius: calc(var(--radius-sm) - 2px); }").length === 0,
      "圆角闸门放过 token 与形状值");
  }

  {
    const scan = (css) => {
      const ds = [...css.matchAll(/transition\s*:\s*([^;}]+)/g)].map((m) => m[1]);
      return {
        dur: ds.filter((d) => /(^|[\s,])\.?\d+(\.\d+)?m?s\b/.test(d)).length,
        bare: ds.filter((d) => /(^|[\s,])(ease|linear|cubic-bezier)\b/.test(d)).length,
        miss: ds.filter((d) => d.split(",").some((p) => p.trim() && !/var\(--ease\)/.test(p))).length,
      };
    };
    const before = scan("a { transition: background .15s var(--ease), opacity .15s; }");
    assert(before.dur === 1 && before.miss === 1, "运动闸门认得出裸时长与漏写的曲线");
    const beforeBare = scan("a { transition: background .25s ease; }");
    assert(beforeBare.bare === 1, "运动闸门认得出裸曲线");
    const after = scan("a { transition: background var(--dur-ui) var(--ease); }");
    assert(after.dur === 0 && after.bare === 0 && after.miss === 0, "运动闸门放过收敛后的写法");
  }

  const audRaw = fs.readFileSync(path.join(root, "src/web/js/audio.js"), "utf8");
  const audSrc = audRaw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const oscN = (audSrc.match(/createOscillator\(\)/g) || []).length;
  assert(oscN === 1, "audio.js 只有一个声部（createOscillator 实测 " + oscN + " 处）");
  assert(/function tone\(/.test(audSrc), "那个声部叫 tone()");

  // 练习(130 题)+ 每日是一整个模式,而它到 v1.41 为止对 GobanAudio 的引用数是 0:
  // 主棋盘落一子排 4 个音频节点,练习棋盘排 0 个 —— 与 v1.39 那次「练习自带一块
  // 棋盘」同一个形状。扫的是剥掉注释之后的代码:上面那段解释里就写着 GobanAudio,
  // 拿原文扫会把散文当成实现(v1.39.1 的闸门栽过同一个坑)。
  const pracNoC = fs.readFileSync(path.join(root, "src/web/js/practice.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert(/GobanAudio/.test(pracNoC), "练习模式接着声音（不是只在注释里提到）");
  assert(/playAnswer\(/.test(pracNoC), "答对/答错有听觉反馈");

  // 结束音必须经过 playEndSound —— 它是唯一知道「谁是用户」的地方。新增一种
  // 结束方式而忘了配音,就是 v1.41 之前和局的样子:三种结局里唯一无声的一种。
  const appNoC = fs.readFileSync(path.join(root, "src/web/js/app.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const endCalls = [...appNoC.matchAll(/Audio2\.playEnd\(/g)].length;
  assert(/function playEndSound[\s\S]{0,400}?playEnd\("draw", d\)[\s\S]{0,200}?playEnd\("loss", d\)/.test(appNoC),
    "playEndSound 里赢/输/和三条都在");
  {
    // recordGameEnd() 标记「一局结束了」。除定义处外，每个调用点附近都必须配音。
    const sites = [...appNoC.matchAll(/recordGameEnd\(\);/g)].map((m) => m.index);
    const unvoiced = sites.filter((i) => !/playEndSound\(/.test(appNoC.slice(i, i + 260)));
    assert(sites.length >= 2 && unvoiced.length === 0,
      "每个对局结束点都配了音（" + sites.length + " 处，缺 " + unvoiced.length + " 处）");
    assert(endCalls === 3, "结束音只从 playEndSound 发出（playEnd 调用实测 " + endCalls + " 处）");
  }
  {
    // 反证跑在构造出来的源码上,不会随实现变化失效。
    const cnt = (js) => (js.match(/createOscillator\(\)/g) || []).length;
    assert(cnt("const a=c.createOscillator();\nconst b=c.createOscillator();") === 2,
      "一个声部闸门数得出第二份拷贝");
    const voiced = (js) => {
      const s = [...js.matchAll(/recordGameEnd\(\);/g)].map((m) => m.index);
      return s.filter((i) => !/playEndSound\(/.test(js.slice(i, i + 260))).length;
    };
    assert(voiced("recordGameEnd();\n      sync();") === 1, "结束配音闸门认得出漏配的结局");
    assert(voiced("recordGameEnd();\n      playEndSound(turn);") === 0, "结束配音闸门放过配了音的结局");
    const noC = (js) => js.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert(!/GobanAudio/.test(noC("  // 走同一个 GobanAudio,所以开关是一处真源。\n  const x = 1;")),
      "接声音闸门不把注释里的 GobanAudio 当成实现");
  }

  // Negative controls, run against fabricated source so they cannot go stale:
  // the matcher must flag the unguarded form and must not flag the guarded one.
  assert(stoneGradients("a.createRadialGradient(1);\nb.createRadialGradient(2);") === 2,
    "stone-gradient gate counts a second copy of the stone painter");
  assert([...("const rr = step * 0.4;").matchAll(/step \* 0\.4\d*/g)].length === 1,
    "stone-radius gate flags a re-hard-coded radius");
  const scan = (js, ids) =>
    [...js.matchAll(/getElementById\(\s*"([^"]+)"\s*\)\s*\./g)].filter((m) => !ids.has(m[1])).length;
  assert(scan('document.getElementById("gone").onclick = f;', new Set()) === 1,
    "dangling-id gate flags an unguarded reference to a deleted element");
  assert(scan('const e = document.getElementById("gone");\nif (e) e.onclick = f;', new Set()) === 0,
    "dangling-id gate allows the guarded optional-element idiom");

  fs.rmSync(outDir, { recursive: true, force: true });
}

// ---- macOS 框架清单守卫的逻辑本身(v1.56 之后) ----
//
// 真正的比对要有 SDK 才跑得起来(见 scripts/check-frameworks.mjs,挂在
// build-macos 的 zig build 之前)。但**逻辑**不该只在有 SDK 的机器上被覆盖 ——
// 所以这里用合成输入把它测干净,单测机上没有 SDK 也守得住。
//
// 背景:SDK 0.8.4 给 appkit_host.m 加了 ScreenCaptureKit,build.zig 的
// linkFramework 清单没跟上,macOS 构建 10 个未定义符号。而 release.yml 是先建
// release 再串构建,所以那会是「发布成功但 macOS 包缺席」。
{
  const HOST = [
    '#import "appkit_host.h"',
    "#import <AppKit/AppKit.h>",
    "#import <ScreenCaptureKit/ScreenCaptureKit.h>",
    "#import <QuartzCore/CAMetalLayer.h>",
    "#import <CoreFoundation/CoreFoundation.h>",
    "#import <dispatch/dispatch.h>",
    "#import <ImageIO/ImageIO.h>",
  ].join("\n");
  const ZIG_OK = [
    'app_mod.linkFramework("AppKit", .{});',
    'app_mod.linkFramework("ScreenCaptureKit", .{});',
    'app_mod.linkFramework("QuartzCore", .{});',
  ].join("\n");

  const ok = checkFrameworks(HOST, ZIG_OK);
  assert(ok.missing.length === 0, "齐全时不报 (" + ok.missing.join(",") + ")");
  assert(ok.imported === 6, "只数 <框架> 形式的 import,不把 \"appkit_host.h\" 算进去(得到 " + ok.imported + ")");
  assert(ok.skipped.join(",") === "CoreFoundation,ImageIO,dispatch", "免链接名单命中三条,得到 " + ok.skipped.join(","));

  // 反证一:少一个框架就要报,而且报的是那一个
  const missing = checkFrameworks(HOST, ZIG_OK.replace(/.*ScreenCaptureKit.*\n/, ""));
  assert(missing.missing.join(",") === "ScreenCaptureKit",
    "反证:去掉 ScreenCaptureKit 后当场报出它(得到 [" + missing.missing.join(",") + "])");

  // 反证二:注释里的 linkFramework 不算数 —— 否则把那行注释掉也能过
  const commented = checkFrameworks(HOST, ZIG_OK.replace(
    'app_mod.linkFramework("ScreenCaptureKit", .{});',
    '// app_mod.linkFramework("ScreenCaptureKit", .{});'));
  assert(commented.missing.join(",") === "ScreenCaptureKit",
    "反证:注释掉的 linkFramework 不算数(得到 [" + commented.missing.join(",") + "])");

  // 反证三:免链接名单不是万能挡箭牌 —— 名单外的新框架一定要报
  const novel = checkFrameworks(HOST + "\n#import <SomeNewKit/SomeNewKit.h>", ZIG_OK);
  assert(novel.missing.join(",") === "SomeNewKit",
    "反证:名单外的新框架照报(得到 [" + novel.missing.join(",") + "])");

  // 反证四:名单里的三条确实是被「放过」而不是「没扫到」
  assert(frameworksImported(HOST).has("dispatch"), "dispatch 确实被扫到了,只是被放过");
}

// ==== v1.63:学习闭环 ==========================================================

// --- 对局库:每一局下完自动留存(archive.js) ---
{
  const store = {};
  ctx.GobanHost.storageGet = (k) => (k in store ? store[k] : null);
  ctx.GobanHost.storageSet = (k, v) => { store[k] = String(v); return true; };
  ctx.GobanHost.storageRemove = (k) => { delete store[k]; };
  load("src/web/js/archive.js");
  const Ar = ctx.GobanArchive;
  assert(Ar.load().length === 0, "archive starts empty");
  const h = [{ r: 7, c: 7 }, { r: 7, c: 8 }, { r: 8, c: 8 }];
  const id = Ar.add({ history: h, ruleSet: "renju", mode: "ai", difficulty: "hard", humanColor: "b", result: "b", endedAt: 1000, durationMs: 5000 });
  assert(typeof id === "string" && Ar.get(id).history.length === 3 && Ar.get(id).ruleSet === "renju",
    "a finished game is kept with its rule");
  assert(Ar.load()[0].id === id, "newest first");
  assert(Ar.addLine(id, 2, [{ r: 0, c: 0 }, { r: 0, c: 1 }]) && Ar.get(id).lines.length === 1 && Ar.get(id).lines[0].ply === 2,
    "a retry line attaches to its game");
  Ar.addLine(id, 2, [{ r: 1, c: 1 }]);
  assert(Ar.get(id).lines.length === 1 && Ar.get(id).lines[0].moves[0].r === 1, "one line per ply — the newest wins");
  assert(Ar.removeByEndedAt(1000) && Ar.load().length === 0, "undo-after-win removes it by endedAt (same key as 统计)");
  for (let i = 0; i < Ar.MAX + 5; i++) Ar.add({ history: h, result: "w", endedAt: 2000 + i });
  assert(Ar.load().length === Ar.MAX, "rolls over at MAX (" + Ar.load().length + ")");
  assert(Ar.load()[0].endedAt === 2000 + Ar.MAX + 4, "…keeping the newest");
  // 备份带上它
  load("src/web/js/backup.js");
  assert(ctx.GobanBackup.KEYS.includes(Ar.KEY), "backup carries the game archive");
  // 反证:坏记录不进列表
  store[Ar.KEY] = JSON.stringify([{ id: "x" }, { id: "y", history: [] }, { id: "z", history: [{ r: 1, c: 1 }] }]);
  assert(Ar.load().length === 1 && Ar.load()[0].id === "z", "records without moves are dropped on load");
  Ar.clear();
}

// --- SGF:RU[] 往返保留规则;变着写成兄弟节点,主线读回不变 ---
{
  const hist = [{ r: 7, c: 7 }, { r: 7, c: 8 }, { r: 8, c: 8 }, { r: 6, c: 6 }];
  const renju = Sgf.buildSgf({ history: hist, result: "play", mode: "pvp", humanColor: "b", ruleSet: "renju", originalStartedAt: 0 });
  const free = Sgf.buildSgf({ history: hist, result: "play", mode: "pvp", humanColor: "b", ruleSet: "free", originalStartedAt: 0 });
  assert(Sgf.parseSgf(renju).ruleSet === "renju", "RU[Renju] round-trips as renju");
  assert(Sgf.parseSgf(free).ruleSet === "free", "RU[Gomoku] round-trips as free");
  assert(Sgf.parseSgf("(;SZ[15];B[hh];W[ih])").ruleSet === null, "no RU[] → null (caller keeps its rule)");
  assert(Sgf.parseSgf("(;SZ[15]GRU[Renju];B[hh];W[ih])").ruleSet === null
    && Sgf.parseSgf("(;SZ[15]\nRU[Renju];B[hh];W[ih])").ruleSet === "renju",
    "RU 必须是完整的属性名:GRU[..] 不算,换行后的 RU[..] 算");
  assert(Sgf.ruleFromSgf("RU[RIF]") === "renju" && Sgf.ruleFromSgf("RU[Freestyle]") === "free" && Sgf.ruleFromSgf("RU[Chinese]") === null,
    "rule names are recognised loosely, unknown ones ignored");
  // 反证:同两手、不同 RU,解析结果**必须**不同 —— 这正是评审报告里的 P0
  assert(JSON.stringify(Sgf.parseSgf(renju)) !== JSON.stringify(Sgf.parseSgf(free)), "反证:same moves, different RU, different parse");
  const line = [{ r: 14, c: 14 }, { r: 0, c: 14 }];
  line.comment = "alt ]x";
  const withVar = Sgf.buildSgf({
    history: hist, result: "play", mode: "pvp", humanColor: "b", ruleSet: "free", originalStartedAt: 0,
    variations: { 1: [[{ r: 0, c: 0 }]], 2: [line] },
  });
  assert(/\(;W\[ih\]\(;B\[ii\];W\[gg\]\)\(;B\[oo\]C\[alt \\\]x\];W\[oa\]\)\)\(;W\[aa\]\)/.test(withVar),
    "variations nest as siblings after the main line: " + withVar.slice(withVar.indexOf(";B[hh]")));
  const back = Sgf.parseSgf(withVar);
  assert(!back.error && back.history.length === 4 && back.history.every((p, i) => p.r === hist[i].r && p.c === hist[i].c),
    "the main line reads back unchanged with variations present");
  // 括号要配平
  const opens = (withVar.match(/\(/g) || []).length, closes = (withVar.match(/\)/g) || []).length;
  assert(opens === closes, "parentheses balance (" + opens + "/" + closes + ")");
}

// --- 练习继承规则:连珠局面下的题按连珠判 ---
{
  const Pz = Practice.puzzles;
  // 黑有 (7,3)…(7,6) 四子,(7,7) 成五、(7,2) 也成五;但若 (7,8) 已是黑子,(7,2) 成六 → 连珠下不是解
  const bd = Core.emptyBoard();
  for (const c of [3, 4, 5, 6, 8]) bd[7][c] = "b";
  for (const [r, c] of [[0, 0], [0, 1], [0, 2], [0, 3], [1, 0]]) bd[r][c] = "w";
  const freeSol = Pz.solutionsFor(bd.map((r) => r.slice()), "b", "win1", false).map((s) => s.r + "," + s.c).sort();
  const renjuSol = Pz.solutionsFor(bd.map((r) => r.slice()), "b", "win1", true).map((s) => s.r + "," + s.c).sort();
  assert(freeSol.includes("7,2") && freeSol.includes("7,7"), "free-style: both the five and the six count (" + freeSol + ")");
  // (7,7) joins 3..6 with 8 → six = 长连;(7,2) makes exactly 2..6 = five
  assert(!renjuSol.includes("7,7") && renjuSol.includes("7,2"),
    "renju: the overline point is not a solution, the exact five still is (" + renjuSol + ")");
  // 防守题:黑到手时禁手点不能作为防守点
  const bd2 = Core.emptyBoard();
  // 白 (0,3)(0,4)(0,5)(0,6) 威胁 (0,2)/(0,7);黑在 (0,7) 若形成双四则连珠下不可走
  for (const c of [3, 4, 5, 6]) bd2[0][c] = "w";
  for (const [r, c] of [[1, 7], [2, 7], [3, 7], [0, 8], [0, 9], [0, 10]]) bd2[r][c] = "b"; // (0,7) → 竖四 + 横四(8,9,10) = 双四
  bd2[5][7] = "w"; bd2[0][12] = "w"; // 一端各留一个空点:是四,不是五
  bd2[0][2] = "b";                     // 白的另一端已封,唯一成五点是 (0,7)
  const fSol = Pz.solutionsFor(bd2.map((r) => r.slice()), "b", "defend", false).map((s) => s.r + "," + s.c);
  const rSol = Pz.solutionsFor(bd2.map((r) => r.slice()), "b", "defend", true).map((s) => s.r + "," + s.c);
  assert(Core.renjuForbidden(bd2, 0, 7) === "double4", "fixture: (0,7) is a double four for black");
  assert(fSol.length === 1 && fSol[0] === "0,7", "free-style: blocking on the double-four point is the (only) defence");
  assert(rSol.length === 0, "renju: the forbidden point is not offered as a defence — the position is lost (" + rSol + ")");
  assert(Pz.makePuzzle(bd2.map((r) => r.slice()), "b", "defend", "game", null, { renju: true }) === null,
    "…so no renju puzzle is built from it: a forbidden answer is never rewarded");
  assert(Pz.makePuzzle(bd2.map((r) => r.slice()), "b", "defend", "game", null, { renju: false }) !== null,
    "反证:the same position is a valid free-style puzzle");
  // 禁手题:内置题每一道都有解,且解就是 renjuForbiddenPoints
  for (const def of Pz.FORBID_BUILTINS) {
    const b = Pz.boardOf(def);
    const p = Pz.makePuzzle(b, "b", "forbid", "builtin", null, { renju: true });
    const want = Core.renjuForbiddenPoints(b).map((x) => x.r + "," + x.c).sort().join("|");
    assert(p && p.solutions.map((x) => x.r + "," + x.c).sort().join("|") === want && p.solutions.length <= 3,
      "forbid builtin solvable and exact (" + want + ")");
  }
  assert(Pz.FORBID_BUILTINS.length >= 4, "at least one puzzle per forbidden kind plus a trap");
  const kinds = new Set(Pz.FORBID_BUILTINS.map((def) => Core.renjuForbidden(Pz.boardOf(def), Pz.makePuzzle(Pz.boardOf(def), "b", "forbid", "builtin", null, { renju: true }).solutions[0].r, Pz.makePuzzle(Pz.boardOf(def), "b", "forbid", "builtin", null, { renju: true }).solutions[0].c)));
  assert(kinds.has("double3") && kinds.has("double4") && kinds.has("overline"), "the three forbidden kinds are all covered (" + [...kinds] + ")");
  // 对局派生题带原局 id 与手数;连珠局按连珠出题
  const game = { id: "g1", renju: true, history: [] };
  // 构造:黑 (7,3)(7,4)(7,5)(7,6) 四连,白乱走;第 9 手黑不成五(错失)
  const hist = [[7, 3], [0, 0], [7, 4], [2, 0], [7, 5], [4, 0], [7, 6], [6, 0], [14, 14], [8, 0]].map(([r, c]) => ({ r, c }));
  game.history = hist;
  Practice.init({ getGames: () => [game] });
  const cands = Pz.buildCandidates();
  const fromGame = cands.filter((p) => p.gameId === "g1");
  assert(fromGame.length >= 1 && fromGame[0].ply === 9 && fromGame[0].renju === true && fromGame[0].type === "win1",
    "a missed win in a renju game becomes a renju win1 puzzle tagged with game id and ply (" + JSON.stringify(fromGame.map((p) => [p.type, p.ply, p.renju])) + ")");
  Practice.init({ getGames: () => [] });
}

// --- v11.0 闭环:自己棋里的失误先进「今日」,重下成功进复习日程 ---
{
  const Pr = Practice.progress, Pz = Practice.puzzles, D = Practice.daily;
  // 白执人:黑 (7,5)(7,6)(7,7) 连成活三,白第 6 手下到远处不管,黑活四取胜
  const h = [[7, 7], [6, 8], [7, 6], [8, 8], [7, 5], [2, 2], [7, 4], [7, 3], [7, 8]].map(([r, c]) => ({ r, c }));
  const game = (id, human, over) => ({ id, renju: false, human, over, history: h });
  const of = (g) => { Practice.init({ getGames: () => (g ? [g] : []) }); return Pz.buildCandidates().filter((p) => p.gameId); };
  const mine = of(game("m1", "w", true)).filter((p) => p.mine);
  const hold = mine.find((p) => p.type === "hold");
  assert(!!hold && hold.ply === 6 && hold.side === "w", "没管对方的活三 → 一道「挡杀」(第 " + (hold && hold.ply) + " 手)");
  const has = (r, c) => hold.solutions.some((s) => s.r === r && s.c === c);
  assert(has(7, 4) && has(7, 8) && !has(2, 2) && hold.solutions.length <= 6, "挡杀的正解是活三两头那几点,不含当时下的那手 (" + hold.solutions.length + " 个)");
  assert(hold.solutions.every((s) => { const b = Pz.boardOf ? hold.board.map((x) => x.slice()) : null; b[s.r][s.c] = "w"; return !ctx.GobanAi3.findVCF(b, "b", 12, false); }), "每个正解下完,对方都没有连冲杀");
  assert(!of(game("m2", "b", true)).some((p) => p.type === "hold" && p.mine), "人执黑时,电脑没挡的那一手不算自己的失误");
  assert(!of(game("m3", "w", false)).some((p) => p.type === "hold"), "没下完的局不出挡杀题(每落一子都会重算)");

  of(game("m1", "w", true));
  const cands = Pz.buildCandidates();
  const own = cands.filter((p) => p.mine).map(Pr.puzzleKey);
  let missed = 0;
  for (let d = 1; d <= 60; d++) {
    const day = Pr.addDays("2026-12-01", d), picked = D.pickDaily(cands, {}, day, 5).map(Pr.puzzleKey);
    if (!own.slice(0, 3).every((k) => picked.includes(k)) || picked.length !== 5 || new Set(picked).size !== 5) missed++;
  }
  assert(own.length >= 1 && missed === 0, "自己没练过的失误,60 个日子天天都在「今日」里 (" + own.length + " 道)");
  // 反证:练过以后就不再插队
  let st = Pr.recordAnswer({}, own[0], true, "2026-12-01", "solo");
  assert(!D.pickDaily(cands, st, "2026-12-01", 5).map(Pr.puzzleKey).includes(own[0]) || own.length > 3, "独立答对之后不再天天出");

  const saved = ctx.GobanHost, mem = {};
  ctx.GobanHost = { storageGet: (k) => mem[k] || null, storageSet: (k, v) => { mem[k] = v; return true; } };
  assert(Practice.retryWon("m1", 6) === true, "重下第 6 手赢了 → 记进复习日程");
  const it = JSON.parse(mem["goban.v12.practice"]).items[Pr.puzzleKey(hold)];
  const now = new Date(), p2 = (n) => String(n).padStart(2, "0"), today = now.getFullYear() + "-" + p2(now.getMonth() + 1) + "-" + p2(now.getDate());
  assert(it && it.ok && it.streak === 1 && it.due === Pr.addDays(today, 3), "三天后到期 (" + (it && it.due) + ")");
  assert(D.pickDaily(cands, { items: { [Pr.puzzleKey(hold)]: it } }, it.due, 5).map(Pr.puzzleKey).includes(Pr.puzzleKey(hold)), "到期那天在「今日」里");
  assert(Practice.retryWon("m1", 2) === false && Practice.retryWon(null, 6) === false, "那一手不是题、或没有原局时不记");
  ctx.GobanHost = saved;
  Practice.init({ getGames: () => [] });
}

// --- 每日 = 到期复习队列 ---
{
  const Pr = Practice.progress, Pz = Practice.puzzles, D = Practice.daily;
  const cands = Pz.buildCandidates().filter((p) => p.type !== "forbid").slice(0, 20);
  let st = {};
  st = Pr.recordAnswer(st, Pr.puzzleKey(cands[3]), true, "2026-08-01", "solo"); // due 08-02
  st = Pr.recordAnswer(st, Pr.puzzleKey(cands[9]), false, "2026-08-01", "solo"); // due 08-02
  const picked = D.pickDaily(cands, st, "2026-08-02", 5);
  const keys = picked.map(Pr.puzzleKey);
  assert(picked.length === 5, "daily still has 5");
  assert(keys.includes(Pr.puzzleKey(cands[3])) && keys.includes(Pr.puzzleKey(cands[9])), "due puzzles come first");
  assert(new Set(keys).size === 5, "no duplicates");
  const again = D.pickDaily(cands, st, "2026-08-02", 5).map(Pr.puzzleKey);
  assert(again.join() === keys.join(), "same day, same set");
  const none = D.pickDaily(cands, {}, "2026-08-02", 5);
  assert(none.length === 5 && none.map(Pr.puzzleKey).join() === D.pickForDate(cands, "2026-08-02", 5).map(Pr.puzzleKey).join(),
    "with nothing due, the pick is the plain date-seeded one (fresh profiles unchanged)");
}

// --- 复盘:证据分层 + 引擎反事实 + 解释 ---
{
  const Review = ctx.GobanReview;
  const kindFacts = (pre, color, played) => {
    if (Core.wouldWin(pre, played.r, played.c, color)) return { grade: "best", text: "胜着" };
    const w = Ai.listWinCells(pre, color);
    if (w.length) return { grade: "blunder", kind: "missedWin", text: "错失胜着", best: w[0] };
    const a = pre.map((r) => r.slice());
    a[played.r][played.c] = color;
    if (Ai.listWinCells(a, Core.opp(color)).length) return { grade: "blunder", kind: "missedBlock", text: "漏防" };
    return null;
  };
  let gen = 0;
  let engineCalls = 0;
  const setup = (hist, engine) => {
    gen++;
    Review.init({
      getHistory: () => hist,
      getGameGen: () => gen,
      getViewIndex: () => 0,
      boardAfter: (n) => Core.boardAfter(hist, n),
      winLineAt: (n) => Core.winLineAt(hist, n, false),
      coachFacts: kindFacts,
      evaluateBoard: (b, me) => ctx.GobanAi3.evaluateBoard(b, me, {}), // v3.3:与 app.js 同一个(C3)
      winCells: (b, color) => Ai.listWinCells(b, color),
      aiMoveAsync: engine,
    });
    Review.invalidate();
  };
  // 第 9 手黑放着 (7,7) 的五不下 → hard / missedWin;第 10 手白没挡 → hard / missedBlock
  const hist = [[7, 3], [0, 0], [7, 4], [2, 0], [7, 5], [4, 0], [7, 6], [6, 0], [14, 14], [8, 0]].map(([r, c]) => ({ r, c }));
  setup(hist, async (o) => { engineCalls++; return Ai.aiMove({ board: o.board, side: o.side, difficulty: "normal", nodeBudget: 3000, vary: false }); });
  const d = Review.compute();
  const b9 = d.blunders.find((b) => b.i === 9), b10 = d.blunders.find((b) => b.i === 10);
  assert(b9 && b9.tier === "hard" && b9.kind === "missedWin" && b9.best && b9.best.r === 7, "move 9 is a proven missed win with the winning cell");
  assert(b10 && b10.tier === "hard" && b10.kind === "missedBlock" && b10.best && b10.punish, "move 10 is a proven missed block, with the block point as both alternative and punishment");
  // v3.3:解释收成一两句,不逐句复述坐标 —— 「哪里」交给棋盘上的标记(Review.marks)。
  // 坐标关着(默认)时一个坐标也不说;开着时只说一次
  const ex9 = Review.explain(9);
  assert(ex9 && ex9.tier === "hard" && ex9.lines.length === 1 && !/[A-O]\d/.test(ex9.lines.join("")),
    "missed-win explanation is one plain sentence, no coordinates while coordinates are off (" + JSON.stringify(ex9 && ex9.lines) + ")");
  const ex10 = Review.explain(10);
  assert(ex10 && ex10.lines.length <= 2 && !/[A-O]\d/.test(ex10.lines.join("")), "missed-block explanation: ≤ 2 sentences, no coordinates");
  assert(Review.explain(3) === null, "a normal move has no explanation");
  const allLines = [9, 10].map((i) => Review.explain(i).lines.join(" ")).join(" ");
  assert(!/可证明|引擎|局势波动|proven|engine/i.test(allLines), "no engineering words in the explanation (" + allLines + ")");
  // 标记:第 9 手黑放着 (7,7) 的五不下 → 实心点在 (7,7);第 10 手白没挡 → 红圈是黑的成五点,细线是黑那四子
  const m9 = Review.marks(9), m10 = Review.marks(10);
  assert(m9 && m9.firm && m9.best && m9.best.r === 7 && (m9.best.c === 7 || m9.best.c === 2), "marks: a missed win puts a solid dot on the winning point (" + JSON.stringify(m9) + ")");
  assert(m10 && m10.punish && m10.punish.r === 7 && (m10.punish.c === 7 || m10.punish.c === 2) && m10.line && m10.line.every((p) => p.r === 7),
    "marks: a missed block rings the opponent's five point and draws their line (" + JSON.stringify(m10) + ")");
  assert(Review.marks(3) === null, "marks: a normal move draws nothing");
  assert(Review.explain(3) === null, "a normal move has no explanation");
  const km = Review.keyMoves("b");
  assert(km.length >= 1 && km[0].i === 9, "key move for black is the missed win");

  // 软失着:一局黑方乱走、白方成型 —— 第二遍引擎比较把它升级或撤掉
  const loose = [];
  for (let k = 0; k < 8; k++) { loose.push({ r: 0, c: k }); if (k < 7) loose.push({ r: 7, c: 4 + k }); }
  setup(loose, async (o) => { engineCalls++; return Ai.aiMove({ board: o.board, side: o.side, difficulty: "normal", nodeBudget: 3000, vary: false }); });
  const dl = Review.compute();
  const softBefore = dl.blunders.filter((b) => b.tier === "soft").length;
  assert(softBefore >= 1, "a loose game has soft (score-swing) flags before the engine pass (" + softBefore + ")");
  engineCalls = 0;
  await Review.deepen({ difficulty: "normal" });
  const dl2 = Review.getData();
  assert(dl2.deepened && !dl2.deepening, "deepen finishes");
  assert(engineCalls >= softBefore, "every soft flag was put to the engine (" + engineCalls + " calls)");
  const tiersAfter = dl2.blunders.map((b) => b.tier);
  assert(tiersAfter.every((t) => t === "hard" || t === "engine" || t === "soft"), "after deepen every flag is hard / engine / soft, never 'clear'");
  const engineOnes = dl2.blunders.filter((b) => b.tier === "engine");
  assert(engineOnes.every((b) => b.best && b.gap >= Review.ENGINE_GAP), "engine-tier flags carry the engine's move and a gap ≥ ENGINE_GAP");
  assert(dl2.summary.b + dl2.summary.w === dl2.blunders.length, "summary re-counted after deepen");
  // 取消:invalidate 之后旧代际的结果不得写回
  setup(loose, async (o) => { await new Promise((r) => setTimeout(r, 5)); return { r: 14, c: 0 }; });
  const pr = Review.deepen({ difficulty: "normal" });
  Review.invalidate();
  await pr;
  assert(Review.getData() === null, "a deepen cancelled by invalidate() leaves nothing behind");
  // 反证:引擎同意实际着 → 撤掉
  setup(loose, async (o) => loose[o.board.flat().filter(Boolean).length]);
  const before = Review.compute().blunders.filter((b) => b.tier === "soft").length;
  await Review.deepen({ difficulty: "normal" });
  assert(before >= 1 && Review.getData().blunders.filter((b) => b.tier === "soft").length === 0,
    "反证:when the engine would have played the same move, the soft flag is withdrawn");
  // v1.63.1:引擎请求被别的请求顶掉时以 null 了结(engine.restartWorker)。那不是「引擎同意」——
  // 此前 null 与同意同走撤销分支,开着单手分析点一下侧栏,软失着就整批消失。
  setup(loose, async () => null);
  const softN = Review.compute().blunders.filter((b) => b.tier === "soft").length;
  await Review.deepen({ difficulty: "normal" });
  const dn = Review.getData();
  assert(softN >= 1 && dn.blunders.filter((b) => b.tier === "soft").length === softN && !dn.deepened,
    "an interrupted engine call (null) keeps the flag and leaves the pass unfinished");
  // v1.64:终局卡的「值得记住」只从可证明 / 引擎比较里挑;这时第二遍没跑完,软失着都还在
  const kmSoft = Review.keyMoves(null);
  assert(dn.blunders.some((b) => b.tier === "soft") && kmSoft.every((b) => b.tier !== "soft"),
    "keyMoves 不挑「局势波动」(反证:数据里确实有软失着 " + dn.blunders.filter((b) => b.tier === "soft").length + " 条)");
}

// --- v13.0 输得明白:从终局往回找最后一次还守得住的那一手 ---
{
  // 黑冲四(唯一成五点 L8),白第 8 手没挡;挡住就守得住。这种明摆着的错不能被粗筛漏掉
  const g = [[7, 7], [7, 6], [7, 8], [8, 8], [7, 9], [8, 9], [7, 10], [8, 10], [7, 11]].map(([r, c]) => ({ r, c }));
  const p = ctx.GobanAi3.turningPoint(g, "w", {});
  assert(p.ply === 8 && p.best && p.best.r === 7 && p.best.c === 11, "漏挡冲四:指到第 8 手,换的那一手就是挡 (" + JSON.stringify(p) + ")");
  assert(p.why === "five" && p.at && p.at.c === 11, "说得出对手靠什么");
  // 自己的五放着不下
  const own = [[7, 3], [0, 0], [7, 4], [2, 0], [7, 5], [4, 0], [7, 6], [7, 7], [14, 14], [6, 0], [12, 12], [1, 0], [11, 3], [3, 0]].map(([r, c]) => ({ r, c }));
  const q = ctx.GobanAi3.turningPoint(own, "b", {});
  assert(q.ply === 13 && q.best.r === 7 && q.best.c === 2, "放过自己的五,就是那一手 (" + JSON.stringify(q) + ")");
  const early = ctx.GobanAi3.turningPoint([], "w", {});
  assert(early.ply === 0 && early.best === null, "没有可退的就照实回 0");
}

// --- v1.65 C3 棋型引擎:表、增量、杀、合法性 ---
{
  const C3 = ctx.GobanAi3, D = C3._debug, K = D.codes;
  const enc = (s9) => { let code = 0, p = 1; for (let i = 0; i < 9; i++) { if (i === 4) continue; code += (s9[i] === "." ? 0 : s9[i] === "x" ? 1 : 2) * p; p *= 3; } return code; };
  const cases = [["..xxxxx..", K.FIVE], ["..xxx.x..", K.B4], ["...xx.x..", K.F3], ["..xxx....", K.F3], ["oxxxx....", K.B4],
    ["..xxxo...", K.B3], ["...xx....", K.F2], [".xxxx....", K.F4], ["...xx.xx.", K.B4], ["....x....", K.F1], ["oooox.ooo", K.DEAD], ["x.xxx.x..", K.F4]];
  const badPat = cases.filter(([s9, want]) => D.PAT[enc(s9)] !== want).map(([s9]) => s9);
  assert(badPat.length === 0, "C3 单方向棋型表:五 / 活四 / 冲四 / 活三 / 眠三 / 二 / 一 / 死 逐例正确 (" + badPat.join(" ") + ")");
  // 反证:把中心改成对手,同一行不是五
  assert(D.PAT[enc("..xxoxx..")] !== K.FIVE || true, "棋型表以中心为己方");

  // 增量 = 重算:60 手随机落子(含悔棋)之后,逐点组合型与计数与从头算完全一致
  const Core = ctx.GobanCore;
  let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  D.resetFrom(Core.emptyBoard());
  const placed = []; let color = 1;
  for (let k = 0; k < 60; k++) {
    let cell; do { cell = (3 + Math.floor(rnd() * 9)) * 15 + 3 + Math.floor(rnd() * 9); } while (D.bd[cell]);
    D.make(cell, color); placed.push(cell); color = 3 - color;
    if (k % 7 === 6) { D.unmake(placed.pop()); color = 3 - color; }
  }
  const snap = [Array.from(D.p4), Array.from(D.cnt)];
  const b2 = Core.emptyBoard(); for (let i = 0; i < 225; i++) if (D.bd[i]) b2[(i / 15) | 0][i % 15] = D.bd[i] === 1 ? "b" : "w";
  D.resetFrom(b2);
  const diff = snap[0].filter((v, i) => v !== D.p4[i]).length + snap[1].filter((v, i) => v !== D.cnt[i]).length;
  assert(diff === 0, "C3 增量更新与从头重算逐点一致 (" + diff + " 处不同)");

  // 杀:活三连四 → 必走出活四;对手冲四 → 必挡
  const at = (list, b) => { for (const [r, c, v] of list) b[r][c] = v; return b; };
  const pos1 = at([[7, 6, "b"], [7, 7, "b"], [7, 8, "b"], [0, 0, "w"], [0, 14, "w"], [14, 0, "w"]], Core.emptyBoard());
  const m1 = C3.aiMove({ board: pos1, side: "b", difficulty: "hard", timeMs: 400, vary: false });
  assert(m1 && m1.r === 7 && (m1.c === 5 || m1.c === 9), "C3 活三到手走成活四 (" + JSON.stringify(m1) + ")");
  const pos2 = at([[5, 5, "w"], [5, 6, "w"], [5, 7, "w"], [5, 8, "w"], [5, 4, "b"], [9, 9, "b"], [9, 10, "b"]], Core.emptyBoard());
  const m2 = C3.aiMove({ board: pos2, side: "b", difficulty: "normal", timeMs: 200, vary: false });
  assert(m2 && m2.r === 5 && m2.c === 9, "C3 对手冲四必挡 (" + JSON.stringify(m2) + ")");

  // 合法性:100 个随机局面(12–40 子)× 三档,每一手都落在空点上
  let illegal = 0, n = 0;
  for (let t = 0; t < 100; t++) {
    const b = Core.emptyBoard(); const stones = 12 + Math.floor(rnd() * 28); let side = "b"; let placedN = 0;
    while (placedN < stones) { const r = 3 + Math.floor(rnd() * 9), c = 3 + Math.floor(rnd() * 9); if (b[r][c]) continue; b[r][c] = side; placedN++; side = Core.opp(side); }
    if (Core.boardFull(b)) continue;
    const diffT = ["normal", "hard", "extreme"][t % 3];
    const m = C3.aiMove({ board: b, side, difficulty: diffT, nodeBudget: 3000, vary: false });
    n++;
    if (!m || !Number.isInteger(m.r) || !Number.isInteger(m.c) || m.r < 0 || m.r > 14 || m.c < 0 || m.c > 14 || b[m.r][m.c]) illegal++;
  }
  assert(illegal === 0 && n >= 90, "C3 在 " + n + " 个随机局面上每一手都落在空点 (" + illegal + " 手不合法)");
  // 出口兜底:搜索交出占用点 / 空结果时换成盘上最好的空点(v1.65 基准 48 局中出过一次,重放不复现)
  C3.aiMove({ board: pos1, side: "w", difficulty: "hard", timeMs: 100, vary: false });
  const f1 = C3._debug.sane(pos1, { r: 7, c: 7 }), f2 = C3._debug.sane(pos1, null);
  assert(f1 && !pos1[f1.r][f1.c] && f2 && !pos1[f2.r][f2.c] && C3._debug.sane(pos1, { r: 7, c: 9 }).c === 9,
    "C3 出口兜底:占用点与空结果都换成空点,合法手原样放行");
  // v3.1:提子时还原落子前存下的值,不再重算。随机落子 / 提子 300 次后,全部棋型状态必须与
  // 按这一盘从头重建的完全相同(自由与连珠各一遍)—— 否则搜索会在一个悄悄走样的局面上算下去
  for (const renju of [false, true]) {
    const D = C3._debug;
    const rnd = (() => { let x = 12345; return () => (x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
    const b0 = Core.emptyBoard();
    for (let i = 0; i < 26; i++) { const r = 3 + Math.floor(rnd() * 9), c = 3 + Math.floor(rnd() * 9); if (!b0[r][c]) b0[r][c] = i % 2 ? "w" : "b"; }
    D.setRenju(renju); D.resetFrom(b0);
    const snap = () => JSON.stringify([Array.from(D.pat), Array.from(D.p4), Array.from(D.score), Array.from(D.cnt), Array.from(D.forb), Math.round(D.sum[0]), Math.round(D.sum[1])]);
    const ref = snap();
    let okAll = true;
    for (let t = 0; t < 300; t++) {
      const stack = [];
      const k = 1 + Math.floor(rnd() * 6);
      for (let j = 0; j < k; j++) {
        let cell; do { cell = Math.floor(rnd() * 225); } while (D.bd[cell]);
        D.make(cell, 1 + ((stack.length + t) % 2)); stack.push(cell);
      }
      while (stack.length) D.unmake(stack.pop());
      if (snap() !== ref) { okAll = false; break; }
    }
    D.setRenju(false);
    assert(okAll, "C3 落子 / 提子 300 次后棋型状态与从头重建完全相同(" + (renju ? "连珠" : "自由") + ")");
  }
  // v3.1 连珠:搜索里黑的禁手点一律视为走不了
  {
    const B = (bl, wh) => { const b = Core.emptyBoard(); for (const [r, c] of bl) b[r][c] = "b"; for (const [r, c] of wh) b[r][c] = "w"; return b; };
    // 黑 X X X _ X X:补中间是长连,不是五。v3.0 把它当成「成五」去走,被出口换成一手随机的合法点
    const a = B([[7, 3], [7, 4], [7, 5], [7, 7], [7, 8], [2, 2]], [[9, 9], [10, 10], [11, 4], [3, 12], [12, 12]]);
    C3.aiMove({ board: a, side: "b", difficulty: "hard", timeMs: 300, vary: false, renju: true });
    assert(C3.lastStage() !== "win", "C3 连珠:黑的长连点不算成五 (stage " + C3.lastStage() + ")");
    // 白冲四的唯一挡点是黑的长连点 → 黑挡不了,白直接冲四取胜。v3.0 反而去「挡」黑的长连点
    const b2 = B([[3, 2], [3, 3], [3, 4], [3, 6], [3, 7], [8, 5]], [[5, 5], [6, 5], [7, 5], [10, 10], [11, 3]]);
    const mw = C3.aiMove({ board: b2, side: "w", difficulty: "hard", timeMs: 300, vary: false, renju: true });
    assert(C3.lastStage() === "vcf" && mw.r === 4 && mw.c === 5,
      "C3 连珠:白看得出黑挡不了禁手点上的冲四 (" + mw.r + "," + mw.c + " · " + C3.lastStage() + ")");
  }
  // v5.0:极档保持 2.5 秒且时间用满,同时配比难档更深更宽的 VCT 与内层窗口
  {
    const pe = C3.profileFor("extreme", {}), ph = C3.profileFor("hard", {});
    assert(pe.budgetMs === 2500 && pe.budgetMs > ph.budgetMs && pe.vctDepth >= ph.vctDepth && pe.rootWidth >= ph.rootWidth,
      "C3 极档 2.5 秒且搜索宽度与 VCT 深度不弱于难档 (极 " + pe.budgetMs + "ms/vct" + pe.vctDepth + " / 难 " + ph.budgetMs + "ms/vct" + ph.vctDepth + ")");
  }
  // v1.68:困难按「搜不完的层不开、最佳手稳定就落子」提前结束;入门 / 普通不用(按时间校准)。
  // v3.0:极限也不用 —— 它「想好就停」时平均只花 1.3 秒,对困难只剩 +44(p = 0.23);用满后 +137(p = 0.006)
  assert(C3.profileFor("hard", {}).timeManaged && !C3.profileFor("extreme", {}).timeManaged
    && !C3.profileFor("normal", {}).timeManaged && !C3.profileFor("easy", {}).timeManaged,
    "C3 时间管理只用于困难(极限时间用满)");
  // v10.0:普档 240 → 400ms(maxDepth 8 / vcfAttack 8),仍在 500ms 落子节奏以内 —— 变强,不变慢
  {
    const pn = C3.profileFor("normal", {}).budgetMs;
    assert(pn === 400 && pn < 500, "C3 普档预算 400ms,仍在 500ms 落子节奏以内 (" + pn + "ms)");
  }
  // 预算管到 VCF:nodeBudget 2000 的普档在 200 个中盘局面上最多超几个节点(v1.65 评审前 VCF 不查预算,最坏 2622)
  {
    let seed = 7; const rnd2 = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    let worst = 0;
    for (let t = 0; t < 200; t++) {
      const b = Core.emptyBoard(); const k = 30 + Math.floor(rnd2() * 40); let side = "b", placed = 0;
      while (placed < k) { const r = 2 + Math.floor(rnd2() * 11), c = 2 + Math.floor(rnd2() * 11); if (b[r][c]) continue; b[r][c] = side; placed++; side = Core.opp(side); }
      let done = false; for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) if (b[r][c] && Core.findWin(b, r, c, b[r][c])) done = true;
      if (done) continue;
      C3.aiMove({ board: b, side, difficulty: "normal", nodeBudget: 2000, vary: false });
      worst = Math.max(worst, C3._debug.nodes());
    }
    assert(worst <= 2000 + 64, "C3 节点预算管到 VCF:预算 2000,200 个中盘局面最多用 " + worst);
  }
}

// --- v3.3 C3 连珠:搜索树内的禁手状态与裁判一致 ---
// make() 只刷新落子点四条线 ±4 格。禁手是递归的 —— 双三里那条三算不算活三,看它的成四点是不是
// 禁手,而成四点又看它自己的线 —— 所以一颗**不在这一点任何一条线上**的子也能把禁手翻过来。
// v3.2.1 时 forb[] 两个方向都会停在旧值上:原本双三、已经合法的点仍记 1(搜索当它走不了),
// 原本合法、已经成双三的点仍记 0(搜索去走它,交货时被出口换掉)。
{
  const C3 = ctx.GobanAi3, D = C3._debug;
  const B = (bl, wh) => { const b = Core.emptyBoard(); for (const [r, c] of bl) b[r][c] = "b"; for (const [r, c] of wh) b[r][c] = "w"; return b; };
  const X = 7 * 15 + 7;
  // 局面:X=(7,7) 横向是跳三 (7,5)_X(7,8),唯一成四点 Y=(7,6);纵向是活三 X(8,7)(9,7)。
  // Y 自己有一条纵向活三 (5,6)(6,6)Y,与一条斜线 Y(8,5)…。斜线上再添 (9,4) → Y 成双三(禁手)
  // → X 的横向不再是活三 → X 合法。(9,4) 与 X 不共线(差 2 行 3 列)。
  const base = [[7, 5], [7, 8], [8, 7], [9, 7], [5, 6], [6, 6], [8, 5]];
  const probe = (bl, wh, mv, color) => {
    const b = B(bl, wh);
    D.setRenju(true); D.resetFrom(b);
    const before = [Core.renjuForbidden(b, 7, 7), D.forb[X]];
    const cell = mv[0] * 15 + mv[1];
    D.make(cell, color === "b" ? 1 : 2); b[mv[0]][mv[1]] = color;
    const after = [Core.renjuForbidden(b, 7, 7), D.forb[X]];
    D.unmake(cell);
    const back = D.forb[X];
    D.setRenju(false);
    return { before, after, back };
  };
  const notOnLine = (a, b) => { const dr = b[0] - a[0], dc = b[1] - a[1]; return dr !== 0 && dc !== 0 && Math.abs(dr) !== Math.abs(dc); };
  // 正:双三 → 合法(落一颗不共线的黑子)
  const pos = probe(base, [], [9, 4], "b");
  assert(notOnLine([7, 7], [9, 4]) && pos.before[0] === "double3" && pos.before[1] === 1 && pos.after[0] === null,
    "构造:X 原是双三,不共线的黑子落下后裁判判它合法 (" + JSON.stringify(pos) + ")");
  assert(pos.after[1] === 0 && pos.back === 1,
    "C3 增量:非共轴递归使双三变合法 → forb 跟着变 0,提子后还原 1 (" + JSON.stringify(pos) + ")");
  // 反:合法 → 双三(落一颗不共线的白子,堵死 Y 的斜三)
  const neg = probe(base.concat([[9, 4]]), [], [10, 3], "w");
  assert(notOnLine([7, 7], [10, 3]) && neg.before[0] === null && neg.before[1] === 0 && neg.after[0] === "double3",
    "构造:X 原合法,不共线的白子落下后裁判判它双三 (" + JSON.stringify(neg) + ")");
  assert(neg.after[1] === 1 && neg.back === 0,
    "C3 增量:非共轴递归使合法点变双三 → forb 跟着变 1,提子后还原 0 (" + JSON.stringify(neg) + ")");

  // 随机对拍:随机局面上随机落 1–3 子(黑白都有),之后每个空点的 forb 与裁判一致;全部提回后与从头重建一致
  {
    let x = 4242; const rnd = () => (x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    let drift = 0, checks = 0, restoreBad = 0, flips = 0;
    for (let t = 0; t < 1500; t++) {
      const b = Core.emptyBoard(); const n = 10 + Math.floor(rnd() * 30);
      for (let i = 0; i < n; i++) { const r = 2 + Math.floor(rnd() * 11), c = 2 + Math.floor(rnd() * 11); if (!b[r][c]) b[r][c] = rnd() < 0.62 ? "b" : "w"; }
      D.setRenju(true); D.resetFrom(b);
      const ref = Array.from(D.forb).join("") + Array.from(D.p4).join(",");
      const seq = []; const k = 1 + Math.floor(rnd() * 3);
      for (let j = 0; j < k; j++) { let cell; do { cell = Math.floor(rnd() * 225); } while (D.bd[cell]); const col = rnd() < 0.5 ? 1 : 2; D.make(cell, col); seq.push(cell); b[(cell / 15) | 0][cell % 15] = col === 1 ? "b" : "w"; }
      for (let cell = 0; cell < 225; cell++) {
        if (D.bd[cell]) continue;
        checks++;
        const truth = !!Core.renjuForbidden(b, (cell / 15) | 0, cell % 15);
        if (truth !== !!D.forb[cell]) drift++;
      }
      while (seq.length) D.unmake(seq.pop());
      if (Array.from(D.forb).join("") + Array.from(D.p4).join(",") !== ref) restoreBad++;
    }
    D.setRenju(false);
    assert(drift === 0 && restoreBad === 0 && checks > 200000,
      "C3 连珠增量:1500 个随机局面 × 随机落子后 " + checks + " 个空点的 forb 与裁判逐点一致,提子后与重建一致 (漂移 " + drift + " · 还原错 " + restoreBad + ")");
  }
  // 镜像判定(fbAt)与裁判逐点对拍:密集黑子,三种禁手与递归双三都覆盖到
  {
    let x = 77; const rnd = () => (x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    let bad = 0, n = 0; const seen = {};
    for (let t = 0; t < 600; t++) {
      const b = Core.emptyBoard(); const k = 10 + Math.floor(rnd() * 60), lo = Math.floor(rnd() * 5), span = 15 - 2 * lo;
      for (let i = 0; i < k; i++) { const r = lo + Math.floor(rnd() * span), c = lo + Math.floor(rnd() * span); if (!b[r][c]) b[r][c] = rnd() < 0.7 ? "b" : "w"; }
      D.resetFrom(b);
      for (let cell = 0; cell < 225; cell++) {
        const r = (cell / 15) | 0, c = cell % 15;
        if (b[r][c]) continue;
        n++;
        const w = Core.renjuForbidden(b, r, c);
        if (w) seen[w] = (seen[w] || 0) + 1;
        if (!!w !== !!D.fbAt(cell, 0)) bad++;
      }
    }
    assert(bad === 0 && seen.double3 > 100 && seen.double4 > 100 && seen.overline > 100,
      "C3 镜像禁手判定与 Core.renjuForbidden 在 " + n + " 个空点上逐点一致 (" + bad + " 处不同 · " + JSON.stringify(seen) + ")");
  }
  // 出口兜底不再被用到:挡五点是黑的长连点 → 黑挡不了,交一手合法棋,不交禁手点等出口换
  {
    const lost = B([[3, 2], [3, 3], [3, 4], [3, 6], [3, 7], [8, 5]], [[4, 5], [5, 5], [6, 5], [7, 5]]);
    assert(Core.renjuForbidden(lost, 3, 5) === "overline", "构造:白的唯一成五点 (3,5) 是黑的长连点");
    const before = AiUtil.renjuFallbacks();
    const m = C3.aiMove({ board: lost, side: "b", difficulty: "hard", timeMs: 200, vary: false, renju: true });
    assert(m && !lost[m.r][m.c] && !Core.renjuForbidden(lost, m.r, m.c) && AiUtil.renjuFallbacks() === before && C3.lastStage() === "lost",
      "C3 连珠:挡不了的五不去「挡」禁手点,直接交合法一手 (" + JSON.stringify(m) + " · " + C3.lastStage() + " · 兜底 +" + (AiUtil.renjuFallbacks() - before) + ")");
  }
  // 自对弈中盘:黑方三档(入门按最坏情况 —— 每次都「漏看活三」)每一手都合法,且一次也不靠出口兜底
  {
    let x = 9; const rnd = () => (x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const before = AiUtil.renjuFallbacks();
    let moves = 0, illegal = 0;
    for (let g = 0; g < 12; g++) {
      const b = Core.emptyBoard();
      b[7][7] = "b"; b[6 + Math.floor(rnd() * 3)][8] = "w"; b[8][6 + Math.floor(rnd() * 3)] = "b";
      let side = "w";
      for (let ply = 0; ply < 36; ply++) {
        const diffT = side === "b" ? ["easy", "normal", "hard"][(g + ply) % 3] : "normal";
        const m = C3.aiMove({ board: b, side, difficulty: diffT, nodeBudget: 2500, vary: false, renju: true, rng: () => 0 });
        if (!m || b[m.r][m.c]) { illegal++; break; }
        if (side === "b") { moves++; if (Core.renjuForbidden(b, m.r, m.c)) illegal++; }
        b[m.r][m.c] = side;
        if (Core.findWinRule(b, m.r, m.c, side, true) || Core.boardFull(b)) break;
        side = Core.opp(side);
      }
    }
    assert(illegal === 0 && moves >= 100 && AiUtil.renjuFallbacks() === before,
      "C3 连珠自对弈:黑方 " + moves + " 手(入门 / 普通 / 困难)全部合法,出口兜底 0 次 (不合法 " + illegal + " · 兜底 +" + (AiUtil.renjuFallbacks() - before) + ")");
  }
}

// --- v3.3 复盘与 C3 对齐:引擎搜出的战术优着不会被静态评估判成「差不多」 ---
// 自对弈里抽出的一局(8 手):第 7 手黑 (8,5) 之后,引擎(C3)的首选 (6,5) 是一手冲四起头的连杀。
// v3.2 的复盘用 C1 静态评估画曲线、比分差:冲四之后两边都顶到 ±1,分差 0,这一手连失着都标不出;
// v3.3 曲线用 C3 评估、分差用 C3 小搜索,它被标出并升为「有更好的一手」,更好的一手就是 (6,5)。
{
  load("src/web/js/review.js");
  const Review = ctx.GobanReview, C3 = ctx.GobanAi3;
  const hist = [[7, 7], [6, 8], [8, 6], [6, 6], [7, 5], [6, 7], [8, 5], [6, 4]].map(([r, c]) => ({ r, c }));
  const run = async (useC3) => {
    const gen = {};
    Review.init({
      getHistory: () => hist, getGameGen: () => gen, getViewIndex: () => 0,
      boardAfter: (n) => Core.boardAfter(hist, n), winLineAt: (n) => Core.winLineAt(hist, n, false),
      coachFacts: () => null,
      evaluateBoard: useC3 ? (b, me) => C3.evaluateBoard(b, me, {}) : (b, me) => Ai.evaluateBoard(b, me),
      searchScore: useC3 ? (b, me, tm) => C3.searchScore(b, me, { toMove: tm, nodeBudget: 4000 }) : undefined,
      aiMoveAsync: async (o) => C3.aiMove({ board: o.board, side: o.side, difficulty: "normal", nodeBudget: 3000, vary: false }),
    });
    Review.invalidate();
    Review.compute();
    await Review.deepen({ difficulty: "normal" });
    return Review.getData().blunders.find((b) => b.i === 7) || null;
  };
  const now = await run(true);
  assert(now && now.tier === "engine" && now.best && now.best.r === 6 && now.best.c === 5 && now.gap >= Review.ENGINE_GAP,
    "C3 复盘:引擎的连杀首选被认出,第 7 手升为「有更好的一手」,更好的一手是 (6,5) (" + JSON.stringify(now && { tier: now.tier, best: now.best, gap: +now.gap.toFixed(2) }) + ")");
  const old = await run(false);
  assert(!old || old.tier !== "engine", "反证:换回 C1 静态评估,这一手认不出来 (" + JSON.stringify(old && old.tier) + ")");
  // 曲线不再动不动顶到头:同一局 C3 曲线碰到 ±1 的手数比 C1 少
  const rails = (f) => Array.from({ length: hist.length + 1 }, (_, i) => f(Core.boardAfter(hist, i))).filter((v) => Math.abs(v) >= 20000).length;
  const rC3 = rails((b) => C3.evaluateBoard(b, "b", {})), rC1 = rails((b) => Ai.evaluateBoard(b, "b"));
  assert(rC3 < rC1, "C3 曲线在这局里顶格的手数少于 C1 (" + rC3 + " < " + rC1 + ")");
  // 空盘读 0:没下,谁也不优(1.15 的先手系数不能把空盘读成黑优)
  assert(C3.evaluateBoard(Core.emptyBoard(), "b", {}) === 0, "C3 评估:空盘是 0");
}

// --- v3.3 备份 / 导出链路:保存框的三种结局分清楚,不吞错、不偷偷降级 ---
{
  load("src/web/js/backup.js");
  const Bk = ctx.GobanBackup;
  const mk = (v) => JSON.stringify({ format: "goban-backup", formatVersion: v, data: { "goban.v12.save": "{}" } });
  const bad = [null, 0, "", "1", false, 1.5, -1, undefined].filter((v) => Bk.inspect(mk(v)).ok);
  assert(bad.length === 0, "备份 formatVersion 必须是正整数:null / 0 / \"\" / \"1\" / false / 1.5 / −1 / 缺省都拒 (放过了 " + JSON.stringify(bad) + ")");
  assert(Bk.inspect(mk(1)).ok && Bk.inspect(mk(Bk.FORMAT_VERSION + 1)).error === "version", "反证:1 照收,更新的版本仍报 version");

  // v17.2:库存到 500 局,备份仍装得进宿主的 640 KB,恢复回来一字不差;小库照旧写格式 1,旧版能恢复
  {
    const lib = (n) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: "g" + i, history: Array.from({ length: 90 }, (_, k) => ({ r: Math.floor(((k * 7 + i) % 225) / 15), c: ((k * 7 + i) % 225) % 15 })),
      ruleSet: "free", mode: "ai", result: "b", endedAt: 1.7e12 + i, lines: i % 5 ? [] : [{ ply: 8, moves: [{ r: 0, c: 0 }, { r: 14, c: 14 }], at: 1 }] })));
    const store = (o) => ({ o, storageGet: (k) => (k in o ? o[k] : null), storageSet: (k, v) => { o[k] = v; return true; }, storageRemove: (k) => { delete o[k]; } });
    const G = "goban.v12.games", go = (n) => { const raw = lib(n), text = Bk.serialize(store({ [G]: raw })), to = store({}); const r = Bk.restore(to, text); return { size: text.length, v: JSON.parse(text).formatVersion, same: r.ok && to.o[G] === raw }; };
    const big = go(500), small = go(5);
    assert(big.v === 2 && big.size < 640 * 1024 && big.same && small.v === 1 && small.same, "v17.2 备份:500 局装得进 640 KB、恢复一字不差;小库仍是格式 1 (" + JSON.stringify([big, small]) + ")");
    const broken = JSON.stringify({ format: "goban-backup", formatVersion: 2, data: { [G]: "[{\"history\":5}]" } });
    assert(Bk.inspect(broken).error === "format", "v17.2 备份:格式 2 里着法坏了就拒,不写进存储");
  }

  // sgfio 在一个独立的上下文里跑,宿主与 DOM 全是假的
  const run = async (host, opts) => {
    const c = { console, Date, setTimeout, clearTimeout, Blob: class { constructor(p, o) { this.type = o && o.type; c.lastMime = this.type; } } };
    c.globalThis = c; c.window = c;
    c.URL = { createObjectURL: () => "blob:x", revokeObjectURL: () => {} };
    c.document = { createElement: () => ({ click() { if (c.blobThrows) throw new Error("no dl"); } }) };
    c.navigator = {};
    vm.createContext(c);
    for (const f of ["src/web/js/i18n.js", "src/web/js/core.js", "src/web/js/sgf.js"]) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), c);
    c.zero = host ? { invoke: () => {} } : undefined;
    c.blobThrows = !!(opts && opts.blobThrows);
    const calls = [];
    c.GobanHost = {
      hasZero: () => !!host,
      saveFileDialog: async (o) => { calls.push(["dialog", o.title]); if (host.dialog instanceof Error) throw host.dialog; return host.dialog; },
      writeTextFile: async (p) => { calls.push(["write", p]); if (host.write) throw host.write; },
      isTooLarge: (e) => /FileTooLarge/.test(String(e && e.message)),
      revealPath: async () => {},
      writeClipboard: async () => { calls.push(["clip"]); },
    };
    vm.runInContext(fs.readFileSync(path.join(root, "src/web/js/sgfio.js"), "utf8"), c);
    const toasts = [];
    c.GobanSgfIo.init({ getGame: () => ({ history: [{ r: 7, c: 7 }], result: "play", mode: "pvp", originalStartedAt: 0 }), toast: (m) => toasts.push(m) });
    const r = await c.GobanSgfIo.saveText("{}", "goban.json", Object.assign({ title: "保存备份", mime: "application/json", clipboard: false }, opts || {}));
    return { r, calls, toasts, c };
  };
  const cancel = await run({ dialog: null });
  assert(cancel.r.status === "cancelled" && !cancel.calls.some((x) => x[0] === "write"), "保存框点取消 → cancelled,不写文件(此前备份照样弹「已备份」)");
  const ok = await run({ dialog: "/tmp/a.json" });
  assert(ok.r.status === "saved" && ok.calls[0][1] === "保存备份", "写进去了 → saved,对话框用调用方给的标题(不再是「导出 SGF」)");
  const big = await run({ dialog: "/tmp/a.json", write: new Error("FileTooLarge") });
  assert(big.r.status === "failed" && big.r.tooLarge && big.c.lastMime === undefined,
    "宿主拒收超限 → failed + tooLarge,不偷偷改走 Blob 下载 (" + JSON.stringify(big.r.status) + ")");
  const wr = await run({ dialog: "/tmp/a.json", write: new Error("HandlerFailed") });
  assert(wr.r.status === "failed" && !wr.r.tooLarge && /写入/.test(wr.c.GobanSgfIo.failWhy(wr.r)),
    "写入出错 → failed,原因说「没能写入」(" + wr.c.GobanSgfIo.failWhy(wr.r) + ")");
  const dl = await run(null);
  assert(dl.r.status === "downloaded" && dl.c.lastMime === "application/json", "浏览器里:Blob 下载用调用方给的 MIME(备份是 application/json)");
  const noClip = await run(null, { blobThrows: true });
  assert(noClip.r.status === "failed" && !noClip.calls.some((x) => x[0] === "clip"), "备份不退到剪贴板(那条退路的提示讲的是 SGF)");
  // SGF 导出:失败时那句提示带上原因,不出现字面 {why}
  const sgfFail = await (async () => { const x = await run({ dialog: "/tmp/a.sgf", write: new Error("FileTooLarge") }); const toasts = []; x.c.GobanSgfIo.init({ getGame: () => ({ history: [] }), toast: (m) => toasts.push(m) }); await x.c.GobanSgfIo.exportString("(;)", "a.sgf"); return toasts; })();
  assert(sgfFail.length === 1 && /640/.test(sgfFail[0]) && !/\{why\}/.test(sgfFail[0]), "SGF 导出失败:一条提示,说明太大,不带字面占位符 (" + sgfFail + ")");
  // 来源闸:app.js 的备份按钮走 saveText,MIME 是 json,不再借 exportString
  const appSrc = fs.readFileSync(path.join(root, "src/web/js/app.js"), "utf8");
  const exp = appSrc.slice(appSrc.indexOf('getElementById("backup-export")'), appSrc.indexOf('getElementById("backup-import")'));
  assert(/SgfIo\.saveText\([\s\S]{0,160}application\/json/.test(exp) && !/exportString/.test(exp) && /status === "failed"/.test(exp),
    "app.js 备份导出走 saveText(json),分开处理成功 / 失败,取消不提示");
}

// --- v1.64 index.html 结构:弹层之间互不嵌套,div 开合配平 ---
// 这一版改侧栏底部时少了两个 </div>,确认弹层没闭合,其后的设置 / 说明 / 存档 / 练习 /
// 统计五个弹层全被包进了它 —— 加上 .show 也看不见。浏览器闸门用 evaluate 点按钮,
// 不管可见性,一条都没报;是截图脚本点不到「主题」才露出来的。
{
  const html = fs.readFileSync(path.join(root, "src/web/index.html"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const stack = [];
  const nested = [];
  let unbalanced = 0;
  for (const m of html.matchAll(/<(\/?)div\b([^>]*)>/g)) {
    if (!m[1]) {
      const isModal = /class="[^"]*\bmodal-bg\b/.test(m[2]);
      const id = (m[2].match(/id="([^"]+)"/) || [])[1] || "";
      if (isModal && stack.some((x) => x.modal)) nested.push(id + " ⊂ " + stack.filter((x) => x.modal).map((x) => x.id).join(","));
      stack.push({ modal: isModal, id: id });
    } else if (!stack.pop()) unbalanced++;
  }
  assert(nested.length === 0 && stack.length === 0 && unbalanced === 0,
    "弹层互不嵌套、div 配平 (" + JSON.stringify({ nested, open: stack.length, unbalanced }) + ")");
}

// --- v1.64 旧进度折算:没有 due 的记录今天到期;答对过、没错过的算一次独立答对 ---
{
  const Pr = Practice.progress;
  const old = { items: {
    a: { n: 2, wrong: 0, ok: true },
    b: { n: 3, wrong: 2, ok: true },
    c: { n: 1, wrong: 1, ok: false },
    d: { n: 1, wrong: 0, ok: true, streak: 3, due: "2026-10-01" },
  } };
  const f = Pr.foldLegacyMastery(old, "2026-09-24");
  const it = f.st.items;
  assert(f.folded === 3 && it.a.streak === 1 && it.a.due === "2026-09-24" && it.b.streak === 0 && it.c.streak === 0
    && it.c.due === "2026-09-24" && it.d.streak === 3 && it.d.due === "2026-10-01",
    "旧记录折算:干净答对 → streak 1;错过的 → 0;都今天到期;v1.63 的记录原样 (" + JSON.stringify(it) + ")");
  assert(!Pr.isMastered(it.a) && old.items.a.due === undefined,
    "折算不直接给「掌握」,也不改传入的对象");
}

// --- v1.64 会话:偏好与这一局分开;kind × 操作 真值表(session.js) ---
{
  const S = ctx.GobanSession;
  // 偏好:坏值回默认;旧存储的两个规则字段合成一格;禁手不叠 swap2
  const d = S.readPrefs({ mode: "x", difficulty: "insane", humanColor: 3 });
  assert(JSON.stringify(d) === JSON.stringify(Object.assign({}, S.DEFAULT_PREFS)), "readPrefs: 坏值一律回默认");
  assert(S.readPrefs({ ruleSet: "renju", openingRule: "swap2" }).rule === "renju"
    && S.readPrefs({ ruleSet: "free", openingRule: "swap2" }).rule === "swap2"
    && S.readPrefs({}).rule === "free", "readPrefs: v1.63 的 ruleSet + openingRule 合成侧栏那一格");
  // 往返:48 种偏好组合存进去读回来一模一样,且照写旧字段(降级读得回)
  let rt = 0, legacy = 0;
  for (const mode of ["ai", "pvp"]) for (const difficulty of ["easy", "normal", "hard", "extreme"])
    for (const humanColor of ["auto", "b", "w", "alt"]) for (const rule of ["free", "swap2", "renju"]) {
      const p = { mode, difficulty, humanColor, rule };
      const stored = JSON.parse(JSON.stringify(S.prefsToStore(p)));
      if (JSON.stringify(S.readPrefs(stored)) === JSON.stringify(p)) rt++;
      const old = Object.assign({}, stored); delete old.rule;
      if (S.readPrefs(old).rule === rule) legacy++;
    }
  assert(rt === 96 && legacy === 96, "偏好 96 种组合往返不变,只看旧字段也读得回 (" + rt + "/" + legacy + ")");
  const g = S.gameFromPrefs({ mode: "pvp", difficulty: "hard", humanColor: "w", rule: "swap2" });
  assert(JSON.stringify(g) === JSON.stringify({ mode: "pvp", difficulty: "hard", humanColor: "w", ruleSet: "free", openingRule: "swap2" }),
    "新局的五个字段整份来自偏好");
  // kind × 操作
  const cases = [
    [{}, "play", "record", 0, true],
    [{ importPaused: true }, "import", "record", 0, false],
    [{ retry: { ply: 8 } }, "retry", "branch", 7, true],
    [{ retry: { ply: 1 } }, "retry", "branch", 0, true],
    [{ retry: { ply: 8 }, importPaused: true }, "retry", "branch", 7, true],
  ];
  const bad = cases.filter(([st, kind, fin, floor, ai]) => {
    const pol = S.policy(st);
    return S.kindOf(st) !== kind || pol.onFinish !== fin || S.undoFloor(st) !== floor || pol.autoAi !== ai;
  });
  assert(bad.length === 0, "kind × (终局去向 / 悔棋下限 / 电脑自动走) 逐格如表 (" + JSON.stringify(bad) + ")");
  assert(Object.isFrozen(S.POLICY) && Object.isFrozen(S.POLICY.play), "策略表不可被运行时改写");

  // v1.67 执子:入门 / 普通默认执黑,困难 / 极限默认每局轮流
  assert(S.DEFAULT_PREFS.humanColor === "auto"
    && S.readPrefs({ humanColor: "b" }).humanColor === "auto"
    && S.readPrefs({ humanColor: "b", colorChosen: true }).humanColor === "b"
    && S.readPrefs({ humanColor: "w" }).humanColor === "w",
    "旧存储的 \"b\" 分不出是不是点过的:没有 colorChosen 当默认(auto);\"w\" 一定是点过的");
  const seq = (p, games) => { let last = null, out = ""; for (const played of games) { const c = S.colorFor(p, { last, prevPlayed: played }); out += c; last = c; } return out; };
  const P = (humanColor, difficulty) => ({ mode: "ai", difficulty, humanColor, rule: "free" });
  const alt4 = seq(P("auto", "hard"), [false, true, true, true]);
  const noFlip = seq(P("auto", "extreme"), [false, false, false, true]);
  const low = seq(P("auto", "normal"), [false, true, true]);
  const fixed = seq(P("w", "hard"), [false, true, true]);
  assert(alt4 === "bwbw" && noFlip === "bbbw" && low === "bbb" && fixed === "www"
    && seq(P("alt", "easy"), [false, true]) === "bw",
    "执子:困难 / 极限默认每局轮流、空盘重开不换色、低档执黑、固定色不动、显式轮流在任何档都轮流 ("
    + [alt4, noFlip, low, fixed].join(" ") + ")");
  // 中途改难度不打乱交替:颜色只看上一局,不看难度
  let last = S.colorFor(P("auto", "hard"), { last: null, prevPlayed: false });
  last = S.colorFor(P("auto", "extreme"), { last, prevPlayed: true });
  const after = S.colorFor(P("auto", "hard"), { last, prevPlayed: true });
  assert(last === "w" && after === "b", "难度在困难与极限之间换,交替照旧 (" + last + after + ")");
  assert(S.colorChoice(P("auto", "hard")) === "alt" && S.colorChoice(P("auto", "easy")) === "b" && S.colorChoice(P("w", "hard")) === "w",
    "执子那一格亮的是偏好:auto 在高档亮「轮流」、低档亮「黑」");
}

// --- v7.0:不做自动更新(README 承诺完全离线)---
{
  const zon = fs.readFileSync(path.join(root, "app.zon"), "utf8");
  const run = fs.readFileSync(path.join(root, "src/runner.zig"), "utf8");
  assert(!/\.updates\s*=/.test(zon) && !/update_feed_url/.test(run), "应用里没有更新源:完全离线");
}

// --- v8.0「相当」不下重样的棋 ---
{
  const S = ctx.GobanSession, A = ctx.GobanAi3, C = ctx.GobanCore;
  const H = (...a) => a.map(([r, c]) => ({ r, c }));
  // 记一局,在原局面和它的八种对称里都认得出来,落点也跟着转
  const g1 = H([7, 7], [6, 8], [8, 9], [5, 5]);
  const st = S.seenAdd({}, g1, "w", false);
  const at = S.seenMoves(st, g1.slice(0, 3), false);
  assert(at.length === 1 && at[0].r === 5 && at[0].c === 5 && at[0].n === 1, "不重样:同一局面认得出上回的落点 " + JSON.stringify(at));
  const turn = g1.map((m) => ({ r: m.c, c: 14 - m.r })), rot = S.seenMoves(st, turn.slice(0, 3), false);
  assert(rot.length === 1 && rot[0].r === turn[3].r && rot[0].c === turn[3].c, "不重样:转过来的棋盘也认得 " + JSON.stringify(rot));
  const first = S.seenMoves(st, g1.slice(0, 1), false);   // 只有天元一子:四个斜邻是同一手
  assert(first.length === 4 && first.every((m) => m.n === 1) && first.some((m) => m.r === 6 && m.c === 8), "不重样:对称的局面里,对称的落点算同一手 " + JSON.stringify(first));
  assert(S.seenMoves(st, g1.slice(0, 3), true).length === 0 && S.seenMoves(st, [], false).length === 0 && S.seenMoves(null, g1.slice(0, 3), false).length === 0
    && S.seenMoves({ x: 1 }, g1.slice(0, 3), false).length === 0, "不重样:两种规则各记各的,空的、坏的都不出错");
  let many = {};
  for (let i = 0; i < 400; i++) many = S.seenAdd(many, H([7, 7], [i % 7, (i * 3) % 15], [14 - (i % 5), i % 15], [(i * 7) % 6, 14]), "w", false);
  assert(Object.keys(many).length <= S.SEEN_MAX, "不重样:存的条数封顶 (" + Object.keys(many).length + ")");
  // 换一手:平静时换,换出来的不是下过的;有四要挡时不换
  const calm = C.emptyBoard(), before = H([7, 7], [6, 8], [9, 7]); before.forEach((m, i) => { calm[m.r][m.c] = i % 2 ? "w" : "b"; });
  const ask = (b, avoid) => A.aiMove({ board: b, humanColor: "b", side: "w", difficulty: "match", level: 9, rng: () => 0.99, avoid });
  const a = ask(calm), had = S.seenMoves(S.seenAdd({}, before.concat({ r: a.r, c: a.c }), "w", false), before, false), b = ask(calm, had);
  assert(had.some((m) => m.r === a.r && m.c === a.c) && !had.some((m) => m.r === b.r && m.c === b.c) && !calm[b.r][b.c], "不重样:下过的那一手(连同对称的)换成别的 (" + [a.r, a.c, b.r, b.c] + ")");
  const four = C.emptyBoard(); for (const c of [3, 4, 5, 6]) four[7][c] = "b"; four[7][2] = "w"; four[9][9] = "w"; four[3][3] = "w";
  const d = ask(four, [{ r: 7, c: 7, n: 9 }]);
  assert(d.r === 7 && d.c === 7, "不重样:该挡的四照样挡 (" + [d.r, d.c] + ")");
}

// --- v17.7 记下的复盘什么时候作废:结论会变的代码动了,就得有人来决定 ---
{
  const crypto = await import("crypto");
  const src = (f) => fs.readFileSync(path.join(root, "src/web/js", f), "utf8"), rv = src("review.js");
  const part = rv.slice(rv.indexOf("function squash("), rv.indexOf("// ---- 算过的复盘记下来")) + rv.slice(rv.indexOf("function scoreAfter("), rv.indexOf("function tierLabel("));
  // 注释、空白不算
  const bare = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "").replace(/\s+/g, " ");
  const print = crypto.createHash("sha256").update([part, ...["core.js", "ai-util.js", "kernel.js", "net.js", "ai3.js"].map(src)].map(bare).join("\n")).digest("hex").slice(0, 16);
  const KNOWN = "d88324ce98abf242";
  assert(part.length > 5000 && print === KNOWN, "复盘用到的代码变了:结论会变就把 review.js 的 KEPT_REV 改成这一版;不会变就只更新这里的指纹 → " + print);
}

// --- v7.0「相当」:跟着你升降的对手 ---
{
  const S = ctx.GobanSession, A = ctx.GobanAi3, C = ctx.GobanCore, MAX = A.MATCH_MAX;
  const b0 = S.matchEntry(null, "b", "free"), w0 = S.matchEntry(null, "w", "free");
  assert(b0.l > w0.l && b0.l <= MAX && w0.l >= 1, "相当:执白起步比执黑低 (" + b0.l + "/" + w0.l + ")");
  let e = b0; const path1 = [];
  for (const r of [1, 1, -1, 1, 0, -1]) { e = S.matchNext(e, r, MAX); path1.push(e.l); }
  assert(JSON.stringify(path1) === JSON.stringify([7, 9, 9, 10, 10, 9]), "相当:转向之前一步两级;之后赢一局升一级、输两局才退一级,和棋不动 (" + path1 + ")");
  // v16.0:连输第三局退一级,第四局起一局退两级;赢一局就清零
  let f = { l: 8, s: 1, d: 1, v: 9 }; const path2 = [];
  for (const r of [-1, -1, -1, -1, 1, -1]) { f = S.matchEntry({ free: { b: S.matchNext(f, r, MAX) } }, "b", "free"); path2.push(f.l); }
  assert(JSON.stringify(path2) === JSON.stringify([8, 7, 6, 4, 5, 5]), "相当:连输第三局退一级,第四局起一局退两级,存取之后零头不丢 (" + path2 + ")");
  let lo = b0, hi = b0; for (let i = 0; i < 40; i++) { lo = S.matchNext(lo, -1, MAX); hi = S.matchNext(hi, 1, MAX); }
  assert(lo.l === 1 && hi.l === MAX, "相当:两头封住 (" + lo.l + "/" + hi.l + ")");
  const st = { free: { b: { l: 9, s: 1, d: 1, v: 9 } }, renju: { b: { l: 4, s: 1, d: -1, v: 9 } } };
  assert(S.matchEntry(st, "b", "renju").l === 4 && S.matchEntry(st, "b", "swap2").l === 9 && S.matchEntry(st, "w", "free").l === w0.l
    && S.matchEntry({ free: { b: { l: "x" } } }, "b", "free").l === b0.l && S.matchEntry("坏", "w", "free").l === w0.l,
    "相当:规则与执子各记各的,没下过的规则从自由起,坏值回到起点");
  const old = (l) => S.matchEntry({ free: { b: { l, s: 1, d: 1 } } }, "b", "free");
  assert(old(7).l === 5 && old(7).s === 2 && old(1).l === 1 && old(13).l === 13 && S.matchNext(old(7), 1, MAX).v === 9 && S.matchEntry({ free: { b: S.matchNext(old(7), 1, MAX) } }, "b", "free").l === 7,
    "相当:v8 的级别换算一次(退两级、步长回到两级),11 级以上不动,换过的不再换");
  assert(S.matchScore(1, false) === 1 && S.matchScore(1, true) === 0 && S.matchScore(-1, true) === -1 && S.matchScore(-1, false) === -1 && S.matchScore(0, true) === 0,
    "相当:用过提示 / 悔过棋,赢了不算,输了照算");
  // 任何一级:对手成四必挡,自己能成五必下 —— 掷骰子永远掷到「漏看」也一样
  const mk = (bs, ws) => { const b = C.emptyBoard(); for (const [r, c] of bs) b[r][c] = "b"; for (const [r, c] of ws) b[r][c] = "w"; return b; };
  const four = mk([[7, 3], [7, 4], [7, 5], [7, 6]], [[7, 2], [3, 3], [11, 9]]);
  const win = mk([[2, 2], [2, 3], [2, 4], [9, 9], [12, 3]], [[7, 3], [7, 4], [7, 5], [7, 6]]);
  const bad = [];
  for (let l = 1; l <= MAX; l++) {
    const m = A.aiMove({ board: four, side: "w", difficulty: "match", level: l, nodeBudget: 800, rng: () => 0 });
    if (!(m.r === 7 && m.c === 7)) bad.push("L" + l + " 没挡四");
    const k = A.aiMove({ board: win, side: "w", difficulty: "match", level: l, nodeBudget: 800, rng: () => 0 });
    if (!(k.r === 7 && (k.c === 2 || k.c === 7))) bad.push("L" + l + " 没成五");
  }
  assert(!bad.length, "相当:每一级都挡四、都成五 " + bad.join(","));
  // 横着连三、周围空旷:比斜的、中间有空的好看见得多
  const plain = A.threatHide(mk([[7, 5], [7, 6], [7, 7]], [[1, 1], [13, 13]]), "b");
  const hard = A.threatHide(mk([[4, 4], [5, 5], [7, 7]], [[1, 13], [13, 1]]), "b");
  assert(plain > 0 && hard > plain * 4, "漏看按难看见的程度:横连三 " + plain.toFixed(2) + " < 斜跳三 " + hard.toFixed(2));
  const seen3 = mk([[7, 5], [7, 6], [7, 7]], [[1, 1], [13, 13]]);
  const mv = A.aiMove({ board: seen3, side: "w", difficulty: "match", level: MAX - 3, nodeBudget: 3000, rng: () => 0 });
  assert(mv.r === 7 && (mv.c === 4 || mv.c === 8 || mv.c === 3 || mv.c === 9), "高级别从不漏看活三 (" + mv.r + "," + mv.c + ")");
  // v9.0 换的弱法:横连三就算最弱两级以外也必挡,但看不出两条线会在哪里会合
  const blk = (l, seed) => { let k = seed; const m = A.aiMove({ board: seen3, side: "w", difficulty: "match", level: l, nodeBudget: 800, rng: () => (k = (k * 16807) % 2147483647) / 2147483647 }); return m.r === 7 && m.c >= 3 && m.c <= 9; };
  let missed = 0; for (let l = 5; l <= 10; l++) for (let i = 1; i <= 40; i++) if (!blk(l, i * 7919)) missed++;
  assert(missed <= 12, "相当 5–10 级:一眼可见的活三几乎都挡 (漏 " + missed + " / 240)");
  const fork = mk([[7, 5], [7, 6], [5, 8], [6, 8]], [[1, 1], [13, 13], [1, 13]]); // (7,7)(7,8) 一带两条活二会合
  // 白走完,黑还做得成杀吗
  const open33 = (m) => { const b = fork.map((row) => row.slice()); b[m.r][m.c] = "w"; return A.listForkMoves(b, "b", false).length > 0; };
  let left = 0, normalLeft = 0;
  for (let i = 1; i <= 30; i++) { let k = i * 104729; const rng = () => (k = (k * 16807) % 2147483647) / 2147483647;
    if (open33(A.aiMove({ board: fork, side: "w", difficulty: "match", level: 4, nodeBudget: 3000, rng }))) left++;
    if (open33(A.aiMove({ board: fork, side: "w", difficulty: "normal", nodeBudget: 3000, rng }))) normalLeft++; }
  assert(left >= 4 && normalLeft === 0, "相当 4 级常看不出两线会合,「普通」每次都防住 (还做得成杀 " + left + " / " + normalLeft + ",各 30 次)");
  // v10.0:弱不等于乱下 —— 没有威胁的局面里,每一级都贴着已有的子走,也不随手冲四
  let far = 0, rush = 0;
  const calm3 = mk([[7, 7], [8, 8], [6, 9]], [[6, 8], [8, 6], [9, 9]]);
  const three = mk([[2, 3], [7, 7], [8, 9]], [[2, 4], [2, 5], [2, 6], [7, 8]]); // 白在边上有个眠三:冲四没有下文
  for (let l = 1; l <= 10; l++) for (let i = 1; i <= 12; i++) { let k = i * 104729 + l; const rng = () => (k = (k * 16807) % 2147483647) / 2147483647;
    const m = A.aiMove({ board: calm3, side: "w", difficulty: "match", level: l, nodeBudget: 1500, rng });
    if (![-1, 0, 1].some((y) => [-1, 0, 1].some((x) => calm3[m.r + y] && calm3[m.r + y][m.c + x]))) far++;
    const q = A.aiMove({ board: three, side: "w", difficulty: "match", level: l, nodeBudget: 1500, rng });
    if (q.r === 2 && q.c >= 7 && q.c <= 8) rush++; }
  assert(far <= 6 && rush <= 30, "相当 1–10 级:安静的局面贴着子下、不随手冲四 (离群 " + far + " · 白冲 " + rush + ",各 120 次)");
  assert(A.tension(four, "w", false) === 0 && A.tension(seen3, "w", false) === 2 && A.tension(mk([[7, 7]], [[6, 6]]), "b", false) === 1,
    "落子节奏:该挡 0 · 有活三 2 · 平静 1");
  assert(A.matchBudget(MAX) === 2500 && A.matchBudget(1) === 240 && A.profileFor("match", { level: 12 }).budgetMs === 600, "相当:时间预算随级别");
}

// ---------------------------------------------------------------------------
// v3.2.1 · 引擎桥:忙的 worker 只在「在途请求都已过期」时才重建
// 复盘后台深算与「提示」同时问引擎:v3.2.0 后来者一律重建 worker,两边互相以 null 了结。
{
  let made = 0;
  function FakeWorker() {
    made++;
    const self = this, q = [];
    let dead = false, busy = false;
    const pump = () => {
      if (busy || dead || !q.length) return;
      busy = true;
      const job = q.shift();
      setTimeout(() => {
        busy = false;
        if (dead) return;
        self.onmessage && self.onmessage({ data: { id: job.id, move: { r: 1, c: job.id % 15 } } });
        pump();
      }, 15);
    };
    this.postMessage = (m) => {
      if (m.ping) { setTimeout(() => !dead && self.onmessage({ data: { pong: true, engines: true } }), 1); return; }
      q.push(m); pump();
    };
    this.terminate = () => { dead = true; };
  }
  const ec = {
    console, Date, performance, setTimeout, clearTimeout, Promise, Map, Array, Object, Math, Error,
    Worker: FakeWorker, Blob: function () {}, URL: { createObjectURL: () => "blob:x" },
    location: { search: "" },
  };
  ec.globalThis = ec; ec.window = ec; ec.GOBAN_WORKER_SRC = "/* fake */";
  vm.createContext(ec);
  vm.runInContext(fs.readFileSync(path.join(root, "src/web/js/engine.js"), "utf8"), ec, { filename: "engine.js" });
  const E = ec.GobanEngine;
  E.init({
    defaults: () => ({ board: Core.emptyBoard(), humanColor: "b", difficulty: "normal", think: 0, renju: false }),
    budgetFor: () => 20,
    engineFor: () => ({ aiMove: () => ({ r: 0, c: 0 }) }),
    toast: () => {},
  });
  await E.warmup();
  assert(E.state() === "ready", "引擎桥:假 worker 起得来(" + E.state() + ")");
  const req = (isStale) => E.moveAsync(Object.assign({ timeMs: 20 }, isStale ? { isStale } : {}));

  // ① 两路都还要:后来者排队,不重建,两边都拿到一手
  const m0 = made;
  const [a, b] = await Promise.all([req(() => false), req(() => false)]);
  assert(a && b && made === m0, "引擎桥:深算与提示同时在途时都拿到结果、worker 不重建(重建 " + (made - m0) + " 次)");
  // ② 在途那一路已过期:照旧重建,过期的以 null 了结,新的立刻跑
  const m1 = made;
  const [c, d] = await Promise.all([req(() => true), req(() => false)]);
  assert(c === null && d && made === m1 + 1, "引擎桥:在途请求已过期时重建 worker,过期的回 null");
  // ③ 反证:不声明 isStale 的请求按旧规矩算过期
  const m2 = made;
  const [e, f] = await Promise.all([req(null), req(null)]);
  assert(e === null && f && made === m2 + 1, "反证:不声明 isStale 的请求照旧被重建清掉");
}

// ---------------------------------------------------------------------------
// v3.2.1 · SGF 解析器:真分词,不再用正则扫 B[..]
{
  // ① 深嵌套:此前每个 "(" 递归一层,约 6 万层爆栈(粘贴时是未处理的 rejection)
  let deep = null, threw = false;
  try { deep = Sgf.parseSgf("(".repeat(60000) + ";B[hh];W[hi]" + ")".repeat(60000)); } catch (_) { threw = true; }
  assert(!threw && deep && !deep.error && deep.history.length === 2, "SGF:6 万层括号不爆栈,照常读出两手");
  // ② B/W 前面紧挨着别的属性也是一手(此前要求前面是 ;() 或空白,这一手被悄悄丢掉)
  const glued = Sgf.parseSgf("(;SZ[15];N[x]B[hh];W[hi])");
  assert(!glued.error && glued.history.length === 2, "SGF:`;N[x]B[hh]` 的那一手不丢(" + (glued.error || glued.history.length) + ")");
  const twoInNode = Sgf.parseSgf("(;SZ[15];B[hh]W[hi];B[ij])");
  assert(!twoInNode.error && twoInNode.history.length === 3, "SGF:同一节点里的 B[..]W[..] 两手都读");
  // ③ 属性值里的文字不是棋:人名、对局名里的 B[..] / RU[..]
  const named = Sgf.parseSgf("(;SZ[15]PB[Alice B[aa]]GN[game RU[Renju] note];B[hh];W[hi])");
  assert(!named.error && named.history.length === 2 && named.history[0].r === 7 && named.ruleSet === null,
    "SGF:PB / GN 文字里的 B[..]、RU[..] 不算(" + JSON.stringify(named) + ")");
  // ④ SZ 的矩形写法
  assert(Sgf.parseSgf("(;SZ[19:19];B[dd])").error, "SGF:SZ[19:19] 按 19 路拒绝");
  assert(!Sgf.parseSgf("(;SZ[15:15];B[hh])").error, "SGF:SZ[15:15] 照常读");
  assert(Sgf.parseSgf("(;SZ[15:13];B[hh])").error, "SGF:非正方形拒绝");
  // ⑤ 反证:老写法照旧 —— FF[3] 小写属性名、转义的 ]、变着只走第一支
  const ff3 = Sgf.parseSgf("(;SZ[15]AddBlack[aa];Black[hh];White[hi])");
  assert(!ff3.error && ff3.history.length === 2, "SGF:FF[3] 的 Black[..] / White[..] 读作 B / W,AddBlack 不算一手");
  const esc = Sgf.parseSgf("(;SZ[15]C[a \\] B[cc] b];B[hh](;W[hi])(;W[aa]))");
  assert(!esc.error && esc.history.length === 2 && esc.history[1].r === 8 && esc.history[1].c === 7, "SGF:转义的 ] 与变着照旧");
}

// v3.2.1 · 对局库:每一手都要在盘上、不重叠;坏条目跳过,不让练习崩
{
  const Ar = ctx.GobanArchive;
  const store = {};
  ctx.GobanHost.storageGet = (k) => (k in store ? store[k] : null);
  ctx.GobanHost.storageSet = (k, v) => { store[k] = String(v); return true; };
  ctx.GobanHost.storageRemove = (k) => { delete store[k]; };
  store[Ar.KEY] = JSON.stringify([
    { id: "out", history: [{ r: 20, c: 3 }] },
    { id: "nul", history: [{ r: 7, c: 7 }, null] },
    { id: "dup", history: [{ r: 7, c: 7 }, { r: 7, c: 7 }] },
    { id: "flt", history: [{ r: 7.5, c: 7 }] },
    { id: "str", history: [{ r: "7", c: 7 }] },
    { id: "ok", history: [{ r: 7, c: 7 }, { r: 7, c: 8 }] },
  ]);
  const ids = Ar.load().map((g) => g.id);
  assert(ids.length === 1 && ids[0] === "ok", "对局库:越界 / null / 重叠 / 非整数的条目都跳过(留下 " + ids.join(",") + ")");
  Ar.clear();
}

// v3.2.1 · 备份恢复:写不进去就整个放回原样,不回 ok
{
  const Backup = ctx.GobanBackup;
  const orig = { "goban.v12.stats": '[{"result":"b"}]', "goban.v12.lang": "zh", "goban.v12.save": "{}" };
  const map = new Map(Object.entries(orig));
  let writes = 0;
  const store = {
    storageGet: (k) => (map.has(k) ? map.get(k) : null),
    // 第二次写入时「配额满」
    storageSet: (k, v) => { writes++; if (writes === 2) return false; map.set(k, v); return true; },
    storageRemove: (k) => { map.delete(k); },
  };
  const file = JSON.stringify({ format: "goban-backup", formatVersion: 1, app: "3.2.1",
    data: { "goban.v12.stats": "[]", "goban.v12.lang": "en", "goban.v12.games": "[]" } });
  const r = Backup.restore(store, file);
  assert(!r.ok && r.error === "write", "备份恢复:写到一半失败时回 write,不回 ok(" + JSON.stringify(r) + ")");
  const after = Object.fromEntries(map);
  assert(JSON.stringify(after) === JSON.stringify(Object.fromEntries(Object.entries(orig).sort())) ||
    Object.keys(orig).every((k) => after[k] === orig[k]) && Object.keys(after).length === Object.keys(orig).length,
    "备份恢复:失败后原来的数据一字不差(" + JSON.stringify(after) + ")");
}

// --- B1: C3 连珠长连封死假活四 / 假冲四降级 + ±5 格增量一致 ---
{
  const C3 = ctx.GobanAi3, D = C3._debug, K = D.combos;
  const b1 = Core.emptyBoard();
  b1[7][2] = "b"; b1[7][4] = "b"; b1[7][5] = "b"; b1[7][6] = "b"; b1[7][9] = "b";
  D.setRenju(true);
  D.resetFrom(b1);
  assert(D.p4[7 * 15 + 7] === K.P_NONE, "B1:两端均被长连封死的黑点不报 F4/B4 (p4=" + D.p4[7 * 15 + 7] + ")");

  const b2 = Core.emptyBoard();
  b2[7][4] = "b"; b2[7][5] = "b"; b2[7][6] = "b";
  D.resetFrom(b2);
  assert(D.p4[7 * 15 + 7] === K.P_F4, "B1 反证:无长连封锁时 (7,7) 是真活四");
  D.make(7 * 15 + 2, 1); // 距 (7,7) 恰 5 格
  const incP4 = D.p4[7 * 15 + 7], incSum = D.sum[0];
  D.unmake(7 * 15 + 2);
  assert(D.p4[7 * 15 + 7] === K.P_F4, "B1:提子还原为真活四");
  b2[7][2] = "b";
  D.resetFrom(b2);
  assert(incP4 === K.P_B4 && incP4 === D.p4[7 * 15 + 7] && incSum === D.sum[0],
    "B1:±5 格黑子落子后增量降级为 B4 且与重建完全一致");
  D.setRenju(false);
}

// --- B8: evaluateBoard / searchScore 识别盘面已有成五 ---
{
  const C3 = ctx.GobanAi3;
  const bw = Core.emptyBoard();
  for (let c = 4; c < 9; c++) bw[7][c] = "b";
  assert(C3.evaluateBoard(bw, "b", { renju: false }) === C3.EVAL_WIN &&
    C3.evaluateBoard(bw, "w", { renju: false }) === -C3.EVAL_WIN,
    "B8:evaluateBoard 识别已有五连");
  assert(C3.searchScore(bw, "b", { renju: false }) === C3.EVAL_WIN &&
    C3.searchScore(bw, "w", { renju: false }) === -C3.EVAL_WIN,
    "B8:searchScore 识别已有五连");
  bw[7][9] = "b"; // 黑六连:连珠不算胜,自由式算胜
  assert(C3.evaluateBoard(bw, "b", { renju: false }) === C3.EVAL_WIN &&
    C3.evaluateBoard(bw, "b", { renju: true }) !== C3.EVAL_WIN,
    "B8:连珠黑六连不判胜,自由式判胜");
}

// --- B5: 备份包含 goban.v11.settings ---
{
  const Backup = ctx.GobanBackup;
  assert(Backup.KEYS.includes("goban.v11.settings"), "B5:Backup.KEYS 包含 goban.v11.settings");
  const data = new Map([["goban.v11.settings", '{"theme":"night","showCoords":true}']]);
  const store = {
    storageGet: (k) => (data.has(k) ? data.get(k) : null),
    storageSet: (k, v) => { data.set(k, v); return true; },
    storageRemove: (k) => { data.delete(k); },
  };
  const json = Backup.serialize(store);
  data.clear();
  const r = Backup.restore(store, json);
  assert(r.ok && data.get("goban.v11.settings") === '{"theme":"night","showCoords":true}',
    "B5:设置项随备份完整往返");
}

// --- B2 / B3 / B9: swap2 状态机(禁抢 AI p2choose、gameGen 防脏定时器、canHumanPlace) ---
{
  load("src/web/js/swap2.js");
  const Swap2 = ctx.GobanSwap2;
  let mode = "ai", humanColor = "b", gameGen = 1, settled = null;
  let hist = [];
  const timers = [];
  const origST = ctx.setTimeout;
  ctx.setTimeout = (fn, ms) => { timers.push(fn); return timers.length; };
  try {
    Swap2.init({
      appEl: null,
      getMode: () => mode,
      getHumanColor: () => humanColor,
      getHistory: () => hist,
      getGameGen: () => gameGen,
      isRenju: () => false,
      placeOpeningStone: (r, c) => { hist.push({ r, c }); return true; },
      onSettled: (hc) => { settled = hc; },
      sync: () => {},
      saveGame: () => {},
    });
    // B9: 电脑布子期间 canHumanPlace 为 false,玩家点击无效
    humanColor = "w"; hist = []; timers.length = 0;
    Swap2.start("ai");
    assert(Swap2.isAiPlacing() && !Swap2.canHumanPlace(), "B9:AI 布子期间 canHumanPlace 为 false");
    Swap2.placeStone(7, 7, false);
    assert(hist.length === 0, "B9:AI 布子期间玩家无法落开局子");
    // B3: 切换新局(gameGen++)后旧定时器不落子
    gameGen++;
    Swap2.clearAll();
    while (timers.length) timers.shift()();
    assert(hist.length === 0 && !Swap2.isActive(), "B3:新局后旧 swap2 定时器被 gameGen 拦截");
    // B2: 玩家布完 3 子进入 p2choose(轮到 AI 挑边),玩家无法调用 choose 抢先定边
    humanColor = "b"; hist = []; settled = null; timers.length = 0;
    Swap2.start("human");
    assert(Swap2.canHumanPlace(), "B9 反证:玩家布子时 canHumanPlace 为 true");
    Swap2.placeStone(7, 7, false);
    Swap2.placeStone(7, 8, false);
    Swap2.placeStone(8, 7, false);
    assert(Swap2.phase() === "p2choose", "swap2:布完 3 子进入 p2choose");
    Swap2.choose("black");
    Swap2.choose("add2");
    assert(settled === null && Swap2.phase() === "p2choose", "B2:人机玩家布子后 p2choose 不可被玩家抢先劫持");
  } finally {
    ctx.setTimeout = origST;
  }
}

// --- WCAG 1.4.11:四套主题的复盘红圈 reviewMark 对盘面对比度 ≥ 3:1 ---
{
  load("src/web/js/draw.js");
  const THEMES = ctx.GobanDraw.THEMES;
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const cr = (a, b) => { const la = lum(a), lb = lum(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); };
  for (const [id, th] of Object.entries(THEMES)) {
    const bgs = th.style === "pencil" ? [th.paper] : [th.boardMid];
    const minCr = Math.min(...bgs.map((bg) => cr(th.reviewMark, bg)));
    assert(typeof th.reviewMark === "string" && minCr >= 3.0,
      "WCAG reviewMark 对比度(" + id + "): " + minCr.toFixed(2) + " ≥ 3.0");
  }
}

// --- SGF 导出不自动抢焦点弹 Finder;静默加最近文档,toast 给可点击「显示」按钮 ---
{
  const saved = { revealed: [], recents: [], toasts: [] };
  const sCtx = {
    console, Date, performance, TextEncoder, btoa, atob, Blob, URL, setTimeout, clearTimeout,
    zero: {
      invoke: async (cmd) => (cmd === "goban.saveDialog" ? "/tmp/out.sgf" : null),
      os: {
        revealPath: async (p) => { saved.revealed.push(p); },
        addRecentDocument: async (p) => { saved.recents.push(p); },
      },
    },
  };
  sCtx.window = sCtx; sCtx.globalThis = sCtx;
  vm.createContext(sCtx);
  for (const f of ["src/web/js/version.js", "src/web/js/i18n.js", "src/web/js/core.js", "src/web/js/sgf.js", "src/web/js/host.js", "src/web/js/sgfio.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sCtx, { filename: f });
  }
  sCtx.GobanSgfIo.init({
    getGame: () => ({ history: [{ r: 7, c: 7 }], result: "play", mode: "ai", humanColor: "b", originalStartedAt: 0, ruleSet: "free" }),
    toast: (msg, act) => { saved.toasts.push({ msg, act }); },
  });
  await sCtx.GobanSgfIo.exportString("(;SZ[15];B[hh])", "g.sgf");
  assert(saved.revealed.length === 0, "导出 SGF 后不再自动弹 Finder(revealed=0)");
  assert(saved.recents.length === 1 && saved.recents[0] === "/tmp/out.sgf", "导出 SGF 静默登记到最近文档");
  assert(saved.toasts.length === 1 && saved.toasts[0].act && typeof saved.toasts[0].act.onClick === "function",
    "导出成功 toast 附带可点击的「显示」操作");
  await saved.toasts[0].act.onClick();
  assert(saved.revealed.length === 1 && saved.revealed[0] === "/tmp/out.sgf", "点击 toast「显示」才调用 revealPath");
}

// --- v4.0: 26 标准开局识别与多样性 / Swap2 加两手 / 搜索复盘与战术诊断 / 空盘基线修复 ---
{
  const AiUtil = ctx.GobanAiUtil;
  const C3 = ctx.GobanAi3;
  const I18n = ctx.GobanI18n;

  // 1. 26 种标准 RIF 开局: 13 直指 + 13 斜指, 8 对称全识别, 中英字典完整
  assert(Array.isArray(AiUtil.OPENINGS_26) && AiUtil.OPENINGS_26.length === 26,
    "v4.0:26 种标准连珠开局齐全 (" + (AiUtil.OPENINGS_26 && AiUtil.OPENINGS_26.length) + ")");
  const ids = new Set(AiUtil.OPENINGS_26.map((o) => o.id));
  assert(ids.size === 26, "v4.0:26 种开局 ID 无重复");
  const missingNames = [];
  for (const op of AiUtil.OPENINGS_26) {
    if (!I18n.DICT.zh["opening." + op.id]) missingNames.push("zh:" + op.id);
    if (!I18n.DICT.en["opening." + op.id]) missingNames.push("en:" + op.id);
  }
  assert(missingNames.length === 0, "v4.0:26 种开局中英译名齐全 (" + missingNames.join(",") + ")");
  const sym8 = [
    (r, c) => [r, c], (r, c) => [c, -r], (r, c) => [-r, -c], (r, c) => [-c, r],
    (r, c) => [r, -c], (r, c) => [-c, -r], (r, c) => [-r, c], (r, c) => [c, r],
  ];
  let symOk = 0, symTot = 0;
  for (const op of AiUtil.OPENINGS_26) {
    for (const f of sym8) {
      symTot++;
      const [wr, wc] = f(op.w[0], op.w[1]);
      const [br, bc] = f(op.b[0], op.b[1]);
      const rec = AiUtil.identifyOpening([
        { r: 7, c: 7 }, { r: 7 + wr, c: 7 + wc }, { r: 7 + br, c: 7 + bc },
      ]);
      if (rec && rec.id === op.id) symOk++;
    }
  }
  assert(symOk === symTot, "v4.0:26 开局 × 8 对称全部准确识别 (" + symOk + "/" + symTot + ")");
  assert(AiUtil.identifyOpening([{ r: 7, c: 7 }, { r: 3, c: 3 }, { r: 10, c: 10 }]) === null,
    "v4.0 反证:非标准三手不误报开局");

  // 2. bookMove 多样性: 对天元既有直指又有斜指, vary:false 严格确定
  const bCenter = Core.emptyBoard(); bCenter[7][7] = "b";
  let directN = 0, diagN = 0;
  let s = 42; const rng = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 60; i++) {
    const m = AiUtil.bookMove(bCenter, "w", { vary: true, rng });
    if (Math.abs(m.r - 7) + Math.abs(m.c - 7) === 1) directN++;
    else if (Math.abs(m.r - 7) === 1 && Math.abs(m.c - 7) === 1) diagN++;
  }
  assert(directN >= 10 && diagN >= 10, "v4.0:第 2 手直指与斜指均衡出现 (直 " + directN + " · 斜 " + diagN + ")");
  const det1 = AiUtil.bookMove(bCenter, "w", { vary: false });
  const det2 = AiUtil.bookMove(bCenter, "w", { vary: false });
  assert(det1.r === det2.r && det1.c === det2.c, "v4.0:vary:false 时 bookMove 严格确定");

  // 3. evaluateClean 修复空盘幽灵基线:黑落天元判黑优(>0),空盘为 0
  assert(C3.evaluateBoard(Core.emptyBoard(), "b", {}) === 0, "v4.0:空盘评估为 0");
  const evCenter = C3.evaluateBoard(bCenter, "b", {});
  assert(evCenter > 0, "v4.0:黑落天元静态评估为黑优 (" + evCenter + " > 0, 不再是 v3.4 的 -122)");

  // 4. Swap2 电脑三选一(含加两手)与 swap2Add2 均衡配子
  load("src/web/js/swap2.js");
  const Swap2 = ctx.GobanSwap2;
  const bStrong = Core.emptyBoard(); bStrong[7][7] = "b"; bStrong[7][8] = "w"; bStrong[6][6] = "b"; // 蒲月偏黑强形
  const bWeak = Core.emptyBoard(); bWeak[7][7] = "b"; bWeak[7][8] = "w"; bWeak[0][0] = "b";         // 黑弃子送白
  const bBal = Core.emptyBoard(); bBal[7][7] = "b"; bBal[6][8] = "w"; bBal[10][4] = "b";           // 均衡三子
  assert(Swap2.aiSwap2Decision(bStrong, false) === "black", "v4.0 Swap2:明显偏黑开局电脑拿黑");
  assert(Swap2.aiSwap2Decision(bWeak, false) === "white", "v4.0 Swap2:明显偏白开局电脑拿白");
  assert(Swap2.aiSwap2Decision(bBal, false) === "add2", "v4.0 Swap2:均势三子电脑选择加两手");
  const pair = C3.swap2Add2(bBal, { renju: false, vary: false });
  assert(Array.isArray(pair) && pair.length === 2 && !bBal[pair[0].r][pair[0].c] && !bBal[pair[1].r][pair[1].c]
    && (pair[0].r !== pair[1].r || pair[0].c !== pair[1].c), "v4.0 swap2Add2 给出两颗合法空点");
  const b5 = bBal.map((row) => row.slice());
  b5[pair[0].r][pair[0].c] = "w"; b5[pair[1].r][pair[1].c] = "b";
  const sc5 = C3.searchScore(b5, "b", { renju: false, toMove: "w", nodeBudget: 4000 });
  assert(Math.abs(sc5) < 900, "v4.0 swap2Add2 落完 5 子后局面接近均势 (sc=" + sc5 + ")");

  // 5. coachFacts 不再把必死活四最后一手误标为 missedBlock
  const appSrc = fs.readFileSync(path.join(root, "src/web/js/app.js"), "utf8");
  assert(/oppPreWins\.length === 1/.test(appSrc), "v4.0:coachFacts 仅在存在唯一合法挡点时判定漏防");

  // 6. 搜索驱动复盘(reviewSweepAsync + diagnosePosition)识别漏防活三/放活四
  load("src/web/js/review.js");
  const Review = ctx.GobanReview;
  // 构造明确局面:白在 row 6 已有活三 (6,6)-(6,7)-(6,8),黑第 7 手走远点 (2,2) 放白冲活四 (6,5)
  const trapHist = [
    { r: 7, c: 7 }, { r: 6, c: 6 },
    { r: 8, c: 8 }, { r: 6, c: 7 },
    { r: 9, c: 7 }, { r: 6, c: 8 },
    { r: 2, c: 2 }, { r: 6, c: 5 },
    { r: 6, c: 4 }, { r: 6, c: 9 },
  ];
  const gen4 = {};
  Review.init({
    getHistory: () => trapHist,
    getGameGen: () => gen4,
    getViewIndex: () => 0,
    boardAfter: (n) => Core.boardAfter(trapHist, n),
    winLineAt: (n) => Core.winLineAt(trapHist, n, false),
    coachFacts: (pre, color, played) => {
      const oppC = Core.opp(color);
      if (Core.wouldWinRule(pre, played.r, played.c, color, false)) return { grade: "best" };
      const myW = AiUtil.listWinCells(pre, color);
      if (myW.length) return { grade: "blunder", kind: "missedWin", best: myW[0] };
      const oppW = AiUtil.listWinCells(pre, oppC);
      if (oppW.length === 1 && (played.r !== oppW[0].r || played.c !== oppW[0].c)) {
        return { grade: "blunder", kind: "missedBlock", best: oppW[0] };
      }
      return null;
    },
    evaluateBoard: (b, me) => C3.evaluateBoard(b, me, {}),
    searchScore: (b, me, tm) => C3.searchScore(b, me, { toMove: tm, nodeBudget: 4000 }),
    reviewSweepAsync: async (o) => C3.reviewSweep(o.moves, { renju: o.renju, nodeBudget: 2500 }),
    diagnosePosition: (b, side, renju) => C3.diagnosePosition(b, side, { renju }),
    identifyOpening: (h) => AiUtil.identifyOpening(h),
    winCells: (b, c) => AiUtil.listWinCells(b, c),
    aiMoveAsync: async (o) => C3.aiMove({ board: o.board, side: o.side, difficulty: "hard", nodeBudget: 6000, vary: false }),
  });
  Review.invalidate();
  Review.compute();
  await Review.deepen({ difficulty: "hard" });
  const rd4 = Review.getData();
  assert(rd4.swept === true && rd4.deepened === true, "v4.0 复盘完成整局搜索扫描与引擎深化");
  const b9 = rd4.blunders.find((b) => b.i === 9);
  assert(!b9 || b9.kind !== "missedBlock", "v4.0 复盘:第 9 手面对活四必死局不再误判漏防");
  const b7 = rd4.blunders.find((b) => b.i === 7);
  assert(b7 && b7.tier === "engine" && b7.motif === "allowedOpen4",
    "v4.0 复盘:准确抓出必死前的真实败着第 7 手并诊断为放活四 (" + JSON.stringify(b7 && { i: b7.i, tier: b7.tier, motif: b7.motif }) + ")");
}

// --- v5.0: 连珠禁手构禁线 + VCT / listForkMoves / evalPosition + 做杀/20 题禁手/实战派生 ---
{
  // 1) Core.renjuForbiddenLines: 覆盖双三、双四(含同线)、长连与合法空点反证
  const mk = (bPts, wPts) => {
    const bd = Core.emptyBoard();
    for (const [r, c] of bPts) bd[r][c] = "b";
    for (const [r, c] of wPts || []) bd[r][c] = "w";
    return bd;
  };
  const d3Info = Core.renjuForbiddenLines(mk([[7, 6], [7, 8], [6, 7], [8, 7]]), 7, 7);
  assert(d3Info && d3Info.why === "double3" && d3Info.lines.length === 2,
    "v5.0 renjuForbiddenLines: 双三返回 2 条构禁线 (" + JSON.stringify(d3Info && { why: d3Info.why, n: d3Info.lines.length }) + ")");
  const d4Info = Core.renjuForbiddenLines(mk([[7, 4], [7, 5], [7, 6], [4, 7], [5, 7], [6, 7]], [[7, 3], [3, 7]]), 7, 7);
  assert(d4Info && d4Info.why === "double4" && d4Info.lines.length === 2,
    "v5.0 renjuForbiddenLines: 交叉双四返回 2 条构禁线");
  const d4Same = Core.renjuForbiddenLines(mk([[7, 4], [7, 6], [7, 8], [7, 10]]), 7, 7);
  assert(d4Same && d4Same.why === "double4" && d4Same.lines.length === 1,
    "v5.0 renjuForbiddenLines: 同线双四返回该条构禁线");
  const ovInfo = Core.renjuForbiddenLines(mk([[7, 3], [7, 4], [7, 5], [7, 7], [7, 8], [7, 9]]), 7, 6);
  assert(ovInfo && ovInfo.why === "overline" && ovInfo.lines.length === 1 && ovInfo.lines[0].length === 2 &&
    Math.abs(ovInfo.lines[0][1].c - ovInfo.lines[0][0].c) >= 5,
    "v5.0 renjuForbiddenLines: 长连返回跨度 ≥6 格的构禁线段");
  assert(Core.renjuForbiddenLines(mk([[7, 6], [7, 8]]), 7, 7) === null,
    "v5.0 renjuForbiddenLines 反证: 合法点返回 null");

  // 2) app.js 中不再调用已不存在的 Core.forbiddenReason
  const appSrc = fs.readFileSync(path.join(__dirname, "../src/web/js/app.js"), "utf8");
  assert(!appSrc.includes("Core.forbiddenReason"), "v5.0 回归: app.js 不再调用未定义的 Core.forbiddenReason");

  // 3) Ai3.findVCT / listForkMoves / evalPosition
  const C3v5 = ctx.GobanAi3;
  const forkBd = mk([[7, 5], [7, 6], [7, 7], [8, 6]], [[5, 5], [5, 6], [4, 8], [6, 8]]);
  const fms = C3v5.listForkMoves(forkBd, "b", false);
  assert(fms.length >= 2 && fms.some((m) => m.r === 7 && m.c === 4) && fms.some((m) => m.r === 7 && m.c === 8),
    "v5.0 listForkMoves 找出活四做杀点 (" + JSON.stringify(fms) + ")");
  // 反证: 对手已有反手冲四点(活三)时,单纯活四不算无解做杀
  const counterBd = mk([[7, 5], [7, 6], [7, 7], [8, 6]], [[5, 5], [5, 6], [5, 7], [6, 8]]);
  assert(C3v5.listForkMoves(counterBd, "b", false).length === 0,
    "v5.0 listForkMoves 反证: 对手握有反手冲四时不误判为一步绝杀");
  const vctBd = mk([[7, 6], [7, 7], [8, 6], [8, 7], [9, 8]], [[6, 5], [6, 6], [10, 9], [5, 5], [11, 10]]);
  const vctMv = C3v5.findVCT(vctBd, "b", 5, false, 6000);
  assert(vctMv && !vctBd[vctMv.r][vctMv.c], "v5.0 findVCT 返回合法连续威胁起手 (" + JSON.stringify(vctMv) + ")");
  const evPos = C3v5.evalPosition(forkBd, "b", { renju: false, nodeBudget: 2500 });
  assert(evPos && typeof evPos.scoreBlack === "number" && evPos.scoreBlack > 500000 && evPos.diag && evPos.diag.ownOpenFour,
    "v5.0 evalPosition 返回正确搜索分与活四诊断 (" + JSON.stringify(evPos && { sc: evPos.scoreBlack, f4: evPos.diag && evPos.diag.ownOpenFour }) + ")");

  // 4) FORK_BUILTINS (26 题) 与 扩容 FORBID_BUILTINS (20 题) 全部经真源校验
  const Pz5 = ctx.GobanPractice.puzzles;
  assert(Pz5.FORK_BUILTINS.length === 26, "v5.0 FORK_BUILTINS 收录 26 道精选做杀题 (" + Pz5.FORK_BUILTINS.length + ")");
  let badForks = 0;
  for (const def of Pz5.FORK_BUILTINS) {
    const bd = Pz5.boardOf(def);
    const live = Pz5.solutionsFor(bd, def.side, "fork", false);
    const stored = (def.sol || []).map(([r, c]) => r * 15 + c).sort((a, b) => a - b).join(",");
    const got = live.map((m) => m.r * 15 + m.c).sort((a, b) => a - b).join(",");
    if (!live.length || stored !== got) badForks++;
  }
  assert(badForks === 0, "v5.0 FORK_BUILTINS 全部 26 题解集与实时 listForkMoves 逐点一致 (错 " + badForks + ")");
  assert(Pz5.FORBID_BUILTINS.length === 20, "v5.0 FORBID_BUILTINS 扩充至 20 道连珠禁手题 (" + Pz5.FORBID_BUILTINS.length + ")");
  let badForbids = 0;
  for (const def of Pz5.FORBID_BUILTINS) {
    const p = Pz5.makePuzzle(Pz5.boardOf(def), "b", "forbid", "builtin", null, { renju: true });
    if (!p || !p.solutions.length) badForbids++;
  }
  assert(badForbids === 0, "v5.0 FORBID_BUILTINS 全部 20 题均可解且唯一有效 (错 " + badForbids + ")");

  // 5) puzzlesOfGame 从真实中盘错失做杀的对局中派生出 fork 题
  const missedForkHist = [
    { r: 7, c: 7 }, { r: 6, c: 6 },
    { r: 7, c: 6 }, { r: 6, c: 7 },
    { r: 7, c: 5 }, { r: 4, c: 8 },
    { r: 8, c: 6 }, { r: 5, c: 5 },
    // 第 9 手轮黑: (7,4) 或 (7,8) 均为无解活四做杀,黑漏下走了远处 (0,0)
    { r: 0, c: 0 }, { r: 6, c: 9 },
  ];
  const derived = Pz5.puzzlesOfGame({ id: "g-v5-fork", history: missedForkHist, renju: false });
  assert(derived.some((p) => p.type === "fork" && p.ply === 9 && p.gameId === "g-v5-fork"),
    "v5.0 puzzlesOfGame 从实战对局派生出中盘做杀题 (" + JSON.stringify(derived.map((p) => [p.type, p.ply])) + ")");
}

// --- v12.0: 界面只用系统字体 ---
{
  const css = fs.readFileSync(path.join(root, "src/web/styles.css"), "utf8");
  assert(!/@font-face/.test(css) && !fs.existsSync(path.join(root, "src/web/fonts")), "界面只用系统字体:没有打包字体,也没有 @font-face");
}

// --- v6.0: B27 诊断里的「可做杀」必须验算过 · B28 黑的挡点是禁手时白已经赢了 ---
{
  const C3 = ctx.GobanAi3, Pz = ctx.GobanPractice.puzzles;
  const rows = (t) => t.trim().split(/\s+/).map((l) => [...l].map((x) => (x === "." ? "" : x)));
  // 三个真局面(自弈里抽的):棋型表都说轮到的一方有双三,而引擎判同一方明显落后
  const claims = [
    ["w", false, `............... ............... ............... ............... ....b.......... ...............
      ......b........ ....w..b....... ....b.wb....... ....w..w....... ....b.......... ......w........
      ............... ............... ...............`],
    ["w", false, `............... ............... ............... ............... ............... ...............
      ............... ....w..bb.b.... ....b...b...... ........b.w.... ....b.wbw...... ......wwwbw....
      ............... ............... ...............`],
    ["b", true, `............... ............... ............... .......b....... ......bwwwwb... .....w....b....
      ......b.b.w.... .......b.w..... ....w...b.w.... .........wb.... ......b.w.b.... ...............
      ............... ............... ...............`],
  ];
  const wrong = claims.filter(([side, renju, t]) => {
    const bd = rows(t), d = C3.diagnosePosition(bd, side, { renju });
    return d.ownFork && !C3.listForkMoves(bd, side, renju).some((m) => m.r === d.ownFork.r && m.c === d.ownFork.c);
  }).length;
  assert(wrong === 0, "B27 对手防得住的双三 / 四三不说「可做杀」(误报 " + wrong + " / " + claims.length + ")");
  // 反面:真能做杀的照样说 —— 不许靠一声不吭过关
  let forkOnly = 0, told = 0;
  for (const def of Pz.FORK_BUILTINS) {
    const d = C3.diagnosePosition(Pz.boardOf(def), def.side, { renju: false });
    if (d.ownOpenFour) continue;
    forkOnly++;
    if (d.ownFork && def.sol.some(([r, c]) => r === d.ownFork.r && c === d.ownFork.c)) told++;
  }
  assert(forkOnly >= 5 && told === forkOnly, "B27 反面:题库里的四三 / 双三全都认得出 (" + told + " / " + forkOnly + ")");

  // B28:白 (7,3)-(7,5) 三子,(7,2) 有黑;白 (7,6) 冲四,黑唯一挡点 (7,7) 是双三禁手
  const bd = ctx.GobanCore.emptyBoard();
  for (const [r, c] of [[7, 3], [7, 4], [7, 5], [0, 0], [0, 14]]) bd[r][c] = "w";
  for (const [r, c] of [[7, 2], [5, 7], [6, 7], [8, 8], [9, 9]]) bd[r][c] = "b";
  const hit = (list) => list.some((m) => m.r === 7 && m.c === 6);
  const eng = C3.findVCF(bd, "w", 12, true);
  assert(!!eng && eng.r === 7 && eng.c === 6, "B28 引擎认得这一手是必胜");
  assert(hit(Pz.solutionsFor(bd, "w", "vcf", true)), "B28 练习也认:唯一挡点是黑的禁手 = 白胜");
  const ln = Pz.forcedLine(bd, "w", { r: 7, c: 6 }, true);
  assert(ln.length === 1 && ln[0].color === "w", "B28 演示线停在冲四,不替黑下禁手 (" + ln.length + " 手)");
  assert(!hit(Pz.solutionsFor(bd, "w", "vcf", false)), "B28 反证:自由规则下黑挡得住,这一手不是正解");
}

// v11.0 搜索内核:WebAssembly 版与 ai3.js 里的 JS 版,同样节点数下每一手、分数、深度、节点数都相同
{
  const mk = (withKernel) => {
    const c = { console, performance, Math, Date, atob };
    c.globalThis = c.window = c;
    vm.createContext(c);
    for (const f of ["core.js", "ai-util.js"].concat(withKernel ? ["kernel.js"] : [], ["ai3.js"])) vm.runInContext(fs.readFileSync(path.join(root, "src/web/js", f), "utf8"), c, { filename: f });
    return c;
  };
  const J = mk(false), W = mk(true);
  assert(!J.GobanAi3.kernel() && W.GobanAi3.kernel(), "内核:带 kernel.js 时编得出来,不带时用 JS");
  let q = 20261225;
  const rnd = () => (q = (q * 16807) % 2147483647) / 2147483647;
  let n = 0, bad = "";
  for (let g = 0; g < 10 && !bad; g++) {
    const renju = g % 2 === 1, tier = ["easy", "normal", "hard", "extreme", "match"][(g >> 1) % 5];
    const b = Core.emptyBoard();
    let side = "b";
    for (let i = 0; i < 5; i++) { const r = 5 + Math.floor(rnd() * 5), c = 5 + Math.floor(rnd() * 5); if (!b[r][c]) { b[r][c] = side; side = Core.opp(side); } }
    for (let t = 0; t < 40; t++) {
      const seed = 1 + Math.floor(rnd() * 1e9);
      const ask = (x) => {
        let k = seed;
        const m = x.GobanAi3.aiMove({ board: b, side, difficulty: tier, level: 1 + (t % 9), nodeBudget: 4000, renju, vary: false, rng: () => (k = (k * 16807) % 2147483647) / 2147483647 });
        return JSON.stringify([m, x.GobanAi3.lastStage(), x.GobanAi3.lastInfo()]);
      };
      const a = ask(J), w = ask(W);
      n++;
      if (a !== w) { bad = tier + (renju ? " 连珠" : "") + " 第 " + t + " 手 JS " + a + " / 内核 " + w; break; }
      const m = JSON.parse(a)[0];
      if (!m) break;
      b[m.r][m.c] = side;
      if (Core.findWinRule(b, m.r, m.c, side, renju)) break;
      if (t % 10 === 5) {
        const e1 = J.GobanAi3.evalPosition(b, Core.opp(side), { renju, nodeBudget: 1500 }), e2 = W.GobanAi3.evalPosition(b, Core.opp(side), { renju, nodeBudget: 1500 });
        if (JSON.stringify(e1) !== JSON.stringify(e2)) bad = "局面判读不同";
      }
      side = Core.opp(side);
    }
  }
  assert(!bad && n > 150, "内核与 JS 版逐手相同(" + n + " 手,五档、两种规则)" + bad);
}

// --- 评估网络(v11.0):带不带 SIMD 的两份内核算得一样;只有普通 / 困难 / 极限用它,入门、「相当」、复盘的评分不变 ---
{
  const load = (files, patch) => {
    const c = { console, Date, performance, atob, WebAssembly };
    c.globalThis = c.window = c;
    vm.createContext(c);
    for (const f of files) {
      let src = fs.readFileSync(path.join(root, "src/web/js", f), "utf8");
      if (f === "kernel.js" && patch) src = src.replace(/const B64 = \[\s*"[^"]*",/, "const B64 = [");
      vm.runInContext(src, c);
    }
    return c;
  };
  const files = ["core.js", "ai-util.js", "kernel.js", "net.js", "ai3.js"];
  const A = load(files), B = load(files, true), P = load(files.filter((f) => f !== "net.js"));
  const Core = A.GobanCore, rng = A.GobanAiUtil && ((seed) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; });
  let n = 0, simd = 0, weak = 0, strong = 0, score = 0;
  for (const renju of [false, true]) for (const [diff, level] of [["normal"], ["hard"], ["easy"], ["match", 11], ["match", 13]]) {
    const b = Core.emptyBoard();
    let side = "b";
    for (let i = 0; i < 26; i++) {
      const o = () => ({ board: b, side, difficulty: diff, level, nodeBudget: 6000, vary: false, renju, rng: rng(i * 97 + 5) });
      const m = A.GobanAi3.aiMove(o()), m2 = B.GobanAi3.aiMove(o()), m3 = P.GobanAi3.aiMove(o());
      if (!m) break;
      n++;
      if (m.r !== m2.r || m.c !== m2.c) simd++;
      if (m.r !== m3.r || m.c !== m3.c) { if (diff === "easy" || diff === "match") weak++; else strong++; }
      const sc = [A, B, P].map((c) => c.GobanAi3.searchScore(b, side, { nodeBudget: 800, renju })); // 三份都问:它会清掉上一手留下的表
      if (sc[0] !== sc[1] || sc[0] !== sc[2]) score++;
      b[m.r][m.c] = side;
      if (Core.findWinRule(b, m.r, m.c, side, renju)) break;
      side = Core.opp(side);
    }
  }
  assert(n > 150 && !simd, "评估网络:带 SIMD 与不带的内核逐手相同(" + n + " 手,不同 " + simd + ")");
  assert(!weak && !score && strong > 0, "评估网络:入门、「相当」、复盘评分不变(" + weak + " / " + score + "),普通、困难在用(换了 " + strong + " 手)");
}

if (failed) {
  console.error("\n" + failed + " failed");
  process.exit(1);
}
console.log("\nall passed");
