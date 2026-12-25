/**
 * AI strength regression (self-play). Guards the v1.17 failure mode (mutual
 * pre-blocking full-board draws) and the C2 class gap over C1.
 * Run: node scripts/test-strength.mjs   (~20-60s; wired into package.sh)
 *
 * hard-vs-normal games use deterministic node budgets (opts.nodeBudget) so
 * outcomes are bit-reproducible regardless of CPU load. easy games are
 * inherently random and keep retry semantics.
 */
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const ctx = { console, Date, performance, atob };
ctx.globalThis = ctx;
ctx.window = ctx;
vm.createContext(ctx);
// C1(ai.js)与 C2(ai2.js)不随应用发布,放在 scripts/reference 里当参照对手
for (const f of ["core.js", "ai-util.js", "ai.js", "ai2.js", "kernel.js", "net.js", "ai3.js"]) {
  const dir = f === "ai.js" || f === "ai2.js" ? "scripts/reference" : "src/web/js";
  vm.runInContext(
    fs.readFileSync(path.join(root, dir, f), "utf8"),
    ctx,
    { filename: f }
  );
}
const Core = ctx.GobanCore;
const Ai = ctx.GobanAi;
const Ai2 = ctx.GobanAi2;
const Ai3 = ctx.GobanAi3;
/** 发布档的路由(v1.65 起 普 / 难 / 极 = C3):难度承诺量的必须是玩家真正对上的那台引擎 */
const Tier = ctx.GobanTier;

/** sideCfg: { eng, difficulty, timeMs?, nodeBudget? } */
function play(cfgB, cfgW, maxMoves) {
  const b = Core.emptyBoard();
  let turn = "b";
  let moves = 0;
  while (moves < maxMoves) {
    const cfg = turn === "b" ? cfgB : cfgW;
    const m = cfg.eng.aiMove({
      board: b,
      side: turn,
      difficulty: cfg.difficulty,
      timeMs: cfg.timeMs,
      nodeBudget: cfg.nodeBudget,
      // v1.31 varies among symmetry-equivalent replies; equally strong by
      // construction, but a strength assertion has to compare the same game
      // twice, so this suite plays the engine with variety switched off.
      vary: false,
    });
    if (!m || b[m.r][m.c]) return { winner: "ERR", moves };
    b[m.r][m.c] = turn;
    moves++;
    if (Core.findWin(b, m.r, m.c, turn)) return { winner: turn, moves };
    if (Core.boardFull(b)) return { winner: "draw", moves };
    turn = Core.opp(turn);
  }
  return { winner: "none", moves };
}

let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed++;
    console.error("FAIL:", msg);
  } else {
    console.log("ok:", msg);
  }
}

const HARD_NODES = Number(process.env.HARD_NODES) || 60000;
const C1HARD = { eng: Ai, difficulty: "hard", nodeBudget: 80000 };
const C1NORM = { eng: Ai, difficulty: "normal", nodeBudget: 8000 };
const C2HARD = { eng: Ai2, difficulty: "hard", nodeBudget: 80000 };

// Deterministic C1 gate: normal-difficulty engine must stay honest.
{
  const g = play(C1HARD, C1NORM, 100);
  assert(g.winner === "b", "DET C1hard(B,80k) beats C1normal(W,8k) — got " + g.winner + "/" + g.moves);
}

// Deterministic C2 gates — the class gap over C1.
{
  const g = play(C2HARD, C1NORM, 100);
  assert(g.winner === "b", "DET C2hard(B,80k) beats normal(W,8k) — got " + g.winner + "/" + g.moves);
}
{
  // The line C1 could never hold: C2 as white must not lose to normal-black.
  const g = play(C1NORM, C2HARD, 120);
  assert(
    g.winner !== "b" && g.winner !== "ERR",
    "DET C2hard(W,80k) holds normal(B,8k) — got " + g.winner + "/" + g.moves
  );
}

