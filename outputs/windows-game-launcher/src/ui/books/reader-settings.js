import { el, icon } from '../../lib/dom.js';
import { getFontFamilies, serializeFontFamilies } from '../../lib/font-family.js';
import { customSelect } from '../custom-select.js';

const key = 'youji-reader-settings';
const families = {
  跟随游迹: 'var(--app-font-family)',
  思源宋体: '"Noto Serif SC", "Source Han Serif SC", "华文宋体", SimSun, serif',
  系统黑体: '"HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif',
  宋体: 'SimSun,serif',
  微软雅黑: '"Microsoft YaHei",sans-serif',
  楷体: 'KaiTi,serif',
  仿宋: 'FangSong,serif',
};
const papers = [
  ['暖纸', '#f8f5ed', '#342f29'],
  ['青竹', '#e8efe4', '#283c31'],
  ['夜间', '#191d20', '#c8cccd'],
  ['白纸', '#ffffff', '#26292a'],
];
const groups = [
  [
    '排版',
    [
      ['font', '正文字体', '跟随游迹', Object.keys(families)],
      ['fontSize', '字号', 18, 12, 40, 1],
      ['weight', '字重', 400, 300, 900, 100],
      ['leading', '行高', 1.8, 1.2, 3, 0.1],
      ['spacing', '段距', 0.2, 0, 2, 0.1],
      ['width', '页宽', 800, 400, 2000, 20],
      ['padding', '上下边距', 24, 0, 200, 4],
      ['indent', '首行缩进', true],
    ],
  ],
  [
    '外观',
    [
      ['theme', '纸张', 0],
      ['paper', '背景颜色', ''],
      ['ink', '文字颜色', ''],
      ['textOpacity', '文字浓度', 100, 35, 100, 5, '%'],
      ['panelOpacity', '面板浓度', 100, 60, 100, 5, '%'],
    ],
  ],
  [
    '阅读',
    [
      ['method', '阅读方式', '上下滑动', ['上下滑动', '左右翻页']],
      ['click', '点击操作', '显示工具栏', ['显示工具栏', '边缘翻页']],
      ['duration', '翻页时长', 300, 0, 600, 50, ' ms'],
      ['speed', '自动阅读', 30, 5, 120, 5, ' px/s'],
      ['repeat', '翻页保留上一行', false],
      ['preload', '预加载下一章', true],
      ['hover', '鼠标移到顶部显示工具栏', false],
    ],
  ],
];

