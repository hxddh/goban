(function () {

  const Core = window.GobanCore;
  const SgfMod = window.GobanSgf;
  const AiUtil = window.GobanAiUtil;
  const Host = window.GobanHost;
  const GameState = window.GobanState;
  const Draw = window.GobanDraw;
  const Audio2 = window.GobanAudio; // "Audio" would shadow the DOM constructor
  const I18n = window.GobanI18n;
  const t = (k, p) => I18n.t(k, p);
  const Ui = window.GobanUi;
  const SgfIo = window.GobanSgfIo;
  const Engine = window.GobanEngine;
  const Swap2 = window.GobanSwap2;
  const Review = window.GobanReview;
  const Stats = window.GobanStats;
  const Backup = window.GobanBackup;
  const Practice = window.GobanPractice;
  const Archive = window.GobanArchive;
  const Session = window.GobanSession;
  const SIZE = Core.SIZE;
  const WIN = Core.WIN;
  const SAVE_KEY = "goban.v12.save";
  const SETTINGS_KEY = "goban.v11.settings";

  const canvas = document.getElementById("board");
  const ctx = canvas.getContext("2d");
  const appEl = document.getElementById("app");
  // v1.74:「新局」卡片与「⋯」菜单(接线在 wireMenus)
  const sheetEl = document.getElementById("new-sheet");
  const menuEl = document.getElementById("more-menu");
  /** 卡片里还没生效的选择;null = 卡片关着(四格显示偏好)。 */
  let sheet = null;
  /** v1.75:练习开着时顶栏那一句(题集 · 进度);空串 = 没在练习 */
  let practiceStatus = "";
  const THEMES = Draw.THEMES;

  function emptyBoard() { return Core.emptyBoard(); }
  function opp(t) { return Core.opp(t); }
  function boardAfter(n) { return Core.boardAfter(history, n); }
  function winLineAt(n) { return Core.winLineAt(history, n, isRenju()); }
  function findWin(r, c, color) { return Core.findWinRule(board, r, c, color, isRenju()); }
  function boardFull() { return Core.boardFull(board); }
  function wouldWin(r, c, color) { return Core.wouldWin(board, r, c, color); }
  /**
   * v2.0:新局卡片里的「思考」(快 · 标 · 深)退役 —— 它只在困难 / 极限出现,乘上四档难度是 12 种组合,
   * 而「极限」本来就是「困难给更多时间」。困难、极限固定用「标」:每手约 2 秒 / 2.5 秒(v3.2 起;此前 5 秒),棋力闸门测的也是这一档。
   * 旧设置里存的思考档忽略。
   */
  const thinkLevel = "normal";

  function hardTimeMs() { return 2000; }

  // v3.2:5 → 2.5 秒。实测 5 秒对 2.5 秒 24 : 22,后一半时间换不来可测的棋力;极限强于困难靠的是
  // 「时间用满」(困难想好就停),不是那多出来的 2.5 秒(REVIEW-v3.1)
  function extremeTimeMs() { return 2500; }

  /**
   * 「相当」(v7.0):这一局的对手是哪一级。开局时从存储里取(执黑执白各一条、规则分开),整局不变,
   * 随存档走;终局时按输赢改存储里的那一条。assisted = 这一局用过提示 / 悔过棋,
   * 赢了不算、输了照算;matchDone = 不再改级别:已经记过一次结果,或是导入、从库里接着下的(v9.0)。
   * 级别从不显示。
   * @type {{l:number, rule:string, color:'b'|'w'}|null}
   */
  let matchGame = null;
  let matchPrev = null; // 终局改级之前的那一条,终局后悔棋时放回去
  let assisted = false;
  let matchDone = false;
  const MATCH_KEY = "goban.v12.match";
  function loadMatch() {
    try { const o = JSON.parse(Host.storageGet(MATCH_KEY) || "{}"); return o && typeof o === "object" ? o : {}; } catch (_) { return {}; }
  }
  function putMatch(rule, color, entry) {
    const st = loadMatch();
    if (!st[rule] || typeof st[rule] !== "object") st[rule] = {};
    if (entry) st[rule][color] = entry; else delete st[rule][color];
    Host.storageSet(MATCH_KEY, JSON.stringify(st));
  }
  function matchOf() {
    if (difficulty !== "match" || mode !== "ai") return null;
    if (!matchGame) {
      const rule = ruleChoice();
      matchGame = { l: Session.matchEntry(loadMatch(), humanColor, rule).l, rule: rule, color: humanColor };
    }
    return matchGame;
  }
  function matchLevel() { const g = matchOf(); return g ? g.l : undefined; }
  /** 「相当」以前在各个局面下过哪儿(v8.0),见 GobanSession.seenAdd */
  const SEEN_KEY = "goban.v12.seen";
  function loadSeen() {
    try { const o = JSON.parse(Host.storageGet(SEEN_KEY) || "{}"); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch (_) { return {}; }
  }
  /** 固定档输过的谱(v17.7):{ 难度: 同上的表 }。赢过一次就照着背下来再赢,没有意思 —— 再走到那个局面,换一手差不多的。
   *  只记电脑输的:每局都记会一直逼它换,那是另一回事。「入门」本来就随手,不记 */
  const LOST_KEY = "goban.v17.lost", LOST_FOR = ["normal", "hard", "extreme"];
  function loadLost() {
    try { const o = JSON.parse(Host.storageGet(LOST_KEY) || "{}"); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch (_) { return {}; }
  }
  function noteLost() {
    if (mode !== "ai" || result !== humanColor || !LOST_FOR.includes(difficulty)) return;
    const o = loadLost();
    o[difficulty] = Session.seenAdd(o[difficulty], history, opp(humanColor), isRenju());
    Host.storageSet(LOST_KEY, JSON.stringify(o));
  }
  /** 这个局面上电脑该避开的几手。重下关键一手时不避:要的就是原来那个对手 */
  function avoidNow() {
    if (retry) return undefined;
    if (difficulty === "match") return Session.seenMoves(loadSeen(), history, isRenju());
    if (!LOST_FOR.includes(difficulty)) return undefined;
    // 次数不带过去:次数越多越肯退一步换,「相当」会自己调级,固定档会越换越弱
    return Session.seenMoves(loadLost()[difficulty], history, isRenju()).map((m) => ({ r: m.r, c: m.c, n: 1 }));
  }
  function settleMatch() {
    matchPrev = null;
    const g = matchOf();
    if (g) Host.storageSet(SEEN_KEY, JSON.stringify(Session.seenAdd(loadSeen(), history, opp(humanColor), isRenju())));
    if (g && !matchDone) scoreMatch(g, Session.matchScore(result === "draw" ? 0 : result === humanColor ? 1 : -1, assisted));
  }
  function scoreMatch(g, won) {
    matchDone = true;
    if (!won) return;
    const st = loadMatch(), had = st[g.rule] && st[g.rule][g.color];
    if (won > 0) matchPrev = { rule: g.rule, color: g.color, entry: had || null };
    putMatch(g.rule, g.color, Session.matchNext(Session.matchEntry(st, g.color, g.rule), won, window.GobanAi3.MATCH_MAX));
  }
  /** 挡不住了才开新局,算输(v9.0):对手有两个成五点(或轮到它、有一个),自己没有。其余没下完的局不算 */
  function settleQuit() {
    const g = matchGame;
    if (!g || matchDone || retry || importPaused || result !== "play" || Swap2.isActive()) return;
    const b = boardAfter(history.length), mine = history.length % 2 === (g.color === "b" ? 0 : 1);
    const five = (c) => window.GobanAi3.fivePoints(b, c, isRenju());
    if (five(opp(g.color)) >= (mine ? 2 : 1) && !(mine && five(g.color))) scoreMatch(g, -1);
  }
  /** 赢了再悔棋:那次赢放回去。输了再悔棋:输照记(matchPrev 只在赢时留着) */
  function unsettleMatch() {
    if (matchPrev) putMatch(matchPrev.rule, matchPrev.color, matchPrev.entry);
    matchPrev = null;
  }

  function budgetForDiff(diff) {
    if (diff === "match") return window.GobanAi3.matchBudget(matchLevel());
    if (diff === "extreme") return extremeTimeMs();
    if (diff === "hard") return hardTimeMs();
    if (diff === "normal") return 400; // v10.0(此前 240):仍在 500ms 的落子节奏以内
    return 240; // v1.66:入门换成 C3,240ms
  }

  /** 档位 → 引擎只有一张表:GobanTier(ai3.js)。v1.66 起四档都走 C3。 */
  function engineFor(diff) {
    return window.GobanTier ? window.GobanTier.engineFor(diff) : window.GobanAi3;
  }

  // Worker lifecycle + degraded fallback live in GobanEngine (v1.28 split).
  function aiMoveSyncSafe(opts) { return Engine.moveSyncSafe(opts); }
  function aiMoveAsync(opts) { return Engine.moveAsync(opts); }
  function restartWorker() { Engine.restartWorker(); }
  function initAiWorker() { return Engine.warmup(); }

  // SGF export lives in GobanSgfIo (v1.28 split); import stays here because it
  // rewrites the whole session, not just the file.
  function buildSgf() { return SgfIo.buildSgf(); }
  function sgfFileName() { return SgfIo.fileName(); }
  async function exportSgfString(sgf, name) { return SgfIo.exportString(sgf, name); }
  async function downloadSgf() { return SgfIo.download(); }

  async function readTextFile(path) { return Host.readTextFile(path); }
  /** 「读取文件失败」一种 toast;太大时(v3.2.1:宿主拒绝而不是截断)补一句原因。 */
  function readFailText(e) {
    return t("file.readFail", { why: e && Host.isTooLarge(e) ? t("file.why.tooBig") : "" });
  }

  async function importSgfFromText(text, label) {
    const parsed = SgfMod.parseSgf(text);
    if (parsed.error || !parsed.history || !parsed.history.length) {
      toast(parsed.error || t("import.parseFail"));
      return false;
    }
    const held = holdGame();
    // 规则随棋谱走(v1.63):RU[Renju] 的棋谱在自由档下也按连珠读,反之亦然。
    // 没写 RU 的棋谱保持当前规则。切换只影响这一局,设置里的档位不动。
    const importRule = parsed.ruleSet === "renju" || parsed.ruleSet === "free" ? parsed.ruleSet : ruleSet;
    const applied = GameState.sessionFromHistory(parsed.history, {
      mode: mode,
      difficulty: difficulty,
      humanColor: humanColor,
      soundOn: soundOn,
      themeId: themeId,
      gameGen: gameGen,
      ruleSet: importRule,
    });
    if (!applied.ok) {
      toast(applied.error || t("import.parseFail"));
      return false;
    }
    const s = applied.session;
    liftStones(s.board);
    const ruleSwitched = importRule !== ruleSet;
    if (ruleSwitched) {
      ruleSet = importRule;
      if (isRenju()) openingRule = "standard";
    }
    endRetry(false);
    // v3.2.1:导入的是一局新棋,与对局库里先前打开的那一局再无关系。不清这三个,
    // 从库里打开一局没下完的、再导入棋谱续下到终局,会把导入的棋**写回**库里那一条。
    aside = null;
    lastArchiveId = null;
    statsRecordedGen = -1;
    lastStatsEndedAt = null;
    history = s.history;
    viewIndex = s.viewIndex;
    board = s.board;
    result = s.result;
    winLine = s.winLine;
    turn = s.turn;
    elapsedBaseMs = s.elapsedBaseMs;
    startedAt = s.startedAt;
    originalStartedAt = s.originalStartedAt;
    gameGen = s.gameGen;
    matchGame = null; matchPrev = null; matchDone = true; // 导入的局不算进「相当」
    placeAnim = null;
    resetSessionContext();
    importPaused = !!s.importPaused;
    // Review-only: never maybeAiTurn after import until「续下」.
    if (result === "b" || result === "w") triggerWinFlash();
    sync();
    saveGame();
    // v2.0:导入完不再弹一句 —— 棋盘、座位、规则标签和「续下」已经说明了这是什么局
    offerBack(held);
    return true;
  }

  /** After import: resume live play (and AI if needed). */
  function continueFromImport() {
    if (!importPaused || result !== "play" || !history.length) return;
    importPaused = false;
    goLive(); // 座位亮的那一方就是该走的(v2.0)
    maybeAiTurn();
  }

  async function pasteSgfFromClipboard() {
    let text = "";
    try {
      text = await Host.readClipboard();
    } catch (_) {
      toast(t("clip.fail"));
      return;
    }
    if (!text || !String(text).trim()) {
      toast(t("clip.fail"));
      return;
    }
    await importSgfFromText(String(text), t("clip.label"));
  }

  async function importSgfFromPath(path) {
    if (!path) {
      toast(readFailText());
      return;
    }
    try {
      const text = await readTextFile(path);
      if (!text || !String(text).trim()) {
        toast(readFailText());
        return;
      }
      const base = String(path).split(/[/\\]/).pop() || "sgf";
      await importSgfFromText(text, base);
    } catch (e) {
      toast(readFailText(e));
    }
  }

  async function pickAndImportSgf() {
    if (!Host.hasZero()) {
      toast(t("file.unsupported"));
      return;
    }
    try {
      const files = await Host.openFileDialog({
        title: t("import.title"),
        allowMultiple: false,
      });
      const paths = Host.normalizePaths(files);
      if (!paths.length) return; // 取消了,不用说
      await importSgfFromPath(paths[0]);
    } catch (e) {
      toast(readFailText());
    }
  }

  function triggerWinFlash() {
    winFlashUntil = performance.now() + Draw.placeDur(placeAnim) + (Draw.WIN_MOMENT_MS || 1000);
    appEl.classList.add("board-frame-win");
    ensureAnimLoop();
    setTimeout(() => {
      appEl.classList.remove("board-frame-win");
    }, 450);
  }



  /** @type {(''| 'b' | 'w')[][]} */
  let board = Core.emptyBoard();
  /** @type {'b' | 'w'} */
  let turn = "b";
  /** @type {'play' | 'b' | 'w' | 'draw'} */
  let result = "play";
  /** @type {'ai' | 'pvp'} */
  let mode = "ai";
  /** @type {'easy' | 'normal' | 'hard'} */
  let difficulty = "normal";
  /** @type {'b' | 'w'} human color in AI mode */
  let humanColor = "b";
  /** @type {'standard' | 'swap2'} opening protocol */
  let openingRule = "standard";
  /**
   * 'free' = 无禁手五子棋(黑六连也算胜);'renju' = 连珠,黑受长连/双四/双三
   * 三条禁手约束、且只有恰好五连才算胜。
   *
   * v1.54 里 renju 档只开双人:两个引擎不认识禁手,实测执黑 24 局有 8(C1)/
   * 10(C2)局走出禁手。v1.55 起引擎在**交货口**验一次(见 GobanAi.legalizeRenju)
   * —— 12 局自战违规手 0,所以人机档开了回来。搜索内部仍按自由式算,那一层的
   * 动态判定要在引擎自己的扁平棋盘上重写,不在这一版。
   * @type {'free' | 'renju'}
   */
  let ruleSet = "free";
  /** @type {{r:number,c:number}[]} */
  let history = [];
  /** @type {{r:number,c:number}[] | null} */
  let winLine = null;
  /** How many moves are currently shown (0..history.length). */
  let viewIndex = 0;
  let startedAt = Date.now();
  let elapsedBaseMs = 0;
  let originalStartedAt = Date.now();
  let clockTimer = null;
  let aiThinking = false;
  /** performance.now() when the current computer move started; 0 when idle. */
  let thinkStartedAt = 0;
  /** Bumps on reset/load so late AI timeouts cannot place on a new game. */
  let gameGen = 0;
  let soundOn = true;
  /** @type {'wood' | 'night' | 'day' | 'notebook'} */
  let themeId = "wood";
  /** Board coordinate labels (A-O / 15-1). */
  let showCoords = false;
  /** @type {{r:number,c:number,t0:number}|null} */
  let placeAnim = null;
  /** 鼠标最后停在棋盘上的位置;离开棋盘就没有 */
  let lastHoverEvt = null;
  /** 悔棋时正在拿起来的那几颗(v10.0) */
  let takeAnim = null;
  /** After SGF import: no auto-AI until「续下」or human places. */
  let importPaused = false;
  let winFlashUntil = 0;
  /** @type {{r:number,c:number,color:string}|null} */
  let hoverCell = null;
  /** @type {{r:number,c:number,why:string,lines:{r:number,c:number}[][]}|null} */
  let hoverForbid = null;
  /** @type {{r:number,c:number}|null} */
  let hintCell = null;
  let hintBusy = false;

  function hasZero() { return Host.hasZero(); }

  function clearHint() {
    hintCell = null;
  }

  // v1.72:「复盘分析」开关连同它的逐手评语一起退役(复盘面板已逐手解释失着)。
  // 名字留着:每一处改棋盘的地方都经过这里,整局复盘的缓存跟着失效。
  function clearAnalysis() {
    Review.invalidate();
  }

  /** Reset transient session overlays, thinking flags, and swap2 state across game transitions. */
  function syncBoardCursor() {
    if (!canvas) return;
    canvas.style.cursor = hoverForbid ? "not-allowed" : canHoverPlace() ? "crosshair" : "default";
  }

  function resetSessionContext() {
    aiThinking = false;
    hintBusy = false;
    hoverCell = null;
    hoverForbid = null;
    syncBoardCursor();
    clearHint();
    clearAnalysis();
    clearVariation();
    clearSandbox();
    hideEndCard();
    Swap2.clearAll();
  }

  /**
   * High-confidence verdict for the move that led to position `i`, computed
   * instantly from tactical primitives (no engine think). Returns null when
   * there's no hard call — the soft best/other verdict is decided async.
   */
  /**
   * 成五的点在连珠下**永远不是禁手**(成五优先于一切禁手),所以黑的「五」照旧算胜;
   * 被规则拿掉的只有六连 —— 自由式当胜,连珠是长连禁手。这里把两处硬判定都换成
   * 规则版,`listWinCells` 的结果也照同一条筛一遍。白方不受影响,原样返回。
   */
  function winCellsRule(board, color) {
    const cells = AiUtil.listWinCells(board, color);
    if (!isRenju() || color !== "b") return cells;
    return cells.filter((m) => Core.wouldWinRule(board, m.r, m.c, "b", true));
  }

  function coachFacts(preBoard, sColor, played) {
    const oppC = opp(sColor);
    const renju = isRenju();
    const playedWins = Core.wouldWinRule(preBoard, played.r, played.c, sColor, renju);
    if (playedWins) return { grade: "best", key: "coach.winning" };
    // missed win: a five was available but not taken
    const myWins = winCellsRule(preBoard, sColor);
    if (myWins.length) return { grade: "blunder", kind: "missedWin", key: "coach.missedWin", best: myWins[0] };
    // v4.0:只有落子前确实存在唯一合法挡点(非活四/双四绝杀,也非连珠黑禁手陷阱)才算漏防;
    // 此前在必死的活四前把最后一手标成「漏防」,让终局卡 100% 推荐重下死局。
    const oppPreWins = winCellsRule(preBoard, oppC);
    if (oppPreWins.length === 1) {
      const blk = oppPreWins[0];
      const blocked = played.r === blk.r && played.c === blk.c;
      const legalBlk = !(renju && sColor === "b" && Core.renjuForbidden(preBoard, blk.r, blk.c));
      if (!blocked && legalBlk) {
        return { grade: "blunder", kind: "missedBlock", key: "coach.missedBlock", best: blk };
      }
    }
    return null;
  }

  let confirmResolver = null;

  /**
   * In-app confirm (reliable in WKWebView). Avoids native dialog bridge
   * quirks that made 「新局」 look like a no-op when history was non-empty.
   * @param {string} message
   * @param {string} [title]
   * @param {{ ok?: string, cancel?: string }} [buttons]
   * @returns {Promise<boolean>}
   */
  function confirmNative(message, title, buttons) {
    const okLabel = (buttons && buttons.ok) || t("dlg.ok");
    const cancelLabel = (buttons && buttons.cancel) || t("dlg.cancel");
    const modal = document.getElementById("confirm-modal");
    const titleEl = document.getElementById("confirm-title");
    const msgEl = document.getElementById("confirm-message");
    const okBtn = document.getElementById("confirm-ok");
    const cancelBtn = document.getElementById("confirm-cancel");
    if (!modal || !okBtn || !cancelBtn) {
      try {
        return Promise.resolve(!!window.confirm(message));
      } catch (_) {
        return Promise.resolve(true);
      }
    }
    if (confirmResolver) {
      confirmResolver(false);
      confirmResolver = null;
    }
    titleEl.textContent = title || t("dlg.confirm");
    msgEl.textContent = message;
    okBtn.textContent = okLabel;
    cancelBtn.textContent = cancelLabel;
    modal.classList.add("show");
    setTimeout(() => okBtn.focus(), 0);
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function finishConfirm(value) {
    const modal = document.getElementById("confirm-modal");
    if (modal) modal.classList.remove("show");
    // Avoid leaving focus on a now-hidden dialog button (can surface off-screen UI).
    try {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    } catch (_) {}
    if (confirmResolver) {
      const r = confirmResolver;
      confirmResolver = null;
      r(!!value);
    }
  }

  /**
   * v17.0:能撤销的就不问。离开一局没下完的棋之前整个留一份(棋局、偏好、「相当」的级别、正看到第几手),
   * 走了以后几秒内点「撤销」原样回来;在新的一局里落了子,就算不要了。
   */
  let goBack = null;
  function holdGame() {
    if (!history.length) return null;
    return { snap: JSON.parse(JSON.stringify(serialize())), view: viewIndex, prefs: Object.assign({}, prefs),
      match: Host.storageGet(MATCH_KEY), review: Review.isSideOpen(), card: endCardOn };
  }
  /**
   * v17.4:看旧局时,放在一边的那一盘(holdGame 的一份)。跟着存档走,关掉复盘就原样回来 ——
   * 此前打开旧局几秒后,正在下的棋就找不回来了。开新局、导入、接着下另一局时才算离开它。
   */
  let aside = null;
  function leaveAside() {
    if (!aside) return false;
    const a = aside;
    aside = null;
    returnTo(a);
    return true;
  }
  /** 要离开的时候留哪一份:没下完的,或者旧局后面还放着一盘 */
  function leaving() { return result === "play" || aside ? holdGame() : null; }
  function offerBack(held) {
    if (!held) return;
    offerUndo(t("back.left"), () => soft(() => returnTo(held)));
  }
  function offerUndo(msg, fn) {
    Ui.toast(msg, { label: t("back.undo"), onClick: fn, back: true, onGone: () => { goBack = null; } });
    goBack = () => { Ui.hideToast(); fn(); };
  }
  function dropBack() { if (goBack) Ui.hideToast(); }
  /** Z:「撤销」还在就是撤销(v17.1,此前电脑先手的新局里成了悔棋);不在才是悔棋。盘边的悔棋按钮只管悔棋 */
  function undoKey() { if (goBack) goBack(); else if (inSandbox()) sandboxUndo(); else undo(); }
  function returnTo(h) {
    abortThinking();
    gameGen += 1;
    resetSessionContext();
    if (!applySnapshot(h.snap)) return;
    prefs = h.prefs;
    if (h.match == null) Host.storageRemove(MATCH_KEY); else Host.storageSet(MATCH_KEY, h.match);
    placeAnim = null;
    takeAnim = null;
    if (result !== "play" && lastStatsEndedAt) statsRecordedGen = gameGen;
    saveSettings();
    syncSettingsUI();
    Review.setSideOpen(h.review);
    if (h.review) Review.compute();
    if (h.card && result !== "play") showEndCard(0);
    setViewIndex(h.view);
    saveGame();
    maybeAiTurn();
  }

  /** v17.0:整个画面要换的时候(换主题、撤销),新旧两张画面柔和地交替一次。不支持的就直接换 */
  function soft(fn) {
    if (!document.startViewTransition || Draw.prefersReducedMotion()) { fn(); return; }
    const v = fading = document.startViewTransition(fn);
    v.ready.catch(() => {});
    v.finished.catch(() => {}).then(() => { if (fading === v) fading = null; });
  }
  /**
   * v17.1:交替的时候内核把鼠标都判给整页,点棋盘没有反应。所以一按下就收场,
   * 这一下的点击转交给底下那个东西 —— 不许动画耽误落子。
   */
  let fading = null, caught = false;
  document.addEventListener("pointerdown", (ev) => {
    caught = !!fading && ev.target === document.documentElement;
    if (fading) fading.skipTransition();
  }, true);
  document.addEventListener("click", (ev) => {
    if (!caught) return;
    caught = false;
    if (ev.target !== document.documentElement) return;
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    if (!el || el === ev.target) return;
    ev.stopPropagation();
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: ev.clientX, clientY: ev.clientY, button: ev.button, detail: ev.detail }));
  }, true);

  function requestNewGame() {
    // v17.0:不问,直接开;没下完的给几秒「撤销」。下完的早已自动存进对局记录
    const held = leaving();
    // reset() bumps gameGen so any in-flight AI timeout cannot place.
    reset(); // v1.71:棋盘清空就是反馈,不再弹「新局已开始」
    offerBack(held);
  }

  function applyTheme(id) {
    if (!THEMES[id]) id = "wood";
    themeId = id;
    document.documentElement.setAttribute("data-theme", id);
    // 两套主题都是浅色标题栏(不随 macOS 深色模式反黑)
    if (Host.setWindowColorScheme) Host.setWindowColorScheme("light");
    saveSettings();
    syncSettingsUI();
    Draw.paintFittings(id);
    if (Review.isSideOpen()) Review.renderSide();   // 解释里说的「红圈 / 红叉」、曲线旁的小子跟着换
    draw();
    Practice.redraw(); // v1.76(B16):练习时题目那块棋盘也当场换色
  }

  function isLive() {
    return viewIndex === history.length;
  }

  /** Board state after the first `n` moves. */


  /** Win line for a viewed prefix — last-move findWin misses mid-history fives. */
  function winLineForView(n) {
    if (n <= 0) return null;
    const lastOnly = winLineAt(n);
    if (lastOnly) return lastOnly;
    // Live games end at five; only imports/saves with post-win moves keep
    // result≠play while the last stone is not the winning one.
    if (result === "play") return null;
    return GameState.resultFromBoard(boardAfter(n), isRenju()).winLine;
  }

  /** 盘上有、下一刻没有的子:一颗颗拿起来,从左上到右下(v17.0)。next = 下一刻的棋盘 */
  function liftStones(next) {
    const stones = [];
    for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) if (board[r][c] && !next[r][c]) stones.push({ r, c, s: board[r][c] });
    if (!stones.length) return;
    if (stones.length > 2) for (const q of stones) q.d = (q.r + q.c) * 8;
    takeAnim = { t0: performance.now(), stones, last: Math.max(...stones.map((q) => q.d || 0)) };
    ensureAnimLoop();
  }

  function setViewIndex(n) {
    viewIndex = Math.max(0, Math.min(n, history.length));
    const next = boardAfter(viewIndex);
    liftStones(next);
    board = next;
    winLine = winLineForView(viewIndex);
    hoverCell = null;
    clearHint();
    clearVariation();
    clearSandbox();
    sync();
  }

  function goLive() {
    viewIndex = history.length;
    board = boardAfter(history.length);
    if (result === "play") {
      turn = history.length % 2 === 0 ? "b" : "w";
      winLine = null;
    } else {
      winLine = winLineForView(history.length);
    }
    hoverCell = null;
    clearHint();
    clearVariation();
    clearSandbox();
    sync();
  }

  async function requestHint() {
    // v2.0:做不了的时候「提示」按钮本来就不可点 / 不在;按 H 也就安静地什么都不做,不再弹一句「不行」
    if (Swap2.isActive() || aiThinking || hintBusy) return;
    const live = isLive();
    if (live) {
      if (result !== "play") return;
      if (mode === "ai" && !isHumanTurn()) return; // 含导入后等「续下」的那一手
    } else if (winLineAt(viewIndex)) return; // 翻到已成五的局面

    hintBusy = true;
    hoverCell = null;
    sync();
    const reqView = live ? history.length : viewIndex;
    const side = reqView % 2 === 0 ? "b" : "w";
    const gen = gameGen;
    const histLen = history.length;
    const liveBoard = boardAfter(reqView);
    // v5.0: 提示统一使用困难档棋力(入门/普通不再给低棋力提示,极限仍用困难档保持秒回)
    const hintDiff2 = "hard";
    try {
      const stillWanted = () =>
        gen === gameGen &&
        (live ? histLen === history.length && isLive() : viewIndex === reqView);
      const m = await aiMoveAsync({
        board: liveBoard,
        side: side,
        difficulty: hintDiff2,
        think: thinkLevel,
        timeMs: budgetForDiff(hintDiff2),
        isStale: () => !stillWanted(),
      });
      const stillHere = stillWanted();
      if (!stillHere) {
        // discarded late result (new game / stone placed / view moved)
      } else if (!m) {
        toast(t("hint.none"));
        hintCell = null;
      } else {
        if (result === "play") assisted = true;
        hintCell = { r: m.r, c: m.c }; // 虚线十字本身就是反馈;状态胶囊写着「· 有提示」
      }
    } catch (_) {
      if (gen === gameGen) {
        toast(t("hint.none"));
        hintCell = null;
      }
    } finally {
      hintBusy = false;
      if (gen === gameGen) sync();
    }
  }









  // presentation helpers live in GobanUi (v1.28 split)
  function toast(msg, action) { Ui.toast(msg, action); }
  function formatDuration(ms) { return Ui.formatDuration(ms); }

  /**
   * 用时从**第一颗子**算起,不从打开应用算起(v1.63)。此前 startedAt 在开局态就
   * 开始走,盘上一子未落时钟已经在跑,于是「本局用时」里混着发呆的时间。
   */
  function nowElapsed() {
    if (result !== "play") return elapsedBaseMs;
    if (!history.length && !Swap2.isActive()) return elapsedBaseMs;
    return elapsedBaseMs + Math.max(0, (clockPausedAt || Date.now()) - startedAt);
  }
  /**
   * v1.76(B19):练习时对局时钟停走。此前只是藏起来,做 9 秒题回来,这一局多了 9 秒。
   * 停的那段从 startedAt 里扣掉,回来接着走。
   */
  let clockPausedAt = 0;
  function pauseClock(on) {
    if (on && !clockPausedAt) clockPausedAt = Date.now();
    // 停着时若开了新局 / 换了一局(startedAt 被重置),只扣重置之后停着的那段
    else if (!on && clockPausedAt) { startedAt += Date.now() - Math.max(clockPausedAt, startedAt); clockPausedAt = 0; }
  }

  /** 设置存储里从来没有东西 = 第一次启动(启动末尾会写一次,所以第二次就不是了) */
  let firstRun = false;

  function loadSettings() {
    try {
      const raw = Host.storageGet(SETTINGS_KEY);
      if (!raw) { firstRun = true; gameFromPrefs(); return; } // 第一局也从偏好开(默认「相当」)
      const s = JSON.parse(raw);
      prefs = Session.readPrefs(s);
      if (s.lastHumanColor === "b" || s.lastHumanColor === "w") lastHumanColor = s.lastHumanColor;
      if (typeof s.soundOn === "boolean") soundOn = s.soundOn;
      if (s.themeId && THEMES[s.themeId]) themeId = s.themeId;
      if (typeof s.showCoords === "boolean") showCoords = s.showCoords;
      /* v1.72:analysisOn 已退役,旧设置里的这一项忽略 */
    } catch (_) {}
    gameFromPrefs();
  }

  function saveSettings() {
    // 存的是**偏好**,不是这一局(见 session.js):导入的棋谱、库里的旧局、重下都会
    // 临时改掉这一局的模式 / 执子 / 规则,但不该顺手改掉玩家在侧栏选的那几格。
    Host.storageSet(
      SETTINGS_KEY,
      JSON.stringify(Object.assign(Session.prefsToStore(prefs), { soundOn, themeId, showCoords, lastHumanColor }))
    );
  }

  /**
   * 新局从偏好开:这一局的五个字段整份抄自偏好。执子「轮流」时看上一局(v1.67):
   * prevPlayed = 被替换的那一局玩家落过子;只有落过子才换色,空盘上调设置、启动恢复都不换。
   */
  function gameFromPrefs(prevPlayed, prevColor) {
    ({ mode, difficulty, humanColor, ruleSet, openingRule } =
      Session.gameFromPrefs(prefs, { last: prevColor || lastHumanColor, prevPlayed: !!prevPlayed }));
    if (mode === "ai" && humanColor !== lastHumanColor) {
      lastHumanColor = humanColor;
      return true;
    }
    return false;
  }

  function isRenju() { return ruleSet === "renju"; }

  /**
   * 唯一改 mode 的入口。三个入口(分段控件、⌘1、⌘2)共用这一处,否则总会漏掉一个。
   *
   * v1.54 时这里还要把规则一并带回自由 —— 那时禁手只开双人。v1.55 起引擎交货口
   * 已保证合法,禁手与人机是一个正常组合,这层联动连同它的返回值一起没了。
   */
  function applyMode(next) { mode = next; prefs.mode = next; }

  /**
   * 侧栏那一格三选一映射到的两个内部字段。swap2 与禁手都是「黑先手占优,拿
   * 什么补」的答案,所以它们互斥;而 openingRule 与 ruleSet 分开存,是因为
   * swap2 的协议和禁手的判定是两套互不相干的代码。
   * @returns {'free'|'swap2'|'renju'}
   */
  function ruleChoice() { return Session.ruleOf(ruleSet, openingRule); }

  /**
   * 侧栏四格(模式 / 难度 / 执子 / 规则)的选择。mode / difficulty / humanColor /
   * ruleSet / openingRule 是**这一局**的,可以被棋谱、旧局、重下、swap2 临时改掉;
   * 新局一律从这里开,设置存储里也只存这一份。
   */
  let prefs = Object.assign({}, Session.DEFAULT_PREFS);
  /** 上一局人机对局里玩家执哪色 —— 「轮流」靠它(进设置存储,跨启动)。 */
  let lastHumanColor = null;

  /**
   * 黑在 (r,c) 落子的禁手原因,没有则 null。白方与自由式一律 null。
   * @returns {null|'overline'|'double4'|'double3'}
   */
  function forbiddenReason(bd, r, c, color) {
    if (!isRenju() || color !== "b") return null;
    return Core.renjuForbidden(bd, r, c);
  }

  /** 当前活盘 / 复盘试下上黑不能落的点,按局面缓存 —— draw 每帧都会问一次。 */
  let forbidSig = "";
  let forbidPts = [];
  function forbiddenPoints() {
    if (!isRenju()) {
      forbidSig = "";
      forbidPts = [];
      return forbidPts;
    }
    if (Review.isSideOpen()) {
      if (inSandbox()) {
        if (sandbox.winLine || sandbox.busy || sandboxNextColor() !== "b") {
          forbidSig = "";
          forbidPts = [];
          return forbidPts;
        }
        const sig = "sb|" + sandbox.fromPly + "|" + sandbox.moves.length + "|" + gameGen + "|" + sandboxGen;
        if (sig !== forbidSig) {
          forbidSig = sig;
          forbidPts = Core.renjuForbiddenPoints(sandboxBoard());
        }
        return forbidPts;
      }
      if (viewIndex % 2 !== 0 || (viewIndex > 0 && winLineAt(viewIndex))) {
        forbidSig = "";
        forbidPts = [];
        return forbidPts;
      }
      const sig = "rv|" + viewIndex + "|" + gameGen;
      if (sig !== forbidSig) {
        forbidSig = sig;
        forbidPts = Core.renjuForbiddenPoints(boardAfter(viewIndex));
      }
      return forbidPts;
    }
    if (result !== "play" || !isLive() || turn !== "b") {
      forbidSig = "";
      forbidPts = [];
      return forbidPts;
    }
    const sig = history.length + "|" + gameGen;
    if (sig !== forbidSig) {
      forbidSig = sig;
      forbidPts = Core.renjuForbiddenPoints(board);
    }
    return forbidPts;
  }

  /** True when human may place on the live board (or trial board during review). */
  function canHoverPlace() {
    if (Swap2.isActive()) return Swap2.canHumanPlace();
    if (Review.isSideOpen()) {
      if (sandbox && (sandbox.winLine || sandbox.busy)) return false;
      if (!inSandbox() && viewIndex > 0 && winLineAt(viewIndex)) return false;
      return true;
    }
    if (result !== "play" || !isLive() || aiThinking) return false;
    if (importPaused && mode === "ai" && !isHumanTurn()) return false;
    return isHumanTurn();
  }

  function nextPlaceColor(hoverAt) {
    if (Review.isSideOpen()) {
      if (inSandbox()) return sandboxNextColor();
      if (hoverAt) {
        const info = Review.explain(viewIndex);
        if (info && info.best && info.best.r === hoverAt.r && info.best.c === hoverAt.c) return info.color;
      }
      return viewIndex % 2 === 0 ? "b" : "w";
    }
    return history.length % 2 === 0 ? "b" : "w";
  }

  function setHoverFromEvent(ev) {
    if (!canHoverPlace()) {
      if (hoverCell || hoverForbid) {
        hoverCell = null;
        hoverForbid = null;
        syncBoardCursor();
        draw();
      }
      return;
    }
    const { x, y } = canvasPoint(ev);
    const cell = cellAt(x, y);
    const occBoard = inSandbox() ? sandboxBoard() : board;
    if (!cell || occBoard[cell.r][cell.c]) {
      if (hoverCell || hoverForbid) {
        hoverCell = null;
        hoverForbid = null;
        syncBoardCursor();
        draw();
      }
      return;
    }
    const color = nextPlaceColor(cell);
    const why = forbiddenReason(occBoard, cell.r, cell.c, color);
    if (why) {
      if (hoverForbid && hoverForbid.r === cell.r && hoverForbid.c === cell.c) return;
      hoverCell = null;
      const info = Core.renjuForbiddenLines ? Core.renjuForbiddenLines(occBoard, cell.r, cell.c) : null;
      hoverForbid = info ? { r: cell.r, c: cell.c, why: info.why, lines: info.lines } : { r: cell.r, c: cell.c, why: why, lines: [] };
      syncBoardCursor();
      draw();
      return;
    }
    if (hoverForbid) {
      hoverForbid = null;
      syncBoardCursor();
    }
    if (
      hoverCell &&
      hoverCell.r === cell.r &&
      hoverCell.c === cell.c &&
      hoverCell.color === color
    ) {
      return;
    }
    hoverCell = { r: cell.r, c: cell.c, color: color };
    draw();
  }

  function clearHover() {
    if (!hoverCell && !hoverForbid) return;
    hoverCell = null;
    hoverForbid = null;
    syncBoardCursor();
    draw();
  }

  // Sound synthesis lives in GobanAudio (js/audio.js); it reads soundOn lazily.
  Audio2.init(() => soundOn, () => themeId === "notebook");
  /** v3.3:accent 让落子声分出轻重 —— "win" 成五、"threat" 冲四(下一手就能成五),其余不传 */
  function playMoveSound(color, accent, delayMs) { Audio2.playMove(color, accent, delayMs); }
  /**
   * 一局结束的声音,按**用户**的处境选,不是按「有人赢了」。
   *
   * 之前这里是无条件的 playWin():电脑赢棋时应用照样奏那段上行大调琶音。
   * 实测两次对局的音频图逐个音符相同 —— 你输的每一局,它都在庆祝。
   * 判断所需的东西一直都在作用域里(mode / humanColor),只是没人用。
   *
   * 对弈(pvp)两边都是人,谁赢都是人赢,所以仍然是 win —— 这不是偷懒,是
   * 「站在用户角度」这条规则在双人局面下的正确答案。
   *
   * @param {'b'|'w'|null} winner null 表示和局
   */
  function playEndSound(winner) {
    const d = Draw.placeDur(placeAnim); // 最后一子落定才响(v10.0)
    if (!winner) { Audio2.playEnd("draw", d); return; }
    if (mode === "ai" && winner !== humanColor) { Audio2.playEnd("loss", d); return; }
    Audio2.playEnd("win", d);
  }

  function serialize() {
    return {
      v: 4,
      board,
      turn,
      result,
      mode,
      difficulty,
      humanColor,
      // v4 起随存档走:胜负规则决定这盘棋怎么读。不存的话,一盘禁手棋在自由档下
      // 载入,黑的六连会被重算成黑胜;反过来,一盘人机棋在禁手档下载入会把 mode
      // 恢复成 ai —— 那正是「人机 + 禁手」这个不该存在的组合,而引擎走出的禁手
      // 会被落子那一关拦下,电脑再也不出手,棋局就卡死在那里。
      ruleSet,
      history,
      winLine,
      startedAt,
      elapsedBaseMs: nowElapsed(),
      originalStartedAt,
      importPaused: !!importPaused,
      // mid-swap2 quits must resume inside the opening protocol, not as a
      // normal game — otherwise the side-choice step is silently swallowed
      swap2Phase: Swap2.phase(),
      swap2Lead: Swap2.leadOf(),
      // Sticky id so a resumed finished game can unrecord on undo and not
      // double-count if somehow re-finalized without undo.
      statsEndedAt:
        result !== "play" && statsRecordedGen === gameGen && lastStatsEndedAt
          ? lastStatsEndedAt
          : null,
      // 重下关键一手时原局整个存在这里,回来时原样恢复(v1.63)
      retry: retry ? { ply: retry.ply, gameId: retry.gameId, source: retry.source } : null,
      archiveId: lastArchiveId,
      aside: aside, // v17.4:看旧局时放在一边的那一盘
      matchGame: matchGame, matchPrev: matchPrev, assisted: assisted, matchDone: matchDone,
      savedAt: Date.now(),
    };
  }

  let saveOk = true;
  function saveGame() {
    try {
      const ok = Host.storageSet(SAVE_KEY, JSON.stringify(serialize()));
      // v1.70:自动保存不再在侧栏报时间(它本该是看不见的);只在由好转坏的那一次说一声
      if (!ok && saveOk) toast(t("save.failed"));
      saveOk = ok;
    } catch (_) {}
  }

  /**
   * Load a parsed snapshot (from autosave or a named slot) into live game
   * state. Recomputes result/win-line from history — stale save fields are
   * never trusted. @returns {boolean} true when applied.
   */
  function applySnapshot(s) {
    if (!s || (s.v !== 1 && s.v !== 2 && s.v !== 3 && s.v !== 4)) return false;
    // Resume only with a move list — board-only snapshots cannot place safely.
    const loadedHistory = Array.isArray(s.history) ? s.history : [];
    if (!loadedHistory.length) return false;
    // Validate move coords (strict: `undefined < 0` is false, so type-check too)
    // and reject overlapping stones (corrupt / hand-edited saves).
    const seen = Core.emptyBoard();
    for (let i = 0; i < loadedHistory.length; i++) {
      const p = loadedHistory[i];
      if (
        !p ||
        !Number.isInteger(p.r) ||
        !Number.isInteger(p.c) ||
        p.r < 0 || p.r >= SIZE || p.c < 0 || p.c >= SIZE
      ) return false;
      if (seen[p.r][p.c]) return false;
      seen[p.r][p.c] = 1;
    }
    history = loadedHistory;
    mode = s.mode === "pvp" ? "pvp" : "ai";
    if (
      s.difficulty === "match" || s.difficulty === "easy" || s.difficulty === "normal" ||
      s.difficulty === "hard" || s.difficulty === "extreme"
    ) {
      difficulty = s.difficulty;
    } else {
      difficulty = "normal";
    }
    humanColor = s.humanColor === "w" ? "w" : "b";
    // 规则要在算胜负**之前**恢复。v3 及更早没有这个字段,那时只有自由式一种规则,
    // 所以缺省成 free 就是它们当初实际用的规则。恢复完再把不可能的组合收回去 ——
    // 与 loadSettings 同一处不变量。
    ruleSet = s.ruleSet === "renju" ? "renju" : "free";
    if (isRenju()) openingRule = "standard";
    const mg = s.matchGame;
    matchGame = mg && Number.isInteger(mg.l) && (mg.color === "b" || mg.color === "w") && typeof mg.rule === "string" ? mg : null;
    const mp = s.matchPrev;
    matchPrev = mp && typeof mp.rule === "string" && (mp.color === "b" || mp.color === "w") ? mp : null;
    assisted = !!s.assisted;
    matchDone = typeof s.matchDone === "boolean" ? s.matchDone : assisted; // v8 的存档分不清为什么不算,照旧不算
    viewIndex = history.length;
    board = boardAfter(history.length);
    turn = history.length % 2 === 0 ? "b" : "w";
    // Full-board outcome (same as import): last-move-only missed mid-history
    // fives and could restore a decided game as "play" → AI continues.
    const outcome = GameState.resultFromBoard(board, isRenju());
    result = outcome.result;
    winLine = outcome.winLine;
    elapsedBaseMs = typeof s.elapsedBaseMs === "number" ? s.elapsedBaseMs : 0;
    originalStartedAt = typeof s.originalStartedAt === "number"
      ? s.originalStartedAt
      : (Date.now() - elapsedBaseMs);
    startedAt = Date.now();
    lastStatsEndedAt = typeof s.statsEndedAt === "number" ? s.statsEndedAt : null;
    // Drop any in-flight AI: callers bump gameGen, and a stale thinker must
    // not leave aiThinking wedged true (load-during-think deadlock).
    aiThinking = false;
    hintBusy = false;
    // v3+: restore import pause so AI does not auto-continue after import-only save.
    importPaused = s.v >= 3 && !!s.importPaused && result === "play";
    // Loading any snapshot leaves whatever opening protocol was on screen —
    // then restore the saved swap2 phase when it is consistent with history
    // (mid-opening save/restore must resume the choice flow, not skip it).
    Swap2.restore(s.swap2Phase, s.swap2Lead, history.length, mode, result);
    hoverCell = null;
    clearHint();
    retry = s.retry && typeof s.retry.ply === "number" && s.retry.source ? { ply: s.retry.ply, gameId: s.retry.gameId || null, source: s.retry.source } : null;
    lastArchiveId = typeof s.archiveId === "string" ? s.archiveId : null;
    aside = s.aside && s.aside.snap && s.aside.prefs ? s.aside : null;
    return true;
  }

  function tryLoadSave() {
    try {
      const raw = Host.storageGet(SAVE_KEY) || Host.storageGet("goban.v11.save");
      if (!raw) return false;
      const s = JSON.parse(raw);
      // v17.4:看着旧局时关掉的,打开还是正在下的那一盘
      if (s && s.aside && s.aside.snap && !s.retry && applySnapshot(s.aside.snap)) return true;
      return applySnapshot(s);
    } catch (_) {
      return false;
    }
  }

  // v1.72:命名存档退役 —— 没下完的棋自动存档,下完的自动进「最近对局」。老用户存过的
  // 命名存档在启动时并进「最近对局」(一次性,并入成功才删原键;备份里的旧键恢复后照样会并入)。
  function migrateSlots() {
    const KEY = "goban.v12.slots";
    let arr = [];
    try { arr = JSON.parse(Host.storageGet(KEY) || "[]"); } catch (_) { arr = []; }
    if (!Array.isArray(arr) || !arr.length) return;
    let ok = true;
    for (const sl of arr.slice().reverse()) { // 最旧的先进,最新的留在最上面
      const sn = sl && sl.snap;
      if (!sn || !Array.isArray(sn.history) || !sn.history.length) continue;
      const id = Archive.add({
        history: sn.history, ruleSet: sn.ruleSet, mode: sn.mode, difficulty: sn.difficulty,
        humanColor: sn.humanColor, result: sn.result || "play",
        startedAt: sn.originalStartedAt || sn.startedAt, endedAt: sl.savedAt || Date.now(),
        durationMs: sn.elapsedBaseMs || 0,
      });
      if (!id) ok = false;
    }
    if (ok) Host.storageRemove(KEY);
  }

  function openSlots() {
    renderStatsIn();
    renderGamesList();
    const m = document.getElementById("slots-modal");
    if (m) {
      m.classList.add("show");
      const focusEl = document.getElementById("slots-close");
      if (focusEl) setTimeout(() => focusEl.focus(), 0);
    }
  }

  function closeSlots() {
    const m = document.getElementById("slots-modal");
    if (m) m.classList.remove("show");
  }

  // --- whole-game review: analysis/curve/list in GobanReview, glue here ---
  Review.init({
    getHistory: () => history,
    getGameGen: () => gameGen,
    getViewIndex: () => viewIndex,
    boardAfter,
    winLineAt,
    coachFacts,
    // v3.3:曲线与引擎比较都用 C3 自己的评估;v4.0:deepen 先跑 worker 整局搜索扫描 + 战术事实诊断
    evaluateBoard: (b, me) => window.GobanAi3.evaluateBoard(b, me, { renju: isRenju() }),
    searchScore: (b, me, toMove) => window.GobanAi3.searchScore(b, me, { renju: isRenju(), toMove: toMove, nodeBudget: 4000 }),
    reviewSweepAsync: (o) => Engine.reviewSweepAsync(o),
    turningPointAsync: (o) => Engine.turningPointAsync(o),
    diagnosePosition: (b, side, renju) => window.GobanAi3.diagnosePosition(b, side, { renju: renju, vctBudget: 4000 }),
    identifyOpening: (h) => (window.GobanAiUtil && window.GobanAiUtil.identifyOpening ? window.GobanAiUtil.identifyOpening(h) : null),
    getSandbox: () => sandbox,
    getMoveNums: () => showMoveNums,
    getRenju: isRenju,
    getHuman: () => (mode === "ai" ? humanColor : null),
    getShowCoords: () => !!showCoords,
    winCells: winCellsRule,
    aiMoveAsync: (o) => aiMoveAsync(o),
  });

  /**
   * 复盘弹层里点一处失着:跳到那一手,关掉弹层 —— 但解释不丢。v1.62 以前跳转后
   * 只剩棋盘和手数列表,用户失去刚刚的诊断上下文;现在侧栏的复盘面板常驻,
   * 列着全部失着、说着当前这一手的「威胁 → 落点 → 惩罚 → 替代」,并给重试入口。
   */

  function openReview() {
    if (history.length < 2) return; // 「复盘」入口不足两手时本来就不在
    // v1.76:进了复盘也要出得来 —— 关闭时回到最后一手,终局卡回来(见 closeReview)
    // v1.64:复盘只有侧栏这一个面。终局卡是它的摘要,复盘一开,摘要让位。
    hideEndCard();
    Review.setSideOpen(true);
    Review.compute();
    startDeepen();
    if (!seekKey()) sync();
  }
  /** v1.74(B11):打开复盘就停在最值得看的那一手,解释直接在 —— 此前面板里只有
   *  一枚手数和一句「点上面的手数看解释」,整局只有一手失着也要再点一下。v17.4:从对局库打开的也一样 */
  function seekKey() {
    if (Review.explain(viewIndex)) return false;
    seekFrom = viewIndex;
    return seekBlunder();
  }

  /**
   * v1.76:离开复盘(卡片上「关闭」或 Esc)。复盘是看这一局的一种方式,看完回到这一局的结局:
   * 最后一手、终局卡在、顶栏写结果。此前停在失着那一手,终局卡没了,顶栏还写着「复盘 13/14」。
   * 重下线上不动查看位置(那条线的「最后一手」不是原局的结局)。
   */
  function closeReview() {
    if (!Review.isSideOpen()) return false;
    clearSandbox();
    Review.setSideOpen(false);
    if (retry) { sync(); return true; }
    if (aside) { soft(leaveAside); return true; } // v17.4:看完旧局,回到原来那一盘
    if (result !== "play" && history.length) endCardOn = true;
    goLive();
    return true;
  }

  /** SGF with per-move 失着 comments + a summary root comment (复盘评注导出). */
  function buildAnnotatedSgf() {
    const rd = Review.compute();
    const comments = {};
    const variations = {};
    for (const b of rd.blunders) {
      comments[b.i - 1] = t("review.cmt.blunder", { reason: b.reason });
      // 更优点写成兄弟变着;重下关键一手留下的分支也一并写入
      if (b.best && !(b.best.r === history[b.i - 1].r && b.best.c === history[b.i - 1].c)) {
        const line = [b.best];
        line.comment = t("review.cmt.alt", { reason: b.reason });
        variations[b.i - 1] = [line];
      }
    }
    const g = lastArchiveId ? Archive.get(lastArchiveId) : null;
    for (const l of (g && g.lines) || []) {
      if (!l.moves || !l.moves.length) continue;
      const line = l.moves.slice();
      line.comment = t("review.cmt.retry");
      variations[l.ply - 1] = (variations[l.ply - 1] || []).concat([line]);
    }
    if (inSandbox()) {
      const sbLine = sandbox.moves.map((m) => ({ r: m.r, c: m.c }));
      sbLine.comment = t("review.cmt.sandbox");
      const sbIdx = Math.max(0, sandbox.fromPly);
      variations[sbIdx] = (variations[sbIdx] || []).concat([sbLine]);
    }
    const s = rd.summary;
    const rootComment =
      t("review.cmt.root", {
        b: s.b, w: s.w, n: history.length,
        clean: s.b + s.w === 0 ? t("review.cmt.clean") : "",
      });
    return SgfMod.buildSgf({
      history, result, mode, humanColor, originalStartedAt,
      ruleSet, comments, rootComment, variations,
    });
  }

  async function exportReviewSgf() {
    if (history.length < 2) return;
    await exportSgfString(buildAnnotatedSgf(), "review-" + sgfFileName());
  }

  // --- principal-variation preview (主变推演) & on-board sandbox (盘上试下) ---
  const PV_PLIES = 6;
  const PV_NODE_BUDGET = 6000; // deterministic per-ply cap → snappy, repeatable
  let variationCells = null; // [{r,c,color,n}] | null
  let variationBase = null;  // ply index for PV base when showing blunder's better line
  /** @type {{ fromPly: number, moves: {r:number,c:number,color:string}[], winLine: {r:number,c:number}[]|null, busy: boolean, eval: {scoreBlack:number,toMove:string,diag:object}|null }|null} */
  let sandbox = null;
  let sandboxGen = 0;
  let sandboxEvalGen = 0;
  let showMoveNums = false;

  function inSandbox() { return !!(sandbox && sandbox.moves && sandbox.moves.length > 0); }

  function clearSandbox() {
    if (sandbox) {
      sandbox = null;
      sandboxGen += 1;
      sandboxEvalGen += 1;
    }
  }

  function refreshSandboxEval() {
    if (!inSandbox() || sandbox.winLine || sandbox.busy) return;
    if (!Engine || typeof Engine.evalPositionAsync !== "function") return;
    const eg = ++sandboxEvalGen;
    const sg = sandboxGen;
    const gen = gameGen;
    const sbBd = sandboxBoard();
    const toMove = sandboxNextColor();
    Engine.evalPositionAsync({
      board: sbBd,
      toMove: toMove,
      renju: isRenju(),
      nodeBudget: 5000,
      isStale: () => eg !== sandboxEvalGen || sg !== sandboxGen || gen !== gameGen || !inSandbox(),
    }).then((res) => {
      if (!res || eg !== sandboxEvalGen || sg !== sandboxGen || gen !== gameGen || !sandbox) return;
      sandbox.eval = res;
      Review.renderSide();
    }).catch(() => {});
  }

  function sandboxBoard() {
    if (!sandbox) return board;
    const b = boardAfter(sandbox.fromPly);
    for (const m of sandbox.moves) b[m.r][m.c] = m.color;
    return b;
  }

  function sandboxNextColor() {
    if (!sandbox) return viewIndex % 2 === 0 ? "b" : "w";
    return (sandbox.fromPly + sandbox.moves.length) % 2 === 0 ? "b" : "w";
  }

  function placeSandbox(r, c) {
    if (!Review.isSideOpen()) return;
    if (sandbox && (sandbox.winLine || sandbox.busy)) return;
    if (!sandbox) {
      const info = Review.explain(viewIndex);
      const hitBest = info && info.best && info.best.r === r && info.best.c === c;
      if (!hitBest && viewIndex > 0 && winLineAt(viewIndex)) return;
      sandbox = { fromPly: hitBest ? Math.max(0, viewIndex - 1) : viewIndex, moves: [], winLine: null, busy: false, eval: null };
    }
    const sbBd = sandboxBoard();
    if (sbBd[r][c]) return;
    const color = sandboxNextColor();
    const why = forbiddenReason(sbBd, r, c, color);
    if (why) {
      if (!sandbox.moves.length) sandbox = null;
      toast(t("renju.blocked." + why));
      return;
    }
    sbBd[r][c] = color;
    sandbox.moves.push({ r, c, color });
    sandbox.winLine = Core.findWinRule(sbBd, r, c, color, isRenju());
    sandbox.eval = null;
    clearVariation();
    hoverCell = null;
    hoverForbid = null;
    syncBoardCursor();
    playMoveSound(color, sandbox.winLine ? "win" : winCellsRule(sbBd, color).length ? "threat" : undefined);
    sync();
    refreshSandboxEval();
  }

  function sandboxUndo() {
    if (!inSandbox() || sandbox.busy) return;
    sandbox.moves.pop();
    sandbox.winLine = null;
    sandbox.eval = null;
    if (!sandbox.moves.length) clearSandbox();
    hoverCell = null;
    hoverForbid = null;
    syncBoardCursor();
    sync();
    refreshSandboxEval();
  }

  async function sandboxAiReply() {
    if (!inSandbox() || sandbox.winLine || sandbox.busy) return;
    const sbBd = sandboxBoard();
    if (Core.boardFull(sbBd)) return;
    const color = sandboxNextColor();
    const sg = ++sandboxGen;
    sandboxEvalGen += 1;
    const gen = gameGen;
    sandbox.busy = true;
    sandbox.eval = null;
    sync();
    let mv = null;
    try {
      mv = await aiMoveAsync({
        board: sbBd,
        side: color,
        difficulty: "hard",
        timeMs: 600,
        renju: isRenju(),
        isStale: () => sg !== sandboxGen || gen !== gameGen,
      });
    } catch (_) { mv = null; }
    if (sg !== sandboxGen || gen !== gameGen || !sandbox) return;
    sandbox.busy = false;
    if (mv && !sbBd[mv.r][mv.c]) {
      sbBd[mv.r][mv.c] = color;
      sandbox.moves.push({ r: mv.r, c: mv.c, color });
      sandbox.winLine = Core.findWinRule(sbBd, mv.r, mv.c, color, isRenju());
      playMoveSound(color, sandbox.winLine ? "win" : winCellsRule(sbBd, color).length ? "threat" : undefined);
    }
    sync();
    refreshSandboxEval();
  }

  function toggleMoveNums() {
    showMoveNums = !showMoveNums;
    sync();
  }

  function clearVariation() {
    if (variationCells || variationBase !== null) { variationCells = null; variationBase = null; }
  }

  /** Engine's best line forward from ply `fromIndex` (optionally forced first move), as ghost stones. */
  function computePV(fromIndex, firstMove) {
    if (fromIndex > 0 && winLineAt(fromIndex)) return []; // already decided
    const bd = boardAfter(fromIndex);
    if (Core.boardFull(bd)) return [];
    let side = fromIndex % 2 === 0 ? "b" : "w";
    const renju = isRenju();
    const pv = [];
    for (let k = 0; k < PV_PLIES; k++) {
      let mv = k === 0 && firstMove && !bd[firstMove.r][firstMove.c] ? firstMove : null;
      if (!mv) {
        mv = window.GobanAi3.aiMove({
          board: bd,
          side: side,
          difficulty: "hard",
          nodeBudget: PV_NODE_BUDGET,
          renju: renju,
          vary: false,
        });
      }
      if (!mv || bd[mv.r][mv.c]) break;
      bd[mv.r][mv.c] = side;
      pv.push({ r: mv.r, c: mv.c, color: side, n: k + 1 });
      if (Core.findWinRule(bd, mv.r, mv.c, side, renju)) break; // line reaches a five
      side = opp(side);
    }
    return pv;
  }

  function runVariation() {
    // v4.0:在失着上点「推演」,展示「如果当初走更好的一手(实心点),后面会怎么发展」
    const info = Review.isSideOpen() && !inSandbox() ? Review.explain(viewIndex) : null;
    if (info && info.best && viewIndex > 0) {
      const pv = computePV(viewIndex - 1, info.best);
      variationCells = pv.length ? pv : null;
      variationBase = pv.length ? viewIndex - 1 : null;
    } else {
      const pv = computePV(viewIndex, null);
      variationCells = pv.length ? pv : null;
      variationBase = null;
    }
    sync();
    if (!variationCells) toast(t("pv.none"));
  }

  /**
   * 打开复盘时还没有站得住的失着(第二遍没跑完)就先停在原处,等第一处出来再跳过去 ——
   * 前提是人还没自己翻动、没在试下(v7.0,B33)。
   */
  let seekFrom = -1;
  function seekBlunder() {
    if (seekFrom < 0) return false;
    if (!Review.isSideOpen() || viewIndex !== seekFrom || inSandbox()) { seekFrom = -1; return false; }
    if (Review.wonBy()) { // v17.1:赢了的局停在胜势开始的那一手;还没找到就等
      const at = Review.getData() && Review.getData().seal;
      if (at == null) return false;
      seekFrom = -1;
      if (!at) return false;
      setViewIndex(at);
      return true;
    }
    const focus = mode === "ai" ? humanColor : (result === "b" ? "w" : result === "w" ? "b" : null);
    // 人机局只停在自己的失着上;自己没有就留在原处(v11.0,以前会跳到电脑的失着上去)
    const key = Review.keyMoves(focus)[0] || (mode === "ai" ? null : Review.keyMoves(null)[0]);
    if (!key) return false;
    seekFrom = -1;
    setViewIndex(key.i);
    return true;
  }

  // --- v1.63: 复盘第二遍(引擎比较) ---
  let deepenTimer = null;
  function startDeepen() {
    if (deepenTimer) { clearTimeout(deepenTimer); deepenTimer = null; }
    if (history.length < 2 || aiThinking) return;
    const gen = gameGen;
    // 引擎比较用 hard 档;极档预算太大,而这里要的是「同一预算下的首选」而不是最强
    deepenTimer = setTimeout(() => {
      deepenTimer = null;
      if (gen !== gameGen || aiThinking) return;
      const step = () => { if (gen === gameGen && !seekBlunder()) sync(); };
      Review.deepen({ difficulty: "hard", onProgress: step }).then(step);
    }, 50);
  }

  // --- v1.63: 重下关键一手(retry) ---
  /**
   * 重下关键一手:把当前局面回退到失着落下之前,锁成一盘人机练习局(人执失着
   * 那一方,电脑按原规则应手)。原局整个存在 retry.source 里,随时回去,一手不改。
   * @type {{ply:number, gameId:string|null, source:object}|null}
   */
  let retry = null;

  /** 从眼前这一手重下是第几手(v17.4):永远执自己的颜色 —— 停在电脑的一手上,就是它前面自己的那一手。0 = 没有 */
  function retryPly() {
    if (mode !== "ai" || (viewIndex % 2 === 1) === (humanColor === "b")) return viewIndex;
    return Math.max(0, viewIndex - 1);
  }

  function startRetry(ply) {
    if (!history.length || ply < 1 || ply > history.length) return;
    if (retry && ply > retry.ply) return; // 那一手只在重下线上,原局里没有它
    if (retry) {
      // 重下之中再重下:以原局为准,不嵌套
      const src = retry.source;
      applySnapshot(src);
    }
    abortThinking();
    const source = serialize();
    source.retry = null;
    const gameId = lastArchiveId;
    const color = (ply - 1) % 2 === 0 ? "b" : "w";
    const base = history.slice(0, ply - 1);
    retry = { ply: ply, gameId: gameId, source: source };
    gameGen += 1;
    history = base;
    mode = "ai";
    humanColor = color;
    // 对手还是原来那一个(v9.0)。以前「相当」「入门」换成「普通」,模拟棋手重下只赢 1–12%,对原来的对手是 16–62%。
    // 「相当」黑白各一级:换了边就按那一边的级别
    if (matchGame && matchGame.color !== color) matchGame = null;
    board = boardAfter(history.length);
    turn = history.length % 2 === 0 ? "b" : "w";
    result = "play";
    winLine = null;
    viewIndex = history.length;
    importPaused = false;
    statsRecordedGen = -1;
    lastStatsEndedAt = null;
    startedAt = Date.now();
    elapsedBaseMs = 0;
    resetSessionContext();
    Review.setSideOpen(false);
    sync();
    saveGame();
    // v2.0:重下卡片已经写着「重下第 N 手」,不再弹一句同样的话(B26)
    maybeAiTurn();
  }

  /** 回到原局。restoreView = 回到重下的那一手,便于对照。 */
  function endRetry(restoreView) {
    if (!retry) return false;
    abortThinking();
    const src = retry.source;
    const ply = retry.ply;
    retry = null;
    gameGen += 1;
    if (!applySnapshot(src)) { reset(); return true; }
    if (result !== "play" && lastStatsEndedAt) statsRecordedGen = gameGen;
    hideEndCard();
    clearAnalysis();
    if (restoreView) {
      Review.setSideOpen(true);
      Review.compute();
      setViewIndex(ply);
    } else {
      sync();
    }
    saveGame();
    return true;
  }

  function syncRetryBar() {
    const bar = document.getElementById("retry-bar");
    if (!bar) return;
    bar.hidden = !retry;
    if (!retry) return;
    const msg = document.getElementById("retry-msg");
    if (msg) Ui.phrases(msg, t("retry.bar", { n: retry.ply, who: t(humanColor === "b" ? "side.black" : "side.white") }));
  }

  /** v1.74(B10):「第 11 手」「move 11」内部用不断行空格粘住,换行不会把数字和「手」拆开 */
  function glueMove(text) {
    return String(text).replace(/\u7b2c (\d+) \u624b/g, "\u7b2c\u00a0$1\u00a0\u624b").replace(/\b(move|Move) (\d+)/g, "$1\u00a0$2");
  }

  // --- v1.63: 终局总结卡 ---
  let endCardOn = false;
  /** v3.0:终局卡在「赢的那一刻」之后才进来(棋盘先是整个画面)。此前连成五 19ms 后它就弹出来了。 */
  let endRevealAt = 0;
  let endRevealTimer = 0;
  function showEndCard(beatMs) {
    endCardOn = true;
    Review.compute();
    startDeepen();
    clearTimeout(endRevealTimer);
    endRevealAt = beatMs > 0 ? performance.now() + beatMs : 0;
    if (endRevealAt) endRevealTimer = setTimeout(() => { endRevealAt = 0; sync(); }, beatMs);
    syncEndCard();
  }
  function hideEndCard() {
    clearTimeout(endRevealTimer);
    endRevealAt = 0;
    endCardOn = false;
    syncEndCard();
  }

  function syncEndCard() {
    const card = document.getElementById("end-card");
    if (!card) return;
    const show = endCardOn && result !== "play" && history.length > 0 && !endRevealAt;
    card.hidden = !show;
    appEl.classList.toggle("ended", show);
    if (!show) return;
    const title = document.getElementById("end-card-title");
    const body = document.getElementById("end-card-body");
    const retryBtn = document.getElementById("end-card-retry");
    const backBtn = document.getElementById("end-card-back");
    const reviewBtn = document.getElementById("end-card-review");
    const againBtn = document.getElementById("end-card-again");
    // 结果一句
    let head;
    if (retry) head = t(result === "draw" ? "endcard.retryDraw" : result === humanColor ? "endcard.retryWin" : "endcard.retryLoss");
    else if (result === "draw") head = t("result.draw");
    else if (mode === "ai") head = t(result === humanColor ? "endcard.win" : "endcard.loss");
    else head = t(result === "b" ? "status.blackWin" : "status.whiteWin");
    if (title) title.textContent = head;
    // 本局值得记住的一手:人机看人那一方,双人看输的一方
    const focusColor = mode === "ai" ? humanColor : (result === "b" ? "w" : result === "w" ? "b" : null);
    // v17.1:赢了电脑就说胜势从哪一手开始,不挑自己的错(那些在复盘里);没找到就只写「你赢了」
    const won = !retry && !!Review.wonBy(), rev = Review.getData();
    const keys = won ? [] : Review.keyMoves(retry ? null : focusColor);
    const key = won && rev && rev.seal ? { i: rev.seal, reason: t("review.seal") } : keys[0] || null;
    if (body) {
      body.innerHTML = "";
      const rd = Review.getData();
      if (retry) {
        const p = document.createElement("div");
        p.textContent = t(retry.booked ? "endcard.retryBooked" : "endcard.retryHint", { n: retry.ply });
        body.appendChild(p);
      } else if (!key) {
        const p = document.createElement("div");
        p.className = "muted";
        const lost = rd && rd.turning && !rd.turning.ply && rd.turning.color === focusColor;
        p.textContent = won && !(rd && rd.deepening && rd.seal == null) ? "" : t(lost ? "endcard.pressed" : rd && rd.deepening ? "endcard.analysing" : "endcard.clean");
        body.appendChild(p);
      } else {
        // v6:不再接一句解释 —— 那句说的「虚子」「红圈」只在复盘的盘面上有,终局卡旁边看不到
        const p = document.createElement("div");
        p.className = "endcard-key";
        const reason = key.reason;
        Ui.phrases(p, glueMove(mode === "ai" ? t("endcard.keyOwn", { n: key.i, reason: reason })
          : t("endcard.key", { n: key.i, color: t(key.color === "b" ? "side.black" : "side.white"), reason: reason })));
        body.appendChild(p);
      }
    }
    if (retryBtn) {
      retryBtn.hidden = !key || !!retry || won;
      if (key) { retryBtn.dataset.ply = String(key.i); Ui.retryLabel(retryBtn, t("endcard.retry", { n: key.i })); }
    }
    if (backBtn) backBtn.hidden = !retry;
    if (reviewBtn) reviewBtn.hidden = !!retry;
    // v3.0:主按钮是「再来一局」—— 同样的设置一键开局(执子「轮流」时自动换色)。
    // 此前主按钮是「从第 N 手重下」,下一盘要去顶栏点「新局」再点「开始」,两下。
    const rematchBtn = document.getElementById("end-card-rematch");
    if (rematchBtn) rematchBtn.hidden = !!retry;
    // 用时:下棋时顶栏不再显示计时器(v3.0),这一局用了多久写在这里;v4.0:认出标准开局时轻附局名
    const timeEl = document.getElementById("end-card-time");
    if (timeEl) {
      timeEl.hidden = !!retry;
      const op = window.GobanAiUtil && window.GobanAiUtil.identifyOpening ? window.GobanAiUtil.identifyOpening(history) : null;
      const baseTime = t("endcard.time", { t: formatDuration(nowElapsed()), n: history.length });
      timeEl.textContent = op ? baseTime + " · " + t("opening." + op.id) : baseTime;
    }
    // v1.71:终局卡只留两个动作(重下关键一手 · 看复盘);「再来一局」就是顶栏高亮的「新局」,
    // 只在重下线上留一个「再试一次」—— 那是练习闭环里的下一步,顶栏没有它
    if (againBtn) {
      againBtn.hidden = !retry;
      if (retry) Ui.retryLabel(againBtn, t("endcard.retry", { n: retry.ply }));
    }
  }


  // --- v1.64: 初见一句话 ---
  let welcomeOn = false;
  function syncWelcome() {
    const el = document.getElementById("welcome-bar");
    if (!el) return;
    if (welcomeOn && (history.length > 0 || Swap2.isActive() || retry || importPaused)) welcomeOn = false;
    el.hidden = !welcomeOn;
  }
  function wireWelcome() {
    const close = () => { welcomeOn = false; syncWelcome(); };
    const d = document.getElementById("welcome-daily");
    if (d) d.onclick = () => { close(); Practice.openDaily(); };
    const x = document.getElementById("welcome-close");
    if (x) x.onclick = close;
  }

  function wireEndCard() {
    const retryBtn = document.getElementById("end-card-retry");
    if (retryBtn) retryBtn.onclick = () => { startRetry(Number(retryBtn.dataset.ply)); };
    const backBtn = document.getElementById("end-card-back");
    if (backBtn) backBtn.onclick = () => { endRetry(true); };
    const reviewBtn = document.getElementById("end-card-review");
    if (reviewBtn) reviewBtn.onclick = () => { openReview(); };
    const againBtn = document.getElementById("end-card-again");
    if (againBtn) againBtn.onclick = () => {
      if (retry) { const ply = retry.ply; endRetry(false); startRetry(ply); }
    };
    const closeBtn = document.getElementById("end-card-close");
    if (closeBtn) closeBtn.onclick = () => { hideEndCard(); };
    const rematchBtn = document.getElementById("end-card-rematch");
    if (rematchBtn) rematchBtn.onclick = () => { requestNewGame(); };
  }

  // --- v1.63: 侧栏复盘面板 ---
  function wireReviewSide() {
    const chips = document.getElementById("review-side-chips");
    if (chips) chips.addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-i]");
      if (b) setViewIndex(Number(b.dataset.i));
    });
    const numsBtn = document.getElementById("review-nums");
    if (numsBtn) numsBtn.onclick = () => { toggleMoveNums(); };
    const retryBtn = document.getElementById("review-side-retry");
    if (retryBtn) retryBtn.onclick = () => { const n = retryPly(); if (n) startRetry(n); };
    const pvBtn = document.getElementById("review-side-pv");
    if (pvBtn) pvBtn.onclick = () => { runVariation(); };
    const sbAi = document.getElementById("review-sb-ai");
    if (sbAi) sbAi.onclick = () => { sandboxAiReply(); };
    const sbUndo = document.getElementById("review-sb-undo");
    if (sbUndo) sbUndo.onclick = () => { sandboxUndo(); };
    const sbExit = document.getElementById("review-sb-exit");
    if (sbExit) sbExit.onclick = () => { clearSandbox(); sync(); };
    const closeBtn = document.getElementById("review-side-close");
    if (closeBtn) closeBtn.onclick = () => { closeReview(); };
    const retryBack = document.getElementById("retry-back");
    if (retryBack) retryBack.onclick = () => { endRetry(true); };
  }

  // --- v1.63: 对局库 ---
  /** 打开对局库里的一局:下完的以复盘打开(停在第 ply 手、侧栏复盘面板打开);没下完的接着下。 */
  function openArchivedGame(id, ply) {
    const g = Archive.get(id);
    if (!g) { toast(t("games.missing")); return; }
    const resume = g.result === "play";
    // 放在一边的正是它:回去就是(库里那份可能更旧)
    if (resume && aside && aside.snap.archiveId === id) { closeSlots(); leaveAside(); return; }
    const same = lastArchiveId === id && !retry;
    // v17.4:打开旧局只是看,手上这一盘放在一边;看着旧局再开另一局,放着的还是原来那盘。
    // 接着下另一局没下完的,才是离开它 —— 照旧给几秒撤销
    const held = resume && !same ? leaving() : null;
    const put = resume ? null : aside || (same ? null : holdGame());
    abortThinking();
    retry = null;
    gameGen += 1;
    const snap = {
      v: 4, history: g.history, mode: g.mode, difficulty: g.difficulty || difficulty,
      humanColor: g.humanColor || "b", ruleSet: g.ruleSet, elapsedBaseMs: g.durationMs || 0,
      // 不带 statsEndedAt:那是「这次会话记下的终局」的凭据,悔棋拿它去撤统计、删对局库。
      // 库里的旧局早已记过,打开来看、悔棋接着下,都不该把它从库里抹掉。
      originalStartedAt: g.startedAt, importPaused: false, archiveId: g.id,
      matchDone: true, // 隔了不知多久接着下的,不算进「相当」
    };
    if (!applySnapshot(snap)) { toast(t("games.missing")); return; }
    hideEndCard(); // 终局卡属于刚下完的那一局;打开旧局是复盘,侧栏复盘面板接手
    lastArchiveId = g.id;
    aside = put && put.snap.archiveId === g.id && !put.snap.retry ? null : put;
    if (result !== "play") statsRecordedGen = gameGen; // 已经记过,不再记
    closeSlots();
    clearAnalysis();
    // v1.73(B9):没下完的局是「接着下」,不是复盘
    if (!resume) {
      Review.setSideOpen(true);
      Review.compute();
      startDeepen();
    }
    setViewIndex(typeof ply === "number" ? Math.max(0, Math.min(ply, history.length)) : history.length);
    if (!resume && typeof ply !== "number") seekKey();
    saveGame();
    if (resume) maybeAiTurn();
    offerBack(held);
  }

  let thumbSeen = null;
  /** 这一局连成的那一线;没下完、和棋是 null */
  function winOf(g) { return window.GobanCore.winLineAt(g.history, g.history.length, g.ruleSet === "renju"); }
  function renderGamesList() {
    const list = document.getElementById("games-list");
    const empty = document.getElementById("games-empty");
    if (!list) return;
    const arr = Archive.load();
    if (empty) empty.hidden = arr.length > 0;
    list.innerHTML = "";
    const thumbs = new Map();   // 小棋盘:滚到眼前才画,五百局也不用先画五百块
    // v2.0:一局一行 —— 「胜 · 今天 12:31 · 普通 · 23 手」,点整行以复盘打开(没下完的接着下);删除收在行尾
    const now = new Date();
    const dayKey = (d) => d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
    const yest = new Date(now.getTime() - 86400000);
    for (const g of arr) {
      const row = document.createElement("div");
      row.className = "slot-row game-row";
      row.dataset.id = g.id;
      const d = new Date(g.endedAt || Date.now());
      const p = (n) => String(n).padStart(2, "0");
      const hm = p(d.getHours()) + ":" + p(d.getMinutes());
      const when = dayKey(d) === dayKey(now) ? t("games.today", { t: hm })
        : dayKey(d) === dayKey(yest) ? t("games.yesterday", { t: hm })
          : (now - d < 300 * 86400000 ? "" : d.getFullYear() + "-") + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + hm;
      const res = g.result === "play" ? t("games.res.playing") : g.mode === "ai"
        ? t(g.result === "draw" ? "games.res.draw" : g.result === g.humanColor ? "games.res.win" : "games.res.loss")
        : t(g.result === "b" ? "games.res.b" : g.result === "w" ? "games.res.w" : "games.res.draw");
      const open = document.createElement("button");
      open.type = "button";
      open.className = "game-open";
      open.dataset.id = g.id;
      const r = document.createElement("span");
      r.className = "game-res" + (g.mode === "ai" && g.result === g.humanColor ? " won" : "");
      r.textContent = res;
      const w = document.createElement("span");
      w.className = "game-when";
      w.textContent = when;
      const meta = document.createElement("span");
      meta.className = "game-meta muted";
      const opInfo = window.GobanAiUtil && window.GobanAiUtil.identifyOpening ? window.GobanAiUtil.identifyOpening(g.history) : null;
      const opText = opInfo ? " · " + t("opening." + opInfo.id) : "";
      meta.textContent = t("games.meta", {
        mode: g.mode === "ai" ? t("diff." + (g.difficulty || "normal") + ".full") : t("mode.pvp"),
        moves: g.history.length,
        opening: opText,
        rule: g.ruleSet === "renju" ? t("games.renjuTag") : "",
      });
      const thumb = document.createElement("canvas");
      thumb.className = "game-thumb"; thumb.setAttribute("aria-hidden", "true");
      thumbs.set(thumb, g);
      open.append(thumb, r, w, meta);
      const del = document.createElement("button");
      del.type = "button";
      del.className = "text-link danger game-del";
      del.dataset.id = g.id;
      del.textContent = t("slots.del");
      row.append(open, del);
      list.appendChild(row);
    }
    if (arr.length >= Archive.MAX) {
      const full = document.createElement("p");
      full.className = "games-full muted";
      full.textContent = t("games.full", { n: Archive.MAX });
      list.appendChild(full);
    }
    if (thumbSeen) thumbSeen.disconnect();
    thumbSeen = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting) { thumbSeen.unobserve(e.target); Draw.paintThumb(e.target, thumbs.get(e.target).history, themeId, winOf(thumbs.get(e.target))); }
    }), { root: list, rootMargin: "200px" });
    thumbs.forEach((_, cv) => thumbSeen.observe(cv));
    list.onscroll = () => list.classList.toggle("more", list.scrollHeight - list.scrollTop - list.clientHeight > 4);
    requestAnimationFrame(list.onscroll); // 面板显示之后才量得到高度
  }

  function syncDailyBadge() {
    const badge = document.getElementById("daily-badge");
    if (!badge) return;
    let n = 0;
    try { n = Practice.dueCount(); } catch (_) { n = 0; }
    badge.hidden = !n;
    badge.textContent = n ? String(n) : "";
    badge.setAttribute("aria-label", n ? t("foot.daily.due", { n: n }) : "");
    // v1.74:「练习」收进「⋯」,到期数同时挂在「⋯」上 —— 菜单关着也看得见
    const more = document.getElementById("more-badge");
    if (more) { more.hidden = !n; more.textContent = n ? String(n) : ""; }
  }

  // --- v1.63: 键盘落子 ---
  /** 键盘游标所在交叉点;canvas 有焦点时方向键移动、Enter 落子。 */
  let kbCell = null;
  function announce(text) {
    const el = document.getElementById("board-announce");
    if (el) el.textContent = text;
  }
  function cellLabel(r, c) { return String.fromCharCode(65 + c) + (SIZE - r); }
  function describeCell(r, c) {
    const s = board[r][c];
    let state;
    if (s) state = t(s === "b" ? "kb.black" : "kb.white");
    else {
      const why = forbiddenReason(board, r, c, turn);
      state = why ? t("renju.blocked." + why) : t("kb.empty");
    }
    return t("kb.at", { cell: cellLabel(r, c), state: state });
  }
  function handleBoardKey(ev) {
    const k = ev.key;
    if (k === "ArrowLeft" || k === "ArrowRight" || k === "ArrowUp" || k === "ArrowDown") {
      ev.preventDefault();
      if (!kbCell) kbCell = { r: 7, c: 7 };
      else {
        if (k === "ArrowLeft") kbCell.c = Math.max(0, kbCell.c - 1);
        if (k === "ArrowRight") kbCell.c = Math.min(SIZE - 1, kbCell.c + 1);
        if (k === "ArrowUp") kbCell.r = Math.max(0, kbCell.r - 1);
        if (k === "ArrowDown") kbCell.r = Math.min(SIZE - 1, kbCell.r + 1);
      }
      hoverCell = canHoverPlace() && !board[kbCell.r][kbCell.c]
        ? { r: kbCell.r, c: kbCell.c, color: nextPlaceColor() }
        : null;
      kbCursor = { r: kbCell.r, c: kbCell.c };
      announce(describeCell(kbCell.r, kbCell.c));
      draw();
      return true;
    }
    if ((k === "Enter" || k === " ") && kbCell) {
      ev.preventDefault();
      if (!canHoverPlace()) { announce(t("kb.cannot")); return true; }
      const r = kbCell.r, c = kbCell.c;
      place(r, c, false);
      if (history.length && history[history.length - 1].r === r && history[history.length - 1].c === c) {
        announce(t("kb.placed", { cell: cellLabel(r, c), who: t((history.length - 1) % 2 === 0 ? "side.black" : "side.white") }));
      }
      return true;
    }
    if (k === "Escape") { kbCell = null; kbCursor = null; hoverCell = null; draw(); canvas.blur(); return true; }
    return false;
  }
  let kbCursor = null;
  canvas.addEventListener("blur", () => { kbCursor = null; kbCell = null; if (hoverCell) { hoverCell = null; draw(); } });
  canvas.addEventListener("focus", () => { announce(t("kb.focus")); });


  Draw.attach(canvas, ctx, () => ({
    board: inSandbox()
      ? boardAfter(sandbox.fromPly)
      : (variationCells && variationBase !== null ? boardAfter(variationBase) : board),
    history: history,
    viewIndex: variationCells && variationBase !== null ? variationBase : viewIndex,
    themeId: themeId,
    placeAnim: inSandbox() ? null : placeAnim,
    takeAnim: inSandbox() ? null : takeAnim,
    winLine: inSandbox()
      ? sandbox.winLine
      : (variationCells && variationBase !== null ? null : winLine),
    winFlashUntil: inSandbox() ? 0 : winFlashUntil,
    hover: hoverCell,
    lifted: liftedCell,
    hoverForbid: hoverForbid,
    hint: hintCell,
    // v3.3:复盘面板开着、看的是一处失着时,把「更好的一手 / 对手的落点 / 威胁线」画在盘上
    reviewMarks: Review.isSideOpen() && !inSandbox() && !hintCell && !(variationCells && variationCells.length) ? Review.marks(viewIndex) : null,
    variation: variationCells,
    sandbox: inSandbox() ? sandbox : null,
    moveNums: showMoveNums && (Review.isSideOpen() || !isLive()),
    forbidden: forbiddenPoints(),
    cursor: kbCursor,
    coords: showCoords,
    clearPlaceAnim: () => { placeAnim = null; },
  }));

  function resizeCanvas() { Draw.resizeCanvas(); }

  /**
   * 桌上那块板多大、放哪,坞放在哪(v15.0:棋盘是放在桌上的一块薄板)。
   *
   *   col   宽窗口:板永远在正中、用满高度。双方在左边一栏,动作在右边一栏,都从第一路线的高度开始。
   *         结果、复盘、练习都直接写在右边那一栏的桌面上,板不动。
   *   head  其余:顶上一行。结果、练习写在这一行里,板不动;只有复盘在板下面占一条。
   *   slim  窄到一行写不下(< 760):结果、练习也收进下面那一条。
   *
   * 画布比板四面各多出 OVER:边上的子和影子才不会被裁掉。THICK 是板露出来的那一点厚度。
   */
  const FLANK = 104, LANE = 172, OVER = 8 / 836, THICK = 3;
  let dockAnimUntil = 0;
  let dockAnimActive = false;
  let lastLayout = "";
  const TUCK = 4, DOCK_KEEP = 62; // 后者:下面那一条最高大约这么高
  function layoutDock() {
    const dock = document.getElementById("dock"), root = document.documentElement;
    const css = getComputedStyle(appEl);
    const px = (name, dflt) => { const v = parseFloat(css.getPropertyValue(name)); return isNaN(v) ? dflt : v; };
    const set = (name, v) => root.style.setProperty(name, typeof v === "number" ? v + "px" : v);
    const W = window.innerWidth, H = window.innerHeight;
    const edge = px("--edge", 11), chrome = px("--chrome-h", 50), side = px("--side", 22), firstPaint = !lastLayout;
    const shown = (id) => { const c = document.getElementById(id); return !!c && !c.hidden && getComputedStyle(c).display !== "none"; };
    const gap = 10;                                             // 宽窗口里板离上下边:留够影子就行,其余都给棋盘
    let face = H - 2 * gap - THICK;                             // 板的边长
    // 复盘:窄窗口里写在两侧还是写在下面,看哪样棋盘更大(下面那一条约 62)
    const lanes = Math.min(face, W - 2 * (FLANK + 8)), beside = shown("review-side") && W >= 700 && lanes > H - chrome - edge - 62;
    if (beside && (W - face) / 2 < FLANK) face = lanes;
    const col = beside || (W >= H && (W - face) / 2 >= FLANK);
    appEl.classList.toggle("col", col);
    appEl.classList.toggle("head", !col && W >= 760);
    appEl.classList.toggle("slim", !col && W < 760);
    let x = W / 2, y, sb = edge, dockH = 0;
    if (col) {
      y = (H - THICK) / 2;
      const flank = Math.floor((W - face) / 2), lane = Math.min(flank, Math.max(LANE, Math.min(236, Math.round(flank * 0.7)))), right = Math.round(x + face / 2);
      const popW = Math.max(246, Math.min(316, flank - side));
      set("--lane", lane); appEl.classList.toggle("roomy", lane >= 190); // v17.4:窗口够大,两边的字也大一号
      set("--lane-l", flank - lane); set("--lane-r", right);
      set("--pop-y", Math.round(side + 34 + 12)); set("--pop-w", popW); set("--pop-x", W - side - popW);
    } else {
      dockH = Math.ceil(dock.getBoundingClientRect().height);
      sb = Math.max(6, edge - THICK) + dockH;
      face = Math.min(W - 2 * edge, H - (chrome - TUCK) - sb - THICK);
      set("--sheet-w", Math.max(face, Math.min(692, W - 24)));
      // v17.6:下面那一条(欢迎、结果、复盘)来了又走,棋盘不跟着上下跳:有富余时位置先留出来,棋盘大小不受影响
      const spare = Math.max(0, H - (chrome - TUCK) - sb - THICK - face);
      y = chrome - TUCK + (H - chrome + TUCK - sb - Math.min(spare, Math.max(0, DOCK_KEEP - dockH)) - THICK) / 2;
    }
    face = Math.max(150, Math.floor(face));
    // 画布两边各多出一样的整数,中心落在整像素上,格线才清楚
    const over = Math.min(edge, Math.round(face * OVER)), board = face + 2 * over, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const snap = (v) => Math.round((v - board / 2) * dpr) / dpr + board / 2;
    x = snap(x); y = snap(y);
    const g = Draw.pitchFor(Math.round(board * dpr)), pad = g.pad / dpr, pitch = g.step / dpr;
    set("--board-size", board); set("--board-x", x); set("--board-y", y);
    const inset = Math.max(0, Math.min(over, Math.floor(pad - pitch * 0.475)));     // 板的边线上放得下整颗子
    Draw.setRim(inset); set("--over", inset); set("--sf-b", Math.round(H - y - face / 2) + 2);
    if (col) {   // 两边的东西落在棋盘的横线上;Mac 的红绿灯压着时,左边从第二路开始
      const row = y - board / 2 + pad, over1 = px("--inset-top", 0);
      set("--seat", Math.max(20, Math.min(pitch * 0.64, Math.min(LANE, (W - face) / 2) - 88)));
      set("--lane-y", row); set("--lane-top", over1 > 0 && row - pitch / 2 < over1 ? row + pitch : row);
    }
    set("--pitch", pitch); set("--grid-w", pitch * 14);
    set("--grid-x", (pad - inset) % pitch); set("--grid-y", (pad - inset) % pitch);
    const rim = board - inset - pad - pitch * 14;   // 最下一路到板下沿
    set("--rim", Math.max(10, Math.min(24, Math.floor(rim) - (rim < 20 ? 3 : 5))));
    const sig = [board, x, y].join("/");
    // 棋盘的位置和大小带 .28s 过渡。过渡中不重画,画布由浏览器拉伸,停下来按最终尺寸画一次(B32)
    if (sig === lastLayout) return;
    lastLayout = sig;
    dockAnimUntil = performance.now() + 340;
    if (dockAnimActive) return;
    dockAnimActive = true;
    const settle = () => { resizeCanvas(); draw(); Practice.redraw(); };
    const tick = () => {
      if (performance.now() < dockAnimUntil) { requestAnimationFrame(tick); return; }
      dockAnimActive = false;
      Draw.hold(false);
      settle();
    };
    if (firstPaint) settle();
    Draw.hold(true);
    requestAnimationFrame(tick);
  }
  if (typeof ResizeObserver !== "undefined") {
    let lastDockH = "";
    const watch = new ResizeObserver(() => {
      const d = document.getElementById("dock");
      const h = d ? String(Math.ceil(d.getBoundingClientRect().height)) : "";
      if (h !== lastDockH) { lastDockH = h; layoutDock(); }
    });
    watch.observe(document.getElementById("dock"));
  }
  function cellAt(x, y) { return Draw.cellAt(x, y); }
  function draw() { Draw.draw(); }
  function ensureAnimLoop() { Draw.ensureAnimLoop(); }

  function isHumanTurn() {
    if (mode === "pvp") return true;
    return turn === humanColor;
  }

  /**
   * 电脑至少等多久才落子(v3.0 起一律 600ms;v7.0 随局面):该挡、该赢的一手不用想,快;
   * 有活三以上牵扯的局面像人一样多停一会儿;开局几手照旧。只是等,不多算,棋力不变。
   */
  function replyPause() {
    if (history.length < 6) return 600;
    const k = window.GobanAi3.tension(boardAfter(history.length), opp(humanColor), isRenju());
    return k === 0 ? 500 : k === 2 ? 900 + Math.random() * 400 : 650 + Math.random() * 150;
  }

  function maybeAiTurn() {
    if (!Session.policy(sessionState()).autoAi || Swap2.isActive()) return;
    if (mode !== "ai" || result !== "play" || isHumanTurn() || aiThinking) return;
    aiThinking = true;
    thinkStartedAt = performance.now();
    hoverCell = null;
    clearHint();
    const gen = gameGen;
    sync();
    // 节奏:见 replyPause。v3.0 以前入门 / 普通 200–440ms 就落下,你的手还没
    // 抬起它的子已经在了,像对面没有人。算法的时间预算不变,只是算完了等一等;困难 / 极限
    // 本来就常常超过这个时间。
    const delay = replyPause();
    const t0 = performance.now();
    aiMoveAsync({
      board: boardAfter(history.length),
      humanColor: humanColor,
      difficulty: difficulty,
      think: thinkLevel,
      timeMs: budgetForDiff(difficulty),
      avoid: avoidNow(),
      isStale: () => gen !== gameGen,
    }).then((m) => {
      if (gen !== gameGen) return;
      const spent = performance.now() - t0;
      const wait = Math.max(0, delay - spent);
      setTimeout(() => {
        if (gen !== gameGen) return;
        aiThinking = false;
        thinkStartedAt = 0;
        let move = m;
        // Worker cancel (analysis/hint restart) or a lost race can yield null
        // while it is still the computer's turn — never leave the side stranded.
        if (!move) {
          move = aiMoveSyncSafe({
            board: boardAfter(history.length),
            humanColor: humanColor,
            difficulty: difficulty,
            think: thinkLevel,
            timeMs: Math.min(600, budgetForDiff(difficulty)),
          });
        }
        if (move) place(move.r, move.c, true);
        else sync();
      }, wait);
    }).catch(() => {
      if (gen !== gameGen) return;
      aiThinking = false;
      thinkStartedAt = 0;
      const move = aiMoveSyncSafe({
        board: boardAfter(history.length),
        humanColor: humanColor,
        difficulty: difficulty,
        think: thinkLevel,
        timeMs: Math.min(600, budgetForDiff(difficulty)),
      });
      if (move) place(move.r, move.c, true);
      else sync();
    });
  }

  // --- swap2 balanced opening (state machine in js/swap2.js) ---
  Swap2.init({
    appEl: appEl,
    getMode: () => mode,
    getHumanColor: () => humanColor,
    getHistory: () => history,
    getGameGen: () => gameGen,
    isRenju: isRenju,
    placeOpeningStone: (r, c) => {
      board = boardAfter(history.length);
      if (board[r][c]) return false;
      const color = history.length % 2 === 0 ? "b" : "w";
      if (!history.length) startedAt = Date.now();
      board[r][c] = color;
      history.push({ r: r, c: c });
      viewIndex = history.length;
      hoverCell = null;
      clearAnalysis();
      clearVariation();
      placeAnim = { r: r, c: c, t0: performance.now() };
      ensureAnimLoop();
      playMoveSound(color, undefined, Draw.placeDur(placeAnim));
      return true;
    },
    onSettled: (humanColorAfter) => {
      if (mode === "ai") humanColor = humanColorAfter;
      matchGame = null; // 执子刚定下来,对手的级别按它取
      turn = history.length % 2 === 0 ? "b" : "w";
      result = "play";
      winLine = null;
      viewIndex = history.length;
      board = boardAfter(history.length);
      saveGame();
      sync();
      maybeAiTurn();
    },
    sync: sync,
    saveGame: saveGame,
  });

  // --- game statistics (store/aggregate/render in GobanStats) ---
  /** Guard: one stats entry per game — undo-after-win + re-win must not double-count. */
  let statsRecordedGen = -1;
  /** Matches Stats.record endedAt so undo / resume can unrecord precisely. */
  let lastStatsEndedAt = null;

  /** 对局库里本局的 id(终局时写入);重下模式下指向原局。 */
  let lastArchiveId = null;

  function recordGameEnd() {
    if (gameGen === statsRecordedGen) return;
    statsRecordedGen = gameGen;
    lastStatsEndedAt = Date.now();
    if (Session.policy(sessionState()).onFinish === "branch") {
      // 重下关键一手的结果不进统计、不进对局库;作为一条分支挂到原局上,
      // 导出带评注 SGF 时写成变着。
      if (retry.gameId) Archive.addLine(retry.gameId, retry.ply, history.slice(retry.ply - 1));
      retry.booked = result === humanColor && Practice.retryWon(retry.gameId, retry.ply);
      showEndCard(endBeatMs());
      return;
    }
    settleMatch();
    noteLost();
    // v1.73(B8):从库里打开的「进行中」一局接着下完,写回原来那一条
    const prev = lastArchiveId ? Archive.get(lastArchiveId) : null;
    // resumed:这一条是「接着下完」写回的,悔棋时退回进行中,而不是整条删掉(v3.2.1)
    const done = { history, result, endedAt: lastStatsEndedAt, durationMs: nowElapsed(), resumed: true };
    if (prev && prev.result === "play" && Archive.update(prev.id, done)) {
      // lastArchiveId 不变
    } else lastArchiveId = Archive.add({
      history, ruleSet, mode,
      difficulty: mode === "ai" ? difficulty : null,
      humanColor: mode === "ai" ? humanColor : null,
      result, startedAt: originalStartedAt, endedAt: lastStatsEndedAt,
      durationMs: nowElapsed(),
    });
    Stats.record({
      mode,
      difficulty: mode === "ai" ? difficulty : null,
      humanColor: mode === "ai" ? humanColor : null,
      result,
      moves: history.length,
      durationMs: nowElapsed(),
      endedAt: lastStatsEndedAt,
    });
    showEndCard(endBeatMs());
  }

  /** 连成五:等「赢的那一刻」演完(略早 100ms,卡片滑入与底色退去相接);和棋停半拍。 */
  function endBeatMs() {
    if (result === "draw") return 400;
    return Draw.placeDur(placeAnim) + Math.max(0, (Draw.WIN_MOMENT_MS || 1000) - 100);
  }

  /** v2.0:「对局」弹层头上一行汇总(按难度分行的战绩表退役) */
  function renderStatsIn() { Stats.render(); }

  function place(r, c, fromAi) {
    if (Swap2.isActive()) {
      if (Swap2.isPlacePhase()) Swap2.placeStone(r, c, fromAi);
      return; // choice phases: board clicks do nothing
    }
    // v4.0:复盘时点任意空交叉点直接在盘上试下变化(不改原谱)
    if (!fromAi && Review.isSideOpen()) {
      placeSandbox(r, c);
      return;
    }
    if (result !== "play") return;
    if (!isLive()) {
      if (!fromAi) {
        // v2.0(B24):翻看前面的手时点棋盘,意思就是「回到现在」—— 直接回去,不数落
        goLive();
        return;
      }
      // AI reply landed while the user browses the replay: snap to live and
      // apply it — dropping the move would deadlock the game (AI never re-fires).
      viewIndex = history.length;
    }
    // live board must match full history
    board = boardAfter(history.length);
    turn = history.length % 2 === 0 ? "b" : "w";
    if (board[r][c]) return;
    if (!fromAi && !isHumanTurn()) return;
    // 禁手:拦下不让走,而不是判负。判负要求对手看着你踩进去,一个人对着屏幕
    // 下棋时那只是把棋局作废;拦下来还能顺带把原因说出来,规则才学得会。
    // 对 fromAi 一并生效:禁手档下按构造没有电脑(规则一选中就切双人,读设置时也
    // 收口),真走到这里说明那条约束破了 —— 那时宁可拦住,也不让引擎破规则。
    const why = forbiddenReason(board, r, c, turn);
    if (why) {
      // v3.2.1:引擎的出口兜底只在**黑已无任何合法点**时才交回禁手点(legalizeRenju)。
      // 此前这里拦下后没人再问引擎,电脑就不走了。黑无处可下,这局只能是和棋。
      if (fromAi) { endAsDraw(); return; }
      toast(t("renju.blocked." + why));
      return;
    }
    // Human/AI place ends import pause
    if (importPaused) importPaused = false;

    if (!history.length) startedAt = Date.now(); // 时钟从第一颗子起走
    board[r][c] = turn;
    history.push({ r, c });
    viewIndex = history.length;
    hoverCell = null;
    clearHint();
    clearAnalysis();
    clearVariation();
    if (!fromAi) dropBack();
    placeAnim = { r, c, t0: performance.now(), ai: !!fromAi };
    ensureAnimLoop();
    const line = findWin(r, c, turn);
    playMoveSound(turn, line ? "win" : winCellsRule(board, turn).length ? "threat" : undefined, Draw.placeDur(placeAnim));
    if (line) {
      // 顺序要紧:nowElapsed() 在 result !== "play" 时直接返回 elapsedBaseMs,
      // 所以必须**先**把这一段走过的时间累进去,再把 result 设成终局。
      // 反过来写(v1.9 起就是反的)等于把本局用时整个丢掉:实测一盘走了 00:09 的棋,
      // 终局时钟跳回 00:00、统计记 durationMs = 0,于是「总时长」这一项从来都是 0。
      elapsedBaseMs = nowElapsed();
      startedAt = Date.now();
      result = turn;
      winLine = line;
      recordGameEnd();
      playEndSound(turn);
      triggerWinFlash();
      ensureAnimLoop();
      sync();
      saveGame();
      return;
    }
    if (boardFull()) {
      endAsDraw();
      return;
    }
    turn = opp(turn);
    winLine = null;
    sync();
    saveGame();
    maybeAiTurn();
  }

  /**
   * Cancel the computer's pending move. 极限 budgets are 5s (深 8s) per move,
   * during which the only status was a static "电脑思考中…" and 悔棋 was
   * disabled — a misclick meant sitting through the whole budget. Bumping
   * gameGen makes every pending continuation drop its result (the same guard
   * reset/load already rely on), and the worker is restarted so it stops
   * burning CPU on a move nobody will use. Safe for stats: the computer only
   * thinks while result === "play", so nothing has been recorded yet.
   */
  function abortThinking() {
    if (!aiThinking) return false;
    gameGen += 1;
    aiThinking = false;
    thinkStartedAt = 0;
    restartWorker();
    return true;
  }

  /** 和棋:棋盘填满,或(v3.2.1)禁手规则下黑已无合法点。 */
  function endAsDraw() {
    elapsedBaseMs = nowElapsed();   // 先累加,再置终局(v1.45)
    startedAt = Date.now();
    result = "draw";
    winLine = null;
    recordGameEnd();
    // 和局此前是三种结局里唯一无声的一种:棋盘填满,最后一颗子的落子声之后
    // 什么都没有,你得看状态栏才知道这局已经完了。
    playEndSound(null);
    sync();
    saveGame();
  }

  function undo() {
    if (Swap2.isActive()) return; // no undo mid-opening
    if (appEl.classList.contains("reviewing")) return; // v1.76:复盘时没有「悔棋」,Z 也不悔

    // The guards come FIRST, and that ordering is the whole point. v1.33.0
    // aborted before them, so pressing z while the computer thought its
    // opening move (human plays white ⇒ thinking with an empty history) killed
    // the think and then returned early: nothing called maybeAiTurn(), so the
    // computer never moved again, and nothing called sync(), so the pill stayed
    // frozen on "电脑思考中…" forever. The button is disabled in that state,
    // but z / Cmd-Z / the native menu item all reach undo() directly.
    if (history.length <= undoFloor() || hintBusy) return;
    // Undo doubles as the way out of a long think: cancel first, then retract
    // the move that triggered it. Every path below ends in sync() + maybeAiTurn().
    // v10.0:电脑还没应手就收回,是点错了,不算悔棋 —— 你什么也没多看到
    const slip = aiThinking;
    abortThinking();
    // Always return to the live tip before undoing moves.
    if (!isLive()) {
      goLive();
    }
    if (!slip) assisted = true;
    const before = history.slice();
    const wasOver = result !== "play";
    const wasRecorded = wasOver && statsRecordedGen === gameGen;
    const endedAt = lastStatsEndedAt;
    if (mode === "ai") {
      // Pop until it is the human's turn again (undo AI reply + human move).
      do {
        history.pop();
      } while (history.length && (history.length % 2 === 0 ? "b" : "w") !== humanColor);
    } else {
      history.pop();
    }
    turn = history.length % 2 === 0 ? "b" : "w";
    result = "play";
    winLine = null;
    placeAnim = null;
    clearHint();
    clearAnalysis();
    clearVariation();
    hoverCell = null;
    importPaused = false;
    viewIndex = history.length;
    board = boardAfter(history.length);
    takeAnim = { t0: performance.now(), last: 0, stones: before.slice(history.length).map((m, i) => ({ r: m.r, c: m.c, s: (history.length + i) % 2 ? "w" : "b" })) };
    ensureAnimLoop();
    if (wasRecorded) {
      // v3.2.1:从库里打开、接着下完的那一局,终局是写回原条目的。悔棋要把它退回「进行中」
      // —— 原来的 id、重下分支都留着;v3.2.0 按 endedAt 整条删掉,连分支一起没了。
      const g = lastArchiveId ? Archive.get(lastArchiveId) : null;
      const reopen = !!(g && g.resumed && endedAt && g.endedAt === endedAt);
      if (endedAt) {
        Stats.unrecordByEndedAt(endedAt);
        if (reopen) Archive.update(g.id, { history, result: "play", durationMs: elapsedBaseMs });
        else Archive.removeByEndedAt(endedAt);
      }
      unsettleMatch();
      if (!reopen) lastArchiveId = null;
      statsRecordedGen = -1;
      lastStatsEndedAt = null;
    }
    hideEndCard();
    // End-game froze elapsedBaseMs and reset startedAt; returning to play
    // without refreshing startedAt would add post-game idle into the clock.
    if (wasOver) startedAt = Date.now();
    sync();
    saveGame();
    // e.g. human plays white: undo to empty → black (AI) must move
    maybeAiTurn();
  }

  /**
   * 悔棋最多退到哪一手。重下关键一手时,失着之前的那段是原局,不属于这盘练习 ——
   * 退过去,结束时存下的分支就会从错的局面长出来(v1.63.1)。
   */
  function undoFloor() { return Session.undoFloor(sessionState()); }

  /** kind 不存,每次从这两个字段推出来(见 session.js)。 */
  function sessionState() { return { retry: retry, importPaused: importPaused }; }

  function reset(opts) {
    settleQuit(); // 要在这一局的任何状态被换掉之前
    gameGen += 1;
    // 新局从偏好开;上一局是导入的、旧局、重下还是 swap2 定的执子,都只属于上一局。
    // 轮流执子:上一局玩家下过子才换色(见 gameFromPrefs)。数的是人的子 ——
    // 执白时电脑先手,盘上已有一子,人一手没下就点新局不算下过
    // 「上一局」就是被替换的这一局:它是人机局时用它实际执的颜色(第一次启动时存储里还没有记录)
    // swap2 局:选完边后的执色是挑出来的,轮流看的是「这局谁先手(谁布子)」
    const prevColor = Swap2.leadOf() ? (Swap2.leadOf() === "ai" ? "w" : "b") : humanColor;
    // 电脑还在布那 3 子时点新局:玩家一手没下
    const played = humanStones() > 0 && !Swap2.isAiPlacing();
    if (gameFromPrefs(mode === "ai" && played, mode === "ai" ? prevColor : null)) saveSettings();
    liftStones(emptyBoard());
    board = emptyBoard();
    turn = "b";
    result = "play";
    history = [];
    winLine = null;
    viewIndex = 0;
    elapsedBaseMs = 0;
    startedAt = Date.now();
    originalStartedAt = startedAt;
    placeAnim = null;
    importPaused = false;
    statsRecordedGen = -1;
    lastStatsEndedAt = null;
    lastArchiveId = null;
    matchGame = null; matchPrev = null; assisted = false; matchDone = false;
    retry = aside = null;
    resetSessionContext();
    Review.setSideOpen(false);
    Swap2.renderBar(); // v1.71:离开 swap2 时收起提示条(此前换规则后它会一直挂在棋盘上)
    if (openingRule === "swap2") Swap2.start();
    saveSettings();
    sync();
    saveGame();
    maybeAiTurn();
  }


  /** Static text for the first second, then a live count so a long 极限 think
   *  reads as progress rather than a hang. 实测极档中位每手只有 10ms，但预算内
   *  确实有一成多的手会跑满（39 手里 12 手），所以这条计时不是摆设。 */
  function thinkingText() {
    const ms = thinkStartedAt ? performance.now() - thinkStartedAt : 0;
    if (ms < 1000) return t("status.thinking");
    return t("status.thinkingElapsed", { s: Math.floor(ms / 1000) });
  }

  function updateClock() {
    const el = formatDuration(nowElapsed());
    const c1 = document.getElementById("clock");
    if (c1) c1.textContent = el;
    // The same 500ms tick advances the think counter; sync() only runs at the
    // start and end of a think, so without this the seconds would never move.
    // 练习时顶栏写的是题目进度,不让思考计时把它盖掉
    if (aiThinking) syncSeats(); // 想过 3 秒,座位里写秒数
    if (aiThinking && !practiceStatus) {
      const st = document.getElementById("status");
      if (st) st.textContent = thinkingText();
    }
  }

  /** 人落过几子:人机模式下数人那一色,双人模式下两边都是人。 */
  function humanStones() {
    return mode === "ai"
      ? history.filter((_, i) => (i % 2 === 0 ? "b" : "w") === humanColor).length
      : history.length;
  }


  function syncSettingsUI() {
    // v1.74:这四格住在「新局」卡片里,亮的是卡片里还没生效的选择;卡片关着时就是偏好
    const S = sheetChoice();
    document.querySelectorAll("#mode-seg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === S.mode);
    });
    document.querySelectorAll("#diff-seg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.diff === S.difficulty);
    });
    document.querySelectorAll("#color-seg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.human === S.color);
    });
    document.querySelectorAll("#lang-seg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.lang === I18n.lang());
    });
    document.querySelectorAll("#theme-seg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.theme === themeId);
    });
    document.querySelectorAll("#rule-seg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.rule === S.rule);
    });
    const aiOnly = S.mode === "ai";
    const diffField = document.getElementById("diff-field");
    const colorField = document.getElementById("color-field");
    if (diffField) diffField.hidden = !aiOnly;
    // swap2 decides the human's color via the opening protocol, so hide 执子 then
    // swap2 由开局协议定执子 —— 看的是卡片里选的规则
    if (colorField) colorField.hidden = !aiOnly || S.rule === "swap2";
    const sbOn = document.getElementById("opt-sound");
    if (sbOn) {
      sbOn.classList.toggle("active", soundOn);
      sbOn.setAttribute("aria-pressed", soundOn ? "true" : "false");
    }
    const cdOn = document.getElementById("opt-coords");
    if (cdOn) {
      cdOn.classList.toggle("active", showCoords);
      cdOn.setAttribute("aria-pressed", showCoords ? "true" : "false");
    }
  }


  /**
   * v1.74:侧栏顶上的对阵行并进顶栏 —— 「你执黑 · 普通」/「双人」,非自由规则时后缀规则名。
   * 轮到谁由状态胶囊说,这里只说「这一局是什么」。
   */
  function syncMatch() {
    const el = document.getElementById("match");
    if (!el) return;
    const parts = [];
    if (Swap2.isActive() && mode === "ai") parts.push(t("match.swap2"));
    else if (mode === "ai") parts.push(t("match.ai", {
      side: t(humanColor === "b" ? "side.black" : "side.white"),
      level: t("diff." + difficulty + ".full"),
    }));
    else parts.push(t("mode.pvp"));
    const rc = ruleChoice();
    if (rc !== "free") parts.push(t("rule." + rc));
    el.textContent = parts.join(" · ");
  }

  /**
   * v2.0 对阵条:两个座位代替「黑棋落子 · 你执黑 · 普通」。轮到谁,谁的座位亮;电脑想的时候它的座位里
   * 三个点在动(想过 3 秒再写秒数);下完了赢的一方写「胜」、输的一方变淡,和棋两边都写「和」。
   * 还没开局两边都不亮;swap2 开局里执子还没定,座位只写黑 / 白、不亮(说明只在棋盘上的提示条里)。
   * 状态那句话仍写在 #status 里,只给读屏。
   */
  function syncSeats() {
    const practicing = appEl.classList.contains("practicing");
    const label = document.getElementById("chrome-label");
    if (label) { label.hidden = !practicing; label.textContent = practicing ? t("foot.practice") : ""; }
    const ruleTag = document.getElementById("rule-tag");
    const rc = ruleChoice();
    if (ruleTag) { ruleTag.hidden = rc === "free"; ruleTag.textContent = rc === "free" ? "" : t("rule." + rc); }
    const opening = Swap2.isActive();
    const started = history.length > 0 || aiThinking;
    for (const c of ["b", "w"]) {
      const seat = document.getElementById("seat-" + c);
      if (!seat) continue;
      const ai = mode === "ai" && !opening;
      const isAi = ai && c !== humanColor;
      const name = ai ? t(isAi ? "seat.ai" : "seat.you") : t(c === "b" ? "side.black" : "side.white");
      document.getElementById("seat-" + c + "-name").textContent = name;
      const sub = document.getElementById("seat-" + c + "-sub");
      const thinking = isAi && aiThinking && result === "play";
      const level = isAi ? t("diff." + difficulty + ".full") : "";
      const secs = thinking && thinkStartedAt ? Math.floor((performance.now() - thinkStartedAt) / 1000) : 0;
      const after = thinking && secs >= 3 ? t("seat.secs", { s: secs }) : "";
      const sig = level + "|" + thinking + "|" + after;
      if (sub.dataset.sig !== sig) {
        sub.dataset.sig = sig;
        sub.textContent = "";
        const lv = document.createElement("span");
        lv.className = "seat-level sr-only"; lv.textContent = level;
        sub.append(lv);
        if (thinking) {
          const dots = document.createElement("span");
          dots.className = "seat-dots";
          dots.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
          sub.append(" ", dots);
          if (after) lv.append(" " + after);
        }
      }
      const over = result === "b" || result === "w" || result === "draw";
      const won = result === c, drew = result === "draw";
      // 下完了,亮的是赢的一方
      seat.classList.toggle("on", over ? won : !opening && started && turn === c);
      seat.classList.toggle("lose", over && !won && !drew);
      const tag = document.getElementById("seat-" + c + "-tag");
      tag.hidden = !(won || drew) || endCardOn;   // v15.1:胜负在右边写着,这里不再写一遍
      tag.textContent = won ? t("seat.win") : drew ? t("seat.draw") : "";
    }
  }

  /** v1.74:一条时间线代替手数列表与三个翻页按钮。悬停 / 读屏报「第 N 手 · H8」。 */
  function syncTimeline() {
    const tl = document.getElementById("timeline");
    const pos = document.getElementById("replay-pos");
    if (pos) pos.textContent = viewIndex + " / " + history.length;
    if (!tl) return;
    tl.max = String(history.length);
    tl.value = String(viewIndex);
    const p = viewIndex > 0 ? history[viewIndex - 1] : null;
    const label = p ? t("timeline.at", { n: viewIndex, coord: cellLabel(p.r, p.c) }) : t("timeline.start");
    tl.setAttribute("aria-valuetext", label);
    tl.title = label;
    // 走过的那一段填色(range 的轨道本身不分前后)
    tl.style.setProperty("--fill", (history.length ? (viewIndex / history.length) * 100 : 0) + "%");
  }

  function sync() {
    draw();
    const status = document.getElementById("status");
    const undoBtns = [document.getElementById("undo"), document.getElementById("undo2")].filter(Boolean);
    const live = isLive();

    // v1.68:空棋盘时,翻页、用时都没有意义 —— 不显示(见 styles.css)
    const appEl0 = document.getElementById("app");
    appEl0.classList.toggle("is-empty", history.length === 0);
    // v3.0:正在下(停在最新一手、还没分出胜负)时,时间线收起(见 styles.css)
    appEl0.classList.toggle("playing", result === "play" && live && history.length > 0);
    // 这一局的规则(设置里亮的是偏好,可能是「下一局起」):给读屏之外的东西(测试、样式)一个稳定的钩子
    appEl0.dataset.rule = ruleChoice();
    syncMatch();
    syncSeats();
    syncTimeline();
    updateClock();

    undoBtns.forEach((b) => {
      // NOT disabled while aiThinking — 悔棋 is the cancel affordance (see abortThinking).
      if (b) b.disabled = history.length <= undoFloor() || hintBusy || !live || Swap2.isActive();
    });
    const contBtn = document.getElementById("sgf-continue");
    if (contBtn) {
      const showCont = importPaused && result === "play" && history.length > 0;
      contBtn.hidden = !showCont;
      contBtn.disabled = !showCont || aiThinking;
    }
    const hintBtn = document.getElementById("btn-hint");
    if (hintBtn) {
      const canHint =
        !aiThinking &&
        !hintBusy &&
        !Swap2.isActive() &&
        (isLive()
          ? result === "play" && !(mode === "ai" && !isHumanTurn())
          : true);
      hintBtn.disabled = !canHint;
      hintBtn.hidden = result !== "play"; // v1.73:终局后不显示(复盘面板接手)
      hintBtn.classList.toggle("busy", hintBusy);
    }

    // Crosshair only when the human can place right now; otherwise default (AI/replay/end)
    syncBoardCursor();

    status.classList.toggle("win", live && (result === "b" || result === "w"));
    status.classList.toggle("thinking", live && result === "play" && aiThinking);
    status.classList.toggle("replay", !live);
    if (Swap2.isActive()) {
      status.textContent = Swap2.isPlacePhase() ? t("swap2.placing") : t("swap2.choosing");
    // v1.76:翻看前面的手时顶栏仍说这一局的状态 —— 「复盘」是另一个状态,位置在时间线右端
    } else if (result === "b") status.textContent = t("status.blackWin");
    else if (result === "w") status.textContent = t("status.whiteWin");
    else if (result === "draw") status.textContent = t("result.draw");
    else if (importPaused) {
      status.textContent =
        mode === "ai" && !isHumanTurn()
          ? t("status.importAi")
          : t("status.importYou");
    }
    else if (aiThinking) status.textContent = thinkingText();
    else if (hintBusy) status.textContent = t("status.hintCalc");
    else if (hintCell) status.textContent = t("status.withHint", { turn: t(turn === "b" ? "status.blackTurn" : "status.whiteTurn") });
    else status.textContent = t(turn === "b" ? "status.blackTurn" : "status.whiteTurn");
    if (practiceStatus) {
      status.textContent = practiceStatus;
      status.classList.remove("win", "thinking", "replay");
    }

    syncSettingsUI();
    // v1.74:复盘开着时,时间线那一行换成局势曲线(见 styles.css #app.reviewing)
    const reviewing = Review.isSideOpen() && !!Review.getData() && history.length >= 2;
    const wasReviewing = appEl.classList.contains("reviewing");
    if (reviewing !== wasReviewing) {
      appEl.classList.toggle("reviewing", reviewing);
      layoutDock();
    }
    // v1.76:复盘是看,不是下 —— 顶栏不留一个灰掉的「悔棋」
    const undoTop = document.getElementById("undo");
    if (undoTop) undoTop.hidden = reviewing;
    Review.renderSide();
    // 重下线上第 ply 手之后的着法不在原局里:从那里「重下」会落到原局同号的另一手上(v1.63.1)。只留推演。
    const offOriginal = !!retry && viewIndex > retry.ply;
    const sideRetry = document.getElementById("review-side-retry");
    if (sideRetry) {
      sideRetry.hidden = inSandbox() || offOriginal || !retryPly();
      if (retryPly()) Ui.retryLabel(sideRetry, t("endcard.retry", { n: retryPly() }));
    }
    // v1.71:没有可复盘的(不足两手)就不显示「复盘」,不再是一个只会说「先下几手」的按钮
    const reviewBtn = document.getElementById("sgf-review");
    // v1.72:复盘面板开着时也不显示 —— 再点它什么也不做
    if (reviewBtn) reviewBtn.hidden = history.length < 2 || !document.getElementById("review-side").hidden;
    syncRetryBar();
    syncEndCard();
    syncWelcome();
    syncDailyBadge();
    // v10.0:轮到你时,鼠标停着不动也看得见手里那一颗(此前要晃一下才出来)
    if (lastHoverEvt && !hoverCell && !kbCell) setHoverFromEvent(lastHoverEvt);
  }

  function canvasPoint(ev) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left) * (canvas.width / rect.width),
      y: (ev.clientY - rect.top) * (canvas.height / rect.height),
    };
  }

  const cellOf = (ev) => { const { x, y } = canvasPoint(ev); return cellAt(x, y); };
  /** 拿在手里、还没放下的那一颗(v8.0) */
  let liftedCell = null;
  const press = Draw.pressable(canvas, {
    cell: cellOf,
    can: (p) => canHoverPlace() && !(inSandbox() ? sandboxBoard() : board)[p.r][p.c] &&
      !forbiddenReason(inSandbox() ? sandboxBoard() : board, p.r, p.c, nextPlaceColor(p)),
    show: (p) => { liftedCell = p ? { r: p.r, c: p.c, color: nextPlaceColor(p) } : null; draw(); },
  });
  canvas.addEventListener("click", (ev) => {
    if (!press.take()) return;          // 拖开了或按过 Esc:收回,不落子
    const cell = cellOf(ev);
    if (!cell) return;
    place(cell.r, cell.c, false);
  });
  let hoverRafId = 0;
  canvas.addEventListener("mousemove", (ev) => {
    // coalesce high-frequency mousemove into one repaint per frame
    lastHoverEvt = { clientX: ev.clientX, clientY: ev.clientY };
    if (hoverRafId) return;
    hoverRafId = requestAnimationFrame(() => {
      hoverRafId = 0;
      if (lastHoverEvt) setHoverFromEvent(lastHoverEvt);
    });
  });
  canvas.addEventListener("mouseleave", () => { lastHoverEvt = null; clearHover(); });

  document.getElementById("undo").onclick = undo;
  const undo2 = document.getElementById("undo2");
  if (undo2) undo2.onclick = undo;
  document.getElementById("btn-new").onclick = () => { toggleSheet(); };
  const hintBtnEl = document.getElementById("btn-hint");
  if (hintBtnEl) hintBtnEl.onclick = () => { requestHint(); };
  const reset2 = document.getElementById("reset2");
  if (reset2) reset2.onclick = () => { requestNewGame(); };
  const timelineEl = document.getElementById("timeline");
  if (timelineEl) {
    timelineEl.addEventListener("input", () => {
      const n = Number(timelineEl.value);
      if (n === history.length) goLive(); else setViewIndex(n);
    });
  }
  wireMenus();
  const contEl = document.getElementById("sgf-continue");
  if (contEl) contEl.onclick = () => { continueFromImport(); };
  // v1.70:这四个住在存档弹层里。导入 / 粘贴会换掉当前对局,先关弹层,让人看见换上来的棋
  const pasteEl = document.getElementById("sgf-paste");
  if (pasteEl) pasteEl.onclick = () => { closeSlots(); pasteSgfFromClipboard(); };

  const slotsEl = document.getElementById("sgf-slots");
  if (slotsEl) slotsEl.onclick = () => { openSlots(); };


  Engine.init({
    defaults: () => ({
      board: board, humanColor: humanColor, difficulty: difficulty, think: thinkLevel, level: matchLevel(),
      renju: isRenju(),
    }),
    budgetFor: budgetForDiff,
    engineFor: engineFor,
    toast: toast,
  });

  SgfIo.init({
    getGame: () => ({
      history: history, result: result, mode: mode,
      humanColor: humanColor, originalStartedAt: originalStartedAt,
      ruleSet: ruleSet,
    }),
    toast: toast,
  });

  // Practice pulls puzzle material from the live game + saved slots; it plays
  // entirely inside its own modal/board and never touches game state.
  // 题材来源(v1.63):当前对局 + 对局库(自动留存)+ 命名存档。每一条都带规则,
  // 连珠局派生的题按连珠判。
  Practice.init({
    getGames: () => {
      const seen = new Set();
      const out = [];
      const push = (g) => {
        if (!g || !g.history || !g.history.length) return;
        // 整条手顺做键:几乎每局都从天元开局,「手数 + 首末手」会把不同的两局当成一局
        const sig = g.history.map((m) => m.r * 15 + m.c).join(",");
        if (seen.has(sig)) return;
        seen.add(sig);
        out.push(g);
      };
      if (!retry) push({ id: lastArchiveId, history: history, renju: isRenju(), human: mode === "ai" ? humanColor : null, over: result !== "play" });
      for (const g of Archive.load()) push({ id: g.id, history: g.history, renju: g.ruleSet === "renju", human: g.mode === "ai" ? g.humanColor : null, over: g.result !== "play" });
      return out;
    },
    openSource: (id, ply) => { openArchivedGame(id, ply); },
    onReady: syncDailyBadge,
    getShowCoords: () => !!showCoords,
    announce: announce,
    // v1.75:练习在主棋盘上。开着时把对局那一套让出来,顶栏写「每日挑战 · 第 1 / 5 题」
    onState: (st) => {
      if (st.open) dropBack();
      const was = appEl.classList.contains("practicing");
      appEl.classList.toggle("practicing", !!st.open);
      practiceStatus = st.open ? [st.title, st.progress].filter(Boolean).join(" · ") : "";
      if (st.open !== was) { closePopovers(); layoutDock(); pauseClock(!!st.open); }
      sync();
    },
  });
  Practice.wire();
  const practiceEl = document.getElementById("open-practice");
  if (practiceEl) practiceEl.onclick = () => { Practice.open(); };
  const reviewEl = document.getElementById("sgf-review");
  if (reviewEl) reviewEl.onclick = () => { openReview(); };
  wireReviewSide();
  wireEndCard();
  wireWelcome();
  const reviewExportEl = document.getElementById("review-export");
  if (reviewExportEl) reviewExportEl.onclick = () => { exportReviewSgf(); };
  const reviewCurveEl = document.getElementById("review-curve");
  if (reviewCurveEl) {
    let scrubbing = false;
    const jumpCurve = (ev) => {
      const rd = Review.getData();
      if (!rd || rd.adv.length < 2) return;
      const rect = reviewCurveEl.getBoundingClientRect();
      const i = Review.curveIndexAt(ev.clientX - rect.left, rect.width);
      if (i >= 0 && i !== viewIndex) setViewIndex(i);
    };
    reviewCurveEl.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      scrubbing = true;
      if (reviewCurveEl.setPointerCapture) {
        try { reviewCurveEl.setPointerCapture(ev.pointerId); } catch (_) {}
      }
      jumpCurve(ev);
    });
    reviewCurveEl.addEventListener("pointermove", (ev) => {
      if (scrubbing) jumpCurve(ev);
    });
    const endScrub = () => { scrubbing = false; };
    reviewCurveEl.addEventListener("pointerup", endScrub);
    reviewCurveEl.addEventListener("pointercancel", endScrub);
    reviewCurveEl.addEventListener("click", jumpCurve);
  }
  const slotsCloseEl = document.getElementById("slots-close");
  if (slotsCloseEl) slotsCloseEl.onclick = () => { closeSlots(); };
  const slotsModalEl = document.getElementById("slots-modal");
  if (slotsModalEl) slotsModalEl.onclick = (ev) => { if (ev.target === slotsModalEl) closeSlots(); };
  const gamesListEl = document.getElementById("games-list");
  if (gamesListEl) {
    gamesListEl.addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-id]");
      if (!b) return;
      if (b.classList.contains("game-open")) openArchivedGame(b.dataset.id, null);
      else if (b.classList.contains("game-del")) {
        const gone = Archive.take(b.dataset.id);
        renderGamesList();
        if (gone) offerUndo(t("back.deleted"), () => { Archive.putBack(gone); renderGamesList(); });
      }
    });
  }

  const langSeg = document.getElementById("lang-seg");
  if (langSeg) langSeg.onclick = (ev) => {
    const b = ev.target.closest("button[data-lang]");
    if (!b || b.dataset.lang === I18n.lang()) return;
    I18n.setLang(b.dataset.lang); // rewrites the static markup
    // …and everything drawn from state has to be rebuilt in the new language
    syncSettingsUI();
    Swap2.renderBar();
    Practice.relabel(); // v1.76(B17):练习卡片上从状态拼出来的文字、顶栏那一句也换
    sync();
  };
  document.getElementById("theme-seg").onclick = (ev) => {
    const b = ev.target.closest("button[data-theme]");
    if (!b) return;
    if (b.dataset.theme !== themeId) soft(() => applyTheme(b.dataset.theme)); // 棋盘当场换色,不再复述
  };
  document.getElementById("opt-sound").onclick = () => {
    soundOn = !soundOn;
    saveSettings();
    syncSettingsUI();
    if (soundOn) playMoveSound("b");
  };
  const coordsBtn = document.getElementById("opt-coords");
  if (coordsBtn) {
    coordsBtn.onclick = () => {
      showCoords = !showCoords;
      saveSettings();
      syncSettingsUI();
      sync();
      Practice.redraw();
    };
  }
  const swap2Btns = document.getElementById("swap2-btns");
  if (swap2Btns) {
    swap2Btns.addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-kind]");
      if (b) Swap2.choose(b.dataset.kind);
    });
  }

  const helpModal = document.getElementById("help-modal");
  const confirmModal = document.getElementById("confirm-modal");
  // --- v1.74: 「新局」卡片与「⋯」菜单 ---
  function sheetChoice() {
    return sheet || { mode: mode, difficulty: difficulty, color: Session.colorChoice(prefs), rule: prefs.rule };
  }
  function placePopover(el, anchor) {
    const r = anchor.getBoundingClientRect();
    el.style.top = Math.round(r.bottom + 8) + "px";
    el.style.right = Math.max(8, Math.round(window.innerWidth - r.right)) + "px";
  }
  function openSheet() {
    closeMenu();
    // 执子偏好里有「auto」(低档执黑、高档轮流),三格里没有它 —— 没点过执子就不改偏好
    sheet = { mode: mode, difficulty: prefs.difficulty || difficulty, color: Session.colorChoice(prefs), colorTouched: false, rule: prefs.rule };
    // 上一局是库里的旧局 / 重下时,这一局的模式可能不是偏好;新局从偏好开
    sheet.mode = prefs.mode || mode;
    const anchor = document.getElementById("btn-new");
    sheetEl.hidden = false;
    appEl.classList.add("sheet-open");
    placePopover(sheetEl, anchor);
    anchor.setAttribute("aria-expanded", "true");
    syncSettingsUI();
    const start = document.getElementById("new-start");
    if (start) start.focus();
  }
  function closeSheet() {
    if (sheetEl.hidden) return;
    sheetEl.hidden = true;
    appEl.classList.remove("sheet-open");
    sheet = null;
    document.getElementById("btn-new").setAttribute("aria-expanded", "false");
    syncSettingsUI();
  }
  function toggleSheet() { if (sheetEl.hidden) openSheet(); else closeSheet(); }
  function startFromSheet() {
    const S = sheet || sheetChoice();
    closeSheet();
    const held = leaving(); // 与 N 同一条
    applyMode(S.mode);
    difficulty = prefs.difficulty = S.difficulty;
    if (S.colorTouched) prefs.humanColor = S.color;
    prefs.rule = S.rule;
    saveSettings();
    reset({ keepSettings: true });
    offerBack(held);
    // v2.0:换了规则不再弹一句;座位后面挂着规则标签,swap2 的说明在棋盘上的提示条里
  }
  function openMenu() {
    closeSheet();
    const anchor = document.getElementById("more-btn");
    menuEl.hidden = false;
    placePopover(menuEl, anchor);
    anchor.setAttribute("aria-expanded", "true");
    const first = menuEl.querySelector(".menu-item:not([hidden])");
    if (first) first.focus();
  }
  function closeMenu() {
    if (menuEl.hidden) return;
    menuEl.hidden = true;
    document.getElementById("more-btn").setAttribute("aria-expanded", "false");
  }
  function closePopovers() {
    const open = !sheetEl.hidden || !menuEl.hidden;
    closeSheet(); closeMenu();
    return open;
  }
  function wireMenus() {
    document.getElementById("more-btn").onclick = () => { if (menuEl.hidden) openMenu(); else closeMenu(); };
    // 菜单项各有自己的 onclick;这里只负责点完收起菜单
    menuEl.addEventListener("click", (ev) => { if (ev.target.closest(".menu-item")) closeMenu(); });
    menuEl.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
      ev.preventDefault();
      const items = [...menuEl.querySelectorAll(".menu-item:not([hidden])")];
      const i = items.indexOf(document.activeElement);
      const next = items[(i + (ev.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
      if (next) next.focus();
    });
    const pick = (segId, attr, apply) => {
      const seg = document.getElementById(segId);
      if (!seg) return;
      seg.onclick = (ev) => {
        const b = ev.target.closest("button[" + attr + "]");
        if (!b) return;
        if (!sheet) sheet = sheetChoice();
        apply(b.getAttribute(attr));
        syncSettingsUI();
      };
    };
    pick("mode-seg", "data-mode", (v) => { sheet.mode = v; });
    pick("diff-seg", "data-diff", (v) => { sheet.difficulty = v; });
    pick("color-seg", "data-human", (v) => { sheet.color = v; sheet.colorTouched = true; });
    pick("rule-seg", "data-rule", (v) => { if (v === "free" || v === "swap2" || v === "renju") sheet.rule = v; });
    document.getElementById("new-start").onclick = () => { startFromSheet(); };
    sheetEl.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      // v1.75(B13):焦点在某个选项上时,回车就是选它(按钮自己的点击);其余时候回车 = 开始
      if (ev.target.closest && ev.target.closest(".pill button")) return;
      ev.preventDefault(); ev.stopPropagation(); startFromSheet();
    });
    // 点在卡片 / 菜单与各自按钮之外就收起
    document.addEventListener("pointerdown", (ev) => {
      const tEl = ev.target;
      if (!sheetEl.hidden && !sheetEl.contains(tEl) && !tEl.closest("#btn-new")) closeSheet();
      if (!menuEl.hidden && !menuEl.contains(tEl) && !tEl.closest("#more-btn")) closeMenu();
    }, true);
  }

  function openHelp() {
    helpModal.classList.add("show");
    const close = document.getElementById("help-close");
    if (close) setTimeout(() => close.focus(), 0);
  }
  function closeHelp() { helpModal.classList.remove("show"); }
  // v1.71:快捷键入口在设置弹层里(顶栏不再常驻);按 ? 照旧直接打开
  document.getElementById("open-help").onclick = () => { openHelp(); };
  document.getElementById("help-close").onclick = closeHelp;
  helpModal.onclick = (ev) => { if (ev.target === helpModal) closeHelp(); };

  // 设置弹层（v1.51：外观那五项从常驻侧栏搬进来）。控件本身一个都没改，
  // 全部按 id 绑定（#theme-seg / #opt-coords / #opt-analysis / #lang-seg /
  // #opt-sound），所以搬家对它们的行为是透明的。
  const settingsModal = document.getElementById("settings-modal");
  function openSettings() {
    settingsModal.classList.add("show");
    const close = document.getElementById("settings-close");
    if (close) setTimeout(() => close.focus(), 0);
  }
  function closeSettings() { settingsModal.classList.remove("show"); }
  document.getElementById("settings-btn").onclick = openSettings;
  document.getElementById("settings-close").onclick = closeSettings;
  settingsModal.onclick = (ev) => { if (ev.target === settingsModal) closeSettings(); };
  document.getElementById("confirm-ok").onclick = () => finishConfirm(true);
  document.getElementById("confirm-cancel").onclick = () => finishConfirm(false);
  confirmModal.onclick = (ev) => { if (ev.target === confirmModal) finishConfirm(false); };

  function openModalFocusables(modal) { return Ui.modalFocusables(modal); }
  function trapModalTab(ev, modal) { return Ui.trapModalTab(ev, modal); }

  window.addEventListener("keydown", (ev) => {
    const k = ev.key.toLowerCase();
    const slotsModal = document.getElementById("slots-modal");
    const practiceModal = document.getElementById("practice-modal");
    if (ev.key === "Escape") {
      if (press.cancel() || Practice.cancelPress()) return;
      if (confirmModal.classList.contains("show")) { finishConfirm(false); return; }
      if (slotsModal && slotsModal.classList.contains("show")) { closeSlots(); return; }
      if (settingsModal.classList.contains("show")) { closeSettings(); return; }
      if (helpModal.classList.contains("show")) { closeHelp(); return; }
      if (closePopovers()) return;
      if (Practice.isOpen()) { Practice.close(); return; }
      if (inSandbox()) { clearSandbox(); sync(); return; }
      if (closeReview()) return;
      // 棋盘有焦点时 Esc 交给棋盘(「Esc 离开」是它播报过的承诺)
      if (document.activeElement === canvas && handleBoardKey(ev)) return;
      return;
    }
    if (confirmModal.classList.contains("show")) {
      if (ev.key === "Enter") { ev.preventDefault(); finishConfirm(true); }
      else if (ev.key === "Tab") {
        // keep focus inside the dialog, toggling between the two buttons
        ev.preventDefault();
        const ok = document.getElementById("confirm-ok");
        const ca = document.getElementById("confirm-cancel");
        (document.activeElement === ok ? ca : ok).focus();
      }
      return;
    }
    // Tab stays inside whichever modal is open; other game shortcuts are blocked
    if (slotsModal && slotsModal.classList.contains("show")) {
      if (k === "z" && goBack) { ev.preventDefault(); goBack(); return; } // 刚删的那一局(v17.1)
      trapModalTab(ev, slotsModal);
      return;
    }
    // v1.75:练习不再是弹层 —— Tab 照常走(「⋯」也走得到);对局的快捷键在练习时一概不响
    if (practiceModal && practiceModal.classList.contains("show") &&
        !settingsModal.classList.contains("show") && !helpModal.classList.contains("show")) {
      if (ev.key === "?" || (ev.shiftKey && k === "/")) openHelp();
      return;
    }
    if (settingsModal.classList.contains("show")) {
      trapModalTab(ev, settingsModal);
      return;
    }
    if (helpModal.classList.contains("show")) {
      if (ev.key === "?" || (ev.shiftKey && k === "/")) { closeHelp(); return; }
      trapModalTab(ev, helpModal);
      return;
    }
    // v1.75(B14):「⋯」或「新局」卡片开着时,快捷键不许穿过它去动底下那一局。
    // 焦点在浮层里:键是给浮层的(回车、方向键、空格);焦点在别处:这一下只把浮层收起来
    if (!sheetEl.hidden || !menuEl.hidden) {
      if (!(sheetEl.contains(ev.target) || menuEl.contains(ev.target)) && ev.key !== "Tab" && ev.key !== "Shift") closePopovers();
      return;
    }
    if (ev.key === "?" || (ev.shiftKey && k === "/")) { openHelp(); return; }
    // Tab is deliberately NOT bound here any more. Through v1.31 it toggled the
    // sidebar, which meant focus never moved: 40 visible buttons, every one of
    // them focusable, and no key that could reach any of them — while the
    // dialogs had a full focus trap since v1.25.2. The sidebar already has
    // three other affordances (☰, [ and ], Esc), so Tab goes back to being Tab.
    if (document.activeElement === canvas && handleBoardKey(ev)) return;
    if (ev.key === "ArrowLeft") { ev.preventDefault(); setViewIndex(viewIndex - 1); return; }
    if (ev.key === "ArrowRight") { ev.preventDefault(); setViewIndex(viewIndex + 1); return; }
    // v13.0:复盘里 ↑ ↓ 跳到上一处 / 下一处失着(曲线上的点)
    if ((ev.key === "ArrowUp" || ev.key === "ArrowDown") && Review.isSideOpen() && !inSandbox()) {
      ev.preventDefault();
      const at = Review.neighbour(viewIndex, ev.key === "ArrowUp" ? -1 : 1);
      if (at) setViewIndex(at);
      return;
    }
    if (ev.key === "Home") { ev.preventDefault(); setViewIndex(0); return; }
    if (ev.key === "End") { ev.preventDefault(); setViewIndex(history.length); return; }
    if ((ev.metaKey || ev.ctrlKey) && k === "z") { ev.preventDefault(); undoKey(); }
    else if ((ev.metaKey || ev.ctrlKey) && k === "n") { ev.preventDefault(); requestNewGame(); }
    // v2.0:⌘1 / ⌘2 退役 —— 换模式只在「新局」卡片里
    else if (k === "z" && !ev.metaKey && !ev.ctrlKey) undoKey();
    else if (k === "n" && !ev.metaKey && !ev.ctrlKey) requestNewGame();
    else if (k === "m" && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      if (Review.isSideOpen() || !isLive()) { ev.preventDefault(); toggleMoveNums(); }
    }
    else if (k === "h" && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      ev.preventDefault();
      requestHint();
    }
  });

  window.addEventListener("resize", () => {
    closePopovers();
    layoutDock();
  });


  window.addEventListener("beforeunload", () => saveGame());
  window.addEventListener("pagehide", () => saveGame());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveGame();
  });

  function handleNativeCommand(id) {
    if (!id) return;
    if (id === "goban.new") requestNewGame();
    else if (id === "goban.undo") undoKey();
    else if (id === "goban.sgf-export") downloadSgf();
    else if (id === "goban.sgf-paste") pasteSgfFromClipboard();
    else if (id === "goban.sgf-continue") continueFromImport();
    else if (id === "goban.hint") requestHint();
  }

  if (hasZero() && typeof window.zero.on === "function") {
    try {
      window.zero.on("app:deactivate", () => { saveGame(); });
      window.zero.on("app:activate", () => { updateClock(); });
      window.zero.on("shortcut", (detail) => {
        const id = (detail && (detail.id || detail.command)) || "";
        handleNativeCommand(id);
      });
    } catch (_) {}
  }

  // boot
  loadSettings();
  I18n.load();
  I18n.apply();
  // Version was invisible in-app through v1.29 — the only place it appeared
  // was the AP[] stamp inside an exported 棋谱. Same single source (version.js).
  const verEl = document.getElementById("app-version");
  if (verEl) verEl.textContent = window.GOBAN_VERSION || "—";
  document.documentElement.setAttribute("lang", I18n.lang() === "en" ? "en" : "zh-CN");
  document.documentElement.setAttribute("data-theme", themeId);
  if (Host.setWindowColorScheme) Host.setWindowColorScheme("light");

  try { migrateSlots(); } catch (_) {}
  gameGen += 1;
  const resumed = tryLoadSave();
  welcomeOn = firstRun && !resumed;
  if (resumed) {
    if (result !== "play" && lastStatsEndedAt) statsRecordedGen = gameGen;
  } else {
    startedAt = Date.now();
    originalStartedAt = startedAt;
    elapsedBaseMs = 0;
    if (openingRule === "swap2") Swap2.start(); // fresh game opens with swap2
  }

  // Build the Blob worker up-front so the first computer reply has no
  // cold-start hitch (and degraded mode is known before it matters)
  initAiWorker();

  resizeCanvas();
  Draw.paintFittings(themeId);
  Draw.onMaterial(() => { Draw.paintFittings(themeId); Practice.redraw(); });
  sync();
  layoutDock();
  // v11.0:第一眼就是最终的位置和大小(此前先按样式表估一个 778px,再滑到 842)。在这之前 #app 不可见、不带过渡
  void appEl.offsetWidth;
  appEl.classList.add("ready");
  saveSettings();
  if (!resumed) saveGame();
  maybeAiTurn();


  const sgfImport = document.getElementById("sgf-import");
  if (sgfImport) sgfImport.onclick = () => { closeSlots(); pickAndImportSgf(); };

  // --- whole-app backup / restore ---
  const backupExport = document.getElementById("backup-export");
  if (backupExport) backupExport.onclick = async () => {
    try {
      const text = Backup.serialize(Host);
      const n = Object.keys(JSON.parse(text).data).length;
      // v3.3:备份有自己的标题与 .json 类型;取消就是取消(此前也弹「已备份」),失败说清为什么,
      // 不退到剪贴板(那条退路的提示讲的是 SGF)
      const r = await SgfIo.saveText(text, Backup.fileName(), { title: t("backup.saveTitle"), mime: "application/json", clipboard: false });
      if (r.status === "saved") {
        const act = r.path ? { label: t("export.reveal"), onClick: () => Host.revealPath(r.path) } : null;
        toast(t("backup.done", { n: n }), act);
      } else if (r.status === "downloaded") toast(t("backup.done", { n: n }));
      else if (r.status === "failed") {
        const why = SgfIo.failWhy(r);
        toast(t("backup.fail", { why: why }));
      }
    } catch (_) {
      toast(t("backup.fail", { why: "" }));
    }
  };

  const backupImport = document.getElementById("backup-import");
  if (backupImport) backupImport.onclick = async () => {
    if (!Host.hasZero()) { toast(t("file.unsupported")); return; }
    let text;
    try {
      const files = await Host.openFileDialog({ title: t("backup.import"), allowMultiple: false });
      const paths = Host.normalizePaths(files);
      if (!paths.length) return; // 取消了,不用说
      text = await readTextFile(paths[0]);
    } catch (e) {
      toast(readFailText(e));
      return;
    }
    // Validate BEFORE asking: no point warning about an irreversible
    // overwrite that the file cannot perform anyway.
    const chk = Backup.inspect(text);
    if (!chk.ok) {
      toast(t(chk.error === "version" ? "backup.badVersion" : "backup.badFile"));
      return;
    }
    const go = await confirmNative(t("backup.confirm"), t("backup.confirmTitle"),
      { ok: t("backup.confirmOk"), cancel: t("dlg.cancel") });
    if (!go) return;
    const res = Backup.restore(Host, text);
    if (!res.ok) { toast(t(res.error === "write" ? "backup.writeFail" : "backup.badFile")); return; }
    toast(t("backup.restored", { n: res.restored }));
    // Reload rather than re-wire: every module read its key at boot, and
    // rebuilding all of that state in place is far more code — and far more
    // ways to leave half the app looking at the old profile.
    setTimeout(() => window.location.reload(), 600);
  };
  Host.onDropFiles((detail) => {
    const paths = Host.normalizePaths((detail && detail.paths) || detail);
    const sgfPath = paths.find((p) => /\.sgf$/i.test(p));
    if (sgfPath) importSgfFromPath(sgfPath);
    else if (paths.length) toast(t("file.dropSgfOnly"));
  });
clockTimer = setInterval(updateClock, 500);

})();
