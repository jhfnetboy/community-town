// 「附近的人」面板 + WebRTC P2P mesh（原生 RTCPeerConnection，信令走服务端 sig）。
// 默认不开摄像头/麦克风；用户点按钮才 getUserMedia。使用 perfect negotiation 处理同时协商；
// id 字典序较小的一方在建立连接时先发 offer（挂 recvonly 收发器触发协商）。
import { h, clear, add, del } from './dom';
import { t } from './i18n';

const ICE: RTCConfiguration = { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] };

interface Member { id: string; name: string }
type Kind = 'audio' | 'video';

class Peer {
  pc: RTCPeerConnection;
  stream = new MediaStream();
  tile: HTMLElement;
  video: HTMLVideoElement;
  private polite: boolean;
  private makingOffer = false;
  private ignoreOffer = false;

  constructor(private id: string, name: string, selfId: string, private send: (to: string, d: unknown) => void) {
    this.polite = selfId > id;
    this.pc = new RTCPeerConnection(ICE);
    this.video = h('video', { autoplay: true, playsInline: true, class: 'hide' });
    this.tile = h('div', { class: 'tile' }, this.video, h('span', { class: 'tile-name' }, name));
    this.video.srcObject = this.stream;

    this.pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        await this.pc.setLocalDescription();
        const d = this.pc.localDescription;
        if (d) this.send(this.id, { desc: { type: d.type, sdp: d.sdp } });
      } catch (e) { console.warn('negotiation', e); } finally { this.makingOffer = false; }
    };
    this.pc.onicecandidate = (ev) => { if (ev.candidate) this.send(this.id, { candidate: ev.candidate.toJSON() }); };
    this.pc.ontrack = (ev) => {
      const t = ev.track;
      this.stream.addTrack(t);
      if (t.kind === 'video') {
        const upd = () => this.video.classList.toggle('hide', t.muted || t.readyState === 'ended');
        t.onmute = upd; t.onunmute = upd; t.onended = upd; upd();
      }
      void this.video.play().catch(() => { /* 自动播放被拦：等用户交互 */ });
    };
    if (selfId < id) { // 较小的一方发起
      this.pc.addTransceiver('audio', { direction: 'recvonly' });
      this.pc.addTransceiver('video', { direction: 'recvonly' });
    }
  }

  async handle(data: unknown): Promise<void> {
    const d = data as { desc?: { type?: string; sdp?: string }; candidate?: RTCIceCandidateInit } | null;
    if (!d || typeof d !== 'object') return;
    try {
      if (d.desc && (d.desc.type === 'offer' || d.desc.type === 'answer') && typeof d.desc.sdp === 'string') {
        const collision = d.desc.type === 'offer' && (this.makingOffer || this.pc.signalingState !== 'stable');
        this.ignoreOffer = !this.polite && collision;
        if (this.ignoreOffer) return;
        await this.pc.setRemoteDescription({ type: d.desc.type, sdp: d.desc.sdp });
        if (d.desc.type === 'offer') {
          await this.pc.setLocalDescription();
          const l = this.pc.localDescription;
          if (l) this.send(this.id, { desc: { type: l.type, sdp: l.sdp } });
        }
      } else if (d.candidate && typeof d.candidate === 'object') {
        try { await this.pc.addIceCandidate(d.candidate); } catch (e) { if (!this.ignoreOffer) throw e; }
      }
    } catch (e) { console.warn('signal', e); }
  }

  /** 把本地轨道挂上；有同类收发器就 replaceTrack，否则 addTrack（触发重新协商） */
  async attach(track: MediaStreamTrack, stream: MediaStream): Promise<void> {
    const tr = this.pc.getTransceivers().find((t) => t.receiver.track.kind === track.kind && !t.sender.track);
    if (tr) {
      await tr.sender.replaceTrack(track);
      if (tr.direction === 'recvonly') tr.direction = 'sendrecv';
    } else this.pc.addTrack(track, stream);
  }
  async detach(kind: Kind): Promise<void> {
    for (const s of this.pc.getSenders()) if (s.track?.kind === kind) await s.replaceTrack(null);
  }
  close(): void { this.pc.onnegotiationneeded = null; this.pc.ontrack = null; this.pc.onicecandidate = null; this.pc.close(); del(this.tile); }
}

