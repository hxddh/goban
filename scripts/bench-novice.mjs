/**
 * 新手尺子:四个模拟棋手对各档 / 对「相当」的胜率,以及赢是送的还是自己做出来的(v7.0,v9.0)。
 *
 *   node scripts/bench-novice.mjs                 # 全部:四个棋手 × 执黑执白对「相当」
 *   node scripts/bench-novice.mjs --gate          # 同上,不合格则退出码 1(发布前必跑,CI 在 main 上跑)
 *   node scripts/bench-novice.mjs --tier=normal   # 四个棋手对固定一档
 *   node scripts/bench-novice.mjs --levels=1,5,9  # 四个棋手对「相当」的固定级别(标定用)
 *   可加 --games=200 --rule=renju|swap2 --habit=undo|quit --seed=N --ms(用真实时限,默认按节点数,结果可复现)
 *
 * 棋手与引擎无关:只数连子和两头空不空,按各自的概率漏看对手的四和三。它们不会学、不会做陷阱,
 * 所以这些百分比只用来比较各档,不是真人胜率。发布说明里写难度,必须附这把尺子的数
 * (v4.0 没附,写了一句不属实的「不再是断崖」)。
 */
import fs from "fs";
import os from "os";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";
import { Worker, isMainThread, parentPort, workerData } from "worker_threads";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/web/js");
export const PLAYERS = {
  新手: { see4: 0.85, see3: 0.4, noise: 0.6 },
  会玩: { see4: 0.98, see3: 0.85, noise: 0.25 },
  熟手: { see4: 1, see3: 1, noise: 0.05 },
  会做杀: { see4: 1, see3: 1, noise: 0.05, fork: 0.8 }, // 熟手 + 八成的时候看得见双三、四三和三步内的连冲(v9.0)
};
/** 习惯(v9.0):输了七成会悔棋 / 看着挡不住七成会开新局 */
const HABITS = { undo: { undo: 0.7 }, quit: { quit: 0.7 } };
const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

/** 页面代码里的 Math.random 也走种子:三手交换的开局用它,不换掉的话同一条命令每次量到的局都不同(44%–51%) */
export function load(seed) {
  const M = Object.defineProperties({}, Object.getOwnPropertyDescriptors(Math));
  M.random = rngOf(seed ^ 0x5f3759df);
  const ctx = { console, performance, Math: M, Date, atob };
  ctx.globalThis = ctx.window = ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of ["core.js", "ai-util.js", "kernel.js", "net.js", "ai3.js", "session.js", "swap2.js"]) vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx);
  return ctx;
}
export function rngOf(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function line(b, r, c, s, dr, dc) {
  let n = 1, open = 0;
  for (const k of [1, -1]) {
    let y = r + dr * k, x = c + dc * k;
    while (b[y] && b[y][x] === s) { n++; y += dr * k; x += dc * k; }
    if (b[y] && b[y][x] === "") open++;
  }
  return [n, open];
}
const worth = (n, o) => n >= 5 ? 1e6 : n === 4 ? (o === 2 ? 5e4 : o ? 1500 : 0) : n === 3 ? (o === 2 ? 1200 : o ? 120 : 0) : n === 2 ? (o === 2 ? 100 : o ? 15 : 0) : o * 4;

function player(C, b, s, P, rnd, renju) {
  const o = C.opp(s), blind4 = rnd() > P.see4, blind3 = rnd() > P.see3;
  let best = null, bs = -Infinity;
  for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) {
    if (b[r][c]) continue;
    let near = false;
    for (let i = -2; i <= 2 && !near; i++) for (let j = -2; j <= 2; j++) if (b[r + i] && b[r + i][c + j]) { near = true; break; }
    if (!near || (renju && s === "b" && C.renjuForbidden(b, r, c))) continue;
    let v = 0, m = 0;
    for (const [dr, dc] of DIRS) {
      const d = worth(...line(b, r, c, o, dr, dc));
      m = Math.max(m, d); v += worth(...line(b, r, c, s, dr, dc)) + d * 0.8;
    }
    if (m >= 1e6 ? blind4 : m >= 5e4 && blind3) v -= m * 0.8;
    v = v * (1 + (rnd() - 0.5) * P.noise) + rnd();
    if (v > bs) { bs = v; best = { r, c }; }
  }
  return best || (b[7][7] ? null : { r: 7, c: 7 });
}

