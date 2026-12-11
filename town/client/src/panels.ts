// DOM 面板：顶栏、聊天、地块、背包、集市。所有用户文本都经 h() 走 text node。
import { CHAT_MAX } from '../../shared/protocol';
import type { PlotState } from '../../shared/protocol';
import { CROPS, ITEM_NAMES, MATERIALS, MATERIAL_SPECIALTY, SEED_PRICE, materialPrice, plotCost, sellPriceOf, stageOf, stationPrice } from '../../shared/items';
import { api, cropName, signOut, startPassportLogin, fetchInventory, fetchMarket, itemLabel, sellCrop, type Inventory, type TownItem } from './api';
import { clear, h, modal, toast, add, del, langSelect } from './dom';
import { t } from './i18n';

// ───────────── 顶栏 ─────────────
export class TopBar {
  readonly el: HTMLElement;
  private title = h('span', { class: 'tb-title' }, '…');
  private online = h('span', { class: 'tb-online' }, '');
  private select = h('select', { class: 'tb-select', title: t('top.goTown') }) as HTMLSelectElement;
  private slug = '';
  /** 2D / 3D 切换（只有带 3D 视图的小镇才显示） */
  private viewBox = h('span', { class: 'tb-view hide' });
  /** 小镇编辑器链接：只有管理员才显示 */
  private editor = h('a', { class: 'tb-link hide', href: '/city/', target: '_blank', rel: 'noopener' }, t('home.editor'));
  /** 登录按钮：没绑 Passport 时显示，绑了显示「已登录」 */
  private account = h('span', { class: 'tb-account' });

