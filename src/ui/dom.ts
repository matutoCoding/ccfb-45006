/**
 * 极简 DOM 构建辅助：h()  hyperscript + 组件挂载。
 * 用原生 ES 模块，无第三方运行时依赖。
 */

export type VNode = HTMLElement | Text | string | number | null | undefined | false;

type Props = Record<string, unknown> & {
  children?: VNode[] | VNode;
};

/** 创建元素：h('div', {class:'x', onClick}, h('span',{},'text')) */
export function h(tag: string, props: Props = {}, ...children: VNode[]): HTMLElement {  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'children') continue;
    if (key === 'class' || key === 'className') el.className = String(value);
    else if (key === 'style' && typeof value === 'object') {
      Object.assign(el.style, value as object);
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (key.startsWith('data-')) {
      el.setAttribute(key, String(value));
    } else if (typeof value === 'boolean') {
      if (value) el.setAttribute(key, '');
    } else if (value !== null && value !== undefined) {
      el.setAttribute(key, String(value));
    }
  }
  const kids = props.children ?? children;
  appendChildren(el, kids);
  return el;
}

function appendChildren(el: HTMLElement, kids: VNode[] | VNode) {
  const arr = Array.isArray(kids) ? kids : [kids];
  for (const kid of arr) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
}

export function clear(el: HTMLElement) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** 挂载组件：render 返回 HTMLElement，依赖变化时重挂载 */
export function mount(container: HTMLElement, render: () => HTMLElement) {
  const draw = () => {
    clear(container);
    container.append(render());
  };
  draw();
  return draw;
}

export function el<T extends HTMLElement = HTMLElement>(tag: string): T {
  return document.createElement(tag) as T;
}