/** 会做杀的棋手先找杀;对手已有威胁时老实应 */
function human(G, b, s, P, rnd, renju) {
  const C = G.GobanCore, A = G.GobanAi3, o = C.opp(s);
  if (P.fork && rnd() < P.fork && !A.fivePoints(b, o, renju)) {
    const v = A.findVCF(b, s, 3, renju);
    if (v) return v;
    if (!A.threatHide(b, o, renju)) { const f = A.listForkMoves(b, s, renju)[0]; if (f) return f; }
  }
  return player(C, b, s, P, rnd, renju);
}

/** 三手交换的开局:轮流由人、由电脑布子;返回人执哪色。人挑边时七成挑黑 */
function swap2(G, b, h, rnd, lead) {
  const put = (m) => { b[m.r][m.c] = h.length % 2 ? "w" : "b"; h.push({ r: m.r, c: m.c }); }, pick = () => (rnd() < 0.7 ? "b" : "w");
  if (lead === "ai") { G.GobanSwap2.openingCells([]).forEach(put); return pick(); }
  put({ r: 7, c: 7 });
  while (h.length < 3) { const m = { r: 7 + Math.round((rnd() - 0.5) * 6), c: 7 + Math.round((rnd() - 0.5) * 6) }; if (!b[m.r][m.c]) put(m); }
  const d = G.GobanSwap2.aiSwap2Decision(b, false);
  if (d !== "add2") return d === "black" ? "w" : "b";
  G.GobanAi3.swap2Add2(b, { renju: false }).forEach(put);
  return pick();
}

/**
 * 人赢的这一局,是电脑送的还是自己做出来的(v9.0):从终局往回找「从此一路必胜」的那一手,
 * 看电脑在它前面那一手是不是面对活三却没管。
 */
function gifted(G, h, me, renju) {
  const C = G.GobanCore, A = G.GobanAi3, at = (n) => C.boardAfter(h, n);
  let n = h.length;
  for (let k = n - 2; k > 0; k -= 2) { if (A.searchScore(at(k), me, { renju, toMove: C.opp(me), nodeBudget: 1000 }) < 9e5) break; n = k; }
  return n >= 3 && A.threatHide(at(n - 2), me, renju) > 0 && A.threatHide(at(n - 1), me, renju) > 0;
}

/**
 * 人赢的这一局,电脑的败着是不是本来守得住(v14.0):对手的威胁(再走一手就成活四)已经摆在盘上,
 * 有一手能守,它却走了别的。gifted 只数「根本没管那条活三」;挡错了边、挡完还是输的也算在这里。
 */
export function wasted(G, h, me, renju) {
  const C = G.GobanCore, A = G.GobanAi3, ai = C.opp(me);
  const wins = (b, budget) => { const d = A.diagnosePosition(b, me, { renju, vctBudget: budget }); return !!(d.ownFive || d.ownOpenFour || d.ownVcf || d.ownFork || d.ownVct); };
  let lock = -1;
  for (let i = h.length - 1; i >= 0; i--) if ((i % 2 ? "w" : "b") === me) { if (!wins(C.boardAfter(h, i), 20000)) break; lock = i; }
  if (lock < 1) return false;
  const b = C.boardAfter(h, lock - 1);
  if (!A.threatHide(b, me, renju)) return false;
  for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) {
    if (b[r][c] || (renju && ai === "b" && C.renjuForbidden(b, r, c))) continue;
    let near = false;
    for (let i = -2; i <= 2 && !near; i++) for (let j = -2; j <= 2; j++) if (b[r + i] && b[r + i][c + j]) { near = true; break; }
    if (!near) continue;
    b[r][c] = ai; const ok = !wins(b, 20000); b[r][c] = "";
    if (ok) return true;
  }
  return false;
}

/**
 * 它下得像不像人(v10.0):没有威胁、可以随便选点时,这一手挨不挨着子、在好点里排第几。
 * v9 用随机数让棋,安静的局面里两成的子周围一颗子都没有,三成排在二十名以外。
 */
