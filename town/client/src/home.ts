// 首页：小镇卡片列表 + 起名选角色。
import { createSession, fetchAdmin, fetchTowns, loadSession, clearSession, specialtyLabel, type Stored } from './api';
import { h, clear, toast, add, del } from './dom';
import { listSkins, skinCss, skinUrl } from './skins';

/** 起名 + 选角色表单。提交成功后回调 onDone(session)。 */
export function loginForm(onDone: (s: Stored) => void, submitText = '开始'): HTMLElement {
  const name = h('input', { class: 'name-input', maxLength: 16, placeholder: '给自己起个名字', autocomplete: 'off' }) as HTMLInputElement;
  const picker = h('div', { class: 'skins' });
  let skin = '';
  const msg = h('div', { class: 'form-msg' });
  void listSkins().then((list) => {
    skin = list[0] ?? 'boy';
    for (const s of list) {
      const box = h('div', { class: 'skin-face', style: undefined }) as HTMLDivElement;
      box.style.background = skinCss(s);
      const probe = new Image();
      probe.onload = () => { box.style.background = `url(${skinUrl(s)}) 0 0 / 400% 400% no-repeat, ${skinCss(s)}`; box.classList.add('pix'); };
      probe.src = skinUrl(s);
      const b = h('button', { class: 'skin' + (s === skin ? ' on' : ''), type: 'button', title: s, onclick: () => {
        skin = s; picker.querySelectorAll('.skin').forEach((x) => x.classList.remove('on')); b.classList.add('on');
      } }, box);
      add(picker, b);
    }
  });
  const go = async () => {
    const n = name.value.trim();
    if (!n) { msg.textContent = '先起个名字吧'; name.focus(); return; }
    msg.textContent = '';
    try { onDone(await createSession(n, skin || 'boy')); }
    catch (e) { msg.textContent = e instanceof Error ? e.message : String(e); }
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') void go(); });
  return h('div', { class: 'login' }, name, picker, msg, h('button', { class: 'btn big', onclick: () => void go() }, submitText));
}

export function renderHome(root: HTMLElement): void {
  clear(root);
  const sess = loadSession();
  const cards = h('div', { class: 'cards' }, h('div', { class: 'dim' }, '正在读取小镇列表…'));
  const who = h('div', { class: 'who' });
  let pendingSlug: string | null = null;

  const enter = (slug: string) => { location.href = `/t/${encodeURIComponent(slug)}`; };
  const renderWho = () => {
    clear(who);
    const s = loadSession();
    if (s) {
      add(who, h('p', null, '欢迎回来，', h('b', null, s.user.name), '！点下面任意小镇进入。'),
        h('button', { class: 'btn small ghost', onclick: () => { clearSession(); renderWho(); } }, '换个名字'));
    } else {
      add(who, h('p', null, '先起个名字、选个角色：'),
        loginForm((st) => { renderWho(); if (pendingSlug) enter(pendingSlug); else toast(`你好，${st.user.name}`); }, '好了'));
    }
  };
  renderWho();

  // 小镇编辑器链接只给管理员；拿不到身份就不显示
  const footer = h('footer', null);
  if (loadSession()) void fetchAdmin().then((ok) => { if (ok) add(footer, h('a', { href: '/city/' }, '小镇编辑器')); });

  add(root, h('main', { class: 'home' },
    h('h1', null, '🏘 社区小镇'), h('div', { class: 'sub' }, 'Community Town'),
    h('p', { class: 'lead' }, '一起在小镇里散步、聊天、种菜、赶集。'),
    h('section', { class: 'card who-card' }, who),
    h('h2', null, '选一个小镇'), cards,
    footer));

  void fetchTowns().then((towns) => {
    clear(cards);
    if (!towns.length) add(cards, h('div', { class: 'dim' }, '还没有小镇。'));
    for (const t of towns) {
      add(cards, h('div', { class: 'card town' },
        h('div', { class: 'town-name' }, t.name),
        h('div', { class: 'town-meta' }, t.specialty ? `特产 ${specialtyLabel(t.specialty)}` : '', h('span', { class: 'online' }, `● 在线 ${t.online}`)),
        h('button', { class: 'btn', onclick: () => {
          if (loadSession()) enter(t.slug);
          else { pendingSlug = t.slug; toast('先起个名字再进来～'); who.scrollIntoView({ behavior: 'smooth' }); }
        } }, sess ? '进入' : '进入')));
    }
  }).catch((e) => { clear(cards); add(cards, h('div', { class: 'dim' }, `小镇列表读取失败：${e instanceof Error ? e.message : String(e)}`)); });
}
