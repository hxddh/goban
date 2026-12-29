/**
 * Presentation helpers split out of app.js (v1.28): toasts, duration/time
 * formatting, modal focus handling, the move list and the swap2 prompt bar.
 *
 * Only pieces with a genuinely clean seam live here — each one either touches
 * nothing but the DOM, or reads game state through the plain arguments it is
 * given. The session-wide transitions (import, snapshot restore, the swap2
 * state machine) stay in app.js on purpose: they mutate a dozen module
 * variables at once, so moving them would relocate the coupling rather than
 * reduce it, and this refactor exists to make later changes safer, not to
 * make one file shorter.
 * @module ui
 */
(function (global) {
  const t = (k, p) => (global.GobanI18n ? global.GobanI18n.t(k, p) : k);

  let toastTimer = 0, toastGone = null;
  function hideToast() {
    const el = document.getElementById("toast");
    clearTimeout(toastTimer);
    if (el) el.classList.remove("show");
    const f = toastGone; toastGone = null;
    if (f) f();
  }
  /** action.back:「撤销」那一条 —— 摆在棋盘外面,留得久一点;onGone 在它消失(或被别的话顶掉)时叫一声 */
  function toast(msg, action) {
    const el = document.getElementById("toast");
    if (!el) return;
    const act = action && action.label && typeof action.onClick === "function" ? action : null;
    const gone = toastGone; toastGone = null;
    if (gone) gone();
    el.textContent = "";
    el.classList.toggle("has-action", !!act);
    el.classList.toggle("back", !!(act && act.back));
    if (!act) {
      el.textContent = msg;
    } else {
      const span = document.createElement("span");
      span.textContent = msg;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toast-act";
      btn.textContent = act.label;
      btn.onclick = () => {
        hideToast();
        try { act.onClick(); } catch (_) {}
      };
      toastGone = act.onGone || null;
      el.appendChild(span);
      el.appendChild(btn);
    }
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, act && act.back ? 6000 : act ? 4200 : 2200);
  }

  function formatDuration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    const ss = s % 60;
    const h = Math.floor(m / 60);
    if (h > 0) {
      return h + ":" + String(m % 60).padStart(2, "0") + ":" + String(ss).padStart(2, "0");
    }
    return String(m).padStart(2, "0") + ":" + String(ss).padStart(2, "0");
  }

  function modalFocusables(modal) {
    if (!modal) return [];
    return Array.from(
      modal.querySelectorAll(
        'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((el) => {
      if (el.closest("[hidden]")) return false;
      const s = window.getComputedStyle(el);
      return s.display !== "none" && s.visibility !== "hidden";
    });
  }

  /** Keep Tab inside the topmost open dialog (confirm has its own 2-button cycle). */
  function trapModalTab(ev, modal) {
    if (ev.key !== "Tab" || !modal) return false;
    const list = modalFocusables(modal);
    if (!list.length) return false;
    ev.preventDefault();
    const i = list.indexOf(document.activeElement);
    let next;
    if (ev.shiftKey) next = i <= 0 ? list[list.length - 1] : list[i - 1];
    else next = i < 0 || i >= list.length - 1 ? list[0] : list[i + 1];
    next.focus();
    return true;
  }

  function hideSwap2Bar(appEl) {
    if (typeof document === "undefined") return;
    const bar = document.getElementById("swap2-bar");
    if (bar) bar.hidden = true;
    if (appEl) appEl.classList.remove("swap2-on");
  }

  /** `swap2` is the live phase object (or null); `placed` = stones laid so far. */
  function renderSwap2Bar(appEl, swap2, placed, vsAi) {
    if (typeof document === "undefined") return;
    const bar = document.getElementById("swap2-bar");
    const msg = document.getElementById("swap2-msg");
    const btns = document.getElementById("swap2-btns");
    if (!bar || !msg || !btns) return;
    if (!swap2) {
      bar.hidden = true;
      if (appEl) appEl.classList.remove("swap2-on");
      return;
    }
    if (appEl) appEl.classList.add("swap2-on");
    // v3.3:人机下可能是电脑布子(swap2.lead === "ai"):它布 3 子时只说「在布」,玩家加两手后
    // 由它挑边,那一刻没有按钮;反过来玩家布 3 子后轮到电脑在 p2choose 挑边,同样没有按钮
    const aiLead = vsAi && swap2.lead === "ai";
    if (swap2.phase === "place" || swap2.phase === "place2") {
      const target = swap2.phase === "place" ? 3 : 5;
      btns.innerHTML = "";
      // v2.0:swap2 的说明只在这里说一次(此前顶栏、对阵行、toast 各说一遍,toast 还压着这条)
      const key = aiLead
        ? (swap2.phase === "place" ? "swap2.aiPlacing" : "swap2.placeAdd")
        : vsAi && swap2.phase === "place2"
          ? "swap2.aiPlacingAdd"
          : vsAi && swap2.phase === "place" ? "swap2.placeAi" : "swap2.place";
      phrases(msg, t(key, { n: placed + 1, total: target }));
      bar.hidden = false;
      return;
    }
    let items;
    if (swap2.phase === "p2choose") {
      if (vsAi && !aiLead) {
        phrases(msg, t("swap2.aiChoosingP2"));
        items = [];
      } else {
        phrases(msg, t(aiLead ? "swap2.p2chooseAi" : "swap2.p2choose"));
        items = [["black", t("swap2.takeBlack")], ["white", t("swap2.takeWhite")], ["add2", t("swap2.add2")]];
      }
    } else if (aiLead) { // p1choose,电脑挑
      phrases(msg, t("swap2.aiChoosing"));
      items = [];
    } else { // p1choose
      phrases(msg, t("swap2.p1choose"));
      items = [["black", t("swap2.takeBlack")], ["white", t("swap2.takeWhite")]];
    }
    btns.innerHTML = "";
    for (const it of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "swap2-btn";
      b.dataset.kind = it[0];
      b.textContent = it[1];
      btns.appendChild(b);
    }
    bar.hidden = false;
  }

  /** 「甲 · 乙」拆成几段放进 el(v15.1):横排照旧连着读,窄栏里 CSS 让一段占一行。textContent 不变 */
  function phrases(el, text) {
    if (el.textContent === text && (el.firstElementChild || !text)) return;
    el.textContent = "";
    String(text).split(" · ").forEach((part, i) => {
      if (i) { const dot = document.createElement("span"); dot.className = "ph-dot"; dot.textContent = " · "; el.append(dot); }
      const s = document.createElement("span"); s.className = "ph"; s.textContent = part; el.append(s);
    });
  }

  /** 窄栏里的一句话(v17.4):只在意群之间换行 —— 中文不分词,整句不断行会溢出,随处断又会掉下单独一个字 */
  function clauses(el, text) {
    el.textContent = "";
    String(text).split(/(?<=[，；。])|(?=从红圈|从这里|那一手|抢到|赢下来|冲出|形成|靠连续|(?<!靠)连续|和冲四|更守|更好|看解释|可?试下|但看|(?<!—)可以|直接|走出|双三|是对手|成五点|成五（|——|别的下法|局面)/).forEach((part, i) => {
      if (i) el.append(document.createElement("wbr"));
      el.append(part);
    });
  }

  /** 「从第 20 手重下」窄了只在「手」后面换行 */
  function retryLabel(el, text) {
    if (el.textContent === text) return;
    const m = /^(.*\u624b)(.+)$/.exec(text);
    if (!m) { el.textContent = text; return; }
    const at = document.createElement("span");
    at.style.whiteSpace = "nowrap"; at.textContent = m[1];
    el.replaceChildren(at, document.createElement("wbr"), m[2]);
  }

  global.GobanUi = {
    hideToast,
    phrases,
    clauses,
    retryLabel,
    toast,
    formatDuration,
    modalFocusables,
    trapModalTab,
    hideSwap2Bar,
    renderSwap2Bar,
  };
})(typeof window !== "undefined" ? window : globalThis);
