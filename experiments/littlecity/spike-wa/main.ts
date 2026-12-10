// 实验：把一个 Little City 小镇（种子长出来的，或玩家的分享码）用 60° 斜俯视的正交相机渲染出来，
// 并算出每一格地面在画面上的位置和能不能走，供 bake.mjs 烘焙成 WorkAdventure 地图。
//   /spike-wa/index.html?seed=7        种子长出一个小镇
//   /spike-wa/index.html?t=<分享码>     玩家自己搭的小镇（游戏里「分享」得到的 #t= 后面那串）
//   &bare=1                           只渲染地形和地面铺装（去掉所有 blocks 和 edges），供烘焙两遍渲染 diff 出前景层
import { createLife } from '@/life/runtime';
import { createSignals } from '@/life/signals';
import { applyCalendar } from '@/life/season';
import { createTownView } from '@/render/index';
import { resolveDressing, resolveShape } from '@/resolve/index';
import { emptyWorld, applyEdits, isStandable } from '@/world/world';
import { decodeTown, encodeTown } from '@/world/save';
import { terrainOf } from '@/terrain/terrain';
import { islandOf } from '@/terrain/land';
import { growTown } from '@/townmaker/index';
import { key, unedge, edgeCells, keyX, keyY, keyZ, columnIndex, SIZE_X, SIZE_Z, CELL_H } from '@/core/grid';
import type { Edit, Terrain, World } from '@/core/world';

/** 离广场最近的几栋房子、几棵树留下；更远的房子、树、风车、塔删掉。灯塔和码头不动。 */
const KEEP_HOUSES = 10;
const KEEP_TREES = 12;
/** 风车和塔：切比雪夫距离不超过这么多格（广场那座钟楼）就留下。 */
const NEAR_PLAZA = 5;

function plazaColumns(world: World, terrain: Terrain): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (let z = 0; z < SIZE_Z; z++) for (let x = 0; x < SIZE_X; x++) {
    const h = terrain.height[columnIndex(x, z)]!;
    if (h > 0 && world.floors.get(key(x, h, z)) === 'plaza') out.push({ x, z });
  }
  return out;
}

function chebPlaza(x: number, z: number, plazas: { x: number; z: number }[]): number {
  let best = 99;
  for (const p of plazas) best = Math.min(best, Math.max(Math.abs(x - p.x), Math.abs(z - p.z)));
  return best;
}

/**
 * seed 7 的后处理：广场、路、喷泉留着；房子按同色正交连通算一栋，留最近的约 10 栋
 * （贴着广场的店铺和市政厅即使超出也留）；树留最近的 12 棵；更远的风车和塔删掉。
 * 只产出 eraseBlock，交给 applyEdits 重放。
 */
function sparseEdits(world: World, terrain: Terrain): { edits: Edit[]; houses: number; trees: number } {
  const plazas = plazaColumns(world, terrain);
  if (plazas.length === 0) throw new Error('seed 7 has no plaza');
  const houses: { cell: number; x: number; z: number; color: number }[] = [];
  for (const [cell, b] of world.blocks) {
    if (b.kind === 'house') houses.push({ cell, x: keyX(cell), z: keyZ(cell), color: b.color });
  }
  const parent = houses.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < houses.length; i++) for (let j = i + 1; j < houses.length; j++) {
    const a = houses[i]!, b = houses[j]!;
    if (a.color !== b.color) continue;
    const dx = Math.abs(a.x - b.x), dz = Math.abs(a.z - b.z);
    if ((dx === 0 && dz === 0) || (dx + dz === 1)) {
      const ra = find(i), rb = find(j);
      if (ra !== rb) parent[ra] = rb;
    }
  }
  const groups = new Map<number, { cells: number[]; dist: number }>();
  for (let i = 0; i < houses.length; i++) {
    const g = find(i);
    const h = houses[i]!;
    let rec = groups.get(g);
    if (!rec) groups.set(g, rec = { cells: [], dist: 99 });
    rec.cells.push(h.cell);
    rec.dist = Math.min(rec.dist, chebPlaza(h.x, h.z, plazas));
  }
  const ordered = [...groups.values()].sort((a, b) => a.dist - b.dist || a.cells[0]! - b.cells[0]!);
  const keepHouse = new Set<number>();
  for (const g of ordered.slice(0, KEEP_HOUSES)) for (const c of g.cells) keepHouse.add(c);
  let keptGroups = Math.min(KEEP_HOUSES, ordered.length);
  for (const g of ordered) {
    if (g.dist > 2) continue;
    const before = keepHouse.size;
    for (const c of g.cells) keepHouse.add(c);
    if (keepHouse.size !== before) keptGroups++;
  }
  const treeCols = new Map<string, number[]>();
  for (const [cell, b] of world.blocks) {
    if (b.kind !== 'tree') continue;
    const id = `${keyX(cell)},${keyZ(cell)}`;
    const list = treeCols.get(id);
    if (list) list.push(cell);
    else treeCols.set(id, [cell]);
  }
  const treeList = [...treeCols.entries()].map(([id, cells]) => {
    const [x, z] = id.split(',').map(Number);
    return { cells, dist: chebPlaza(x!, z!, plazas) };
  }).sort((a, b) => a.dist - b.dist || a.cells[0]! - b.cells[0]!);
  const keepTree = new Set<number>();
  for (const t of treeList.slice(0, KEEP_TREES)) for (const c of t.cells) keepTree.add(c);
  const drop: number[] = [];
  for (const [cell, b] of world.blocks) {
    const x = keyX(cell), z = keyZ(cell);
    if (b.kind === 'house' && !keepHouse.has(cell)) drop.push(cell);
    else if (b.kind === 'tree' && !keepTree.has(cell)) drop.push(cell);
    else if ((b.kind === 'windmill' || b.kind === 'tower') && chebPlaza(x, z, plazas) > NEAR_PLAZA) drop.push(cell);
  }
  drop.sort((a, b) => keyY(b) - keyY(a) || b - a);
  return { edits: drop.map((cell) => ({ type: 'eraseBlock', cell })), houses: keptGroups, trees: Math.min(KEEP_TREES, treeList.length) };
}