export function paintRange(field) {
  const percent =
    ((Number(field.value) - Number(field.min)) / (Number(field.max) - Number(field.min) || 1)) * 100;
  field.style.setProperty('--fill', percent + '%');
}
const defaults = Object.fromEntries(
  groups.flatMap(([, rows]) => rows.map(([name, , initial]) => [name, initial])),
);
function readSettings() {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') };
  } catch {
    return { ...defaults };
  }
}
export function mountReaderSettings(article, beforeChange, afterChange) {
  const settings = readSettings();
  const $ = (s) => document.querySelector(s);
  const fields = $('#setting-fields');
  let active = 0;
  function font() {
    document.documentElement.style.setProperty('--app-font-family', serializeFontFamilies(getFontFamilies()));
  }
  let layout;
  function apply(store = true) {
    const nextLayout = [...groups[0][1].map(([id]) => settings[id]), settings.method].join('|');
    const changed = layout !== nextLayout;
    const snapshot = changed ? beforeChange() : null;
    layout = nextLayout;
    const night = settings.theme === 2;
    const mode = night ? '日间' : '夜间';
    $('#theme').replaceChildren(icon(night ? 'sun' : 'moon'), el('span', '', mode));
    $('#theme').setAttribute('aria-label', mode);
    $('#theme').title = mode;
    const body = document.body;
    body.dataset.paper = ['cream', 'green', 'night', 'white'][settings.theme];
    body.classList.toggle('paginated', settings.method === '左右翻页');
    body.style.setProperty('--panel-alpha', settings.panelOpacity + '%');
    body.style.setProperty('--paper', settings.paper || papers[settings.theme][1]);
    body.style.setProperty('--page-pad', settings.padding + 'px');
    article.style.fontFamily = families[settings.font] || families['跟随游迹'];
    article.style.fontSize = settings.fontSize + 'px';
    article.style.fontWeight = settings.weight;
    article.style.lineHeight = settings.leading;
    article.style.maxWidth = settings.width + 'px';
    article.style.color = settings.ink || papers[settings.theme][2];
    article.style.opacity = settings.textOpacity / 100;
    article.style.setProperty('--spacing', settings.spacing + 'em');
    article.style.setProperty('--indent', settings.indent ? '2em' : '0');
    if (store) {
      try {
        localStorage.setItem(key, JSON.stringify(settings));
      } catch {}
    }
    if (changed) afterChange(snapshot);
  }
  function choosePaper(i) {
    if (settings.theme !== 2)
      settings.day = { theme: settings.theme, paper: settings.paper, ink: settings.ink };
    Object.assign(settings, { theme: i, paper: '', ink: '' });
    apply();
    render();
  }
  $('#theme').onclick = () => {
    if (settings.theme !== 2) return choosePaper(2);
    Object.assign(settings, settings.day || { theme: 0, paper: '', ink: '' });
    apply();
    render();
  };
  function field([id, title, initial, min, max, step, unit = '']) {
    if (id === 'theme') {
      const grid = el('div');
      grid.id = 'papers';
      papers.forEach(([name, color], i) => {
        const btn = el('button', '', name),
          swatch = el('i');
        swatch.style.background = color;
        btn.prepend(swatch);
        btn.setAttribute('aria-pressed', String(settings.theme === i));
        btn.onclick = () => choosePaper(i);
        grid.append(btn);
      });
      return grid;
    }
    const row = el(Array.isArray(min) ? 'div' : 'label', 'pref-row');
    row.append(el('span', '', title));
    if (Array.isArray(min)) {
      const select = customSelect(
        min.map((v) => [v, v]),
        settings[id],
        title,
      );
      select.onchange = () => {
        settings[id] = select.value;
        apply();
        if (id === 'method') render();
      };
      row.append(select);
      return row;
    }
    const input = el('input');
    input.id = id;
    input.setAttribute('aria-label', title);
    row.append(input);
    if (typeof initial === 'boolean') {
      input.type = 'checkbox';
      input.checked = settings[id];
      input.onchange = () => {
        settings[id] = input.checked;
        apply();
      };
      if (id === 'repeat') row.hidden = settings.method === '左右翻页';
    } else if (initial === '') {
      input.type = 'color';
      input.value = settings[id] || papers[settings.theme][id === 'paper' ? 1 : 2];
      input.oninput = () => {
        settings[id] = input.value;
        apply();
      };
    } else {
      Object.assign(input, { type: 'range', min, max, step, value: settings[id] });
      const out = el('output');
      const sync = () => {
        out.textContent = input.value + unit;
        paintRange(input);
      };
      row.append(out);
      row.classList.add('pref-range');
      input.oninput = () => {
        settings[id] = Number(input.value);
        sync();
        apply();
      };
      sync();
    }
    return row;
  }
  const tabs = groups.map(([name], i) => {
    const b = el('button', '', name);
    b.onclick = () => {
      active = i;
      render();
    };
    $('#setting-tabs').append(b);
    return b;
  });
  function render() {
    tabs.forEach((t, i) => t.setAttribute('aria-pressed', String(i === active)));
    fields.replaceChildren(...groups[active][1].map(field));
    $('#reset').textContent = '恢复默认' + groups[active][0] + (active === 2 ? '设置' : '');
  }
  $('#reset').onclick = () => {
    for (const [id] of groups[active][1]) settings[id] = defaults[id];
    if (active === 1) delete settings.day;
    apply();
    render();
  };
  window.addEventListener('storage', (event) => {
    if (event.key === 'launcher-font-settings') {
      const pos = beforeChange();
      font();
      afterChange(pos);
    }
    if (event.key === key) {
      Object.assign(settings, { day: null }, readSettings());
      apply(false);
      render();
    }
  });
  font();
  render();
  apply(false);
  return settings;
}
