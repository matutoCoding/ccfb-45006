/**
 * 全局应用状态（发布订阅）+ 哈希路由。
 */
import type {
  Patient,
  AppSettings,
  ViewMode,
  Lesion,
  CameraPose,
  PanoGeometry,
  RasterImage,
} from '../core/types.ts';
import type { StitchClientResult } from '../stitch-client.ts';

export interface AppState {
  route: string;
  patients: Patient[];
  selectedPatientId: string | null;
  selectedExamId: string | null;
  settings: AppSettings;
  currentPano: RasterImage | null;
  currentGeometry: PanoGeometry | null;
  currentCameras: CameraPose[];
  currentLesions: Lesion[];
  viewMode: ViewMode;
  stitchResult: StitchClientResult | null;
  busy: boolean;
  toast: string;
}

const initial: AppState = {
  route: '#/patients',
  patients: [],
  selectedPatientId: null,
  selectedExamId: null,
  settings: {
    id: 'singleton',
    ransacIterations: 400,
    eccIterations: 15,
    lesionMergeAngle: 0.035,
    blendMode: 'feather',
    defaultViewMode: 'natural',
    reportFooter: '眼底全景拼接阅片系统',
  },
  currentPano: null,
  currentGeometry: null,
  currentCameras: [],
  currentLesions: [],
  viewMode: 'natural',
  stitchResult: null,
  busy: false,
  toast: '',
};

type Listener = (s: AppState) => void;

class AppStore {
  private state: AppState = initial;
  private listeners = new Set<Listener>();

  get(): AppState {
    return this.state;
  }

  set(partial: Partial<AppState>) {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((l) => l(this.state));
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  toast(message: string) {
    this.set({ toast: message });
    setTimeout(() => {
      if (this.state.toast === message) this.set({ toast: '' });
    }, 2600);
  }
}

export const store = new AppStore();

/** 哈希路由：location.hash 变化时更新 route 并触发重渲染 */
export function startRouter(onRoute: (route: string) => void) {
  const sync = () => {
    const route = location.hash || '#/patients';
    store.set({ route });
    onRoute(route);
  };
  window.addEventListener('hashchange', sync);
  sync();
}

export function navigate(hash: string) {
  location.hash = hash;
}
