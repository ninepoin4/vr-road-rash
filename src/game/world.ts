import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash, hash2, makeGlowTexture, MeshBuilder, part } from './geoUtils';

export interface WorldTextures {
  asphaltAlbedo: THREE.Texture | null;
  asphaltNormal: THREE.Texture | null;
  cliffAlbedo: THREE.Texture | null;
  cliffNormal: THREE.Texture | null;
}

export const ROAD_WIDTH = 13.6; // 双向四车道行车道宽度
export const ROAD_HALF = 8.4; // 含硬路肩的半宽
export const RACE_DISTANCE = 3000;
export const ROAD_TILE = 18; // 每 18m 重复一次路面贴图

export const FOG_COLOR = 0xe0996a;
export const FOG_DENSITY = 0.0027;

/** 太阳在世界空间的方向（右侧太平洋海面上空的落日） */
export const SUN_DIR = new THREE.Vector3(1.0, 0.085, 0.14).normalize();
/** 让全景天空贴图的地平线/落日与三维地平线、太阳方向对齐 */
export const SKY_ROTATION = new THREE.Euler(0.69, 0, 0);

/** 海岸高速的平滑 S 弯道中心线偏移 */
export function getRoadCenterX(worldDist: number): number {
  return Math.sin(worldDist * 0.0085) * 9.5 + Math.sin(worldDist * 0.0033 + 1.1) * 6.0;
}

const Y_BASE = 3.4 * Math.sin(0.45) + 1.2 * Math.sin(2.1);
/** 沿路缓坡起伏（米） */
export function getRoadY(worldDist: number): number {
  return 3.4 * Math.sin(worldDist * 0.005 + 0.45) + 1.2 * Math.sin(worldDist * 0.0019 + 2.1) - Y_BASE;
}

function getRoadCenterSlope(worldDist: number): number {
  return (getRoadCenterX(worldDist + 0.5) - getRoadCenterX(worldDist - 0.5));
}

/** 道路前进方向的偏航角（rig.rotation.y） */
export function getRoadYaw(worldDist: number): number {
  return -Math.atan(getRoadCenterSlope(worldDist));
}

/** 道路纵向坡度（rig.rotation.x） */
export function getRoadPitch(worldDist: number): number {
  return Math.atan((getRoadY(worldDist + 0.5) - getRoadY(worldDist - 0.5)) * 0.5);
}

function crownH(xLocal: number): number {
  const ax = Math.abs(xLocal);
  if (ax <= 6.8) return 0.03 * (1 - (ax / 6.8) * (ax / 6.8));
  const t = Math.min(1, (ax - 6.8) / (ROAD_HALF - 6.8));
  return -0.02 * t;
}

/** 给定沿路距离 d 与横向车道偏移 laneX，返回路面上一点的坐标（写入 out） */
export function placeOnRoad(d: number, laneX: number, out: THREE.Vector3, lift = 0): THREE.Vector3 {
  const cx = getRoadCenterX(d);
  const yaw = getRoadYaw(d);
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  out.set(cx + laneX * cos, getRoadY(d) + crownH(Math.abs(laneX) < 8.4 ? laneX : 0) + lift, -d - laneX * sin);
  return out;
}

// ---------------------------------------------------------------------------
// 程序化贴图
// ---------------------------------------------------------------------------

function makeRoadAlbedoTexture(img: HTMLImageElement | null, maxAniso: number): THREE.CanvasTexture {
  const S = 1024;
  const PPM = S / (ROAD_HALF * 2); // ≈ 60.95 px/m
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  if (img) {
    // 2×2 平铺柏油原图
    for (let iy = 0; iy < 2; iy++) {
      for (let ix = 0; ix < 2; ix++) {
        ctx.drawImage(img, ix * (S / 2), iy * (S / 2), S / 2, S / 2);
      }
    }
  } else {
    ctx.fillStyle = '#33363c';
    ctx.fillRect(0, 0, S, S);
  }
  const xPx = (m: number) => (m + ROAD_HALF) * PPM;
  const yPxPerM = S / ROAD_TILE;

  // 车道中心轮胎磨痕（略微压暗，配合粗糙度贴图形成反光湿痕）
  for (const lane of [-5.1, -1.7, 1.7, 5.1]) {
    for (const off of [-0.42, 0.42]) {
      const gx = xPx(lane + off);
      const g = ctx.createLinearGradient(gx - 22, 0, gx + 22, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.5, 'rgba(8,8,12,0.20)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(gx - 22, 0, 44, S);
    }
  }

  const drawSolid = (m: number, wM: number, style: string) => {
    const w = wM * PPM;
    ctx.fillStyle = style;
    ctx.fillRect(xPx(m) - w / 2, 0, w, S);
  };
  // 两侧白色边缘实线
  drawSolid(-6.72, 0.15, 'rgba(244,240,228,0.92)');
  drawSolid(6.72, 0.15, 'rgba(244,240,228,0.92)');
  // 中央双黄实线
  drawSolid(-0.13, 0.13, 'rgba(250,196,58,0.96)');
  drawSolid(0.13, 0.13, 'rgba(250,196,58,0.96)');
  // 白色虚线分道线：3m 线 + 6m 空，18m 内两段循环
  const dashLen = 3 * yPxPerM;
  const period = S / 2;
  for (const lane of [-3.4, 3.4]) {
    const x = xPx(lane) - (0.13 * PPM) / 2;
    for (let k = 0; k < 2; k++) {
      const y = k * period;
      ctx.fillStyle = 'rgba(246,242,232,0.9)';
      ctx.fillRect(x, y, 0.13 * PPM, dashLen);
      ctx.fillRect(x, y + S, 0.13 * PPM, dashLen); // 负方向环绕保护（部分纹理器）
    }
  }
  // 油漆磨损斑点
  for (let i = 0; i < 420; i++) {
    const x = hash(i * 1.7) * S;
    const y = hash(i * 2.3 + 5) * S;
    const w = 1 + hash(i * 3.1) * 3;
    const h = 2 + hash(i * 4.7) * 9;
    ctx.fillStyle = `rgba(40,40,44,${0.18 + hash(i * 5.9) * 0.3})`;
    ctx.fillRect(x, y, w, h);
  }
  // 少量细裂纹
  ctx.strokeStyle = 'rgba(14,14,16,0.42)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 9; i++) {
    let x = hash(i * 7.1 + 2) * S;
    let y = hash(i * 8.3 + 4) * S;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 7; k++) {
      x += (hash2(i, k) - 0.5) * 46;
      y += 18 + hash2(i + 9, k) * 30;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAniso);
  return tex;
}

function makeRoadRoughTexture(maxAniso: number): THREE.CanvasTexture {
  const S = 512;
  const PPM = S / (ROAD_HALF * 2);
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  // 基础偏干燥柏油 roughness ≈ 0.8
  ctx.fillStyle = 'rgb(204,204,204)';
  ctx.fillRect(0, 0, S, S);
  // 每条车道两条轮胎磨亮带（更光滑 → 反射晚霞）
  for (const lane of [-5.1, -1.7, 1.7, 5.1]) {
    for (const off of [-0.42, 0.42]) {
      const gx = (lane + off + ROAD_HALF) * PPM;
      const g = ctx.createLinearGradient(gx - 20, 0, gx + 20, 0);
      g.addColorStop(0, 'rgba(70,70,70,0)');
      g.addColorStop(0.5, 'rgba(66,66,66,0.9)');
      g.addColorStop(1, 'rgba(70,70,70,0)');
      ctx.fillStyle = g;
      ctx.fillRect(gx - 20, 0, 40, S);
    }
  }
  // 大块湿度不均斑驳
  for (let i = 0; i < 70; i++) {
    const x = hash(i * 2.1) * S;
    const w = 14 + hash(i * 3.3) * 46;
    ctx.fillStyle = `rgba(60,60,60,${0.05 + hash(i * 4.4) * 0.12})`;
    ctx.fillRect(x, 0, w, S);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = Math.min(4, maxAniso);
  return tex;
}

function makeSandTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#d8b388';
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 2600; i++) {
    const x = hash(i * 1.3) * S;
    const y = hash(i * 2.7) * S;
    const shade = hash(i * 3.9);
    ctx.fillStyle = shade > 0.5 ? `rgba(255,236,205,${0.08 + shade * 0.16})` : `rgba(96,70,44,${0.06 + shade * 0.16})`;
    ctx.fillRect(x, y, 1 + hash(i * 5.1) * 2, 1 + hash(i * 6.3) * 2);
  }
  // 风纹
  ctx.strokeStyle = 'rgba(120,90,60,0.12)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 16; i++) {
    ctx.beginPath();
    const y0 = (i / 16) * S;
    ctx.moveTo(0, y0);
    for (let x = 0; x <= S; x += 16) ctx.lineTo(x, y0 + Math.sin(x * 0.05 + i) * 5);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 招牌 / 广告牌 / 里程碑共用图集（2048×1024） */