function judge(b, m, s, me, Q) {
  const at = (r, c) => DIRS.reduce((t, [dr, dc]) => t + worth(...line(b, r, c, s, dr, dc)) + 0.9 * worth(...line(b, r, c, me, dr, dc)), 0);
  const v = at(m.r, m.c);
  let better = 0, near = false;
  for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) {
    if (b[r][c]) { if (Math.abs(r - m.r) <= 1 && Math.abs(c - m.c) <= 1) near = true; } else if (at(r, c) > v) better++;
  }
  Q.quiet++; if (!near) Q.loose++; if (better >= 20) Q.far++;
}

/** 一局;x: 'w' 人胜 / 'l' 负 / 'd' 和 / 'q' 弃局;first:第一次的结果(悔棋之前;弃局算负) */
export function game(G, P, me, ai, rnd, o, habit = {}, b = G.GobanCore.emptyBoard(), h = []) {
  const C = G.GobanCore, A = G.GobanAi3;
  let undone = 0, first = null;
  const fours = [];
  const end = (x) => (o.quality && ((o.quality.four += fours.length), (o.quality.idle += fours.filter((n) => x !== "l" || h.length - n > 8).length)), { x, first: first || (x === "q" ? "l" : x), undone, h });
  while (h.length < 160) {
    const s = h.length % 2 ? "w" : "b";
    let m, quiet = false;
    if (s === me) {
      if (habit.quit && !undone && A.fivePoints(b, C.opp(me), o.renju) >= 2 && !A.fivePoints(b, me, o.renju) && rnd() < habit.quit) return end("q");
      m = human(G, b, s, P, rnd, o.renju);
    } else {
      const before = A.threatHide(b, me, o.renju), Q = o.quality;
      quiet = !!Q && h.length >= 3 && !before && !A.threatHide(b, s, o.renju) && !A.fivePoints(b, me, o.renju) && !A.fivePoints(b, s, o.renju);
      m = A.aiMove(Object.assign({ board: b, side: s, renju: o.renju, rng: rnd, avoid: o.seen ? G.GobanSession.seenMoves(o.seen, h, o.renju) : undefined }, ai,
        o.ms ? {} : { nodeBudget: { easy: 6000, normal: 9000 }[ai.difficulty] || 9000 }));
      // 「一眼可见」= 横竖、三颗连着、周围空旷。最弱两级本来就什么都漏,不计
      if (/miss3$/.test(A.lastStage()) && before && !(ai.level <= 2)) { o.missLog.all++; if (before < 0.2) o.missLog.plain++; }
    }
    if (!m) return end("d");
    if (quiet) judge(b, m, s, me, o.quality);
    b[m.r][m.c] = s; h.push({ r: m.r, c: m.c });
    if (s !== me && o.quality && A.fivePoints(b, s, o.renju) === 1) fours.push(h.length);
    if (!C.findWinRule(b, m.r, m.c, s, o.renju)) continue;
    const x = s === me ? "w" : "l";
    if (!first) first = x;
    if (x === "l" && habit.undo && undone < 3 && rnd() < habit.undo) { // 退两三个回合再下
      undone++;
      for (let k = 2 * (2 + ((rnd() * 2) | 0)); h.length && (k > 0 || (h.length % 2 ? "w" : "b") !== me); k--) { const u = h.pop(); b[u.r][u.c] = ""; }
      continue;
    }
    return end(x);
  }
  return end("d");
}

