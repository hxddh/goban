/**
 * Web Worker tail: C3 engine dispatch.
 *
 * Normally this file is CONCATENATED after core.js + ai-util.js + kernel.js + net.js + ai3.js into a
 * Blob worker (see engine.js initWorker) — WKWebView cannot load worker
 * scripts through the zero:// custom-scheme handler, so classic
 * `new Worker(url)` + importScripts never worked in the packaged app.
 * The importScripts below only runs when this file is loaded standalone
 * (e.g. plain HTTP during development).
 */
/* global GobanAiUtil, GobanAi3, GobanTier */
if (!self.GobanAi3 && typeof importScripts === "function") {
  try {
    importScripts("core.js", "ai-util.js", "kernel.js", "net.js", "ai3.js");
  } catch (e) {
    self.postMessage({ type: "error", error: String(e && e.message ? e.message : e) });
  }
}

self.onmessage = function (ev) {
  const data = ev.data || {};
  const id = data.id;
  // health check: lets the app verify the worker actually booted
  if (data.ping) {
    self.postMessage({ pong: true, engines: !!(self.GobanAiUtil && self.GobanAi3 && self.GobanTier), kernel: !!(self.GobanAi3 && self.GobanAi3.kernel()) });
    return;
  }
  try {
    if (!self.GobanAi3 || typeof self.GobanAi3.aiMove !== "function") {
      self.postMessage({ id: id, error: "ai unavailable" });
      return;
    }
    if (data.cmd === "reviewSweep") {
      const scores = typeof self.GobanAi3.reviewSweep === "function"
        ? self.GobanAi3.reviewSweep(data.moves || [], { renju: !!data.renju, nodeBudget: data.nodeBudget || 2500 })
        : null;
      self.postMessage({ id: id, result: scores });
      return;
    }
    if (data.cmd === "turningPoint") {
      self.postMessage({ id: id, result: self.GobanAi3.turningPoint(data.moves || [], data.loser, { renju: !!data.renju }) });
      return;
    }
    if (data.cmd === "evalPosition") {
      const info = typeof self.GobanAi3.evalPosition === "function"
        ? self.GobanAi3.evalPosition(data.board, data.toMove || "b", { renju: !!data.renju, nodeBudget: data.nodeBudget || 5000 })
        : null;
      self.postMessage({ id: id, result: info });
      return;
    }
    const difficulty = data.difficulty || "normal";
    const think = data.think || "normal";
    let timeMs = data.timeMs;
    if (typeof timeMs !== "number") {
      if (difficulty === "extreme") {
        timeMs = think === "fast" ? 1250 : think === "deep" ? 4000 : 2500;
      } else if (difficulty === "hard") {
        timeMs = think === "fast" ? 800 : think === "deep" ? 3500 : 2000;
      } else if (difficulty === "normal") timeMs = 400;
      else timeMs = 240;
    }
    const engine = self.GobanTier ? self.GobanTier.engineFor(difficulty) : self.GobanAi3;
    const move = engine.aiMove({
      board: data.board,
      humanColor: data.humanColor,
      side: data.side,
      difficulty: difficulty,
      level: data.level,
      avoid: data.avoid,
      timeMs: timeMs,
      think: think,
      renju: !!data.renju,
      nodeBudget: data.nodeBudget,
      vary: data.nodeBudget ? false : undefined,
      fresh: !!data.nodeBudget,
    });
    self.postMessage({ id: id, move: move });
  } catch (err) {
    self.postMessage({
      id: id,
      error: String(err && err.message ? err.message : err),
    });
  }
};
