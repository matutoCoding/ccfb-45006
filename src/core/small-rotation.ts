/**
 * 小角度旋转估计：给定射线对应 (a_i -> b_i)，求小旋转向量 ω，
 * 使 b_i ≈ a_i + ω × a_i（旋转的一阶近似）。
 *
 * 适用于先验相机附近的小幅姿态修正（几度以内），
 * 线性最小二乘封闭解，不会把平移误判为大旋转。
 */
import type { Vec3 } from './types.ts';
import { v3 } from './vector.ts';

export interface SmallRotationResult {
  omega: Vec3;
  /** 旋转角（弧度） */
  angle: number;
  /** 拟合残差（弧度 RMS） */
  residual: number;
}

/**
 * 求 ω 使 Σ |b_i - (a_i + ω×a_i)|² 最小。
 * 对 ω 求导得正规方程：Σ [a_i]_×ᵀ[a_i]_× ω = -Σ [a_i]_×ᵀ b_i
 */
export function estimateSmallRotation(
  pairs: Array<{ a: Vec3; b: Vec3; w?: number }>,
  shrinkage = 0,
): SmallRotationResult {
  // H 为 3x3 对称阵，g 为 3 向量
  const h = new Array<number>(9).fill(0);
  const g: Vec3 = [0, 0, 0];
  let residualSum = 0;
  let weightSum = 0;
  for (const { a, b, w } of pairs) {
    const weight = w ?? 1;
    // 反对称矩阵 [a]_×，满足 [a]_× ω = a × ω
    const ax: Mat3Like = [
      0, -a[2], a[1],
      a[2], 0, -a[0],
      -a[1], a[0], 0,
    ];
    // H += w·[a]_×ᵀ [a]_×
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += ax[k * 3 + r] * ax[k * 3 + c];
        h[r * 3 + c] += weight * s;
      }
      // g += w·[a]_×ᵀ b
      let gs = 0;
      for (let k = 0; k < 3; k++) gs += ax[k * 3 + r] * b[k];
      g[r] += weight * gs;
    }
    const cross = v3.cross(a, b);
    residualSum += weight * v3.norm(cross) ** 2;
    weightSum += weight;
  }
  // 解 H ω = -g（3x3 高斯消元）。
  // shrinkage 为 Tikhonov 正则（向零收缩），抑制块匹配在投影边缘的虚假小旋转：
  // 正则强度按总权重量化，shrinkage 越大越倾向返回 0。
  const reg = shrinkage * Math.max(1e-9, weightSum / Math.max(1, pairs.length));
  for (let i = 0; i < 3; i++) h[i * 3 + i] += reg;
  const A: number[][] = [];
  for (let r = 0; r < 3; r++) A.push([h[r * 3], h[r * 3 + 1], h[r * 3 + 2], -g[r]]);
  const omega = solve3(A);
  const angle = Math.hypot(omega[0], omega[1], omega[2]);
  return {
    omega,
    angle,
    residual: Math.sqrt(residualSum / Math.max(1e-9, weightSum)),
  };
}

type Mat3Like = number[];

function solve3(matrix: number[][]): Vec3 {
  const m = matrix.map((row) => row.slice());
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    }
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const factor = m[r][col] / m[col][col];
      for (let c = col; c <= 3; c++) m[r][c] -= factor * m[col][c];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

/** 把小旋转向量转成旋转矩阵（Rodrigues，对小角度精确） */
export function smallRotationMatrix(omega: Vec3): number[] {
  const angle = Math.hypot(omega[0], omega[1], omega[2]);
  if (angle < 1e-10) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const k: Vec3 = [omega[0] / angle, omega[1] / angle, omega[2] / angle];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  const [x, y, z] = k;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}
