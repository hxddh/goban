/**
 * Offline-synthesized game sounds (no assets).
 *
 * App wires an isEnabled callback via init(); play calls no-op when disabled.
 * Practice/每日 call playMove/playAnswer directly — they read the same
 * `enabled` callback, so the 声音 switch stays one source of truth.
 *
 * Two rules this module holds, both learned elsewhere in this codebase:
 *
 *  1. **One voice.** Every non-percussive sound goes through `tone()`. The
 *     six-line oscillator+gain construction used to be written out twice
 *     inside playWin; 胜/负/和/答题 would have made it six copies — the same
 *     shape as the four hand-copied stone painters draw.js spent v1.37–v1.40
 *     collapsing into one `paintStone`.
 *  2. **Direction carries the meaning.** 赢 rises, 输 falls, 和 settles.
 *     输棋不是惩罚 —— the losing motif is a descending *major* triad over a
 *     bare fifth, not a minor buzz. What it says is 「这局结束了」, not
 *     「你错了」.
 *
 * API(v3.3):
 *   init(isEnabled, isPaper?)  —— 接上「声音」开关;isPaper 说现在是不是练习本(落子声换成铅笔在纸上走,v17.5)
 *   playMove(color, accent?, delayMs?) —— delayMs = 子还要多久碰到盘面; color 'b'|'w';accent 省略 = 普通一手,
 *                                 'threat' = 关键的威胁手(冲四 / 活三),略实、略亮,
 *                                 'win' = 成五那一手,略沉、略长。差别刻意很小。
 *                                 每一手都带一点随机的音高 / 滤波 / 力度起伏。
 *   playEnd('win'|'loss'|'draw'),playAnswer(correct)
 *
 * @module audio
 */
