/** 系统设置页 */
import { h, clear, el } from '../dom.ts';
import { store } from '../app-state.ts';
import { settingsRepo } from '../../core/storage.ts';

export async function renderSettings(root: HTMLElement) {
  const s = store.get().settings;
  const card = h('div', { class: 'card' });

  const ransac = el<HTMLInputElement>('input'); ransac.type = 'number'; ransac.value = String(s.ransacIterations);
  const ecc = el<HTMLInputElement>('input'); ecc.type = 'number'; ecc.value = String(s.eccIterations);
  const merge = el<HTMLInputElement>('input'); merge.type = 'number'; merge.step = '0.005'; merge.value = String(s.lesionMergeAngle);
  const blend = el<HTMLSelectElement>('select');
  for (const v of ['feather', 'twoband'] as const) {
    const o = document.createElement('option');
    o.value = v; o.textContent = v === 'feather' ? '羽化融合' : '两带融合';
    if (s.blendMode === v) o.selected = true;
    blend.append(o);
  }
  const view = el<HTMLSelectElement>('select');
  for (const v of ['natural', 'green', 'enhanced', 'pseudocolor'] as const) {
    const o = document.createElement('option');
    o.value = v; o.textContent = ({ natural: '自然', green: '绿通道', enhanced: '增强', pseudocolor: '伪彩' } as const)[v];
    if (s.defaultViewMode === v) o.selected = true;
    view.append(o);
  }
  const footer = el<HTMLInputElement>('input'); footer.value = s.reportFooter;

  const saveBtn = h('button', {}, '保存设置');
  saveBtn.addEventListener('click', async () => {
    const next = {
      ...s,
      ransacIterations: Number(ransac.value),
      eccIterations: Number(ecc.value),
      lesionMergeAngle: Number(merge.value),
      blendMode: blend.value as 'feather' | 'twoband',
      defaultViewMode: view.value as typeof s.defaultViewMode,
      reportFooter: footer.value,
    };
    await settingsRepo.save(next);
    store.set({ settings: next });
    store.toast('设置已保存');
  });

  card.append(
    h('h1', {}, '系统设置'),
    row('RANSAC 迭代次数', ransac, '特征配准采样次数（兼容保留，当前主用块匹配）'),
    row('ECC 迭代次数', ecc, '精配准最大迭代'),
    row('病灶合并角阈值(弧度)', merge, '球面角距离小于该值的同类病灶合并为一个'),
    row('融合方式', blend, '羽化加权或两带（低频+高频）融合'),
    row('默认视图', view, '打开全景时的默认渲染模式'),
    row('报告页脚', footer, '导出阅片报告时显示的落款'),
    saveBtn,
  );
  clear(root);
  root.append(card);
}

function row(label: string, control: HTMLElement, hint: string) {
  return h('div', { class: 'form-row' },
    h('label', {}, label),
    control,
    h('span', { class: 'muted', style: 'font-size:12px' }, hint),
  );
}
