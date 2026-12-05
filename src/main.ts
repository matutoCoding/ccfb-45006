/** 应用入口：路由分发到六个页面 */
import './ui/styles.ts';
import { h } from './ui/dom.ts';
import { shell } from './ui/shell.ts';
import { store, startRouter } from './ui/app-state.ts';
import { settingsRepo } from './core/storage.ts';
import { StitchClient } from './stitch-client.ts';
import { renderPatients } from './ui/pages/patients.ts';
import { renderExams } from './ui/pages/exams.ts';
import { renderStitch } from './ui/pages/stitch.ts';
import { renderAnnotate } from './ui/pages/annotate.ts';
import { renderFollowup } from './ui/pages/followup.ts';
import { renderSettings } from './ui/pages/settings.ts';

const app = document.getElementById('app')!;
const client = new StitchClient();

async function route(route: string) {
  const view = document.createElement('div');
  try {
    if (route.startsWith('#/exams')) await renderExams(view, client);
    else if (route.startsWith('#/stitch')) await renderStitch(view);
    else if (route.startsWith('#/annotate')) await renderAnnotate(view);
    else if (route.startsWith('#/followup')) await renderFollowup(view);
    else if (route.startsWith('#/settings')) await renderSettings(view);
    else await renderPatients(view, client);
  } catch (e) {
    view.append(h('div', { class: 'card empty' }, '页面加载失败: ' + (e as Error).message));
  }
  app.innerHTML = '';
  app.append(shell(route, view));
  const toastEl = document.createElement('div');
  toastEl.className = 'toast';
  toastEl.style.display = 'none';
  app.append(toastEl);
}

// toast 订阅
store.subscribe((s) => {
  const t = app.querySelector('.toast') as HTMLElement | null;
  if (!t) return;
  if (s.toast) {
    t.textContent = s.toast;
    t.style.display = 'block';
  } else {
    t.style.display = 'none';
  }
});

(async () => {
  const settings = await settingsRepo.load();
  store.set({ settings });
  startRouter(route);
})();
