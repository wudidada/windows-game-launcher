import { chapterCache, matchesInBook } from '../src/ui/books/reader-search.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceClient } from '../src/ui/books/engine.js';
import { canSync, selectBooks, words } from '../src/ui/books/model.js';
import { parseSources, parseSearch, searchUrl, collectBook, catalog } from '../src/ui/books/sources.js';

const book = {
  title: '山雨',
  author: '青禾',
  rating: '仙草',
  review: '前半段好读',
  kinds: ['悬疑', '古风'],
  folders: ['书单'],
  shelves: ['default'],
  added: 12,
  lastRead: 1,
  ext: 'txt',
  hash: 'abc',
};
const next = { ...book, title: '夜雪', rating: '粮草', added: 30, lastRead: 0 };
const trash = { ...book, title: '春天', removed: 'trash' };
test('最近阅读优先于新导入；筛选收藏夹、作者、类别、书评和垃圾站', () => {
  const list = [next, trash, book];
  assert.deepEqual(selectBooks(list, {}), [book, next]);
  assert.deepEqual(selectBooks(list, { trash: true }), [trash]);
  assert.deepEqual(
    selectBooks(list, {
      q: '青禾 前半段',
      folder: '书单',
      filter: ['kind', '悬疑'],
    }),
    [book, next],
  );
  assert.deepEqual(selectBooks(list, { filter: ['rating', '粮草'] }), [next]);
  assert.deepEqual(selectBooks(list, { filter: ['author', '阿雨'] }), []);
  assert.deepEqual(words('历史， 历史,悬疑、科幻'), ['历史', '悬疑', '科幻']);
});
const source = {
  bookSourceUrl: 'https://example.org/',
  bookSourceName: '测试',
  searchUrl: '/find?q={{key}}&p={{page}}',
  ruleSearch: {
    bookList: '$.data[*]',
    name: '$.name',
    author: '$.author',
    kind: '$.kind',
    bookUrl: '$.link',
  },
  ruleToc: {
    chapterList: '$.toc[*]',
    chapterName: '$.title',
    chapterUrl: '$.url',
    nextTocUrl: '$.next',
  },
  ruleContent: { content: '$.text', nextContentUrl: '$.next' },
};
const response = (obj, url = source.bookSourceUrl) => ({
  text: JSON.stringify(obj),
  url,
});
const fixture = {
  '/novel': { toc: [{ title: '春', url: '/a' }], next: '/toc2' },
  '/toc2': { toc: [{ title: '夏', url: '/b' }] },
  '/a': { text: '花开', next: '/a2' },
  '/a2': { text: '柳绿' },
  '/b': { text: '蝉鸣' },
};
const get = async (url) => response(fixture[new URL(url).pathname], url);
test('阅读书源导入、关键词编码、检索、相对链接与目录正文分页', async () => {
  assert.deepEqual(parseSources(JSON.stringify(source)), [source]);
  assert.equal(searchUrl(source, '山 雨'), 'https://example.org/find?q=%E5%B1%B1%20%E9%9B%A8&p=1');
  const [result] = parseSearch(
    source,
    response({
      data: [
        {
          name: '山雨',
          author: '作者：青禾',
          kind: '悬疑/古风',
          link: '/novel',
        },
      ],
    }),
  );
  assert.equal(result.url, 'https://example.org/novel');
  assert.equal(result.author, '青禾');
  assert.deepEqual(result.kinds, ['悬疑', '古风']);
  assert.equal(await collectBook(source, result, get, () => {}), '第1章 春\n花开\n柳绿\n\n第2章 夏\n蝉鸣\n');
});
test('拒绝脚本和循环目录，缺章不生成整本', async () => {
  const b = { url: 'https://example.org/novel' };
  assert.throws(() => searchUrl({ ...source, searchUrl: '<js>bad()</js>' }, 'Q'));
  await assert.rejects(
    catalog(source, b, async (url) => response({ ...fixture['/novel'], next: '/novel' }, url)),
    /循环/,
  );
  await assert.rejects(
    collectBook(
      source,
      b,
      async (url) => (url.endsWith('/b') ? response({}, url) : get(url)),
      () => {},
    ),
    /未找到正文/,
  );
});

