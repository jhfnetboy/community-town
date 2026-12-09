// finish.mjs：把 base.png 压成调色板 PNG（约 10 MB → 4.5 MB），并把地图的版权说明改成 Little City。
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const f = path.join(dir, 'base.png');
fs.writeFileSync(f, await sharp(f).png({ palette: true, quality: 90, effort: 8 }).toBuffer());
const m = path.join(dir, 'little-town.tmj');
const j = JSON.parse(fs.readFileSync(m, 'utf8'));
j.properties = j.properties.map((p) => (p.name === 'mapCopyright' ? { ...p, value: 'Town rendered with Little City (github.com/yaoderek/littlecity.io, MIT, by Derek Yao).' } : p));
fs.writeFileSync(m, JSON.stringify(j));
