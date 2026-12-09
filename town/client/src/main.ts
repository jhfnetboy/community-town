// 入口：按 location.pathname 分流。/ → 首页；/t/<slug>#<入口> → 游戏页；?offline=1 → 离线调试。
import './style.css';
import { SLUG_RE } from '../../shared/protocol';
import { loadSession } from './api';
import { h, modal, add, del } from './dom';
import { GameApp } from './app';
import { loginForm, renderHome } from './home';

const root = document.getElementById('app')!;
const q = new URLSearchParams(location.search);
const m = location.pathname.match(/^\/t\/([^/]+)\/?$/);
const entry = decodeURIComponent(location.hash.slice(1)) || null;

function startGame(slug: string, offline: boolean): void {
  document.body.classList.add('in-game');
  new GameApp(root, { slug, entry, offline, session: loadSession() });
}

if (q.get('offline') === '1') {
  startGame(m ? decodeURIComponent(m[1]!) : 'little-town', true);
} else if (m) {
  const slug = decodeURIComponent(m[1]!);
  if (!SLUG_RE.test(slug)) {
    add(root, h('main', { class: 'home' }, h('h1', null, '找不到这个小镇'), h('a', { class: 'btn', href: '/' }, '回首页')));
  } else if (loadSession()) startGame(slug, false);
  else {
    const box = modal('先起个名字吧', h('div', null, loginForm(() => { del(box.root); startGame(slug, false); }, '进入小镇')));
    box.root.classList.add('solid');
  }
} else {
  renderHome(root);
}
