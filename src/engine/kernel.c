/*
 * C3 引擎的搜索内核(v11.0),编成 WebAssembly 在后台线程里跑。
 *
 * src/web/js/ai3.js 里同名函数的逐条对应:落子 / 提子后的棋型更新、禁手判定、VCF、VCT、negamax。
 * 同样的节点数下两边每一手完全相同(test-game「内核」有闸门);差别只在快慢。改了一边,另一边也要改。
 * 选点、档位、开局、「相当」都还在 ai3.js;数组放在这边的内存里,两边看的是同一份。
 *
 * 比 JS 快在:每个点每个方向的三进制码、四个方向合起来的下标都随落子加减,不从头数;「恰好成五」的点按
 * 位查表,不一格格试;候选只保留前 width 个,不反复扫;提子时总分整个还原。
 *
 * 编译:scripts/build-kernel.sh(zig 0.16 自带的 clang),产物是 src/web/js/kernel.js。
 */
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif
#include <stdint.h>

#define API(name) __attribute__((export_name(#name)))
#define SZ 15
#define N 225
#define NP4 13
#define MAX_PLY 64
#define WIN 10000000
#define WIN_MIN (WIN - 1000)
#define INF 1000000000
typedef int32_t i32;
typedef uint32_t u32;
typedef uint8_t u8;

__attribute__((import_module("env"), import_name("now"))) double now_ms(void);

enum { DEAD, B1, F1, B2, F2, B3, F3, B4, F4, FIVE };
enum { P_NONE, P_F2, P_B3, P_22, P_B3P, P_F3, P_F3P, P_33, P_B4, P_B4P, P_43, P_F4, P_FIVE };

/* ---- 由 ai3.js 填的表 ---- */
static u8 PAT[6561], P4OF[10000];
static i32 VAL[10], COMBO[NP4], zob[N * 4];
/* ---- 两边共用的盘面 ---- */
static int8_t bd[N];
static u8 pat[2 * N * 4], p4[2 * N], forb[N];
static i32 score[2 * N], cnt[2 * NP4], sum[2], history[2 * N];
static int16_t killers[MAX_PLY * 2];
/* ---- 标量:每次调用前由 ai3.js 写入,调用后读回 ---- */
static struct {
  i32 renju, h1, h2, nodes, nodeCap, aborted, vcfNodes, vtGen, vctNodes, vctCap, vctGen, ttGen, sharp, stones, w0, w1, w2, net;
} S;
static double T[2]; /* deadline, vctDeadline */

/* ---- 评估网络(见 docs/REVIEW-v11.0.md)----
 * 每个空点按「四个方向的棋型组合」归成 715 类,有子的点算第 0 类,每类对轮到的一方 / 对方各有一个 16 维的向量;
 * 全盘求和、截到 ±4,过一层 16 个单元,得到胜负的对数几率。权重由 ai3.js 从 net.js 填进来 */
#define NK 16
#define NCLS 716
static struct { int16_t l[NK][2 * NK], o[NK]; i32 lb[NK], ob, scale, pad[6]; int16_t emb[NCLS][2][NK]; } W __attribute__((aligned(64)));

static i32 MIX[10000]; /* 四个方向的棋型 → 分值 << 4 | 组合型 */
#define NW 57 /* 一方的下标占几个 64 位字(228 格,末三格空着) */
#define KS (NW * 4)
static uint16_t key[2 * KS] __attribute__((aligned(8))); /* 上表的下标:四个方向的棋型写成四位十进制。最高位 = 有子 */
#define K_STONE 0x8000
static const i32 KW[4] = {1000, 100, 10, 1};
static int16_t NB[N * 4 * 8];
static uint16_t code[2 * N * 4];
static const i32 P3[8] = {1, 3, 9, 27, 81, 243, 729, 2187};
static const int DR[4] = {0, 1, 1, 1}, DC[4] = {1, 0, 1, -1};

API(ptr) void *ptr(int k) {
  void *a[] = {PAT, P4OF, VAL, COMBO, zob, bd, pat, p4, forb, score, cnt, sum, history, killers, &S, T, &W};
  return a[k];
}

static inline int has(int s, int q) { return cnt[s * NP4 + q] > 0; }
static inline int count(int s, int q) { return cnt[s * NP4 + q]; }
static inline int fourPoints(int s) { const i32 *c = cnt + s * NP4; return c[P_FIVE] + c[P_F4] + c[P_43] + c[P_B4P] + c[P_B4]; }
static inline int findCell(int s, int q) {
  const u8 *p = p4 + s * N;
  for (int c = 0; c < N; c++) if (!bd[c] && p[c] == q) return c;
  return -1;
}
static inline int maxDir(int s, int cell) {
  const u8 *b = pat + (s * N + cell) * 4;
  int m = b[0];
  for (int i = 1; i < 4; i++) if (b[i] > m) m = b[i];
  return m;
}
static inline void hashXor(int cell, int color) { const i32 *z = zob + (cell * 2 + color - 1) * 2; S.h1 ^= z[0]; S.h2 ^= z[1]; }

