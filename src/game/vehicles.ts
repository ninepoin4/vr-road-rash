import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { limbGeo, MeshBuilder, part, quadGeo } from './geoUtils';

export type RivalKind = 'racer' | 'enforcer' | 'cop';

export interface RivalRider {
  id: number;
  kind: RivalKind;
  group: THREE.Group;
  body: THREE.Group;
  paintMat: THREE.MeshStandardMaterial;
  armPivot: THREE.Group;
  laneX: number;
  targetLaneX: number;
  dist: number; // 沿公路距离（m）
  speed: number; // 基础巡航速度 m/s
  preferGap: number; // 橡皮筋 AI：偏好与玩家保持的前方距离（m，负值为身后）
  hp: number;
  maxHp: number;
  alive: boolean;
  koTimer: number;
  koVel: THREE.Vector3;
  koRot: THREE.Vector3;
  attackCooldown: number; // 并排靠近 / 挑衅计时
  swingState: 0 | 1 | 2; // 0 待机 · 1 蓄力（可被打断） · 2 挥击
  swingT: number;
  swingCooldown: number;
  swingSide: number; // +1 用右手（对手在玩家左侧） / -1 用左手
  hitFlash: number;
  stun: number;
  strobeRed?: THREE.Mesh;
  strobeBlue?: THREE.Mesh;
}

export interface TrafficCar {
  group: THREE.Group;
  kind: 'sedan' | 'suv' | 'pickup' | 'van';
  laneX: number;
  dist: number;
  speed: number;
  width: number;
  length: number;
  nearMissed: boolean;
}

interface SharedMats {
  dark: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  lights: THREE.MeshBasicMaterial;
  arm: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
}

let sharedMats: SharedMats | null = null;

function getShared(): SharedMats {
  if (sharedMats) return sharedMats;
  sharedMats = {
    dark: new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.74, metalness: 0.18 }),
    metal: new THREE.MeshStandardMaterial({ color: 0xd2d9e2, metalness: 0.9, roughness: 0.24 }),
    lights: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    arm: new THREE.MeshStandardMaterial({ color: 0x505763, metalness: 0.78, roughness: 0.36 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x0c1522, metalness: 0.88, roughness: 0.08 }),
  };
  for (const m of Object.values(sharedMats)) m.userData.shared = true;
  return sharedMats;
}

// 共享几何（7 个对手共用，减少显存与初始化耗时）
let rivalGeoCache: {
  arm: THREE.BufferGeometry;
  tire: THREE.TorusGeometry;
  rim: THREE.CylinderGeometry;
  hub: THREE.CylinderGeometry;
  torusFender: THREE.TorusGeometry;
  tireCyl: THREE.CylinderGeometry;
} | null = null;

function getRivalGeo() {
  if (rivalGeoCache) return rivalGeoCache;
  const armParts = [
    part(limbGeo([0, 0, 0], [0.34, 0.05, -0.1], 0.055, 0.048, 6)),
    part(limbGeo([0.37, 0.06, -0.1], [0.42, 0.64, -0.44], 0.028, 0.04, 6)),
    part(limbGeo([0.4, 0.42, -0.28], [0.52, 0.46, -0.32], 0.05, 0.02, 6)),
    part(new THREE.SphereGeometry(0.062, 7, 5), { p: [0.36, 0.05, -0.11] }),
  ];
  const armGeo = mergeGeometries(armParts, false)!;
  armParts.forEach((p) => p.dispose());
  rivalGeoCache = {
    arm: armGeo,
    tire: new THREE.TorusGeometry(0.235, 0.078, 5, 12),
    rim: new THREE.CylinderGeometry(0.165, 0.165, 0.105, 10),
    hub: new THREE.CylinderGeometry(0.07, 0.07, 0.12, 8),
    torusFender: new THREE.TorusGeometry(0.335, 0.05, 4, 8, 2.0),
    tireCyl: new THREE.CylinderGeometry(0.03, 0.03, 0.13, 6),
  };
  return rivalGeoCache;
}

/**
 * 精雕敌方重机暴走骑手：流线整流罩 + 油箱 + 尾翼 + 前叉/排气/轮毂 + 伏身骑手（镜面全盔、四肢、手套）
 * 每个骑手按材质合并为 5 个 Mesh（漆面/暗部/金属/灯光/持械手臂）→ 5 个 DrawCall。
 */
