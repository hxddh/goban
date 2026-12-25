#!/usr/bin/env bash
# 把 src/engine/kernel.c 编成 WebAssembly,写进 src/web/js/kernel.js(base64)。
#
#   ZIG=/path/to/zig bash scripts/build-kernel.sh           # 重新生成
#   ZIG=/path/to/zig bash scripts/build-kernel.sh --check   # 只核对仓库里的产物与源码一致
#
# 产物进仓库:node 里的测试、浏览器测试、打包都不需要 zig。zig 版本与 build.zig.zon 一致(0.16),
# 同一版本在各平台上编出来逐字节相同,所以构建机上能核对。
set -euo pipefail
cd "$(dirname "$0")/.."
ZIG="${ZIG:-zig}"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
# 两份:带 SIMD 的(评估网络那一层用),和不带的(老系统)。整数运算,结果逐位相同
for v in baseline baseline+simd128; do
  "$ZIG" cc -target wasm32-freestanding -mcpu=$v -O2 -fno-vectorize -fno-slp-vectorize -fwrapv -fno-sanitize=all -nostdlib \
    -Wl,--no-entry -Wl,--strip-all -Wl,-z,stack-size=1048576 -o "$tmp/$v.wasm" src/engine/kernel.c
done
node scripts/gen-kernel.mjs "$tmp/baseline+simd128.wasm" "$tmp/baseline.wasm" "${1:-}"
