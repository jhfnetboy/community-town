import { describe, expect, it } from 'vitest';
import { canManageCommunity, requirePlatform, type Manager } from '../src/manage';

const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const platform: Manager = { uid: 'p', platform: true, communities: [] };
const local: Manager = { uid: 'c', platform: false, communities: [{ id: C1, name: 'One' }] };

describe('后台角色', () => {
  it('平台管理员能管任何社区，社区管理员只能管自己的', () => {
    expect(canManageCommunity(platform, C2)).toBe(true);
    expect(canManageCommunity(local, C1)).toBe(true);
    expect(canManageCommunity(local, C2)).toBe(false);
  });
  it('内置小镇没有社区（null）：只有平台管理员能管', () => {
    expect(canManageCommunity(platform, null)).toBe(true);
    expect(canManageCommunity(local, null)).toBe(false);
  });
  it('平台专属操作拒绝社区管理员', () => {
    expect(() => requirePlatform(platform)).not.toThrow();
    expect(() => requirePlatform(local)).toThrow('平台管理员');
  });
});