(function (global) {
  let audioCtx = null;
  let enabled = () => true;
  let onPaper = () => false;

  function init(isEnabled, isPaper) {
    if (typeof isEnabled === "function") enabled = isEnabled;
    if (typeof isPaper === "function") onPaper = isPaper;
  }

  function ensureAudio() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  /**
   * 石子敲在薄木板上(v17.0)。以前是一小段噪声加一个三角波,要 9 毫秒才到最响,听着发闷;
   * 真的硬物相碰不到 1 毫秒。现在照着碰撞来算:一下极短的接触力,同时敲响木板(低,几十毫秒)
   * 和石子(高,几毫秒),再加几次很轻的近处反射。每一手现算,没有两下是一样的。
   * [频率 Hz, 衰减到 1/e 的秒数, 强弱]
   */
  const BOARD = [[196, 0.030, 0.42], [338, 0.026, 0.62], [530, 0.021, 0.62], [805, 0.016, 0.62], [1240, 0.011, 0.6], [1830, 0.0075, 0.55]];
  const STONE = [[2850, 0.0052, 0.55], [4300, 0.0036, 0.38], [6100, 0.0024, 0.2]];
  const LOUD = 0.075; // 与旧的落子声一样响(前 50 毫秒的均方根)
  function knock(rate, color, a) {
    const n = Math.floor(rate * 0.3), out = new Float32Array(n), dry = new Float32Array(n);
    const force = new Float32Array(Math.ceil(rate * 0.008));
    const w = Math.max(3, Math.round(rate * (color === "b" ? 0.0004 : 0.00032) * (1 + jitter(0.08))));
    const second = Math.round(rate * (0.00475 + jitter(0.00125)));  // 子落稳时极轻的第二下
    let sum = 0;
    for (let i = 0; i < w; i++) {
      const f = Math.pow(Math.sin(Math.PI * i / w), 2);
      sum += f; force[i] += f; force[second + i] += 0.16 * f;
    }
    const pitch = Math.pow(2, (a.cents + jitter(25)) / 1200) * (color === "b" ? 1 : 1.03);
    const ring = (f, d, g) => {
      const th = 2 * Math.PI * f / rate, r = Math.exp(-1 / (d * rate));
      const c1 = 2 * r * Math.cos(th), c2 = -r * r, k = g * Math.sin(th) * r / sum;
      let y1 = 0, y2 = 0, x1 = 0;
      for (let i = 0; i < n; i++) {
        const y = c1 * y1 + c2 * y2 + k * x1;
        x1 = i < force.length ? force[i] : 0;
        y2 = y1; y1 = y;
        dry[i] += y;
      }
    };
    for (const [f, d, g] of BOARD) ring(f * pitch * (1 + jitter(0.01)), d * a.dur, g * (1 + jitter(0.15)));
    for (const [f, d, g] of STONE) ring(f * pitch * (color === "b" ? 1 : 1.06), d, g * a.bp * (1 + jitter(0.2)));
    out.set(dry);
    for (const [ms, g] of [[7.3, 0.1], [11.9, 0.07], [18.7, 0.045]]) {
      let y = 0;
      for (let i = Math.round(ms * rate / 1000), j = 0; i < n; i++, j++) { y = 0.35 * dry[j] + 0.65 * y; out[i] += g * y; }
    }
    return out;
  }

  /**
   * 铅笔在纸上走(v17.5)。笔尖一路磕着纸的纹路:一串极密、轻重不一的小碰撞,走得越快越密越亮;
   * 每一笔从慢到快再到慢,起笔时笔尖先轻轻碰一下纸。三角三笔,圆圈一笔。strokes:[从第几秒, 走多久, 轻重]。
   */
  function scratch(rate, strokes) {
    const end = Math.max(...strokes.map((s) => s[0] + s[1])) + 0.05, n = Math.ceil(rate * end), out = new Float32Array(n), dt = 1 / rate;
    const pole = (f, bw) => { const r = Math.exp(-Math.PI * bw / rate), w = 2 * Math.PI * f / rate; return { a: 2 * r * Math.cos(w), b: -r * r, k: (1 - r) * Math.sqrt(1 - 2 * r * Math.cos(2 * w) + r * r), y1: 0, y2: 0 }; };   // 三个共振一样高
    const run = (p, x) => { const y = p.a * p.y1 + p.b * p.y2 + p.k * x; p.y2 = p.y1; p.y1 = y; return y; };
    for (const [at, dur, g] of strokes) {
      const hi = pole(3900 * (1 + jitter(0.06)), 3600), mid = pole(1750 * (1 + jitter(0.06)), 1500), low = pole(330, 190);
      let grain = 0, held = 1, wait = 0;
      for (let i = Math.floor(at * rate), t = 0; t < dur + 0.03 && i < n; i++, t += dt) {
        const u = Math.min(1, t / dur), v = t < dur ? Math.pow(Math.sin(Math.PI * Math.min(1, 0.06 + u * 0.94)), 0.7) : 0;
        if (--wait <= 0) { held = 0.45 + Math.random() * 0.75; wait = rate * (0.0012 + Math.random() * 0.0035) / (0.35 + v); }   // 纸纹:力道几毫秒一变
        grain += (held - grain) * 0.05;
        const x = (Math.random() * 2 - 1) * v * grain, tap = t < 0.0012 ? 1 : 0;
        out[i] += g * (run(hi, x) * (0.5 + 0.5 * v) + run(mid, x) * 0.8 + run(low, tap * 0.9 + x * 0.6));
      }
    }
    let e = 1e-9;
    for (let i = 0; i < n; i++) e += out[i] * out[i];
    const k = 1 / Math.sqrt(e / n);                    // 按均方根归一,每一手一样轻
    for (let i = 0; i < n; i++) out[i] *= k;
    return out;
  }
  const PENCIL = 0.012;   // 比木盘上的落子轻

  /**
   * The one voice. Every pitched sound in the app is a call to this.
   *
   * @param {AudioContext} ctx
   * @param {{at:number, f0:number, peak:number,
   *          attack?:number, dur:number, tail?:number, type?:string}} o
   */
  function tone(ctx, o) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type || "triangle";
    osc.frequency.setValueAtTime(o.f0, o.at);
    // 0 is not a legal target for an exponential ramp — 0.0001 is the floor
    // this module has always used to mean silence.
    g.gain.setValueAtTime(0.0001, o.at);
    g.gain.exponentialRampToValueAtTime(o.peak, o.at + (o.attack || 0.02));
    g.gain.exponentialRampToValueAtTime(0.0001, o.at + o.dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(o.at);
    osc.stop(o.at + o.dur + (o.tail || 0.01));
  }

  /** 木条被敲出一个音(v17.0):音高在基音上,近四倍频处有一个很快就没的泛音 —— 和落子声同一种材质 */
  function bar(ctx, o) {
    tone(ctx, { at: o.at, f0: o.f0, type: "sine", peak: o.peak, attack: 0.002, dur: o.dur });
    tone(ctx, { at: o.at, f0: o.f0 * 3.93, type: "sine", peak: o.peak * 0.28, attack: 0.001, dur: Math.min(0.09, o.dur * 0.3) });
  }

  /** A short sequence of `bar` calls, spaced evenly. Returns the end time. */
  function motif(ctx, at, freqs, gap, o) {
    freqs.forEach((f, i) => bar(ctx, Object.assign({}, o, { at: at + i * gap, f0: f })));
    return at + freqs.length * gap;
  }

  /**
   * 三种手的轻重。accent 在每一手自己的起伏之上整体挪一小步,都不比起伏大多少:它是手感,不是提示音。
   *   threat 实一点、亮一点;win 沉一点,落得住。(bp:石子那一半的多少)
   */
  const ACCENT = {
    threat: { gain: 1.15, bp: 1.2, cents: 20, dur: 1 },
    win: { gain: 1.25, bp: 0.85, cents: -60, dur: 1.33 },
  };
  /**
   * delayMs 毫秒之后(子碰到盘面的那一刻)在时间轴上是几点(v10.0)。声音从排上到真的响还要经过
   * 输出缓冲,按设备报的延迟提前这么多;排不进去就立刻响。
   */
  function when(ctx, delayMs) {
    const lag = Math.min(0.12, (ctx.baseLatency || 0) + (ctx.outputLatency || 0));
    return ctx.currentTime + Math.max(0, (delayMs || 0) / 1000 - lag);
  }
  function jitter(span) { return (Math.random() * 2 - 1) * span; }

  function playMove(color, accent, delayMs) {
    if (!enabled()) return;
    try {
      const ctx = ensureAudio();
      const a = ACCENT[accent] || { gain: 1, bp: 1, cents: 0, dur: 1 };
      const paper = onPaper(), D = global.GobanDraw, T = (delayMs || 240) / 1000;      // 画多久就响多久,和笔一起走
      const strokes = !paper ? null : color === "b" ? [0, 1, 2].map((k) => [T * k / 3, T / 3 * 0.9, 1 + jitter(0.12)]) : [[0, T, 1]];
      if (paper && accent === "win" && delayMs && D) strokes.push([T + D.STRIKE.at / 1000, D.STRIKE.dur / 1000, 1.25]);   // 赢了:划过五颗子的那一笔
      const data = paper ? scratch(ctx.sampleRate, strokes) : knock(ctx.sampleRate, color, a);
      const buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
      buf.getChannelData(0).set(data);
      const src = ctx.createBufferSource(), g = ctx.createGain();
      src.buffer = buf;
      g.gain.value = (paper ? PENCIL : LOUD) * a.gain * (1 + jitter(0.12));
      src.connect(g); g.connect(ctx.destination);
      src.start(when(ctx, paper ? 0 : delayMs));
    } catch (_) {}
  }

  /**
   * The three ways a game ends. One shape, three directions:
   *
   *   赢  C5→E5→G5→C6 上行，落在完整的大三和弦上
   *   输  G4→E4→C4 下行(同一个大三和弦,倒过来走)，落在纯五度上
   *   和  C5→G4 两个音，落在同一个纯五度上，最短
   *
   * 输为什么不用小调:小三度会把「这局结束了」念成「你错了」。倒着走的大三和弦
   * 说的是方向,不是评判;落点抽掉三度(只留纯五度)则连明暗都不表态。
   * 和局比输更短、更轻 —— 它连方向都没有。
   *
   * 之前这三种情况共用同一段上行琶音:电脑赢棋时应用也在奏凯歌。实测两次对局的
   * 音频图逐个音符相同(noise, osc, 523.25, 659.25, 783.99, 1046.5, 523.25,
   * 659.25, 783.99),那不是设计,是 place() 里 playWinSound() 无条件触发。
   *
   * @param {number} [delayMs] 最后一子还要多久落定
   * @param {'win'|'loss'|'draw'} outcome 站在**用户**的角度,不是站在赢家的角度
   */
  function playEnd(outcome, delayMs) {
    if (!enabled()) return;
    try {
      const ctx = ensureAudio();
      const t0 = when(ctx, delayMs);
      let tc, chord, sustain, peak;
      if (outcome === "loss") {
        tc = motif(ctx, t0, [392, 329.63, 261.63], 0.1,
          { peak: 0.09, dur: 0.42 }) + 0.02;
        chord = [261.63, 392];          // C4 + G4 — 纯五度,不表态
        sustain = 0.5; peak = 0.05;
      } else if (outcome === "draw") {
        tc = motif(ctx, t0, [523.25, 392], 0.1,
          { peak: 0.08, dur: 0.42 }) + 0.02;
        chord = [261.63, 392];
        sustain = 0.35; peak = 0.045;
      } else {
        tc = motif(ctx, t0, [523.25, 659.25, 783.99, 1046.5], 0.085,
          { peak: 0.11, dur: 0.42 }) + 0.02;
        chord = [523.25, 659.25, 783.99];
        sustain = 0.6; peak = 0.06;
      }
      chord.forEach((f) => bar(ctx, { at: tc, f0: f, peak: peak, dur: sustain * 1.4 }));
    } catch (_) {}
  }

  /**
   * 答题的反馈。刻意做得比对局结束小一个量级 —— 一轮练习要答几十次,
   * 每次都来一段琶音是灾难。两个音、0.12s,方向与 playEnd 同一套语汇。
   */
  function playAnswer(correct) {
    if (!enabled()) return;
    try {
      const ctx = ensureAudio();
      // 答题时棋子和判定是同一次点击,两个声音叠在一起会糊成一团。落在落子声的
      // 尾巴上(木板的余音几十毫秒),读起来就是「子落下 → 判定」两拍,和视觉上
      // 「棋子出现 → 标记染成红/绿」的顺序一致。用 Web Audio 的时间轴排,不用
      // setTimeout —— 前者是采样精确的,后者会被主线程的重绘挤开。
      motif(ctx, ctx.currentTime + 0.14, correct ? [659.25, 783.99] : [392, 329.63], 0.09,
        { peak: correct ? 0.07 : 0.06, dur: 0.26 });
    } catch (_) {}
  }

  global.GobanAudio = { init, playMove, playEnd, playAnswer };
})(typeof window !== "undefined" ? window : globalThis);
