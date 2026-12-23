#!/usr/bin/env python3
"""
生成 src/web/fonts/goban-serif.woff2:思源宋体(Noto Serif SC SemiBold)的界面用字子集。

为什么打包:标题和结果用宋体。macOS 自带宋体,Windows 只有笔画极细的中易宋体,两边一致只能自带。
只收 i18n.js 里出现过的字 + ASCII + 常用标点,全量 8 MB 以上,子集一两百 KB。
改了文案、多了新字,test-game 的「字体字符齐全」会失败,重跑这个脚本就行:

    pip install fonttools brotli
    npm pack @expo-google-fonts/noto-serif-sc && tar xzf *.tgz
    python3 scripts/gen-fonts.py package/600SemiBold/NotoSerifSC_600SemiBold.ttf

授权 SIL OFL 1.1,全文在 src/web/fonts/OFL.txt。子集改名 Goban Serif,不冒用原名。
"""
import re
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "src/web/fonts/goban-serif.woff2"

text = (ROOT / "src/web/js/i18n.js").read_text(encoding="utf-8")
text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
text = re.sub(r"^\s*//.*$", "", text, flags=re.M)
chars = {c for c in text if ord(c) >= 0x20}
chars |= {chr(i) for i in range(0x20, 0x7F)} | set("·…—–“”‘’、，。！？：；（）「」《》×\u00a0")

font = TTFont(sys.argv[1])
have = font.getBestCmap()
opts = subset.Options()
opts.flavor = "woff2"
opts.layout_features = ["kern", "liga", "halt", "palt"]
opts.hinting = False
opts.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
s = subset.Subsetter(opts)
s.populate(unicodes=[ord(c) for c in chars if ord(c) in have])
s.subset(font)
for rec in font["name"].names:
    if rec.nameID in (1, 4):
        rec.string = "Goban Serif"
    elif rec.nameID == 6:
        rec.string = "GobanSerif-SemiBold"
    elif rec.nameID == 3:
        rec.string = "GobanSerif-SemiBold;subset"
font.flavor = "woff2"
OUT.parent.mkdir(exist_ok=True)
font.save(OUT)
print(OUT.relative_to(ROOT), OUT.stat().st_size, "bytes,", len(font.getBestCmap()), "glyphs;",
      "not in source font:", "".join(sorted(c for c in chars if ord(c) not in have)))
