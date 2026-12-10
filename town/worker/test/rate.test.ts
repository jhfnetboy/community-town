import { describe, expect, it } from 'vitest';
import { guestRateExempt, rateStep } from '../src/market';

const HOUR = 60 * 60 * 1000;

describe('限流（固定窗口）', () => {
  it('没有记录时从 1 开始计', () => {
    expect(rateStep(null, 1000, 3, HOUR)).toEqual({ ok: true, windowStart: 1000, n: 1 });
  });

  it('窗口内累加，到上限后拒绝且计数不变', () => {
    let row = rateStep(null, 0, 3, HOUR);
    row = rateStep(row, 10, 3, HOUR);
    row = rateStep(row, 20, 3, HOUR);
    expect(row).toEqual({ ok: true, windowStart: 0, n: 3 });
    expect(rateStep(row, 30, 3, HOUR)).toEqual({ ok: false, windowStart: 0, n: 3 });
  });

  it('窗口过期后重新从 1 计', () => {
    const full = { windowStart: 0, n: 3 };
    expect(rateStep(full, HOUR - 1, 3, HOUR).ok).toBe(false);
    expect(rateStep(full, HOUR, 3, HOUR)).toEqual({ ok: true, windowStart: HOUR, n: 1 });
  });
});

describe('新建游客限流的本地豁免', () => {
  it('本地回环地址和没有 IP 头时不限', () => {
    for (const ip of ['unknown', '127.0.0.1', '::1']) expect(guestRateExempt(ip)).toBe(true);
  });
  it('真实 IP 照常限流', () => {
    for (const ip of ['10.0.0.1', '203.0.113.9', '2001:db8::1', '127.0.0.2']) expect(guestRateExempt(ip)).toBe(false);
  });
});
