// 纯数学工具：随机数、向量、3x3 齐次矩阵、最小二乘

export type Mat3 = number[]; // 长度 9，行优先

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function gaussian(x: number, sigma: number): number {
  return Math.exp(-(x * x) / (2 * sigma * sigma));
}

export const I3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function matMul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array<number>(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] =
        a[i * 3] * b[j] +
        a[i * 3 + 1] * b[3 + j] +
        a[i * 3 + 2] * b[6 + j];
    }
  }
  return r;
}

/** 齐次坐标变换（自动透视除法）。输入点 (x,y)，返回 [x', y'] */
export function applyH(m: Mat3, x: number, y: number): [number, number] {
  const d = m[6] * x + m[7] * y + m[8];
  const inv = d === 0 ? 1 : 1 / d;
  return [
    (m[0] * x + m[1] * y + m[2]) * inv,
    (m[3] * x + m[4] * y + m[5]) * inv,
  ];
}

/** 求 3x3 逆矩阵（伴随矩阵法），失败返回单位阵 */
export function invert3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return I3.slice();
  const invDet = 1 / det;
  return [
    A * invDet, -(b * i - c * h) * invDet, (b * f - c * e) * invDet,
    B * invDet, (a * i - c * g) * invDet, -(a * f - c * d) * invDet,
    C * invDet, -(a * h - b * g) * invDet, (a * e - b * d) * invDet,
  ];
}

export function translation3(tx: number, ty: number): Mat3 {
  return [1, 0, tx, 0, 1, ty, 0, 0, 1];
}

/** 由对应点估计仿射变换（两个独立 3 参数最小二乘），映射 src -> dst */
export function fitAffine(
  src: Array<[number, number]>,
  dst: Array<[number, number]>,
): Mat3 | null {
  const n = src.length;
  if (n < 3) return null;
  // 对 X 分量解 [a b tx]：min Σ (a*x + b*y + tx - X)^2
  const solve3 = (rhs: Float64Array): Float64Array | null => {
    const A = new Float64Array(9); // G^T G，参数 [1, x, y]? 用 [x,y,1]
    const b = new Float64Array(3);
    for (let k = 0; k < n; k++) {
      const [x, y] = src[k];
      const row = [x, y, 1];
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) A[i * 3 + j] += row[i] * row[j];
        b[i] += row[i] * rhs[k];
      }
    }
    return gaussSolve(A, b, 3);
  };
  const rhsX = Float64Array.from(dst.map((p) => p[0]));
  const rhsY = Float64Array.from(dst.map((p) => p[1]));
  const sx = solve3(rhsX);
  const sy = solve3(rhsY);
  if (!sx || !sy) return null;
  // H = [a b tx; c d ty; 0 0 1]，其中 X = sx[0]*x + sx[1]*y + sx[2]
  return [sx[0], sx[1], sx[2], sy[0], sy[1], sy[2], 0, 0, 1];
}

/** DLT 估计单应矩阵（带坐标归一化），映射 src -> dst，至少 4 对点 */
export function fitHomography(
  src: Array<[number, number]>,
  dst: Array<[number, number]>,
): Mat3 | null {
  const n = src.length;
  if (n < 4) return null;
  // 归一化
  const sc = normalizePoints(src);
  const dc = normalizePoints(dst);
  const N = new Float64Array(9 * 9);
  for (let k = 0; k < n; k++) {
    const [x, y] = sc.p[k];
    const [X, Y] = dc.p[k];
    const rows = [
      [-x, -y, -1, 0, 0, 0, X * x, X * y, X],
      [0, 0, 0, -x, -y, -1, Y * x, Y * y, Y],
    ];
    for (const r of rows) {
      for (let i = 0; i < 9; i++) {
        for (let j = 0; j < 9; j++) N[i * 9 + j] += r[i] * r[j];
      }
    }
  }
  // 最小特征向量（对称 9x9）：用 Jacobi 特征分解取最小特征值对应向量
  const eig = jacobiSmallestEigenvector(N, 9);
  if (!eig) return null;
  const Hn: Mat3 = [eig[0], eig[1], eig[2], eig[3], eig[4], eig[5], eig[6], eig[7], eig[8]];
  // 反归一化：p_dst_norm = Hn * p_src_norm；p_norm = T * p_orig
  // H_orig = T_dst^{-1} · Hn · T_src
  const H = matMul(invert3(dc.T), matMul(Hn, sc.T));
  // 让 h8 = 1
  const scale = H[8] === 0 ? 1 : H[8];
  return H.map((v) => v / scale);
}

function normalizePoints(pts: Array<[number, number]>): {
  p: Array<[number, number]>;
  T: Mat3;
} {
  let mx = 0;
  let my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= pts.length;
  my /= pts.length;
  let s = 0;
  for (const [x, y] of pts) s += Math.hypot(x - mx, y - my);
  s = s / pts.length || 1;
  const k = Math.SQRT2 / s;
  const p = pts.map(([x, y]) => [(x - mx) * k, (y - my) * k] as [number, number]);
  // T: 归一化变换  p_norm = T * p
  const T: Mat3 = [k, 0, -k * mx, 0, k, -k * my, 0, 0, 1];
  return { p, T };
}

