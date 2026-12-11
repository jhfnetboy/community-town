// 游戏页控制器：串起 Phaser 场景、WebSocket、聊天/面板/音视频。
import Phaser from 'phaser';
import type { ClientMsg, Dir, Ev, PlotState, ServerMsg } from '../../shared/protocol';
import { SLUG_RE } from '../../shared/protocol';
import { parseTmj, cellCenter, type Tmj } from '../../shared/tmj';
import type { ExitTarget } from '../../shared/exits';
import { clearSession, fetchAccount, fetchTowns, type Stored, type TownItem } from './api';
import { h, toast, add, del } from './dom';
import { t } from './i18n';
import { Net } from './net';
import { NearbyPanel } from './rtc';
import { ChatPanel, PlotPanel, TopBar, applyBag, openBag, openMarket } from './panels';
import { BuildPanel } from './buildpanel';
import { TownScene, type SceneHost } from './scene';
import { isTyping } from './dom';
import { LiveLayer } from './live/layer';
import { hasWebGL, loadLiveData, loadTownView, saveMode, savedMode } from './live/loader';

export interface GameOpts { slug: string; entry: string | null; offline: boolean; session: Stored | null }

const OFFLINE_MAP = '/maps/little-town/town.tmj';

export class GameApp implements SceneHost {
  private net: Net;
  private scene: TownScene | null = null;
  private towns: TownItem[] = [];
  private slug: string;
  private myId: string;
  private banner = h('div', { class: 'banner hide' });
  private hint = h('div', { class: 'hint hide' });
  private top: TopBar;
  private chat: ChatPanel;
  private plotPanel: PlotPanel;
  private buildPanel: BuildPanel;
  private buildWatch = new Set<() => void>();
  private nearby: NearbyPanel;
  private inGroup = false;
  private sceneReady: (() => void) | null = null;
  // 3D 视图：当前小镇的 live.json 地址、已建好的层、异步加载的代数（用来丢弃过期的加载）
  private liveUrl: string | null = null;
  private layer: LiveLayer | null = null;
  private layerUrl: string | null = null;
  private liveGen = 0;
  private liveHost = h('div', { id: 'live-host' });
  private rotBtns: HTMLElement[] = [];

  constructor(private root: HTMLElement, private opts: GameOpts) {
    this.slug = opts.slug;
    this.myId = opts.session?.user.id ?? 'me';
    const name = opts.session?.user.name ?? t('common.guest');

    this.net = new Net({
      onMsg: (m) => this.onServer(m),
      onStatus: (s, n) => {
        if (s === 'open') this.setBanner(null);
        else this.setBanner(s === 'retry' ? t('game.retry', { n }) : t('game.connecting'));
      },
      onFatal: (code, msg) => {
        if (/auth|token|unauth/i.test(code)) { clearSession(); this.setBanner(t('game.authExpired'), true); return; }
        this.setBanner(`${msg || code}`, true);
      },
    });
    this.top = new TopBar((s) => this.switchTown({ slug: s, entry: null }), () => void openBag(() => this.slug, (item, qty) => this.send({ t: 'buy', item, qty })), () => openMarket(this.myId), name);
    if (!opts.offline) void fetchAccount().then((a) => { this.top.setAdmin(a.admin); this.top.setLinked(a.linked); });
    this.chat = new ChatPanel(
      (text, scope) => { this.send({ t: 'chat', text, scope }); },
      (e) => { this.send({ t: 'emote', e }); this.scene?.showMyEmote(e); });
    this.buildPanel = new BuildPanel(
      (id) => this.scene?.lotCols(id) ?? null,
      (id) => this.scene?.blocksOf(id) ?? [],
      (m) => this.send(m),
      (fn) => { this.buildWatch.add(fn); return () => { this.buildWatch.delete(fn); }; },
    );
    this.plotPanel = new PlotPanel(
      () => this.myId,
      (op, plot, item) => this.send({ t: 'plot', op, plot, ...(item ? { item } : {}) }),
      { available: (id) => this.scene?.lotBuildable(id) ?? false, open: (p) => this.buildPanel.open(p) },
    );
    this.nearby = new NearbyPanel(() => this.myId, (to, data) => this.send({ t: 'sig', to, data }), (m) => toast(m));

    const gameDiv = h('div', { id: 'game' });
    const zoomBox = h('div', { class: 'zoom' },
      zoomBtn(t('game.zoomIn'), '+', () => this.zoom(1.25)), zoomBtn(t('game.zoomOut'), '−', () => this.zoom(0.8)));
    // 旋转按钮只在 3D 下出现
    this.rotBtns = [
      zoomBtn(t('game.rotL'), '⟲', () => this.layer?.rotate(-1)),
      zoomBtn(t('game.rotR'), '⟳', () => this.layer?.rotate(1)),
    ];
    for (const b of this.rotBtns) b.classList.add('hide');
    add(zoomBox, ...this.rotBtns);
    add(root, gameDiv, this.liveHost, this.top.el, this.chat.el, this.nearby.el, this.banner, this.hint, zoomBox);
    this.hint.addEventListener('click', () => this.scene?.interact());

    const ready = new Promise<void>((res) => { this.sceneReady = res; });
    const game = new Phaser.Game({
      type: Phaser.AUTO, parent: gameDiv, backgroundColor: '#efe6d6',
      scale: { mode: Phaser.Scale.RESIZE, width: '100%', height: '100%' },
      render: { roundPixels: true, antialias: true },
      scene: [TownScene],
      callbacks: { preBoot: (g) => g.registry.set('host', this) },
    });
    void ready.then(() => {
      this.scene = game.scene.getScene('town') as TownScene;
      this.top.setTown(this.slug, this.towns);
      void this.refreshTowns();
      setInterval(() => void this.refreshTowns(), 15_000);
      if (opts.offline) void this.startOffline();
      else this.net.connect(this.slug, opts.session!.token, opts.entry);
    });
    window.addEventListener('popstate', () => location.reload());
  }

