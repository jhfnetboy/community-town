// 地块标签（2D 和 3D 共用）
import type { PlotState } from '../../shared/protocol';
import { PLOT_PRICE } from '../../shared/items';
import { t } from './i18n';

export function plotLabel(p: PlotState, mine: boolean): string {
  if (p.kind === 'shop') return t('label.shop');
  if (p.kind === 'lot') return p.owner ? (mine ? t('label.myLot') : (p.ownerName ?? '')) : t('label.lotSale', { price: PLOT_PRICE.lot });
  return p.owner ? (mine ? t('label.myGarden') : (p.ownerName ?? '')) : t('label.gardenSale', { price: PLOT_PRICE.garden });
}
