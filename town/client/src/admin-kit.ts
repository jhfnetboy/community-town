// 管理后台的公共部分：接口类型、按钮动作、区块加载。各区块文件都用这里的函数。
import { ApiError, api, cropName } from './api';
import { add, clear, h, toast } from './dom';
import { hasKey, t } from './i18n';

export interface ManageMe { uid: string; platform: boolean; communities: { id: string; name: string }[] }
export interface Application {
  id: string; name: string; contact: string; note: string;
  status: string; created: number; communityId: string | null;
}
export interface Community {
  id: string; name: string; admins: { uid: string; name: string }[]; towns: string[];
}
export interface TownRow {
  slug: string; name: string; specialty: string | null; communityId: string | null; builtin: boolean;
}
export interface PlotRow {
  id: string; kind: string; owner: string | null; ownerName: string | null; crop: string | null; blocks: number;
}
export interface DoorRow { id: string; fromSlug: string; toSlug: string; entry: string; status: string }

export const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function when(n: number): string {
  if (!Number.isFinite(n)) return '';
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? String(n) : d.toLocaleString();
}

export function statusText(value: string): string {
  const k = `admin.status.${value}`;
  return hasKey(k) ? t(k) : value;
}

export function kindText(kind: string): string {
  const k = `admin.kind.${kind}`;
  return hasKey(k) ? t(k) : kind;
}

export function cropText(crop: string | null): string {
  if (!crop) return t('admin.none');
  return cropName(crop.replace(/^(seed|crop):/, ''));
}

export function listOf<T>(data: unknown, key: string): T[] {
  const arr = (data as Record<string, unknown> | null)?.[key];
  if (!Array.isArray(arr)) throw new Error(t('admin.badPayload'));
  return arr as T[];
}

/** 跑一个按钮动作。成功后刷新对应区块；失败用服务端 message 做 toast。 */
export function busy(button: HTMLButtonElement, job: () => Promise<void>): void {
  button.disabled = true;
  void job().then(() => {
    toast(t('admin.saved'));
    button.disabled = false;
  }).catch((e) => {
    toast(msg(e));
    button.disabled = false;
  });
}

/** 最新的密钥放在最上面。关掉页面前一直留着，方便复制。 */
export function showKey(slot: HTMLElement, name: string, apiKey: string): void {
  const code = h('code', null, apiKey);
  const box = h('div', { class: 'admin-key' },
    h('b', null, t('admin.keyFor', { name })),
    h('div', null, t('admin.keyOnce')),
    code,
    h('button', { class: 'btn small', type: 'button', onclick: () => copyText(apiKey, code) }, t('admin.copy')));
  const rest = [...slot.childNodes];
  clear(slot);
  add(slot, box, ...rest);
}

export async function loadInto(host: HTMLElement, path: string, draw: (data: unknown) => void): Promise<void> {
  clear(host);
  add(host, h('div', { class: 'dim' }, t('admin.loading')));
  try {
    const data = await api(path);
    clear(host);
    draw(data);
  } catch (e) {
    clear(host);
    if (e instanceof ApiError && e.status === 404) {
      add(host, h('div', { class: 'dim' }, t('admin.unavailable')));
      return;
    }
    const text = msg(e);
    add(host, h('div', { class: 'form-msg' }, text));
    toast(text);
  }
}

export function section(title: string): HTMLElement {
  const body = h('div');
  return h('section', { class: 'card admin-section' }, h('h2', null, title), body);
}

export function bodyOf(box: HTMLElement): HTMLElement {
  return box.lastElementChild as HTMLElement;
}

/** 复制到剪贴板。失败时选中 selectEl 里的文字，方便手动复制。 */
export function copyText(text: string, selectEl?: Node): void {
  const fallback = () => {
    if (selectEl?.isConnected) {
      const range = document.createRange();
      range.selectNodeContents(selectEl);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    toast(t('admin.copyFailed'));
  };
  const write = navigator.clipboard?.writeText(text);
  if (!write) { fallback(); return; }
  void write.then(() => toast(t('admin.copied'))).catch(fallback);
}