/** 高斯消元解 A x = b，A 为 n x n 行优先 */
export function gaussSolve(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const M = new Float64Array(n * (n + 1));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) M[i * (n + 1) + j] = A[i * n + j];
    M[i * (n + 1) + n] = b[i];
  }
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col * (n + 1) + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r * (n + 1) + col]);
      if (v > best) {
        best = v;
        piv = r;
      }
    }
    if (best < 1e-10) return null;
    if (piv !== col) {
      for (let j = 0; j <= n; j++) {
        const tmp = M[col * (n + 1) + j];
        M[col * (n + 1) + j] = M[piv * (n + 1) + j];
        M[piv * (n + 1) + j] = tmp;
      }
    }
    const d = M[col * (n + 1) + col];
    for (let j = col; j <= n; j++) M[col * (n + 1) + j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r * (n + 1) + col];
      if (Math.abs(factor) < 1e-14) continue;
      for (let j = col; j <= n; j++) {
        M[r * (n + 1) + j] -= factor * M[col * (n + 1) + j];
      }
    }
  }
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = M[i * (n + 1) + n];
  return x;
}

/** 对称矩阵 Jacobi 特征分解，返回最小特征值对应的特征向量（长度 n） */
function jacobiSmallestEigenvector(A: Float64Array, n: number): Float64Array | null {
  const a = Float64Array.from(A);
  const V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;
  for (let iter = 0; iter < 200; iter++) {
    let p = 0;
    let q = 1;
    let max = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const v = Math.abs(a[i * n + j]);
        if (v > max) {
          max = v;
          p = i;
          q = j;
        }
      }
    }
    if (max < 1e-12) break;
    const app = a[p * n + p];
    const aqq = a[q * n + q];
    const apq = a[p * n + q];
    const tau = (aqq - app) / (2 * apq);
    let t: number;
    if (Math.abs(tau) < 1e-20) t = 1;
    else t = Math.sign(tau) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    // 旋转 A
    for (let k = 0; k < n; k++) {
      const akp = a[k * n + p];
      const akq = a[k * n + q];
      a[k * n + p] = c * akp - s * akq;
      a[k * n + q] = s * akp + c * akq;
    }
    for (let k = 0; k < n; k++) {
      const apk = a[p * n + k];
      const aqk = a[q * n + k];
      a[p * n + k] = c * apk - s * aqk;
      a[q * n + k] = s * apk + c * aqk;
    }
    // 累积 V
    for (let k = 0; k < n; k++) {
      const vkp = V[k * n + p];
      const vkq = V[k * n + q];
      V[k * n + p] = c * vkp - s * vkq;
      V[k * n + q] = s * vkp + c * vkq;
    }
  }
  let minIdx = 0;
  let minVal = Infinity;
  for (let i = 0; i < n; i++) {
    const v = a[i * n + i];
    if (v < minVal) {
      minVal = v;
      minIdx = i;
    }
  }
  const vec = new Float64Array(n);
  for (let i = 0; i < n; i++) vec[i] = V[i * n + minIdx];
  // 归一化
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < n; i++) vec[i] /= norm;
  return vec;
}

/** RANSAC 拟合仿射：返回最佳模型与内点索引 */
export function ransacAffine(
  src: Array<[number, number]>,
  dst: Array<[number, number]>,
  opts: { iterations?: number; thresholdPx?: number; seed?: number } = {},
): { H: Mat3; inliers: number[]; errorMean: number } | null {
  const iters = opts.iterations ?? 400;
  const thr = opts.thresholdPx ?? 3.5;
  const rnd = mulberry32(opts.seed ?? 12345);
  const n = src.length;
  if (n < 3) return null;
  let best: { H: Mat3; inliers: number[] } | null = null;
  for (let it = 0; it < iters; it++) {
    const idx: number[] = [];
    while (idx.length < 3) {
      const k = Math.floor(rnd() * n);
      if (!idx.includes(k)) idx.push(k);
    }
    const H = fitAffine(
      idx.map((k) => src[k]),
      idx.map((k) => dst[k]),
    );
    if (!H) continue;
    const inliers: number[] = [];
    for (let k = 0; k < n; k++) {
      const [x, y] = applyH(H, src[k][0], src[k][1]);
      if (Math.hypot(x - dst[k][0], y - dst[k][1]) < thr) inliers.push(k);
    }
    if (!best || inliers.length > best.inliers.length) {
      best = { H, inliers };
    }
  }
  if (!best || best.inliers.length < 4) return null;
  // 用全部内点重拟合仿射，再拟合单应
  const Hf = fitAffine(
    best.inliers.map((k) => src[k]),
    best.inliers.map((k) => dst[k]),
  ) ?? best.H;
  const errors = best.inliers.map((k) => {
    const [x, y] = applyH(Hf, src[k][0], src[k][1]);
    return Math.hypot(x - dst[k][0], y - dst[k][1]);
  });
  const errorMean = errors.reduce((a, b) => a + b, 0) / errors.length;
  return { H: Hf, inliers: best.inliers, errorMean };
}

/** 点集经 H 变换后的平均/最大残差（对应点） */
export function transformResiduals(
  H: Mat3,
  src: Array<[number, number]>,
  dst: Array<[number, number]>,
): { mean: number; max: number; per: number[] } {
  const per: number[] = [];
  let sum = 0;
  let max = 0;
  for (let i = 0; i < src.length; i++) {
    const [x, y] = applyH(H, src[i][0], src[i][1]);
    const e = Math.hypot(x - dst[i][0], y - dst[i][1]);
    per.push(e);
    sum += e;
    if (e > max) max = e;
  }
  return { mean: sum / Math.max(1, src.length), max, per };
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e8).toString(36)}`;
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  const p = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
