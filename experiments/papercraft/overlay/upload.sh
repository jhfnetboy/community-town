#!/bin/bash
# Uploads ./dist to the map-storage directory "paperoverlay" (never towns / empty: upload wipes the target dir).
set -euo pipefail
cd "$(dirname "$0")"
export MAP_STORAGE_URL=https://often-priced-then-monster.trycloudflare.com/map-storage/
export UPLOAD_DIRECTORY=paperoverlay
MAP_STORAGE_API_KEY="$(grep '^MAP_STORAGE_AUTHENTICATION_TOKEN=' ../../../server/.env | cut -d= -f2-)"
export MAP_STORAGE_API_KEY
[ -n "$MAP_STORAGE_API_KEY" ] || { echo "no token"; exit 1; }
[ "$UPLOAD_DIRECTORY" = "paperoverlay" ] || exit 1
pnpm exec upload-wa-map
