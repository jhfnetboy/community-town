// 晨光小岛 (Morning-Light Island): a pop-up paper community island, built on the Papercraft kit (github.com/xikhar/papercraft,
// MIT, commit 30e9aaf). harness.js is Papercraft's fixed 3D harness, unchanged; this file is the world; layout.js holds
// every coordinate (1 world unit = 1 grid cell, the area is 40 x 30).
//
// PAPER SPEC
// BRIEF    a small island ringed by water, a community town in morning light: plaza + town sign, open-air learning
//          corner, notice board, stage + campfire, a few cottages, four piers (gates to other towns, one open)
// SUBJECT  the whole island as one diorama, no hero; the eye lands on the plaza sign, then follows the paths to the piers
// STOCK    cream cardstock, quiet fibre; pieces are authored at the kit's scale (hero 3.6) and placed at x0.5
// PALETTE  sea #93c5c4 / #6aa9b3, shallows #c4e2d2, sand #f0deb6, grass #c6d197 (pale ground); lead: coral #dc6a4c with
//          teal #3d8590 and mustard #e2a93c; leaf greens #6fae7a / #3f8a6c; blossom #f4a7a0; cream #fbf1d8; ink #3b2a22
// LIGHT    a warm low morning key from the left (azimuth ~-58, ~38 up), cool-cream fill 0.8, shadows leak blue-teal
// LENS     fov 26, pitch 50, sharp band ~0.4 of the frame, blur 13 px; ?view=top: orthographic, straight down, no blur
// GROUND   printed sea with ripples, torn shallows and sand rings, grass washes, a tiled plaza, torn sand paths
// LAYOUT   paths bend from the plaza to four piers (N, E, S, W); houses and tree groups between them; clearings at
//          the plaza, the learning deck and the fire ring
// MOTION   everything rises on hinges in flat-stack order; idle: wind sway, a two-fold flag, a rocking boat and buoys,
//          paper waves that slide and rock, a flickering fire
// LIFE     gulls crossing, butterflies at the flower beds, smoke from chimneys and the fire, cloud shadows, petals
// TYPES    cards, layered cards, full / half crosses, box folds (houses), platforms (piers, stage, tables), movers
// SOUND    the harness's paper flaps only
import * as THREE from 'three';
import * as P2 from 'papercraft/lib/paperkit-2d.js';
import { makeCard, crossCard, layeredCard, boxFold, platform } from 'papercraft/lib/paperkit-3d.js';
import { createLife } from 'papercraft/lib/paper-life.js';
import { createHarness } from './harness.js';
import * as L from './layout.js';

// ---- 1. palette ----------------------------------------------------------------------------------------------------
const C = {
  sea: '#8fc4d0', seaB: '#79b4c8', seaC: '#a6d3d6', seaDeep: '#5f9fba', shallow: '#c3e5de', foam: '#f7f2e2',
  sand: '#f0deb6', sandWet: '#e3cd9c', sandDark: '#d8be8a', grass: '#c6d197', grassB: '#adc27f', grassC: '#d6dcaa', grassD: '#9db572',
  plaza: '#eedfc4', plazaB: '#e3cfa9', plazaLine: '#c9b189', path: '#f4e7c9',
  coral: '#dc6a4c', coralD: '#b94f38', teal: '#3d8590', tealD: '#2c6570', mustard: '#e2a93c', rose: '#d98a86', sage: '#8fa878',
  wall: '#f7e8ca', wallB: '#f1d8b2', cream: '#fbf1d8', window: '#ffd27a',
  wood: '#b68152', woodL: '#cf9f6c', woodD: '#7f5233', trunk: '#7a4a2e',
  leaf: '#6fae7a', leafL: '#9cc878', leafD: '#3f8a6c', pine: '#3f7f6a', lime: '#b4cb62', blossom: '#f4a7a0', fruit: '#f08a3c',
  stone: '#cfc5ad', slate: '#3d5a54', ink: '#3b2a22', paper: '#f8f0dc',
};
const Q = new URLSearchParams(location.search);
const TOP = Q.get('view') === 'top';     // straight down, orthographic, no depth of field: the 40 x 30 cells exactly

// ---- 2. the harness: this world's light, lens and frame -------------------------------------------------------------
const H = createHarness({
  ground: C.sea, stock: '#f6f2e8', heroHeight: 1.8, roam: true, play: false,
  bounds: { x0: -44, x1: 44, z0: -40, z1: 30 },
  view: { pitch: 50, dist: 51, target: [-0.2, 0.6, 1.5] },
  aspect: TOP ? '4:3' : null,
  light: { target: new THREE.Vector3(0, 0, 0), key: '#ffe1b4', keyIntensity: 3.0, keyDir: [-0.85, 0.78, 0.52], fill: '#efe6d6', fillIntensity: 0.85,
    sky: '#fff4e2', ground: '#a9c0b0', skyIntensity: 0.46, shadowExtent: 30, distance: 80, leak: '#6f8aa0', softness: 0.24, maxPenumbra: 0.8 },
  lens: { focusBand: 0.46, ramp: 0.38, maxBlur: Q.has('blur') ? Number(Q.get('blur')) : 10, nearGain: 1.1, aoRadius: 0.85, aoBias: 0.04, aoTint: '#36525e', shadowTint: '#203844', exposure: 0.84,
    tint: [1.0, 1.0, 1.0], saturation: 1.0, contrast: 1.12, greenDesat: 0.1, haze: '#a9d0d6', hazeStart: 30, hazeEnd: 70, hazeAmount: 0.22,
    vignette: 0.04, vignetteColor: '#1c3a44', edgeLineColor: '#a9b7b0',
    ...(TOP ? { maxBlur: 0, ao: 0, edgeLine: 0, falloff: 0, falloffTint: 0, hazeAmount: 0, vignette: 0, chroma: 0, grain: 0 } : {}) },
});
if (TOP) {
  // an orthographic projection on the harness's own camera: north (-z) up, east (+x) right, the frame = the area
  const ortho = new THREE.Matrix4().makeOrthographic(L.AREA.x0, L.AREA.x1, -L.AREA.z0, -L.AREA.z1, 5, 600);
  H.setCameraController((time, dt, { camera, target }) => {
    target.set(0, 0, 0);
    camera.position.set(0, 200, 0); camera.up.set(0, 0, -1); camera.lookAt(0, 0, 0);
    camera.projectionMatrix.copy(ortho); camera.projectionMatrixInverse.copy(ortho).invert();
  });
}