export function createRivalRider(id: number, kind: RivalKind, laneX: number, dist: number): RivalRider {
  const sh = getShared();
  const rg = getRivalGeo();
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  const bodyHex =
    kind === 'cop' ? 0xf1f5f9 : kind === 'enforcer' ? 0x262b35 : [0xe63946, 0xff7b00, 0x2a9d8f, 0x7b5cd6][id % 4];
  const paintMat = new THREE.MeshStandardMaterial({
    color: bodyHex,
    metalness: 0.55,
    roughness: 0.26,
    emissive: 0xff5a1a,
    emissiveIntensity: 0,
  });

  const E = 0x2a2e36; // 引擎
  const L = kind === 'enforcer' ? 0x4b362b : 0x272430; // 皮衣
  const mb = new MeshBuilder({ vertexColors: true });

  // ---------- 暗部（顶点色统一进 dark 材质） ----------
  mb.add(sh.dark, rg.tire, { p: [0, 0.313, -0.8], r: [0, Math.PI / 2, 0], color: 0x0f1013 });
  mb.add(sh.dark, rg.tire, { p: [0, 0.313, 0.74], r: [0, Math.PI / 2, 0], color: 0x0f1013 });
  for (const sx of [-0.27, 0.27]) {
    mb.add(sh.dark, rg.tireCyl, { p: [sx, 1.02, -0.53], r: [0, 0, Math.PI / 2], color: 0x15161a });
  }
  mb.add(sh.dark, new THREE.BoxGeometry(0.32, 0.38, 0.46), { p: [0, 0.52, 0.02], r: [0.12, 0, 0], color: E });
  mb.add(sh.dark, new THREE.SphereGeometry(0.22, 8, 6), { p: [0, 0.43, -0.18], s: [0.72, 0.5, 1.25], color: 0x22252c });
  mb.add(sh.dark, new THREE.BoxGeometry(0.25, 0.07, 0.46), { p: [0, 0.975, 0.42], color: 0x17181d });
  mb.add(sh.dark, new THREE.BoxGeometry(0.2, 0.05, 0.46), { p: [0, 0.73, 0.8], r: [-0.3, 0, 0], color: 0x1b1d22 });
  for (const sx of [-1, 1]) {
    mb.add(sh.dark, new THREE.CylinderGeometry(0.062, 0.056, 0.14, 8), {
      p: [sx * 0.215, 0.7, 0.88],
      r: [1.18, 0, 0],
      color: 0x2f333b,
    });
  }
  // 车手：髋 / 躯干 / 肩 / 臂 / 腿 / 靴 / 手套
  mb.add(sh.dark, new THREE.SphereGeometry(0.19, 8, 6), { p: [0, 1.08, 0.35], s: [1.12, 0.8, 1.0], color: L });
  mb.add(sh.dark, new THREE.SphereGeometry(0.22, 10, 8), { p: [0, 1.32, 0.1], s: [0.8, 1.34, 0.68], r: [0.74, 0, 0], color: L });
  for (const sx of [-1, 1]) {
    mb.add(sh.dark, new THREE.SphereGeometry(0.09, 8, 6), { p: [sx * 0.15, 1.44, -0.1], s: [1.3, 0.8, 0.9], color: L });
    mb.add(sh.dark, limbGeo([sx * 0.2, 1.42, -0.1], [sx * 0.265, 1.03, -0.5], 0.052, 0.042, 6), { color: L });
    mb.add(sh.dark, new THREE.SphereGeometry(0.058, 7, 5), { p: [sx * 0.27, 1.02, -0.52], color: 0x15141a });
    mb.add(sh.dark, limbGeo([sx * 0.15, 1.07, 0.3], [sx * 0.27, 0.8, -0.06], 0.085, 0.066, 6), { color: L });
    mb.add(sh.dark, limbGeo([sx * 0.27, 0.8, -0.06], [sx * 0.275, 0.5, 0.18], 0.064, 0.05, 6), { color: L });
    mb.add(sh.dark, new THREE.BoxGeometry(0.095, 0.09, 0.26), { p: [sx * 0.275, 0.47, 0.1], r: [0.15, 0, 0], color: 0x121317 });
  }

  // ---------- 金属件 ----------
  for (const wz of [-0.8, 0.74]) {
    mb.add(sh.metal, rg.rim, { p: [0, 0.313, wz], r: [0, 0, Math.PI / 2] });
    mb.add(sh.metal, rg.hub, { p: [0, 0.313, wz], r: [0, 0, Math.PI / 2] });
  }
  for (const sx of [-0.125, 0.125]) {
    mb.add(sh.metal, limbGeo([sx, 0.99, -0.585], [sx, 0.33, -0.8], 0.034, 0.027, 6));
  }
  mb.add(sh.metal, new THREE.CylinderGeometry(0.017, 0.017, 0.62, 6), { p: [0, 1.02, -0.53], r: [0, 0, Math.PI / 2] });
  for (const sx of [-1, 1]) {
    mb.add(sh.metal, new THREE.BoxGeometry(0.14, 0.014, 0.02), { p: [sx * 0.225, 1.01, -0.6], r: [0, sx * 0.25, 0] });
    mb.add(sh.metal, new THREE.BoxGeometry(0.05, 0.075, 0.56), { p: [sx * 0.14, 0.4, 0.47], r: [-0.16, 0, 0] });
    mb.add(sh.metal, new THREE.CylinderGeometry(0.022, 0.022, 0.13, 6), { p: [sx * 0.27, 0.48, 0.16], r: [0, 0, Math.PI / 2] });
    mb.add(sh.metal, limbGeo([sx * 0.12, 0.42, 0.16], [sx * 0.2, 0.67, 0.84], 0.042, 0.056, 7));
  }
  // 镜面全盔面罩
  mb.add(sh.metal, new THREE.SphereGeometry(0.152, 10, 7), { p: [0, 1.598, -0.335], s: [1.14, 0.52, 0.95] });

  // ---------- 漆面件 ----------
  mb.add(paintMat, new THREE.SphereGeometry(0.27, 12, 9), { p: [0, 0.85, -0.5], s: [0.82, 0.6, 1.5] });
  mb.add(paintMat, new THREE.ConeGeometry(0.17, 0.5, 8), { p: [0, 0.86, -0.94], r: [-Math.PI / 2, 0, 0] });
  mb.add(paintMat, new THREE.SphereGeometry(0.16, 8, 6), { p: [0, 1.07, -0.74], s: [0.9, 0.72, 0.4], r: [-0.55, 0, 0] });
  mb.add(paintMat, new THREE.SphereGeometry(0.25, 12, 9), { p: [0, 0.95, 0.0], s: [0.78, 0.62, 1.05] });
  mb.add(paintMat, new THREE.ConeGeometry(0.16, 0.62, 6), { p: [0, 1.03, 0.62], r: [Math.PI / 2 - 0.25, 0, 0] });
  mb.add(paintMat, rg.torusFender, { p: [0, 0.313, -0.8], r: [0.55, Math.PI / 2, 0] });
  for (const sx of [-1, 1]) {
    mb.add(paintMat, new THREE.BoxGeometry(0.05, 0.34, 0.62), { p: [sx * 0.2, 0.72, -0.28], r: [0, 0, sx * 0.16] });
  }
  mb.add(paintMat, new THREE.SphereGeometry(0.14, 8, 6), { p: [0, 1.5, 0.16], s: [0.72, 0.7, 1.0] });
  mb.add(paintMat, new THREE.SphereGeometry(0.168, 12, 9), { p: [0, 1.6, -0.25], s: [1.0, 1.02, 1.14] });
  if (kind === 'enforcer') {
    // 悍匪：车头撞角
    mb.add(paintMat, new THREE.BoxGeometry(0.5, 0.07, 0.07), { p: [0, 0.92, -1.02] });
  }

  // ---------- 灯光（自发光顶点色） ----------
  mb.add(sh.lights, new THREE.BoxGeometry(0.2, 0.055, 0.05), { p: [0, 1.02, 0.88], color: 0xff2233 });
  mb.add(sh.lights, new THREE.BoxGeometry(0.11, 0.055, 0.04), { p: [0, 0.875, -1.06], color: 0xfff0c8 });
  mb.add(sh.lights, new THREE.BoxGeometry(0.18, 0.09, 0.02), { p: [0, 0.6, 0.99], r: [-0.25, 0, 0], color: 0xbdb6a6 });

  mb.build(body);

  // ---------- 持械攻击手臂（独立 Mesh，可动画 / 可镜像） ----------
  const armPivot = new THREE.Group();
  armPivot.position.set(0.2, 1.44, -0.06);
  armPivot.add(new THREE.Mesh(rg.arm, sh.arm));
  body.add(armPivot);

  let strobeRed: THREE.Mesh | undefined;
  let strobeBlue: THREE.Mesh | undefined;
  if (kind === 'cop') {
    strobeRed = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.1), new THREE.MeshBasicMaterial({ color: 0xff2233, toneMapped: false }));
    strobeRed.position.set(-0.17, 1.01, 0.9);
    strobeBlue = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.1), new THREE.MeshBasicMaterial({ color: 0x2b8cff, toneMapped: false }));
    strobeBlue.position.set(0.17, 1.01, 0.9);
    body.add(strobeRed, strobeBlue);
  }

  const maxHp = kind === 'enforcer' ? 2.5 : kind === 'cop' ? 3 : 1;
  return {
    id,
    kind,
    group,
    body,
    paintMat,
    armPivot,
    laneX,
    targetLaneX: laneX,
    dist,
    speed: kind === 'cop' ? 42 : kind === 'enforcer' ? 35 : 32 + (id % 5) * 2.2,
    // id 1..7：4 名在前方（KO 他们才能提升名次），3 名在身后/侧后纠缠
    preferGap: [1.8, -2.2, 4.2, -3.4, 1.2, 6.5, -1.6][id % 7],
    hp: maxHp,
    maxHp,
    alive: true,
    koTimer: 0,
    koVel: new THREE.Vector3(),
    koRot: new THREE.Vector3(),
    attackCooldown: 1.5 + Math.random() * 2,
    swingState: 0,
    swingT: 0,
    swingCooldown: 2.2 + Math.random() * 2.4,
    swingSide: 1,
    hitFlash: 0,
    stun: 0,
    strobeRed,
    strobeBlue,
  };
}