/* ---- 禁手(与裁判 Core.renjuForbidden 逐条相同,见 ai3.js 的 fbAt)---- */
#define FC_BITS 16
#define FC_MASK ((1 << FC_BITS) - 1)
static i32 fcK1[1 << FC_BITS], fcK2[1 << FC_BITS], fh1, fh2;
static int8_t fcV[1 << FC_BITS];
static int16_t susList[N], susAt[N];
static int susN;
static i32 seen[N], seenStamp;
static inline void fhXor(int cell, int color) { const i32 *z = zob + (cell * 2 + color - 1) * 2; fh1 ^= z[0]; fh2 ^= z[1]; }
static void setSus(int cell, int on) {
  int at = susAt[cell];
  if (on) {
    if (at) return;
    susList[susN++] = (int16_t)cell; susAt[cell] = (int16_t)susN;
  } else if (at) {
    int last = susList[--susN];
    susList[at - 1] = (int16_t)last; susAt[last] = (int16_t)at;
    susAt[cell] = 0;
  }
}
static inline int in(int y, int x) { return y >= 0 && y < SZ && x >= 0 && x < SZ; }
static int runLen(int r, int c, int dr, int dc) {
  int n = 1;
  for (int y = r + dr, x = c + dc; in(y, x) && bd[y * SZ + x] == 1; y += dr, x += dc) n++;
  for (int y = r - dr, x = c - dc; in(y, x) && bd[y * SZ + x] == 1; y -= dr, x -= dc) n++;
  return n;
}
/* 一条线上 −5…−1、+1…+5 十格写成十位(第 0 位是 −5)。E5[黑子] = 补上哪一格就成过中心的恰好五连;
 * 再与空格相与就是成五点。活四 = 恰好两个,且相距 5 */
static uint16_t E5[1024];
#define OFF(b) ((b) < 5 ? (b) - 5 : (b) - 4)
static int exact5(int m) {
  int n = 1;
  for (int b = 5; b < 10 && (m >> b & 1); b++) n++;
  for (int b = 4; b >= 0 && (m >> b & 1); b--) n++;
  return n == 5;
}
static void lineBits(int r, int c, int d, int *black, int *empty) {
  int bl = 0, em = 0;
  for (int b = 0; b < 10; b++) {
    const int o = OFF(b), y = r + DR[d] * o, x = c + DC[d] * o;
    if (!in(y, x)) continue;
    const int v = bd[y * SZ + x];
    if (v == 1) bl |= 1 << b; else if (v == 0) em |= 1 << b;
  }
  *black = bl; *empty = em;
}
static inline int isOpenFour(int ks) {
  if (__builtin_popcount(ks) != 2) return 0;
  const int a = __builtin_ctz(ks), b = 31 - __builtin_clz(ks);
  return OFF(b) - OFF(a) == 5;
}
static int fbAt(int cell, int depth);
static int openThree(int r, int c, int d, int bl, int em, int depth) {
  for (int b = 1; b < 9; b++) {
    if (!(em >> b & 1)) continue;
    if (!isOpenFour(E5[bl | 1 << b] & em & ~(1 << b))) continue;
    if (depth < 4 && fbAt((r + DR[d] * OFF(b)) * SZ + c + DC[d] * OFF(b), depth + 1)) continue;
    return 1;
  }
  return 0;
}
static int fbAt(int cell, int depth) {
  if (bd[cell]) return 0;
  int r = cell / SZ, c = cell % SZ, res = 0, over = 0, five = 0;
  bd[cell] = 1;
  for (int d = 0; d < 4; d++) {
    int n = runLen(r, c, DR[d], DC[d]);
    if (n == 5) { five = 1; break; }
    if (n > 5) over = 1;
  }
  if (!five) {
    if (over) res = 1;
    else {
      int fours = 0, threes = 0, bl, em;
      for (int d = 0; d < 4; d++) {
        lineBits(r, c, d, &bl, &em);
        const int ks = E5[bl] & em;
        if (ks) fours += isOpenFour(ks) ? 1 : __builtin_popcount(ks);
        else if (openThree(r, c, d, bl, em, depth)) threes++;
      }
      if (fours >= 2 || threes >= 2) res = 1;
    }
  }
  bd[cell] = 0;
  return res;
}
static inline int suspect(const u8 *a) {
  if (a[0] >= F4 || a[1] >= F4 || a[2] >= F4 || a[3] >= F4) return 1;
  return (a[0] >= F3) + (a[1] >= F3) + (a[2] >= F3) + (a[3] >= F3) >= 2;
}
static int blackForbidden(int cell, const u8 *a) {
  if (a[0] == FIVE || a[1] == FIVE || a[2] == FIVE || a[3] == FIVE) {
    int five = 0, over = 0;
    for (int d = 0; d < 4; d++) {
      int n = runLen(cell / SZ, cell % SZ, DR[d], DC[d]);
      if (n == 5) five = 1; else if (n > 5) over = 1;
    }
    if (five) return 0;
    if (over) return 1;
  }
  if (!suspect(a)) return 0;
  u32 i = ((u32)fh1 ^ (u32)(cell + 1) * 0x9e3779b1u) & FC_MASK;
  i32 k2 = fh2 ^ cell;
  if (fcK1[i] == fh1 && fcK2[i] == k2) return fcV[i] == 1;
  int v = fbAt(cell, 0);
  fcK1[i] = fh1; fcK2[i] = k2; fcV[i] = (int8_t)v;
  return v;
}

