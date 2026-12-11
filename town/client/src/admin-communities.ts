// 管理后台：社区申请、社区和社区管理员（平台管理员）、社区 API key（所有管理员）。
import { api } from './api';
import { add, h, toast } from './dom';
import { t } from './i18n';
import { bodyOf, busy, listOf, loadInto, section, showKey, statusText, when, type Application, type Community, type ManageMe } from './admin-kit';

function renderApplicationList(apps: Application[], keySlot: HTMLElement, reload: () => void): HTMLElement {
  const pending = apps.filter((a) => a.status === 'pending');
  const handled = apps.filter((a) => a.status !== 'pending');
  const card = (a: Application, actions: boolean) => h('div', { class: 'admin-item' },
    h('div', null, h('b', null, a.name), ' ', h('span', { class: 'dim' }, statusText(a.status))),
    h('div', { class: 'dim' }, `${t('admin.contact')}: `, a.contact || t('admin.none')),
    a.note ? h('div', null, `${t('admin.note')}: `, a.note) : null,
    h('div', { class: 'dim' }, `${t('admin.created')}: ${when(a.created)}`),
    a.communityId ? h('div', { class: 'dim' }, `${t('admin.communityId')}: `, a.communityId) : null,
    actions ? h('div', { class: 'admin-actions' },
      h('button', { class: 'btn small', type: 'button', onclick: (ev: Event) => {
        const button = ev.currentTarget as HTMLButtonElement;
        busy(button, async () => {
          const res = await api<{ name?: string; apiKey?: string }>(`/api/manage/applications/${encodeURIComponent(a.id)}/approve`, { method: 'POST' });
          if (typeof res?.apiKey !== 'string' || !res.apiKey) throw new Error(t('admin.badPayload'));
          showKey(keySlot, typeof res.name === 'string' && res.name ? res.name : a.name, res.apiKey);
          reload();
        });
      } }, t('admin.approve')),
      h('button', { class: 'btn small ghost', type: 'button', onclick: (ev: Event) => {
        busy(ev.currentTarget as HTMLButtonElement, async () => {
          await api(`/api/manage/applications/${encodeURIComponent(a.id)}/reject`, { method: 'POST' });
          reload();
        });
      } }, t('admin.reject'))) : null);
  return h('div', null,
    h('h3', null, t('admin.pending')),
    pending.length ? h('div', null, ...pending.map((a) => card(a, true))) : h('div', { class: 'dim' }, t('admin.empty')),
    h('details', null,
      h('summary', null, `${t('admin.handled')} (${handled.length})`),
      handled.length ? h('div', null, ...handled.map((a) => card(a, false))) : h('div', { class: 'dim' }, t('admin.empty'))));
}

function mountApplications(parent: HTMLElement): void {
  const keySlot = h('div');
  const list = h('div');
  add(parent, keySlot, list);
  const reload = () => void loadInto(list, '/api/manage/applications', (data) => {
    add(list, renderApplicationList(listOf<Application>(data, 'applications'), keySlot, reload));
  });
  reload();
}

function renderCommunities(communities: Community[], reload: () => void): HTMLElement {
  if (!communities.length) return h('div', { class: 'dim' }, t('admin.empty'));
  const root = h('div');
  for (const c of communities) {
    const input = h('input', { class: 'admin-uid-input', placeholder: t('admin.uidPlaceholder'), autocomplete: 'off' }) as HTMLInputElement;
    const assign = h('button', { class: 'btn small', type: 'button', onclick: () => {
      const uid = input.value.trim();
      if (!uid) { toast(t('admin.uidRequired')); return; }
      busy(assign, async () => {
        await api(`/api/manage/communities/${encodeURIComponent(c.id)}/admins`, { method: 'POST', body: { uid } });
        reload();
      });
    } }, t('admin.assign')) as HTMLButtonElement;
    const admins = h('div');
    if (!c.admins?.length) add(admins, h('div', { class: 'dim' }, t('admin.none')));
    for (const admin of c.admins ?? []) {
      const revoke = h('button', { class: 'btn small ghost', type: 'button', onclick: () => {
        busy(revoke, async () => {
          await api(`/api/manage/communities/${encodeURIComponent(c.id)}/admins/${encodeURIComponent(admin.uid)}/remove`, { method: 'POST' });
          reload();
        });
      } }, t('admin.revoke')) as HTMLButtonElement;
      add(admins, h('div', { class: 'admin-actions' },
        h('span', null, admin.name || admin.uid),
        h('code', { class: 'uid' }, admin.uid),
        revoke));
    }
    add(root, h('div', { class: 'admin-item' },
      h('div', null, h('b', null, c.name), ' ', h('code', { class: 'uid' }, c.id)),
      c.towns?.length ? h('div', { class: 'dim' }, c.towns.join(', ')) : null,
      h('div', { class: 'dim' }, t('admin.admins')),
      admins,
      h('div', { class: 'admin-actions' }, input, assign)));
  }
  return root;
}

function mountCommunities(parent: HTMLElement): void {
  const reload = () => void loadInto(parent, '/api/manage/communities', (data) => {
    add(parent, renderCommunities(listOf<Community>(data, 'communities'), reload));
  });
  reload();
}

function renderKeys(communities: { id: string; name: string }[]): HTMLElement {
  if (!communities.length) return h('div', { class: 'dim' }, t('admin.noCommunities'));
  const root = h('div');
  for (const c of communities) {
    const slot = h('div');
    const rotate = h('button', { class: 'btn small', type: 'button', onclick: () => {
      if (!confirm(t('admin.rotateConfirm', { name: c.name }))) return;
      busy(rotate, async () => {
        const res = await api<{ apiKey?: string }>(`/api/manage/communities/${encodeURIComponent(c.id)}/rotate-key`, { method: 'POST' });
        if (typeof res?.apiKey !== 'string' || !res.apiKey) throw new Error(t('admin.badPayload'));
        showKey(slot, c.name, res.apiKey);
      });
    } }, t('admin.rotate')) as HTMLButtonElement;
    add(root, h('div', { class: 'admin-item' }, h('b', null, c.name), slot, h('div', { class: 'admin-actions' }, rotate)));
  }
  return root;
}

/** 平台管理员：申请、社区两个区块；所有管理员：API key 区块。 */
export function mountCommunitySections(page: HTMLElement, me: ManageMe): void {
  if (me.platform) {
    const apps = section(t('admin.sectionApplications'));
    const communities = section(t('admin.sectionCommunities'));
    add(page, apps, communities);
    mountApplications(bodyOf(apps));
    mountCommunities(bodyOf(communities));
  }
  const keys = section(t('admin.sectionKeys'));
  add(page, keys);
  // 平台管理员能重置任何社区的 key（列出全部社区）；社区管理员只列自己的
  if (me.platform) void loadInto(bodyOf(keys), '/api/manage/communities', (data) => add(bodyOf(keys), renderKeys(listOf<Community>(data, 'communities'))));
  else add(bodyOf(keys), renderKeys(me.communities));
}
