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
  const BOARD_LUM = { wood: 188, night: 38, day: 227 };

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
      /* Matches the CSS --win token; before v1.36 the board used its own
         muted brick while the status pill and the frame glow used this, so a
         win wore two different colours in one app. */
      winGlow: "#ffe08a",
      boardTop: "#e4c294", boardMid: "#d8ad7b", boardBot: "#cb9c66",
      line: "#3d2914", star: "#3d2914",
      style: "stone",
      lastB: "rgba(255,246,230,0.86)",
      lastW: "rgba(58,40,22,0.62)",
      win: "rgba(160, 70, 50, 0.55)",
      hint: "rgba(40, 110, 180, 0.75)",
      forbid: "rgba(122, 38, 24, 0.85)",
      reviewMark: "#8b2514",
    },
    night: {
      /* Matches the CSS --win token; before v1.36 the board used its own
         muted brick while the status pill and the frame glow used this, so a
         win wore two different colours in one app. */
      winGlow: "#a8e6cf",
      // v3.3:夜盘往「深而静」调 —— 饱和度降一档(色度 21 → 16)、上下的明暗差收窄
      // (亮度 46→25 改为 40→30)。旧的右下角只有 25,黑子在那里几乎化进盘里;
      // 现在整盘更均匀,黑子在哪个角都立得住。线和星位跟着收一点,不再是亮薄荷色
      boardTop: "#1c2c28", boardMid: "#182723", boardBot: "#13211d",
      line: "#56716a", star: "#74c49c",
      style: "stone",
      lastB: "rgba(168,230,207,0.9)",
      lastW: "rgba(16,40,32,0.66)",
      win: "rgba(125, 206, 160, 0.55)",
      hint: "rgba(120, 220, 180, 0.8)",
      forbid: "rgba(232, 119, 106, 0.85)",
      reviewMark: "#e8776a",
    },
    day: {
      /* Matches the CSS --win token; before v1.36 the board used its own
         muted brick while the status pill and the frame glow used this, so a
         win wore two different colours in one app. */
      winGlow: "#a65d2e",
      boardTop: "#f6ead4", boardMid: "#ecd9b5", boardBot: "#e2cba0",
      line: "#6b5344", star: "#6b5344",
      style: "stone",
      lastB: "rgba(255,246,230,0.86)",
      lastW: "rgba(110,70,36,0.7)",
      win: "rgba(140, 90, 50, 0.5)",
      hint: "rgba(50, 100, 170, 0.75)",
      forbid: "rgba(160, 58, 36, 0.85)",
      reviewMark: "#a6321e",
    },
    notebook: {
      /* Matches the CSS --win token; before v1.36 the board used its own
         muted brick while the status pill and the frame glow used this, so a
         win wore two different colours in one app. */
      winGlow: "#c0392b",
      paper: "#fffcf5",
      grid: "#c5d4e8",
      gridStrong: "#9db4d0",
      margin: "#e8a0a0",
      line: "#5a6a80",
      pencil: "#2a3140",
      pencilB: "#1e3a5f",
      pencilW: "#9a3412",
      style: "pencil",
      lastB: "rgba(30,58,95,0.45)",
      lastW: "rgba(154,52,18,0.4)",
      win: "rgba(120, 60, 55, 0.5)",
      hint: "rgba(30, 100, 160, 0.85)",
      forbid: "rgba(192, 57, 43, 0.85)",
      reviewMark: "#c0392b",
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
  function observeSize(canvas) {
    if (typeof ResizeObserver === "undefined" || _ro || !canvas) return;
    _ro = new ResizeObserver(function () {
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

  function drawOutlineTriangle(ctx, x, y, size, color, lineW) {
    const h = size * 0.92;
    const half = size * 0.82;
    ctx.beginPath();
    ctx.moveTo(x, y - h * 0.62);
    ctx.lineTo(x - half * 0.58, y + h * 0.42);
    ctx.lineTo(x + half * 0.58, y + h * 0.42);
    ctx.closePath();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineW;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();
  }

  function drawOutlineCircle(ctx, x, y, radius, color, lineW) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = lineW;
    ctx.lineCap = "round";
    ctx.stroke();
  }

  /**
   * v3.3 材质:盘面上一层极淡的纹理 —— 木盘是顺着竖线的细木纤维,日间/练习本是纸的细绒。
   * v1.66 撤掉木纹的理由仍成立(纹理会和格线抢视线),所以这里只到「近看才有」:
   * 振幅 ±1–3 级亮度,远小于格线的 Δ>12(闸门 Y),线两侧 4px 的差也压在 10 以内。
   *
   * 只画进静态层(paintPosition),从不逐帧画;纹理是一块 256px 的可平铺小图,按
   * 「种类 × dpr」缓存一次,之后每次重画静态层只是一次 pattern 填充。
   * 种子固定(mulberry32),同一台机器、同一个尺寸画出来逐像素相同 —— 截图闸门要的是这个。
   * 夜盘不加:暗面上同样振幅的噪点看起来重得多(韦伯定律),而夜盘要的是「静」。
   */
  const GRAIN = {
    // amp 是最大 alpha;dark/light 是压暗/提亮用的颜色(带盘面自己的色相,不用纯黑白,免得发灰)
    wood: { kind: "fibre", seed: 0x51a7e, amp: 0.042, dark: [92, 56, 24], light: [255, 236, 204] },
    day: { kind: "paper", seed: 0x9a9e2, amp: 0.03, dark: [120, 96, 64], light: [255, 252, 240] },
    notebook: { kind: "paper", seed: 0x0b00c, amp: 0.03, dark: [110, 110, 120], light: [255, 255, 255] },
  };
  const GRAIN_T = 256;
  const _grainCache = {};

  function mulberry32(a) {
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 一块可平铺的纹理图(256×256 设备像素)。颗粒按 CSS 像素算,2 倍屏上不会细到看不见、1 倍屏上不会粗。 */
  function grainTile(themeId, dpr) {
    const spec = GRAIN[themeId];
    if (!spec || typeof document === "undefined") return null;
    const cell = dpr >= 2 ? 2 : 1;   // 一粒 = 1 CSS 像素
    const key = themeId + "@" + cell;
    if (_grainCache[key] !== undefined) return _grainCache[key];
    const T = GRAIN_T, N = T / cell;  // N×N 个颗粒,周期 = 一块图,所以拼缝处无缝
    const rnd = mulberry32(spec.seed);
    const white = new Float32Array(N * N);
    for (let i = 0; i < white.length; i++) white[i] = rnd() * 2 - 1;
    const v = new Float32Array(N * N);
    if (spec.kind === "fibre") {
      // 木纤维:竖向拉长的噪点(沿列方向 9 粒滑动平均)+ 一条随 x 起伏的年轮式明暗,
      // 后者用整数周期的正弦叠加,首尾接得上
      const ph = [rnd(), rnd(), rnd(), rnd()].map((p) => p * Math.PI * 2);
      const ks = [3, 7, 17, 41], ws = [0.22, 0.18, 0.14, 0.1];
      for (let x = 0; x < N; x++) {
        let band = 0;
        for (let k = 0; k < 4; k++) band += ws[k] * Math.sin((2 * Math.PI * ks[k] * x) / N + ph[k]);
        for (let y = 0; y < N; y++) {
          let s = 0;
          for (let d = -4; d <= 4; d++) s += white[((y + d + N) % N) * N + x];
          v[y * N + x] = band + 0.55 * (s / 9) * 3 + 0.25 * white[y * N + x];
        }
      }
    } else {
      // 纸:细绒(单粒白噪,轻轻 3×3 平均一下去掉「电视雪花」感)+ 稀疏的短纤维
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
          let s = 0;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) s += white[((y + dy + N) % N) * N + ((x + dx + N) % N)];
          v[y * N + x] = 0.6 * white[y * N + x] + 0.4 * (s / 9) * 2.4;
        }
      for (let f = 0; f < N / 3; f++) {
        let x = rnd() * N, y = rnd() * N;
        const a = rnd() * Math.PI, len = 3 + rnd() * 6, sgn = rnd() < 0.5 ? -0.6 : 0.6;
        for (let t = 0; t < len; t++) {
          const ix = ((Math.round(x) % N) + N) % N, iy = ((Math.round(y) % N) + N) % N;
          v[iy * N + ix] += sgn;
          x += Math.cos(a); y += Math.sin(a);
        }
      }
    }
    const cv = document.createElement("canvas");
    cv.width = cv.height = T;
    const g = cv.getContext("2d");
    const img = g.createImageData(T, T);
    const d = img.data;
    for (let y = 0; y < T; y++)
      for (let x = 0; x < T; x++) {
        const n = Math.max(-1, Math.min(1, v[((y / cell) | 0) * N + ((x / cell) | 0)]));
        const c = n < 0 ? spec.dark : spec.light;
        const i = (y * T + x) * 4;
        d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2];
        d[i + 3] = Math.round(Math.abs(n) * spec.amp * 255);
      }
    g.putImageData(img, 0, 0);
    _grainCache[key] = cv;
    return cv;
  }

  /** 盘面底色之上、格线之下铺一层纹理。没有 document(node 里的闸门)时什么也不做。 */
  function paintGrain(ctx, themeId, w, dpr) {
    const tile = grainTile(themeId, dpr);
    if (!tile) return;
    const pat = ctx.createPattern(tile, "repeat");
    if (!pat) return;
    ctx.save();
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, w, w);
    ctx.restore();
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

  // Restrained place-in: a small monotonic scale-up (no overshoot/pop) over
  // 120ms, only for the just-placed stone. Honors reduce-motion (no anim), so
  // it never competes with reading the board mid-game.
  // v3.0:电脑的子落得慢一点(260ms,从 0.82 起),让你看见它下在哪;你自己的子仍是 120ms。
  function placeDur(a) { return a && a.ai ? 260 : 120; }
  function stoneScale(r, c) {
    const m = getM();
    const placeAnim = m && m.placeAnim;
    if (!placeAnim || placeAnim.r !== r || placeAnim.c !== c) return 1;
    if (prefersReducedMotion()) return 1;
    const t = Math.min(1, (performance.now() - placeAnim.t0) / placeDur(placeAnim));
    if (t >= 1) return 1;
    const from = placeAnim.ai ? 0.82 : 0.88;
    return from + (1 - from) * easeOutCubic(t);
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
    const mute = ghost ? (c) => mixHex(c, GHOST_GREY, GHOST_MIX) : (c) => c;
    // v1.65 材质:单一光源在左上。
    //   白子是微暖的蛤碁石白,体积由明暗给出 —— 中间亮、向下向右渐暗到一圈带暖灰的边;
    //        此前那圈灰描边(木盘上 alpha ≈ 0.36)读起来像矢量剪贴画。
    //   黑子是哑光板岩,冷一点的深灰,高光宽而弱;此前一块灰斑,像塑料。
    // v3.3:还是有点塑料 —— 渐变的亮心是一个 0.05rr 的硬点,而且离中心太近,像注塑件上的
    //   一颗反光。亮心放大到 0.2rr、往左上再偏一点,黑子中段多一档,从亮到暗是一片慢坡(板岩
    //   的漫反射),不是一个点。白子多一档 0.9 的过渡,边缘一圈落得软(蛤壳的厚边),
    //   最外一档的颜色一点没动:S8 轮廓闸门和日间白子的边都靠它。
    const sg = ctx.createRadialGradient(
      x - rr * 0.38, y - rr * 0.44, rr * 0.2, x + rr * 0.04, y + rr * 0.06, rr * 1.02
    );
    if (s === "b") {
      if (themeId === "night") {
        sg.addColorStop(0, mute("#43474d"));
        sg.addColorStop(0.28, mute("#2a2c31"));
        sg.addColorStop(0.58, mute("#17181b"));
        sg.addColorStop(0.86, mute("#0b0c0e"));
        sg.addColorStop(1, mute("#040405"));
      } else {
        sg.addColorStop(0, mute("#52565c"));
        sg.addColorStop(0.3, mute("#303237"));
        sg.addColorStop(0.6, mute("#1b1c1f"));
        sg.addColorStop(0.86, mute("#0e0f11"));
        sg.addColorStop(1, mute("#050506"));
      }
    } else {
      sg.addColorStop(0, mute("#fffefb"));
      sg.addColorStop(0.4, mute("#f6f4ee"));
      sg.addColorStop(0.72, mute("#ebe8e1"));
      sg.addColorStop(0.9, mute("#dedad1"));
      // v1.74:木盘的外圈从 #bab4a8 提到 #d9d4ca。旧的暖灰与木盘受光的左上半边几乎同亮
      // (亮度 ≈180 对 ≈170),白子的边只在个别棋盘尺寸下量得出来;亮一档的边在五种尺寸下都 ≥ 96%
      sg.addColorStop(1, mute(themeId === "day" ? "#aba699" : themeId === "night" ? "#cdc8bd" : "#d9d4ca"));
    }
    // A real shadow, cast by the stone itself. What was here before was a
    // second disc of the same radius offset by a flat 1.2/1.8 bitmap px
    // (0.9 CSS px) and filled solid — a hard-edged crescent that never scaled
    // with the stone, so it read as a printing slip rather than as weight.
    // Blur and offset now derive from rr, so a stone on a 448px board and one
    // on a 788px board sit the same way. Cost of the switch: +0.1ms/113 stones.
    ctx.save();
    if (!ghost) {
      // 夜盘盘面本来就暗(亮度 41,v3.3 起 38),0.5 的投影看不出影子,只会把黑子右下的轮廓压没
      ctx.shadowColor = themeId === "night" ? "rgba(0,0,0,0.28)" : "rgba(0,0,0,0.32)";
      ctx.shadowBlur = rr * 0.36;
      ctx.shadowOffsetX = rr * 0.05;
      ctx.shadowOffsetY = rr * 0.13;
    }
    ctx.beginPath();
    ctx.arc(x, y, rr, 0, Math.PI * 2);
    ctx.fillStyle = sg;
    ctx.fill();
    ctx.restore();

    // Edge definition, sized to how close this stone is to its board. A stone
    // that shares the board's luminance loses its silhouette, and every theme
    // has one such colour — measured edge contrast before this: 木 white 41.0
    // vs black 158.9, 日 white 4.6 vs black 201.2, 夜 black 25.2 vs white
    // 172.8. A shadow cannot fix the dark case (it only darkens, and 夜's board
    // is already at luminance 41) and an outline alone flattens the light case,
    // so each direction gets the treatment that suits it: light stones take a
    // thin dark contour, dark stones take a graded rim-light strongest at the
    // top-left, where the stone's own highlight already is.
    const boardLum = BOARD_LUM[themeId] != null ? BOARD_LUM[themeId] : 188;
    const raw = s === "b" ? 24 : 244;
    // A ghost is muted toward grey, so it needs the edge treatment its ACTUAL
    // luminance calls for, not the placed stone's.
    const stoneLum = ghost ? raw + GHOST_MIX * (138 - raw) : raw;
    const sep = Math.abs(stoneLum - boardLum) / 255;   // 0 = invisible
    const need = Math.max(0, 1 - sep / 0.62);          // 0 when separated
    if (s === "w") {
      // 边由上面那圈暖灰给出;这里只留一丝极淡的线,浅盘(日间)上才稍重一点
      ctx.beginPath();
      ctx.arc(x, y, rr - 0.25 * dpr, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(60,48,30," + (0.05 + 0.34 * need).toFixed(3) + ")";
      ctx.lineWidth = Math.max(1, dpr * 0.6);
      ctx.stroke();
    } else if (need > 0.02) {
      // v1.66:夜盘上黑子的轮廓沿边 24 个方向只有 54–71% 看得见 —— 反光只在左上一角,
      // 而夜盘下半部的盘面亮度只有 25–30,黑子 8,本身差不到 20。反光绕满一圈(左上最亮),
      // 冷一点的色与白子的暖灰边对称;投影同时减淡(见 shadowColor),别再把右下的盘面压暗。
      const rim = ctx.createLinearGradient(x - rr, y - rr, x + rr, y + rr);
      rim.addColorStop(0, "rgba(214,236,228," + (0.6 * need).toFixed(3) + ")");
      rim.addColorStop(0.5, "rgba(214,236,228," + (0.36 * need).toFixed(3) + ")");
      rim.addColorStop(1, "rgba(214,236,228," + (0.3 * need).toFixed(3) + ")");
      ctx.beginPath();
      ctx.arc(x, y, rr - 0.75, 0, Math.PI * 2);
      ctx.strokeStyle = rim;
      // 1x 屏上 1px 的弧被抗锯齿摊成两列半透明,反光减半;至少 1.5px
      ctx.lineWidth = Math.max(1.5, 1.25 * dpr);
      ctx.stroke();
    }

    if (!ghost) {
      // 镜面高光:一小片,边缘柔 —— 让子「有釉」,而不是整片发亮。
      // v3.3:高光偏离亮心(更靠左上、更扁平的衰减),黑子只留一层薄薄的光泽(0.16 → 0.11,
      // 带一档中间值,没有亮边);白子从 0.7 收到 0.55 —— 蛤碁石是温润的,不是上了清漆。
      const hx = x - rr * 0.42, hy = y - rr * 0.48;
      const hl = ctx.createRadialGradient(hx, hy, 0, hx, hy, rr * (s === "b" ? 0.5 : 0.46));
      if (s === "b") {
        hl.addColorStop(0, "rgba(236,242,248,0.11)");
        hl.addColorStop(0.45, "rgba(236,242,248,0.045)");
      } else {
        hl.addColorStop(0, "rgba(255,255,255,0.55)");
        hl.addColorStop(0.5, "rgba(255,255,255,0.2)");
      }
      hl.addColorStop(1, "rgba(255,255,255,0)");
      ctx.beginPath();
      ctx.arc(x, y, rr, 0, Math.PI * 2);
      ctx.fillStyle = hl;
      ctx.fill();
    }

    if (ghost) {
      // Without a cast shadow the disc has nothing holding it to the board, so
      // the silhouette has to come from a contour. It leans the way the stone
      // does — dark under a light preview, light under a dark one — so the ring
      // reads as the edge of a stone rather than as an outline drawn around it.
      ctx.beginPath();
      ctx.arc(x, y, rr - dpr * 0.5, 0, Math.PI * 2);
      ctx.strokeStyle = stoneLum > boardLum ? "rgba(0,0,0,0.34)" : "rgba(255,255,255,0.26)";
      ctx.lineWidth = Math.max(1, dpr);
      ctx.stroke();
    }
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
   * opts: { board, themeId, w, pad, step, dpr, coords, scaleFor }
   *   scaleFor(r, c) -> 1 for a still position; draw() passes stoneScale so the
   *   place animation keeps working.
   */
  /** 一个点上的一颗子(木 / 夜 / 日是有渐变的子,练习本是铅笔三角与圆)。整盘与动画中的新子共用。 */
  function paintCellStone(ctx, r, c, s, o) {
    const th = THEMES[o.themeId] || THEMES.wood;
    const x = o.pad + c * o.step;
    const y = o.pad + r * o.step;
    const sc = o.scale == null ? 1 : o.scale;
    if (th.style === "pencil") {
      const lw = Math.max(1.8, o.step * 0.08);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(sc, sc);
      ctx.translate(-x, -y);
      if (s === "b") drawOutlineTriangle(ctx, x, y, o.step * 0.78, th.pencilB || th.pencil, lw);
      else drawOutlineCircle(ctx, x, y, o.step * 0.36, th.pencilW || th.pencil, lw);
      ctx.restore();
    } else {
      paintStone(ctx, x, y, o.step * STONE_R * sc, s, o.themeId, { dpr: o.dpr || 1 });
    }
  }

  function paintPosition(ctx, opts) {
    const board = opts.board;
    const themeId = opts.themeId;
    const w = opts.w;
    const pad = opts.pad;
    const step = opts.step;
    const dpr = opts.dpr || 1;
    const coords = !!opts.coords;
    const scaleFor = opts.scaleFor || function () { return 1; };
    const skip = opts.skip || null;
    const th = THEMES[themeId] || THEMES.wood;
    ctx.clearRect(0, 0, w, w);

    if (th.style === "pencil") {
      ctx.fillStyle = th.paper;
      ctx.fillRect(0, 0, w, w);
      paintGrain(ctx, themeId, w, dpr);
      ctx.strokeStyle = th.grid;
      ctx.lineWidth = Math.max(1, w / 700);
      for (let i = 0; i < SIZE; i++) {
        const p = pad + i * step;
        const strong = i % 5 === 0;
        ctx.strokeStyle = strong ? th.gridStrong : th.grid;
        ctx.lineWidth = strong ? Math.max(1.2, w / 500) : Math.max(1, w / 700);
        ctx.beginPath();
        ctx.moveTo(pad, p);
        ctx.lineTo(pad + step * (SIZE - 1), p);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(p, pad);
        ctx.lineTo(p, pad + step * (SIZE - 1));
        ctx.stroke();
      }
      ctx.strokeStyle = th.margin;
      ctx.lineWidth = Math.max(1.5, w / 400);
      const marginX = pad - step * 0.15;
      if (marginX > 4) {
        ctx.beginPath();
        ctx.moveTo(marginX, pad - step * 0.1);
        ctx.lineTo(marginX, pad + step * (SIZE - 1) + step * 0.1);
        ctx.stroke();
      }
      ctx.strokeStyle = th.line;
      ctx.lineWidth = Math.max(1.5, w / 350);
      ctx.strokeRect(pad - 1, pad - 1, step * (SIZE - 1) + 2, step * (SIZE - 1) + 2);
      ctx.strokeStyle = th.pencil;
      ctx.lineWidth = Math.max(1.2, w / 450);
      for (const [r, c] of STARS) {
        // This theme's stones are outlines, not fills, so anything drawn
        // underneath shows straight through them: the 天元 cross came up
        // inside the triangle sitting on it and read as noise. A star marks an
        // empty intersection; once a stone owns the point the mark has no job.
        if (board[r][c]) continue;
        const x = pad + c * step;
        const y = pad + r * step;
        const s = Math.max(3, step * 0.12);
        ctx.beginPath();
        ctx.moveTo(x - s, y - s);
        ctx.lineTo(x + s, y + s);
        ctx.moveTo(x + s, y - s);
        ctx.lineTo(x - s, y + s);
        ctx.stroke();
      }
      for (let r = 0; r < SIZE; r++) {
        for (let c = 0; c < SIZE; c++) {
          const s = board[r][c];
          if (!s || (skip && skip.r === r && skip.c === c)) continue;
          paintCellStone(ctx, r, c, s, { themeId, pad, step, dpr, scale: scaleFor(r, c) });
        }
      }
    } else {
      const g = ctx.createLinearGradient(0, 0, w, w);
      g.addColorStop(0, th.boardTop);
      g.addColorStop(0.5, th.boardMid);
      g.addColorStop(1, th.boardBot);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, w);
      // v1.66 起不画木纹:盘面只是一层渐变底色,纹理只会和格线抢视线。
      // v3.3:加回的只是一层近看才有的细纤维(见 GRAIN),不是木纹图案
      paintGrain(ctx, themeId, w, dpr);

      ctx.strokeStyle = th.line;
      // Authored in CSS pixels. w/500 drifted with the board — 3 device px on
      // a 788px board, 2 on a 448px one — and after inkW() rounding there were
      // really only those two settings anyway. One CSS pixel is the classic
      // hairline and stays that at every size; the border keeps its weight so
      // the frame still reads above the grid.
      // v2.1:2 倍屏上盘内线只用 1 个物理像素(此前 2 个,比棋子还抢眼)—— mac 原生的分隔线就是这个粗细;
      // 线细了,墨稍加一点(0.72 → 0.85)免得发虚。1 倍屏不变。
      const gridW = dpr >= 2 ? 1 : inkW(dpr);
      ctx.lineWidth = gridW;
      // v1.65:盘内线退后一步(不透明度 0.72),外框保持实墨 —— 盘面更「静」,框仍立得住
      ctx.globalAlpha = dpr >= 2 ? 0.85 : 0.72;
      ctx.lineCap = "square";
      const a0 = crisp(pad, gridW);
      const a1 = crisp(pad + step * (SIZE - 1), gridW);
      for (let i = 0; i < SIZE; i++) {
        const p = crisp(pad + i * step, gridW);
        ctx.beginPath();
        ctx.moveTo(a0, p);
        ctx.lineTo(a1, p);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(p, a0);
        ctx.lineTo(p, a1);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const edgeW = inkW(dpr >= 2 ? 3 : dpr * 2); // 外框 2 倍屏下 4 → 3 物理像素,与变细的盘内线相称
      ctx.lineWidth = edgeW;
      const e0 = crisp(pad - 1, edgeW);
      const e1 = crisp(pad + step * (SIZE - 1) + 1, edgeW);
      ctx.strokeRect(e0, e0, e1 - e0, e1 - e0);

      ctx.fillStyle = th.star;
      for (const [r, c] of STARS) {
        const x = pad + c * step;
        const y = pad + r * step;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(2.2, step * 0.075), 0, Math.PI * 2);
        ctx.fill();
      }

      // 0.43 left a 7.2px gutter between neighbours at a 51px pitch, so a
      // four-in-a-row read as four separate discs. Real stones sit almost
      // edge to edge; 0.46 lets a line read as a line, which on a gomoku
      // board is the one thing the eye is there to do.
      for (let r = 0; r < SIZE; r++) {
        for (let c = 0; c < SIZE; c++) {
          const s = board[r][c];
          if (!s || (skip && skip.r === r && skip.c === c)) continue;
          paintCellStone(ctx, r, c, s, { themeId, pad, step, dpr, scale: scaleFor(r, c) });
        }
      }
    }

    // Coordinate labels: columns A-O along the bottom, rows 15-1 down the left
    if (coords) {
      ctx.save();
      ctx.fillStyle = th.style === "pencil" ? (th.pencil || th.line) : th.line;
      ctx.globalAlpha = 0.5;
      const fs = Math.max(8, step * 0.24);
      ctx.font = "500 " + fs + "px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let i = 0; i < SIZE; i++) {
        const p = pad + i * step;
        ctx.fillText(String.fromCharCode(65 + i), p, pad + step * (SIZE - 1) + pad * 0.55);
        ctx.fillText(String(SIZE - i), pad * 0.42, p);
      }
      ctx.restore();
    }

  }

  /** Shared hover-stone preview (used by both main board and practice board). */
  function paintHover(ctx, x, y, step, color, themeId, dpr) {
    const th = THEMES[themeId] || THEMES.wood;
    const c = color === "w" ? "w" : "b";
    ctx.save();
    ctx.globalAlpha = th.style === "pencil" ? 0.45 : 1;
    if (th.style === "pencil") {
      const ink = c === "b" ? (th.pencilB || th.pencil) : (th.pencilW || th.pencil);
      const lw = Math.max(1.5, step * 0.07);
      if (c === "b") drawOutlineTriangle(ctx, x, y, step * 0.72, ink, lw);
      else drawOutlineCircle(ctx, x, y, step * 0.34, ink, lw);
    } else {
      paintStone(ctx, x, y, step * STONE_R, c, themeId, { ghost: true, dpr: dpr || 1 });
    }
    ctx.restore();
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
      paintCellStone(ctx, anim.r, anim.c, board[anim.r][anim.c], {
        themeId: themeId, pad: pad, step: step, dpr: _dpr, scale: stoneScale(anim.r, anim.c),
      });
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
      const x = pad + last.c * step;
      const y = pad + last.r * step;
      // v1.65:实心小点,不是细圈 —— 细圈在白子上几乎看不见(白子本身就是浅色的环)。
      // 练习本主题的子是线描,线描里放实心点会像另一个记号,那里仍用细圈。
      ctx.beginPath();
      if (th.style === "pencil") {
        ctx.arc(x, y, Math.max(2.2, step * 0.105), 0, Math.PI * 2);
        ctx.strokeStyle = board[last.r][last.c] === "b" ? th.lastB : th.lastW;
        ctx.lineWidth = Math.max(1.05, step * 0.032);
        ctx.stroke();
      } else {
        ctx.arc(x, y, Math.max(2.4, step * 0.085), 0, Math.PI * 2);
        ctx.fillStyle = board[last.r][last.c] === "b" ? th.lastB : th.lastW;
        ctx.fill();
      }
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
        paintCellStone(ctx, mv.r, mv.c, mv.color, { themeId, pad, step, dpr: _dpr, scale: 1 });
        const x = pad + mv.c * step;
        const y = pad + mv.r * step;
        const isLast = k === sb.moves.length - 1;
        if (th.style !== "pencil") {
          ctx.beginPath();
          ctx.arc(x, y, rr + ringW * 0.45, 0, Math.PI * 2);
          ctx.strokeStyle = ringColor;
          ctx.globalAlpha = isLast ? 0.9 : 0.45;
          ctx.lineWidth = ringW;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        const num = k + 1;
        const fs = Math.max(9, Math.round(step * (num >= 10 ? 0.31 : 0.35)));
        ctx.font = (isLast ? "700 " : "600 ") + fs + "px -apple-system, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        if (th.style === "pencil") {
          ctx.fillStyle = isLast ? ringColor : (mv.color === "b" ? (th.pencilB || th.pencil) : (th.pencilW || th.pencil));
          ctx.fillText(String(num), x, y + (mv.color === "b" ? step * 0.08 : step * 0.02));
        } else {
          ctx.fillStyle = isLast
            ? (mv.color === "b" ? "#93c5fd" : "#1d4ed8")
            : (mv.color === "b" ? "#fff" : "#1a1a1a");
          ctx.fillText(String(num), x, y + step * 0.02);
        }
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
      const x = pad + hint.c * step;
      const y = pad + hint.r * step;
      const rr = Math.max(4, step * 0.28);
      ctx.save();
      ctx.strokeStyle = th.hint || "rgba(40,110,180,0.75)";
      ctx.lineWidth = Math.max(1.8, step * 0.07);
      ctx.setLineDash([Math.max(3, step * 0.12), Math.max(2.5, step * 0.09)]);
      ctx.beginPath();
      ctx.arc(x, y, rr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      // small cross
      const s = Math.max(3, step * 0.12);
      ctx.lineWidth = Math.max(1.4, step * 0.05);
      ctx.beginPath();
      ctx.moveTo(x - s, y);
      ctx.lineTo(x + s, y);
      ctx.moveTo(x, y - s);
      ctx.lineTo(x, y + s);
      ctx.stroke();
      ctx.restore();
    }

    // v3.3 复盘标记:让棋盘自己说「哪里」(坐标默认关,此前解释只能靠字母数字)。
    //   细线  对手借红圈那一点连起来的威胁(两端),细而淡的朱砂 —— 穿过棋子也不抢子的轮廓
    //   红圈  对手接下来的落点:朱砂空心环 —— 与赢棋那五圈同一个颜色,意思也近
    //   实心点 本该下的地方,用提示色;只是「可再看」(没有确定证据)时画成空心
    // 三样都比真棋子小一圈、不带阴影,不会被看成落了子。
    const rm = m.reviewMarks;
    if (rm) {
      const vermilion = th.reviewMark || "#8b2514";
      const px = (p) => pad + p.c * step, py = (p) => pad + p.r * step;
      ctx.save();
      if (rm.line && rm.line.length === 2) {
        ctx.globalAlpha = 0.42;
        ctx.strokeStyle = vermilion;
        ctx.lineWidth = Math.max(1.5, step * 0.055);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px(rm.line[0]), py(rm.line[0]));
        ctx.lineTo(px(rm.line[1]), py(rm.line[1]));
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (rm.punish && !board[rm.punish.r][rm.punish.c]) {
        ctx.strokeStyle = vermilion;
        ctx.lineWidth = Math.max(1.8, step * 0.075);
        ctx.beginPath();
        ctx.arc(px(rm.punish), py(rm.punish), Math.max(4, step * 0.3), 0, Math.PI * 2);
        ctx.stroke();
      }
      if (rm.best && !board[rm.best.r][rm.best.c]) {
        const col = th.hint || "rgba(40,110,180,0.85)";
        const rr = Math.max(3.5, step * (rm.firm ? 0.2 : 0.22));
        ctx.beginPath();
        ctx.arc(px(rm.best), py(rm.best), rr, 0, Math.PI * 2);
        if (rm.firm) { ctx.fillStyle = col; ctx.fill(); }
        else { ctx.strokeStyle = col; ctx.lineWidth = Math.max(1.6, step * 0.065); ctx.stroke(); }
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
        if (th.style === "pencil") {
          ctx.fillStyle = isLast ? (th.reviewMark || "#8b2514") : (s === "b" ? (th.pencilB || th.pencil) : (th.pencilW || th.pencil));
          ctx.fillText(String(num), x, y + (s === "b" ? step * 0.08 : step * 0.02));
        } else {
          ctx.fillStyle = isLast
            ? (s === "b" ? "#ff927c" : "#b8321e")
            : (s === "b" ? "rgba(255,255,255,0.92)" : "rgba(24,24,24,0.9)");
          ctx.fillText(String(num), x, y + step * 0.02);
        }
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
        ctx.fillStyle = v.color === "b" ? "#fff" : "#1a1a1a";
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
      const ring = th.style === "pencil" ? (th.winGlow || th.win) : "#c8452c";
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
          paintCellStone(ctx, p.r, p.c, board[p.r][p.c], { themeId: themeId, pad: pad, step: step, dpr: _dpr, scale: 1 });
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
    cellAt: cellAt,
    draw: draw,
    ensureAnimLoop: ensureAnimLoop,
    /** 静态层累计重画次数(闸门用) */
    basePaints: () => basePaints,
    WIN_MOMENT_MS: WIN_MOMENT_MS,
  };
})(typeof window !== "undefined" ? window : globalThis);
