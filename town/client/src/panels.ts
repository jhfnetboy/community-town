// DOM 面板：顶栏、聊天、地块、背包、集市。所有用户文本都经 h() 走 text node。
import { CHAT_MAX } from '../../shared/protocol';
import type { PlotState } from '../../shared/protocol';
import { CROPS, ITEM_NAMES, plotCost, sellPriceOf, stageOf } from '../../shared/items';
import { api, fetchInventory, fetchMarket, itemLabel, sellCrop, type Inventory, type TownItem } from './api';
import { clear, h, modal, toast, add, del } from './dom';

// ───────────── 顶栏 ─────────────
export class TopBar {
  readonly el: HTMLElement;
  private title = h('span', { class: 'tb-title' }, '…');
  private online = h('span', { class: 'tb-online' }, '');
  private select = h('select', { class: 'tb-select', title: '去别的小镇' }) as HTMLSelectElement;
  private slug = '';
  /** 2D / 3D 切换（只有带 3D 视图的小镇才显示） */
  private viewBox = h('span', { class: 'tb-view hide' });
  /** 小镇编辑器链接：只有管理员才显示 */
  private editor = h('a', { class: 'tb-link hide', href: '/city/', target: '_blank', rel: 'noopener' }, '小镇编辑器');

  constructor(onGo: (slug: string) => void, private onBag: () => void, private onMarket: () => void, userName: string) {
    this.select.addEventListener('change', () => {
      const v = this.select.value;
      this.select.value = '';
      if (v && v !== this.slug) onGo(v);
    });
    this.el = h('div', { class: 'topbar' },
      h('a', { class: 'tb-home', href: '/', title: '回首页' }, '🏘'),
      this.title, this.online, this.select,
      this.editor,
      this.viewBox,
      h('span', { class: 'grow' }),
      h('span', { class: 'tb-user' }, userName),
      h('button', { class: 'btn small', onclick: () => this.onBag() }, '🎒 背包'),
      h('button', { class: 'btn small', onclick: () => this.onMarket() }, '🏪 集市'));
  }
  setTown(slug: string, towns: TownItem[]): void {
    this.slug = slug;
    const t = towns.find((x) => x.slug === slug);
    this.title.textContent = t?.name ?? slug;
    this.setTowns(towns);
  }
  setAdmin(on: boolean): void { this.editor.classList.toggle('hide', !on); }
  setOnline(n: number): void { this.online.textContent = `在线 ${n}`; }
  /** 显示当前视角并可切换；mode 传 null 表示这个小镇没有 3D，整个隐藏 */
  setViewToggle(mode: '2d' | '3d' | null, onPick: (m: '2d' | '3d') => void): void {
    clear(this.viewBox);
    this.viewBox.classList.toggle('hide', !mode);
    if (!mode) return;
    for (const m of ['3d', '2d'] as const) {
      add(this.viewBox, h('button', { class: `tb-vbtn${m === mode ? ' on' : ''}`, title: m === '3d' ? '3D 实时视图（可旋转）' : '2D 平面图', onclick: () => { if (m !== mode) onPick(m); } }, m === '3d' ? '3D' : '2D'));
    }
  }
  setTowns(towns: TownItem[]): void {
    clear(this.select);
    add(this.select, h('option', { value: '' }, '去别的小镇 ▾'));
    for (const t of towns) if (t.slug !== this.slug) add(this.select, h('option', { value: t.slug }, `${t.name}（${t.online}）`));
    this.select.value = '';
  }
}

// ───────────── 聊天 ─────────────
type Scope = 'town' | 'group';
const EMOTES = ['😀', '😂', '😍', '👍', '👋', '🎉', '😭', '🔥'];

export class ChatPanel {
  readonly el: HTMLElement;
  private logs: Record<Scope, HTMLElement> = { town: h('div', { class: 'chat-log' }), group: h('div', { class: 'chat-log hide' }) };
  private tabs: Record<Scope, HTMLElement>;
  private input = h('input', { class: 'chat-input', maxLength: CHAT_MAX, placeholder: '回车发送…', autocomplete: 'off' }) as HTMLInputElement;
  private scope: Scope = 'town';
  private pop = h('div', { class: 'emote-pop hide' });

