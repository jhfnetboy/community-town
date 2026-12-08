// Writes LAYOUT.json from layout.js (the same numbers the scene is built from): node tools/make-layout.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../layout.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const r1 = (v) => Math.round(v * 100) / 100;
const rect = (r) => ({ world: { x0: r1(r.x0), x1: r1(r.x1), z0: r1(r.z0), z1: r1(r.z1) }, cells: L.toCells(r) });
const walkable = Array.from({ length: L.AREA.rows }, (_, row) => Array.from({ length: L.AREA.cols }, (_, col) => (L.walkableCell(col, row) ? '1' : '0')).join(''));
const out = {
  name: '晨光小岛',
  units: '地面坐标 1 单位 = 1 格；x 向东为正，z 向南（朝默认镜头）为正，y 向上',
  area: { cols: L.AREA.cols, rows: L.AREA.rows, world: { x0: L.AREA.x0, x1: L.AREA.x1, z0: L.AREA.z0, z1: L.AREA.z1 } },
  grid: { colFromX: 'col = floor(x + 20)', rowFromZ: 'row = floor(z + 15)', cellCentre: 'x = col - 19.5, z = row - 14.5', origin: '(col 0, row 0) 是西北角；?view=top 的画面左上角' },
  cellsNote: 'cells 为闭区间：col0..col1、row0..row1 都包含在内',
  walkable: { note: "每行一个字符串，共 30 行 x 40 列；'1' = 格子中心在陆地（草地 + 沙滩）或码头栈桥上，且不在房屋 / 舞台的占地内。行 0 是北边。", rows: walkable },
  zones: Object.fromEntries(Object.entries(L.ZONES).map(([k, z]) => [k, { label: z.label, ...rect(z) }])),
  townSign: { text: L.SIGN.text, world: { x: L.SIGN.x, z: L.SIGN.z }, cell: { col: Math.floor(L.SIGN.x + 20), row: Math.floor(L.SIGN.z + 15) } },
  docks: L.DOCKS.map((d) => ({ id: d.id, direction: d.dir, open: d.open, to: d.to, sign: d.open ? '已开通（停着纸船）' : '未开通', ...rect(d.rect),
    shore: { x: r1(d.shore[0]), z: r1(d.shore[1]) } })),
  buildings: [...L.HOUSES.map((h) => ({ id: 'house-' + h.id, world: { x: h.x, z: h.z, w: h.w, d: h.d, yaw: h.yaw } })),
    { id: 'stage', world: { x: L.STAGE.x, z: L.STAGE.z, w: L.STAGE.w, d: L.STAGE.d, yaw: 0 } }],
  points: { campfire: L.FIRE, noticeBoard: L.NOTICE },
  topView: { url: 'index.html?view=top', note: '正交、正上方、无景深；画面正好是 x -20..20、z -15..15（4:3），北在上。烘焙时加 &capture&size=1600x1200（每格 40 像素）。' },
};
fs.writeFileSync(path.join(here, '..', 'LAYOUT.json'), JSON.stringify(out, null, 2) + '\n');
console.log('LAYOUT.json written:', walkable.join('').split('1').length - 1, 'walkable cells');
