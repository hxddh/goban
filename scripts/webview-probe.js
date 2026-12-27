/*
 * 在真实的网页环境里问应用三件事:后台线程起没起来、搜索内核(WebAssembly)编没编出来、
 * 用它走一手对不对、枫木和桌面的图片加载没加载出来(v15.0)。最后落一子,留给两个脚本截图。scripts/webview-mac.swift 与 webview-win.mjs 共用;函数体,返回 JSON 字符串。
 */
const t0 = Date.now();
while (Date.now() - t0 < 15000 && (!window.GobanEngine || window.GobanEngine.state() === "init")) await new Promise((r) => setTimeout(r, 50));
const E = window.GobanEngine;
const board = window.GobanCore.emptyBoard();
[[7, 7, "b"], [6, 8, "w"], [8, 6, "b"], [6, 6, "w"], [7, 5, "b"], [9, 7, "w"], [8, 5, "b"], [6, 5, "w"], [6, 4, "b"]].forEach((m) => { board[m[0]][m[1]] = m[2]; });
const t1 = performance.now();
const move = await E.moveAsync({ board: board, side: "w", difficulty: "normal", renju: false });
const ms = Math.round(performance.now() - t1);
const images = [];
for (const id of ["slab", "surface"]) {
  const m = getComputedStyle(document.getElementById(id)).backgroundImage.match(/url\("?([^")]+)"?\)/), img = new Image();
  const ok = m && await new Promise((r) => { img.onload = () => r(img.naturalWidth > 0); img.onerror = () => r(false); img.src = m[1]; });
  images.push(id + ":" + (ok ? img.naturalWidth : "没有"));
}
const cv = document.getElementById("board"), q = cv.getBoundingClientRect();
cv.dispatchEvent(new MouseEvent("click", { clientX: q.left + q.width / 2, clientY: q.top + q.height / 2, bubbles: true }));
await new Promise((r) => setTimeout(r, 4000));
return JSON.stringify({ worker: E.diagnostics(), kernel: E.kernel(), legal: !!move && !board[move.r][move.c], images: images.every((x) => /:\d+$/.test(x)), imageList: images, ms: ms, ua: navigator.userAgent });