API(netSize) int netSize(void) { return sizeof W; }

/* ---- 棋型的增减 ---- */
static inline void cellOut(int c) {
  sum[0] -= score[c]; cnt[p4[c]]--;
  sum[1] -= score[N + c]; cnt[NP4 + p4[N + c]]--;
}
static inline void sideIn(int s, int c) {
  const int i = s * N + c, x = MIX[key[s * KS + c]], q = x & 15, v = x >> 4;
  p4[i] = (u8)q; score[i] = v; sum[s] += v; cnt[s * NP4 + q]++;
}
static void blackInRenju(int c) {
  const u8 *a = pat + c * 4;
  int k = key[c], q = MIX[k] & 15, v = MIX[k] >> 4;
  forb[c] = 0;
  const int sus = suspect(a);
  setSus(c, sus);
  if (sus && blackForbidden(c, a)) { forb[c] = 1; q = 0; v = 0; }
  else if (q < P_FIVE) {
    /* 模式表看不见第 5 格的长连:冲四 / 活四的方向按「恰好五连」重数一遍 */
    for (int d = 0; d < 4; d++) {
      if (a[d] != F4 && a[d] != B4) continue;
      int bl, em;
      lineBits(c / SZ, c % SZ, d, &bl, &em);
      const int n = __builtin_popcount(E5[bl] & em);
      k += ((n >= 2 ? F4 : n == 1 ? B4 : DEAD) - a[d]) * KW[d];
    }
    q = MIX[k] & 15; v = MIX[k] >> 4;
  }
  p4[c] = (u8)q; score[c] = v; sum[0] += v; cnt[q]++;
}
static inline void cellIn(int c) {
  if (S.renju) blackInRenju(c); else sideIn(0, c);
  sideIn(1, c);
}

typedef struct { int16_t c; int8_t d; u8 k, a, b, p, q, f, same; i32 s, t; } Undo; /* d = −1:落子点;d = 4:嫌疑点重判 */
static Undo U[1 << 14];
static int usp, fsp;
static struct { int at; i32 s, t; } FR[512]; /* 这一手之前的撤销栈顶与两方总分 */
static inline Undo *save(int c, int d) {
  Undo *u = &U[usp++];
  u->c = (int16_t)c; u->d = (int8_t)d; u->same = 0;
  u->p = p4[c]; u->q = p4[N + c]; u->f = (u8)(forb[c] | (susAt[c] ? 2 : 0));
  u->s = score[c]; u->t = score[N + c];
  return u;
}

API(reset) void reset(void) {
  static int ready;
  if (!ready) {
    ready = 1;
    for (int i = 0; i < 10000; i++) MIX[i] = (VAL[i / 1000] + VAL[i / 100 % 10] + VAL[i / 10 % 10] + VAL[i % 10] + COMBO[P4OF[i]]) << 4 | P4OF[i];
    for (int m = 0; m < 1024; m++) for (int b = 0; b < 10; b++) if (!(m >> b & 1) && exact5(m | 1 << b)) E5[m] |= (uint16_t)(1 << b);
    for (int c = 0; c < N; c++) for (int d = 0; d < 4; d++) for (int k = 0; k < 8; k++) {
      const int o = k < 4 ? k - 4 : k - 3, y = c / SZ + DR[d] * o, x = c % SZ + DC[d] * o;
      NB[(c * 4 + d) * 8 + k] = (int16_t)(in(y, x) ? y * SZ + x : -1);
    }
  }
  usp = fsp = 0; S.stones = 0; fh1 = fh2 = 0; susN = 0;
  if (seenStamp > 1000000000) { seenStamp = 0; for (int c = 0; c < N; c++) seen[c] = 0; }
  for (int c = 0; c < N; c++) {
    forb[c] = 0; susAt[c] = 0;
    if (bd[c]) { S.stones++; fhXor(c, bd[c]); }
  }
  for (int i = 0; i < 2 * NP4; i++) cnt[i] = 0;
  sum[0] = sum[1] = 0;
  for (int c = 0; c < N; c++) {
    for (int s = 0; s < 2; s++) for (int d = 0, sumk = 0; d < 4; d++) {
      int v = 0;
      for (int k = 0; k < 8; k++) {
        const int n = NB[(c * 4 + d) * 8 + k];
        v += (n < 0 ? 2 : bd[n] == 0 ? 0 : bd[n] == s + 1 ? 1 : 2) * P3[k];
      }
      code[(s * N + c) * 4 + d] = (uint16_t)v;
      if (!bd[c]) pat[(s * N + c) * 4 + d] = PAT[v];
      sumk += pat[(s * N + c) * 4 + d] * KW[d]; key[s * KS + c] = (uint16_t)sumk;
    }
    if (bd[c]) { key[c] |= K_STONE; key[KS + c] |= K_STONE; p4[c] = p4[N + c] = 0; score[c] = score[N + c] = 0; }
    else cellIn(c);
  }
}

