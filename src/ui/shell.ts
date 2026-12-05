/** 侧边栏导航与外壳 */
import { h } from './dom.ts';
import type { VNode } from './dom.ts';

const NAV = [
  { hash: '#/patients', label: '病人管理' },
  { hash: '#/exams', label: '检查管理' },
  { hash: '#/stitch', label: '拼接工作台' },
  { hash: '#/annotate', label: '阅片标注' },
  { hash: '#/followup', label: '随访对比' },
  { hash: '#/settings', label: '系统设置' },
];

export function shell(route: string, content: HTMLElement): HTMLElement {
  const nav = h(
    'aside',
    { class: 'sidebar' },
    h('div', { class: 'brand' }, '眼底拼接阅片'),
    ...NAV.map((n) =>
      h(
        'a',
        { class: 'nav-item' + (route.startsWith(n.hash) ? ' active' : ''), href: n.hash },
        n.label,
      ),
    ),
  );
  const top = h(
    'div',
    { class: 'topbar' },
    h('strong', {}, '糖尿病视网膜病变眼底照片球面拼接系统'),
    h('span', { class: 'muted' }, 'WebGL2 · Web Worker · IndexedDB'),
  );
  const main = h('main', { class: 'main' }, content);
  return h('div', { class: 'app-shell' }, nav, h('div', { style: 'flex:1;display:flex;flex-direction:column;min-width:0;' }, top, main) as VNode);
}