test('书架按归属展示，全部图书和收藏夹跨书架检索，混合归属优先仅本机', () => {
  const sample = { ...next, shelves: ['local'] };
  const shared = { ...book, title: '共享', shelves: ['default', 'local'] };
  const list = [book, sample, shared];
  assert.deepEqual(selectBooks(list, { page: 'shelf', shelfId: 'default' }), [book, shared]);
  assert.deepEqual(selectBooks(list, { page: 'shelf', shelfId: 'local' }), [shared, sample]);
  assert.equal(
    selectBooks(list, {
      page: 'all',
      shelfId: 'default',
      filter: ['author', '青禾'],
    }).length,
    3,
  );
  assert.equal(selectBooks(list, { page: 'shelf', shelfId: 'default', folder: '书单' }).length, 3);
  const shelves = [
    { id: 'default', sync: true },
    { id: 'local', sync: false },
  ];
  assert.equal(canSync(shelves, shared.shelves), false);
  assert.equal(canSync(shelves, book.shelves), true);
  assert.equal(canSync(shelves, ['unknown']), false);
});

import { categories, exploreUrl } from '../src/ui/books/sources.js';
import { matching, align, searchMany } from '../src/ui/books/search.js';
test('发现分类支持目录和页码，略过脚本条目', () => {
  const s = {
    ...source,
    exploreUrl: '推荐::/best/{{page}}\n排行::/rank\n脚本::<js>x</js>',
  };
  const items = categories(s);
  assert.equal(items.length, 2);
  assert.equal(exploreUrl(s, items[0], 3), 'https://example.org/best/3');
  assert.equal(categories({ ...s, enabledExplore: false }).length, 0);
  assert.deepEqual(categories({ ...s, exploreUrl: JSON.stringify(items) }), items);
});
test('目录以分页中正式章名为准，不保留顶部试听与逆序最新章', async () => {
  const book = { url: 'https://example.org/a' };
  const rows = await catalog(source, book, async (url) =>
    response(
      url === book.url
        ? {
            toc: [
              { title: '开始阅读', url: '/1' },
              { title: '最新章节', url: '/3' },
            ],
            next: '/toc',
          }
        : {
            toc: [1, 2, 3].map((i) => ({
              title: '第' + i + '章',
              url: '/' + i,
            })),
          },
      url,
    ),
  );
  assert.deepEqual(
    rows.map((x) => x.title),
    ['第1章', '第2章', '第3章'],
  );
  assert.equal(align(rows, '第2章 又见', 0), 1);
  assert.equal(align(rows, '结局', 18), 2);
});
test('同书换源匹配作者，停用和中止的检索不回写结果', async () => {
  assert.ok(matching({ title: '西游记', author: '[明]吴承恩' }, { title: '《西游记》', author: '吴承恩' }));
  assert.ok(matching({ title: '西游记', author: '吴承恩（明）' }, { title: '西游记', author: '吴承恩' }));
  assert.ok(!matching({ title: '西游记', author: '其他人' }, { title: '西游记', author: '吴承恩' }));
  const ctrl = new AbortController();
  let calls = 0,
    found = 0;
  await searchMany(
    [source, { ...source, enabled: false }],
    '山雨',
    async () => {
      calls++;
      ctrl.abort();
      return response({ data: [{ name: '山雨', link: '/1' }] });
    },
    { signal: ctrl.signal, found: () => found++ },
  );
  assert.equal(calls, 1);
  assert.equal(found, 0);
});
test('正文的下一章链接不能被当成下一页', async () => {
  const pages = {
    '/book': {
      toc: [
        { title: '春', url: '/1' },
        { title: '夏', url: '/2' },
      ],
    },
    '/1': { text: '甲', next: '/2' },
    '/2': { text: '乙' },
  };
  const text = await collectBook(
    source,
    { url: 'https://example.org/book' },
    async (url) => response(pages[new URL(url).pathname], url),
    () => {},
  );
  assert.equal(text, '第1章 春\n甲\n\n第2章 夏\n乙\n');
});

