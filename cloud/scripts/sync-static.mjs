// sync-static.mjs：把要发布的静态文件收进 public/（public 不进仓库）。
//   public/city/          Little City 编辑器（构建产物，来源 LC_DIST，默认 ../web/city）
//   public/maps/<目录>/    各个小镇地图（来源见 MAPS）
// 地图里指向 map-storage 的地址 /~/<目录>/<名>.wam 改写成 /_/global/<DOMAIN>/maps/<目录>/<名>.tmj，
// 因为 Cloudflare 上没有 map-storage，地图都是静态文件。
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..', '..');
const pub = path.resolve(here, '..', 'public');
const DOMAIN = process.env.DOMAIN ?? 'town.aastar.io';
const LC_DIST = path.resolve(process.env.LC_DIST ?? path.join(root, 'web/city'));
const MAPS = {
  littletown: 'experiments/littlecity/dist',
  towns: 'maps/dist',
  paperisland: 'experiments/papercraft/island-bake/dist',
  paperlive: 'experiments/papercraft/live/dist',
};

fs.rmSync(pub, { recursive: true, force: true });
fs.mkdirSync(pub, { recursive: true });
if (!fs.existsSync(path.join(LC_DIST, 'index.html'))) throw new Error(`no Little City build at ${LC_DIST}`);
fs.cpSync(LC_DIST, path.join(pub, 'city'), { recursive: true });

const rewrite = (s) => s.replace(/\/~\/([a-z0-9_-]+)\/([a-z0-9_-]+)\.wam/gi, (_, d, n) => `/_/global/${DOMAIN}/maps/${d}/${n}.tmj`);
let rewritten = 0;
for (const [dir, src] of Object.entries(MAPS)) {
  const from = path.join(root, src), to = path.join(pub, 'maps', dir);
  if (!fs.existsSync(from)) throw new Error(`missing ${from}`);
  fs.cpSync(from, to, { recursive: true });
  for (const f of fs.readdirSync(to, { recursive: true })) {
    const p = path.join(to, f);
    if (!/\.(tmj|json|js|html)$/.test(p) || !fs.statSync(p).isFile()) continue;
    const s = fs.readFileSync(p, 'utf8'), t = rewrite(s);
    if (s !== t) { fs.writeFileSync(p, t); rewritten++; }
  }
}
// Workers 静态文件单个上限 25 MiB
const big = [];
let files = 0, bytes = 0;
for (const f of fs.readdirSync(pub, { recursive: true })) {
  const p = path.join(pub, f); if (!fs.statSync(p).isFile()) continue;
  files++; const n = fs.statSync(p).size; bytes += n; if (n > 25 * 1024 * 1024) big.push(f);
}
console.log(JSON.stringify({ files, MB: +(bytes / 1048576).toFixed(1), rewritten, tooBig: big }));
if (big.length) process.exit(1);