// ---- 3. the printed ground: the sea, the island, the plaza, the paths -------------------------------------------------
const paths = L.PATHS.map((p) => ({ ...p, line: P2.pathLine(p.ctrl) }));
const pathDist = (x, z) => Math.min(...paths.map((p) => p.line.dist(x, z) - p.half));
const BOAT = (() => { const d = L.dock('east').rect; return { x: (d.x0 + d.x1) / 2 + 0.9, z: d.z1 + 1.25 }; })();
const plazaPts = (() => { const { x0, x1, z0, z1 } = L.ZONES.plaza, c = 1.1; return [[x0 + c, z0], [x1 - c, z0], [x1, z0 + c], [x1, z1 - c], [x1 - c, z1], [x0 + c, z1], [x0, z1 - c], [x0, z0 + c]]; })();
const rectPts = ({ x0, x1, z0, z1 }, m = 0) => [[x0 + m, z0 + m], [x1 - m, z0 + m], [x1 - m, z1 - m], [x0 + m, z1 - m]];
const circlePts = (cx, cz, r, n = 28, wob = 0.06) => Array.from({ length: n }, (_, i) => { const a = i / n * 6.2832, k = 1 + wob * Math.sin(a * 3 + cx); return [cx + Math.cos(a) * r * k, cz + Math.sin(a) * r * k * 0.86]; });
H.printGround(({ g, ppu, X, Z, rnd, washes, torn, bandOf, line }) => {
  const trace = (pts) => { g.beginPath(); pts.forEach(([x, z], i) => (i ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z)))); g.closePath(); };
  const B = H.bounds, rx = () => B.x0 + rnd() * (B.x1 - B.x0), rz = () => B.z0 + rnd() * (B.z1 - B.z0);
  // the sea: mottled washes, then sparse long ripples running east-west (pale) with a few deeper ones
  washes([C.seaB, C.seaB, C.seaC, C.seaDeep, C.sea]);
  g.lineCap = 'round';
  for (let k = 0; k < 1500; k++) {
    const x = rx(), z = rz(); if (L.shoreDepth(x, z) > -1.6) continue;
    const l = (0.5 + rnd() * 1.3) * ppu, pale = k % 4 !== 0;
    g.strokeStyle = pale ? P2.rgba(C.foam, 0.6) : P2.rgba(C.seaDeep, 0.6); g.lineWidth = (pale ? 0.1 : 0.08) * ppu;
    g.beginPath(); g.moveTo(X(x) - l / 2, Z(z)); g.quadraticCurveTo(X(x), Z(z) - 0.14 * ppu, X(x) + l / 2, Z(z)); g.stroke();
  }
  // dotted sea routes from every pier toward the next town (a map's own language)
  for (const d of L.DOCKS) {
    const [dx, dz] = { n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] }[d.dir], cx = (d.rect.x0 + d.rect.x1) / 2, cz = (d.rect.z0 + d.rect.z1) / 2;
    const a = d.dir === 'n' ? d.rect.z0 : d.dir === 's' ? d.rect.z1 : d.dir === 'w' ? d.rect.x0 : d.rect.x1, pts = [];
    for (let t = 0.6; t < 26; t += 0.5) { const s = Math.sin(t * 0.45) * 0.5; pts.push(dx ? [a + dx * t, cz + s] : [cx + s, a + dz * t]); }
    g.setLineDash([0.5 * ppu, 0.55 * ppu]); line(pts, 0.16, P2.rgba(d.open ? C.cream : '#e4efe6', d.open ? 0.95 : 0.55)); g.setLineDash([]);
  }
  // the shallows, the wet rim and the beach: nested torn rings, a broken foam line between them
  torn(L.shore(1.2), P2.rgba(C.shallow, 0.4), 'rgba(255,255,255,0)');
  torn(L.shore(1.115), P2.rgba(C.shallow, 0.85), P2.rgba(C.foam, 0.75));
  g.setLineDash([0.9 * ppu, 0.7 * ppu]); g.strokeStyle = P2.rgba(C.foam, 0.9); g.lineWidth = 0.13 * ppu; trace(L.shore(1.075)); g.stroke(); g.setLineDash([]);
  torn(L.shore(1.03), C.sandWet, P2.rgba(C.foam, 0.9));
  torn(L.shore(0.99), C.sand, 'rgba(255,250,232,0.5)');
  for (let k = 0; k < 900; k++) {   // sand grit and a few shells on the beach ring
    const a = rnd() * 6.2832, x = -0.9 + Math.cos(a) * 17 * (0.5 + rnd() * 0.6), z = 0.1 + Math.sin(a) * 12 * (0.5 + rnd() * 0.6), dp = L.shoreDepth(x, z);
    if (dp < 0.15 || dp > 1.25) continue;
    g.fillStyle = rnd() < 0.7 ? P2.rgba(C.sandDark, 0.7) : P2.rgba('#fff8e6', 0.85); g.beginPath(); g.ellipse(X(x), Z(z), (0.04 + rnd() * 0.05) * ppu, 0.04 * ppu, rnd() * 3, 0, 7); g.fill();
  }
  // the grass: a torn sheet with its own washes, darker toward the middle
  const grass = L.shore(0.905);
  torn(grass, C.grass, 'rgba(255,251,228,0.7)');
  g.save(); trace(grass); g.clip();
  washes([C.grassB, C.grassB, C.grassC, C.grassD, C.grass], { scales: [[150, 70, 190, 0.3], [420, 24, 70, 0.2], [900, 6, 18, 0.13]] });
  g.restore();
  // paths: torn sand strips with a darker fringe and fine grit; they bend at least twice on the way to each pier
  for (const p of paths) torn(bandOf(p.line.pts, p.half + 0.16), P2.rgba(C.grassD, 0.45), 'rgba(0,0,0,0)');
  for (const p of paths) torn(bandOf(p.line.pts, (t) => p.half * (1 + 0.12 * Math.sin(t * 19))), C.path, 'rgba(255,250,232,0.75)');
  for (const p of paths) for (let k = 0, n = p.line.pts.length * 7; k < n; k++) {
    const [px, pz] = p.line.pts[Math.floor(rnd() * p.line.pts.length)], x = px + (rnd() - 0.5) * p.half * 1.7, z = pz + (rnd() - 0.5) * p.half * 1.7;
    g.fillStyle = rnd() < 0.6 ? P2.rgba(C.sandDark, 0.6) : P2.rgba('#fffaf0', 0.8); g.beginPath(); g.ellipse(X(x), Z(z), (0.03 + rnd() * 0.04) * ppu, 0.03 * ppu, rnd() * 3, 0, 7); g.fill();
  }
  // the plaza: pale paving in 1-cell tiles, a morning-sun medallion in the middle
  torn(plazaPts.map(([x, z]) => [x * 1.05, (z - 1) * 1.07 + 1]), P2.rgba(C.plazaLine, 0.55), 'rgba(0,0,0,0)');
  torn(plazaPts, C.plaza, 'rgba(255,250,235,0.8)');
  g.save(); trace(plazaPts); g.clip();
  const pz0 = L.ZONES.plaza;
  for (let x = pz0.x0; x < pz0.x1; x++) for (let z = pz0.z0; z < pz0.z1; z++) {
    if ((x + z) & 1) { g.fillStyle = P2.rgba(C.plazaB, 0.55); g.fillRect(X(x), Z(z), ppu, ppu); }
    if (rnd() < 0.25) { g.fillStyle = P2.rgba(C.rose, 0.16); g.fillRect(X(x), Z(z), ppu, ppu); }
  }
  g.strokeStyle = P2.rgba(C.plazaLine, 0.8); g.lineWidth = 0.05 * ppu;
  for (let x = pz0.x0; x <= pz0.x1; x++) { g.beginPath(); g.moveTo(X(x), Z(pz0.z0)); g.lineTo(X(x), Z(pz0.z1)); g.stroke(); }
  for (let z = pz0.z0; z <= pz0.z1; z++) { g.beginPath(); g.moveTo(X(pz0.x0), Z(z)); g.lineTo(X(pz0.x1), Z(z)); g.stroke(); }
  const mx = X(0), mz = Z(1), R = 1.55 * ppu;
  g.fillStyle = C.plaza; g.beginPath(); g.arc(mx, mz, R * 1.12, 0, 7); g.fill();
  for (let i = 0; i < 16; i++) { const a = i / 16 * 6.2832, b = a + 6.2832 / 32; g.fillStyle = P2.rgba(i % 2 ? C.mustard : C.coral, 0.6);
    g.beginPath(); g.moveTo(mx + Math.cos(a) * R * 0.5, mz + Math.sin(a) * R * 0.5); g.lineTo(mx + Math.cos(b) * R, mz + Math.sin(b) * R); g.lineTo(mx + Math.cos(b + 6.2832 / 32) * R * 0.5, mz + Math.sin(b + 6.2832 / 32) * R * 0.5); g.closePath(); g.fill(); }
  g.fillStyle = P2.rgba(C.mustard, 0.75); g.beginPath(); g.arc(mx, mz, R * 0.42, 0, 7); g.fill();
  g.strokeStyle = P2.rgba(C.tealD, 0.55); g.lineWidth = 0.09 * ppu; g.beginPath(); g.arc(mx, mz, R * 1.08, 0, 7); g.stroke();
  g.restore();
  // the learning corner: a plank deck laid on the grass
  const lz = L.ZONES.learning, deck = rectPts(lz, 0.25);
  torn(deck, '#e6cda0', 'rgba(255,250,232,0.8)');
  g.save(); trace(deck); g.clip(); g.strokeStyle = P2.rgba(C.wood, 0.5); g.lineWidth = 0.05 * ppu;
  for (let z = lz.z0 + 0.25; z < lz.z1; z += 0.5) { g.beginPath(); g.moveTo(X(lz.x0), Z(z)); g.lineTo(X(lz.x1), Z(z + 0.04)); g.stroke(); }
  for (let k = 0; k < 40; k++) { const x = lz.x0 + rnd() * 6, z = lz.z0 + 0.25 + Math.floor(rnd() * 8) * 0.5; g.beginPath(); g.moveTo(X(x), Z(z)); g.lineTo(X(x), Z(z + 0.5)); g.stroke(); }
  g.restore();
  // the notice board's pad and the fire ring
  torn(circlePts(L.NOTICE.x, L.NOTICE.z + 0.5, 1.25), P2.rgba(C.path, 0.95), 'rgba(255,250,232,0.7)');
  torn(circlePts(L.FIRE.x, L.FIRE.z, 2.0), C.sandWet, 'rgba(255,250,232,0.7)');
  torn(circlePts(L.FIRE.x, L.FIRE.z, 0.95, 20, 0.03), P2.rgba('#a98f6c', 0.8), 'rgba(0,0,0,0)');
  for (let i = 0; i < 11; i++) { const a = i / 11 * 6.2832; g.fillStyle = i % 2 ? '#b9ae98' : '#d2c7b0'; g.beginPath(); g.ellipse(X(L.FIRE.x + Math.cos(a) * 0.98), Z(L.FIRE.z + Math.sin(a) * 0.84), 0.2 * ppu, 0.15 * ppu, a, 0, 7); g.fill(); }
  // grass ticks and tiny flowers, gathered in patches, only on the grass and off the paths and floors
  const inZone = (x, z) => Object.values(L.ZONES).some((r) => x > r.x0 - 0.2 && x < r.x1 + 0.2 && z > r.z0 - 0.2 && z < r.z1 + 0.2);
  for (let k = 0; k < 5200; k++) {
    const x = -17 + rnd() * 33, z = -12 + rnd() * 24;
    if (Math.sin(x * 0.7 + 1) * Math.sin(z * 0.9 + 2) + 0.35 * Math.sin(x * 1.9 - z) < 0.05 || L.shoreDepth(x, z) < 1.55 || pathDist(x, z) < 0.25 || inZone(x, z) || Math.hypot(x - L.FIRE.x, z - L.FIRE.z) < 2.2) continue;
    if (rnd() < 0.8) { g.strokeStyle = P2.rgba(rnd() < 0.5 ? '#7f9e5c' : '#98b06a', 0.8); g.lineWidth = 0.05 * ppu; g.beginPath(); g.moveTo(X(x), Z(z)); g.lineTo(X(x + (rnd() - 0.5) * 0.12), Z(z - 0.16 - rnd() * 0.14)); g.stroke(); }
    else { g.fillStyle = [C.cream, C.blossom, '#f6d267'][Math.floor(rnd() * 3)]; for (let q = 0; q < 5; q++) { const t = q / 5 * 6.2832; g.beginPath(); g.arc(X(x) + Math.cos(t) * 0.06 * ppu, Z(z) + Math.sin(t) * 0.06 * ppu, 0.045 * ppu, 0, 7); g.fill(); } }
  }
  // ripple rings where the paper boat sits, and a compass rose in the south-west sea
  g.strokeStyle = P2.rgba(C.foam, 0.8); g.lineWidth = 0.09 * ppu;
  for (const r of [1.5, 2.0]) { g.beginPath(); g.ellipse(X(BOAT.x), Z(BOAT.z + 0.1), r * ppu, r * 0.42 * ppu, 0, 0.3, 2.9); g.stroke(); }
  const kx = X(-16.3), kz = Z(11.6), kr = 1.5 * ppu;
  g.strokeStyle = P2.rgba(C.cream, 0.8); g.lineWidth = 0.08 * ppu; g.beginPath(); g.arc(kx, kz, kr, 0, 7); g.stroke(); g.beginPath(); g.arc(kx, kz, kr * 0.72, 0, 7); g.stroke();
  for (let i = 0; i < 8; i++) { const a = i / 8 * 6.2832 - Math.PI / 2, rr = i % 2 ? kr * 0.6 : kr * 1.2, w = 0.2;
    g.fillStyle = i === 0 ? P2.rgba(C.coral, 0.9) : P2.rgba(C.cream, i % 2 ? 0.7 : 0.92);
    g.beginPath(); g.moveTo(kx + Math.cos(a) * rr, kz + Math.sin(a) * rr); g.lineTo(kx + Math.cos(a + 1.5708) * kr * w, kz + Math.sin(a + 1.5708) * kr * w); g.lineTo(kx + Math.cos(a - 1.5708) * kr * w, kz + Math.sin(a - 1.5708) * kr * w); g.closePath(); g.fill(); }
}, { ppu: 30 });

// ---- 4. plumbing: every piece is drawn at the kit's scale (a figure would be ~3.6 units) and placed at S = 0.5 -------
const S = 0.5, TH = 0.13, EDGE = 0.1, PPU = 46;
let seedN = 700;
const base = (o = {}) => ({ paper: H.paper, thickness: TH, edgeWidth: EDGE, pxPerUnit: PPU, seed: seedN++, ...o });
const camP = H.camera.position.clone();                      // the overview camera: cards face it, crosses stand ~24 deg off it
const rT = P2.rng(77);
const face = (x, z, jit = 0.2) => Math.atan2(camP.x - x, camP.z - z) + (rT() - 0.5) * 2 * jit;
const crossYaw = (x, z) => Math.atan2(camP.x - x, camP.z - z) + (rT() < 0.5 ? -1 : 1) * (0.42 + (rT() - 0.5) * 0.24);
const hOf = (pts) => P2.bbox(pts).h;
const rO = P2.rng(5);
const put = (node, height, { x, z, yaw = 0, scale = S, sway = 0, order = null, parent = null, level = false } = {}) =>
  H.popup(null, null, { node, height, x, z, yaw, scale, sway, order: order ?? (17 - z) / 2.3 + rO() * 0.6, parent, level });
const card = ([pts, paint], o = {}) => put(makeCard(pts, base({ paint, ...(o.card || {}) })), hOf(pts), { ...o, yaw: o.yaw ?? face(o.x, o.z, o.jit ?? 0.2) });
const cross = ([pts, paint], o = {}) => put(crossCard(pts, base({ paint, ...(o.card || {}) })), hOf(pts), { ...o, yaw: o.yaw ?? crossYaw(o.x, o.z) });
// one print, many cards: n seeded variants of a kind, each printed once and stamped wherever it is placed
function stamper(make, n, crossed = false) {
  const vars = Array.from({ length: n }, (_, i) => { const [pts, paint] = make(i); return { pts, paint, mats: null }; });
  return (o) => {
    const v = vars[(o.v ?? Math.floor(rT() * n)) % n];
    const node = crossed ? crossCard(v.pts, base(v.mats ? { materials: v.mats } : { paint: v.paint })) : makeCard(v.pts, base(v.mats ? { materials: v.mats } : { paint: v.paint }));
    v.mats = v.mats || (crossed ? node.children[0].material : node.material);
    return put(node, hOf(v.pts), { ...o, yaw: o.yaw ?? (crossed ? crossYaw(o.x, o.z) : face(o.x, o.z)) });
  };
}
// drawing helpers: one fill = one cut-paper layer, so parts that do not overlap go into one path
const batch = (g, fn) => { g.beginPath(); fn(g); g.fill(); };
const pEll = (g, x, y, rx, ry = rx, rot = 0) => { g.moveTo(x + rx * Math.cos(rot), y + rx * Math.sin(rot)); g.ellipse(x, y, rx, ry, rot, 0, 6.2832); };
const pLeaf = (g, x, y, len, a, wf = 0.3) => { const c = Math.cos(a), s = Math.sin(a), mx = x + c * len * 0.5, my = y + s * len * 0.5, nx = -s * len * wf, ny = c * len * wf;
  g.moveTo(x, y); g.quadraticCurveTo(mx + nx, my + ny, x + c * len, y + s * len); g.quadraticCurveTo(mx - nx, my - ny, x, y); };
const pPoly = (g, pts) => { pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };
const FONT = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
// printed lettering (flat ink, y up in the piece's own units): size = the height of one character
const text = (g, ink, s, x, y, size, color, weight = 800) => { g.save(); g.translate(x, y); g.scale(size / 100, -size / 100); g.font = `${weight} 100px ${FONT}`;
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = ink(color, 'print'); g.fillText(s, 0, 4); g.restore(); };
const piece = (draw, o) => P2.drawnPiece(draw, { res: 64, ...o });
const movers = [];                                              // (time) => ..., run on the harness clock
H.onStep((t) => { for (const m of movers) m(t); });

