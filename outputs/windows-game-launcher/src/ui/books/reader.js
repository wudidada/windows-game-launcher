import { chapterCache, paragraphs, createTextSearch } from './reader-search.js';
import { sourceClient } from './engine.js';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { catalog, chapterText } from './sources.js';
import { listen } from '@tauri-apps/api/event';
import { icon, el } from '../../lib/dom.js';
import { mountReaderSettings, paintRange } from './reader-settings.js';
import { mountWindowControls } from '../window-controls.js';
import { createNavigation } from './reader-navigation.js';
import { changeBookSource } from './detail.js';
import './books.css';
import { align } from './search.js';
import './reader.css';

const win = getCurrentWindow();
let id = win.label.slice(5),
  book,
  preview = false,
  sources = [],
  choices = [];
const call = (op, args = {}) => invoke('books_call', { op, args: { id, ...args } });
const $ = (s) => document.querySelector(s),
  main = $('main'),
  article = $('article'),
  side = $('aside'),
  options = $('#options');
let index = 0,
  chapters = [],
  source,
  ready = false,
  started = 0,
  active = 0,
  dirty = false,
  queue = Promise.resolve(),
  serial = 0;
for (const [id, glyph] of [
  ['attach', 'plus'],
  ['catalog', 'list'],
  ['find', 'search'],
  ['sources', 'refresh'],
  ['size', 'settings'],
  ['theme', 'moon'],
]) {
  const btn = $('#' + id);
  btn.setAttribute('aria-label', btn.textContent);
  if (!btn.title) btn.title = btn.textContent;
  btn.replaceChildren(
    id === 'size' ? el('b', 'type-icon', 'Aa') : icon(glyph),
    el('span', '', btn.textContent),
  );
}
for (const pane of document.querySelectorAll('aside,section')) {
  const close = el('button', 'close-panel');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  close.onclick = () => panel();
  pane.prepend(close);
}
$('#prev').prepend(icon('chevron'));
$('#next').append(icon('chevron'));
$('#jump').oninput = () => {
  paintRange($('#jump'));
  $('#chapter').textContent = chapters[Number($('#jump').value)]?.title || '';
};
const settings = mountReaderSettings(
  article,
  () => (ready ? anchor() : 0),
  (offset) => {
    if (ready) {
      relocate(offset);
      update();
    }
  },
);
mountWindowControls($('header'), (error) => {
  controls(true);
  $('#progress').textContent = error;
});
const navigation = createNavigation(
  main,
  article,
  settings,
  () => ready,
  (dir) => show(index + dir, dir < 0 ? Infinity : 0),
);
const { anchor, relocate, turn, stop, nearEnd, proportion, goTo } = navigation;
$('#drag-strip').onpointerenter = () => {
  if (settings.hover) controls(true);
};
function controls(visible) {
  if (visible) stop();
  document.body.classList.toggle('controls-open', visible);
  for (const node of document.querySelectorAll('header,footer,#tools')) node.inert = !visible;
}
controls(false);
$('#autoRead').append(icon('play'));
$('#autoRead').onclick = () => {
  if (!ready) return;
  panel();
  controls(false);
  main.focus({ preventScroll: true });
  navigation.start();
};
function panel(target) {
  stop();
  if (target) controls(true);
  const reveal = target?.hidden;
  textSearch.cancel();
  for (const p of document.querySelectorAll('aside,section')) p.hidden = true;
  if (reveal) target.hidden = false;
  for (const [key, pane] of [
    ['catalog', side],
    ['find', $('#textSearch')],
    ['size', options],
    ['attach', $('#shelves')],
  ]) {
    $('#' + key).setAttribute('aria-expanded', String(!pane.hidden));
  }
  return reveal;
}
$('#size').onclick = () => panel(options);
function drawCatalog() {
  const query = $('aside input').value.toLowerCase();
  const fragment = document.createDocumentFragment();
  chapters.forEach(({ title }, i) => {
    if (!title.toLowerCase().includes(query)) return;
    const b = document.createElement('button');
    b.textContent = title;
    b.classList.toggle('current', index === i);
    b.onclick = () => show(i);
    fragment.append(b);
  });
  $('nav').replaceChildren(fragment);
  $('nav .current')?.scrollIntoView({ block: 'center' });
}
$('#catalog').onclick = () => {
  if (panel(side)) drawCatalog();
};
$('aside input').oninput = drawCatalog;
main.onclick = (e) => {
  if (e.target.closest('button') || !getSelection().isCollapsed) return;
  const open = document.body.classList.contains('controls-open');
  if (
    !open &&
    settings.click === '边缘翻页' &&
    (e.clientX < innerWidth / 4 || e.clientX > innerWidth * 0.75)
  ) {
    turn(e.clientX < innerWidth / 2 ? -1 : 1);
    return;
  }
  panel();
  controls(!open);
  main.focus({ preventScroll: true });
};
function fraction() {
  return (index + proportion()) / chapters.length;
}
function update() {
  if (!ready) return;
  if (document.body.classList.contains('paginated')) navigation.rememberAnchor();
  $('#progress').textContent =
    index + 1 + ' / ' + chapters.length + '　·　' + (fraction() * 100).toFixed(1) + '%';
  dirty = true;
}
function tick() {
  if (started) active += Math.min(Date.now() - started, 60000);
  started = ready && document.hasFocus() && !document.hidden ? Date.now() : 0;
}
function save() {
  if (!ready || preview) return queue;
  tick();
  if (!dirty && active < 1000) return queue;
  const args = {
    source: source?.bookSourceUrl,
    chapterTitle: chapters[index].title,
    latest: source && !chapters.partial ? chapters.at(-1).title : '',
    chapter: index,
    offset: anchor(),
    seconds: Math.floor(active / 1000),
    progress: fraction(),
  };
  dirty = false;
  active %= 1000;
  queue = queue
    .then(() => call('position', args))
    .catch((e) => {
      dirty = true;
      active += args.seconds * 1000;
      controls(true);
      $('#progress').textContent = '进度未保存 · ' + String(e);
    });
  return queue;
}
const fetchPage = sourceClient(call);
const cache = chapterCache();
const textSearch = createTextSearch(
  $('#textSearch'),
  () => {
    const rows = [];
    chapters.forEach((chapter, index) => {
      const text = chapter.text ?? cache.get(chapter);
      if (text) rows.push({ chapter, index, text });
    });
    return { rows, online: !$('#sources').hidden };
  },
  (hit) => show(hit.index, hit.offset, hit.text, false, hit),
);
function findInBook() {
  if (panel($('#textSearch'))) textSearch.open();
}
$('#find').onclick = findInBook;
let searchScroll = false;
async function show(i, offset = 0, prepared, preservePanel = false, hit) {
  if (i < 0 || i >= chapters.length) return;
  const token = ++serial;
  searchScroll = !!hit;
  save();
  ready = false;
  started = 0;
  if (!preservePanel) {
    panel();
    controls(false);
  }
  $('#prev').disabled = i === 0;
  $('#next').disabled = i === chapters.length - 1;
  index = i;
  $('#chapter').textContent = chapters[i].title;
  $('#jump').max = chapters.length - 1;
  $('#jump').value = i;
  paintRange($('#jump'));
  $('#total').textContent =
    (chapters.partial ? '仅部分目录 · ' : '共 ') + chapters.length + ' 章 · ' + chapters.at(-1).title;
  article.textContent = '正在打开…';
  main.scrollTop = 0;
  try {
    const chapter = chapters[i];
    const text = prepared ?? cache.get(chapter) ?? (await chapterText(source, chapter, fetchPage));
    if (serial !== token) return;
    const title = document.createElement('h1');
    title.textContent = chapter.title;
    const fragment = document.createDocumentFragment();
    fragment.append(title);
    const images = [];
    if (source) cache.put(chapter, text);
    for (const { line, image } of paragraphs(chapter, text)) {
      if (image) {
        const img = document.createElement('img');
        img.src = image;
        img.alt = '';
        images.push(img.decode().catch(() => {}));
        fragment.append(img);
        continue;
      }
      const p = el('p', '', line);
      if (hit && fragment.childElementCount === hit.offset) {
        p.replaceChildren(
          line.slice(0, hit.start),
          el('mark', '', line.slice(hit.start, hit.end)),
          line.slice(hit.end),
        );
      }
      fragment.append(p);
    }
    if (chapter.limited) {
      const hint = el('div', 'bk-limited', '此站点仅返回部分正文');
      const change = el('button', '', '切换书源');
      change.onclick = () => $('#sources').click();
      hint.append(change);
      fragment.append(hint);
    }
    await Promise.all(images);
    if (token !== serial) return;
    article.replaceChildren(fragment);
    if (!$('dialog[open]')) main.focus({ preventScroll: true });
    if (hit) {
      goTo(article.querySelector('mark'));
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (token === serial) searchScroll = false;
        }),
      );
    } else relocate(offset);
    ready = true;
    tick();
    update();
    if (!$('#textSearch').hidden) textSearch.open();
    save();
  } catch (e) {
    if (serial === token) failure(e, () => show(i, offset));
  }
}
function failure(e, retry) {
  const b = document.createElement('button');
  b.textContent = '重试';
  b.onclick = retry;
  const hint = el('div', 'error', String(e).replace(/^Error: /, ''));
  hint.append(b);
  if (!$('#sources').hidden) {
    const alternate = el('button', '', '切换书源');
    alternate.onclick = () => $('#sources').click();
    hint.append(alternate);
  }
  article.replaceChildren(hint);
}
let warmed;
main.onscroll = article.onscroll = () => {
  update();
  const next = chapters[index + 1];
  if (
    !ready ||
    !settings.preload ||
    searchScroll ||
    !source ||
    !next ||
    next.isVip ||
    next.isPay ||
    warmed === next ||
    cache.get(next)
  )
    return;
  if (nearEnd()) {
    warmed = next;
    fetchPage
      .content(source, next)
      .then((text) => cache.put(next, text))
      .catch(() => {});
  }
};
$('#prev').onclick = () => show(index - 1);
$('#next').onclick = () => show(index + 1);
window.addEventListener('keydown', (e) => {
  if ($('dialog[open]') || e.defaultPrevented || $('.custom-select-menu:popover-open')) return;
  if (e.ctrlKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if ($('#textSearch').hidden) findInBook();
    else textSearch.open();
    return;
  }
  if (e.key === 'Escape') {
    panel();
    controls(false);
    main.focus();
    return;
  }
  if (e.target.closest('input,select,.custom-select') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.toLowerCase() === 'm') $('#catalog').click();
  if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    const dir = e.key === 'ArrowLeft' ? -1 : 1;
    if (settings.method === '左右翻页') turn(dir);
    else show(index + dir);
  }
  if (['PageUp', 'PageDown', ' '].includes(e.key) && !e.target.matches('button')) {
    e.preventDefault();
    turn(e.key === 'PageUp' || e.shiftKey ? -1 : 1);
  }
});
setInterval(save, 15000);
window.addEventListener('blur', save);
window.addEventListener('focus', tick);
let closing = false,
  failedClose = false;
