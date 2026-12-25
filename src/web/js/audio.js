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
 *   init(isEnabled)            —— 接上「声音」开关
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

  function init(isEnabled) {
    if (typeof isEnabled === "function") enabled = isEnabled;
  }

  function ensureAudio() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  /** Cached short white-noise buffer — reused for every stone's "clack". */
  let noiseBuf = null;
  function noiseBuffer(ctx) {
    if (noiseBuf) return noiseBuf;
    const n = Math.floor(ctx.sampleRate * 0.06);
    noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    let seed = 0x2545f491; // deterministic — no Math.random needed
    for (let i = 0; i < n; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      d[i] = (seed / 0x40000000 - 1) * (1 - i / n); // fade toward silence
    }
    return noiseBuf;
  }

  /**
   * The one voice. Every pitched sound in the app is a call to this.
   *
   * `glide` exists because the stone body sweeps its pitch over 0.08s while
   * its envelope runs 0.12s — folding the two into one duration would have
   * changed a sound this version is not supposed to touch.
   *
   * @param {AudioContext} ctx
   * @param {{at:number, f0:number, f1?:number, glide?:number, peak:number,
   *          attack?:number, dur:number, tail?:number, type?:string}} o
   */
  function tone(ctx, o) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type || "triangle";
    osc.frequency.setValueAtTime(o.f0, o.at);
    // v3.3:落子的音高起伏走 detune(音分),不动 f0 —— f0 是这个声音的身份,
    // 闸门 AA 正是按黑 250 / 白 340 把落子声从旋律里剔出去的
    if (o.detune && osc.detune) osc.detune.setValueAtTime(o.detune, o.at);
    if (o.f1 && o.f1 !== o.f0) {
      osc.frequency.exponentialRampToValueAtTime(o.f1, o.at + (o.glide || o.dur));
    }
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

  /** A short sequence of `tone` calls, spaced evenly. Returns the end time. */
  function motif(ctx, at, freqs, gap, o) {
    freqs.forEach((f, i) => tone(ctx, Object.assign({}, o, { at: at + i * gap, f0: f })));
    return at + freqs.length * gap;
  }

  /**
   * 每一手的手感。v3.3 之前每一子的声音逐个采样相同,连下几手就是机器在敲。
   * 真的棋子每次落下的角度、力度都不一样,所以给三样东西各一点起伏:
   *   音高 ±3%(±50 音分以内)、清脆度(带通中心 ±6%)、力度(±12%)。
   * 再小听不出来,再大就像换了一副棋子。accent 在这之上整体挪一小步:
   *   threat 力度 ×1.15、带通 ×1.08、音高 +20 音分 —— 「啪」得实一点、亮一点;
   *   win    力度 ×1.25、带通 ×0.92、音高 −60 音分、木体音长 1/3 —— 沉一点,落得住。
   * 都比一手和下一手的随机起伏大不了多少:它是手感,不是提示音。
   */
  const ACCENT = {
    threat: { gain: 1.15, bp: 1.08, cents: 20, dur: 1 },
    win: { gain: 1.25, bp: 0.92, cents: -60, dur: 1.33 },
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

  // A stone on a wooden board is a percussive click (bandpassed noise) plus a
  // short woody body resonance — far more tactile than a bare sine beep.
  function playMove(color, accent, delayMs) {
    if (!enabled()) return;
    try {
      const ctx = ensureAudio();
      const t0 = when(ctx, delayMs);
      const a = ACCENT[accent] || { gain: 1, bp: 1, cents: 0, dur: 1 };
      const vel = a.gain * (1 + jitter(0.12));
      const cents = a.cents + jitter(45);
      // 1) the clack: brief bandpassed noise burst
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer(ctx);
      // 噪声缓冲是固定的那一段;播放速率和起播点各随机一点,每一下的「沙」都不一样
      if (src.playbackRate) src.playbackRate.value = 1 + jitter(0.04);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = (color === "b" ? 1650 : 2050) * a.bp * (1 + jitter(0.06));
      bp.Q.value = 0.9;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.22 * vel, t0);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.05);
      src.connect(bp); bp.connect(ng); ng.connect(ctx.destination);
      src.start(t0, Math.random() * 0.008); src.stop(t0 + 0.06);
      // 2) the body: fast-decaying woody tone, black lower than white.
      // v6:木板不是一个音。厚木受敲时,基音之上约 2.7 倍处还有一个更短的泛音 —— 有它才是「木」,
      // 只有基音听着像敲塑料盒。它走同一个 tone(),响度是基音的三成,四分之一的时间就没了
      tone(ctx, {
        at: t0,
        f0: color === "b" ? 250 : 340,
        f1: color === "b" ? 180 : 250,
        detune: cents,
        glide: 0.08, peak: 0.1 * vel, attack: 0.008, dur: 0.12 * a.dur, tail: 0.01,
      });
      tone(ctx, {
        at: t0, f0: color === "b" ? 675 : 918, type: "sine", detune: cents,
        peak: 0.03 * vel, attack: 0.004, dur: 0.035, tail: 0.01,
      });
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
          { peak: 0.09, attack: 0.02, dur: 0.26, tail: 0.02 }) + 0.02;
        chord = [261.63, 392];          // C4 + G4 — 纯五度,不表态
        sustain = 0.5; peak = 0.05;
      } else if (outcome === "draw") {
        tc = motif(ctx, t0, [523.25, 392], 0.1,
          { peak: 0.08, attack: 0.02, dur: 0.24, tail: 0.02 }) + 0.02;
        chord = [261.63, 392];
        sustain = 0.35; peak = 0.045;
      } else {
        tc = motif(ctx, t0, [523.25, 659.25, 783.99, 1046.5], 0.085,
          { peak: 0.11, attack: 0.02, dur: 0.24, tail: 0.02 }) + 0.02;
        chord = [523.25, 659.25, 783.99];
        sustain = 0.6; peak = 0.06;
      }
      chord.forEach((f) => tone(ctx, {
        at: tc, f0: f, type: "sine", peak: peak, attack: 0.04, dur: sustain, tail: 0.04,
      }));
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
      // 尾巴上(body 的包络是 0.12s),读起来就是「子落下 → 判定」两拍,和视觉上
      // 「棋子出现 → 标记染成红/绿」的顺序一致。用 Web Audio 的时间轴排,不用
      // setTimeout —— 前者是采样精确的,后者会被主线程的重绘挤开。
      motif(ctx, ctx.currentTime + 0.14, correct ? [659.25, 783.99] : [392, 329.63], 0.09,
        { peak: correct ? 0.07 : 0.06, attack: 0.012, dur: 0.12, tail: 0.01 });
    } catch (_) {}
  }

  global.GobanAudio = { init, playMove, playEnd, playAnswer };
})(typeof window !== "undefined" ? window : globalThis);
