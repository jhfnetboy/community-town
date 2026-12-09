// 出口地址换算：把地图里的 exitUrl 换成「去哪个小镇、哪个入口」。前后端共用。
//   /t/<slug>#<入口>                                    新写法
//   /_/global/<host>/maps/<slug>/<file>.tmj#<入口>       旧写法（WorkAdventure 托管的全局地图）
//   /~/<slug>/<file>.wam#<入口>                          旧写法（WorkAdventure map-storage）
//   https://<host>/t/<slug>#<入口>                      完整地址也行
import { SLUG_RE } from './protocol';

export interface ExitTarget { slug: string; entry: string | null }

export function resolveExit(url: string): ExitTarget | null {
  let s = url.trim();
  let entry: string | null = null;
  const h = s.indexOf('#');
  if (h >= 0) { entry = decodeURIComponent(s.slice(h + 1)) || null; s = s.slice(0, h); }
  s = s.replace(/^https?:\/\/[^/]+/, '');
  let m = s.match(/^\/t\/([^/?]+)\/?$/);
  if (!m) m = s.match(/^\/_\/[^/]+\/[^/]+\/maps\/([^/]+)\/[^/]+\.tmj$/);
  if (!m) m = s.match(/^\/~\/([^/]+)\/[^/]+\.wam$/);
  if (!m) return null;
  const slug = decodeURIComponent(m[1]!);
  return SLUG_RE.test(slug) ? { slug, entry } : null;
}
