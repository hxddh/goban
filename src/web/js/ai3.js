/**
 * C3 — 棋型引擎(v1.65)。
 *
 * C2 的叶子评估数的是「五格窗口里有几颗子」:便宜,但**看不见形状**——一个冲四加活三
 * 与两个互不相干的三,在窗口计数里可以是同一个分数。组合只能靠搜索去撞,而 5 秒里撞不到
 * 那么深:v1.64 实测极档(5 s)对难档(2 s)Elo −73、p = 0.133,加时间换不来棋力。
 *
 * C3 换掉的正是这一层:
 *
 *   棋型   每个空点、每个方向,把两侧各 4 格编成一个三进制码(空 / 己 / 挡),查一张预计算
 *          的表,得到「己方落在这里、这一方向上」的棋型:五 / 活四 / 冲四 / 活三 / 眠三 /
 *          活二 / 眠二 / 活一 / 眠一 / 死。表只有 3^8 = 6561 项,启动时递归算一次。
 *   组合   四个方向合成一个点的「组合型」:五、活四(含同线双四)、四三、冲四+、冲四、
 *          双三、活三+、活三、眠三+、双二、眠三、活二。它直接回答「这一手之后我有什么」。
 *   增量   落子只影响穿过它的 4 条线上、两侧各 4 格的空点(至多 32 个),每个只重算一个
 *          方向。各组合型的点数随之增减,于是「对手有没有成五点 / 活四点 / 四三点」是 O(1)。
 *   剪枝   对手有成五点 → 只剩那一手;对手有活四点(即有活三)→ 只看己方冲四与对手的
 *          成四点(活三的每一个防点都在其中);对手有四三点 → 再放宽到对手的成三点。
 *          在被逼的线上,树窄到几乎一条线,所以同样的时间里算得深得多。
 *   杀     原生 VCF:只走冲四,对手唯一的挡点就是下一层;根上先查己方 VCF,再用对手的
 *          VCF 过滤候选(找不到不被连四杀的手时,退回搜索的结果)。
 *
 * 规则:连珠档下黑的禁手点在搜索里一律视为走不了(v3.1,forb[]);v3.3 起这份标记在整棵
 *      搜索树里与裁判一致(非共轴的递归双三也跟着翻,见 susList / fbAt)。根上再验一次、连杀
 *      的第一手须合法,出口的 GobanAiUtil.legalizeRenju 仍兜底(test-game 断言它不再被用到)。
 * 开局 ≤ 2 子时交给 GobanAiUtil.bookMove。
 * @module ai3
 */
