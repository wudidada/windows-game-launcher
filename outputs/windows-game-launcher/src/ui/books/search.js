import { parseSearch, searchUrl } from "./sources.js";
const plain = (text) => (text || "").toLowerCase().replace(/[\s·《》]/g, "");
export const titleKey = (text) => plain(text).replace(/^(\[.*?\]|【.*?】)/, "");
const authorKey = (text) =>
  titleKey(text)
    .replace(/^作者[:：]?|著$/g, "")
    .replace(
      /^[（(〔](?:唐|宋|元|明|清|汉|民国|当代|现代)[）)〕]|[（(〔\[](?:唐|宋|元|明|清|汉|民国|当代|现代)[）)〕\]]$/g,
      "",
    );
export function matching(a, b) {
  const x = authorKey(a.author),
    y = authorKey(b.author);
  return titleKey(a.title) === titleKey(b.title) && (!x || !y || x === y);
}
// 目录可能含序言，也可能缺章。先统一“第二回”和“第002回”，再按位置兜底。
function chapterNumber(title) {
  const number = plain(title).match(
    /^第([零一二三四五六七八九十百千万两〇\d]+)([章回节])/,
  );
  if (!number) return null;
  let total = 0,
    section = 0,
    digits = 0;
  const units = { 十: 10, 百: 100, 千: 1000 };
  for (const ch of number[1].replaceAll("〇", "零").replaceAll("两", "二")) {
    if (ch === "万") {
      total += (section + digits || 1) * 10000;
      section = digits = 0;
    } else if (units[ch]) {
      section += (digits || 1) * units[ch];
      digits = 0;
    } else {
      digits =
        digits * 10 +
        (/\d/.test(ch) ? Number(ch) : "零一二三四五六七八九".indexOf(ch));
    }
  }
  return total + section + digits + number[2];
}
export function align(rows, title, index) {
  const name = plain(title);
  if (name) {
    const exact = rows.findIndex((r) => plain(r.title) === name);
    if (exact >= 0) return exact;
    const number = chapterNumber(name);
    if (number) {
      const i = rows.findIndex((r) => chapterNumber(r.title) === number);
      if (i >= 0) return i;
    }
  }
  return Math.min(index, rows.length - 1);
}
export async function searchMany(
  sources,
  key,
  fetchPage,
  { signal, found, progress },
) {
  let done = 0;
  const pending = sources.filter((s) => s.enabled !== false),
    total = pending.length,
    errors = [];
  async function worker() {
    while (pending.length && !signal.aborted) {
      const s = pending.shift();
      try {
        const rows = fetchPage.search
          ? await fetchPage.search(s, key)
          : parseSearch(s, await fetchPage(searchUrl(s, key)));
        if (signal.aborted) return;
        for (const b of rows) found(b, s);
      } catch (e) {
        errors.push(s.bookSourceName + " · " + String(e));
      }
      if (!signal.aborted) progress?.(++done, total, errors);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  return errors;
}
