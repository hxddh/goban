/**
 * Pure gomoku rules & board helpers (no DOM).
 * @module core
 */
(function (global) {
  const SIZE = 15;
  const WIN = 5;
  const DIRS = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];

  function emptyBoard() {
    const b = [];
    for (let r = 0; r < SIZE; r++) {
      const row = [];
      for (let c = 0; c < SIZE; c++) row.push("");
      b.push(row);
    }
    return b;
  }

  function opp(t) {
    return t === "b" ? "w" : "b";
  }

  function boardAfter(history, n) {
    const b = emptyBoard();
    const lim = Math.max(0, Math.min(n, history.length));
    for (let i = 0; i < lim; i++) {
      const p = history[i];
      b[p.r][p.c] = i % 2 === 0 ? "b" : "w";
    }
    return b;
  }

  function countDir(board, r, c, dr, dc, color) {
    let n = 0;
    let rr = r + dr,
      cc = c + dc;
    while (rr >= 0 && rr < SIZE && cc >= 0 && cc < SIZE && board[rr][cc] === color) {
      n++;
      rr += dr;
      cc += dc;
    }
    return n;
  }

  /** Same-colour run through (r,c) on one axis, counting (r,c) itself. */
  function lineLen(board, r, c, dr, dc, color) {
    return (
      1 + countDir(board, r, c, dr, dc, color) + countDir(board, r, c, -dr, -dc, color)
    );
  }

  /** The stones of that run, centre first, then forward, then backward. */
  function collectLine(board, r, c, dr, dc, color) {
    const line = [{ r, c }];
    let rr = r + dr,
      cc = c + dc;
    while (rr >= 0 && rr < SIZE && cc >= 0 && cc < SIZE && board[rr][cc] === color) {
      line.push({ r: rr, c: cc });
      rr += dr;
      cc += dc;
    }
    rr = r - dr;
    cc = c - dc;
    while (rr >= 0 && rr < SIZE && cc >= 0 && cc < SIZE && board[rr][cc] === color) {
      line.push({ r: rr, c: cc });
      rr -= dr;
      cc -= dc;
    }
    return line;
  }

  function findWin(board, r, c, color) {
    for (const [dr, dc] of DIRS) {
      if (lineLen(board, r, c, dr, dc, color) >= WIN) {
        return collectLine(board, r, c, dr, dc, color);
      }
    }
    return null;
  }

  /* ── 连珠(Renju)禁手 ────────────────────────────────────────────────
   * 只约束黑:长连(≥6)、双四、双三三条,成五优先于全部禁手。
   *   四   = 该方向上存在一个空点,补上后成**恰好**五
   *   活四 = 直四 `.BBBB.`:该方向上恰好两个成五点,且相距正好 5
   *          (v3.2.1 起;`B.BBB.B` 这类相距不为 5 的两个成五点是同线双四,算两个四)
   *   活三 = 该方向上存在一个**合法**空点,补上后成活四
   * 「合法」这一层就是递归所在:一条只能靠禁手点长成活四的三,不是活三,
   * 因此不参与双三。递归深度封顶;到顶按「不禁」处理 —— 宁可漏判也不误判,
   * 因为误判会拦掉一手本来能走的棋,而漏判只是少标一个点。
   */
  const RENJU_DEPTH = 4;

  function inBounds(r, c) {
    return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
  }

  /** Empty points within four steps of (r,c) along one axis. */
  function axisEmpties(board, r, c, dr, dc) {
    const out = [];
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const rr = r + dr * k,
        cc = c + dc * k;
      if (inBounds(rr, cc) && !board[rr][cc]) out.push([rr, cc]);
    }
    return out;
  }

  /* 下面三个判据都从**落子点自己**量,不从补进去的那个空点量 —— 那是 v1.54 首版
   * 的 bug:补子后只检查「过 (rr,cc) 的连子是不是五」,而那条五可能根本不含落子点。
   * 实测:黑在 7 行 0–3 与 7 列 0–3 各有一条四,天元 (7,7) 离两条各三格、碰都碰不到,
   * 却被判成双四 —— 于是 UI 画上标记并拒绝这一手**合法棋**。这正是「误判会拦掉一手
   * 本来能走的棋」那条,所以判据换成:补子之后,**过落子点的连子**恰好成五。
   * 落子点在那条五里是构造保证的,不必再验一次。 */

  /**
   * With the stone already down at (r,c): the offsets k (along dr,dc) of the
   * empty points that would turn this axis into exactly five through (r,c).
   */
  function axisFivePoints(board, r, c, dr, dc) {
    const ks = [];
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const rr = r + dr * k,
        cc = c + dc * k;
      if (!inBounds(rr, cc) || board[rr][cc]) continue;
      board[rr][cc] = "b";
      if (lineLen(board, r, c, dr, dc, "b") === WIN) ks.push(k);
      board[rr][cc] = "";
    }
    return ks;
  }

  /* v3.2.1:「有两个成五点」不等于活四。活四(straight four)是 `.BBBB.`:两个成五点
   * 相隔 5 格、中间四子连成一片。`B.BBB.B` 也有两个成五点,却是同一条线上的**两个四**
   * (双四禁手),不是活四 —— v3.2.0 及以前把它当活四,于是 `B.B.B.B` 被误判成活三
   * (合法黑棋被拦),而同线双四又只算一个四(禁手漏判)。 */
  function isStraightFour(ks) {
    return ks.length === 2 && Math.abs(ks[1] - ks[0]) === 5;
  }

  /** How many fours this axis holds through (r,c): 0, 1, or 2 (same-line double four). */
  function axisFourCount(board, r, c, dr, dc) {
    const ks = axisFivePoints(board, r, c, dr, dc);
    if (ks.length === 0) return 0;
    if (isStraightFour(ks)) return 1;
    return ks.length;
  }

  function axisIsOpenFour(board, r, c, dr, dc) {
    return isStraightFour(axisFivePoints(board, r, c, dr, dc));
  }

  function axisIsOpenThree(board, r, c, dr, dc, depth) {
    for (const [rr, cc] of axisEmpties(board, r, c, dr, dc)) {
      board[rr][cc] = "b";
      // 活四同样从 (r,c) 量:要的是「这条三能长成含落子点的活四」
      const grows = axisIsOpenFour(board, r, c, dr, dc);
      board[rr][cc] = "";
      if (!grows) continue;
      // 该点自己是禁手的话,这条三长不成活四,不算活三
      if (depth < RENJU_DEPTH && forbiddenAt(board, rr, cc, depth + 1)) continue;
      return true;
    }
    return false;
  }

  function forbiddenAt(board, r, c, depth) {
    if (board[r][c]) return null;
    board[r][c] = "b";
    try {
      let overline = false;
      for (const [dr, dc] of DIRS) {
        const n = lineLen(board, r, c, dr, dc, "b");
        if (n === WIN) return null; // 成五优先,一切禁手让路
        if (n > WIN) overline = true;
      }
      if (overline) return "overline";
      let fours = 0,
        threes = 0;
      for (const [dr, dc] of DIRS) {
        const f = axisFourCount(board, r, c, dr, dc);
        if (f) fours += f;
        else if (axisIsOpenThree(board, r, c, dr, dc, depth)) threes++;
      }
      if (fours >= 2) return "double4";
      if (threes >= 2) return "double3";
      return null;
    } finally {
      board[r][c] = "";
    }
  }

  /**
   * Is black playing (r,c) a forbidden move under Renju?
   * @returns {null|'overline'|'double4'|'double3'}
   */
  function renjuForbidden(board, r, c) {
    return forbiddenAt(board, r, c, 0);
  }

  /** Every empty point black may not play. @returns {{r,c,why}[]} */
  function renjuForbiddenPoints(board) {
    const out = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (board[r][c]) continue;
        const why = forbiddenAt(board, r, c, 0);
        if (why) out.push({ r, c, why });
      }
    }
    return out;
  }

  /**
   * 过 (r,c) 在方向 (dr,dc) 上的黑子段两端(最多允许一个空隔,用于跳三/跳四)。
   * 假设 board[r][c] 已暂置为 "b"。
   */
  function forbiddenAxisSpan(board, r, c, dr, dc) {
    const ends = [];
    for (const sgn of [-1, 1]) {
      let rr = r, cc = c, gap = 0, last = { r, c };
      for (let k = 1; k <= 5; k++) {
        rr += dr * sgn; cc += dc * sgn;
        if (!inBounds(rr, cc)) break;
        const v = board[rr][cc];
        if (v === "b") { last = { r: rr, c: cc }; continue; }
        if (v === "" && gap === 0 && inBounds(rr + dr * sgn, cc + dc * sgn) && board[rr + dr * sgn][cc + dc * sgn] === "b") {
          gap = 1;
          continue;
        }
        break;
      }
      ends.push(last);
    }
    return ends;
  }

  /**
   * v5.0:返回黑方禁手点 (r,c) 的原因以及构成该禁手的线段列表(供棋盘悬停直观看懂为什么禁)。
   * 非禁手或已有子返回 null。
   * @returns {null|{why:'overline'|'double4'|'double3', cell:{r:number,c:number}, lines:{r:number,c:number}[][]}}
   */
  function renjuForbiddenLines(board, r, c) {
    if (!inBounds(r, c) || board[r][c]) return null;
    const why = forbiddenAt(board, r, c, 0);
    if (!why) return null;
    board[r][c] = "b";
    const lines = [];
    try {
      for (const [dr, dc] of DIRS) {
        if (why === "overline") {
          if (lineLen(board, r, c, dr, dc, "b") > WIN) lines.push(forbiddenAxisSpan(board, r, c, dr, dc));
        } else if (why === "double4") {
          if (axisFourCount(board, r, c, dr, dc) > 0) lines.push(forbiddenAxisSpan(board, r, c, dr, dc));
        } else if (why === "double3") {
          if (!axisFourCount(board, r, c, dr, dc) && axisIsOpenThree(board, r, c, dr, dc, 0)) {
            lines.push(forbiddenAxisSpan(board, r, c, dr, dc));
          }
        }
      }
    } finally {
      board[r][c] = "";
    }
    return { why, cell: { r, c }, lines };
  }

  /**
   * Win line under a rule set. Under Renju black needs **exactly** five:
   * a six is 长连禁手, not a win — so a black six on the board (import, or a
   * position built before the rule was switched) decides nothing.
   */
  function findWinRule(board, r, c, color, renju) {
    if (!renju || color !== "b") return findWin(board, r, c, color);
    for (const [dr, dc] of DIRS) {
      if (lineLen(board, r, c, dr, dc, "b") === WIN) {
        return collectLine(board, r, c, dr, dc, "b");
      }
    }
    return null;
  }

  function boardFull(board) {
    for (let r = 0; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++) if (!board[r][c]) return false;
    return true;
  }

  function wouldWin(board, r, c, color) {
    if (board[r][c]) return false;
    board[r][c] = color;
    const w = !!findWin(board, r, c, color);
    board[r][c] = "";
    return w;
  }

  /**
   * wouldWin under the active rule set.
   *
   * 自由式下黑的六连是胜;连珠下它是长连禁手,也就是**判负**。两者差一个字,
   * 讲解里差的是「制胜一手」和「你输了」。复盘的硬判定(coachFacts)此前一律走
   * 自由式的 wouldWin —— 实测 8 局合法连珠自战 341 手黑棋一次没踩到,但那是
   * 「罕见」,不是「不可能」,而踩到一次就是把输棋讲成赢棋。
   */
  function wouldWinRule(board, r, c, color, renju) {
    if (!renju || color !== "b") return wouldWin(board, r, c, color);
    if (board[r][c]) return false;
    board[r][c] = color;
    const w = !!findWinRule(board, r, c, color, true);
    board[r][c] = "";
    return w;
  }

  function winLineAt(history, n, renju) {
    if (n <= 0) return null;
    const b = boardAfter(history, n);
    const last = history[n - 1];
    const color = (n - 1) % 2 === 0 ? "b" : "w";
    return findWinRule(b, last.r, last.c, color, renju);
  }

  function createInitialState() {
    return {
      board: emptyBoard(),
      turn: "b",
      result: "play",
      mode: "ai",
      difficulty: "normal",
      ruleSet: "free",
      humanColor: "b",
      history: [],
      winLine: null,
      viewIndex: 0,
      startedAt: Date.now(),
      elapsedBaseMs: 0,
      originalStartedAt: Date.now(),
      aiThinking: false,
      gameGen: 0,
      soundOn: true,
      themeId: "wood",
    };
  }

  global.GobanCore = {
    SIZE,
    WIN,
    emptyBoard,
    opp,
    boardAfter,
    countDir,
    lineLen,
    findWin,
    findWinRule,
    renjuForbidden,
    renjuForbiddenPoints,
    renjuForbiddenLines,
    boardFull,
    wouldWin,
    wouldWinRule,
    winLineAt,
    createInitialState,
  };
})(typeof window !== "undefined" ? window : globalThis);
