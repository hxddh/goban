/**
 * 棋子与影子的材质(v15.0):逐像素按光照算出来,没有图片素材。一扇大的柔光窗在左上。
 *
 * 黑子是哑光的石:左上一片宽而柔的光,下缘映着木色;白子温润,边缘收圆。
 * 盘面是一块真枫木的扫描(styles.css 的 #slab),不在这里画。
 *
 * 画得慢,所以分两步:主线程先要一张小样(几毫秒),后台线程算好精图再换上 —— 只变清楚,不变样。
 *
 *   stone(s, v)        → canvas  一颗子,半径 STONE_PX,居中;v 是第几颗(光的位置略有不同)
 *   shadow(lifted)     → canvas  子的影,同一套尺寸
 *   onReady(fn)        精图到了,叫画家重画
 *
 * @module bake
 */
(function (global) {
  /** 全部算法。整个函数会以源码形式送进后台线程(zero:// 下 worker 取不到脚本),所以不能引用外面的东西。 */
  const core = function () {
    const cl = (x, a, b) => (x < a ? a : x > b ? b : x);
    const ss = (a, b, x) => { const t = cl((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    /** 可复现的随机数:第 v 颗子的脾气 */
    const rnd = (n) => { const q = Math.sin(n * 127.1 + 311.7) * 43758.5453; return q - Math.floor(q); };
    const lin = (h) => [1, 3, 5].map((i) => Math.pow(parseInt(h.substr(i, 2), 16) / 255, 2.2));
    const ENC = new Uint8ClampedArray(4097);
    for (let i = 0; i <= 4096; i++) { const v = i / 4096; ENC[i] = 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055); }
    const enc = (x) => ENC[x <= 0 ? 0 : x >= 1 ? 4096 : (x * 4096) | 0];
    const image = (w, h) => ({ w: w, h: h, d: new Uint8ClampedArray(w * h * 4) });
    const WOOD = lin("#c39869");                       // 盘面映到子的下缘

    /** 一颗子:双凸透镜。中间平缓,最外一圈收圆。 */
    function stone(s, variant, rr, SS) {
      const half = Math.ceil(rr * 1.9) + 2, W = half * 2, im = image(W, W), d = im.d, S2 = SS * SS, white = s === "w";
      const j0 = (rnd(variant * 3 + 1) - 0.5) * 0.06, j1 = (rnd(variant * 3 + 2) - 0.5) * 0.06;
      const lo = Math.floor(half - rr) - 1, hi = Math.ceil(half + rr) + 1, c = [0, 0, 0];
      for (let py = lo; py < hi; py++) for (let px = lo; px < hi; px++) {
        let r0 = 0, g0 = 0, b0 = 0, n = 0;
        for (let q = 0; q < S2; q++) {
          const x = (px + ((q % SS) + 0.5) / SS - half) / rr, y = (py + (((q / SS) | 0) + 0.5) / SS - half) / rr, r = Math.hypot(x, y);
          if (r >= 1) continue;
          const sl = 0.44 * r + 0.44 * Math.pow(r, 9), k = r > 1e-6 ? sl / r : 0;
          const nx = x * k, ny = y * k, nz = Math.sqrt(Math.max(1 - nx * nx - ny * ny, 0.01));
          const nl = cl(-0.4 * nx - 0.58 * ny + 0.71 * nz, 0, 1), amb = 0.5 + 0.5 * nz;
          // 左上一片柔窗光:宽、软,没有光点;下缘映一点木色
          const wx = x + 0.3 + j0, wy = y + 0.38 + j1, u = (wx * 0.82 - wy * 0.57) / 0.62, v = (wx * 0.57 + wy * 0.82) / 0.4, win = Math.exp(-u * u - v * v);
          const bounce = Math.pow(r, 5) * cl(x * 0.35 + y * 0.94, 0, 1);
          if (white) {
            const li = 0.36 * amb + 0.63 * nl;
            c[0] = 0.93 * li + win * 0.075; c[1] = 0.905 * li + win * 0.075; c[2] = 0.855 * li + win * 0.075;
            for (let j = 0; j < 3; j++) c[j] = c[j] * (1 - 0.2 * bounce) + bounce * 0.1 * WOOD[j];
          } else {
            const li = 0.8 * amb + 0.9 * nl, rim = Math.pow(r, 14) * cl(-x * 0.5 - y * 0.8, 0, 1) * 0.03;
            c[0] = 0.012 * li + win * 0.025 + rim; c[1] = 0.0115 * li + win * 0.0255 + rim; c[2] = 0.0112 * li + win * 0.026 + rim;
            for (let j = 0; j < 3; j++) c[j] += bounce * 0.03 * WOOD[j];
          }
          r0 += c[0]; g0 += c[1]; b0 += c[2]; n++;
        }
        if (!n) continue;
        const i = (py * W + px) * 4, dither = rnd(px * 7.3 + py * 13.7) - 0.5;
        d[i] = enc(r0 / n) + dither; d[i + 1] = enc(g0 / n) + dither; d[i + 2] = enc(b0 / n) + dither; d[i + 3] = (255 * n) / S2;
      }
      return im;
    }

    /** 影:贴着脚的紧,往右下越远越散。四层叠起来。lift 0 = 落在盘上,1 = 拿在手里。 */
    function shadow(rr, lift) {
      const half = Math.ceil(rr * 1.9) + 2, W = half * 2, im = image(W, W), d = im.d, far = 1 + 1.6 * lift, wide = 1 + 1.2 * lift;
      const LAYERS = [[0.008, 0.019, 0.034, 0.4 * (1 - lift)], [0.046, 0.072, 0.091, 0.3], [0.106, 0.167, 0.209, 0.22], [0.171, 0.285, 0.418, 0.13]];
      for (let py = 0; py < W; py++) for (let px = 0; px < W; px++) {
        const x = (px + 0.5 - half) / rr, y = (py + 0.5 - half) / rr;
        let a = 1;
        for (const q of LAYERS) a *= 1 - q[3] / (1 + Math.exp((1.7 * (Math.hypot(x - q[0] * far, y - q[1] * far) - 1)) / (q[2] * wide)));
        const i = (py * W + px) * 4;
        d[i] = 24; d[i + 1] = 9; d[i + 2] = 0; d[i + 3] = 255 * (1 - a) * ss(1.88, 1.45, Math.max(Math.abs(x), Math.abs(y)));
      }
      return im;
    }

    return { stone: stone, shadow: shadow };
  };

  /** 每色几颗,光的位置略有不同;盘上的点按坐标轮着用 */
  const KINDS = 6;
  /** 精图的半径(像素)。画的时候只缩不放大太多:2 倍屏上默认窗口的子半径约 52 */
  const STONE_PX = 60;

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

  function stone(s, variant) {
    const v = variant % KINDS, key = "stone|" + s + "|" + v, hit = cache.get(key);
    if (hit) return hit;
    for (let i = 0; i < KINDS; i++) ask("stone|" + s + "|" + i, "stone", [s, i, STONE_PX, 4]);
    return now("draft|" + s, "stone", [s, 3, 30, 2]);   // 小样只有一种,几毫秒
  }

  global.GobanBake = {
    KINDS: KINDS,
    stone: stone,
    shadow: (lifted) => now("shadow" + (lifted ? "|up" : ""), "shadow", [STONE_PX, lifted ? 1 : 0]),
    onReady: (fn) => { ready = fn; },
    /** 还有没有在路上的(闸门用) */
    pending: () => waiting.size + queue.length,
  };
})(typeof window !== "undefined" ? window : globalThis);
