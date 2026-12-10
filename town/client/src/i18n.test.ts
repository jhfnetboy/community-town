import { afterEach, describe, expect, it, vi } from 'vitest';
import { CROPS, ITEM_NAMES } from '../../shared/items';
import { DICT, LANG_KEY, getLang, setLang, t } from './i18n';
import { itemLabel } from './api';

/** node 里没有 localStorage：用一个内存桩 */
function stub(initial?: string): Map<string, string> {
  const m = new Map<string, string>();
  if (initial !== undefined) m.set(LANG_KEY, initial);
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
  return m;
}
afterEach(() => vi.unstubAllGlobals());

describe('语言选择', () => {
  it('没选过默认英文；没有 localStorage 也是英文', () => {
    stub();
    expect(getLang()).toBe('en');
    vi.unstubAllGlobals();
    expect(getLang()).toBe('en');
  });
  it('非法值回落英文', () => {
    stub('fr');
    expect(getLang()).toBe('en');
  });
  it('setLang 会记住', () => {
    const m = stub();
    setLang('th');
    expect(m.get(LANG_KEY)).toBe('th');
    expect(getLang()).toBe('th');
  });
});

describe('t()', () => {
  it('按语言取词并替换占位', () => {
    stub('zh');
    expect(t('home.hello', { name: '阿明' })).toBe('你好，阿明');
    stub('en');
    expect(t('home.hello', { name: 'Ming' })).toBe('Hello, Ming');
    stub('th');
    expect(t('home.hello', { name: 'Ming' })).toBe('สวัสดี Ming');
  });
  it('缺 key 回落到 key；缺占位变量原样保留', () => {
    stub('zh');
    expect(t('no.such.key')).toBe('no.such.key');
    expect(t('home.hello')).toBe('你好，{name}');
  });
  it('物品名三语言覆盖 shared/items.ts 全部物品', () => {
    stub('en');
    expect(itemLabel('seed:tulip')).toBe('🌷 Tulip seeds');
    expect(itemLabel('coin')).toBe('🪙 Coin');
    stub('zh');
    expect(itemLabel('crop:rose')).toBe('🌹 玫瑰');
    stub('th');
    expect(itemLabel('stone:jade')).toBe('หยก');
    for (const id of Object.keys(ITEM_NAMES)) {
      for (const l of ['en', 'zh', 'th']) {
        stub(l);
        const name = itemLabel(id);
        expect(name, `${id}/${l}`).not.toBe(id);
        expect(name.includes('item.') || name.includes('crop.'), `${id}/${l}`).toBe(false);
      }
    }
    for (const id of Object.keys(CROPS)) expect(DICT[`crop.${id}`], id).toBeDefined();
  });
});

describe('词典', () => {
  it('每个 key 三种语言都非空', () => {
    for (const [k, e] of Object.entries(DICT)) {
      expect(e.length, k).toBe(3);
      for (const s of e) expect(s.trim().length, k).toBeGreaterThan(0);
    }
  });
  it('三种语言的占位符一致', () => {
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    for (const [k, e] of Object.entries(DICT)) expect(ph(e[1]), k).toBe(ph(e[0]));
    for (const [k, e] of Object.entries(DICT)) expect(ph(e[2]), k).toBe(ph(e[0]));
  });
});

// ── 防漏翻：源码里不得出现注释之外的中日韩字符串 ──
/** 例外白名单：「文件:字符串」→ 原因。目前没有。 */
const ALLOW: Record<string, string> = {};
/** 还没改完的文件（游戏面板、场景、音视频），在下一个 PR 里改成 t() 并把这个名单清空。 */
const PENDING = new Set(['app.ts', 'panels.ts', 'plotlabel.ts', 'rtc.ts', 'scene.ts', 'live/loader.ts']);
const CJK = /[㐀-鿿　-〿＀-￯가-힯]/;

/** 极简扫描：跳过注释，收集含 CJK 的字符串字面量（'…' "…" `…`） */
function cjkStrings(src: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!, n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && !(c !== '`' && src[j] === '\n')) j += src[j] === '\\' ? 2 : 1;
      const s = src.slice(i + 1, j);
      if (CJK.test(s)) out.push(s);
      i = j + 1; continue;
    }
    i++;
  }
  return out;
}

describe('源码里没有漏翻的中文字符串', () => {
  it('scanner 本身能工作', () => {
    expect(cjkStrings("const a = '你好'; // '注释'\n/* \"块\" */ const b = `x${1}世界`;")).toEqual(['你好', 'x${1}世界']);
  });
  it('client/src 下没有硬编码的 CJK 字符串', () => {
    // 项目没装 node 类型，用 vite 的 glob 把源码当文本读进来
    // @ts-expect-error 没装 vite/client 类型；glob 是 vite 编译期转换，必须直接写成 import.meta.glob(...)
    const files: Record<string, string> = import.meta.glob(['./*.ts', './live/*.ts', '!./*.test.ts', '!./live/*.test.ts', '!./i18n.ts', '!./*.d.ts'], { query: '?raw', import: 'default', eager: true });
    expect(Object.keys(files).length).toBeGreaterThan(10);
    const bad: string[] = [];
    for (const [f, src] of Object.entries(files)) {
      if (PENDING.has(f.slice(2))) continue;
      for (const s of cjkStrings(src)) if (!ALLOW[`${f.slice(2)}:${s}`]) bad.push(`${f}: ${s}`);
    }
    expect(bad).toEqual([]);
  });
});
