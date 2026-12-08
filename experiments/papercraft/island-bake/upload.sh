#!/bin/sh
# upload.sh: send dist/ to map-storage directory "paperisland" (the upload empties that directory first). The key is read
# from server/.env and never printed.
set -e
cd "$(dirname "$0")"
DIR=paperisland
case "$DIR" in paperisland) ;; *) echo "refusing: UPLOAD_DIRECTORY must be paperisland" >&2; exit 1;; esac
KEY=$(grep -E '^MAP_STORAGE_AUTHENTICATION_TOKEN=' ../../../server/.env | head -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")
[ -n "$KEY" ] || { echo "no MAP_STORAGE_AUTHENTICATION_TOKEN in server/.env" >&2; exit 1; }
MAP_STORAGE_URL=https://often-priced-then-monster.trycloudflare.com/map-storage/ MAP_STORAGE_API_KEY="$KEY" UPLOAD_DIRECTORY=$DIR \
  ./node_modules/.bin/upload-wa-map 2>&1 | grep -v -i "$KEY"
