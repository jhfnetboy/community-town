#!/bin/sh
# upload.sh: 把 dist/ 传到 map-storage 的 littletown 目录（上传会先清空这个目录）。密钥从 server/.env 读，不打印。
set -e
cd "$(dirname "$0")"
DIR=littletown
KEY=$(grep -E '^MAP_STORAGE_AUTHENTICATION_TOKEN=' ../../server/.env | head -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")
[ -n "$KEY" ] || { echo "no MAP_STORAGE_AUTHENTICATION_TOKEN in server/.env" >&2; exit 1; }
DOMAIN=$(grep -E '^DOMAIN=' ../../server/.env | head -1 | cut -d= -f2-)
MAP_STORAGE_URL=https://$DOMAIN/map-storage/ MAP_STORAGE_API_KEY="$KEY" UPLOAD_DIRECTORY=$DIR \
  ../papercraft/island-bake/node_modules/.bin/upload-wa-map 2>&1 | grep -v -i "$KEY"
