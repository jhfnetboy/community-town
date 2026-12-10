// 加载 3D 视图所需的东西：live.json、townview.js，以及「这台设备能不能跑 WebGL」的检查。
import { t } from '../i18n';
import { parseLive, type LiveData } from './mapping';
import type { TownViewModule } from './types';

export const VIEW_KEY = 'ct.view';
export type ViewMode = '2d' | '3d';

/** 用户上次选的模式；没选过返回 null（小城镇默认 3D） */
export function savedMode(): ViewMode | null {
  try { const v = localStorage.getItem(VIEW_KEY); return v === '2d' || v === '3d' ? v : null; } catch { return null; }
}
export function saveMode(m: ViewMode): void { try { localStorage.setItem(VIEW_KEY, m); } catch { /* 存不了就算了 */ } }

export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') ?? c.getContext('webgl');
    if (!gl) return false;
    (gl as WebGLRenderingContext).getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch { return false; }
}

const liveCache = new Map<string, Promise<LiveData>>();
export function loadLiveData(url: string): Promise<LiveData> {
  let p = liveCache.get(url);
  if (!p) {
    p = fetch(url).then(async (r) => {
      if (!r.ok) throw new Error(t('game.liveHttp', { status: r.status }));
      const d = parseLive(await r.json());
      if (!d) throw new Error(t('game.badLive'));
      return d;
    });
    liveCache.set(url, p);
    p.catch(() => liveCache.delete(url)); // 失败不缓存，下次切回来可以重试
  }
  return p;
}

let modPromise: Promise<TownViewModule> | null = null;
export function loadTownView(): Promise<TownViewModule> {
  if (!modPromise) {
    // 不让 vite 去解析：townview.js 是另一个构建产物，放在站点的 /live/ 下
    const url = '/live/townview.js';
    modPromise = import(/* @vite-ignore */ url) as Promise<TownViewModule>;
    modPromise.catch(() => { modPromise = null; });
  }
  return modPromise;
}