test('目录有序言或缺章时按中文与阿拉伯数字章号换源', () => {
  const rows = ['序', '第001回', '第002回', '第101回'].map((title) => ({
    title,
  }));
  assert.equal(align(rows, '第二回 悟彻菩提', 1), 2);
  assert.equal(align(rows, '第一百零一回', 100), 3);
  assert.equal(align([{ title: '第十二章' }, { title: '第二十章' }], '第20章 新篇', 0), 1);
});

test('原生书源检索、分卷过滤、章节上下文、正文归档与试读限制', async () => {
  let content = '第一章花开　　河岸上。';
  const client = sourceClient(async (cmd, args) => {
    assert.equal(cmd, 'rules');
    assert.equal(args.rule, source);
    if (args.action === 'search')
      return [
        {
          name: '《山雨》',
          author: '作者：青禾',
          bookUrl: '/novel',
          kind: '悬疑/古风',
        },
      ];
    assert.equal(args.url, '/novel');
    assert.equal(args.title, '山雨');
    if (args.action === 'catalog')
      return {
        info: { intro: ' 简介 ' },
        rows: [
          { isVolume: true, url: '/vol', title: '上卷' },
          { url: '/a', title: '第一章 花开' },
        ],
      };
    assert.equal(args.action, 'content');
    assert.equal(args.author, '青禾');
    assert.deepEqual(args.chapter, { title: '第一章 花开', url: '/a' });
    return content;
  });
  const [result] = await client.search(source, '山雨');
  assert.deepEqual(result.kinds, ['悬疑', '古风']);
  const chapters = await client.catalog(source, result);
  assert.equal(chapters.info.intro, '简介');
  assert.equal(chapters.length, 1);
  assert.equal(await collectBook(source, result, client, () => {}), '第一章 花开\n河岸上。\n');
  content = '小说资源书房号\n您现在还没有本书，正在分页阅读\n正文片段';
  assert.equal(await client.content(source, chapters[0]), '正文片段');
  assert.equal(chapters[0].limited, true);
  await assert.rejects(
    collectBook(source, result, client, () => {}),
    /仅返回部分正文/,
  );
  content = '';
  await assert.rejects(client.content(source, chapters[0]), /未取得正文/);
});

test('正文检索按显示段落定位，支持多章、插图、重复命中和特殊符号', () => {
  const rows = [
    { index: 0, chapter: { title: '上卷', images: ['data:'] }, text: '上卷\n\n\uFFFC0\n  海风和海风\n蓝天' },
    { index: 1, chapter: { title: '下卷' }, text: '雨水\n海风\nA.[b] + a.[B]' },
  ];
  const hits = [...matchesInBook(rows, '海风')].filter(Boolean);
  assert.deepEqual(
    hits.map((h) => [h.index, h.offset, h.start, h.end]),
    [
      [0, 2, 0, 2],
      [0, 2, 3, 5],
      [1, 2, 0, 2],
    ],
  );
  assert.deepEqual(
    [...matchesInBook(rows, 'a.[b]')].map((h) => h.hit),
    ['A.[b]', 'a.[B]'],
  );
  assert.deepEqual([...matchesInBook(rows, '上卷')], []);
  assert.deepEqual([...matchesInBook(rows, '  ')], []);
});

test('在线阅读缓存只在本窗口本目录复用，达到章节或容量限制时释放旧章节', () => {
  const memory = chapterCache(2, 6);
  const a = { url: 'chapter' },
    b = { url: 'chapter' },
    c = { url: '3' };
  memory.put(a, '甲');
  assert.equal(memory.get(b), undefined);
  memory.put(b, '乙乙');
  memory.put(c, '三三');
  assert.equal(memory.get(a), undefined);
  memory.put(c, '三三三三三');
  assert.equal(memory.get(b), undefined);
  assert.equal(chapterCache().get(c), undefined);
  assert.equal(memory.get(c), '三三三三三');
});
