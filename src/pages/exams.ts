// 页面：检查管理（选择病人 -> 检查列表 -> 照片导入与管理）
import type { AppCtx } from '../app';
import type { Patient, Exam, TileRecord } from '../core/types';
import { el, clear, modal, confirmDialog, toast, badge } from '../ui/dom';
import { importImageFiles } from '../core/services';
import { blobToObjectUrl } from '../core/db';

export function mountExams(container: HTMLElement, ctx: AppCtx, param?: string): () => void {
  const root = el('div', { class: 'page' });
  container.appendChild(root);
  let patients: Patient[] = [];
  let currentPatientId: string | null = param ? decodeURIComponent(param) : null;

  async function load(): Promise<void> {
    patients = (await ctx.db.listPatients()).sort((a, b) => b.updatedAt - a.updatedAt);
    if (!currentPatientId && patients.length) currentPatientId = patients[0].id;
    if (currentPatientId && !patients.some((p) => p.id === currentPatientId)) currentPatientId = patients[0]?.id ?? null;
    await render();
  }

  async function render(): Promise<void> {
    clear(root);
    if (patients.length === 0) {
      root.appendChild(el('div', { class: 'card empty' }, [
        el('div', { class: 'empty-icon' }, '📋'),
        el('h3', {}, '请先创建病人'),
        el('p', {}, '检查与眼底照片都归属于某个病人档案。'),
        el('button', { class: 'btn btn-primary', onClick: () => ctx.navigate('#/patients') }, '前往病人管理'),
      ]));
      return;
    }
    const patient = patients.find((p) => p.id === currentPatientId)!;
    const exams = (await ctx.db.listExamsByPatient(patient.id)).sort((a, b) => b.date.localeCompare(a.date));

    // 顶部病人选择
    const sel = el('select', { class: 'input', style: { maxWidth: '360px' } },
      patients.map((p) => el('option', { value: p.id, selected: p.id === currentPatientId }, `${p.name}（${p.gender}·${p.age}岁）${p.demo ? ' · 演示' : ''}`)),
    ) as HTMLSelectElement;
    sel.addEventListener('change', () => { currentPatientId = sel.value; render(); });

    root.appendChild(el('div', { class: 'toolbar' }, [
      el('div', { class: 'flex items-center gap-3' }, [
        el('span', { class: 'fw-700' }, '当前病人：'),
        sel,
        el('button', { class: 'btn btn-sm btn-ghost', onClick: () => ctx.navigate('#/patients') }, '管理病人'),
      ]),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn btn-primary', onClick: () => openCreateExam(patient) }, '＋ 新建检查'),
    ]));

    if (exams.length === 0) {
      root.appendChild(el('div', { class: 'card empty' }, [
        el('div', { class: 'empty-icon' }, '📷'),
        el('h3', {}, `${patient.name} 还没有检查`),
        el('p', {}, '一次检查对应一次眼底照相（通常 7–8 个 45° 方位）。可导入多张照片，或在病人页生成演示数据。'),
        el('button', { class: 'btn btn-primary', onClick: () => openCreateExam(patient) }, '＋ 新建检查'),
      ]));
      return;
    }

    const grid = el('div', { class: 'grid grid-2' });
    for (const exam of exams) {
      grid.appendChild(await examCard(exam, patient));
    }
    root.appendChild(grid);
  }

  async function examCard(exam: Exam, patient: Patient): Promise<HTMLElement> {
    const tiles = await ctx.db.listTilesByExam(exam.id);
    const mosaic = await ctx.db.getMosaicByExam(exam.id);
    const anns = await ctx.db.listAnnotationsByExam(exam.id);
    const urls = tiles.slice(0, 6).map((t) => (t.blob ? blobToObjectUrl(t.blob) : ''));

    const card = el('div', { class: 'card card-pad' });
    const head = el('div', { class: 'flex items-center gap-2 mb-2' }, [
      el('div', {}, [
        el('div', { class: 'fw-700', style: { fontSize: '16px' } }, `${exam.date} · ${exam.eye === 'OD' ? '右眼 OD' : exam.eye === 'OS' ? '左眼 OS' : '双眼 OU'}`),
        el('div', { class: 'text-sm text-mute' }, exam.camera || '眼底照相机'),
      ]),
      el('div', { class: 'spacer' }),
      mosaic ? badge('已拼接', 'green') : badge('未拼接', 'gray'),
      anns.length ? badge(`${anns.length} 标注`, 'blue') : null,
      exam.demo ? badge('演示', 'purple') : null,
    ]);
    card.appendChild(head);

    if (exam.note) card.appendChild(el('div', { class: 'text-sm text-soft mb-2' }, exam.note));

    const thumbRow = el('div', { class: 'thumb-row' });
    if (urls.length) {
      urls.forEach((u, i) => {
        const t = tiles[i];
        const thumb = el('div', { class: 'thumb', title: t?.name ?? '' }, [
          el('img', { src: u, alt: t?.name ?? '' }),
          el('div', { class: 'thumb-name' }, t?.name ?? `图${i + 1}`),
        ]);
        thumb.addEventListener('click', () => openTileManager(exam, patient));
        thumbRow.appendChild(thumb);
      });
      if (tiles.length > 6) thumbRow.appendChild(el('div', { class: 'thumb', style: { display: 'grid', placeItems: 'center', color: 'var(--fg-soft)', fontWeight: '700' } }, `+${tiles.length - 6}`));
    } else {
      thumbRow.appendChild(el('div', { class: 'text-sm text-mute', style: { padding: '14px 4px' } }, '暂无照片，请导入'));
    }
    card.appendChild(thumbRow);

    const actions = el('div', { class: 'flex gap-2 mt-3', style: { flexWrap: 'wrap' } }, [
      el('button', { class: 'btn btn-sm', onClick: () => openTileManager(exam, patient) }, `🖼 照片管理 (${tiles.length})`),
      el('button', {
        class: 'btn btn-sm btn-primary',
        onClick: () => ctx.navigate(`#/stitch/${encodeURIComponent(exam.id)}`),
      }, mosaic ? '🔗 查看拼接' : '🔗 开始拼接'),
      el('button', {
        class: 'btn btn-sm',
        onClick: () => ctx.navigate(`#/reading/${encodeURIComponent(exam.id)}`),
      }, '✏️ 阅片标注'),
      el('button', {
        class: 'btn btn-sm btn-ghost',
        onClick: async () => {
          if (await confirmDialog(`删除检查「${exam.date} ${exam.eye}」及其全部照片、拼接与标注？`, '删除检查')) {
            await ctx.db.deleteExam(exam.id);
            toast('检查已删除', 'success');
            render();
          }
        },
      }, '删除'),
    ]);
    card.appendChild(actions);
    return card;
  }

  function openCreateExam(patient: Patient): void {
    const dateInput = el('input', { class: 'input', type: 'date', value: new Date().toISOString().slice(0, 10) }) as HTMLInputElement;
    const eyeSel = el('select', { class: 'input' }, [
      el('option', { value: 'OD' }, '右眼 OD'),
      el('option', { value: 'OS' }, '左眼 OS'),
    ]) as HTMLSelectElement;
    const camInput = el('input', { class: 'input', value: 'Canon CR-2 / 45°', placeholder: '照相机型号' }) as HTMLInputElement;
    const noteInput = el('textarea', { class: 'input', rows: '2', placeholder: '检查备注' }) as HTMLTextAreaElement;
    const content = el('div', {}, [
      el('label', { class: 'field' }, [el('span', {}, '检查日期'), dateInput]),
      el('div', { class: 'field-row' }, [
        el('label', { class: 'field' }, [el('span', {}, '眼别'), eyeSel]),
        el('label', { class: 'field' }, [el('span', {}, '相机'), camInput]),
      ]),
      el('label', { class: 'field', style: { marginBottom: '0' } }, [el('span', {}, '备注'), noteInput]),
    ]);
    modal({
      title: `新建检查 · ${patient.name}`,
      content,
      width: 520,
      actions: [
        { label: '取消', kind: 'ghost', onClick: (h) => h.close() },
        {
          label: '创建并导入照片',
          kind: 'primary',
          onClick: async (h) => {
            const exam: Exam = {
              id: `exam_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
              patientId: patient.id,
              date: dateInput.value || new Date().toISOString().slice(0, 10),
              eye: eyeSel.value as Exam['eye'],
              camera: camInput.value.trim(),
              note: noteInput.value.trim(),
              createdAt: Date.now(),
              tileIds: [],
            };
            await ctx.db.putExam(exam);
            h.close();
            toast('检查已创建，请导入眼底照片', 'success');
            openTileManager(exam, patient);
            render();
          },
        },
      ],
    });
  }

  function openTileManager(exam: Exam, patient: Patient): void {
    const body = el('div', {});
    const m = modal({
      title: `照片管理 · ${exam.date} ${exam.eye}`,
      content: body,
      width: 860,
      actions: [
        { label: '关闭', kind: 'ghost', onClick: (h) => h.close() },
        {
          label: '前往拼接 →',
          kind: 'primary',
          onClick: (h) => { h.close(); ctx.navigate(`#/stitch/${encodeURIComponent(exam.id)}`); },
        },
      ],
    });

    const uploadZone = el('div', { class: 'upload-zone', id: 'upload-zone' }, [
      el('div', { class: 'uz-icon' }, '📤'),
      el('div', { class: 'fw-700' }, '点击选择或拖拽多张眼底照片到这里'),
      el('div', { class: 'text-sm text-mute mt-2' }, '支持 PNG / JPEG；一次检查建议 7–8 张不同方位、相邻有重叠的 45° 照片'),
    ]);
    const fileInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } }) as HTMLInputElement;
    fileInput.multiple = true;
    uploadZone.appendChild(fileInput);
    body.appendChild(uploadZone);
    const listHost = el('div', { class: 'thumb-row mt-3', id: 'tile-list', style: { flexWrap: 'wrap', overflow: 'visible' } });
    body.appendChild(listHost);

    const refreshList = async (): Promise<void> => {
      clear(listHost);
      const tiles = await ctx.db.listTilesByExam(exam.id);
      if (!tiles.length) {
        listHost.appendChild(el('div', { class: 'text-sm text-mute' }, '暂无照片'));
        return;
      }
      for (const t of tiles) {
        const url = t.blob ? blobToObjectUrl(t.blob) : '';
        const item = el('div', { style: { position: 'relative', width: '120px' } }, [
          el('div', { class: 'thumb', style: { width: '120px', height: '120px' } }, [
            url ? el('img', { src: url }) : null,
            el('div', { class: 'thumb-name' }, t.name),
          ]),
          el('button', {
            class: 'icon-btn',
            title: '删除照片',
            style: { position: 'absolute', top: '4px', right: '4px', background: 'rgba(0,0,0,.6)', color: '#fff', width: '26px', height: '26px', fontSize: '15px' },
            onClick: async () => {
              if (await confirmDialog(`删除照片「${t.name}」？`, '删除照片')) {
                await ctx.db.deleteTile(t.id);
                exam.tileIds = exam.tileIds.filter((id) => id !== t.id);
                await ctx.db.putExam(exam);
                toast('照片已删除', 'success');
                refreshList();
              }
            },
          }, '×'),
          t.source === 'generated' ? el('div', { class: 'badge badge-purple', style: { position: 'absolute', left: '4px', top: '4px', fontSize: '10px', padding: '1px 6px' } }, '演示') : null,
        ]);
        listHost.appendChild(item);
      }
    };

    const handleFiles = async (files: FileList | File[]): Promise<void> => {
      const arr = Array.from(files);
      if (!arr.length) return;
      toast(`正在导入 ${arr.length} 张照片…`, 'info');
      try {
        const n = await importImageFiles(exam.id, arr);
        toast(`已导入 ${n} 张照片`, 'success');
        await refreshList();
      } catch (err) {
        toast('导入失败：' + (err instanceof Error ? err.message : String(err)), 'error');
      }
    };
    uploadZone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => { if (fileInput.files) handleFiles(fileInput.files); });
    uploadZone.addEventListener('dragover', (e) => { e.preventDefault(); uploadZone.classList.add('drag'); });
    uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag'));
    uploadZone.addEventListener('drop', (e) => {
      e.preventDefault();
      uploadZone.classList.remove('drag');
      if (e.dataTransfer?.files) handleFiles(e.dataTransfer.files);
    });
    void patient;
    void m;
    refreshList();
  }

  void load();
  return () => { /* no-op */ };
}
