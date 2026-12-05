/** 基础数学：向量、矩阵、Wahba、相似变换 RANSAC */
import { test, assert, assertClose } from './harness.ts';
import { v3, m3, wahbaRotation, jacobiEigen4 } from '../src/core/vector.ts';
import { fitSimilarity, ransacSimilarity, applySimilarity, invertSimilarity } from '../src/core/similarity.ts';
import { mulberry32 } from '../src/core/rng.ts';
import { cameraFromCenter, pixelToRay, rayToPixel, makeCamera, DEG } from '../src/core/camera.ts';

test('向量归一化与点积', () => {
  const n = v3.normalize([3, 4, 0]);
  assertClose(v3.norm(n), 1, 1e-12, '单位长度');
  assertClose(v3.dot([1, 0, 0], [0, 1, 0]), 0, 1e-12, '正交点积');
});

test('slerp 角距离正确', () => {
  const a: [number, number, number] = [1, 0, 0];
  const b: [number, number, number] = [0, 1, 0];
  const mid = v3.slerp(a, b, 0.5);
  assertClose((v3.angle(mid, a) * 180) / Math.PI, 45, 1e-9, 'slerp 中点 45°');
});

test('Jacobi 特征分解对角矩阵', () => {
  const { values } = jacobiEigen4([4, 0, 0, 0, 0, 1, 0, 0, 0, 0, 3, 0, 0, 0, 0, 2]);
  assertClose(values[0], 1, 1e-9, '最小特征值');
  assertClose(values[3], 4, 1e-9, '最大特征值');
});

test('Wahba 恢复已知旋转', () => {
  const axis = v3.normalize([0.3, 0.7, 0.4]);
  const theta = 0.4;
  const trueR = m3.fromColumns(
    v3.rotateAxis([1, 0, 0], axis, theta),
    v3.rotateAxis([0, 1, 0], axis, theta),
    v3.rotateAxis([0, 0, 1], axis, theta),
  );
  const vectors: [number, number, number][] = [
    [1, 0, 0], [0, 1, 0], [0, 0, 1],
    [1, 1, 0], [1, 0, 1], [0, 1, 1], [-1, 2, 0.5],
  ];
  const pairs = vectors.map((v) => ({ a: v3.normalize(v), b: v3.normalize(m3.apply(trueR, v)) }));
  const r = wahbaRotation(pairs);
  for (let i = 0; i < 9; i++) assertClose(r[i], trueR[i], 1e-9, `矩阵元素 ${i}`);
});

test('相似变换最小二乘拟合', () => {
  const truth = { scale: 1.05, rot: 0.12, tx: 7.3, ty: -4.1 };
  const pts = [
    { x: 10, y: 20 }, { x: 50, y: 60 }, { x: 80, y: 15 }, { x: 120, y: 90 }, { x: 30, y: 110 },
  ];
  const pairs = pts.map((p) => ({ p, q: applySimilarity(truth, p) }));
  const fit = fitSimilarity(pairs)!;
  assertClose(fit.scale, truth.scale, 1e-9, '尺度');
  assertClose(fit.rot, truth.rot, 1e-9, '旋转');
  assertClose(fit.tx, truth.tx, 1e-8, '平移x');
  assertClose(fit.ty, truth.ty, 1e-8, '平移y');
});

test('RANSAC 在外点污染下恢复变换', () => {
  const rng = mulberry32(42);
  const truth = { scale: 1, rot: 0.08, tx: 12, ty: -9 };
  const pairs = [];
  for (let i = 0; i < 24; i++) {
    const p = { x: rng() * 300 + 20, y: rng() * 300 + 20 };
    pairs.push({ p, q: applySimilarity(truth, p) });
  }
  // 混入 6 个外点
  for (let i = 0; i < 6; i++) {
    pairs.push({ p: { x: rng() * 300, y: rng() * 300 }, q: { x: rng() * 300, y: rng() * 300 } });
  }
  const res = ransacSimilarity(pairs, 2.5, 400, rng)!;
  assert(res.inliers.length >= 22, `内点数应 >=22，实际 ${res.inliers.length}`);
  assertClose(res.model.rot, truth.rot, 0.02, 'RANSAC 旋转');
  assertClose(res.model.tx, truth.tx, 1.0, 'RANSAC 平移x');
});

test('相似变换求逆往返一致', () => {
  const s = { scale: 1.3, rot: 0.5, tx: 9, ty: -3 };
  const inv = invertSimilarity(s);
  const p = { x: 42, y: 77 };
  const back = applySimilarity(inv, applySimilarity(s, p));
  assertClose(back.x, p.x, 1e-9, '逆变换 x');
  assertClose(back.y, p.y, 1e-9, '逆变换 y');
});

test('gnomonic 投影往返一致', () => {
  const cam = makeCamera([0.1, -0.2, 1], 22.5 * DEG);
  const w = 384;
  const h = 384;
  for (const [px, py] of [[100, 100], [200, 300], [50, 250]] as Array<[number, number]>) {
    const ray = pixelToRay(cam, px, py, w, h).v;
    const back = rayToPixel(cam, ray, w, h)!;
    assertClose(back.x, px, 1e-6, `像素往返 x@${px}`);
    assertClose(back.y, py, 1e-6, `像素往返 y@${py}`);
  }
});

test('相机正交基归一', () => {
  const cam = cameraFromCenter([0.3, 0.5, 1], [0, 1, 0], 22.5 * DEG);
  assertClose(v3.norm(cam.center), 1, 1e-12, 'center 单位化');
  assertClose(v3.norm(cam.right), 1, 1e-12, 'right 单位化');
  assertClose(v3.dot(cam.right, cam.center), 0, 1e-12, 'right ⟂ center');
  assertClose(v3.dot(cam.up, cam.center), 0, 1e-12, 'up ⟂ center');
});
