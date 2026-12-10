// 极简 DOM 构造工具。所有文本一律走 text node，用户名、聊天内容不会被当 HTML 解析。
import { LANGS, LANG_NAMES, getLang, setLang, t, type Lang } from './i18n';
type Kid = Node | string | number | null | undefined | false;
type Props = Record<string, unknown> | null;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = null, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v);
      else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, String(v));
    }
  }
  for (const kid of kids) {
    if (kid == null || kid === false) continue;
    el.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
  }
  return el;
}

/** 不用 Element.append/remove：和 workers-types 的 Element 声明冲突，类型会错 */
export function add(p: Node, ...kids: (Node | string | null | undefined | false)[]): void {
  for (const k of kids) if (k != null && k !== false) p.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
}
export function del(n: Node | null | undefined): void { n?.parentNode?.removeChild(n); }

export function clear(el: Node): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** 简单弹窗：点遮罩或右上角 × 关闭。返回关闭函数。 */
export function modal(title: string, body: HTMLElement, onClose?: () => void): { close: () => void; root: HTMLElement } {
  const close = () => { del(root); onClose?.(); };
  const root = h('div', { class: 'modal-mask', onclick: (e: Event) => { if (e.target === root) close(); } },
    h('div', { class: 'modal' },
      h('div', { class: 'modal-head' }, h('b', null, title), h('button', { class: 'icon-btn', title: t('common.close'), onclick: close }, '×')),
      body));
  add(document.body, root);
  return { close, root };
}

let toastBox: HTMLElement | null = null;
export function toast(text: string, ms = 3500): void {
  if (!toastBox) { toastBox = h('div', { class: 'toasts' }); add(document.body, toastBox); }
  const t = h('div', { class: 'toast' }, text);
  add(toastBox, t);
  setTimeout(() => del(t), ms);
}

/** 语言下拉框：选完保存并刷新页面（最简单可靠） */
export function langSelect(): HTMLSelectElement {
  const sel = h('select', { class: 'lang-select', title: t('lang.title'), 'aria-label': t('lang.title') }, ...LANGS.map((l) => h('option', { value: l }, LANG_NAMES[l]))) as HTMLSelectElement;
  sel.value = getLang();
  sel.addEventListener('change', () => { setLang(sel.value as Lang); location.reload(); });
  return sel;
}

export const isTyping = (): boolean => {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
};
