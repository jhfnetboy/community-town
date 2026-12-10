#!/usr/bin/env node
// 界面语言：没选过默认英文；首页和顶栏都能切换；选择记在 localStorage（ct.lang），刷新后还在。
// 跑法：node e2e/lang.mjs [--base http://127.0.0.1:8787]   只读，不改任何数据（会建一个游客）。
// 需要 playwright（用 experiments/papercraft/island-bake 里装的那份）。
import path from 'node:path';
import { createRequire } from 'node:module';

const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(here, '../../experiments/papercraft/island-bake/package.json'));
const { chromium } = require('playwright');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8787');

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const browser = await chromium.launch({ headless: true });
try {
  // 首页：没选过语言 → 英文
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 750 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await page.waitForSelector('h1');
  check('没选过语言时首页是英文', (await page.locator('h1').innerText()).includes('Community Town'), await page.locator('h1').innerText());
  check('<html lang> 是 en', (await page.evaluate(() => document.documentElement.lang)) === 'en');

  // 首页切到泰文：刷新后泰文，并记住
  await Promise.all([page.waitForEvent('load'), page.locator('select.lang-select').first().selectOption('th')]);
  await page.waitForSelector('h1');
  check('首页切到泰文', (await page.locator('h1').innerText()).includes('เมืองชุมชน'), await page.locator('h1').innerText());
  check('选择存进 localStorage', (await page.evaluate(() => localStorage.getItem('ct.lang'))) === 'th');
  await page.reload(); await page.waitForSelector('h1');
  check('刷新后仍是泰文', (await page.locator('h1').innerText()).includes('เมืองชุมชน'));

  // 进小镇（2D）：顶栏跟随泰文；在顶栏切到中文
  const s = await (await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '语言测试', skin: 'a' }) })).json();
  await page.evaluate((v) => { localStorage.setItem('ct.session', v); localStorage.setItem('ct.view', '2d'); }, JSON.stringify({ token: s.token, user: s.user }));
  await page.goto(`${BASE}/t/pixel-island`);
  await page.waitForSelector('.topbar');
  const bagText = () => page.locator('.topbar button', { hasText: '🎒' }).first().innerText();
  check('小镇顶栏是泰文', (await bagText()).includes('กระเป๋า'), await bagText());
  await Promise.all([page.waitForEvent('load'), page.locator('.topbar select.lang-select').selectOption('zh')]);
  await page.waitForSelector('.topbar');
  check('顶栏切到中文后按钮是中文', (await bagText()).includes('背包'), await bagText());
  check('<html lang> 是 zh', (await page.evaluate(() => document.documentElement.lang)).startsWith('zh'));
  await ctx.close();

  // 非法值回落英文
  const ctx2 = await browser.newContext();
  await ctx2.addInitScript(() => localStorage.setItem('ct.lang', 'xx'));
  const p2 = await ctx2.newPage();
  await p2.goto(`${BASE}/`); await p2.waitForSelector('h1');
  check('非法语言值回落英文', (await p2.locator('h1').innerText()).includes('Community Town'));
  await ctx2.close();
} finally {
  await browser.close();
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);
