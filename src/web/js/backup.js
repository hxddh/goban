/**
 * Whole-app backup: every stored key in one file, and back again.
 *
 * Until v1.31 the only way anything left this app was 棋谱 export, one game
 * at a time. Backing up 30 存档 meant 30 载入→导出 cycles, and 对局统计,
 * 每日打卡连胜 and 练习进度/错题本 had no exit at all — a reinstall or a new
 * machine started from zero.
 *
 * Pure over an injected storage object so it is testable without a DOM; the
 * app passes GobanHost.
 * @module backup
 */
(function (global) {
  /** Every key the app owns. Anything absent from storage is simply skipped. */
  const KEYS = [
    "goban.v11.settings",
    "goban.v12.save",
    "goban.v12.slots",
    "goban.v12.stats",
    "goban.v12.totals",
    "goban.v12.daily",
    "goban.v12.practice",
    "goban.v12.lang",
    "goban.v12.games",
    "goban.v12.match",
    "goban.v12.seen",
    "goban.v17.lost",
  ];

  const FORMAT = "goban-backup";
  /** Bump only for a breaking change to the envelope, not to the payloads. */
  const FORMAT_VERSION = 2;
  const GAMES = "goban.v12.games";
  /** 宿主一个文件最多 640 KB。超过这个字数,对局库的着法改用两个字一手(v17.2,格式 2);
   *  平常仍写格式 1,旧版也能恢复。 */
  const PLAIN_MAX = 600 * 1024;

  const packMoves = (h) => h.map((m) => (m.r * 15 + m.c).toString(36).padStart(2, "0")).join("");
  const unpackMoves = (s) => (s.match(/../g) || []).map((x) => { const v = parseInt(x, 36); return { r: Math.floor(v / 15), c: v % 15 }; });
  /** 对局库里每一局的着法与分支过一遍 f */
  function mapGames(raw, f) {
    return JSON.stringify(JSON.parse(raw).map((g) => Object.assign({}, g, {
      history: f(g.history),
      lines: (g.lines || []).map((l) => Object.assign({}, l, { moves: f(l.moves) })),
    })));
  }

  /**
   * @param {{storageGet:(k:string)=>string|null}} store
   * @returns {object} the envelope, ready for JSON.stringify
   */
  function build(store) {
    const data = {};
    for (const k of KEYS) {
      const v = store.storageGet(k);
      if (typeof v === "string" && v.length) data[k] = v;
    }
    return {
      format: FORMAT,
      formatVersion: 1,
      app: global.GOBAN_VERSION || "0.0.0",
      savedAt: Date.now(),
      data: data,
    };
  }

  function serialize(store) {
    const env = build(store), text = JSON.stringify(env, null, 2);
    if (text.length <= PLAIN_MAX || !env.data[GAMES]) return text;
    try { env.data[GAMES] = mapGames(env.data[GAMES], packMoves); } catch (_) { return text; } // 库里有坏条目:照原样
    env.formatVersion = 2;
    return JSON.stringify(env, null, 2);
  }

  /**
   * Validate without touching storage. Returns {ok, error, keys, app}.
   *
   * Deliberately strict about the envelope and deliberately lax about the
   * payloads: each module already parses its own key defensively (a corrupt
   * value yields an empty list, never a crash), so re-validating their shapes
   * here would just be a second place to keep in sync.
   */
  function inspect(text) {
    let obj;
    try {
      obj = JSON.parse(text);
    } catch (_) {
      return { ok: false, error: "parse" };
    }
    if (!obj || typeof obj !== "object" || obj.format !== FORMAT) {
      return { ok: false, error: "format" };
    }
    // v3.3:必须是正整数。此前 `!(v <= 1)` 放过了 null / "" / false / 0 / "1"(都 <= 1 为真)
    const v = obj.formatVersion;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) return { ok: false, error: "format" };
    if (v > FORMAT_VERSION) return { ok: false, error: "version" };
    if (!obj.data || typeof obj.data !== "object") return { ok: false, error: "format" };
    if (v === 2 && typeof obj.data[GAMES] === "string") {
      try { obj.data[GAMES] = mapGames(obj.data[GAMES], unpackMoves); } catch (_) { return { ok: false, error: "format" }; }
    }
    const keys = Object.keys(obj.data).filter(
      (k) => KEYS.indexOf(k) >= 0 && typeof obj.data[k] === "string"
    );
    if (!keys.length) return { ok: false, error: "empty" };
    return { ok: true, keys: keys, app: obj.app || "", savedAt: obj.savedAt || 0, obj: obj };
  }

  /**
   * Replace stored state with the backup's. Keys the file does not carry are
   * REMOVED, not left behind: a half-restored profile (someone else's 存档
   * beside your 统计) is worse than either state on its own.
   * @returns {{ok:boolean, error?:string, restored?:number}}
   */
  function restore(store, text) {
    const chk = inspect(text);
    if (!chk.ok) return chk;
    // v3.2.1:写入会失败(配额满)。此前不看返回值,写到一半也回 ok,重载后一半旧一半新。
    // 先记下原值;先全删(腾出空间)再写;任何一个写不进,原样放回。
    const before = {};
    for (const k of KEYS) before[k] = store.storageGet(k);
    for (const k of KEYS) store.storageRemove(k);
    let ok = true;
    for (const k of chk.keys) {
      if (store.storageSet(k, chk.obj.data[k]) === false) { ok = false; break; }
    }
    if (!ok) {
      for (const k of KEYS) store.storageRemove(k);
      for (const k of KEYS) if (typeof before[k] === "string") store.storageSet(k, before[k]);
      return { ok: false, error: "write" };
    }
    return { ok: true, restored: chk.keys.length };
  }

  function fileName(ts) {
    const d = new Date(typeof ts === "number" ? ts : Date.now());
    const p = (n) => String(n).padStart(2, "0");
    return (
      "goban-backup-" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + ".json"
    );
  }

  global.GobanBackup = { KEYS, FORMAT, FORMAT_VERSION, build, serialize, inspect, restore, fileName };
})(typeof window !== "undefined" ? window : globalThis);
