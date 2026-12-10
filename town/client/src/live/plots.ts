// 3D 下画地块：在地面上画半透明边框和填充（用 cells 把 2D 矩形的边投到世界），中间画作物 emoji，上面写名字。
import type { PlotState } from '../../../shared/protocol';
import { CROPS, stageOf } from '../../../shared/items';
import { rectOutline, type LiveData, type Vec3 } from './mapping';
import { plotLabel } from '../plotlabel';

type W2S = (p: Vec3) => [number, number];

export class PlotOverlay {
  /** 地块矩形不会变，边框的世界点只算一次 */
  private outlines = new Map<string, { key: string; pts: Vec3[]; center: Vec3 | null }>();
  constructor(private data: LiveData) {}

  private outline(p: PlotState) {
    const key = `${p.x},${p.y},${p.w},${p.h}`;
    let o = this.outlines.get(p.id);
    if (!o || o.key !== key) {
      const pts = rectOutline(this.data, p.x, p.y, p.w, p.h);
      // 中心点用中心格子的世界点（取不到时用边框点的平均）
      let c: Vec3 | null = null;
      if (pts.length) c = [pts.reduce((a, q) => a + q[0], 0) / pts.length, pts.reduce((a, q) => a + q[1], 0) / pts.length, pts.reduce((a, q) => a + q[2], 0) / pts.length];
      o = { key, pts, center: c };
      this.outlines.set(p.id, o);
    }
    return o;
  }

  draw(ctx: CanvasRenderingContext2D, w2s: W2S, plots: PlotState[], myId: string, nowMs: number): void {
    ctx.save();
    ctx.lineJoin = 'round';
    for (const p of plots) {
      const o = this.outline(p);
      if (o.pts.length < 3) continue;
      const mine = p.owner === myId;
      const col = p.kind === 'shop' ? '90,160,224' : p.kind === 'lot' ? '176,142,224' : mine ? '63,174,90' : p.owner ? '224,160,64' : '255,255,255';
      ctx.beginPath();
      o.pts.forEach((q, i) => { const s = w2s(q); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); });
      ctx.closePath();
      ctx.fillStyle = `rgba(${col},0.16)`; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = `rgba(${col},0.8)`; ctx.stroke();
      if (!o.center) continue;
      const [cx, cy] = w2s(o.center);
      const st = p.crop && p.plantedAt != null && p.readyAt != null ? stageOf(p.plantedAt, p.readyAt, Date.now()) : -1;
      if (st >= 0) {
        const emoji = st === 0 ? '🌱' : st < 3 ? '🌿' : (CROPS[p.crop ?? '']?.emoji ?? '🌾');
        if (st === 3) {
          // 成熟：脚下一团会呼吸的光
          const a = 0.35 + 0.35 * Math.sin(nowMs / 280);
          ctx.fillStyle = `rgba(255,242,160,${a})`;
          ctx.beginPath(); ctx.ellipse(cx, cy, 26, 14, 0, 0, Math.PI * 2); ctx.fill();
        }
        ctx.font = `${st === 2 ? 30 : 26}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(emoji, cx, cy - 6);
      }
      const label = plotLabel(p, mine);
      if (label) {
        ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
        ctx.lineWidth = 3; ctx.strokeStyle = '#3a2a1a'; ctx.fillStyle = '#fff';
        ctx.strokeText(label, cx, cy + 20); ctx.fillText(label, cx, cy + 20);
      }
    }
    ctx.restore();
  }
}
