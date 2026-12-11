// 首页：小镇卡片列表 + 起名选角色。
import { api, createSession, fetchAccount, fetchTowns, loadSession, clearSession, signOut, specialtyLabel, startPassportLogin, type Stored } from './api';
import { h, clear, toast, add, del, langSelect } from './dom';
import { copyText } from './admin-kit';
import { getLang, t } from './i18n';
import { listSkins, skinCss, skinUrl } from './skins';

/** 起名 + 选角色表单。提交成功后回调 onDone(session)。 */
export function loginForm(onDone: (s: Stored) => void, submitText = t('form.start')): HTMLElement {
  const name = h('input', { class: 'name-input', maxLength: 16, placeholder: t('form.namePlaceholder'), autocomplete: 'off' }) as HTMLInputElement;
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
    if (!n) { msg.textContent = t('form.nameRequired'); name.focus(); return; }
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
  const cards = h('div', { class: 'cards' }, h('div', { class: 'dim' }, t('home.loadingTowns')));
  const who = h('div', { class: 'who' });
  let pendingSlug: string | null = null;

  const enter = (slug: string) => { location.href = `/t/${encodeURIComponent(slug)}`; };
  const signIn = () => void startPassportLogin().catch((e) => toast(e instanceof Error ? e.message : String(e)));
  const renderWho = () => {
    clear(who);
    const s = loadSession();
    if (s) {
      const [pre, post] = t('home.welcome', { name: '\u0000' }).split('\u0000');
      const acct = h('span', { class: 'who-account' });
      let linked = false;
      // 已登录的人「换个名字」只改名（带着原令牌调 /api/session，uid 不变）；游客照旧清掉会话重新起名
      const rename = () => {
        if (!linked) { clearSession(); renderWho(); return; }
        const input = h('input', { class: 'name-input', maxLength: 16, value: s.user.name, autocomplete: 'off' }) as HTMLInputElement;
        const msg = h('div', { class: 'form-msg' });
        const save = async () => {
          const n = input.value.trim();
          if (!n) { msg.textContent = t('form.nameRequired'); return; }
          try { await createSession(n, s.user.skin); renderWho(); } catch (e) { msg.textContent = e instanceof Error ? e.message : String(e); }
        };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') void save(); });
        clear(who);
        add(who, h('div', { class: 'login rename' }, input, msg,
          h('button', { class: 'btn big', onclick: () => void save() }, t('home.done')),
          h('button', { class: 'btn small ghost', onclick: renderWho }, t('auth.cancel'))));
        input.focus();
      };
      add(who, h('p', null, pre, h('b', null, s.user.name), post),
        h('button', { class: 'btn small ghost', onclick: rename }, t('home.rename')), acct);
      void fetchAccount().then((a) => {
        linked = a.linked;
        if (a.linked) {
          const uid = h('code', { class: 'uid' }, s.user.id);
          add(acct, h('span', { class: 'dim' }, ` ${t('auth.signedIn')} `), h('button', { class: 'btn small ghost', type: 'button', onclick: () => { signOut(); renderWho(); } }, t('auth.signOut')));
          add(who, h('div', { class: 'who-id' },
            h('span', { class: 'dim' }, t('admin.userId')), uid,
            h('button', { class: 'btn small ghost', type: 'button', onclick: () => copyText(s.user.id, uid) }, t('admin.copy'))));
        } else add(acct, h('button', { class: 'btn small', title: t('auth.signInTip'), onclick: signIn }, t('auth.signIn')));
      });
    } else {
      add(who, h('p', null, t('home.nameFirst')),
        loginForm((st) => { renderWho(); if (pendingSlug) enter(pendingSlug); else toast(t('home.hello', { name: st.user.name })); }, t('home.done')),
        h('button', { class: 'btn small ghost', onclick: signIn }, t('auth.haveAccount')));
    }
  };
  renderWho();

  // 小镇编辑器链接只给管理员；拿不到身份就不显示
  const footer = h('footer', null);
  if (loadSession()) {
    void fetchAccount().then((a) => { if (a.admin) add(footer, h('a', { href: '/city/' }, t('home.editor'))); });
    // 平台或社区管理员才看得到入口；不是管理员时 403，不提示
    void api('/api/manage/me').then(() => add(footer, h('a', { href: '/admin' }, t('admin.title')))).catch(() => {});
  }

  add(root, h('main', { class: 'home' },
    h('div', { class: 'lang-row' }, langSelect()),
    h('h1', null, `🏘 ${t('home.title')}`), getLang() === 'en' ? null : h('div', { class: 'sub' }, 'Community Town'),
    h('p', { class: 'lead' }, t('home.lead')),
    h('section', { class: 'card who-card' }, who),
    h('h2', null, t('home.pickTown')), cards,
    footer));

  void fetchTowns().then((towns) => {
    clear(cards);
    if (!towns.length) add(cards, h('div', { class: 'dim' }, t('home.noTowns')));
    for (const tw of towns) {
      add(cards, h('div', { class: 'card town' },
        h('div', { class: 'town-name' }, tw.name),
        h('div', { class: 'town-meta' }, tw.specialty ? t('home.specialty', { crop: specialtyLabel(tw.specialty) }) : '', h('span', { class: 'online' }, t('home.online', { n: tw.online }))),
        h('button', { class: 'btn', onclick: () => {
          if (loadSession()) enter(tw.slug);
          else { pendingSlug = tw.slug; toast(t('home.nameFirstToast')); who.scrollIntoView({ behavior: 'smooth' }); }
        } }, t('home.enter'))));
    }
  }).catch((e) => { clear(cards); add(cards, h('div', { class: 'dim' }, t('home.townsFail', { msg: e instanceof Error ? e.message : String(e) }))); });
}
