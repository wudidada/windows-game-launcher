import { customSelect } from '../custom-select.js';
import { button, el } from '../../lib/dom.js';
import { modal } from '../modal.js';
export { el };
export function group(cls, ...children) {
  const node = el('div', 'bk-' + cls);
  node.append(...children.filter(Boolean));
  return node;
}
export function action(text, click, glyph, cls = 'bk-btn') {
  const node = button(text, cls, click, glyph);
  return node;
}
export function input(title, value = '', type = 'text') {
  const node = el(type === 'textarea' ? 'textarea' : 'input', 'bk-input');
  if (type !== 'textarea') node.type = type;
  node.value = value;
  node.placeholder = title;
  node.setAttribute('aria-label', title);
  return node;
}
export function field(label, node) {
  const row = el('label', 'bk-field', label);
  row.append(node);
  return row;
}
export function select(label, items, value, choose) {
  const node = customSelect(
    items.map((item) => (Array.isArray(item) ? item : [item, item])),
    value,
    label,
  );
  node.onchange = () => choose?.(node.value);
  return node;
}
export function dialog(title, body) {
  const d = modal(title, '', body);
  d.classList.add('bk-dialog');
  return d;
}
export function cover(b) {
  const art = group('art');
  art.dataset.tone = String([...b.title].reduce((s, c) => s + c.codePointAt(0), 0) % 6);
  art.append(el('strong', '', b.title), el('span', '', b.author || '游迹藏书'));
  if (/^(data:image\/(png|jpeg|webp);base64,|https?:\/\/)/i.test(b.cover)) {
    const image = el('img');
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.alt = '';
    image.onerror = () => image.remove();
    image.src = b.cover;
    art.append(image);
  }
  return art;
}