// Monotonicity guard: MORE search must not make C2 weaker. A forcing-extension
// bug once made deep search lose to shallow (1-5) — extreme played worse than
// hard. Deep (120k) must win the match vs shallow (40k) across both colors.
{
  const OPEN = [[[7, 7], [6, 8]], [[7, 7], [7, 8], [8, 7]], [[7, 7], [8, 8], [6, 6]]];
  const deep = { eng: Ai2, difficulty: "hard", nodeBudget: 120000 };
  const shallow = { eng: Ai2, difficulty: "hard", nodeBudget: 40000 };
  function playOpening(cfgB, cfgW, opening) {
    const b = Core.emptyBoard();
    let turn = "b";
    for (const [r, c] of opening) { b[r][c] = turn; turn = Core.opp(turn); }
    let moves = opening.length;
    while (moves < 160) {
      const cfg = turn === "b" ? cfgB : cfgW;
      const m = cfg.eng.aiMove({ board: b, side: turn, difficulty: cfg.difficulty, nodeBudget: cfg.nodeBudget, vary: false });
      if (!m || b[m.r][m.c]) return "ERR";
      b[m.r][m.c] = turn;
      moves++;
      if (Core.findWin(b, m.r, m.c, turn)) return turn;
      if (Core.boardFull(b)) return "draw";
      turn = Core.opp(turn);
    }
    return "none";
  }
  let deepW = 0, shallowW = 0;
  for (const op of OPEN) {
    const g1 = playOpening(deep, shallow, op);
    if (g1 === "b") deepW++; else if (g1 === "w") shallowW++;
    const g2 = playOpening(shallow, deep, op);
    if (g2 === "w") deepW++; else if (g2 === "b") shallowW++;
  }
  assert(deepW >= shallowW, "MONOTONIC: deep(120k) not weaker than shallow(40k) — deep " + deepW + " shallow " + shallowW);
}

// easy is randomized: require a win within 2 attempts per side (v1.66: both
// tiers are C3, as routed by GobanTier).
{
  const series = (label, cfgB, cfgW, want) => {
    const games = [];
    for (let i = 0; i < 2; i++) {
      const g = play(cfgB, cfgW, 100);
      games.push(g.winner + "/" + g.moves);
      if (g.winner === want) return assert(true, label + " — got " + games.join(" "));
    }
    assert(false, label + " — got " + games.join(" "));
  };
  const EASY = { eng: Tier.engineFor("easy"), difficulty: "easy", timeMs: 240 };
  const HARD = { eng: Tier.engineFor("hard"), difficulty: "hard", timeMs: 600 };
  series("hard(B) beats easy(W) within 2 games", HARD, EASY, "b");
}

// v10.0:困难对入门。原来是空盘、vary:false 打两局,困难执白 —— 两局几乎逐手相同,量到的是一条线,不是强弱。
// 现在 20 个随机的均势开局(5 子,双方都没有现成的杀),各执黑执白一次;种子和节点数写死,结果可复现。
{
  const LINES = [[0, 1], [1, 0], [1, 1], [1, -1]];
  const quiet = (b) => { // 没有哪条线上三子以上同色连在一起
    for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) if (b[r][c]) for (const [dr, dc] of LINES) {
      let n = 1; for (let k = 1; k < 5; k++) { const x = (b[r + dr * k] || [])[c + dc * k]; if (x === b[r][c]) n++; else if (x) break; }
      if (n >= 3) return false;
    }
    return true;
  };
  const opening = (g) => {
    let k = g * 7919 + 3; const rnd = () => (k = (k * 16807) % 2147483647) / 2147483647;
    for (;;) {
      const b = Core.emptyBoard(); b[7][7] = "b";
      for (let i = 1; i < 5; i++) { let r, c; do { r = 4 + Math.floor(rnd() * 7); c = 4 + Math.floor(rnd() * 7); } while (b[r][c]); b[r][c] = i % 2 ? "w" : "b"; }
      if (quiet(b)) return b;
    }
  };
  let won = 0; const lost = [];
  for (let g = 1; g <= 20; g++) for (const hard of ["b", "w"]) {
    let k = g * 48271 + 7; const rng = () => (k = (k * 16807) % 2147483647) / 2147483647;
    const b = opening(g); let turn = "w", winner = null;
    for (let n = 0; n < 160 && !winner; n++) {
      const h = turn === hard;
      const m = Ai3.aiMove({ board: b, side: turn, difficulty: h ? "hard" : "easy", nodeBudget: h ? HARD_NODES : 25000, vary: false, rng });
      if (!m || b[m.r][m.c]) { winner = "ERR"; break; }
      b[m.r][m.c] = turn;
      if (Core.findWin(b, m.r, m.c, turn)) winner = turn;
      turn = Core.opp(turn);
    }
    if (winner === hard) won++; else lost.push(g + hard + ":" + winner);
  }
  assert(won >= 34, "hard beats easy in ≥ 34 of 40 games from varied openings — got " + won + (lost.length ? " (" + lost.join(" ") + ")" : ""));
}


