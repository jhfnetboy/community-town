import { describe, expect, it } from 'vitest';
import { isAdminUid, parseAdminUids } from '../src/admin';

const A = 'ceac7ceb-da21-4c61-a4ed-5aefe3b3bcdb';
const B = '22297df6-ba97-4af2-8ae0-0b49b8df7bcc';

describe('管理员身份 ADMIN_UIDS', () => {
  it('未设置或空串时没有管理员', () => {
    expect(parseAdminUids(undefined).size).toBe(0);
    expect(parseAdminUids('').size).toBe(0);
    expect(parseAdminUids(' , ,').size).toBe(0);
    expect(isAdminUid(undefined, A)).toBe(false);
    expect(isAdminUid('', '')).toBe(false);
  });

  it('逗号分隔、去掉空白', () => {
    expect([...parseAdminUids(` ${A} ,${B},`)]).toEqual([A, B]);
    expect(isAdminUid(` ${A} ,${B}`, B)).toBe(true);
    expect(isAdminUid(A, B)).toBe(false);
  });

  it('只认完整的 id，不做子串匹配', () => {
    expect(isAdminUid(A, A.slice(0, 8))).toBe(false);
    expect(isAdminUid(`${A},${B}`, `${A},${B}`)).toBe(false);
  });
});
