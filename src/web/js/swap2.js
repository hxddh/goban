/**
 * Swap2 balanced opening state machine extracted from app.js.
 *
 * Phases:
 *   place (0→3 stones) → p2choose (take black / white / add2)
 *   → [optional] place2 (3→5 stones) → p1choose (take black / white)
 *   → settled (normal play resumes with chosen sides).
 *
 * All async AI timers capture `gameGen` so starting a new game, importing SGF,
 * or loading a snapshot cancels in-flight opening steps cleanly.
 * @module swap2
 */
(function (global) {
  const Core = global.GobanCore;
  const Ui = global.GobanUi;

  /**
   * 电脑布的 3 子:黑 (0,0)、白、黑的相对位置,按 C3 20k/60k 节点搜索验证过
   * (轮到白, |分| ≤ 450, 自由与连珠同一批)。每局随机取一种、再随机转一个对称(80 种变化)。
   */
  const SWAP2_OPENINGS = [
    [[0, 0], [-1, 1], [3, -3]],
    [[0, 0], [-2, 2], [-3, 3]],
    [[0, 0], [-2, 0], [-3, -3]],
    [[0, 0], [-1, 1], [-3, -3]],
    [[0, 0], [-2, 1], [-3, 3]],
    [[0, 0], [-1, 0], [2, -2]],
    [[0, 0], [-2, 0], [2, -3]],
    [[0, 0], [-1, 1], [2, -3]],
    [[0, 0], [-2, 1], [-3, -3]],
    [[0, 0], [-1, 1], [-2, 2]],
  ];
  /** 电脑在 p2choose 判定「均势→加两手」的搜索分带阈值 */
  const ADD2_BAND = 380;
  const SYM8 = [
    (r, c) => [r, c], (r, c) => [c, -r], (r, c) => [-r, -c], (r, c) => [-c, r],
    (r, c) => [r, -c], (r, c) => [-c, -r], (r, c) => [-r, c], (r, c) => [c, r],
  ];

  let deps = null;
  /** @type {{ phase: string, lead: string } | null} */
  let state = null;
  /** @type {"ai" | "human" | null} */
  let lead = null;

  function init(d) { deps = d; }

  function isActive() { return !!state; }
  function phase() { return state ? state.phase : null; }
  function leadOf() { return lead; }
  function isPlacePhase() { return !!(state && (state.phase === "place" || state.phase === "place2")); }
  function isAiPlacing() {
    if (!state || !deps || deps.getMode() !== "ai") return false;
    return (state.lead === "ai" && state.phase === "place") ||
      (state.lead !== "ai" && state.phase === "place2");
  }
  /** True when the human player may place an opening stone right now. */
  function canHumanPlace() {
    if (!state) return false;
    if (state.phase === "place") return !(deps && deps.getMode() === "ai" && state.lead === "ai");
    if (state.phase === "place2") return !(deps && deps.getMode() === "ai" && state.lead !== "ai");
    return false;
  }

  function hideBar() {
    if (Ui && deps) Ui.hideSwap2Bar(deps.appEl);
  }

  function renderBar() {
    if (Ui && deps) Ui.renderSwap2Bar(deps.appEl, state, deps.getHistory().length, deps.getMode() === "ai");
  }

  function clear() {
    state = null;
    hideBar();
  }

  function clearAll() {
    state = null;
    lead = null;
    hideBar();
  }

  function openingCells(history) {
    // 恢复时可能已布了一两子:挑一个与已布的子吻合的形(以第一子为原点)
    const at = history[0] || { r: 7, c: 7 };
    const options = [];
    for (const shape of SWAP2_OPENINGS) {
      for (const f of SYM8) {
        const cells = shape.map(([dr, dc]) => {
          const [a, b] = f(dr, dc);
          return { r: at.r + a, c: at.c + b };
        });
        if (cells.some((p) => p.r < 0 || p.r > 14 || p.c < 0 || p.c > 14)) continue;
        if (history.every((h, i) => h.r === cells[i].r && h.c === cells[i].c)) options.push(cells);
      }
    }
    return options.length ? options[Math.floor(Math.random() * options.length)] : null;
  }

  function start(explicitLead) {
    const mode = deps.getMode();
    lead = explicitLead || (mode === "ai" && deps.getHumanColor() === "w" ? "ai" : "human");
    state = { phase: "place", lead: lead };
    renderBar();
    if (lead === "ai" && mode === "ai") {
      const gen = deps.getGameGen();
      setTimeout(() => {
        if (gen !== deps.getGameGen()) return;
        aiLay();
      }, 450);
    }
  }

  function restore(savedPhase, savedLead, historyLen, mode, result) {
    state = null;
    hideBar();
    lead = savedLead === "ai" || savedLead === "human" ? savedLead : null;
    if (result !== "play" || typeof savedPhase !== "string") return;
    const phaseOk =
      (savedPhase === "place" && historyLen <= 2) ||
      (savedPhase === "p2choose" && historyLen === 3) ||
      (savedPhase === "place2" && (historyLen === 3 || historyLen === 4)) ||
      (savedPhase === "p1choose" && historyLen === 5);
    if (!phaseOk) return;
    state = { phase: savedPhase, lead: lead === "ai" && mode === "ai" ? "ai" : "human" };
    renderBar();
    if (mode === "ai") {
      const gen = deps.getGameGen();
      const guard = (fn) => () => { if (gen === deps.getGameGen()) fn(); };
      if (state.lead === "ai" && savedPhase === "place") setTimeout(guard(aiLay), 500);
      else if (state.lead !== "ai" && savedPhase === "p2choose") setTimeout(guard(aiSwap2Choose), 500);
      else if (state.lead !== "ai" && savedPhase === "place2") setTimeout(guard(aiLayAdd2), 500);
      else if (state.lead === "ai" && savedPhase === "p1choose") setTimeout(guard(aiSwap1Choose), 500);
    }
  }

  function aiLay() {
    if (!state || state.phase !== "place" || state.lead !== "ai") return;
    const gen = deps.getGameGen();
    const cells = openingCells(deps.getHistory());
    const step = () => {
      if (gen !== deps.getGameGen() || !state || state.phase !== "place" || state.lead !== "ai") return;
      const history = deps.getHistory();
      const n = history.length;
      let p = cells && cells[n];
      const b = Core.boardAfter(history, n);
      if (!p || b[p.r][p.c]) {
        const o = history[0] || { r: 7, c: 7 };
        p = null;
        for (let d = 1; d <= 2 && !p; d++) {
          for (let r = o.r - d; r <= o.r + d && !p; r++) {
            for (let c = o.c - d; c <= o.c + d && !p; c++) {
              if (r >= 0 && r < 15 && c >= 0 && c < 15 && !b[r][c]) p = { r, c };
            }
          }
        }
      }
      if (!p) return;
      layOpeningStone(p.r, p.c);
      if (state && state.phase === "place") setTimeout(step, 520);
    };
    step();
  }

  function placeStone(r, c, fromAi) {
    if (!state || fromAi) return;
    if (isAiPlacing()) return;
    layOpeningStone(r, c);
  }

  function layOpeningStone(r, c) {
    if (!state) return;
    if (!deps.placeOpeningStone(r, c)) return;
    const history = deps.getHistory();
    const target = state.phase === "place" ? 3 : 5;
    if (history.length >= target) {
      state.phase = state.phase === "place" ? "p2choose" : "p1choose";
      const aiChooses =
        deps.getMode() === "ai" && (state.phase === "p2choose" ? state.lead !== "ai" : state.lead === "ai");
      if (aiChooses) {
        renderBar();
        deps.sync();
        deps.saveGame();
        const gen = deps.getGameGen();
        const fn = state.phase === "p2choose" ? aiSwap2Choose : aiSwap1Choose;
        setTimeout(() => {
          if (gen !== deps.getGameGen()) return;
          fn();
        }, 350);
        return;
      }
    }
    renderBar();
    deps.sync();
    deps.saveGame();
  }

  /**
   * 电脑在 Swap2 选边时的局面评分(黑方视角)。
   */
  function aiEvalBlack(bd, toMove, renju) {
    return global.GobanAi3.searchScore(bd, "b", { renju: !!renju, toMove: toMove, nodeBudget: 20000 });
  }

  /**
   * 电脑挑边:哪边好拿哪边(C3 小搜索判断黑方优劣)。
   */
  function aiTakesBlack() {
    const history = deps.getHistory();
    const bd = Core.boardAfter(history, history.length);
    const toMove = history.length % 2 === 0 ? "b" : "w";
    return aiEvalBlack(bd, toMove, deps.isRenju()) > 0;
  }

  /**
   * v4.0:电脑在 3 手后(p2choose)的三选一决策:
   *   分值 > +ADD2_BAND  → 执黑 ("black")
   *   分值 < -ADD2_BAND  → 执白 ("white")
   *   均势带 [-ADD2_BAND, +ADD2_BAND] → 加两手 ("add2"),把选边权交回玩家
   */
  function aiSwap2Decision(bd, renju) {
    const sc = aiEvalBlack(bd, "w", renju);
    if (sc > ADD2_BAND) return "black";
    if (sc < -ADD2_BAND) return "white";
    return "add2";
  }

  /** 电脑选了加两手后,连续落下第 4 手(白)与第 5 手(黑),随后由玩家在 p1choose 选边。 */
  function aiLayAdd2() {
    if (!state || state.phase !== "place2" || state.lead === "ai") return;
    const gen = deps.getGameGen();
    const history = deps.getHistory();
    const bd = Core.boardAfter(history, history.length);
    const renju = deps.isRenju();
    let pair = null;
    if (history.length === 3 && global.GobanAi3 && typeof global.GobanAi3.swap2Add2 === "function") {
      pair = global.GobanAi3.swap2Add2(bd, { renju: renju });
    }
    const pickNear = (b) => {
      const o = history[0] || { r: 7, c: 7 };
      for (let d = 1; d <= 4; d++) {
        for (let r = o.r - d; r <= o.r + d; r++) {
          for (let c = o.c - d; c <= o.c + d; c++) {
            if (r >= 0 && r < 15 && c >= 0 && c < 15 && !b[r][c]) return { r, c };
          }
        }
      }
      return null;
    };
    const step = () => {
      if (gen !== deps.getGameGen() || !state || state.phase !== "place2" || state.lead === "ai") return;
      const curHist = deps.getHistory();
      const idx = curHist.length - 3;
      const curBd = Core.boardAfter(curHist, curHist.length);
      let p = pair && pair[idx];
      if (!p || curBd[p.r][p.c]) p = pickNear(curBd);
      if (!p) return;
      layOpeningStone(p.r, p.c);
      if (state && state.phase === "place2") setTimeout(step, 520);
    };
    step();
  }

  function aiSwap2Choose() {
    if (!state || state.phase !== "p2choose") return;
    const history = deps.getHistory();
    const bd = Core.boardAfter(history, history.length);
    const pick = aiSwap2Decision(bd, deps.isRenju());
    if (pick === "add2") {
      state.phase = "place2";
      renderBar();
      deps.sync();
      deps.saveGame();
      const gen = deps.getGameGen();
      setTimeout(() => {
        if (gen !== deps.getGameGen()) return;
        aiLayAdd2();
      }, 420);
      return;
    }
    // pick === "black" → AI takes black, so human plays white
    settle(pick === "black" ? "w" : "b");
  }

  function aiSwap1Choose() {
    if (!state || state.phase !== "p1choose") return;
    settle(aiTakesBlack() ? "w" : "b");
  }

  /** Human clicked a swap2 choice button. */
  function choose(kind) {
    if (!state) return;
    const mode = deps.getMode();
    if (state.phase === "p2choose") {
      // 人机且由玩家布子时,p2choose 属于电脑挑边,禁止玩家抢先点按钮
      if (mode === "ai" && state.lead !== "ai") return;
      if (kind === "add2") {
        state.phase = "place2";
        renderBar();
        deps.sync();
        deps.saveGame();
        return;
      }
      const p2Color = kind === "black" ? "b" : "w";
      if (mode === "ai" && state.lead === "ai") settle(p2Color);
      else settle(Core.opp(p2Color));
      return;
    }
    if (state.phase === "p1choose") {
      if (mode === "ai" && state.lead === "ai") return;
      settle(kind === "black" ? "b" : "w");
    }
  }

  function settle(humanColorAfter) {
    state = null;
    hideBar();
    deps.onSettled(humanColorAfter);
  }

  global.GobanSwap2 = {
    init,
    start,
    restore,
    placeStone,
    choose,
    clear,
    clearAll,
    renderBar,
    hideBar,
    isActive,
    phase,
    leadOf,
    isPlacePhase,
    isAiPlacing,
    canHumanPlace,
    openingCells,
    aiSwap2Decision,
    SWAP2_OPENINGS,
  };
})(typeof window !== "undefined" ? window : globalThis);