// ---- 5. the kinds of piece: silhouette + layered print, each designed for this island ---------------------------------
// a broadleaf tree: a fat trunk, a lobed crown in two greens, fat leaves in a lighter and a darker green, blossom or fruit
const leafTree = (seed, { leaf, lit, dark, dot, w = 6.2, h = 8.0 }) => {
  const r = P2.rng(seed), cy = h * 0.63, rx = w * 0.4, ry = h * 0.3, n = 6 + Math.floor(r() * 2), lobes = [], inner = [], leaves = [], dots = [];
  for (let i = 0; i < n; i++) { const a = i / n * 6.2832 + r() * 0.5; lobes.push([Math.cos(a) * rx * 0.6, cy + Math.sin(a) * ry * 0.55, rx * (0.46 + r() * 0.12), ry * (0.5 + r() * 0.14)]); }
  lobes.push([0, cy, rx * 0.8, ry * 0.8]);
  for (let i = 0; i < 4; i++) { const a = 1.2 + i * 0.75 + r() * 0.3; inner.push([Math.cos(a) * rx * 0.42 - 0.2, cy + 0.25 + Math.sin(a) * ry * 0.4, rx * (0.34 + r() * 0.08), ry * (0.36 + r() * 0.08)]); }
  for (let i = 0; i < 20; i++) { const a = r() * 6.2832, q = Math.sqrt(r()) * 0.86; leaves.push([Math.cos(a) * rx * q, cy + Math.sin(a) * ry * q, 0.75 + r() * 0.3, r() * 6.2832]); }
  for (let i = 0; i < 9; i++) { const a = r() * 6.2832, q = 0.25 + r() * 0.6; dots.push([Math.cos(a) * rx * q, cy + Math.sin(a) * ry * q]); }
  return piece((g, ink) => {
    g.fillStyle = ink(C.trunk); batch(g, () => pPoly(g, [[-0.52, 0], [0.52, 0], [0.34, cy * 0.9], [-0.34, cy * 0.9]]));
    g.fillStyle = ink(dark); batch(g, () => lobes.forEach((l) => pEll(g, ...l)));
    g.fillStyle = ink(leaf); batch(g, () => inner.forEach((l) => pEll(g, ...l)));
    g.fillStyle = ink(C.trunk); batch(g, () => { pPoly(g, [[-0.3, cy * 0.8], [0.3, cy * 0.8], [0.12, cy + 0.2], [-0.12, cy + 0.2]]); pPoly(g, [[0, cy * 0.92], [0.9, cy + 0.5], [0.72, cy + 0.62], [-0.1, cy * 1.02]]); pPoly(g, [[0, cy * 0.86], [-1.0, cy + 0.2], [-0.84, cy + 0.36], [0.1, cy * 0.98]]); });
    g.fillStyle = ink(lit); batch(g, () => leaves.slice(0, 12).forEach((l) => pLeaf(g, ...l)));
    g.fillStyle = ink(P2.shade(dark, -0.18)); batch(g, () => leaves.slice(12).forEach((l) => pLeaf(g, ...l)));
    g.fillStyle = ink(dot); batch(g, () => dots.forEach(([x, y]) => pEll(g, x, y, 0.24)));
  }, { w: w + 0.8, h: h + 0.4, name: 'leaf tree' });
};
// a cypress: four scalloped tiers stepping lighter toward the top, cream dots
const cypress = (seed, h = 9) => {
  const r = P2.rng(seed), w = h * 0.5, tiers = [];
  for (let k = 0; k < 4; k++) { const y0 = h * (0.12 + k * 0.2), hw = w * 0.5 * (1 - k * 0.19), top = y0 + h * 0.34, sc = [];
    sc.push([-hw, y0 + 0.25]); for (let i = 0; i < 4; i++) { const xa = -hw + (i + 0.5) * hw / 2; sc.push([xa, y0 - 0.12 + (i % 2) * 0.1]); sc.push([-hw + (i + 1) * hw / 2, y0 + 0.25]); }
    sc.push([hw * 0.2 + (r() - 0.5) * 0.2, top], [-hw * 0.2, top]); tiers.push(sc); }
  return piece((g, ink) => {
    g.fillStyle = ink(C.trunk); batch(g, () => g.rect(-0.36, 0, 0.72, h * 0.3));
    tiers.forEach((sc, k) => { g.fillStyle = ink(P2.shade(C.pine, -0.1 + k * 0.09)); batch(g, () => pPoly(g, sc)); });
    g.fillStyle = ink(C.lime); batch(g, () => tiers.forEach((sc, k) => { for (let i = 0; i < 3 - (k > 1); i++) pLeaf(g, sc[0][0] * 0.55 + i * 0.9 * (1 - k * 0.15), sc[0][1] + 0.55 + (i % 2) * 0.5, 0.62, 1.2 + i * 0.5, 0.34); }));
  }, { w: w + 0.8, h: h + 0.6, name: 'cypress' });
};
// a palm for the beach: a bent trunk with ring marks, seven fat fronds in two greens, coconuts
const palm = (seed, h = 8.4) => {
  const r = P2.rng(seed), bend = (r() < 0.5 ? -1 : 1) * (0.5 + r() * 0.5), tx = bend * 1.1, ty = h * 0.72, trunk = [], rings = [];
  for (let i = 0; i <= 10; i++) { const t = i / 10, x = bend * 1.1 * t * t, wd = 0.46 - 0.2 * t; trunk.push([x - wd, ty * t]); }
  for (let i = 10; i >= 0; i--) { const t = i / 10, x = bend * 1.1 * t * t, wd = 0.46 - 0.2 * t; trunk.push([x + wd, ty * t]); }
  for (let i = 1; i < 7; i++) { const t = i / 7; rings.push([bend * 1.1 * t * t, ty * t, 0.42 - 0.18 * t]); }
  const fr = [-0.5, 0.25, 0.85, 1.55, 2.2, 2.85, 3.6].map((a, i) => [tx, ty, 2.5 + (i % 3) * 0.35, a + (r() - 0.5) * 0.15]);
  return piece((g, ink) => {
    g.fillStyle = ink(C.woodL); batch(g, () => pPoly(g, trunk));
    g.fillStyle = ink(C.woodD, 'print'); for (const [x, y, wd] of rings) g.fillRect(x - wd, y, wd * 2, 0.1);
    g.fillStyle = ink(C.leafD); batch(g, () => fr.filter((_, i) => i % 2 === 0).forEach((f) => pLeaf(g, ...f, 0.24)));
    g.fillStyle = ink(C.leaf); batch(g, () => fr.filter((_, i) => i % 2).forEach((f) => pLeaf(g, ...f, 0.24)));
    g.fillStyle = ink(C.lime); batch(g, () => { pLeaf(g, tx, ty, 1.9, 1.57, 0.3); });
    g.fillStyle = ink(C.woodD); batch(g, () => { pEll(g, tx - 0.25, ty - 0.2, 0.26); pEll(g, tx + 0.28, ty - 0.12, 0.24); });
  }, { w: 7.4, h: h + 1.4, name: 'palm' });
};
// low things: bushes (two cards on one hinge), flower beds, grass tufts, reeds, rocks
const bushPaint = (col, dot) => (P) => { const { box, r } = P;
  P.gradient(P2.shade(col, 0.1), P2.shade(col, -0.12), 0.4); P.felt(0.4);
  P.layer((g) => { g.fillStyle = P2.shade(col, 0.22); g.beginPath(); for (let i = 0; i < 9; i++) pLeaf(g, box.x0 + box.w * (0.12 + 0.76 * r()), box.y0 + box.h * (0.18 + 0.55 * r()), box.h * 0.36, 0.6 + r() * 1.9, 0.32); g.fill(); }, col, { depth: 0.8 });
  if (dot) P.layer((g) => { g.fillStyle = dot; g.beginPath(); for (let i = 0; i < 7; i++) pEll(g, box.x0 + box.w * (0.15 + 0.7 * r()), box.y0 + box.h * (0.25 + 0.5 * r()), box.h * 0.085); g.fill(); }, dot, { depth: 0.7 });
  P.innerShade(P2.shade(col, -0.5), { alpha: 0.3, blurPx: 8 }); };
const rB = P2.rng(31);
const bush = (x, z, o = {}) => { const w = 4.4 + rB() * 1.6, col = [C.leaf, C.leafD, C.sage][Math.floor(rB() * 3)], dot = [C.blossom, C.cream, C.fruit][Math.floor(rB() * 3)];
  const node = layeredCard([{ pts: P2.shape.mound(rB, { w, h: w * 0.46, lobes: 6, depth: 0.2 }), paint: bushPaint(P2.shade(col, -0.12), null) },
    { pts: P2.shape.mound(rB, { w: w * 0.74, h: w * 0.32, lobes: 5, depth: 0.16 }), paint: bushPaint(P2.mix(col, C.lime, 0.35), dot), z: 0.42 }], base());
  return put(node, w * 0.46, { x, z, yaw: face(x, z), sway: 0.5, ...o }); };
const flowerBed = (i) => { const r = P2.rng(900 + i), w = 4.2, hh = 1.9, stems = [], heads = [];
  for (let k = 0; k < 7; k++) { const x = -w * 0.4 + k * w * 0.8 / 6 + (r() - 0.5) * 0.2, y = hh * (0.55 + r() * 0.38); stems.push([x, y]); heads.push([x + (r() - 0.5) * 0.15, y, 0.3 + r() * 0.08]); }
  const cols = [[C.blossom, C.cream, '#f6d267'], [C.coral, '#f6d267', C.cream], [C.cream, C.blossom, C.rose]][i % 3];
  return piece((g, ink) => {
    g.fillStyle = ink(C.leaf); batch(g, () => { g.roundRect(-w * 0.47, 0, w * 0.94, 0.3, 0.14); for (let k = 0; k < 9; k++) pLeaf(g, -w * 0.44 + k * w * 0.88 / 8, 0.05, hh * (0.5 + ((k * 7) % 5) * 0.07), 1.57 + (k - 4) * 0.09, 0.3); });
    g.fillStyle = ink(C.leafD); batch(g, () => stems.forEach(([x, y]) => g.rect(x - 0.06, 0, 0.12, y)));
    cols.forEach((c, j) => { g.fillStyle = ink(c); batch(g, () => heads.forEach(([x, y, rr], k) => { if (k % 3 === j) for (let q = 0; q < 5; q++) pEll(g, x + Math.cos(q * 1.2566) * rr * 0.62, y + Math.sin(q * 1.2566) * rr * 0.62, rr * 0.5); })); });
    g.fillStyle = ink(C.mustard, 'print'); heads.forEach(([x, y, rr]) => { g.beginPath(); g.arc(x, y, rr * 0.34, 0, 7); g.fill(); });
  }, { w: w + 0.8, h: hh + 0.8, name: 'flowers' }); };
const tuft = (i) => { const r = P2.rng(940 + i), col = [C.grassD, '#8fae62', C.sage][i % 3];
  return piece((g, ink) => { g.fillStyle = ink(P2.shade(col, -0.12)); batch(g, () => { g.roundRect(-1.1, 0, 2.2, 0.28, 0.13); for (let k = 0; k < 5; k++) pLeaf(g, -0.9 + k * 0.45, 0.05, 1.3 + r() * 0.7, 1.57 + (k - 2) * 0.24, 0.26); });
    g.fillStyle = ink(P2.shade(col, 0.12)); batch(g, () => { for (let k = 0; k < 4; k++) pLeaf(g, -0.65 + k * 0.45, 0, 0.9 + r() * 0.5, 1.57 + (k - 1.5) * 0.3, 0.26); }); }, { w: 3.4, h: 2.4, name: 'tuft' }); };
const reeds = (i) => { const r = P2.rng(960 + i);
  return piece((g, ink) => { g.fillStyle = ink('#8aa860'); batch(g, () => { g.roundRect(-1.25, 0, 2.5, 0.3, 0.14); for (let k = 0; k < 6; k++) pLeaf(g, -1 + k * 0.4, 0.05, 2.6 + r() * 1.2, 1.57 + (k - 2.5) * 0.12, 0.15); });
    g.fillStyle = ink(C.woodD); batch(g, () => { for (let k = 0; k < 3; k++) { const x = -0.7 + k * 0.7 + (r() - 0.5) * 0.2; g.rect(x - 0.05, 0, 0.1, 3.3 + k * 0.2); pEll(g, x, 3.5 + k * 0.2, 0.17, 0.5); } }); }, { w: 3.6, h: 4.6, name: 'reeds' }); };