function run(job) {
  const G = load(job.seed), P = PLAYERS[job.player], rnd = rngOf(job.seed), o = { renju: job.rule === "renju", ms: job.ms, missLog: { all: 0, plain: 0 }, quality: { quiet: 0, loose: 0, far: 0, four: 0, idle: 0 } };
  const out = { ...job, q: o.quality, w: 0, l: 0, d: 0, gift: 0, made: 0, waste: 0, firm: 0, firmWaste: 0, plies: [], miss: o.missLog };
  const count = (g, me, level) => {
    if (g.first === "w") out.w++; else if (g.first === "l") out.l++; else out.d++;
    out.plies.push(g.h.length);
    if (g.x === "w" && !g.undone) { if (gifted(G, g.h, me, o.renju)) out.gift++; else out.made++;
      const bad = wasted(G, g.h, me, o.renju);
      if (bad) out.waste++;
      if (level > 2) { out.firm++; if (bad) out.firmWaste++; } } // 最弱两级本来就漏,另算
  };
  if (!job.follow) {
    for (let i = 0; i < job.games; i++) count(game(G, P, job.color, job.ai, rnd, o), job.color, job.ai.level || 9);
    return out;
  }
  // 跟随:与应用里同一套函数算下一级。三手交换的执色是挑出来的,黑白各跟各的
  const S = G.GobanSession, C = G.GobanCore, st = {}, shapes = new Set();
  let sum = 0, run0 = 0, maxLoss = 0;
  for (let i = 0; i < job.games + 15; i++) {
    const b = C.emptyBoard(), h = [], me = job.rule === "swap2" ? swap2(G, b, h, rnd, i % 2 ? "ai" : "human") : job.color;
    const e = S.matchEntry(st, me, job.rule), g = game(G, P, me, { difficulty: "match", level: e.l }, rnd, o, HABITS[job.habit], b, h);
    o.seen = S.seenAdd(o.seen || {}, g.h, C.opp(me), o.renju); shapes.add(g.h.map((m) => m.r * 15 + m.c).join());
    (st[job.rule] = st[job.rule] || {})[me] = S.matchNext(e, S.matchScore(g.first === "w" ? 1 : g.first === "l" ? -1 : 0, false), G.GobanAi3.MATCH_MAX);
    run0 = g.first === "l" ? run0 + 1 : 0; maxLoss = Math.max(maxLoss, run0);
    if (i < 15) continue;
    sum += e.l; count(g, me, e.l);
  }
  return Object.assign(out, { level: sum / job.games, maxLoss, shapes: shapes.size, all: job.games + 15 });
}

// bench-turning 的线程也会引入这个文件,只有自己开的线程才接活
if (!isMainThread && workerData === 1) parentPort.on("message", (job) => parentPort.postMessage(run(job)));
else if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

function pool(jobs) {
  return new Promise((resolve, reject) => {
    const out = []; let next = 0, left = jobs.length;
    for (let i = 0; i < Math.min(os.cpus().length, jobs.length); i++) {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: 1 });
      const feed = () => { if (next < jobs.length) w.postMessage(jobs[next++]); else w.terminate(); };
      w.on("message", (r) => { out.push(r); left--; feed(); if (!left) resolve(out); });
      w.on("error", reject); feed();
    }
  });
}

