#!/bin/bash
# Uploads ./dist to the map-storage directory "paperlive" ONLY (upload wipes the target directory).
set -euo pipefail
cd "$(dirname "$0")"
export MAP_STORAGE_URL=https://often-priced-then-monster.trycloudflare.com/map-storage/
export UPLOAD_DIRECTORY=paperlive
[ "$UPLOAD_DIRECTORY" = "paperlive" ] || exit 1
MAP_STORAGE_API_KEY="$(grep '^MAP_STORAGE_AUTHENTICATION_TOKEN=' ../../../server/.env | cut -d= -f2-)"
export MAP_STORAGE_API_KEY
[ -n "$MAP_STORAGE_API_KEY" ] || { echo "no token"; exit 1; }
pnpm exec upload-wa-map
