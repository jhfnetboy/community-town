// 盖房面板：顶视格子、建材、放和拆。文字都走 t()。
import { BUILD_COST, BUILD_KINDS, cellKey, type BuildBlock } from '../../shared/build';
import type { ClientMsg, PlotState } from '../../shared/protocol';
import { fetchInventory, itemLabel, type Inventory } from './api';
import { layoutLot, type LotColumn } from './buildlogic';
import { add, clear, h, modal, toast } from './dom';
import { hasKey, t } from './i18n';

const kindName = (kind: string): string => (hasKey(`build.kind.${kind}`) ? t(`build.kind.${kind}`) : kind);

export class BuildPanel {
  private box: { close: () => void } | null = null;
  private body = h('div', { class: 'plot-body' });
  private plot: PlotState | null = null;
  private mode: 'place' | 'erase' = 'place';
  private kind = BUILD_KINDS[0] ?? 'house';
  private style = 0;
  private inv: Inventory = {};
  private invLoaded = false;
  /** 自己发过盖 / 拆：下次方块变化时重读背包（扣退建材不会推 bag 事件）。别人的方块不触发读取。 */
  private mine = false;
  private unsub: (() => void) | null = null;
  private gen = 0;

  constructor(
    private colsOf: (plotId: string) => [number, number, number][] | null,
    private blocksOf: (plotId: string) => BuildBlock[],
    private send: (m: ClientMsg) => void,
    private listen: (fn: () => void) => () => void,
  ) {}

  open(p: PlotState): void {
    this.close();
    this.plot = p;
    this.mode = 'place';
    this.invLoaded = false;
    this.box = modal(t('build.title'), this.body, () => this.closed());
    // 自己放 / 拆会扣退建材，方块变了就重读背包；别人的方块只重画，不发请求（#26 N1）
    this.unsub = this.listen(() => { if (!this.box) return; if (this.mine) { this.mine = false; this.invLoaded = false; } void this.render(); });
    void this.render();
  }
  close(): void { this.box?.close(); }
  /** 背包变了（bag 事件）。面板开着就重画花费。 */
  setInventory(inv: Inventory): void {
    this.inv = inv;
    this.invLoaded = true;
    if (this.box) void this.render();
  }
  private closed(): void { this.unsub?.(); this.unsub = null; this.box = null; this.plot = null; }

  private async render(): Promise<void> {
    const p = this.plot;
    if (!p || !this.box) return;
    const gen = ++this.gen;
    if (!this.invLoaded) {
      try { this.inv = await fetchInventory(); } catch { /* 读不到就按空背包显示 */ }
      this.invLoaded = true;
      if (gen !== this.gen || this.plot?.id !== p.id) return;
    }
    const cols = this.colsOf(p.id);
    const blocks = this.blocksOf(p.id);
    clear(this.body);
    add(this.body, h('div', { class: 'row' },
      modeBtn(t('build.place'), this.mode === 'place', () => { this.mode = 'place'; void this.render(); }),
      modeBtn(t('build.erase'), this.mode === 'erase', () => { this.mode = 'erase'; void this.render(); })));
    const lay = cols ? layoutLot(cols, blocks) : null;
    if (!lay) { add(this.body, h('p', null, t('build.noCols'))); return; }
    const grid = h('div', { class: 'build-grid' });
    grid.style.gridTemplateColumns = `repeat(${lay.nx}, minmax(0, 1fr))`;
    for (const row of lay.grid) for (const cell of row) add(grid, cell ? this.cellBtn(p, cell) : h('span', { class: 'build-cell gap' }));
    add(this.body, grid);
    if (this.mode !== 'place') return;
    const kinds = h('div', { class: 'build-kinds' });
    for (const k of BUILD_KINDS) {
      const cost = Object.entries(BUILD_COST[k] ?? {}).map(([item, qty]) => t('build.costLine', { item: itemLabel(item), qty, have: this.inv[item] ?? 0 })).join(' · ');
      add(kinds, h('button', {
        class: `btn small${k === this.kind ? '' : ' ghost'}`,
        onclick: () => { this.kind = k; void this.render(); },
      }, `${kindName(k)}  ${cost}`));
    }
    add(this.body, kinds);
    if (this.kind !== 'house') return;
    const sel = h('select', { class: 'build-style', onchange: (e: Event) => { this.style = Number((e.target as HTMLSelectElement).value); } }) as HTMLSelectElement;
    add(sel, h('option', { value: '0' }, t('build.styleRandom')));
    for (let i = 1; i <= 6; i++) add(sel, h('option', { value: String(i) }, t(`build.style.${i}`)));
    sel.value = String(this.style);
    add(this.body, h('label', { class: 'row' }, t('build.style'), sel));
  }

  private cellBtn(p: PlotState, cell: LotColumn): HTMLButtonElement {
    const label = cell.top ? t('build.layers', { n: cell.layers, kind: kindName(cell.top.kind) }) : t('build.empty');
    return h('button', { class: 'build-cell', onclick: () => this.onCell(p, cell) }, label);
  }

  private onCell(p: PlotState, cell: LotColumn): void {
    if (this.mode === 'erase') {
      if (!cell.top) { toast(t('build.nothing')); return; }
      this.mine = true;
      this.send({ t: 'build', op: 'erase', plot: p.id, cell: cell.top.cell });
      return;
    }
    if (!cell.place.ok) { toast(t(cell.place.reason === 'full' ? 'build.full' : 'build.nosupport')); return; }
    this.mine = true;
    this.send({
      t: 'build', op: 'place', plot: p.id, cell: cellKey(cell.x, cell.place.y, cell.z),
      kind: this.kind, rot: 0, style: this.kind === 'house' ? this.style : 0,
    });
  }
}

function modeBtn(text: string, on: boolean, act: () => void): HTMLButtonElement {
  return h('button', { class: `btn small${on ? '' : ' ghost'}`, onclick: act }, text);
}
