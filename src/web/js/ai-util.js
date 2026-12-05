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

  /** Deterministic opening book for ≤ 2 stones on the board. */
  function bookMove(board, me) {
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
    if (stones.length === 1) {
      const s = stones[0];
      if (s.r === 7 && s.c === 7) return { r: 6, c: 8 }; // diagonal contact
      return !board[7][7] ? { r: 7, c: 7 } : null;
    }
    // ply 3, we hold the center: answer with the far-side diagonal (斜指-style)
    const mine = stones.find((x) => x.s === me);
    const theirs = stones.find((x) => x.s !== me);
    if (!mine || !theirs || mine.r !== 7 || mine.c !== 7) return null;
    const dr = theirs.r - 7;
    const dc = theirs.c - 7;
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
    symmetryOrbit: symmetryOrbit,
    stabilizer: stabilizer,
    varyBySymmetry: varyBySymmetry,
    legalizeRenju: legalizeRenju,
    renjuFallbacks: function () {
      return renjuFallbackCount;
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
