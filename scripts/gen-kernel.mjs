/**
 * kernel.wasm → src/web/js/kernel.js。由 scripts/build-kernel.sh 调用。
 * 带 --check 时不写文件,只比对。
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "src/web/js/kernel.js");
const wasm = [2, 3].map((i) => fs.readFileSync(process.argv[i]));
const js = `/* 由 scripts/build-kernel.sh 从 src/engine/kernel.c 生成,不要手改 */
/**
 * 搜索内核(WebAssembly,带 SIMD 的 ${wasm[0].length} 字节、不带的 ${wasm[1].length} 字节)。只进后台线程的那一包:GobanKernel() 编好就给出导出表,
 * 环境不支持(没有 WebAssembly、或页面策略不许编译)返回 null,ai3.js 就用自己的 JS 版。
 */
(function (global) {
  const B64 = [
    "${wasm[0].toString("base64")}",
    "${wasm[1].toString("base64")}",
  ];
  global.GobanKernel = function () {
    const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
    for (const b of B64) {
      try {
        const bin = atob(b), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { now: now } }).exports;
      } catch (_) { /* 不认 SIMD 就试不带的那份 */ }
    }
    return null;
  };
})(typeof window !== "undefined" ? window : globalThis);
`;
if (process.argv[4] === "--check") {
  const same = fs.readFileSync(out, "utf8") === js;
  console.log(same ? "✓ kernel.js 与 kernel.c 一致" : "✗ kernel.js 与 kernel.c 不一致:重跑 scripts/build-kernel.sh");
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(out, js);
console.log("wrote " + path.relative(root, out) + "(" + wasm.map((w) => w.length).join(" + ") + " 字节)");
