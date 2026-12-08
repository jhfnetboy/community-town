// 晨光小岛 live overlay: the Papercraft island (island/scene.js, copied from ../island) rendered over WorkAdventure.
// This page is an in-map embedded website (script.js) covering the map plus a margin: 1 iframe CSS px = 1 game px,
// WorkAdventure scrolls and zooms it with its own camera. The harness draws a window-sized canvas, so we tell it the
// "window" is the part of the map WA currently shows (innerWidth / innerHeight / devicePixelRatio) and keep <body> on it.
// Map (px, py) -> island world (x = px / 32 - 20, z = py / 32 - 15): 1 unit = 1 cell = 32 px.
import * as THREE from "three";

const T = (window.__paper = {
    ready: false, error: null, self: null, selfEvents: [], remoteEvents: [], remotes: {}, selfMesh: null, clicks: [], keys: [],
    fps: 0, frames: 0, camera: null, cameraEvents: [], gl: null, namesHidden: null, knobs: null, buildMs: null,
});
const Q = new URLSearchParams(location.search);
const KEYS = Q.get("keys") || "prevent";
const OX = Number(Q.get("ox") || 0), OY = Number(Q.get("oy") || 0), PAD = 48;
const PR = Number(Q.get("pr") || 1);                  // pixel-ratio multiplier (1 = sharp at WA's zoom)
const SHADOW = Q.get("shadow") !== "0";
const DIST = Number(Q.get("dist") || 30), PITCH = 50;  // the island's own lens (fov 26, pitch 50), closer than its overview (51)
const TILE = 32, AX = 20, AZ = 15;
const toWorld = (p) => ({ x: p.x / TILE - AX, z: p.y / TILE - AZ });
const hud = document.getElementById("hud");
const t0 = performance.now();

// ---- the WA iframe API, from the play origin that embeds us ----
const playOrigin = (location.ancestorOrigins && location.ancestorOrigins[0]) || (document.referrer ? new URL(document.referrer).origin : location.origin);
try {
    await new Promise((res, rej) => {
        const s = document.createElement("script");
        s.src = playOrigin + "/iframe_api.js";
        s.onload = res; s.onerror = () => rej(new Error("iframe_api.js failed to load from " + playOrigin));
        document.head.appendChild(s);
    });
    await WA.onInit();
} catch (e) { T.error = String(e); throw e; }

// ---- the "window" = WA's current view of the map (game px), plus a small pad ----
let VW = 1280, VH = 800, ZOOM = 1;
const dpr0 = Math.min(window.devicePixelRatio || 1, 2);
Object.defineProperty(window, "innerWidth", { configurable: true, get: () => VW });
Object.defineProperty(window, "innerHeight", { configurable: true, get: () => VH });
Object.defineProperty(window, "devicePixelRatio", { configurable: true, get: () => Math.max(0.25, dpr0 * ZOOM * PR) });
const body = document.body;
function applyView(v) {
    const w = Math.round(v.width + 2 * PAD), h = Math.round(v.height + 2 * PAD), z = v.zoom || 1;
    body.style.left = v.x - OX - PAD + "px"; body.style.top = v.y - OY - PAD + "px";
    body.style.width = w + "px"; body.style.height = h + "px";
    const changed = w !== VW || h !== VH || z !== ZOOM;
    VW = w; VH = h; ZOOM = z;
    return changed;
}
let started = false;
const firstCam = new Promise((res) => {
    WA.camera.onCameraUpdate().subscribe((v) => {
        T.camera = v; T.cameraEvents.push(Date.now()); if (T.cameraEvents.length > 600) T.cameraEvents.shift();
        const changed = applyView(v);
        res(v);
        if (changed && started) dispatchEvent(new Event("resize"));
    });
});
const p0 = await WA.player.getPosition();
const cam0 = await Promise.race([firstCam, new Promise((r) => setTimeout(() => r(null), 2500))]);
if (!cam0) applyView({ x: p0.x - 427, y: p0.y - 267, width: 854, height: 534, zoom: 1.5 }); // no camera event yet: a guess
T.firstCamera = !!cam0;

