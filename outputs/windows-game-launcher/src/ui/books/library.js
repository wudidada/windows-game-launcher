import { changeBookSource } from './detail.js';
import { open, save } from '@tauri-apps/plugin-dialog';
import { action, cover, dialog, el, field, group, input, select } from './controls.js';
import { membership, rememberShelf, shelfPicker, shelfTabs } from './shelves.js';
import { canSync, format, ratings, selectBooks, words } from './model.js';

export function library(ctx) {
  const { state, perform, call, toast, changed, navigate } = ctx;
  const go = (key, value) => {
    if (state.page === 'trash' || key === 'format' || key === 'rating') {
      navigate(state.page, { folder: state.folder, filter: [key, value], origin: state.origin });
      return;
    }
    const { page, folder, filter, q, origin } = state;
    navigate('all', {
      filter: [key, value],
      origin: origin || (page === 'shelf' ? { page, folder, filter, q } : null),
    });
  };
  function remove(b, permanent, parent) {
    const msg = permanent
      ? '将清除本书的游迹归档、评价和阅读记录，无法撤销。'
      : '将移除本书的游迹归档和收藏夹关联，保留评价和阅读记录。';
    const body = group(
      'form',
      el(
        'p',
        '',
        msg +
          (state.dav.url && canSync(state.shelves, b.shelves) ? ' 下次同步时也会移除 WebDAV 归档。' : '') +
          ' 原始导入文件不受影响。',
      ),
    );
    const d = dialog((permanent ? '彻底删除' : '移入垃圾站') + '《' + b.title + '》？', body);
    body.append(
      group(
        'actions',
        action('取消', () => d.close()),
        action(
          permanent ? '彻底删除' : '移入垃圾站',
          perform(async () => {
            await call(permanent ? 'delete' : 'trash', { id: b.id });
            d.close();
            parent?.close();
            await changed();
          }),
          null,
          'bk-btn danger',
        ),
      ),
    );
  }
  function edit(b) {
    const title = input('书名', b.title),
      author = input('作者', b.author),
      kinds = input('类别', b.kinds.join('，'));
    const review = input('写下你的评价', b.review, 'textarea');
    const folders = ctx.folderChoices(b);
    const assigned = membership(state, b);
    const rating = select('评分', ['未评分', ...ratings], b.rating || '未评分', () => {});
    const body = group(
      'form',
      group(
        'editor',
        cover(b),
        group('form', title, author, kinds, group('row', el('span', 'bk-muted', '评分'), rating)),
      ),
      b.intro && el('p', 'bk-intro', b.intro),
      !b.removed && assigned.element,
      !b.removed && folders.element,
    );
    body.append(review);
    const d = dialog('书籍详情', body);
    const buttons = group('actions');
    if (!b.removed && b.lastRead)
      body.append(
        el(
          'p',
          'bk-muted',
          '已读 ' +
            Math.round(b.progress * 100) +
            '% · ' +
            Math.floor(b.seconds / 60) +
            ' 分钟 · ' +
            new Date(b.lastRead).toLocaleDateString('zh-CN'),
        ),
      );
    if (!b.removed && b.hash)
      buttons.append(
        action(
          '导出',
          perform(async () => {
            const path = await save({
              defaultPath: b.title.replace(/[\\/:*?"<>|]/g, '_') + '.' + b.ext,
              filters: [{ name: format(b), extensions: [b.ext] }],
            });
            if (path) {
              await call('export', { id: b.id, path });
              toast('图书已导出');
            }
          }),
          'download',
        ),
      );
    if (!b.removed) buttons.append(action('移入垃圾站', () => remove(b, false, d)));
    buttons.append(
      action('彻底删除', () => remove(b, true, d), null, 'bk-btn danger'),
      action(
        '保存',
        perform(async () => {
          const ids = assigned.ids();
          if (!b.removed && !ids.length) {
            body.querySelector('input[type=checkbox]')?.focus();
            return;
          }
          await call('edit', {
            shelves:
              !b.removed && (b.shelves.length !== ids.length || ids.some((id) => !b.shelves.includes(id)))
                ? ids
                : undefined,
            id: b.id,
            title: title.value,
            author: author.value,
            kinds: words(kinds.value),
            folders: [...folders.values],
            rating: rating.value === '未评分' ? '' : rating.value,
            review: review.value,
          });
          d.close();
          await changed();
        }),
        null,
        'primary',
      ),
    );
    body.append(buttons);
  }
  function card(b) {
    const node = el('article', 'bk-card');
    const read = () => (b.removed ? edit(b) : call('open', { id: b.id }));
    const front = action('', perform(read), null, 'bk-front');
    front.setAttribute('aria-label', (b.removed ? '查看评价 ' : '阅读 ') + b.title);
    front.append(cover(b));
    const details = el('button', 'bk-more', '⋯');
    details.onclick = (e) => menu(e);
    details.setAttribute('aria-label', b.title + ' 详情与评价');
    details.title = '更多操作';
    const name = action(b.title, () => edit(b), null, 'bk-title');
    name.title = b.title;
    const info = group('cardInfo', group('name', name, details));
    node.append(front, info);
    const meta = group('by');
    if (b.author) meta.append(action(b.author, () => go('author', b.author), null, 'bk-author'));
    if (!b.removed) {
      const site = b.source && state.sources.find((s) => s.bookSourceUrl === b.source)?.bookSourceName;
      const label = el('small', 'bk-ellipsis', site || format(b));
      label.title = label.textContent;
      meta.append(label);
    }
    info.append(meta);
    if (!b.removed && (state.page === 'all' || state.folder)) {
      const refs = state.shelves.filter((s) => b.shelves.includes(s.id));
      info.append(
        group(
          'chips',
          ...refs.map((s) =>
            action(
              s.name,
              () => {
                rememberShelf(state, s.id);
                navigate('shelf');
              },
              'book',
              'bk-chip',
            ),
          ),
        ),
      );
    }
    const chips = group('chips');
    if (b.rating) chips.append(action(b.rating, () => go('rating', b.rating), null, 'bk-chip rated'));
    const kinds = b.kinds.filter((k) => k !== b.title && k !== b.author);
    const limit = b.rating ? 1 : 2;
    for (const k of kinds) {
      const tag = action(k, () => go('kind', k), null, 'bk-chip');
      tag.title = k;
      chips.append(tag);
    }
    if (kinds.length > limit) {
      const extra = Array.from(chips.children).slice(limit - kinds.length);
      const expand = action('', () => toggle(!extra[0].hidden), null, 'bk-chip');
      function toggle(collapsed) {
        for (const tag of extra) tag.hidden = collapsed;
        chips.classList.toggle('expanded', !collapsed);
        expand.textContent = collapsed ? '+' + extra.length : '收起';
        expand.setAttribute('aria-expanded', String(!collapsed));
        expand.title = collapsed ? extra.map((t) => t.title).join('、') : '收起';
      }
      toggle(true);
      chips.append(expand);
    }
    if (chips.children.length) info.append(chips);
    if (b.review) info.append(el('p', 'bk-review', b.review));
    if (!b.removed) {
      if (b.source && b.latest) {
        const latest = el('small', 'bk-ellipsis bk-muted', '最新 · ' + b.latest);
        latest.title = b.latest;
        info.append(latest);
      }
      const status = action('', perform(read), null, 'bk-resume');
      const title = b.lastRead ? b.chapterTitle || '继续阅读' : '开始阅读';
      status.title = title;
      status.append(el('span', 'bk-ellipsis', title));
      if (b.lastRead) {
        const value = (b.progress * 100).toFixed(1).replace(/\.0$/, '') + '%';
        const track = el('i', 'bk-track');
        track.style.setProperty('--progress', value);
        status.append(el('span', 'bk-percent', value), track);
      }
      info.append(status);
    }
    const menu = (e) => {
      e.preventDefault();
      ctx.menu.open(
        b.title,
        [
          [...(!b.removed ? [['继续阅读', 'book', read]] : []), ['详情与评价', 'info', () => edit(b)]],
          b.removed
            ? []
            : [
                ['所属书架', 'library', () => edit(b)],
                ['加入收藏夹', 'collection', () => ctx.chooseFolder(b)],
                ...(!b.hash
                  ? [
                      ['切换书源', 'refresh', () => changeBookSource(ctx, b)],
                      ['下载全本', 'download', () => ctx.download(b)],
                    ]
                  : []),
              ],
          [
            ...(!b.removed ? [['移入垃圾站', 'trash', () => remove(b, false)]] : []),
            ['彻底删除', 'close', () => remove(b, true)],
          ],
        ],
        e,
      );
    };
    node.oncontextmenu = menu;
    return node;
  }
  function importing() {
    const body = group('form');
    const picker = shelfPicker(state);
    body.append(field('导入到', picker));
    const d = dialog('导入图书', body);
    for (const [label, directory] of [
      ['选择 TXT / EPUB', false],
      ['一次性导入目录', true],
    ]) {
      body.append(
        action(
          label,
          perform(async () => {
            const selection = await open(
              directory
                ? { directory: true }
                : { multiple: true, filters: [{ name: '图书', extensions: ['txt', 'epub'] }] },
            );
            if (!selection) return;
            body.replaceChildren(el('p', '', '正在归档…'));
            try {
              const result = await call('import', { paths: [selection].flat(), shelfId: picker.value });
              if (result.added || result.skipped) rememberShelf(state, picker.value);
              await changed();
              if (result.added || result.skipped) navigate('shelf');
              const msg = '新增 ' + result.added + ' 本 · 已有 ' + result.skipped + ' 本';
              if (result.errors.length)
                body.replaceChildren(
                  el('p', '', msg + ' · 失败 ' + result.errors.length + ' 本'),
                  el('pre', 'bk-report', result.errors.join('\n')),
                );
              else {
                d.close();
                toast(msg);
              }
            } catch (e) {
              body.replaceChildren(el('p', '', String(e)));
            }
          }),
          directory ? 'folder' : 'book',
        ),
      );
    }
  }
  function render() {
    const trash = state.page === 'trash';
    const title = state.folder || (trash ? '垃圾站' : state.page === 'all' ? '全部图书' : '我的书架');
    const grid = group('grid'),
      count = el('span', 'bk-count');
    const query = input('书名、作者、类别、评价', state.q, 'search');
    const draw = () => {
      const selected = selectBooks(state.books, { ...state, trash });
      count.textContent = selected.length + ' 本';
      grid.replaceChildren();
      const more = () => {
        const batch = selected.splice(0, grid.children.length ? 60 : state.shown || 60);
        grid.append(...batch.map(card));
        state.shown = Math.max(60, grid.children.length);
        if (selected.length) {
          const next = action(
            '加载更多',
            () => {
              next.remove();
              more();
            },
            null,
            'bk-btn bk-next',
          );
          grid.append(next);
        }
      };
      if (selected.length) more();
      else
        grid.append(
          group(
            'empty',
            el('h3', '', state.q || state.filter ? '没有匹配的图书' : trash ? '垃圾站为空' : '书架还是空的'),
            !trash && !state.q && !state.filter && action('导入图书', importing, 'plus', 'primary'),
          ),
        );
    };
    query.oninput = () => {
      state.q = query.value;
      draw();
    };
    const header = group(
      'head',
      state.origin && action('返回', () => navigate(state.origin.page, state.origin), 'back'),
      el('h1', '', title),
      count,
      query,
      !trash && action('导入', importing, 'plus', 'primary'),
    );
    const controls = group('bar');
    if (!trash)
      controls.append(
        select('排序', ['最近阅读', '最近添加', '书名', '评分'], state.sort, (value) => {
          state.sort = value;
          draw();
        }),
      );
    const filter = state.filter;
    if (filter)
      controls.append(
        action(
          filter[1],
          () => {
            state.filter = null;
            render();
          },
          'close',
          'bk-chip rated',
        ),
      );
    else
      controls.append(
        select('筛选', ['全部格式', '在线', 'TXT', 'EPUB'], '全部格式', (v) => {
          if (v !== '全部格式') go('format', v);
        }),
        select('评分', ['全部评分', ...ratings], '全部评分', (v) => {
          if (v !== '全部评分') go('rating', v);
        }),
      );
    controls.append(
      action(
        '搜书',
        () => navigate('search', { q: query.value || filter?.[1] || '' }),
        'search',
        'bk-btn bk-end',
      ),
    );
    const tabs = state.page === 'shelf' && !state.folder ? [shelfTabs(ctx)] : [];
    state.element.replaceChildren(header, ...tabs, controls, grid);
    draw();
  }
  return render;
}
