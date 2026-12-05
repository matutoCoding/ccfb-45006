/** 检查管理页：列出病人的检查，可追加随访、进入拼接/阅片 */
import { h, clear } from '../dom.ts';
import { store, navigate } from '../app-state.ts';
import { patientRepo, examRepo, panoRepo } from '../../core/storage.ts';
import { StitchClient } from '../../stitch-client.ts';
import { createFollowupExam } from '../../services/exam-service.ts';

export async function renderExams(root: HTMLElement, client: StitchClient) {
  const s = store.get();
  const patientId = s.selectedPatientId ?? s.patients[0]?.id;
  if (!patientId) {
    clear(root);
    root.append(h('div', { class: 'card empty' }, '请先在病人管理页生成病人'));
    return;
  }
  const patient = await patientRepo.get(patientId);
  const exams = await examRepo.listByPatient(patientId);

  const wrap = h('div', {});
  const draw = async () => {
    const list = await examRepo.listByPatient(patientId);
    clear(wrap);
    const rows = h('tbody');
    if (!list.length) rows.append(h('tr', {}, h('td', { class: 'empty', colspan: '5' }, '暂无检查')));
    for (const e of list) {
      const panos = await panoRepo.listByExam(e.id);
      const seam = panos[0]?.seamRmsPx;
      rows.append(
        h('tr', {},
          h('td', {}, e.label),
          h('td', { class: 'muted' }, new Date(e.takenAt).toLocaleString('zh-CN')),
          h('td', {}, e.tileIds.length + ' 张'),
          h('td', {}, seam !== undefined ? h('span', { class: 'pill ' + (seam < 12 ? 'good' : 'warn') }, `接缝 RMS ${seam.toFixed(2)}px`) : h('span', { class: 'muted' }, '无全景')),
          h('td', {},
            h('button', {
              class: 'secondary',
              onClick: () => { store.set({ selectedExamId: e.id }); navigate('#/stitch'); },
            }, '查看全景'),
            ' ',
            h('button', {
              class: 'secondary',
              onClick: () => { store.set({ selectedExamId: e.id }); navigate('#/annotate'); },
            }, '阅片标注'),
          ),
        ),
      );
    }
    wrap.append(
      h('table', {},
        h('thead', {}, h('tr', {},
          h('th', {}, '检查'), h('th', {}, '时间'), h('th', {}, '照片数'),
          h('th', {}, '拼接质量'), h('th', {}, '操作'),
        )),
        rows,
      ),
    );
  };
  await draw();

  const followBtn = h('button', {}, '追加随访检查');
  followBtn.addEventListener('click', async () => {
    followBtn.setAttribute('disabled', '');
    store.set({ busy: true });
    try {
      const settings = store.get().settings;
      const baseSeed = (list_seed(exams)) || Math.floor(Math.random() * 900 + 100);
      await createFollowupExam(
        client,
        patient!,
        baseSeed,
        { ransacIterations: settings.ransacIterations, eccIterations: settings.eccIterations, blendMode: settings.blendMode },
        (phase, ratio) => store.set({ toast: `${phase} ${(ratio * 100).toFixed(0)}%` }),
      );
      store.toast('随访检查已生成并拼接');
      await draw();
    } catch (e) {
      store.toast('随访生成失败: ' + (e as Error).message);
    } finally {
      followBtn.removeAttribute('disabled');
      store.set({ busy: false });
    }
  });

  clear(root);
  root.append(
    h('div', { class: 'card' },
      h('div', { class: 'flex-between' },
        h('h1', { style: 'margin:0' }, `检查管理 · ${patient?.name ?? ''}`),
        h('div', {},
          h('button', { class: 'secondary', onClick: () => navigate('#/patients') }, '返回病人列表'),
          ' ', followBtn,
        ),
      ),
      h('p', { class: 'muted' }, '随访检查使用演化后的同一视网膜：约 30% 病灶消退、部分增大并新增病灶，血管树保持不变。'),
      wrap,
    ),
  );
}

/** 从已有检查备注解析种子，保证随访基于同一视网膜 */
function list_seed(exams: { note?: string }[]): number {
  for (const e of exams) {
    const m = e.note?.match(/种子\s*(\d+)/);
    if (m) return Number(m[1]);
  }
  return Math.floor(Math.random() * 900 + 100);
}