API(make) void make(int cell, int color) {
  FR[fsp].at = usp; FR[fsp].s = sum[0]; FR[fsp].t = sum[1]; fsp++;
  save(cell, -1);
  cellOut(cell);
  p4[cell] = p4[N + cell] = 0; score[cell] = score[N + cell] = 0;
  bd[cell] = (int8_t)color; key[cell] |= K_STONE; key[KS + cell] |= K_STONE;
  S.stones++; S.nodes++;
  const int renju = S.renju, w0 = color == 1 ? 1 : 2, w1 = 3 - w0;
  i32 st = 0;
  if (renju) { fhXor(cell, color); forb[cell] = 0; setSus(cell, 0); st = ++seenStamp; }
  for (int d = 0; d < 4; d++) {
    const int16_t *nb = NB + (cell * 4 + d) * 8;
    for (int k = 0; k < 8; k++) {
      const int n = nb[k];
      if (n < 0 || bd[n]) continue;
      const int i = n * 4 + d, j = i + N * 4, m = P3[7 - k]; /* 从那一点看过来,这颗子在它的第 7−k 格 */
      const u8 a = PAT[code[i] += (uint16_t)(w0 * m)], b = PAT[code[j] += (uint16_t)(w1 * m)];
      Undo *u;
      if (!renju && a == pat[i] && b == pat[j]) { u = &U[usp++]; u->c = (int16_t)n; u->d = (int8_t)d; u->k = (u8)k; u->same = 1; continue; }
      u = save(n, d);
      u->k = (u8)k; u->a = pat[i]; u->b = pat[j];
      cellOut(n);
      key[n] += (uint16_t)((a - pat[i]) * KW[d]); key[KS + n] += (uint16_t)((b - pat[j]) * KW[d]);
      pat[i] = a; pat[j] = b;
      cellIn(n);
      if (renju) seen[n] = st;
    }
  }
  if (!renju) return;
  if (color == 1) {
    /* 黑子还能影响第 5 格上的空点「恰好成五」与否 */
    const int r = cell / SZ, c = cell % SZ;
    for (int d = 0; d < 4; d++) for (int s = -1; s <= 1; s += 2) {
      const int y = r + DR[d] * 5 * s, x = c + DC[d] * 5 * s;
      if (!in(y, x)) continue;
      const int n = y * SZ + x;
      if (bd[n]) continue;
      const int p = pat[n * 4 + d];
      if (p == B4 || p == F4) { save(n, 4); cellOut(n); cellIn(n); seen[n] = st; }
    }
  }
  for (int i = 0; i < susN; i++) {
    const int c = susList[i];
    if (seen[c] == st) continue;
    if (blackForbidden(c, pat + c * 4) != forb[c]) { save(c, 4); cellOut(c); cellIn(c); }
  }
}

API(unmake) void unmake(int cell) {
  const int color = bd[cell], w0 = color == 1 ? 1 : 2, w1 = 3 - w0, renju = S.renju;
  if (renju) fhXor(cell, color);
  bd[cell] = 0; key[cell] &= ~K_STONE; key[KS + cell] &= ~K_STONE;
  S.stones--;
  const int start = FR[--fsp].at;
  while (usp > start) {
    const Undo *u = &U[--usp];
    const int c = u->c, d = u->d;
    if (d >= 0) {
      if (d < 4) {
        const int i = c * 4 + d, j = i + N * 4, m = P3[7 - u->k];
        code[i] -= (uint16_t)(w0 * m); code[j] -= (uint16_t)(w1 * m);
        if (u->same) continue;
        key[c] += (uint16_t)((u->a - pat[i]) * KW[d]); key[KS + c] += (uint16_t)((u->b - pat[j]) * KW[d]);
        pat[i] = u->a; pat[j] = u->b;
      }
      cnt[p4[c]]--; cnt[NP4 + p4[N + c]]--;
    }
    p4[c] = u->p; p4[N + c] = u->q;
    if (renju) { forb[c] = u->f & 1; setSus(c, u->f >> 1); }
    score[c] = u->s; score[N + c] = u->t;
    cnt[u->p]++; cnt[NP4 + u->q]++;
  }
  sum[0] = FR[fsp].s; sum[1] = FR[fsp].t;
}

static inline void go(int cell, int color) { make(cell, color); hashXor(cell, color); }
static inline void back(int cell, int color) { unmake(cell); hashXor(cell, color); }

/* ---- 预算 ---- */
static int outOfBudget(void) {
  if (S.aborted) return 1;
  if (S.nodeCap > 0 && S.nodes >= S.nodeCap) { S.aborted = 1; return 1; }
  if (T[0] > 0 && (S.nodes & 511) == 0 && now_ms() >= T[0]) { S.aborted = 1; return 1; }
  return 0;
}

/* ---- 连续冲四 / 连续威胁 ---- */
#define VCF_NODE_CAP 60000
#define VT_MASK ((1 << 15) - 1)
static i32 vtK[VT_MASK + 1], vtV[VT_MASK + 1], vctK[VT_MASK + 1], vctV[VT_MASK + 1];
API(clearVcf) void clearVcf(void) { for (int i = 0; i <= VT_MASK; i++) vtV[i] = 0; }
API(clearVct) void clearVct(void) { for (int i = 0; i <= VT_MASK; i++) vctV[i] = 0; }

