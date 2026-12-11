// 管理后台：小镇（改名、特产）、地块（看主人、释放）、门（接受）。
import { CROPS } from '../../shared/items';
import { ApiError, api, specialtyLabel } from './api';
import { add, clear, h, toast } from './dom';
import { t } from './i18n';
import { bodyOf, busy, cropText, kindText, listOf, loadInto, msg, section, statusText, type DoorRow, type PlotRow, type TownRow } from './admin-kit';

function specialtySelect(current: string | null): HTMLSelectElement {
  const cropId = current ? current.replace(/^(seed|crop):/, '') : '';
  const known = cropId !== '' && Object.hasOwn(CROPS, cropId);
  const select = h('select', { 'aria-label': t('admin.specialty') },
    h('option', { value: '' }, t('admin.specialtyKeep')),
    ...Object.values(CROPS).map((c) => h('option', { value: `seed:${c.id}` }, specialtyLabel(`seed:${c.id}`))),
    current && !known ? h('option', { value: current }, current) : null) as HTMLSelectElement;
  select.value = known ? `seed:${cropId}` : (current ?? '');
  return select;
}

function renderPlots(slug: string, plots: PlotRow[], reloadPlots: () => void): HTMLElement {
  if (!plots.length) return h('div', { class: 'dim' }, t('admin.empty'));
  const rows = plots.map((p) => {
    const release = h('button', { class: 'btn small ghost', type: 'button', onclick: () => {
      if (!confirm(t('admin.releaseConfirm', { plot: p.id }))) return;
      busy(release, async () => {
        await api(`/api/manage/towns/${encodeURIComponent(slug)}/plots/${encodeURIComponent(p.id)}/release`, { method: 'POST' });
        reloadPlots();
      });
    } }, t('admin.release')) as HTMLButtonElement;
    return h('tr', null,
      h('td', null, p.id),
      h('td', null, kindText(p.kind)),
      h('td', null, p.ownerName || p.owner || t('admin.unowned')),
      h('td', null, cropText(p.crop)),
      h('td', null, String(p.blocks ?? 0)),
      h('td', null, release));
  });
  return h('div', { class: 'admin-table-wrap' },
    h('table', { class: 'admin-table' },
      h('thead', null, h('tr', null,
        h('th', null, t('admin.plotId')), h('th', null, t('admin.kind')), h('th', null, t('admin.owner')),
        h('th', null, t('admin.crop')), h('th', null, t('admin.blocks')), h('th', null, t('admin.actions')))),
      h('tbody', null, ...rows)));
}

function renderTowns(towns: TownRow[], open: Set<string>, reloadTowns: () => void): HTMLElement {
  if (!towns.length) return h('div', { class: 'dim' }, t('admin.empty'));
  const root = h('div');
  for (const town of towns) {
    const plotBox = h('div');
    let ticket = 0;
    const reloadPlots = () => {
      const my = ++ticket;
      clear(plotBox);
      add(plotBox, h('div', { class: 'dim' }, t('admin.loading')));
      void api<unknown>(`/api/manage/towns/${encodeURIComponent(town.slug)}/plots`).then((data) => {
        if (my !== ticket) return;
        clear(plotBox);
        add(plotBox, renderPlots(town.slug, listOf<PlotRow>(data, 'plots'), reloadPlots));
      }).catch((e: unknown) => {
        if (my !== ticket) return;
        clear(plotBox);
        if (e instanceof ApiError && e.status === 404) {
          add(plotBox, h('div', { class: 'dim' }, t('admin.unavailable')));
          return;
        }
        const text = msg(e);
        add(plotBox, h('div', { class: 'form-msg' }, text));
        toast(text);
      });
    };
    const details = h('details', { class: 'admin-town', dataset: { slug: town.slug } },
      h('summary', null,
        h('b', null, town.name), ' ',
        h('span', { class: 'dim' }, town.slug),
        town.builtin === true ? h('span', { class: 'chip' }, t('admin.builtin')) : null,
        town.specialty ? h('span', null, ` · ${specialtyLabel(town.specialty)}`) : null)) as HTMLDetailsElement;
    if (town.communityId) add(details, h('div', { class: 'dim' }, `${t('admin.communityId')}: `, town.communityId));
    if (town.builtin !== true) {
      const name = h('input', { value: town.name, maxLength: 40, 'aria-label': t('admin.townName') }) as HTMLInputElement;
      const select = specialtySelect(town.specialty);
      const save = h('button', { class: 'btn small', type: 'button', onclick: () => {
        const next = name.value.trim();
        if (!next) { toast(t('admin.nameRequired')); return; }
        const body: { name: string; specialty?: string } = { name: next };
        if (select.value) body.specialty = select.value;
        busy(save, async () => {
          await api(`/api/manage/towns/${encodeURIComponent(town.slug)}`, { method: 'POST', body });
          reloadTowns();
        });
      } }, t('admin.save')) as HTMLButtonElement;
      add(details, h('div', { class: 'admin-edit' }, name, select, save));
    }
    add(details, h('h3', null, t('admin.plots')), plotBox);
    details.addEventListener('toggle', () => { if (details.open) reloadPlots(); });
    add(root, details);
    if (open.has(town.slug)) {
      details.open = true;
      reloadPlots();
    }
  }
  return root;
}

function mountTowns(parent: HTMLElement): void {
  const reload = () => {
    const open = new Set([...parent.querySelectorAll('details[data-slug]')].flatMap((el) => {
      const node = el as HTMLDetailsElement;
      return node.open && node.dataset.slug ? [node.dataset.slug] : [];
    }));
    void loadInto(parent, '/api/manage/towns', (data) => {
      add(parent, renderTowns(listOf<TownRow>(data, 'towns'), open, reload));
    });
  };
  reload();
}

function renderDoors(doors: DoorRow[], reload: () => void): HTMLElement {
  if (!doors.length) return h('div', { class: 'dim' }, t('admin.empty'));
  const sorted = doors.slice().sort((a, b) => Number(a.status !== 'pending') - Number(b.status !== 'pending'));
  const rows = sorted.map((d) => {
    const accept = d.status === 'pending'
      ? h('button', { class: 'btn small', type: 'button', onclick: (ev: Event) => {
        busy(ev.currentTarget as HTMLButtonElement, async () => {
          await api(`/api/manage/doors/${encodeURIComponent(d.id)}/accept`, { method: 'POST' });
          reload();
        });
      } }, t('admin.accept'))
      : null;
    return h('tr', null,
      h('td', null, d.fromSlug), h('td', null, d.toSlug), h('td', null, d.entry),
      h('td', null, statusText(d.status)), h('td', null, accept));
  });
  return h('div', { class: 'admin-table-wrap' },
    h('table', { class: 'admin-table' },
      h('thead', null, h('tr', null,
        h('th', null, t('admin.from')), h('th', null, t('admin.to')), h('th', null, t('admin.entry')),
        h('th', null, t('admin.status')), h('th', null, t('admin.actions')))),
      h('tbody', null, ...rows)));
}

function mountDoors(parent: HTMLElement): void {
  const reload = () => void loadInto(parent, '/api/manage/doors', (data) => {
    add(parent, renderDoors(listOf<DoorRow>(data, 'doors'), reload));
  });
  reload();
}

export function mountTownSections(page: HTMLElement): void {
  const towns = section(t('admin.sectionTowns'));
  const doors = section(t('admin.sectionDoors'));
  add(page, towns, doors);
  mountTowns(bodyOf(towns));
  mountDoors(bodyOf(doors));
}