  // ───── SceneHost ─────
  ready(): void { this.sceneReady?.(); }
  liveAvailable(url: string | null): void {
    this.liveUrl = url;
    if (!url) { this.disable3D(); return; }
    // 小城镇默认 3D；用户选过 2D、本次会话里 3D 已经失败过（不支持 WebGL / 太卡）就留在 2D
    if (savedMode() !== '2d' && !this.liveFailed()) void this.enable3D(url);
    else this.refreshLiveUi();
  }
  send(m: ClientMsg): void { this.net.send(m); }
  typing(): boolean { return isTyping(); }
  notice(text: string): void { toast(text); }
  focusChat(): void { this.chat.focus(); }
  exit(t: ExitTarget): void { this.switchTown(t); }
  openPlot(p: PlotState): void { this.plotPanel.open(p); }
  blocksChanged(): void {
    this.plotPanel.refresh();
    for (const fn of this.buildWatch) fn();
  }
  hintAt(x: number, y: number): void {
    // 贴着屏幕边时收进来：上面留出顶栏（提示框底边至少在 96px），左右各留半个提示宽
    const half = this.hint.offsetWidth / 2 + 8;
    const cx = Math.min(Math.max(x, half), window.innerWidth - half);
    this.hint.style.left = `${Math.round(cx)}px`;
    this.hint.style.top = `${Math.round(Math.max(y, 96))}px`;
  }
  zoom(factor: number): void { this.scene?.zoomBy(factor); }
  plotHint(p: PlotState | null): void {
    if (!p) { this.hint.classList.add('hide'); return; }
    const mine = p.owner === this.myId;
    this.hint.textContent = !p.owner ? t('hint.sale') : mine ? (p.kind === 'lot' ? t('hint.myLot') : t('hint.myGarden')) : t('hint.view');
    this.hint.classList.remove('hide');
  }

  // ───── 流程 ─────
  // ───── 3D 视图 ─────
  private liveFailed(): boolean { try { return sessionStorage.getItem('ct.live.fail') === '1'; } catch { return false; } }
  private setLiveFailed(v: boolean): void { try { if (v) sessionStorage.setItem('ct.live.fail', '1'); else sessionStorage.removeItem('ct.live.fail'); } catch { /* 存不了就算了 */ } }

  private refreshLiveUi(): void {
    this.top.setViewToggle(this.liveUrl ? (this.layer ? '3d' : '2d') : null, (m) => this.pickMode(m));
    for (const b of this.rotBtns) b.classList.toggle('hide', !this.layer);
  }

  private pickMode(m: '2d' | '3d'): void {
    saveMode(m);
    if (m === '2d') { this.disable3D(); return; }
    this.setLiveFailed(false);
    if (this.liveUrl) void this.enable3D(this.liveUrl, true);
  }

  private async enable3D(url: string, explicit = false): Promise<void> {
    if (this.layer && this.layerUrl === url) { this.refreshLiveUi(); return; }
    const gen = ++this.liveGen;
    try {
      if (!hasWebGL()) throw new Error(t('game.noWebgl'));
      const [data, mod] = await Promise.all([loadLiveData(url), loadTownView()]);
      if (gen !== this.liveGen || !this.scene) return; // 期间用户切了 2D 或换了小镇
      this.dropLayer();
      const layer = new LiveLayer(this.liveHost, data, mod, {
        onTap: (x, y) => this.scene?.liveClick(x, y),
        onSlow: (fps) => { this.setLiveFailed(true); this.disable3D(); toast(t('game.tooSlow', { fps: Math.round(fps) })); },
      });
      this.layer = layer; this.layerUrl = url;
      this.scene.setLive(layer);
    } catch (e) {
      if (gen !== this.liveGen) return;
      this.setLiveFailed(true);
      { const msg = e instanceof Error ? e.message : String(e); toast(explicit ? msg : t('game.no3d', { msg })); };
    }
    this.refreshLiveUi();
  }

