// 应用启动、哈希路由与主外壳（侧边导航 + 顶栏 + 页面容器）
import { db } from './core/db';
import { visionClient } from './core/workerClient';
import type { AppSettings } from './core/types';
import { DEFAULT_SETTINGS } from './core/types';
import { el, clear, toast } from './ui/dom';
import { mountPatients } from './pages/patients';
import { mountExams } from './pages/exams';
import { mountStitch } from './pages/stitch';
import { mountReading } from './pages/reading';
import { mountFollowup } from './pages/followup';
import { mountSettings } from './pages/settings';

export interface AppCtx {
  settings: AppSettings;
  setSettings: (patch: Partial<AppSettings>) => Promise<void>;
  navigate: (hash: string) => void;
  toast: typeof toast;
  vision: typeof visionClient;
  db: typeof db;
  /** 通知外壳刷新（如当前病人上下文变化） */
  refreshShell: () => void;
}

interface RouteDef {
  key: string;
  label: string;
  icon: string; // svg inner
  mount: (container: HTMLElement, ctx: AppCtx, param?: string) => () => void;
  title: string;
}

const ICONS: Record<string, string> = {
  patients: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  exams: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M14 9h4M14 13h4M7 16h10"/></svg>',
  stitch: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 17.5h7M17.5 14v7"/></svg>',
  reading: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  followup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 8v4l3 2"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>',
};

const ROUTES: RouteDef[] = [
  { key: 'patients', label: '病人管理', icon: ICONS.patients, mount: mountPatients, title: '病人管理' },
  { key: 'exams', label: '检查管理', icon: ICONS.exams, mount: mountExams, title: '检查与照片' },
  { key: 'stitch', label: '拼接配准', icon: ICONS.stitch, mount: mountStitch, title: '眼底全景拼接' },
  { key: 'reading', label: '阅片标注', icon: ICONS.reading, mount: mountReading, title: '阅片与标注' },
  { key: 'followup', label: '随访对比', icon: ICONS.followup, mount: mountFollowup, title: '随访对比分析' },
  { key: 'settings', label: '设置与自测', icon: ICONS.settings, mount: mountSettings, title: '设置 · 精度自测' },
];

let currentCleanup: (() => void) | null = null;
let currentRoute: RouteDef | null = null;

function applyTheme(mode: AppSettings['theme']): void {
  const root = document.documentElement;
  if (mode === 'dark') root.dataset.theme = 'dark';
  else if (mode === 'light') root.dataset.theme = 'light';
  else delete root.dataset.theme;
}

export async function bootApp(): Promise<void> {
  const settings = { ...DEFAULT_SETTINGS, ...(await db.getSettings()) };
  applyTheme(settings.theme);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (settings.theme === 'system') applyTheme('system');
  });

  const app = document.getElementById('app')!;
  app.innerHTML = '';
  const shell = el('div', { class: 'app-shell' });

  // 侧边导航
  const sidebar = el('aside', { class: 'sidebar' });
  const brand = el('div', { class: 'brand' }, [
    el('div', { class: 'brand-logo', html: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3" fill="#fff" stroke="none"/></svg>' }),
    el('div', {}, [
      el('div', { class: 'brand-name' }, '眼底全景阅片'),
      el('div', { class: 'brand-sub' }, 'Fundus Mosaic Studio'),
    ]),
  ]);
  sidebar.appendChild(brand);
  const navBtns = new Map<string, HTMLButtonElement>();
  for (const r of ROUTES) {
    const btn = el('button', {
      class: 'nav-item',
      html: `${r.icon}<span>${r.label}</span>`,
      onClick: () => navigate(`#/${r.key}`),
    });
    navBtns.set(r.key, btn);
    sidebar.appendChild(btn);
  }
  sidebar.appendChild(el('div', { class: 'nav-spacer' }));
  sidebar.appendChild(el('div', { class: 'sidebar-foot' }, 'TypeScript · WebGL2 · Web Worker · IndexedDB\n血管分叉配准 / 球面拼接 / 病灶去重'));

  // 主区域
  const main = el('div', { class: 'main' });
  const topbar = el('header', { class: 'topbar' }, [
    el('div', { class: 'topbar-title', id: 'topbar-title' }, '病人管理'),
    el('div', { class: 'topbar-crumb', id: 'topbar-crumb' }),
    el('div', { class: 'topbar-right' }, [
      el('span', { class: 'badge badge-blue', id: 'env-badge' }, '本地数据 · IndexedDB'),
    ]),
  ]);
  const view = el('main', { class: 'content', id: 'view' });
  main.appendChild(topbar);
  main.appendChild(view);
  shell.appendChild(sidebar);
  shell.appendChild(main);
  app.appendChild(shell);

  const ctx: AppCtx = {
    settings,
    async setSettings(patch) {
      Object.assign(settings, patch);
      await db.putSettings(settings);
      applyTheme(settings.theme);
      if (patch.theme) applyTheme(settings.theme);
    },
    navigate,
    toast,
    vision: visionClient,
    db,
    refreshShell: () => renderRoute(),
  };

  function navigate(hash: string): void {
    if (location.hash === hash) renderRoute();
    else location.hash = hash;
  }

  function parseHash(): { route: RouteDef; param?: string } {
    const h = location.hash.replace(/^#\/?/, '');
    const [key, param] = h.split('/');
    const route = ROUTES.find((r) => r.key === key) ?? ROUTES[0];
    return { route, param };
  }

  function renderRoute(): void {
    if (currentCleanup) {
      try { currentCleanup(); } catch { /* ignore */ }
      currentCleanup = null;
    }
    const { route, param } = parseHash();
    currentRoute = route;
    for (const [key, btn] of navBtns) btn.classList.toggle('active', key === route.key);
    const titleEl = document.getElementById('topbar-title');
    if (titleEl) titleEl.textContent = route.title;
    const crumb = document.getElementById('topbar-crumb');
    if (crumb) crumb.textContent = param ? decodeURIComponent(param) : '';
    clear(view);
    try {
      currentCleanup = route.mount(view, ctx, param) ?? null;
    } catch (err) {
      console.error(err);
      view.appendChild(el('div', { class: 'card card-pad' }, [
        el('h3', { class: 'card-title' }, '页面加载失败'),
        el('p', { class: 'text-soft' }, err instanceof Error ? err.message : String(err)),
      ]));
    }
    view.scrollTop = 0;
  }

  window.addEventListener('hashchange', renderRoute);
  if (!location.hash) location.hash = '#/patients';
  renderRoute();
}