win.onCloseRequested(async (e) => {
  e.preventDefault();
  if (closing) return;
  closing = true;
  try {
    await save();
    if (dirty && !failedClose) {
      failedClose = true;
      controls(true);
      $('#progress').textContent = '进度未保存，再次关闭将退出';
      return;
    }
    await call('rememberWindow').catch(() => {});
    await win.destroy();
  } finally {
    closing = false;
  }
});
$('#jump').onchange = (e) => show(Number(e.target.value));
function heading() {
  $('#book').textContent = book.title;
  $('#origin').textContent = [preview ? '试读' : '', source?.bookSourceName || book.ext?.toUpperCase()]
    .filter(Boolean)
    .join(' · ');
  $('#attach').hidden = !preview;
}
$('#sources').onclick = () => {
  panel();
  const old = book;
  const position = {
    ...book,
    chapterTitle: chapters[index]?.title || book.chapterTitle,
    chapter: chapters.length ? index : book.chapter || 0,
    offset: ready ? anchor() : book.offset,
    lastRead: Date.now(),
  };
  const ctx = { state: { sources, books: [] }, client: fetchPage };
  changeBookSource(
    ctx,
    position,
    choices,
    async ({ next, chapters: rows, text, position: pos, choices: sites, valid }) => {
      await save();
      if (!valid() || old !== book) return;
      if (!preview && next.source !== old.source) await call('switch', pos);
      ready = false;
      choices = sites;
      book = { ...old, ...next };
      chapters = rows;
      source = sources.find((s) => s.bookSourceUrl === next.source);
      heading();
      await show(pos.chapter, pos.offset, text);
    },
  );
};
listen('reader-source-updated', () => {
  ready = false;
  dirty = false;
  active = 0;
  panel();
  controls(false);
  $('dialog[open]')?.close();
  init(true);
});
function attachOptions(shelves) {
  $('#attach').onclick = () => panel($('#shelves'));
  $('#target').replaceChildren();
  for (const shelf of shelves) {
    const add = el('button', '', shelf.name + (shelf.sync ? '' : ' · 仅本机'));
    add.onclick = async () => {
      if (!preview || add.disabled) return;
      add.disabled = true;
      try {
        const { title, author, kinds, intro, cover, latest, url, source } = book;
        id = await call('online', {
          title,
          author,
          kinds,
          intro,
          cover,
          latest,
          url,
          source,
          shelfId: shelf.id,
          addToShelf: true,
        });
        preview = false;
        panel();
        heading();
        dirty = true;
        active = 0;
        started = 0;
        tick();
        await save();
      } catch (e) {
        add.textContent = String(e);
        add.disabled = false;
      }
    };
    $('#target').append(add);
  }
}
function chapterIndex(start) {
  const found = chapters.findIndex((c) => c.url === start.url);
  return found >= 0 ? found : align(chapters, start.title, start.index || 0);
}
listen('reader-chapter', ({ payload }) => {
  if (chapters.length) show(chapterIndex(payload));
});
async function init(reload = false) {
  const token = ++serial;
  try {
    const data = await call('read');
    book = data.book;
    preview = data.preview;
    sources = data.sources || [];
    choices = data.choices || [];
    source = sources.find((s) => s.bookSourceUrl === book.source);
    $('#sources').hidden = !!data.chapters;
    heading();
    if (preview) attachOptions(data.shelves);
    const rows = data.chapters || (await catalog(source, book, fetchPage));
    if (token !== serial) return;
    chapters = rows;
    const start = reload ? null : data.start;
    const index = start ? chapterIndex(start) : align(rows, book.chapterTitle, book.chapter || 0);
    await show(index, start ? 0 : book.offset, undefined, true);
  } catch (e) {
    if (token === serial) {
      failure(e, () => init(reload));
    }
  }
}
init();
