// WebSocket 连接：断线指数退避重连；心跳每 25 秒发恰好 {"t":"ping"}，忽略 pong 等未知消息。
import { wsPath, type ClientMsg, type ServerMsg } from '../../shared/protocol';

export interface NetHandlers {
  onMsg(m: ServerMsg): void;
  /** 状态变化：open / connecting / retry（带第几次重试） */
  onStatus(s: 'connecting' | 'open' | 'retry', retry: number): void;
  /** 服务端发来 err（随后会断开；此时不再自动重连） */
  onFatal(code: string, msg: string): void;
}

export class Net {
  private ws: WebSocket | null = null;
  private gen = 0;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  private slug = '';
  private token = '';
  private entry: string | null = null;
  private stopped = true;

  constructor(private h: NetHandlers) {}

  connect(slug: string, token: string, entry: string | null): void {
    this.close();
    this.slug = slug; this.token = token; this.entry = entry;
    this.stopped = false; this.retry = 0;
    this.open();
  }

  private open(): void {
    const gen = ++this.gen;
    this.h.onStatus(this.retry ? 'retry' : 'connecting', this.retry);
    const q = new URLSearchParams({ token: this.token });
    if (this.entry) q.set('entry', this.entry);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws: WebSocket;
    try { ws = new WebSocket(`${proto}://${location.host}${wsPath(this.slug)}?${q}`); }
    catch { this.scheduleRetry(gen); return; }
    this.ws = ws;
    ws.onopen = () => {
      if (gen !== this.gen) return;
      this.retry = 0;
      this.h.onStatus('open', 0);
      this.ping = setInterval(() => this.send({ t: 'ping' }), 25_000);
    };
    ws.onmessage = (ev) => {
      if (gen !== this.gen || typeof ev.data !== 'string') return;
      let m: ServerMsg;
      try { m = JSON.parse(ev.data) as ServerMsg; } catch { return; }
      if (!m || typeof (m as { t?: unknown }).t !== 'string') return;
      if (m.t === 'err') { this.stopped = true; this.h.onFatal(m.code, m.msg); return; }
      if (m.t === 'welcome' || m.t === 'b') this.h.onMsg(m); // pong 等未知类型直接忽略
    };
    ws.onclose = () => {
      if (gen !== this.gen) return;
      this.clearPing();
      this.scheduleRetry(gen);
    };
    ws.onerror = () => { /* 随后会触发 close */ };
  }

  private scheduleRetry(gen: number): void {
    if (this.stopped || gen !== this.gen) return;
    this.entry = null; // 重连后让服务端按默认出生点
    const delay = Math.min(15_000, 500 * 2 ** this.retry) * (0.8 + Math.random() * 0.4);
    this.retry++;
    this.h.onStatus('retry', this.retry);
    this.timer = setTimeout(() => { if (!this.stopped && gen === this.gen) this.open(); }, delay);
  }

  private clearPing(): void { if (this.ping) { clearInterval(this.ping); this.ping = null; } }

  send(m: ClientMsg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  close(): void {
    this.stopped = true; this.gen++;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.clearPing();
    const ws = this.ws; this.ws = null;
    if (ws) { ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null; try { ws.close(); } catch { /* 忽略 */ } }
  }
}