const canvas = document.getElementById('town') as HTMLCanvasElement;
const q = new URLSearchParams(location.search);
const seed = Number(q.get('seed') ?? 7);
let world: World;
const code = q.get('t');
if (code) {
  const r = decodeTown(code);
  if (!r.ok) throw new Error(r.reason);
  world = r.world;
} else {
  world = emptyWorld(seed);
  const base = terrainOf(world);
  world = applyEdits(world, base, growTown(base, seed)).world;
}
let terrain = islandOf(world, terrainOf(world));
const sparseInfo = { erased: 0, houses: 0, trees: 0 };
if (!code && seed === 7) {
  const plan = sparseEdits(world, terrain);
  const applied = applyEdits(world, terrain, plan.edits);
  if (applied.applied !== plan.edits.length) throw new Error(`sparse erase ${applied.applied}/${plan.edits.length}`);
  world = applied.world;
  terrain = islandOf(world, terrainOf(world));
  sparseInfo.erased = applied.applied;
  sparseInfo.houses = plan.houses;
  sparseInfo.trees = plan.trees;
}

// 去掉 blocks 和 edges 的副本：同一地形、同样的铺装，只少了立在地上的东西。
const bareWorld = (): World => ({ ...world, blocks: new Map(), edges: new Map() });

const view = createTownView(canvas, { preserveDrawingBuffer: true, pixelRatio: 1 });
view.resize(window.innerWidth, window.innerHeight);
const signals = createSignals(world.seed);
const life = createLife(view.stage, signals);
let bare = q.get('bare') === '1';
function show() {
  const w = bare ? bareWorld() : world;
  const shape = resolveShape(w, terrain);
  const dressing = resolveDressing(shape);
  view.setTown(shape, dressing, { spread: 'waiting' });
  life.sync({ shape, dressing });
}
show();
signals.hold('day');
applyCalendar(signals, 'summer', 'clear', true);

/** 每一列地面：高度、能不能站人、顶面四个角在画面上的像素位置（北边两个角在前）、上面有没有立着东西。
 * cut 是「占地格子半高处的北缘」线段两个端点：立物画在这条线以上（北边）才进前景层，格子下半部分不进。 */
function columns() {
  const out: { x: number; z: number; h: number; walk: boolean; floor: string | null; quad: [number, number][]; cut: [number, number][]; block: boolean }[] = [];
  for (let z = 0; z < SIZE_Z; z++) for (let x = 0; x < SIZE_X; x++) {
    const h = terrain.height[columnIndex(x, z)]!;
    // 地面上立着东西（树、风车、灯塔……）也不能走；码头和拱门可以穿过。
    const b = world.blocks.get(key(x, h, z));
    const walk = h > 0 && isStandable(world, terrain, key(x, h, z)) && (!b || b.kind === 'dock' || b.kind === 'arch');
    const y = h * CELL_H;
    const quad = ([[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]] as const).map(([px, pz]) => view.worldToScreen([px, y, pz] as never));
    const top = ([[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]] as const).map(([px, pz]) => view.worldToScreen([px, y + CELL_H, pz] as never));
    // 北缘是 z 小（画面上 y 小）的那条边；半高处的北缘 = 底面北缘与顶面北缘对应角的中点连线。
    const n0 = quad[0][1] <= quad[3][1] ? 0 : 3, n1 = quad[1][1] <= quad[2][1] ? 1 : 2;
    const cut: [number, number][] = [
      [(quad[n0][0] + top[n0][0]) / 2, (quad[n0][1] + top[n0][1]) / 2],
      [(quad[n1][0] + top[n1][0]) / 2, (quad[n1][1] + top[n1][1]) / 2],
    ];
    const floor = world.floors.get(key(x, h, z)) ?? null;
    // 这一列 anywhere 有 block（房子可能占好几层）就算有立物，bake 时用它找前景遮挡。
    let block = false;
    for (const [k2, b2] of world.blocks) if (keyX(k2) === x && keyZ(k2) === z) { block = true; break; }
    out.push({ x, z, h, walk, floor, quad, cut, block });
  }
  return out;
}

