// 游戏页控制器：串起 Phaser 场景、WebSocket、聊天/面板/音视频。
import Phaser from 'phaser';
import type { ClientMsg, Dir, Ev, PlotState, ServerMsg } from '../../shared/protocol';
import { SLUG_RE } from '../../shared/protocol';
import { parseTmj, cellCenter, type Tmj } from '../../shared/tmj';
import type { ExitTarget } from '../../shared/exits';
import { clearSession, fetchTowns, type Stored, type TownItem } from './api';
import { h, toast, add, del } from './dom';
import { Net } from './net';
import { NearbyPanel } from './rtc';
import { ChatPanel, PlotPanel, TopBar, openBag, openMarket } from './panels';
import { TownScene, type SceneHost } from './scene';
import { isTyping } from './dom';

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
  private nearby: NearbyPanel;
  private inGroup = false;
  private sceneReady: (() => void) | null = null;

  constructor(private root: HTMLElement, private opts: GameOpts) {
    this.slug = opts.slug;
    this.myId = opts.session?.user.id ?? 'me';
    const name = opts.session?.user.name ?? '游客';

    this.net = new Net({
      onMsg: (m) => this.onServer(m),
      onStatus: (s, n) => {
        if (s === 'open') this.setBanner(null);
        else this.setBanner(s === 'retry' ? `连接断开，正在重连（第 ${n} 次）…` : '正在连接…');
      },
      onFatal: (code, msg) => {
        if (/auth|token|unauth/i.test(code)) { clearSession(); this.setBanner('登录已失效，请刷新页面重新起名', true); return; }
        this.setBanner(`${msg || code}`, true);
      },
    });
    this.top = new TopBar((s) => this.switchTown({ slug: s, entry: null }), () => void openBag(), () => openMarket(this.myId), name);
    this.chat = new ChatPanel(
      (text, scope) => { this.send({ t: 'chat', text, scope }); },
      (e) => { this.send({ t: 'emote', e }); this.scene?.showMyEmote(e); });
    this.plotPanel = new PlotPanel(() => this.myId, (op, plot, item) => this.send({ t: 'plot', op, plot, ...(item ? { item } : {}) }));
    this.nearby = new NearbyPanel(() => this.myId, (to, data) => this.send({ t: 'sig', to, data }), (m) => toast(m));

    const gameDiv = h('div', { id: 'game' });
    const zoomBox = h('div', { class: 'zoom' },
      zoomBtn('放大', '+', () => this.zoom(1.25)), zoomBtn('缩小', '−', () => this.zoom(0.8)));
    add(root, gameDiv, this.top.el, this.chat.el, this.nearby.el, this.banner, this.hint, zoomBox);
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
  send(m: ClientMsg): void { this.net.send(m); }
  typing(): boolean { return isTyping(); }
  notice(text: string): void { toast(text); }
  focusChat(): void { this.chat.focus(); }
  exit(t: ExitTarget): void { this.switchTown(t); }
  openPlot(p: PlotState): void { this.plotPanel.open(p); }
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
    this.hint.textContent = !p.owner ? '空地：按空格认领' : mine ? '你的菜地：按空格操作' : '按空格查看';
    this.hint.classList.remove('hide');
  }

  // ───── 流程 ─────
  private setBanner(text: string | null, retry = false): void {
    this.banner.classList.toggle('hide', !text);
    this.banner.textContent = text ?? '';
    if (text && retry) add(this.banner, ' ', h('button', { class: 'btn small', onclick: () => location.reload() }, '刷新'));
  }

  private async refreshTowns(): Promise<void> {
    try {
      this.towns = await fetchTowns();
      this.top.setTown(this.slug, this.towns);
      const t = this.towns.find((x) => x.slug === this.slug);
      if (t) this.top.setOnline(t.online);
    } catch { /* 列表拿不到不影响游戏 */ }
  }

  private switchTown(t: ExitTarget): void {
    if (!SLUG_RE.test(t.slug)) return;
    this.net.close();
    this.nearby.closeAll();
    this.plotPanel.close();
    this.scene?.clearWorld();
    this.slug = t.slug;
    history.pushState(null, '', `/t/${t.slug}${t.entry ? '#' + encodeURIComponent(t.entry) : ''}`);
    this.top.setTown(t.slug, this.towns);
    this.setBanner('正在前往新的小镇…');
    if (this.opts.offline) { toast('离线调试模式：不切换小镇'); return; }
    this.net.connect(t.slug, this.opts.session!.token, t.entry);
  }

  private onServer(m: ServerMsg): void {
    if (m.t === 'welcome') {
      this.myId = m.you.id;
      this.slug = m.slug;
      this.top.setTown(m.slug, this.towns);
      this.top.setOnline(m.online);
      this.nearby.closeAll();
      this.inGroup = false;
      void this.scene?.loadTown({ slug: m.slug, mapUrl: m.mapUrl, you: m.you, spawn: m.spawn, plots: m.plots });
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
      void this.scene?.loadTown({ slug: this.slug, mapUrl: OFFLINE_MAP, you: { id: this.myId, name: this.opts.session?.user.name ?? '游客', skin: this.opts.session?.user.skin ?? 'boy' }, spawn: { x: c.x, y: c.y - 8, d: 0 as Dir }, plots });
    } catch (e) { toast(`离线地图加载失败：${e instanceof Error ? e.message : String(e)}`); }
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
