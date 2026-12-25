/**
 * 棋子与影子的材质(v12.0):逐像素按光照算出来,没有图片素材。一扇大的柔光窗在左上。
 *
 * 黑子是缎面的石:左上一片宽而柔的光,上缘一线收边,下缘映着木色;白子是磨过的贝:中间饱满,
 * 边缘变薄、透一点暖。盘面本身是一片素的木色(styles.css 的 #surface),没有纹理和条纹。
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
    const LK = Math.hypot(0.36, 0.5, 0.79), L = [-0.36 / LK, -0.5 / LK, 0.79 / LK];   // 窗的方向:x 右、y 下、z 朝眼
    /** 可复现的随机数:第 v 颗子的脾气 */
    const rnd = (n) => { const q = Math.sin(n * 127.1 + 311.7) * 43758.5453; return q - Math.floor(q); };
    const lin = (h) => [1, 3, 5].map((i) => Math.pow(parseInt(h.substr(i, 2), 16) / 255, 2.2));
    const ENC = new Uint8ClampedArray(4097);
    for (let i = 0; i <= 4096; i++) ENC[i] = 255 * Math.pow(i / 4096, 1 / 2.2);
    const enc = (x) => ENC[x <= 0 ? 0 : x >= 1 ? 4096 : (x * 4096) | 0];
    const image = (w, h) => ({ w: w, h: h, d: new Uint8ClampedArray(w * h * 4) });
    const WOOD = lin("#d3ae7f");                       // 盘面映到子的下缘

    /** 一颗子:双凸透镜。中间平缓,最外一圈收圆。 */
    function stone(s, variant, rr, SS) {
      const half = Math.ceil(rr * 1.9) + 2, W = half * 2, im = image(W, W), d = im.d, S2 = SS * SS, white = s === "w";
      const j0 = (rnd(variant * 3 + 1) - 0.5) * 0.06, j1 = (rnd(variant * 3 + 2) - 0.5) * 0.06, tone = 1 + 0.12 * (rnd(variant * 3 + 3) - 0.5);
      const lo = Math.floor(half - rr) - 1, hi = Math.ceil(half + rr) + 1, c = [0, 0, 0];
      for (let py = lo; py < hi; py++) for (let px = lo; px < hi; px++) {
        let r0 = 0, g0 = 0, b0 = 0, n = 0;
        for (let q = 0; q < S2; q++) {
          const x = (px + ((q % SS) + 0.5) / SS - half) / rr, y = (py + (((q / SS) | 0) + 0.5) / SS - half) / rr, r = Math.hypot(x, y);
          if (r >= 1) continue;
          const sl = 0.62 * r + 0.36 * Math.pow(ss(0.8, 1, r), 1.8), k = r > 1e-6 ? sl / r : 0;
          const nx = x * k, ny = y * k, nz = Math.sqrt(Math.max(1 - nx * nx - ny * ny, 0.002)), nl = nx * L[0] + ny * L[1] + nz * L[2];
          // 反射:视线翻过去离窗心多远。横向宽、纵向窄,软边 —— 缎面,不是玻璃
          const rx = 2 * nz * nx + 0.46 + j0, ry = 2 * nz * ny + 0.62 + j1, wx = rx * 0.8 - ry * 0.6, wy = rx * 0.6 + ry * 0.8;
          const soft = Math.exp(-(wx * wx / 0.3844 + wy * wy / 0.16)), wide = Math.exp(-(wx * wx / 1.5625 + wy * wy / 0.9025));
          const up = Math.pow(cl(-(x * 0.5 + y * 0.86), 0, 1), 1.6), dn = cl(x * 0.42 + y * 0.9, 0, 1);
          const rim = ss(0.915, 0.965, r) * (1 - ss(0.972, 0.998, r)) * up, low = ss(0.86, 0.985, r);
          if (white) {
            const li = 0.6 + 0.415 * Math.pow(cl((nl + 0.62) / 1.62, 0, 1), 1.15), sp = soft * 0.085 + wide * 0.018;
            const thin = Math.pow(ss(0.7, 1, r), 1.7) * (0.55 + 0.75 * dn), bounce = low * Math.pow(dn, 1.4) * 0.1;
            c[0] = (0.88 * li + sp) * (1 - thin * 0.2); c[1] = (0.845 * li + sp) * (1 - thin * 0.27); c[2] = (0.775 * li + sp) * (1 - thin * 0.37);
            for (let j = 0; j < 3; j++) c[j] += bounce * WOOD[j] + rim * 0.07;
          } else {
            const li = tone * (0.55 + 0.75 * cl(nl, 0, 1)), sp = soft * 0.03 + wide * 0.0115, bounce = low * Math.pow(dn, 1.5) * 0.05;
            c[0] = 0.003 * li + sp + rim * 0.06; c[1] = 0.003 * li + sp * 0.99 + rim * 0.059; c[2] = 0.0033 * li + sp * 0.975 + rim * 0.0576;
            for (let j = 0; j < 3; j++) c[j] += bounce * WOOD[j];
          }
          r0 += c[0]; g0 += c[1]; b0 += c[2]; n++;
        }
        if (!n) continue;
        const i = (py * W + px) * 4, dither = rnd(px * 7.3 + py * 13.7) - 0.5;
        d[i] = enc(r0 / n) + dither; d[i + 1] = enc(g0 / n) + dither; d[i + 2] = enc(b0 / n) + dither; d[i + 3] = (255 * n) / S2;
      }
      return im;
    }

    /** 影:贴着脚的紧,往下越远越散。lift 0 = 落在盘上,1 = 拿在手里。 */
    function shadow(rr, lift) {
      const half = Math.ceil(rr * 1.9) + 2, W = half * 2, im = image(W, W), d = im.d, z = 0.55 * lift, wide = 1 + 1.1 * lift, N = 14;
      for (let py = 0; py < W; py++) for (let px = 0; px < W; px++) {
        const x = (px + 0.5 - half) / rr, y = (py + 0.5 - half) / rr;
        let a = 1;
        for (let i = 0; i < N; i++) {
          const h = (i + 0.5) / N, r = Math.hypot(x - 0.13 * h - z * 0.3, y - 0.36 * h - z * 0.5), pen = (0.04 + 0.36 * h) * wide, R = 1 - 0.13 * h;
          a *= 1 - (1 - ss(R - pen, R + pen, r)) * 0.051 * (1 - 0.35 * lift);
        }
        a *= 1 - Math.exp(-Math.max(Math.hypot(x - 0.004, y - 0.018) - 0.975, 0) * 24) * 0.5 * (1 - lift);   // 脚边那一圈
        const i = (py * W + px) * 4;
        d[i] = 52; d[i + 1] = 26; d[i + 2] = 6; d[i + 3] = 255 * cl(1 - a, 0, 0.82) * ss(1.88, 1.5, Math.max(Math.abs(x), Math.abs(y)));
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