async function main() {
  const arg = (k, d) => { const a = process.argv.find((x) => x === "--" + k || x.startsWith("--" + k + "=")); return a ? (a.includes("=") ? a.split("=")[1] : true) : d; };
  const gate = !!arg("gate", false), tier = arg("tier", ""), levels = arg("levels", ""), rule = arg("rule", "free"), ms = !!arg("ms", false), habit = arg("habit", "");
  const games = Number(arg("games", 160)), CH = 4, t0 = Date.now(), jobs = [];
  let seed = Number(arg("seed", 7000));
  const ais = tier ? [{ difficulty: tier }] : levels ? String(levels).split(",").map((l) => ({ difficulty: "match", level: Number(l) })) : [null];
  const colors = rule === "swap2" ? ["swap2"] : ["b", "w"], name = { b: "执黑", w: "执白", swap2: "" };
  for (const player of Object.keys(PLAYERS)) for (const color of colors) for (const ai of ais) for (let k = 0; k < CH; k++)
    jobs.push({ player, color, ai, follow: !ai, games: Math.ceil(games / CH), seed: seed++, rule, ms, habit });
  const res = await pool(jobs), fails = [], rows = {}, follow = !ais[0];
  const sum = (a, f) => a.reduce((t, r) => t + f(r), 0), med = (a) => a.sort((x, y) => x - y)[a.length >> 1], pct = (a, b) => Math.round((100 * a) / Math.max(1, b));
  const all = { gift: 0, wins: 0, plies: [], miss: 0, plain: 0 };
  for (const player of Object.keys(PLAYERS)) for (const color of colors) for (const ai of ais) {
    const g = res.filter((r) => r.player === player && r.color === color && (!ai || r.ai.level === ai.level));
    const w = sum(g, (r) => r.w), n = sum(g, (r) => r.w + r.l + r.d), gift = sum(g, (r) => r.gift), wins = gift + sum(g, (r) => r.made), plies = g.flatMap((r) => r.plies);
    const row = (rows[player + color] = { p: pct(w, n), level: follow ? sum(g, (r) => r.level) / g.length : 0 });
    all.gift += gift; all.wins += wins; all.plies.push(...plies); all.miss += sum(g, (r) => r.miss.all); all.plain += sum(g, (r) => r.miss.plain);
    console.log((player + " " + name[color] + (ai && ai.level ? " L" + ai.level : "")).padEnd(11), String(row.p).padStart(3) + "%", `(${w}/${n}，未分 ${sum(g, (r) => r.d)}) · 送 ${gift}/${wins} · 守得住没守 ${sum(g, (r) => r.waste)} · 手数 ${med(plies)}`,
      follow ? `· 平均 ${row.level.toFixed(1)} 级 · 最长连败 ${Math.max(...g.map((r) => r.maxLoss))} · 不重样 ${sum(g, (r) => r.shapes)}/${sum(g, (r) => r.all)}` : "");
    if (follow && (row.p < 30 || row.p > 50)) fails.push(`${player}${name[color]} 胜率 ${row.p}%,不在 30–50%`);
  }
  const gift = pct(all.gift, all.wins), len = med(all.plies), seen = pct(all.plain, all.miss);
  console.log(`赢的局里电脑送的占 ${gift}% · 手数中位 ${len} · 漏看的活三里一眼可见的占 ${seen}% · ${rule}${habit ? " · " + habit : ""} · ${ms ? "真实时限" : "节点数"} · ${Math.round((Date.now() - t0) / 1000)}s`);
  const firm = pct(sum(res, (r) => r.firmWaste), sum(res, (r) => r.firm));
  console.log(`威胁摆在眼前、守得住却没守的:三级以上 ${firm}%(${sum(res, (r) => r.firmWaste)}/${sum(res, (r) => r.firm)}) · 全部 ${pct(sum(res, (r) => r.waste), all.wins)}%`);
  const q = {}; for (const k of ["quiet", "loose", "far", "four", "idle"]) q[k] = sum(res, (r) => r.q[k]);
  const loose = pct(q.loose, q.quiet), far = pct(q.far, q.quiet);
  console.log(`电脑的安静手 ${q.quiet}:周围没有子的 ${loose}% · 二十名以外 ${far}% · 每局冲四 ${(q.four / sum(res, (r) => r.plies.length)).toFixed(1)} 次,没换来赢棋的 ${pct(q.idle, q.four)}%`);
  if (follow) {
    if (loose > 10) fails.push(`周围没有子的落点占 ${loose}%,超过 10%`);
    if (far > 20) fails.push(`二十名以外的落点占 ${far}%,超过 20%`);
    for (const color of colors) {
      const lv = Object.keys(PLAYERS).map((x) => rows[x + color].level);
      // 相邻两级的水平接近时会并列,所以只要求不倒挂、首尾拉开
      if (lv.some((v, i) => i && v < lv[i - 1] - 0.5) || lv[3] - lv[0] < 0.5) fails.push(`${name[color]} 级别没有按强弱排开: ${lv.map((v) => v.toFixed(1)).join(" / ")}`);
    }
    if (seen > 15) fails.push(`一眼可见的漏看占 ${seen}%,超过 15%`);
    if (firm > 10) fails.push(`守得住却没守的占 ${firm}%,超过 10%`);
    if (gift > 50) fails.push(`赢的局里电脑送的占 ${gift}%,超过 50%`);
    if (len > 45) fails.push(`手数中位 ${len},超过 45`);
  }
  if (fails.length) { console.log("✗ " + fails.join("\n✗ ")); if (gate) process.exit(1); } else if (follow) console.log("✓ 都有输有赢,赢得靠自己");
}
