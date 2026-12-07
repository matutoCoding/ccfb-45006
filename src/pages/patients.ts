// 页面：病人管理（列表 / 新增 / 编辑 / 删除 / 进入检查）
import type { AppCtx } from '../app';
import type { Patient } from '../core/types';
import { el, clear, modal, confirmDialog, toast, badge } from '../ui/dom';
import { seedDemoData } from '../core/services';

const AVATAR_COLORS = ['#1d6fe0', '#0ea5e9', '#7c3aed', '#16a34a', '#d97706', '#dc2626', '#0891b2'];

function avatarColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function patientForm(initial: Partial<Patient>): { node: HTMLElement; getData: () => Patient } {
  const nameInput = el('input', { class: 'input', placeholder: '如：李某', value: initial.name ?? '' }) as HTMLInputElement;
  const genderSel = el('select', { class: 'input' }, [
    el('option', { value: '男', selected: initial.gender === '男' || !initial.gender }, '男'),
    el('option', { value: '女', selected: initial.gender === '女' }, '女'),
    el('option', { value: '未知', selected: initial.gender === '未知' }, '未知'),
  ]) as HTMLSelectElement;
  const ageInput = el('input', { class: 'input', type: 'number', min: '0', max: '120', value: String(initial.age ?? 55) }) as HTMLInputElement;
  const noInput = el('input', { class: 'input', placeholder: '门诊号 / 病历号', value: initial.patientNo ?? '' }) as HTMLInputElement;
  const phoneInput = el('input', { class: 'input', placeholder: '联系电话（可选）', value: initial.phone ?? '' }) as HTMLInputElement;
  const diagInput = el('input', { class: 'input', placeholder: '如：2 型糖尿病 · DR', value: initial.diagnosis ?? '' }) as HTMLInputElement;
  const noteInput = el('textarea', { class: 'input', rows: '3', placeholder: '备注（可选）' }, initial.note ?? '') as HTMLTextAreaElement;

  const node = el('div', {}, [
    el('div', { class: 'field-row' }, [
      el('label', { class: 'field' }, [el('span', {}, '姓名 *'), nameInput]),
      el('label', { class: 'field', style: { maxWidth: '110px' } }, [el('span', {}, '性别'), genderSel]),
      el('label', { class: 'field', style: { maxWidth: '110px' } }, [el('span', {}, '年龄'), ageInput]),
    ]),
    el('div', { class: 'field-row' }, [
      el('label', { class: 'field' }, [el('span', {}, '病历号'), noInput]),
      el('label', { class: 'field' }, [el('span', {}, '电话'), phoneInput]),
    ]),
    el('label', { class: 'field' }, [el('span', {}, '诊断'), diagInput]),
    el('label', { class: 'field', style: { marginBottom: '0' } }, [el('span', {}, '备注'), noteInput]),
  ]);

  return {
    node,
    getData: () => ({
      id: initial.id ?? `patient_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: nameInput.value.trim() || '未命名患者',
      gender: genderSel.value as Patient['gender'],
      age: Math.max(0, Math.min(120, Number(ageInput.value) || 0)),
      patientNo: noInput.value.trim(),
      phone: phoneInput.value.trim(),
      diagnosis: diagInput.value.trim(),
      note: noteInput.value.trim(),
      createdAt: initial.createdAt ?? Date.now(),
      updatedAt: Date.now(),
      demo: initial.demo,
    }),
  };
}

export function mountPatients(container: HTMLElement, ctx: AppCtx): () => void {
  const root = el('div', { class: 'page' });
  container.appendChild(root);

  async function render(): Promise<void> {
    clear(root);
    const patients = (await ctx.db.listPatients()).sort((a, b) => b.updatedAt - a.updatedAt);
    const exams = await ctx.db.listExams();
    const tileCount = (await Promise.all(exams.map((e) => ctx.db.listTilesByExam(e.id)))).reduce((a, l) => a + l.length, 0);
    const anns = await ctx.db.listAnnotationsByPatient ? null : null;
    void anns;

    const toolbar = el('div', { class: 'toolbar' }, [
      el('div', {}, [
        el('h2', { style: { margin: '0', fontSize: '20px' } }, '病人管理'),
        el('div', { class: 'text-sm text-mute', style: { marginTop: '2px' } }, '所有数据保存在本机浏览器 IndexedDB，不上传服务器'),
      ]),
      el('div', { class: 'spacer' }),
      el('button', {
        class: 'btn btn-ghost',
        onClick: () => runSeed(),
      }, '🧪 生成演示数据'),
      el('button', {
        class: 'btn btn-primary',
        onClick: () => openForm(null),
      }, '＋ 新增病人'),
    ]);
    root.appendChild(toolbar);

    const stats = el('div', { class: 'grid grid-4', style: { marginBottom: '18px' } }, [
      statCard('病人总数', String(patients.length), '人'),
      statCard('检查次数', String(exams.length), '次'),
      statCard('眼底照片', String(tileCount), '张'),
      statCard('演示数据', patients.some((p) => p.demo) ? '已就绪' : '未生成', patients.some((p) => p.demo) ? '可直接体验全流程' : '点击右上角生成'),
    ]);
    root.appendChild(stats);

    if (patients.length === 0) {
      root.appendChild(el('div', { class: 'card empty' }, [
        el('div', { class: 'empty-icon' }, '🩺'),
        el('h3', {}, '还没有病人档案'),
        el('p', {}, '新增真实病人并导入眼底照片，或一键生成带血管树与病灶真值的演示数据（一个病人两次检查）。'),
        el('div', { class: 'flex gap-2', style: { justifyContent: 'center' } }, [
          el('button', { class: 'btn btn-primary', onClick: () => openForm(null) }, '＋ 新增病人'),
          el('button', { class: 'btn', onClick: () => runSeed() }, '🧪 生成演示数据'),
        ]),
      ]));
      return;
    }

    const grid = el('div', { class: 'grid grid-2' });
    for (const p of patients) {
      const pExams = exams.filter((e) => e.patientId === p.id).sort((a, b) => b.date.localeCompare(a.date));
      const card = el('div', { class: 'card patient-card', role: 'button', tabIndex: '0' });
      card.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        ctx.navigate(`#/exams/${encodeURIComponent(p.id)}`);
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') ctx.navigate(`#/exams/${encodeURIComponent(p.id)}`);
      });
      card.appendChild(el('div', { class: 'avatar', style: { background: avatarColor(p.name) } }, p.name.slice(0, 1)));
      const info = el('div', { style: { minWidth: '0', flex: '1' } }, [
        el('div', { class: 'flex items-center gap-2' }, [
          el('span', { style: { fontSize: '16px', fontWeight: '800' } }, p.name),
          p.gender ? badge(`${p.gender} · ${p.age}岁`, 'gray') : null,
          p.demo ? badge('演示', 'purple') : null,
        ]),
        el('div', { class: 'text-sm text-soft', style: { marginTop: '3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
          p.diagnosis || '暂无诊断'),
        el('div', { class: 'text-sm text-mute', style: { marginTop: '3px' } },
          `${p.patientNo ? p.patientNo + ' · ' : ''}${pExams.length} 次检查${pExams[0] ? ' · 最近 ' + pExams[0].date : ''}`),
      ]);
      card.appendChild(info);
      const actions = el('div', { class: 'flex gap-2' });
      actions.appendChild(el('button', {
        class: 'btn btn-sm',
        onClick: (e: Event) => { e.stopPropagation(); openForm(p); },
      }, '编辑'));
      actions.appendChild(el('button', {
        class: 'btn btn-sm btn-danger',
        onClick: async (e: Event) => {
          e.stopPropagation();
          if (await confirmDialog(`将删除病人「${p.name}」及其全部检查、照片、拼接与标注，此操作不可恢复。`, '删除病人')) {
            await ctx.db.deletePatient(p.id);
            toast('病人已删除', 'success');
            render();
          }
        },
      }, '删除'));
      card.appendChild(actions);
      grid.appendChild(card);
    }
    root.appendChild(grid);
  }

  function statCard(label: string, value: string, sub: string): HTMLElement {
    return el('div', { class: 'stat' }, [
      el('div', { class: 'stat-label' }, label),
      el('div', { class: 'stat-value' }, value),
      el('div', { class: 'stat-sub' }, sub),
    ]);
  }

  function openForm(initial: Patient | null): void {
    const form = patientForm(initial ?? {});
    const m = modal({
      title: initial ? '编辑病人' : '新增病人',
      content: form.node,
      width: 620,
      actions: [
        { label: '取消', kind: 'ghost', onClick: (h) => h.close() },
        {
          label: '保存',
          kind: 'primary',
          onClick: async (h) => {
            const data = form.getData();
            if (!data.name) { toast('请填写姓名', 'warn'); return; }
            await ctx.db.putPatient(data);
            h.close();
            toast(initial ? '病人信息已更新' : '病人已创建', 'success');
            render();
          },
        },
      ],
    });
    void m;
  }

  async function runSeed(): Promise<void> {
    const progressHost = el('div', {});
    const bar = el('div', { class: 'progress-block' }, [
      el('div', { class: 'progress', style: { marginTop: '18px' } }, [el('div', { class: 'progress-fill', id: 'seed-fill', style: { width: '2%' } })]),
      el('div', { class: 'text-sm text-soft mt-2', id: 'seed-msg' }, '准备中…'),
    ]);
    progressHost.appendChild(bar);
    const m = modal({
      title: '生成演示数据（程序化眼底）',
      content: progressHost,
      width: 520,
      actions: [{ label: '后台运行', kind: 'ghost', onClick: (h) => h.close() }],
    });
    const fill = document.getElementById('seed-fill') as HTMLElement;
    const msg = document.getElementById('seed-msg') as HTMLElement;
    try {
      const res = await seedDemoData((phase, pct, message) => {
        if (fill) fill.style.width = `${Math.max(2, Math.min(100, pct))}%`;
        if (msg && message) msg.textContent = message;
      });
      fill.style.width = '100%';
      msg.textContent = `完成：${res.patient.name}，${res.exams.length} 次检查，${res.tileCount} 张瓦片。`;
      toast('演示数据生成完成', 'success');
      setTimeout(() => { m.close(); render(); ctx.navigate(`#/exams/${encodeURIComponent(res.patient.id)}`); }, 900);
    } catch (err) {
      msg.textContent = '生成失败：' + (err instanceof Error ? err.message : String(err));
      toast('演示数据生成失败', 'error');
    }
  }

  void render();
  return () => { /* 页面无长生命周期资源 */ };
}
