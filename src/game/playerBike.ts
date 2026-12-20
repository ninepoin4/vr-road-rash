import * as THREE from 'three';
import type { WeaponKind } from './types';
import { limbGeo, MeshBuilder } from './geoUtils';

export interface BikeTextures {
  carbonAlbedo: THREE.Texture | null;
  carbonNormal: THREE.Texture | null;
}

export interface DashInfo {
  place: number;
  total: number;
  dist: number;
  kos: number;
  combo: number;
}

/**
 * 重型街车驾驶舱：Clearcoat 酒红金属漆 + 碳纤维护脊 + 金色倒置前叉/拉花 + 曲面风挡 + 镜面后视镜
 * + 实时 TFT 仪表（含排名/里程/KO/连击）+ 皮手套 + 3 种可切换武器 + 飞踹战靴。
 * 零件按材质合并，整套座舱约 12 个 DrawCall。
 */
export class PlayerBikeCockpit {
  public readonly root = new THREE.Group();
  public readonly steeringGroup = new THREE.Group();
  public readonly rightArmPivot = new THREE.Group();
  public readonly weaponBat = new THREE.Group();
  public readonly weaponChain = new THREE.Group();
  public readonly weaponFist = new THREE.Group();
  public readonly kickLeg = new THREE.Group();

  private dashCanvas: HTMLCanvasElement;
  private dashCtx: CanvasRenderingContext2D;
  private dashTex: THREE.CanvasTexture;
  private lastDashKey = '';
  private swingTimer = 0;
  private swingDir = 1;
  private kickTimer = 0;
  private currentWeapon: WeaponKind = 'bat';

