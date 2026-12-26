/**
 * 重下的尺子(v13.0):模拟棋手输给「相当」的局里,turningPoint 给出的那一手,是不是真的还守得住。
 *
 *   node scripts/bench-turning.mjs            # 四个棋手 × 黑白 × 自由、禁手
 *   node scripts/bench-turning.mjs --gate     # 给出的里面还守得住的不到 70%、给得出的不到 65%、最长超过 10 秒,退出码 1(CI 在 main 上跑)
 *   可加 --games=N(每种组合的输局数,默认 4)--seed=N
 *
 * 「给不出」不算错:真是一步步被压过去的,就该照实说。但不能靠少给来过关,所以另有一条「给得出」。
 * 复核用另一档、另一种预算(极限,五倍以上的节点)从那一手之前接着下:不输就算守得住。
 * 「守得住」是引擎的判断,不是证明;棋手也是模拟的 —— 只用来比较两种挑法,不是真人的翻盘率。
 */
import os from "os";
import { fileURLToPath } from "url";
import { Worker, isMainThread, parentPort } from "worker_threads";
import { PLAYERS, load, rngOf, game } from "./bench-novice.mjs";

const LEVEL = { 新手: 3, 会玩: 6, 熟手: 9, 会做杀: 12 };
const VERIFY = 90000, SPAN = 36;

function run(job) {
  const G = load(job.seed), C = G.GobanCore, A = G.GobanAi3, rnd = rngOf(job.seed), out = [];
  const foe = C.opp(job.color);
  const play = (h, n) => {
    const b = C.boardAfter(h, n);
    for (let k = n; k < n + SPAN; k++) {
      const s = k % 2 ? "w" : "b", m = A.aiMove({ board: b, side: s, difficulty: "extreme", renju: job.renju, nodeBudget: VERIFY, vary: false });
      if (!m) return null;
      b[m.r][m.c] = s;
      if (C.findWinRule(b, m.r, m.c, s, job.renju)) return s;
    }
    return null;
  };
  for (let i = 0; out.length < job.games && i < job.games * 6; i++) {
    const g = game(G, PLAYERS[job.player], job.color, { difficulty: "match", level: LEVEL[job.player] }, rnd, { renju: job.renju, missLog: { all: 0, plain: 0 } });
    if (g.x !== "l") continue;
    const t0 = Date.now(), p = A.turningPoint(g.h, job.color, { renju: job.renju }), ms = Date.now() - t0;
    out.push({ player: job.player, ms, ply: p.ply, why: p.why, live: p.ply > 0 && play(g.h, p.ply - 1) !== foe, lost: p.ply > 0 && play(g.h, p.ply) === foe });
  }
  return out;
}

if (!isMainThread) parentPort.on("message", (job) => parentPort.postMessage(run(job)));
else if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

async function main() {
  const arg = (k, d) => { const a = process.argv.find((x) => x === "--" + k || x.startsWith("--" + k + "=")); return a ? (a.includes("=") ? a.split("=")[1] : true) : d; };
  const games = Number(arg("games", 4)), t0 = Date.now(), jobs = [];
  let seed = Number(arg("seed", 100));
  for (const renju of [false, true]) for (const player of Object.keys(PLAYERS)) for (const color of ["b", "w"]) jobs.push({ player, color, renju, games, seed: seed++ });
  const all = [];
  await new Promise((resolve, reject) => {
    let next = 0, left = jobs.length;
    for (let i = 0; i < Math.min(os.cpus().length, jobs.length); i++) {
      const w = new Worker(fileURLToPath(import.meta.url));
      const feed = () => { if (next < jobs.length) w.postMessage(jobs[next++]); else w.terminate(); };
      w.on("message", (r) => { all.push(...r); feed(); if (!--left) resolve(); });
      w.on("error", reject); feed();
    }
  });
  const pct = (a, b) => Math.round((100 * a) / Math.max(1, b));
  for (const p of [...Object.keys(PLAYERS), "合计"]) {
    const g = all.filter((x) => p === "合计" || x.player === p), n = (f) => g.filter(f).length;
    console.log(p.padEnd(4), `${g.length} 局 · 给得出 ${n((x) => x.ply)} · 其中还守得住 ${n((x) => x.live)}(${pct(n((x) => x.live), n((x) => x.ply))}%,占全部输局 ${pct(n((x) => x.live), g.length)}%)· 且原来那一手确实输 ${n((x) => x.live && x.lost)} · 说得出原因 ${n((x) => x.why)}`);
  }
  const ms = all.map((x) => x.ms).sort((a, b) => a - b), given = all.filter((x) => x.ply), live = pct(given.filter((x) => x.live).length, given.length), cover = pct(given.length, all.length), top = ms[ms.length - 1];
  console.log(`每局 中位 ${ms[ms.length >> 1]} ms · 最长 ${top} ms · 全程 ${Math.round((Date.now() - t0) / 1000)}s`);
  const fails = [];
  if (live < 70) fails.push(`给出的里面还守得住的占 ${live}%,低于 70%`);
  if (cover < 65) fails.push(`给得出的占 ${cover}%,低于 65%`);
  if (top > 10000) fails.push(`最长 ${top} ms,超过 10 秒`);
  if (fails.length) { console.log("✗ " + fails.join("\n✗ ")); if (arg("gate", false)) process.exit(1); } else console.log("✓ 重下是有得下的");
}
