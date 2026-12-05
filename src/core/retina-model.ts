/**
 * 程序化视网膜模型：血管树、分叉点、视盘/黄斑、三类病灶。
 * 所有几何都在单位球面上表达（角距离、slerp 路径），
 * 与真实眼底 45° 相机的球面成像方式一致。
 */
import type { LesionKind, Vec3 } from './types.ts';
import { DEG, sphericalToVec } from './camera.ts';
import { gaussian, mulberry32, type Rng } from './rng.ts';
import { v3 } from './vector.ts';

export interface SphereVessel {
  points: Vec3[];
  /** 各点处血管角半径（弧度） */
  radii: number[];
  parentId: number | null;
  id: number;
}

export interface SphereLesion {
  id: string;
  kind: LesionKind;
  v: Vec3;
  /** 角半径（弧度） */
  radius: number;
}

export interface Retina {
  seed: number;
  opticDisc: Vec3;
  fovea: Vec3;
  vessels: SphereVessel[];
  bifurcations: Vec3[];
  lesions: SphereLesion[];
}

/** 视盘位于光轴鼻侧约 15°，黄斑在光轴附近 */
export function defaultLandmarks(): { opticDisc: Vec3; fovea: Vec3 } {
  return {
    opticDisc: sphericalToVec(-15 * DEG, 0),
    fovea: sphericalToVec(0, 0),
  };
}

/** 在 from 处沿切向 tangent 走角距离 angle，落点归一化到球面 */
function tangentMove(from: Vec3, tangent: Vec3, angle: number): Vec3 {
  const t = v3.normalize(v3.sub(tangent, v3.scale(from, v3.dot(tangent, from))));
  const target = v3.normalize(v3.add(v3.scale(from, Math.cos(angle)), v3.scale(t, Math.sin(angle))));
  return target;
}

function buildVesselSubtree(
  rng: Rng,
  vessels: SphereVessel[],
  bifurcations: Vec3[],
  start: Vec3,
  tangent: Vec3,
  radiusRad: number,
  depth: number,
  parentId: number | null,
  idCounter: { n: number },
): void {
  const id = idCounter.n++;
  const points: Vec3[] = [start];
  const radii: number[] = [radiusRad];
  let cur = start;
  let tan = v3.normalize(tangent);
  const steps = 3 + Math.floor(rng() * 3);
  for (let s = 0; s < steps; s++) {
    // 随机游走：在切平面内加侧向扰动，保证血管平滑且不离开球面
    const side = v3.normalize(v3.cross(cur, tan));
    const wobble = gaussian(rng, 0, 0.35);
    tan = v3.normalize(v3.add(tan, v3.scale(side, wobble)));
    tan = v3.normalize(v3.sub(tan, v3.scale(cur, v3.dot(tan, cur))));
    const stepAngle = (2.6 + rng() * 1.8) * DEG;
    cur = tangentMove(cur, tan, stepAngle);
    points.push(cur);
    radii.push(radiusRad * (1 - 0.12 * (s + 1) / steps));
  }
  vessels.push({ id, points, radii, parentId });

  if (depth <= 0 || radiusRad < 0.08 * DEG) return;

  // 1~3 个分叉
  const childCount = rng() < 0.25 ? 3 : 2;
  bifurcations.push(cur);
  for (let c = 0; c < childCount; c++) {
    const spread = childCount === 2 ? 0.55 : 0.75;
    const sign = childCount === 2 ? (c === 0 ? -1 : 1) : c - 1;
    const axis = v3.normalize(v3.cross(cur, tan));
    let childTan = v3.rotateAxis(tan, axis, sign * spread * (0.7 + rng() * 0.6));
    childTan = v3.normalize(v3.add(childTan, v3.scale(cur, -v3.dot(childTan, cur))));
    buildVesselSubtree(
      rng, vessels, bifurcations, cur, childTan,
      radiusRad * (0.62 + rng() * 0.12), depth - 1, id, idCounter,
    );
  }
}