// ---- v1.63:难度承诺(对手画像)必须可证伪 ----------------------------------
// 侧栏难度的提示文案从「C2 引擎:深搜索 + 战术级联」改成了面向玩家的承诺:
//   入门:会挡住你的冲四,但常常漏掉活三
//   普通:必挡直接威胁,会算连续冲四
//   困难:会做杀、会防杀
// 承诺写在字典里,证据写在这里。题材是练习题库(scripts/gen-puzzles 验证过每一道)
// 与一组构造的活三局面;实测(v1.63):入门挡冲四 45/45、挡活三 19/40、VCF 12/35;
// 普通挡活三 40/40、VCF 35/35;困难 VCF 35/35。
{
  vm.runInContext(fs.readFileSync(path.join(root, "src/web/js/i18n.js"), "utf8"), ctx, { filename: "i18n.js" });
  vm.runInContext(fs.readFileSync(path.join(root, "src/web/js/practice.js"), "utf8"), ctx, { filename: "practice.js" });
  const P = ctx.GobanPractice;
  P.init({ getGames: () => [] });
  const bank = P.puzzles.buildCandidates();
  const hits = (eng, diff, ms, type) => {
    const list = bank.filter((p) => p.type === type);
    let n = 0;
    for (const p of list) {
      const m = eng.aiMove({ board: p.board.map((r) => r.slice()), side: p.side, difficulty: diff, timeMs: ms, vary: false });
      if (m && p.solutions.some((s) => s.r === m.r && s.c === m.c)) n++;
    }
    return { n, total: list.length };
  };
  const eDef = hits(Tier.engineFor("easy"), "easy", 240, "defend");
  assert(eDef.n === eDef.total, "入门:挡住每一个冲四/成五威胁 (" + eDef.n + "/" + eDef.total + ")");
  const eVcf = hits(Tier.engineFor("easy"), "easy", 240, "vcf");
  assert(eVcf.n < eVcf.total * 0.7, "入门:并不总能算出连续冲四 —— 否则它不是入门 (" + eVcf.n + "/" + eVcf.total + ")");
  const nVcf = hits(Tier.engineFor("normal"), "normal", 240, "vcf");
  assert(nVcf.n >= nVcf.total * 0.9, "普通:会算连续冲四 (" + nVcf.n + "/" + nVcf.total + ")");
  const hVcf = hits(Tier.engineFor("hard"), "hard", 800, "vcf");
  assert(hVcf.n >= hVcf.total * 0.9, "困难:会做杀 (" + hVcf.n + "/" + hVcf.total + ")");

  // 活三局面:白三连、两端开;黑到手,远处三子。挡点是两端之一。
  const openThree = (k) => {
    const b = Core.emptyBoard();
    const r = 3 + (k % 8), c0 = 3 + ((k * 3) % 7);
    for (let i = 0; i < 3; i++) b[r][c0 + i] = "w";
    b[(r + 5) % 15][(c0 + 7) % 15] = "b";
    b[(r + 6) % 15][(c0 + 8) % 15] = "b";
    b[(r + 4) % 15][(c0 + 9) % 15] = "b";
    return { b, r, c0 };
  };
  const blocksThree = (eng, diff, ms) => {
    let n = 0;
    for (let k = 0; k < 40; k++) {
      const { b, r, c0 } = openThree(k);
      const m = eng.aiMove({ board: b, side: "b", difficulty: diff, timeMs: ms, vary: false });
      if (m && m.r === r && (m.c === c0 - 1 || m.c === c0 + 3)) n++;
    }
    return n;
  };
  const eThree = blocksThree(Tier.engineFor("easy"), "easy", 240);
  // 入门是随机化的:40 局面 p≈0.5,±3σ 约 [8, 32]
  assert(eThree >= 6 && eThree <= 34, "入门:常常漏掉活三,但不是从不挡 (" + eThree + "/40)");
  const nThree = blocksThree(Tier.engineFor("normal"), "normal", 240);
  assert(nThree >= 38, "普通:必挡直接威胁,活三也挡 (" + nThree + "/40)");
}

