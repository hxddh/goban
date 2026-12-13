/**
 * Shared pure AI helpers split out of retired C1 (ai.js → scripts/reference/ai.js):
 * win-cell listing, opening book (≤ 2 stones), board-symmetry orbit variation,
 * and the Renju delivery-gate legalizer.
 * @module ai-util
 */
(function (global) {
  const Core = global.GobanCore;
  const SZ = 15;

  function near(board, r, c, d) {
    d = d || 1;
    for (let dr = -d; dr <= d; dr++) {
      for (let dc = -d; dc <= d; dc++) {
        if (!dr && !dc) continue;
        const rr = r + dr;
        const cc = c + dc;
        if (rr >= 0 && rr < SZ && cc >= 0 && cc < SZ && board[rr][cc]) return true;
      }
    }
    return false;
  }

  function hasStone(board) {
    for (let r = 0; r < SZ; r++) {
      for (let c = 0; c < SZ; c++) if (board[r][c]) return true;
    }
    return false;
  }

  function emptiesNear(board, d) {
    if (!hasStone(board)) return [{ r: 7, c: 7 }];
    const list = [];
    for (let r = 0; r < SZ; r++) {
      for (let c = 0; c < SZ; c++) {
        if (board[r][c]) continue;
        if (!near(board, r, c, d || 2)) continue;
        list.push({ r: r, c: c });
      }
    }
    if (!list.length) {
      for (let r = 0; r < SZ; r++) {
        for (let c = 0; c < SZ; c++) if (!board[r][c]) list.push({ r: r, c: c });
      }
    }
    return list;
  }

  /** All empty cells where `color` immediately makes five-in-a-row (freestyle). */
  function listWinCells(board, color) {
    const list = [];
    const cells = emptiesNear(board, 1);
    for (let i = 0; i < cells.length; i++) {
      const m = cells[i];
      if (Core.wouldWin(board, m.r, m.c, color)) list.push(m);
    }
    return list;
  }

  /**
   * The 26 classic Renju / Gomoku standard openings (13 direct 直指 + 13 diagonal 斜指),
   * authored canonically around TianYuan (7,7):
   *   direct   → W2 = (-1, 0), B3 in dc >= 0
   *   diagonal → W2 = (-1, 1), B3 in dr + dc >= 0
   * Display names live in i18n.js under `opening.<id>` (no Chinese literals here).
   */
  const OPENINGS_26 = [
    // 13 direct (直指)
    { id: "hanxing",  kind: "direct",   w: [-1, 0], b: [-2, 0] },
    { id: "xiyue",    kind: "direct",   w: [-1, 0], b: [-2, 1] },
    { id: "shuxing",  kind: "direct",   w: [-1, 0], b: [-2, 2] },
    { id: "huayue",   kind: "direct",   w: [-1, 0], b: [-1, 1] },
    { id: "canyue",   kind: "direct",   w: [-1, 0], b: [-1, 2] },
    { id: "yuyue",    kind: "direct",   w: [-1, 0], b: [0, 1] },
    { id: "jinxing",  kind: "direct",   w: [-1, 0], b: [0, 2] },
    { id: "songyue",  kind: "direct",   w: [-1, 0], b: [1, 0] },
    { id: "qiuyue",   kind: "direct",   w: [-1, 0], b: [1, 1] },
    { id: "xinyue",   kind: "direct",   w: [-1, 0], b: [1, 2] },
    { id: "ruixing",  kind: "direct",   w: [-1, 0], b: [2, 0] },
    { id: "shanyue",  kind: "direct",   w: [-1, 0], b: [2, 1] },
    { id: "youxing",  kind: "direct",   w: [-1, 0], b: [2, 2] },
    // 13 diagonal (斜指)
    { id: "changxing", kind: "diagonal", w: [-1, 1], b: [-2, 2] },
    { id: "xiayue",    kind: "diagonal", w: [-1, 1], b: [-1, 2] },
    { id: "hengxing",  kind: "diagonal", w: [-1, 1], b: [0, 2] },
    { id: "shuiyue",   kind: "diagonal", w: [-1, 1], b: [1, 2] },
    { id: "liuxing",   kind: "diagonal", w: [-1, 1], b: [2, 2] },
    { id: "yunyue",    kind: "diagonal", w: [-1, 1], b: [0, 1] },
    { id: "puyue",     kind: "diagonal", w: [-1, 1], b: [1, 1] },
    { id: "lanyue",    kind: "diagonal", w: [-1, 1], b: [2, 1] },
    { id: "yinyue",    kind: "diagonal", w: [-1, 1], b: [1, 0] },
    { id: "mingxing",  kind: "diagonal", w: [-1, 1], b: [2, 0] },
    { id: "xieyue",    kind: "diagonal", w: [-1, 1], b: [1, -1] },
    { id: "mingyue",   kind: "diagonal", w: [-1, 1], b: [2, -1] },
    { id: "huixing",   kind: "diagonal", w: [-1, 1], b: [2, -2] },
  ];

  const REL_SYMS = [
    (r, c) => [r, c],   (r, c) => [c, -r],  (r, c) => [-r, -c], (r, c) => [-c, r],
    (r, c) => [r, -c],  (r, c) => [-c, -r], (r, c) => [-r, c],  (r, c) => [c, r],
  ];

  /** Map canonical (w,b) offsets under all 8 symmetries → opening entry. */
  const OPENING_LOOKUP = new Map();
  for (const op of OPENINGS_26) {
    for (const f of REL_SYMS) {
      const [wr, wc] = f(op.w[0], op.w[1]);
      const [br, bc] = f(op.b[0], op.b[1]);
      const key = wr + "," + wc + "|" + br + "," + bc;
      if (!OPENING_LOOKUP.has(key)) OPENING_LOOKUP.set(key, op);
    }
  }

  /**
   * Identify whether the first three moves form one of the 26 standard openings
   * (symmetry-invariant around TianYuan). Returns `{ id, kind }` or `null`.
   */
  function identifyOpening(history) {
    if (!Array.isArray(history) || history.length < 3) return null;
    const m0 = history[0], m1 = history[1], m2 = history[2];
    if (!m0 || !m1 || !m2 || m0.r !== 7 || m0.c !== 7) return null;
    const key = (m1.r - 7) + "," + (m1.c - 7) + "|" + (m2.r - 7) + "," + (m2.c - 7);
    const hit = OPENING_LOOKUP.get(key);
    return hit ? { id: hit.id, kind: hit.kind } : null;
  }

  /** Curated playable ply-3 pools (direct & diagonal) so games vary naturally. */
  const BOOK_DIRECT = ["huayue", "songyue", "hanxing", "xiyue", "canyue", "yuyue", "qiuyue", "ruixing", "xinyue", "shuxing"];
  const BOOK_DIAGONAL = ["puyue", "lanyue", "yunyue", "yinyue", "shuiyue", "xieyue", "mingxing", "xiayue", "hengxing", "mingyue"];
  const OPENING_BY_ID = new Map(OPENINGS_26.map((o) => [o.id, o]));

  /** Opening book for ≤ 2 stones on the board. Deterministic when `opts.vary === false`. */
  function bookMove(board, me, opts) {
    const stones = [];
    for (let r = 0; r < SZ; r++) {
      for (let c = 0; c < SZ; c++) {
        if (board[r][c]) {
          stones.push({ r: r, c: c, s: board[r][c] });
          if (stones.length > 2) return null;
        }
      }
    }
    if (!stones.length) return { r: 7, c: 7 };
    const vary = !(opts && opts.vary === false);
    const rnd = opts && typeof opts.rng === "function" ? opts.rng : Math.random;
    if (stones.length === 1) {
      const s = stones[0];
      if (s.r === 7 && s.c === 7) {
        if (!vary) return { r: 6, c: 8 }; // deterministic diagonal contact
        // v4.0: naturally mix direct (直指 45%) and diagonal (斜指 55%) replies
        return rnd() < 0.45 ? { r: 6, c: 7 } : { r: 6, c: 8 };
      }
      return !board[7][7] ? { r: 7, c: 7 } : null;
    }
    // ply 3, we hold the center
    const mine = stones.find((x) => x.s === me);
    const theirs = stones.find((x) => x.s !== me);
    if (!mine || !theirs || mine.r !== 7 || mine.c !== 7) return null;
    const dr = theirs.r - 7;
    const dc = theirs.c - 7;
    if (vary && Math.abs(dr) <= 1 && Math.abs(dc) <= 1) {
      const isDirect = dr === 0 || dc === 0;
      const pool = isDirect ? BOOK_DIRECT : BOOK_DIAGONAL;
      const pick = OPENING_BY_ID.get(pool[Math.min(pool.length - 1, (rnd() * pool.length) | 0)]);
      if (pick) {
        // Find all symmetries mapping canonical w → (dr, dc) and pick one
        const matches = [];
        for (const f of REL_SYMS) {
          const [wr, wc] = f(pick.w[0], pick.w[1]);
          if (wr === dr && wc === dc) {
            const [br, bc] = f(pick.b[0], pick.b[1]);
            const pr = 7 + br, pc = 7 + bc;
            if (pr >= 0 && pr < SZ && pc >= 0 && pc < SZ && !board[pr][pc]) matches.push({ r: pr, c: pc });
          }
        }
        if (matches.length) return matches[Math.min(matches.length - 1, (rnd() * matches.length) | 0)];
      }
    }
    // Deterministic fallback (vary:false or distant ply-2): far-side diagonal
    const pr = 7 - (dr === 0 ? 1 : dr > 0 ? 1 : -1);
    const pc = 7 - (dc === 0 ? 1 : dc > 0 ? 1 : -1);
    if (pr >= 0 && pr < SZ && pc >= 0 && pc < SZ && !board[pr][pc]) {
      return { r: pr, c: pc };
    }
    return null;
  }

  /**
   * The eight symmetries of a square board, as (r,c) → (r,c) on 15×15.
   * Index 0 is the identity and is always first, which keeps `vary: false`
   * deterministic.
   */
  const SYMS = [
    (r, c) => ({ r: r, c: c }),                   // identity
    (r, c) => ({ r: c, c: SZ - 1 - r }),          // rotate 90
    (r, c) => ({ r: SZ - 1 - r, c: SZ - 1 - c }), // rotate 180
    (r, c) => ({ r: SZ - 1 - c, c: r }),          // rotate 270
    (r, c) => ({ r: r, c: SZ - 1 - c }),          // mirror |
    (r, c) => ({ r: SZ - 1 - r, c: c }),          // mirror —
    (r, c) => ({ r: c, c: r }),                   // mirror ╲
    (r, c) => ({ r: SZ - 1 - c, c: SZ - 1 - r }), // mirror ╱
  ];

  /** Symmetries that map the position onto itself, colours included. */
  function stabilizer(board) {
    const out = [];
    for (let s = 0; s < SYMS.length; s++) {
      const f = SYMS[s];
      let same = true;
      for (let r = 0; r < SZ && same; r++) {
        for (let c = 0; c < SZ; c++) {
          const p = f(r, c);
          if (board[r][c] !== board[p.r][p.c]) {
            same = false;
            break;
          }
        }
      }
      if (same) out.push(f);
    }
    return out;
  }

  /** Equally-good alternatives to `mv` under every symmetry the board already has. */
  function symmetryOrbit(board, mv) {
    if (!mv) return [];
    const seen = new Set([mv.r * SZ + mv.c]);
    const out = [{ r: mv.r, c: mv.c }];
    for (const f of stabilizer(board)) {
      const p = f(mv.r, mv.c);
      const k = p.r * SZ + p.c;
      if (!seen.has(k) && !board[p.r][p.c]) {
        seen.add(k);
        out.push(p);
      }
    }
    return out;
  }

  /** Pick uniformly from the orbit; `vary:false` or a 1-element orbit is a no-op. */
  function varyBySymmetry(board, mv, opts) {
    if (!mv || (opts && opts.vary === false)) return mv;
    const orbit = symmetryOrbit(board, mv);
    if (orbit.length < 2) return mv;
    const rnd = opts && typeof opts.rng === "function" ? opts.rng : Math.random;
    return orbit[Math.min(orbit.length - 1, (rnd() * orbit.length) | 0)];
  }

  /** Delivery-gate counter for tests (C3 under Renju should stay at 0). */
  let renjuFallbackCount = 0;

  /**
   * Renju delivery gate: guarantees the move handed back for Black is legal.
   * C3 avoids forbidden moves inside search, so this acts strictly as a safety net.
   */
  function legalizeRenju(opts, mv) {
    if (!opts || !opts.renju || !mv) return mv;
    const me = opts.side === "b" || opts.side === "w" ? opts.side : Core.opp(opts.humanColor || "b");
    if (me !== "b") return mv;
    const board = opts.board;
    if (!Core.renjuForbidden(board, mv.r, mv.c)) return mv;
    renjuFallbackCount++;
    const nearList = emptiesNear(board, 2);
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < nearList.length; i++) {
      const m = nearList[i];
      if (Core.renjuForbidden(board, m.r, m.c)) continue;
      if (Core.wouldWinRule(board, m.r, m.c, "b", true)) return m;
      const sc = -(Math.abs(m.r - 7) + Math.abs(m.c - 7));
      if (sc > bestScore) {
        bestScore = sc;
        best = m;
      }
    }
    if (best) return best;
    for (let r = 0; r < SZ; r++) {
      for (let c = 0; c < SZ; c++) {
        if (!board[r][c] && !Core.renjuForbidden(board, r, c)) return { r: r, c: c };
      }
    }
    return mv;
  }

  global.GobanAiUtil = {
    listWinCells: listWinCells,
    bookMove: bookMove,
    OPENINGS_26: OPENINGS_26,
    identifyOpening: identifyOpening,
    symmetryOrbit: symmetryOrbit,
    stabilizer: stabilizer,
    varyBySymmetry: varyBySymmetry,
    legalizeRenju: legalizeRenju,
    renjuFallbacks: function () {
      return renjuFallbackCount;
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