const rock = (i) => { const r = P2.rng(980 + i), w = 3.2 + r() * 1.4, h = w * (0.52 + r() * 0.16), pts = P2.roughen(P2.shape.mound(r, { w, h, lobes: 3, depth: 0.1 }), r), col = P2.shade(C.stone, (r() - 0.5) * 0.14);
  return [pts, (P) => { const { box } = P; P.gradient(P2.shade(col, 0.14), P2.shade(col, -0.1), 0.5); P.felt(0.5);
    P.layer((g) => { g.fillStyle = P2.shade(col, -0.2); g.beginPath(); g.moveTo(box.x0 + box.w * 0.55, box.y1 + 0.1); g.lineTo(box.x1 + 0.1, box.y0 + box.h * 0.2); g.lineTo(box.x1 + 0.1, box.y0 - 0.1); g.lineTo(box.x0 + box.w * 0.4, box.y0 - 0.1); g.closePath(); g.fill(); }, col, { lip: 0.7 });
    P.marks('dot', { color: P2.shade(col, -0.45), alpha: 0.4, size: 0.04, density: 0.5 });
    P.layer((g) => { g.fillStyle = '#9db572'; g.beginPath(); pEll(g, box.x0 + box.w * 0.3, box.y1 - box.h * 0.2, box.w * 0.16, box.h * 0.1); g.fill(); }, '#9db572', { depth: 0.6 }); }]; };
// paper waves: low scalloped strips standing in the sea, a pale crest on a slightly deeper band
const wave = (i) => { const r = P2.rng(1000 + i), w = 5.4 + i * 0.8;
  return [P2.shape.waves(r, { w, h: 0.9, crests: 4 + i }), (P) => { const { box } = P; P.gradient(C.foam, C.shallow, 0);
    P.layer((g) => { g.fillStyle = C.seaC; g.fillRect(box.x0 - 1, box.y0 - 1, box.w + 2, box.h * 0.42 + 1); }, C.seaC, { depth: 0.6, lip: 0.6 }); }]; };

// buildings: box folds, each wall and both roof slopes printed; windows are printed panes that glow a little by day
const arch = (g, x, y, w, h) => { g.moveTo(x, y); g.lineTo(x + w, y); g.lineTo(x + w, y + h - w / 2); g.arc(x + w / 2, y + h - w / 2, w / 2, 0, Math.PI); g.closePath(); };
const housePaints = ({ wall, roof, door, trim }, { w, d, wallH, roofH }) => {
  const dx = -w * 0.22, wins = [w * 0.2];
  const pane = (g, x, y, ww, hh) => { g.rect(x - ww / 2, y, ww, hh); };
  return {
    front: (P) => { const { box } = P;
      P.gradient(P2.shade(wall, 0.05), P2.shade(wall, -0.07), 0.3); P.felt(0.4);
      P.marks('dab', { color: P2.shade(wall, -0.2), alpha: 0.25, size: 0.05, density: 0.25 });
      P.parts((g, ink) => {
        g.fillStyle = ink(P2.shade(wall, -0.24)); g.fillRect(box.x0 - 1, -0.2, box.w + 2, 0.62);
        g.fillStyle = ink(P2.shade(door, -0.3)); batch(g, () => arch(g, dx - 0.68, 0, 1.36, 2.5));
        g.fillStyle = ink(door); batch(g, () => arch(g, dx - 0.52, 0, 1.04, 2.28));
        g.fillStyle = ink(P2.shade(door, -0.2), 'print'); g.fillRect(dx - 0.03, 0, 0.06, 1.75);
        g.fillStyle = ink('#f6d98a', 'print'); g.beginPath(); g.arc(dx + 0.3, 1.05, 0.09, 0, 7); g.fill();
        for (const wx of wins) {
          g.fillStyle = ink(trim); batch(g, () => { g.rect(wx - 1.2, 1.25, 0.48, 1.5); g.rect(wx + 0.72, 1.25, 0.48, 1.5); });      // shutters
          g.fillStyle = ink(C.cream); g.fillRect(wx - 0.72, 1.2, 1.44, 1.6);
          g.fillStyle = ink(C.window, 'print'); g.fillRect(wx - 0.6, 1.32, 1.2, 1.36);
          g.fillStyle = ink(C.cream, 'print'); g.fillRect(wx - 0.05, 1.32, 0.1, 1.36); g.fillRect(wx - 0.6, 1.95, 1.2, 0.1);
          g.fillStyle = ink(C.wood); g.fillRect(wx - 0.95, 0.95, 1.9, 0.3);                                                             // flower box
          g.fillStyle = ink(C.leaf); batch(g, () => { for (let k = 0; k < 5; k++) pEll(g, wx - 0.72 + k * 0.36, 1.32, 0.2, 0.16); });
          g.fillStyle = ink(C.blossom); batch(g, () => { for (let k = 0; k < 4; k++) pEll(g, wx - 0.56 + k * 0.38, 1.42, 0.1); });
        }
        g.fillStyle = ink(P2.shade(wall, -0.16)); g.fillRect(box.x0 - 1, wallH - 0.26, box.w + 2, 0.4);
      });
      P.glow((gc) => { for (const wx of wins) { gc.fillRect(wx - 0.6, 1.32, 0.55, 0.63); gc.fillRect(wx + 0.05, 1.32, 0.55, 0.63); gc.fillRect(wx - 0.6, 2.05, 0.55, 0.63); gc.fillRect(wx + 0.05, 2.05, 0.55, 0.63); } });
    },
    gable: (P) => { const { box } = P, cx = (box.x0 + box.x1) / 2;
      P.gradient(P2.shade(wall, -0.03), P2.shade(wall, -0.14), 0.3); P.felt(0.4);
      P.parts((g, ink) => {
        g.fillStyle = ink(P2.shade(wall, -0.28)); g.fillRect(box.x0 - 1, -0.2, box.w + 2, 0.62);
        g.fillStyle = ink(trim); g.fillRect(box.x0 - 1, wallH - 0.2, box.w + 2, 0.34);
        g.fillStyle = ink(C.cream); batch(g, () => pEll(g, cx, wallH + roofH * 0.36, 0.56));
        g.fillStyle = ink(C.window, 'print'); g.beginPath(); g.arc(cx, wallH + roofH * 0.36, 0.42, 0, 7); g.fill();
        g.fillStyle = ink(C.cream); g.fillRect(cx - 0.62, 1.1, 1.24, 1.5);
        g.fillStyle = ink(C.window, 'print'); g.fillRect(cx - 0.5, 1.22, 1.0, 1.26);
        g.fillStyle = ink(C.cream, 'print'); g.fillRect(cx - 0.05, 1.22, 0.1, 1.26);
      });
    },
    roof: (P) => { P.fill(P2.shade(roof, -0.1)); P2.scallopTiles(P, P.box, { color: roof, rows: 5 }); },
    chimney: (P) => { P.gradient('#c98464', '#a9684c', 0.5); P.marks('brick', { color: '#6a3a26', alpha: 0.5, size: 0.14 });
      P.draw((g) => { g.fillStyle = '#7a4630'; g.fillRect(P.box.x0 - 1, P.box.y1 - P.box.h * 0.16, P.box.w + 2, P.box.h * 0.16 + 1); }); },
  };
};
const SH = 0.68;                                                    // houses stand a little bigger than the props
const HOUSE_COLORS = {
  coral: { wall: C.wall, roof: C.coral, door: C.teal, trim: C.teal }, teal: { wall: C.wallB, roof: C.teal, door: C.coral, trim: C.coralD },
  mustard: { wall: C.wall, roof: C.mustard, door: C.tealD, trim: C.sage }, rose: { wall: '#f6e3d2', roof: C.rose, door: C.tealD, trim: C.teal },
  sage: { wall: C.wall, roof: C.sage, door: C.coral, trim: C.mustard },
};
const chimneys = [];
function house(hs) {
  const w = hs.w / SH, d = hs.d / SH, wallH = 3.5, roofH = 2.5, paints = housePaints(HOUSE_COLORS[hs.roof], { w, d, wallH, roofH });
  const node = boxFold({ w, d, wallH, roofH, overhang: 0.28, paper: H.paper, seed: seedN++, thickness: TH, edgeWidth: EDGE, paints, print: { pxPerUnit: PPU, effects: 1 } });
  const ch = makeCard(P2.shape.rect(0.8, 1.7), base({ paint: paints.chimney, folds: ['bottom'] }));
  ch.position.set(w * 0.26, -roofH * 0.2, 0); node.userData.ridge.add(ch);
  chimneys.push({ object: ch, offset: [0, 1.8, 0] });
  // the front wall stands on the house's south side: the hinge sits d / 2 in front of the footprint's centre
  const fx = hs.x + Math.sin(hs.yaw) * hs.d / 2, fz = hs.z + Math.cos(hs.yaw) * hs.d / 2;
  const h = put(node, wallH + roofH, { x: fx, z: fz, yaw: hs.yaw, scale: SH });
  H.glowing(h.group); H.lamp(fx, 1.2, fz + 0.8, 0.8, 6);
  return h;
}

// signs and furniture (drawn once: the cut is traced from the drawing, the print is the same drawing in colour)
const townSign = () => piece((g, ink) => {
  g.fillStyle = ink(C.woodD); batch(g, () => { g.rect(-2.95, 0, 0.56, 3.2); g.rect(2.39, 0, 0.56, 3.2); });
  g.fillStyle = ink(C.coral); batch(g, () => { for (let i = 0; i < 7; i++) { const a = Math.PI * (i + 0.5) / 7; pPoly(g, [[Math.cos(a - 0.13) * 1.5, 4.5 + Math.sin(a - 0.13) * 1.5], [Math.cos(a) * 2.45, 4.5 + Math.sin(a) * 2.45], [Math.cos(a + 0.13) * 1.5, 4.5 + Math.sin(a + 0.13) * 1.5]]); } });
  g.fillStyle = ink('#f3bf4c'); batch(g, () => { g.moveTo(1.62, 4.4); g.arc(0, 4.4, 1.62, 0, Math.PI); g.closePath(); });
  g.fillStyle = ink(C.teal); batch(g, () => g.roundRect(-3.75, 1.45, 7.5, 3.15, 0.5));
  g.fillStyle = ink(C.cream); batch(g, () => g.roundRect(-3.42, 1.76, 6.84, 2.53, 0.32));
  text(g, ink, L.SIGN.text, 0, 3.02, 1.5, C.ink, 900);
  g.fillStyle = ink(C.coral, 'print'); for (const sx of [-3.05, 3.05]) { g.beginPath(); g.arc(sx, 2.05, 0.1, 0, 7); g.fill(); g.beginPath(); g.arc(sx, 4.0, 0.1, 0, 7); g.fill(); }
}, { w: 8.4, h: 7.4, name: 'town sign' });
const noticeBoard = () => { const notes = [[-1.55, 2.5, 1.0, 1.15, '#fbf1d8', -0.06], [-0.35, 2.75, 0.9, 0.95, '#f6d98a', 0.07], [0.75, 2.45, 1.0, 1.2, '#f4b9a8', -0.04], [-1.5, 1.2, 0.95, 1.0, '#bfe0d2', 0.05], [-0.3, 1.25, 1.1, 1.2, '#fbf1d8', -0.08], [0.95, 1.15, 0.8, 0.95, '#f6d98a', 0.1]];
  return piece((g, ink) => {
    g.fillStyle = ink(C.woodD); batch(g, () => { g.rect(-2.2, 0, 0.42, 4.2); g.rect(1.78, 0, 0.42, 4.2); });
    g.fillStyle = ink(C.wood); batch(g, () => g.roundRect(-2.5, 0.85, 5.0, 3.5, 0.2));
    g.fillStyle = ink('#c9a06a'); batch(g, () => g.rect(-2.2, 1.05, 4.4, 2.75));                              // cork
    g.fillStyle = ink(C.coral); batch(g, () => pPoly(g, [[-3.0, 4.3], [3.0, 4.3], [2.3, 5.25], [-2.3, 5.25]]));   // a little roof
    for (const [x, y, w, h, c, a] of notes) { g.save(); g.translate(x + w / 2, y + h / 2); g.rotate(a); g.fillStyle = ink(c); g.fillRect(-w / 2, -h / 2, w, h);
      g.fillStyle = ink(P2.rgba(C.ink, 0.45), 'print'); for (let k = 0; k < 3; k++) g.fillRect(-w / 2 + 0.12, h / 2 - 0.42 - k * 0.22, w * (k === 2 ? 0.45 : 0.72), 0.06);
      g.fillStyle = ink(C.coralD, 'print'); g.beginPath(); g.arc(0, h / 2 - 0.12, 0.08, 0, 7); g.fill(); g.restore(); }
    text(g, ink, '公告', 0, 4.74, 0.7, C.cream, 900);
  }, { w: 6.6, h: 5.6, name: 'notice board' }); };