// ---- v3.2:C1 的连续冲四搜索也吃节点预算 ----------------------------------------
// 此前它不计数,只按节点数限(不限时)的调用没有预算。下面这个局面是 v3.2 的 C3 与 C2 确定性对局的
// 第 19 手:C2(白)防黑的连续冲四时对每个防点各搜一遍 16 层,一手卡了一个多小时
{
  const rows = ["...............", "...............", "...............", "...............", "........w......",
    "........b......", "....w.bwwwwb...", ".....bbbw......", "......bbw......", "......wbb......",
    "...............", "...............", "...............", "...............", "..............."];
  const b = rows.map((r) => r.split("").map((x) => (x === "." ? null : x)));
  const t0 = Date.now();
  const m = Ai2.aiMove({ board: b, side: "w", difficulty: "hard", nodeBudget: 80000, vary: false });
  const dt = Date.now() - t0;
  assert(m && dt < 10000, "C2 按节点数限的一手在 10 秒内走完 (" + dt + "ms)");
}

// ---- v1.65:C3 的级差与单调性(确定性:nodeBudget + vary:false)-----------------
// C3 必须在两种颜色下都压过 C2(上一代难 / 极档的引擎);更多节点不许更弱。
{
  const C3H = { eng: Ai3, difficulty: "hard", nodeBudget: 60000 };
  const g1 = play(C3H, C2HARD, 120);
  assert(g1.winner === "b", "DET C3hard(B,60k) beats C2hard(W,80k) — got " + g1.winner + "/" + g1.moves);
  const g2 = play(C2HARD, C3H, 120);
  assert(g2.winner !== "b" && g2.winner !== "ERR", "DET C3hard(W,60k) holds C2hard(B,80k) — got " + g2.winner + "/" + g2.moves);
  const OPEN = [[[7, 7], [6, 8]], [[7, 7], [7, 8], [8, 7]], [[7, 7], [8, 8], [6, 6]]];
  const deep = { eng: Ai3, difficulty: "hard", nodeBudget: 90000 };
  const shallow = { eng: Ai3, difficulty: "hard", nodeBudget: 20000 };
  let dW = 0, sW = 0;
  for (const op of OPEN) {
    const run = (B, W) => {
      const b = Core.emptyBoard(); let turn = "b";
      for (const [r, c] of op) { b[r][c] = turn; turn = Core.opp(turn); }
      for (let k = op.length; k < 200; k++) {
        const cfg = turn === "b" ? B : W;
        const m = cfg.eng.aiMove({ board: b, side: turn, difficulty: cfg.difficulty, nodeBudget: cfg.nodeBudget, vary: false });
        if (!m || b[m.r][m.c]) return "ERR";
        b[m.r][m.c] = turn;
        if (Core.findWin(b, m.r, m.c, turn)) return turn;
        turn = Core.opp(turn);
      }
      return "none";
    };
    const a = run(deep, shallow); if (a === "b") dW++; else if (a === "w") sW++;
    const c = run(shallow, deep); if (c === "w") dW++; else if (c === "b") sW++;
  }
  assert(dW >= sW, "MONOTONIC C3: deep(90k) not weaker than shallow(20k) — deep " + dW + " shallow " + sW);
}

if (failed) {
  console.error("\n" + failed + " strength check(s) failed");
  process.exit(1);
}
console.log("\nstrength ok");
