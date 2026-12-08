#!/bin/sh
# build.sh: make dist/ (the baked map + the live 3D page under live/) from out/. Run from island-bake/.
#   DOORS=doors.json sh build.sh
set -e
cd "$(dirname "$0")"
rm -rf dist && mkdir -p dist/live/vendor/lib
node make-map.mjs --bake out/bake --grid out/walk.json --out dist --name paper-island --script track.js --doors "${DOORS:-doors.json}" \
  --map-name "晨光小岛（纸艺烘焙）" --map-description "Papercraft island (Three.js) baked to a 60-degree oblique picture; east pier goes to island-demo."
I=../island
cp $I/index.html $I/harness.js $I/scene.js $I/layout.js dist/live/
cp $I/vendor/lib/*.js dist/live/vendor/lib/
cp $I/vendor/LICENSE-papercraft dist/live/vendor/
du -ab dist | sort -k2 | awk '{print $1"\t"$2}'