  constructor(onGo: (slug: string) => void, private onBag: () => void, private onMarket: () => void, userName: string) {
    this.select.addEventListener('change', () => {
      const v = this.select.value;
      this.select.value = '';
      if (v && v !== this.slug) onGo(v);
    });
    this.el = h('div', { class: 'topbar' },
      h('a', { class: 'tb-home', href: '/', title: t('top.home') }, '🏘'),
      this.title, this.online, this.select,
      this.editor,
      this.viewBox,
      h('span', { class: 'grow' }),
      h('span', { class: 'tb-user' }, userName),
      this.account,
      langSelect(),
      h('button', { class: 'btn small', onclick: () => this.onBag() }, t('top.bag')),
      h('button', { class: 'btn small', onclick: () => this.onMarket() }, t('top.market')));
  }
  setTown(slug: string, towns: TownItem[]): void {
    this.slug = slug;
    const cur = towns.find((x) => x.slug === slug);
    this.title.textContent = cur?.name ?? slug;
    this.setTowns(towns);
  }
  setAdmin(on: boolean): void { this.editor.classList.toggle('hide', !on); }
  setLinked(linked: boolean): void {
    clear(this.account);
    add(this.account, linked
      ? h('span', null, h('span', { class: 'dim', title: t('auth.signInTip') }, t('auth.signedIn')),
        h('button', { class: 'btn small ghost', onclick: () => { signOut(); location.href = '/'; } }, t('auth.signOut')))
      : h('button', { class: 'btn small', title: t('auth.signInTip'), onclick: () => void startPassportLogin().catch((e) => toast(e instanceof Error ? e.message : String(e))) }, t('auth.signIn')));
  }
  setOnline(n: number): void { this.online.textContent = t('top.online', { n }); }
  /** 显示当前视角并可切换；mode 传 null 表示这个小镇没有 3D，整个隐藏 */
  setViewToggle(mode: '2d' | '3d' | null, onPick: (m: '2d' | '3d') => void): void {
    clear(this.viewBox);
    this.viewBox.classList.toggle('hide', !mode);
    if (!mode) return;
    for (const m of ['3d', '2d'] as const) {
      add(this.viewBox, h('button', { class: `tb-vbtn${m === mode ? ' on' : ''}`, title: m === '3d' ? t('top.view3d') : t('top.view2d'), onclick: () => { if (m !== mode) onPick(m); } }, m === '3d' ? '3D' : '2D'));
    }
  }
  setTowns(towns: TownItem[]): void {
    clear(this.select);
    add(this.select, h('option', { value: '' }, t('top.goTownOpt')));
    for (const tw of towns) if (tw.slug !== this.slug) add(this.select, h('option', { value: tw.slug }, `${tw.name} (${tw.online})`));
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
  private input = h('input', { class: 'chat-input', maxLength: CHAT_MAX, placeholder: t('chat.placeholder'), autocomplete: 'off' }) as HTMLInputElement;
  private scope: Scope = 'town';
  private pop = h('div', { class: 'emote-pop hide' });

  constructor(private onSend: (text: string, scope: Scope) => void, private onEmote: (e: string) => void) {
    this.tabs = {
      town: h('button', { class: 'tab on', onclick: () => this.setScope('town') }, t('chat.town')),
      group: h('button', { class: 'tab', onclick: () => this.setScope('group') }, t('chat.nearby')),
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
        h('button', { class: 'icon-btn', title: t('chat.emote'), onclick: () => this.pop.classList.toggle('hide') }, '😊'),
        h('button', { class: 'btn small', onclick: () => this.submit() }, t('chat.send'))));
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
    const text = this.input.value.trim();
    if (!text) return;
    this.onSend(text.slice(0, CHAT_MAX), this.scope);
    this.input.value = '';
  }
  add(scope: Scope, name: string, text: string): void {
    const log = this.logs[scope];
    add(log, h('div', { class: 'msg' }, h('b', null, name), ': ', text));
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

  constructor(
    private myId: () => string,
    private act: (op: 'claim' | 'plant' | 'harvest', plot: string, item?: string) => void,
    private build?: { available: (plotId: string) => boolean; open: (p: PlotState) => void },
  ) {}

  open(p: PlotState): void {
    this.close();
    this.cur = p;
    this.box = modal(t(p.kind === 'lot' ? 'plot.lot' : 'plot.garden'), this.body, () => { this.box = null; this.cur = null; });
    void this.render();
  }
  update(p: PlotState): void { if (this.cur?.id === p.id && this.box) { this.cur = p; void this.render(); } }
  /** 盖房数据到了（build.json 或方块），开着的地块面板补上「盖房」按钮。 */
  refresh(): void { if (this.cur && this.box) void this.render(); }
  close(): void { this.box?.close(); this.box = null; this.cur = null; }

  private async render(): Promise<void> {
    const p = this.cur;
    if (!p) return;
    clear(this.body);
    const mine = p.owner === this.myId();
    const done = (op: 'claim' | 'plant' | 'harvest', item?: string) => { this.act(op, p.id, item); this.close(); };
    const kindName = t(p.kind === 'lot' ? 'plot.lot' : 'plot.garden');
    if (!p.owner) {
      const coin = plotCost(p.kind, 'coin');
      add(this.body, h('p', null, t('plot.forSaleInfo', { kind: kindName, price: coin?.qty ?? '' })), h('button', { class: 'btn', onclick: () => done('claim', 'coin') }, t('plot.buyCoin')));
      const list = h('div', { class: 'grid' });
      add(this.body, list);
      let inv: Inventory = {};
      try { inv = await fetchInventory(); } catch { return; } // 读不到背包就只留金币买
      if (this.cur?.id !== p.id) return;
      for (const [k, n] of Object.entries(inv)) {
        const c = k.startsWith('crop:') ? plotCost(p.kind, k) : null;
        if (c && n >= c.qty) add(list, h('button', { class: 'btn', onclick: () => done('claim', k) }, t('plot.buyWith', { qty: c.qty, item: itemLabel(k) })));
      }
    } else if (!mine) {
      add(this.body, h('p', null, t(p.kind === 'lot' ? 'plot.ownedLot' : 'plot.ownedGarden', { owner: p.ownerName ?? t('plot.someone') })));
      if (p.crop) add(this.body, h('p', null, t('plot.growing', { crop: `${CROPS[p.crop]?.emoji ?? ''} ${cropName(p.crop)}` })));
    } else if (p.kind === 'lot') {
      const canBuild = this.build?.available(p.id) ?? false;
      add(this.body, h('p', null, t(canBuild ? 'plot.yourLot' : 'plot.yourLotSoon')));
      if (canBuild) add(this.body, h('button', { class: 'btn', onclick: () => { this.close(); this.build?.open(p); } }, t('build.open')));
    } else if (!p.crop) {
      add(this.body, h('p', null, t('plot.yourEmpty')));
      const list = h('div', { class: 'grid' }, t('plot.loadingBag'));
      add(this.body, list);
      let inv: Inventory = {};
      try { inv = await fetchInventory(); } catch (e) { clear(list); add(list, String(e instanceof Error ? e.message : e)); return; }
      if (this.cur?.id !== p.id) return;
      clear(list);
      const seeds = Object.entries(inv).filter(([k, n]) => k.startsWith('seed:') && n > 0);
      if (!seeds.length) add(list, t('plot.noSeeds'));
      for (const [k, n] of seeds) add(list, h('button', { class: 'btn', onclick: () => done('plant', k) }, `${itemLabel(k)} ×${n}`));
    } else {
      const c = CROPS[p.crop];
      const now = Date.now();
      const ready = p.readyAt != null && now >= p.readyAt;
      const st = p.plantedAt != null && p.readyAt != null ? stageOf(p.plantedAt, p.readyAt, now) : 0;
      add(this.body, h('p', null, `${c?.emoji ?? '🌾'} ${cropName(p.crop)}  ${ready ? t('plot.ripe') : t('plot.stage', { n: st + 1 })}`));
      if (ready) add(this.body, h('button', { class: 'btn', onclick: () => done('harvest') }, t('plot.harvest')));
      else if (p.readyAt != null) add(this.body, h('p', { class: 'dim' }, t('plot.secsLeft', { n: Math.ceil((p.readyAt - now) / 1000) })));
    }
  }
}

// ───────────── 背包 ─────────────
let showBag: ((inv: Inventory) => void) | null = null;
let bagRev = 0;

/** 服务端 bag 事件：背包正开着就刷一行。 */
export function applyBag(inv: Inventory): void {
  bagRev++;
  showBag?.(inv);
}

export async function openBag(townSlug: () => string, buy: (item: string, qty: number) => void): Promise<void> {
  const body = h('div', { class: 'grid' }, t('bag.loading'));
  let render: (inv: Inventory) => void = () => {};
  modal(t('bag.title'), body, () => { if (showBag === render) showBag = null; });
  render = (inv: Inventory) => {
    clear(body);
    add(body, h('div', { class: 'item' }, itemLabel('coin'), h('b', null, `×${inv.coin ?? 0}`)));
    const slug = townSlug();
    add(body, h('h4', null, t('bag.seeds')));
    for (const crop of Object.values(CROPS)) {
      const id = `seed:${crop.id}`;
      const price = stationPrice(id, slug);
      if (price == null) continue;
      add(body, h('div', { class: 'item' },
        itemLabel(id),
        h('b', null, `×${inv[id] ?? 0}`),
        h('span', { class: 'dim' }, t('bag.unit', { price })),
        h('button', { class: 'btn small', onclick: () => buy(id, 1) }, t('bag.buy1')),
        h('button', { class: 'btn small', onclick: () => buy(id, 5) }, t('bag.buy5'))));
    }
    add(body, h('h4', null, t('bag.materials')));
    for (const mat of Object.values(MATERIALS)) {
      const price = materialPrice(mat.id, slug);
      if (price == null) continue;
      const special = MATERIAL_SPECIALTY[slug] === mat.id;
      add(body, h('div', { class: 'item' },
        itemLabel(mat.id),
        h('b', null, `×${inv[mat.id] ?? 0}`),
        h('span', { class: 'dim' }, t(special ? 'bag.unitSpecial' : 'bag.unit', { price })),
        h('button', { class: 'btn small', onclick: () => buy(mat.id, 1) }, t('bag.buy1')),
        h('button', { class: 'btn small', onclick: () => buy(mat.id, 10) }, t('bag.buy10'))));
    }
    const heldSeed = (k: string) => k.startsWith('seed:') && Object.hasOwn(SEED_PRICE, k.slice(5));
    const ents = Object.entries(inv).filter(([k]) => k !== 'coin' && !Object.hasOwn(MATERIALS, k) && !heldSeed(k));
    const holdingShop = Object.keys(MATERIALS).some((id) => (inv[id] ?? 0) > 0)
      || Object.keys(SEED_PRICE).some((id) => (inv[`seed:${id}`] ?? 0) > 0);
    if (!ents.length && !holdingShop) add(body, t('bag.empty'));
    for (const [k, n] of ents) {
      const price = sellPriceOf(k);
      const row = h('div', { class: 'item' }, itemLabel(k), h('b', null, `×${n}`));
      if (price !== null) {
        const sell = async (q: number) => {
          try {
            const r = await sellCrop(k, q);
            toast(t('bag.sold', { item: itemLabel(k), qty: r.qty, coins: r.coins }));
            render(r.inventory);
          } catch (e) { toast(e instanceof Error ? e.message : String(e)); }
        };
        add(row,
          h('button', { class: 'btn small', onclick: () => void sell(1) }, t('bag.sell1', { price })),
          h('button', { class: 'btn small', onclick: () => void sell(Math.min(n, 999)) }, t('bag.sellAll', { total: Math.min(n, 999) * price })));
      }
      add(body, row);
    }
  };
  showBag = render;
  const seen = bagRev;
  try {
    const inv = await fetchInventory();
    if (seen === bagRev && showBag === render) render(inv);
  } catch (e) {
    // bag 事件已经画出正确的背包时，读取失败不要拿错误文字盖掉它（#21 评审）
    if (seen !== bagRev || showBag !== render) return;
    clear(body); add(body, String(e instanceof Error ? e.message : e));
  }
}

// ───────────── 集市 ─────────────
export function openMarket(myId: string): void {
  const list = h('div', { class: 'offers' }, t('bag.loading'));
  const itemOpts = (ids: string[]) => ids.map((id) => h('option', { value: id }, itemLabel(id)));
  const giveSel = h('select', null) as HTMLSelectElement;
  const wantSel = h('select', null, ...itemOpts(Object.keys(ITEM_NAMES))) as HTMLSelectElement;
  const giveQty = h('input', { type: 'number', min: 1, value: '1', class: 'qty' }) as HTMLInputElement;
  const wantQty = h('input', { type: 'number', min: 1, value: '1', class: 'qty' }) as HTMLInputElement;
  const body = h('div', null, list,
    h('h4', null, t('market.post')),
    h('div', { class: 'row wrap' }, t('market.give'), giveSel, giveQty, t('market.for'), wantSel, wantQty,
      h('button', { class: 'btn small', onclick: () => void post() }, t('market.postBtn'))));
  modal(t('market.title'), body);

  const reload = async () => {
    try {
      const offers = await fetchMarket();
      clear(list);
      if (!offers.length) add(list, t('market.none'));
      for (const o of offers) {
        const mine = o.uid === myId;
        add(list, h('div', { class: 'offer' },
          h('span', null, `${itemLabel(o.give)} ×${o.giveQty}  ⇄  ${itemLabel(o.want)} ×${o.wantQty}`),
          h('button', { class: 'btn small', onclick: () => void act(mine ? 'cancel' : 'take', o.id) }, mine ? t('market.cancel') : t('market.take'))));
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
    try { await api(`/api/market/offers/${encodeURIComponent(id)}/${op}`, { method: 'POST' }); toast(op === 'take' ? t('market.dealt') : t('market.cancelled')); }
    catch (e) { toast(e instanceof Error ? e.message : String(e)); }
    void reload(); void refreshGive();
  };
  const post = async () => {
    const gq = Math.floor(Number(giveQty.value)), wq = Math.floor(Number(wantQty.value));
    if (!giveSel.value || !(gq > 0) || !(wq > 0)) { toast(t('market.fill')); return; }
    try {
      await api('/api/market/offers', { method: 'POST', body: { give: giveSel.value, giveQty: gq, want: wantSel.value, wantQty: wq } });
      toast(t('market.posted'));
    } catch (e) { toast(e instanceof Error ? e.message : String(e)); }
    void reload(); void refreshGive();
  };
  void reload(); void refreshGive();
}
