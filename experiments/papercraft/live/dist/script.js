// Map script (WorkAdventure's hidden, sandboxed script iframe). Its only job: pin the Papercraft island overlay
// (overlay.html, which talks to the WA API itself: allowApi) over the whole map as an in-map embedded website.
//
// Room URL hash switches (e.g. .../island.wam#pr=0.75&blur=4):
//   mode=off            no overlay (performance baseline); default: embedded
//   keys=prevent|focus|none   keyboard strategy in the overlay (default prevent)
//   names=hide|show     hide WA's own name tags (needs the overlay to be same-origin with play) (default hide)
//   pr, blur, shadow, dist, life   render knobs forwarded to the overlay (see overlay.html)
//   ov=<absolute url>   load overlay.html from another host (cross-origin experiments)
WA.onInit().then(async () => {
    const h = WA.room.hashParameters || {};
    const mode = h.mode || "embedded";
    console.info("[paper-live] map script ready, mode =", mode);
    if (mode === "off") return;
    const map = await WA.room.getTiledMap();
    const M = 1600; // the iframe covers the map plus a margin (the sea past the edges when the camera is near them)
    const q = new URLSearchParams();
    for (const k of ["keys", "names", "pr", "blur", "shadow", "dist", "life", "ss", "res"]) if (h[k] !== undefined) q.set(k, h[k]);
    q.set("ox", String(-M)); q.set("oy", String(-M));
    const base = h.ov ? decodeURIComponent(h.ov) : "overlay.html"; // WA hands hash parameters over still URL-encoded
    WA.room.website.create({
        name: "paper-live",
        url: base + "?" + q.toString(),
        position: { x: -M, y: -M, width: map.width * map.tilewidth + 2 * M, height: map.height * map.tileheight + 2 * M },
        visible: true,
        allowApi: true,
        origin: "map",
        scale: 1,
    });
}).catch((e) => console.error("[paper-live] map script failed", e));
