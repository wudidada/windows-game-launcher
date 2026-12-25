import { manageOrganizationDialog } from '../organization-manager.js';
import { action, dialog, el, group, input } from './controls.js';

export function collectionData(state) {
  const books = state.books.filter((b) => !b.removed);
  const byCollection = new Map(state.folders.map((name) => [name, new Set()]));
  for (const b of books) for (const name of b.folders) byCollection.get(name)?.add(b.id);
  return {
    collections: state.folders.map((name) => ({ id: name, name })),
    gameCollections: books.map((b) => [b.id, b.folders]),
    byCollection,
  };
}

export function folderManager(ctx) {
  const { state, call, changed, perform, toast } = ctx;
  async function update(old, name) {
    if (name !== null && !name.trim()) throw Error('请输入收藏夹名称');
    if (name?.trim() === old) return;
    await call('folder', { old, name: name?.trim() || '' });
    if (old && state.folder === old) state.folder = name?.trim() || '';
    await changed();
  }
  function manage(openCreate) {
    return manageOrganizationDialog('collection', {
      openCreate,
      maxNameLength: 32,
      itemUnit: '本书',
      collectionHint: '整理书架中的收藏，按自己的习惯排列。',
      deleteHint: '只移除收藏夹及归属关系，书籍、评价和阅读进度都会保留。',
      onError: (e) => toast(String(e), true),
      organizationData: () => collectionData(state),
      organizationCreate: (_, name) => update('', name),
      organizationRename: (_, old, name) => update(old, name),
      organizationDelete: (_, old) => update(old, null),
      organizationReorder: async (order) => {
        await call('folder', { order });
        await changed();
      },
    });
  }
  ctx.manageFolders = () => manage(false);
  ctx.newFolder = () => manage(true);
  ctx.folderChoices = (b) => {
    const values = new Set(b.folders);
    const choices = group('choices');
    function option(name) {
      const label = el('label', 'bk-choice'),
        check = el('input');
      check.type = 'checkbox';
      check.checked = values.has(name);
      check.onchange = () => (check.checked ? values.add(name) : values.delete(name));
      label.append(check, el('span', '', name));
      return label;
    }
    const name = input('新收藏夹名称');
    name.maxLength = 32;
    const create = action(
      '创建',
      perform(async () => {
        const value = name.value.trim();
        await update('', value);
        values.add(value);
        const entry = option(value);
        add.before(entry);
        name.value = '';
        toggle(false);
        entry.scrollIntoView({ block: 'nearest' });
      }),
      null,
      'bk-btn',
    );
    const add = action('新建收藏夹', () => toggle(true), 'plus', 'bk-quiet');
    const form = group(
      'row',
      name,
      create,
      action('取消', () => toggle(false), null, 'bk-quiet'),
    );
    function toggle(on) {
      form.hidden = !on;
      add.hidden = on;
      if (on) name.focus();
    }
    name.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        create.click();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        toggle(false);
      }
    };
    toggle(false);
    choices.append(...state.folders.map(option), add);
    return { element: group('membership', el('span', 'bk-muted', '收藏夹'), choices, form), values };
  };
  ctx.chooseFolder = (b) => {
    const { element, values } = ctx.folderChoices(b);
    const body = group('form', element);
    const d = dialog('收藏《' + b.title + '》', body);
    body.append(
      group(
        'actions',
        action('取消', () => d.close()),
        action(
          '保存',
          perform(async () => {
            await call('edit', { ...b, folders: [...values], shelves: undefined });
            d.close();
            await changed();
          }),
          null,
          'primary',
        ),
      ),
    );
  };
}