(function (global) {
  const Core = global.GobanCore;
  const Util = global.GobanAiUtil || global.GobanAi;
  const nowMs = () =>
    typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();

  const SZ = 15;
  const N = SZ * SZ;
  const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

  // --- 单方向棋型 ------------------------------------------------------------
  const DEAD = 0, B1 = 1, F1 = 2, B2 = 3, F2 = 4, B3 = 5, F3 = 6, B4 = 7, F4 = 8, FIVE = 9;

  /**
   * PAT[code]:中心为己方时,这一方向上的棋型。code 是两侧 8 格的三进制编码,
   * 位序 −4…−1、+1…+4,数字 0 空、1 己、2 挡(对方或盘外)。
   * 定义是递归的,只看穿过中心的五:
   *   五   穿过中心的某个五格全是己
   *   活四 有 ≥2 个空点,各自一落就成穿过中心的五(同线双四也算)
   *   冲四 恰有 1 个
   *   活三 / 眠三 有空点,一落成活四 / 冲四;二、一 依此类推
   */
  const PAT = new Uint8Array(6561);
  (function buildPatterns() {
    const memo = new Int8Array(6561).fill(-1);
    const line = new Int8Array(9);
    const pow3 = [1, 3, 9, 27, 81, 243, 729, 2187];
    const codeOf = () => {
      let code = 0, k = 0;
      for (let i = 0; i < 9; i++) { if (i === 4) continue; code += line[i] * pow3[k++]; }
      return code;
    };
    const fiveThroughCenter = () => {
      for (let s = 0; s <= 4; s++) {
        let ok = true;
        for (let i = s; i < s + 5; i++) if (line[i] !== 1) { ok = false; break; }
        if (ok) return true;
      }
      return false;
    };
    const ev = () => {
      const code = codeOf();
      if (memo[code] >= 0) return memo[code];
      let res;
      if (fiveThroughCenter()) res = FIVE;
      else {
        let wins = 0;
        for (let e = 0; e < 9; e++) {
          if (e === 4 || line[e] !== 0) continue;
          line[e] = 1;
          if (fiveThroughCenter()) wins++;
          line[e] = 0;
        }
        if (wins >= 2) res = F4;
        else if (wins === 1) res = B4;
        else {
          res = DEAD;
          for (let e = 0; e < 9; e++) {
            if (e === 4 || line[e] !== 0) continue;
            line[e] = 1;
            const p = ev();
            line[e] = 0;
            const down = p === F4 ? F3 : p === B4 ? B3 : p === F3 ? F2 : p === B3 ? B2 : p === F2 ? F1 : p === B2 ? B1 : DEAD;
            if (down > res) res = down;
          }
        }
      }
      memo[code] = res;
      return res;
    };
    for (let code = 0; code < 6561; code++) {
      let c = code;
      for (let i = 0; i < 9; i++) {
        if (i === 4) { line[i] = 1; continue; }
        line[i] = c % 3; c = (c / 3) | 0;
      }
      PAT[code] = ev();
    }
  })();

  // --- 组合型(四个方向合成)--------------------------------------------------
  const P_NONE = 0, P_F2 = 1, P_B3 = 2, P_22 = 3, P_B3P = 4, P_F3 = 5, P_F3P = 6,
    P_33 = 7, P_B4 = 8, P_B4P = 9, P_43 = 10, P_F4 = 11, P_FIVE = 12;
  const NP4 = 13;

  /**
   * 单方向棋型的分值 —— 叶子评估与着法排序共用。
   * v3.2:VAL 与 COMBO 由自对弈拟合(REVIEW-v3.1):1100 局困难自对弈、18195 个平静局面,按终局
   * 胜负做逻辑回归(Texel 式),两轮。此前是手定的 [0, 2, 6, 12, 36, 48, 150, 170, 1600] 与
   * [0, 0, 0, 60, 50, 0, 200, 900, 0, 150, 1400];拟合后普通对原普通 68 : 26、困难对原困难 33 : 15。
   * 冲四(8)与五(9)不参与拟合(含冲四的局面算作战术局面,不进样本),保持原值。
   */
  const VAL = new Int32Array([0, 20, 8, 20, 29, 108, 169, 534, 1600, 20000]);
  /** 组合型额外加的分:组合是 C2 看不见的那一层,分值要压过单方向之和。 */
  const COMBO = new Int32Array([0, 29, 2, 95, 130, 77, 347, 420, 29, 628, 2004, 0, 0]);

  function combine(p0, p1, p2, p3) {
    const n = new Uint8Array(10);
    n[p0]++; n[p1]++; n[p2]++; n[p3]++;
    if (n[FIVE]) return P_FIVE;
    if (n[F4] || n[B4] >= 2) return P_F4;
    if (n[B4] && n[F3]) return P_43;
    if (n[B4] && (n[B3] || n[F2])) return P_B4P;
    if (n[B4]) return P_B4;
    if (n[F3] >= 2) return P_33;
    if (n[F3] && (n[B3] || n[F2])) return P_F3P;
    if (n[F3]) return P_F3;
    if (n[B3] && (n[F2] || n[B3] >= 2)) return P_B3P;
    if (n[F2] >= 2) return P_22;
    if (n[B3]) return P_B3;
    if (n[F2]) return P_F2;
    return P_NONE;
  }
  // 10^4 种方向组合,预先算好
  const P4OF = new Uint8Array(10000);
  for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let c = 0; c < 10; c++) for (let d = 0; d < 10; d++) {
    P4OF[a * 1000 + b * 100 + c * 10 + d] = combine(a, b, c, d);
  }

  // --- 邻接表:每个点、每个方向两侧各 4 格 ------------------------------------
  /** NB[(cell*4+d)*8 + k]:k = 0..3 是 −4…−1,4..7 是 +1…+4;盘外为 −1 */
  const NB = new Int16Array(N * 4 * 8);
  for (let r = 0; r < SZ; r++) for (let c = 0; c < SZ; c++) {
    const cell = r * SZ + c;
    for (let d = 0; d < 4; d++) {
      const [dr, dc] = DIRS[d];
      let k = 0;
      for (const s of [-4, -3, -2, -1, 1, 2, 3, 4]) {
        const rr = r + dr * s, cc = c + dc * s;
        NB[(cell * 4 + d) * 8 + k++] = rr >= 0 && rr < SZ && cc >= 0 && cc < SZ ? rr * SZ + cc : -1;
      }
    }
  }
  const POW3 = [1, 3, 9, 27, 81, 243, 729, 2187];

  // --- 搜索内核(v11.0)-------------------------------------------------------
  // 后台线程里带着 kernel.js 时,落子 / 连杀 / 搜索交给 WebAssembly(src/engine/kernel.c),下面的盘面数组
  // 就开在它的内存里,两边看的是同一份。没有它(主线程、不支持的环境)时全用这份 JS —— 同样的节点数
  // 每一手完全相同,只是慢几倍。绑定在「内核接线」一节。
  const KX = typeof global.GobanKernel === "function" ? global.GobanKernel() : null;
  /** 内核内存里的第 k 块(次序见 kernel.c 的 ptr);没有内核就自己开一块 */
  const view = (k, T, n) => (KX ? new T(KX.memory.buffer, KX.ptr(k), n) : new T(n));

  // --- 棋盘状态(单例:worker 里一次只算一个局面)-----------------------------
  const bd = view(5, Int8Array, N);            // 0 空 · 1 黑 · 2 白
  const pat = view(6, Uint8Array, 2 * N * 4);  // [(side*N+cell)*4+d]
  const p4 = view(7, Uint8Array, 2 * N);       // [side*N+cell]
  const score = view(9, Int32Array, 2 * N);
  const cnt = view(10, Int32Array, 2 * NP4);   // [side*NP4 + p4] 空点计数
  const sum = view(11, Int32Array, 2);         // 各方空点分值之和
  // v3.1 连珠:黑方的禁手点在搜索里一律视为「黑走不了」。forb[cell] = 1 时黑在这一点的组合型
  // 与分值都记 0(没有五、没有四、不是候选)。精确判定见 fbAt。
  const forb = view(8, Uint8Array, N);
  let renjuB = false;
  // v3.3:「嫌疑点」—— 黑在这一点的模式表够得上禁手(两个方向 ≥ 活三 / 冲四,或有活四、五),
  // 只有它们的 forb 可能是 1。禁手是递归的:双三里那条三算不算活三,要看它的成四点是不是禁手,
  // 而那个成四点又看它自己的线 —— 一颗**不在这一点四条线上**的子(或第 5 格上的子)就能把
  // 它翻过来,make() 只刷新四条线 ±4 格,看不见。所以每次落子后把不在刷新范围里的嫌疑点
  // 重判一遍。嫌疑点通常只有零到几个,而且只在连珠档有。susAt[cell] 是它在 susList 里的下标 + 1。
  const susList = new Int16Array(N);
  const susAt = new Int16Array(N);
  let susN = 0;
  const seen = new Int32Array(N);
  let seenStamp = 0;
  function setSus(cell, on) {
    const at = susAt[cell];
    if (on) {
      if (at) return;
      susList[susN++] = cell; susAt[cell] = susN;
    } else if (at) {
      const last = susList[--susN];
      susList[at - 1] = last; susAt[last] = at;
      susAt[cell] = 0;
    }
  }
  let stones = 0;
  let net = 0, loadNet = null; // loadNet:第一次用到评估网络时把权重放进内核
  let resetFrom = resetFromJs, make = makeJs, unmake = unmakeJs, vcf = vcfJs, vct = vctJs, negamax = negamaxJs;

  function lineCode(cell, d, side) {
    const base = (cell * 4 + d) * 8;
    const me = side + 1;
    let code = 0;
    for (let k = 0; k < 8; k++) {
      const nb = NB[base + k];
      const v = nb < 0 ? 2 : bd[nb] === 0 ? 0 : bd[nb] === me ? 1 : 2;
      code += v * POW3[k];
    }
    return code;
  }

  function cellOut(cell) {
    for (let s = 0; s < 2; s++) {
      const i = s * N + cell;
      sum[s] -= score[i];
      cnt[s * NP4 + p4[i]]--;
    }
  }
  function cellIn(cell) {
    for (let s = 0; s < 2; s++) {
      const i = s * N + cell;
      const b = i * 4;
      let a0 = pat[b], a1 = pat[b + 1], a2 = pat[b + 2], a3 = pat[b + 3];
      let q = P4OF[a0 * 1000 + a1 * 100 + a2 * 10 + a3];
      let sc = VAL[a0] + VAL[a1] + VAL[a2] + VAL[a3] + COMBO[q];
      if (s === 0) {
        forb[cell] = 0;
        if (renjuB) {
          const sus = suspect(a0, a1, a2, a3);
          setSus(cell, sus);
          if (sus && blackForbidden(cell, a0, a1, a2, a3)) { forb[cell] = 1; q = 0; sc = 0; }
          else if (q < P_FIVE && (a0 === F4 || a0 === B4 || a1 === F4 || a1 === B4 || a2 === F4 || a2 === B4 || a3 === F4 || a3 === B4)) {
            // 连珠黑方:PAT 只看 ±4 格且把长连当成五,可能把被长连封死的假冲四/假活四抬高。
            // 对 B4/F4 方向核对真实的「恰好五连」点数,避免搜索误判必胜活四或假冲四。
            const r = (cell / SZ) | 0, c = cell % SZ;
            if (a0 === F4 || a0 === B4) { const n = fivePoints(r, c, DIRS[0][0], DIRS[0][1], 0); a0 = n >= 2 ? F4 : n === 1 ? B4 : DEAD; }
            if (a1 === F4 || a1 === B4) { const n = fivePoints(r, c, DIRS[1][0], DIRS[1][1], 0); a1 = n >= 2 ? F4 : n === 1 ? B4 : DEAD; }
            if (a2 === F4 || a2 === B4) { const n = fivePoints(r, c, DIRS[2][0], DIRS[2][1], 0); a2 = n >= 2 ? F4 : n === 1 ? B4 : DEAD; }
            if (a3 === F4 || a3 === B4) { const n = fivePoints(r, c, DIRS[3][0], DIRS[3][1], 0); a3 = n >= 2 ? F4 : n === 1 ? B4 : DEAD; }
            q = P4OF[a0 * 1000 + a1 * 100 + a2 * 10 + a3];
            sc = VAL[a0] + VAL[a1] + VAL[a2] + VAL[a3] + COMBO[q];
          }
        }
      }
      p4[i] = q;
      score[i] = sc;
      sum[s] += sc;
      cnt[s * NP4 + q]++;
    }
  }
  /**
   * 黑落在这一点是不是禁手,与裁判 Core.renjuForbidden 同一个规则:
   *   成五优先 —— 某方向恰好五连就不是禁手;否则某方向六连及以上是长连。这两条按连子数直接判,
   *   不调用裁判。两个方向成四(双四)或两个方向活三(双三)才交给裁判精确判定(每次约 13.5 µs;
   *   活三的真假要递归看,模式表看不出来)。PAT 把「同线双四」(`B.BBB.B`)也记作 F4,而它是禁手
   *   (v3.2.1 起裁判按 RIF 数成两个四),所以只要有一个方向是 F4 也交给裁判:真活四在那里回 null。
   */
  /**
   * 模式表上够不够得着禁手。必须是裁判的**超集**(这里说不是,裁判就一定说不是):
   *   长连 → 那个方向是 FIVE(窗口里已有连着的四子);双四 → 两个方向 ≥ 冲四,或同线双四(F4);
   *   双三 → 两个方向 ≥ 活三。裁判的「四」若因补上会成长连而不算,模式表看不见第 5 格,只会
   *   往高里报 —— 所以把冲四也计进「≥ 活三」的方向数:一个冲四方向 + 一个活三方向,裁判可能
   *   把前者认作活三(补的点在窗口外一格是空的…)而判双三,v3.2 的门在这里漏过一类。
   */
  function suspect(a0, a1, a2, a3) {
    if (a0 >= F4 || a1 >= F4 || a2 >= F4 || a3 >= F4) return true;
    return (a0 >= F3) + (a1 >= F3) + (a2 >= F3) + (a3 >= F3) >= 2;
  }
  function blackForbidden(cell, a0, a1, a2, a3) {
    let five = false, over = false;
    if (a0 === FIVE || a1 === FIVE || a2 === FIVE || a3 === FIVE) {
      const r = (cell / SZ) | 0, c = cell % SZ;
      for (let d = 0; d < 4; d++) {
        const [dr, dc] = DIRS[d];
        let n = 1;
        for (let k = 1, y = r + dr, x = c + dc; y >= 0 && y < SZ && x >= 0 && x < SZ && bd[y * SZ + x] === 1; k++, y += dr, x += dc) n++;
        for (let k = 1, y = r - dr, x = c - dc; y >= 0 && y < SZ && x >= 0 && x < SZ && bd[y * SZ + x] === 1; k++, y -= dr, x -= dc) n++;
        if (n === 5) five = true;
        else if (n > 5) over = true;
      }
      if (five) return false;
      if (over) return true;
    }
    if (!suspect(a0, a1, a2, a3)) return false;
    // v3.3:裁判的结论只取决于整盘与这一点,按「盘面散列 × 点」记下来。逐层加深每一层都把
    // 同一批局面再走一遍,嫌疑点重判(见 make)又让判定次数翻了几倍 —— 记住之后大多是查表
    const i = ((fh1 ^ Math.imul(cell + 1, 0x9e3779b1)) >>> 0) & FC_MASK;
    const k2 = fh2 ^ cell;
    if (fcK1[i] === fh1 && fcK2[i] === k2) return fcV[i] === 1;
    const v = fbAt(cell, 0);
    fcK1[i] = fh1; fcK2[i] = k2; fcV[i] = v;
    return v === 1;
  }
  /*
   * v3.3:裁判 Core.renjuForbidden 的逐字镜像,只是跑在 bd(Int8Array)上、不分配数组。
   * 裁判每次判定要建十几个小数组(axisEmpties、成五点列表),在搜索里是大头;规则一行不改 ——
   * 成五优先、长连、双四(同线双四算两个)、双三(活三要能长成**含落子点的**真活四 `.BBBB.`,
   * 且那个点本身不是禁手,递归到 Core 同样的深度 4 为止)。test-game 拿它与裁判在随机局面上
   * 逐点对拍。
   */
  const RJ_DEPTH = 4;
  const fbKs = new Int8Array(16);
  function runLen(r, c, dr, dc) {
    let n = 1;
    for (let y = r + dr, x = c + dc; y >= 0 && y < SZ && x >= 0 && x < SZ && bd[y * SZ + x] === 1; y += dr, x += dc) n++;
    for (let y = r - dr, x = c - dc; y >= 0 && y < SZ && x >= 0 && x < SZ && bd[y * SZ + x] === 1; y -= dr, x -= dc) n++;
    return n;
  }
  /** 过 (r,c) 这一方向的成五点个数,各点的偏移 k 写在 fbKs[o…] */
  function fivePoints(r, c, dr, dc, o) {
    let n = 0;
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const y = r + dr * k, x = c + dc * k;
      if (y < 0 || y >= SZ || x < 0 || x >= SZ) continue;
      const i = y * SZ + x;
      if (bd[i]) continue;
      bd[i] = 1;
      if (runLen(r, c, dr, dc) === 5) fbKs[o + n++] = k;
      bd[i] = 0;
    }
    return n;
  }
  function openFour(r, c, dr, dc) {
    return fivePoints(r, c, dr, dc, 8) === 2 && Math.abs(fbKs[9] - fbKs[8]) === 5;
  }
  function openThree(r, c, dr, dc, depth) {
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const y = r + dr * k, x = c + dc * k;
      if (y < 0 || y >= SZ || x < 0 || x >= SZ) continue;
      const i = y * SZ + x;
      if (bd[i]) continue;
      bd[i] = 1;
      const grows = openFour(r, c, dr, dc);
      bd[i] = 0;
      if (!grows) continue;
      if (depth < RJ_DEPTH && fbAt(i, depth + 1)) continue;
      return true;
    }
    return false;
  }
  function fbAt(cell, depth) {
    if (bd[cell]) return 0;
    const r = (cell / SZ) | 0, c = cell % SZ;
    bd[cell] = 1;
    let res = 0;
    let over = false, five = false;
    for (let d = 0; d < 4; d++) {
      const n = runLen(r, c, DIRS[d][0], DIRS[d][1]);
      if (n === 5) { five = true; break; }
      if (n > 5) over = true;
    }
    if (!five) {
      if (over) res = 1;
      else {
        let fours = 0, threes = 0;
        for (let d = 0; d < 4; d++) {
          const dr = DIRS[d][0], dc = DIRS[d][1];
          const n = fivePoints(r, c, dr, dc, 0);
          const f = n === 0 ? 0 : n === 2 && Math.abs(fbKs[1] - fbKs[0]) === 5 ? 1 : n;
          if (f) fours += f;
          else if (openThree(r, c, dr, dc, depth)) threes++;
        }
        if (fours >= 2 || threes >= 2) res = 1;
      }
    }
    bd[cell] = 0;
    return res;
  }
  // 判定缓存的盘面散列:与置换表的 h1/h2 分开维护(在 make / unmake / resetFrom 里),
  // 测试与评估直接调 make() 而不碰 h1/h2,缓存不能依赖它们
  const FC_BITS = 16, FC_MASK = (1 << FC_BITS) - 1;
  const fcK1 = new Int32Array(1 << FC_BITS), fcK2 = new Int32Array(1 << FC_BITS), fcV = new Int8Array(1 << FC_BITS);
  let fh1 = 0, fh2 = 0;
  function fhXor(cell, color) {
    const j = (cell * 2 + (color - 1)) * 2;
    fh1 ^= zob[j]; fh2 ^= zob[j + 1];
  }
  function refreshDir(cell, d) {
    cellOut(cell);
    for (let s = 0; s < 2; s++) pat[(s * N + cell) * 4 + d] = PAT[lineCode(cell, d, s)];
    cellIn(cell);
  }

  function resetFromJs(board2d) {
    stones = 0;
    usp = 0; fsp = 0;
    forb.fill(0);
    for (let i = 0; i < susN; i++) susAt[susList[i]] = 0;
    susN = 0;
    if (seenStamp > 1e9) { seenStamp = 0; seen.fill(0); }
    fh1 = 0; fh2 = 0;
    for (let r = 0; r < SZ; r++) for (let c = 0; c < SZ; c++) {
      const v = board2d[r][c];
      bd[r * SZ + c] = v === "b" ? 1 : v === "w" ? 2 : 0;
      if (bd[r * SZ + c]) { stones++; fhXor(r * SZ + c, bd[r * SZ + c]); }
    }
    cnt.fill(0); sum[0] = sum[1] = 0;
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell]) {
        for (let s = 0; s < 2; s++) { p4[s * N + cell] = 0; score[s * N + cell] = 0; }
        continue;
      }
      for (let s = 0; s < 2; s++) for (let d = 0; d < 4; d++) pat[(s * N + cell) * 4 + d] = PAT[lineCode(cell, d, s)];
      // cellIn 会加计数;初始时没有旧值要减
      cellIn(cell);
    }
  }

  let nodes = 0;
  // v3.1:落子时把要改的值先存起来,提子时原样还回去,而不是把周围至多 32 个点的棋型重算一遍。
  // make / unmake 严格后进先出(搜索、VCF、VCT 都是),所以还原出来的就是落子前的状态 ——
  // 同样的节点数下每一手与重算完全相同(test-game 有闸门)。每条记录 8 个数:
  // 点、方向(−1 = 落子点本身)、两方在该方向的棋型、两方组合型、两方分值。
  const UNDO = new Int32Array(1 << 17);
  const FRAME = new Int32Array(2048);
  let usp = 0, fsp = 0;
  function save(c, d) {
    const u = usp;
    UNDO[u] = c; UNDO[u + 1] = d;
    if (d >= 0) { UNDO[u + 2] = pat[c * 4 + d]; UNDO[u + 3] = pat[(N + c) * 4 + d]; }
    UNDO[u + 4] = p4[c] | (forb[c] << 8) | ((susAt[c] ? 1 : 0) << 9); UNDO[u + 5] = p4[N + c];
    UNDO[u + 6] = score[c]; UNDO[u + 7] = score[N + c];
    usp = u + 8;
  }
  function makeJs(cell, color) {
    FRAME[fsp++] = usp;
    save(cell, -1);
    cellOut(cell);
    for (let s = 0; s < 2; s++) { p4[s * N + cell] = 0; score[s * N + cell] = 0; }
    bd[cell] = color;
    stones++;
    nodes++;
    if (!renjuB) {
      for (let d = 0; d < 4; d++) {
        const base = (cell * 4 + d) * 8;
        for (let k = 0; k < 8; k++) {
          const nb = NB[base + k];
          if (nb >= 0 && bd[nb] === 0) { save(nb, d); refreshDir(nb, d); }
        }
      }
      return;
    }
    fhXor(cell, color);
    forb[cell] = 0;
    setSus(cell, false);
    const st = ++seenStamp;
    for (let d = 0; d < 4; d++) {
      const base = (cell * 4 + d) * 8;
      for (let k = 0; k < 8; k++) {
        const nb = NB[base + k];
        if (nb >= 0 && bd[nb] === 0) { save(nb, d); refreshDir(nb, d); seen[nb] = st; }
      }
    }
    // 连珠黑子落子会影响四条线上 ±5 格的空点能否「恰好成五」(长连封死原本的冲四/活四);
    // NB 只覆盖 ±4 格,这里补刷 ±5 格上有 B4/F4 棋型的空点,保持 make 与 resetFrom 一致。
    if (color === 1) {
      const r = (cell / SZ) | 0, c = cell % SZ;
      for (let d = 0; d < 4; d++) {
        const dr = DIRS[d][0] * 5, dc = DIRS[d][1] * 5;
        for (let s = -1; s <= 1; s += 2) {
          const y = r + dr * s, x = c + dc * s;
          if (y < 0 || y >= SZ || x < 0 || x >= SZ) continue;
          const nb5 = y * SZ + x;
          if (bd[nb5] !== 0) continue;
          const p = pat[nb5 * 4 + d];
          if (p === B4 || p === F4) {
            save(nb5, d); cellOut(nb5); cellIn(nb5); seen[nb5] = st;
          }
        }
      }
    }
    // v3.3:四条线以外的嫌疑点重判(见 susList)。模式没变,只有 forb 可能翻 —— 翻了才记一笔
    // 撤销、按新的 forb 重算这一点的组合型与分值;没翻(绝大多数)只花一次判定
    for (let i = 0; i < susN; i++) {
      const c = susList[i];
      if (seen[c] === st) continue;
      const b = c * 4;
      const f = blackForbidden(c, pat[b], pat[b + 1], pat[b + 2], pat[b + 3]) ? 1 : 0;
      if (f !== forb[c]) { save(c, 0); cellOut(c); cellIn(c); }
    }
  }
  function unmakeJs(cell) {
    if (renjuB) fhXor(cell, bd[cell]);
    bd[cell] = 0;
    stones--;
    const start = FRAME[--fsp];
    for (let u = usp - 8; u >= start; u -= 8) {
      const c = UNDO[u], d = UNDO[u + 1];
      // 落子点本身在落子时已经移出计数(cellOut 之后没有 cellIn),不必再减
      if (d >= 0) {
        cellOut(c);
        pat[c * 4 + d] = UNDO[u + 2]; pat[(N + c) * 4 + d] = UNDO[u + 3];
      }
      const w4 = UNDO[u + 4];
      p4[c] = w4 & 255; forb[c] = (w4 >> 8) & 1; p4[N + c] = UNDO[u + 5];
      if (renjuB) setSus(c, (w4 >> 9) & 1);
      score[c] = UNDO[u + 6]; score[N + c] = UNDO[u + 7];
      sum[0] += score[c]; sum[1] += score[N + c];
      cnt[p4[c]]++; cnt[NP4 + p4[N + c]]++;
    }
    usp = start;
  }

  const has = (s, q) => cnt[s * NP4 + q] > 0;
  const count = (s, q) => cnt[s * NP4 + q];
  /** 这一方能走出至少冲四的空点数(五 / 活四 / 四三 / 冲四+ / 冲四) */
  const fourPoints = (s) => count(s, P_FIVE) + count(s, P_F4) + count(s, P_43) + count(s, P_B4P) + count(s, P_B4);
  function findCell(s, q) {
    const off = s * N;
    for (let cell = 0; cell < N; cell++) if (!bd[cell] && p4[off + cell] === q) return cell;
    return -1;
  }
  function maxDir(s, cell) {
    const b = (s * N + cell) * 4;
    let m = pat[b];
    if (pat[b + 1] > m) m = pat[b + 1];
    if (pat[b + 2] > m) m = pat[b + 2];
    if (pat[b + 3] > m) m = pat[b + 3];
    return m;
  }

  // --- 置换表 -----------------------------------------------------------------
  const zob = new Int32Array(N * 2 * 2); // 两个 32 位键
  (function () {
    let x = 0x9e3779b9 | 0;
    for (let i = 0; i < zob.length; i++) {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      zob[i] = x;
    }
  })();
  let h1 = 0, h2 = 0;
  const hashXor = (cell, color) => {
    const i = (cell * 2 + (color - 1)) * 2;
    h1 ^= zob[i]; h2 ^= zob[i + 1];
  };
  const TT_BITS = 20, TT_N = 1 << TT_BITS;
  const ttK = new Int32Array(TT_N), ttV = new Int32Array(TT_N), ttSc = new Int32Array(TT_N);
  // ttV: depth(8) | flag(2) | move+1(9) | gen(8)
  let ttGen = 1;
  const EXACT = 0, LOWER = 1, UPPER = 2;
  function ttGet(ply) {
    const i = h1 & (TT_N - 1);
    if (ttK[i] !== h2) return null;
    const v = ttV[i];
    if (((v >>> 19) & 0xff) !== ttGen) return null;
    let sc = ttSc[i];
    if (sc > WIN_MIN) sc -= ply; else if (sc < -WIN_MIN) sc += ply;
    return { depth: v & 0xff, flag: (v >>> 8) & 3, move: ((v >>> 10) & 0x1ff) - 1, score: sc };
  }
  function ttPut(depth, flag, move, sc, ply) {
    const i = h1 & (TT_N - 1);
    if (sc > WIN_MIN) sc += ply; else if (sc < -WIN_MIN) sc -= ply;
    ttK[i] = h2;
    ttV[i] = (depth & 0xff) | (flag << 8) | ((move + 1) << 10) | (ttGen << 19);
    ttSc[i] = sc;
  }

  // --- 预算 -------------------------------------------------------------------
  let deadline = 0, nodeCap = 0, aborted = false;
  let moveStartMs = 0, moveBudgetMs = 0, timeManaged = false;
  function outOfBudget() {
    if (aborted) return true;
    if (nodeCap > 0 && nodes >= nodeCap) { aborted = true; return true; }
    if (deadline > 0 && (nodes & 511) === 0 && nowMs() >= deadline) { aborted = true; return true; }
    return false;
  }

  // --- VCF:只走冲四的连杀(v4.0:加轻量置换表 + 优先活四/四三) ------------------
  let vcfNodes = 0;
  const VCF_NODE_CAP = 60000;
  const VT_BITS = 15, VT_N = 1 << VT_BITS, VT_MASK = VT_N - 1;
  const vtK = new Int32Array(VT_N);
  const vtV = new Int32Array(VT_N); // gen(8) << 16 | depth(6) << 10 | (move+1)(9) (0 = no win)
  let vtGen = 1;
  function resetVcfTT() { if (++vtGen > 250) { vtV.fill(0); if (KX) KX.clearVcf(); vtGen = 1; } }
  /**
   * side(0 黑 / 1 白)先走,只用冲四,能否连杀。返回第一手或 −1。
   * 对手每一手都被迫挡在唯一的成五点上;对手若借挡子也成了四,下一手必须是那个挡点。
   */
  function vcfJs(side, depth) {
    const me = side, op = 1 - side, color = side + 1, opColor = 2 - side;
    if (has(me, P_FIVE)) return findCell(me, P_FIVE);
    // 预算也管 VCF:它最多 6 万次递归,每次都经 makeJs(),普档与 nodeBudget 调用方都会被它拖过线
    if (depth <= 0 || ++vcfNodes > VCF_NODE_CAP || outOfBudget()) return -1;
    if (count(op, P_FIVE) >= 2) return -1;
    let only = -1;
    if (has(op, P_FIVE)) only = findCell(op, P_FIVE);
    const off = me * N;
    // 优先检查一步活四 / 双四(对方无冲五点时直接必胜,无需再展开普通冲四分支)
    if (only < 0 && has(me, P_F4)) {
      const f4 = findCell(me, P_F4);
      if (f4 >= 0) return f4;
    }
    const ti = (h1 ^ side) & VT_MASK;
    const key2 = h2 ^ (side ? 0x55aa55aa : 0);
    if (vtK[ti] === key2) {
      const v = vtV[ti];
      if (((v >>> 16) & 0xff) === vtGen) {
        const mv = (v & 0x1ff) - 1;
        if (mv >= 0) return mv;
        if (((v >>> 10) & 0x3f) >= depth) return -1;
      }
    }
    // 两轮扫描:先试 P_F4 / P_43 / P_B4P(组合冲四),再试纯 P_B4
    for (let pass = 0; pass < 2; pass++) {
      for (let cell = 0; cell < N; cell++) {
        if (bd[cell]) continue;
        if (only >= 0 && cell !== only) continue;
        const q = p4[off + cell];
        if (pass === 0 ? q < P_B4P : q !== P_B4) continue;
        makeJs(cell, color); hashXor(cell, color);
        let win = -1;
        if (count(me, P_FIVE) >= 2 && !has(op, P_FIVE)) win = cell;          // 活四 / 双四
        else if (count(me, P_FIVE) === 1) {
          const block = findCell(me, P_FIVE);
          if (renjuB && op === 0 && forb[block] && !has(op, P_FIVE)) win = cell; // 黑挡不了(挡点是禁手)
          else if (!has(op, P_FIVE) || block === findCell(op, P_FIVE)) {
            makeJs(block, opColor); hashXor(block, opColor);
            if (vcfJs(side, depth - 1) >= 0) win = cell;
            unmakeJs(block); hashXor(block, opColor);
          }
        }
        unmakeJs(cell); hashXor(cell, color);
        if (win >= 0) {
          if (!aborted) { vtK[ti] = key2; vtV[ti] = (vtGen << 16) | ((depth & 0x3f) << 10) | (win + 1); }
          return win;
        }
        if (aborted || vcfNodes > VCF_NODE_CAP) return -1;
      }
    }
    if (!aborted && vcfNodes <= VCF_NODE_CAP) { vtK[ti] = key2; vtV[ti] = (vtGen << 16) | ((depth & 0x3f) << 10); }
    return -1;
  }

  // --- VCT (v5.0): 连续威胁算杀(冲四 + 活三 / 四三 / 双三组合杀) ----------------
  let vctNodes = 0;
  let vctCap = 12000;
  let vctDeadline = 0;
  const VCT_BITS = 15, VCT_N = 1 << VCT_BITS, VCT_MASK = VCT_N - 1;
  const vctK = new Int32Array(VCT_N);
  const vctV = new Int32Array(VCT_N); // gen(8) << 16 | depth(6) << 10 | (move+1)(9)
  let vctGen = 1;
  function resetVctTT() { if (++vctGen > 250) { vctV.fill(0); if (KX) KX.clearVct(); vctGen = 1; } }
  function vctOut() {
    if (vctNodes > vctCap) return true;
    if (vctDeadline > 0 && (vctNodes & 63) === 0 && nowMs() >= vctDeadline) { vctNodes = vctCap + 1; return true; }
    return outOfBudget();
  }

  /**
   * 有界 VCT: side(0 黑 / 1 白)先走,通过连续冲四与活三威胁能否形成必胜。
   * 严格保守(宁可漏算也不误报):对每个活三,枚举对手全部防点(含反手冲四与挡活三点),
   * 仅在所有合法防守下己方均能在剩余深度内取胜时才返回该招。
   */
  function vctJs(side, depth) {
    const me = side, op = 1 - side, color = side + 1, opColor = 2 - side;
    if (has(me, P_FIVE)) return findCell(me, P_FIVE);
    if (count(op, P_FIVE) >= 2) return -1;
    let only = -1;
    if (has(op, P_FIVE)) {
      only = findCell(op, P_FIVE);
      if (renjuB && me === 0 && forb[only]) return -1;
    }
    if (only < 0 && has(me, P_F4) && fourPoints(op) === 0) {
      const f4 = findCell(me, P_F4);
      if (f4 >= 0) return f4;
    }
    if (depth <= 0 || (++vctNodes && vctOut())) return -1;

    const ti = (h1 ^ side) & VCT_MASK;
    const key2 = h2 ^ (side ? 0x33cc33cc : 0);
    if (vctK[ti] === key2) {
      const v = vctV[ti];
      if (((v >>> 16) & 0xff) === vctGen) {
        const mv = (v & 0x1ff) - 1;
        if (mv >= 0) return mv;
        if (((v >>> 10) & 0x3f) >= depth) return -1;
      }
    }

    const off = me * N;
    const noForbMe = renjuB && me === 0;
    const noForbOp = renjuB && op === 0;

    // 1) 冲四支线(对方被逼唯一挡点)
    for (let pass = 0; pass < 2; pass++) {
      for (let cell = 0; cell < N; cell++) {
        if (bd[cell] || (noForbMe && forb[cell])) continue;
        if (only >= 0 && cell !== only) continue;
        const q = p4[off + cell];
        if (pass === 0 ? q < P_B4P : q !== P_B4) continue;
        makeJs(cell, color); hashXor(cell, color);
        let win = -1;
        if (count(me, P_FIVE) >= 2 && !has(op, P_FIVE)) win = cell;
        else if (count(me, P_FIVE) === 1) {
          const block = findCell(me, P_FIVE);
          if (noForbOp && forb[block] && !has(op, P_FIVE)) win = cell;
          else if (!has(op, P_FIVE) || block === findCell(op, P_FIVE)) {
            makeJs(block, opColor); hashXor(block, opColor);
            if (vctJs(side, depth - 1) >= 0) win = cell;
            unmakeJs(block); hashXor(block, opColor);
          }
        }
        unmakeJs(cell); hashXor(cell, color);
        if (win >= 0) {
          if (!aborted && vctNodes <= vctCap) { vctK[ti] = key2; vctV[ti] = (vctGen << 16) | ((depth & 0x3f) << 10) | (win + 1); }
          return win;
        }
        if (aborted || vctNodes > vctCap) return -1;
      }
    }

    // 2) 活三 / 双三做杀支线(仅在未被迫挡五、对手无活四点且剩余深度 ≥ 3 时展开)
    if (only < 0 && depth >= 3 && !has(op, P_F4)) {
      const threes = [];
      for (let cell = 0; cell < N; cell++) {
        if (bd[cell] || (noForbMe && forb[cell])) continue;
        const q = p4[off + cell];
        if (q === P_33 || q === P_F3P || q === P_F3) threes.push(cell);
      }
      if (threes.length > 1) {
        threes.sort((a, b) => (p4[off + b] - p4[off + a]) || (score[off + b] - score[off + a]));
      }
      const lim = Math.min(threes.length, 8);
      for (let ti2 = 0; ti2 < lim; ti2++) {
        const cell = threes[ti2];
        makeJs(cell, color); hashXor(cell, color);
        let won = false;
        if (has(me, P_F4) && !has(op, P_FIVE)) {
          // 枚举对手全部合法防点:挡活三(己方 B4+ 方向) + 对手所有反手冲四(op B4+)
          const defs = [];
          let opInstant = false;
          for (let d = 0; d < N; d++) {
            if (bd[d] || (noForbOp && forb[d])) continue;
            const opQ = p4[op * N + d];
            if (opQ === P_FIVE || opQ === P_F4) { opInstant = true; break; }
            if (maxDir(me, d) >= B4 || opQ >= P_B4) defs.push(d);
          }
          if (!opInstant && defs.length === 0) {
            won = true; // 对手无合法防点(如连珠全部挡点均为禁手)
          } else if (!opInstant && defs.length <= 10) {
            // 反手冲四放最前,便于尽早证伪失败分支
            defs.sort((a, b) => (p4[op * N + b] - p4[op * N + a]));
            let allBeat = true;
            for (let di = 0; di < defs.length; di++) {
              const d = defs[di];
              makeJs(d, opColor); hashXor(d, opColor);
              const r = vctJs(side, depth - 2);
              unmakeJs(d); hashXor(d, opColor);
              if (r < 0) { allBeat = false; break; }
              if (aborted || vctNodes > vctCap) { allBeat = false; break; }
            }
            if (allBeat && !aborted && vctNodes <= vctCap) won = true;
          }
        }
        unmakeJs(cell); hashXor(cell, color);
        if (won) {
          if (!aborted && vctNodes <= vctCap) { vctK[ti] = key2; vctV[ti] = (vctGen << 16) | ((depth & 0x3f) << 10) | (cell + 1); }
          return cell;
        }
        if (aborted || vctNodes > vctCap) return -1;
      }
    }

    if (!aborted && vctNodes <= vctCap) { vctK[ti] = key2; vctV[ti] = (vctGen << 16) | ((depth & 0x3f) << 10); }
    return -1;
  }

  // --- 搜索 -------------------------------------------------------------------
  const WIN = 10000000, WIN_MIN = WIN - 1000;
  const MAX_PLY = 64;
  const killers = view(13, Int16Array, MAX_PLY * 2).fill(-1);
  const history = view(12, Int32Array, 2 * N);

  /** 空盘时全盘 225 个空点自带的 F1/B1 分值之和(仅用于静态 evaluateBoard 扣除基线)。 */
  const EMPTY_SUM = (function () {
    let total = 0;
    for (let cell = 0; cell < N; cell++) {
      const a0 = PAT[lineCode(cell, 0, 0)], a1 = PAT[lineCode(cell, 1, 0)];
      const a2 = PAT[lineCode(cell, 2, 0)], a3 = PAT[lineCode(cell, 3, 0)];
      const q = P4OF[a0 * 1000 + a1 * 100 + a2 * 10 + a3];
      total += VAL[a0] + VAL[a1] + VAL[a2] + VAL[a3] + COMBO[q];
    }
    return total;
  })();

  function evaluate(side) {
    const me = side, op = 1 - side;
    // 轮到的一方的威胁比对方的值钱:它下一手就能兑现
    return Math.round(sum[me] * 1.15 - sum[op]);
  }
  /** 扣除空盘基线的静态评估(供复盘瞬间预览曲线用,避免黑落天元判白优)。 */
  function evaluateClean(side) {
    const me = side, op = 1 - side;
    const sm = sum[me] > EMPTY_SUM ? sum[me] - EMPTY_SUM : 0;
    const so = sum[op] > EMPTY_SUM ? sum[op] - EMPTY_SUM : 0;
    return Math.round(sm * 1.15 - so);
  }

  const moveBuf = [];
  for (let i = 0; i < MAX_PLY; i++) moveBuf.push(new Int16Array(N));
  const prioBuf = [];
  for (let i = 0; i < MAX_PLY; i++) prioBuf.push(new Int32Array(N));

  /** 生成候选,按优先级排好序,返回个数。forced 时只有挡点。 */
  function genMoves(side, ply, width, ttMove) {
    const me = side, op = 1 - side;
    const out = moveBuf[ply], pr = prioBuf[ply];
    let n = 0;
    if (has(op, P_FIVE)) {
      const blk = findCell(op, P_FIVE);
      // 连珠:挡点是黑的禁手 → 黑挡不了,没有合法的应手
      if (renjuB && me === 0 && forb[blk]) return 0;
      out[0] = blk;
      return 1;
    }
    const offM = me * N, offO = op * N;
    let mode = 0; // 0 常规 · 1 对手有活四点 · 2 对手有四三点
    if (has(op, P_F4)) mode = 1;
    else if (has(op, P_43)) mode = 2;
    const noForb = renjuB && me === 0;
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell] || (noForb && forb[cell])) continue;
      const sm = score[offM + cell], so = score[offO + cell];
      if (mode === 1) {
        // 活三的每个防点,都是对手能走出至少冲四的点;再加上己方的冲四(抢先手)
        if (maxDir(op, cell) < B4 && p4[offM + cell] < P_B4) continue;
      } else if (mode === 2) {
        if (maxDir(op, cell) < B3 && p4[offM + cell] < P_B4) continue;
      } else if (sm + so === 0) continue;
      let p = sm * 2 + so + (history[offM + cell] >> 4);
      if (cell === ttMove) p += 1 << 28;
      else if (cell === killers[ply * 2] || cell === killers[ply * 2 + 1]) p += 1 << 24;
      out[n] = cell; pr[n] = p; n++;
    }
    // v3.1:只排出要用的前 k 个(常规局面 k = width,通常 8–14,而候选常有 60 个以上;此前全部插入
    // 排序再截断,占搜索四成多的时间)。每轮取剩下里优先级最高、同分取下标最小的 —— 与原来的稳定
    // 插入排序给出同一个前 k 序列。
    const k = mode === 0 && n > width ? width : n;
    for (let i = 0; i < k; i++) {
      let bi = i, bp = pr[i];
      for (let j = i + 1; j < n; j++) if (pr[j] > bp) { bp = pr[j]; bi = j; }
      if (bi !== i) {
        const c = out[bi];
        for (let j = bi; j > i; j--) { out[j] = out[j - 1]; pr[j] = pr[j - 1]; }
        out[i] = c; pr[i] = bp;
      }
    }
    return k;
  }

  /** 内层宽度按档位给(v1.65):档与档之间的差要落在「看得多宽」上,不只是给多少时间 */
  let inner = [16, 12, 9];
  function widthAt(ply) { return ply === 0 ? rootWidth : ply <= 2 ? inner[0] : ply <= 4 ? inner[1] : inner[2]; }
  let rootWidth = 30;

  /** v10.0 的两处省时(见 negamax 与 aiMoveCore)。「入门」不开:它是留给新手的,强弱不变 */
  let sharp = false;
  let ttStones = -1, ttFor = "";

  function negamaxJs(side, depth, alpha, beta, ply) {
    if (outOfBudget()) return 0;
    const me = side, op = 1 - side;
    if (has(me, P_FIVE)) return WIN - ply;
    const opFive = count(op, P_FIVE);
    if (opFive >= 2) return -(WIN - ply - 1);
    if (opFive === 0) {
      // 我能走出活四(或双四、四三里的活四部分),对手又没有冲四可以抢先 → 必胜
      if (has(me, P_F4) && fourPoints(op) === 0) return WIN - ply - 3;
    }
    if (ply >= MAX_PLY - 1) return evaluate(side);

    const tt = ttGet(ply);
    let ttMove = -1;
    if (tt) {
      ttMove = tt.move;
      if (tt.depth >= depth) {
        if (tt.flag === EXACT) return tt.score;
        if (tt.flag === LOWER && tt.score >= beta) return tt.score;
        if (tt.flag === UPPER && tt.score <= alpha) return tt.score;
      }
    }
    const forced = opFive === 1;
    if (depth <= 0 && !forced) return evaluate(side);

    // v10.0:剩一到五层、眼前没有威胁、静态分已经高出 beta 一大截 —— 不用再搜就能剪。省下的节点换成
    // 深度与宽度(inner)。同节点数的困难档,三层 + 跨手沿用置换表对 v9 是 78 : 42(配对 21 : 3);再剪到五层、
    // 内层放宽,对前者又是 122 : 76(配对 30 : 8)。单独放宽在 C2 时代试过没用 —— 那时没有这一剪
    if (sharp && !forced && depth <= 5 && beta < WIN_MIN && beta > -WIN_MIN && !has(op, P_F4) && !has(op, P_43) && !has(op, P_33)) {
      const e = evaluate(side);
      if (e - 400 * depth >= beta) return e;
    }
    const n = genMoves(side, ply, widthAt(ply), ttMove);
    if (n === 0) return forced ? -(WIN - ply - 1) : evaluate(side);
    const moves = moveBuf[ply];
    const color = side + 1;
    const a0 = alpha;
    const inThreat = forced || has(op, P_F4);
    let best = -Infinity, bestMove = moves[0];
    for (let i = 0; i < n; i++) {
      const cell = moves[i];
      // v5.0 LMR: 靠后的非威胁手先浅搜 1 层(空窗),仅当高于 alpha 才全深复搜
      const quiet = !inThreat && depth >= 3 && i >= 3 && p4[me * N + cell] < P_F3 && p4[op * N + cell] < P_F3;
      makeJs(cell, color); hashXor(cell, color);
      // 被逼的一手不耗深度(延伸):挡五是唯一的应手,不该吃掉搜索的视野
      const nd = forced ? depth : depth - 1;
      let sc;
      if (i === 0) sc = -negamaxJs(1 - side, nd, -beta, -alpha, ply + 1);
      else if (quiet) {
        const red = i >= 7 && depth >= 5 ? 2 : 1;
        sc = -negamaxJs(1 - side, nd - red, -alpha - 1, -alpha, ply + 1);
        if (sc > alpha) {
          sc = -negamaxJs(1 - side, nd, -alpha - 1, -alpha, ply + 1);
          if (sc > alpha && sc < beta) sc = -negamaxJs(1 - side, nd, -beta, -alpha, ply + 1);
        }
      } else {
        sc = -negamaxJs(1 - side, nd, -alpha - 1, -alpha, ply + 1);
        if (sc > alpha && sc < beta) sc = -negamaxJs(1 - side, nd, -beta, -alpha, ply + 1);
      }
      unmakeJs(cell); hashXor(cell, color);
      if (aborted) return 0;
      if (sc > best) { best = sc; bestMove = cell; }
      if (sc > alpha) alpha = sc;
      if (alpha >= beta) {
        if (cell !== killers[ply * 2]) { killers[ply * 2 + 1] = killers[ply * 2]; killers[ply * 2] = cell; }
        history[side * N + cell] += depth * depth;
        break;
      }
    }
    ttPut(depth, best <= a0 ? UPPER : best >= beta ? LOWER : EXACT, bestMove, best, ply);
    return best;
  }

  // --- 内核接线(v11.0)-------------------------------------------------------
  // 标量(散列、计数、上限、代号)两边各有一份:调用前写过去,回来再读。每一手只有几百次这样的调用,
  // 递归全在内核里,不过这道边界。
  if (KX) {
    view(0, Uint8Array, 6561).set(PAT); view(1, Uint8Array, 10000).set(P4OF);
    view(2, Int32Array, 10).set(VAL); view(3, Int32Array, NP4).set(COMBO); view(4, Int32Array, N * 4).set(zob);
    const S = view(14, Int32Array, 18), T = view(15, Float64Array, 2);
    const call = (f, a, b, c, d, e) => {
      S[0] = renjuB ? 1 : 0; S[1] = h1; S[2] = h2; S[3] = nodes; S[4] = nodeCap; S[5] = aborted ? 1 : 0;
      S[6] = vcfNodes; S[7] = vtGen; S[8] = vctNodes; S[9] = vctCap; S[10] = vctGen; S[11] = ttGen; S[12] = sharp ? 1 : 0;
      S[14] = inner[0]; S[15] = inner[1]; S[16] = inner[2]; S[17] = net;
      T[0] = deadline; T[1] = vctDeadline;
      const v = f(a, b, c, d, e);
      h1 = S[1]; h2 = S[2]; nodes = S[3]; aborted = S[5] === 1; vcfNodes = S[6]; vctNodes = S[8]; stones = S[13];
      return v;
    };
    if (typeof global.GobanNet === "function" && global.GobanNet().length === KX.netSize()) {
      const raw = view(16, Uint8Array, global.GobanNet().length);
      loadNet = () => { raw.set(global.GobanNet()); call(KX.loadNet); };
    }
    const lim = (x) => (x > 1e9 ? 1e9 : x < -1e9 ? -1e9 : x);
    resetFrom = (b) => {
      for (let r = 0; r < SZ; r++) for (let c = 0; c < SZ; c++) bd[r * SZ + c] = b[r][c] === "b" ? 1 : b[r][c] === "w" ? 2 : 0;
      call(KX.reset);
    };
    make = (cell, color) => { call(KX.make, cell, color); };
    unmake = (cell) => { call(KX.unmake, cell); };
    vcf = (side, depth) => call(KX.vcf, side, depth);
    vct = (side, depth) => call(KX.vct, side, depth);
    negamax = (side, depth, alpha, beta, ply) => call(KX.negamax, side, depth, lim(alpha), lim(beta), ply);
  }

  let netReady = false;
  /** 在 ask 期间叶子用评估网络。只在内核里有,只给自由规则的普通 / 困难 / 极限:入门、「相当」、复盘的评分不变,
   *  禁手下试过没有变强(REVIEW-v11.0) */
  function withNet(on, ask) {
    if (!on || renjuB || !loadNet) return ask();
    if (!netReady) { loadNet(); netReady = true; }
    net = 1;
    try { return ask(); } finally { net = 0; }
  }

  /** 根:逐层加深,每层按上一层的分数重排。返回 {cell, depth, score}。 */
  function searchRoot(side, maxDepth, candidates) {
    const color = side + 1;
    let order = candidates.slice();
    let bestCell = order[0], bestScore = -Infinity, doneDepth = 0, sameRun = 0;
    for (let depth = 2; depth <= maxDepth; depth++) {
      let alpha = -Infinity;
      const scores = [];
      let iterBest = -1, iterScore = -Infinity;
      for (let i = 0; i < order.length; i++) {
        const cell = order[i];
        make(cell, color); hashXor(cell, color);
        let sc;
        if (i === 0) sc = -negamax(1 - side, depth - 1, -Infinity, Infinity, 1);
        else {
          sc = -negamax(1 - side, depth - 1, -alpha - 1, -alpha, 1);
          if (sc > alpha) sc = -negamax(1 - side, depth - 1, -Infinity, -alpha, 1);
        }
        unmake(cell); hashXor(cell, color);
        if (aborted) break;
        scores.push({ cell, sc });
        if (sc > iterScore) { iterScore = sc; iterBest = cell; }
        if (sc > alpha) alpha = sc;
      }
      if (aborted) {
        // 未完成的一层:只有在它已经找到比上一层更好的手时才采用
        if (iterBest >= 0 && iterScore > bestScore && scores.length > 0 && scores[0].cell === order[0]) {
          bestCell = iterBest; bestScore = iterScore;
        }
        break;
      }
      sameRun = iterBest === bestCell ? sameRun + 1 : 1;
      bestCell = iterBest; bestScore = iterScore; doneDepth = depth;
      scores.sort((a, b) => b.sc - a.sc);
      order = scores.map((x) => x.cell);
      if (bestScore >= WIN_MIN || bestScore <= -WIN_MIN) break; // 杀已算清
      // v1.68 时间管理(困难 / 极限):新一层通常要花前面所有层之和的 2–3 倍 —— 过了 45% 预算
      // 才开的那一层几乎搜不完,结果被丢掉;最佳手连续 3 层不变且已过 15% 预算,再算多半也
      // 不会变。自对弈重放:平均等待 1.6 s → 1.0 s,3% 的手选择不同(REVIEW-v1.67 §2.4)。
      if (timeManaged && moveBudgetMs > 0) {
        const frac = Math.max((nowMs() - moveStartMs) / moveBudgetMs, nodeCap > 0 ? nodes / nodeCap : 0);
        if (frac >= 0.45 || (sameRun >= 3 && frac >= 0.15)) break;
      }
    }
    return { cell: bestCell, depth: doneDepth, score: bestScore };
  }

  // --- 「相当」(v7.0)----------------------------------------------------------
  /**
   * 跟着玩家升降的对手:从 1 到 MATCH_MAX 级,界面上从不显示。每一级是
   *   base   从哪一档的搜索起(搜得多深、多宽、多久)
   *   plain  这一手只「一条线一条线地看」的概率(v9.0,见 plainMove);其余的手照 base 搜索
   *   own    一条条看时自己的进攻占多大分量(小 = 只顾着挡)
   *   guard  一条条看时提前破坏对手布局的分量(小 = 对手容易做出双三、四三)
   *   loose  一条条看时能放宽到多好的点:只在不低于最好那点 (1 - loose) 的几个里挑(v10.0,见 REVIEW-v9.0)
   *   hold   对手的活三摆在盘上时,认真找一手守得住的(v14.0,见 holding);最弱两级不找
   *   miss   漏看活三的倾向(再乘「这条线有多难看见」,见 hideOf),0 = 从不漏
   *   ms     覆盖 base 的每手时间
   * 对手已经成四,任何一级都会挡;自己能成五,任何一级都会下。
   * v7–v8 是「平时搜得很深,偶尔当没看见活三」:模拟棋手赢的局 98% 靠它送(REVIEW-v8.0)。
   * 数值由模拟棋手的对局尺定(scripts/bench-novice.mjs)。
   */
  const MATCH = [null,
    { base: "easy", plain: 1, own: 0.12, guard: 0.12, loose: 0.6, miss: 1.4 },
    { base: "easy", plain: 1, own: 0.25, guard: 0.1, loose: 0.65, miss: 0.35 },
    { base: "easy", plain: 1, own: 0.15, guard: 0, loose: 0.8, miss: 0, hold: 1 },
    { base: "easy", plain: 1, own: 0.25, guard: 0.04, loose: 0.7, miss: 0, hold: 1 },
    { base: "easy", plain: 1, own: 0.35, guard: 0.12, loose: 0.6, miss: 0, hold: 1 },
    { base: "easy", plain: 1, own: 0.5, guard: 0.3, loose: 0.5, miss: 0, hold: 1 },
    { base: "normal", plain: 1, own: 0.9, guard: 0.6, loose: 0.4, miss: 0, hold: 1 },
    { base: "normal", plain: 0.85, own: 1, guard: 0.7, loose: 0.35, miss: 0, hold: 1 },
    { base: "normal", plain: 0.6, own: 1, guard: 0.8, loose: 0.3, miss: 0, hold: 1 },
    { base: "normal", plain: 0.3, own: 1, guard: 0.8, loose: 0.25, miss: 0, hold: 1 },
    { base: "normal", plain: 0 },
    { base: "hard", plain: 0, ms: 600 },
    { base: "hard", plain: 0 },
    { base: "extreme", plain: 0 },
  ];
  const MATCH_MAX = MATCH.length - 1;
  function matchLevel(l) {
    const n = Math.round(Number(l));
    return MATCH[n >= 1 && n <= MATCH_MAX ? n : 5];
  }
  /** 这一级每手的时间上限(毫秒) */
  function matchBudget(l) { const L = matchLevel(l); return L.ms || profileFor(L.base, {}).budgetMs; }

  /**
   * side 在 cell 落子就成活四的那条线,有多难被人看见:1 上下,越大越难。
   * 斜的比横竖难,中间有空的比连着的难,子挤在一起比空旷处难。取最显眼的那一条。
   */
  function hideOf(side, cell) {
    const r = (cell / SZ) | 0, c = cell % SZ, me = side + 1;
    let crowd = 0;
    for (let y = Math.max(0, r - 2); y <= Math.min(SZ - 1, r + 2); y++)
      for (let x = Math.max(0, c - 2); x <= Math.min(SZ - 1, c + 2); x++) if (bd[y * SZ + x]) crowd++;
    let best = 9;
    for (let d = 0; d < 4; d++) {
      if (pat[(side * N + cell) * 4 + d] < B4) continue;
      const dr = DIRS[d][0], dc = DIRS[d][1];
      let run = 0;
      for (const k of [1, -1]) {
        let y = r + dr * k, x = c + dc * k;
        while (y >= 0 && y < SZ && x >= 0 && x < SZ && bd[y * SZ + x] === me) { run++; y += dr * k; x += dc * k; }
      }
      // 三颗连着、落在一头:一眼可见;落在中间(跳三)或还隔着空:要数一数
      const oneSide = run >= 3 && !(inLine(r + dr, c + dc, me) && inLine(r - dr, c - dc, me));
      const w = (dr && dc ? 1.35 : 0.55) * (oneSide ? 0.8 : 1.5) * (crowd >= 9 ? 1.35 : 0.8);
      if (w < best) best = w;
    }
    return Math.pow(best, 1.8); // 拉开:显眼的几乎不漏,难看见的才漏
  }
  function inLine(r, c, me) { return r >= 0 && r < SZ && c >= 0 && c < SZ && bd[r * SZ + c] === me; }
  /** side 所有「一落就成活四」的点里,最显眼的那一条有多难看见;没有则 0 */
  function threatHide(side) {
    let best = 0;
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell] || p4[side * N + cell] !== P_F4) continue;
      const h = hideOf(side, cell);
      if (!best || h < best) best = h;
    }
    return best;
  }
  /**
   * 没看见对手那条活三时下哪里:照自己的打算下 —— 把自己的棋连成更好的形,而不是随手一放。
   * 不碰对手能成活四的点(碰了就等于看见了)。
   */
  function ownPlan(side) {
    const op = 1 - side;
    let best = -1, bestSc = -1;
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell] || p4[op * N + cell] >= P_F3 || p4[side * N + cell] >= P_F4) continue;
      if (renjuB && side === 0 && forb[cell]) continue; // v3.3:「没看见活三」也不能看不见禁手
      const sc = score[side * N + cell] + (score[op * N + cell] >> 1);
      if (sc > bestSc) { bestSc = sc; best = cell; }
    }
    return best;
  }

  /**
   * 对手的威胁已经摆在盘上(再走一手就成活四)时,哪些手真的守得住(v14.0)。
   * 以前看见了活三就挡最近的一头,挡错边、挡完照样输的占了玩家赢局的三成(REVIEW-v14.0)。
   * 守得住 = 走完之后对手没有活四点、双三四三、连续冲四,也没有五步内的连续活三。一手都没有就返回 []。
   */
  function holding(side) {
    const op = 1 - side, out = [];
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell] || (renjuB && side === 0 && forb[cell]) || score[side * N + cell] + score[op * N + cell] <= 0) continue;
      make(cell, side + 1); hashXor(cell, side + 1);
      if (!wins(op, side)) out.push(cell);
      unmake(cell); hashXor(cell, side + 1);
    }
    aborted = false;
    return out;
  }
  /** 轮到 op 走,op 有没有算得出的必胜。先冲一个四、活三还在,不算守住 —— 那只是拖一手 */
  function wins(op, side) {
    if (has(op, P_FIVE) || has(op, P_F4)) return true;
    if ((has(op, P_43) || has(op, P_33)) && forkCells(op).length) return true;
    vcfNodes = VCF_NODE_CAP - 3000; resetVcfTT(); aborted = false;
    if (vcf(op, 12) >= 0) return true;
    if (has(side, P_FIVE)) return false;
    vctNodes = 0; vctCap = 4000; resetVctTT(); aborted = false;
    return vct(op, 5) >= 0;
  }

  /** 周围一圈有没有子 */
  function touches(cell) {
    const r = (cell / SZ) | 0, c = cell % SZ;
    for (let y = Math.max(0, r - 1); y <= Math.min(SZ - 1, r + 1); y++)
      for (let x = Math.max(0, c - 1); x <= Math.min(SZ - 1, c + 1); x++) if (bd[y * SZ + x]) return true;
    return false;
  }
  /** 一条线上的棋型值多少(PLAIN[棋型]):只认真的连上的,孤零零一颗不算;冲四(7)本来就不值多少 */
  const PLAIN = [0, 0, 1, 14, 60, 70, 260, 80];
  /**
   * 一条线一条线地看(v9.0):活三、冲四都认得、都会挡,但看不出两条线会在哪里会合,也不往后算。
   * 赢它要靠自己做出双三、四三,而不是等它漏。看漏活三只剩很少几回,且只漏难看见的。
   *
   * v10.0:选点不再靠加随机数。以前是把每一点的分乘上 0–2 的随机数再挑最高的,安静的局面里两成的子
   * 哪条线都不沾,冲四有八成是白冲(REVIEW-v9.0)—— 弱得像掷骰子。现在先按棋型排出好点,只在
   * 「差不多好」的几个里挑(lv.loose 越大挑得越宽);冲四不当成便宜先手,能接着做杀才冲。
   */
  function plainMove(side, lv, rnd) {
    const op = 1 - side;
    const blind = has(op, P_F4) && rnd() < Math.min(0.97, lv.miss * threatHide(op));
    // 对手的活三看见了,就只在守得住的几手里挑;自己先能成活四则不用守
    const keep = lv.hold && !blind && has(op, P_F4) && !has(side, P_F4) ? new Set(holding(side)) : null;
    let must = -1, mustSc = 0, top = 0;
    const quiet = [];
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell] || (renjuB && side === 0 && forb[cell]) || (keep && keep.size && !keep.has(cell))) continue;
      const deny = !(renjuB && op === 0 && forb[cell]); // 对手下不了的点不用抢
      let v = 0, m = 0, any = false; // m:活四以上 —— 看见了就会下、就会挡,不准只在安静的地方
      for (let d = 0; d < 4; d++) {
        const a = pat[(side * N + cell) * 4 + d], b = pat[(op * N + cell) * 4 + d];
        if (a > B1 || b > B1) any = true;
        if (a >= F4) m += 5e4; else v += PLAIN[a] * lv.own;
        if (!deny || (blind && b >= F4)) continue;
        if (b >= F4) m += 4e4; else v += PLAIN[b] * lv.guard;
      }
      if (!any) continue;
      if (!touches(cell)) v *= 0.35;                       // 人贴着战斗下,不爱往空处放
      if (p4[side * N + cell] === P_B4 || p4[side * N + cell] === P_B4P) v *= 0.35; // 单独一个冲四只是把自己的棋用掉
      if (m && m + v > mustSc) { mustSc = m + v; must = cell; }
      quiet.push({ cell: cell, v: v });
      if (v > top) top = v;
    }
    let best = must;
    if (best < 0 && quiet.length) {
      const near = quiet.filter((x) => x.v >= top * (1 - lv.loose));
      let k = rnd() * near.reduce((t, x) => t + x.v, 0);
      best = near[near.length - 1].cell;
      for (const x of near) if ((k -= x.v) <= 0) { best = x.cell; break; }
    }
    if (best >= 0) lastStage = blind && p4[op * N + best] !== P_F4 ? "plain-miss3" : "plain";
    return best;
  }

  /** 摆上这一盘,对 s 这一方问一句 */
  function onBoard(b, s, renju, ask) {
    const save = renjuB;
    try { renjuB = !!renju; resetFrom(b); return ask(s === "b" ? 0 : 1); } finally { renjuB = save; }
  }

  /**
   * 电脑这一手面前的局面有多紧(v7.0,只给落子节奏用):0 该挡 / 该赢,不用想;2 有活三以上的牵扯;1 其余。
   */
  function tension(board2d, me2, renju) {
    const saveRenju = renjuB;
    try {
      renjuB = !!renju;
      resetFrom(board2d);
      const side = me2 === "b" ? 0 : 1, op = 1 - side;
      if (has(side, P_FIVE) || has(op, P_FIVE)) return 0;
      for (const s of [side, op]) if (has(s, P_F4) || has(s, P_43) || has(s, P_33)) return 2;
      return 1;
    } finally { renjuB = saveRenju; }
  }

  // --- 档位 -------------------------------------------------------------------
  /** v10 的 JS 引擎每毫秒约多少节点(开发机实测:自由 330,连珠 175) */
  const jsRate = (opts) => (opts && opts.renju ? 175 : 330);
  function profileFor(difficulty, opts) {
    if (difficulty === "match") {
      const L = matchLevel(opts && opts.level);
      const p = profileFor(L.base, L.ms && typeof opts.timeMs !== "number" ? Object.assign({}, opts, { timeMs: L.ms }) : opts);
      // v11.0:内核快了几倍,每一级的强弱不能跟着变 —— 按原来 JS 引擎在这段时间里算得完的量封顶,
      // 深度、宽度也停在 v10 的「普通」。记录里的级数因此继续有效
      if (L.base === "normal") { p.maxDepth = 8; p.inner = [10, 7, 6]; }
      p.net = false;
      if (!p.nodeBudget) p.nodeBudget = Math.round(p.budgetMs * jsRate(opts));
      return p;
    }
    const extreme = difficulty === "extreme";
    const normal = difficulty === "normal";
    const easy = difficulty === "easy";
    let budget;
    if (typeof opts.nodeBudget === "number" && opts.nodeBudget > 0) budget = 0;
    else if (typeof opts.timeMs === "number") budget = opts.timeMs;
    else if (extreme) budget = opts.think === "fast" ? 1250 : opts.think === "deep" ? 4000 : 2500; // v3.2:5 → 2.5 秒
    else if (normal) budget = 400; // v10.0:240 → 400ms,仍在 500ms 的落子节奏里,等待不变
    else if (easy) budget = 240;
    else budget = opts.think === "fast" ? 800 : opts.think === "deep" ? 3500 : 2000;
    return {
      budgetMs: budget,
      nodeBudget: typeof opts.nodeBudget === "number" && opts.nodeBudget > 0 ? opts.nodeBudget : easy ? 240 * jsRate(opts) : 0, // 入门不随内核变快
      // v4.0:普通档收窄至浅中层,消除「入门 → 普通」+417 Elo 断崖;v10.0 放回一点(8 层、连冲 8 步);
      // 困难 / 极限保持完整 18 层与 20 步连冲。
      vcfDepth: easy ? 8 : normal ? 10 : 20,
      vcfAttack: easy ? 0 : normal ? 8 : 20,
      vctDepth: easy || normal ? 0 : extreme ? 7 : 5,
      vctCap: easy || normal ? 0 : extreme ? 8000 : 4000,
      maxDepth: easy ? 6 : normal ? 12 : 18,
      rootWidth: easy ? 16 : normal ? 16 : extreme ? 30 : 26,
      inner: easy ? [8, 6, 5] : normal ? [14, 10, 8] : extreme ? [20, 16, 12] : [18, 14, 11],
      sharp: !easy,
      net: !easy,
      timeManaged: !easy && !normal && !extreme,
    };
  }

  let lastStage = "";
  let lastInfo = null;
  /** 入门档漏掉活三的概率(见 aiMoveCore 1b)。v3.0:0.3 → 0.5。0.3 时实测四次只漏一次,
   *  只会挡冲四的新手对它只赢 26%;0.5 时五五开,「常常漏掉活三」也才属实(REVIEW-v2.1 §7)。 */
  const EASY_MISS = 0.5;
  let easySkipOwnF4 = false;

  function toRC(cell) { return { r: (cell / SZ) | 0, c: cell % SZ }; }
  /** 合法(连珠黑方不含禁手点)的空点里两方棋型分之和最高的一点;没有就 −1 */
  function bestLegal(side) {
    let best = -1, bestSc = -1;
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell] || (renjuB && side === 0 && forb[cell])) continue;
      const sc = score[cell] + score[N + cell];
      if (sc > bestSc) { bestSc = sc; best = cell; }
    }
    return best;
  }

  function aiMoveCore(opts) {
    const board2d = opts.board;
    const difficulty = opts.difficulty || "hard";
    const me2 = opts.side === "b" || opts.side === "w" ? opts.side : Core.opp(opts.humanColor || "b");
    const side = me2 === "b" ? 0 : 1;
    const op = 1 - side;
    const prof = profileFor(difficulty, opts || {});
    lastStage = ""; lastInfo = null; easySkipOwnF4 = false;
    renjuB = !!opts.renju;

    resetFrom(board2d);
    h1 = 0; h2 = 0;
    for (let cell = 0; cell < N; cell++) if (bd[cell]) hashXor(cell, bd[cell]);
    nodes = 0; // 每一手从零数(resetFrom 摆子也经 make,早退的阶段不能带着上一手的数)

    if (stones <= 2) {
      const bk = Util && Util.bookMove ? Util.bookMove(board2d, me2, opts) : null;
      if (bk) { lastStage = "book"; return bk; }
    }
    // 1) 成五 / 挡五
    if (has(side, P_FIVE)) { lastStage = "win"; return toRC(findCell(side, P_FIVE)); }
    if (has(op, P_FIVE)) {
      const blk = findCell(op, P_FIVE);
      // v3.3 连珠黑方:挡点是禁手就挡不了(输棋已定)—— 也不能把禁手点交出去指望出口换掉,
      // 交一手合法的、棋型分最高的点
      if (!(renjuB && side === 0 && forb[blk])) { lastStage = "blockwin"; return toRC(blk); }
      lastStage = "lost";
      return toRC(bestLegal(side));
    }

    nodes = 0; aborted = false;
    moveStartMs = nowMs(); moveBudgetMs = prof.budgetMs; timeManaged = prof.timeManaged;
    deadline = prof.budgetMs > 0 ? moveStartMs + prof.budgetMs : 0;
    nodeCap = prof.nodeBudget;
    // v10.0:同一局接着下,上一手算过的局面留着用;换了规则、档位,或者局面没有往前走(悔棋、新局、
    // 同一局面再问一次)就从空表开始 —— 同样的问题仍然得到同样的回答
    sharp = prof.sharp;
    const forWhom = difficulty + (renjuB ? "r" : "f");
    if (!sharp || opts.fresh || ttFor !== forWhom || stones <= ttStones || stones > ttStones + 2) ttGen = (ttGen % 250) + 1;
    ttFor = forWhom; ttStones = stones;
    killers.fill(-1);
    history.fill(0);

    // 1b) 入门的失误只在活三这一层:成五、挡冲四上面已经做完,永远做对;
    //     对手的活三按概率不挡,自己能走成活四时按概率错过。概率由对「普通」的对局尺定:
    //     普胜约七成,入门也要赢下至少一成(REVIEW-v1.65 §3 E2)。
    const rnd = typeof opts.rng === "function" ? opts.rng : Math.random;
    if (difficulty === "easy") {
      if (has(op, P_F4) && rnd() < EASY_MISS) {
        const own = ownPlan(side);
        if (own >= 0) { lastStage = "easy-miss3"; return toRC(own); }
      }
      if (has(side, P_F4) && rnd() < EASY_MISS) easySkipOwnF4 = true;
    }
    // 1c)「相当」的弱处(v9.0):这一手只一条线一条线地看
    if (difficulty === "match") {
      const lv = matchLevel(opts.level);
      // 只会挡的两方会僵住(禁手下三成的局 160 手不分胜负):60 手以后逐渐认真,到 100 手全靠搜索
      if (lv.plain > 0 && rnd() < lv.plain * Math.min(1, Math.max(0, (100 - stones) / 40))) {
        const cell = plainMove(side, lv, rnd);
        if (cell >= 0) return toRC(cell);
      }
    }

    // 2) 自己的冲四连杀
    vcfNodes = 0; resetVcfTT();
    let own = vcf(side, prof.vcfAttack);
    // 连珠档黑方:连杀的第一手若是禁手,这条杀不存在
    if (own >= 0 && opts.renju && side === 0 && Core.renjuForbidden(board2d, (own / SZ) | 0, own % SZ)) own = -1;
    if (own >= 0) { lastStage = "vcf"; return toRC(own); }

    // 2b) v5.0: 困难 / 极限档的连续活三+冲四组合算杀(VCT),仅在盘面已有活三/四三候选时启动,限时 ≤3% 预算
    if (prof.vctDepth > 0 && !aborted && (has(side, P_33) || has(side, P_F3P) || has(side, P_F3) || has(side, P_43))) {
      vctNodes = 0; vctCap = prof.vctCap;
      vctDeadline = deadline > 0 ? Math.min(deadline, moveStartMs + Math.max(12, moveBudgetMs * 0.03)) : 0;
      resetVctTT();
      let ownVct = vct(side, prof.vctDepth);
      vctDeadline = 0;
      if (ownVct >= 0 && opts.renju && side === 0 && Core.renjuForbidden(board2d, (ownVct / SZ) | 0, ownVct % SZ)) ownVct = -1;
      if (ownVct >= 0) { lastStage = "vct"; return toRC(ownVct); }
    }

    // 3) 根候选;对手若有连四杀,只留下挡得住的
    rootWidth = prof.rootWidth;
    inner = prof.inner;
    let n = genMoves(side, 0, prof.rootWidth, -1);
    let cands = Array.from(moveBuf[0].subarray(0, n));
    vcfNodes = 0; resetVcfTT();
    if (vcf(op, prof.vcfDepth) >= 0) {
      const safe = [];
      // 挡连四杀要看全部空点里的防点,不只看宽度内的前几名
      const all = [];
      // v3.3:连珠黑方的禁手点不进防点池(forb 在搜索树内与裁判一致,见 susList)
      const noForb = renjuB && side === 0;
      for (let cell = 0; cell < N; cell++) if (!bd[cell] && !(noForb && forb[cell]) && (score[side * N + cell] + score[op * N + cell]) > 0) all.push(cell);
      for (const cell of all) {
        make(cell, side + 1); hashXor(cell, side + 1);
        vcfNodes = 0; resetVcfTT();
        const still = has(side, P_FIVE) ? -1 : vcf(op, prof.vcfDepth);
        unmake(cell); hashXor(cell, side + 1);
        if (aborted) break; // 算到一半被预算截断的「挡得住」不作数
        if (still < 0) safe.push(cell);
        if (deadline > 0 && nowMs() >= deadline) break;
      }
      if (safe.length) {
        const rank = new Map(cands.map((c, i) => [c, i]));
        safe.sort((a, b) => (rank.has(a) ? rank.get(a) : 999) - (rank.has(b) ? rank.get(b) : 999));
        cands = safe;
        lastStage = "deny";
      }
    }
    // 连珠档黑方:根上先剔除禁手点。此前搜索常把禁手点选成最好的一手,交货时才被出口兜底
    // 换掉,换上的那手与搜索的计划无关(v1.68 连珠自对弈 24 局 40 次)。只在根上判:每点约
    // 13.5 µs,放进搜索内部则每手多出几秒(v1.55 量过)。全是禁手时不动,交给出口兜底。
    if (opts.renju && side === 0) {
      const legal = cands.filter((c) => !Core.renjuForbidden(board2d, (c / SZ) | 0, c % SZ));
      if (legal.length) cands = legal;
    }
    if (easySkipOwnF4) {
      easySkipOwnF4 = false;
      const rest = cands.filter((c) => p4[side * N + c] < P_F4);
      if (rest.length) { cands = rest; lastStage = "easy-miss4"; }
    }
    // 「相当」照搜索下的那些手也一样:眼前的活三要守得住(v14.0)
    if (difficulty === "match" && matchLevel(opts.level).hold && has(op, P_F4) && !has(side, P_F4)) {
      const keep = holding(side);
      if (keep.length) { const both = cands.filter((c) => keep.includes(c)); cands = both.length ? both : keep; }
    }
    if (cands.length === 1) { lastStage = lastStage || "forced"; return toRC(cands[0]); }
    // 4) 搜索
    const res = withNet(prof.net, () => searchRoot(side, prof.maxDepth, cands));
    lastStage = lastStage || "search";
    lastInfo = { depth: res.depth, score: res.score, nodes };
    return toRC(res.cell);
  }

  /** 交货前验一次:落点必须在盘内且为空。v1.65 基准里 48 局中出过一次占用点,按局面重放
   *  复现不了(取决于时限在哪一刻截断),所以在出口兜底,而不是赌它不再发生。 */
  function sane(board2d, mv) {
    if (mv && mv.r >= 0 && mv.r < SZ && mv.c >= 0 && mv.c < SZ && !board2d[mv.r][mv.c]) return mv;
    lastStage = "fallback";
    resetFrom(board2d); // 兜底按这一盘重算棋型分,不沿用搜索留下的状态
    let best = null, bestSc = -1;
    for (let r = 0; r < SZ; r++) for (let c = 0; c < SZ; c++) {
      if (board2d[r][c]) continue;
      const cell = r * SZ + c;
      const sc = score[cell] + score[N + cell];
      if (sc > bestSc) { bestSc = sc; best = { r, c }; }
    }
    return best;
  }

  function finishMove(opts, mv) {
    return Util.legalizeRenju(opts, Util.varyBySymmetry(opts.board, sane(opts.board, mv), opts));
  }

  function aiMove(opts) {
    // 出口闸统一由 GobanAiUtil 承接:对称变化只在最外层做一次,禁手合法性在最后验
    const mv = aiMoveCore(opts);
    return finishMove(opts, opts.avoid && opts.avoid.length ? elsewhere(opts, mv) : mv);
  }

  /**
   * 「相当」不下重样的棋(v8.0):这一手以前在同一局面下过,就在差不多好的几手里挑最少下过的;
   * 重复得越多,越肯退一步换(「相当」跟着输赢调级,强弱自己会找回来)。
   * 只在没有战术压力时换(挡、赢、连杀、漏看都不动);opts.avoid = [{r, c, n}] 由 GobanSession.seenMoves 给。
   * 「相当」每局都记;普通、困难、极限只记自己输的那些局(v17.7):堵的是背谱,强弱量过没有变(REVIEW-v17.7)。
   */
  const ELSE_MARGIN = 250, ELSE_NODES = 3000, ELSE_NODES_FIXED = 25000; // 固定档换的那一手算得深些,约多等 0.3 秒
  function elsewhere(opts, mv) {
    const used = (m) => { const a = opts.avoid.find((x) => x.r === m.r && x.c === m.c); return a ? a.n : 0; };
    if (!mv || !used(mv) || !/^(search|book)$/.test(lastStage)) return mv;
    const stage = lastStage, info = lastInfo, me = opts.side === "b" || opts.side === "w" ? opts.side : Core.opp(opts.humanColor || "b");
    const b = opts.board.map((row) => row.slice()), o = { renju: !!opts.renju, toMove: Core.opp(me), nodeBudget: ELSE_NODES }, fixed = opts.difficulty !== "match";
    const list = [];
    for (let r = 0; r < SZ; r++) for (let c = 0; c < SZ; c++) {
      if (b[r][c]) continue;
      let near = false;
      for (let i = -2; i <= 2 && !near; i++) for (let j = -2; j <= 2; j++) if (b[r + i] && b[r + i][c + j]) { near = true; break; }
      if (!near || (o.renju && me === "b" && Core.renjuForbidden(b, r, c))) continue;
      b[r][c] = me; list.push({ r: r, c: c, e: evaluateBoard(b, me, o) }); b[r][c] = "";
    }
    list.sort((x, y) => y.e - x.e);
    const top = list.slice(0, 8);
    if (fixed) o.nodeBudget = ELSE_NODES_FIXED;
    let own = top.find((x) => x.r === mv.r && x.c === mv.c);
    if (!own) top.push((own = { r: mv.r, c: mv.c, e: 0 }));
    for (const x of top) { b[x.r][x.c] = me; x.s = searchScore(b, me, o); b[x.r][x.c] = ""; }
    const good = top.filter((x) => x.s >= own.s - ELSE_MARGIN * used(mv)).sort((x, y) => used(x) - used(y) || y.s - x.s);
    lastStage = stage; lastInfo = info;
    if (fixed && used(good[0])) return mv;   // 差不多好的都输过:还是下认真算出来的那一手
    return { r: good[0].r, c: good[0].c };
  }

  /*
   * v3.3 复盘用的局面评估。复盘此前用 C1 的静态评估(Ai.evaluateBoard)画曲线、比较「实际着
   * vs 引擎首选」:C1 看不见形状,也不知道禁手 —— 引擎(C3)搜出来的深层战术手常被它判成
   * 「差不多」甚至更差,于是升不成「引擎更优」、退回软失着。这里换成 C3 自己的那一套:
   *   evaluateBoard  拟合过的棋型评估(搜索叶子用的同一个),加上一眼可见的胜负:盘面已有成五 /
   *                  轮到的一方有成五点 / 对手有两个成五点(或唯一挡点是黑的禁手)/ 活四对方无冲四可抢 /
   *                  轮到的一方有冲四连杀。连珠档黑的禁手点不算黑的点(forb)。
   *   searchScore    同一个评估上的一次小预算搜索(节点数封顶,确定性),给「这一手之后局面
   *                  到底怎样」一个看得见战术的分。
   * 两者都同步、在调用线程上跑(复盘在主线程,8 条失着 × 2 次 × 几千节点),不碰 worker。
   * 返回值以 me 的视角计;±WIN 量级表示已分胜负。
   */
  function setupEval(board2d, opts) {
    sharp = false; ttFor = "";
    renjuB = !!(opts && opts.renju);
    resetFrom(board2d);
    h1 = 0; h2 = 0;
    for (let cell = 0; cell < N; cell++) if (bd[cell]) hashXor(cell, bd[cell]);
    deadline = 0; nodeCap = 0; aborted = false; timeManaged = false;
    let nb = 0, nw = 0;
    for (let cell = 0; cell < N; cell++) { if (bd[cell] === 1) nb++; else if (bd[cell] === 2) nw++; }
    const tm = opts && (opts.toMove === "b" || opts.toMove === "w") ? opts.toMove : nb <= nw ? "b" : "w";
    return tm === "b" ? 0 : 1;
  }
  /** 盘面上是否已经存在成五(按当前规则):1 黑胜 · 2 白胜 · 0 未终局 */
  function existingWinner() {
    for (let cell = 0; cell < N; cell++) {
      const c = bd[cell];
      if (!c) continue;
      const r = (cell / SZ) | 0, col = cell % SZ;
      for (let d = 0; d < 4; d++) {
        const dr = DIRS[d][0], dc = DIRS[d][1];
        const pr = r - dr, pc = col - dc;
        if (pr >= 0 && pr < SZ && pc >= 0 && pc < SZ && bd[pr * SZ + pc] === c) continue;
        let n = 1;
        for (let y = r + dr, x = col + dc; y >= 0 && y < SZ && x >= 0 && x < SZ && bd[y * SZ + x] === c; y += dr, x += dc) n++;
        if (renjuB && c === 1 ? n === 5 : n >= 5) return c;
      }
    }
    return 0;
  }
  /** 轮到 side 时一眼可见的胜负:+1 side 胜,−1 side 负,0 未定 */
  function tacticalVerdict(side, vcfCap) {
    const op = 1 - side;
    if (has(side, P_FIVE)) return 1;
    const opFive = count(op, P_FIVE);
    if (opFive >= 2) return -1;
    if (opFive === 1) {
      if (renjuB && side === 0 && forb[findCell(op, P_FIVE)]) return -1;
      return 0;
    }
    if (has(side, P_F4) && fourPoints(op) === 0) return 1;
    if (vcfCap > 0) {
      vcfNodes = VCF_NODE_CAP - vcfCap;
      resetVcfTT();
      const f = vcf(side, 16);
      aborted = false;
      if (f >= 0 && !(renjuB && side === 0 && forb[f])) return 1;
    }
    return 0;
  }
  const EVAL_WIN = 1000000;
  function evaluateBoard(board2d, me, opts) {
    const saveRenju = renjuB;
    try {
      const side = setupEval(board2d, opts);
      const ew = existingWinner();
      if (ew) return (ew === 1 ? "b" : "w") === me ? EVAL_WIN : -EVAL_WIN;
      const v = tacticalVerdict(side, 3000);
      // v4.0:扣除空盘基线 EMPTY_SUM,消除空盘 +1313 幽灵先手与黑落天元判白优 −122 的反常
      const raw = v ? v * EVAL_WIN : stones === 0 ? 0 : evaluateClean(side);
      return (me === "b" ? 0 : 1) === side ? raw : -raw;
    } finally { renjuB = saveRenju; }
  }
  function searchScore(board2d, me, opts) {
    const saveRenju = renjuB;
    try {
      const side = setupEval(board2d, opts);
      const ew = existingWinner();
      if (ew) return (ew === 1 ? "b" : "w") === me ? EVAL_WIN : -EVAL_WIN;
      const v = tacticalVerdict(side, 4000);
      let raw;
      if (v) raw = v * EVAL_WIN;
      else {
        nodes = 0; nodeCap = (opts && opts.nodeBudget) || 4000; aborted = false;
        ttGen = (ttGen % 250) + 1;
        killers.fill(-1); history.fill(0);
        rootWidth = 20; inner = [12, 9, 7];
        const n = genMoves(side, 0, 20, -1);
        if (n === 0) raw = has(1 - side, P_FIVE) ? -EVAL_WIN : evaluate(side);
        else {
          const res = searchRoot(side, 10, Array.from(moveBuf[0].subarray(0, n)));
          raw = res.score === -Infinity ? evaluate(side) : res.score >= WIN_MIN ? EVAL_WIN : res.score <= -WIN_MIN ? -EVAL_WIN : res.score;
        }
        nodeCap = 0; aborted = false;
      }
      return (me === "b" ? 0 : 1) === side ? raw : -raw;
    } finally { renjuB = saveRenju; }
  }

  /**
   * Public VCF lookup for puzzles / oracle tests: returns first forcing move
   * `{ r, c }` within `maxD` follow-up fours, or `null`.
   */
  function findVCF(board2d, side, maxD, renju) {
    const saveRenju = renjuB;
    try {
      renjuB = !!renju;
      resetFrom(board2d);
      h1 = 0; h2 = 0;
      for (let cell = 0; cell < N; cell++) if (bd[cell]) hashXor(cell, bd[cell]);
      deadline = 0; nodeCap = 0; aborted = false; timeManaged = false;
      const s = side === "b" ? 0 : 1;
      vcfNodes = 0; resetVcfTT();
      const mv = vcf(s, (typeof maxD === "number" ? maxD : 6) + 1);
      if (mv < 0) return null;
      if (renjuB && s === 0 && forb[mv]) return null;
      return toRC(mv);
    } finally {
      renjuB = saveRenju;
    }
  }

  /**
   * Public VCT lookup (v5.0): returns first continuous-threat winning move `{ r, c }`
   * within `maxD` plies, or `null`.
   */
  function findVCT(board2d, side, maxD, renju, cap) {
    const saveRenju = renjuB;
    try {
      renjuB = !!renju;
      resetFrom(board2d);
      h1 = 0; h2 = 0;
      for (let cell = 0; cell < N; cell++) if (bd[cell]) hashXor(cell, bd[cell]);
      deadline = 0; nodeCap = 0; aborted = false; timeManaged = false;
      const s = side === "b" ? 0 : 1;
      vctNodes = 0; vctCap = typeof cap === "number" && cap > 0 ? cap : 10000;
      resetVctTT();
      const mv = vct(s, typeof maxD === "number" ? maxD : 5);
      if (mv < 0) return null;
      if (renjuB && s === 0 && forb[mv]) return null;
      return toRC(mv);
    } finally {
      renjuB = saveRenju;
    }
  }

  /**
   * 当前盘面(bd / p4 / 哈希都已就位)上 me 的每一个「验算过」的绝杀点:{ cell, kind }。
   * 棋型表说「四三 / 双三」只是形状;对手挡完、反冲四之后还杀不杀得成,是这里算的。
   * listForkMoves(练习)与 diagnosePosition(复盘 / 试下)都只认这一份 —— v5.0 时诊断直接念棋型,
   * 六成多的「可做杀」对手其实防得住(B27)。
   */
  function forkCells(me) {
    const op = 1 - me;
    // 盘面已有一步成五或对手已有一步成五时不属「做杀」题
    if (has(me, P_FIVE) || has(op, P_FIVE)) return [];
    const noForbMe = renjuB && me === 0;
    const noForbOp = renjuB && op === 0;
    const out = [];
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell] || (noForbMe && forb[cell])) continue;
      const q = p4[me * N + cell];
      if (q !== P_F4 && q !== P_43 && q !== P_33) continue;
      if (q === P_33 && noForbMe) continue;
      if (q === P_F4) {
        if (fourPoints(op) === 0) out.push({ cell: cell, kind: q });
        continue;
      }
      make(cell, me + 1); hashXor(cell, me + 1);
      let ok = false;
      if (q === P_43 && count(me, P_FIVE) === 1 && !has(op, P_FIVE)) {
        const blk = findCell(me, P_FIVE);
        if (noForbOp && forb[blk]) {
          ok = true;
        } else {
          make(blk, op + 1); hashXor(blk, op + 1);
          // 对手被迫挡冲四后,不能反成五且我方仍握有无解活四(且对手无反手冲四)
          if (!has(op, P_FIVE) && (has(me, P_FIVE) || (has(me, P_F4) && fourPoints(op) === 0))) ok = true;
          unmake(blk); hashXor(blk, op + 1);
        }
      } else if (q === P_33 && has(me, P_F4) && !has(op, P_FIVE) && fourPoints(op) === 0) {
        // 双三:对手挡任意一条活三(含反冲四),我方仍留有活四且对手无反冲四
        const defs = [];
        let opWin = false;
        for (let d = 0; d < N; d++) {
          if (bd[d] || (noForbOp && forb[d])) continue;
          const oq = p4[op * N + d];
          if (oq === P_FIVE || oq === P_F4) { opWin = true; break; }
          if (maxDir(me, d) >= B4 || oq >= P_B4) defs.push(d);
        }
        if (!opWin && defs.length > 0 && defs.length <= 10) {
          ok = true;
          for (let di = 0; di < defs.length; di++) {
            const d = defs[di];
            make(d, op + 1); hashXor(d, op + 1);
            const beats = !has(op, P_FIVE) && (has(me, P_FIVE) || (has(me, P_F4) && fourPoints(op) === 0));
            unmake(d); hashXor(d, op + 1);
            if (!beats) { ok = false; break; }
          }
        }
      }
      unmake(cell); hashXor(cell, me + 1);
      if (ok) out.push({ cell: cell, kind: q });
    }
    return out;
  }

  /**
   * v5.0:列出 side 一步就能走出不可挡绝杀(活四 / 双四 / 四三 / 双三)的全部合法空点。
   * 供战术练习「做杀」题型与实战错题派生使用,严格验算对手反手冲四与连珠禁手。
   */
  function listForkMoves(board2d, sideStr, renju) {
    const saveRenju = renjuB;
    try {
      renjuB = !!renju;
      resetFrom(board2d);
      h1 = 0; h2 = 0;
      for (let cell = 0; cell < N; cell++) if (bd[cell]) hashXor(cell, bd[cell]);
      deadline = 0; nodeCap = 0; aborted = false; timeManaged = false;
      return forkCells(sideStr === "b" ? 0 : 1).map((f) => toRC(f.cell));
    } finally {
      renjuB = saveRenju;
    }
  }

  /**
   * v5.0:后台快速局面判读(供盘上试下实时局势与战术提示)。
   * 返回黑方视角搜索分 + 当前行棋方的确定性战术诊断。
   */
  function evalPosition(board2d, toMove, opts) {
    const renju = !!(opts && opts.renju);
    const budget = (opts && opts.nodeBudget) || 5000;
    const scoreBlack = searchScore(board2d, "b", { renju: renju, toMove: toMove, nodeBudget: budget });
    const diag = diagnosePosition(board2d, toMove, { renju: renju, vcfBudget: 6000, vctBudget: 4000 });
    return { scoreBlack: scoreBlack, toMove: toMove, diag: diag };
  }

  /**
   * v4.0:整局小预算搜索扫描(默认 2500 节点/手,36 手约 150ms),返回每手从黑方视角的分值数组。
   * 放在 worker 里运行,彻底消除静态评估的冲四 ±0.95 锯齿,精准定位必死前的真实败着。
   */
  function reviewSweep(moves, opts) {
    const renju = !!(opts && opts.renju);
    const budget = (opts && opts.nodeBudget) || 2500;
    const scores = [0];
    const b = Core.emptyBoard();
    let winner = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const color = i % 2 === 0 ? "b" : "w";
      b[m.r][m.c] = color;
      if (!winner && Core.findWinRule(b, m.r, m.c, color, renju)) winner = color;
      if (winner) {
        scores.push(winner === "b" ? EVAL_WIN : -EVAL_WIN);
      } else {
        const toMove = i % 2 === 0 ? "w" : "b";
        scores.push(searchScore(b, "b", { renju: renju, toMove: toMove, nodeBudget: budget }));
      }
    }
    return scores;
  }

  /**
   * v13.0:输掉的一方最后一次还守得住,是在哪一手。
   *
   * 从终局往回走,在输方每一手**之前**的局面上让引擎替两边接着下:还会输,就再往前退;守住了,再换
   * 极限档下一遍确认。此前按分差挑,挑出来的点四成五已经救不回来(REVIEW-v13.0),「重下」等于重输一遍。
   *
   * 返回 { ply, best, why, at }:
   *   ply   那一手(0 = 时限之内没找到:是一步步被压过去的)
   *   best  当时引擎会下的那一手
   *   why   对手靠什么:five / open4 / vcf / fork / vct / ""(没有现成的杀,是主动权丢了)
   *   at    对手的那一点;说不出时是对局里他实际的应手
   * 每手限时而不是限节点:连杀搜索不计节点,限节点时最长要 18 秒。
   */
  // v17.6:按算了多少个局面停,不按时间 —— 机器忙的时候算得浅,同一局棋会说出两个答案。TURN_MAX_MS 只兜底,
  // 真撞上了就在结果里写明 cut,复盘不把这样的结论记下来
  const TURN_NODES = 25000, TURN_CHECK_NODES = 85000, TURN_ALL_NODES = 3600000, TURN_SPAN = 20, TURN_MAX_MS = 90000, TURN_BEHIND = 1800;
  function turningPoint(moves, loser, opts) {
    const renju = !!(opts && opts.renju), foe = Core.opp(loser);
    const until = nowMs() + TURN_MAX_MS, late = (ms) => nowMs() > until + ms && (out.cut = true);
    const out = { ply: 0, best: null, why: "", at: null };
    let spent = 0;                                                  // 整局一共算了多少,到量就停
    // 一方已经算出连杀就算他赢,不必下完
    const play = (n, budget, difficulty) => {
      const b = Core.boardAfter(moves, n), line = [];
      for (let k = n; k < n + TURN_SPAN && k < N; k++) {
        if (late(1000) || spent > TURN_ALL_NODES * 1.1) return { winner: foe, line: line }; // 来不及了:没试完的不算守得住
        const side = k % 2 ? "w" : "b";
        const m = aiMove({ board: b, side: side, difficulty: difficulty, renju: renju, nodeBudget: budget, vary: false, fresh: k === n });
        spent += nodes;
        if (!m || b[m.r][m.c]) return { winner: null, line: line };
        b[m.r][m.c] = side; line.push({ r: m.r, c: m.c });
        if (Core.findWinRule(b, m.r, m.c, side, renju)) return { winner: side, line: line };
        if (/^(vcf|vct)$/.test(lastStage)) return { winner: side, line: line };
      }
      // 没分出胜负:接下来已经明显落后,也不算守住
      if (searchScore(b, loser, { renju: renju, toMove: (n + line.length) % 2 ? "w" : "b", nodeBudget: 6000 }) < -TURN_BEHIND) return { winner: foe, line: line };
      return { winner: null, line: line };
    };
    let maybe = null;
    for (let i = moves.length; i > 0; i--) {
      if (((i - 1) % 2 ? "w" : "b") !== loser) continue;
      if (late(0) || spent > TURN_ALL_NODES) break;
      const pre = Core.boardAfter(moves, i - 1), did = moves[i - 1];
      if (searchScore(pre, loser, { renju: renju, toMove: loser, nodeBudget: 8000 }) <= -EVAL_WIN) continue;
      // 放着自己的五不下、对手要成五没去挡:错得明明白白,不拿粗筛去判
      const d0 = diagnosePosition(pre, loser, { renju: renju, vctBudget: 1 });
      if (d0.ownFive) {
        if (Core.findWinRule(Core.boardAfter(moves, i), did.r, did.c, loser, renju)) continue;
        out.ply = i; out.best = d0.ownFive;
        break;
      }
      // 漏挡的不推演:明摆着的不用算。上面已经排除了挡住也必输的
      if (d0.oppFives.length === 1 && (d0.oppFives[0].r !== did.r || d0.oppFives[0].c !== did.c)) {
        out.ply = i; out.best = d0.oppFives[0];
        break;
      }
      const first = play(i - 1, TURN_NODES, "hard");
      if (first.winner === foe) continue;
      const held = play(i - 1, TURN_CHECK_NODES, "extreme"), sure = held.winner !== foe && held.line.length > 0;
      const mine = (sure ? held : first).line[0];
      if (!mine || (mine.r === did.r && mine.c === did.c)) continue; // 引擎也这么下:错不在这一手
      if (!sure) { if (!maybe) maybe = { ply: i, best: mine }; continue; }
      out.ply = i; out.best = mine;
      break;
    }
    // 没有一处经得起第二遍:退而取离终局最近的那一处
    if (!out.ply && maybe) Object.assign(out, maybe);
    if (!out.ply) return out;
    const after = Core.boardAfter(moves, out.ply);
    const d = diagnosePosition(after, foe, { renju: renju, vctBudget: 20000 });
    const deep = d.ownFive || d.ownOpenFour || d.ownFork || d.ownVcf || d.ownVct ? null : findVCT(after, foe, 12, renju, 600000);
    const facts = [["five", d.ownFive], ["open4", d.ownOpenFour], ["vcf", d.ownVcf], ["fork", d.ownFork], ["vct", d.ownVct || deep]];
    const hit = facts.find((f) => f[1]);
    if (hit) { out.why = hit[0]; out.at = hit[1]; } else out.at = moves[out.ply] ? { r: moves[out.ply].r, c: moves[out.ply].c } : null;
    return out;
  }

  /**
   * v4.0:对当前局面提取确定性的五子棋战术事实(供复盘用五子棋语言解释失着,不编造):
   *   ownFive      己方一步成五点
   *   oppFives     对手一步成五点列表
   *   ownOpenFour  己方一步活四/双四点
   *   oppOpenFour  对手一步活四/双四点(即对手已有活三!)
   *   oppFork      对手一步四三/双三绝杀点
   *   ownVcf       己方连续冲四杀起点(≤12 步)
   *   renjuTrap    连珠黑方时,对手有成五威胁且唯一挡点是黑禁手
   */
  function diagnosePosition(board2d, sideStr, opts) {
    const saveRenju = renjuB;
    try {
      const renju = !!(opts && opts.renju);
      renjuB = renju;
      resetFrom(board2d);
      h1 = 0; h2 = 0;
      for (let cell = 0; cell < N; cell++) if (bd[cell]) hashXor(cell, bd[cell]);
      deadline = 0; nodeCap = 0; aborted = false; timeManaged = false;
      const me = sideStr === "b" ? 0 : 1;
      const op = 1 - me;
      const ownFiveC = has(me, P_FIVE) ? findCell(me, P_FIVE) : -1;
      const oppFives = [];
      for (let cell = 0; cell < N; cell++) {
        if (!bd[cell] && p4[op * N + cell] === P_FIVE) oppFives.push(toRC(cell));
      }
      const ownOpenFourC = has(me, P_F4) ? findCell(me, P_F4) : -1;
      // 只报验算过的(B27)。四三先于双三:四三带先手,对手没有喘息
      const pickFork = (side) => {
        if (!has(side, P_43) && !has(side, P_33)) return null;
        const fs = forkCells(side);
        return fs.find((f) => f.kind === P_43) || fs.find((f) => f.kind === P_33) || null;
      };
      const ownF = pickFork(me), oppF = pickFork(op);
      const ownForkC = ownF ? ownF.cell : -1;
      const oppOpenFourC = has(op, P_F4) ? findCell(op, P_F4) : -1;
      let renjuTrap = null;
      if (renjuB && me === 0 && oppFives.length === 1) {
        const blk = oppFives[0].r * SZ + oppFives[0].c;
        if (forb[blk]) renjuTrap = oppFives[0];
      }
      let ownVcf = null;
      if (ownFiveC < 0 && oppFives.length <= 1) {
        vcfNodes = VCF_NODE_CAP - ((opts && opts.vcfBudget) || 8000);
        resetVcfTT();
        const f = vcf(me, 12);
        aborted = false;
        if (f >= 0 && !(renjuB && me === 0 && forb[f])) ownVcf = toRC(f);
      }
      let ownVct = null;
      if (!ownVcf && ownFiveC < 0 && ownOpenFourC < 0 && ownForkC < 0 && oppFives.length === 0 && opts && opts.vctBudget > 0) {
        vctNodes = 0; vctCap = opts.vctBudget; resetVctTT();
        const t2 = vct(me, 5);
        aborted = false;
        if (t2 >= 0 && !(renjuB && me === 0 && forb[t2])) ownVct = toRC(t2);
      }
      return {
        ownFive: ownFiveC >= 0 ? toRC(ownFiveC) : null,
        oppFives: oppFives,
        ownOpenFour: ownOpenFourC >= 0 ? toRC(ownOpenFourC) : null,
        ownFork: ownForkC >= 0 ? toRC(ownForkC) : null,
        ownForkKind: ownF ? (ownF.kind === P_43 ? "43" : "33") : null,
        oppOpenFour: oppOpenFourC >= 0 ? toRC(oppOpenFourC) : null,
        oppFork: oppF ? toRC(oppF.cell) : null,
        oppForkKind: oppF ? (oppF.kind === P_43 ? "43" : "33") : null,
        ownVcf: ownVcf,
        ownVct: ownVct,
        renjuTrap: renjuTrap,
      };
    } finally { renjuB = saveRenju; }
  }

  /**
   * v4.0:三手交换(Swap2)电脑选「加两手」时,在已有 3 子的盘面上挑一对 (白4, 黑5),
   * 使落完第 5 手(轮白走)后局面最接近均势(|searchScore| 最小)。
   */
  function swap2Add2(board2d, opts) {
    const saveRenju = renjuB;
    try {
    const renju = !!(opts && opts.renju);
    const vary = !(opts && opts.vary === false);
    const rnd = opts && typeof opts.rng === "function" ? opts.rng : Math.random;
    // 取已有子附近 2 格内的空点,按 C3 棋型分收窄候选
    const b = board2d.map((row) => row.slice());
    renjuB = renju;
    resetFrom(b);
    const nearW = [];
    for (let cell = 0; cell < N; cell++) {
      if (bd[cell]) continue;
      const r = (cell / SZ) | 0, c = cell % SZ;
      let close = false;
      for (let dr = -2; dr <= 2 && !close; dr++) {
        for (let dc = -2; dc <= 2 && !close; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr >= 0 && rr < SZ && cc >= 0 && cc < SZ && bd[rr * SZ + cc]) close = true;
        }
      }
      if (!close) continue;
      nearW.push({ r: r, c: c, sc: score[N + cell] * 2 + score[cell] });
    }
    nearW.sort((a, x) => x.sc - a.sc);
    const wCands = nearW.slice(0, 6);
    const pairs = [];
    for (const w4 of wCands) {
      b[w4.r][w4.c] = "w";
      // 第 5 手(黑):看 3 格内有张力但不过分偏黑的若干候选(包括远离纠缠的均衡点)
      renjuB = renju;
      resetFrom(b);
      const bList = [];
      for (let cell = 0; cell < N; cell++) {
        if (bd[cell] || (renju && forb[cell])) continue;
        const r = (cell / SZ) | 0, c = cell % SZ;
        if (Math.abs(r - 7) > 4 || Math.abs(c - 7) > 4) continue;
        const sc = score[cell] + score[N + cell];
        if (sc > 0) bList.push({ r: r, c: c, sc: sc });
      }
      bList.sort((a, x) => x.sc - a.sc);
      // 兼顾局部好手与略松的均衡点
      const pickB = bList.slice(0, 6).concat(bList.slice(Math.max(6, bList.length - 2)));
      for (const b5 of pickB) {
        b[b5.r][b5.c] = "b";
        const sc = searchScore(b, "b", { renju: renju, toMove: "w", nodeBudget: 1500 });
        b[b5.r][b5.c] = "";
        pairs.push({ w4: { r: w4.r, c: w4.c }, b5: { r: b5.r, c: b5.c }, abs: Math.abs(sc), score: sc });
      }
      b[w4.r][w4.c] = "";
    }
    if (!pairs.length) return null;
    pairs.sort((a, x) => a.abs - x.abs);
    // 二次精算前 5 组候选(6000 节点/组 ≈ 20ms),消除浅搜噪声,确保落完 5 子后真正接近均势
    const refined = [];
    for (const p of pairs.slice(0, 5)) {
      b[p.w4.r][p.w4.c] = "w";
      b[p.b5.r][p.b5.c] = "b";
      const sc = searchScore(b, "b", { renju: renju, toMove: "w", nodeBudget: 6000 });
      b[p.w4.r][p.w4.c] = "";
      b[p.b5.r][p.b5.c] = "";
      refined.push({ w4: p.w4, b5: p.b5, abs: Math.abs(sc), score: sc });
    }
    refined.sort((a, x) => a.abs - x.abs);
    if (!vary) return [refined[0].w4, refined[0].b5];
    const top = refined.filter((p) => p.abs <= refined[0].abs + 180).slice(0, 3);
    const chosen = top[Math.min(top.length - 1, (rnd() * top.length) | 0)];
    return [chosen.w4, chosen.b5];
    } finally { renjuB = saveRenju; }
  }

  global.GobanAi3 = {
    aiMove,
    evaluateBoard,
    searchScore,
    reviewSweep,
    turningPoint,
    diagnosePosition,
    evalPosition,
    swap2Add2,
    findVCF,
    findVCT,
    listForkMoves,
    EVAL_WIN,
    lastStage: () => lastStage,
    lastInfo: () => lastInfo,
    profileFor,
    /** 后台线程带没带上 WebAssembly 内核 */
    kernel: () => !!KX,
    MATCH_MAX, matchBudget, tension, threatHide: (b, s, renju) => onBoard(b, s, renju, threatHide),
    fivePoints: (b, s, renju) => onBoard(b, s, renju, (side) => count(side, P_FIVE)),
    _debug: { sane, fbAt, nodes: () => nodes, PAT, P4OF, resetFrom, make, unmake, p4, pat, cnt, vcf, resetVcfTT, vct, resetVctTT, evaluate, evaluateClean, EMPTY_SUM, bd, score, sum, forb, setRenju: (on) => { renjuB = !!on; }, codes: { DEAD, B1, F1, B2, F2, B3, F3, B4, F4, FIVE }, combos: { P_NONE, P_F2, P_B3, P_22, P_B3P, P_F3, P_F3P, P_33, P_B4, P_B4P, P_43, P_F4, P_FIVE } },
  };
})(typeof window !== "undefined" ? window : globalThis);

/**
 * 档位 → 引擎,全应用只此一处(app.js、ai-worker.js、评测脚本都读它)。
 * 此前这张表写在三处(app.js 的 engineFor、worker 的 dispatch、bench 的 TIERS),
 * 改档位要记得改三遍。
 *   简 / 普 / 难 / 极 —— C3
 */
(function (global) {
  global.GobanTier = {
    engineFor: function (difficulty) {
      return global.GobanAi3 || global.GobanAi;
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
