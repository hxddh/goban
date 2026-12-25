/*
 * 在真实的网页环境里问应用三件事:后台线程起没起来、搜索内核(WebAssembly)编没编出来、
 * 用它走一手对不对。scripts/webview-mac.swift 与 webview-win.mjs 共用;函数体,返回 JSON 字符串。
 */
const t0 = Date.now();
while (Date.now() - t0 < 15000 && (!window.GobanEngine || window.GobanEngine.state() === "init")) await new Promise((r) => setTimeout(r, 50));
const E = window.GobanEngine;
const board = window.GobanCore.emptyBoard();
[[7, 7, "b"], [6, 8, "w"], [8, 6, "b"], [6, 6, "w"], [7, 5, "b"], [9, 7, "w"], [8, 5, "b"], [6, 5, "w"], [6, 4, "b"]].forEach((m) => { board[m[0]][m[1]] = m[2]; });
const t1 = performance.now();
const move = await E.moveAsync({ board: board, side: "w", difficulty: "normal", renju: false });
return JSON.stringify({ worker: E.diagnostics(), kernel: E.kernel(), legal: !!move && !board[move.r][move.c], ms: Math.round(performance.now() - t1), ua: navigator.userAgent });