  constructor(tex: BikeTextures) {
    // ---------------- 材质 ----------------
    const paintMat = new THREE.MeshPhysicalMaterial({
      color: 0xa0121f,
      metalness: 0.68,
      roughness: 0.2,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      reflectivity: 1.0,
      envMapIntensity: 1.25,
    });
    const carbonMat = new THREE.MeshStandardMaterial({
      color: tex.carbonAlbedo ? 0xffffff : 0x1f242c,
      map: tex.carbonAlbedo,
      normalMap: tex.carbonNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.42,
      metalness: 0.35,
    });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xe8eef6, metalness: 0.96, roughness: 0.1 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xdca43a, metalness: 0.92, roughness: 0.2, envMapIntensity: 1.15 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c2028, metalness: 0.62, roughness: 0.48 });
    const leatherMat = new THREE.MeshStandardMaterial({ color: 0x151317, roughness: 0.72, metalness: 0.06 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xffe2c2,
      transparent: true,
      opacity: 0.2,
      roughness: 0.04,
      metalness: 0.1,
      clearcoat: 1.0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // ---------------- 车身（不随车把转动） ----------------
    const ch = new MeshBuilder();
    // 低趴肌肉感油箱（上层酒红漆 + 下层哑黑护板）
    ch.add(paintMat, new THREE.SphereGeometry(0.24, 22, 14), { p: [0, 0.74, -0.52], s: [1.08, 0.64, 1.92] });
    ch.add(darkMat, new THREE.SphereGeometry(0.24, 16, 10), { p: [0, 0.665, -0.5], s: [1.0, 0.52, 1.7] });
    // 碳纤维护脊 + 金色双拉花 + CNC 油箱盖
    ch.add(carbonMat, new THREE.BoxGeometry(0.1, 0.035, 0.56), { p: [0, 0.892, -0.52], r: [0.06, 0, 0] });
    for (const sx of [-0.074, 0.074]) {
      ch.add(goldMat, new THREE.BoxGeometry(0.02, 0.014, 0.58), { p: [sx, 0.886, -0.52], r: [0.06, 0, 0] });
    }
    ch.add(chromeMat, new THREE.CylinderGeometry(0.048, 0.054, 0.02, 16), { p: [0, 0.9, -0.65], r: [0.06, 0, 0] });
    ch.add(darkMat, new THREE.CylinderGeometry(0.03, 0.03, 0.024, 10), { p: [0, 0.907, -0.652], r: [0.06, 0, 0] });
    // 前整流罩鼻锥 + 进气口 + 金色饰条 + 侧翼
    ch.add(paintMat, new THREE.SphereGeometry(0.24, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), {
      p: [0, 0.82, -1.16],
      s: [1.18, 0.58, 1.45],
      r: [1.56, 0, 0],
    });
    ch.add(darkMat, new THREE.BoxGeometry(0.22, 0.045, 0.14), { p: [0, 0.85, -1.3], r: [0.1, 0, 0] });
    ch.add(goldMat, new THREE.BoxGeometry(0.28, 0.012, 0.03), { p: [0, 0.868, -1.24], r: [0.1, 0, 0] });
    for (const sx of [-1, 1]) {
      ch.add(carbonMat, new THREE.BoxGeometry(0.05, 0.28, 0.62), { p: [sx * 0.27, 0.78, -0.96], r: [0, sx * 0.16, 0] });
      ch.add(goldMat, new THREE.BoxGeometry(0.02, 0.24, 0.035), { p: [sx * 0.3, 0.78, -0.68], r: [0, sx * 0.16, 0] });
    }
    // 发动机 / 车架暗部
    ch.add(darkMat, new THREE.BoxGeometry(0.32, 0.3, 0.72), { p: [0, 0.58, -0.42] });
    ch.build(this.root);
    // 透明高光曲面风挡
    const shield = new THREE.Mesh(
      new THREE.CylinderGeometry(0.26, 0.3, 0.28, 18, 1, true, -0.92, 1.84),
      glassMat
    );
    shield.rotation.x = -0.68;
    shield.position.set(0, 1.12, -1.14);
    shield.renderOrder = 2;
    this.root.add(shield);

    // ---------------- 转向组（前叉 / 车把 / 后视镜 / 仪表 / 左臂） ----------------
    this.steeringGroup.position.set(0, 1.0, -0.9);
    this.root.add(this.steeringGroup);
    const st = new MeshBuilder();
    st.add(darkMat, new THREE.BoxGeometry(0.44, 0.036, 0.11), { p: [0, 0.04, 0] });
    for (const s of [-1, 1]) {
      // 金色倒置前叉 + 顶盖
      st.add(goldMat, new THREE.CylinderGeometry(0.031, 0.026, 0.64, 10), { p: [s * 0.145, -0.26, -0.095], r: [0.32, 0, 0] });
      st.add(chromeMat, new THREE.CylinderGeometry(0.022, 0.022, 0.03, 8), { p: [s * 0.145, 0.048, 0.012], r: [0.32, 0, 0] });
      // 分离车把 + 握把 + 平衡端子 + 拉杆 + 油杯
      st.add(chromeMat, new THREE.CylinderGeometry(0.016, 0.016, 0.26, 8), { p: [s * 0.275, 0.05, 0.05], r: [0, s * 0.22, Math.PI / 2 - s * 0.14] });
      st.add(leatherMat, new THREE.CylinderGeometry(0.024, 0.024, 0.15, 10), { p: [s * 0.35, 0.04, 0.075], r: [0, s * 0.22, Math.PI / 2 - s * 0.14] });
      st.add(goldMat, new THREE.CylinderGeometry(0.029, 0.029, 0.022, 10), { p: [s * 0.432, 0.028, 0.088], r: [0, s * 0.22, Math.PI / 2 - s * 0.14] });
      st.add(chromeMat, new THREE.BoxGeometry(0.15, 0.012, 0.016), { p: [s * 0.315, 0.034, 0.008], r: [0, s * 0.18, 0] });
      st.add(darkMat, new THREE.BoxGeometry(0.046, 0.034, 0.05), { p: [s * 0.255, 0.078, 0.025] });
      st.add(chromeMat, new THREE.CylinderGeometry(0.018, 0.018, 0.012, 8), { p: [s * 0.255, 0.098, 0.025] });
      // 后视镜：支杆 + 镜壳 + 镜面 + 转向灯条
      st.add(darkMat, limbGeo([s * 0.3, 0.05, 0.0], [s * 0.432, 0.195, -0.07], 0.01, 0.009, 5));
      st.add(darkMat, new THREE.BoxGeometry(0.165, 0.09, 0.026), { p: [s * 0.447, 0.2, -0.078], r: [0, s * 0.2, 0] });
      st.add(chromeMat, new THREE.BoxGeometry(0.145, 0.072, 0.01), { p: [s * 0.448, 0.2, -0.063], r: [0, s * 0.2, 0] });
      st.add(goldMat, new THREE.BoxGeometry(0.026, 0.012, 0.012), { p: [s * 0.512, 0.167, -0.062], r: [0, s * 0.2, 0] });
    }
    st.add(chromeMat, new THREE.CylinderGeometry(0.026, 0.026, 0.03, 6), { p: [0, 0.068, 0] });
    // 仪表碳纤外壳
    st.add(carbonMat, new THREE.BoxGeometry(0.3, 0.16, 0.03), { p: [0, 0.16, -0.052], r: [-0.34, 0, 0] });
    st.add(darkMat, new THREE.BoxGeometry(0.284, 0.146, 0.012), { p: [0, 0.161, -0.04], r: [-0.34, 0, 0] });
    // 左臂 + 骑行手套（随车把转动）
    st.add(leatherMat, limbGeo([-0.36, 0.035, 0.66], [-0.345, 0.028, 0.11], 0.068, 0.054, 8));
    st.add(leatherMat, new THREE.BoxGeometry(0.092, 0.066, 0.115), { p: [-0.345, 0.045, 0.07], r: [0, 0.12, 0] });
    st.add(carbonMat, new THREE.BoxGeometry(0.084, 0.026, 0.05), { p: [-0.345, 0.079, 0.04], r: [0, 0.12, 0] });
    st.build(this.steeringGroup);

    // TFT 仪表屏幕
    this.dashCanvas = document.createElement('canvas');
    this.dashCanvas.width = 640;
    this.dashCanvas.height = 320;
    this.dashCtx = this.dashCanvas.getContext('2d')!;
    this.dashTex = new THREE.CanvasTexture(this.dashCanvas);
    this.dashTex.colorSpace = THREE.SRGBColorSpace;
    this.dashTex.anisotropy = 4;
    const dashScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.276, 0.138),
      new THREE.MeshBasicMaterial({ map: this.dashTex, toneMapped: false })
    );
    dashScreen.position.set(0, 0.165, -0.03);
    dashScreen.rotation.x = -0.34;
    this.steeringGroup.add(dashScreen);

    // ---------------- 右臂挥舞枢纽 + 3 种武器 ----------------
    this.rightArmPivot.position.set(0.49, 1.02, -0.58);
    this.root.add(this.rightArmPivot);
    const ra = new MeshBuilder();
    ra.add(leatherMat, limbGeo([0, 0.0, 0.2], [0, -0.005, -0.24], 0.068, 0.054, 8));
    ra.add(carbonMat, new THREE.BoxGeometry(0.104, 0.086, 0.05), { p: [0, -0.003, -0.262] });
    ra.add(leatherMat, new THREE.BoxGeometry(0.096, 0.068, 0.115), { p: [0, 0.005, -0.33] });
    ra.add(carbonMat, new THREE.BoxGeometry(0.088, 0.022, 0.06), { p: [0, 0.045, -0.345] });
    ra.build(this.rightArmPivot);

    // 1) 合金球棒：拉丝铝棒身 + 防滑握把 + 配重球头 + 红色条带 + 金色束环
    const wb = new MeshBuilder();
    wb.add(chromeMat, new THREE.CylinderGeometry(0.041, 0.018, 0.7, 12), { p: [0.05, 0.3, -0.36] });
    wb.add(chromeMat, new THREE.SphereGeometry(0.041, 10, 6), { p: [0.05, 0.65, -0.36] });
    wb.add(goldMat, new THREE.CylinderGeometry(0.031, 0.031, 0.026, 10), { p: [0.05, -0.06, -0.36] });
    wb.add(goldMat, new THREE.CylinderGeometry(0.034, 0.033, 0.022, 12), { p: [0.05, 0.14, -0.36] });
    wb.add(leatherMat, new THREE.CylinderGeometry(0.0235, 0.0235, 0.2, 10), { p: [0.05, 0.04, -0.36] });
    wb.add(paintMat, new THREE.CylinderGeometry(0.0418, 0.0404, 0.075, 12), { p: [0.05, 0.505, -0.36] });
    wb.build(this.weaponBat);
    this.rightArmPivot.add(this.weaponBat);

    // 2) 狂暴铁链：14 节交错咬合链环 + 尖刺菱形锤头 + 握柄
    const wc = new MeshBuilder();
    const linkGeo = new THREE.TorusGeometry(0.03, 0.0085, 5, 9);
    for (let i = 0; i < 14; i++) {
      const px = 0.05 + Math.sin(i * 0.42) * 0.02;
      const py = -0.03 + i * 0.046;
      const pz = -0.36 + Math.cos(i * 0.4) * 0.014;
      wc.add(i % 2 === 0 ? chromeMat : goldMat, linkGeo, { p: [px, py, pz], r: [0.2, (i % 2) * (Math.PI / 2), 0] });
    }
    linkGeo.dispose();
    const hookX = 0.05 + Math.sin(14 * 0.42) * 0.02;
    wc.add(goldMat, new THREE.OctahedronGeometry(0.055, 0), { p: [hookX, 0.66, -0.37], s: [0.85, 1.35, 0.85] });
    wc.add(goldMat, new THREE.ConeGeometry(0.036, 0.12, 6), { p: [hookX, 0.75, -0.375], r: [0.15, 0, 0] });
    wc.add(leatherMat, new THREE.CylinderGeometry(0.024, 0.024, 0.16, 10), { p: [0.05, 0.0, -0.36] });
    wc.build(this.weaponChain);
    this.rightArmPivot.add(this.weaponChain);

    // 3) 铆钉重拳：金色指虎护板 + 四颗铆钉
    const wf = new MeshBuilder();
    wf.add(leatherMat, new THREE.BoxGeometry(0.112, 0.074, 0.085), { p: [0, 0.02, -0.39] });
    wf.add(goldMat, new THREE.BoxGeometry(0.116, 0.026, 0.04), { p: [0, 0.058, -0.41] });
    for (let i = 0; i < 4; i++) {
      wf.add(goldMat, new THREE.SphereGeometry(0.017, 6, 4), { p: [-0.042 + i * 0.028, 0.074, -0.42] });
    }
    wf.build(this.weaponFist);
    this.rightArmPivot.add(this.weaponFist);

    // ---------------- 飞踹战靴 ----------------
    this.kickLeg.position.set(0.28, 0.65, -0.42);
    const kl = new MeshBuilder();
    kl.add(leatherMat, new THREE.BoxGeometry(0.13, 0.15, 0.42), { p: [0.12, 0, -0.18] });
    kl.add(carbonMat, new THREE.SphereGeometry(0.09, 8, 6), { p: [0.12, 0.025, 0.02], s: [1.0, 1.1, 0.8] });
    kl.add(darkMat, new THREE.SphereGeometry(0.085, 8, 6), { p: [0.12, -0.02, -0.43], s: [0.95, 0.78, 1.25] });
    kl.add(goldMat, new THREE.BoxGeometry(0.16, 0.03, 0.1), { p: [0.12, -0.055, -0.5] });
    kl.add(darkMat, new THREE.BoxGeometry(0.15, 0.03, 0.26), { p: [0.12, -0.078, -0.38] });
    kl.build(this.kickLeg);
    this.kickLeg.visible = false;
    this.root.add(this.kickLeg);

    this.setWeapon('bat');
    this.updateDash(120, 1.0, 1.0);
  }

  setWeapon(w: WeaponKind): void {
    this.currentWeapon = w;
    this.weaponBat.visible = w === 'bat';
    this.weaponChain.visible = w === 'chain';
    this.weaponFist.visible = w === 'fist';
  }

  triggerSwing(dir: 1 | -1): void {
    this.swingDir = dir;
    this.swingTimer = 0.28;
  }

  triggerKick(): void {
    this.kickTimer = 0.34;
    this.kickLeg.visible = true;
  }

  updateDash(speedKmh: number, nitro: number, hp: number, info?: DashInfo): void {
    const place = info?.place ?? 0;
    const total = info?.total ?? 8;
    const dist = info?.dist ?? 0;
    const kos = info?.kos ?? 0;
    const combo = info?.combo ?? 0;
    const key = `${Math.round(speedKmh)}|${Math.round(nitro * 20)}|${Math.round(hp * 20)}|${place}|${total}|${Math.round(dist / 10)}|${kos}|${combo}`;
    if (key === this.lastDashKey) return;
    this.lastDashKey = key;

    const ctx = this.dashCtx;
    const W = 640;
    const H = 320;
    ctx.fillStyle = '#070a10';
    ctx.fillRect(0, 0, W, H);
    // 外框
    ctx.strokeStyle = '#ff9a2e';
    ctx.lineWidth = 5;
    ctx.strokeRect(5, 5, W - 10, H - 10);

    // ---- 顶部信息条 ----
    ctx.fillStyle = '#101826';
    ctx.fillRect(8, 8, W - 16, 46);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffd166';
    ctx.font = '900 30px monospace';
    ctx.fillText(place > 0 ? `P${place}/${total}` : 'CRUISE', 18, 32);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff1d6';
    ctx.font = '800 26px monospace';
    const kmTxt = `${Math.round(dist)} m / 3000`;
    ctx.fillText(kmTxt, 300, 31);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ff9a2e';
    ctx.fillText(`KO ${kos}`, 500, 31);
    ctx.fillStyle = combo >= 2 ? '#ff4d6d' : '#5d6b80';
    ctx.fillText(combo >= 2 ? `x${combo}` : 'x0', 622, 31);
    // 里程进度条
    ctx.fillStyle = '#22324a';
    ctx.fillRect(150, 47, 300, 4);
    ctx.fillStyle = '#ffb23e';
    ctx.fillRect(150, 47, 300 * Math.max(0, Math.min(1, dist / 3000)), 4);

    // ---- 转速弧形 + 指针 ----
    const gear = Math.min(6, Math.max(1, Math.floor(speedKmh / 42) + 1));
    const rpmFrac = Math.max(0.08, Math.min(1, (((speedKmh - (gear - 1) * 40) % 60) + 60) % 60 / 55 * 0.8 + 0.14));
    const cx = 150;
    const cy = 208;
    const R = 104;
    const a0 = Math.PI * 0.82;
    const a1 = Math.PI * 2.18;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.arc(cx, cy, R, a0, a1);
    ctx.strokeStyle = '#1e2a3d';
    ctx.lineWidth = 18;
    ctx.stroke();
    // 红区
    ctx.beginPath();
    ctx.arc(cx, cy, R, a0 + (a1 - a0) * 0.82, a1);
    ctx.strokeStyle = 'rgba(255,51,85,0.35)';
    ctx.lineWidth = 18;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, R, a0, a0 + (a1 - a0) * rpmFrac);
    ctx.strokeStyle = rpmFrac > 0.82 ? '#ff3355' : '#ff9a2e';
    ctx.lineWidth = 18;
    ctx.stroke();
    const ang = a0 + (a1 - a0) * rpmFrac;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * 22, cy + Math.sin(ang) * 22);
    ctx.lineTo(cx + Math.cos(ang) * (R - 16), cy + Math.sin(ang) * (R - 16));
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#ff9a2e';
    ctx.fill();
    // 档位
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd166';
    ctx.font = '900 46px monospace';
    ctx.fillText(`G${gear}`, cx, cy + 58);

    // ---- 时速 ----
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fff6e5';
    ctx.font = '900 104px monospace';
    ctx.fillText(`${Math.round(speedKmh)}`, 556, 150);
    ctx.fillStyle = '#ff9a2e';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('KM/H', 622, 198);

    // ---- 氮气 / 耐久 ----
    ctx.fillStyle = '#1b2638';
    ctx.fillRect(372, 228, 246, 18);
    ctx.fillStyle = '#32e5ff';
    ctx.fillRect(372, 228, 246 * Math.max(0, Math.min(1, nitro)), 18);
    ctx.fillStyle = '#0a1620';
    ctx.font = 'bold 15px monospace';
    ctx.textAlign = 'left';
    ctx.fillText('N2O', 380, 238);

    ctx.fillStyle = '#1b2638';
    ctx.fillRect(372, 262, 246, 16);
    ctx.fillStyle = hp > 0.35 ? '#38d9a9' : '#ff3355';
    ctx.fillRect(372, 262, 246 * Math.max(0, Math.min(1, hp)), 16);
    ctx.fillStyle = '#04140f';
    ctx.fillText('HP', 380, 271);

    // 低血量警告闪烁边
    if (hp <= 0.35) {
      ctx.strokeStyle = `rgba(255,51,85,${0.35 + 0.35 * Math.sin(performance.now() * 0.012)})`;
      ctx.lineWidth = 5;
      ctx.strokeRect(5, 5, W - 10, H - 10);
    }

    this.dashTex.needsUpdate = true;
  }

  update(dt: number, steer: number, elapsed: number, speedKmh: number): void {
    this.steeringGroup.rotation.y = -steer * 0.22;
    this.root.position.y = Math.sin(elapsed * 24) * 0.004 * (speedKmh / 200);

    if (this.swingTimer > 0) {
      this.swingTimer = Math.max(0, this.swingTimer - dt);
      const p = 1 - this.swingTimer / 0.28;
      const sweep = Math.sin(p * Math.PI);
      if (this.currentWeapon === 'fist') {
        this.rightArmPivot.position.set(0.49 + this.swingDir * sweep * 0.38, 1.06, -0.58 - sweep * 0.42);
        this.rightArmPivot.rotation.set(0, -this.swingDir * sweep * 0.45, 0);
      } else {
        this.rightArmPivot.position.set(0.49 + (this.swingDir > 0 ? 0.14 : -0.45) * sweep, 1.05, -0.58);
        this.rightArmPivot.rotation.set(0.25 * sweep, -this.swingDir * (0.2 + sweep * 1.15), -this.swingDir * sweep * 1.1);
      }
    } else {
      this.rightArmPivot.position.set(0.49, 1.02, -0.58);
      this.rightArmPivot.rotation.set(0, 0, Math.sin(elapsed * 2.5) * 0.03);
    }

    if (this.kickTimer > 0) {
      this.kickTimer = Math.max(0, this.kickTimer - dt);
      const p = 1 - this.kickTimer / 0.34;
      const ext = Math.sin(p * Math.PI);
      this.kickLeg.rotation.y = -0.4 - ext * 1.05;
      this.kickLeg.position.x = 0.28 + ext * 0.52;
      if (this.kickTimer <= 0) this.kickLeg.visible = false;
    }
  }
}