function makeSignAtlasTexture(maxAniso: number): THREE.CanvasTexture {
  const W = 2048;
  const H = 1024;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const F = (weight: number, size: number, fam = "'Arial Black', 'Impact', 'Microsoft YaHei', sans-serif") => `${weight} ${size}px ${fam}`;

  // ---------- 广告牌 A：SUNSET RASH 3000 ----------
  {
    const x = 0, y = 0, w = 1024, h = 344;
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, '#1a0b36');
    g.addColorStop(0.5, '#6d1b5a');
    g.addColorStop(0.86, '#ff6a2a');
    g.addColorStop(1, '#ffc04a');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
    // 复古条纹落日
    ctx.save();
    ctx.beginPath();
    ctx.arc(x + w * 0.5, y + h * 0.96, 150, 0, Math.PI * 2);
    ctx.clip();
    const sg = ctx.createLinearGradient(0, y + h * 0.96 - 150, 0, y + h);
    sg.addColorStop(0, '#fff3a8');
    sg.addColorStop(0.55, '#ff9a3a');
    sg.addColorStop(1, '#ff4d7a');
    ctx.fillStyle = sg;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#4a1655';
    for (let i = 0; i < 5; i++) ctx.fillRect(x, y + h - 20 - i * 24, w, 5 + i * 1.6);
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = F(900, 96, "'Arial Black', Impact, sans-serif");
    ctx.lineWidth = 12;
    ctx.strokeStyle = '#1b0a2e';
    ctx.strokeText('SUNSET RASH', x + w / 2, y + 98);
    const tg = ctx.createLinearGradient(0, y + 46, 0, y + 150);
    tg.addColorStop(0, '#fff7d0');
    tg.addColorStop(1, '#ffb02e');
    ctx.fillStyle = tg;
    ctx.fillText('SUNSET RASH', x + w / 2, y + 98);
    ctx.font = F(900, 62, "'Microsoft YaHei', 'Arial Black', sans-serif");
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#1b0a2e';
    ctx.strokeText('落日暴走 · 3000', x + w / 2, y + 192);
    ctx.fillStyle = '#ffffff';
    ctx.fillText('落日暴走 · 3000', x + w / 2, y + 192);
    ctx.font = F(700, 26, "'Segoe UI', 'Microsoft YaHei', sans-serif");
    ctx.fillStyle = '#ffe6a8';
    ctx.fillText('GOLDEN COAST HIGHWAY  ·  黄金海岸公路', x + w / 2, y + 268);
  }

  // ---------- 广告牌 B：NITRO COLA ----------
  {
    const x = 1024, y = 0, w = 1024, h = 344;
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, '#04202f');
    g.addColorStop(1, '#0b5570');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(80,230,255,0.16)';
    ctx.lineWidth = 26;
    for (let i = -2; i < 9; i++) {
      ctx.beginPath();
      ctx.moveTo(x + i * 150, y + h);
      ctx.lineTo(x + i * 150 + 180, y);
      ctx.stroke();
    }
    // 闪电
    ctx.fillStyle = '#ffe14d';
    ctx.beginPath();
    ctx.moveTo(x + 120, y + 40);
    ctx.lineTo(x + 190, y + 40);
    ctx.lineTo(x + 150, y + 150);
    ctx.lineTo(x + 200, y + 150);
    ctx.lineTo(x + 112, y + 300);
    ctx.lineTo(x + 140, y + 190);
    ctx.lineTo(x + 92, y + 190);
    ctx.closePath();
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = F(900, 150, "'Arial Black', Impact, sans-serif");
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#052a3a';
    ctx.strokeText('NITRO', x + 240, y + 118);
    const tg = ctx.createLinearGradient(0, y + 40, 0, y + 180);
    tg.addColorStop(0, '#ffffff');
    tg.addColorStop(1, '#3fe3ff');
    ctx.fillStyle = tg;
    ctx.fillText('NITRO', x + 240, y + 118);
    ctx.fillStyle = '#ffe14d';
    ctx.font = F(900, 58, "'Arial Black', Impact, sans-serif");
    ctx.fillText('COLA', x + 700, y + 148);
    ctx.fillStyle = '#d6f7ff';
    ctx.font = F(700, 42, "'Microsoft YaHei', sans-serif");
    ctx.fillText('冰镇氮气 · 极速 +42%', x + 244, y + 236);
    ctx.fillStyle = '#7fe9ff';
    ctx.font = F(700, 28, "'Segoe UI', 'Microsoft YaHei', sans-serif");
    ctx.fillText('CHECKPOINT  ·  KO  ·  连击 全都有奖', x + 244, y + 296);
  }

  // ---------- 广告牌 C：PICO 4 SPEEDWAY ----------
  {
    const x = 0, y = 352, w = 1024, h = 344;
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, '#130a2e');
    g.addColorStop(1, '#43127a');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
    // 棋盘格底边
    const cs = 24;
    for (let ix = 0; ix < w / cs; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        ctx.fillStyle = (ix + iy) % 2 === 0 ? '#f5f5f5' : '#141018';
        ctx.fillRect(x + ix * cs, y + h - cs * 2 + iy * cs, cs, cs);
      }
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = F(900, 150, "'Arial Black', Impact, sans-serif");
    ctx.fillStyle = '#3fd8ff';
    ctx.fillText('PICO 4', x + w * 0.32, y + 126);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.strokeText('PICO 4', x + w * 0.32, y + 126);
    ctx.fillStyle = '#ff9a2e';
    ctx.font = F(900, 70, "'Arial Black', Impact, sans-serif");
    ctx.fillText('SPEEDWAY', x + w * 0.73, y + 106);
    ctx.fillStyle = '#ffe6b8';
    ctx.font = F(700, 44, "'Microsoft YaHei', sans-serif");
    ctx.fillText('落日海岸 · 极速挑战', x + w * 0.5, y + 232);
  }

  // ---------- 广告牌 D：WANTED 暴走骑手 ----------
  {
    const x = 1024, y = 352, w = 1024, h = 344;
    ctx.fillStyle = '#e6d2a4';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#6b1d16';
    ctx.lineWidth = 16;
    ctx.strokeRect(x + 14, y + 14, w - 28, h - 28);
    ctx.strokeStyle = '#3b1610';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 32, y + 32, w - 64, h - 64);
    // 做旧污渍
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = `rgba(90,60,30,${0.04 + hash(i * 3.7) * 0.06})`;
      ctx.beginPath();
      ctx.arc(x + hash(i * 1.3) * w, y + hash(i * 2.9) * h, 16 + hash(i * 5.3) * 46, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = F(900, 118, "Impact, 'Arial Black', sans-serif");
    ctx.fillStyle = '#5a1710';
    ctx.fillText('WANTED', x + w / 2, y + 102);
    ctx.font = F(900, 54, "'Microsoft YaHei', sans-serif");
    ctx.fillStyle = '#2c1410';
    ctx.fillText('暴走骑手出没', x + w / 2, y + 196);
    ctx.font = F(700, 36, "'Microsoft YaHei', sans-serif");
    ctx.fillStyle = '#6b1d16';
    ctx.fillText('击飞一人 +800 分 · 连击翻倍', x + w / 2, y + 254);
    ctx.font = F(700, 24, "'Segoe UI', 'Microsoft YaHei', sans-serif");
    ctx.fillStyle = '#4a2a1c';
    ctx.fillText('REWARD:  NITRO  ·  GLORY  ·  CHECKPOINT', x + w / 2, y + 300);
  }

  // ---------- 第 3 行：里程碑 8 格（每格 256×320） ----------
  const cell = (idx: number, fn: (x: number, y: number, w: number, h: number) => void) => {
    fn(idx * 256, 704, 256, 320);
  };
  const miles = ['500m', '1000m', '1500m', '2000m', '2500m'];
  miles.forEach((label, i) => {
    cell(i, (x, y, w, h) => {
      ctx.fillStyle = '#0f1116';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#ff9a2e';
      ctx.lineWidth = 12;
      ctx.strokeRect(x + 10, y + 10, w - 20, h - 20);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffb23e';
      ctx.font = F(900, label.length > 4 ? 74 : 88, "Impact, 'Arial Black', sans-serif");
      ctx.fillText(label, x + w / 2, y + 128);
      ctx.fillStyle = '#fff1d6';
      ctx.font = F(700, 30, "'Microsoft YaHei', sans-serif");
      ctx.fillText('检查点', x + w / 2, y + 222);
      ctx.fillStyle = '#7a8aa0';
      ctx.font = F(700, 20, "'Segoe UI', sans-serif");
      ctx.fillText('SUNSET RASH 3000', x + w / 2, y + 272);
    });
  });
  // 5: SLOW 急弯
  cell(5, (x, y, w, h) => {
    ctx.fillStyle = '#f2b21c';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#15130f';
    ctx.fillRect(x, y, w, 22);
    ctx.fillRect(x, y + h - 22, w, 22);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = F(900, 86, "Impact, 'Arial Black', sans-serif");
    ctx.fillText('SLOW', x + w / 2, y + 112);
    ctx.font = F(900, 62, "'Microsoft YaHei', sans-serif");
    ctx.fillText('急弯', x + w / 2, y + 204);
    ctx.font = F(700, 22, "'Segoe UI', sans-serif");
    ctx.fillText('SHARP CURVE', x + w / 2, y + 272);
  });
  // 6: 弯道箭头
  cell(6, (x, y, w, h) => {
    ctx.fillStyle = '#14161c';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#ffd23e';
    ctx.lineWidth = 22;
    ctx.lineJoin = 'miter';
    for (let k = 0; k < 2; k++) {
      const ox = x + 36 + k * 82;
      ctx.beginPath();
      ctx.moveTo(ox, y + 70);
      ctx.lineTo(ox + 78, y + 160);
      ctx.lineTo(ox, y + 250);
      ctx.stroke();
    }
    ctx.fillStyle = '#ffd23e';
    ctx.font = F(900, 30, "'Microsoft YaHei', sans-serif");
    ctx.textAlign = 'center';
    ctx.fillText('弯道', x + w * 0.52, y + 292);
  });
  // 7: 终点
  cell(7, (x, y, w, h) => {
    ctx.fillStyle = '#101216';
    ctx.fillRect(x, y, w, h);
    const cs = 32;
    for (let ix = 0; ix < 8; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        ctx.fillStyle = (ix + iy) % 2 === 0 ? '#f4f4f4' : '#101216';
        ctx.fillRect(x + ix * cs, y + iy * cs, cs, cs);
        ctx.fillStyle = (ix + iy) % 2 === 0 ? '#f4f4f4' : '#101216';
        ctx.fillRect(x + ix * cs, y + h - 64 + iy * cs, cs, cs);
      }
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffd23e';
    ctx.font = F(900, 84, "Impact, 'Arial Black', sans-serif");
    ctx.fillText('FINISH', x + w / 2, y + 136);
    ctx.fillStyle = '#ffffff';
    ctx.font = F(900, 52, "'Microsoft YaHei', sans-serif");
    ctx.fillText('终点', x + w / 2, y + 210);
  });

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAniso);
  return tex;
}

function makeFinishBannerTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#15131a';
  ctx.fillRect(0, 0, 1024, 128);
  for (let ix = 0; ix < 6; ix++) {
    for (let iy = 0; iy < 4; iy++) {
      for (const ox of [0, 1024 - 6 * 32]) {
        ctx.fillStyle = (ix + iy) % 2 === 0 ? '#f5f5f5' : '#15131a';
        ctx.fillRect(ox + ix * 32, iy * 32, 32, 32);
      }
    }
  }
  const g = ctx.createLinearGradient(0, 0, 1024, 0);
  g.addColorStop(0, '#ff5e2e');
  g.addColorStop(0.5, '#ff9a2e');
  g.addColorStop(1, '#ff2e55');
  ctx.fillStyle = g;
  ctx.fillRect(192, 14, 640, 100);
  ctx.fillStyle = '#fff8e6';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = "900 66px Impact, 'Arial Black', sans-serif";
  ctx.fillText('FINISH  ·  终点', 512, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function makeBeamTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0, 'rgba(255,240,200,0.95)');
  g.addColorStop(0.3, 'rgba(255,220,150,0.4)');
  g.addColorStop(1, 'rgba(255,200,120,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 32);
  const vg = ctx.createLinearGradient(0, 0, 0, 32);
  vg.addColorStop(0, 'rgba(0,0,0,1)');
  vg.addColorStop(0.5, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,1)');
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, 256, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------------------
// 几何辅助
// ---------------------------------------------------------------------------

const CHUNK = 300;
const D_MIN = -90;
const D_MAX = RACE_DISTANCE + 360;
const CHUNK_MIN = Math.floor(D_MIN / CHUNK);
const CHUNK_MAX = Math.floor(D_MAX / CHUNK);

function finalizeInstanced(m: THREE.InstancedMesh, parent: THREE.Object3D): THREE.InstancedMesh {
  m.instanceMatrix.needsUpdate = true;
  const withBS = m as unknown as { computeBoundingSphere?: () => void };
  if (typeof withBS.computeBoundingSphere === 'function') withBS.computeBoundingSphere();
  m.frustumCulled = true;
  parent.add(m);
  return m;
}

function buildIndexedGrid(
  rows: number,
  cols: number,
  fill: (r: number, k: number, out: { x: number; y: number; z: number; u: number; v: number }) => void,
  colorFn?: (r: number, k: number, out: { r: number; g: number; b: number }) => void,
  flipWinding = false
): THREE.BufferGeometry {
  const count = rows * cols;
  const pos = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const col = colorFn ? new Float32Array(count * 3) : null;
  const o = { x: 0, y: 0, z: 0, u: 0, v: 0 };
  const oc = { r: 1, g: 1, b: 1 };
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      fill(r, k, o);
      const i = r * cols + k;
      pos[i * 3] = o.x;
      pos[i * 3 + 1] = o.y;
      pos[i * 3 + 2] = o.z;
      uv[i * 2] = o.u;
      uv[i * 2 + 1] = o.v;
      if (col && colorFn) {
        colorFn(r, k, oc);
        col[i * 3] = oc.r;
        col[i * 3 + 1] = oc.g;
        col[i * 3 + 2] = oc.b;
      }
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let k = 0; k < cols - 1; k++) {
      const a = r * cols + k;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      // 约定：r 沿前进方向（-Z），k 沿 +X → (a,b,d) 法线朝上；崖壁等 k 向左上的网格需翻转
      if (flipWinding) idx.push(a, d, b, a, c, d);
      else idx.push(a, b, d, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// 沙滩截面（相对道路右缘）
const BEACH_X = [8.2, 9.6, 12.5, 17, 23, 31, 41, 54];
const BEACH_Y = [-0.02, -0.16, -0.42, -0.85, -1.55, -2.5, -3.75, -5.2];

function beachHeightAt(xLocal: number): number {
  if (xLocal <= BEACH_X[0]) return BEACH_Y[0];
  for (let i = 0; i < BEACH_X.length - 1; i++) {
    if (xLocal <= BEACH_X[i + 1]) {
      const t = (xLocal - BEACH_X[i]) / (BEACH_X[i + 1] - BEACH_X[i]);
      return BEACH_Y[i] + (BEACH_Y[i + 1] - BEACH_Y[i]) * t;
    }
  }
  return BEACH_Y[BEACH_Y.length - 1];
}

// 左侧海崖截面 [向路外偏移, 高度系数]
const CLIFF_PROFILE: Array<[number, number]> = [
  [-8.7, -0.05],
  [-10.3, 0.9],
  [-12.1, 2.7],
  [-13.6, 5.0],
  [-15.8, 7.4],
  [-19.2, 10.2],
  [-24.0, 14.0],
  [-31.0, 18.4],
  [-41.0, 23.0],
  [-56.0, 20.5],
  [-78.0, 13.0],
  [-98.0, 6.0],
];

function cliffHeightScale(d: number): number {
  const v = 0.8 + 0.34 * Math.sin(d * 0.0105 + 1.2) + 0.2 * Math.sin(d * 0.024 + 0.5);
  return Math.max(0.5, Math.min(1.4, v));
}

// ---------------------------------------------------------------------------
// 棕榈树几何
// ---------------------------------------------------------------------------

function makePalmTrunkGeo(): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.09, 3.0, 0),
    new THREE.Vector3(0.24, 6.2, 0),
    new THREE.Vector3(0.32, 8.6, 0),
  ]);
  const parts = [
    part(new THREE.TubeGeometry(curve, 6, 0.19, 6, false)),
    part(new THREE.ConeGeometry(0.36, 1.0, 6), { p: [0, 0.5, 0] }),
    part(new THREE.SphereGeometry(0.3, 7, 5), { p: [0.32, 8.62, 0], s: [1, 0.75, 1] }),
  ];
  const merged = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());
  return merged;
}

function makePalmCrownGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const cBase = new THREE.Color(0x1b4522);
  const cMid = new THREE.Color(0x3c7430);
  const cTip = new THREE.Color(0x9a8c3c);
  const topX = 0.32;
  const topY = 8.6;
  const FRONDS = 12;
  const SEG = 4;
  const pushTri = (
    a: number[], b: number[], c: number[],
    ca: THREE.Color, cb: THREE.Color, cc: THREE.Color
  ) => {
    positions.push(...a, ...b, ...c);
    uvs.push(0, 0, 1, 0, 1, 1);
    colors.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
  };
  const mix3 = (t: number, out: THREE.Color) => {
    if (t < 0.45) out.copy(cBase).lerp(cMid, t / 0.45);
    else out.copy(cMid).lerp(cTip, (t - 0.45) / 0.55);
    return out;
  };
  const colAt = (t: number) => mix3(t, new THREE.Color());

  for (let f = 0; f < FRONDS; f++) {
    const upper = f % 2 === 0;
    const ang = (f / FRONDS) * Math.PI * 2 + (hash(f * 3.7 + 1) - 0.5) * 0.3;
    const L = (upper ? 2.9 : 3.35) + hash(f * 1.9 + 2) * 0.8;
    const lift = upper ? 0.95 + hash(f * 2.3) * 0.45 : 0.45 + hash(f * 2.3) * 0.35;
    const droop = upper ? 1.25 + hash(f * 4.1) * 0.7 : 1.95 + hash(f * 4.1) * 0.8;
    const dirX = Math.cos(ang);
    const dirZ = Math.sin(ang);
    const sideX = -dirZ;
    const sideZ = dirX;
    type V3 = [number, number, number];
    const rings: Array<{ L: V3; C: V3; R: V3; t: number }> = [];
    for (let i = 0; i <= SEG; i++) {
      const t = i / SEG;
      const r = t * L;
      const y = topY + 0.06 + lift * Math.sin(t * Math.PI * 0.6) - droop * t * t * t * 1.15;
      const w = 0.07 + 0.52 * Math.pow(Math.sin(Math.min(1, t * 1.06 + 0.05) * Math.PI), 0.62) * (1 - 0.22 * t);
      const cx = topX + dirX * r;
      const cz = dirZ * r;
      const up = w * 0.26;
      rings.push({
        t,
        L: [cx + sideX * w * 0.5, y + up, cz + sideZ * w * 0.5],
        C: [cx, y, cz],
        R: [cx - sideX * w * 0.5, y + up, cz - sideZ * w * 0.5],
      });
    }
    for (let i = 0; i < SEG; i++) {
      const a = rings[i];
      const b = rings[i + 1];
      const ca = colAt(a.t);
      const cb = colAt(b.t);
      pushTri(a.C, a.L, b.L, ca, ca, cb);
      pushTri(a.C, b.L, b.C, ca, cb, cb);
      pushTri(a.C, b.C, b.R, ca, cb, cb);
      pushTri(a.C, b.R, a.R, ca, cb, ca);
    }
  }
  // 椰果
  const nut = part(new THREE.IcosahedronGeometry(0.15, 0), { p: [topX + 0.16, topY - 0.08, 0.1], color: 0x3d2a16 });
  const nut2 = part(new THREE.IcosahedronGeometry(0.14, 0), { p: [topX - 0.14, topY - 0.12, -0.12], color: 0x33220f });
  const nut3 = part(new THREE.IcosahedronGeometry(0.13, 0), { p: [topX - 0.02, topY - 0.14, 0.2], color: 0x45301a });
  for (const n of [nut, nut2, nut3]) {
    const p = n.getAttribute('position');
    const c = n.getAttribute('color');
    const u = n.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      positions.push(p.getX(i), p.getY(i), p.getZ(i));
      normals.push(0, 1, 0);
      uvs.push(u.getX(i), u.getY(i));
      colors.push(c.getX(i), c.getY(i), c.getZ(i));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  g.computeVertexNormals();
  void normals;
  return g;
}

function makeLampGeo(): THREE.BufferGeometry {
  const parts = [
    part(new THREE.CylinderGeometry(0.085, 0.14, 7.7, 6), { p: [0, 3.85, 0] }),
    part(new THREE.CylinderGeometry(0.22, 0.28, 0.7, 6), { p: [0, 0.35, 0] }),
    part(new THREE.BoxGeometry(2.1, 0.09, 0.09), { p: [1.05, 7.92, 0] }),
    part(new THREE.CylinderGeometry(0.04, 0.045, 1.25, 5), { p: [0.5, 7.55, 0], r: [0, 0, -0.82] }),
    part(new THREE.BoxGeometry(0.74, 0.11, 0.3), { p: [2.05, 7.86, 0] }),
  ];
  return mergeGeometries(parts, false)!;
}

function makeRockGeo(seed: number): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1, 1);
  const pos = base.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const k1 = Math.round(x * 37) + Math.round(y * 53) * 7 + Math.round(z * 41) * 13;
    const k2 = Math.round(y * 61) * 3 + Math.round(z * 29) * 5 + Math.round(x * 47) * 11;
    const amp = 0.66 + 0.5 * hash(k1 * 0.137 + seed) + 0.2 * hash(k2 * 0.311 + seed * 2.1);
    pos.setXYZ(i, x * amp, y * amp * 0.82, z * amp);
  }
  base.computeVertexNormals();
  return base;
}

function makeRailGeo(): THREE.BufferGeometry {
  const parts = [
    part(new THREE.BoxGeometry(0.07, 0.14, 6.06), { p: [0, 0.73, 0] }),
    part(new THREE.BoxGeometry(0.07, 0.13, 6.06), { p: [0.02, 0.56, 0] }),
    part(new THREE.BoxGeometry(0.12, 0.98, 0.14), { p: [-0.07, 0.24, 0] }),
  ];
  const m = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());
  return m;
}

// ---------------------------------------------------------------------------
// 世界
// ---------------------------------------------------------------------------

/** 黄金海岸高速公路静态世界：真实弯道与缓坡、PBR 微湿柏油、层叠海崖、沙滩、动态落日海面、护栏、棕榈、路灯、招牌、灯塔与终点拱门 */
export class CoastalHighwayWorld {
  public readonly group = new THREE.Group();
  private oceanMat: THREE.ShaderMaterial;
  private beamGroup: THREE.Group;
  private finishArch: THREE.Group;
  private glowSpriteMat: THREE.SpriteMaterial | null = null;

