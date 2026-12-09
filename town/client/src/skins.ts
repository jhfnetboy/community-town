// 角色皮肤：/skins/<skin>.png，4 行 × 4 列行走图（行：下、左、右、上）。
// 图由另一个 agent 放进 public/skins/。优先读 /skins/index.json（字符串数组），读不到用下面的兜底名单。
export const FALLBACK_SKINS = ['boy', 'girl', 'cat', 'bunny', 'panda', 'robot'];

export const skinUrl = (skin: string): string => `/skins/${encodeURIComponent(skin)}.png`;

export async function listSkins(): Promise<string[]> {
  try {
    const r = await fetch('/skins/index.json');
    if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) {
      const j: unknown = await r.json();
      if (Array.isArray(j)) {
        const names = j.filter((x): x is string => typeof x === 'string' && /^[\w-]{1,32}$/.test(x));
        if (names.length) return names;
      }
    }
  } catch { /* 用兜底 */ }
  return FALLBACK_SKINS;
}

/** 用名字算一个稳定的颜色（占位角色用） */
export function skinHue(name: string): number {
  let x = 0;
  for (let i = 0; i < name.length; i++) x = (x * 31 + name.charCodeAt(i)) >>> 0;
  return x % 360;
}
export const skinCss = (name: string): string => `hsl(${skinHue(name)} 65% 60%)`;
export function skinHex(name: string): number {
  const h = skinHue(name) / 360, s = 0.65, l = 0.6;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + h * 12) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return (Math.round(f(0) * 255) << 16) | (Math.round(f(8) * 255) << 8) | Math.round(f(4) * 255);
}
