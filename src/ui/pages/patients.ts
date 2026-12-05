/** 病人管理页 */
import { h, clear, el } from '../dom.ts';
import { store, navigate } from '../app-state.ts';
import { patientRepo } from '../../core/storage.ts';
import { StitchClient } from '../../stitch-client.ts';
import { createSyntheticPatientWithExam } from '../../services/exam-service.ts';

export async function renderPatients(root: HTMLElement, client: StitchClient) {
  const patients = await patientRepo.list();
  store.set({ patients });

  const card = h('div', { class: 'card' });
  const table = el('table');
  const refresh = async () => {
    const list = await patientRepo.list();
    store.set({ patients: list });
    clear(table);
    table.append(
      h('thead', {}, h('tr', {},
        h('th', {}, '姓名'), h('th', {}, '性别'), h('th', {}, '年龄'),
        h('th', {}, '病历号'), h('th', {}, '备注'), h('th', {}, '操作'),
      )),
    );
    const tbody = h('tbody');
    if (!list.length) {
      tbody.append(h('tr', {}, h('td', { class: 'empty', colspan: '6' }, '暂无病人，点击右上角生成演示数据')));
    }
    for (const p of list) {
      tbody.append(
        h('tr', { class: 'clickable' },
          h('td', {}, p.name),
          h('td', {}, p.gender),
          h('td', {}, String(p.age)),
          h('td', {}, p.mrNumber),
          h('td', { class: 'muted' }, p.note),
          h('td', {},
            h('button', {
              class: 'secondary',
              onClick: () => { store.set({ selectedPatientId: p.id }); navigate('#/exams'); },
            }, '查看检查'),
            ' ',
            h('button', {
              class: 'danger',
              onClick: async () => {
                if (confirm(`删除病人 ${p.name} 及其全部检查？`)) {
                  await patientRepo.remove(p.id);
                  refresh();
                }
              },
            }, '删除'),
          ),
        ),
      );
    }
    table.append(tbody);
  };
  await refresh();

  const seedInput = el<HTMLInputElement>('input');
  seedInput.type = 'number';
  seedInput.value = String(Math.floor(Math.random() * 9000) + 100);
  const nameInput = el<HTMLInputElement>('input');
  nameInput.placeholder = '病人姓名（可留空自动生成）';

  const genBtn = h('button', {}, '生成演示病人并拼接');
  genBtn.addEventListener('click', async () => {
    const seed = Number(seedInput.value) || 42;
    const name = nameInput.value.trim() || `病人${seed}`;
    genBtn.setAttribute('disabled', '');
    store.set({ busy: true });
    try {
      const s = store.get().settings;
      const { patient } = await createSyntheticPatientWithExam(
        client,
        name,
        seed,
        { ransacIterations: s.ransacIterations, eccIterations: s.eccIterations, blendMode: s.blendMode },
        (phase, ratio) => store.set({ toast: `${phase} ${(ratio * 100).toFixed(0)}%` }),
      );
      store.toast(`已生成病人 ${patient.name}，拼接完成`);
      await refresh();
    } catch (e) {
      store.toast('生成失败: ' + (e as Error).message);
    } finally {
      genBtn.removeAttribute('disabled');
      store.set({ busy: false });
    }
  });

  card.append(
    h('div', { class: 'flex-between' },
      h('h1', { style: 'margin:0' }, '病人管理'),
      h('div', { class: 'form-row', style: 'margin:0' }, nameInput, seedInput, genBtn),
    ),
    h('p', { class: 'muted' }, '演示数据由程序化视网膜模型生成：含血管树、视盘、黄斑与三类病灶，每个病人一套 7 方位 45° 眼底照。'),
    table,
  );
  clear(root);
  root.append(card);
}
