// 晨光小岛 / layout: the one place that says where things are. Pure data and maths (no three.js), so both the scene
// (scene.js) and tools/make-layout.mjs (which writes LAYOUT.json) read the same numbers.
//
// Coordinates: the ground plane, 1 world unit = 1 grid cell. The area is 40 x 30 cells:
//   world x in [-20, 20] (east = +x), world z in [-15, 15] (south = +z, toward the default camera)
//   grid col = floor(x + 20) in 0..39, grid row = floor(z + 15) in 0..29 (row 0 = north edge)
export const AREA = { x0: -20, x1: 20, z0: -15, z1: 15, cols: 40, rows: 30 };

// the island's shore: an irregular closed outline (a wobbled ellipse), counter-clockwise from east
const SHORE_N = 120;
const wob = (a) => 1 + 0.085 * Math.sin(2 * a + 0.5) + 0.07 * Math.sin(3 * a + 2.2) + 0.045 * Math.sin(5 * a + 1.1) + 0.025 * Math.sin(8 * a + 0.3);
export const shore = (k = 1) => Array.from({ length: SHORE_N }, (_, i) => {
  const a = (i / SHORE_N) * Math.PI * 2, w = wob(a);
  return [-0.9 + Math.cos(a) * 15.7 * w * k, 0.1 + Math.sin(a) * 11.1 * w * k];
});
export const SHORE = shore(1);
export function inPoly(x, z, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
const LAND = shore(0.955);                    // the grass and sand you can stand on (inside the wet rim)
export const onLand = (x, z) => inPoly(x, z, LAND);
/** How far (x, z) is inside the shore, roughly (negative = in the water): for keeping pieces off the beach. */
export function shoreDepth(x, z) {
  let d = Infinity;
  for (let i = 0; i < SHORE.length; i++) {
    const [ax, az] = SHORE[i], [bx, bz] = SHORE[(i + 1) % SHORE.length], vx = bx - ax, vz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz)));
    d = Math.min(d, Math.hypot(x - ax - vx * t, z - az - vz * t));
  }
  return inPoly(x, z, SHORE) ? d : -d;
}
// where the shore is, walking out from (x0, z0) along (dx, dz)
function shoreHit(x0, z0, dx, dz) { let t = 0; while (t < 30 && inPoly(x0 + dx * t, z0 + dz * t, LAND)) t += 0.05; return t; }

// ---- zones (world rectangles: x0 <= x < x1, z0 <= z < z1; all on whole cells) ---------------------------------------
export const ZONES = {
  plaza: { x0: -4, x1: 4, z0: -2, z1: 4, label: '中心广场' },
  learning: { x0: -11, x1: -5, z0: -7, z1: -3, label: '露天学习角' },
  notice: { x0: 5, x1: 8, z0: -1, z1: 1, label: '公告板' },
  gathering: { x0: 5, x1: 12, z0: 3, z1: 8, label: '聚会区（小舞台 + 篝火）' },
};
export const SIGN = { x: 0, z: -2.6, text: '晨光小岛' };          // the town sign, at the plaza's north edge

// ---- the four docks: each a pier 2 cells wide from the shore out toward the edge of the area --------------------------
// dir: the way the pier runs out to sea. The pier's deck rectangle is computed from the shore.
const PIER_W = 2, PIER_IN = 0.9, EDGE = 0.6;   // width; how far the pier reaches back onto the land; gap to the area's edge
function pier(id, dir, at, open, to) {
  const ax = dir === 'n' || dir === 's';
  const [dx, dz] = { n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] }[dir];
  const x0 = ax ? at : 0, z0 = ax ? 0 : at, t = shoreHit(x0, z0, dx, dz);
  const sx = x0 + dx * t, sz = z0 + dz * t;       // the shore point on the pier's centre line
  const end = { n: AREA.z0 + EDGE, s: AREA.z1 - EDGE, w: AREA.x0 + EDGE, e: AREA.x1 - EDGE }[dir];
  const a = (ax ? sz : sx) - (ax ? dz : dx) * PIER_IN;   // the landward end
  const lo = Math.min(a, end), hi = Math.max(a, end);
  const rect = ax ? { x0: at - PIER_W / 2, x1: at + PIER_W / 2, z0: lo, z1: hi } : { x0: lo, x1: hi, z0: at - PIER_W / 2, z1: at + PIER_W / 2 };
  return { id, dir, open, to, shore: [sx, sz], rect, length: hi - lo };
}
export const DOCKS = [
  pier('north', 'n', -3, false, '北边小镇'),
  pier('east', 'e', -2, true, '东边小镇'),
  pier('south', 's', 4, false, '南边小镇'),
  pier('west', 'w', 1, false, '西边小镇'),
];
export const dock = (id) => DOCKS.find((d) => d.id === id);

