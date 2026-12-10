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
# 先做类型检查：把适配层临时放进克隆里的一个临时目录（用克隆的 tsconfig 和依赖），查完就删。
# vite 打包只去掉类型、不检查，Little City 的接口变了要在这里报出来。
chk="$LC/.townview-typecheck"; rm -rf "$chk"; mkdir -p "$chk"; trap 'rm -rf "$chk"' EXIT
cp "$here/townview.ts" "$chk/townview.ts"
printf '{ "extends": "../tsconfig.json", "include": ["townview.ts"] }\n' > "$chk/tsconfig.json"
# Little City 上游自己就有类型错误（它靠 vite 打包、不跑 tsc），所以只看适配层自己的报错。
# 要分清「tsc 没跑起来」和「跑了、适配层没有错」：tsc 非 0 退出时输出里必须是正常的 error TS 报错，否则当成工具故障。
set +e; tscout="$(pnpm exec tsc --noEmit -p "$chk/tsconfig.json" 2>&1)"; tscrc=$?; set -e
# 用 here-string 而不是管道：grep -q 命中后提前退出，输出超过管道缓冲（约 64KiB）时 printf 会收到 SIGPIPE，pipefail 下被 ! 读成「没有 error TS」
if [ $tscrc -ne 0 ] && ! grep -q 'error TS' <<<"$tscout"; then echo "tsc 没能运行：" >&2; printf '%s\n' "$tscout" | tail -5 >&2; exit 1; fi
errs="$(grep -E '^\.townview-typecheck/townview\.ts' <<<"$tscout" || true)"   # 没有匹配 = 适配层没有错（tsc 已确认跑过）
if [ -n "$errs" ]; then echo "townview.ts 类型检查没过：" >&2; echo "$errs" >&2; exit 1; fi
echo "townview.ts 类型检查通过"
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
