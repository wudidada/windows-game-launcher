import { open } from '@tauri-apps/plugin-dialog';
import { action, dialog, el, field, group, input, select } from './controls.js';
import { parseSources } from './sources.js';
import { discoverable } from './engine.js';
import { words } from './model.js';
export function sourceTools(ctx) {
  const { state, call, toast, perform, menu } = ctx;
  let query = '',
    filter = '',
    status = '',
    limit = 60;
  async function store(sources) {
    await call('sources', { data: JSON.stringify(sources) });
    state.sources = sources;
    if (state.page === 'sources') sourceManager();
  }
  async function add(text) {
    const merged = new Map(state.sources.map((s) => [s.bookSourceUrl, s]));
    const incoming = parseSources(text);
    for (const source of incoming) merged.set(source.bookSourceUrl, source);
    await store([...merged.values()]);
    toast('已导入 ' + incoming.length + ' 个书源');
  }
  function paste() {
    const area = input('粘贴书源 JSON 或订阅地址', '', 'textarea');
    const body = group('form', area);
    const d = dialog('导入阅读书源', body);
    const result = el('span', 'bk-muted');
    body.append(
      result,
      action(
        '导入',
        async () => {
          try {
            const value = area.value.trim();
            await add(/^https?:\/\//.test(value) ? (await fetchPage(value)).text : value);
            d.close();
          } catch (e) {
            result.textContent = String(e);
          }
        },
        'plus',
        'primary',
      ),
    );
  }

  function editor(source, raw = false) {
    const body = group('form'),
      fields = {};
    const area = input('书源 JSON', JSON.stringify(source || {}, null, 2), 'textarea');
    if (raw) {
      area.classList.add('bk-code');
      body.append(area);
    } else {
      const prop = (label, key, large = false) => {
        const item = input(label, source[key] || '', large ? 'textarea' : 'text');
        fields[key] = item;
        return field(label, item);
      };
      body.append(
        group('row', prop('名称', 'bookSourceName'), prop('分组', 'bookSourceGroup')),
        prop('地址', 'bookSourceUrl'),
        prop('搜索链接', 'searchUrl'),
      );
      for (const [label, key] of [
        ['发现分类', 'exploreUrl'],
        ['搜索规则', 'ruleSearch'],
        ['发现规则', 'ruleExplore'],
        ['详情规则', 'ruleBookInfo'],
        ['目录规则', 'ruleToc'],
        ['正文规则', 'ruleContent'],
        ['备注', 'bookSourceComment'],
      ]) {
        const details = el('details', 'bk-rules'),
          item = prop(label, key, true);
        if (key.startsWith('rule')) fields[key].value = JSON.stringify(source[key] || {}, null, 2);
        details.append(el('summary', '', label), item);
        body.append(details);
      }
    }
    const error = el('p', 'bk-warning');
    const d = dialog(raw ? '编辑书源 JSON' : '编辑书源', body);
    body.append(
      error,
      group(
        'actions',
        action(
          '保存',
          async () => {
            try {
              const result = raw ? JSON.parse(area.value) : { ...source };
              if (!raw)
                for (const [k, v] of Object.entries(fields))
                  result[k] = k.startsWith('rule') ? JSON.parse(v.value) : v.value.trim();
              if (Array.isArray(result)) throw Error('请编辑单个书源');
              parseSources(JSON.stringify(result));
              if (result.bookSourceUrl !== source.bookSourceUrl) {
                if (state.sources.some((s) => s.bookSourceUrl === result.bookSourceUrl))
                  throw Error('已有相同地址的书源');
                if (state.books.some((b) => b.source === source.bookSourceUrl))
                  throw Error('在架图书正在使用该地址，请保留地址或导入为新书源');
              }
              await store(state.sources.map((s) => (s.bookSourceUrl === source.bookSourceUrl ? result : s)));
              d.close();
            } catch (e) {
              error.textContent = String(e);
            }
          },
          null,
          'primary',
        ),
      ),
    );
  }
  function test(s) {
    const q = input('书名或作者', s.ruleSearch?.checkKeyWord || '西游记'),
      result = el('small', 'bk-muted');
    const body = group('form', q, result);
    dialog('测试搜索 · ' + s.bookSourceName, body);
    body.append(
      action(
        '测试',
        async () => {
          result.textContent = '正在检索…';
          try {
            const rows = await ctx.client.search(s, q.value);
            result.textContent =
              '找到 ' +
              rows.length +
              ' 本 · ' +
              rows
                .slice(0, 4)
                .map((b) => b.title)
                .join('、');
          } catch (e) {
            result.textContent = String(e);
          }
        },
        'search',
      ),
    );
  }
  function sourceManager() {
    const q = input('查找名称、分组或域名', query, 'search'),
      list = group('rows'),
      count = el('span', 'bk-muted');
    const groups = [...new Set(state.sources.flatMap((s) => words(s.bookSourceGroup || '')))];
    if (!groups.includes(filter)) filter = '';
    const update = () => {
      limit = 60;
      draw();
    };
    const groupSelect = select('书源分组', [['', '全部分组'], ...groups], filter, (v) => {
      filter = v;
      update();
    });
    const enabled = select('启用状态', [['', '全部状态'], '已启用', '已停用', '有书海'], status, (v) => {
      status = v;
      update();
    });
    const draw = () => {
      const items = state.sources.filter(
        (s) =>
          (!filter || words(s.bookSourceGroup || '').includes(filter)) &&
          (!status ||
            (status === '有书海'
              ? discoverable(s)
              : (s.enabled === false ? '已停用' : '已启用') === status)) &&
          [s.bookSourceName, s.bookSourceGroup, s.bookSourceUrl].some((v) =>
            v?.toLowerCase().includes(query.trim().toLowerCase()),
          ),
      );
      count.textContent = items.length + ' 个 · 启用 ' + items.filter((s) => s.enabled !== false).length;
      list.replaceChildren();
      for (const s of items.slice(0, limit)) {
        const toggle = () =>
          store(
            state.sources.map((item) =>
              item.bookSourceUrl === s.bookSourceUrl ? { ...s, enabled: s.enabled === false } : item,
            ),
          );
        const remove = () => {
          const body = group('form', el('p', '', '未下载的关联图书需要换源或重新导入书源。'));
          const d = dialog('移除 ' + s.bookSourceName + '？', body);
          body.append(
            action(
              '确认移除',
              perform(async () => {
                await store(state.sources.filter((item) => item.bookSourceUrl !== s.bookSourceUrl));
                d.close();
              }),
              'trash',
            ),
          );
        };
        const more = el('button', 'bk-tool', '⋯');
        more.title = '更多操作';
        const row = group(
          'source',
          group(
            'copy',
            action(s.bookSourceName, () => editor(s), null, 'bk-folder'),
            el(
              'small',
              'bk-ellipsis',
              [s.bookSourceGroup, s.bookSourceUrl.split('?')[0]].filter(Boolean).join(' · '),
            ),
          ),
          discoverable(s) && el('small', 'bk-muted', '书海'),
          action('编辑', () => editor(s), 'edit'),
          action(s.enabled === false ? '启用' : '停用', perform(toggle)),
          more,
        );
        const show = (e) => {
          e.preventDefault();
          menu.open(
            s.bookSourceName,
            [
              [
                ['编辑书源', 'edit', () => editor(s)],
                ['编辑 JSON', 'list', () => editor(s, true)],
                ['测试搜索', 'search', () => test(s)],
              ],
              [['移除', 'trash', remove]],
            ],
            e,
          );
        };
        more.onclick = row.oncontextmenu = show;
        list.append(row);
      }
      if (items.length > limit)
        list.append(
          action('加载更多', () => {
            limit += 60;
            draw();
          }),
        );
      if (!items.length)
        list.append(group('empty', el('h3', '', state.sources.length ? '没有匹配的书源' : '尚未导入书源')));
    };
    q.oninput = () => {
      query = q.value;
      update();
    };
    state.element.replaceChildren(
      group(
        'head',
        el('h1', '', '书源管理'),
        count,
        q,
        action(
          '文件',
          perform(async () => {
            const path = await open({ filters: [{ name: '阅读书源', extensions: ['json', 'txt'] }] });
            if (path) await add(await call('sourceFile', { path }));
          }),
          'folder',
        ),
        action('粘贴导入', paste, 'plus', 'primary'),
      ),
      group('bar', groupSelect, enabled),
      list,
    );
    draw();
  }
  return { sourceManager };
}
