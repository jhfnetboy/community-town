// 入口：按 location.pathname 分流。/ → 首页；/admin → 管理后台；/t/<slug>#<入口> → 游戏页；?offline=1 → 离线调试。
import './style.css';
import { SLUG_RE } from '../../shared/protocol';
import { loadSession } from './api';
import { h, modal, add, del } from './dom';
import { GameApp } from './app';
import { renderAdmin } from './admin';
import { loginForm, renderHome } from './home';
import { applyDocLang, t } from './i18n';

applyDocLang();
const root = document.getElementById('app')!;
const q = new URLSearchParams(location.search);
const m = location.pathname.match(/^\/t\/([^/]+)\/?$/);
const entry = decodeURIComponent(location.hash.slice(1)) || null;

function startGame(slug: string, offline: boolean): void {
  document.body.classList.add('in-game');
  new GameApp(root, { slug, entry, offline, session: loadSession() });
}

if (/^\/admin\/?$/.test(location.pathname)) {
  renderAdmin(root);
} else if (q.get('offline') === '1') {
  startGame(m ? decodeURIComponent(m[1]!) : 'little-town', true);
} else if (m) {
  const slug = decodeURIComponent(m[1]!);
  if (!SLUG_RE.test(slug)) {
    add(root, h('main', { class: 'home' }, h('h1', null, t('main.notFound')), h('a', { class: 'btn', href: '/' }, t('main.backHome'))));
  } else if (loadSession()) startGame(slug, false);
  else {
    const box = modal(t('form.nameRequired'), h('div', null, loginForm(() => { del(box.root); startGame(slug, false); }, t('form.enterTown'))));
    box.root.classList.add('solid');
  }
} else {
  renderHome(root);
}