export function generateRetina(seed: number): Retina {
  const rng = mulberry32(seed);
  const { opticDisc, fovea } = defaultLandmarks();
  const vessels: SphereVessel[] = [];
  const bifurcations: Vec3[] = [];
  const idCounter = { n: 0 };

  // 四条主干：上/下 × 颞/弓，从视盘出发向黄斑两侧弓形包绕
  const rootAngles = [35 * DEG, 145 * DEG, -35 * DEG, -145 * DEG];
  for (const a of rootAngles) {
    const tangent = sphericalToVec(a, 0);
    buildVesselSubtree(rng, vessels, bifurcations, opticDisc, tangent, 0.55 * DEG, 5, null, idCounter);
  }

  const lesions: SphereLesion[] = [];
  let lesionSeq = 0;
  const farEnough = (v: Vec3, minDeg: number, anchor: Vec3) => v3.angle(v, anchor) > minDeg * DEG;

  const randomRetinaPoint = (): Vec3 => {
    for (let tries = 0; tries < 40; tries++) {
      const v = sphericalToVec((rng() - 0.5) * 70 * DEG, (rng() - 0.5) * 55 * DEG);
      if (farEnough(v, 8, fovea) && farEnough(v, 10, opticDisc)) return v;
    }
    return sphericalToVec(20 * DEG, 20 * DEG);
  };

  // 微血管瘤：贴着血管的小红点
  const allVesselPoints: Array<{ v: Vec3; r: number }> = [];
  for (const vs of vessels) {
    vs.points.forEach((p, i) => allVesselPoints.push({ v: p, r: vs.radii[i] }));
  }
  for (let k = 0; k < 14; k++) {
    const pick = allVesselPoints[Math.floor(rng() * allVesselPoints.length)];
    const side = v3.normalize(v3.cross(pick.v, sphericalToVec(rng() * 2 * Math.PI, 0)));
    const v = tangentMove(pick.v, side, Math.abs(gaussian(rng, 0.35 * DEG, 0.12 * DEG)));
    if (!farEnough(v, 4, fovea)) continue;
    lesions.push({
      id: `L${seed}_${lesionSeq++}`,
      kind: 'microaneurysm',
      v,
      radius: (0.16 + rng() * 0.14) * DEG,
    });
  }

  // 出血点：斑片状暗红
  for (let k = 0; k < 9; k++) {
    lesions.push({
      id: `L${seed}_${lesionSeq++}`,
      kind: 'hemorrhage',
      v: randomRetinaPoint(),
      radius: (0.7 + rng() * 1.1) * DEG,
    });
  }

  // 渗出：亮黄硬渗
  for (let k = 0; k < 10; k++) {
    lesions.push({
      id: `L${seed}_${lesionSeq++}`,
      kind: 'exudate',
      v: randomRetinaPoint(),
      radius: (0.35 + rng() * 0.7) * DEG,
    });
  }

  return { seed, opticDisc, fovea, vessels, bifurcations, lesions };
}

/**
 * 第二次检查：血管树/视盘黄斑不变（同一病人），病灶演变。
 * - 约 30% 消退，部分持续略增大，再新增一批；
 * - id 保留，便于随访对比测试。
 */
export function evolveRetina(base: Retina, seed: number): Retina {
  const rng = mulberry32(seed);
  const kept: SphereLesion[] = [];
  for (const l of base.lesions) {
    const roll = rng();
    if (roll < 0.3) continue; // 消退
    kept.push({
      ...l,
      radius: l.radius * (0.85 + rng() * 0.5),
      v: tangentMove(l.v, sphericalToVec(rng() * 2 * Math.PI, 0), gaussian(rng, 0, 0.08) * DEG),
    });
  }
  let seq = base.lesions.length;
  const added: SphereLesion[] = [];
  const farEnough = (v: Vec3, anchor: Vec3, minDeg: number) => v3.angle(v, anchor) > minDeg * DEG;
  for (let k = 0; k < 8; k++) {
    const v = sphericalToVec((rng() - 0.5) * 70 * DEG, (rng() - 0.5) * 55 * DEG);
    if (!farEnough(v, base.fovea, 8) || !farEnough(v, base.opticDisc, 10)) continue;
    const kind: LesionKind = rng() < 0.4 ? 'hemorrhage' : rng() < 0.6 ? 'exudate' : 'microaneurysm';
    added.push({
      id: `L${seed}_n${seq++}`,
      kind,
      v,
      radius: (kind === 'hemorrhage' ? 0.7 + rng() * 1.1 : 0.2 + rng() * 0.6) * DEG,
    });
  }
  return {
    ...base,
    seed,
    lesions: [...kept, ...added],
  };
}