const blackboard = () => piece((g, ink) => {
  g.fillStyle = ink(C.woodD); batch(g, () => { pPoly(g, [[-2.3, 0], [-1.9, 0], [-1.3, 4.6], [-1.7, 4.6]]); pPoly(g, [[2.3, 0], [1.9, 0], [1.3, 4.6], [1.7, 4.6]]); });
  g.fillStyle = ink(C.wood); batch(g, () => g.roundRect(-2.7, 1.2, 5.4, 3.5, 0.18));
  g.fillStyle = ink(C.slate); batch(g, () => g.rect(-2.42, 1.48, 4.84, 2.94));
  g.fillStyle = ink(C.woodL); batch(g, () => g.rect(-2.8, 1.0, 5.6, 0.3));
  text(g, ink, '今日共学', 0, 3.5, 0.82, '#f4efe0', 700);
  g.strokeStyle = ink('#f6d98a', 'print'); g.lineWidth = 0.07; g.beginPath(); g.arc(-1.5, 2.25, 0.36, 0, 7); g.stroke();
  for (let i = 0; i < 8; i++) { const a = i / 8 * 6.2832; g.beginPath(); g.moveTo(-1.5 + Math.cos(a) * 0.48, 2.25 + Math.sin(a) * 0.48); g.lineTo(-1.5 + Math.cos(a) * 0.64, 2.25 + Math.sin(a) * 0.64); g.stroke(); }
  g.strokeStyle = ink('#f4efe0', 'print'); for (let k = 0; k < 3; k++) { g.beginPath(); g.moveTo(-0.5, 2.6 - k * 0.32); g.lineTo(1.9 - k * 0.5, 2.6 - k * 0.32); g.stroke(); }
  g.fillStyle = ink(C.cream, 'print'); g.fillRect(1.2, 1.3, 0.5, 0.1); g.fillStyle = ink(C.blossom, 'print'); g.fillRect(0.5, 1.3, 0.4, 0.1);
}, { w: 6.2, h: 5.2, name: 'blackboard' });
const bookshelf = () => { const r = P2.rng(55), cols = [C.coral, C.teal, C.mustard, C.cream, C.sage, C.rose], books = cols.map(() => []);
  for (const y0 of [0.32, 1.78, 3.22]) { let x = -1.68; while (x < 1.4) { const bw = 0.2 + r() * 0.2, bh = 0.85 + r() * 0.38; books[Math.floor(r() * cols.length)].push([x, y0, bw, bh]); x += bw + 0.035; } }
  return piece((g, ink) => {
    g.fillStyle = ink(C.wood); batch(g, () => g.roundRect(-2.05, 0, 4.1, 4.95, 0.12));
    g.fillStyle = ink(P2.shade(C.woodD, -0.2)); batch(g, () => { for (const y0 of [0.3, 1.76, 3.2]) g.rect(-1.75, y0, 3.5, 1.28); });
    books.forEach((bs, i) => { if (!bs.length) return; g.fillStyle = ink(cols[i]); batch(g, () => bs.forEach((b) => g.rect(...b))); });
    g.fillStyle = ink(C.coral); batch(g, () => pPoly(g, [[0.6, 4.95], [1.5, 4.95], [1.36, 5.55], [0.74, 5.55]]));                // a pot on top
    g.fillStyle = ink(C.leaf); batch(g, () => { pLeaf(g, 1.05, 5.5, 1.0, 1.2, 0.3); pLeaf(g, 1.05, 5.5, 1.0, 2.0, 0.3); pLeaf(g, 1.05, 5.5, 0.8, 0.5, 0.3); });
  }, { w: 4.8, h: 6.8, name: 'bookshelf' }); };
const bench = () => piece((g, ink) => {
  g.fillStyle = ink(C.woodD); batch(g, () => { g.rect(-1.55, 0, 0.26, 1.7); g.rect(1.29, 0, 0.26, 1.7); });
  g.fillStyle = ink(C.woodL); batch(g, () => { g.roundRect(-1.85, 1.25, 3.7, 0.42, 0.1); g.roundRect(-1.85, 0.62, 3.7, 0.36, 0.1); });
}, { w: 4.2, h: 2.0, name: 'bench' });
const stool = (c) => piece((g, ink) => { g.fillStyle = ink(C.woodD); batch(g, () => { g.rect(-0.42, 0, 0.18, 0.8); g.rect(0.24, 0, 0.18, 0.8); }); g.fillStyle = ink(c); batch(g, () => g.roundRect(-0.6, 0.7, 1.2, 0.34, 0.12)); }, { w: 1.6, h: 1.3, name: 'stool' });
const lampPost = () => piece((g, ink) => {
  g.fillStyle = ink(C.tealD); batch(g, () => { g.rect(-0.14, 0, 0.28, 3.9); g.roundRect(-0.4, 0, 0.8, 0.3, 0.1); });
  g.fillStyle = ink(C.tealD); batch(g, () => { g.roundRect(-0.52, 3.7, 1.04, 1.15, 0.14); pPoly(g, [[-0.66, 4.8], [0.66, 4.8], [0, 5.4]]); });
  g.fillStyle = ink('#ffe3a0'); batch(g, () => g.rect(-0.34, 3.88, 0.68, 0.8));
}, { w: 1.7, h: 5.7, name: 'lamp' });
const planter = (i) => piece((g, ink) => {
  g.fillStyle = ink(C.leaf); batch(g, () => { for (let k = 0; k < 6; k++) pLeaf(g, -0.8 + k * 0.32, 0.9, 1.1 + (k % 3) * 0.18, 1.57 + (k - 2.5) * 0.24, 0.3); });
  g.fillStyle = ink([C.blossom, '#f6d267', C.cream][i % 3]); batch(g, () => { for (let k = 0; k < 5; k++) pEll(g, -0.8 + k * 0.4, 1.5 + (k % 2) * 0.26, 0.24); });
  g.fillStyle = ink([C.teal, C.coral, C.mustard][i % 3]); batch(g, () => pPoly(g, [[-1.0, 1.05], [1.0, 1.05], [0.78, 0], [-0.78, 0]]));
  g.fillStyle = ink(C.cream, 'print'); g.fillRect(-0.95, 0.72, 1.9, 0.12);
}, { w: 2.8, h: 2.6, name: 'planter' });
const parasol = () => piece((g, ink) => {
  g.fillStyle = ink(C.woodD); batch(g, () => g.rect(-0.15, 0, 0.3, 4.4));
  const gore = (i) => { g.moveTo(0, 3.9); for (let q = 0; q <= 5; q++) { const a = Math.PI * (i + q / 5) / 6; g.lineTo(Math.cos(a) * 3.2, 3.9 + Math.sin(a) * 2.1); } g.closePath(); };
  g.fillStyle = ink(C.cream); batch(g, () => { g.moveTo(3.2, 3.9); g.ellipse(0, 3.9, 3.2, 2.1, 0, 0, Math.PI); g.closePath(); });
  g.fillStyle = ink(C.coral); batch(g, () => { for (const i of [0, 2, 4]) gore(i); });
  g.fillStyle = ink(C.mustard); batch(g, () => { pEll(g, 0, 6.05, 0.22); for (let i = 0; i <= 6; i++) pEll(g, Math.cos(Math.PI * i / 6) * 3.0, 3.9, 0.2); });
}, { w: 7.2, h: 6.6, name: 'parasol' });
const stump = () => piece((g, ink) => { g.fillStyle = ink(C.wood); batch(g, () => g.roundRect(-0.62, 0, 1.24, 0.95, 0.12)); g.fillStyle = ink(C.woodL); batch(g, () => pEll(g, 0, 0.95, 0.62, 0.22));
  g.strokeStyle = ink(C.woodD, 'print'); g.lineWidth = 0.05; g.beginPath(); g.ellipse(0, 0.95, 0.32, 0.1, 0, 0, 7); g.stroke(); }, { w: 1.6, h: 1.4, name: 'stump' });
const logs = () => piece((g, ink) => {
  g.fillStyle = ink(C.woodD); batch(g, () => { g.save(); g.translate(0, 0.86); g.rotate(0.36); g.roundRect(-1.35, -0.22, 2.7, 0.44, 0.2); g.restore(); });
  g.fillStyle = ink(C.wood); batch(g, () => { g.save(); g.translate(0, 0.86); g.rotate(-0.36); g.roundRect(-1.35, -0.22, 2.7, 0.44, 0.2); g.restore(); });
  g.fillStyle = ink(C.stone); batch(g, () => { pEll(g, -1.3, 0.27, 0.34, 0.24); pEll(g, 1.32, 0.28, 0.36, 0.25); });
}, { w: 4.4, h: 2.0, name: 'logs' });
const flame = () => piece((g, ink) => {
  const tongue = (k, c) => { g.fillStyle = ink(c); batch(g, () => { g.moveTo(-0.72 * k, 0.1); g.quadraticCurveTo(-0.95 * k, 1.1 * k, -0.2 * k, 1.5 * k); g.quadraticCurveTo(-0.3 * k, 2.1 * k, 0.12 * k, 2.75 * k); g.quadraticCurveTo(0.5 * k, 2.0 * k, 0.36 * k, 1.55 * k); g.quadraticCurveTo(1.0 * k, 1.0 * k, 0.72 * k, 0.1); g.closePath(); }); };
  tongue(1, C.coral); tongue(0.72, '#f39a3c'); tongue(0.44, '#ffd66a');
}, { w: 2.4, h: 3.1, name: 'flame' });
const gate = (ch, col) => piece((g, ink) => {
  g.fillStyle = ink(C.woodD); batch(g, () => { g.rect(-2.65, 0, 0.62, 5.0); g.rect(2.03, 0, 0.62, 5.0); });
  g.fillStyle = ink(C.wood); batch(g, () => g.rect(-2.9, 3.55, 5.8, 0.46));
  g.fillStyle = ink(col); batch(g, () => pPoly(g, [[-3.5, 4.5], [3.5, 4.5], [3.1, 5.3], [-3.1, 5.3]]));
  g.fillStyle = ink(P2.shade(col, -0.25)); batch(g, () => pEll(g, 0, 5.45, 1.14));
  g.fillStyle = ink(C.cream); batch(g, () => pEll(g, 0, 5.45, 0.92));
  text(g, ink, ch, 0, 5.45, 1.22, C.ink, 900);
}, { w: 7.4, h: 6.9, name: 'gate ' + ch });
const closedSign = () => piece((g, ink) => {
  g.fillStyle = ink(C.woodD); batch(g, () => { g.rect(-1.62, 0, 0.3, 2.2); g.rect(1.32, 0, 0.3, 2.2); });
  g.fillStyle = ink(C.cream); batch(g, () => g.roundRect(-2.05, 0.5, 4.1, 0.56, 0.1));
  g.fillStyle = ink(C.coral, 'print'); for (let k = 0; k < 6; k++) { g.beginPath(); g.moveTo(-1.9 + k * 0.68, 0.5); g.lineTo(-1.56 + k * 0.68, 0.5); g.lineTo(-1.3 + k * 0.68, 1.06); g.lineTo(-1.64 + k * 0.68, 1.06); g.closePath(); g.fill(); }
  g.fillStyle = ink(C.coralD); batch(g, () => g.roundRect(-2.0, 1.5, 4.0, 1.62, 0.24));
  g.fillStyle = ink(C.cream); batch(g, () => g.roundRect(-1.8, 1.69, 3.6, 1.24, 0.14));
  text(g, ink, '未开通', 0, 2.31, 0.98, C.coralD, 900);
}, { w: 4.6, h: 3.4, name: 'closed sign' });
const openSign = () => piece((g, ink) => {
  g.fillStyle = ink(C.woodD); batch(g, () => g.rect(-0.16, 0, 0.32, 2.2));
  g.fillStyle = ink(C.tealD); batch(g, () => g.roundRect(-2.0, 1.5, 4.0, 1.62, 0.24));
  g.fillStyle = ink(C.cream); batch(g, () => g.roundRect(-1.8, 1.69, 3.6, 1.24, 0.14));
  text(g, ink, '已开通', 0, 2.31, 0.98, C.tealD, 900);
  g.fillStyle = ink(C.mustard); batch(g, () => { pEll(g, -2.0, 3.12, 0.22); pEll(g, 2.0, 3.12, 0.22); });
}, { w: 4.8, h: 3.6, name: 'open sign' });
const post = (lit) => piece((g, ink) => { g.fillStyle = ink(C.woodD); batch(g, () => g.roundRect(-0.2, 0, 0.4, 1.5, 0.08)); g.fillStyle = ink(C.cream, 'print'); g.fillRect(-0.2, 1.05, 0.4, 0.14);
  if (lit) { g.fillStyle = ink(C.coral); batch(g, () => g.roundRect(-0.3, 1.45, 0.6, 0.62, 0.12)); g.fillStyle = ink('#ffe3a0', 'print'); g.fillRect(-0.17, 1.56, 0.34, 0.38); } }, { w: 1, h: 2.4, name: 'post' });
