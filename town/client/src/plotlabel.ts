// 地块标签（2D 和 3D 共用）
import type { PlotState } from '../../shared/protocol';
import { PLOT_PRICE } from '../../shared/items';

export function plotLabel(p: PlotState, mine: boolean): string {
  if (p.kind === 'shop') return '商店';
  if (p.kind === 'lot') return p.owner ? (mine ? '我的建房地' : (p.ownerName ?? '')) : `建房地 ${PLOT_PRICE.lot}🪙`;
  return p.owner ? (mine ? '我的菜地' : (p.ownerName ?? '')) : `待售 ${PLOT_PRICE.garden}🪙`;
}