  constructor(private onSend: (text: string, scope: Scope) => void, private onEmote: (e: string) => void) {
    this.tabs = {
      town: h('button', { class: 'tab on', onclick: () => this.setScope('town') }, '全镇'),
      group: h('button', { class: 'tab', onclick: () => this.setScope('group') }, '附近'),
    };
    for (const e of EMOTES) add(this.pop, h('button', { class: 'emote-btn', onclick: () => { this.onEmote(e); this.pop.classList.add('hide'); } }, e));
    this.input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') this.submit();
      else if (ev.key === 'Escape') this.input.blur();
    });
    this.el = h('div', { class: 'chat' },
      h('div', { class: 'chat-tabs' }, this.tabs.town, this.tabs.group),
      this.logs.town, this.logs.group, this.pop,
      h('div', { class: 'chat-row' }, this.input,
        h('button', { class: 'icon-btn', title: '表情', onclick: () => this.pop.classList.toggle('hide') }, '😊'),
        h('button', { class: 'btn small', onclick: () => this.submit() }, '发送')));
  }
  focus(): void { this.input.focus(); }
  private setScope(s: Scope): void {
    this.scope = s;
    for (const k of ['town', 'group'] as Scope[]) {
      this.tabs[k].classList.toggle('on', k === s);
      this.logs[k].classList.toggle('hide', k !== s);
    }
    this.tabs[s].classList.remove('unread');
    this.logs[s].scrollTop = this.logs[s].scrollHeight;
  }
  private submit(): void {
    const t = this.input.value.trim();
    if (!t) return;
    this.onSend(t.slice(0, CHAT_MAX), this.scope);
    this.input.value = '';
  }
  add(scope: Scope, name: string, text: string): void {
    const log = this.logs[scope];
    add(log, h('div', { class: 'msg' }, h('b', null, name), '：', text));
    while (log.children.length > 100) del(log.firstChild);
    log.scrollTop = log.scrollHeight;
    if (this.scope !== scope) this.tabs[scope].classList.add('unread');
  }
  system(text: string): void {
    add(this.logs[this.scope], h('div', { class: 'msg sys' }, text));
    this.logs[this.scope].scrollTop = this.logs[this.scope].scrollHeight;
  }
}

// ───────────── 地块面板 ─────────────
export class PlotPanel {
  private box: { close: () => void } | null = null;
  private body = h('div', { class: 'plot-body' });
  private cur: PlotState | null = null;

  constructor(private myId: () => string, private act: (op: 'claim' | 'plant' | 'harvest', plot: string, item?: string) => void) {}

  open(p: PlotState): void {
    this.close();
    this.cur = p;
    this.box = modal(p.kind === 'lot' ? '建房地' : '菜地', this.body, () => { this.box = null; this.cur = null; });
    void this.render();
  }
  update(p: PlotState): void { if (this.cur?.id === p.id && this.box) { this.cur = p; void this.render(); } }
  close(): void { this.box?.close(); this.box = null; this.cur = null; }

  private async render(): Promise<void> {
    const p = this.cur;
    if (!p) return;
    clear(this.body);
    const mine = p.owner === this.myId();
    const done = (op: 'claim' | 'plant' | 'harvest', item?: string) => { this.act(op, p.id, item); this.close(); };
    const kindName = p.kind === 'lot' ? '建房地' : '菜地';
    if (!p.owner) {
      const coin = plotCost(p.kind, 'coin');
      add(this.body, h('p', null, `待售 · ${kindName} ${coin?.qty ?? ''}🪙`), h('button', { class: 'btn', onclick: () => done('claim', 'coin') }, '用金币买'));
      const list = h('div', { class: 'grid' });
      add(this.body, list);
      let inv: Inventory = {};
      try { inv = await fetchInventory(); } catch { return; } // 读不到背包就只留金币买
      if (this.cur?.id !== p.id) return;
      for (const [k, n] of Object.entries(inv)) {
        const c = k.startsWith('crop:') ? plotCost(p.kind, k) : null;
        if (c && n >= c.qty) add(list, h('button', { class: 'btn', onclick: () => done('claim', k) }, `用 ${c.qty} 个${itemLabel(k)}买`));
      }
    } else if (!mine) {
      add(this.body, h('p', null, `这是 ${p.ownerName ?? '别人'} 的${kindName}。`));
      if (p.crop) add(this.body, h('p', null, `种着 ${CROPS[p.crop]?.emoji ?? ''} ${CROPS[p.crop]?.name ?? p.crop}`));
    } else if (p.kind === 'lot') {
      add(this.body, h('p', null, '这是你的建房地。盖房功能即将开放。'));
    } else if (!p.crop) {
      add(this.body, h('p', null, '这是你的空地，选一颗种子播种：'));
      const list = h('div', { class: 'grid' }, '读取背包…');
      add(this.body, list);
      let inv: Inventory = {};
      try { inv = await fetchInventory(); } catch (e) { clear(list); add(list, String(e instanceof Error ? e.message : e)); return; }
      if (this.cur?.id !== p.id) return;
      clear(list);
      const seeds = Object.entries(inv).filter(([k, n]) => k.startsWith('seed:') && n > 0);
      if (!seeds.length) add(list, '背包里没有种子。去集市换一些吧。');
      for (const [k, n] of seeds) add(list, h('button', { class: 'btn', onclick: () => done('plant', k) }, `${itemLabel(k)} ×${n}`));
    } else {
      const c = CROPS[p.crop];
      const now = Date.now();
      const ready = p.readyAt != null && now >= p.readyAt;
      const st = p.plantedAt != null && p.readyAt != null ? stageOf(p.plantedAt, p.readyAt, now) : 0;
      add(this.body, h('p', null, `${c?.emoji ?? '🌾'} ${c?.name ?? p.crop}　${ready ? '成熟了！' : `生长中（阶段 ${st + 1}/4）`}`));
      if (ready) add(this.body, h('button', { class: 'btn', onclick: () => done('harvest') }, '收获'));
      else if (p.readyAt != null) add(this.body, h('p', { class: 'dim' }, `还需约 ${Math.ceil((p.readyAt - now) / 1000)} 秒`));
    }
  }
}