const buoy = (c) => piece((g, ink) => { g.fillStyle = ink(c); batch(g, () => pPoly(g, [[-0.6, 0], [0.6, 0], [0.36, 1.2], [-0.36, 1.2]])); g.fillStyle = ink(C.cream); batch(g, () => g.rect(-0.5, 0.42, 1.0, 0.3));
  g.fillStyle = ink(C.woodD); batch(g, () => g.rect(-0.07, 1.2, 0.14, 0.7)); g.fillStyle = ink(C.mustard); batch(g, () => pPoly(g, [[0.07, 1.9], [0.7, 1.68], [0.07, 1.46]])); }, { w: 1.7, h: 2.2, name: 'buoy' });
// timber for decks: planks across (or along) the card, alternate planks a cut layer of their own
const planks = (col, { n = 8, vertical = false } = {}) => (P) => { const { box } = P;
  P.fill(P2.shade(col, -0.08)); P.felt(0.35);
  P.layer((g) => { g.fillStyle = P2.shade(col, 0.08); g.beginPath(); for (let k = 0; k < n; k += 2) { if (vertical) g.rect(box.x0 + box.w * k / n, box.y0 - 1, box.w / n, box.h + 2); else g.rect(box.x0 - 1, box.y0 + box.h * k / n, box.w + 2, box.h / n); } g.fill(); }, col, { depth: 0.5, shade: 0.4 });
  P.draw((g) => { g.fillStyle = P2.rgba(C.woodD, 0.55); for (let k = 0; k <= n; k++) for (const e of [0.06, 0.94]) { g.beginPath(); if (vertical) g.arc(box.x0 + box.w * (k + 0.5) / n, box.y0 + box.h * e, 0.05, 0, 7); else g.arc(box.x0 + box.w * e, box.y0 + box.h * (k + 0.5) / n, 0.05, 0, 7); g.fill(); } }); };
const woodPlain = (col) => (P) => { P.gradient(P2.shade(col, 0.08), P2.shade(col, -0.1), 0.2); P.felt(0.4); P.marks('tick', { color: P2.shade(col, -0.4), alpha: 0.3, size: 0.12, angle: 0 }); };
// an open timber face: a rail on posts, the gaps cut down to the base (never a solid block under a pier)
const postsPts = (w, h, every = 1.4) => P2.fromDrawing((g) => { g.fillRect(-w / 2, h - 0.24, w, 0.24); const n = Math.max(1, Math.round(w / every)); for (let i = 0; i <= n; i++) g.fillRect(-w / 2 + i * (w - 0.3) / n, 0, 0.3, h); }, { w: w + 0.2, h: h + 0.1, res: 48, name: 'posts' });

// ---- 6. the world ----------------------------------------------------------------------------------------------------------
const keep = [], mark = (x, z, r) => keep.push([x, z, r]);            // where the fill must not stand
const front = [], clear = (x, z, hw, deep = 4.2) => front.push([x, z, hw, deep]);   // nothing tall in front of a landmark
const flowerSpots = [];

// the plaza: the town sign at its north edge, a flag, lamps, benches and planters round the open paving
{
  const s = L.SIGN; card(townSign(), { x: s.x, z: s.z, yaw: 0, scale: 0.72 }); mark(s.x, s.z, 2.6); clear(s.x, s.z, 3.2, 5);
  // the flag: a pole card and a cloth of two panels on vertical creases; the panels swing about the creases in the wind
  const g = new THREE.Group(), [pp, ppaint] = piece((gg, ink) => { gg.fillStyle = ink(C.woodL); batch(gg, () => gg.rect(-0.15, 0, 0.3, 8.0)); gg.fillStyle = ink(C.mustard); batch(gg, () => pEll(gg, 0, 8.1, 0.3)); gg.fillStyle = ink(C.woodD); batch(gg, () => gg.roundRect(-0.5, 0, 1.0, 0.3, 0.1)); }, { w: 1.4, h: 8.6, name: 'flag pole' });
  g.add(makeCard(pp, base({ paint: ppaint })));
  const cloth = (x0) => (P) => { const { box } = P; P.fill(C.coral); P.felt(0.3);
    P.layer((gg) => { gg.fillStyle = '#f6c452'; gg.beginPath(); gg.moveTo(1.55 - x0 + 0.72, 0.42); gg.arc(1.55 - x0, 0.42, 0.72, 0, Math.PI); gg.closePath(); gg.fill(); }, '#f6c452', { depth: 0.6 });
    P.layer((gg) => { gg.fillStyle = C.cream; gg.fillRect(box.x0 - 1, 0.18, box.w + 2, 0.24); }, C.cream, { depth: 0.5 }); };
  const a = new THREE.Group(), b = new THREE.Group(); a.position.set(0.16, 6.05, 0); b.position.set(1.55, 0, 0);
  a.add(makeCard([[0, 0], [1.55, 0], [1.55, 1.85], [0, 1.85]], base({ paint: cloth(0), back: 'mirror', folds: ['left'], contact: { amount: 0, height: 0.4 } })));
  b.add(makeCard([[0, 0], [1.6, 0], [1.1, 0.92], [1.6, 1.85], [0, 1.85]], base({ paint: cloth(1.55), back: 'mirror', folds: ['left'], contact: { amount: 0, height: 0.4 } })));
  a.add(b); g.add(a);
  const fh = put(g, 8.4, { x: 3.3, z: -1.5, yaw: -0.12 }); mark(3.3, -1.5, 1.7); clear(3.3, -3.4, 1.6, 4.5);
  movers.push((t) => { const p = Math.max(0, Math.min(1, fh.p)); a.rotation.y = (0.32 * Math.sin(t * 2.3) + 0.12 * Math.sin(t * 3.9 + 1)) * p; b.rotation.y = 0.5 * Math.sin(t * 2.3 - 1.2) * p; });
  for (const [x, z] of [[-3.5, -1.4], [3.6, 3.5], [-3.6, 3.6]]) { cross(lampPost(), { x, z, scale: 0.52 }); mark(x, z, 0.6); H.lamp(x, 2.4, z + 0.2, 0.7, 6); }
  for (const [x, z, yaw] of [[-3.4, 1.1, 0.3], [3.4, 1.3, -0.3]]) { card(bench(), { x, z, yaw }); mark(x, z, 1); }
  [[-2.3, -2.35], [2.3, -2.4], [-1.6, 3.75], [2.2, 3.8]].forEach(([x, z], i) => { card(planter(i), { x, z, sway: 0.3 }); mark(x, z, 0.7); flowerSpots.push([x, z]); });
}
// the open-air learning corner: a blackboard and a bookshelf at the back, two tables with stools, a parasol
{
  card(blackboard(), { x: -8.9, z: -6.3, yaw: 0.12, scale: 0.6 }); clear(-8.9, -6.3, 2, 3.4);
  const [bp, bpaint] = bookshelf();
  put(crossCard(bp, base({ paint: bpaint, halves: 'back', second: { scale: 0.8 } })), hOf(bp), { x: -6.1, z: -6.2, yaw: -0.3, scale: 0.56 });
  cross(parasol(), { x: -10.3, z: -4.6, scale: 0.6, sway: 0.25 });
  const legs = (w, h) => P2.fromDrawing((g) => { g.fillRect(-w / 2, h - 0.2, w, 0.2); g.fillRect(-w / 2 + 0.1, 0, 0.24, h); g.fillRect(w / 2 - 0.34, 0, 0.24, h); }, { w: w + 0.2, h: h + 0.1, res: 48, name: 'table legs' });
  const top = (i) => (P) => { const { box } = P; P.gradient(P2.shade(C.woodL, 0.1), C.woodL, 0.3); P.felt(0.3);
    P.parts((g, ink) => { g.fillStyle = ink(C.cream); batch(g, () => { g.rect(-0.75, 0.42, 0.7, 0.9); g.rect(0.0, 0.42, 0.7, 0.9); }); g.fillStyle = ink([C.coral, C.teal][i], 'print'); g.fillRect(-0.06, 0.42, 0.08, 0.9);
      g.fillStyle = ink([C.teal, C.mustard][i]); batch(g, () => pEll(g, box.x0 + 0.55, 1.2, 0.24)); g.fillStyle = ink(P2.rgba(C.ink, 0.35), 'print'); for (let k = 0; k < 3; k++) { g.fillRect(-0.66, 1.1 - k * 0.2, 0.5, 0.05); g.fillRect(0.1, 1.1 - k * 0.2, 0.5, 0.05); } }); };
  [[-9.0, -4.0, 0.1], [-6.6, -3.9, -0.1]].forEach(([x, z, yaw], i) => {
    const t = platform({ w: 3.0, d: 1.9, h: 1.2, paper: H.paper, seed: seedN++, thickness: TH, edgeWidth: EDGE, facePts: legs(3.0, 1.2), supportPts: legs(2.8, 1.2).map(([px, py]) => [px, py - 1.2]),
      paints: { face: woodPlain(C.wood), deck: top(i), support: woodPlain(C.woodD) }, print: { pxPerUnit: PPU, effects: 1 } });
    put(t, 1.2, { x, z, yaw, level: true });
    for (const [dx, dz, c] of [[-0.55, 0.45, C.coral], [0.5, 0.5, C.teal], [i ? 1.1 : -1.1, -0.5, C.mustard]]) card(stool(c), { x: x + dx, z: z + dz });
  });
}
// the notice board on its pad beside the plaza
{ const n = L.NOTICE; card(noticeBoard(), { x: n.x, z: n.z, yaw: -0.14, scale: 0.62 }); mark(n.x, n.z, 1.6); clear(n.x, n.z, 2, 3.6); }
// the gathering place: a small stage (a plank deck on a printed front, a backdrop riding the deck) and a campfire
let fireAt = null;
{
  const st = L.STAGE, w = st.w / S, d = st.d / S, h = 1.15;
  const frontPaint = (P) => { const { box } = P; P.fill(C.cream); P.felt(0.3);
    P.layer((g) => { g.fillStyle = C.coral; g.beginPath(); for (let k = 0; k < 9; k += 2) g.rect(box.x0 + box.w * k / 9, box.y0 - 1, box.w / 9, box.h + 2); g.fill(); }, C.coral, { depth: 0.5 });
    P.layer((g) => { g.fillStyle = C.tealD; g.beginPath(); g.rect(box.x0 - 1, box.y1 - 0.26, box.w + 2, 0.4); for (let k = 0; k < 12; k++) pEll(g, box.x0 + box.w * (k + 0.5) / 12, box.y1 - 0.26, box.w / 24, 0.2); g.fill(); }, C.tealD, { depth: 0.7 }); };
  const stage = platform({ w, d, h, paper: H.paper, seed: seedN++, thickness: TH, edgeWidth: EDGE, paints: { face: frontPaint, deck: planks(C.woodL, { n: 12, vertical: true }), support: woodPlain(C.woodD) }, print: { pxPerUnit: PPU, effects: 1 } });
  const sh = put(stage, h, { x: st.x, z: st.z + st.d / 2, level: true }); mark(st.x, st.z, 2.6); clear(st.x, st.z, 2.4, 3.2);
  const backdrop = piece((g, ink) => {
    g.fillStyle = ink(C.woodD); batch(g, () => { g.rect(-3.5, 0, 0.5, 4.6); g.rect(3.0, 0, 0.5, 4.6); });
    g.fillStyle = ink(C.coral); batch(g, () => { for (const sgn of [-1, 1]) { g.moveTo(sgn * 3.45, 3.6); g.lineTo(sgn * 1.7, 3.6); g.quadraticCurveTo(sgn * 2.2, 2.2, sgn * 2.95, 1.7); g.lineTo(sgn * 2.75, 0.25); g.lineTo(sgn * 3.45, 0.25); g.closePath(); } });
    g.fillStyle = ink(C.mustard, 'print'); for (const sgn of [-1, 1]) g.fillRect(sgn * 3.1 - 0.4, 1.62, 0.8, 0.16);
    const cols = [C.mustard, C.cream, C.rose];
    cols.forEach((c, j) => { g.fillStyle = ink(c); batch(g, () => { for (let k = j; k < 7; k += 3) { const x = -1.5 + k * 0.5; pPoly(g, [[x - 0.24, 3.5], [x + 0.24, 3.5], [x, 2.72]]); } }); });
    g.fillStyle = ink(C.teal); batch(g, () => { g.roundRect(-3.75, 3.2, 7.5, 1.75, 0.3); });
    g.fillStyle = ink(C.cream); batch(g, () => g.roundRect(-3.42, 3.46, 6.84, 1.22, 0.2));
    text(g, ink, '小岛舞台', 0, 4.07, 0.96, C.tealD, 900);
    g.fillStyle = ink(C.mustard); batch(g, () => { for (let i = 0; i < 10; i++) { const a = Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? 0.26 : 0.6; if (i) g.lineTo(Math.cos(a) * rr, 5.25 + Math.sin(a) * rr); else g.moveTo(Math.cos(a) * rr, 5.25 + Math.sin(a) * rr); } g.closePath(); });
  }, { w: 8.0, h: 6.2, name: 'stage backdrop' });
  H.popup(null, null, { node: makeCard(backdrop[0], base({ paint: backdrop[1] })), height: 5.8, parent: stage.userData.deck, x: 0, z: -d + 0.35, yaw: 0, scale: 0.95, order: sh.order + 0.6 });
  // the campfire: crossed logs, a slotted flame that flickers, log seats round the ring
  const f = L.FIRE; fireAt = [f.x, 2.3, f.z];
  card(logs(), { x: f.x, z: f.z + 0.16, yaw: 0, scale: 0.72 });
  const fl = cross(flame(), { x: f.x, z: f.z, scale: 0.78 }); mark(f.x, f.z, 2.1); clear(f.x, f.z, 2.2, 5);
  H.lamp(f.x, 1.2, f.z, 1.4, 8);
  movers.push((t) => { const n = fl.pivot.children[0], p = Math.max(0, Math.min(1, fl.p)); n.rotation.z = (Math.sin(t * 9.1) * 0.05 + Math.sin(t * 5.3 + 1) * 0.05) * p; n.rotation.y = Math.sin(t * 3.1) * 0.18 * p; });
  for (const [a, rr] of [[0.5, 1.55], [1.75, 1.5], [2.75, 1.55], [3.9, 1.5]]) card(stump(), { x: f.x + Math.cos(a) * rr, z: f.z + Math.sin(a) * rr * 0.86, scale: 0.62 });
}
// the houses (box folds): gables open first, then the roof closes; a chimney rides each ridge
for (const hs of L.HOUSES) { house(hs); mark(hs.x, hs.z, Math.max(hs.w, hs.d) * 0.72); clear(hs.x, hs.z + hs.d / 2, hs.w / 2 + 0.3, 2.6); }

