/**
 * 偏好与这一局(v1.64)。
 *
 * v1.63 的 9 个问题里有 6 个出在模式的接缝上,根是同一件事:「玩家在侧栏选的」和
 * 「这一局正在用的」共用一组变量。导入的连珠棋谱、库里打开的双人旧局、重下时强制的
 * 人机与执子,都会写进那组变量,再被下一次 saveSettings() 当成偏好存走,下一次「新局」
 * 就按它开。v1.63.1 先把规则拆开了;这里把四项一起拆:
 *
 *   偏好(Prefs) —— 侧栏那四格:模式 / 难度 / 执子 / 规则。只有玩家点选会改它,
 *                   只有它进设置存储,新局只从它开。
 *   这一局        —— app.js 里的 mode / difficulty / humanColor / ruleSet / openingRule。
 *                   新局从偏好抄一份;导入、旧局、重下、swap2 只改这一份。
 *
 * 另一半是「这一局是哪一种」。kind 不存,每次从状态推出来 —— 存两份就会有不一致的
 * 那一刻。每种 kind 的行为写成一张表(POLICY),app.js 只查表,不再各处特判。
 *
 * 纯函数、无 DOM:scripts/test-game.mjs 直接加载,对 kind × 操作逐格断言。
 * @module session
 */
(function (global) {
  // 执子偏好(v1.67):"auto" = 入门 / 普通执黑,困难 / 极限(v7.0 起还有「相当」)每局轮流;"alt" = 总是轮流;
  // "b" / "w" = 固定。自由规则下黑方先手优势很大(引擎自对弈黑胜约 77%),低档让玩家执黑
  // 练进攻,高档轮流 —— 一半的局电脑先手,「更难」才名副其实,又不用学 swap2。
  const DEFAULT_PREFS = Object.freeze({ mode: "ai", difficulty: "match", humanColor: "auto", rule: "free" });
  const DIFFS = ["match", "easy", "normal", "hard", "extreme"];
  const COLORS = ["auto", "b", "w", "alt"];
  const RULES = ["free", "swap2", "renju"];

  /**
   * 从设置存储读出偏好,坏值一律回到默认。旧存储里规则是两个字段
   * (ruleSet + openingRule),在这里合成侧栏那一格;禁手不叠 swap2。
   */
  function readPrefs(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    const p = Object.assign({}, DEFAULT_PREFS);
    if (s.mode === "ai" || s.mode === "pvp") p.mode = s.mode;
    if (DIFFS.includes(s.difficulty)) p.difficulty = s.difficulty;
    // v1.66 及更早总是把执子写进存储,默认值 "b" 与玩家点过的 "b" 分不开。点过的才有
    // colorChosen;没有它的 "b" 当作默认 → "auto"。"w" 一定是点出来的(默认从来不是白)。
    if (COLORS.includes(s.humanColor)) p.humanColor = s.humanColor;
    if (s.humanColor === "b" && !s.colorChosen) p.humanColor = "auto";
    if (RULES.includes(s.rule)) p.rule = s.rule;
    else p.rule = ruleOf(s.ruleSet, s.openingRule);
    return p;
  }

  /** 偏好写回存储的形状。两个旧字段照写,降级到 v1.63 的人读得回来。 */
  function prefsToStore(p) {
    const f = ruleFields(p.rule);
    // auto / alt 原样存:v1.66 及更早只认 b / w,读到别的回到默认执黑 —— 降级安全
    return { mode: p.mode, difficulty: p.difficulty, humanColor: p.humanColor, colorChosen: p.humanColor !== "auto",
      rule: p.rule, ruleSet: f.ruleSet, openingRule: f.openingRule };
  }

  /** 这份偏好此刻是不是「轮流」:显式选了轮流,或 auto 落在相当 / 困难 / 极限上。 */
  function alternates(p) {
    return p.humanColor === "alt" || (p.humanColor === "auto" && (p.difficulty === "match" || p.difficulty === "hard" || p.difficulty === "extreme"));
  }

  /** 执子那一格该亮哪一个。 */
  function colorChoice(p) {
    if (p.humanColor === "auto") return alternates(p) ? "alt" : "b";
    return p.humanColor;
  }

  /**
   * 这一局执哪色。轮流时看上一局:上一局下过子就换,没下过(空盘上调设置、启动恢复)不换。
   * @param {object} p 偏好
   * @param {{last?:"b"|"w"|null, prevPlayed?:boolean}} ctx
   */
  function colorFor(p, ctx) {
    if (p.humanColor === "b" || p.humanColor === "w") return p.humanColor;
    if (!alternates(p)) return "b";
    const last = ctx && (ctx.last === "b" || ctx.last === "w") ? ctx.last : null;
    if (!last) return "b";
    return ctx.prevPlayed ? (last === "b" ? "w" : "b") : last;
  }

  /*
   * 「相当」的级别(v7.0)。执黑、执白各记一条:自由规则下同样强弱的对手,执黑赢约七成、执白不到三成,
   * 合着记永远调不准。规则也分开记(先手优势不一样大),没下过的规则从自由规则的那一条起。
   * 一条 = { l: 级别, s: 步长, d: 上一次的方向, o: 欠着的半级, k: 连输几局, v: 级别表版本 }:赢一局升、输一局降;第一次转向之前一步两级,尽快找到位置。
   * 级别从不显示。存储键 goban.v12.match = { free: {b, w}, swap2: {...}, renju: {...} }。
   */
  const MATCH_V = 9; // 级别表的版本,写在每一条里
  const MATCH_START = { b: 5, w: 3 };
  function goodEntry(e) { return !!e && Number.isInteger(e.l) && e.l >= 1 && e.l <= 99; }
  function matchEntry(store, color, rule) {
    const c = color === "w" ? "w" : "b";
    const at = (r) => store && typeof store === "object" && store[r] && store[r][c];
    const e = goodEntry(at(rule)) ? at(rule) : goodEntry(at("free")) ? at("free") : { l: MATCH_START[c], s: 2 };
    // v9.0 换了弱法,同一级比 v7–v8 难下:旧的一条退两级、步长回到两级,几局之内就找回来。11 级以上没变
    if (goodEntry(at(rule)) || goodEntry(at("free"))) if (e.v !== MATCH_V && e.l < 11) return { l: Math.max(1, e.l - 2), s: 2, d: 0, v: MATCH_V };
    return { l: e.l, s: e.s === 2 ? 2 : 1, d: e.d === 1 || e.d === -1 ? e.d : 0, o: e.o === 1 ? 1 : 0, k: Number.isInteger(e.k) && e.k > 0 ? Math.min(e.k, 9) : 0, v: MATCH_V };
  }
  /**
   * 这一局怎么算(v9.0):输就是输,哪怕用过提示、悔过棋;用过之后赢的不算赢。
   * 以前用过就整局不算,输了爱悔棋的人只有赢的局在推级别,越推越难(REVIEW-v8.0)。
   */
  function matchScore(won, assisted) { return won > 0 && assisted ? 0 : won; }
  /**
   * 一局之后的下一条。won:1 赢 · -1 输 · 0 和(不动)。
   * v10.0:赢一局升一级,输一局只退半级,连输到第三局退一级,v16.0 起第四局往后一局退两级 —— 停下来的地方是你赢四成上下:
   * 它总比你强一点,但不会一直压着你打。级别是整数,欠着的半级记在 o 里,连输几局记在 k 里。
   * 找位置的头几局(步长 2)照旧对称地退。
   */
  function matchNext(e, won, max) {
    if (!won) return e;
    const s = e.s === 2 && (!e.d || e.d === won) ? 2 : 1, k = won < 0 ? (e.k || 0) + 1 : 0;
    let l = e.l, o = e.o || 0;
    if (won > 0) l += s;
    else if (s === 2) l -= 2;
    else if (k >= 3) l -= k >= 4 ? 2 : 1;
    else if (o) { l -= 1; o = 0; } else o = 1;
    return { l: Math.max(1, Math.min(max, l)), s: s, d: won, o: o, k: k, v: MATCH_V };
  }

  /**
   * 「相当」不下重样的棋(v8.0):记住以前每一局里电脑在某个局面下了哪儿,再遇到同一局面就换一手差不多的。
   * 局面按八种对称归成一种。存 { 局面: { 落点: 次数 } },只记前 SEEN_STONES 手,超过 SEEN_MAX 条丢最久没碰的。
   * 存储键 goban.v12.seen。
   */
  const SEEN_STONES = 13, SEEN_MAX = 600;
  const TURNS = [(r, c) => [r, c], (r, c) => [c, 14 - r], (r, c) => [14 - r, 14 - c], (r, c) => [14 - c, r],
    (r, c) => [r, 14 - c], (r, c) => [14 - r, c], (r, c) => [c, r], (r, c) => [14 - c, 14 - r]];
  /** 局面的名字,以及能把它转成这个名字的那几种转法(对称的局面不止一种) */
  function seenKey(stones, renju) {
    let key = "", turns = [];
    for (const f of TURNS) {
      const k = stones.map((m) => { const p = f(m.r, m.c); return (p[0] * 15 + p[1]).toString(36).padStart(2, "0") + m.s; }).sort().join("");
      if (!key || k < key) { key = k; turns = [f]; } else if (k === key) turns.push(f);
    }
    return { key: (renju ? "r" : "f") + key, turns: turns };
  }
  function stonesOf(history, n) {
    return history.slice(0, n).map((m, i) => ({ r: m.r, c: m.c, s: i % 2 ? "w" : "b" }));
  }
  /** 这个局面上电脑以前下过的点:[{r, c, n}] */
  function seenMoves(store, history, renju) {
    if (!history.length || history.length > SEEN_STONES) return [];
    const k = seenKey(stonesOf(history, history.length), renju), had = store && store[k.key];
    if (!had || typeof had !== "object") return [];
    const out = [];
    for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) {
      const n = Math.max(...k.turns.map((f) => { const p = f(r, c); return Number(had[p[0] * 15 + p[1]]) || 0; }));
      if (n > 0) out.push({ r: r, c: c, n: n });
    }
    return out;
  }
  /** 一局下完,把电脑(color)的每一手记进去。返回新的 store。 */
  function seenAdd(store, history, color, renju) {
    const out = Object.assign({}, store);
    for (let i = color === "b" ? 0 : 1; i < history.length && i <= SEEN_STONES; i += 2) {
      if (!i) continue;                                  // 空盘第一手总是天元
      const k = seenKey(stonesOf(history, i), renju), p = k.turns[0](history[i].r, history[i].c), at = p[0] * 15 + p[1];
      const had = Object.assign({}, out[k.key]);
      had[at] = (Number(had[at]) || 0) + 1;
      delete out[k.key]; out[k.key] = had;               // 挪到最后:最近碰过的
    }
    const keys = Object.keys(out);
    for (const k of keys.slice(0, Math.max(0, keys.length - SEEN_MAX))) delete out[k];
    return out;
  }

  /** 侧栏那一格 → 两个内部字段(swap2 的协议与禁手的判定是两套代码)。 */
  function ruleFields(rule) {
    return { ruleSet: rule === "renju" ? "renju" : "free", openingRule: rule === "swap2" ? "swap2" : "standard" };
  }

  /** 两个内部字段 → 侧栏那一格。 */
  function ruleOf(ruleSet, openingRule) {
    if (ruleSet === "renju") return "renju";
    return openingRule === "swap2" ? "swap2" : "free";
  }

  /**
   * 新局从偏好开:这一局的五个字段整份来自偏好,不从上一局继承任何东西。
   * @returns {{mode,difficulty,humanColor,ruleSet,openingRule}}
   */
  function gameFromPrefs(p, ctx) {
    const f = ruleFields(p.rule);
    return { mode: p.mode, difficulty: p.difficulty, humanColor: colorFor(p, ctx), ruleSet: f.ruleSet, openingRule: f.openingRule };
  }

  /**
   * 这一局是哪一种。
   *   retry  —— 重下关键一手:原局存在 retry.source 里,失着之前那段不属于这盘
   *   import —— 导入后的纯复盘,落第一子或「续下」之前电脑不动
   *   play   —— 其余一切(新局、存档读回、库里打开的旧局)
   * @param {{retry?:object|null, importPaused?:boolean}} st
   */
  function kindOf(st) {
    if (st && st.retry) return "retry";
    if (st && st.importPaused) return "import";
    return "play";
  }

  /**
   * 每种 kind 的行为。
   *   onFinish      终局时:'record' 进统计与对局库;'branch' 作为分支挂回原局
   *   undoFloor     悔棋最多退到第几手之后(函数:要看重下从哪一手起)
   *   autoAi        轮到电脑时电脑是否自己走
   */
  const POLICY = Object.freeze({
    play:   Object.freeze({ onFinish: "record", undoFloor: () => 0, autoAi: true }),
    import: Object.freeze({ onFinish: "record", undoFloor: () => 0, autoAi: false }),
    retry:  Object.freeze({ onFinish: "branch", undoFloor: (st) => Math.max(0, st.retry.ply - 1), autoAi: true }),
  });

  function policy(st) { return POLICY[kindOf(st)]; }

  /** 悔棋最多退到这一手之后。 */
  function undoFloor(st) { return policy(st).undoFloor(st); }

  global.GobanSession = {
    DEFAULT_PREFS, readPrefs, prefsToStore, ruleFields, ruleOf, gameFromPrefs, colorFor, colorChoice, alternates, matchEntry, matchNext, matchScore, seenMoves, seenAdd, SEEN_STONES, SEEN_MAX,
    kindOf, policy, undoFloor, POLICY,
  };
})(typeof window !== "undefined" ? window : globalThis);