// ---------------------------------------------------------------------------
// 民用车辆（轮廓挤出 + 倒角 → 圆润车身；每辆 4 个 DrawCall：漆面/暗部/玻璃/灯光）
// ---------------------------------------------------------------------------

interface CarSpec {
  kind: TrafficCar['kind'];
  pts: Array<[number, number]>;
  depth: number;
  bevel: number;
  wheelR: number;
  wheelZ: [number, number];
  wheelInset: number;
  /** 侧窗：[前下z, 前上z, 后上z, 后下z] 与 [下沿y, 上沿y] */
  sideWin: { z: [number, number, number, number]; y: [number, number] };
  /** 前挡 / 后窗对应的轮廓边（底端 → 顶端，按顺时针绕轮廓） */
  frontEdge: [number, number];
  rearEdge: [number, number];
  glassHalfX: number;
  tail: { y: number; x: number; w: number; h: number };
  mirror: { y: number; z: number };
  plateY: number;
}

const CAR_SPECS: CarSpec[] = [
  {
    kind: 'sedan',
    pts: [
      [-2.15, 0.3], [-2.25, 0.56], [-2.1, 0.74], [-0.95, 0.86], [-0.42, 1.3], [0.66, 1.34],
      [1.38, 0.95], [2.1, 0.86], [2.22, 0.62], [2.18, 0.32], [1.9, 0.2], [-1.9, 0.2],
    ],
    depth: 1.68, bevel: 0.08, wheelR: 0.32, wheelZ: [-1.38, 1.38], wheelInset: 0.1,
    sideWin: { z: [-0.55, -0.44, 0.56, 1.18], y: [0.97, 1.245] },
    frontEdge: [3, 4], rearEdge: [5, 6], glassHalfX: 0.74,
    tail: { y: 0.76, x: 0.58, w: 0.46, h: 0.13 },
    mirror: { y: 0.98, z: -0.72 },
    plateY: 0.56,
  },
  {
    kind: 'suv',
    pts: [
      [-2.15, 0.34], [-2.24, 0.66], [-2.08, 0.9], [-1.42, 1.0], [-0.98, 1.58], [1.62, 1.62],
      [2.0, 1.3], [2.14, 0.72], [2.1, 0.36], [1.85, 0.24], [-1.85, 0.24],
    ],
    depth: 1.68, bevel: 0.09, wheelR: 0.36, wheelZ: [-1.36, 1.34], wheelInset: 0.11,
    sideWin: { z: [-1.12, -1.0, 0.98, 1.5], y: [1.09, 1.45] },
    frontEdge: [3, 4], rearEdge: [5, 6], glassHalfX: 0.72,
    tail: { y: 0.92, x: 0.66, w: 0.28, h: 0.34 },
    mirror: { y: 1.1, z: -1.12 },
    plateY: 0.66,
  },
  {
    kind: 'pickup',
    pts: [
      [-2.3, 0.38], [-2.38, 0.72], [-2.24, 0.98], [-1.0, 1.04], [-0.56, 1.54], [0.42, 1.56],
      [0.92, 1.06], [2.3, 1.02], [2.38, 0.74], [2.34, 0.38], [2.0, 0.28], [-2.0, 0.28],
    ],
    depth: 1.68, bevel: 0.1, wheelR: 0.38, wheelZ: [-1.48, 1.5], wheelInset: 0.1,
    sideWin: { z: [-0.78, -0.6, 0.36, 0.82], y: [1.1, 1.47] },
    frontEdge: [3, 4], rearEdge: [5, 6], glassHalfX: 0.68,
    tail: { y: 0.86, x: 0.72, w: 0.24, h: 0.3 },
    mirror: { y: 1.14, z: -0.82 },
    plateY: 0.64,
  },
  {
    kind: 'van',
    pts: [
      [-2.25, 0.34], [-2.32, 0.7], [-2.14, 0.98], [-1.62, 1.06], [-1.2, 1.78], [2.08, 1.82],
      [2.26, 1.4], [2.3, 0.72], [2.26, 0.34], [1.95, 0.24], [-1.95, 0.24],
    ],
    depth: 1.68, bevel: 0.09, wheelR: 0.34, wheelZ: [-1.42, 1.42], wheelInset: 0.11,
    sideWin: { z: [-1.36, -1.06, 0.84, 0.84], y: [1.12, 1.66] },
    frontEdge: [3, 4], rearEdge: [5, 6], glassHalfX: 0.72,
    tail: { y: 0.88, x: 0.72, w: 0.22, h: 0.4 },
    mirror: { y: 1.2, z: -1.36 },
    plateY: 0.62,
  },
];

