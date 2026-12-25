// 缓存只属于当前阅读窗口。按目录对象隔离书源，相同网址也不会串书。
export function chapterCache(limit = 160, maxChars = 8 * 1024 * 1024) {
  const entries = new Map();
  let chars = 0;
  function drop(chapter) {
    chars -= entries.get(chapter).length;
    entries.delete(chapter);
  }
  return {
    get: (chapter) => entries.get(chapter),
    put(chapter, text) {
      if (!text) return;
      if (entries.has(chapter)) drop(chapter);
      entries.set(chapter, text);
      chars += text.length;
      while (entries.size > 1 && (entries.size > limit || chars > maxChars))
        drop(entries.keys().next().value);
    },
  };
}

// 渲染和查找使用相同的段落编号，书中图片占一个位置，重复章名不占位。
export function* paragraphs(chapter, text) {
  for (const [raw] of text.matchAll(/[^\n]+/g)) {
    const line = raw.trim();
    if (!line || line === chapter.title.trim()) continue;
    const image = line.match(/^\uFFFC(\d+)$/u)?.[1];
    if (image != null && chapter.images?.[image]) yield { image: chapter.images[image] };
    else yield { line };
  }
}

export function* matchesInBook(rows, term) {
  const word = term.trim();
  if (!word) return;
  const literal = new RegExp(word.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&'), 'giu');
  let budget = 0;
  for (const { chapter, index, text } of rows) {
    let offset = 0;
    for (const { line } of paragraphs(chapter, text)) {
      offset++;
      if (!line) continue;
      for (const match of line.matchAll(literal)) {
        const start = match.index,
          end = start + match[0].length;
        yield {
          index,
          offset,
          start,
          end,
          title: chapter.title,
          text,
          before: (start > 16 ? '…' : '') + line.slice(Math.max(0, start - 16), start),
          hit: match[0],
          after: line.slice(end, end + 25) + (end + 25 < line.length ? '…' : ''),
        };
      }
      // 没有命中也需要让出主线程，允许大文件搜索中途取消。
      budget += line.length + 40;
      if (budget >= 65536) {
        budget = 0;
        yield null;
      }
    }
  }
}

export function createTextSearch(root, getScope, visit) {
  const field = root.querySelector('input');
  const status = root.querySelector('small');
  const list = root.querySelector('.hits');
  let token = 0,
    timer;
  function cancel() {
    token++;
    clearTimeout(timer);
    list.replaceChildren();
  }
  function search() {
    cancel();
    const { rows, online } = getScope();
    const scope = (online ? '已缓存 ' : '全书 ') + rows.length + ' 章';
    status.textContent = scope;
    if (!field.value.trim()) return;
    const id = token;
    const iterator = matchesInBook(rows, field.value);
    let count = 0;
    function batch() {
      let shown = 0;
      function step() {
        if (id !== token) return;
        const deadline = performance.now() + 7;
        const part = document.createDocumentFragment();
        let done = false;
        while (shown < 60 && performance.now() < deadline) {
          const next = iterator.next();
          if (next.done) {
            done = true;
            break;
          }
          const hit = next.value;
          if (!hit) continue;
          const btn = document.createElement('button');
          const title = document.createElement('strong');
          const snippet = document.createElement('span');
          const mark = document.createElement('mark');
          title.textContent = hit.title;
          mark.textContent = hit.hit;
          snippet.append(hit.before, mark, hit.after);
          btn.append(title, snippet);
          btn.onclick = () => visit(hit);
          part.append(btn);
          shown++;
          count++;
        }
        list.append(part);
        status.textContent =
          scope + ' · ' + (count ? count + ' 处匹配' : done ? '没有匹配内容' : '正在搜索…');
        if (done) return;
        if (shown < 60) {
          requestAnimationFrame(step);
          return;
        }
        const next = document.createElement('button');
        next.textContent = '继续查找';
        next.onclick = () => {
          next.remove();
          batch();
        };
        list.append(next);
      }
      step();
    }
    batch();
  }
  field.oninput = (e) => {
    cancel();
    if (!e.isComposing) timer = setTimeout(search, 140);
  };
  field.oncompositionend = () => {
    cancel();
    timer = setTimeout(search, 140);
  };
  field.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (!list.firstElementChild) search();
      list.firstElementChild?.click();
    }
  };
  return {
    cancel,
    open() {
      search();
      field.focus();
      field.select();
    },
  };
}
