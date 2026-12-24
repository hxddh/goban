/**
 * 新手尺子:三个模拟棋手对各档 / 对「相当」的胜率(v7.0)。
 *
 *   node scripts/bench-novice.mjs                 # 全部:三个棋手 × 执黑执白对「相当」
 *   node scripts/bench-novice.mjs --gate          # 同上,不合格则退出码 1(发布前必跑,CI 在 main 上跑)
 *   node scripts/bench-novice.mjs --tier=normal   # 三个棋手对固定一档
 *   node scripts/bench-novice.mjs --levels=1,5,9  # 三个棋手对「相当」的固定级别(标定用)
 *   可加 --games=200 --rule=renju --ms(用真实时限,默认按节点数,结果可复现)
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
};
const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

function load() {
  const ctx = { console, performance, Math, Date };
  ctx.globalThis = ctx.window = ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of ["core.js", "ai-util.js", "ai3.js", "session.js"]) vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx);
  return ctx;
}
function rngOf(seed) {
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

/** 一局;返回 'w' 棋手胜 / 'l' 负 / 'd' 和 */
function game(G, P, human, ai, rnd, o) {
  const C = G.GobanCore, b = C.emptyBoard();
  let s = "b";
  for (let i = 0; i < 160; i++) {
    let m;
    if (o.hist && s !== human) o.avoid = G.GobanSession.seenMoves(o.seen, o.hist, o.renju);
    if (s === human) m = player(C, b, s, P, rnd, o.renju);
    else {
      if (ai.difficulty === "match" || ai.difficulty === "easy") o.before = G.GobanAi3.threatHide(b, human);
      m = G.GobanAi3.aiMove(Object.assign({ board: b, side: s, renju: o.renju, rng: rnd, avoid: o.avoid }, ai,
        o.ms ? {} : { nodeBudget: { easy: 6000, normal: 9000 }[ai.difficulty] || 9000 }));
      // 「一眼可见」= 横竖、三颗连着、周围空旷。最弱两级本来就什么都漏,不计
      if (G.GobanAi3.lastStage() === "easy-miss3" && o.before && !(ai.level <= 2)) { o.missLog.all++; if (o.before < 0.2) o.missLog.plain++; }
    }
    if (!m) return "d";
    b[m.r][m.c] = s;
    if (o.hist) o.hist.push(m);
    if (C.findWinRule(b, m.r, m.c, s, o.renju)) return s === human ? "w" : "l";
    s = C.opp(s);
  }
  return "d";
}

function run(job) {
  const G = load(), P = PLAYERS[job.player], rnd = rngOf(job.seed), o = { renju: job.rule === "renju", ms: job.ms, missLog: { all: 0, plain: 0 } };
  let w = 0, l = 0, d = 0;
  if (!job.follow) {
    for (let i = 0; i < job.games; i++) { const x = game(G, P, job.color, job.ai, rnd, o); x === "w" ? w++ : x === "l" ? l++ : d++; }
    return { ...job, w, l, d, miss: o.missLog };
  }
  // 跟随:与应用里同一个函数算下一级
  const S = G.GobanSession; let e = S.matchEntry(null, job.color), warm = 0, sum = 0, run0 = 0, maxLoss = 0; const shapes = new Set();
  for (let i = 0; i < job.games + 15; i++) {
    o.hist = [];                             // 与应用一样:记住以前下过的,不下重样的棋(v8.0)
    const lvl = e.l, x = game(G, P, job.color, { difficulty: "match", level: lvl }, rnd, o);
    o.seen = S.seenAdd(o.seen || {}, o.hist, G.GobanCore.opp(job.color), o.renju); shapes.add(o.hist.map((m) => m.r * 15 + m.c).join());
    e = S.matchNext(e, x === "w" ? 1 : x === "l" ? -1 : 0, G.GobanAi3.MATCH_MAX);
    run0 = x === "l" ? run0 + 1 : 0; maxLoss = Math.max(maxLoss, run0);
    if (i < 15) { warm++; continue; }
    sum += lvl; x === "w" ? w++ : x === "l" ? l++ : d++;
  }
  return { ...job, w, l, d, level: sum / job.games, maxLoss, shapes: shapes.size, all: job.games + 15, miss: o.missLog };
}

