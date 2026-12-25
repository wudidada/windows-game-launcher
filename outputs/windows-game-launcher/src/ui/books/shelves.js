import { action, dialog, el, field, group, input, select } from './controls.js';
import { canSync } from './model.js';

const key = 'youji-books-active-shelf';
export function rememberShelf(state, id) {
  state.shelfId = id;
  localStorage.setItem(key, id);
}
export function restoreShelf(state) {
  const id = state.shelfId || localStorage.getItem(key);
  state.shelfId = state.shelves.some((s) => s.id === id) ? id : 'default';
}
export function shelfPicker(state) {
  const node = select(
    '目标书架',
    state.shelves.map((s) => [s.id, s.name + (s.sync ? '' : ' · 仅本机')]),
    state.shelfId,
  );
  node.classList.add('bk-target');
  return node;
}
export function membership(state, b) {
  const choices = group('choices'),
    hint = el('small', 'bk-muted');
  const inputs = state.shelves.map((s) => {
    const label = el('label', 'bk-choice');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = b.shelves.includes(s.id);
    box.value = s.id;
    label.append(box, el('span', '', s.name));
    if (!s.sync) label.append(el('small', '', '仅本机'));
    choices.append(label);
    return box;
  });
  const ids = () => inputs.filter((i) => i.checked).map((i) => i.value);
  const update = () => {
    const selected = ids();
    hint.textContent = !selected.length
      ? '请至少选择一个书架'
      : !canSync(state.shelves, selected)
        ? '含仅本机书架，这本书不参与同步。'
        : !canSync(state.shelves, b.shelves)
          ? '保存后这本书将参与 WebDAV 同步。'
          : '';
    hint.hidden = !hint.textContent;
  };
  choices.onchange = update;
  update();
  return { element: group('membership', el('span', 'bk-muted', '所属书架'), choices, hint), ids };
}
function iconAction(label, click, glyph) {
  const b = action('', click, glyph, 'bk-tool');
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
}
export function shelfTabs(ctx) {
  const { state, navigate, call, changed } = ctx;
  const row = group('tabs');
  const count = (s) => state.books.filter((b) => !b.removed && b.shelves.includes(s.id)).length;
  const choose = (id) => {
    rememberShelf(state, id);
    navigate('shelf');
  };
  function editor(shelf) {
    const fixed = shelf?.id === 'default';
    const name = input('书架名称', shelf?.name || '');
    name.maxLength = 32;
    name.disabled = fixed;
    const toggle = el('input');
    toggle.type = 'checkbox';
    toggle.checked = shelf?.sync ?? false;
    const sync = el('label', 'bk-choice');
    sync.append(toggle, el('span', '', '同步到 WebDAV'));
    const hint = el('small', 'bk-muted');
    toggle.onchange = () => {
      hint.textContent = toggle.checked
        ? '本架图书、进度和评价将参与同步。'
        : '仅保存在本机，已上传的副本会保留。';
    };
    toggle.onchange();
    const error = el('div', 'bk-warning');
    const form = group('form', field('名称', name), sync, hint, error);
    const d = dialog(shelf ? '编辑书架' : '新建书架', form);
    const submit = action(
      shelf ? '保存' : '创建',
      async () => {
        try {
          const id = await call('shelf', {
            action: shelf ? 'update' : 'create',
            id: shelf?.id,
            name: name.value.trim(),
            sync: toggle.checked,
          });
          d.close();
          if (!shelf) rememberShelf(state, id);
          await changed();
          if (!shelf) choose(id);
        } catch (e) {
          error.textContent = String(e);
        }
      },
      null,
      'primary',
    );
    name.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) submit.click();
    };
    const actions = group(
      'actions',
      action('取消', () => d.close()),
      submit,
    );
    if (shelf && !fixed)
      actions.prepend(
        action(
          '删除书架',
          () => {
            const msg =
              '保留书籍。没有其他归属的书将移入默认书架。' +
              (!shelf.sync ? '移出仅本机书架后，图书可能参与同步。' : '');
            form.replaceChildren(
              el('p', '', '删除「' + shelf.name + '」？'),
              el('p', 'bk-muted', msg),
              error,
              group(
                'actions',
                action('取消', () => d.close()),
                action(
                  '确认删除',
                  async () => {
                    try {
                      await call('shelf', { action: 'delete', id: shelf.id });
                      if (state.shelfId === shelf.id) rememberShelf(state, 'default');
                      d.close();
                      await changed();
                    } catch (e) {
                      error.textContent = String(e);
                    }
                  },
                  null,
                  'bk-btn danger',
                ),
              ),
            );
          },
          'trash',
          'bk-btn danger',
        ),
      );
    form.append(actions);
    if (!fixed) name.focus();
  }
  function manager() {
    const body = group('form'),
      d = dialog('管理书架', body);
    function draw() {
      body.replaceChildren();
      const error = el('div', 'bk-warning');
      state.shelves.forEach((s, i) => {
        const line = group(
          'shelfRow',
          group(
            'copy',
            el('strong', '', s.name),
            el('small', '', count(s) + ' 本 · ' + (s.sync ? '参与同步' : '仅本机')),
          ),
        );
        for (const [delta, label] of [
          [-1, '上移'],
          [1, '下移'],
        ]) {
          if (!i) continue;
          const btn = action(label, async () => {
            try {
              await call('shelf', { action: 'move', id: s.id, direction: delta });
              await ctx.refresh();
              draw();
            } catch (e) {
              error.textContent = String(e);
            }
          });
          btn.disabled = i + delta < 1 || i + delta >= state.shelves.length;
          line.append(btn);
        }
        line.append(
          action(
            '编辑',
            () => {
              d.close();
              editor(s);
            },
            'edit',
          ),
        );
        body.append(line);
      });
      body.append(
        error,
        group(
          'actions',
          action(
            '新建书架',
            () => {
              d.close();
              editor();
            },
            'plus',
            'primary',
          ),
        ),
      );
    }
    draw();
  }
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', '切换书架');
  for (const s of state.shelves) {
    const tab = action(s.name, () => choose(s.id), null, 'bk-tab');
    tab.setAttribute('aria-pressed', String(s.id === state.shelfId));
    tab.title = s.name + ' · ' + count(s) + ' 本 · ' + (s.sync ? '参与同步' : '仅本机');
    if (!s.sync) tab.append(el('small', '', '本机'));
    tab.oncontextmenu = (e) => {
      e.preventDefault();
      editor(s);
    };
    row.append(tab);
  }
  requestAnimationFrame(() => {
    const selected = row.querySelector('[aria-pressed="true"]');
    if (selected) row.scrollLeft = selected.offsetLeft - (row.clientWidth - selected.offsetWidth) / 2;
  });
  return group(
    'shelfBar',
    row,
    iconAction('新建书架', () => editor(), 'plus'),
    iconAction('管理书架', manager, 'settings'),
  );
}
