/**
 * Canvas board rendering (themes + paint).
 * Model via attach(canvas, ctx, modelFn):
 *   board, history, viewIndex, themeId, placeAnim, winLine, winFlashUntil,
 *   clearPlaceAnim, hover {r,c,color}|null, hint {r,c}|null,
 *   reviewMarks {best,punish,line,firm}|null (v3.3)
 */
(function (global) {
  const SIZE = (global.GobanCore && global.GobanCore.SIZE) || 15;

  /** Rendered board luminance per theme, measured off the painted base.
   *  Drives how much edge a stone needs to keep its silhouette. */
  const BOARD_LUM = { wood: 188, night: 66, day: 207 };

  /** Stone radius as a fraction of the grid pitch. THE radius — see paintStone. */
  const STONE_R = 0.46;
  /** A preview stone is the real stone muted toward neutral grey by this much.
   *  Not made transparent: see paintStone. */
  const GHOST_GREY = "#8a8a8a";
  const GHOST_MIX = 0.42;

  const STARS = [
    [3, 3], [3, 7], [3, 11],
    [7, 3], [7, 7], [7, 11],
    [11, 3], [11, 7], [11, 11],
  ];

  const THEMES = {
    wood: {
      boardTop: "#debb86", boardMid: "#d3ad75", boardBot: "#c59c62",
      line: "#2b1d0e", star: "#2b1d0e",
      style: "stone",
      lastB: "#e2603f",
      lastW: "#c23f22",
      hint: "rgba(60, 34, 12, 0.85)",
      forbid: "rgba(122, 38, 24, 0.85)",
      reviewMark: "#8f2811",
    },
    night: {
      // v3.3:夜盘往「深而静」调 —— 饱和度降一档(色度 21 → 16)、上下的明暗差收窄
      // (亮度 46→25 改为 40→30)。旧的右下角只有 25,黑子在那里几乎化进盘里;
      // 现在整盘更均匀,黑子在哪个角都立得住。线和星位跟着收一点,不再是亮薄荷色
      boardTop: "#3d4b55", boardMid: "#36434c", boardBot: "#2f3a43",
      line: "#8ba0ab", star: "#a9bcc6",
      style: "stone",
      lastB: "#e87456",
      lastW: "#c23f22",
      hint: "rgba(206, 222, 230, 0.85)",
      forbid: "rgba(240, 138, 122, 0.95)",
      reviewMark: "#e8776a",
    },
    day: {
      boardTop: "#eed9b0", boardMid: "#e6cd9f", boardBot: "#d9bd8a",
      line: "#6b5344", star: "#6b5344",
      style: "stone",
      lastB: "#e2603f",
      lastW: "#c23f22",
      hint: "rgba(74, 52, 30, 0.85)",
      forbid: "rgba(160, 58, 36, 0.85)",
      reviewMark: "#a6321e",
    },
    /* 练习本:方格纸上用铅笔画的子 —— 黑子涂满,白子只勾一圈 */
    notebook: {
      style: "pencil",
      paper: "#fbfaf5", grid: "#cfdcea", margin: "#e6a9a4",
      line: "#5b6779", star: "#5b6779",
      pencil: "#2b3342", pencilB: "#2b3342", pencilW: "#3a4456",
      lastB: "#ff8a6e", lastW: "#c0392b",
      hint: "rgba(39, 76, 118, 0.9)",
      forbid: "rgba(176, 48, 34, 0.9)",
      reviewMark: "#b03022",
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
  let baseSig = "";
  /** 静态层重画了几次(闸门 S20 量「落子动画不再整盘重画」用) */
  let basePaints = 0;

  function attach(canvas, ctx, modelFn) {
    _canvas = canvas;
    _ctx = ctx;
    _model = modelFn;
    observeSize(canvas);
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
    const step = Math.max(1, Math.round((w - 2 * (w * 0.045)) / (SIZE - 1)));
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
   * 盘面的木纹(v6):柾目 —— 竖直的年轮,从一边的密到另一边的疏,整块板只画一次,不平铺,所以不重复。
   * v1.66 撤掉木纹是因为图案和格线抢眼;这里每一道都淡(alpha ≤ 0.1),又和竖线同向,格线仍是最重的。
   * 种子固定:同一套主题每次画出来一样。
   */
  const _planks = {};
  function plank(id) {
    if (_planks[id]) return _planks[id];
    const N = 1200, rnd = mulberry32(id === "day" ? 77 : 41);
    const cv = sheet(N), g = cv.getContext("2d");
    const tone = id === "day" ? "150,104,44" : id === "night" ? "8,14,20" : "104,62,20";
    const k0 = id === "night" ? 0.9 : id === "day" ? 0.8 : 1;
    for (let x = -10; x < N + 10;) {
      const k = Math.max(0, x / N), amp = 1 + 4 * k, ph = rnd();
      g.strokeStyle = "rgba(" + tone + "," + ((0.03 + rnd() * 0.075) * k0).toFixed(3) + ")";
      g.lineWidth = 0.9 + rnd() * (1.8 + 3 * k);
      g.beginPath();
      for (let y = 0; y <= N; y += 30) {
        const xx = x + Math.sin(y / 520 + ph) * amp + Math.sin(y / 190 + x / 300) * amp * 0.25;
        if (y) g.lineTo(xx, y); else g.moveTo(xx, y);
      }
      g.stroke();
      x += 4 + 13 * k + rnd() * (4 + 7 * k);
    }
    g.lineWidth = 0.7;                       // 导管:细短的竖丝
    for (let i = 0; i < 5200; i++) {
      g.strokeStyle = "rgba(" + tone + "," + (0.02 + rnd() * 0.045).toFixed(3) + ")";
      const a = rnd() * N, b = rnd() * N;
      g.beginPath(); g.moveTo(a, b); g.lineTo(a + rnd() - 0.5, b + 8 + rnd() * 34); g.stroke();
    }
    return (_planks[id] = cv);
  }

  /** 灯在左上:盘面从左上亮到右下沉,上沿一道倒角的光。 */
  function paintLight(ctx, themeId, w, dpr) {
    const night = themeId === "night";
    const lg = ctx.createLinearGradient(w * 0.1, 0, w * 0.75, w);
    lg.addColorStop(0, "rgba(255,246,222," + (night ? 0.07 : 0.19) + ")");
    lg.addColorStop(0.5, "rgba(255,246,222,0)");
    lg.addColorStop(0.5, "rgba(30,14,0,0)");
    lg.addColorStop(1, "rgba(30,14,0,0.13)");
    ctx.fillStyle = lg; ctx.fillRect(0, 0, w, w);
    ctx.fillStyle = "rgba(255,248,230," + (night ? 0.16 : 0.42) + ")";
    ctx.fillRect(0, 0, w, Math.max(1, dpr));
  }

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
   * 落子(v6):影子先在,子从上方落到影子里 —— 有重量。自己的子 120ms,电脑的 260ms,好让你看见它下在哪。
   * 返回 0..1 的落定程度;减弱动效时直接落定。练习本上是一笔画出来的,用同一个进度。
   */
  function placeDur(a) { return a && a.ai ? 260 : 120; }
  function placeProgress(a) {
    if (!a || prefersReducedMotion()) return 1;
    return easeOutCubic(Math.max(0, Math.min(1, (performance.now() - a.t0) / placeDur(a))));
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
    const seed = Math.abs(Math.sin(Math.round(x / rr) * 12.9898 + Math.round(y / rr) * 78.233) * 43758.5453) % 1;
    const variant = Math.floor(seed * 6);              // 贝纹 / 笔触的方向,六种轮着用

    const paintPencil = (g, cx, cy) => {
      const r0 = rr * 0.86, rnd = mulberry32(911 + variant * 97 + (s === "b" ? 7 : 0));
      const ink = s === "b" ? th.pencilB : th.pencilW;
      // 手画的圈:半径随角度轻轻起伏,收笔越过起笔一点
      const loop = (rad, wob, from, sweep) => {
        const p1 = rnd() * 6.28, p2 = rnd() * 6.28;
        g.beginPath();
        for (let a = 0; a <= sweep; a += 0.12) {
          const q = rad * (1 + wob * (Math.sin(a * 2 + p1) + 0.6 * Math.sin(a * 3 + p2)));
          const px = cx + Math.cos(from + a) * q, py = cy + Math.sin(from + a) * q;
          if (a) g.lineTo(px, py); else g.moveTo(px, py);
        }
      };
      g.save();
      if (ghost) g.globalAlpha *= 0.42;
      g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = ink;
      loop(r0, 0.012, 0, 6.3);
      g.fillStyle = th.paper; g.fill();                 // 盖住底下的格线
      if (s === "b") {
        g.save();
        loop(r0 * 0.985, 0.012, 0, 6.3); g.clip();
        g.globalAlpha *= 0.8 * progress; g.fillStyle = ink; g.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
        g.globalAlpha = ghost ? 0.3 : 0.55;             // 涂的方向:一排斜线,压在底色上
        g.translate(cx, cy); g.rotate(-0.85 + variant * 0.07);
        g.lineWidth = Math.max(1, rr * 0.13);
        for (let d = -rr; d <= -rr + 2 * rr * progress; d += rr * 0.17) {
          g.beginPath(); g.moveTo(-rr, d + (rnd() - 0.5) * rr * 0.08); g.lineTo(rr, d + (rnd() - 0.5) * rr * 0.08); g.stroke();
        }
        g.restore();
      }
      g.lineWidth = Math.max(1.2 * dpr, rr * 0.105);
      loop(r0, 0.014, -2.2 + variant * 0.2, 6.6 * progress); g.stroke();
      g.globalAlpha *= 0.55; g.lineWidth = Math.max(dpr * 0.8, rr * 0.055);
      loop(r0 * 0.985, 0.022, -1.2 + variant * 0.3, 6.1 * progress); g.stroke();
      g.restore();
    };

    const paintShadow = (g, cx, cy) => {
      // 两层影:贴着子脚的一圈(接触),和顺着光往右下拖的一片(投影)
      g.save();
      g.fillStyle = "#222";
      g.beginPath(); g.arc(cx, cy, rr * 0.97, 0, Math.PI * 2);
      g.shadowColor = "rgba(20,10,0," + (themeId === "night" ? 0.5 : 0.36) + ")";
      g.shadowBlur = rr * 0.5; g.shadowOffsetX = rr * 0.12; g.shadowOffsetY = rr * 0.24;
      g.fill();
      g.shadowColor = "rgba(20,10,0,0.5)";
      g.shadowBlur = rr * 0.12; g.shadowOffsetX = rr * 0.02; g.shadowOffsetY = rr * 0.06;
      g.fill();
      g.restore();
    };

    const paintDisc = (g, cx, cy) => {
      // 夜盘的黑虚子要再浅一档:按同一个比例混出来,正好和盘面一样亮(闸门 S)
      const mix = themeId === "night" && s === "b" ? 0.56 : GHOST_MIX;
      const mute = ghost ? (c) => mixHex(c, GHOST_GREY, mix) : (c) => c;
      const disc = () => { g.beginPath(); g.arc(cx, cy, rr, 0, Math.PI * 2); };
      // 黑子是哑光的那智黑石,从亮到暗一片慢坡;白子是蛤碁石,暖白,边缘厚处发灰
      const body = g.createRadialGradient(cx - rr * 0.34, cy - rr * 0.42, rr * 0.05, cx - rr * 0.05, cy - rr * 0.06, rr * 1.12);
      const stops = s === "b"
        ? [[0, "#565a5b"], [0.32, "#3a3d3f"], [0.66, "#222426"], [0.9, "#141516"], [1, "#0c0d0e"]]
        : [[0, "#fffefa"], [0.45, "#f7f4ec"], [0.78, "#e9e5da"], [0.95, "#d3cec0"], [1, "#c2bcac"]];
      for (const [k, c] of stops) body.addColorStop(k, mute(c));
      disc(); g.fillStyle = body; g.fill();
      if (!ghost && s === "w" && rr > 9) {
        // 贝纹:每颗方向不同,近看才有
        g.save(); disc(); g.clip(); g.translate(cx, cy); g.rotate((variant / 6) * Math.PI);
        g.strokeStyle = "rgba(150,128,88,0.085)"; g.lineWidth = Math.max(0.6, rr * 0.028);
        for (let k = -5; k <= 5; k++) {
          const yy = k * rr * 0.19;
          g.beginPath(); g.moveTo(-rr, yy + rr * 0.1); g.quadraticCurveTo(0, yy - rr * 0.1, rr, yy + rr * 0.1); g.stroke();
        }
        g.restore();
      }
      // 轮廓:子与盘的亮度越接近,边越要自己立住(闸门 S8)。白子靠一丝暗线,黑子靠绕满一圈的反光。
      const boardLum = BOARD_LUM[themeId] != null ? BOARD_LUM[themeId] : 188;
      const raw = s === "b" ? 24 : 244;
      const stoneLum = ghost ? raw + mix * (138 - raw) : raw;
      const need = Math.max(0, 1 - Math.abs(stoneLum - boardLum) / 255 / 0.62);
      if (s === "w") {
        g.beginPath(); g.arc(cx, cy, rr - 0.25 * dpr, 0, Math.PI * 2);
        g.strokeStyle = "rgba(60,48,30," + (0.05 + 0.34 * need).toFixed(3) + ")";
        g.lineWidth = Math.max(1, dpr * 0.6); g.stroke();
      } else if (need > 0.02) {
        const rim = g.createLinearGradient(cx - rr, cy - rr, cx + rr, cy + rr);
        rim.addColorStop(0, "rgba(206,222,230," + (0.72 * need).toFixed(3) + ")");
        rim.addColorStop(0.5, "rgba(206,222,230," + (0.5 * need).toFixed(3) + ")");
        rim.addColorStop(1, "rgba(206,222,230," + (0.44 * need).toFixed(3) + ")");
        g.beginPath(); g.arc(cx, cy, rr - 0.75, 0, Math.PI * 2);
        g.strokeStyle = rim; g.lineWidth = Math.max(1.5, 1.25 * dpr); g.stroke();
      }
      if (ghost) {
        // 虚影没有影子托着,靠一圈线收边:浅的用暗线,深的用亮线
        g.beginPath(); g.arc(cx, cy, rr - dpr * 0.5, 0, Math.PI * 2);
        g.strokeStyle = stoneLum > boardLum ? "rgba(0,0,0,0.34)" : "rgba(255,255,255,0.26)";
        g.lineWidth = Math.max(1, dpr); g.stroke();
      } else {
        const hl = g.createRadialGradient(cx - rr * 0.36, cy - rr * 0.46, 0, cx - rr * 0.36, cy - rr * 0.46, rr * 0.62);
        hl.addColorStop(0, s === "b" ? "rgba(235,240,240,0.13)" : "rgba(255,255,255,0.75)");
        hl.addColorStop(1, "rgba(255,255,255,0)");
        disc(); g.fillStyle = hl; g.fill();
      }
    };

    // 每种子只画一次,之后是贴图:渐变、模糊影、贝纹都不便宜,而一盘上同样的子有几十颗
    const stamp = (kind, paint) => {
      const cx = Math.round(x), cy = Math.round(y);
      if (typeof document === "undefined" || progress < 1) { paint(ctx, x, y); return; }
      const key = [kind, themeId, s, ghost ? 1 : 0, kind === "shadow" ? 0 : variant, rr.toFixed(2), dpr].join("|");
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
    paintStone(ctx, o.pad + c * o.step, o.pad + r * o.step, o.step * STONE_R, s, o.themeId, { dpr: o.dpr || 1, layer: o.layer });
  }

  /** 正在落下的那一颗:影子在原位,子从上方落下来。练习本上是一笔一笔画出来。 */
  function paintFallingStone(ctx, a, s, o) {
    const e = placeProgress(a), lift = 1 - e;
    const x = o.pad + a.c * o.step, y = o.pad + a.r * o.step, rr = o.step * STONE_R;
    if ((THEMES[o.themeId] || THEMES.wood).style === "pencil") {
      paintStone(ctx, x, y, rr, s, o.themeId, { dpr: o.dpr, progress: e });
      return;
    }
    ctx.save();
    ctx.globalAlpha = 0.55 + 0.45 * e;
    paintStone(ctx, x, y, rr, s, o.themeId, { dpr: o.dpr, layer: "shadow" });
    ctx.globalAlpha = 1;
    const k = 1 + 0.09 * lift;
    ctx.translate(x - lift * rr * 0.16, y - lift * rr * 0.55); ctx.scale(k, k); ctx.translate(-x, -y);
    paintStone(ctx, x, y, rr, s, o.themeId, { dpr: o.dpr, layer: "disc" });
    ctx.restore();
  }

  /** 空棋盘:底、纹、光、线、星、坐标。按「主题 × 尺寸 × 坐标」缓存一张,换局面不重画。 */
  let _bare = null, _bareKey = "";
  function bareBoard(o) {
    const key = [o.themeId, o.w, o.pad, o.step, o.dpr, o.coords ? 1 : 0].join("|");
    if (_bareKey !== key) {
      if (!_bare) _bare = sheet(o.w);
      _bare.width = _bare.height = o.w;
      paintBare(_bare.getContext("2d"), o);
      _bareKey = key;
    }
    return _bare;
  }

  function paintBare(ctx, o) {
    const { themeId, w, pad, step, dpr } = o;
    const th = THEMES[themeId] || THEMES.wood;
    const end = pad + step * (SIZE - 1);
    const hair = dpr >= 2 ? 1 : inkW(dpr);     // 2 倍屏上盘内线只用 1 个物理像素
    const edgeW = inkW(dpr >= 2 ? 2 : dpr);
    const rule = (color, alpha, lineW, from, to, n0, n1) => {
      ctx.strokeStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = lineW; ctx.lineCap = "butt";
      ctx.beginPath();
      for (let i = n0; i <= n1; i++) {
        const p = crisp(pad + i * step, lineW);
        ctx.moveTo(from, p); ctx.lineTo(to, p);
        ctx.moveTo(p, from); ctx.lineTo(p, to);
      }
      ctx.stroke(); ctx.globalAlpha = 1;
    };
    if (th.style === "pencil") {
      ctx.fillStyle = th.paper; ctx.fillRect(0, 0, w, w);
      rule(th.grid, 1, inkW(dpr), 0, w, -1, SIZE);            // 方格纸:印好的格子一直到纸边
      ctx.fillStyle = th.margin; ctx.fillRect(Math.round(pad * 0.34), 0, inkW(dpr), w);
      rule(th.line, 0.55, inkW(dpr), pad, end, 0, SIZE - 1);  // 描过的十五路
    } else {
      const g = ctx.createLinearGradient(0, 0, w, w);
      g.addColorStop(0, th.boardTop); g.addColorStop(0.5, th.boardMid); g.addColorStop(1, th.boardBot);
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, w);
      if (typeof document !== "undefined") ctx.drawImage(plank(themeId), 0, 0, w, w);
      paintLight(ctx, themeId, w, dpr);
      rule(th.line, dpr >= 2 ? 0.85 : 0.72, hair, pad, end, 0, SIZE - 1);
    }
    ctx.strokeStyle = th.line; ctx.lineWidth = edgeW;
    const e0 = crisp(pad - 1, edgeW), e1 = crisp(end + 1, edgeW);
    ctx.strokeRect(e0, e0, e1 - e0, e1 - e0);
    ctx.fillStyle = th.star;
    for (const [r, c] of STARS) {
      ctx.beginPath(); ctx.arc(pad + c * step, pad + r * step, Math.max(2, step * 0.062), 0, Math.PI * 2); ctx.fill();
    }
    if (o.coords) {
      ctx.save();
      ctx.fillStyle = th.line; ctx.globalAlpha = 0.6;
      ctx.font = "500 " + Math.max(8, step * 0.24) + "px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      for (let i = 0; i < SIZE; i++) {
        const p = pad + i * step;
        ctx.fillText(String.fromCharCode(65 + i), p, end + pad * 0.55);
        ctx.fillText(String(SIZE - i), pad * 0.42, p);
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
    ctx.beginPath(); ctx.arc(x, y, Math.max(2.4, step * 0.085), 0, Math.PI * 2);
    ctx.fillStyle = s === "b" ? th.lastB : th.lastW; ctx.fill();
  }

  /** 子上的手数:最后一手用朱。 */
  function numberInk(s, last) {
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
    if (hover && hover.r >= 0 && hover.c >= 0 && !board[hover.r][hover.c] && !sbHit(hover.r, hover.c)) {
      paintHover(ctx, pad + hover.c * step, pad + hover.r * step, step, hover.color, themeId, _dpr);
    }

    if (!m.moveNums && !sb && viewIndex > 0 && history[viewIndex - 1]) {
      const last = history[viewIndex - 1];
      paintDot(ctx, pad + last.c * step, pad + last.r * step, step, board[last.r][last.c], themeId);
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
        const x = pad + mv.c * step;
        const y = pad + mv.r * step;
        const isLast = k === sb.moves.length - 1;
        ctx.beginPath();
        ctx.arc(x, y, rr + ringW * 0.45, 0, Math.PI * 2);
        ctx.strokeStyle = ringColor;
        ctx.globalAlpha = isLast ? 0.9 : 0.45;
        ctx.lineWidth = ringW;
        ctx.stroke();
        ctx.globalAlpha = 1;
        const num = k + 1;
        const fs = Math.max(9, Math.round(step * (num >= 10 ? 0.31 : 0.35)));
        ctx.font = (isLast ? "700 " : "600 ") + fs + "px -apple-system, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = numberInk(mv.color, isLast);
        ctx.fillText(String(num), x, y + step * 0.02);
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
      const x = pad + hint.c * step, y = pad + hint.r * step;
      paintHover(ctx, x, y, step, col, themeId, _dpr);
      paintDot(ctx, x, y, step, col, themeId);
    }

    // v3.3 复盘标记:让棋盘自己说「哪里」(坐标默认关,此前解释只能靠字母数字)。
    //   细线  对手借红圈那一点连起来的威胁(两端),细而淡的朱砂 —— 穿过棋子也不抢子的轮廓
    //   红圈  对手接下来的落点:朱砂空心环 —— 与赢棋那五圈同一个颜色,意思也近
    //   虚子   本该下的那一颗(v6;此前是蓝绿色圆点),小一圈、没有影子;只是「可再看」时更淡
    const rm = m.reviewMarks;
    if (rm) {
      const vermilion = th.reviewMark || "#8b2514";
      const px = (p) => pad + p.c * step, py = (p) => pad + p.r * step;
      ctx.save();
      if (rm.line && rm.line.length === 2) {
        ctx.globalAlpha = 0.42;
        ctx.strokeStyle = vermilion;
        ctx.lineWidth = Math.max(1.2, step * 0.035);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px(rm.line[0]), py(rm.line[0]));
        ctx.lineTo(px(rm.line[1]), py(rm.line[1]));
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (rm.punish && !board[rm.punish.r][rm.punish.c] && !(rm.best && rm.best.r === rm.punish.r && rm.best.c === rm.punish.c)) {
        ctx.strokeStyle = vermilion;
        ctx.lineWidth = Math.max(1.8, step * 0.075);
        ctx.beginPath();
        ctx.arc(px(rm.punish), py(rm.punish), Math.max(4, step * 0.3), 0, Math.PI * 2);
        ctx.stroke();
      }
      if (rm.best && !board[rm.best.r][rm.best.c]) {
        const col = viewIndex % 2 === 1 ? "b" : "w";
        ctx.globalAlpha = rm.firm ? 0.92 : 0.6;
        paintHover(ctx, px(rm.best), py(rm.best), step * 0.78, col, themeId, _dpr);
        ctx.globalAlpha = 1;
        if (rm.punish && rm.punish.r === rm.best.r && rm.punish.c === rm.best.c) {
          ctx.strokeStyle = vermilion; ctx.lineWidth = Math.max(1.6, step * 0.045);
          ctx.beginPath(); ctx.arc(px(rm.best), py(rm.best), step * STONE_R, 0, Math.PI * 2); ctx.stroke();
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
        const x = pad + mv.c * step;
        const y = pad + mv.r * step;
        const num = i + 1;
        const fs = Math.max(9, Math.round(step * (num >= 100 ? 0.27 : num >= 10 ? 0.31 : 0.35)));
        const isLast = !sb && i === lastIdx;
        ctx.font = (isLast ? "700 " : "600 ") + fs + "px -apple-system, system-ui, sans-serif";
        ctx.fillStyle = numberInk(s, isLast);
        ctx.fillText(String(num), x, y + step * 0.02);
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
        const x = pad + v.c * step;
        const y = pad + v.r * step;
        ctx.globalAlpha = 1;
        paintStone(ctx, x, y, rr, v.color, themeId, { ghost: true, dpr: _dpr });
        // move number
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = numberInk(v.color, false);
        ctx.font = "600 " + fontPx + "px -apple-system, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(v.n), x, y + step * 0.02);
      }
      ctx.restore();
    }

    if (winLine && winLine.length) {
      // v3.0「赢的那一刻」:此前一根朱砂线一笔描过五颗子、五颗子各套一圈,和终局卡、胜负音乐
      // 挤在同一瞬间,最该看的五颗子反被线和圈压着。现在:
      //   0–300ms  整块棋盘蒙上一层自己的底色(其余的子退后)
      //   150ms 起 五颗子一颗接一颗浮出来(每颗隔 90ms),各留一圈细环
      //   700–1000ms 底色退去,只剩五圈细环;终局卡在这之后才进来(app.js WIN_BEAT_MS)
      // 输了也是这五颗,环的颜色收敛一半,不庆祝。尊重减弱动效:直接是最后的样子。
      // 环用朱砂:黑白两种子上都看得见(浅金在白子上几乎消失,v1.66 量过)。
      const ring = th.reviewMark;
      const rr = step * STONE_R;
      const now = performance.now();
      const T = WIN_MOMENT_MS;
      const start = (m.winFlashUntil || 0) - T;
      const el = prefersReducedMotion() ? T : Math.max(0, Math.min(T, now - start));
      const veil = el < 300 ? el / 300 : el < 700 ? 1 : Math.max(0, 1 - (el - 700) / 300);
      const loss = m.winTone === "loss";
      ctx.save();
      if (veil > 0) {
        ctx.globalAlpha = 0.5 * easeOutCubic(veil);
        ctx.fillStyle = th.style === "pencil" ? th.paper : th.boardMid;
        ctx.fillRect(0, 0, w, w);
        ctx.globalAlpha = 1;
      }
      winLine.forEach((p, i) => {
        const k = Math.max(0, Math.min(1, (el - 150 - i * 90) / 160));
        const x = pad + p.c * step, y = pad + p.r * step;
        if (veil > 0 && board[p.r][p.c]) {
          ctx.globalAlpha = Math.max(k, 1 - veil);
          paintCellStone(ctx, p.r, p.c, board[p.r][p.c], { themeId: themeId, pad: pad, step: step, dpr: _dpr });
        }
        if (k > 0) {
          ctx.globalAlpha = easeOutCubic(k) * (loss ? 0.55 : 1);
          ctx.beginPath();
          ctx.arc(x, y, rr + Math.max(1, _dpr), 0, Math.PI * 2);
          ctx.strokeStyle = ring;
          ctx.lineWidth = Math.max(1.4, _dpr * 1.2);
          ctx.stroke();
        }
      });
      ctx.restore();
    }
  }

  global.GobanDraw = {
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
