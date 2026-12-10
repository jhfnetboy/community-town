import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotState } from '../../shared/protocol';
import { plotLabel } from './plotlabel';

const base: PlotState = { id: 'plot-1', x: 0, y: 0, w: 64, h: 64, kind: 'garden', owner: null, ownerName: null, crop: null, plantedAt: null, readyAt: null };
const stubLang = (lang: string) => vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} });

describe('地块标签（中文）', () => {
  beforeEach(() => stubLang('zh'));
  afterEach(() => vi.unstubAllGlobals());
  it('无主的菜地和建房地显示价格', () => {
    expect(plotLabel(base, false)).toBe('待售 30🪙');
    expect(plotLabel({ ...base, kind: 'lot' }, false)).toBe('建房地 100🪙');
  });
  it('有主：自己的显示「我的…」，别人的显示主人名字', () => {
    const owned = { ...base, owner: 'u1', ownerName: '阿明' };
    expect(plotLabel(owned, true)).toBe('我的菜地');
    expect(plotLabel(owned, false)).toBe('阿明');
    expect(plotLabel({ ...owned, kind: 'lot' }, true)).toBe('我的建房地');
    expect(plotLabel({ ...owned, kind: 'lot' }, false)).toBe('阿明');
  });
  it('商店', () => {
    expect(plotLabel({ ...base, kind: 'shop' }, false)).toBe('商店');
  });
});

describe('地块标签（英文）', () => {
  beforeEach(() => stubLang('en'));
  afterEach(() => vi.unstubAllGlobals());
  it('价格、我的、主人名字、商店', () => {
    expect(plotLabel(base, false)).toBe('For sale 30🪙');
    expect(plotLabel({ ...base, kind: 'lot' }, false)).toBe('Lot 100🪙');
    const owned = { ...base, owner: 'u1', ownerName: 'Ming' };
    expect(plotLabel(owned, true)).toBe('My garden');
    expect(plotLabel(owned, false)).toBe('Ming');
    expect(plotLabel({ ...owned, kind: 'lot' }, true)).toBe('My lot');
    expect(plotLabel({ ...base, kind: 'shop' }, false)).toBe('Shop');
  });
});
