#!/usr/bin/env bash
# 把 Little City 的渲染器打成一个 ES 模块 townview.js，输出到 web/live/（构建产物，不进仓库）。
# 用法：experiments/littlecity/live-view/build-live.sh
#   LC=<Little City 克隆目录>（默认和本仓库同级的 littlecity.io，里面要 pnpm install 过）
#   OUT=<输出目录>（默认 <仓库>/web/live）
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
LC="${LC:-$here/../../../../littlecity.io}"   # 默认：和本仓库同级的 littlecity.io
export LC
[ -d "$LC/node_modules/three" ] || { echo "Little City 克隆不在 $LC 或没装依赖（pnpm install）" >&2; exit 1; }
cd "$LC"
pnpm exec vite build --config "$here/vite.config.mjs"
out="${OUT:-$here/../../../web/live}"
f="$out/townview.js"
[ -s "$f" ] || { echo "没有产出 $f" >&2; exit 1; }
# 三维视图里不能有统计上报
if grep -qE 'posthog|phc_' "$f"; then echo "townview.js 里有 posthog/phc_ 统计代码，拒绝" >&2; exit 1; fi
# 记下用的是 Little City 哪个提交（线上 3D 渲染器要能复现）；克隆有未提交改动时也写明
rev="$(git -C "$LC" rev-parse HEAD)"; dirty=""; [ -n "$(git -C "$LC" status --porcelain -- src)" ] && dirty=" (src 有未提交改动)"
printf 'littlecity.io %s%s\nbuilt %s\n' "$rev" "$dirty" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$out/SOURCE.txt"
cat "$out/SOURCE.txt"
ls -l "$f"; gzip -c "$f" | wc -c | awk '{print "gzip 后 " $1 " 字节"}'
