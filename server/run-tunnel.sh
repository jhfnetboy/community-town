#!/bin/sh
# run-tunnel.sh：用 Cloudflare 命名隧道把本机的小镇服务（127.0.0.1:8930）挂到 .env 里 DOMAIN 那个固定域名上。
# 隧道令牌从 .env 的 TUNNEL_TOKEN 读，不打印。隧道的路由（域名 → 127.0.0.1:8930）在 Cloudflare 那边配置。
set -e
cd "$(dirname "$0")"
TUNNEL_TOKEN=$(grep -E '^TUNNEL_TOKEN=' .env | head -1 | cut -d= -f2-)
[ -n "$TUNNEL_TOKEN" ] || { echo "no TUNNEL_TOKEN in .env" >&2; exit 1; }
export TUNNEL_TOKEN
exec cloudflared tunnel --no-autoupdate run
