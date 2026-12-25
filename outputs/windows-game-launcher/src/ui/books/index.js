import { mountOrganizationSidebar } from '../organization-controls.js';
import { sourceClient } from './engine.js';
import { createMediaContextMenu } from '../media/context-menu.js';
import { folderManager, collectionData } from './folders.js';
import { sourceTools } from './source-manager.js';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { sidebarRail } from '../domain-switch.js';
import { sidebarBottom } from '../sidebar-bottom.js';
import { action, el, field, group, input } from './controls.js';
import { restoreShelf } from './shelves.js';
import { library } from './library.js';
import { online } from './online.js';
import './books.css';

export function createBooks({ preview, toast, onDomainChange, onSettings, onNavigate }) {
  const element = el('section', 'bk-library');
  const state = {
    element,
    page: 'shelf',
    shelves: [],
    shelfId: '',
    books: [],
    sources: [],
    folders: [],
    folder: '',
    q: '',
    sort: '最近阅读',
    dav: {},
  };
  const call = async (op, args = {}) => {
    if (preview && op === 'list')
      return {
        books: [],
        shelves: [{ id: 'default', name: '默认书架', sync: true }],
        dav: {},
        sources: '',
        root: '',
      };
    if (preview) throw Error('请在游迹桌面端使用');
    return invoke('books_call', { op, args });
  };
  const perform = (fn) => async () => {
    try {
      await fn();
    } catch (e) {
      toast(String(e), true);
    }
  };
  const context = { client: sourceClient(call), state, call, perform, toast, refresh, changed, navigate };
  context.menu = createMediaContextMenu((message) => toast(message, true), '图书操作');
  const { sourceManager } = sourceTools(context);
  folderManager(context);
  const { download, sea, search } = online(context);
  context.download = download;
  const shelf = library(context);
  let nav,
    status,
    syncing = false,
    syncTimer,
    refreshTimer,
    version = 0,
    loaded = false;
  let syncLabel = '未连接';
  const views = new Map();
  let current = 'shelf:default',
    settingsNodes;
  function navigate(page, params = {}) {
    context.menu.close();
    const { q, filter, origin, sort, shown } = state;
    views.set(current, { q, filter, origin, sort, shown, scroll: window.scrollY });
    current = page + ':' + (params.folder || (page === 'shelf' ? state.shelfId : ''));
    const previous = views.get(current);
    Object.assign(
      state,
      { page, folder: '', filter: null, q: '', origin: null, shown: 60, sort: '最近阅读' },
      previous,
      params,
    );
    if (params.filter) Object.assign(state, { q: params.q || '', shown: 60 });
    onNavigate();
    paint(params);
    window.scrollTo(0, params.filter || params.q ? 0 : previous?.scroll || 0);
  }
  let collectionNav;
  const collectionState = { collectionHint: '创建清单，整理你的图书。' };
  function sidebar() {
    if (!nav) return;
    const entries = group('nav'),
      tools = group('nav');
    for (const box of [entries, tools]) box.className = 'nav-group';
    const link = (box, page, label, glyph, count, folder = '') => {
      const b = action(label, () => navigate(page, { folder }), glyph, 'nav-item');
      const active = state.page === page && state.folder === folder;
      b.classList.toggle('active', active);
      b.setAttribute('aria-current', active ? 'page' : 'false');
      if (count != null) b.append(el('span', 'nav-count', String(count)));
      box.append(b);
    };
    const books = state.books.filter((b) => !b.removed);
    link(entries, 'shelf', '我的书架', 'book');
    link(entries, 'all', '全部图书', 'library', books.length);
    link(entries, 'search', '搜书', 'search');
    link(entries, 'sea', '书海', 'network');
    tools.append(el('div', 'nav-group-label', '功能'));
    link(tools, 'sources', '书源管理', 'layers');
    link(tools, 'dav', '归档与同步', 'network');
    link(tools, 'trash', '垃圾站', 'trash', state.books.length - books.length);
    Object.assign(collectionState, {
      page: state.folder ? 'library' : '',
      collectionId: state.folder,
      organization: collectionData(state),
    });
    if (!collectionNav) {
      nav.replaceChildren(entries, tools);
      collectionNav = mountOrganizationSidebar(nav, collectionState, {
        organizationCollection: (folder) => navigate('shelf', { folder }),
        organizationNewCollection: () => context.newFolder(),
        organizationManage: context.manageFolders,
      });
    } else {
      nav.firstElementChild.replaceWith(entries);
      nav.lastElementChild.replaceWith(tools);
    }
    collectionNav.update();
    status.textContent = syncLabel;
  }
  function mountSidebar(host) {
    const rail = sidebarRail('books', { back: () => navigate('shelf'), onDomainChange, onSettings });
    collectionNav = null;
    nav = el('nav');
    nav.id = 'books-navigation';
    nav.setAttribute('aria-label', '图书主导航');
    status = action(syncLabel, () => (state.dav.url ? sync(true) : navigate('dav')), null, 'bk-status');
    const bottom = sidebarBottom({ preview });
    bottom.prepend(status);
    const menu = el('div', 'sidebar-menu');
    menu.append(nav, bottom);
    host.replaceChildren(rail, menu);
    sidebar();
  }
  function paint(params = {}) {
    sidebar();
    if (state.page === 'sources') sourceManager();
    else if (state.page === 'search') search(params.q);
    else if (state.page === 'sea') sea();
    else if (state.page === 'dav') settingsNodes ? element.replaceChildren(...settingsNodes) : settings();
    else shelf();
  }
  async function refresh() {
    const focus =
      element.contains(document.activeElement) && document.activeElement.matches('input[type="search"]')
        ? document.activeElement
        : null;
    const current = ++version;
    const data = await call('list');
    if (current !== version) return;
    state.books = data.books;
    state.shelves = data.shelves;
    restoreShelf(state);
    state.root = data.root;
    state.dav = data.dav;
    state.sources = JSON.parse(data.sources || '[]');
    state.folders = [...new Set([...(data.folders || []), ...data.books.flatMap((b) => b.folders)])];
    if (!state.folders.includes(state.folder)) state.folder = '';
    const first = !loaded;
    loaded = true;
    if (first || ['shelf', 'all', 'trash'].includes(state.page)) paint();
    else {
      sidebar();
      if (['sea', 'search'].includes(state.page)) context.updateResults?.();
    }
    if (focus && !focus.isConnected && element.isConnected && document.activeElement === document.body) {
      const input = element.querySelector('input[type="search"]');
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(focus.selectionStart, focus.selectionEnd);
    }
    if (first && state.dav.url) sync();
  }
  async function sync(manual = false) {
    if (syncing || !state.dav.url) return;
    syncing = true;
    syncLabel = '正在同步…';
    sidebar();
    try {
      const updates = await call('sync');
      syncLabel =
        '已同步 · ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      if (updates || manual) await refresh();
      if (manual) toast('图书同步完成');
    } catch (e) {
      syncLabel = '同步失败 · 重试';
      if (manual) toast(String(e), true);
    } finally {
      syncing = false;
      sidebar();
    }
  }
  function schedule() {
    if (!state.dav.url) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => sync(), 3000);
  }
  async function changed() {
    await refresh();
    schedule();
  }
  if (isTauri()) {
    listen('books-changed', () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        perform(refresh)();
        schedule();
      }, 500);
    }).catch((e) => toast(String(e), true));
    setInterval(() => sync(), 180000);
    window.addEventListener('online', schedule);
  }
  function settings() {
    const url = input('https://…/dav/115/图书/', state.dav.url, 'url'),
      user = input('用户名', state.dav.user),
      pass = input('不变请留空', '', 'password');
    const warning = el('p', 'bk-muted');
    url.oninput = () => {
      warning.textContent = /^http:\/\//i.test(url.value)
        ? 'HTTP 会明文传输账号和文件，建议使用 HTTPS。'
        : '';
    };
    url.oninput();
    const body = group(
      'settings',
      field('归档目录', el('code', '', state.root)),
      el('h2', '', 'WebDAV'),
      field('目录地址', url),
      group('row', field('账号', user), field('密码', pass)),
      warning,
      el('p', 'bk-muted', '同步目录为 YoujiBooks。仅本机书架不参与同步，已同步书架的移除操作会同步。'),
      group(
        'actions',
        state.dav.url &&
          action(
            '断开',
            perform(async () => {
              await call('configure', { url: '', user: '', password: '' });
              syncLabel = '未连接';
              await refresh();
              settings();
            }),
          ),
        action(
          '保存并同步',
          perform(async () => {
            if (!url.value.trim()) throw Error('请填写 WebDAV 目录');
            await call('configure', { url: url.value, user: user.value, password: pass.value });
            pass.value = '';
            await refresh();
            settings();
            await sync(true);
          }),
          'refresh',
          'primary',
        ),
      ),
    );
    settingsNodes = [group('head', el('h1', '', '归档与同步')), body];
    element.replaceChildren(...settingsNodes);
  }
  return { element, mountSidebar, refresh };
}
