#!/usr/bin/env python3
"""
训练评估网络,写出 src/web/js/net.js(v11.0)。

    pip install numpy torch
    python3 scripts/train/train.py DIR --secs 110

DIR 是 scripts/train/data.mjs 的输出。每个空点按四个方向的棋型(不分次序)归成 715 类,有子的点算第 0 类;
每类对轮到的一方 / 对方各一个 16 维向量,全盘求和、截到 ±4,过 16 个单元,得到轮到方获胜的对数几率。
与 src/engine/kernel.c 的 netEval 一一对应;改了形状两边一起改。
"""
import argparse, base64, glob, struct, time
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
K, H, NCLS = 16, 16, 716
SCALE = 700  # 对数几率 1 = 700 分,与搜索里剪枝的余量同一把尺

ap = argparse.ArgumentParser()
ap.add_argument("dir"); ap.add_argument("--secs", type=float, default=110);
ap.add_argument("--net-labels", default="", help="哪些 leaf 文件是 --net 打的标签(逗号分隔的子目录名)")
a = ap.parse_args()

cls = np.zeros(65536, np.int64)
ids = {}
for i in range(10000):
    cls[i] = ids.setdefault("".join(sorted("%04d" % i)), len(ids) + 1)


def load(pattern):
    X, y = [], []
    for f in sorted(glob.glob(pattern)):
        r = np.fromfile(f, np.dtype([("x", np.uint16, (225, 2)), ("y", np.float32)]))
        X.append(cls[r["x"]].astype(np.int16)); y.append(r["y"])
    return (np.concatenate(X), np.concatenate(y)) if X else (np.zeros((0, 225, 2), np.int16), np.zeros(0, np.float32))


def curve(s):
    """旧评估搜出来的分 → 胜率。系数由主线局面的胜负拟合(REVIEW-v11.0)"""
    z = -0.0528 * np.arcsinh(s / 300) - 0.0701 * np.arcsinh(s / 1000) + 2.2510 * np.arcsinh(s / 3000) - 0.0165
    return np.where(s > 9e5, 0.995, np.where(s < -9e5, 0.005, 1 / (1 + np.exp(-z)))).astype(np.float32)


class Net(nn.Module):
    def __init__(self):
        super().__init__()
        self.a, self.b = nn.EmbeddingBag(NCLS, K, mode="sum"), nn.EmbeddingBag(NCLS, K, mode="sum")
        for e in (self.a, self.b): nn.init.normal_(e.weight, 0, 0.01)
        self.l, self.o = nn.Linear(2 * K, H), nn.Linear(H, 1)

    def forward(self, x):
        x = x.long()
        return self.o(F.relu(self.l(torch.clamp(torch.cat([self.a(x[:, :, 0]), self.b(x[:, :, 1])], 1), -4, 4))))[:, 0]


def train():
    Xm, ym = load(f"{a.dir}/main*.rec")
    Xl, yl = load(f"{a.dir}/leaf*.rec"); yl = curve(yl)
    for d in filter(None, a.net_labels.split(",")):
        X2, y2 = load(f"{a.dir}/{d}/leaf*.rec")
        Xl, yl = np.concatenate([Xl, X2]), np.concatenate([yl, np.clip(1 / (1 + np.exp(-np.clip(y2, -9e3, 9e3) / SCALE)), 0.005, 0.995).astype(np.float32)])
    p = np.random.default_rng(1).permutation(len(Xl)); nv = len(Xl) // 15
    Xv, yv = torch.tensor(Xl[p[:nv]]), torch.tensor(yl[p[:nv]])
    Xl, yl, Xm, ym = torch.tensor(Xl[p[nv:]]), torch.tensor(yl[p[nv:]]), torch.tensor(Xm), torch.tensor(ym)
    torch.manual_seed(1)
    n = Net(); opt = torch.optim.Adam(n.parameters(), 4e-3); t0 = time.time(); i = 0
    while (t := (time.time() - t0) / a.secs) < 1:
        for g in opt.param_groups: g["lr"] = 4e-3 * max(0.02, 1 - t)
        ix, iy = torch.randint(0, len(yl), (1024,)), torch.randint(0, len(ym), (358,))
        loss = F.binary_cross_entropy_with_logits(n(torch.cat([Xl[ix], Xm[iy]])), torch.cat([yl[ix], ym[iy]]))
        opt.zero_grad(); loss.backward(); opt.step(); i += 1
        if i % 8 == 0:
            with torch.no_grad():
                for e in (n.a, n.b): e.weight.clamp_(-1.9, 1.9)
    with torch.no_grad():
        q = torch.cat([n(Xv[j:j + 4096]) for j in range(0, nv, 4096)])
        print(i, "步,叶子上与标签同向", round(((q > 0) == (yv > 0.5)).float().mean().item(), 4))
        i16 = lambda v, s: np.round(v.numpy() * s).astype(np.int16).tobytes()
        return (i16(n.l.weight, 1024) + i16(n.o.weight[0], 1024) + np.round(n.l.bias.numpy() * 2 ** 18).astype(np.int32).tobytes()
                + struct.pack("<ii", int(np.clip(round(float(n.o.bias[0]) * 2 ** 28), -2 ** 31 + 1, 2 ** 31 - 1)), SCALE) + bytes(24)
                + i16(torch.stack([n.a.weight, n.b.weight], 1), 256))


out = ROOT / "src/web/js/net.js"
s = out.read_text(encoding="utf-8")
i = s.index('const B64 = "') + len('const B64 = "')
out.write_text(s[:i] + base64.b64encode(train()).decode() + s[s.index('"', i):], encoding="utf-8")
print("wrote", out)
