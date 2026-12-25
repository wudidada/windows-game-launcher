import { mountWindowControls } from './window-controls.js';
import { el, appIcon } from '../lib/dom.js';
import './titlebar.css';

export function mountTitlebar(report) {
  const bar = el('header', 'window-titlebar');
  const drag = el('div', 'window-drag-region');
  // 使用 Tauri 原生拖动区域，同时处理 Windows 和 macOS 的双击最大化。
  drag.setAttribute('data-tauri-drag-region', 'deep');
  drag.append(appIcon('window-brand'), el('span', 'window-title', '游迹'));
  bar.append(drag);
  const detach = mountWindowControls(bar, report);
  document.body.prepend(bar);
  const dispose = () => {
    detach();
    bar.remove();
  };
  if (import.meta.hot) import.meta.hot.dispose(dispose);
  return dispose;
}
