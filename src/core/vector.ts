/**
 * 三维向量 / 3x3 矩阵 / 四元数基础运算（无依赖）。
 */
import type { Mat3, Quat, Vec3 } from './types.ts';

export const v3 = {
  add(a: Vec3, b: Vec3): Vec3 {
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  },
  sub(a: Vec3, b: Vec3): Vec3 {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  },
  scale(a: Vec3, s: number): Vec3 {
    return [a[0] * s, a[1] * s, a[2] * s];
  },
  dot(a: Vec3, b: Vec3): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  },
  cross(a: Vec3, b: Vec3): Vec3 {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  },
  norm(a: Vec3): number {
    return Math.hypot(a[0], a[1], a[2]);
  },
  normalize(a: Vec3): Vec3 {
    const n = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / n, a[1] / n, a[2] / n];
  },
  /** 球面线性插值 */
  slerp(a: Vec3, b: Vec3, t: number): Vec3 {
    const an = v3.normalize(a);
    const bn = v3.normalize(b);
    let d = Math.max(-1, Math.min(1, v3.dot(an, bn)));
    if (d > 0.9995) {
      return v3.normalize(v3.add(v3.scale(an, 1 - t), v3.scale(bn, t)));
    }
    const theta = Math.acos(d);
    const sinTheta = Math.sin(theta);
    const w1 = Math.sin((1 - t) * theta) / sinTheta;
    const w2 = Math.sin(t * theta) / sinTheta;
    return [
      an[0] * w1 + bn[0] * w2,
      an[1] * w1 + bn[1] * w2,
      an[2] * w1 + bn[2] * w2,
    ];
  },
  /** 角距离（弧度） */
  angle(a: Vec3, b: Vec3): number {
    const d = Math.max(-1, Math.min(1, v3.dot(v3.normalize(a), v3.normalize(b))));
    return Math.acos(d);
  },
  /** Rodrigues: 绕单位轴 k 旋转 a */
  rotateAxis(a: Vec3, k: Vec3, theta: number): Vec3 {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const dot = v3.dot(k, a);
    const cross = v3.cross(k, a);
    return [
      a[0] * c + cross[0] * s + k[0] * dot * (1 - c),
      a[1] * c + cross[1] * s + k[1] * dot * (1 - c),
      a[2] * c + cross[2] * s + k[2] * dot * (1 - c),
    ];
  },
  neg(a: Vec3): Vec3 {
    return [-a[0], -a[1], -a[2]];
  },
};

export const m3 = {
  identity(): Mat3 {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  },
  mul(a: Mat3, b: Mat3): Mat3 {
    const out = new Array(9).fill(0) as Mat3;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        out[r * 3 + c] =
          a[r * 3] * b[c] +
          a[r * 3 + 1] * b[3 + c] +
          a[r * 3 + 2] * b[6 + c];
      }
    }
    return out;
  },
  apply(a: Mat3, p: Vec3): Vec3 {
    return [
      a[0] * p[0] + a[1] * p[1] + a[2] * p[2],
      a[3] * p[0] + a[4] * p[1] + a[5] * p[2],
      a[6] * p[0] + a[7] * p[1] + a[8] * p[2],
    ];
  },
  transpose(a: Mat3): Mat3 {
    return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
  },
  det(a: Mat3): number {
    return (
      a[0] * (a[4] * a[8] - a[5] * a[7]) -
      a[1] * (a[3] * a[8] - a[5] * a[6]) +
      a[2] * (a[3] * a[7] - a[4] * a[6])
    );
  },
  /** 以三个基向量（列）构造旋转矩阵 */
  fromColumns(c0: Vec3, c1: Vec3, c2: Vec3): Mat3 {
    return [
      c0[0], c1[0], c2[0],
      c0[1], c1[1], c2[1],
      c0[2], c1[2], c2[2],
    ];
  },
};

export const quat = {
  identity(): Quat {
    return [0, 0, 0, 1];
  },
  normalize(q: Quat): Quat {
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
  },
  toMat3(q: Quat): Mat3 {
    const [x, y, z, w] = q;
    return [
      1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
      2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
      2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    ];
  },
};