API(vcf) int vcf(int me, int depth) {
  const int op = 1 - me, color = me + 1, opColor = 2 - me;
  if (has(me, P_FIVE)) return findCell(me, P_FIVE);
  if (depth <= 0 || ++S.vcfNodes > VCF_NODE_CAP || outOfBudget()) return -1;
  if (count(op, P_FIVE) >= 2) return -1;
  const int only = has(op, P_FIVE) ? findCell(op, P_FIVE) : -1;
  if (only < 0 && has(me, P_F4)) { const int f = findCell(me, P_F4); if (f >= 0) return f; }
  const int ti = (S.h1 ^ me) & VT_MASK;
  const i32 key2 = S.h2 ^ (me ? 0x55aa55aa : 0);
  if (vtK[ti] == key2) {
    const u32 v = (u32)vtV[ti];
    if (((v >> 16) & 0xff) == (u32)S.vtGen) {
      const int mv = (int)(v & 0x1ff) - 1;
      if (mv >= 0) return mv;
      if ((int)((v >> 10) & 0x3f) >= depth) return -1;
    }
  }
  const u8 *mine = p4 + me * N;
  for (int pass = 0; pass < 2; pass++) for (int cell = 0; cell < N; cell++) {
    if (bd[cell] || (only >= 0 && cell != only)) continue;
    const int q = mine[cell];
    if (pass == 0 ? q < P_B4P : q != P_B4) continue;
    go(cell, color);
    int win = -1;
    if (count(me, P_FIVE) >= 2 && !has(op, P_FIVE)) win = cell;
    else if (count(me, P_FIVE) == 1) {
      const int block = findCell(me, P_FIVE);
      if (S.renju && op == 0 && forb[block] && !has(op, P_FIVE)) win = cell;
      else if (!has(op, P_FIVE) || block == findCell(op, P_FIVE)) {
        go(block, opColor);
        if (vcf(me, depth - 1) >= 0) win = cell;
        back(block, opColor);
      }
    }
    back(cell, color);
    if (win >= 0) {
      if (!S.aborted) { vtK[ti] = key2; vtV[ti] = (S.vtGen << 16) | ((depth & 0x3f) << 10) | (win + 1); }
      return win;
    }
    if (S.aborted || S.vcfNodes > VCF_NODE_CAP) return -1;
  }
  if (!S.aborted && S.vcfNodes <= VCF_NODE_CAP) { vtK[ti] = key2; vtV[ti] = (S.vtGen << 16) | ((depth & 0x3f) << 10); }
  return -1;
}