/** 所有 block 的格子，bake.mjs 用它知道哪些列上立着东西。 */
function blocks() {
  return [...world.blocks.entries()].map(([k2, b]) => ({ x: keyX(k2), y: keyY(k2), z: keyZ(k2), kind: b.kind }));
}

/**
 * 所有栅栏/围墙边：边所在的画面线段（投影后的两个端点）、两侧列的高度。
 * 边的定义见 core/grid.ts：EdgeKey = cell * 2 + (0 = E 边, 1 = S 边)。
 */
function edges() {
  const out: { kind: string; y: number; seg: [number, number][]; ha: number; hb: number; cols: [number, number][] }[] = [];
  for (const [e, kind] of world.edges) {
    const { cell, side } = unedge(e);
    const [a, b] = edgeCells(e);
    const x = keyX(cell), y = keyY(cell), z = keyZ(cell);
    const yH = y * CELL_H;
    // E 边是 (x+1, z)-(x+1, z+1) 这条竖线；S 边是 (x, z+1)-(x+1, z+1) 这条横线。
    const seg: [number, number][] = side === 'E'
      ? [view.worldToScreen([x + 1, yH, z] as never), view.worldToScreen([x + 1, yH, z + 1] as never)]
      : [view.worldToScreen([x, yH, z + 1] as never), view.worldToScreen([x + 1, yH, z + 1] as never)];
    const ha = terrain.height[columnIndex(keyX(a), keyZ(a))] ?? 0;
    const hb = terrain.height[columnIndex(keyX(b), keyZ(b))] ?? 0;
    out.push({ kind, y, seg, ha, hb, cols: [[keyX(a), keyZ(a)], [keyX(b), keyZ(b)]] });
  }
  return out;
}

(window as unknown as Record<string, unknown>).__bake = {
  async shot(pose: { yaw: number; pitch: number; zoom: number; target: [number, number, number] }, settle = 2) {
    view.resize(window.innerWidth, window.innerHeight);
    view.setCamera(pose);
    for (let i = 0; i < settle * 30; i++) life.update(signals.advance(1 / 30));
    view.render(signals);
    while (view.started?.() === false) {
      await new Promise((r) => requestAnimationFrame(r));
      view.render(signals);
    }
    view.render(signals);
    return true;
  },
  columns,
  blocks,
  edges,
  /** 切换「去掉 blocks/edges」的渲染（?bare=1 是初始就是 bare 版）。 */
  setBare(b: boolean) { bare = b; show(); },
  /** 地面一层的世界高度。live.json 里格子的 y = 列高 h * cellH。 */
  cellH: CELL_H,
  /** 当前机位下的世界点 → 画面像素。校验脚本用它把 live.json 投回格子中心。 */
  worldToScreen(p: [number, number, number]) { return view.worldToScreen(p as never); },
  code: () => encodeTown(world),
  /** seed 7 删掉了多少块、留下几栋房子几棵树。分享码路径上全是 0。 */
  sparse: () => sparseInfo,
  /**
   * 建房地上的菜地清掉，让这九列是裸地。只接受 [x, z]，高度用地形列高。
   * 调用之后再截图、再 encodeTown，底图和小镇码才是同一份世界。
   */
  clearFloors(cells: [number, number][]) {
    const edits: Edit[] = [];
    const seen = new Set<string>();
    for (const [x, z] of cells) {
      const id = `${x},${z}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const h = terrain.height[columnIndex(x, z)]!;
      const k = key(x, h, z);
      if (world.floors.get(k) === 'garden') edits.push({ type: 'eraseFloor', cell: k });
    }
    const applied = applyEdits(world, terrain, edits);
    if (applied.applied !== edits.length) throw new Error(`eraseFloor ${applied.applied}/${edits.length}`);
    world = applied.world;
    show();
    return applied.applied;
  },
  ready: true,
};