// ---- names: WA draws its own name tags in a DOM layer above every embedded website. Same-origin only: hide them ----
function hideNames() {
    try {
        const d = window.parent.document;
        const st = d.createElement("style");
        st.id = "paper-live-hide-names";
        st.textContent = ".username-display { display: none !important; }";
        d.head.appendChild(st);
        return true;
    } catch (e) { return "cross-origin: " + String(e).slice(0, 120); }
}
if ((Q.get("names") || "hide") === "hide") T.namesHidden = hideNames(); else T.namesHidden = false;

// ---- players as paper standees, built inside the island's harness (same paper, light, lens) ----
let H, cam, raycaster = new THREE.Raycaster();
const figures = new Map(); // id -> fig ("self" for us)
window.__liveBeforeStart = async ({ H: h, P2, makeCard }) => {
    H = h;
    let seed = 9100;
    const person = (shirt, hair) => P2.drawnPiece((g, ink) => {
        g.fillStyle = ink("#46546a"); g.beginPath(); g.rect(-0.36, 0, 0.3, 1.25); g.rect(0.06, 0, 0.3, 1.25); g.fill();
        g.fillStyle = ink(shirt); g.beginPath(); g.roundRect(-0.62, 1.1, 1.24, 1.4, 0.32); g.fill();
        g.fillStyle = ink("#f3d2b3"); g.beginPath(); g.arc(0, 2.95, 0.56, 0, 7); g.fill();
        g.fillStyle = ink(hair); g.beginPath(); g.arc(0, 3.06, 0.6, 0.1, Math.PI - 0.1); g.closePath(); g.fill();
        g.fillStyle = ink("#3b2a22", "print"); g.beginPath(); g.arc(-0.2, 2.86, 0.07, 0, 7); g.arc(0.2, 2.86, 0.07, 0, 7); g.fill();
    }, { w: 1.5, h: 3.7, res: 64, name: "player" });
    const label = (name) => {
        const c = document.createElement("canvas"); c.width = 256; c.height = 64;
        const g = c.getContext("2d"); g.font = '700 30px "PingFang SC","Hiragino Sans GB","Noto Sans CJK SC",sans-serif';
        const w = Math.min(248, g.measureText(name).width + 34);
        g.fillStyle = "#fbf1d8"; g.strokeStyle = "#3b2a22"; g.lineWidth = 3;
        g.beginPath(); g.roundRect((256 - w) / 2, 10, w, 44, 12); g.fill(); g.stroke();
        g.fillStyle = "#3b2a22"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(name, 128, 33);
        const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, alphaTest: 0.3, toneMapped: false }));
        sp.scale.set(1.6, 0.4, 1); sp.position.y = 2.15;
        return sp;
    };
    const SHIRTS = ["#3d8590", "#e2a93c", "#d98a86", "#8fa878", "#6aa9b3", "#b94f38"];
    window.__makeFigure = (id, name, pos, self) => {
        const [pts, paint] = person(self ? "#dc6a4c" : SHIRTS[Math.abs(Number(id) || 0) % SHIRTS.length], self ? "#4a3326" : "#2c2c3a");
        const card = makeCard(pts, { paint, paper: H.paper, thickness: 0.13, edgeWidth: 0.1, pxPerUnit: 46, seed: seed++ });
        card.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        card.scale.setScalar(0.5);
        const pivot = new THREE.Group(); pivot.add(card);       // the hinge: folds up from the page
        const grp = new THREE.Group(); grp.add(pivot);
        const tag = label(name || "?"); grp.add(tag);
        const w = toWorld(pos); grp.position.set(w.x, 0.02, w.z);
        H.scene.add(grp);
        const fig = { grp, pivot, card, tag, target: w, moving: false, lastT: 0, dir: "down", name, born: performance.now(), facing: 1 };
        pivot.rotation.x = -Math.PI / 2; tag.visible = false;
        figures.set(id, fig);
        return fig;
    };
    // the follow camera: the island's lens (pitch 50, yaw 0), closer, focus on us; the shadow map follows
    H.setCameraController((time, dt, { camera, target, lights, fitShadow, shadowAt }) => {
        cam = camera;
        const s = figures.get("self");
        if (s) {
            const k = dt > 0 ? 1 - Math.exp(-dt / 0.22) : 1;
            target.x += (s.grp.position.x - target.x) * k; target.z += (s.grp.position.z - target.z) * k; target.y = 0.9;
        }
        const pit = THREE.MathUtils.degToRad(PITCH);
        camera.position.set(target.x, target.y + Math.sin(pit) * DIST, target.z + Math.cos(pit) * DIST);
        camera.lookAt(target);
        if (lights && lights.key && lights.key.castShadow !== SHADOW) lights.key.castShadow = SHADOW;
        if (target.distanceTo(shadowAt) > 2) { shadowAt.copy(target); fitShadow(lights, shadowAt); }
    });
    // our figure exists before the start, so the first frame is already centred on us
    window.__makeFigure("self", WA.player.name || "me", p0, true);
};