// the four piers: an open plank deck on posts from the shore out to sea, a gate where it leaves the land
const waveKeep = [];
for (const dk of L.DOCKS) {
  const r = dk.rect, across = dk.dir === 'n' || dk.dir === 's', wW = r.x1 - r.x0, dW = r.z1 - r.z0, w = wW / S, d = dW / S, h = 0.9, cx = (r.x0 + r.x1) / 2;
  const pier = platform({ w, d, h, paper: H.paper, seed: seedN++, thickness: TH, edgeWidth: EDGE, facePts: postsPts(w, h), supportPts: postsPts(w * 0.94, h).map(([px, py]) => [px, py - h]),
    paints: { face: woodPlain(C.wood), deck: planks(C.woodL, { n: Math.round((across ? d : w) / 0.9), vertical: !across }), support: woodPlain(C.woodD) }, print: { pxPerUnit: PPU, effects: 1 } });
  const ph = put(pier, h, { x: cx, z: r.z1, level: true });
  waveKeep.push([cx, (r.z0 + r.z1) / 2, Math.max(wW, dW) / 2 + 1.6]);
  const deck = pier.userData.deck, on = (pc, x, z, o = {}) => H.popup(null, null, { node: makeCard(pc[0], base({ paint: pc[1] })), height: hOf(pc[0]), parent: deck, x, z, yaw: 0, scale: 1, order: ph.order + 0.5, ...o });
  // deck frame: x across the card, z from 0 (its front, south edge) back to -d; `sea` is the deck point at the pier's seaward end
  const sea = { n: [0, -d + 0.5], s: [0, -0.5], w: [-w / 2 + 0.5, -d / 2], e: [w / 2 - 0.5, -d / 2] }[dk.dir];
  const mid = { n: [0, -d * 0.8], s: [0, -d * 0.45], w: [-w * 0.12, -d * 0.6], e: [w * 0.1, -d * 0.7] }[dk.dir];
  if (across) { on(post(dk.open), -w / 2 + 0.3, sea[1]); on(post(dk.open), w / 2 - 0.3, sea[1]); }
  else { on(post(dk.open), sea[0], -d + 0.3); on(post(dk.open), sea[0], -0.3, { order: ph.order + 0.3 }); }
  on(dk.open ? openSign() : closedSign(), mid[0], mid[1], { scale: 1.12 });
  // the gate stands on the land end of the pier: face-on for the north and south piers, turned for the east and west ones
  const ch = { n: '北', s: '南', w: '西', e: '东' }[dk.dir], col = dk.open ? C.teal : C.coral;
  const gp = { n: [cx, r.z1 + 0.15, 0], s: [cx, r.z0 - 0.15, 0], w: [r.x1 + 0.15, (r.z0 + r.z1) / 2 + 0.2, 0.92], e: [r.x0 - 0.15, (r.z0 + r.z1) / 2 + 0.2, -0.92] }[dk.dir];
  card(gate(ch, col), { x: gp[0], z: gp[1], yaw: gp[2], scale: 0.52 }); mark(gp[0], gp[1], 1.9);
}
// the paper boat at the open pier: two hull walls with the folded peak between them, rocking on the water
{
  const hull = [[-2.5, 1.15], [2.5, 1.15], [1.35, 0], [-1.35, 0]].reverse(), peak = [[-1.0, 0], [1.0, 0], [0, 2.7]];
  const hullPaint = (k) => (P) => { const { box } = P; P.gradient(P2.shade(C.paper, 0.02 - k), P2.shade(C.paper, -0.08 - k), 0.4);
    P.layer((g) => { g.fillStyle = C.coral; g.fillRect(box.x0 - 1, 0.62, box.w + 2, 0.24); }, C.coral, { depth: 0.5 });
    P.draw((g) => { g.strokeStyle = P2.rgba(C.ink, 0.22); g.lineWidth = 0.04; g.beginPath(); g.moveTo(-1.35, 0); g.lineTo(-0.4, 1.15); g.moveTo(1.35, 0); g.lineTo(0.4, 1.15); g.stroke(); }); };
  const peakPaint = (P) => { P.gradient(C.paper, P2.shade(C.paper, -0.1), -0.6); P.draw((g) => { g.strokeStyle = P2.rgba(C.ink, 0.22); g.lineWidth = 0.04; g.beginPath(); g.moveTo(0, 0); g.lineTo(0, 2.7); g.stroke(); });
    P.layer((g) => { g.fillStyle = C.teal; g.beginPath(); pPoly(g, [[-0.42, 1.2], [0.42, 1.2], [0.3, 1.55], [-0.3, 1.55]]); g.fill(); }, C.teal, { depth: 0.5 }); };
  const boat = layeredCard([{ pts: hull, paint: hullPaint(0.1), z: 0 }, { pts: peak, paint: peakPaint, z: 0.34 }, { pts: hull, paint: hullPaint(0), z: 0.68 }], base({ back: 'mirror' }));
  const bh = put(boat, 2.7, { x: BOAT.x, z: BOAT.z, yaw: 0.2, scale: 0.6 }); waveKeep.push([BOAT.x, BOAT.z, 3]);
  movers.push((t) => { const p = Math.max(0, Math.min(1, bh.p)); boat.rotation.z = Math.sin(t * 1.25) * 0.07 * p; boat.rotation.x = Math.sin(t * 0.9 + 1) * 0.04 * p; });
  [[BOAT.x + 3.4, BOAT.z - 0.4, C.coral], [-6.2, -13.2, C.mustard], [7.6, 13.0, C.teal], [-17.8, 3.6, C.coral]].forEach(([x, z, c], i) => {
    const b = card(buoy(c), { x, z, scale: 0.5 }); waveKeep.push([x, z, 1.4]);
    movers.push((t) => { b.pivot.children[0].rotation.z = Math.sin(t * 1.5 + i * 2.1) * 0.12 * Math.max(0, Math.min(1, b.p)); });
  });
}

// two hillocks: three nested sails each, the back one tallest and darkest, every nearer one lower and lighter
const sail = (w, h, lean, seed) => { const r = P2.rng(seed), p = [[w / 2, 0]]; for (let i = 1; i < 30; i++) { const t = i / 30, x = w / 2 - t * w, k = Math.min(1, Math.abs(x / (w / 2) - lean)); p.push([x, h * (1 - Math.pow(k, 1.9)) * (0.95 + 0.05 * Math.sin(t * 9 + r() * 6))]); } p.push([-w / 2, 0]); return p; };
const hillPaint = (col, k) => (P) => { const { box, r } = P; P.gradient(P2.shade(col, 0.08), P2.shade(col, -0.1), 0.5); P.felt(0.45);
  P.layer((g) => { g.fillStyle = P2.shade(col, 0.2); g.beginPath(); for (let i = 0; i < 6; i++) pLeaf(g, box.x0 + box.w * (0.18 + 0.64 * r()), box.y0 + box.h * (0.12 + 0.4 * r()), box.h * 0.26, 1.2 + r() * 0.7, 0.3); g.fill(); }, col, { depth: 0.7 });
  P.layer((g) => { g.fillStyle = k % 2 ? C.cream : C.blossom; g.beginPath(); for (let i = 0; i < 6; i++) pEll(g, box.x0 + box.w * (0.2 + 0.6 * r()), box.y0 + box.h * (0.15 + 0.4 * r()), 0.13); g.fill(); }, C.cream, { depth: 0.6 }); };
