/**
 * Host port: Native SDK bridge + localStorage (no game rules).
 */
(function (global) {
  function hasZero() {
    return typeof global.zero === "object" && global.zero != null;
  }

  function bytesToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToString(b64) {
    // v3.3:宿主把空文件读成 "",atob("") 就是 "";null 也当空,别变成字面的 "null"
    const raw = b64 == null ? "" : typeof b64 === "string" ? b64 : String(b64);
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function writeTextFile(path, text) {
    if (!hasZero()) throw new Error("no bridge");
    await global.zero.invoke("goban.writeTextFile", {
      path: path,
      b64: bytesToBase64(text),
    });
  }

  /** Host refused because the file is over the 640 KB cap (v3.2.1: refused, never truncated). */
  function isTooLarge(e) {
    return /FileTooLarge/.test(String((e && (e.message || e.code)) || e || ""));
  }

  async function readTextFile(path) {
    if (!hasZero()) throw new Error("no bridge");
    const b64 = await global.zero.invoke("goban.readTextFile", { path: path });
    return base64ToString(b64);
  }

  /*
   * v3.2.1:对话框走我们自己的宿主处理器(goban.saveDialog / openDialog),不再走 SDK 的
   * zero.dialogs。宿主只允许读写**对话框选过、或拖进窗口**的路径 —— 走 SDK 的对话框,宿主
   * 看不见用户选了什么,随后的读写就会被拒。
   */
  async function saveFileDialog(options) {
    if (!hasZero() || typeof global.zero.invoke !== "function") return null;
    const o = options || {};
    return global.zero.invoke("goban.saveDialog", { title: o.title || "", defaultName: o.defaultName || "" });
  }

  async function openFileDialog(options) {
    if (!hasZero() || typeof global.zero.invoke !== "function") return null;
    const o = options || {};
    return global.zero.invoke("goban.openDialog", { title: o.title || "" });
  }

  /**
   * v3.3 · 按窗口设配色(SDK 0.11.1 setWindowColorScheme):夜盘时标题栏 / 红绿灯一带跟着变暗。
   * scheme: "dark" | "light" | "system"。浏览器里、旧宿主、Windows 都是空操作,出错一律吞掉。
   */
  async function setWindowColorScheme(scheme) {
    if (!hasZero() || typeof global.zero.invoke !== "function") return;
    try {
      await global.zero.invoke("goban.windowColorScheme", { scheme: String(scheme) });
    } catch (_) {}
  }

  async function revealPath(path) {
    if (!hasZero() || !global.zero.os || !global.zero.os.revealPath) return;
    try {
      await global.zero.os.revealPath(path);
    } catch (_) {}
  }

  async function addRecentDocument(path) {
    if (!hasZero() || !global.zero.os || !global.zero.os.addRecentDocument) return;
    try {
      await global.zero.os.addRecentDocument(path);
    } catch (_) {}
  }

  async function writeClipboard(text) {
    if (hasZero() && global.zero.clipboard && global.zero.clipboard.writeText) {
      await global.zero.clipboard.writeText(text);
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try {
      if (!document.execCommand("copy")) throw new Error("copy failed");
    } finally {
      document.body.removeChild(ta);
    }
  }

  async function readClipboard() {
    if (hasZero() && global.zero.clipboard && global.zero.clipboard.readText) {
      const t = await global.zero.clipboard.readText();
      return t == null ? "" : String(t);
    }
    if (navigator.clipboard && navigator.clipboard.readText) {
      return await navigator.clipboard.readText();
    }
    throw new Error("clipboard read unavailable");
  }

  function storageGet(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (_) {
      return false;
    }
  }

  function storageRemove(key) {
    try {
      localStorage.removeItem(key);
    } catch (_) {}
  }

  function onDropFiles(handler) {
    if (!hasZero() || typeof global.zero.on !== "function") return function () {};
    try {
      return global.zero.on("drop:files", handler);
    } catch (_) {
      return function () {};
    }
  }

  function onAppLifecycle(handlers) {
    if (!hasZero() || typeof global.zero.on !== "function") return;
    try {
      if (handlers.deactivate) global.zero.on("app:deactivate", handlers.deactivate);
      if (handlers.activate) global.zero.on("app:activate", handlers.activate);
      if (handlers.shortcut) global.zero.on("shortcut", handlers.shortcut);
    } catch (_) {}
  }

  /** Normalize openFile / drop path lists to string paths. */
  function normalizePaths(input) {
    if (!input) return [];
    const arr = Array.isArray(input) ? input : [input];
    return arr
      .map((p) => {
        if (typeof p === "string") return p;
        if (p && typeof p.path === "string") return p.path;
        if (p && typeof p === "object" && typeof p.toString === "function") {
          const s = p.toString();
          return s && s !== "[object Object]" ? s : "";
        }
        return "";
      })
      .filter(Boolean);
  }

  /**
   * v2.1 · macOS 隐藏标题栏:红绿灯压在我们自己的顶栏上。问宿主压了多少(全屏、标准标题栏、
   * Windows、浏览器里都是 0),据此给 <html> 挂 .mac-inset 并写 --inset-top / --inset-left;
   * 顶栏空白处按下就把这次按下交给系统去拖窗口(双击照系统偏好缩放)。
   */
  function initTitlebar() {
    if (!hasZero() || typeof global.zero.invoke !== "function") return;
    const root = document.documentElement;
    let pending = 0;
    let last = "0/0";
    async function sync() {
      let c = null;
      try {
        c = await global.zero.invoke("goban.windowChrome", {});
        if (typeof c === "string") c = JSON.parse(c);
      } catch (_) {
        c = null;
      }
      const top = c && c.top > 0 ? Math.round(c.top) : 0;
      const left = top > 0 ? Math.round(c.left || 0) : 0;
      const key = top + "/" + left;
      if (key === last) return;
      last = key;
      root.classList.toggle("mac-inset", top > 0);
      root.style.setProperty("--inset-top", top + "px");
      root.style.setProperty("--inset-left", left + "px");
      // 顶栏高度变了,棋盘与坞要重排(它们只在 resize 时量)
      global.dispatchEvent(new Event("resize"));
    }
    function later() {
      // 进出全屏有动画,结束时几何才定:立刻量一次,动画后再量一次。
      clearTimeout(pending);
      sync();
      pending = setTimeout(sync, 700);
    }
    global.addEventListener("resize", later);
    sync();

    const app = document.getElementById("app");
    if (!app) return;
    app.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || !root.classList.contains("mac-inset")) return;
      // v9.0.1:顶栏可能在棋盘右边那一列,窗口顶上一条空桌面也要拖得动;棋盘上永远是下棋
      const top = parseFloat(root.style.getPropertyValue("--inset-top")) || 0;
      if (!e.target.closest(".chrome") && !(e.target.closest("#stage, #dock") && e.clientY <= top)) return;
      if (e.target.closest("#board-wrap, #timeline-row")) return;
      if (e.target.closest("button, a, input, select, textarea, [role=button]")) return;
      e.preventDefault();
      global.zero.invoke("goban.windowDrag", {}).catch(() => {});
    });
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initTitlebar);
    else initTitlebar();
  }

  global.GobanHost = {
    hasZero,
    bytesToBase64,
    writeTextFile,
    readTextFile,
    isTooLarge,
    saveFileDialog,
    openFileDialog,
    setWindowColorScheme,
    revealPath,
    addRecentDocument,
    writeClipboard,
    readClipboard,
    storageGet,
    storageSet,
    storageRemove,
    onDropFiles,
    onAppLifecycle,
    normalizePaths,
  };
})(typeof window !== "undefined" ? window : globalThis);
