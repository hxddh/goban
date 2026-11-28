#!/usr/bin/env node
/*
 * v3.3:前端静态闸门。CI 里 test-game.mjs 之前先跑这个。
 *
 * 为什么不直接 `tsc --checkJs`:这套 IIFE + 全局挂载的代码没有类型标注,实测 tsc 5.9
 * 报 113 条,几乎全是推断出来的假阳性(TS2339 属性不存在 92 条、对象字面量被当只读、
 * 字面量联合类型「比较无交集」……)。闸门要的是零假阳性,所以只留两层:
 *   ① 语法:每个 src/web/js/*.js 与 scripts/*.mjs 过一遍 `node --check`。
 *   ② 名字:用 TypeScript 的语义诊断,但**只收**下面这几类 —— 拼错的标识符、TDZ、
 *      多个 <script> 顶层 let/const 撞名。这几类在浏览器里就是运行期 ReferenceError /
 *      SyntaxError,不会是推断误报。
 * TypeScript 找不到时 ② 跳过并提示;REQUIRE_TS=1(CI)时找不到就失败,免得闸门空转。
 *
 * src/web/js/worker-src.js 是 gen-worker-src.mjs 生成的(gitignore),不查。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GENERATED = new Set(["worker-src.js"]);

const webDir = path.join(root, "src/web/js");
const webFiles = fs
  .readdirSync(webDir)
  .filter((f) => f.endsWith(".js") && !GENERATED.has(f))
  .sort()
  .map((f) => path.join(webDir, f));
const scriptFiles = fs
  .readdirSync(path.join(root, "scripts"))
  .filter((f) => f.endsWith(".mjs"))
  .sort()
  .map((f) => path.join(root, "scripts", f));

let failed = 0;
const rel = (f) => path.relative(root, f).split(path.sep).join("/");

// ① 语法
for (const f of [...webFiles, ...scriptFiles]) {
  try {
    execFileSync(process.execPath, ["--check", f], { stdio: "pipe" });
  } catch (e) {
    failed++;
    console.error("✗ syntax " + rel(f) + "\n" + String(e.stderr || e.message).trim());
  }
}
console.log((failed ? "✗" : "✓") + " node --check: " + (webFiles.length + scriptFiles.length) + " files");

// ② 名字
// 2304 Cannot find name · 2552 Cannot find name, did you mean · 2448/2449/2450 used before
// declaration · 2451 Cannot redeclare block-scoped variable(两个脚本顶层撞名)
const NAME_CODES = new Set([2304, 2552, 2448, 2449, 2450, 2451]);

async function loadTs() {
  const tries = [process.env.TYPESCRIPT_MODULE, "typescript"].filter(Boolean);
  for (const t of tries) {
    try {
      if (t.includes("/") || t.includes("\\")) return (await import(pathToFileURL(t).href)).default;
      return createRequire(path.join(root, "package.json"))(t);
    } catch (_) {}
  }
  return null;
}

const ts = await loadTs();
if (!ts) {
  if (process.env.REQUIRE_TS === "1") {
    failed++;
    console.error("✗ REQUIRE_TS=1 but typescript is not installed (npm install --no-save typescript@<exact>)");
  } else {
    console.log("- identifier check skipped: typescript not installed (set REQUIRE_TS=1 to make this fatal)");
  }
} else {
  const program = ts.createProgram(webFiles, {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    strict: false,
    noImplicitAny: false,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    // dom 给页面脚本;webworker.importscripts 只补 ai-worker.js 的 importScripts,
    // 整个 webworker lib 会和 dom 打架
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts", "lib.webworker.importscripts.d.ts"],
    types: [],
  });
  const diags = [
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics().filter((d) => NAME_CODES.has(d.code)),
  ].filter((d) => !d.file || webFiles.includes(path.resolve(d.file.fileName)));
  for (const d of diags) {
    failed++;
    const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n");
    if (d.file && d.start != null) {
      const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
      console.error("✗ " + rel(path.resolve(d.file.fileName)) + ":" + (line + 1) + ":" + (character + 1) + " TS" + d.code + " " + msg);
    } else {
      console.error("✗ TS" + d.code + " " + msg);
    }
  }
  console.log((diags.length ? "✗" : "✓") + " identifiers (typescript " + ts.version + "): " + webFiles.length + " files");
}

if (failed) {
  console.error("\ncheck-js: " + failed + " problem(s)");
  process.exit(1);
}