if (!isMainThread) parentPort.on("message", (job) => parentPort.postMessage(run(job)));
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
  const gate = !!arg("gate", false), tier = arg("tier", ""), levels = arg("levels", ""), rule = arg("rule", "free"), ms = !!arg("ms", false);
  const games = Number(arg("games", 160)), CH = 4, t0 = Date.now(), jobs = [];
  let seed = Number(arg("seed", 7000));
  const ais = tier ? [{ difficulty: tier }] : levels ? String(levels).split(",").map((l) => ({ difficulty: "match", level: Number(l) })) : [null];
  for (const player of Object.keys(PLAYERS)) for (const color of ["b", "w"]) for (const ai of ais) for (let k = 0; k < CH; k++)
    jobs.push({ player, color, ai, follow: !ai, games: Math.ceil(games / CH), seed: seed++, rule, ms });
  const res = await pool(jobs), fails = [], rows = {};
  for (const r of res) {
    const key = r.player + " " + (r.color === "b" ? "执黑" : "执白") + (r.ai && r.ai.level ? " L" + r.ai.level : "");
    const g = rows[key] || (rows[key] = { player: r.player, color: r.color, w: 0, l: 0, d: 0, lv: 0, k: 0, maxLoss: 0, all: 0, plain: 0, uniq: 0, of: 0 });
    g.w += r.w; g.l += r.l; g.d += r.d; g.lv += r.level || 0; g.k++; g.maxLoss = Math.max(g.maxLoss, r.maxLoss || 0); g.all += r.miss.all; g.plain += r.miss.plain; g.uniq += r.shapes || 0; g.of += r.all || 0;
  }
  for (const player of Object.keys(PLAYERS)) for (const [key, g] of Object.entries(rows).filter(([, g]) => g.player === player)) {
    const n = g.w + g.l + g.d, p = Math.round((100 * g.w) / n);
    g.p = p; g.level = g.lv / g.k;
    console.log(key.padEnd(10), String(p).padStart(3) + "%", `(${g.w}/${n})`, ais[0] ? (g.all ? `漏看里一眼可见 ${g.plain}/${g.all}` : "") : `平均 ${g.level.toFixed(1)} 级 · 最长连败 ${g.maxLoss} · 漏看里一眼可见 ${g.plain}/${g.all} · 不重样 ${g.uniq}/${g.of}`);
    if (!ais[0] && (p < 40 || p > 60)) fails.push(`${key} 胜率 ${p}%,不在 40–60%`);
  }
  if (!ais[0]) {
    for (const color of ["b", "w"]) {
      const [a, b, c] = Object.keys(PLAYERS).map((x) => Object.values(rows).find((g) => g.player === x && g.color === color).level);
      // 相邻两级的水平接近时会并列(禁手规则下会玩与熟手执白只差 0–0.5 级),所以只要求不倒挂、首尾拉开
      if (!(b >= a - 0.5 && c >= b - 0.5 && c - a >= 0.5)) fails.push(`${color} 级别没有按强弱排开: ${a.toFixed(1)} / ${b.toFixed(1)} / ${c.toFixed(1)}`);
    }
  }
  const all = Object.values(rows).reduce((a, g) => [a[0] + g.plain, a[1] + g.all], [0, 0]);
  if (!ais[0]) { const q = Math.round((100 * all[0]) / Math.max(1, all[1])); console.log("漏看的活三里一眼可见的占 " + q + "%"); if (q > 15) fails.push("一眼可见的漏看占 " + q + "%,超过 15%"); }
  console.log(`${rule} · ${ms ? "真实时限" : "节点数"} · ${Math.round((Date.now() - t0) / 1000)}s`);
  if (fails.length) { console.log("✗ " + fails.join("\n✗ ")); if (gate) process.exit(1); } else if (!ais[0]) console.log("✓ 三个棋手执黑执白都有输有赢");
}
