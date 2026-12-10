// 管理员身份：ADMIN_UIDS 是逗号分隔的用户 id；空串/未设置时没有管理员。
export function parseAdminUids(raw: string | undefined | null): Set<string> {
  return new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean));
}
export const isAdminUid = (raw: string | undefined | null, uid: string): boolean => !!uid && parseAdminUids(raw).has(uid);
