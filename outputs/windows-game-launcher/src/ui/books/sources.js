// 导入、整本归档与无需脚本的静态解析。完整规则交给桌面端的阅读引擎。
const absolute = (value, base) => {
  const u = new URL(value, base);
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw Error('书源链接无效');
  return u.href;
};
export function parseSources(text) {
  const input = JSON.parse(text.replace(/^\uFEFF/, ''));
  const items = (Array.isArray(input) ? input : [input])
    .map((s) => {
      if (!s || typeof s !== 'object') return null;
      for (const k of ['ruleSearch', 'ruleExplore', 'ruleBookInfo', 'ruleToc', 'ruleContent']) {
        if (typeof s[k] === 'string') {
          try {
            s[k] = JSON.parse(s[k]);
          } catch {
            return null;
          }
        }
      }
      return s;
    })
    .filter((s) =>
      [
        s?.bookSourceUrl,
        s?.bookSourceName,
        s?.searchUrl,
        s?.ruleSearch?.bookList,
        s?.ruleToc?.chapterList,
        s?.ruleContent?.content,
      ].every((value) => typeof value === 'string' && value.trim()),
    );

  if (!items.length) throw Error('没有可用的阅读 3.0 小说书源');
  return items;
}
function page(text) {
  if (/^\s*[\[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      /* HTML */
    }
  }
  const t = document.createElement('template');
  t.innerHTML = text;
  return t.content;
}
function elements(root, path) {
  if (!path || path === ':scope') return [root];
  if (!root?.querySelectorAll) {
    const tokens = path
      .replace(/^\$\.?/, '')
      .replace(/\[(\*|\d+)\]/g, '.$1')
      .split('.')
      .filter(Boolean);
    return tokens
      .reduce((items, k) => items.flatMap((v) => (k === '*' && Array.isArray(v) ? v : [v?.[k]])), [root])
      .flat()
      .filter((v) => v != null);
  }
  const css = /^@css:/i.test(path);
  return path
    .replace(/^@css:/i, '')
    .split('@')
    .filter(Boolean)
    .reduce(
      (nodes, key) => {
        key = key.trim();
        const omit = key.match(/!(-?\d+(?::-?\d+)*)$/);
        if (omit) key = key.slice(0, omit.index);
        const index = !css && key.match(/\.(-?\d+(?::-?\d+)*)$/);
        if (index) key = key.slice(0, index.index);
        const m = !css && key.match(/^(class|id|tag|text)\.(.+)$/);
        const contains = key.match(/:contains\(([^)]+)\)/);
        const selector = m
          ? { class: '.', id: '#', tag: '', text: '*' }[m[1]] + (m[1] === 'text' ? '' : CSS.escape(m[2]))
          : key.split(':contains(')[0];
        return nodes.flatMap((n) => {
          let rows = [...n.querySelectorAll(selector)];
          if (m && m[1] === 'text')
            rows = rows.filter((el) =>
              [...el.childNodes].some((v) => v.nodeType === 3 && v.textContent.includes(m[2])),
            );
          if (contains) {
            const rest = key.slice(contains.index + contains[0].length).trim();
            rows = rows
              .filter((el) => el.textContent.includes(contains[1]))
              .flatMap((el) => (rest ? [...el.querySelectorAll(rest)] : [el]));
          }
          const selected = (match) =>
            match[1]
              .split(':')
              .map((i) => rows.at(Number(i)))
              .filter(Boolean);
          if (omit) {
            const skip = new Set(selected(omit));
            rows = rows.filter((el) => !skip.has(el));
          }
          return index ? selected(index) : rows;
        });
      },
      [root],
    );
}
function safeRule(rule) {
  if (typeof rule !== 'string' || /@js:|<js>|^@xpath:|^\/\/|\{\{|@put:|@get:/i.test(rule))
    throw Error('此书源需要未支持的脚本或规则');
}
function textOf(node) {
  const copy = node.cloneNode(true);
  copy.querySelectorAll('script,style,noscript,iframe,object').forEach((e) => e.remove());
  copy.querySelectorAll('p,div,br,li,h1,h2,h3').forEach((e) => e.before('\n'));
  return copy.textContent
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean)
    .join('\n');
}
function value(root, rule) {
  if (!rule) return '';
  rule = rule.trim().replace(/^@css:/i, '');
  if (!root?.querySelectorAll && rule.includes('{{$.')) {
    rule = rule.replace(/\{\{(\$\.[\w.]+)\}\}/g, (_, path) =>
      encodeURIComponent(elements(root, path)[0] ?? ''),
    );
    if (/^\/|^https?:/.test(rule)) return rule;
  }
  safeRule(rule);
  for (let path of rule.split('||')) {
    const [query, remove, replace = ''] = path.split('##');
    let attr = 'text';
    path = query.trim();
    if (root?.querySelectorAll) {
      const match = path.match(
        /(?:^|@)(text|textNodes|html|ownText|href|src|data-src|content|title|value|alt)$/i,
      );
      if (match) {
        attr = match[1];
        path = path.slice(0, match.index);
      }
    }
    const results = elements(root, path.trim()).map((node) => {
      if (!node?.querySelectorAll) return String(node);
      if (['ownText', 'textNodes'].includes(attr))
        return [...node.childNodes]
          .filter((n) => n.nodeType === 3)
          .map((n) => n.textContent)
          .join('\n');
      if (attr === 'text' || attr === 'html') return textOf(node);
      return node.getAttribute(attr) || '';
    });
    let out = results.join('\n').trim();
    if (remove) {
      // 只映射有界、已知的清理操作，不编译书源传入的正则。
      switch (remove) {
        case '\\s':
        case '\\s+':
          out = out
            .split('\n')
            .map((x) => x.replace(/\s+/g, replace))
            .join('\n');
          break;
        case '^\\s*':
        case '^\\s+':
          out = out.trimStart();
          break;
        case '^/':
          out = out.replace(/^\//, replace);
          break;
        case '.*?：':
        case '.*?[:：]':
          out = out.replace(/^[^:：]*[:：]/, replace);
          break;
        case '^([^:：]*)[:：][\\s\\S]*$':
          out = out.split(/[:：]/)[0];
          break;
        case '$':
          out += replace;
          break;
        default:
          if (/[\\()[\]{}*+?|^$]/.test(remove)) throw Error('暂不支持该正文正则替换规则');
          out = out.replaceAll(remove, replace);
      }
    }
    if (out) return out.trim();
  }
  return '';
}
function list(root, rule) {
  safeRule(rule);
  const parts = rule.replace(/^-/, '').split('||');
  for (const path of parts) {
    const rows = elements(root, path);
    if (rows.length) return rule.startsWith('-') ? rows.reverse() : rows;
  }
  return [];
}
export function searchUrl(source, key) {
  let url = source.searchUrl
    .replaceAll('{{key}}', encodeURIComponent(key.trim()))
    .replaceAll('{{page}}', '1');
  safeRule(url);
  if (/,\s*\{/.test(url)) throw Error('暂不支持需要自定义请求的书源');
  return absolute(url, source.bookSourceUrl);
}
export function parseSearch(source, response, explore = false) {
  const r = explore && source.ruleExplore?.bookList ? source.ruleExplore : source.ruleSearch;
  return list(page(response.text), r.bookList)
    .slice(0, 100)
    .flatMap((item) => {
      const title = value(item, r.name).replace(/^《|》$/g, ''),
        link = value(item, r.bookUrl);
      let url;
      try {
        url = absolute(link, response.url);
      } catch {
        return [];
      }
      if (!title || !link) return [];
      const optional = (rule) => {
        try {
          return value(item, rule);
        } catch {
          return '';
        }
      };
      const cover = optional(r.coverUrl);
      let image = '';
      if (cover)
        try {
          image = absolute(cover, response.url);
        } catch {}
      const intro = optional(r.intro);

      return [
        {
          title,
          author: optional(r.author).replace(/^作者[：:]\s*/, ''),
          kinds: optional(r.kind)
            .split(/[,，、/|\s]+/)
            .filter((k) => k && k !== title),
          intro: /\.(jpg|gif|png|webp)(\?|$)/i.test(intro) ? '' : intro,
          cover: image,
          latest: optional(r.lastChapter).replace(/^最新章节[：:]\s*/, ''),
          words: optional(r.wordCount),
          source: source.bookSourceUrl,
          url,
        },
      ];
    });
}
export function latestChapter(source, response) {
  const name = value(page(response.text), source.ruleBookInfo.lastChapter);
  return name
    .split('\n')[0]
    .replace(/^最新章节[：:]?\s*/, '')
    .trim();
}
export function categories(source) {
  const spec = source.exploreUrl?.trim?.();
  if (!spec || source.enabledExplore === false) return [];
  try {
    const entries = spec.startsWith('[')
      ? JSON.parse(spec)
      : spec.split(/\r?\n|&&/).map((line) => {
          const [title, url] = line.split('::');
          return { title, url };
        });
    return entries.filter(
      (e) =>
        typeof e?.title === 'string' &&
        typeof e.url === 'string' &&
        e.url.trim() &&
        !/<js>|@js:|,\s*\{|\{\{(?!page\}\})/i.test(e.url),
    );
  } catch {
    return [];
  }
}
export function exploreUrl(s, entry, num) {
  const raw = entry.url.trim().replaceAll('{{page}}', String(num));
  safeRule(raw);
  return absolute(raw, s.bookSourceUrl);
}
function tocLink(doc, rule, base) {
  if (!rule) return '';
  // 仅实现明确可识别的链接变换，不执行任意书源脚本。
  if (/^@js:\s*baseUrl\.replace\('\/book','\/list'\)\s*$/.test(rule)) return base.replace('/book', '/list');
  if (
    rule.startsWith('@js:') &&
    rule.includes("getString('class.bookchapter@href')") &&
    rule.includes("'/1.html'")
  ) {
    const match = value(doc, 'class.bookchapter@href').match(/\/chapter\/([^/]+)\//);
    return match ? '/chapter/' + match[1] + '/1.html' : '';
  }
  if (rule.startsWith('class.chapter-all@tag.a@href##') && rule.includes('/book/catalog-'))
    return (
      value(doc, 'class.chapter-all@tag.a@href') ||
      base.replace('/book/detail-', '/book/catalog-').replace(/\.html$/, '-1.html')
    );
  return value(doc, rule);
}
export async function catalog(source, book, fetchPage) {
  if (fetchPage.catalog) return fetchPage.catalog(source, book);
  if (!source) throw Error('未找到原书源，请换源');
  const detail = await fetchPage(book.url);
  const toc = tocLink(page(detail.text), source.ruleBookInfo?.tocUrl, detail.url);
  const first = toc ? absolute(toc, detail.url) : detail.url;
  const rule = source.ruleToc,
    rows = [],
    seen = new Set(),
    queued = new Set([first]),
    links = new Map();
  let partial = false;
  for (const url of queued) {
    if (seen.size >= 100) throw Error('目录超过 100 页');
    const response = url === detail.url ? detail : await fetchPage(url);
    if (seen.has(response.url)) continue;
    seen.add(response.url);
    const doc = page(response.text);
    for (const item of list(doc, rule.chapterList)) {
      const title = value(item, rule.chapterName),
        link = value(item, rule.chapterUrl);
      if (!title && !link) continue;
      if (!title || !link) throw Error('章节目录不完整');
      const chapter = absolute(link, response.url);
      if (links.has(chapter) && links.get(chapter).preview) {
        links.delete(chapter);
      }
      if (!links.has(chapter))
        links.set(chapter, { title, url: chapter, preview: !!(url === first && rule.nextTocUrl) });
    }
    const nextRule = rule.nextTocUrl;
    let next = '';
    try {
      next = value(doc, nextRule);
    } catch (e) {
      if (!links.size) throw e;
      partial = true;
      break;
    }
    const pages = next
      .split(/\n/)
      .map((v) => v.trim())
      .filter(Boolean);
    const numbered = pages.length > 1 || /option|chapternum|mod-page/.test(nextRule);
    for (const path of pages) {
      if (/^(javascript:|#)/i.test(path)) continue;
      const target = absolute(path, response.url);
      if (!numbered && seen.has(target)) throw Error('目录分页循环');
      queued.add(target);
    }
  }
  for (const { title, url } of links.values()) rows.push({ title, url });
  if (!rows.length) throw Error('未解析到章节目录');
  for (let i = 0; i < rows.length - 1; i++) rows[i].nextChapter = rows[i + 1].url;
  if (partial) rows.partial = true;
  return rows;
}
export async function chapterText(source, chapter, fetchPage) {
  if (!source) return chapter.text;
  if (fetchPage.content && chapter.book) return fetchPage.content(source, chapter);
  const parts = [],
    seen = new Set();
  let url = chapter.url;
  while (url) {
    if (seen.has(url) || seen.size >= 30) throw Error('正文分页循环或过长');
    seen.add(url);
    const response = await fetchPage(url),
      doc = page(response.text);
    const text = value(doc, source.ruleContent.content);
    if (!text) throw Error('未找到正文 · ' + chapter.title);
    parts.push(text);
    const next = value(doc, source.ruleContent.nextContentUrl);
    url = next ? absolute(next, response.url) : '';
    // 有的规则把“下一章”当成了正文翻页，不能把整本拼进第一章。
    if (
      url &&
      (url === chapter.nextChapter ||
        (doc.querySelectorAll &&
          [...doc.querySelectorAll('a[href]')].some(
            (a) => a.getAttribute('href') === next && /^下[一个]?[章回]/.test(a.textContent.trim()),
          )))
    )
      break;
  }
  return parts.join('\n');
}
export async function collectBook(source, book, fetchPage, progress) {
  const chapters = await catalog(source, book, fetchPage);
  if (chapters.partial) throw Error('目录分页规则暂不支持，不能完整归档');
  const content = [];
  let length = 0;
  for (const [i, row] of chapters.entries()) {
    progress(i, chapters.length);
    const text = await chapterText(source, row, fetchPage);
    if (row.limited) throw Error(row.title + ' 仅返回部分正文，已停止归档，请换源后再试');
    const title = /^第.+?[章节回篇话]/.test(row.title) ? row.title : '第' + (i + 1) + '章 ' + row.title;
    const section = title + '\n' + text + '\n';
    length += new TextEncoder().encode(section).length;
    if (length > 64 * 1024 * 1024) throw Error('整本超过 64 MiB');
    content.push(section);
  }
  progress(chapters.length, chapters.length);
  return content.join('\n');
}