static int vctOut(void) {
  if (S.vctNodes > S.vctCap) return 1;
  if (T[1] > 0 && (S.vctNodes & 63) == 0 && now_ms() >= T[1]) { S.vctNodes = S.vctCap + 1; return 1; }
  return outOfBudget();
}
#define VCT_OK (!S.aborted && S.vctNodes <= S.vctCap)
API(vct) int vct(int me, int depth) {
  const int op = 1 - me, color = me + 1, opColor = 2 - me;
  if (has(me, P_FIVE)) return findCell(me, P_FIVE);
  if (count(op, P_FIVE) >= 2) return -1;
  int only = -1;
  if (has(op, P_FIVE)) {
    only = findCell(op, P_FIVE);
    if (S.renju && me == 0 && forb[only]) return -1;
  }
  if (only < 0 && has(me, P_F4) && fourPoints(op) == 0) { const int f = findCell(me, P_F4); if (f >= 0) return f; }
  if (depth <= 0) return -1;
  S.vctNodes++;
  if (vctOut()) return -1;
  const int ti = (S.h1 ^ me) & VT_MASK;
  const i32 key2 = S.h2 ^ (me ? 0x33cc33cc : 0);
  if (vctK[ti] == key2) {
    const u32 v = (u32)vctV[ti];
    if (((v >> 16) & 0xff) == (u32)S.vctGen) {
      const int mv = (int)(v & 0x1ff) - 1;
      if (mv >= 0) return mv;
      if ((int)((v >> 10) & 0x3f) >= depth) return -1;
    }
  }
  const u8 *mine = p4 + me * N, *his = p4 + op * N;
  const i32 *sc = score + me * N;
  const int nfMe = S.renju && me == 0, nfOp = S.renju && op == 0;
  for (int pass = 0; pass < 2; pass++) for (int cell = 0; cell < N; cell++) {
    if (bd[cell] || (nfMe && forb[cell]) || (only >= 0 && cell != only)) continue;
    const int q = mine[cell];
    if (pass == 0 ? q < P_B4P : q != P_B4) continue;
    go(cell, color);
    int win = -1;
    if (count(me, P_FIVE) >= 2 && !has(op, P_FIVE)) win = cell;
    else if (count(me, P_FIVE) == 1) {
      const int block = findCell(me, P_FIVE);
      if (nfOp && forb[block] && !has(op, P_FIVE)) win = cell;
      else if (!has(op, P_FIVE) || block == findCell(op, P_FIVE)) {
        go(block, opColor);
        if (vct(me, depth - 1) >= 0) win = cell;
        back(block, opColor);
      }
    }
    back(cell, color);
    if (win >= 0) {
      if (VCT_OK) { vctK[ti] = key2; vctV[ti] = (S.vctGen << 16) | ((depth & 0x3f) << 10) | (win + 1); }
      return win;
    }
    if (!VCT_OK) return -1;
  }
  if (only < 0 && depth >= 3 && !has(op, P_F4)) {
    /* 活三:组合型高的在前,同型看分值,再同按位置(与 JS 的稳定排序一致);只看前 8 个 */
    int th[9], n = 0;
    for (int cell = 0; cell < N; cell++) {
      if (bd[cell] || (nfMe && forb[cell])) continue;
      const int q = mine[cell];
      if (q != P_33 && q != P_F3P && q != P_F3) continue;
      int i = n;
      while (i > 0 && (mine[th[i - 1]] < q || (mine[th[i - 1]] == q && sc[th[i - 1]] < sc[cell]))) { th[i] = th[i - 1]; i--; }
      th[i] = cell;
      if (n < 8) n++;
    }
    for (int k = 0; k < n; k++) {
      const int cell = th[k];
      go(cell, color);
      int won = 0;
      if (has(me, P_F4) && !has(op, P_FIVE)) {
        int defs[11], m = 0, opInstant = 0;
        for (int d = 0; d < N; d++) {
          if (bd[d] || (nfOp && forb[d])) continue;
          const int oq = his[d];
          if (oq == P_FIVE || oq == P_F4) { opInstant = 1; break; }
          if (maxDir(me, d) < B4 && oq < P_B4) continue;
          if (m <= 10) { /* 反手冲四在前;超过 10 个就不用排了 */
            int i = m < 10 ? m : 10;
            while (i > 0 && his[defs[i - 1]] < oq) { defs[i] = defs[i - 1]; i--; }
            defs[i] = d;
          }
          m++;
        }
        if (!opInstant && m == 0) won = 1;
        else if (!opInstant && m <= 10) {
          int all = 1;
          for (int i = 0; i < m; i++) {
            go(defs[i], opColor);
            const int r = vct(me, depth - 2);
            back(defs[i], opColor);
            if (r < 0 || !VCT_OK) { all = 0; break; }
          }
          if (all && VCT_OK) won = 1;
        }
      }
      back(cell, color);
      if (won) {
        if (VCT_OK) { vctK[ti] = key2; vctV[ti] = (S.vctGen << 16) | ((depth & 0x3f) << 10) | (cell + 1); }
        return cell;
      }
      if (!VCT_OK) return -1;
    }
  }
  if (VCT_OK) { vctK[ti] = key2; vctV[ti] = (S.vctGen << 16) | ((depth & 0x3f) << 10); }
  return -1;
}

/* ---- 搜索 ---- */
#define TT_BITS 20
#define TT_MASK ((1 << TT_BITS) - 1)
enum { EXACT, LOWER, UPPER };
static struct { i32 k, v, s; } tt[1 << TT_BITS]; /* v: 深度 8 · 类别 2 · 手+1 9 · 代 8 */

