// 实验：把一个 Little City 小镇（种子长出来的，或玩家的分享码）用 60° 斜俯视的正交相机渲染出来，
// 并算出每一格地面在画面上的位置和能不能走，供 bake.mjs 烘焙成 WorkAdventure 地图。
//   /spike-wa/index.html?seed=7        种子长出一个小镇
//   /spike-wa/index.html?t=<分享码>     玩家自己搭的小镇（游戏里「分享」得到的 #t= 后面那串）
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
import { key, columnIndex, SIZE_X, SIZE_Z, CELL_H } from '@/core/grid';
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

const view = createTownView(canvas, { preserveDrawingBuffer: true, pixelRatio: 1 });
view.resize(window.innerWidth, window.innerHeight);
const signals = createSignals(world.seed);
const life = createLife(view.stage, signals);
const shape = resolveShape(world, terrain);
const dressing = resolveDressing(shape);
view.setTown(shape, dressing, { spread: 'waiting' });
life.sync({ shape, dressing });
signals.hold('day');
applyCalendar(signals, 'summer', 'clear', true);

/** 每一列地面：高度、能不能站人、顶面四个角在画面上的像素位置（北边两个角在前）。 */
function columns() {
  const out: { x: number; z: number; h: number; walk: boolean; floor: string | null; quad: [number, number][] }[] = [];
  for (let z = 0; z < SIZE_Z; z++) for (let x = 0; x < SIZE_X; x++) {
    const h = terrain.height[columnIndex(x, z)]!;
    // 地面上立着东西（树、风车、灯塔……）也不能走；码头和拱门可以穿过。
    const b = world.blocks.get(key(x, h, z));
    const walk = h > 0 && isStandable(world, terrain, key(x, h, z)) && (!b || b.kind === 'dock' || b.kind === 'arch');
    const y = h * CELL_H;
    const quad = ([[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]] as const).map(([px, pz]) => view.worldToScreen([px, y, pz] as never));
    const floor = world.floors.get(key(x, h, z)) ?? null;
    out.push({ x, z, h, walk, floor, quad });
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
  code: () => encodeTown(world),
  ready: true,
};
