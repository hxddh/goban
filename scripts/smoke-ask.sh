#!/usr/bin/env bash
# 冒烟用:经 `native automate bridge` 问应用一句,只认编号对得上的回复。
#
#   bash scripts/smoke-ask.sh smoke '{"id":"smoke","command":"native.ping","payload":{}}'
#
# SDK 把每一次桥回复都写进同一个文件,应用自己的请求(比如启动时设窗口明暗)也写。它赶在我们读之前
# 回来,读到的就是别人的回复(v17.1 的 Mac 冒烟真的碰上了:问的是 smoke,读到 "id":"1")。
# 编号不对就再问;五次都对不上算失败。回复里说了什么由调用的人判断,这里不管。
set -u
id=$1 msg=$2
for i in 1 2 3 4 5; do
  out=$(native automate bridge "$msg") || true
  case $out in *"\"id\":\"$id\""*) printf '%s\n' "$out"; exit 0 ;; esac
  echo "第 $i 次读到的不是 $id 的回复:$out" >&2
  sleep 1
done
exit 1
