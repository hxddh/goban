/**
 * Engine bridge split out of app.js (v1.28): the Blob worker's lifecycle, the
 * degraded main-thread fallback, and the safety nets around both.
 *
 * This is the piece of app.js with the most intricate failure handling —
 * v1.25.2/v1.25.3 both landed fixes in here (stuck「思考中」, a wedged worker
 * quietly demoting every later move to the capped fallback). Isolating it
 * gives that logic one file and one contract instead of living inside the
 * game loop.
 *
 * Everything it needs from the game is read through `deps` at call time, so
 * no game state moved with it.
 * @module engine
 */
(function (global) {
  // named `tr`: initWorker() has a local `const t = setTimeout(...)` that would shadow it
  const tr = (k, p) => (global.GobanI18n ? global.GobanI18n.t(k, p) : k);
  const C3 = global.GobanAi3;

  /**
   * deps: {
   *   defaults(): {board, humanColor, difficulty, think, renju},
   *   budgetFor(diff): number,
   *   engineFor(diff): {aiMove},
   *   toast(msg),
   * }
   */
  let deps = null;
  function init(d) { deps = d; }

  let aiWorker = null;
  let aiReqId = 0;
  const aiPending = new Map();

  /**
   * 'init' | 'ready' | 'failed'. The packaged WKWebView cannot load classic
   * worker scripts through the zero:// custom-scheme handler (workers bypass
   * WKURLSchemeHandler), so the worker is built from a Blob of the engine
   * sources fetched by the page — the page context CAN fetch them.
   */
  let workerState = "init";
  let workerInitPromise = null;
  let workerRestarts = 0;
  let degradeToastShown = false;
  /** Blob URL cached so a busy worker can be rebuilt instantly. */
  let workerBlobUrl = null;
  /** Jobs posted to the worker and not yet answered (stale ones included). */
  let workerJobs = 0;
  /** Times a move had to come from the capped main-thread fallback. */
  let syncFallbacks = 0;
  /** v11.0:后台线程里的搜索是不是跑在 WebAssembly 内核上(不是也能下,只是算得少) */
  let kernel = false;
  let pongResolve = null;

  const WORKER_SRC = ["js/core.js", "js/ai-util.js", "js/kernel.js", "js/net.js", "js/ai3.js", "js/ai-worker.js"];

  function withDefaults(opts) {
    const d = deps.defaults();
    return {
      board: (opts && opts.board) || d.board,
      humanColor: (opts && opts.humanColor) || d.humanColor,
      side: opts && opts.side,
      difficulty: (opts && opts.difficulty) || d.difficulty,
      level: opts && opts.level !== undefined ? opts.level : d.level, // 「相当」是哪一级(v7.0)
      // 禁手规则要一路带到引擎:引擎在交货口验这一手是否合法(见 legalizeRenju)
      avoid: opts && opts.avoid,               // 「相当」在这个局面下过哪儿(v8.0)
      renju: !!(opts && opts.renju !== undefined ? opts.renju : d.renju),
    };
  }

  function moveSync(opts) {
    const d = deps.defaults();
    const diff = (opts && opts.difficulty) || d.difficulty;
    const timeMs =
      typeof (opts && opts.timeMs) === "number" ? opts.timeMs : deps.budgetFor(diff);
    return deps.engineFor(diff).aiMove({
      board: (opts && opts.board) || d.board,
      humanColor: (opts && opts.humanColor) || d.humanColor,
      side: opts && opts.side,
      difficulty: diff,
      level: opts && opts.level !== undefined ? opts.level : d.level,
      avoid: opts && opts.avoid,
      timeMs: timeMs,
      think: d.think,
      renju: !!(opts && opts.renju !== undefined ? opts.renju : d.renju),
    });
  }

  /**
   * moveSync that can never throw: an exception here previously left the
   * caller's promise unsettled — aiThinking stayed true forever.
   */
  function moveSyncSafe(opts) {
    try {
      return moveSync(opts);
    } catch (e) {
      const d = deps.defaults();
      try {
        return (C3 || global.GobanAi3).aiMove({
          board: (opts && opts.board) || d.board,
          humanColor: (opts && opts.humanColor) || d.humanColor,
          side: opts && opts.side,
          difficulty: "easy",
          timeMs: 120,
          renju: !!(opts && opts.renju !== undefined ? opts.renju : d.renju),
        });
      } catch (_) {
        return null;
      }
    }
  }

  /** Is any pending request still wanted by its caller? */
  function hasLivePending() {
    for (const p of aiPending.values()) {
      if (!p.isStale) continue;
      try {
        if (!p.isStale()) return true;
      } catch (_) {}
    }
    return false;
  }

  /** Budget of the requests already waiting on the worker. */
  function queuedMs() {
    let ms = 0;
    for (const p of aiPending.values()) ms += p.timeMs || 0;
    return ms;
  }

  function rejectAllPending(reason) {
    const pend = Array.from(aiPending.values());
    aiPending.clear();
    pend.forEach((p) => {
      try { p.reject(new Error(reason)); } catch (_) {}
    });
  }

  function dropWorker(permanent) {
    if (aiWorker) {
      try { aiWorker.terminate(); } catch (_) {}
    }
    aiWorker = null;
    if (permanent) workerState = "failed";
    rejectAllPending("worker unavailable");
  }

  function attachWorkerHandlers(w) {
    w.onmessage = (ev) => {
      const data = ev.data || {};
      if (data.pong) {
        if (pongResolve) {
          const r = pongResolve;
          pongResolve = null;
          kernel = !!data.kernel;
          r(!!data.engines);
        }
        return;
      }
      if (data.type === "error" && !data.id) {
        // bootstrap failure: reject waiters NOW instead of leaving them to
        // the safety timeout (the old gap behind "stuck thinking")
        dropWorker(true);
        return;
      }
      if (workerJobs > 0) workerJobs--;
      const pending = aiPending.get(data.id);
      if (!pending) return;
      aiPending.delete(data.id);
      if (data.error) pending.reject(new Error(data.error));
      else pending.resolve(data.result !== undefined ? data.result : (data.move || null));
    };
    w.onerror = () => {
      dropWorker(false);
      workerState = "init";
      workerJobs = 0;
      // one rebuild for transient faults, then give up for the session
      if (workerRestarts++ < 1) workerInitPromise = initWorker();
      else workerState = "failed";
    };
  }

  /**
   * The worker runs jobs serially with no cancellation: a stale job (hint
   * discarded by a placed stone, request abandoned on new game, safety
   * timeout) would keep it busy for a full budget and every later move
   * would drop to the capped fallback — the "gets dumber mid-game" spiral.
   * Rebuilding from the cached Blob URL clears the backlog instantly.
   */
  function restartWorker() {
    if (!workerBlobUrl || workerState !== "ready") return;
    if (aiWorker) {
      try { aiWorker.terminate(); } catch (_) {}
    }
    // stale pendings resolve null; caller-side gen/histLen guards discard them
    const pend = Array.from(aiPending.values());
    aiPending.clear();
    workerJobs = 0;
    pend.forEach((p) => {
      try { p.resolve(null); } catch (_) {}
    });
    try {
      aiWorker = new Worker(workerBlobUrl);
      attachWorkerHandlers(aiWorker);
    } catch (_) {
      aiWorker = null;
      workerState = "failed";
    }
  }

  async function initWorker() {
    if (aiWorker || workerState === "failed" || typeof Worker === "undefined") return;
    // debug/diagnostic switch: force the degraded main-thread path
    if (/[?&]noworker=1/.test(window.location.search)) {
      workerState = "failed";
      return;
    }
    try {
      // Embedded source is primary: the zero:// scheme handler returns bare
      // NSURLResponse objects that <script> accepts but spec-strict fetch()
      // rejects — so the packaged app cannot fetch its own assets. worker-src.js
      // (generated at build time) carries the sources in via a script tag.
      let src = typeof window.GOBAN_WORKER_SRC === "string" && window.GOBAN_WORKER_SRC
        ? window.GOBAN_WORKER_SRC
        : null;
      if (!src) {
        const texts = await Promise.all(
          WORKER_SRC.map((path) =>
            fetch(path).then((r) => {
              if (!r.ok) throw new Error("fetch " + path + ": " + r.status);
              return r.text();
            })
          )
        );
        src = texts.join("\n;\n");
      }
      const blob = new Blob([src], { type: "text/javascript" });
      // a re-init (after a worker error) must not leak the previous Blob URL
      if (workerBlobUrl && typeof URL.revokeObjectURL === "function") {
        try { URL.revokeObjectURL(workerBlobUrl); } catch (_) {}
      }
      workerBlobUrl = URL.createObjectURL(blob);
      const w = new Worker(workerBlobUrl);
      attachWorkerHandlers(w);
      const healthy = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 5000); // 一次没等到就整场降级:机器忙的时候宁可多等(v8.0)
        pongResolve = (ok) => {
          clearTimeout(t);
          resolve(ok);
        };
        try {
          w.postMessage({ ping: true });
        } catch (_) {
          resolve(false);
        }
      });
      if (!healthy || workerState === "failed") {
        try { w.terminate(); } catch (_) {}
        if (workerState !== "failed") workerState = "failed";
        return;
      }
      aiWorker = w;
      workerState = "ready";
    } catch (_) {
      workerState = "failed";
    }
  }

  /** Build the worker up-front so the first computer reply has no cold start. */
  function warmup() {
    workerInitPromise = initWorker();
    return workerInitPromise;
  }

  /**
   * Run AI off-thread when the Blob worker is healthy; otherwise a DEGRADED
   * main-thread run with a hard 600ms cap — the UI must never freeze for a
   * full hard/extreme budget.
   * @returns {Promise<{r:number,c:number}|null>}
   */
  async function moveAsync(opts) {
    const payload = withDefaults(opts);
    const d = deps.defaults();
    // v1.66:入门也是 C3 的搜索(240ms),同样放进后台线程,不在主线程上卡界面
    const useWorker = true;
    const timeMs =
      typeof (opts && opts.timeMs) === "number" ? opts.timeMs : deps.budgetFor(payload.difficulty);
    const think = (opts && opts.think) || d.think;
    if (useWorker && workerState === "init" && workerInitPromise) {
      // bounded wait: a fetch that neither resolves nor rejects must not
      // wedge the game — after 3s we proceed degraded
      try {
        await Promise.race([
          workerInitPromise,
          new Promise((r) => setTimeout(r, 3000)),
        ]);
      } catch (_) {}
    }
    // A busy worker used to be assumed to hold only STALE jobs and was rebuilt
    // on the spot. v3.2.1: that is not true while the review deepens in the
    // background — a hint (H) killed the review's request, the review's next
    // request killed the hint, and both came back null. Callers now say when
    // their request stops mattering (`isStale`); we rebuild only when every
    // job still pending is stale, otherwise queue behind the live ones (the
    // worker runs jobs in order; review jobs are 500ms each).
    // A request without `isStale` counts as stale — the old behaviour.
    const isStale = opts && typeof opts.isStale === "function" ? opts.isStale : null;
    if (useWorker && workerState === "ready" && workerJobs > 0 && !hasLivePending()) restartWorker();
    const w = useWorker && workerState === "ready" ? aiWorker : null;
    const cappedMs = Math.min(600, timeMs);
    if (w) {
      return new Promise((resolve) => {
        const id = ++aiReqId;
        let settled = false;
        const finish = (move) => {
          if (settled) return;
          settled = true;
          aiPending.delete(id);
          resolve(move);
        };
        // jobs already queued ahead of this one run first: the safety net
        // must not fire while we are merely waiting our turn
        const aheadMs = queuedMs();
        aiPending.set(id, {
          timeMs: timeMs,
          isStale: isStale,
          resolve: (move) => finish(move),
          // worker died mid-request: capped main-thread fallback
          reject: () =>
            finish(moveSyncSafe(Object.assign({}, payload, { timeMs: cappedMs, think: think }))),
        });
        try {
          w.postMessage({
            id: id,
            board: payload.board,
            humanColor: payload.humanColor,
            side: payload.side,
            difficulty: payload.difficulty,
            level: payload.level,
            avoid: payload.avoid,
            timeMs: timeMs,
            think: think,
            renju: payload.renju,
          });
          workerJobs++;
        } catch (e) {
          syncFallbacks++;
          finish(moveSyncSafe(Object.assign({}, payload, { timeMs: cappedMs, think: think })));
          return;
        }
        // safety net: budget + margin. If it fires the worker is wedged on
        // this job — rebuild so the NEXT move is full-strength again.
        // Detach this id BEFORE restartWorker: restart resolves remaining
        // pendings with null, which would settle us first and drop the
        // Safe fallback (AI turn stranded with no stone).
        setTimeout(() => {
          if (settled) return;
          syncFallbacks++;
          aiPending.delete(id);
          const fallback = moveSyncSafe(
            Object.assign({}, payload, { timeMs: cappedMs, think: think })
          );
          restartWorker();
          finish(fallback);
        }, aheadMs + timeMs + 2000);
      });
    }
    // degraded path
    if (
      useWorker &&
      workerState === "failed" &&
      (payload.difficulty === "hard" || payload.difficulty === "extreme") &&
      !degradeToastShown
    ) {
      degradeToastShown = true;
      deps.toast(tr("engine.degraded"));
    }
    if (useWorker) syncFallbacks++;
    return new Promise((resolve) => {
      // small delay lets the 思考中 status paint before the sync compute
      setTimeout(
        () => resolve(moveSyncSafe(Object.assign({}, payload, { timeMs: cappedMs, think: think }))),
        30
      );
    });
  }

  /**
   * v4.0:整局复盘搜索扫描(worker 优先,失败时回退主线程同步计算)。
   * @returns {Promise<number[]|null>}
   */
  async function reviewSweepAsync(opts) {
    const moves = (opts && opts.moves) || [];
    const renju = !!(opts && opts.renju);
    const nodeBudget = (opts && opts.nodeBudget) || 2500;
    const isStale = opts && typeof opts.isStale === "function" ? opts.isStale : null;
    if (workerState === "init" && workerInitPromise) {
      try {
        await Promise.race([
          workerInitPromise,
          new Promise((r) => setTimeout(r, 3000)),
        ]);
      } catch (_) {}
    }
    if (workerState === "ready" && workerJobs > 0 && !hasLivePending()) restartWorker();
    const w = workerState === "ready" ? aiWorker : null;
    const estMs = Math.max(1500, moves.length * 40);
    if (w) {
      return new Promise((resolve) => {
        const id = ++aiReqId;
        let settled = false;
        const finish = (res) => {
          if (settled) return;
          settled = true;
          aiPending.delete(id);
          resolve(res);
        };
        const aheadMs = queuedMs();
        aiPending.set(id, {
          timeMs: estMs,
          isStale: isStale,
          resolve: (res) => finish(Array.isArray(res) ? res : null),
          reject: () => finish(null),
        });
        try {
          w.postMessage({
            id: id,
            cmd: "reviewSweep",
            moves: moves,
            renju: renju,
            nodeBudget: nodeBudget,
          });
          workerJobs++;
        } catch (_) {
          finish(null);
          return;
        }
        setTimeout(() => {
          if (settled) return;
          aiPending.delete(id);
          finish(null);
        }, aheadMs + estMs + 4000);
      });
    }
    if (C3 && typeof C3.reviewSweep === "function") {
      return new Promise((resolve) => {
        setTimeout(() => {
          if (isStale && isStale()) { resolve(null); return; }
          try { resolve(C3.reviewSweep(moves, { renju: renju, nodeBudget: Math.min(nodeBudget, 1500) })); }
          catch (_) { resolve(null); }
        }, 20);
      });
    }
    return null;
  }

  /**
   * v5.0:盘上试下后台快速局面判读(worker 优先,失败时回退主线程同步计算)。
   * @returns {Promise<{scoreBlack:number, toMove:string, diag:object}|null>}
   */
  async function evalPositionAsync(opts) {
    const board = opts && opts.board;
    if (!board) return null;
    const toMove = (opts && opts.toMove) || "b";
    const renju = !!(opts && opts.renju);
    const nodeBudget = (opts && opts.nodeBudget) || 5000;
    const isStale = opts && typeof opts.isStale === "function" ? opts.isStale : null;
    if (workerState === "init" && workerInitPromise) {
      try {
        await Promise.race([
          workerInitPromise,
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      } catch (_) {}
    }
    if (workerState === "ready" && workerJobs > 0 && !hasLivePending()) restartWorker();
    const w = workerState === "ready" ? aiWorker : null;
    if (w) {
      return new Promise((resolve) => {
        const id = ++aiReqId;
        let settled = false;
        const finish = (res) => {
          if (settled) return;
          settled = true;
          aiPending.delete(id);
          resolve(res);
        };
        const aheadMs = queuedMs();
        aiPending.set(id, {
          timeMs: 400,
          isStale: isStale,
          resolve: (res) => finish(res && typeof res === "object" ? res : null),
          reject: () => finish(null),
        });
        try {
          w.postMessage({
            id: id,
            cmd: "evalPosition",
            board: board,
            toMove: toMove,
            renju: renju,
            nodeBudget: nodeBudget,
          });
          workerJobs++;
        } catch (_) {
          finish(null);
          return;
        }
        setTimeout(() => {
          if (settled) return;
          aiPending.delete(id);
          finish(null);
        }, aheadMs + 3000);
      });
    }
    if (C3 && typeof C3.evalPosition === "function") {
      return new Promise((resolve) => {
        setTimeout(() => {
          if (isStale && isStale()) { resolve(null); return; }
          try { resolve(C3.evalPosition(board, toMove, { renju: renju, nodeBudget: Math.min(nodeBudget, 3000) })); }
          catch (_) { resolve(null); }
        }, 15);
      });
    }
    return null;
  }

  /** Diagnostic hook for bug reports: state:jobs:fallbacks:restarts:kernel. */
  function diagnostics() {
    return workerState + ":jobs=" + workerJobs + ":fallbacks=" + syncFallbacks +
      ":restarts=" + workerRestarts + ":kernel=" + (kernel ? 1 : 0);
  }

  global.GobanEngine = {
    init, warmup, moveAsync, reviewSweepAsync, evalPositionAsync, moveSync, moveSyncSafe, restartWorker, diagnostics,
    state: () => workerState,
    kernel: () => kernel,
  };
  global.__gobanWorker = diagnostics;
})(typeof window !== "undefined" ? window : globalThis);
