import { browse } from './browse.js';
import { action, dialog, el, group } from './controls.js';

import { collectBook } from './sources.js';

export function online(ctx) {
  const { state, call, toast, changed } = ctx;
  const fetchPage = ctx.client;
  let downloading = false;
  async function download(b, ensure) {
    if (b.hash || state.books.find((x) => x.id === b.id)?.hash) throw Error('此书已完整归档');
    if (downloading) throw Error('已有下载任务');
    const source = state.sources.find((s) => s.bookSourceUrl === b.source);
    if (!source) throw Error('请先导入对应书源');
    const status = el('p', '', '正在获取章节目录…');
    const meter = el('progress');
    const body = group('form', status, meter);
    const d = dialog('下载《' + b.title + '》', body);
    let cancelled = false;
    const cancel = action('取消下载', () => {
      cancelled = true;
      d.close();
    });
    body.append(cancel);
    d.addEventListener('close', () => {
      cancelled = true;
    });
    downloading = true;
    try {
      const text = await collectBook(
        source,
        b,
        Object.assign(Object.create(fetchPage), {
          content: async (s, ch) => {
            if (!d.open || cancelled) throw Error('已取消');
            return fetchPage.content(s, ch);
          },
        }),
        (i, n) => {
          meter.max = n;
          meter.value = i;
          status.textContent = '已下载 ' + i + ' / ' + n + ' 章';
        },
      );
      if (cancelled || !d.open) return;
      cancel.remove();
      status.textContent = '正在归档…';
      await call('download', { id: b.id || (await ensure()), text });
      d.close();
      await changed();
      toast('已完整归档《' + b.title + '》');
    } catch (e) {
      if (!cancelled) {
        status.textContent = String(e);
        meter.remove();
        cancel.replaceWith(action('关闭', () => d.close()));
      }
    } finally {
      downloading = false;
    }
  }
  return { download, ...browse(ctx) };
}
