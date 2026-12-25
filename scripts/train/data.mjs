/**
 * 评估网络的训练数据(v11.0)。写进 --out 目录,scripts/train/train.py 读。
 *
 *   node scripts/train/data.mjs --out=DIR --kind=main --secs=1200 [--jobs=3]   # 自对弈的主线局面,标签是这一局的胜负
 *   node scripts/train/data.mjs --out=DIR --kind=leaf --secs=600 [--net]      # 从主线随机走 1–6 手,标签是搜索的分
 *
 * 只有主线不够:搜索的叶子多半是「乱走几手之后」的局面,主线里没有。只用主线训练的那一版离线更准
 * (74% 对 64%),等节点对弈却输 15 : 33;补上叶子之后赢 65 : 31(REVIEW-v11.0)。
 * --net:用带现有网络的引擎打标签(第二轮起)。
 */
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";
import { Worker, isMainThread, parentPort, workerData } from "worker_threads";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const N = 225;

/** 引擎 + 两个只给训练用的口子:每个空点的棋型组合、可选带网络的搜索分 */
function engine(net) {
  const c = { console, performance, Math, Date, WebAssembly, atob };
  c.globalThis = c.window = c;
  vm.createContext(c);
  for (const f of ["core.js", "ai-util.js", "kernel.js", net ? "net.js" : "", "ai3.js"].filter(Boolean)) {
    let s = fs.readFileSync(path.join(ROOT, "src/web/js", f), "utf8");
    if (f === "ai3.js") {
      const swap = (a, b) => { if (s.split(a).length !== 2) throw new Error("ai3.js 改过了,对不上:" + a); s = s.replace(a, () => b); };
      swap("    EVAL_WIN,", `    EVAL_WIN,
    features(b, me, out) {
      const side = setupEval(b, { toMove: me });
      for (let c = 0; c < N; c++) for (let k = 0; k < 2; k++) {
        const s = k ? 1 - side : side, i = (s * N + c) * 4;
        out[c * 2 + k] = bd[c] ? 65535 : pat[i] * 1000 + pat[i + 1] * 100 + pat[i + 2] * 10 + pat[i + 3];
      }
    },`);
      if (net) swap("const res = searchRoot(side, 10, Array.from(moveBuf[0].subarray(0, n)));", "const res = withNet(true, () => searchRoot(side, 10, Array.from(moveBuf[0].subarray(0, n))));");
    }
    vm.runInContext(s, c, { filename: f });
  }
  return c;
}

if (isMainThread) {
  const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith("--" + k + "=")); return a ? a.slice(k.length + 3) : d; };
  const o = { out: arg("out"), kind: arg("kind", "main"), secs: Number(arg("secs", 60)), net: process.argv.includes("--net") };
  if (!o.out) { console.error("要 --out=目录"); process.exit(2); }
  fs.mkdirSync(o.out, { recursive: true });
  for (let k = 0; k < Number(arg("jobs", 3)); k++)
    new Worker(fileURLToPath(import.meta.url), { workerData: Object.assign({ k }, o) }).on("message", (m) => console.log(k, m));
} else {
  const { k, out, kind, secs, net } = workerData;
  const { GobanAi3: A, GobanCore: C } = engine(net);
  const end = Date.now() + secs * 1000, F = new Uint16Array(N * 2), L = new Float32Array(1);
  const file = (n) => path.join(out, n);
  // 一条记录:225 × 2 个棋型组合(轮到方、对方)+ float32 标签;主线另存盘面给 leaf 用
  const fd = fs.openSync(file(kind + k + ".rec"), "w");
  const write = (b, s, label) => { A.features(b, s, F); L[0] = label; fs.writeSync(fd, Buffer.from(F.buffer)); fs.writeSync(fd, Buffer.from(L.buffer)); };
  const rand = (n) => Math.floor(Math.random() * n);
  let n = 0;
  if (kind === "main") {
    const pos = fs.openSync(file("pos" + k + ".bin"), "w");
    while (Date.now() < end) {
      const b = C.emptyBoard(), rec = [];
      let s = "b", win = null;
      for (let i = 3 + rand(6); i > 0; i--) { let r, c; do { r = 4 + rand(7); c = 4 + rand(7); } while (b[r][c]); b[r][c] = s; s = C.opp(s); }
      if (Math.abs(A.searchScore(b, s, { toMove: s, nodeBudget: 3000 })) > 900) continue;
      for (let i = 0; i < 140; i++) {
        let m = A.aiMove({ board: b, side: s, difficulty: "hard", nodeBudget: 6000, vary: false });
        if (!m) break;
        if (A.lastStage() === "search") {
          rec.push([b.map((r) => r.slice()), s]);
          if (Math.random() < 0.06) {
            const near = [];
            for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) if (!b[r][c] && Math.abs(r - m.r) <= 2 && Math.abs(c - m.c) <= 2) near.push({ r, c });
            m = near[rand(near.length)] || m;
          }
        }
        b[m.r][m.c] = s;
        if (C.findWin(b, m.r, m.c, s)) { win = s; break; }
        s = C.opp(s);
      }
      if (win) for (const [q, t] of rec) {
        write(q, t, win === t ? 1 : 0); n++;
        const x = new Uint8Array(N + 1);
        for (let i = 0; i < N; i++) { const v = q[(i / 15) | 0][i % 15]; x[i] = v === "b" ? 1 : v === "w" ? 2 : 0; }
        x[N] = t === "b" ? 0 : 1;
        fs.writeSync(pos, x);
      }
    }
  } else {
    const src = fs.readFileSync(file("pos" + (k % 3) + ".bin")), M = src.length / (N + 1);
    const W = [0, 0, 1, 2, 6, 14, 40, 30, 400, 9000];
    const worth = (v) => W[(v / 1000) | 0] + W[((v / 100) | 0) % 10] + W[((v / 10) | 0) % 10] + W[v % 10];
    while (Date.now() < end) {
      const at = rand(M) * (N + 1), b = [];
      for (let r = 0; r < 15; r++) b.push(Array.from(src.subarray(at + r * 15, at + r * 15 + 15), (v) => (v === 1 ? "b" : v === 2 ? "w" : "")));
      let s = src[at + N] ? "w" : "b";
      for (let t = 1 + rand(6); t > 0; t--) {
        A.features(b, s, F);
        const L2 = [];
        for (let c = 0; c < N; c++) { if (F[c * 2] === 65535) continue; const p = worth(F[c * 2]) * 1.5 + worth(F[c * 2 + 1]); if (p > 1) L2.push([p, c]); }
        if (!L2.length) break;
        L2.sort((x, y) => y[0] - x[0]);
        let g = 0;
        if (L2[0][0] <= 8000) while (g < L2.length - 1 && g < 15 && Math.random() < 0.72) g++; // 能成五、该挡五就照下
        const m = { r: (L2[g][1] / 15) | 0, c: L2[g][1] % 15 };
        b[m.r][m.c] = s;
        s = C.opp(s);
        const v = A.searchScore(b, s, { toMove: s, nodeBudget: 3000 });
        A.features(b, s, F);
        if (Math.abs(v) >= 1e6 && F.some((x) => x !== 65535 && String(x).includes("9"))) continue; // 一步成五的,搜索不会拿去问评估
        write(b, s, v); n++;
      }
    }
  }
  parentPort.postMessage(n + " 个局面");
}
