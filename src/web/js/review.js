/**
 * Whole-game review: per-ply advantage curve + blunder detection + the review
 * modal's curve/list rendering + the persistent sidebar panel (v1.63).
 * Pure over deps injected via init() — reads game state through getters,
 * never mutates it. Jump/export glue and the modal open/close remain in app.js.
 *
 * v1.63 把失着分成三档证据,并且说出来:
 *   hard    可证明的战术事实:错失一步成五 / 漏防对手成五(coachFacts,按规则算)
 *   engine  引擎比较:同一局面同一预算,引擎的首选与实际着不同,且静态分差可见
 *   soft    局势波动:只有静态评估在对手应手后下滑,没有确定性证据
 * 第一遍(compute)是静态的、立即出;第二遍(deepen)在后台对每条 soft 失着跑一次
 * 引擎,把它升成 engine、或者撤掉(引擎也这么走)。曲线负责定位,关键手负责解释。
 * @module review
 */
(function (global) {
  const t = (k, p) => (global.GobanI18n ? global.GobanI18n.t(k, p) : k);
  const KNEE = 120;         // eval magnitude where the curve still has slope
  const DECISIVE = 20000;   // beyond this the position is won — clamp to ±1
  /** Advantage handed to the opponent by one move (static preview). */
  const BLUNDER_DROP = 0.45;
  /** Advantage drop on the search-backed curve (already includes opponent's reply). */
  const SEARCH_BLUNDER_DROP = 0.35;
  /** Below this threshold the mover was already in a forced loss — don't flag dead positions. */
  const HOPELESS_FLOOR = -0.92;
  /** 引擎比较:实际着与引擎首选的静态分差(压缩后)至少这么大才算「引擎更优」。 */
  const ENGINE_GAP = 0.08;
  /** …and at most this many, worst first: the flag rate scales with game
   *  length, so a loose 70-move game hit fourteen. A wall of red dots says
   *  no more than a blank curve did. */
  const MAX_BLUNDERS = 8;
  /** 后台引擎比较每次大约多久(ms),只用来排队和兜底。 */
  const DEEPEN_MS = 500;
  /** v17.6:真正管停的是这个 —— 按算了多少个局面,不按时间,同一局棋每次说的才一样。 */
  const DEEPEN_NODES = 100000;

  let deps = null;
  let data = null;
  /** 后台引擎比较的代际:invalidate() 递增,过期的结果一律丢弃。 */
  let deepenGen = 0;
  let deepenPromise = null;

  /**
   * @param {object} d
   * @param {() => {r:number,c:number}[]} d.getHistory
   * @param {() => number} d.getGameGen
   * @param {() => number} d.getViewIndex
   * @param {(n:number) => string[][]} d.boardAfter
   * @param {(n:number) => object|null} d.winLineAt
   * @param {(pre:string[][], color:string, played:object) => object|null} d.coachFacts
   * @param {(board:string[][], me:string) => number} d.evaluateBoard 曲线用的局面评估(v3.3 起是 C3 的)
   * @param {(board:string[][], me:string, toMove:string) => number} [d.searchScore] 引擎比较的分差用(C3 小搜索)
   * @param {(board:string[][], color:string) => {r,c}[]} [d.winCells] 规则版成五点
   * @param {(opts:object) => Promise<{r,c}|null>} [d.aiMoveAsync]
   */
  function init(d) { deps = d; }

  function invalidate() { data = null; deepenGen++; deepenPromise = null; }

  function getData() { return data; }

  /** 人机局里人执的那一色;双人局、打开的棋谱是 null —— 两边都是「自己」(v11.0) */
  function human() { return (deps.getHuman && deps.getHuman()) || null; }
  /** 电脑的失着照样检得出、点得开,但不和你的抢眼:芯片、曲线上的点都收成灰的 */
  function theirs(b) { const h = human(); return !!h && b.color !== h; }

  /**
   * Signed advantage from Black's perspective at ply i, compressed to [-1,1].
   *
   * Not tanh(raw/1200) any more. That saturated: evalStatic reaches 10^5 once
   * either side has a real threat and 10^10 near a five, so from about ply 7
   * every game read exactly 1.000000 to the end. Measured over 91 plies, 90
   * of them had a per-move change of exactly 0.000 — the curve was a flat
   * line at the ceiling and the blunder detector below it could never fire.
   *
   * A signed log spreads the range that actually varies (hundreds to a few
   * thousand) and treats anything past DECISIVE as won, which it is.
   */
  function squash(raw) {
    const s = raw < 0 ? -1 : 1;
    const a = Math.abs(raw);
    if (a >= DECISIVE) return s;
    return s * (Math.log1p(a / KNEE) / Math.log1p(DECISIVE / KNEE));
  }

  function advAt(i) {
    if (i > 0 && deps.winLineAt(i)) return (i - 1) % 2 === 0 ? 1 : -1; // someone just won
    return squash(deps.evaluateBoard(deps.boardAfter(i), "b"));
  }

  function sameCell(a, b) { return !!(a && b && a.r === b.r && a.c === b.c); }

  function detectBlunders(adv, history, fromSearch) {
    const N = history.length;
    let blunders = [];
    for (let i = 1; i <= N; i++) {
      const color = (i - 1) % 2 === 0 ? "b" : "w";
      const pre = deps.boardAfter(i - 1);
      const played = history[i - 1];
      const hard = deps.coachFacts(pre, color, played);
      let reasonKey = null;
      let drop = 0;
      let best = null;
      let punish = null;
      let kind = null;
      if (hard && hard.grade === "blunder") {
        kind = hard.kind || null;
        reasonKey = "coach." + kind;
        best = hard.best || null;
        // 漏防:对手下一手就能成五的那个点,既是「对手怎样惩罚」,也是「本该挡的点」
        if (kind === "missedBlock" && deps.winCells) {
          const after = pre.map((row) => row.slice());
          after[played.r][played.c] = color;
          const w = deps.winCells(after, color === "b" ? "w" : "b");
          if (w.length) { punish = w[0]; if (!best) best = w[0]; }
        }
      } else {
        const sgn = color === "b" ? 1 : -1;
        const before = sgn * adv[i - 1];
        const immediate = sgn * adv[i];
        // 搜索曲线的 adv[i] 已经搜了对手的应手,所以失着在当手立即显现;
        // 静态曲线看对手应手后的 adv[i + 1],同时不放过当手就送给对手必胜(immediate <= -0.95)的局面。
        const after = fromSearch ? immediate : Math.min(immediate, sgn * adv[Math.min(i + 1, N)]);
        drop = before - after;
        const threshold = fromSearch ? SEARCH_BLUNDER_DROP : BLUNDER_DROP;
        const collapsed = immediate <= -0.95;
        if (before > HOPELESS_FLOOR && (drop >= threshold || collapsed)) {
          reasonKey = "review.blunderReason";
        }
      }
      if (reasonKey) {
        blunders.push({
          i, color, reasonKey, drop,
          // 存键不存译文:这份数据会活过一次语言切换(终局卡、侧栏、导出都读它)
          get reason() { return t(this.reasonKey); },
          hard: !!(hard && hard.grade === "blunder"),
          tier: hard && hard.grade === "blunder" ? "hard" : "soft",
          kind: kind, motif: null, best: best, punish: punish, gap: 0,
        });
      }
    }
    if (blunders.length > MAX_BLUNDERS) {
      const keep = blunders.slice().sort((a, b) => (theirs(a) - theirs(b)) || (b.hard - a.hard) || (b.drop - a.drop)).slice(0, MAX_BLUNDERS);
      const keepSet = new Set(keep.map((x) => x.i));
      blunders = blunders.filter((x) => keepSet.has(x.i));
    }
    return blunders;
  }

  function summarize(blunders) {
    let bCount = 0, wCount = 0;
    for (const b of blunders) { if (b.color === "b") bCount++; else wCount++; }
    return { b: bCount, w: wCount };
  }

  // ---- 算过的复盘记下来(v17.6):再打开同一局不用重算。结论变了才作废;不进备份,丢了再算一遍就是 ----
  // KEPT_REV:复盘的结论最后一次变是哪一版(v17.7,此前每升一版都作废)。test-game 按代码指纹看着它
  const KEPT_KEY = "goban.v17.reviews", KEPT_MAX = 60, KEPT_REV = "17.6.0";
  let kept = null;
  const keptKey = () => (human() || "-") + (deps.getRenju && deps.getRenju() ? "r" : "f") + deps.getHistory().map((m) => (m.r * 15 + m.c).toString(36).padStart(2, "0")).join("");
  function loadKept() {
    if (kept) return kept;
    kept = [];
    try {
      const o = JSON.parse(global.GobanHost.storageGet(KEPT_KEY));
      if (o && o.v === KEPT_REV && Array.isArray(o.list)) kept = o.list.filter((e) => e && typeof e.k === "string" && Array.isArray(e.adv) && Array.isArray(e.blunders));
    } catch (_) {}
    return kept;
  }
  function keep(d) {
    if (!global.GobanHost) return;
    const k = keptKey(), list = loadKept().filter((e) => e.k !== k);
    list.unshift({
      k: k, adv: d.adv.map((x) => Math.round(x * 1000) / 1000), turning: d.turning, seal: d.seal,
      blunders: d.blunders.map((b) => { const o = Object.assign({}, b); delete o.reason; return o; }),
    });
    kept = list.slice(0, KEPT_MAX);
    if (!global.GobanHost.storageSet(KEPT_KEY, JSON.stringify({ v: KEPT_REV, list: kept }))) global.GobanHost.storageRemove(KEPT_KEY);
  }
  function recall(N) {
    if (N < 2 || !global.GobanHost) return null;
    const k = keptKey(), e = loadKept().find((x) => x.k === k && x.adv.length === N + 1);
    if (!e) return null;
    const c = JSON.parse(JSON.stringify(e));
    for (const b of c.blunders) Object.defineProperty(b, "reason", { enumerable: true, get() { return t(this.reasonKey); } });
    return c;
  }

  /** Analyze the whole game: per-ply Black-advantage + flagged blunders. */
  function compute() {
    const history = deps.getHistory();
    const gen = deps.getGameGen();
    const N = history.length;
    if (data && data.gen === gen && data.len === N) return data;
    const opening = deps.identifyOpening ? deps.identifyOpening(history) : null, old = recall(N);
    if (old) {
      data = { adv: old.adv, blunders: old.blunders, summary: summarize(old.blunders), opening, gen, len: N, swept: true, deepened: true, deepening: false, turning: old.turning, seal: old.seal };
      return data;
    }
    const adv = [];
    for (let i = 0; i <= N; i++) adv.push(advAt(i));
    const blunders = detectBlunders(adv, history, false);
    data = { adv, blunders, summary: summarize(blunders), opening, gen, len: N, swept: false, deepened: false, deepening: false };
    return data;
  }

  /**
   * 某一着之后,从 color 视角的压缩评估。v3.3:有 searchScore 时用它(C3 在同一个拟合评估上
   * 的一次小预算搜索,轮到对手走)—— 引擎首选常是一手冲四、一手做杀,它的好处在两三手之后
   * 才兑现;静态评估看「这一手之后」只会觉得差不多,于是升不成「引擎更优」、退回软失着。
   */
  function scoreAfter(board, mv, color) {
    const b = board.map((row) => row.slice());
    b[mv.r][mv.c] = color;
    const opp = color === "b" ? "w" : "b";
    return squash(deps.searchScore ? deps.searchScore(b, color, opp) : deps.evaluateBoard(b, color));
  }

  /**
   * 第二遍:先用 worker 做整局小预算搜索扫描(替换静态曲线并重算真实失着点),
   * 再对每条 soft 失着问引擎比较并提取确定性五子棋战术事实(漏冲四杀 / 放活四 / 放冲四杀 / 放双杀)。
   */
  function deepen(opts) {
    const d = compute();
    if (!deps.aiMoveAsync || d.deepened || d.deepening) return deepenPromise || Promise.resolve(d);
    const gen = deepenGen;
    const difficulty = (opts && opts.difficulty) || "hard";
    const onProgress = (opts && opts.onProgress) || function () {};
    d.deepening = true;
    d.seeking = !d.turning && !!deps.turningPointAsync && !!loserOf();
    const history = deps.getHistory();
    // 换了局、悔了棋也算过期:再去读「第 n 手之后的盘面」会读到别的局上(v13.0)
    const stale = () => gen !== deepenGen || deps.getGameGen() !== d.gen || deps.getHistory().length !== d.len;
    let done = 0;
    let unresolved = 0;
    const run = async () => {
      // Phase 1 (v4.0):整局搜索扫描,替换静态曲线的冲四锯齿并找回必死前的真实转折手
      if (!d.swept && deps.reviewSweepAsync && history.length >= 2) {
        let scores = null;
        try {
          scores = await deps.reviewSweepAsync({
            moves: history,
            renju: !!(deps.getRenju && deps.getRenju()),
            nodeBudget: 2500,
            isStale: stale,
          });
        } catch (_) { scores = null; }
        if (stale()) return d;
        if (scores && scores.length === history.length + 1) {
          d.adv = scores.map((s, idx) => (idx > 0 && deps.winLineAt(idx)) ? ((idx - 1) % 2 === 0 ? 1 : -1) : squash(s));
          d.blunders = detectBlunders(d.adv, history, true);
          d.summary = summarize(d.blunders);
          d.swept = true;
          onProgress(0, d.blunders.length);
        }
      }
      await findTurning(d, stale);
      await findSeal(d, stale);
      if (stale()) return d;
      onProgress(0, d.blunders.length);
      const soft = d.blunders.filter((b) => !b.asked && (b.tier === "soft" || (b.tier === "hard" && !b.best)));
      const renju = !!(deps.getRenju && deps.getRenju());
      for (const b of soft) {
        if (stale()) return d;
        const pre = deps.boardAfter(b.i - 1);
        const played = history[b.i - 1];
        let best = null;
        try {
          best = await deps.aiMoveAsync({ board: pre, side: b.color, difficulty: difficulty, timeMs: DEEPEN_MS, nodeBudget: DEEPEN_NODES, bg: true, isStale: stale });
        } catch (_) { best = null; }
        if (stale()) return d;
        // null 不是「引擎也这么走」:worker 出错或被重建时悬着的请求以 null 了结。
        if (!best) { unresolved++; done++; onProgress(done, soft.length); continue; }
        b.asked = true;
        if (b.tier === "soft") {
          if (sameCell(best, played)) {
            d.blunders = d.blunders.filter((x) => x !== b);
          } else {
            const bestSc = scoreAfter(pre, best, b.color);
            const playedSc = scoreAfter(pre, played, b.color);
            const gap = bestSc - playedSc;
            b.gap = gap;
            if (gap >= ENGINE_GAP) {
              b.tier = "engine";
              b.best = best;
              b.reasonKey = "review.engineReason";
              const after = pre.map((row) => row.slice());
              after[played.r][played.c] = b.color;
              const oppC = b.color === "b" ? "w" : "b";
              try {
                const reply = await deps.aiMoveAsync({ board: after, side: oppC, difficulty: difficulty, timeMs: DEEPEN_MS, nodeBudget: DEEPEN_NODES, bg: true, isStale: stale });
                if (stale()) return d;
                b.punish = reply || null;
              } catch (_) { b.punish = null; }
              // 句子说的点和盘上标的点必须是同一个:有诊断时标诊断的那一点,不标引擎另选的应手(v7.0,B34)
              // v4.0 + v5.0:用引擎确定性诊断提取五子棋全量战术语言(有证据才说,没证据保持通用引擎解释)
              if (deps.diagnosePosition) {
                try {
                  const preDiag = deps.diagnosePosition(pre, b.color, renju);
                  const afterDiag = deps.diagnosePosition(after, oppC, renju);
                  if (preDiag && preDiag.ownOpenFour && !sameCell(preDiag.ownOpenFour, played) && bestSc >= 0.85 && playedSc < 0.70) {
                    b.motif = "missedOpen4";
                    b.reasonKey = "review.motif.missedOpen4";
                    b.best = preDiag.ownOpenFour;
                  } else if (preDiag && preDiag.ownFork && !sameCell(preDiag.ownFork, played) && bestSc >= 0.85 && playedSc < 0.70) {
                    b.motif = "missedFork";
                    b.reasonKey = "review.motif.missedFork";
                    b.best = preDiag.ownFork;
                  } else if (preDiag && preDiag.ownVcf && !sameCell(preDiag.ownVcf, played) && bestSc >= 0.95 && playedSc < 0.85) {
                    b.motif = "missedVcf";
                    b.reasonKey = "review.motif.missedVcf";
                    b.best = preDiag.ownVcf;
                  } else if (preDiag && preDiag.ownVct && !sameCell(preDiag.ownVct, played) && bestSc >= 0.85 && playedSc < 0.70) {
                    b.motif = "missedVct";
                    b.reasonKey = "review.motif.missedVct";
                    b.best = preDiag.ownVct;
                  } else if (renju && b.color === "b" && afterDiag && afterDiag.renjuTrap) {
                    b.motif = "renjuTrap";
                    b.reasonKey = "review.motif.renjuTrap";
                    b.punish = afterDiag.renjuTrap;
                  } else if (afterDiag && afterDiag.ownOpenFour) {
                    b.motif = "allowedOpen4";
                    b.reasonKey = "review.motif.allowedOpen4";
                    b.punish = afterDiag.ownOpenFour;
                  } else if (afterDiag && afterDiag.ownFork) {
                    b.motif = "allowedFork";
                    b.reasonKey = "review.motif.allowedFork";
                    b.punish = afterDiag.ownFork;
                  } else if (afterDiag && afterDiag.ownVcf) {
                    b.motif = "allowedVcf";
                    b.reasonKey = "review.motif.allowedVcf";
                    b.punish = afterDiag.ownVcf;
                  }
                } catch (_) {}
              }
            }
          }
        } else if (!sameCell(best, played)) {
          b.best = best;
        }
        done++;
        onProgress(done, soft.length);
      }
      if (stale()) return d;
      d.summary = summarize(d.blunders);
      d.deepened = unresolved === 0;
      d.gaveUp = !d.deepened;
      d.deepening = false;
      if (d.deepened && d.swept && !d.partial) keep(d);
      return d;
    };
    deepenPromise = run().catch(() => { d.deepening = d.seeking = false; d.gaveUp = true; return d; });
    return deepenPromise;
  }

  /** 要找转折的那一方:输的一方;人机局只在人输的时候找 */
  function loserOf() {
    const n = deps.getHistory().length;
    if (n < 2 || !deps.winLineAt(n)) return null;
    const loser = (n - 1) % 2 === 0 ? "w" : "b", h = human();
    return h && h !== loser ? null : loser;
  }

  /**
   * v17.1:人赢了电脑,也从终局往回试 —— 电脑最后一次还守得住的那一手,它的下一手就是胜势开始的地方。
   * 落在成五那一手上就不说了:那只是漏挡一个四。那一手自己是可证明的失着(放着五不下)也不说。
   */
  function wonBy() {
    const n = deps.getHistory().length, h = human();
    if (!h || n < 2 || !deps.winLineAt(n)) return null;
    return ((n - 1) % 2 === 0 ? "b" : "w") === h ? h : null;
  }
  async function findSeal(d, stale) {
    const me = wonBy(), history = deps.getHistory();
    if (!me || d.seal != null || !deps.turningPointAsync) return;
    let p = null;
    try { p = await deps.turningPointAsync({ moves: history, loser: me === "b" ? "w" : "b", renju: !!(deps.getRenju && deps.getRenju()), isStale: stale }); } catch (_) { p = null; }
    if (stale()) return;
    if (!p || p.cut) d.partial = true;
    const at = p && p.ply ? p.ply + 1 : 0;
    d.seal = at > 0 && at < history.length && !d.blunders.some((b) => b.i === at && b.tier === "hard") ? at : 0;
    if (d.seal) { d.blunders = d.blunders.filter((b) => b.i !== at); d.summary = summarize(d.blunders); }
  }

  /**
   * v13.0:「值得记住的一手」是输方最后一次还守得住的那一手,由引擎从终局往回试出来(ai3.js turningPoint)。
   * 本来就在失着里的,只补上解释;不在的,补成一条。算不出(没有后台线程)就维持原来的挑法。
   */
  async function findTurning(d, stale) {
    if (!d.seeking) return;
    const loser = loserOf(), history = deps.getHistory(), renju = !!(deps.getRenju && deps.getRenju());
    let p = null;
    try { p = await deps.turningPointAsync({ moves: history, loser: loser, renju: renju, isStale: stale }); } catch (_) { p = null; }
    if (stale()) return;
    d.seeking = false;
    if (!p || p.cut) d.partial = true;   // 没算完的结论不记下来,下次再开重新算
    if (!p) return;
    d.turning = { ply: p.ply, color: loser };
    if (!p.ply) return;
    let b = d.blunders.find((x) => x.i === p.ply);
    if (!b) {
      b = { i: p.ply, color: loser, drop: 0, hard: false, kind: null, gap: 0, get reason() { return t(this.reasonKey); } };
      d.blunders.push(b);
      d.blunders.sort((x, y) => x.i - y.i);
      d.summary = summarize(d.blunders);
    }
    b.asked = true;
    if (b.tier === "hard") { if (!b.best) b.best = p.best; return; }
    b.tier = "engine"; b.best = p.best; b.punish = p.at;
    // 先看自己是不是放过了赢棋,再说对手得到了什么
    const own = deps.diagnosePosition ? deps.diagnosePosition(deps.boardAfter(p.ply - 1), loser, renju) : null, did = history[p.ply - 1];
    const missed = own && [["missedOpen4", own.ownOpenFour], ["missedVcf", own.ownVcf]].find((x) => x[1] && !sameCell(x[1], did));
    if (missed) { b.motif = missed[0]; b.best = missed[1]; b.punish = null; }
    else b.motif = { open4: "allowedOpen4", fork: "allowedFork", vcf: "allowedVcf", vct: "allowedVct" }[p.why] || "turned";
    b.reasonKey = "review.motif." + b.motif;
  }

  /** v3.3:芯片的提示里不再挂「可证明 / 引擎比较 / 局势波动」这些工程词 —— 确定性改由实心 /
   *  空心(芯片、曲线上的点、棋盘上的标记)表达。这里只留给导出与调试用。 */
  function tierLabel(b) {
    if (b.tier === "hard") return t("review.tier.hard");
    if (b.tier === "engine") return t("review.tier.engine");
    return t(data && (data.deepened || !deps.aiMoveAsync) ? "review.tier.soft" : "review.tier.pending");
  }

  function coord(p) {
    return p ? String.fromCharCode(65 + p.c) + (15 - p.r) : "";
  }
  /** 坐标只在用户开着坐标时才说,而且一条解释里只说一次:棋盘上的标记已经指出了「哪里」 */
  function cellNote(p) {
    return p && deps.getShowCoords && deps.getShowCoords() ? " " + coord(p) : "";
  }

  /** 对手的落点在盘上画成什么:枫木上是红圈,练习本上是红叉(v17.5,后手的子就是圆圈) */
  function markName() { return t(typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "notebook" ? "review.mark.paper" : "review.mark"); }

  /**
   * 一条失着的解释:一两句人话。v3.3 起不再逐句复述坐标(「当时…在 H8 / 你落在了 O1 / 替代:H8」),
   * 「哪里」交给棋盘上的标记(见 marks):实心点是更好的一手,红圈是对手的落点,细线是对手的那条威胁。
   * 每一句仍来自可验证的事实(成五点 / 引擎首选),不由自由文本模型编造。
   */
  function explain(i) {
    const d = compute();
    const b = d.blunders.find((x) => x.i === i);
    if (!b) return null;
    const lines = [];
    if (b.kind === "missedWin") {
      lines.push(t("review.ex.missedWin", { cell: cellNote(b.best) }));
    } else if (b.kind === "missedBlock") {
      lines.push(t("review.ex.missedBlock", { cell: cellNote(b.punish || b.best), mark: markName() }));
    } else if (b.tier === "engine") {
      if (b.motif === "missedOpen4") {
        lines.push(t("review.ex.missedOpen4", { cell: cellNote(b.best) }));
      } else if (b.motif === "missedFork") {
        lines.push(t("review.ex.missedFork", { cell: cellNote(b.best) }));
      } else if (b.motif === "missedVcf") {
        lines.push(t("review.ex.missedVcf", { cell: cellNote(b.best) }));
      } else if (b.motif === "missedVct") {
        lines.push(t("review.ex.missedVct", { cell: cellNote(b.best) }));
      } else if (b.motif === "renjuTrap") {
        lines.push(t("review.ex.renjuTrap", { cell: cellNote(b.punish), mark: markName() }));
        if (b.best) lines.push(t("review.ex.engine", { cell: cellNote(b.best) }));
      } else if (b.motif === "allowedOpen4") {
        lines.push(t("review.ex.allowedOpen4", { cell: cellNote(b.punish), mark: markName() }));
        if (b.best) lines.push(t("review.ex.engine", { cell: cellNote(b.best) }));
      } else if (b.motif === "allowedFork") {
        lines.push(t("review.ex.allowedFork", { cell: cellNote(b.punish), mark: markName() }));
        if (b.best) lines.push(t("review.ex.engine", { cell: cellNote(b.best) }));
      } else if (b.motif === "allowedVcf") {
        lines.push(t("review.ex.allowedVcf", { cell: cellNote(b.punish), mark: markName() }));
        if (b.best) lines.push(t("review.ex.engine", { cell: cellNote(b.best) }));
      } else if (b.motif === "allowedVct" || b.motif === "turned") {
        lines.push(t("review.ex." + b.motif, { cell: cellNote(b.punish), mark: markName() }));
        if (b.best) lines.push(t("review.ex.hold", { cell: cellNote(b.best) }));
      } else {
        lines.push(t("review.ex.engine", { cell: cellNote(b.best) }));
        if (b.punish) lines.push(t("review.ex.punish", { mark: markName() }));
      }
    } else {
      lines.push(t("review.ex.soft"));
    }
    return { i: i, color: b.color, tier: b.tier, motif: b.motif || null, label: tierLabel(b), reason: b.reason, lines: lines, best: b.best, punish: b.punish, firm: b.tier !== "soft" };
  }

  /**
   * 复盘时画在主棋盘上的标记(第 i 手之后的局面上):
   *   best   这一手本该下的点 —— firm 时实心,只是「可再看」时空心
   *   punish 对手接下来的落点(成五点 / 引擎给的惩罚手),红圈
   *   line   对手借 punish 连起来的那条线(≥ 3 子,允许一个空),只画两端
   * 没有失着的手回 null。
   */
  function marks(i) {
    if (!data) return null;
    const b = data.blunders.find((x) => x.i === i);
    if (!b) return null;
    const board = deps.boardAfter(i);
    const empty = (p) => p && board[p.r] && !board[p.r][p.c];
    const best = empty(b.best) ? b.best : null;
    // 漏防时该挡的点就是对手的成五点:两样都画,红圈里一颗实心点 —— 「这里,你得下在这里」
    const punish = empty(b.punish) ? b.punish : null;
    const oppo = b.color === "b" ? "w" : "b";
    const p = b.punish && empty(b.punish) ? b.punish : null;
    return { best: best, punish: punish, line: p ? threatLine(board, p, oppo) : null, firm: b.tier !== "soft" };
  }

  /** 过 p(假设 color 落在这里)子数最多的那个方向上的连线两端;不足 3 子回 null */
  function threatLine(board, p, color) {
    const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
    const at = (r, c) => (r === p.r && c === p.c ? color : r >= 0 && r < 15 && c >= 0 && c < 15 ? board[r][c] : null);
    let best = null, bestN = 0;
    for (const [dr, dc] of DIRS) {
      const ends = [];
      let n = 1;
      for (const sgn of [1, -1]) {
        let r = p.r, c = p.c, gap = 0, last = { r: p.r, c: p.c };
        for (let k = 1; k <= 5; k++) {
          r += dr * sgn; c += dc * sgn;
          const v = at(r, c);
          if (v === color) { n++; last = { r, c }; continue; }
          if (v === "" && gap === 0 && at(r + dr * sgn, c + dc * sgn) === color) { gap = 1; continue; }
          break;
        }
        ends.push(last);
      }
      if (n > bestN) { bestN = n; best = ends; }
    }
    return bestN >= 3 ? best : null;
  }

  /**
   * 本局「值得记住的一手」:输的一方先给转折的那一手(见 findTurning);其余优先可证明战术,其次引擎比较,再次分差最大。
   * 转折还没找到时先不给 —— 给了又换,人已经点下去了。找过了、哪一手都守不住,也不给:没有哪一手能背这个锅。
   */
  function keyMoves(color) {
    const d = compute(), turn = d.turning && d.turning.color === color ? d.turning : null;
    if (color && color === loserOf() && (d.seeking || (turn && !turn.ply))) return [];
    // 只从站得住的两档里挑(v1.64):「局势波动」只有静态分差,自己都不算结论,
    // 不该被终局卡说成「本局值得记住的一手」
    const rank = { hard: 0, engine: 1 }, at = turn ? turn.ply : 0;
    return d.blunders
      .filter((b) => (!color || b.color === color) && b.tier in rank)
      .sort((a, b) => ((b.i === at) - (a.i === at)) || (rank[a.tier] - rank[b.tier]) || (b.drop - a.drop) || (b.gap - a.gap))
      .slice(0, 3);
  }

  let curveX0 = 6, curveW = 0;
  /** 曲线上横坐标 px(相对画布左缘)对应第几手 —— 与 drawCurve 同一套几何 */
  function curveIndexAt(px, cssW) {
    if (!data || data.adv.length < 2) return -1;
    const w = curveW || Math.max(1, cssW - curveX0 - 4);
    const frac = (px - curveX0) / w;
    return Math.round(Math.min(1, Math.max(0, frac)) * (data.adv.length - 1));
  }

  function drawCurve() {
    const cv = document.getElementById("review-curve");
    if (!cv || !data) return;
    // 上限与另外两块画布同一条:主棋盘实测 3× 重建 74.2ms(2× 为 33.5ms),
    // 练习棋盘 v1.39 起也封在 2×。这里此前不封顶,实测 dpr=3 时位图 1008×282。
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = cv.clientWidth || 320;
    const cssH = cv.clientHeight || 96;
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);
    const adv = data.adv;
    const n = adv.length;
    const pad = 8; // 点最大半径 6.5:顶到头的那一点也要画得全
    const x0 = 20;
    const w = Math.max(1, cssW - x0 - pad);
    const h = cssH - pad * 2;
    curveX0 = x0; curveW = w;
    const x = (i) => x0 + (n <= 1 ? 0 : (i / (n - 1)) * w);
    const y = (v) => pad + (1 - (v + 1) / 2) * h; // +1 top (black), −1 bottom (white)
    const css = getComputedStyle(cv); // 直接画在盘面上时朱色深一点,画在卡片上时不用
    const token = (name) => css.getPropertyValue(name).trim();
    const bad = token("--red"), muted = token("--muted"), table = token("--panel"), ink = token("--text");
    const mid = y(0), viewIndex = deps.getViewIndex();
    const trace = () => {
      g.moveTo(x(0), y(adv[0]));
      for (let i = 1; i < n; i++) g.lineTo(x(i), y(adv[i]));
    };
    // v12.0:一根细线,线与零线之间一片淡墨;左端一黑一白两颗小子说明哪边是谁
    g.beginPath(); trace(); g.lineTo(x(n - 1), mid); g.lineTo(x(0), mid); g.closePath();
    g.globalAlpha = 0.09; g.fillStyle = ink; g.fill();
    // 零线落在整行物理像素上,否则是两行半调
    const snap = Math.round(mid * dpr) / dpr + 0.5 / dpr;
    g.globalAlpha = 0.28; g.strokeStyle = ink; g.lineWidth = 1 / dpr;
    g.beginPath(); g.moveTo(x0, snap); g.lineTo(x0 + w, snap); g.stroke();
    g.globalAlpha = 1; g.lineWidth = 1.5; g.lineJoin = g.lineCap = "round";
    g.beginPath(); trace(); g.stroke();
    const paper = document.documentElement.getAttribute("data-theme") === "notebook" && global.GobanDraw ? global.GobanDraw.THEMES.notebook : null;
    if (paper) [[mid - h / 4, paper.pencilB], [mid + h / 4, paper.pencilW]].forEach(([cy, line], k) => {   // 练习本:小三角、小圆圈
      g.beginPath();
      if (k) g.arc(8, cy, 3.8, 0, Math.PI * 2); else { g.moveTo(8, cy - 4.8); g.lineTo(12.4, cy + 3.2); g.lineTo(3.6, cy + 3.2); g.closePath(); }
      g.fillStyle = paper.paper; g.fill(); g.strokeStyle = line; g.lineWidth = 1.5; g.stroke();
    });
    else for (const [cy, fill] of [[mid - h / 4, "#1d1d1f"], [mid + h / 4, "#fdfcf9"]]) {
      g.beginPath(); g.arc(8, cy, 4, 0, Math.PI * 2);
      g.fillStyle = fill; g.fill(); g.strokeStyle = muted; g.lineWidth = 0.75; g.stroke();
    }
    // 正在看的那一手
    if (viewIndex >= 0 && viewIndex < n) {
      g.strokeStyle = ink; g.lineWidth = 1; g.globalAlpha = 0.45;
      g.beginPath(); g.moveTo(x(viewIndex), 0); g.lineTo(x(viewIndex), cssH); g.stroke(); g.globalAlpha = 1;
    }
    const spots = document.getElementById("review-side-chips");
    if (spots) for (const el of spots.children) {
      const i = Number(el.dataset.i);
      el.style.left = x(i) + "px"; el.style.top = y(adv[i]) + "px";
    }
    // 失着:站得住的实心,只是波动的空心。朱点外留一圈白
    for (const b of data.blunders.slice().sort((a, c) => theirs(c) - theirs(a))) {
      const soft = b.tier === "soft";
      if (theirs(b)) {
        if (soft) continue;
        g.beginPath(); g.arc(x(b.i), y(adv[b.i]), 2.5, 0, Math.PI * 2);
        g.fillStyle = table; g.fill(); g.strokeStyle = muted; g.lineWidth = 1; g.stroke();
        continue;
      }
      const k = w < 140 ? 0.72 : 1, cur = b.i === viewIndex ? 1.5 : 0;   // 栏窄时点小一号,不挤成一团
      // 正在看的那一处大一圈
      g.beginPath(); g.arc(x(b.i), y(adv[b.i]), (soft ? 3.5 : 5) * k + cur, 0, Math.PI * 2);
      g.fillStyle = table; g.fill();
      if (soft) { g.strokeStyle = bad; g.lineWidth = 1.25; g.stroke(); continue; }
      g.beginPath(); g.arc(x(b.i), y(adv[b.i]), 3.5 * k + cur, 0, Math.PI * 2);
      g.fillStyle = bad; g.fill();
    }
    if (data.seal) {
      const k = w < 140 ? 0.72 : 1, cur = viewIndex === data.seal ? 1.5 : 0;
      g.beginPath(); g.arc(x(data.seal), y(adv[data.seal]), 5 * k + cur, 0, Math.PI * 2); g.fillStyle = table; g.fill();
      g.beginPath(); g.arc(x(data.seal), y(adv[data.seal]), 3.5 * k + cur, 0, Math.PI * 2); g.fillStyle = ink; g.fill();
    }
  }

  /**
   * 复盘面板(v1.64 起是唯一的复盘面):曲线、失着、当前查看那一手的解释。
   * app.js 在 sync() 里调用;只在复盘已算过且面板被打开时显示。
   */
  let sideOpen = false;
  /** 从第 n 手往前 / 往后最近的一处失着(只数曲线上画着的);没有就回 0 */
  function neighbour(n, dir) {
    const l = compute().blunders.filter((b) => (b.tier !== "soft" || !theirs(b)) && (b.i - n) * dir > 0).map((b) => b.i);
    if (data.seal && (data.seal - n) * dir > 0) l.push(data.seal);
    return l.length ? (dir > 0 ? Math.min(...l) : Math.max(...l)) : 0;
  }
  function setSideOpen(v) { sideOpen = !!v; }
  function isSideOpen() { return sideOpen; }

  /** 失着就是曲线上的那个点(v13.0,此前另有一排带数字的芯片,说的是同一件事)。看得见的点画在画布上,这里是盖在上面的按钮:点得中、Tab 得到、读得出 */
  function chip(b, viewIndex) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "review-chip tier-" + b.tier + (theirs(b) ? " theirs" : "") + (b.i === viewIndex ? " cur" : "");
    el.dataset.i = b.i;
    el.title = t("review.blunderRow", { n: b.i, color: t(b.color === "b" ? "side.black" : "side.white") }) + " · " + b.reason;
    el.setAttribute("aria-label", el.title);
    if (b.i === viewIndex) el.setAttribute("aria-current", "true");
    return el;
  }

  /** 胜势开始的那一手:曲线上一颗亮点 */
  function sealChip(viewIndex) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "review-chip seal" + (data.seal === viewIndex ? " cur" : "");
    el.dataset.i = data.seal;
    el.title = t("endcard.keyOwn", { n: data.seal, reason: t("review.seal") });
    el.setAttribute("aria-label", el.title);
    if (data.seal === viewIndex) el.setAttribute("aria-current", "true");
    return el;
  }

  function renderSide() {
    const el = document.getElementById("review-side");
    if (!el) return;
    const show = sideOpen && !!data && deps.getHistory().length >= 2;
    el.hidden = !show;
    if (!show) return;
    const stat = document.getElementById("review-stat");
    // 头上的数只数站得住的两档;折叠着的「局势波动」由它自己那枚芯片说
    const firmOf = (c) => data.blunders.filter((b) => b.color === c && b.tier !== "soft").length;
    // v17.4:还没看完就写「失着 0」是说早了
    const pending = !data.deepened && !!deps.aiMoveAsync && !data.gaveUp, none = !data.blunders.some((b) => b.tier !== "soft");
    if (stat) stat.textContent = pending && none ? "" : human() ? t("review.side.statOwn", { n: firmOf(human()) }) : t("review.side.stat", { b: firmOf("b"), w: firmOf("w") });
    const openingEl = document.getElementById("review-opening");
    if (openingEl) {
      if (data.opening) {
        openingEl.hidden = false;
        openingEl.textContent = t("opening." + data.opening.id);
      } else {
        openingEl.hidden = true;
        openingEl.textContent = "";
      }
    }
    const numsBtn = document.getElementById("review-nums");
    if (numsBtn && deps.getMoveNums) {
      const on = !!deps.getMoveNums();
      numsBtn.classList.toggle("active", on);
      numsBtn.setAttribute("aria-pressed", on ? "true" : "false");
    }
    const prog = document.getElementById("review-progress");
    if (prog) prog.hidden = !data.deepening;
    const note = document.getElementById("review-renju-note");
    if (note) note.hidden = !(deps.getRenju && deps.getRenju());
    const chips = document.getElementById("review-side-chips");
    const viewIndex = deps.getViewIndex();
    if (chips) {
      const held = document.activeElement && chips.contains(document.activeElement) ? document.activeElement.dataset.i : null;
      chips.innerHTML = "";
      for (const b of data.blunders) if (b.tier !== "soft" || !theirs(b)) chips.appendChild(chip(b, viewIndex));
      if (data.seal) chips.appendChild(sealChip(viewIndex));
      const back = held && chips.querySelector('[data-i="' + held + '"]');
      if (back) back.focus({ preventScroll: true });
    }
    const ex = document.getElementById("review-side-explain");
    const actions = document.getElementById("review-side-actions");
    const sb = deps.getSandbox ? deps.getSandbox() : null;
    const inSb = !!(sb && sb.moves && sb.moves.length > 0);
    const info = inSb ? null : explain(viewIndex);
    if (ex) {
      ex.innerHTML = "";
      if (inSb) {
        const head = document.createElement("div");
        head.className = "rs-head";
        head.textContent = t("review.sb.head", { n: sb.fromPly });
        ex.appendChild(head);
        const detail = document.createElement("div");
        detail.className = "muted";
        if (sb.winLine) {
          const lastColor = sb.moves[sb.moves.length - 1].color;
          detail.textContent = t("review.sb.win", {
            count: sb.moves.length,
            who: t(lastColor === "b" ? "side.black" : "side.white"),
          });
        } else if (sb.busy) {
          detail.textContent = t("review.sb.thinking");
        } else {
          const nextC = (sb.fromPly + sb.moves.length) % 2 === 0 ? "b" : "w";
          detail.textContent = t("review.sb.status", {
            count: sb.moves.length,
            who: t(nextC === "b" ? "side.black" : "side.white"),
          });
        }
        ex.appendChild(detail);
        // v5.0:盘上试下实时局势与确定性战术读数(复用于现有解释区,不增加任何按钮或卡片)
        if (!sb.winLine && !sb.busy && sb.eval && typeof sb.eval.scoreBlack === "number") {
          const sc = sb.eval.scoreBlack;
          const abs = Math.abs(sc);
          const lead = sc >= 0 ? t("side.black") : t("side.white");
          const verdict = abs >= 900000
            ? t("review.sb.eval.win", { who: lead })
            : abs >= 1800
              ? t("review.sb.eval.clear", { who: lead })
              : abs >= 550
                ? t("review.sb.eval.edge", { who: lead })
                : t("review.sb.eval.even");
          const dg = sb.eval.diag || null;
          let tac = "";
          if (dg) {
            if (dg.ownFive) tac = t("review.sb.tactic.five");
            else if (dg.oppFives && dg.oppFives.length === 1) tac = t("review.sb.tactic.mustBlock");
            else if (dg.ownOpenFour) tac = t("review.sb.tactic.open4");
            else if (dg.ownFork) tac = t("review.sb.tactic.fork");
            else if (dg.ownVcf) tac = t("review.sb.tactic.vcf");
            else if (dg.ownVct) tac = t("review.sb.tactic.vct");
          }
          global.GobanUi.phrases(detail, detail.textContent + " · " + (tac ? verdict + " · " + tac : verdict));
        }
      } else if (data.seal && viewIndex === data.seal) {
        const head = document.createElement("div");
        head.className = "rs-head";
        global.GobanUi.phrases(head, (t("review.blunderRow", { n: data.seal, color: t(human() === "b" ? "side.black" : "side.white") }) + " · " + t("review.seal"))
          .replace(/\u7b2c (\d+) \u624b/g, "\u7b2c\u00a0$1\u00a0\u624b").replace(/\b(move|Move) (\d+)/g, "$1\u00a0$2"));
        const ol = document.createElement("ol"), li = document.createElement("li");
        ol.className = "rs-lines";
        global.GobanUi.phrases(li, t("review.ex.seal", { n: data.seal - 1 }).replace(/\u7b2c (\d+) \u624b/g, "\u7b2c\u00a0$1\u00a0\u624b"));
        ol.appendChild(li);
        ex.append(head, ol);
      } else if (!info) {
        const p = document.createElement("div");
        p.className = "muted";
        global.GobanUi.clauses(p, pending && none ? "" : data.blunders.length ? t("review.side.pick") : t("review.side.clean"));
        ex.appendChild(p);
      } else {
        const head = document.createElement("div");
        head.className = "rs-head";
        const who = t(info.color === "b" ? "side.black" : "side.white");
        // v1.74(B10):「第 11 手」不从数字后面断开
        global.GobanUi.phrases(head, (t("review.blunderRow", { n: info.i, color: who }) + " · " + info.reason)
          .replace(/\u7b2c (\d+) \u624b/g, "\u7b2c\u00a0$1\u00a0\u624b").replace(/\b(move|Move) (\d+)/g, "$1\u00a0$2"));
        ex.appendChild(head);
        const ol = document.createElement("ol");
        ol.className = "rs-lines";
        for (const line of info.lines) {
          const li = document.createElement("li");
          global.GobanUi.clauses(li, line);
          ol.appendChild(li);
        }
        ex.appendChild(ol);
      }
    }
    if (actions) actions.hidden = false;
    const sbAi = document.getElementById("review-sb-ai");
    const sbUndo = document.getElementById("review-sb-undo");
    const sbExit = document.getElementById("review-sb-exit");
    const pvBtn = document.getElementById("review-side-pv");
    if (sbAi) {
      sbAi.hidden = !inSb;
      sbAi.disabled = !inSb || !!sb.winLine || !!sb.busy;
    }
    if (sbUndo) {
      sbUndo.hidden = !inSb;
      sbUndo.disabled = !inSb || !!sb.busy;
    }
    if (sbExit) sbExit.hidden = !inSb;
    if (pvBtn) pvBtn.hidden = inSb;
    // draw after layout so clientWidth is real
    drawCurve(); // 当场画:点是刚重建的,等下一帧才归位就有一帧点不中
    requestAnimationFrame(drawCurve); // 面板刚打开时宽度下一帧才定
  }

  global.GobanReview = {
    init, invalidate, getData, compute, deepen, explain, marks, keyMoves, wonBy, curveIndexAt,
    render: renderSide, renderSide, setSideOpen, isSideOpen, neighbour,
    ENGINE_GAP,
  };
})(typeof window !== "undefined" ? window : globalThis);