// ───────────── 背包 ─────────────
export async function openBag(): Promise<void> {
  const body = h('div', { class: 'grid' }, '读取中…');
  modal('🎒 背包', body);
  const render = (inv: Inventory) => {
    clear(body);
    add(body, h('div', { class: 'item' }, itemLabel('coin'), h('b', null, `×${inv.coin ?? 0}`)));
    const ents = Object.entries(inv).filter(([k]) => k !== 'coin');
    if (!ents.length) add(body, '背包是空的。');
    for (const [k, n] of ents) {
      const price = sellPriceOf(k);
      const row = h('div', { class: 'item' }, itemLabel(k), h('b', null, `×${n}`));
      if (price !== null) {
        const sell = async (q: number) => {
          try {
            const r = await sellCrop(k, q);
            toast(`卖出 ${itemLabel(k)} ×${r.qty}，得到 ${r.coins} 金币`);
            render(r.inventory);
          } catch (e) { toast(e instanceof Error ? e.message : String(e)); }
        };
        add(row,
          h('button', { class: 'btn small', onclick: () => void sell(1) }, `卖 1 个（+${price}🪙）`),
          h('button', { class: 'btn small', onclick: () => void sell(Math.min(n, 999)) }, `全部卖（+${Math.min(n, 999) * price}🪙）`));
      }
      add(body, row);
    }
  };
  try { render(await fetchInventory()); }
  catch (e) { clear(body); add(body, String(e instanceof Error ? e.message : e)); }
}

// ───────────── 集市 ─────────────
export function openMarket(myId: string): void {
  const list = h('div', { class: 'offers' }, '读取中…');
  const itemOpts = (ids: string[]) => ids.map((id) => h('option', { value: id }, itemLabel(id)));
  const giveSel = h('select', null) as HTMLSelectElement;
  const wantSel = h('select', null, ...itemOpts(Object.keys(ITEM_NAMES))) as HTMLSelectElement;
  const giveQty = h('input', { type: 'number', min: 1, value: '1', class: 'qty' }) as HTMLInputElement;
  const wantQty = h('input', { type: 'number', min: 1, value: '1', class: 'qty' }) as HTMLInputElement;
  const body = h('div', null, list,
    h('h4', null, '挂一个单'),
    h('div', { class: 'row wrap' }, '给出', giveSel, giveQty, '换', wantSel, wantQty,
      h('button', { class: 'btn small', onclick: () => void post() }, '挂单')));
  modal('🏪 集市', body);

  const reload = async () => {
    try {
      const offers = await fetchMarket();
      clear(list);
      if (!offers.length) add(list, '现在没有挂单。');
      for (const o of offers) {
        const mine = o.uid === myId;
        add(list, h('div', { class: 'offer' },
          h('span', null, `${itemLabel(o.give)} ×${o.giveQty}  ⇄  ${itemLabel(o.want)} ×${o.wantQty}`),
          h('button', { class: 'btn small', onclick: () => void act(mine ? 'cancel' : 'take', o.id) }, mine ? '撤单' : '接单')));
      }
    } catch (e) { clear(list); add(list, String(e instanceof Error ? e.message : e)); }
  };
  const refreshGive = async () => {
    try {
      const inv = await fetchInventory();
      clear(giveSel);
      add(giveSel, ...itemOpts(Object.keys(inv)));
    } catch { /* 忽略 */ }
  };
  const act = async (op: 'take' | 'cancel', id: string) => {
    try { await api(`/api/market/offers/${encodeURIComponent(id)}/${op}`, { method: 'POST' }); toast(op === 'take' ? '成交！' : '已撤单'); }
    catch (e) { toast(e instanceof Error ? e.message : String(e)); }
    void reload(); void refreshGive();
  };
  const post = async () => {
    const gq = Math.floor(Number(giveQty.value)), wq = Math.floor(Number(wantQty.value));
    if (!giveSel.value || !(gq > 0) || !(wq > 0)) { toast('请填写物品和数量'); return; }
    try {
      await api('/api/market/offers', { method: 'POST', body: { give: giveSel.value, giveQty: gq, want: wantSel.value, wantQty: wq } });
      toast('已挂单');
    } catch (e) { toast(e instanceof Error ? e.message : String(e)); }
    void reload(); void refreshGive();
  };
  void reload(); void refreshGive();
}
