import { action, cover, dialog, el, group, input } from './controls.js';
import { matching, searchMany, align } from './search.js';
import { shelfPicker } from './shelves.js';

// 换源时复用搜书的站点与目录。浏览候选不修改原书，验证正文后才提交。
export function changeBookSource(ctx, book, choices = [], onChange) {
  const current = { ...book };
  const sites = [current];
  for (const other of choices)
    if (matching(current, other) && !sites.some((b) => b.source === other.source)) sites.push({ ...other });
  return bookDetail(ctx, { current, choices: sites }, null, () => {}, { book, onChange, findMore: true });
}

export function bookDetail(ctx, item, target, redraw, options = {}) {
  const replacing = options.book;
  const { state, client, call, changed, perform, toast } = ctx;
  const original = item.current;
  const art = group('portrait'),
    title = el('h2', '', original.title);
  const caption = el('div', 'bk-muted'),
    description = el('p', 'bk-synopsis');
  const sites = group('sites'),
    siteStatus = el('span', 'bk-muted'),
    toc = group('chapters');
  const query = input('查找章节', '', 'search'),
    count = el('strong', '', '目录'),
    current = el('span', 'bk-muted');
  const shelf = !replacing && shelfPicker({ ...state, shelfId: target });
  let selected = original,
    chapters = [],
    ticket = 0,
    reverse = false,
    searching,
    loaded = false;
  const sourceFor = (b) => state.sources.find((s) => s.bookSourceUrl === b.source);
  const existing = () =>
    state.books.find((b) => !b.removed && b.url === selected.url && b.source === selected.source);
  const error = el('small', 'bk-switchError');
  let saving = false;
  async function commit(index) {
    if (!loaded || saving) return;
    const token = ticket;
    const target = index ?? align(chapters, replacing.chapterTitle, replacing.chapter || 0);
    const chapter = chapters[target],
      next = selected;
    const same = next.source === replacing.source;
    const offset = index == null && chapter.title === replacing.chapterTitle ? replacing.offset || 0 : 0;
    const valid = () => token === ticket && d.open && !d.classList.contains('closing');
    saving = true;
    error.textContent = '正在验证正文…';
    try {
      const text = await client.content(sourceFor(next), chapter);
      if (!valid()) return;
      const position = {
        source: next.source,
        url: next.url,
        chapter: target,
        chapterTitle: chapter.title,
        latest: chapters.at(-1).title,
        offset,
        progress: target / chapters.length,
      };
      if (options.onChange) {
        await options.onChange({ next, chapters, text, position, choices: item.choices, valid });
      } else {
        if (!same) {
          await call('switch', { ...position, id: replacing.id, keepReadTime: true });
          await changed();
          toast('已切换至' + sourceFor(next).bookSourceName);
        }
        if (index != null)
          await call('open', {
            id: replacing.id,
            choices: item.choices,
            start: { title: chapter.title, url: chapter.url, index },
          });
      }
      if (valid()) d.close();
    } catch (e) {
      if (valid())
        error.textContent = String(e)
          .replace(/^Error: /, '')
          .slice(0, 100);
    } finally {
      saving = false;
      syncButtons();
    }
  }
  function openChapter(ch, index) {
    if (replacing) return commit(index);
    readChapter({ title: ch.title, url: ch.url, index });
  }
  async function readChapter(start) {
    try {
      const record = existing();
      await call('open', {
        ...(record ? { id: record.id } : { preview: selected }),
        choices: item.choices,
        start,
      });
    } catch (e) {
      toast(String(e), true);
    }
  }
  const add =
    !replacing &&
    action(
      '加入书架',
      perform(async () => {
        await call('online', { ...selected, shelfId: shelf.value, addToShelf: true });
        await changed();
        syncButtons();
        redraw();
        toast('已加入书架');
      }),
      'plus',
    );
  const start = action(
    '开始阅读',
    () => (replacing ? commit() : readChapter()),
    replacing ? 'refresh' : 'book',
    'primary',
  );
  const syncButtons = () => {
    if (replacing) {
      const same = selected.source === replacing.source;
      const label = same ? '当前书源' : '使用此书源';
      start.querySelector('span').textContent = label;
      start.setAttribute('aria-label', label);
      start.disabled = same || !loaded || saving;
      return;
    }
    const book = existing(),
      joined = book?.shelves.includes(shelf.value);
    add.querySelector('span').textContent = joined ? '已在书架' : '加入书架';
    add.setAttribute('aria-label', joined ? '已在书架' : '加入书架');
    start.querySelector('span').textContent = book?.lastRead ? '继续阅读' : '开始阅读';
  };
  if (shelf) shelf.onchange = syncButtons;
  const sort = action(
    '倒序',
    () => {
      reverse = !reverse;
      sort.querySelector('span').textContent = reverse ? '正序' : '倒序';
      drawChapters();
    },
    null,
    'bk-quiet',
  );
  const retry = action('刷新', () => load(selected, true), 'refresh', 'bk-quiet');
  const find = action(
    '查找更多',
    () => {
      if (searching) {
        searching.abort();
        return;
      }
      const controller = (searching = new AbortController());
      find.querySelector('span').textContent = '停止';
      searchMany(
        state.sources.filter((s) => !item.choices.some((b) => b.source === s.bookSourceUrl)),
        original.title,
        client,
        {
          signal: controller.signal,
          found(b) {
            if (!matching(original, b) || item.choices.some((c) => c.source === b.source)) return;
            item.choices.push(b);
            drawSites();
            redraw();
          },
          progress(n, total) {
            siteStatus.textContent = n + ' / ' + total;
          },
        },
      ).finally(() => {
        searching = null;
        siteStatus.textContent = '';
        find.querySelector('span').textContent = '查找更多';
      });
    },
    'search',
    'bk-quiet',
  );
  const head = group(
    'bookHead',
    art,
    group('copy', title, caption, description, group('join', start, shelf, replacing ? error : add)),
  );
  const catalog = group('chapterPane', group('row', count, query, sort, retry), current, toc);
  const body = group(
    'bookDetail',
    head,
    group(
      'detailBody',
      group('sitePane', group('row', el('strong', '', '可读站点'), siteStatus, find), sites),
      catalog,
    ),
  );
  const d = dialog(replacing ? '切换书源' : '书籍详情', body);
  d.classList.add('bk-detail');
  d.addEventListener(
    'close',
    () => {
      ticket++;
      searching?.abort();
      clearInterval(watch);
    },
    { once: true },
  );
  let previousSize = 0;
  const watch = replacing
    ? null
    : setInterval(() => {
        if (previousSize !== item.choices.length) {
          drawSites();
          describe(selected, chapters.info || {});
        }
      }, 450);
  function drawSites() {
    previousSize = item.choices.length;
    sites.replaceChildren(
      ...item.choices.map((b) => {
        const name = sourceFor(b)?.bookSourceName || '书源已移除';
        const control = el('button', 'bk-site');
        control.setAttribute('aria-pressed', String(selected.source === b.source));
        control.onclick = () => {
          if (selected !== b || !loaded) load(b);
        };
        const detail = b.latest || b.author || '查看目录';
        control.title = name + ' · ' + detail;
        control.append(el('strong', 'bk-ellipsis', name), el('small', 'bk-ellipsis', detail));
        return control;
      }),
    );
  }
  function drawChapters() {
    toc.replaceChildren();
    const word = query.value.trim().toLowerCase();
    const book = replacing || existing(),
      pos = book?.lastRead ? align(chapters, book.chapterTitle, book.chapter) : -1;
    let rows = chapters
      .map((ch, index) => ({ ch, index }))
      .filter(({ ch }) => ch.title.toLowerCase().includes(word));
    if (reverse) rows.reverse();
    const more = () => {
      const part = rows.splice(0, 120);
      const fragment = document.createDocumentFragment();
      for (const { ch, index } of part) {
        const entry = el('button', 'bk-chapter');
        entry.title = ch.title;
        entry.append(el('span', 'bk-ellipsis', ch.title));
        if (index === pos) {
          entry.append(el('small', '', '读至'));
          entry.classList.add('active');
        } else if (ch.isVip && !ch.title.includes('VIP')) entry.append(el('small', '', 'VIP'));
        entry.onclick = () => openChapter(ch, index);
        fragment.append(entry);
      }
      if (rows.length) {
        const button = action(
          '加载更多章节',
          () => {
            button.remove();
            more();
          },
          null,
          'bk-quiet',
        );
        fragment.append(button);
      }
      toc.append(fragment);
    };
    if (rows.length) more();
    else toc.append(el('span', 'bk-muted', '没有匹配章节'));
    toc.scrollTop = 0;
  }
  query.oninput = () => {
    if (loaded) drawChapters();
  };
  function describe(b, info = {}) {
    const candidates = [b, ...item.choices.filter((x) => x !== b)];
    const author = [b.author, info.author, ...candidates.map((x) => x.author)].find(Boolean) || '';
    const words = String(info.words || b.words || '').replace(/\s+/g, '');
    const size = /^\d+$/.test(words) ? Number(words).toLocaleString('zh-CN') + ' 字' : words;
    const coverUrl = info.cover || candidates.find((x) => x.cover)?.cover;
    art.replaceChildren(cover({ ...b, author, cover: coverUrl }));
    caption.textContent = [author, ...b.kinds.filter((k) => k !== author && k !== b.title).slice(0, 3), size]
      .filter(Boolean)
      .join('  ·  ');
    const summaries = [b.intro, info.intro, ...candidates.map((row) => row.intro)].filter(Boolean).map((t) =>
      t
        .split(/\n+/)
        .map((v) => v.trim())
        .filter(
          (v) =>
            v &&
            !/^(?:更新时间|更新日期|最新章节|📌|作者|字数|分类)[：:\s]/.test(v) &&
            !/^https?:\/\//i.test(v) &&
            v !== b.title &&
            v !== author &&
            !(v.startsWith(b.title) && v.endsWith('著')),
        )
        .join(' '),
    );
    description.textContent =
      summaries.find((text) => text.length > 45) || summaries.find((text) => text.length > 8) || '';
    description.title = description.textContent;
    description.onclick = () => description.classList.toggle('expanded');
  }
  async function load(b, refresh = false) {
    if (saving) return;
    error.textContent = '';
    query.value = '';
    description.classList.remove('expanded');
    selected = item.current = b;
    loaded = false;
    chapters = [];
    const token = ++ticket;
    describe(b);
    drawSites();
    syncButtons();
    redraw();
    query.disabled = true;
    sort.disabled = true;
    toc.replaceChildren(el('p', 'bk-muted', '正在加载目录…'));
    count.textContent = '目录';
    current.textContent = b.latest ? '最新 · ' + b.latest : '';
    try {
      const rows = await client.catalog(sourceFor(b), b, refresh);
      if (token !== ticket || !d.open) return;
      loaded = true;
      chapters = rows;
      syncButtons();
      b.total = chapters.length;
      b.latest = chapters.at(-1).title;
      describe(b, rows.info || {});
      count.textContent = '目录 · ' + b.total;
      current.textContent = '最新 · ' + b.latest;
      query.disabled = false;
      sort.disabled = false;
      drawChapters();
      drawSites();
      redraw();
    } catch (e) {
      if (token !== ticket || !d.open) return;
      toc.replaceChildren(
        group(
          'tocError',
          el('strong', '', '目录加载失败'),
          el('span', 'bk-muted', String(e).slice(0, 180)),
          action('重试', () => load(b, true), 'refresh'),
        ),
      );
    }
  }
  load(original);
  if (options.findMore && item.choices.length === 1) find.click();
  return d;
}
