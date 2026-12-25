import { action, cover, el, group, input, select } from './controls.js';
import { shelfPicker } from './shelves.js';
import { latestChapter } from './sources.js';
import { discoverable } from './engine.js';
import { bookDetail, changeBookSource } from './detail.js';
import { matching, searchMany, titleKey } from './search.js';

export function browse(ctx) {
  const { state, navigate, perform, call, changed, toast, menu } = ctx;
  const fetchPage = ctx.client;
  const searchView = { key: '', source: '', items: [], message: '', errors: [] };
  const seaView = {
    source: localStorage.getItem('youji-books-explore') || '',
    category: 0,
    items: [],
    page: 0,
    message: '',
  };
  function show(view, heading, controls) {
    const list = group('results'),
      status = el('span', 'bk-muted'),
      more = group('actions');
    const report = el('details', 'bk-muted');
    const picker = shelfPicker({ ...state, shelfId: view.target || state.shelfId });
    picker.onchange = () => (view.target = picker.value);
    const head = group('head', el('h1', '', heading), ...controls);
    const bar = group('bar', status, group('row', el('span', 'bk-muted', '加入到'), picker));
    const body = group('browse', bar, list, more, report);
    state.element.replaceChildren(head, body);
    const rendered = new WeakMap();
    const observed = new WeakMap();
    view.observer?.disconnect();
    const observer = (view.observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        const { source, b } = observed.get(target);
        fetchPage(b.url)
          .then((response) => {
            const latest = latestChapter(source, response);
            if (!b.latest && latest) {
              b.latest = latest;
              view.update();
            }
          })
          .catch(() => {
            /* 无详情时仍可点击查看目录 */
          });
      }
    }));
    const card = (item) => {
      const b = item.current;
      const source = state.sources.find((s) => s.bookSourceUrl === b.source);
      const row = group('result');
      if (view === seaView && !b.latest && source?.ruleBookInfo?.lastChapter) {
        observed.set(row, { source, b });
        observer.observe(row);
      }
      const existing = () => state.books.find((x) => !x.removed && x.url === b.url && x.source === b.source);
      const ensure = async () => {
        const id = await call('online', { ...b, shelfId: picker.value, addToShelf: true });
        await changed();
        render();
        return id;
      };
      const read = () =>
        call('open', { ...(existing() ? { id: existing().id } : { preview: b }), choices: item.choices });
      const switchSource = () => {
        const saved = existing();
        if (saved && !saved.hash) return changeBookSource(ctx, saved, item.choices);
        return bookDetail(ctx, item, picker.value, render, { findMore: true });
      };
      const details = () => bookDetail(ctx, item, picker.value, render);
      const download = () => ctx.download({ ...b, id: existing()?.id }, ensure);
      function context(e) {
        e.preventDefault();
        menu.open(
          b.title,
          [
            [
              ['阅读', 'book', read],
              ['书籍详情', 'info', details],
              ['切换书源', 'refresh', switchSource],
            ],
            [
              ['加入书架', 'plus', ensure],
              ['下载全本', 'download', download],
            ],
          ],
          e,
        );
      }
      const art = action('', details, null, 'bk-front');
      art.setAttribute('aria-label', '查看 ' + b.title + ' 详情');
      art.append(cover(b));
      const info = group('copy', action(b.title, details, null, 'bk-folder'));
      const author =
        b.author && action(b.author, () => navigate('search', { q: b.author }), null, 'bk-author');
      info.append(
        group(
          'chips',
          author,
          ...b.kinds.slice(0, 3).map((k) => el('span', 'bk-chip', k)),
          b.words && el('small', '', b.words),
        ),
      );
      if (b.intro) info.append(el('p', 'bk-intro', b.intro));
      const latest = b.latest
        ? (b.total ? (b.partial ? '已解析 ' : '共 ') + b.total + ' 章 · ' : '') +
          (b.partial ? '目录至 ' : '最新 · ') +
          b.latest
        : '查看章节';
      info.append(action(latest, details, null, 'bk-latest'));
      const swap = action(
        (source?.bookSourceName || '已移除') +
          ' · 换源' +
          (item.choices.length > 1 ? ' (' + item.choices.length + ')' : ''),
        switchSource,
        'refresh',
        'bk-author',
      );
      info.append(swap);
      const add = action(
        existing()?.shelves.includes(picker.value) ? '已在书架' : '加入书架',
        perform(async () => {
          await ensure();
          toast('已在书架中');
        }),
        'plus',
      );
      const extra = el('button', 'bk-tool', '⋯');
      extra.title = '更多操作';
      extra.onclick = context;
      row.oncontextmenu = context;
      row.onclick = (e) => {
        if (!e.target.closest('button') && getSelection().isCollapsed) details();
      };
      row.append(
        art,
        info,
        group('resultActions', extra, action('阅读', perform(read), 'book', 'primary'), add),
      );
      return row;
    };
    const render = () => {
      const visible = view.items.slice(0, view.limit || 30);
      // 检索时只替换变化的行，保留已加载的封面、焦点和鼠标落点。
      for (const [i, item] of visible.entries()) {
        const b = item.current;
        const membership = state.books.find(
          (x) => !x.removed && x.url === b.url && x.source === b.source,
        )?.shelves;
        const status = [b.source, b.latest, b.total, item.choices.length, picker.value, membership].join('|');
        let saved = rendered.get(item);
        if (!saved || saved.status !== status) {
          saved?.node.remove();
          saved = { status, node: card(item) };
          rendered.set(item, saved);
        }
        const before = list.children[i];
        if (before !== saved.node) list.insertBefore(saved.node, before || null);
      }
      while (list.children.length > visible.length) list.lastElementChild.remove();
      more.replaceChildren();
      if (visible.length < view.items.length)
        more.append(
          action('加载更多', () => {
            view.limit = visible.length + 30;
            render();
          }),
        );
      else if (view.next && !view.loading && visible.length)
        more.append(action('下一页', view.next, 'chevron'));
      if (view.errors?.length)
        report.replaceChildren(
          el('summary', '', view.errors.length + ' 个书源未能解析'),
          el('pre', 'bk-report', view.errors.join('\n')),
        );
      else report.replaceChildren();
      report.hidden = !view.errors?.length;
      status.textContent = view.message;
    };
    picker.addEventListener('change', () => render());
    let pending = false;
    view.update = () => {
      if (!pending) {
        pending = true;
        setTimeout(() => {
          pending = false;
          if (list.isConnected) render();
        }, 200);
      }
    };
    view.render = render;
    ctx.updateResults = render;
    render();
    return { body, head, render };
  }
  const enabled = () => state.sources.filter((s) => s.enabled !== false);
  const options = (items) => items.map((s) => [s.bookSourceUrl, s.bookSourceName]);
  function empty(title) {
    state.element.replaceChildren(
      group('head', el('h1', '', title)),
      group(
        'empty',
        el('h3', '', '没有可用的' + title + '书源'),
        action('管理书源', () => navigate('sources'), 'settings'),
      ),
    );
  }
  function search(query) {
    const view = searchView,
      sources = enabled();
    if (!sources.length) return empty('搜书');
    const q = input('搜索书名、作者', query ?? view.draft ?? view.key, 'search');
    q.oninput = () => (view.draft = q.value);
    const choose = select(
      '书源',
      [['', '全部书源'], ...options(sources)],
      view.source,
      (v) => (view.source = v),
    );
    const stop = action('停止', () => {
      view.abort?.abort();
      view.loading = false;
      view.message = '已停止 · ' + view.items.length + ' 本';
      view.render();
      stop.hidden = true;
    });
    view.stop = stop;
    stop.hidden = !view.loading;
    async function run() {
      const key = q.value.trim();
      if (!key) return q.focus();
      view.abort?.abort();
      const abort = new AbortController();
      Object.assign(view, {
        abort,
        loading: true,
        draft: key,
        key,
        limit: 30,
        items: [],
        errors: [],
        message: '正在检索…',
      });
      const map = new Map();
      view.render();
      stop.hidden = false;
      const errors = await searchMany(
        sources.filter((s) => !choose.value || s.bookSourceUrl === choose.value),
        key,
        fetchPage,
        {
          signal: abort.signal,
          found(b) {
            const title = titleKey(b.title);
            const groups = map.get(title) || [];
            let item = groups.find((x) => matching(x.current, b));
            if (item) {
              if (!item.choices.some((c) => c.source === b.source)) item.choices.push(b);
            } else {
              item = { current: b, choices: [b] };
              groups.push(item);
              map.set(title, groups);
              if (title === titleKey(key)) view.items.unshift(item);
              else view.items.push(item);
            }
          },
          progress(i, n) {
            view.message = '找到 ' + view.items.length + ' 本 · 已检索 ' + i + ' / ' + n;
            view.update();
          },
        },
      );
      if (abort.signal.aborted) return;
      view.loading = false;
      view.errors = errors;
      view.message = view.items.length ? '找到 ' + view.items.length + ' 本' : '未找到匹配书籍';
      view.stop.hidden = true;
      view.render();
    }
    const submit = action(
      '搜索',
      () => {
        perform(run)();
      },
      'search',
      'primary',
    );
    q.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) submit.click();
    };
    show(view, '搜书', [choose, q, submit, stop]);
    if (query) view.draft = query;
    if (query && query !== view.key) submit.click();
    else q.focus({ preventScroll: true });
  }
  async function sea(attempts = 0) {
    const view = seaView;
    const sources = enabled().filter(discoverable);
    if (!sources.length) return empty('书海');
    const s = sources.find((s) => s.bookSourceUrl === view.source) || sources[0];
    let cats = [];
    const auto = !localStorage.getItem('youji-books-explore') && !view.manual;
    function fallback() {
      if (view.manual || !auto || attempts >= 2 || !sources[attempts + 1] || state.page !== 'sea')
        return false;
      Object.assign(view, {
        source: sources[attempts + 1].bookSourceUrl,
        category: 0,
        items: [],
        page: 0,
        loading: false,
      });
      sea(attempts + 1);
      return true;
    }
    const choose = select('发现书源', options(sources), s.bookSourceUrl, (v) => {
      view.seq = (view.seq || 0) + 1;
      Object.assign(view, { source: v, category: 0, page: 0, items: [], manual: true, loading: false });
      sea();
    });
    const nav = group('categories');
    async function load(num, refresh = false) {
      const seq = (view.seq = (view.seq || 0) + 1);
      if (num === 1 && !refresh) {
        view.items = [];
        view.limit = 30;
        view.page = 0;
      }
      view.loading = true;
      view.message = '正在加载…';
      view.render();
      try {
        const entry = cats[view.category];
        const rows = await fetchPage.discover(s, entry.url, num, refresh);
        if (seq !== view.seq) return;

        if (!rows.length && num === 1 && fallback()) return;
        if (rows.length) localStorage.setItem('youji-books-explore', s.bookSourceUrl);
        if (num === 1 && refresh) {
          view.items = [];
          view.limit = 30;
        }
        const urls = new Set(view.items.map((x) => x.current.url));
        const prev = view.items.length;
        for (const b of rows)
          if (!urls.has(b.url)) {
            view.items.push({ current: b, choices: [b] });
            urls.add(b.url);
          }
        view.next =
          /page|<\d+,\d+>/i.test(entry.url) && prev < view.items.length ? () => load(num + 1) : null;
        view.page = num;
        view.limit = Math.max(view.limit, prev + 30);
        view.message = entry.title + ' · ' + view.items.length + ' 本';
      } catch (e) {
        if (seq !== view.seq) return;
        if (num === 1 && fallback()) return;
        view.message = String(e);
        view.next = null;
      }
      if (seq === view.seq) {
        view.loading = false;
        view.render();
      }
    }
    const { body } = show(view, '书海', [
      choose,
      action('刷新', () => (cats.length ? load(1, true) : sea()), 'refresh'),
      action('搜书', () => navigate('search'), 'search', 'bk-btn bk-end'),
    ]);
    const categorySeq = (view.categorySeq = (view.categorySeq || 0) + 1);
    body.before(nav);
    if (view.source !== s.bookSourceUrl) {
      view.seq = (view.seq || 0) + 1;
      Object.assign(view, { source: s.bookSourceUrl, category: 0, page: 0, loading: false, items: [] });
    }
    if (!view.page && !view.loading) {
      view.message = '正在读取分类…';
      view.render();
    }
    try {
      cats = await fetchPage.categories(s);
      if (!cats.length) throw Error('此书源没有可用分类');
    } catch (e) {
      if (categorySeq !== view.categorySeq || fallback()) return;
      view.message = String(e);
      view.render();
      return;
    }
    if (categorySeq !== view.categorySeq || !body.isConnected) return;
    if (!cats[view.category]) view.category = 0;
    function selectCategory(i) {
      if (i === view.category && view.page) return;
      view.category = i;
      view.manual = true;
      tabs();
      load(1);
    }
    function tabs() {
      nav.replaceChildren(
        ...cats.map(({ title }, i) => {
          const tab = action(title, () => selectCategory(i), null, 'bk-category');
          tab.setAttribute('aria-pressed', String(view.category === i));
          return tab;
        }),
      );
    }
    tabs();
    if (!view.loading && !view.page) load(1);
  }
  return { sea, search };
}
