import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface PartOpts {
  p?: [number, number, number];
  r?: [number, number, number];
  s?: [number, number, number] | number;
  color?: THREE.ColorRepresentation;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

/** 把任意几何体标准化为 non-indexed，并附带变换 / 顶点色（position + normal + uv [+ color]），方便按材质合并 */
export function part(geo: THREE.BufferGeometry, o: PartOpts = {}): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  const pos = o.p ?? [0, 0, 0];
  const rot = o.r ?? [0, 0, 0];
  const sc = o.s ?? [1, 1, 1];
  _p.set(pos[0], pos[1], pos[2]);
  _e.set(rot[0], rot[1], rot[2]);
  _q.setFromEuler(_e);
  if (typeof sc === 'number') _s.set(sc, sc, sc);
  else _s.set(sc[0], sc[1], sc[2]);
  _m.compose(_p, _q, _s);
  g.applyMatrix4(_m);
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  if (!g.getAttribute('uv')) {
    const n = g.getAttribute('position').count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  }
  if (o.color !== undefined) {
    _c.set(o.color);
    const n = g.getAttribute('position').count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      arr[i * 3] = _c.r;
      arr[i * 3 + 1] = _c.g;
      arr[i * 3 + 2] = _c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  }
  return g;
}

/** 两点之间的圆柱（用于四肢 / 前叉 / 排气管） */
export function limbGeo(
  a: [number, number, number],
  b: [number, number, number],
  rA: number,
  rB: number,
  radial = 6
): THREE.BufferGeometry {
  const va = new THREE.Vector3(a[0], a[1], a[2]);
  const vb = new THREE.Vector3(b[0], b[1], b[2]);
  const dir = vb.clone().sub(va);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(rB, rA, len, radial, 1, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  g.applyQuaternion(q);
  g.translate((va.x + vb.x) / 2, (va.y + vb.y) / 2, (va.z + vb.z) / 2);
  return g;
}

/** 任意四点四边形（p0→p1→p2→p3 逆时针为正面），带法线与 UV */
export function quadGeo(
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number]
): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array([
    ...p0, ...p1, ...p2,
    ...p0, ...p2, ...p3,
  ]);
  const uv = new Float32Array([
    0, 0, 1, 0, 1, 1,
    0, 0, 1, 1, 0, 1,
  ]);
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/** 按材质聚合绘制：同类材质的所有零件最终合并成 1 个 Mesh（1 个 DrawCall） */
export class MeshBuilder {
  private lists = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private readonly vertexColors: boolean;

  constructor(opts: { vertexColors?: boolean } = {}) {
    this.vertexColors = Boolean(opts.vertexColors);
  }

  add(mat: THREE.Material, geo: THREE.BufferGeometry, o?: PartOpts): this {
    const g = part(geo, o);
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'color') g.deleteAttribute(k);
    }
    if (!this.vertexColors) {
      if (g.getAttribute('color')) g.deleteAttribute('color');
    } else if (!g.getAttribute('color')) {
      const n = g.getAttribute('position').count;
      const arr = new Float32Array(n * 3).fill(1);
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    }
    let l = this.lists.get(mat);
    if (!l) {
      l = [];
      this.lists.set(mat, l);
    }
    l.push(g);
    return this;
  }

  /** 添加一个已经做好变换 / 顶点色的几何体（不再额外变换） */
  addRaw(mat: THREE.Material, g: THREE.BufferGeometry): this {
    let l = this.lists.get(mat);
    if (!l) {
      l = [];
      this.lists.set(mat, l);
    }
    l.push(g);
    return this;
  }

  build(parent: THREE.Object3D): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    for (const [mat, geos] of this.lists) {
      if (!geos.length) continue;
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false)!;
      if (geos.length > 1) geos.forEach((g) => g.dispose());
      const mesh = new THREE.Mesh(merged, mat);
      mesh.frustumCulled = true;
      parent.add(mesh);
      out.push(mesh);
    }
    this.lists.clear();
    return out;
  }
}

/** 确定性伪随机（让场景每次生成一致） */
export function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function hash2(a: number, b: number): number {
  return hash(a * 12.9898 + b * 78.233 + 1.2345);
}

/** 在 CanvasTexture 上创建一个径向光晕贴图 */
export function makeGlowTexture(inner = 'rgba(255,244,214,1)', mid = 'rgba(255,160,70,0.5)', size = 64): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2 - 1);
  g.addColorStop(0, inner);
  g.addColorStop(0.32, mid);
  g.addColorStop(1, 'rgba(255,120,20,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