  constructor(tex: WorldTextures, maxAniso: number) {
    // ---- 贴图参数（每张均有安全兜底，单张失败绝不白屏/黑屏） ----
    const roadAlbedo = makeRoadAlbedoTexture(
      (tex.asphaltAlbedo?.image as HTMLImageElement | undefined) ?? null,
      maxAniso
    );
    const roadRough = makeRoadRoughTexture(maxAniso);
    const roadNormal = tex.asphaltNormal;
    if (roadNormal) {
      roadNormal.wrapS = THREE.RepeatWrapping;
      roadNormal.wrapT = THREE.RepeatWrapping;
      roadNormal.repeat.set(2, 4);
      roadNormal.anisotropy = Math.min(8, maxAniso);
      roadNormal.colorSpace = THREE.NoColorSpace;
    }

    const cliffAlbedo = tex.cliffAlbedo;
    if (cliffAlbedo) {
      cliffAlbedo.wrapS = cliffAlbedo.wrapT = THREE.RepeatWrapping;
      cliffAlbedo.anisotropy = Math.min(8, maxAniso);
      cliffAlbedo.colorSpace = THREE.SRGBColorSpace;
    }
    const cliffNormal = tex.cliffNormal;
    if (cliffNormal) {
      cliffNormal.wrapS = cliffNormal.wrapT = THREE.RepeatWrapping;
      cliffNormal.anisotropy = Math.min(4, maxAniso);
      cliffNormal.colorSpace = THREE.NoColorSpace;
    }

    // ---- 1. 柏油路面（分块，单材质不透明，无叠加透明层） ----
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadAlbedo,
      normalMap: roadNormal ?? undefined,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: roadRough,
      roughness: 1.0,
      metalness: 0.08,
      envMapIntensity: 0.9,
    });
    const ROAD_XS = [-ROAD_HALF, -6.8, -3.4, 0, 3.4, 6.8, ROAD_HALF];
    const ROAD_STEP = 4;
    const tmp = new THREE.Vector3();
    for (let c = CHUNK_MIN; c <= CHUNK_MAX; c++) {
      const d0 = Math.max(c * CHUNK, D_MIN);
      const d1 = Math.min((c + 1) * CHUNK, D_MAX);
      if (d1 - d0 < 4) continue;
      const rows = Math.round((d1 - d0) / ROAD_STEP) + 1;
      const geo = buildIndexedGrid(rows, ROAD_XS.length, (r, k, o) => {
        const d = d0 + r * ROAD_STEP;
        const xl = ROAD_XS[k];
        placeOnRoad(d, xl, tmp, 0);
        o.x = tmp.x;
        o.y = tmp.y + crownH(xl);
        o.z = tmp.z;
        o.u = (xl + ROAD_HALF) / (ROAD_HALF * 2);
        o.v = d / ROAD_TILE;
      });
      this.group.add(new THREE.Mesh(geo, roadMat));
    }

    // ---- 2. 右侧沙滩 ----
    const sandTex = makeSandTexture();
    const sandMat = new THREE.MeshStandardMaterial({
      map: sandTex,
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.0,
    });
    const BEACH_STEP = 10;
    for (let c = CHUNK_MIN; c <= CHUNK_MAX; c++) {
      const d0 = c * CHUNK;
      const rows = CHUNK / BEACH_STEP + 1;
      const geo = buildIndexedGrid(
        rows,
        BEACH_X.length,
        (r, k, o) => {
          const d = d0 + r * BEACH_STEP;
          let xl = BEACH_X[k];
          if (k >= 4) xl += (hash2(r + c * 31, k) - 0.5) * 3.5;
          placeOnRoad(d, xl, tmp, 0);
          o.x = tmp.x;
          o.y = tmp.y + BEACH_Y[k] + (k >= 3 ? (hash2(r + c * 17, k + 9) - 0.5) * 0.25 : 0);
          o.z = tmp.z;
          o.u = xl / 6;
          o.v = d / 6;
        },
        (r, k, oc) => {
          // 靠海潮湿沙偏暗、偏灰
          const wet = Math.max(0, Math.min(1, (-BEACH_Y[k] - 1.3) / 1.8));
          const n = 0.92 + 0.16 * hash2(r * 1.3 + c, k * 2.1);
          oc.r = (1.0 - wet * 0.3) * n;
          oc.g = (0.95 - wet * 0.28) * n;
          oc.b = (0.88 - wet * 0.24) * n;
        }
      );
      this.group.add(new THREE.Mesh(geo, sandMat));
    }

    // ---- 3. 左侧层叠海崖（连续崖壁 + 地层色带） ----
    const cliffMat = new THREE.MeshStandardMaterial({
      color: cliffAlbedo ? 0xffffff : 0xb87650,
      map: cliffAlbedo ?? undefined,
      normalMap: cliffNormal ?? undefined,
      normalScale: new THREE.Vector2(1.5, 1.5),
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
    });
    const CLIFF_STEP = 6;
    for (let c = CHUNK_MIN; c <= CHUNK_MAX; c++) {
      const d0 = c * CHUNK;
      const rows = CHUNK / CLIFF_STEP + 1;
      const cols = CLIFF_PROFILE.length;
      const Hrows: number[] = [];
      for (let r = 0; r < rows; r++) Hrows.push(cliffHeightScale(d0 + r * CLIFF_STEP));
      const geo = buildIndexedGrid(
        rows,
        cols,
        (r, k, o) => {
          const d = d0 + r * CLIFF_STEP;
          const kk = Math.round(d / CLIFF_STEP);
          const H = Hrows[r];
          const n1 = hash2(kk * 0.37 + 1, k * 1.7 + 3);
          const n2 = hash2(kk * 0.91 + 7, k * 0.6 + 11);
          const [bdx, bh] = CLIFF_PROFILE[k];
          let xl = bdx * (0.94 + 0.06 * H) - (k >= 2 ? (n1 - 0.5) * (0.5 + k * 0.16) : 0);
          if (k <= 1) xl = Math.min(xl, -8.55);
          const y = bh * H + (k >= 2 ? (n2 - 0.5) * (0.3 + k * 0.2) : 0);
          placeOnRoad(d, xl, tmp, 0);
          o.x = tmp.x;
          o.y = tmp.y + y;
          o.z = tmp.z;
          o.u = d / 9.5;
          // 累计坡面长度作为 v，保持岩层纹理比例
          let arc = 0;
          for (let j = 1; j <= k; j++) {
            const dx = (CLIFF_PROFILE[j][0] - CLIFF_PROFILE[j - 1][0]) * H;
            const dh = (CLIFF_PROFILE[j][1] - CLIFF_PROFILE[j - 1][1]) * H;
            arc += Math.sqrt(dx * dx + dh * dh);
          }
          o.v = arc / 8.5;
        },
        (r, k, oc) => {
          const d = d0 + r * CLIFF_STEP;
          const kk = Math.round(d / CLIFF_STEP);
          const H = Hrows[r];
          const wy = CLIFF_PROFILE[k][1] * H;
          const n1 = hash2(kk * 0.37 + 1, k * 1.7 + 3);
          // 大尺度地层色带：暖赭石 ↔ 深红褐
          const band = 0.5 + 0.5 * Math.sin(wy * 0.62 + Math.sin(d * 0.03) * 1.1 + n1 * 0.9);
          const band2 = Math.sin(wy * 1.9 + d * 0.018 + n1 * 2.0);
          const darkLine = band2 > 0.62 ? 0.8 : 1.0;
          // 崖脚与沟壑环境遮蔽
          const ao = (k === 0 ? 0.58 : k === 1 ? 0.76 : 0.9 + 0.1 * Math.min(1, k / 6));
          const shade = (0.62 + 0.36 * band) * darkLine * ao * (0.9 + 0.1 * n1);
          oc.r = Math.min(1.05, shade * 1.04);
          oc.g = Math.min(1.0, shade * 0.93);
          oc.b = Math.min(0.95, shade * 0.86);
        },
        true
      );
      this.group.add(new THREE.Mesh(geo, cliffMat));
    }

    // ---- 4. 落日太平洋海面（GLSL：波浪法线 + 碎金反射长光带 + 近岸白浪） ----
    this.oceanMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: SUN_DIR.clone() },
        uDeep: { value: new THREE.Color(0x0b2e4a) },
        uShallow: { value: new THREE.Color(0x25708c) },
        uSunColor: { value: new THREE.Color(0xffbe68) },
        uFogColor: { value: new THREE.Color(FOG_COLOR) },
        uFogDensity: { value: FOG_DENSITY },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uDeep;
        uniform vec3 uShallow;
        uniform vec3 uSunColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec3 vWorldPos;
        float wave(vec2 p, float t) {
          float w = sin(p.x * 1.9 + p.y * 0.7 + t * 1.15 + sin(p.y * 1.3 - t * 0.65));
          w += 0.62 * sin(p.y * 2.9 - p.x * 1.1 + t * 1.55);
          w += 0.36 * sin((p.x + p.y) * 5.3 + t * 2.3);
          w += 0.22 * sin((p.x * 1.7 - p.y * 2.1) * 3.1 - t * 2.9);
          return w;
        }
        void main() {
          vec2 p = vWorldPos.xz * 0.15;
          float t = uTime;
          float e = 0.4;
          float h0 = wave(p, t);
          float hx = wave(p + vec2(e, 0.0), t);
          float hz = wave(p + vec2(0.0, e), t);
          vec3 n = normalize(vec3((h0 - hx) * 0.26, 1.0, (h0 - hz) * 0.26));
          vec3 v = normalize(cameraPosition - vWorldPos);
          float ndv = max(dot(v, n), 0.0);
          float fres = pow(1.0 - ndv, 4.0);
          vec3 col = mix(uDeep, uShallow, clamp(fres * 0.9 + 0.06, 0.0, 1.0));
          vec3 r = reflect(-v, n);
          float sunAmt = max(dot(r, uSunDir), 0.0);
          float sparkle = smoothstep(0.55, 1.0, h0 * 0.5 + 0.5);
          float spec = pow(sunAmt, 180.0) * 2.4 + pow(sunAmt, 24.0) * 0.45 + pow(sunAmt, 5.0) * 0.1;
          col += uSunColor * (spec * (0.5 + 0.8 * sparkle));
          // 近岸白浪（两道浪带，随时间起伏）
          float shoreX = 35.0 + sin(vWorldPos.z * 0.032) * 5.0 + sin(vWorldPos.z * 0.09 + t * 0.5) * 1.8;
          float dShore = vWorldPos.x - shoreX;
          float foamBand = smoothstep(-2.8, -0.4, dShore) * smoothstep(2.6, 0.2, dShore);
          float foamPattern = 0.55 + 0.45 * sin(vWorldPos.z * 0.85 + t * 1.4 + sin(vWorldPos.x * 0.6 + t * 0.6));
          float foam = clamp(foamBand * (0.4 + 0.6 * foamPattern), 0.0, 1.0);
          float foam2 = smoothstep(-7.0, -4.6, dShore) * smoothstep(-3.4, -5.0, dShore) * 0.4;
          col = mix(col, vec3(0.96, 0.9, 0.84), clamp(foam * 0.8 + foam2, 0.0, 1.0));
          float dist = length(vWorldPos - cameraPosition);
          float fog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const oceanGeo = new THREE.PlaneGeometry(760, 3800, 1, 1);
    oceanGeo.rotateX(-Math.PI / 2);
    const ocean = new THREE.Mesh(oceanGeo, this.oceanMat);
    ocean.position.set(388, -3.0, -1660);
    ocean.frustumCulled = false;
    this.group.add(ocean);

    // ---- 5. 护栏（每 300m 分块，InstancedMesh，每侧每块 50 段） ----
    const railMat = new THREE.MeshStandardMaterial({ color: 0xb9c3ce, metalness: 0.8, roughness: 0.36 });
    const railGeo = makeRailGeo();
    const RAIL_MODULES = CHUNK / 6;
    const m4 = new THREE.Matrix4();
    const q4 = new THREE.Quaternion();
    const e4 = new THREE.Euler();
    const s4 = new THREE.Vector3(1, 1, 1);
    const p4 = new THREE.Vector3();
    for (let c = CHUNK_MIN; c <= CHUNK_MAX; c++) {
      for (const side of [-1, 1]) {
        const inst = new THREE.InstancedMesh(railGeo, railMat, RAIL_MODULES);
        for (let i = 0; i < RAIL_MODULES; i++) {
          const dMid = c * CHUNK + i * 6 + 3;
          placeOnRoad(dMid, side * 8.78, p4, 0.02);
          e4.set(0, getRoadYaw(dMid), 0);
          q4.setFromEuler(e4);
          m4.compose(p4, q4, s4);
          inst.setMatrixAt(i, m4);
        }
        finalizeInstanced(inst, this.group);
      }
    }

    // ---- 6. 加州棕榈（分块 InstancedMesh：树干 + 树冠） ----
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b523d, roughness: 0.9, metalness: 0.0 });
    const leafMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.0, side: THREE.DoubleSide });
    const trunkGeo = makePalmTrunkGeo();
    const crownGeo = makePalmCrownGeo();
    type PalmSpec = { d: number; xl: number; s: number; yaw: number; tilt: number; sy: number };
    const palmByChunk = new Map<number, PalmSpec[]>();
    for (let i = 0; i < 400; i++) {
      const d = -40 + i * 12.5 + (hash(i * 3.1) - 0.5) * 6;
      if (d > D_MAX - 10) break;
      if (hash(i * 5.7 + 2) < 0.14) continue;
      const xl1 = 11.2 + hash(i * 7.3) * 4.8;
      const s1 = 0.78 + hash(i * 9.1) * 0.5;
      const list: PalmSpec[] = [{ d, xl: xl1, s: s1, yaw: hash(i * 2.7) * 6.28, tilt: (hash(i * 3.3) - 0.5) * 0.08, sy: 0.9 + hash(i * 6.1) * 0.28 }];
      if (i % 2 === 0) {
        const d2 = d + 6.8;
        list.push({ d: d2, xl: 17.2 + hash(i * 4.4 + 3) * 6.5, s: 0.86 + hash(i * 2.2 + 1) * 0.46, yaw: hash(i * 8.7) * 6.28, tilt: (hash(i * 1.9) - 0.5) * 0.1, sy: 0.92 + hash(i * 4.9) * 0.3 });
      }
      for (const sp of list) {
        const ci = Math.floor(sp.d / CHUNK);
        const arr = palmByChunk.get(ci);
        if (arr) arr.push(sp);
        else palmByChunk.set(ci, [sp]);
      }
    }
    for (const [ci, list] of palmByChunk) {
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, list.length);
      const crowns = new THREE.InstancedMesh(crownGeo, leafMat, list.length);
      list.forEach((sp, i) => {
        placeOnRoad(sp.d, sp.xl, p4, 0);
        p4.y = getRoadY(sp.d) + beachHeightAt(sp.xl) - 0.12;
        e4.set(sp.tilt, getRoadYaw(sp.d) + sp.yaw, sp.tilt * 0.6);
        q4.setFromEuler(e4);
        s4.set(sp.s, sp.s * sp.sy, sp.s);
        m4.compose(p4, q4, s4);
        trunks.setMatrixAt(i, m4);
        crowns.setMatrixAt(i, m4);
      });
      s4.set(1, 1, 1);
      finalizeInstanced(trunks, this.group);
      finalizeInstanced(crowns, this.group);
      void ci;
    }

    // ---- 7. 路灯（左侧，每 36m 一盏，灯头光晕用 Points 一次绘制） ----
    const lampMat = new THREE.MeshStandardMaterial({ color: 0x2b323c, metalness: 0.72, roughness: 0.42 });
    const lampGeo = makeLampGeo();
    const haloPositions: number[] = [];
    const lampDs: number[] = [];
    for (let d = -60; d < D_MAX - 20; d += 36) lampDs.push(d);
    const bulbGeo = new THREE.BoxGeometry(0.62, 0.08, 0.26);
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe4b4, toneMapped: false });
    const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, lampDs.length);
    for (let c = CHUNK_MIN; c <= CHUNK_MAX; c++) {
      const list = lampDs.filter((d) => Math.floor(d / CHUNK) === c);
      if (!list.length) continue;
      const inst = new THREE.InstancedMesh(lampGeo, lampMat, list.length);
      list.forEach((d, i) => {
        placeOnRoad(d, -9.5, p4, 0);
        const yaw = getRoadYaw(d);
        e4.set(0, yaw, 0);
        q4.setFromEuler(e4);
        m4.compose(p4, q4, s4);
        inst.setMatrixAt(i, m4);
      });
      finalizeInstanced(inst, this.group);
    }
    lampDs.forEach((d, i) => {
      placeOnRoad(d, -9.5, p4, 0);
      const yaw = getRoadYaw(d);
      const hx = p4.x + 2.05 * Math.cos(yaw);
      const hz = p4.z - 2.05 * Math.sin(yaw);
      const hy = p4.y + 7.78;
      e4.set(0, yaw, 0);
      q4.setFromEuler(e4);
      p4.set(hx, hy, hz);
      m4.compose(p4, q4, s4);
      bulbs.setMatrixAt(i, m4);
      haloPositions.push(hx, hy - 0.16, hz);
    });
    finalizeInstanced(bulbs, this.group);
    const haloGeo = new THREE.BufferGeometry();
    haloGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(haloPositions), 3));
    const haloMat = new THREE.PointsMaterial({
      map: makeGlowTexture('rgba(255,232,180,1)', 'rgba(255,150,60,0.5)'),
      color: 0xffb466,
      size: 3.4,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const halos = new THREE.Points(haloGeo, haloMat);
    halos.frustumCulled = false;
    this.group.add(halos);

    // ---- 8. 礁石 / 海蚀柱 / 沙滩石 / 崖脚石（2 个 InstancedMesh） ----
    const rockMat = new THREE.MeshStandardMaterial({
      map: cliffAlbedo,
      color: 0xc9ad97,
      roughness: 0.95,
      metalness: 0.02,
    });
    const rockGeoA = makeRockGeo(1.3);
    const rockGeoB = makeRockGeo(4.7);
    const rockSpecs: Array<{ d: number; xl: number; yAbs?: number; sx: number; sy: number; sz: number; yaw: number; kind: 'stack' | 'beach' | 'cliff' }> = [];
    const stackDs = [120, 360, 640, 830, 930, 1240, 1560, 1900, 2260, 2580, 2860, 3180];
    stackDs.forEach((d, i) => {
      rockSpecs.push({ d, xl: 36 + hash(i * 3.3) * 42, yAbs: -3.6, sx: 3.2 + hash(i * 1.7) * 3.6, sy: 4.6 + hash(i * 2.9) * 5.5, sz: 3.0 + hash(i * 4.1) * 3.4, yaw: hash(i) * 6.28, kind: 'stack' });
      if (i % 2 === 0) {
        rockSpecs.push({ d: d + 16, xl: 58 + hash(i * 6.7) * 30, yAbs: -3.4, sx: 2.2 + hash(i * 5.3) * 2.2, sy: 2.4 + hash(i * 7.7) * 2.8, sz: 2.2 + hash(i * 8.9) * 2.2, yaw: hash(i * 2) * 6.28, kind: 'stack' });
      }
    });
    for (let i = 0; i < 26; i++) {
      const d = 30 + hash(i * 7.7 + 1) * (RACE_DISTANCE + 100);
      rockSpecs.push({ d, xl: 12.2 + hash(i * 3.9) * 11, sx: 0.4 + hash(i * 2.2) * 0.75, sy: 0.35 + hash(i * 5.5) * 0.6, sz: 0.4 + hash(i * 6.6) * 0.8, yaw: hash(i * 9.9) * 6.28, kind: 'beach' });
    }
    for (let i = 0; i < 34; i++) {
      const d = 15 + hash(i * 4.3 + 2) * (RACE_DISTANCE + 120);
      rockSpecs.push({ d, xl: -10.2 - hash(i * 6.1) * 2.4, sx: 0.55 + hash(i * 1.1) * 1.05, sy: 0.45 + hash(i * 3.6) * 0.85, sz: 0.55 + hash(i * 8.2) * 1.0, yaw: hash(i * 5.4) * 6.28, kind: 'cliff' });
    }
    const rocksA = rockSpecs.filter((_, i) => i % 2 === 0);
    const rocksB = rockSpecs.filter((_, i) => i % 2 === 1);
    const buildRocks = (geo: THREE.BufferGeometry, list: typeof rockSpecs) => {
      const inst = new THREE.InstancedMesh(geo, rockMat, list.length);
      list.forEach((rs, i) => {
        placeOnRoad(rs.d, rs.xl, p4, 0);
        if (rs.kind === 'stack') p4.y = rs.yAbs ?? -3.5;
        else if (rs.kind === 'beach') p4.y = getRoadY(rs.d) + beachHeightAt(rs.xl);
        else p4.y = getRoadY(rs.d) - 0.1;
        e4.set(hash(i * 1.7 + rs.d) * 0.5, getRoadYaw(rs.d) + rs.yaw, hash(i * 2.9) * 0.4);
        q4.setFromEuler(e4);
        s4.set(rs.sx, rs.sy, rs.sz);
        m4.compose(p4, q4, s4);
        inst.setMatrixAt(i, m4);
      });
      s4.set(1, 1, 1);
      finalizeInstanced(inst, this.group);
    };
    buildRocks(rockGeoA, rocksA);
    buildRocks(rockGeoB, rocksB);

    // ---- 9. 广告牌 / 里程碑 / 弯道提示（图集 1 次绘制 + 立柱合并 1 次绘制） ----
    const atlas = makeSignAtlasTexture(maxAniso);
    const signMat = new THREE.MeshStandardMaterial({
      map: atlas,
      emissive: 0xffffff,
      emissiveMap: atlas,
      emissiveIntensity: 0.2,
      roughness: 0.62,
      metalness: 0.0,
    });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x39404a, metalness: 0.65, roughness: 0.5 });
    const signGeos: THREE.BufferGeometry[] = [];
    const postParts: THREE.BufferGeometry[] = [];
    const addBoard = (
      d: number, xl: number, u0: number, v0: number, pw: number, ph: number,
      wM: number, hM: number, centerAboveGround: number, yawOff: number
    ) => {
      const g = new THREE.PlaneGeometry(wM, hM);
      const uv = g.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) {
        const u = uv.getX(i);
        const v = uv.getY(i);
        uv.setXY(i, (u0 + u * pw) / 2048, 1 - (v0 + (1 - v) * ph) / 1024);
      }
      placeOnRoad(d, xl, p4, 0);
      const groundY = p4.y;
      p4.y = groundY + centerAboveGround;
      e4.set(0, getRoadYaw(d) + yawOff, 0);
      q4.setFromEuler(e4);
      s4.set(1, 1, 1);
      m4.compose(p4, q4, s4);
      g.applyMatrix4(m4);
      g.computeVertexNormals();
      signGeos.push(g.toNonIndexed());
      // 立柱（m4 本地坐标：原点在面板中心，y=0 为面板中心高度，-centerAboveGround 为地面）
      const top = hM * 0.5 - 0.05;
      const bot = -centerAboveGround - 0.3;
      const postGeo = new THREE.BoxGeometry(0.14, top - bot, 0.14);
      for (const sx of [-wM * 0.3, wM * 0.3]) {
        const pg = part(postGeo, { p: [sx, (top + bot) / 2, -0.1] });
        pg.applyMatrix4(m4);
        postParts.push(pg);
      }
      postGeo.dispose();
      if (wM > 4) {
        // 大广告牌背后斜撑
        for (const sx of [-wM * 0.3, wM * 0.3]) {
          const bg = part(new THREE.BoxGeometry(0.1, 0.1, 1.9), { p: [sx, 0.425 * hM, 1.0], r: [-0.42, 0, 0] });
          bg.applyMatrix4(m4);
          postParts.push(bg);
        }
      }
    };
    // 广告牌：每块 1024×344 px → 6.3m × 2.12m
    const billboards: Array<[number, number, number, number]> = [
      [150, 12.6, 0, 0],
      [540, 12.9, 0, 352],
      [960, 12.6, 1024, 352],
      [1400, 12.9, 1024, 0],
      [1840, 12.6, 0, 0],
      [2300, 12.9, 0, 352],
      [2760, 12.6, 1024, 352],
    ];
    for (const [d, xl, u0, v0] of billboards) addBoard(d, xl, u0, v0, 1024, 344, 6.3, 2.12, 4.35, -0.22);
    // 里程碑 / 提示牌：每格 256×320 px → 1.12m × 1.4m
    const signs: Array<[number, number, number, number]> = [
      [500, 9.8, 0, 0],
      [1000, 9.8, 256, 0],
      [1500, 9.8, 512, 0],
      [2000, 9.8, 768, 0],
      [2500, 9.8, 1024, 0],
      [420, 9.8, 1536, 0],
      [760, 9.8, 1280, 0],
      [1250, 9.8, 1536, 0],
      [2150, 9.8, 1280, 0],
      [2965, 9.8, 1792, 0],
    ];
    for (const [d, xl, u0, v0] of signs) addBoard(d, xl, u0, v0, 256, 320, 1.12, 1.4, 2.3, -0.12);
    const signMesh = new THREE.Mesh(mergeGeometries(signGeos, false)!, signMat);
    signGeos.forEach((g) => g.dispose());
    this.group.add(signMesh);
    const postMesh = new THREE.Mesh(mergeGeometries(postParts, false)!, postMat);
    postParts.forEach((g) => g.dispose());
    this.group.add(postMesh);

    // ---- 10. 海岬灯塔（右侧礁岛上，带旋转光束） ----
    this.beamGroup = this.buildLighthouse(cliffAlbedo);

    // ---- 11. 终点拱门 ----
    this.finishArch = this.buildFinishArch();
    const fd = RACE_DISTANCE;
    placeOnRoad(fd, 0, p4, 0);
    this.finishArch.position.set(getRoadCenterX(fd), getRoadY(fd), -fd);
    this.finishArch.rotation.y = getRoadYaw(fd);
    this.finishArch.visible = false;
    this.group.add(this.finishArch);
  }

  private buildLighthouse(cliffAlbedo: THREE.Texture | null): THREE.Group {
    const g = new THREE.Group();
    const D = 1010;
    const XL = 35;
    const base = new THREE.Vector3();
    placeOnRoad(D, XL, base, 0);
    g.position.set(base.x, 0, base.z);

    // 礁岛
    const rockMat = new THREE.MeshStandardMaterial({ map: cliffAlbedo ?? undefined, color: 0x8f7d72, roughness: 0.95 });
    const rockGeo = makeRockGeo(9.1);
    const islets: Array<[number, number, number, number, number, number]> = [
      [0, -1.8, 0, 9.5, 7.5, 8.5],
      [5.5, -2.2, 2.5, 5.5, 4.2, 5.0],
      [-5.0, -2.4, -2.0, 5.0, 3.4, 4.6],
      [1.5, -1.6, -4.5, 4.2, 3.6, 4.0],
    ];
    for (const [x, y, z, sx, sy, sz] of islets) {
      const m = new THREE.Mesh(rockGeo, rockMat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.rotation.y = x * 1.3;
      g.add(m);
    }
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1ece2, roughness: 0.62, metalness: 0.02 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xb3352c, roughness: 0.58, metalness: 0.05 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x20252d, metalness: 0.6, roughness: 0.45 });
    const lanternMat = new THREE.MeshBasicMaterial({ color: 0xffe2a8, toneMapped: false });

    const towerBuilder = new MeshBuilder();
    // 塔身（下粗上细），底部 y=3.2
    const y0 = 3.0;
    const h = 15.5;
    towerBuilder.add(whiteMat, new THREE.CylinderGeometry(1.45, 2.15, h, 14, 1), { p: [0, y0 + h / 2, 0] });
    // 红色环带
    for (const frac of [0.22, 0.55, 0.86]) {
      const yc = y0 + h * frac;
      const r = 2.15 + (1.45 - 2.15) * frac + 0.035;
      towerBuilder.add(redMat, new THREE.CylinderGeometry(r - 0.03, r + 0.03, 1.7, 14, 1, true), { p: [0, yc, 0] });
    }
    // 瞭望台 + 灯室 + 塔顶
    const deckY = y0 + h + 0.1;
    towerBuilder.add(darkMat, new THREE.CylinderGeometry(2.35, 2.1, 0.4, 14), { p: [0, deckY, 0] });
    towerBuilder.add(darkMat, new THREE.CylinderGeometry(1.35, 1.45, 0.5, 12), { p: [0, deckY + 0.45, 0] });
    towerBuilder.add(lanternMat, new THREE.CylinderGeometry(1.1, 1.1, 2.0, 10), { p: [0, deckY + 1.7, 0] });
    // 灯室窗棂
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      towerBuilder.add(darkMat, new THREE.BoxGeometry(0.1, 2.0, 0.1), { p: [Math.cos(a) * 1.12, deckY + 1.7, Math.sin(a) * 1.12] });
    }
    towerBuilder.add(redMat, new THREE.ConeGeometry(1.6, 1.6, 12), { p: [0, deckY + 3.5, 0] });
    towerBuilder.add(darkMat, new THREE.SphereGeometry(0.22, 8, 6), { p: [0, deckY + 4.45, 0] });
    // 底部石基座
    towerBuilder.add(rockMat, new THREE.CylinderGeometry(3.2, 3.9, 1.8, 10), { p: [0, 2.4, 0] });
    towerBuilder.build(g);

    // 光晕
    const glowMat = new THREE.SpriteMaterial({
      map: makeGlowTexture('rgba(255,244,214,1)', 'rgba(255,196,110,0.55)', 128),
      color: 0xffd08a,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.glowSpriteMat = glowMat;
    const glow = new THREE.Sprite(glowMat);
    glow.position.set(0, deckY + 1.7, 0);
    glow.scale.set(13, 13, 1);
    g.add(glow);

    // 旋转光束
    const beamTex = makeBeamTexture();
    const beamMat = new THREE.MeshBasicMaterial({
      map: beamTex,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.beamGroup = new THREE.Group();
    this.beamGroup.position.set(0, deckY + 1.7, 0);
    const beamGeo = new THREE.PlaneGeometry(78, 3.4);
    beamGeo.translate(39, 0, 0);
    beamGeo.rotateX(-Math.PI / 2);
    const beam1 = new THREE.Mesh(beamGeo, beamMat);
    const beam2 = new THREE.Mesh(beamGeo, beamMat);
    beam2.rotation.y = Math.PI / 2;
    const beam3 = beam1.clone();
    beam3.rotation.y = Math.PI;
    const beam4 = beam2.clone();
    beam4.rotation.y = -Math.PI / 2;
    this.beamGroup.add(beam1, beam2, beam3, beam4);
    g.add(this.beamGroup);
    this.group.add(g);
    return this.beamGroup;
  }

  private buildFinishArch(): THREE.Group {
    const arch = new THREE.Group();
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x232830, metalness: 0.8, roughness: 0.32 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xff8a2e, metalness: 0.4, roughness: 0.4, emissive: 0xff5a1a, emissiveIntensity: 0.5 });
    const fb = new MeshBuilder();
    for (const sx of [-8.3, 8.3]) {
      // 桁架立柱：四根竖梁 + 横档
      for (const ox of [-0.32, 0.32]) {
        for (const oz of [-0.32, 0.32]) {
          fb.add(frameMat, new THREE.BoxGeometry(0.12, 8.3, 0.12), { p: [sx + ox, 4.15, oz] });
        }
      }
      for (let y = 0.8; y < 8.2; y += 1.25) {
        fb.add(frameMat, new THREE.BoxGeometry(0.76, 0.09, 0.09), { p: [sx, y, 0.32] });
        fb.add(frameMat, new THREE.BoxGeometry(0.76, 0.09, 0.09), { p: [sx, y, -0.32] });
        fb.add(frameMat, new THREE.BoxGeometry(0.09, 0.09, 0.76), { p: [sx + 0.32, y, 0] });
        fb.add(frameMat, new THREE.BoxGeometry(0.09, 0.09, 0.76), { p: [sx - 0.32, y, 0] });
      }
      fb.add(trimMat, new THREE.BoxGeometry(0.95, 0.25, 0.95), { p: [sx, 8.35, 0] });
      fb.add(frameMat, new THREE.BoxGeometry(1.2, 0.35, 1.2), { p: [sx, 0.17, 0] });
    }
    // 顶部横梁桁架
    for (const oz of [-0.32, 0.32]) {
      fb.add(frameMat, new THREE.BoxGeometry(17.4, 0.13, 0.13), { p: [0, 9.05 + oz * 0.4, oz] });
      fb.add(frameMat, new THREE.BoxGeometry(17.4, 0.13, 0.13), { p: [0, 7.95 + oz * 0.4, oz] });
    }
    for (let x = -8.1; x <= 8.1; x += 1.62) {
      fb.add(frameMat, new THREE.BoxGeometry(0.09, 1.2, 0.09), { p: [x, 8.5, 0.32] });
      fb.add(frameMat, new THREE.BoxGeometry(0.09, 1.2, 0.09), { p: [x, 8.5, -0.32] });
      fb.add(frameMat, new THREE.BoxGeometry(1.66, 0.08, 0.08), { p: [x + 0.8, 8.5, 0.32] });
      fb.add(frameMat, new THREE.BoxGeometry(1.66, 0.08, 0.08), { p: [x + 0.8, 8.5, -0.32] });
    }
    fb.build(arch);
    const bannerTex = makeFinishBannerTexture();
    const banner = new THREE.Mesh(
      new THREE.PlaneGeometry(15.9, 1.9),
      new THREE.MeshBasicMaterial({ map: bannerTex, toneMapped: false, side: THREE.DoubleSide })
    );
    banner.position.set(0, 8.5, 0.42);
    arch.add(banner);
    const bannerBack = banner.clone();
    bannerBack.position.z = -0.42;
    arch.add(bannerBack);
    return arch;
  }

  update(playerDist: number, elapsed: number): void {
    this.oceanMat.uniforms.uTime.value = elapsed;
    this.beamGroup.rotation.y = elapsed * 0.75;
    if (this.glowSpriteMat) {
      this.glowSpriteMat.opacity = 0.78 + 0.14 * Math.sin(elapsed * 2.2);
    }
    const rem = RACE_DISTANCE - playerDist;
    this.finishArch.visible = rem < 480 && rem > -30;
  }
}
