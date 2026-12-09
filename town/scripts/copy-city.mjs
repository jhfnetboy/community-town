// copy-city.mjs：把 Little City 编辑器的构建产物放到 dist/public/city/（Little City，MIT，github.com/yaoderek/littlecity.io）。
// 来源默认 ../web/city（用 `vite build --base /city/` 构建，关掉统计和论坛：VITE_POSTHOG_KEY= VITE_FORUM_URL=）。
import fs from 'node:fs';
import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const src = path.resolve(process.env.LC_DIST ?? path.join(here, '../../web/city'));
const dst = path.resolve(here, '../dist/public/city');
if (!fs.existsSync(path.join(src, 'index.html'))) { console.error(`no Little City build at ${src}`); process.exit(1); }
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
const html = fs.readFileSync(path.join(dst, 'index.html'), 'utf8');
if (html.includes('phc_')) { console.error('Little City build contains an analytics key: rebuild with VITE_POSTHOG_KEY='); process.exit(1); }
console.log(`copied Little City editor → ${dst}`);
