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
import type { World } from '@/core/world';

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
const terrain = islandOf(world, terrainOf(world));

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
  ready: true,
};
