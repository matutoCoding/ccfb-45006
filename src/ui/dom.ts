// 极简 DOM 构建辅助与通用 UI 组件（toast / modal / 确认框 / 进度条）

export type ElChild = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  children: ElChild[] | ElChild = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class' || k === 'className') node.className = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v as CSSStyleDeclaration);
    else if (k === 'dataset' && typeof v === 'object') Object.assign(node.dataset, v as Record<string, string>);
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'html') node.innerHTML = String(v);
    else if (k === 'text') node.textContent = String(v);
    else node.setAttribute(k, String(v));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const c of list) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

export function clear(node: HTMLElement): void {
  node.innerHTML = '';
}

let toastContainer: HTMLDivElement | null = null;
export function toast(message: string, kind: 'info' | 'success' | 'error' | 'warn' = 'info', ms = 3600): void {
  if (!toastContainer) {
    toastContainer = el('div', { class: 'toast-container' });
    document.body.appendChild(toastContainer);
  }
  const t = el('div', { class: `toast toast-${kind}` }, message);
  toastContainer.appendChild(t);
  setTimeout(() => {
    t.classList.add('toast-out');
    setTimeout(() => t.remove(), 400);
  }, ms);
}

export interface ModalHandle {
  root: HTMLDivElement;
  close: () => void;
}

export function modal(options: {
  title: string;
  content: HTMLElement | string;
  actions?: Array<{ label: string; kind?: 'primary' | 'ghost' | 'danger'; onClick?: (m: ModalHandle) => void }>;
  width?: number;
  onClose?: () => void;
}): ModalHandle {
  const overlay = el('div', { class: 'modal-overlay' });
  const dialog = el('div', { class: 'modal-dialog', style: { width: `${options.width ?? 560}px` } });
  const header = el('div', { class: 'modal-header' }, [
    el('h3', { class: 'modal-title' }, options.title),
    el('button', {
      class: 'icon-btn modal-close',
      title: '关闭',
      onClick: () => handle.close(),
    }, '×'),
  ]);
  const body = el('div', { class: 'modal-body' });
  if (typeof options.content === 'string') body.innerHTML = options.content;
  else body.appendChild(options.content);
  dialog.appendChild(header);
  dialog.appendChild(body);
  const handle: ModalHandle = {
    root: overlay,
    close: () => {
      overlay.classList.add('modal-out');
      setTimeout(() => overlay.remove(), 180);
      options.onClose?.();
    },
  };
  if (options.actions?.length) {
    const footer = el('div', { class: 'modal-footer' });
    for (const a of options.actions) {
      footer.appendChild(
        el('button', {
          class: `btn btn-${a.kind ?? 'ghost'}`,
          onClick: () => a.onClick?.(handle),
        }, a.label),
      );
    }
    dialog.appendChild(footer);
  }
  overlay.appendChild(dialog);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) handle.close();
  });
  document.body.appendChild(overlay);
  return handle;
}

export function confirmDialog(message: string, title = '确认操作', danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    const m = modal({
      title,
      content: el('p', { class: 'confirm-text' }, message),
      width: 440,
      actions: [
        { label: '取消', kind: 'ghost', onClick: (h) => { h.close(); resolve(false); } },
        {
          label: '确认',
          kind: danger ? 'danger' : 'primary',
          onClick: (h) => { h.close(); resolve(true); },
        },
      ],
    });
    void m;
  });
}

export function progressBar(percent: number, label?: string): HTMLDivElement {
  const bar = el('div', { class: 'progress' }, [
    el('div', { class: 'progress-fill', style: { width: `${Math.max(0, Math.min(100, percent))}%` } }),
  ]);
  if (label) bar.appendChild(el('div', { class: 'progress-label' }, label));
  return bar;
}

export function badge(text: string, kind: string): HTMLSpanElement {
  return el('span', { class: `badge badge-${kind}` }, text);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 触发浏览器下载 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