  private dropLayer(): void {
    const l = this.layer;
    this.layer = null; this.layerUrl = null;
    if (!l) return;
    this.scene?.setLive(null); // 先让场景放手，再销毁层
    l.destroy();
  }

  private disable3D(): void {
    this.liveGen++;
    this.dropLayer();
    this.refreshLiveUi();
  }

  private setBanner(text: string | null, retry = false): void {
    this.banner.classList.toggle('hide', !text);
    this.banner.textContent = text ?? '';
    if (text && retry) add(this.banner, ' ', h('button', { class: 'btn small', onclick: () => location.reload() }, t('common.refresh')));
  }

  private async refreshTowns(): Promise<void> {
    try {
      this.towns = await fetchTowns();
      this.top.setTown(this.slug, this.towns);
      const t = this.towns.find((x) => x.slug === this.slug);
      if (t) this.top.setOnline(t.online);
    } catch { /* 列表拿不到不影响游戏 */ }
  }

  private switchTown(dest: ExitTarget): void {
    if (!SLUG_RE.test(dest.slug)) return;
    this.net.close();
    this.nearby.closeAll();
    this.plotPanel.close();
    this.buildPanel.close();
    this.scene?.clearWorld();
    this.slug = dest.slug;
    history.pushState(null, '', `/t/${dest.slug}${dest.entry ? '#' + encodeURIComponent(dest.entry) : ''}`);
    this.top.setTown(dest.slug, this.towns);
    this.setBanner(t('game.going'));
    if (this.opts.offline) { toast(t('game.offlineNoSwitch')); return; }
    this.net.connect(dest.slug, this.opts.session!.token, dest.entry);
  }

  private onServer(m: ServerMsg): void {
    if (m.t === 'welcome') {
      this.myId = m.you.id;
      this.slug = m.slug;
      this.top.setTown(m.slug, this.towns);
      this.top.setOnline(m.online);
      this.nearby.closeAll();
      this.inGroup = false;
      void this.scene?.loadTown({ slug: m.slug, mapUrl: m.mapUrl, you: m.you, spawn: m.spawn, plots: m.plots, blocks: m.blocks });
      return;
    }
    if (m.t === 'b') this.handleEvents(m.e);
  }

  private handleEvents(evs: Ev[]): void {
    this.scene?.applyEvents(evs);
    for (const e of evs) {
      switch (e.k) {
        case 'g':
          this.inGroup = !!e.gid;
          if (e.gid) this.nearby.setGroup(e.members); else this.nearby.closeAll();
          break;
        case 'c': this.chat.add(e.scope, e.name, e.text); break;
        case 's': this.nearby.onSignal(e.from, e.data); break;
        case 'n': toast(e.text); break;
        case 'bag': applyBag(e.inventory); this.buildPanel.setInventory(e.inventory); break;
        case 'p': this.plotPanel.update(e.plot); break;
        default: break;
      }
    }
  }

  /** 离线调试：不连 WebSocket，直接加载本地地图，用地图里的地块 */
  private async startOffline(): Promise<void> {
    this.setBanner(null);
    try {
      const json = (await (await fetch(OFFLINE_MAP)).json()) as Tmj;
      const pm = parseTmj(json);
      const entry = (this.opts.entry && pm.entries.get(this.opts.entry)) || [...pm.entries.values()].find((c) => c.length)
        || [pm.cols * Math.floor(pm.rows / 2) + Math.floor(pm.cols / 2)];
      const c = cellCenter(pm, entry[0]!);
      const plots: PlotState[] = pm.plots.map((p) => ({ id: p.id, x: p.rect.x, y: p.rect.y, w: p.rect.w, h: p.rect.h, kind: p.kind, owner: null, ownerName: null, crop: null, plantedAt: null, readyAt: null }));
      this.top.setOnline(1);
      void this.scene?.loadTown({ slug: this.slug, mapUrl: OFFLINE_MAP, you: { id: this.myId, name: this.opts.session?.user.name ?? t('common.guest'), skin: this.opts.session?.user.skin ?? 'boy' }, spawn: { x: c.x, y: c.y - 8, d: 0 as Dir }, plots });
    } catch (e) { toast(t('game.offlineMapFail', { msg: e instanceof Error ? e.message : String(e) })); }
  }
}

/** 缩放按钮：不抢焦点。否则点过之后按空格（认领地块）会被浏览器当成再点一次按钮。 */
function zoomBtn(label: string, text: string, act: () => void): HTMLButtonElement {
  return h('button', {
    class: 'zbtn', title: label, 'aria-label': label, tabIndex: -1,
    onmousedown: (e: Event) => e.preventDefault(),
    onclick: (e: Event) => { (e.currentTarget as HTMLElement).blur(); act(); },
  }, text);
}
