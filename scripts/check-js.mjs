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
import vm from "node:vm";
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

// ③ 跨模块导出属性校对 (v5.0):
// TypeScript 语义检查跳过 TS2339(属性不存在),v4.0 里 `Core.forbiddenReason` 就从那条缝漏了过去。
// 这里把每个 Goban* 模块放进隔离 vm 拿到真实导出键表,再扫描全部前端源码里的 `GobanX.prop` 与
// `const Alias = window.GobanX` → `Alias.prop` 引用,杜绝调到不存在的跨模块方法。
{
  function stripCommentsAndStrings(src) {
    let out = "", i = 0, n = src.length;
    while (i < n) {
      const c = src[i], nx = src[i + 1];
      if (c === "/" && nx === "/") {
        while (i < n && src[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (c === "/" && nx === "*") {
        out += "  "; i += 2;
        while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
          out += src[i] === "\n" ? "\n" : " "; i++;
        }
        if (i < n) { out += "  "; i += 2; }
        continue;
      }
      if (c === "'" || c === '"' || c === "`") {
        const q = c; out += " "; i++;
        while (i < n && src[i] !== q) {
          if (src[i] === "\\" && i + 1 < n) { out += "  "; i += 2; continue; }
          out += src[i] === "\n" ? "\n" : " "; i++;
        }
        if (i < n) { out += " "; i++; }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  const modCtx = { atob, console, Date, performance, Math, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error, JSON, Promise, setTimeout, clearTimeout, Int8Array, Int16Array, Int32Array, Uint8Array, Float32Array, Float64Array };
  modCtx.globalThis = modCtx;
  modCtx.window = modCtx;
  vm.createContext(modCtx);
  const SKIP_VM = new Set(["app.js", "ai-worker.js"]);
  const loadOrder = ["version.js", "i18n.js", "core.js", "sgf.js", "ai-util.js", "kernel.js", "net.js", "ai3.js", "host.js", "state.js", "session.js", "bake.js", "draw.js", "ui.js", "sgfio.js", "engine.js", "swap2.js", "audio.js", "archive.js", "backup.js", "review.js", "stats.js", "practice.js"];
  for (const name of loadOrder) {
    if (SKIP_VM.has(name)) continue;
    const fp = path.join(webDir, name);
    if (!fs.existsSync(fp)) continue;
    vm.runInContext(fs.readFileSync(fp, "utf8"), modCtx, { filename: name });
  }
  const exportKeys = new Map();
  for (const k of Object.keys(modCtx)) {
    if (/^Goban[A-Z]/.test(k) && modCtx[k] && typeof modCtx[k] === "object") {
      exportKeys.set(k, new Set(Object.keys(modCtx[k])));
    }
  }
  const PROTO_PROPS = new Set(["toString", "valueOf", "hasOwnProperty", "constructor"]);
  let propErrors = 0;
  let checkedRefs = 0;
  for (const fp of webFiles) {
    const raw = fs.readFileSync(fp, "utf8");
    const clean = stripCommentsAndStrings(raw);
    const aliases = new Map();
    for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$]\w*)\s*=\s*(?:window|global|globalThis|self)\.(Goban[A-Z]\w*)(?:\s*\|\|\s*(?:window|global|globalThis|self)\.Goban[A-Z]\w*)*\s*;/g)) {
      if (exportKeys.has(m[2])) aliases.set(m[1], m[2]);
    }
    const lineOf = (idx) => clean.slice(0, idx).split("\n").length;
    // Check direct GobanX.prop
    for (const m of clean.matchAll(/\b(Goban[A-Z]\w*)\.([A-Za-z_$]\w*)/g)) {
      const mod = m[1], prop = m[2];
      const keys = exportKeys.get(mod);
      if (!keys || PROTO_PROPS.has(prop)) continue;
      checkedRefs++;
      if (!keys.has(prop)) {
        propErrors++; failed++;
        console.error("✗ " + rel(fp) + ":" + lineOf(m.index) + " unknown export " + mod + "." + prop);
      }
    }
    // Check Alias.prop (only when Alias is not redeclared locally as a parameter/var shadowing the module)
    for (const [alias, mod] of aliases.entries()) {
      const keys = exportKeys.get(mod);
      if (!keys) continue;
      const re = new RegExp("(?<![.$\\w])" + alias + "\\.([A-Za-z_$]\\w*)", "g");
      for (const m of clean.matchAll(re)) {
        const prop = m[1];
        if (PROTO_PROPS.has(prop)) continue;
        checkedRefs++;
        if (!keys.has(prop)) {
          propErrors++; failed++;
          console.error("✗ " + rel(fp) + ":" + lineOf(m.index) + " unknown export " + alias + "." + prop + " (" + mod + ")");
        }
      }
    }
  }
  console.log((propErrors ? "✗" : "✓") + " module exports (" + exportKeys.size + " modules, " + checkedRefs + " refs): " + (propErrors ? propErrors + " unknown" : "ok"));
}

if (failed) {
  console.error("\ncheck-js: " + failed + " problem(s)");
  process.exit(1);
}
