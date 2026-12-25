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
"$ZIG" cc -target wasm32-freestanding -mcpu=baseline -O2 -fwrapv -fno-sanitize=all -nostdlib \
  -Wl,--no-entry -Wl,--strip-all -Wl,-z,stack-size=1048576 -o "$tmp/kernel.wasm" src/engine/kernel.c
node scripts/gen-kernel.mjs "$tmp/kernel.wasm" "${1:-}"