static uint16_t clsOf[10000], snap[2 * KS] __attribute__((aligned(8))); /* 空点的下标 → 类;上次累加时每个点的下标 */
static inline int cls(uint16_t x) { return x & K_STONE ? 0 : clsOf[x]; }
/* acc[哪一方][当作轮到方 / 对方]:这一方所有空点的向量和 */
#ifdef __wasm_simd128__
static int16_t acc[2][2][NK] __attribute__((aligned(16)));
#else
static int64_t emb4[NCLS][2][NK / 4], acc[2][2][NK / 4]; /* 四个 16 位数当一个 64 位整数加减:和不溢出就能原样拆回来 */
#endif
API(loadNet) void loadNet(void) {
  int n = 0;
  for (int i = 0; i < 10000; i++) {
    int d[4] = {i / 1000, i / 100 % 10, i / 10 % 10, i % 10};
    for (int a = 0; a < 3; a++) for (int b = a + 1; b < 4; b++) if (d[b] < d[a]) { const int t = d[a]; d[a] = d[b]; d[b] = t; }
    const int m = d[0] * 1000 + d[1] * 100 + d[2] * 10 + d[3];
    clsOf[i] = (uint16_t)(m == i ? ++n : clsOf[m]);
  }
  for (int i = 0; i < 2 * KS; i++) snap[i] = i % KS < N ? K_STONE : 0;
#ifdef __wasm_simd128__
  for (int s = 0; s < 2; s++) for (int r = 0; r < 2; r++) for (int j = 0; j < NK; j++) acc[s][r][j] = (int16_t)(W.emb[0][r][j] * N);
#else
  for (int k = 0; k < NCLS; k++) for (int r = 0; r < 2; r++) for (int j = 0; j < NK / 4; j++) {
    int64_t v = 0;
    for (int b = 3; b >= 0; b--) v = v * 65536 + W.emb[k][r][j * 4 + b];
    emb4[k][r][j] = v;
  }
  for (int s = 0; s < 2; s++) for (int r = 0; r < 2; r++) for (int j = 0; j < NK / 4; j++) acc[s][r][j] = emb4[0][r][j] * N;
#endif
}
#ifdef __wasm_simd128__
typedef int16_t Acc[2][2][NK];
#else
typedef int64_t Acc[2][2][NK / 4];
#endif
/* keep:把累加值推进到这个局面(里层节点);叶子只在副本上算 —— 兄弟叶子都从父节点出发,各改各的二十来个点 */
static i32 netEval(int me, int keep) {
  Acc tmp __attribute__((aligned(16)));
  if (!keep) __builtin_memcpy(tmp, acc, sizeof acc);
  void *at = keep ? (void *)acc : (void *)tmp;
#ifdef __wasm_simd128__
  int16_t (*A)[2][NK] = at;
#else
  int64_t (*A)[2][NK / 4] = at;
#endif
  const uint64_t *kw = (const uint64_t *)key; uint64_t *sw = (uint64_t *)snap;
  for (int s = 0; s < 2; s++) {
#ifdef __wasm_simd128__
    int16_t *q = A[s][0];
    v128_t a0 = wasm_v128_load(q), a1 = wasm_v128_load(q + 8), a2 = wasm_v128_load(q + 16), a3 = wasm_v128_load(q + 24);
#endif
    for (int w = s * NW; w < (s + 1) * NW; w++) { /* 一次比四个点 */
      if (kw[w] == sw[w]) continue;
      for (int i = w * 4, e = i + 4; i < e; i++) {
        if (key[i] == snap[i]) continue;
        const int a = cls(snap[i]), b = cls(key[i]);
        if (keep) snap[i] = key[i];
#ifdef __wasm_simd128__
        const int16_t *x = W.emb[a][0], *y = W.emb[b][0];
        a0 = wasm_i16x8_add(a0, wasm_i16x8_sub(wasm_v128_load(y), wasm_v128_load(x)));
        a1 = wasm_i16x8_add(a1, wasm_i16x8_sub(wasm_v128_load(y + 8), wasm_v128_load(x + 8)));
        a2 = wasm_i16x8_add(a2, wasm_i16x8_sub(wasm_v128_load(y + 16), wasm_v128_load(x + 16)));
        a3 = wasm_i16x8_add(a3, wasm_i16x8_sub(wasm_v128_load(y + 24), wasm_v128_load(x + 24)));
#else
        for (int r = 0; r < 2; r++) for (int j = 0; j < NK / 4; j++) A[s][r][j] += emb4[b][r][j] - emb4[a][r][j];
#endif
      }
    }
#ifdef __wasm_simd128__
    wasm_v128_store(q, a0); wasm_v128_store(q + 8, a1); wasm_v128_store(q + 16, a2); wasm_v128_store(q + 24, a3);
#endif
  }
  int16_t in_[2 * NK] __attribute__((aligned(16)));
#ifdef __wasm_simd128__
  for (int r = 0; r < 2; r++) for (int j = 0; j < NK; j += 8)
    wasm_v128_store(in_ + r * NK + j, wasm_i16x8_max(wasm_i16x8_splat(-1024), wasm_i16x8_min(wasm_i16x8_splat(1024), wasm_v128_load(A[r ? 1 - me : me][r] + j))));
#else
  for (int r = 0; r < 2; r++) for (int j = 0; j < NK / 4; j++) {
    int64_t v = A[r ? 1 - me : me][r][j];
    for (int b = 0; b < 4; b++) {
      const int16_t lo = (int16_t)v;
      v = (v - lo) >> 16;
      in_[r * NK + j * 4 + b] = (int16_t)(lo > 1024 ? 1024 : lo < -1024 ? -1024 : lo);
    }
  }
#endif
  int64_t out = (int64_t)W.ob;
  for (int h = 0; h < NK; h++) {
    i32 v = W.lb[h];
    const int16_t *w = W.l[h];
#ifdef __wasm_simd128__
    v128_t t = wasm_i32x4_const(0, 0, 0, 0);
    for (int i = 0; i < 2 * NK; i += 8) t = wasm_i32x4_add(t, wasm_i32x4_dot_i16x8(wasm_v128_load(w + i), wasm_v128_load(in_ + i)));
    t = wasm_i32x4_add(t, wasm_i32x4_shuffle(t, t, 2, 3, 0, 1));
    t = wasm_i32x4_add(t, wasm_i32x4_shuffle(t, t, 1, 0, 3, 2));
    v += wasm_i32x4_extract_lane(t, 0);
#else
    for (int i = 0; i < 2 * NK; i++) v += w[i] * in_[i];
#endif
    if (v > 0) out += (int64_t)v * W.o[h];
  }
  return (i32)(out * W.scale >> 28); /* 256 · 1024 · 1024 */
}

static inline i32 evaluate(int me, int keep) {
  if (S.net) return netEval(me, keep);
  const double x = sum[me] * 1.15 - sum[1 - me];
  return (i32)__builtin_floor(x + 0.5);
}

