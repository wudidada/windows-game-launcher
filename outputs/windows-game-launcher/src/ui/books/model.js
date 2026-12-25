export const ratings = ['仙草', '粮草', '干草', '枯草', '毒草'];
export const words = (text) => [
  ...new Set(
    text
      .split(/[,，、\n]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
export const format = (b) => (b.hash ? b.ext.toUpperCase() : '在线');
export function canSync(shelves, ids) {
  return ids.length > 0 && ids.every((id) => shelves.some((s) => s.id === id && s.sync));
}
export function selectBooks(books, { page, shelfId, trash, folder, filter, q = '', sort }) {
  const terms = q.trim().toLowerCase().split(/\s+/);
  return books
    .filter((b) => {
      if (!!b.removed !== !!trash || (folder && !b.folders.includes(folder))) return false;
      if (page === 'shelf' && !folder && !b.shelves.includes(shelfId)) return false;
      if (filter) {
        const [key, name] = filter;
        if (
          key === 'format' ? format(b) !== name : key === 'kind' ? !b.kinds.includes(name) : b[key] !== name
        )
          return false;
      }
      const text = [b.title, b.author, ...b.kinds, b.rating, b.review].join(' ').toLowerCase();
      return terms.every((t) => text.includes(t));
    })
    .sort((a, b) => {
      if (trash) return b.changed - a.changed;
      if (sort === '书名') return a.title.localeCompare(b.title, 'zh-CN');
      if (sort === '最近添加') return b.added - a.added;
      if (sort === '评分') {
        const rank = (b) => (b.rating ? ratings.indexOf(b.rating) : ratings.length);
        if (rank(a) !== rank(b)) return rank(a) - rank(b);
      }
      return b.lastRead - a.lastRead || b.added - a.added;
    });
}
