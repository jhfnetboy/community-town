// Map script (runs in WorkAdventure's hidden, sandboxed script iframe).
// Its only job: mount the Three.js overlay page. All sync/input logic lives in overlay.html,
// which talks to the WA API directly (allowApi: true).
//
// Test switches, read from the room URL hash (e.g. .../paper-a.wam#mode=inset):
//   mode=full     (default) UI website covering the whole viewport
//   mode=inset    UI website with a 72px top margin (leaves the action bar strip uncovered)
//   mode=embedded embedded website pinned on the map (in-game DOM element) covering the whole map
//   mode=off      no overlay (baseline for performance numbers)
//   keys=...      forwarded to overlay.html (keyboard strategy: none | prevent | focus | dispatch)
//   xo=<port>     test only: load overlay.html cross-origin from http://localhost:<port>/
WA.onInit().then(async () => {
    const params = WA.room.hashParameters || {};
    const mode = params.mode || "full";
    const keys = params.keys || "prevent";
    // xo=<port>: load the overlay from http://localhost:<port>/ instead (test only: a cross-origin overlay)
    const base = params.xo ? "http://localhost:" + params.xo + "/overlay.html" : "overlay.html";
    const url = base + "#keys=" + keys + "&mode=" + mode;
    console.info("[paper-overlay] map script ready, mode =", mode);
    if (mode === "off") return;

    if (mode === "embedded") {
        // In-map iframe, fixed to the map, covering the map plus a margin on every side. It lives in the game
        // layer, i.e. underneath ALL of WorkAdventure's own UI (action bar, video boxes, chat, popups).
        const map = await WA.room.getTiledMap();
        const M = 1600;
        WA.room.website.create({
            name: "paper-overlay",
            url: url + "&ox=" + -M + "&oy=" + -M,
            position: { x: -M, y: -M, width: map.width * map.tilewidth + 2 * M, height: map.height * map.tileheight + 2 * M },
            visible: true,
            allowApi: true,
            origin: "map",
            scale: 1,
        });
        return;
    }

    const site = await WA.ui.website.open({
        url,
        allowApi: true,
        visible: true,
        position: { vertical: "top", horizontal: "left" },
        size: { width: "100%", height: mode === "inset" ? "calc(100% - 72px)" : "100%" },
        margin: mode === "inset" ? { top: "72px" } : undefined,
    });
    console.info("[paper-overlay] ui website opened", site.id);
}).catch((e) => console.error("[paper-overlay] map script failed", e));