// ---- houses and other solid footprints (centre, size along x / z before the small turn, turn in radians) --------------
export const HOUSES = [
  { id: 'coral', x: -10.4, z: 5.2, w: 3.6, d: 2.9, yaw: 0.22, roof: 'coral' },
  { id: 'teal', x: -3.6, z: 8.2, w: 3.3, d: 2.7, yaw: -0.12, roof: 'teal' },
  { id: 'mustard', x: 8.6, z: -5.6, w: 3.6, d: 2.9, yaw: -0.25, roof: 'mustard' },
  { id: 'rose', x: 2.4, z: -7.4, w: 3.2, d: 2.6, yaw: 0.14, roof: 'rose' },
  { id: 'sage', x: -13.2, z: -2.2, w: 3.0, d: 2.5, yaw: 0.3, roof: 'sage' },
];
export const STAGE = { x: 9.4, z: 4.6, w: 3.6, d: 1.9 };     // the small stage's deck (front edge at z + d / 2)
export const FIRE = { x: 7.2, z: 6.6 };                       // the campfire in front of it
export const NOTICE = { x: 6.4, z: -0.2 };                    // the bulletin board

// ---- paths: curved routes from the plaza to every dock and place (control points, Catmull-Rom in the scene) -----------
const mid = (d) => [(d.rect.x0 + d.rect.x1) / 2, (d.rect.z0 + d.rect.z1) / 2];
const landEnd = (d) => ({ n: [mid(d)[0], d.rect.z1], s: [mid(d)[0], d.rect.z0], w: [d.rect.x1, mid(d)[1]], e: [d.rect.x0, mid(d)[1]] }[d.dir]);
export const PATHS = [
  { id: 'north', half: 0.62, ctrl: [[-0.6, -2.2], [-1.9, -4.4], [-1.4, -6.4], [-3.2, -8.2], landEnd(dock('north'))] },
  { id: 'east', half: 0.62, ctrl: [[4, 0.6], [6.4, 1.6], [8.8, 0.2], [11.2, -1.4], landEnd(dock('east'))] },
  { id: 'south', half: 0.62, ctrl: [[1.2, 4], [1.6, 5.8], [3.6, 7.2], [4.2, 8.6], landEnd(dock('south'))] },
  { id: 'west', half: 0.62, ctrl: [[-4, 1.2], [-6.4, 0.4], [-8.6, 1.8], [-11.2, 1.4], landEnd(dock('west'))] },
  { id: 'learning', half: 0.5, ctrl: [[-3.4, -2], [-4.6, -3.4], [-6.2, -3.6], [-7.6, -4.6]] },
  { id: 'gathering', half: 0.5, ctrl: [[3.6, 3.6], [5, 4.6], [6, 5.8], [7, 6.4]] },
  { id: 'coral-door', half: 0.42, ctrl: [[-7.4, 1.4], [-7.9, 3.6], [-8.4, 6.2], [-9.6, 7.3]] },
  { id: 'mustard-door', half: 0.42, ctrl: [[9.2, -0.2], [9.9, -1.6], [9.3, -2.9], [8.9, -3.7]] },
];

// ---- the grid LAYOUT.json carries ---------------------------------------------------------------------------------------
const inRect = (x, z, r) => x >= r.x0 && x < r.x1 && z >= r.z0 && z < r.z1;
const inTurned = (x, z, { x: cx, z: cz, w, d, yaw = 0 }, m = 0) => {
  const c = Math.cos(yaw), s = Math.sin(yaw), u = (x - cx) * c - (z - cz) * s, v = (x - cx) * s + (z - cz) * c;
  return Math.abs(u) <= w / 2 + m && Math.abs(v) <= d / 2 + m;
};
export const onPier = (x, z) => DOCKS.some((d) => inRect(x, z, d.rect));
export const blocked = (x, z) => HOUSES.some((h) => inTurned(x, z, h)) || inTurned(x, z, { x: STAGE.x, z: STAGE.z, w: STAGE.w, d: STAGE.d });
/** Can you stand on the centre of cell (col, row)? Land or a pier, and not inside a building's footprint. */
export const walkableCell = (col, row) => { const x = AREA.x0 + col + 0.5, z = AREA.z0 + row + 0.5; return (onLand(x, z) || onPier(x, z)) && !blocked(x, z); };
export const toCells = (r) => ({ col0: Math.floor(r.x0 - AREA.x0), row0: Math.floor(r.z0 - AREA.z0), col1: Math.ceil(r.x1 - AREA.x0) - 1, row1: Math.ceil(r.z1 - AREA.z0) - 1 });
