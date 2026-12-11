// 管理后台 /admin：先问 /api/manage/me 是谁，再按角色挂各个区块。每个区块自己拉数据。
import { api, loadSession, startPassportLogin } from './api';
import { add, clear, h, langSelect, toast } from './dom';
import { t } from './i18n';
import { msg, type ManageMe } from './admin-kit';
import { mountCommunitySections } from './admin-communities';
import { mountTownSections } from './admin-towns';

function gate(root: HTMLElement, message: string): void {
  clear(root);
  const signIn = () => void startPassportLogin().catch((e) => toast(msg(e)));
  add(root, h('main', { class: 'home' },
    h('h1', null, t('admin.title')),
    h('p', null, message || t('admin.needSession')),
    h('div', { class: 'admin-actions' },
      h('button', { class: 'btn', type: 'button', onclick: signIn }, t('auth.signIn')),
      h('a', { class: 'btn ghost', href: '/' }, t('main.backHome')))));
}

function paint(page: HTMLElement, me: ManageMe): void {
  const sess = loadSession();
  const roles: string[] = [];
  if (me.platform) roles.push(t('admin.rolePlatform'));
  if (me.communities.length) roles.push(t('admin.roleCommunity', { names: me.communities.map((c) => c.name).join(', ') }));
  add(page, h('header', { class: 'admin-top' },
    h('div', null,
      h('h1', null, t('admin.title')),
      h('div', null, t('admin.who', { name: sess?.user.name ?? me.uid })),
      h('div', { class: 'dim' }, t('admin.userId'), ' ', h('code', { class: 'uid' }, me.uid)),
      h('div', null, roles.join(' · ') || t('admin.none'))),
    h('div', { class: 'admin-tools' }, langSelect(), h('a', { class: 'btn small ghost', href: '/' }, t('main.backHome')))));

  mountCommunitySections(page, me);
  mountTownSections(page);
}

function isManageMe(v: unknown): v is ManageMe {
  if (!v || typeof v !== 'object') return false;
  const m = v as ManageMe;
  return typeof m.uid === 'string' && typeof m.platform === 'boolean' && Array.isArray(m.communities);
}

export function renderAdmin(root: HTMLElement): void {
  clear(root);
  const page = h('main', { class: 'admin' }, h('p', { class: 'dim' }, t('admin.loading')));
  add(root, page);
  void api<ManageMe>('/api/manage/me').then((me) => {
    if (!isManageMe(me)) { gate(root, t('admin.badPayload')); return; }
    clear(page);
    paint(page, me);
  }).catch((e: unknown) => gate(root, msg(e)));
}