/**
 * 4x4 对称矩阵 Jacobi 特征分解（用于 Wahba 问题）。
 * 返回升序特征值与对应特征向量（列）。
 */
export function jacobiEigen4(a: number[]): { values: number[]; vectors: number[][] } {
  const m = a.slice();
  const v = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let iter = 0; iter < 60; iter++) {
    let off = 0;
    for (let p = 0; p < 4; p++) {
      for (let q = p + 1; q < 4; q++) off += Math.abs(m[p * 4 + q]);
    }
    if (off < 1e-14) break;
    for (let p = 0; p < 4; p++) {
      for (let q = p + 1; q < 4; q++) {
        const apq = m[p * 4 + q];
        if (Math.abs(apq) < 1e-15) continue;
        const app = m[p * 4 + p];
        const aqq = m[q * 4 + q];
        const phi = 0.5 * Math.atan2(2 * apq, aqq - app);
        const c = Math.cos(phi);
        const s = Math.sin(phi);
        for (let k = 0; k < 4; k++) {
          const mpk = m[p * 4 + k];
          const mqk = m[q * 4 + k];
          m[p * 4 + k] = c * mpk - s * mqk;
          m[q * 4 + k] = s * mpk + c * mqk;
        }
        for (let k = 0; k < 4; k++) {
          const mkp = m[k * 4 + p];
          const mkq = m[k * 4 + q];
          m[k * 4 + p] = c * mkp - s * mkq;
          m[k * 4 + q] = s * mkp + c * mkq;
        }
        for (let k = 0; k < 4; k++) {
          const vkp = v[k * 4 + p];
          const vkq = v[k * 4 + q];
          v[k * 4 + p] = c * vkp - s * vkq;
          v[k * 4 + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const idx = [0, 1, 2, 3].sort((i, j) => m[i * 4 + i] - m[j * 4 + j]);
  const values = idx.map((i) => m[i * 4 + i]);
  const vectors = idx.map((i) => [v[i], v[4 + i], v[8 + i], v[12 + i]]);
  return { values, vectors };
}

/**
 * Wahba: 给定对应单位向量对 (a_i -> b_i)，求最优旋转 R 使 R a_i ≈ b_i。
 * 四元数法（Markley），返回 3x3 旋转矩阵。
 */
export function wahbaRotation(pairs: Array<{ a: Vec3; b: Vec3 }>): Mat3 {
  // K = [ tr(B)  z' ; z  B+B'-tr(B)I ]，B = sum b a'
  let b00 = 0, b01 = 0, b02 = 0, b10 = 0, b11 = 0, b12 = 0, b20 = 0, b21 = 0, b22 = 0;
  for (const { a, b } of pairs) {
    b00 += b[0] * a[0]; b01 += b[0] * a[1]; b02 += b[0] * a[2];
    b10 += b[1] * a[0]; b11 += b[1] * a[1]; b12 += b[1] * a[2];
    b20 += b[2] * a[0]; b21 += b[2] * a[1]; b22 += b[2] * a[2];
  }
  const tr = b00 + b11 + b22;
  // Davenport q 方法 K 矩阵（3+1 块），最大特征值特征向量即最优四元数 [x,y,z,w]。
  // z = [B23-B32, B31-B13, B12-B21]（0 基索引）
  const z1 = b21 - b12;
  const z2 = b02 - b20;
  const z3 = b10 - b01;
  const k = [
    b00 + b00 - tr, b01 + b10, b02 + b20, z1,
    b01 + b10, b11 + b11 - tr, b12 + b21, z2,
    b02 + b20, b12 + b21, b22 + b22 - tr, z3,
    z1, z2, z3, tr,
  ];
  const { vectors } = jacobiEigen4(k);
  // 最大特征值对应最后一列（升序）
  const q = vectors[3];
  const qu: Quat = [q[0], q[1], q[2], q[3]];
  return quat.toMat3(quat.normalize(qu));
}