/* 优先级最高的 width 个,同分取位置靠前的 */
static int genMoves(int me, int ply, int width, int ttMove, int16_t *out) {
  const int op = 1 - me;
  if (has(op, P_FIVE)) {
    const int blk = findCell(op, P_FIVE);
    if (S.renju && me == 0 && forb[blk]) return 0;
    out[0] = (int16_t)blk;
    return 1;
  }
  const int mode = has(op, P_F4) ? 1 : has(op, P_43) ? 2 : 0, noForb = S.renju && me == 0;
  const i32 *sm = score + me * N, *so = score + op * N, *hi = history + me * N;
  const u8 *mine = p4 + me * N;
  const int k0 = killers[ply * 2], k1 = killers[ply * 2 + 1], cap = mode ? N : width;
  i32 pr[N];
  int n = 0;
  for (int cell = 0; cell < N; cell++) {
    if (bd[cell] || (noForb && forb[cell])) continue;
    if (mode) { if (maxDir(op, cell) < (mode == 1 ? B4 : B3) && mine[cell] < P_B4) continue; }
    else if (sm[cell] + so[cell] == 0) continue;
    i32 p = sm[cell] * 2 + so[cell] + (hi[cell] >> 4);
    if (cell == ttMove) p += 1 << 28;
    else if (cell == k0 || cell == k1) p += 1 << 24;
    int i = n;
    if (n == cap) { if (p <= pr[n - 1]) continue; i = n - 1; } else n++;
    while (i > 0 && pr[i - 1] < p) { pr[i] = pr[i - 1]; out[i] = out[i - 1]; i--; }
    pr[i] = p; out[i] = (int16_t)cell;
  }
  return n;
}

API(negamax) i32 negamax(int me, int depth, i32 alpha, i32 beta, int ply) {
  if (outOfBudget()) return 0;
  const int op = 1 - me;
  if (has(me, P_FIVE)) return WIN - ply;
  const int opFive = count(op, P_FIVE);
  if (opFive >= 2) return -(WIN - ply - 1);
  if (opFive == 0 && has(me, P_F4) && fourPoints(op) == 0) return WIN - ply - 3;
  if (ply >= MAX_PLY - 1) return evaluate(me, 0);

  int ttMove = -1;
  {
    const int i = S.h1 & TT_MASK;
    const u32 v = (u32)tt[i].v;
    if (tt[i].k == S.h2 && ((v >> 19) & 0xff) == (u32)S.ttGen) {
      i32 sc = tt[i].s;
      if (sc > WIN_MIN) sc -= ply; else if (sc < -WIN_MIN) sc += ply;
      const int flag = (v >> 8) & 3;
      ttMove = (int)((v >> 10) & 0x1ff) - 1;
      if ((int)(v & 0xff) >= depth && (flag == EXACT || (flag == LOWER && sc >= beta) || (flag == UPPER && sc <= alpha))) return sc;
    }
  }
  const int forced = opFive == 1;
  if (depth <= 0 && !forced) return evaluate(me, 0);
  if (S.sharp && !forced && depth <= 5 && beta < WIN_MIN && beta > -WIN_MIN && !has(op, P_F4) && !has(op, P_43) && !has(op, P_33)) {
    const i32 e = evaluate(me, 1);
    if (e - 400 * depth >= beta) return e;
  }
  int16_t moves[N];
  const int n = genMoves(me, ply, ply <= 2 ? S.w0 : ply <= 4 ? S.w1 : S.w2, ttMove, moves);
  if (n == 0) return forced ? -(WIN - ply - 1) : evaluate(me, 0);
  if (S.net && depth == 1) netEval(me, 1);
  const int color = me + 1, inThreat = forced || has(op, P_F4), nd = forced ? depth : depth - 1;
  const i32 a0 = alpha;
  i32 best = -INF;
  int bestMove = moves[0];
  for (int i = 0; i < n; i++) {
    const int cell = moves[i];
    const int quiet = !inThreat && depth >= 3 && i >= 3 && p4[me * N + cell] < P_F3 && p4[op * N + cell] < P_F3;
    go(cell, color);
    i32 sc;
    if (i == 0) sc = -negamax(op, nd, -beta, -alpha, ply + 1);
    else {
      sc = alpha + 1;
      if (quiet) sc = -negamax(op, nd - (i >= 7 && depth >= 5 ? 2 : 1), -alpha - 1, -alpha, ply + 1);
      if (sc > alpha) {
        sc = -negamax(op, nd, -alpha - 1, -alpha, ply + 1);
        if (sc > alpha && sc < beta) sc = -negamax(op, nd, -beta, -alpha, ply + 1);
      }
    }
    back(cell, color);
    if (S.aborted) return 0;
    if (sc > best) { best = sc; bestMove = cell; }
    if (sc > alpha) alpha = sc;
    if (alpha >= beta) {
      int16_t *k = killers + ply * 2;
      if (cell != k[0]) { k[1] = k[0]; k[0] = (int16_t)cell; }
      history[me * N + cell] += depth * depth;
      break;
    }
  }
  i32 s = best;
  if (s > WIN_MIN) s += ply; else if (s < -WIN_MIN) s -= ply;
  const int i = S.h1 & TT_MASK;
  tt[i].k = S.h2; tt[i].s = s;
  tt[i].v = (i32)((u32)(depth & 0xff) | (u32)(best <= a0 ? UPPER : best >= beta ? LOWER : EXACT) << 8 | (u32)(bestMove + 1) << 10 | (u32)S.ttGen << 19);
  return best;
}
