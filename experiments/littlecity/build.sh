#!/bin/sh
# build.sh：Little City 小镇 → WorkAdventure 地图，一条龙。
#   ./build.sh [seed]          用种子长一个小镇（默认 7）
#   CODE=<分享码> ./build.sh   用玩家自己搭的小镇
# 需要：Little City 的克隆在 ${LC}（默认 ../../../littlecity.io），里面有 spike-wa/，并且 vite 开着。
# 页面地址用 URL（默认 http://127.0.0.1:5179）。
set -e
cd "$(dirname "$0")"
HERE=$(pwd)
LC=${LC:-$HERE/../../../littlecity.io}
SHARP=$HERE/node_modules/sharp/dist/index.mjs
EXIT_URL=${EXIT_URL:-/~/towns/island-demo.wam}
URL=${URL:-http://127.0.0.1:5179}
if [ -n "$CODE" ]; then SRC="--code $CODE"; else SRC="--seed ${1:-7}"; fi
mkdir -p "$HERE/shots"
(cd "$LC" && node spike-wa/bake.mjs $SRC --url "$URL" --out "$HERE/out" --sharp "$SHARP" --exit-url "$EXIT_URL" --check "$HERE/shots/fg-check.png")
rm -rf dist
node node_modules/../../papercraft/island-bake/make-map.mjs --bake out --grid out/walk.json --doors out/doors.json --out dist \
  --name little-town --script track.js --map-name "Little City 烘焙小镇（实验）" --map-description "Little City (MIT) 生成的小镇，烘焙成 WorkAdventure 地图" >/dev/null
node finish.mjs dist
cp "$HERE/out/live.json" "$HERE/dist/live.json"
ls -la dist
