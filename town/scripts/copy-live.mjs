// copy-live.mjs：把 3D 实时视图的适配层 townview.js（Little City，MIT，github.com/yaoderek/littlecity.io）放到 dist/public/live/。
// 来源默认 ../web/live（由 experiments/littlecity/live-view/build-live.sh 构建）。
// 和 copy-city.mjs 一样拒绝任何统计上报代码：三维视图里不能有 posthog / phc_。
import fs from 'node:fs';
import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const src = path.resolve(process.env.LIVE_DIST ?? path.join(here, '../../web/live'));
const dst = path.resolve(here, '../dist/public/live');
const js = path.join(src, 'townview.js');
if (!fs.existsSync(js)) { console.error(`no townview.js at ${src}: run experiments/littlecity/live-view/build-live.sh`); process.exit(1); }
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
const code = fs.readFileSync(path.join(dst, 'townview.js'), 'utf8');
if (/phc_|posthog/i.test(code)) { fs.rmSync(dst, { recursive: true, force: true }); console.error('townview.js contains analytics code (posthog/phc_): rebuild without it'); process.exit(1); }
if (!fs.existsSync(path.join(dst, 'SOURCE.txt'))) {
  // 部署（CI，或 DEPLOY=1）时必须能查到渲染器来自 Little City 哪个提交；本地开发只警告
  const strict = !!process.env.CI || process.env.DEPLOY === '1';
  console[strict ? 'error' : 'warn'](`${strict ? 'error' : 'warning'}: no SOURCE.txt (Little City commit) next to townview.js; rerun build-live.sh`);
  if (strict) { fs.rmSync(dst, { recursive: true, force: true }); process.exit(1); }
}
console.log(`copied 3D live view → ${dst} (${(code.length / 1024).toFixed(0)} KiB)`);