const CAR_COLORS = [0x9aa0a8, 0x8f1d24, 0x27476e, 0xd9c9a8, 0x2f5d4a, 0xd07a2c, 0x3b4048, 0x6b4a7a];

/** 精致民用车辆：圆润挤出车身 + 深色车窗 + 轮胎轮毂 + 发光尾灯/车牌 */
export function createTrafficCar(idx: number, laneX: number, dist: number): TrafficCar {
  const sh = getShared();
  const spec = CAR_SPECS[idx % CAR_SPECS.length];
  const g = new THREE.Group();
  const paintMat = new THREE.MeshStandardMaterial({
    color: CAR_COLORS[idx % CAR_COLORS.length],
    metalness: 0.55,
    roughness: 0.28,
  });
  const mb = new MeshBuilder({ vertexColors: true });

  // ---- 车身：侧面轮廓挤出 + 倒角 ----
  const shape = new THREE.Shape();
  spec.pts.forEach(([x, y], i) => {
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();
  const bodyGeo = new THREE.ExtrudeGeometry(shape, {
    depth: spec.depth,
    bevelEnabled: true,
    bevelThickness: spec.bevel,
    bevelSize: spec.bevel,
    bevelSegments: 1,
    steps: 1,
    curveSegments: 1,
  });
  bodyGeo.rotateY(-Math.PI / 2);
  bodyGeo.computeBoundingBox();
  const bb = bodyGeo.boundingBox!;
  const cx = (bb.min.x + bb.max.x) / 2;
  bodyGeo.translate(-cx, 0, 0);
  const halfW = (bb.max.x - bb.min.x) / 2;
  mb.add(paintMat, bodyGeo);
  bodyGeo.dispose();

  for (const sx of [-1, 1]) {
    mb.add(paintMat, new THREE.BoxGeometry(0.16, 0.09, 0.1), { p: [sx * (halfW + 0.06), spec.mirror.y, spec.mirror.z] });
  }
  if (spec.kind === 'pickup') {
    mb.add(sh.dark, new THREE.BoxGeometry(1.56, 0.05, 1.3), { p: [0, 1.07, 1.62], color: 0x16171b });
  }

  // ---- 深色件：轮胎 / 轮毂 / 底盘 / 保险杠 ----
  const zMin = Math.min(...spec.pts.map((p) => p[0]));
  const zMax = Math.max(...spec.pts.map((p) => p[0]));
  const length = zMax - zMin;
  const zMid = (zMax + zMin) / 2;
  const wheelR = spec.wheelR;
  const tireTube = wheelR * 0.27;
  const ringR = Math.max(0.07, wheelR - tireTube);
  const tireGeo = new THREE.TorusGeometry(ringR, tireTube, 5, 10);
  const rimR = Math.max(0.08, ringR - tireTube * 0.9);
  const rimGeo = new THREE.CylinderGeometry(rimR, rimR, 0.14, 8);
  const wheelX = halfW - spec.wheelInset;
  for (const wz of spec.wheelZ) {
    for (const sx of [-1, 1]) {
      mb.add(sh.dark, tireGeo, { p: [sx * wheelX, wheelR, wz], r: [0, Math.PI / 2, 0], color: 0x0e0f12 });
      mb.add(sh.dark, rimGeo, { p: [sx * wheelX, wheelR, wz], r: [0, 0, Math.PI / 2], color: 0xa7aeb8 });
    }
  }
  tireGeo.dispose();
  rimGeo.dispose();
  mb.add(sh.dark, new THREE.BoxGeometry(halfW * 2 - 0.14, 0.16, length - 0.4), { p: [0, 0.3, zMid], color: 0x17181c });
  mb.add(sh.dark, new THREE.BoxGeometry(halfW * 2 - 0.06, 0.2, 0.2), { p: [0, 0.44, zMax + spec.bevel - 0.05], color: 0x222429 });
  mb.add(sh.dark, new THREE.BoxGeometry(halfW * 2 - 0.06, 0.2, 0.2), { p: [0, 0.44, zMin - spec.bevel + 0.05], color: 0x222429 });

  // ---- 玻璃：侧面梯形车窗 ----
  const gx = halfW + 0.008;
  const sw = spec.sideWin;
  const mkSide = (x: number, flip: boolean) => {
    const p0: [number, number, number] = [x, sw.y[0], sw.z[3]];
    const p1: [number, number, number] = [x, sw.y[0], sw.z[0]];
    const p2: [number, number, number] = [x, sw.y[1], sw.z[1]];
    const p3: [number, number, number] = [x, sw.y[1], sw.z[2]];
    return flip ? quadGeo(p0, p3, p2, p1) : quadGeo(p0, p1, p2, p3);
  };
  mb.addRaw(sh.glass, mkSide(gx, false));
  mb.addRaw(sh.glass, mkSide(-gx, true));
  // 前挡 / 后窗：沿轮廓边内缩并沿外法线抬出倒角厚度
  const addEdgeGlass = (edge: [number, number]) => {
    const a = spec.pts[edge[0]];
    const b = spec.pts[edge[1]];
    const dz = b[0] - a[0];
    const dy = b[1] - a[1];
    const nl = Math.hypot(dz, dy) || 1;
    const nz = -dy / nl;
    const ny = dz / nl;
    const dOut = spec.bevel + 0.016;
    const mk = (t: number): [number, number] => [a[0] + dz * t + nz * dOut, a[1] + dy * t + ny * dOut];
    const e0 = mk(0.14);
    const e1 = mk(0.9);
    const low = e0[1] < e1[1] ? e0 : e1;
    const high = e0[1] < e1[1] ? e1 : e0;
    const hx = spec.glassHalfX;
    mb.addRaw(
      sh.glass,
      quadGeo(
        [-hx, low[1], low[0]],
        [hx, low[1], low[0]],
        [hx, high[1], high[0]],
        [-hx, high[1], high[0]]
      )
    );
  };
  addEdgeGlass(spec.frontEdge);
  addEdgeGlass(spec.rearEdge);

  // ---- 灯光：尾灯 ×2 + 高位刹车灯 + 前大灯 + 牌照 ----
  const t = spec.tail;
  const zRear = zMax + spec.bevel;
  const zFront = zMin - spec.bevel;
  for (const sx of [-1, 1]) {
    mb.add(sh.lights, new THREE.BoxGeometry(t.w, t.h, 0.05), { p: [sx * t.x, t.y, zRear + 0.005], color: 0xff2233 });
    mb.add(sh.lights, new THREE.BoxGeometry(0.34, 0.1, 0.04), { p: [sx * 0.56, 0.64, zFront - 0.005], color: 0xfff0c8 });
  }
  const roofRear = spec.pts[spec.rearEdge[0]];
  mb.add(sh.lights, new THREE.BoxGeometry(0.4, 0.04, 0.05), {
    p: [0, Math.max(roofRear[1], spec.pts[spec.rearEdge[1]][1]) + spec.bevel + 0.01, (roofRear[0] + spec.pts[spec.rearEdge[1]][0]) * 0.5 - 0.12],
    color: 0xff3344,
  });
  mb.add(sh.lights, new THREE.BoxGeometry(0.42, 0.14, 0.035), { p: [0, spec.plateY, zRear + 0.016], color: 0xd8d0bc });

  mb.build(g);

  return {
    group: g,
    kind: spec.kind,
    laneX,
    dist,
    speed: 22 + (idx % 3) * 4.2,
    width: halfW * 2,
    length,
    nearMissed: false,
  };
}