for (const [x, z, seed] of [[12.3, 2.5, 3], [-5.5, 3.5, 9]]) {
  const yaw = face(x, z, 0.1), nx = Math.sin(yaw), nz = Math.cos(yaw);
  for (let k = 0; k < 3; k++) card([sail(6.4 - k * 1.2, 3.5 - k * 0.85, 0.15 + (k % 2 ? 0.1 : -0.06), seed + k), hillPaint(P2.shade(C.grassD, -0.16 + k * 0.13), k)], { x: x + nx * k * 0.34 + nz * (k - 1) * 0.3, z: z + nz * k * 0.34 - nx * (k - 1) * 0.3, yaw });
  mark(x, z, 2.0);
}
// the fill: trees in groups away from the landmarks' fronts, bushes, flower beds and tufts between, the beach dressed
const rF = P2.rng(4242);
const inZone = (x, z, m) => Object.values(L.ZONES).some((r) => x > r.x0 - m && x < r.x1 + m && z > r.z0 - m && z < r.z1 + m);
const free = (x, z, m = 0) => pathDist(x, z) > 0.4 + m && !inZone(x, z, 0.25 + m) && keep.every(([kx, kz, r]) => Math.hypot(x - kx, z - kz) > r + m);
const hides = (x, z) => front.some(([lx, lz, hw, deep]) => z > lz - 0.2 && z < lz + deep && Math.abs(x - lx) < hw);
const TREES = [
  stamper((i) => leafTree(11 + i, { leaf: C.leaf, lit: C.leafL, dark: C.leafD, dot: C.blossom }), 3, true),
  stamper((i) => leafTree(21 + i, { leaf: '#8fbf72', lit: C.lime, dark: '#5f9a5e', dot: C.fruit, w: 5.8, h: 7.2 }), 2, true),
  stamper((i) => cypress(31 + i, 8.6 + i), 2, true),
];
const PALM = stamper((i) => palm(41 + i), 3, true), FLOWERS = stamper(flowerBed, 3), TUFT = stamper(tuft, 3), REEDS = stamper(reeds, 2), WAVE = stamper(wave, 3);
const rocks = [0, 1, 2, 3].map(rock).map(([pts, paint]) => ({ pts, paint, mats: null }));
const placeRock = (x, z, scale = S) => { const v = rocks[Math.floor(rF() * rocks.length)];
  const node = crossCard(v.pts, base({ ...(v.mats ? { materials: v.mats } : { paint: v.paint }), back: 'kraft', halves: 'back', second: { scale: 0.8 } })); v.mats = v.mats || node.children[0].material;
  return put(node, hOf(v.pts), { x, z, yaw: Math.atan2(camP.x - x, camP.z - z) - 0.3 - rF() * 0.2, scale }); };
const trees = [], placed = [];
// trees placed by hand where the composition wants a group: the east meadow, the south shore, behind the houses
for (const [x, z, kind, k] of [[12.9, -3.4, 0, 1.05], [5.0, -4.7, 1, 0.95], [13.4, 4.9, 0, 1.0], [1.2, 8.3, 2, 1.0], [-7.0, 9.0, 0, 0.95], [6.2, -9.2, 2, 1.05], [-1.2, -9.0, 1, 0.9],
  [11.2, 1.6, 1, 0.9], [-14.2, -5.6, 2, 1.1], [3.2, 5.6, 1, 0.85], [-12.6, 7.6, 1, 0.9], [8.6, 9.3, 0, 0.9], [-6.0, -0.9, 0, 0.9], [14.4, 1.2, 2, 0.95]]) {
  if (L.shoreDepth(x, z) < 1.3 || pathDist(x, z) < 0.35 || hides(x, z)) continue;
  TREES[kind]({ x, z, scale: S * k, sway: 0.7 }); trees.push([x, z]); placed.push([x, z]);
}
const far = (list, x, z, d) => list.every(([px, pz]) => Math.hypot(x - px, z - pz) > d);
const lush = (x, z) => 0.5 + 0.3 * Math.sin(x * 0.33 + 1.3) * Math.sin(z * 0.41 + 0.4) + 0.2 * Math.sin(x * 0.17 - z * 0.29 + 2);
for (let gz = -11; gz <= 11; gz += 1.7) for (let gx = -17; gx <= 15; gx += 1.7) {
  const x = gx + (rF() - 0.5) * 1.4, z = gz + (rF() - 0.5) * 1.4, pick = rF(), sc = S * (0.86 + rF() * 0.3);
  if (L.shoreDepth(x, z) < 1.9 || !free(x, z, 0.4) || hides(x, z) || !far(trees, x, z, 2.1) || lush(x, z) < 0.2) continue;
  trees.push([x, z]); placed.push([x, z]);
  TREES[pick < 0.5 ? 0 : pick < 0.78 ? 1 : 2]({ x, z, scale: sc, sway: 0.7 });
}
// palms and rocks along the beach, reeds at the waterline
L.SHORE.forEach(([sx, sz], i) => {
  if (i % 5) return;
  const k = 0.93 + rF() * 0.03, x = -0.9 + (sx + 0.9) * k, z = 0.1 + (sz - 0.1) * k, roll = rF();
  if (L.DOCKS.some((d) => Math.hypot(x - d.shore[0], z - d.shore[1]) < 2.6) || !free(x, z, 0.3) || !far(placed, x, z, 1.5)) return;
  if (roll < 0.34 && !hides(x, z) && far(trees, x, z, 2.4)) { PALM({ x, z, scale: S * (0.9 + rF() * 0.25), sway: 0.6 }); trees.push([x, z]); }
  else if (roll < 0.58) placeRock(x, z, S * (0.7 + rF() * 0.3));
  else if (roll < 0.82) REEDS({ x: -0.9 + (sx + 0.9) * 1.0, z: 0.1 + (sz - 0.1) * 1.0, sway: 0.7 });
  else return;
  placed.push([x, z]);
});
// groups of low pieces under and between the trees; none on the paths, the floors or in front of a door
for (let gz = -11.5; gz <= 11.5; gz += 1.2) for (let gx = -17.5; gx <= 15.5; gx += 1.2) {
  const x = gx + (rF() - 0.5) * 1.0, z = gz + (rF() - 0.5) * 1.0, k = rF();
  if (L.shoreDepth(x, z) < 1.4 || !free(x, z, 0.15) || !far(placed, x, z, 1.0) || lush(x, z) < 0.16) continue;
  placed.push([x, z]);
  if (k < 0.3 && !hides(x, z)) bush(x, z, { scale: S * (0.8 + rF() * 0.3) });
  else if (k < 0.52) { FLOWERS({ x, z, scale: S * (0.8 + rF() * 0.3), sway: 0.5 }); flowerSpots.push([x, z]); }
  else if (k < 0.86) TUFT({ x, z, scale: S * (0.8 + rF() * 0.4), sway: 0.6 });
  else placeRock(x, z, S * (0.55 + rF() * 0.25));
}
// paper waves in the sea round the island and a few sea rocks; they slide and rock a little (the water's own motion)
const waves = [];
if (!TOP) for (let k = 0, tries = 0; k < 46 && tries < 900; tries++) {
  const x = -31 + rF() * 62, z = -24 + rF() * 42, dp = L.shoreDepth(x, z);
  if (dp > -2.0 || !(H.inFrame(x, z, 0.06, 0.3) || (Math.abs(x) < 20 && Math.abs(z) < 15)) || waveKeep.some(([kx, kz, r]) => Math.hypot(x - kx, z - kz) < r) || waves.some(([, , wx, wz]) => Math.abs(x - wx) < 5.2 && Math.abs(z - wz) < 2.3)) continue;
  const h = WAVE({ x, z, yaw: (rF() - 0.5) * 0.2, scale: S * (0.75 + rF() * 0.7) });
  waves.push([h, x * 0.31 + z * 0.47, x, z]); k++;
}
movers.push((t) => { for (const [h, ph] of waves) { const n = h.pivot.children[0], p = Math.max(0, Math.min(1, h.p)); n.position.x = Math.sin(t * 0.7 + ph) * 0.3 * p; n.rotation.z = Math.sin(t * 1.1 + ph * 1.7) * 0.045 * p; } });
for (const [x, z, sc] of [[-17.6, -9.4, 0.75], [16.6, 9.6, 0.8], [15.2, -11.2, 0.6], [-9.6, 13.4, 0.6]]) { placeRock(x, z, sc); placeRock(x + 0.9, z + 0.5, sc * 0.6); }
// past the bottom edge of the 40 x 30 area: big rocks and reeds the lens blurs (the miniature's foreground)
if (!TOP) for (const [x, z, sc] of [[-12.5, 17.8, 1.2], [-10.2, 18.6, 0.8], [14.8, 18.0, 1.25], [16.8, 18.8, 0.9], [1.5, 19.6, 0.8]]) { placeRock(x, z, sc); REEDS({ x: x + 1.2 * sc, z: z + 0.5, scale: sc * 0.9, sway: 0.6 }); }
// a little company: gulls on the rocks and the beach, a cat by the notice board
const gull = () => piece((g, ink) => {
  g.fillStyle = ink(C.mustard); batch(g, () => { g.rect(-0.16, 0, 0.09, 0.5); g.rect(0.1, 0, 0.09, 0.5); pPoly(g, [[0.62, 1.08], [1.0, 0.98], [0.62, 0.9]]); });
  g.fillStyle = ink('#fdf8ec'); batch(g, () => { pEll(g, 0, 0.72, 0.62, 0.36); pEll(g, 0.45, 1.02, 0.27); });
  g.fillStyle = ink('#9fb0b6'); batch(g, () => pLeaf(g, 0.2, 0.74, 1.0, 3.0, 0.32));
  g.fillStyle = ink(C.ink, 'print'); g.beginPath(); g.arc(0.5, 1.08, 0.05, 0, 7); g.fill();
}, { w: 2.4, h: 1.6, name: 'gull' });
const cat = () => piece((g, ink) => {
  g.fillStyle = ink('#e19a4a'); batch(g, () => { pEll(g, 0, 0.55, 0.55, 0.55); g.roundRect(-0.55, 0, 1.1, 0.5, 0.15); pEll(g, 0.1, 1.25, 0.42, 0.38); pPoly(g, [[-0.22, 1.5], [-0.1, 1.9], [0.06, 1.55]]); pPoly(g, [[0.2, 1.55], [0.38, 1.9], [0.48, 1.5]]); });
  g.fillStyle = ink('#e19a4a'); batch(g, () => { g.moveTo(-0.5, 0.1); g.quadraticCurveTo(-1.2, 0.2, -1.0, 0.95); g.quadraticCurveTo(-0.8, 0.5, -0.4, 0.4); g.closePath(); });
  g.fillStyle = ink(C.cream); batch(g, () => pEll(g, 0.05, 0.4, 0.28, 0.34));
  g.fillStyle = ink(C.ink, 'print'); g.beginPath(); g.arc(-0.04, 1.3, 0.045, 0, 7); g.arc(0.26, 1.3, 0.045, 0, 7); g.fill();
}, { w: 2.6, h: 2.1, name: 'cat' });
for (const [x, z] of [[-17.0, -9.1], [-13.2, 4.2], [11.5, 9.0]]) card(gull(), { x, z, scale: 0.55 });
card(cat(), { x: L.NOTICE.x - 1.5, z: L.NOTICE.z + 1.0, scale: 0.5 });

// ---- 7. a living island: gulls, butterflies at the flower beds, smoke, cloud shadows, a few petals on the wind -----
if (!TOP) {
  const life = createLife({ scene: H.scene, camera: H.camera, heroHeight: H.heroHeight, seed: 23, wind: [0.92, 0.38], box: { w: 26, d: 20, h: 6 } });
  life.flock({ size: 5, height: 3.6, every: 18, cross: 14, span: 44, wing: 0.42, colors: ['#fdf8ec', '#efe9dc'] });
  life.flyers({ count: 9, colors: ['#fff6e0', '#f6c64a', C.blossom], anchors: flowerSpots.filter((_, i) => i % 3 === 0).slice(0, 9), roam: 1.2, size: 0.2 });
  life.puffs({ at: [...chimneys, fireAt], perEmitter: 3, life: 5, rise: 0.5, size: [0.16, 0.38], colors: ['#fbf4e4', '#efe6d2'] });
  life.fallers({ count: 26, cut: 'petal', colors: [C.blossom, '#fbdcd6', C.cream], size: [0.12, 0.18], land: 7 });
  life.cloudShadows({ count: 3, alpha: 0.08, color: '#16323c' });
  life.setNight?.({ night: 1, dusk: 0.5 }[H.flags.MOOD] ?? 0);
  life.reset(H.target);
  H.onStep((t, dt) => life.update(dt, H.target));
  H.onRestart(() => life.reset(H.target));
}

// [live] hook for the WorkAdventure overlay (live/dist/live.js): players and the follow camera, before the start
if (window.__liveBeforeStart) await window.__liveBeforeStart({ H, P2, makeCard, L, C });
H.start();
window.__H = H;
window.__island = { layout: L, top: TOP, trees: trees.length, waves: waves.length };
