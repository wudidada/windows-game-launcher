// 书源 JS 只在 Rust 侧的 QuickJS 中运行。WebView 只接收数据。
function plain(value) {
  if (!value) return "";
  if (!/<[a-z][^>]*>|&(?:nbsp|amp|#\d+);/i.test(value)) return value.trim();
  const temp = document.createElement("template");
  temp.innerHTML = value;
  const doc = temp.content;
  doc
    .querySelectorAll("script,style,iframe,noscript,object,template,[hidden]")
    .forEach((e) => e.remove());
  doc.querySelectorAll("p,br,div,li,h1,h2,h3").forEach((e) => e.before("\n"));
  return doc.textContent
    .split(/\n+/)
    .map((v) => v.trim())
    .filter(Boolean)
    .join("\n");
}
function results(items, source) {
  return items
    .filter((b) => b.name?.trim() && b.bookUrl?.trim())
    .map((b) => {
      const title = plain(b.name).replace(/^《|》$/g, "");
      return {
        title,
        author: plain(b.author).replace(/^作者[：:]\s*/, ""),
        source: source.bookSourceUrl,
        url: b.bookUrl,
        cover: b.coverUrl || "",
        intro: plain(b.intro),
        latest: plain(b.lastChapter).replace(/^最新章节[：:]?\s*/, ""),
        words: plain(b.wordCount),
        kinds: [
          ...new Set(
            plain(b.kind)
              .split(/[,，/、\s]+/)
              .filter((k) => k && k !== title),
          ),
        ],
      };
    });
}
export const discoverable = (s) =>
  s.enabledExplore !== false && !!s.exploreUrl?.trim?.();
export function sourceClient(call) {
  const run = (action, rule, args = {}) =>
    call("rules", { action, rule, ...args });
  const identity = (b) => ({ url: b.url, title: b.title, author: b.author });
  const page = (url) => call("fetch", { url });
  page.search = async (s, key) => results(await run("search", s, { key }), s);
  page.categories = async (s) =>
    (await run("categories", s)).filter((c) => c.title && c.url);
  page.discover = async (s, url, num, refresh) =>
    results(await run("discover", s, { url, page: num, refresh }), s);
  page.catalog = async (s, b, refresh = false) => {
    if (!s) throw Error("原书源已移除，请切换书源");
    const { rows, info } = await run("catalog", s, { ...identity(b), refresh });
    const chapters = rows.filter((ch) => ch.url && !ch.isVolume);
    if (!chapters.length) throw Error("未找到可读章节");
    for (const ch of chapters) ch.book = identity(b);
    if (info) chapters.info = { ...info, intro: plain(info.intro) };
    return chapters;
  };
  page.content = async (s, row) => {
    const { book, limited, ...chapter } = row;
    let text = plain(await run("content", s, { ...book, chapter }));
    // 部分网页把页眉文字和重复章名放进正文，限于章节开头处理。
    const lines = text.split(/\n+/);
    row.limited = lines
      .slice(0, 3)
      .some((line) =>
        /还没有本书.*正在分页阅读|本章仅供试读|订阅本章后继续阅读/.test(line),
      );
    if (
      row.limited &&
      lines[0]?.includes("小说资源书房号") &&
      lines[1]?.includes("正在分页阅读")
    )
      lines.splice(0, 2);
    const first = lines[0] || "";
    const title = chapter.title.replace(/\s/g, "");
    if (
      title.length > 4 &&
      first.startsWith(title) &&
      /^\s/.test(first.slice(title.length))
    )
      lines[0] = first.slice(title.length).trimStart();
    text = lines.join("\n").trim();
    if (!text) throw Error("本章未取得正文，试试其他站点");
    return text;
  };
  return page;
}