export class NearbyPanel {
  readonly el: HTMLElement;
  private list = h('div', { class: 'tiles' });
  private micBtn = h('button', { class: 'btn small', onclick: () => void this.toggle('audio') }, t('rtc.micOn'));
  private camBtn = h('button', { class: 'btn small', onclick: () => void this.toggle('video') }, t('rtc.camOn'));
  private selfTile: HTMLElement | null = null;
  private peers = new Map<string, Peer>();
  private members: Member[] = [];
  private local: Partial<Record<Kind, MediaStreamTrack>> = {};
  private localStream = new MediaStream();

  constructor(private selfId: () => string, private send: (to: string, d: unknown) => void, private onError: (msg: string) => void) {
    this.el = h('div', { class: 'nearby hide' },
      h('div', { class: 'nearby-head' }, h('b', null, t('rtc.title'))),
      this.names, this.list,
      h('div', { class: 'row' }, this.micBtn, this.camBtn));
  }
  private names = h('div', { class: 'nearby-names' });

  setGroup(members: Member[]): void {
    const self = this.selfId();
    const others = members.filter((m) => m.id !== self);
    this.members = others;
    if (!others.length) { this.closeAll(); return; }
    const ids = new Set(others.map((m) => m.id));
    for (const [id, p] of this.peers) if (!ids.has(id)) { p.close(); this.peers.delete(id); }
    for (const m of others) if (!this.peers.has(m.id)) this.addPeer(m);
    this.renderNames();
    this.el.classList.remove('hide');
  }

  private addPeer(m: Member): Peer {
    const p = new Peer(m.id, m.name, this.selfId(), this.send);
    this.peers.set(m.id, p);
    add(this.list, p.tile);
    for (const k of ['audio', 'video'] as Kind[]) { const t = this.local[k]; if (t) void p.attach(t, this.localStream); }
    return p;
  }

  private renderNames(): void {
    clear(this.names);
    for (const m of this.members) add(this.names, h('span', { class: 'chip' }, '🧑 ', m.name));
  }

  onSignal(from: string, data: unknown): void {
    if (!this.members.some((m) => m.id === from)) return; // 只接受同组成员
    const m = this.members.find((x) => x.id === from)!;
    void (this.peers.get(from) ?? this.addPeer(m)).handle(data);
  }

  private async toggle(kind: Kind): Promise<void> {
    const cur = this.local[kind];
    if (cur) { this.stopKind(kind); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia(kind === 'audio' ? { audio: true } : { video: true });
      const t = s.getTracks()[0];
      if (!t) return;
      this.local[kind] = t;
      this.localStream.addTrack(t);
      for (const p of this.peers.values()) void p.attach(t, this.localStream);
      if (kind === 'video') this.showSelf();
      this.refreshButtons();
    } catch (e) {
      this.onError(t(kind === 'audio' ? 'rtc.errMic' : 'rtc.errCam', { msg: e instanceof Error ? e.message : String(e) }));
    }
  }

  private stopKind(kind: Kind): void {
    const t = this.local[kind];
    if (!t) return;
    t.stop(); this.localStream.removeTrack(t); delete this.local[kind];
    for (const p of this.peers.values()) void p.detach(kind);
    if (kind === 'video') { del(this.selfTile); this.selfTile = null; }
    this.refreshButtons();
  }

  private showSelf(): void {
    const v = h('video', { autoplay: true, muted: true, playsInline: true });
    v.srcObject = new MediaStream(this.local.video ? [this.local.video] : []);
    this.selfTile = h('div', { class: 'tile' }, v, h('span', { class: 'tile-name' }, t('common.me')));
    this.list.insertBefore(this.selfTile, this.list.firstChild);
  }

  private refreshButtons(): void {
    this.micBtn.textContent = t(this.local.audio ? 'rtc.micOff' : 'rtc.micOn');
    this.camBtn.textContent = t(this.local.video ? 'rtc.camOff' : 'rtc.camOn');
  }

  /** 离组 / 换镇 / 断线：关连接、关视频，并释放本地设备 */
  closeAll(): void {
    for (const p of this.peers.values()) p.close();
    this.peers.clear();
    this.members = [];
    this.stopKind('audio'); this.stopKind('video');
    this.localStream = new MediaStream();
    clear(this.list);
    this.selfTile = null;
    this.el.classList.add('hide');
  }
}
