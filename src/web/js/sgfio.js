/**
 * SGF export side split out of app.js (v1.28): build / copy / save-dialog /
 * download, plus the browser fallbacks when the native host is absent.
 *
 * Only the export half lives here, and deliberately so: it merely READS the
 * finished game (history + a little metadata) and talks to the host. Import
 * stays in app.js because it rewrites the whole session — board, turn, clock,
 * swap2 phase, worker generation — and hauling that across a module boundary
 * would relocate the coupling, not remove it.
 * @module sgfio
 */
(function (global) {
  const t = (k, p) => (global.GobanI18n ? global.GobanI18n.t(k, p) : k);
  const Sgf = global.GobanSgf;
  const Host = global.GobanHost;

  /** deps: { getGame(): {history,result,mode,humanColor,originalStartedAt,ruleSet}, toast(msg) } */
  let deps = null;
  function init(d) { deps = d; }

  function buildSgf() {
    const g = deps.getGame();
    return Sgf.buildSgf({
      history: g.history,
      result: g.result,
      mode: g.mode,
      humanColor: g.humanColor,
      originalStartedAt: g.originalStartedAt,
      ruleSet: g.ruleSet,
    });
  }

  function fileName() {
    return Sgf.fileNameFromDate(deps.getGame().originalStartedAt);
  }

  function downloadBlob(text, name, mime) {
    const blob = new Blob([text], { type: mime || "application/x-go-sgf" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function copyText(sgf) { await Host.writeClipboard(sgf); }

  function hosted() {
    return Host.hasZero() && typeof global.zero.invoke === "function";
  }

  /**
   * v3.3:把一段文本存成文件,并**如实**说出结果 —— 此前宿主里出任何错(包括宿主拒收超过
   * 640 KB 的 FileTooLarge、磁盘写不进)都被吞掉,悄悄改走 Blob 下载:WKWebView 里那条路什么
   * 都不会发生,却照样弹「已导出」;备份那边更糟,用户在保存框里点了取消也弹「备份完成」。
   *   saved       宿主里写进了用户选的路径
   *   downloaded  浏览器里交给了下载
   *   clipboard   浏览器下载不了,退到剪贴板(o.clipboard === false 时不退)
   *   cancelled   用户在保存框里取消了 —— 什么也不说
   *   failed      失败;tooLarge 表示宿主因为超过上限拒收
   * 宿主里失败**不**降级成 Blob 下载:那条路在应用里走不通,降级只是把失败藏起来。
   * @param {string} text
   * @param {string} name
   * @param {{title?:string, mime?:string, clipboard?:boolean, recent?:boolean}} [o]
   */
  async function saveText(text, name, o) {
    const opt = o || {};
    if (hosted()) {
      let path;
      try {
        path = await Host.saveFileDialog({ title: opt.title || t("export.title"), defaultName: name });
      } catch (e) {
        return { status: "failed", error: e, tooLarge: false };
      }
      if (path == null || path === "") return { status: "cancelled" };
      try {
        await Host.writeTextFile(path, text);
      } catch (e) {
        return { status: "failed", error: e, tooLarge: Host.isTooLarge(e) };
      }
      if (opt.recent) await Host.addRecentDocument(path);
      return { status: "saved", path: path };
    }
    try {
      downloadBlob(text, name, opt.mime);
      return { status: "downloaded" };
    } catch (e) {
      if (opt.clipboard === false) return { status: "failed", error: e, tooLarge: false };
      try { await copyText(text); return { status: "clipboard" }; }
      catch (e2) { return { status: "failed", error: e2, tooLarge: false }; }
    }
  }

  /** 失败原因(拼进 export.fail / backup.fail 的 {why}):太大,或写不进去 */
  function failWhy(r) {
    return r && r.tooLarge ? t("file.why.tooBig") : r && r.error ? t("file.why.write") : "";
  }

  /** SGF: native save dialog when hosted; Blob download in a plain browser; clipboard as the last resort. */
  async function exportString(sgf, name) {
    const toast = deps.toast;
    const r = await saveText(sgf, name, { title: t("export.title"), mime: "application/x-go-sgf", recent: true });
    if (r.status === "saved") {
      const act = r.path ? { label: t("export.reveal"), onClick: () => Host.revealPath(r.path) } : null;
      toast(t("export.done", { name: name }), act);
    } else if (r.status === "downloaded") toast(t("export.done", { name: name }));
    else if (r.status === "clipboard") toast(t("export.toClipboard"));
    else if (r.status === "failed") {
      const why = failWhy(r);
      toast(t("export.fail", { why: why }));
    }
    return r;
  }

  async function download() {
    if (!deps.getGame().history.length) return;
    await exportString(buildSgf(), fileName());
  }

  global.GobanSgfIo = { init, buildSgf, fileName, exportString, saveText, failWhy, copyText, download };
})(typeof window !== "undefined" ? window : globalThis);
