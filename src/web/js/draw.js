/**
 * Canvas board rendering (themes + paint).
 * Model via attach(canvas, ctx, modelFn):
 *   board, history, viewIndex, themeId, placeAnim, winLine, winFlashUntil,
 *   clearPlaceAnim, hover {r,c,color}|null, hint {r,c}|null,
 *   reviewMarks {best,punish,line,firm}|null (v3.3)
 */
(function (global) {
  const SIZE = (global.GobanCore && global.GobanCore.SIZE) || 15;

  /** 盘面的亮度(#slab 画出来的,这里照抄一份):虚子收边用暗线还是亮线看它 */
  const BOARD_LUM = { wood: 158, notebook: 245 };

  /** Stone radius as a fraction of the grid pitch. THE radius — see paintStone. */
  const STONE_R = 0.462;
  /** A preview stone is the real stone muted toward neutral grey by this much.
   *  Not made transparent: see paintStone. */
  const GHOST_GREY = "#8a8a8a";
  const GHOST_MIX = 0.42;
  /** 材质(bake.js)。Node 里没有画布,测试只用几何,这里就是空的 */
  const Bake = typeof document !== "undefined" ? global.GobanBake : null;
  /** 烘好的子与影那一张图的半边长 ÷ 子的半径(四周留给影子) */
  const REACH = 1.9 + 2 / 60;

  const STARS = [
    [3, 3], [3, 7], [3, 11],
    [7, 3], [7, 7], [7, 11],
    [11, 3], [11, 7], [11, 11],
  ];

  const THEMES = {
    /* 枫木(v15.0):真枫木染成蜜色,深棕的细线 */
    wood: {
      style: "stone",
      boardMid: "#c39869",
      line: "#26160e", lineA: 0.68, glint: "rgba(255, 232, 196, 0.16)", star: "#4a301c",
      lastB: "#ea6a56",
      lastW: "#cc3a28",
      hint: "rgba(60, 34, 12, 0.85)",
      forbid: "rgba(122, 30, 18, 0.9)",
      reviewMark: "#9c1508",
    },
    /* 练习本(v17.5):方格纸,两个孩子各拿一支笔 —— 先手的蓝三角,后手的红褐圆圈,都只有线。标记也是笔画:
       最后一手点自己那支笔的一点,失着处老师的红叉,赢了一道铅笔线划过去 */
    notebook: {
      style: "pencil",
      paper: "#f8f5ed",
      line: "#5b7fb0", lineA: 0.62, edge: "#4c6fa0", star: "#4a6b9a",
      pencil: "#2e3139", pencilB: "#1e3a68", pencilW: "#a03a1e",
      lastB: "#1e3a68", lastW: "#a03a1e",
      hint: "rgba(39, 76, 118, 0.9)",
      forbid: "rgba(176, 48, 34, 0.8)",
      reviewMark: "#d0261a",
    },
  };

  let _canvas = null;
  let _ro = null;
  /** dpr actually used for the backing store; line weights are authored in
   *  CSS px and multiplied by this, so a rule is one CSS pixel on every
   *  display and at every board size instead of drifting with the bitmap. */
  let _dpr = 1;
  let _ctx = null;
  let _model = null;
  let rafId = 0;
  /** Offscreen base layer: board background + grid + stones. Rebuilt only
   *  when the position/theme/size changes; hover/hint/markers composite on
   *  top so mousemove repaints cost one drawImage, not a full repaint. */
  let baseCanvas = null;
  let baseCtx = null;
  /** 赢的那一刻的总长(ms);app.js 的 winFlashUntil 按它设,终局卡在它之后才进来 */
  const WIN_MOMENT_MS = 1000;
  /** 练习本上划过五颗子的那一笔:从什么时候起、划多久(声音也按它) */
  const STRIKE = { at: 180, dur: 420 };
  let baseSig = "";
  /** 静态层重画了几次(闸门 S20 量「落子动画不再整盘重画」用) */
  let basePaints = 0;

  function attach(canvas, ctx, modelFn) {
    _canvas = canvas;
    _ctx = ctx;
    _model = modelFn;
    observeSize(canvas);
    if (!Bake) return;
    // 精图从后台线程一张张到,等到齐了再重画一次 —— 慢机器上也不会一张一画
    let t = 0;
    Bake.onReady(() => {
      if (Bake.pending()) return;
      if (t) return;
      t = setTimeout(() => {
        t = 0; _stamps.clear(); baseSig = "";
        draw();
        if (_onMaterial) _onMaterial();
      }, 90);
    });
  }
  let _onMaterial = null;

  /** 盘以外、同一种材质的东西:顶栏两个座位的棋子、设置里两块小棋盘。换主题、精图到了时叫一次。 */
  function paintFittings(themeId) {
    if (!Bake) return;
    document.querySelectorAll("canvas.seat-stone").forEach((cv) => {
      const px = 144, g = cv.getContext("2d");
      cv.width = cv.height = px;
      const black = cv.classList.contains("b");
      if (onPaper(themeId)) {                   // 练习本:一小片纸,上面画着这一方的记号
        g.fillStyle = g.strokeStyle = THEMES[themeId].paper; g.lineJoin = "round"; g.lineWidth = 20;
        g.strokeRect(38, 38, 68, 68); g.fillRect(38, 38, 68, 68);
        paintStone(g, px / 2, px / 2, 33, black ? "b" : "w", themeId, { dpr: 2 });
        return;
      }
      paintStone(g, px / 2, px / 2, 42, black ? "b" : "w", themeId, { dpr: 2 });
      if (!black) return;                       // 深桌面上的黑子:上缘亮、下缘暗的一圈细边,不然看不见
      const e = g.createLinearGradient(40, 28, 100, 116);
      e.addColorStop(0, "rgba(255,248,238,0.62)"); e.addColorStop(1, "rgba(255,248,238,0.24)");
      g.strokeStyle = e; g.lineWidth = 2.4;
      g.beginPath(); g.arc(px / 2, px / 2, 41.4, 0, Math.PI * 2); g.stroke();
    });
    document.querySelectorAll("canvas.theme-swatch").forEach((cv) => {
      const w = 288, h = 176, id = cv.closest("[data-theme]").dataset.theme, th = THEMES[id], g = cv.getContext("2d");
      cv.width = w; cv.height = h;
      g.strokeStyle = th.line; g.globalAlpha = th.lineA; g.lineWidth = 2;
      g.beginPath();
      for (const x of [72, 144, 216]) { g.moveTo(x, 0); g.lineTo(x, h); }
      for (const y of [52, 124]) { g.moveTo(0, y); g.lineTo(w, y); }
      g.stroke(); g.globalAlpha = 1;
      const q = onPaper(id) ? 40 : 32;                       // 只有线的,画大一点才看得清
      paintStone(g, 144, 124, q, "b", id, { dpr: 2 });
      paintStone(g, 216, 52, q, "w", id, { dpr: 2 });
    });
  }

  /** 对局列表里认棋用的小棋盘:只画终局的子,裁到有子的那一块(9–15 路)。不画格线。
   *  连成的五颗(win)留深,其余变淡 —— 一眼看出是怎么赢的。 */
  function paintThumb(cv, history, themeId, win) {
    const px = 104, g = cv.getContext("2d"), th = THEMES[themeId] || THEMES.wood, paper = onPaper(themeId);
    cv.width = cv.height = px;
    if (!history.length) return;
    const rs = history.map((m) => m.r), cs = history.map((m) => m.c);
    const r0 = Math.min(...rs), r1 = Math.max(...rs), c0 = Math.min(...cs), c1 = Math.max(...cs);
    const n = Math.min(15, Math.max(9, r1 - r0 + 3, c1 - c0 + 3)), step = px / n;
    const from = (a, b) => Math.max(0, Math.min(15 - n, Math.round((a + b - n + 1) / 2))), R = from(r0, r1), C = from(c0, c1);
    g.lineWidth = Math.max(1.6, step * 0.17); g.lineJoin = "round";
    history.forEach((m, i) => {
      const x = (m.c - C + 0.5) * step, y = (m.r - R + 0.5) * step, q = step * STONE_R, b = i % 2 === 0;
      g.globalAlpha = !win || win.some((k) => k.r === m.r && k.c === m.c) ? 1 : 0.38;
      g.beginPath();
      if (paper && b) { g.moveTo(x, y - q * 0.95); g.lineTo(x + q * 0.92, y + q * 0.7); g.lineTo(x - q * 0.92, y + q * 0.7); g.closePath(); }
      else g.arc(x, y, paper ? q * 0.84 : q, 0, Math.PI * 2);
      if (paper) { g.strokeStyle = b ? th.pencilB : th.pencilW; g.stroke(); }
      else { g.fillStyle = b ? "#1d1c1b" : "#f6f3ec"; g.fill(); }
    });
  }

  /**
   * 拿起、放下(v8.0):按下时子悬在那一点上,松手才落;拖出这一格或按 Esc 就收回去,松手什么也不发生。
   * 主盘与练习盘共用。落子仍由各自的 click 处理:先问 take(),false 就是「刚才收回了」。
   *   o.cell(ev) → {r,c}|null    o.can(cell) → 能不能下    o.show(cell|null) → 画出 / 收起手里的子
   */
  function pressable(cv, o) {
    let rec = null;
    const show = (on) => { if (rec && rec.on !== on) { rec.on = on; o.show(on ? rec.cell : null); } };
    cv.addEventListener("mousedown", (ev) => {
      if (ev.button) return;
      const cell = o.cell(ev);
      rec = cell && o.can(cell) ? { cell: cell, on: false, gone: false } : null;
      show(true);
    });
    global.addEventListener("mousemove", (ev) => {
      if (!rec || rec.gone) return;
      const c = o.cell(ev);
      show(!!c && c.r === rec.cell.r && c.c === rec.cell.c);
    });
    global.addEventListener("mouseup", () => { if (rec) setTimeout(() => { show(false); rec = null; }, 0); }); // click 在 mouseup 之后才来
    const cancel = () => { if (!rec || rec.gone) return false; show(false); rec.gone = true; return true; };
    global.addEventListener("blur", cancel);
    return { cancel: cancel, take: () => { if (!rec) return true; const ok = rec.on; show(false); rec = null; return ok; } };
  }

  /**
   * #board-wrap animates its width/height for .28s on every layout change and
   * the canvas is 100% of it, so the element's real size arrives frame by
   * frame — not at the instant the resize event fires. The window listener
   * sampled frame 0 and never looked again: after any window resize the
   * bitmap kept the OLD size while CSS showed the new one (measured: a 1576px
   * bitmap in an 828px box — a 1.90x resample that softened every line and
   * every stone, and only healed if something happened to toggle the panel,
   * whose own rAF loop re-measures for 340ms).
   *
   * Observing the element itself covers every cause — window resize, panel
   * toggle, browser zoom — and fires once per animated frame. Assigning
   * canvas.width cannot feed back into layout here, because the canvas is
   * sized width:100%/height:100% by CSS, so there is no observer loop.
   */
  let _held = false;
  function hold(on) { _held = !!on; }
  function observeSize(canvas) {
    if (typeof ResizeObserver === "undefined" || _ro || !canvas) return;
    _ro = new ResizeObserver(function () {
      if (_held) return; // 尺寸过渡中:让浏览器拉伸旧画面,停下时 app 会按最终尺寸画一次
      resizeCanvas();
      draw();
    });
    _ro.observe(canvas);
    watchPixelRatio();
  }

  /**
   * v3.2.1:窗口拖到另一块像素比不同、CSS 尺寸相同的屏上时,元素尺寸没变,ResizeObserver
   * 不响,位图却该换像素比 —— 棋盘一直是糊的。用 resolution 媒体查询盯住当前像素比,
   * 一变就重量一次,再按新值重新盯。
   */
  function watchPixelRatio() {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(resolution: " + (window.devicePixelRatio || 1) + "dppx)");
    const onChange = function () {
      if (mq.removeEventListener) mq.removeEventListener("change", onChange);
      resizeCanvas();
      draw();
      watchPixelRatio();
    };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
  }

  function getM() {
    return _model ? _model() : null;
  }

  /**
   * Whole-pixel pitch. With the fractional values this used to return
   * (pad 70.92, step 102.44 at w=1576) every one of the 30 grid lines landed
   * off the device-pixel grid: a nominally 3.15px line rendered as two solid
   * rows flanked by two half-tone rows, so the board's entire skeleton came
   * out soft. An integer pitch puts every intersection — and therefore every
   * stone centre, star point and marker — on whole pixels; the origin is
   * recomputed from it so the board stays centred rather than drifting right.
   */
  function geometry() {
    return pitchFor(_canvas.width);
  }

  /**
   * 整数格距,给定位图宽度。抽成独立函数是因为练习棋盘也要用同一条规则 ——
   * 它此前自己算 pad = w*0.04、step = (w-2pad)/14,得到 13.44 / 22.08 两个小数,
   * 30 条线全落在半像素上,正是 v1.35 在主棋盘上修掉的那个缺陷。
   */
  function pitchFor(w) {
    const step = Math.max(1, Math.round((w - 2 * (w * 0.04)) / (SIZE - 1)));
    const pad = Math.round((w - step * (SIZE - 1)) / 2);
    return { pad, step, w };
  }

  /** Stroke widths are rounded so the half-pixel rule below is well defined. */
  function inkW(v) { return Math.max(1, Math.round(v)); }
  /**
   * A stroke straddles its path. Centred on an integer it covers half a pixel
   * either side, which the rasteriser resolves as two grey rows; centred on
   * x.5 an odd width covers whole rows. Even widths want the integer.
   */
  function crisp(v, lineW) { return inkW(lineW) % 2 ? Math.round(v) + 0.5 : Math.round(v); }

  function resizeCanvas() {
    if (!_canvas) return;
    // Measure the canvas itself, not #board-wrap: the wrap's rect includes
    // the wooden frame padding, so sizing the backing store from it left the
    // bitmap ~16px larger than the display size — a fractional downscale
    // that blurred every line and stone.
    const rect = _canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    _dpr = dpr;
    const css = Math.max(200, Math.min(rect.width, rect.height));
    const px = Math.round(css * dpr);
    if (_canvas.width !== px) {
      _canvas.width = px;
      _canvas.height = px;
    }
  }

  function cellAt(x, y) {
    const { pad, step } = geometry();
    const c = Math.round((x - pad) / step);
    const r = Math.round((y - pad) / step);
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return null;
    const px = pad + c * step;
    const py = pad + r * step;
    if (Math.hypot(x - px, y - py) > step * 0.52) return null;
    return { r, c };
  }

  function mulberry32(a) {
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sheet(w, h) {
    const cv = document.createElement("canvas");
    cv.width = w; cv.height = h || w;
    return cv;
  }

  /**
   * 子落在哪:正落在交叉点上(v14.0)。v8–v13 每颗故意偏一点,像手放的,但连成线时五颗参差不齐,
   * 看棋反而费眼。虚子、真子、朱点、圈、手数都从这里取位置。
   */
  function spot(r, c, pad, step) { return { x: pad + c * step, y: pad + r * step }; }

  function easeOutCubic(t) {
    const t1 = 1 - t;
    return 1 - t1 * t1 * t1;
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (_) {
      return false;
    }
  }

  /**
   * 落子(v6):影子先在,子从上方落到影子里 —— 有重量。v10.0:越落越快,碰到盘面的那一刻正好响
   * (audio.js 的 delay);此前越落越慢,声音又在一开头,子还悬着就先响了。自己的子已经拿在手里,
   * 只落 70ms;电脑的 220ms,好让你看见它下在哪。
   * 返回 0..1 的落定程度;减弱动效时直接落定。练习本上是画出来的(v17.5),给够看清笔在走的时间,匀着走。
   */
  function placeDur(a) { return !a || prefersReducedMotion() ? 0 : penned() ? (a.ai ? 320 : 240) : a.ai ? 220 : 70; }
  function penned() { const m = getM(); return !!m && onPaper(m.themeId); }
  /** 悔棋(v10.0):子从盘上拿起来,不是凭空消失 */
  const TAKE_MS = 160;
  function placeProgress(a) {
    if (!a || prefersReducedMotion()) return 1;
    const k = Math.max(0, Math.min(1, (performance.now() - a.t0) / placeDur(a)));
    return penned() ? k * k * (3 - 2 * k) : k * k;
  }

  /** #rrggbb toward #rrggbb by t (six-digit hex only). Used to mute a stone into its own preview. */
  function mixHex(hex, target, t) {
    const a = parseInt(hex.slice(1), 16);
    const b = parseInt(target.slice(1), 16);
    const ch = (sh) => {
      const v = Math.round((((a >> sh) & 255)) + t * ((((b >> sh) & 255)) - (((a >> sh) & 255))));
      return (v < 16 ? "0" : "") + v.toString(16);
    };
    return "#" + ch(16) + ch(8) + ch(0);
  }

  const _stamps = new Map();

  /* ---- 铅笔(v17.5)---- */
  /** 三角的重心比外接圆心低一点;字要写在重心上 */
  const TRI_DROP = 0.2;
  /** 手的起伏:几个慢正弦叠起来,−1..1 */
  function wobble(rnd) { const a = rnd() * 6.28, b = rnd() * 6.28, c = rnd() * 6.28; return (t) => Math.sin(t * 5.1 + a) * 0.5 + Math.sin(t * 11.7 + b) * 0.3 + Math.sin(t * 23 + c) * 0.2; }
  /** 一笔:f(t) 是中线,宽窄深浅随手走;起笔稍重,收笔提起来(lift 是提起的那一段) */
  function penLine(q, rnd, f, n, R, w, al, lift, progress) {
    const press = wobble(rnd), sx = wobble(rnd), sy = wobble(rnd), m = Math.max(1, Math.round(n * progress));
    let last = null;
    q.strokeStyle = "#000"; q.lineCap = q.lineJoin = "round";
    for (let k = 0; k <= m; k++) {
      const t = k / n, z = f(t), x = z[0] + sx(t * 1.6) * R * 0.012, y = z[1] + sy(t * 1.6) * R * 0.012;
      if (last) {
        const p = (0.86 + 0.16 * press(t * 2)) * Math.min(1, t / 0.03 + 0.45) * Math.min(1, (1 - t) / lift + 0.12);
        q.globalAlpha = Math.min(1, al * p); q.lineWidth = Math.max(0.7, w * R * (0.72 + 0.32 * p));
        q.beginPath(); q.moveTo(last[0], last[1]); q.lineTo(x, y); q.stroke();
      }
      last = [x, y];
    }
  }
  /** 圆圈:不太圆,绕回来多走一点点,接头错开 */
  function ringPath(rnd, R) {
    const TAU = Math.PI * 2, ph = rnd() * TAU, el = 0.018 + 0.02 * rnd(), st = -2.1 + rnd() * 0.5, drift = (rnd() - 0.4) * 0.05, turns = 1.05 + rnd() * 0.06;
    return (t) => { const a = st - t * TAU * turns, r = R * 0.965 * (1 + el * Math.sin(2 * a + ph) + 0.008 * Math.sin(3 * a + ph * 1.7)) * (1 + drift * t); return [Math.cos(a) * r, Math.sin(a) * r]; };
  }
  /** 三角:顶 → 左下 → 右下 → 回到顶,每条边有一点弧,起笔收笔差一点点 */
  function triPath(rnd, R) {
    const V = [0, 1, 2].map((k) => { const a = -Math.PI / 2 - (k * Math.PI * 2) / 3 + (rnd() - 0.5) * 0.05, z = R * 1.2 * (1 + (rnd() - 0.5) * 0.04); return [Math.cos(a) * z, R * TRI_DROP + Math.sin(a) * z]; });
    const C = [V[0], V[1], V[2], [V[0][0] + (rnd() - 0.35) * R * 0.09, V[0][1] - R * rnd() * 0.06]], bow = [0, 1, 2].map(() => (rnd() - 0.5) * R * 0.07);
    const at = (t) => {
      const u = Math.min(2.9999, t * 3), k = Math.floor(u), v = u - k, A = C[k], B = C[k + 1], dx = B[0] - A[0], dy = B[1] - A[1], b = 4 * v * (1 - v) * bow[k] / Math.hypot(dx, dy);
      return [A[0] + dx * v - dy * b, A[1] + dy * v + dx * b];
    };
    return (t) => { const a = at(Math.max(0, t - 0.013)), b = at(t), c = at(Math.min(1, t + 0.013)); return [(a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4]; };
  }
  /** 画在一张小纸上再上色:纸面高处挂得住石墨,低处露纸,压得越重露得越少 */
  function pencilled(w, h, color, seed, paint) {
    const cv = sheet(w, h), q = cv.getContext("2d", { willReadFrequently: true });
    paint(q); q.setTransform(1, 0, 0, 1, 0, 0);
    const im = q.getImageData(0, 0, w, h), D = im.data, rnd = mulberry32(977 + seed * 31), cell = Math.max(1.15, _dpr * 0.95), W = Math.ceil(w / cell) + 3, G = new Float32Array(W * (Math.ceil(h / cell) + 3));
    for (let k = 0; k < G.length; k++) G[k] = rnd();
    const c = parseInt(color.slice(1), 16);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4, a = D[k + 3] / 255;
      if (!a) continue;
      const u = x / cell, v = y / cell, i = (v | 0) * W + (u | 0), fu = u % 1, fv = v % 1;
      const n = (G[i] * (1 - fu) + G[i + 1] * fu) * (1 - fv) + (G[i + W] * (1 - fu) + G[i + W + 1] * fu) * fv;
      D[k] = c >> 16; D[k + 1] = (c >> 8) & 255; D[k + 2] = c & 255;
      D[k + 3] = 255 * Math.max(0, Math.min(1, (a * 1.42 - n * 0.8) / 0.8)) * (0.66 + 0.26 * a);
    }
    q.putImageData(im, 0, 0);
    return cv;
  }
  /** 老师的红叉:两笔,不描边不填色 */
  function paintCross(ctx, x, y, r, color) {
    const half = Math.ceil(r * 1.5), key = "cross|" + r.toFixed(1) + color + _dpr;
    let cv = _stamps.get(key);
    if (!cv) {
      const rnd = mulberry32(41);
      cv = pencilled(half * 2, half * 2, color, 7, (q) => {
        q.translate(half, half);
        for (const [a, b, c, d, k] of [[-0.86, -0.82, 0.9, 0.94, 0.08], [0.92, -0.96, -0.94, 0.86, -0.07]]) {
          penLine(q, rnd, (t) => [r * (a + (c - a) * t + k * Math.sin(Math.PI * t)), r * (b + (d - b) * t)], 48, r, 0.2, 0.95, 0.18, 1);
        }
      });
      _stamps.set(key, cv);
    }
    ctx.drawImage(cv, Math.round(x) - half, Math.round(y) - half);
  }
  /** 赢了:一道铅笔线从头划到尾,两头各出去一点。k 是划到哪了 */
  function paintStrike(ctx, a, b, step, color, k) {
    const L = Math.hypot(b.x - a.x, b.y - a.y), over = step * 0.66, ux = (b.x - a.x) / L, uy = (b.y - a.y) / L, m = Math.ceil(step * 0.9);
    const x0 = Math.round(Math.min(a.x, b.x)) - m, y0 = Math.round(Math.min(a.y, b.y)) - m, w = Math.ceil(Math.abs(b.x - a.x)) + 2 * m, h = Math.ceil(Math.abs(b.y - a.y)) + 2 * m;
    const key = ["strike", w, h, ux.toFixed(2), uy.toFixed(2), color].join("|");
    let cv = _stamps.get(key);
    if (!cv) {
      const rnd = mulberry32(59), full = L + 2 * over;
      cv = pencilled(w, h, color, 5, (q) => {
        q.translate(-x0, -y0);
        penLine(q, rnd, (t) => { const d = t * full - over, v = Math.sin(t * 2.6 + 0.4) * step * 0.035; return [a.x + ux * d - uy * v, a.y + uy * d + ux * v]; }, 200, step * STONE_R, 0.135, 0.9, 0.05, 1);
      });
      _stamps.set(key, cv);
    }
    ctx.save();
    if (k < 1) {                                       // 只露出划过的那一段
      const d = (L + 2 * over) * k - over;
      ctx.beginPath();
      ctx.moveTo(a.x - ux * step - uy * step, a.y - uy * step + ux * step); ctx.lineTo(a.x - ux * step + uy * step, a.y - uy * step - ux * step);
      ctx.lineTo(a.x + ux * d + uy * step, a.y + uy * d - ux * step); ctx.lineTo(a.x + ux * d - uy * step, a.y + uy * d + ux * step); ctx.clip();
    }
    ctx.drawImage(cv, x0, y0); ctx.restore();
  }

  // One stone, one place. The disc used to be drawn three times over — the
  // board itself, the hover preview, the 推演 variation — each carrying its own
  // radius and its own gradient stops. They drifted: v1.35 raised the board
  // stone from 0.43 to 0.46 and left the other two at 0.40, so the preview of
  // a stone was 13% smaller than the stone it previewed, small enough that the
  // grid line ran out from under it and the thing read as a smudge rather than
  // as "a stone lands here".
  //
  // opts.ghost is a preview: the same stone, muted rather than made
  // transparent. Transparency was the old approach and it could not work —
  // measured at the disc centre, a black stone at 0.38 alpha came out
  // rgb(54,42,29) on the wood board, rgb(66,86,77) on 夜 and rgb(83,68,59) on
  // 日: an olive cast that is neither of the two colours in the game, so the
  // preview could not even tell you WHICH stone was about to land. Muting each
  // gradient stop toward neutral grey keeps the hue honest on every board, and
  // an opaque disc hides the grid under it exactly as the real stone will. What
  // marks it as not-yet-placed is the missing cast shadow and the flattened
  // contrast — the two things that make a real stone sit ON the board.
  function paintStone(ctx, x, y, rr, s, themeId, opts) {
    const ghost = !!(opts && opts.ghost);
    const dpr = (opts && opts.dpr) || 1;
    const layer = (opts && opts.layer) || "all";       // "shadow" / "disc":整盘先铺影子再摆子
    const progress = opts && opts.progress != null ? opts.progress : 1;
    const th = THEMES[themeId] || THEMES.wood;
    const seed = Math.abs(Math.sin(Math.floor(x / rr / 2.17) * 12.9898 + Math.floor(y / rr / 2.17) * 78.233) * 43758.5453) % 1;
    const variant = Math.floor(seed * (Bake ? Bake.KINDS : 6)); // 哪一颗:纹理各不相同
    const kid = Math.floor(seed * 24);                 // 练习本上画的是第几种:同一种笔画不会挨着出现

    /** 铅笔(v17.5):先手三角一笔三折,后手圆圈一笔绕回来。progress < 1 时画到一半。里面垫一层纸,格线淡下去;icon 垫实 */
    const paintPencil = (g, cx, cy) => {
      const R = rr * 0.9, tri = s === "b", half = Math.ceil(rr * 1.6), rnd = mulberry32(131 * (kid + 1) + (tri ? 23 : 11)), TAU = Math.PI * 2;
      const x0 = Math.round(cx), y0 = Math.round(cy), a0 = g.globalAlpha * (ghost ? 0.42 : 1);
      const path = tri ? triPath(rnd, R) : ringPath(rnd, R);
      g.save();
      g.globalAlpha = a0 * (opts && opts.icon ? 1 : 0.55) * progress; g.fillStyle = th.paper; g.beginPath();
      if (tri) for (let k = 0; k < 3; k++) { const a = -Math.PI / 2 + (k * TAU) / 3; g[k ? "lineTo" : "moveTo"](x0 + Math.cos(a) * R * 1.16, y0 + R * TRI_DROP + Math.sin(a) * R * 1.16); }
      else g.arc(x0, y0, R * 0.95, 0, TAU);
      g.fill();
      const jx = (rnd() - 0.5) * R * 0.03, jy = (rnd() - 0.5) * R * 0.03;
      const cv = pencilled(half * 2, half * 2, tri ? th.pencilB : th.pencilW, kid, (q) => {
        q.translate(half, half);
        penLine(q, rnd, path, 132, R, 0.114, 0.81, tri ? 0.07 : 0.12, progress);
        penLine(q, rnd, (t) => { const z = path(t); return [z[0] * 0.985 + jx, z[1] * 0.985 + jy]; }, 132, R, 0.05, 0.44, 0.15, progress);   // 纸不平,笔尖会带出第二道
      });
      g.globalAlpha = a0; g.drawImage(cv, x0 - half, y0 - half); g.restore();
    };

    /** 把算好的那一张(居中,四周留了影子的地方)缩到这颗子的大小 */
    const place = (g, im, cx, cy) => {
      const h = rr * REACH;
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
      g.drawImage(im, cx - h, cy - h, h * 2, h * 2);
    };
    const held = !!(opts && opts.held);                // 拿在手里:影子散开、离得远
    const paintShadow = (g, cx, cy) => { if (Bake) place(g, Bake.shadow(held), cx, cy); };

    const paintDisc = (g, cx, cy) => {
      const disc = () => { g.beginPath(); g.arc(cx, cy, rr, 0, Math.PI * 2); };
      if (Bake) place(g, Bake.stone(s, variant), cx, cy);
      else { disc(); g.fillStyle = s === "b" ? "#26282a" : "#f4f1e9"; g.fill(); }
      if (!ghost) return;
      // 虚子:同一颗子往中性灰压一档,没有影子,一圈线收边:浅的用暗线,深的用亮线
      const mix = GHOST_MIX;
      g.save(); g.globalAlpha = mix; disc(); g.fillStyle = GHOST_GREY; g.fill(); g.restore();
      const boardLum = BOARD_LUM[themeId] != null ? BOARD_LUM[themeId] : 188, raw = s === "b" ? 40 : 240;
      g.beginPath(); g.arc(cx, cy, rr - dpr * 0.5, 0, Math.PI * 2);
      g.strokeStyle = raw + mix * (138 - raw) > boardLum ? "rgba(0,0,0,0.34)" : "rgba(255,255,255,0.26)";
      g.lineWidth = Math.max(1, dpr); g.stroke();
    };

    // 每种子只画一次,之后是贴图:渐变、模糊影、贝纹都不便宜,而一盘上同样的子有几十颗
    const stamp = (kind, paint) => {
      const cx = Math.round(x), cy = Math.round(y);
      if (typeof document === "undefined" || progress < 1) { paint(ctx, x, y); return; }
      const key = [kind, themeId, kind === "shadow" ? (held ? 1 : 0) : s, ghost ? 1 : 0, opts && opts.icon ? 1 : 0, kind === "shadow" ? 0 : kind === "pencil" ? kid : variant, rr.toFixed(2), dpr].join("|");
      let cv = _stamps.get(key);
      const half = Math.ceil(rr * 1.9) + 2;
      if (!cv) {
        cv = sheet(half * 2);
        paint(cv.getContext("2d"), half, half);
        if (_stamps.size > 160) _stamps.clear();        // 拖窗口时半径一直在变,别攒着
        _stamps.set(key, cv);
      }
      ctx.drawImage(cv, cx - half, cy - half);
    };
    if (th.style === "pencil") { if (layer !== "shadow") stamp("pencil", paintPencil); return; }
    if (!ghost && layer !== "disc") stamp("shadow", paintShadow);
    if (layer !== "shadow") stamp("disc", paintDisc);
  }

  function ensureAnimLoop() {
    if (rafId) return;
    const tick = () => {
      rafId = 0;
      let need = false;
      const m = getM();
      if (m && m.placeAnim) {
        if (performance.now() - m.placeAnim.t0 < placeDur(m.placeAnim) + 20) need = true;
        else if (m.clearPlaceAnim) m.clearPlaceAnim();
      }
      if (m && performance.now() < (m.winFlashUntil || 0)) need = true;
      if (m && m.takeAnim && performance.now() - m.takeAnim.t0 < TAKE_MS + m.takeAnim.last + 20) need = true;
      draw();
      if (need) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function boardSig(board, skip) {
    let h = 0;
    for (let r = 0; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++) {
        const s = board[r][c];
        if (s && !(skip && skip.r === r && skip.c === c)) h = (Math.imul(h, 31) + r * 15 + c + (s === "b" ? 300 : 600)) | 0;
      }
    return h;
  }

  /**
   * The whole static layer — board fill, grid, stars, coordinate
   * labels, stones — painted into ANY context at ANY size, reading no module
   * state whatsoever.
   *
   * It exists because the app had two board renderers. practice.js carried its
   * own drawBoard(): fractional pitch (pad 13.44 / step 22.08, so all 30 lines
   * sat on half-pixels — the exact defect v1.35 fixed here), a fourth stone
   * radius (0.42 against STONE_R's 0.46), flat discs with no gradient, no
   * shadow and no contrast-adaptive edge, no star points and no board at all.
   * Every refinement v1.35–v1.37 landed stopped at the dialog's edge, and the
   * gap widened with each one. 练习 (130 puzzles) and 每日 are a whole mode
   * rendered by that second painter.
   *
   * Everything the live board needs and a still position does not — the place
   * animation, hover, hint, win glow — stays in draw(). What is shared is
   * exactly what "a position on a board" means.
   *
   * opts: { board, themeId, w, pad, step, dpr, coords, skip } —— skip 是正在落下的那一颗。
   */
  /** 一个点上的一颗子。整盘与标记共用。 */
  function paintCellStone(ctx, r, c, s, o) {
    const p = spot(r, c, o.pad, o.step);
    paintStone(ctx, p.x, p.y, o.step * STONE_R, s, o.themeId, { dpr: o.dpr || 1, layer: o.layer });
  }

  /** 正在落下的那一颗:影子在原位,子从上方落下来。练习本上是一笔一笔画出来。 */
  function paintFallingStone(ctx, a, s, o) {
    const e = placeProgress(a), lift = 1 - e;
    const p = spot(a.r, a.c, o.pad, o.step), x = p.x, y = p.y, rr = o.step * STONE_R;
    if ((THEMES[o.themeId] || THEMES.wood).style === "pencil") {
      paintStone(ctx, x, y, rr, s, o.themeId, { dpr: o.dpr, progress: e });
      return;
    }
    paintLifted(ctx, x, y, rr, s, o, lift);
  }

  /** 离盘 lift 时子偏开落点多少。朱点也按它走,才印在子上(v10.0) */
  function liftShift(rr, lift) { return { x: -lift * rr * 0.16, y: -lift * rr * 0.4 }; }

  /** 离开盘面 lift(0–1)的一颗子:子往上浮、大一点,影子散开留在原处。1 = 按住时拿在手里的样子。 */
  function paintLifted(ctx, x, y, rr, s, o, lift, fade = 1) {
    ctx.save();
    ctx.globalAlpha = fade;
    if ((THEMES[o.themeId] || THEMES.wood).style === "pencil") { paintStone(ctx, x, y, rr, s, o.themeId, { dpr: o.dpr }); ctx.restore(); return; }
    for (const held of [true, false]) {
      ctx.globalAlpha = fade * (held ? lift : 1 - lift);
      if (ctx.globalAlpha > 0.01) paintStone(ctx, x, y, rr, s, o.themeId, { dpr: o.dpr, layer: "shadow", held: held });
    }
    ctx.globalAlpha = fade;
    const k = 1 + 0.09 * lift, d = liftShift(rr, lift);
    ctx.translate(x + d.x, y + d.y); ctx.scale(k, k); ctx.translate(-x, -y);
    paintStone(ctx, x, y, rr, s, o.themeId, { dpr: o.dpr, layer: "disc" });
    ctx.restore();
  }

  /** 空棋盘:底、纹、光、线、星、坐标。按「主题 × 尺寸 × 坐标」缓存一张,换局面不重画。 */
  let _bare = null, _bareKey = "", _rim = 0;
  /** 画布比板多出来的那一圈(CSS 像素,app.js 排版时定):方格纸的线一直印到纸边,不能画出去 */
  function setRim(v) { if (v !== _rim) { _rim = v; baseSig = ""; } }
  function bareBoard(o) {
    const key = [o.themeId, o.w, o.pad, o.step, o.dpr, o.coords ? 1 : 0, _rim].join("|");
    if (_bareKey !== key) {
      if (!_bare) _bare = sheet(o.w);
      _bare.width = _bare.height = o.w;
      paintBare(_bare.getContext("2d"), o);
      _bareKey = key;
    }
    return _bare;
  }

  /** 只画线、星、坐标;盘面是底下那块板 #slab(styles.css),这里是透明的 */
  function paintBare(ctx, o) {
    const { themeId, w, pad, step, dpr } = o;
    const th = THEMES[themeId] || THEMES.wood;
    const end = pad + step * (SIZE - 1);
    const hair = dpr >= 2 ? 1 : inkW(dpr);     // 2 倍屏上盘内线只用 1 个物理像素
    const ink = Math.pow(0.5 / Math.max(0.5, hair / dpr), 0.45);   // v15.1:普通屏上线宽一倍,按宽度调淡,看着一样轻
    const rule = (color, alpha, lineW, off) => {
      ctx.strokeStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = lineW; ctx.lineCap = "butt";
      ctx.beginPath();
      for (let i = 0; i < SIZE; i++) {
        const p = crisp(pad + i * step, lineW) + off;
        ctx.moveTo(pad, p); ctx.lineTo(end + lineW, p);           // 多一个线宽:四个角才合得上
        ctx.moveTo(p, pad); ctx.lineTo(p, end + lineW);
      }
      ctx.stroke(); ctx.globalAlpha = 1;
    };
    const dot = (off, k) => {
      for (const [r, c] of STARS) { ctx.beginPath(); ctx.arc(pad + c * step, pad + r * step + off, Math.max(1.8, step * 0.039) * k, 0, Math.PI * 2); ctx.fill(); }
    };
    if (th.glint) {                                           // 刻进木头里的线:暗线旁边一丝亮
      rule(th.glint, ink, hair, hair);
      ctx.fillStyle = th.glint; dot(hair, 1.04);
    }
    if (th.edge) {                                            // 方格纸:线一直印到纸边,盘边同一种蓝、粗一点
      const e = Math.ceil(_rim * dpr), bw = Math.max(1, Math.round(dpr * 1.25));
      ctx.strokeStyle = th.line; ctx.lineWidth = hair; ctx.globalAlpha = th.lineA * ink * 0.72; ctx.beginPath();
      for (let i = 0; i < SIZE; i++) {
        const p = crisp(pad + i * step, hair);
        ctx.moveTo(p, e); ctx.lineTo(p, pad); ctx.moveTo(p, end); ctx.lineTo(p, w - e);
        ctx.moveTo(e, p); ctx.lineTo(pad, p); ctx.moveTo(end, p); ctx.lineTo(w - e, p);
      }
      ctx.stroke(); ctx.globalAlpha = 0.74; ctx.strokeStyle = th.edge; ctx.lineWidth = bw;
      ctx.strokeRect(crisp(pad, bw), crisp(pad, bw), end - pad, end - pad); ctx.globalAlpha = 1;
    }
    rule(th.line, th.lineA * ink, hair, 0);
    ctx.fillStyle = th.star; dot(0, 1);
    if (o.coords) {
      ctx.save();
      ctx.fillStyle = th.edge || th.line; ctx.globalAlpha = th.edge ? 1 : 0.8;
      ctx.font = "500 " + Math.max(8, step * 0.2) + "px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      for (let i = 0; i < SIZE; i++) {
        const p = pad + i * step, k = step * 0.17;
        if (th.edge) { ctx.clearRect(p - k, pad * 0.6 - k, k * 2, k * 2); ctx.clearRect(pad * 0.6 - k, p - k, k * 2, k * 2); }   // 字下面的格线让开
        ctx.fillText(String.fromCharCode(65 + i), p, pad * 0.6);   // 字母在上边:下边是时间线
        ctx.fillText(String(SIZE - i), pad * 0.6, p);
      }
      ctx.restore();
    }
  }

  function paintPosition(ctx, opts) {
    const { board, themeId, w, pad, step } = opts;
    const o = { themeId, w, pad, step, dpr: opts.dpr || 1, coords: !!opts.coords };
    const skip = opts.skip || null;
    ctx.clearRect(0, 0, w, w);
    if (typeof document === "undefined") paintBare(ctx, o);
    else ctx.drawImage(bareBoard(o), 0, 0);
    // 先铺所有的影子再摆子:影子落在盘面上,不落在旁边那颗子身上
    for (const layer of ["shadow", "disc"]) {
      for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
        const s = board[r][c];
        if (!s || (skip && skip.r === r && skip.c === c)) continue;
        paintCellStone(ctx, r, c, s, { themeId, pad, step, dpr: o.dpr, layer });
      }
    }
  }

  /** 虚子:悬停落点、提示、复盘里更好的一手。主盘与练习盘共用。 */
  function paintHover(ctx, x, y, step, color, themeId, dpr) {
    paintStone(ctx, x, y, step * STONE_R, color === "w" ? "w" : "b", themeId, { ghost: true, dpr: dpr || 1 });
  }

  /** 朱点:「看这里」。最后一手、提示的那一手都是它。 */
  function paintDot(ctx, x, y, step, s, themeId) {
    const th = THEMES[themeId] || THEMES.wood;
    ctx.beginPath(); ctx.arc(x, y, Math.max(2.4, step * 0.068), 0, Math.PI * 2);
    ctx.fillStyle = s === "b" ? th.lastB : th.lastW; ctx.fill();
  }

  function onPaper(themeId) { return (THEMES[themeId] || THEMES.wood).style === "pencil"; }
  function textDrop(s, themeId) { return s === "b" && (THEMES[themeId] || THEMES.wood).style === "pencil" ? 0.075 : 0.02; }

  /** 子上的手数:最后一手用朱。练习本的子是空心的,字都写在纸上 */
  function numberInk(s, last, themeId) {
    if (onPaper(themeId)) return last ? THEMES.notebook.reviewMark : "rgba(38,42,52,0.9)";
    if (last) return s === "b" ? "#ff9d88" : "#b8321e";
    return s === "b" ? "rgba(255,255,255,0.94)" : "rgba(24,24,24,0.9)";
  }

  /** Shared keyboard focus cursor (used by both main board and practice board). */
  function paintCursor(ctx, x, y, step, themeId) {
    const th = THEMES[themeId] || THEMES.wood;
    const s2 = Math.max(6, step * 0.38);
    ctx.save();
    ctx.strokeStyle = th.hint || "rgba(40,110,180,0.75)";
    ctx.lineWidth = Math.max(2, step * 0.08);
    ctx.lineJoin = "round";
    ctx.strokeRect(x - s2, y - s2, s2 * 2, s2 * 2);
    ctx.restore();
  }

  function draw() {
    const m = getM();
    if (!m || !_ctx || !_canvas) return;
    const board = m.board;
    const history = m.history;
    const viewIndex = m.viewIndex;
    const themeId = m.themeId;
    const winLine = m.winLine;
    const ctx = _ctx;
    const { pad, step, w } = geometry();
    const th = THEMES[themeId] || THEMES.wood;
    const at = (p) => spot(p.r, p.c, pad, step);

    if (!baseCanvas) {
      baseCanvas = document.createElement("canvas");
      baseCtx = baseCanvas.getContext("2d");
    }
    if (baseCanvas.width !== w) {
      baseCanvas.width = w;
      baseCanvas.height = w;
      baseSig = "";
    }
    // While the place animation runs the animated stone lives in the base,
    // so keep repainting it; otherwise repaint only on real changes.
    // v3.0:落子动画只画那一子。此前动画期间每一帧都整盘重画(底色、网格、全部棋子的
    // 渐变与阴影),只为让新子从 0.88 放大到 1。现在静态层缓存的是「除了新子的整盘」,
    // 新子单独画在上面。
    const pa = m.placeAnim;
    const anim = pa && board[pa.r] && board[pa.r][pa.c] ? pa : null;
    // 签名不含正在落下的那一子:动画期间的静态层就是落子前的那一盘,本来就缓存着,
    // 点下去的那一帧不用重画整盘,只画一颗子;动画结束时把它并进静态层,画一次。
    const sig = themeId + "|" + (m.coords ? 1 : 0) + "|" + boardSig(board, anim);
    if (sig !== baseSig) {
      paintPosition(baseCtx, {
        board: board, themeId: themeId, w: w, pad: pad, step: step,
        dpr: _dpr, coords: !!m.coords, skip: anim,
      });
      baseSig = sig;
      basePaints += 1;
    }

    ctx.clearRect(0, 0, w, w);
    ctx.drawImage(baseCanvas, 0, 0);
    if (anim) {
      paintFallingStone(ctx, anim, board[anim.r][anim.c], { themeId: themeId, pad: pad, step: step, dpr: _dpr });
    }
    const ta = m.takeAnim;
    if (ta && !prefersReducedMotion()) {
      for (const q of ta.stones) {
        const k = Math.max(0, (performance.now() - ta.t0 - (q.d || 0)) / TAKE_MS);
        if (k >= 1 || board[q.r][q.c]) continue;
        const p = at(q);
        paintLifted(ctx, p.x, p.y, step * STONE_R, q.s, { themeId: themeId, dpr: _dpr }, easeOutCubic(k), 1 - k * k);
      }
    }

    // 禁手点(连珠,黑到手时)。落子前就画出来,规则才是能看见的东西,而不是走
    // 下去才弹出来的一句话。
    //
    // 形状是**空心方框**,不是叉 —— 叉这个形状已经有主了:练习本主题的星位画的
    // 正是同尺寸的叉(见 paintPosition 那一支)。截图里两者并排,只有颜色不同;
    // 而星位就在 (3,3)…(11,11) 九个点上,禁手点完全可能正落在其中一个上,那时
    // 会是两个叉叠在一起。一个形状只该有一个意思,所以换形状,不是换颜色。
    // 方框在四套主题里都没人用:圆点是星位、细圆环是最后一手、虚线圆是提示、
    // 虚线菱形是分析、三角与圆是练习本的棋子。描边而不是填充,是因为它是注记
    // 不是棋子 —— 与提示、分析同一个语域。
    const forbidden = m.forbidden;
    if (forbidden && forbidden.length) {
      ctx.save();
      ctx.strokeStyle = th.forbid || "rgba(150,58,44,0.5)";
      const lw = Math.max(1, step * 0.05);
      ctx.lineWidth = lw;
      ctx.lineJoin = "miter";
      const s2 = Math.max(2.5, step * 0.15);
      for (const p of forbidden) {
        if (board[p.r][p.c]) continue;
        const x = crisp(pad + p.c * step, lw);
        const y = crisp(pad + p.r * step, lw);
        ctx.strokeRect(x - s2, y - s2, s2 * 2, s2 * 2);
      }
      ctx.restore();
    }

    // v5.0:悬停连珠禁手点时柔光高亮构禁的两条三 / 两条四 / 长连线,直观解释禁手成因
    const hf = m.hoverForbid;
    if (hf && hf.lines && hf.lines.length) {
      ctx.save();
      ctx.strokeStyle = th.forbid || "rgba(150,58,44,0.65)";
      ctx.lineCap = "round";
      ctx.lineWidth = Math.max(2, step * 0.11);
      ctx.globalAlpha = 0.5;
      for (const ln of hf.lines) {
        if (!ln || ln.length < 2) continue;
        const a = ln[0], b = ln[ln.length - 1];
        ctx.beginPath();
        ctx.moveTo(pad + a.c * step, pad + a.r * step);
        ctx.lineTo(pad + b.c * step, pad + b.r * step);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const lw2 = Math.max(1.5, step * 0.075);
      ctx.lineWidth = lw2;
      const s2 = Math.max(3, step * 0.18);
      const hx = crisp(pad + hf.c * step, lw2);
      const hy = crisp(pad + hf.r * step, lw2);
      ctx.strokeRect(hx - s2, hy - s2, s2 * 2, s2 * 2);
      ctx.restore();
    }

    const sb = m.sandbox && m.sandbox.moves && m.sandbox.moves.length ? m.sandbox : null;
    const activeLimit = sb ? sb.fromPly : viewIndex;

    // Hover ghost (next stone preview)
    const hover = m.hover;
    const sbHit = (r, c) => !!(sb && sb.moves.some((x) => x.r === r && x.c === c));
    const lifted = m.lifted;
    if (lifted && !board[lifted.r][lifted.c] && !sbHit(lifted.r, lifted.c)) {
      const p = at(lifted);
      paintLifted(ctx, p.x, p.y, step * STONE_R, lifted.color, { themeId: themeId, dpr: _dpr }, 1);
    } else if (hover && !(m.takeAnim && performance.now() - m.takeAnim.t0 < TAKE_MS && m.takeAnim.stones.some((q) => q.r === hover.r && q.c === hover.c)) && hover.r >= 0 && hover.c >= 0 && !board[hover.r][hover.c] && !sbHit(hover.r, hover.c)) {
      const p = at(hover);
      paintHover(ctx, p.x, p.y, step, hover.color, themeId, _dpr);
    }

    const paper = onPaper(themeId);                  // 练习本:这一笔画完才点;赢了的那一盘有线划过去,不再点
    if (!m.moveNums && !sb && viewIndex > 0 && history[viewIndex - 1] && !(paper && (anim || (winLine && winLine.length)))) {
      const last = history[viewIndex - 1];
      const p = at(last);
      const falling = anim && anim.r === last.r && anim.c === last.c;
      const d = liftShift(step * STONE_R, falling ? 1 - placeProgress(anim) : 0);
      paintDot(ctx, p.x + d.x, p.y + d.y, step, board[last.r][last.c], themeId);
    }

    // v4.0:盘上试下分支 —— 实体棋子 + 细提示色外环 + 1,2,3… 编号,一眼区分原谱与试下
    if (sb) {
      ctx.save();
      const ringColor = th.hint || "rgba(40,110,180,0.85)";
      const rr = step * STONE_R;
      const ringW = Math.max(1.4, step * 0.055);
      for (let k = 0; k < sb.moves.length; k++) {
        const mv = sb.moves[k];
        if (board[mv.r] && board[mv.r][mv.c]) continue;
        paintCellStone(ctx, mv.r, mv.c, mv.color, { themeId, pad, step, dpr: _dpr });
        const { x, y } = at(mv);
        const isLast = k === sb.moves.length - 1;
        ctx.beginPath();
        ctx.arc(x, y, rr + ringW * 0.45, 0, Math.PI * 2);
        ctx.strokeStyle = ringColor;
        ctx.globalAlpha = isLast ? 0.9 : 0.45;
        ctx.lineWidth = ringW;
        if (!paper) ctx.stroke();                     // 练习本:圆圈外面再套圈会看成别的,有手数就够了
        ctx.globalAlpha = 1;
        const num = k + 1;
        const fs = Math.max(9, Math.round(step * (num >= 10 ? 0.31 : 0.35)));
        ctx.font = (isLast ? "700 " : "600 ") + fs + "px -apple-system, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = numberInk(mv.color, isLast, themeId);
        ctx.fillText(String(num), x, y + step * textDrop(mv.color, themeId));
      }
      ctx.restore();
    }

    // 键盘游标(v1.63):棋盘有焦点时方向键移动的那个交叉点。方角框比禁手的小方框
    // 大一圈、实线、用提示色 —— 四套主题里这个尺寸的方框没人用,与禁手不混。
    const cursor = m.cursor;
    if (cursor && cursor.r >= 0 && cursor.c >= 0) {
      paintCursor(ctx, pad + cursor.c * step, pad + cursor.r * step, step, themeId);
    }

    // Hint marker (suggested move, not placed)
    const hint = m.hint;
    if (hint && hint.r >= 0 && hint.c >= 0 && !board[hint.r][hint.c]) {
      // v6:提示就是一颗带朱点的虚子 —— 「这里可以下这一颗」,不再是虚线圈加十字
      const col = viewIndex % 2 === 0 ? "b" : "w";
      const { x, y } = at(hint);
      paintHover(ctx, x, y, step, col, themeId, _dpr);
      paintDot(ctx, x, y, step, col, themeId);
    }

    // v3.3 复盘标记:让棋盘自己说「哪里」(坐标默认关,此前解释只能靠字母数字)。
    //   细线  对手借红圈那一点连起来的威胁(两端),朱砂,从棋子下面穿过去,只在子与子之间露出来
    //   红圈  对手接下来的落点:朱砂空心环。练习本的后手就是圆圈,那里改成老师的红叉(v17.5)
    //   虚子   本该下的那一颗(v6;此前是蓝绿色圆点),小一圈、没有影子;只是「可再看」时更淡
    const rm = m.reviewMarks;
    if (rm) {
      const vermilion = th.reviewMark || "#8b2514";
      const px = (p) => at(p).x, py = (p) => at(p).y;
      ctx.save();
      if (rm.line && rm.line.length === 2) {
        ctx.globalCompositeOperation = "destination-over"; // 从子的下面走(v14.0);压在子上又暗又脏
        ctx.globalAlpha = 0.7;
        ctx.strokeStyle = vermilion;
        ctx.lineWidth = Math.max(1.4 * _dpr, step * 0.03); // v17.4:看得见就够,不抢棋子
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px(rm.line[0]), py(rm.line[0]));
        ctx.lineTo(px(rm.line[1]), py(rm.line[1]));
        ctx.stroke();
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = 1;
      }
      if (rm.punish && !board[rm.punish.r][rm.punish.c] && !(rm.best && rm.best.r === rm.punish.r && rm.best.c === rm.punish.c)) {
        if (paper) paintCross(ctx, px(rm.punish), py(rm.punish), step * 0.27, vermilion);
        else {
          ctx.strokeStyle = vermilion;
          ctx.lineWidth = Math.max(1.4 * _dpr, step * 0.034);
          ctx.beginPath();
          ctx.arc(px(rm.punish), py(rm.punish), Math.max(4, step * 0.3), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      if (rm.best && !board[rm.best.r][rm.best.c]) {
        const col = viewIndex % 2 === 1 ? "b" : "w";
        ctx.globalAlpha = rm.firm ? 0.92 : 0.6;
        paintHover(ctx, px(rm.best), py(rm.best), step * 0.78, col, themeId, _dpr);
        ctx.globalAlpha = 1;
        if (rm.punish && rm.punish.r === rm.best.r && rm.punish.c === rm.best.c) {
          if (paper) paintCross(ctx, px(rm.best) + step * 0.36, py(rm.best) - step * 0.34, step * 0.14, vermilion);   // 同一点:叉批在右上角
          else {
            ctx.strokeStyle = vermilion; ctx.lineWidth = Math.max(1.6, step * 0.045);
            ctx.beginPath(); ctx.arc(px(rm.best), py(rm.best), step * STONE_R, 0, Math.PI * 2); ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    // v4.0:复盘/回看手数标注画在复盘细线之上,避免细线横穿数字(默认关闭,M 键或复盘卡「手数」切换)
    if (m.moveNums && activeLimit > 0) {
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const lastIdx = activeLimit - 1;
      for (let i = 0; i < activeLimit && i < history.length; i++) {
        const mv = history[i];
        const s = board[mv.r] && board[mv.r][mv.c];
        if (!s) continue;
        const { x, y } = at(mv);
        const num = i + 1;
        const fs = Math.max(9, Math.round(step * (num >= 100 ? 0.27 : num >= 10 ? 0.31 : 0.35)));
        const isLast = !sb && i === lastIdx;
        ctx.font = (isLast ? "700 " : "600 ") + fs + "px -apple-system, system-ui, sans-serif";
        ctx.fillStyle = numberInk(s, isLast, themeId);
        ctx.fillText(String(num), x, y + step * textDrop(s, themeId));
      }
      ctx.restore();
    }

    // Principal-variation preview (推演): translucent numbered ghost stones
    const variation = m.variation;
    if (variation && variation.length) {
      ctx.save();
      const rr = step * STONE_R;
      const fontPx = Math.round(step * 0.34);
      for (const v of variation) {
        if (board[v.r] && board[v.r][v.c]) continue; // occupied — skip
        const { x, y } = at(v);
        ctx.globalAlpha = 1;
        paintStone(ctx, x, y, rr, v.color, themeId, { ghost: true, dpr: _dpr });
        // move number
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = numberInk(v.color, false, themeId);
        ctx.font = "600 " + fontPx + "px -apple-system, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(v.n), x, y + step * textDrop(v.color, themeId));
      }
      ctx.restore();
    }

    if (winLine && winLine.length) {
      // 赢的那一刻(v3.0;v12.0 改):其余的子退后,五颗子一颗接一颗浮出来(每颗隔 90ms)并各点一粒朱点,
      // 700–1000ms 其余的子回来,只剩五粒朱点;结果在这之后才进来(app.js WIN_BEAT_MS)。
      // 输了也是这五颗,不另作声张。尊重减弱动效:直接是最后的样子。
      const T = WIN_MOMENT_MS, start = (m.winFlashUntil || 0) - T;
      const el = prefersReducedMotion() ? T : Math.max(0, Math.min(T, performance.now() - start));
      const veil = el < 300 ? el / 300 : el < 700 ? 1 : Math.max(0, 1 - (el - 700) / 300);
      ctx.save();
      if (veil > 0) {
        ctx.clearRect(0, 0, w, w);
        ctx.globalAlpha = 1 - 0.6 * easeOutCubic(veil);
        ctx.drawImage(baseCanvas, 0, 0);
      }
      winLine.forEach((p, i) => {
        const k = paper ? 1 : Math.max(0, Math.min(1, (el - 150 - i * 90) / 160)), s = board[p.r][p.c], q = at(p);
        if (veil > 0 && s) {
          ctx.globalAlpha = Math.max(k, 1 - veil);
          paintCellStone(ctx, p.r, p.c, s, { themeId: themeId, pad: pad, step: step, dpr: _dpr });
        }
        if (k > 0 && !m.moveNums && !paper) { ctx.globalAlpha = easeOutCubic(k); paintDot(ctx, q.x, q.y, step, s, themeId); }
      });
      // 练习本:小时候那样,一道铅笔线划过去(v17.5)
      if (paper && !m.moveNums) {
        const k = Math.max(0, Math.min(1, (el - STRIKE.at) / STRIKE.dur)), ends = [winLine[0], winLine[winLine.length - 1]].map(at);
        ctx.globalAlpha = 1;
        if (k > 0) paintStrike(ctx, ends[0], ends[1], step, th.pencil, 1 - Math.pow(1 - k, 2));
      }
      ctx.restore();
    }
  }

  global.GobanDraw = {
    prefersReducedMotion: prefersReducedMotion,
    THEMES: THEMES,
    STARS: STARS,
    /** Exported so the regression gate can measure against the real value
     *  instead of restating 0.46 and passing whatever draw.js drifts to. */
    STONE_R: STONE_R,
    /** 无状态静态层画家。练习/每日的棋盘走的是这一个,而不是自己再写一份 —— 
     *  第二份画家正是 v1.35–v1.37 的每一次改进都停在弹层边缘的原因。 */
    paintPosition: paintPosition,
    /** 一颗棋子。虚影(ghost)与真子共用,见 paintStone 的注释。 */
    paintStone: paintStone,
    /** 悬停落点虚影与键盘游标:主盘与练习盘共用。 */
    paintHover: paintHover,
    paintCursor: paintCursor,
    /** 整数格距:同一条规则给两块棋盘用,否则又会各算各的。 */
    pitchFor: pitchFor,
    attach: attach,
    /** 子的实际落点(见 spot):标记要跟着子走,别自己按格距算 */
    spot: spot,
    paintFittings: paintFittings,
    onMaterial: (fn) => { _onMaterial = fn; },
    pressable: pressable,
    /** 这一子多久碰到盘面(毫秒):落子声按它推后(v10.0) */
    placeDur: placeDur,
    STRIKE: STRIKE, paintThumb, paintDot,
    setRim: setRim,
    numberInk: numberInk,
    textDrop: textDrop,
    paintLifted: paintLifted,
    geometry: geometry,
    resizeCanvas: resizeCanvas,
    hold: hold,
    cellAt: cellAt,
    draw: draw,
    ensureAnimLoop: ensureAnimLoop,
    /** 静态层累计重画次数(闸门用) */
    basePaints: () => basePaints,
    WIN_MOMENT_MS: WIN_MOMENT_MS,
  };
})(typeof window !== "undefined" ? window : globalThis);