// ---- build and start the island (it rises once: the harness's pop-up on load) ----
try {
    await import("./island/scene.js");
} catch (e) {
    T.error = "scene: " + String(e && e.stack || e); console.error("[paper-live]", e); throw e;
}
started = true;
const tStart = performance.now();
dispatchEvent(new Event("resize"));
T.buildMs = Math.round(performance.now() - t0);
const PC = window.__papercraft;
const renderer = PC.post.renderer;
const gl = renderer.getContext(), dbg = gl.getExtension("WEBGL_debug_renderer_info");
T.gl = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "unknown";
T.knobs = { pr: PR, pixelRatio: renderer.getPixelRatio(), shadow: SHADOW, blur: PC.post.o.maxBlur, dist: DIST };

// ---- WA players -> figures ----
const self = figures.get("self");
self.target = toWorld(p0);
WA.player.onPlayerMove((e) => {
    self.target = toWorld(e); self.moving = e.moving; self.dir = e.direction;
    T.self = { t: Date.now(), x: e.x, y: e.y, moving: e.moving, direction: e.direction };
    T.selfEvents.push(T.self); if (T.selfEvents.length > 2000) T.selfEvents.shift();
});
const addRemote = (pl) => {
    if (figures.has(pl.playerId)) return figures.get(pl.playerId);
    return window.__makeFigure(pl.playerId, pl.name, pl.position, false);
};
await WA.players.configureTracking({ players: true, movement: true });
for (const pl of WA.players.list()) addRemote(pl);
WA.players.onPlayerEnters.subscribe(addRemote);
WA.players.onPlayerLeaves.subscribe((pl) => {
    const f = figures.get(pl.playerId); if (!f) return;
    H.scene.remove(f.grp); figures.delete(pl.playerId); delete T.remotes[pl.playerId];
});
WA.players.onPlayerMoves.subscribe((ev) => {
    const f = addRemote(ev.player);
    const dx = ev.newPosition.x - ev.oldPosition.x, dy = ev.newPosition.y - ev.oldPosition.y;
    if (dx || dy) f.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up");
    f.target = toWorld(ev.newPosition); f.lastT = performance.now(); f.moving = true;
    T.remoteEvents.push({ t: Date.now(), id: ev.player.playerId, x: ev.newPosition.x, y: ev.newPosition.y });
    if (T.remoteEvents.length > 2000) T.remoteEvents.shift();
});

