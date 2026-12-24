/**
 * 盘、子、桌的材质(v8.0):逐像素按光照算出来,没有图片素材。一盏大窗在左上。
 *
 * 画得慢(一块盘约一秒),所以分两步:主线程先要一张小样(几十毫秒),后台线程算好精图再换上,
 * 换上时只是变清楚,不变样。每种材质按固定尺寸只算一次,画的时候缩放,拖窗口不重算。
 *
 *   board(id)          → canvas  木 / 纸的盘面(没有格线)
 *   stone(s, v, id)    → canvas  一颗子,半径 STONE_PX,居中;v 是第几颗(纹理不同)
 *   shadow(id)         → canvas  子的影,同一套尺寸
 *   front(id, w, h)    → canvas  板的正面(横断面)
 *   weave(cb)          → 桌布的贴图(可平铺、半透明)的 URL
 *   onReady(fn)        精图到了,叫画家重画
 *
 * @module bake
 */
(function (global) {
  /** 全部算法。整个函数会以源码形式送进后台线程(zero:// 下 worker 取不到脚本),所以不能引用外面的东西。 */
  const core = function () {
    const norm = (x, y, z) => { const k = Math.hypot(x, y, z) || 1; return [x / k, y / k, z / k]; };
    const L = norm(-0.46, -0.58, 0.67);              // 窗的方向:x 右、y 下、z 朝眼
    const HV = norm(L[0], L[1], L[2] + 1);
    const mix = (a, b, t) => a + (b - a) * t;
    const cl = (x, a, b) => (x < a ? a : x > b ? b : x);
    const ss = (a, b, x) => { const t = cl((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    const P = new Float32Array(65536);
    for (let i = 0, a = 12345; i < 65536; i++) { a = (Math.imul(a ^ (a >>> 15), 2246822519) + 0x9e3779b9) | 0; P[i] = ((a ^ (a >>> 13)) >>> 0) / 4294967296; }
    /** 平滑噪声;px / py 是周期(平铺用),默认 256 */
    const n2 = (x, y, px, py) => {
      const xi = Math.floor(x), yi = Math.floor(y), mx = px || 256, my = py || 256;
      let u = x - xi, v = y - yi; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
      const x0 = ((xi % mx) + mx) % mx, x1 = (x0 + 1) % mx, y0 = ((yi % my) + my) % my, y1 = (y0 + 1) % my;
      return mix(mix(P[x0 << 8 | y0], P[x1 << 8 | y0], u), mix(P[x0 << 8 | y1], P[x1 << 8 | y1], u), v);
    };
    const fbm = (x, y) => (0.5 * n2(x, y) + 0.25 * n2(x * 2.03 + 17, y * 2.03 + 31) + 0.125 * n2(x * 4.12 + 51, y * 4.12 + 94)) / 0.875;
    const lin = (h) => [1, 3, 5].map((i) => Math.pow(parseInt(h.substr(i, 2), 16) / 255, 2.2));
    const ENC = new Uint8ClampedArray(4097);
    for (let i = 0; i <= 4096; i++) ENC[i] = 255 * Math.pow(i / 4096, 1 / 2.2);
    const enc = (x) => ENC[x <= 0 ? 0 : x >= 1 ? 4096 : (x * 4096) | 0];
    const image = (w, h) => ({ w: w, h: h, d: new Uint8ClampedArray(w * h * 4) });

    // 榧木、桧木、胡桃木。ring 一块板上几圈年轮;con 春秋材的反差;vary 整块板的浓淡;gloss 漆面
    const WOOD = {
      wood: { early: "#d3a968", late: "#b07c3d", deep: "#b5813f", ring: 74, con: 0.4, vary: 0.2, gloss: 0.12, fib: 0.06, pore: 0.03, off: 0 },
      day: { early: "#e0cca4", late: "#c7ab7b", deep: "#cdb487", ring: 60, con: 0.36, vary: 0.12, gloss: 0.08, fib: 0.045, pore: 0.02, off: 40 },
      night: { early: "#87664f", late: "#5a4131", deep: "#674c3d", ring: 56, con: 0.52, vary: 0.3, gloss: 0.13, fib: 0.1, pore: 0.1, off: 90 },
    };
    const ROOM = { wood: { amb: 1, bounce: "#d3a363" }, day: { amb: 1.1, bounce: "#e6d3ac" }, night: { amb: 0.8, bounce: "#6b4f3e" } };

    function board(id, w) {
      return id === "notebook" ? paper(w) : wood(id, w);
    }

    function wood(id, w) {
      const T = WOOD[id] || WOOD.wood, im = image(w, w), d = im.d, off = T.off;
      const E = lin(T.early), A = lin(T.late), D = lin(T.deep);
      // 先排好每一圈年轮的宽窄与深浅
      const N = 260, edge = new Float32Array(N + 1), dark = new Float32Array(N);
      let at = 0;
      for (let i = 0; i < N; i++) {
        edge[i] = at;
        at += (0.45 + 1.1 * P[i * 7 + off]) * (0.55 + n2(i * 0.11 + off, 3));
        dark[i] = 0.35 + 0.65 * P[i * 13 + off + 5] * (0.6 + 0.8 * n2(i * 0.2, off));
      }
      edge[N] = at;
      const scale = (T.ring * at) / N, Q = 1524 / w;   // 噪声按 1524 的板算,小样和精图是同一块木头
      for (let y = 0; y < w; y++) {
        const v = y / w, sy = y * Q, bow = (v - 0.42) * (v - 0.42) * 0.05 + v * 0.02;
        let k = 0;
        for (let x = 0; x < w; x++) {
          const u = x / w, sx = x * Q;
          const warp = (n2(u * 2.1 + off, v * 0.9) - 0.5) * 0.028 + (n2(u * 9 + off, v * 2.3 + 7) - 0.5) * 0.0045 + bow;
          const q = Math.max(0, (u * (1.12 - 0.24 * u) + warp + 0.05) * scale);
          while (k > 0 && edge[k] > q) k--;
          while (k < N - 1 && edge[k + 1] <= q) k++;
          const f = (q - edge[k]) / (edge[k + 1] - edge[k]);
          const late = Math.pow(ss(0.25, 0.93, f), 1.7) * (1 - ss(0.8, 1, f)) * dark[k] * 1.35;   // 春材慢慢转深,秋材收住
          const fib = n2(sx * 0.55, sy * 0.012 + off) * 0.6 + n2(sx * 0.23, sy * 0.02 + 50) * 0.4 - 0.5;
          const pore = Math.max(0, n2(sx * 0.8 + 9, sy * 0.035 + off) - 0.74) * 3.2;
          const big = fbm(u * 1.4 + off, v * 0.7) - 0.5;
          const t = cl(late * T.con + big * T.vary * 1.4, 0, 1), dp = cl(big * T.vary * 1.8, 0, 1);
          const lum = (1 + fib * T.fib - big * T.vary * 0.55 - pore * T.pore * 2) * (1.09 - 0.25 * (u * 0.45 + v * 0.75) - 0.05 * u * v);
          const s1 = (u - 0.2) * 1.1 + (v - 0.02) * 1.5, sheen = T.gloss * Math.exp(-s1 * s1 * 5) * 0.22;
          const i = (y * w + x) * 4, dither = (P[(x * 7 + y * 131) & 65535] - 0.5) * 1.6;
          for (let j = 0; j < 3; j++) d[i + j] = enc(mix(mix(E[j], A[j], t), D[j], dp) * lum + sheen * (j === 2 ? 0.85 : 1)) + dither;
          d[i + 3] = 255;
        }
      }
      return im;
    }

    /** 练习本的纸:有一点纸浆的起伏,从左上暗到右下。 */
    function paper(w) {
      const im = image(w, w), d = im.d, Q = 1524 / w;
      for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, sx = x * Q, sy = y * Q;
        const t = (n2(sx * 0.5, sy * 0.5) - 0.5) * 5 + (fbm(sx * 0.02, sy * 0.02) - 0.5) * 7 - 11 * ((x / w) * 0.4 + (y / w) * 0.6) + 3;
        d[i] = 251 + t; d[i + 1] = 250 + t; d[i + 2] = 244 + t * 1.15; d[i + 3] = 255;
      }
      return im;
    }

    /** 一颗子:双凸透镜。中间平缓,最后一成陡然圆下去。黑是哑光的石,白是贝。 */
    function stone(s, variant, rr, id, SS) {
      const half = Math.ceil(rr * 1.9) + 2, W = half * 2, im = image(W, W), d = im.d, R = ROOM[id] || ROOM.wood, B = lin(R.bounce);
      const white = s === "w", rot = P[variant * 31 + 3] * 6.28, cs = Math.cos(rot), sn = Math.sin(rot);
      const curve = 0.5 + P[variant * 17 + 9], ox = P[variant * 5 + 2] * 60, tone = 1 + (P[variant * 23 + 1] - 0.5) * (white ? 0.035 : 0.16);
      const kH = white ? 0.56 : 0.52, wrap = white ? 0.34 : 0.12, soft = white ? 0.1 : 0.2, mic = white ? 0.006 : 0.035, S2 = SS * SS, Q = 46 / rr;
      const ALB = white ? [0.95, 0.928, 0.868] : [0.0105, 0.0112, 0.0125];
      const lo = Math.floor(half - rr) - 1, hi = Math.ceil(half + rr) + 1;
      for (let py = lo; py < hi; py++) for (let px = lo; px < hi; px++) {
        let r0 = 0, g0 = 0, b0 = 0, n = 0;
        for (let q = 0; q < S2; q++) {
          const x = (px + ((q % SS) + 0.5) / SS - half) / rr, y = (py + (((q / SS) | 0) + 0.5) / SS - half) / rr, r2 = x * x + y * y;
          if (r2 >= 1) continue;
          const r = Math.sqrt(r2), r9 = Math.pow(r, 9), tl = kH * r + 1.15 * r9 * (1 + 0.6 * r9 * r2 * r2 * r), inv = 1 / Math.sqrt(1 + tl * tl);
          const nx = (r ? (x / r) * tl * inv : 0) + (P[((px * 3 + q * 7) * 37 + py * 911) & 65535] - 0.5) * mic;
          const ny = (r ? (y / r) * tl * inv : 0) + (P[((py * 5 + q) * 53 + px * 577) & 65535] - 0.5) * mic, nz = inv;
          const dif = Math.max(0, (nx * L[0] + ny * L[1] + nz * L[2] + wrap) / (1 + wrap)), sky = 0.5 + 0.5 * nz;
          const nh = Math.max(0, nx * HV[0] + ny * HV[1] + nz * HV[2]);
          // 反射:视线翻过去,落没落在窗框里
          const rz = Math.max(0.15, 2 * nz * nz - 0.65), wx = (2 * nz * nx) / rz, wy = (2 * nz * ny) / rz;
          const win = ss(-1.02 - soft, -1.02 + soft, wx) * (1 - ss(-0.3 - soft, -0.3 + soft, wx)) * ss(-1.2 - soft, -1.2 + soft, wy) * (1 - ss(-0.42 - soft, -0.42 + soft, wy));
          if (white) {
            // 生长线:弧形、疏密不匀,只在一侧看得清;四颗里有一颗几乎没有
            const gx = x * cs + y * sn, gy = -x * sn + y * cs, bow = gy + gx * gx * 0.16 * curve + 0.02 * n2(gx * 3 + ox, gy * 3);
            const grain = (ss(0.52, 0.74, n2(bow * 15 + ox, gx * 0.35 + ox)) * 0.055 + (n2(bow * 34 + ox, gx * 0.5) - 0.5) * 0.028) *
              ss(-1.1, 0.8, gy * (variant % 2 ? 1 : -1)) * (variant % 4 === 3 ? 0.35 : 1);
            const li = (0.66 * dif + 0.38 * sky * R.amb) * 1.05 * tone, dn = (1 - nz) * 0.42 * (1 - dif * 0.5), e = Math.pow(r2, 3), sp = win * 0.12 + Math.pow(nh, 60) * 0.06;
            r0 += ALB[0] * (1 - grain * 0.8) * li + B[0] * dn + e * 0.03 + sp;
            g0 += ALB[1] * (1 - grain) * li + B[1] * dn + e * 0.022 + sp;
            b0 += ALB[2] * (1 - grain * 1.5) * li + B[2] * dn + e * 0.012 + sp;
          } else {
            const gr = (n2(px * 0.9 * Q + ox * 9, py * 0.9 * Q) - 0.5) * 0.0028, li = (0.7 * dif + 0.3 * sky * R.amb) * 1.25;
            const sp = Math.pow(nh, 14) * 0.055 + win * 0.034 + 0.0012, fr = (0.04 + 0.96 * Math.pow(1 - nz, 5)) * 0.22 * (1.2 - dif);
            r0 += (ALB[0] * tone + gr) * li + sp * 0.96 + B[0] * fr;
            g0 += (ALB[1] * tone + gr) * li + sp + B[1] * fr;
            b0 += (ALB[2] * tone + gr) * li + sp * 1.05 + B[2] * fr;
          }
          n++;
        }
        if (!n) continue;
        const i = (py * W + px) * 4;
        d[i] = enc(r0 / n); d[i + 1] = enc(g0 / n); d[i + 2] = enc(b0 / n); d[i + 3] = (255 * n) / S2;
      }
      return im;
    }

    /** 影:贴着脚的紧,往右下越远越散。lift 0 = 落在盘上,1 = 拿在手里。 */
    function shadow(rr, id, lift) {
      const half = Math.ceil(rr * 1.9) + 2, W = half * 2, im = image(W, W), d = im.d, k = id === "night" ? 1.05 : id === "day" ? 0.8 : 1;
      const z = 0.55 * lift, wide = 1 + 1.1 * lift;
      for (let py = 0; py < W; py++) for (let px = 0; px < W; px++) {
        const x = (px + 0.5 - half) / rr, y = (py + 0.5 - half) / rr;
        let a = 1;
        for (let i = 0; i < 7; i++) {
          const h = i / 6, r = Math.hypot(x - (0.05 + 0.25 * h) - z * 0.36, y - (0.07 + 0.33 * h) - z * 0.5), pen = (0.05 + 0.34 * h) * wide, R = 1 - 0.2 * h * h;
          a *= 1 - (1 - ss(R - pen, R + pen, r)) * (0.17 - 0.075 * h) * (1 - 0.35 * lift);
        }
        const r = Math.hypot(x - 0.01, y - 0.025);
        if (r > 0.8) a *= 1 - Math.exp(-Math.max(0, r - 0.96) * 13) * 0.32 * (1 - lift);   // 脚边那一圈
        const i = (py * W + px) * 4;
        d[i] = 30; d[i + 1] = 14; d[i + 2] = 4; d[i + 3] = 255 * cl((1 - a) * k, 0, 0.82) * ss(1.88, 1.5, Math.max(Math.abs(x), Math.abs(y)));
      }
      return im;
    }

    /** 板的正面:上沿一道倒角的光,往下暗;练习本是一叠纸边。 */
    function front(id, w, h) {
      const T = WOOD[id], im = image(w, h), d = im.d, E = lin(T ? T.early : "#e9e6da"), A = lin(T ? T.late : "#cfcbbb");
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = y / h, u = x / w, i = (y * w + x) * 4, q = y * 0.34 + n2(x * 0.01, y) * 0.5;
        const t = T ? 0.45 + ((n2(u * T.ring * 2.2, 0) - 0.5) * 0.5 + (n2(x * 0.8, y * 0.25) - 0.5) * 0.22) * ss(0.05, 0.3, v) : ss(0.35, 0.5, q - Math.floor(q)) * 0.8;
        const lv = (v < 0.14 ? mix(1.12, 0.6, v / 0.14) : mix(0.56, 0.36, (v - 0.14) / 0.86)) * (1.06 - 0.22 * u);
        for (let j = 0; j < 3; j++) d[i + j] = enc(mix(E[j], A[j], t) * lv);
        d[i + 3] = 255;
      }
      return im;
    }

    /** 桌布:细麻的经纬,只有明暗(黑白半透明),铺在任何一套主题的桌色上;四边接得上。 */
    function weave(w) {
      const im = image(w, w), d = im.d, a = Math.round(w * 0.35), b = Math.round(w * 0.0156), t2 = Math.round(w * 0.5), t3 = Math.round(w * 0.03);
      for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
        const u = x / w, v = y / w, over = ((x >> 1) + (y >> 1)) & 1;
        const thread = over ? Math.sin(x * Math.PI / 2 + n2(u * t2, v * t3, t2, t3) * 2.4) : Math.sin(y * Math.PI / 2 + n2(u * t3, v * t2, t3, t2) * 2.4);
        const t = thread * 0.05 + (n2(u * a, v * b, a, b) - 0.5) * 0.08 + (n2(u * b, v * a, b, a) - 0.5) * 0.08;
        const i = (y * w + x) * 4, c = t > 0 ? 255 : 0;
        d[i] = d[i + 1] = d[i + 2] = c; d[i + 3] = Math.min(255, Math.abs(t) * (t > 0 ? 70 : 170));
      }
      return im;
    }
    return { board: board, stone: stone, shadow: shadow, front: front, weave: weave };
  };

  /** 每色几种纹理;盘上的点按坐标轮着用 */
  const KINDS = 12;
  /** 精图的半径与盘宽(像素)。画的时候只缩不放大太多:2 倍屏上默认窗口的子半径约 45,盘宽约 1500 */
  const STONE_PX = 60, BOARD_PX = 1400, DRAFT_PX = 260;

  const lib = core();
  const cache = new Map();
  const asked = new Set();
  let ready = function () {};
  let worker = null, workerTried = false;

  function toCanvas(im) {
    const c = document.createElement("canvas");
    c.width = im.w; c.height = im.h;
    c.getContext("2d").putImageData(new ImageData(im.d, im.w, im.h), 0, 0);
    return c;
  }

  function run(job) { return lib[job.fn].apply(null, job.args); }

  function accept(key, im) { cache.set(key, toCanvas(im)); ready(key); }

  /** 建不出后台线程时(或它中途坏了)在主线程上一件件做,每件之间让出一帧 */
  const queue = [];
  let queueTimer = 0;
  function drain() {
    queueTimer = 0;
    const job = queue.shift();
    if (!job) return;
    accept(job.key, run(job));
    if (queue.length) queueTimer = setTimeout(drain, 30);
  }
  const waiting = new Map();
  function toMain() {
    worker = null;
    for (const job of waiting.values()) queue.push(job);
    waiting.clear();
    if (queue.length && !queueTimer) queueTimer = setTimeout(drain, 200);
  }
  function getWorker() {
    if (workerTried) return worker;
    workerTried = true;
    try {
      const src = "const lib=(" + core.toString() + ")();onmessage=function(e){const j=e.data,im=lib[j.fn].apply(null,j.args);postMessage({key:j.key,im:im},[im.d.buffer]);};";
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      worker.onmessage = (ev) => { waiting.delete(ev.data.key); accept(ev.data.key, ev.data.im); };
      worker.onerror = () => { try { worker.terminate(); } catch (_) {} toMain(); };
    } catch (_) { worker = null; }
    return worker;
  }
  function ask(key, fn, args) {
    if (asked.has(key)) return;
    asked.add(key);
    waiting.set(key, { key: key, fn: fn, args: args });
    fresh.push(key);
    if (!sendTimer) sendTimer = setTimeout(send, 120);     // 让第一屏和电脑的线程先起来
  }
  const fresh = [];
  let sendTimer = 0;
  function send() {
    sendTimer = 0;
    const w = getWorker();
    if (!w) { fresh.length = 0; toMain(); return; }
    for (const key of fresh.splice(0)) if (waiting.has(key)) w.postMessage(waiting.get(key));
  }

  /** 马上要、又不贵的:当场算,记住 */
  function now(key, fn, args) {
    let c = cache.get(key);
    if (!c) cache.set(key, (c = toCanvas(lib[fn].apply(null, args))));
    return c;
  }

  function board(id) {
    const key = "board|" + id, hit = cache.get(key);
    if (hit) return hit;
    ask(key, "board", [id, BOARD_PX]);
    return draft(id);
  }

  function draft(id) { return now("draft|" + id, "board", [id, DRAFT_PX]); }

  function stone(s, variant, id) {
    const v = variant % KINDS, key = "stone|" + id + "|" + s + "|" + v, hit = cache.get(key);
    if (hit) return hit;
    for (let i = 0; i < KINDS; i++) ask("stone|" + id + "|" + s + "|" + i, "stone", [s, i, STONE_PX, id, 3]);
    return now("draft|" + id + s, "stone", [s, 3, 30, id, 2]);   // 小样只有一种,几毫秒
  }

  global.GobanBake = {
    KINDS: KINDS,
    board: board,
    draft: draft,
    stone: stone,
    shadow: (id, lifted) => now("shadow|" + id + (lifted ? "|up" : ""), "shadow", [STONE_PX, id, lifted ? 1 : 0]),
    front: (id, w, h) => now(["front", id, w, h].join("|"), "front", [id, w, h]),
    weave: (cb) => {
      const key = "weave", hand = () => { cache.get(key).toBlob((b) => { if (b) cb(URL.createObjectURL(b)); }); };
      if (cache.has(key)) { hand(); return; }
      weaveCb = hand; ask(key, "weave", [512]);
    },
    onReady: (fn) => { ready = (key) => { if (key === "weave") { if (weaveCb) weaveCb(); } else fn(key); }; },
    /** 还有没有在路上的(闸门用) */
    pending: () => waiting.size + queue.length,
  };
  let weaveCb = null;
})(typeof window !== "undefined" ? window : globalThis);