// ---- per frame: smoothing, the fold-up on arrival, a hop while walking ----
const RISE_AT = 1.3; // s after load: the island has mostly risen
let fpsT = performance.now(), fpsN = 0, lastNow = performance.now();
H.onStep((time, dt) => {
    const now = performance.now();
    for (const [id, f] of figures) {
        if (id !== "self" && f.moving && now - f.lastT > 350) f.moving = false; // no "stopped" event for remote players
        const k = 1 - Math.exp(-dt / 0.09);
        f.grp.position.x += (f.target.x - f.grp.position.x) * k;
        f.grp.position.z += (f.target.z - f.grp.position.z) * k;
        // fold up from the page: once the island has risen (players already there) or right away (players who arrive later)
        const riseStart = Math.max(f.born, tStart + RISE_AT * 1000);
        const u = Math.min(1, Math.max(0, (now - riseStart) / 550));
        const spring = u >= 1 ? 0 : -Math.PI / 2 * Math.exp(-5 * u) * Math.cos(9 * u);
        f.pivot.rotation.x = u <= 0 ? -Math.PI / 2 : spring;
        f.tag.visible = u > 0.6;
        if (f.dir === "left") f.facing = -1; else if (f.dir === "right") f.facing = 1;
        f.card.scale.x += (0.5 * f.facing - f.card.scale.x) * (1 - Math.exp(-dt * 14));
        f.card.position.y = f.moving ? Math.abs(Math.sin(time * 11)) * 0.1 : 0;
        f.card.rotation.z = f.moving ? Math.sin(time * 11) * 0.06 : 0;
        if (id !== "self") T.remotes[id] = { name: f.name, x: (f.target.x + AX) * TILE, y: (f.target.z + AZ) * TILE, meshX: (f.grp.position.x + AX) * TILE, meshY: (f.grp.position.z + AZ) * TILE, moving: f.moving, dir: f.dir, up: u };
    }
    T.selfMesh = { x: (self.grp.position.x + AX) * TILE, y: (self.grp.position.z + AZ) * TILE };
    T.frames++; fpsN++;
    if (now - fpsT >= 1000) { T.fps = Math.round((fpsN * 1000) / (now - fpsT)); fpsT = now; fpsN = 0; if (Q.has("hud")) { hud.style.display = "block"; hud.textContent = `${T.fps} fps  pr ${renderer.getPixelRatio().toFixed(2)}  players ${figures.size}`; } }
    lastNow = now;
});

// ---- input: click the ground -> WA.player.moveTo; keep the keyboard on the WA page ----
const cv = renderer.domElement;
cv.addEventListener("mousedown", (ev) => { if (KEYS === "prevent") ev.preventDefault(); });
const refocus = () => { if (KEYS === "focus") { try { window.parent.focus(); } catch (e) { T.focusError = String(e); } } };
cv.addEventListener("click", () => { refocus(); setTimeout(refocus, 0); });
const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3(), ndc = new THREE.Vector2();
cv.addEventListener("pointerdown", (ev) => {
    if (!cam) return;
    const r = cv.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, cam);
    if (!raycaster.ray.intersectPlane(ground, hit)) return;
    const px = Math.round((hit.x + AX) * TILE), py = Math.round((hit.z + AZ) * TILE);
    const rec = { t: Date.now(), px, py, result: null }; T.clicks.push(rec);
    if (px < 0 || py < 0 || px >= 40 * TILE || py >= 30 * TILE) { rec.result = { outside: true }; return; }
    WA.player.moveTo(px, py).then((res) => { rec.result = res; rec.tDone = Date.now(); }).catch((e) => { rec.result = { error: String(e) }; });
});
addEventListener("keydown", (ev) => T.keys.push({ t: Date.now(), key: ev.key }));

// test helper: a map pixel (+ height in cells) -> coordinates in this iframe's document (CSS px = game px)
const _v = new THREE.Vector3();
T.project = (px, py, y = 0) => {
    _v.set(px / TILE - AX, y, py / TILE - AZ).project(cam);
    return { x: parseFloat(body.style.left) + ((_v.x + 1) / 2) * cv.clientWidth, y: parseFloat(body.style.top) + ((1 - _v.y) / 2) * cv.clientHeight };
};
T.setKnob = (k, v) => { if (k === "blur") PC.post.o.maxBlur = v; if (k === "shadow") { /* read by the camera controller */ } };
T.ready = true;
console.info("[paper-live] ready in", T.buildMs, "ms; names hidden:", T.namesHidden);
