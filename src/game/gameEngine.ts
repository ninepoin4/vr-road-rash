import * as THREE from 'three';
import { EngineAudio } from '../audio/engineSound';
import { PlayerBikeCockpit } from './playerBike';
import {
  CoastalHighwayWorld,
  FOG_COLOR,
  FOG_DENSITY,
  RACE_DISTANCE,
  SKY_ROTATION,
  SUN_DIR,
  getRoadPitch,
  getRoadY,
  getRoadYaw,
  placeOnRoad,
} from './world';
import { createRivalRider, createTrafficCar, type RivalRider, type TrafficCar } from './vehicles';
import { makeGlowTexture } from './geoUtils';
import type { RaceStats, WeaponKind } from './types';

export interface HudSnapshot {
  place: number;
  dist: number;
  speedKmh: number;
  hp: number;
  nitro: number;
  kos: number;
  nearMisses: number;
  weapon: WeaponKind;
  banner: string;
  fps: number;
  dc: number;
  nitroOn: boolean;
  combo: number;
  timeSec: number;
}

interface SparkParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  color: THREE.Color;
}

interface StreakParticle {
  active: boolean;
  rel: number; // 相对玩家的前方距离（m）
  x: number; // 相对道路中线的横向偏移
  y: number;
  len: number;
}

interface WeaponCfg {
  reachZ: number;
  reachX: number;
  dmg: number;
  cd: number;
  arc: boolean;
  knock: number;
}

const WEAPON_CFG: Record<WeaponKind, WeaponCfg> = {
  bat: { reachZ: 3.9, reachX: 2.95, dmg: 1.5, cd: 0.3, arc: false, knock: 2.3 },
  chain: { reachZ: 4.7, reachX: 3.7, dmg: 1.3, cd: 0.48, arc: true, knock: 1.7 },
  fist: { reachZ: 3.1, reachX: 2.6, dmg: 1.0, cd: 0.22, arc: false, knock: 4.2 },
};

const RIVAL_TELEGRAPH = 0.52;
const SPARK_COUNT = 160;
const STREAK_COUNT = 64;
const TRAFFIC_COUNT = 7;
const MAX_RIVALS = 8;
const MAX_SHADOWS = MAX_RIVALS + TRAFFIC_COUNT + 1;
const MAX_GLOWS = MAX_RIVALS + TRAFFIC_COUNT + 2;

function makeBlobTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, 'rgba(0,0,0,0.95)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

export class RoadRashEngine {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene = new THREE.Scene();
  public readonly camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.08, 950);
  public readonly rig = new THREE.Group();
  public readonly audio = new EngineAudio();

  private world: CoastalHighwayWorld | null = null;
  private bike: PlayerBikeCockpit | null = null;
  private skyDome: THREE.Mesh | null = null;
  private rivals: RivalRider[] = [];
  private traffic: TrafficCar[] = [];
  private ready: Promise<void>;
  private readyDone = false;
  private noEnv = false;
  private envTex: THREE.Texture | null = null;

  // 粒子 / 贴地阴影 / 尾灯光晕 / 血条
  private sparkMesh: THREE.InstancedMesh;
  private sparks: SparkParticle[] = [];
  private sparkCursor = 0;
  private streakMesh: THREE.InstancedMesh;
  private streaks: StreakParticle[] = [];
  private shadowMesh: THREE.InstancedMesh;
  private tailGlow: THREE.Points;
  private tailGlowPos: Float32Array;
  private hpBg: THREE.InstancedMesh;
  private hpFill: THREE.InstancedMesh;

  private _v1 = new THREE.Vector3();
  private _v2 = new THREE.Vector3();
  private _v3 = new THREE.Vector3();
  private _v4 = new THREE.Vector3();
  private _v5 = new THREE.Vector3();
  private _q1 = new THREE.Quaternion();
  private _q2 = new THREE.Quaternion();
  private _c1 = new THREE.Color();
  private _m1 = new THREE.Matrix4();
  private _m2 = new THREE.Matrix4();
  private _e1 = new THREE.Euler();
  private _s1 = new THREE.Vector3();
  private dummy = new THREE.Object3D();
  private zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);

  private running = false;
  private finished = false;
  private playerDist = 0;
  private playerLaneX = 1.6;
  private steer = 0;
  private speed = 34;
  private hp = 1.0;
  private nitro = 1.0;
  private weapon: WeaponKind = 'bat';
  private kos = 0;
  private nearMisses = 0;
  private maxSpeedKmh = 0;
  private raceTime = 0;
  private elapsed = 0;
  private lastMs = performance.now();
  private hitstopTimer = 0;
  private shakeTimer = 0;
  private attackCooldown = 0;
  private banner = '';
  private bannerTimer = 0;
  private combo = 0;
  private comboTimer = 0;
  private maxCombo = 0;
  private invuln = 0;
  private nextCheckpoint = 500;

  private keys = new Set<string>();
  private ctrl0: THREE.XRTargetRaySpace;
  private ctrl1: THREE.XRTargetRaySpace;
  private leftCtrl: THREE.XRTargetRaySpace | null = null;
  private rightCtrl: THREE.XRTargetRaySpace | null = null;
  private leftSrc: XRInputSource | null = null;
  private rightSrc: XRInputSource | null = null;
  private prevRightLocal = new THREE.Vector3();
  private prevBtnB = false;
  private prevBtnGrip = false;
  private lastMode: 'desktop' | 'vr' = 'desktop';
  private activeRefSpace: string = 'local-floor';
  private vrBaseOffsetY = 0;

  private fpsAcc = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private vrSupported = false;

  // 画质自适应
  private curDpr = 1;
  private fbScale = 1.0;
  private foveation = 0.55;
  private adaptAcc = 0;
  private adaptFrames = 0;

  private onHud: (s: HudSnapshot) => void;
  private onFinish: (st: RaceStats) => void;
  private onVrStatus: (supported: boolean, msg: string) => void;
  private onHitFlash: () => void;
  private onVrEnd?: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    cbs: {
      onHud: (s: HudSnapshot) => void;
      onFinish: (st: RaceStats) => void;
      onVrStatus: (supported: boolean, msg: string) => void;
      onHitFlash: () => void;
      onVrEnd?: () => void;
    }
  ) {
    this.onHud = cbs.onHud;
    this.onFinish = cbs.onFinish;
    this.onVrStatus = cbs.onVrStatus;
    this.onHitFlash = cbs.onHitFlash;
    this.onVrEnd = cbs.onVrEnd;

    // 可选 URL 参数：?fs=1.0 渲染分辨率倍率（Pico 4 默认原生 1.0）· ?fove=0.55 固定注视点渲染强度
    const qp = new URLSearchParams(window.location.search);
    const fsq = parseFloat(qp.get('fs') ?? '');
    if (Number.isFinite(fsq)) this.fbScale = THREE.MathUtils.clamp(fsq, 0.6, 1.4);
    const fvq = parseFloat(qp.get('fove') ?? '');
    if (Number.isFinite(fvq)) this.foveation = THREE.MathUtils.clamp(fvq, 0, 1);
    this.noEnv = qp.get('noenv') === '1';

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.xr.enabled = true;
    this.renderer.xr.setFramebufferScaleFactor(this.fbScale);
    if (typeof this.renderer.xr.setFoveation === 'function') {
      try { this.renderer.xr.setFoveation(this.foveation); } catch { /* ignore */ }
    }
    this.curDpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.renderer.setPixelRatio(this.curDpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    // 保底暖暮色背景，绝不纯黑
    this.scene.background = new THREE.Color(0x3a202c);
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.showBanner('WebGL 上下文丢失，请刷新页面', 10);
    });

    this.camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.camera.position.set(0, 1.48, -0.18);
    this.camera.rotation.x = -0.05;
    this.camera.updateProjectionMatrix();

    this.rig.rotation.order = 'YXZ';
    this.rig.add(this.camera);
    this.scene.add(this.rig);
    this.scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

    // ---- 金属撞击火星池 ----
    this.sparkMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.05, 0.05, 0.26),
      new THREE.MeshBasicMaterial({ color: 0xffffff, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
      SPARK_COUNT
    );
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < SPARK_COUNT; i++) {
      this.sparkMesh.setMatrixAt(i, this.zeroMat);
      this.sparkMesh.setColorAt(i, white);
      this.sparks.push({ active: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, maxLife: 0.4, color: new THREE.Color() });
    }
    this.scene.add(this.sparkMesh);

    // ---- 速度线（氮气 / 极速时的世界空间流动光束，InstancedMesh 1 次绘制） ----
    this.streakMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.02, 0.02, 1),
      new THREE.MeshBasicMaterial({
        color: 0xd4f1ff,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
      STREAK_COUNT
    );
    this.streakMesh.frustumCulled = false;
    this.streakMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < STREAK_COUNT; i++) {
      this.streakMesh.setMatrixAt(i, this.zeroMat);
      this.streaks.push({ active: false, rel: 0, x: 0, y: 0, len: 3 });
    }
    this.scene.add(this.streakMesh);

    // ---- 贴地软阴影（所有车辆共用一个 InstancedMesh，弥补 Pico 4 不做实时阴影的性能开销） ----
    const blobTex = makeBlobTexture();
    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMesh = new THREE.InstancedMesh(
      shadowGeo,
      new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, opacity: 0.62, depthWrite: false, toneMapped: false }),
      MAX_SHADOWS
    );
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.renderOrder = 1;
    this.shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < MAX_SHADOWS; i++) this.shadowMesh.setMatrixAt(i, this.zeroMat);
    this.scene.add(this.shadowMesh);

    // ---- 尾灯光晕（Points，所有对手 + 车辆共用 1 次绘制） ----
    this.tailGlowPos = new Float32Array(MAX_GLOWS * 3);
    for (let i = 0; i < MAX_GLOWS; i++) this.tailGlowPos[i * 3 + 1] = -999;
    const glowGeo = new THREE.BufferGeometry();
    glowGeo.setAttribute('position', new THREE.BufferAttribute(this.tailGlowPos, 3).setUsage(THREE.DynamicDrawUsage));
    const glowCols = new Float32Array(MAX_GLOWS * 3);
    const cRed = new THREE.Color(0xff3a28);
    for (let i = 0; i < MAX_GLOWS; i++) {
      glowCols[i * 3] = cRed.r;
      glowCols[i * 3 + 1] = cRed.g;
      glowCols[i * 3 + 2] = cRed.b;
    }
    glowGeo.setAttribute('color', new THREE.BufferAttribute(glowCols, 3));
    this.tailGlow = new THREE.Points(
      glowGeo,
      new THREE.PointsMaterial({
        map: makeGlowTexture('rgba(255,230,200,1)', 'rgba(255,90,50,0.55)'),
        size: 0.85,
        sizeAttenuation: true,
        vertexColors: true,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      })
    );
    this.tailGlow.frustumCulled = false;
    this.scene.add(this.tailGlow);

    // ---- 对手血条（2 个 InstancedMesh：底条 + 填充条） ----
    const hpGeo = new THREE.PlaneGeometry(1, 1);
    this.hpBg = new THREE.InstancedMesh(
      hpGeo,
      new THREE.MeshBasicMaterial({ color: 0x0a0d14, transparent: true, opacity: 0.62, depthWrite: false, toneMapped: false }),
      MAX_RIVALS
    );
    this.hpFill = new THREE.InstancedMesh(
      hpGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1, depthWrite: false, toneMapped: false }),
      MAX_RIVALS
    );
    for (const m of [this.hpBg, this.hpFill]) {
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < MAX_RIVALS; i++) {
        m.setMatrixAt(i, this.zeroMat);
        m.setColorAt(i, white);
      }
      this.scene.add(m);
    }
    this.hpBg.renderOrder = 5;
    this.hpFill.renderOrder = 6;

    this.ctrl0 = this.renderer.xr.getController(0);
    this.ctrl1 = this.renderer.xr.getController(1);
    this.rig.add(this.ctrl0, this.ctrl1);
    const bindCtrl = (c: THREE.XRTargetRaySpace) => {
      c.addEventListener('connected', (ev) => {
        const src = (ev as unknown as { data: XRInputSource }).data;
        if (src.handedness === 'left') {
          this.leftCtrl = c;
          this.leftSrc = src;
        } else {
          this.rightCtrl = c;
          this.rightSrc = src;
        }
      });
      c.addEventListener('disconnected', () => {
        if (this.leftCtrl === c) {
          this.leftCtrl = null;
          this.leftSrc = null;
        }
        if (this.rightCtrl === c) {
          this.rightCtrl = null;
          this.rightSrc = null;
        }
      });
    };
    bindCtrl(this.ctrl0);
    bindCtrl(this.ctrl1);

    this.initLighting();
    this.bindInput(canvas);
    void this.checkXr();
    this.ready = this.initAssets();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  private initLighting(): void {
    // 落日位于右侧海面上空：暖金侧逆光 + 蔚蓝天空半球补光 + 前方冷色补光
    this.scene.add(new THREE.HemisphereLight(0x9cbcff, 0x8a5a40, 0.95));
    const sun = new THREE.DirectionalLight(0xffa55c, 2.5);
    sun.position.copy(SUN_DIR).multiplyScalar(60);
    const fill = new THREE.DirectionalLight(0x8fb2ff, 0.65);
    fill.position.set(-24, 22, 30);
    this.scene.add(sun, fill);
  }

  private async initAssets(): Promise<void> {
    const loader = new THREE.TextureLoader();
    const total = 7;
    let done = 0;
    let failed = 0;
    const updateProgress = () => {
      this.onVrStatus(
        this.vrSupported,
        `正在加载高清贴图 ${done}/${total}${failed ? `（${failed} 项已降级）` : ''}...`
      );
    };
    const loadSafe = (url: string, srgb = true): Promise<THREE.Texture | null> =>
      new Promise((resolve) => {
        let settled = false;
        const finish = (tex: THREE.Texture | null, ok: boolean) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          done++;
          if (!ok) failed++;
          updateProgress();
          resolve(tex);
        };
        const timer = window.setTimeout(() => finish(null, false), 9000);
        loader.load(
          url,
          (t) => {
            if (srgb) t.colorSpace = THREE.SRGBColorSpace;
            finish(t, true);
          },
          undefined,
          () => finish(null, false)
        );
      });

    updateProgress();
    const [sky, aspA, aspN, clfA, clfN, cbA, cbN] = await Promise.all([
      loadSafe('./textures/sunset_sky_pano.jpg'),
      loadSafe('./textures/asphalt_albedo.jpg'),
      loadSafe('./textures/asphalt_normal.jpg', false),
      loadSafe('./textures/cliff_rock_albedo.jpg'),
      loadSafe('./textures/cliff_rock_normal.jpg', false),
      loadSafe('./textures/carbon_fiber_albedo.png'),
      loadSafe('./textures/carbon_fiber_normal.png', false),
    ]);
    if (this.readyDone) return;

    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    // VR 安全天空球：若全景贴图失败则保留暖暮色底色
    if (sky) {
      const skyGeo = new THREE.SphereGeometry(520, 32, 20);
      const skyMat = new THREE.MeshBasicMaterial({
        map: sky,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
      });
      this.skyDome = new THREE.Mesh(skyGeo, skyMat);
      this.skyDome.frustumCulled = false;
      this.skyDome.renderOrder = -10;
      this.scene.add(this.skyDome);

      if (!this.noEnv) {
        try {
          const prevXr = this.renderer.xr.enabled;
          const prevRt = this.renderer.getRenderTarget();
          this.renderer.xr.enabled = false;
          const skyEnv = sky.clone();
          skyEnv.mapping = THREE.EquirectangularReflectionMapping;
          skyEnv.needsUpdate = true;
          const pmrem = new THREE.PMREMGenerator(this.renderer);
          pmrem.compileEquirectangularShader();
          const envRT = pmrem.fromEquirectangular(skyEnv);
          this.envTex = envRT.texture;
          this.scene.environment = this.envTex;
          this.scene.environmentRotation.copy(SKY_ROTATION);
          pmrem.dispose();
          skyEnv.dispose();
          this.renderer.setRenderTarget(prevRt);
          this.renderer.xr.enabled = prevXr;
        } catch {
          this.scene.environment = null;
        }
      }
    }

    try {
      this.world = new CoastalHighwayWorld(
        { asphaltAlbedo: aspA, asphaltNormal: aspN, cliffAlbedo: clfA, cliffNormal: clfN },
        maxAniso
      );
      this.scene.add(this.world.group);

      if (cbA) {
        cbA.wrapS = cbA.wrapT = THREE.RepeatWrapping;
        cbA.repeat.set(4, 4);
      }
      if (cbN) {
        cbN.wrapS = cbN.wrapT = THREE.RepeatWrapping;
        cbN.repeat.set(4, 4);
      }
      this.bike = new PlayerBikeCockpit({ carbonAlbedo: cbA, carbonNormal: cbN });
      this.rig.add(this.bike.root);
    } catch (e) {
      this.onVrStatus(this.vrSupported, `场景初始化异常：${(e as Error).message}`);
      return;
    }

    this.readyDone = true;
    this.resetEntities();
    this.onVrStatus(
      this.vrSupported,
      this.vrSupported
        ? `资源就绪 (${total - failed}/${total}) · 点击上方开启 VR 骑行`
        : `资源就绪 (${total - failed}/${total}) · 未连接头显，可先用电脑试驾`
    );
  }

  private disposeGroup(g: THREE.Object3D): void {
    g.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const m of mats) {
        if (!m.userData.shared) m.dispose();
      }
    });
  }

  private resetEntities(): void {
    for (const r of this.rivals) {
      this.scene.remove(r.group);
      this.disposeGroup(r.group);
    }
    for (const t of this.traffic) {
      this.scene.remove(t.group);
      this.disposeGroup(t.group);
    }
    this.rivals = [];
    this.traffic = [];

    // 7 名暴走对手：4 名飞车党 + 2 名悍匪 + 1 名爆闪警灯交警
    const specs: Array<[RivalRider['kind'], number, number]> = [
      ['racer', 1.8, 14],
      ['racer', -2.6, 34],
      ['enforcer', 3.2, 58],
      ['racer', -1.4, 86],
      ['cop', 2.0, -12],
      ['racer', -2.8, 118],
      ['enforcer', 1.4, 150],
    ];
    specs.forEach(([k, x, d], i) => {
      const r = createRivalRider(i + 1, k, x, d);
      this.rivals.push(r);
      this.scene.add(r.group);
    });

    // 民用车辆（轿车 / SUV / 皮卡 / 厢式车）
    for (let i = 0; i < TRAFFIC_COUNT; i++) {
      const lx = [-4.9, -1.7, 1.7, 4.9][i % 4];
      const car = createTrafficCar(i, lx, 48 + i * 42);
      this.traffic.push(car);
      this.scene.add(car.group);
    }
  }

  private async checkXr(): Promise<void> {
    if (!navigator.xr) {
      this.vrSupported = false;
      this.onVrStatus(false, '未检测到 WebXR（可直接点「电脑键盘试驾」，PICO 4 打开 HTTPS 即可进 VR）');
      return;
    }
    try {
      let timedOut = false;
      const supported = await Promise.race<boolean>([
        navigator.xr.isSessionSupported('immersive-vr'),
        new Promise<boolean>((resolve) =>
          window.setTimeout(() => {
            timedOut = true;
            resolve(true);
          }, 4000)
        ),
      ]);
      this.vrSupported = supported;
      if (this.readyDone || !supported || timedOut) {
        this.onVrStatus(
          this.vrSupported,
          timedOut
            ? 'WebXR 检测超时（已放开按钮，可直接点击尝试进入）'
            : this.vrSupported
              ? '检测到 WebXR 头显！点击上方开启骑行'
              : '未连接头显（可先用电脑试驾）'
        );
      }
    } catch (e) {
      this.vrSupported = false;
      this.onVrStatus(false, `WebXR 检测异常：${(e as Error).message}`);
    }
  }

  async startVr(): Promise<boolean> {
    this.lastMode = 'vr';
    this.audio.unlock();
    if (!navigator.xr) {
      this.onVrStatus(false, '当前浏览器不支持 WebXR（请用 PICO 4 自带浏览器直接打开 HTTPS 链接）');
      return false;
    }
    if (!this.readyDone) {
      this.onVrStatus(this.vrSupported, '高清贴图仍在加载中，请稍候 1–2 秒再点击「进入 VR 骑行」');
      return false;
    }
    if (this.renderer.xr.isPresenting) {
      this.startRace();
      return true;
    }

    // 1) 逐级降级申请 immersive-vr 会话，避免某些 PICO 浏览器固件拒绝特定 optionalFeatures
    const sessionConfigs: Array<XRSessionInit | undefined> = [
      { optionalFeatures: ['local-floor'] },
      { optionalFeatures: ['local'] },
      undefined,
    ];
    let session: XRSession | null = null;
    let lastReqErr = '';
    for (const cfg of sessionConfigs) {
      try {
        session = cfg ? await navigator.xr.requestSession('immersive-vr', cfg) : await navigator.xr.requestSession('immersive-vr');
        break;
      } catch (e) {
        const err = e as Error;
        lastReqErr = `${err.name}: ${err.message}`;
        // 如果是用户主动拒绝或安全限制，无需重复重试
        if (err.name === 'SecurityError') break;
      }
    }
    if (!session) {
      this.onVrStatus(
        this.vrSupported,
        `requestSession 失败：${lastReqErr}（请关闭其它 VR 标签页、确认不在 PC/串流窗口内，且 PICO 浏览器未开启“电脑版网页”）`
      );
      return false;
    }

    // 2) 逐级尝试参考空间：local-floor -> local -> viewer（绝不留半死 session）
    const refSpaces: XRReferenceSpaceType[] = ['local-floor', 'local', 'viewer'];
    let bound = false;
    let lastBindErr = '';
    for (const ref of refSpaces) {
      try {
        this.renderer.xr.setReferenceSpaceType(ref);
        this.renderer.xr.setFramebufferScaleFactor(this.fbScale);
        await this.renderer.xr.setSession(session);
        this.activeRefSpace = ref;
        bound = true;
        break;
      } catch (e) {
        const err = e as Error;
        lastBindErr = `[${ref}] ${err.name}: ${err.message}`;
      }
    }
    if (!bound) {
      try { await session.end(); } catch { /* ignore */ }
      this.onVrStatus(this.vrSupported, `setSession 失败：${lastBindErr}`);
      return false;
    }

    if (typeof this.renderer.xr.setFoveation === 'function') {
      try { this.renderer.xr.setFoveation(this.foveation); } catch { /* ignore */ }
    }
    this.vrBaseOffsetY = this.activeRefSpace === 'local-floor' ? 0 : 1.38;
    this.startRace();
    session.addEventListener('end', () => {
      this.running = false;
      this.vrBaseOffsetY = 0;
      this.audio.setActive(false);
      this.onVrEnd?.();
    });
    return true;
  }

  startDesktop(): void {
    this.lastMode = 'desktop';
    this.audio.unlock();
    if (this.readyDone) {
      this.startRace();
      return;
    }
    void this.ready.then(() => {
      if (this.lastMode === 'desktop' && !this.running) this.startRace();
    });
  }

  /** 结算界面「再来一局」：自动沿用上一局模式（VR / 桌面） */
  restart(): void {
    if (this.lastMode === 'vr' && this.vrSupported) void this.startVr();
    else this.startDesktop();
  }

  private startRace(): void {
    this.resetEntities();
    this.playerDist = 0;
    this.playerLaneX = 1.6;
    this.steer = 0;
    this.speed = 32;
    this.hp = 1.0;
    this.nitro = 1.0;
    this.kos = 0;
    this.nearMisses = 0;
    this.maxSpeedKmh = 0;
    this.raceTime = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.maxCombo = 0;
    this.invuln = 0;
    this.nextCheckpoint = 500;
    this.attackCooldown = 0;
    this.hitstopTimer = 0;
    this.finished = false;
    this.running = true;
    this.banner = '冲过 3000m 落日终点！';
    this.bannerTimer = 2.6;
    this.bike?.setWeapon(this.weapon);
  }

  /** 调试 / 截图用：跳到指定里程并把对手布置在附近 */
  debugSetDist(d: number): void {
    this.playerDist = THREE.MathUtils.clamp(d, 0, RACE_DISTANCE - 80);
    this.playerLaneX = 1.6;
    const offs = [2.4, 6.2, -2.0, 10, -4.5, 16, 24];
    const lanes = [3.35, -1.8, 3.4, 1.7, -3.2, 1.7, -1.4];
    this.rivals.forEach((r, i) => {
      r.alive = true;
      r.hp = r.maxHp;
      r.koTimer = 0;
      r.dist = this.playerDist + offs[i % offs.length];
      r.laneX = lanes[i % lanes.length];
      r.targetLaneX = r.laneX;
      r.group.visible = true;
      r.group.rotation.set(0, 0, 0);
      r.swingState = 0;
      r.swingT = 0;
      r.swingCooldown = 3 + i;
    });
    this.traffic.forEach((c, i) => {
      c.dist = this.playerDist + 34 + i * 36;
      c.laneX = [-4.9, 4.9, -1.7, 1.7][i % 4];
      c.nearMissed = true;
    });
  }

  debugSetLane(x: number): void {
    this.playerLaneX = THREE.MathUtils.clamp(x, -5.6, 5.6);
  }

  private spawnSparks(pos: THREE.Vector3, count = 22, colorHex = 0xffd166): void {
    for (let i = 0; i < count; i++) {
      const idx = this.sparkCursor;
      const s = this.sparks[idx];
      this.sparkCursor = (this.sparkCursor + 1) % SPARK_COUNT;
      s.active = true;
      s.pos.copy(pos);
      s.vel.set((Math.random() - 0.5) * 11, 1.5 + Math.random() * 6, -3 + Math.random() * 11);
      s.maxLife = 0.25 + Math.random() * 0.35;
      s.life = s.maxLife;
      s.color.setHex(i % 3 === 0 ? 0xff7b29 : colorHex);
      this.sparkMesh.setColorAt(idx, s.color);
    }
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
  }

  private showBanner(msg: string, dur = 1.8): void {
    this.banner = msg;
    this.bannerTimer = dur;
  }

  private pulseHaptics(strength: number, ms: number): void {
    const gp = this.rightSrc?.gamepad as (Gamepad & { hapticActuators?: Array<{ pulse?: (v: number, d: number) => void }> }) | undefined;
    try { gp?.hapticActuators?.[0]?.pulse?.(strength, ms); } catch { /* ignore */ }
  }

  private resolveRivalStrike(r: RivalRider): void {
    if (!this.running || this.invuln > 0) return;
    const gap = r.dist - this.playerDist;
    const relX = r.laneX - this.playerLaneX;
    if (Math.abs(gap) > 3.4 || Math.abs(relX) > 2.75) {
      // 扑空：后撤重整
      r.targetLaneX = THREE.MathUtils.clamp(r.laneX + (relX >= 0 ? 1.4 : -1.4), -5.2, 5.2);
      return;
    }
    const dmg = r.kind === 'racer' ? 0.07 : 0.11;
    this.hp = Math.max(0, this.hp - dmg);
    this.invuln = 0.85;
    this.shakeTimer = 0.24;
    this.combo = 0;
    this.comboTimer = 0;
    this.onHitFlash();
    const sp = this._v3.set(
      this.rig.position.x + (relX > 0 ? 0.8 : -0.8),
      this.rig.position.y + 1.05,
      this.rig.position.z - 0.9
    );
    this.spawnSparks(sp, 20, 0xffb347);
    this.audio.playRivalHit();
    this.pulseHaptics(1.0, 120);
    // 被撞向远离对手的一侧
    this.playerLaneX = THREE.MathUtils.clamp(this.playerLaneX + (relX > 0 ? -0.85 : 0.85), -5.6, 5.6);
    if (r.kind !== 'racer') this.nitro = Math.max(0, this.nitro - 0.12);
    if (this.hp <= 0) {
      this.endRace(false);
      return;
    }
    this.showBanner(r.kind === 'cop' ? '警棍重击! HP 下降' : r.kind === 'enforcer' ? '悍匪重拳! HP 下降' : '遭到反击! HP 下降', 1.1);
    r.targetLaneX = THREE.MathUtils.clamp(r.laneX + (relX >= 0 ? 1.6 : -1.6), -5.2, 5.2);
    r.attackCooldown = 1.8;
  }

  private performAttack(side: 1 | -1, isKick = false): void {
    if (!this.running || this.attackCooldown > 0) return;
    const cfg = WEAPON_CFG[this.weapon];
    this.attackCooldown = isKick ? 0.5 : cfg.cd;
    if (isKick) this.bike?.triggerKick();
    else this.bike?.triggerSwing(side);
    this.audio.playSwing();

    const reachZ = isKick ? 3.9 : cfg.reachZ;
    const reachX = isKick ? 3.1 : cfg.reachX;
    // 优先命中离自己横向最近的对手
    const cands = this.rivals
      .filter((r) => r.alive)
      .sort((a, b) => Math.abs(a.laneX - this.playerLaneX) - Math.abs(b.laneX - this.playerLaneX));

    for (const r of cands) {
      const relZ = r.dist - this.playerDist;
      const relX = r.laneX - this.playerLaneX;
      if (Math.abs(relZ) > reachZ) continue;
      const sideOk = isKick
        ? relX > 0.15 && relX < reachX
        : cfg.arc
          ? Math.abs(relX) < reachX
          : side * relX > -0.65 && side * relX < reachX;
      if (!sideOk) continue;

      const counter = r.swingState === 1;
      let dmg = isKick ? 2.0 : cfg.dmg;
      if (counter) dmg *= 1.45;
      r.hp -= dmg;
      r.hitFlash = 0.18;
      r.stun = 0.55;
      if (counter) {
        r.swingState = 0;
        r.swingT = 0;
        r.swingCooldown = Math.max(r.swingCooldown, 2.2);
      }

      const pushDir = relX >= 0 ? 1 : -1;
      const knock = (isKick ? 3.0 : cfg.knock) * (this.weapon === 'fist' && !isKick ? 1.3 : 1);
      this.hitstopTimer = 0.06;
      this.shakeTimer = 0.16;
      const hitPos = this._v4.set(r.group.position.x, r.group.position.y + 1.15, r.group.position.z);
      this.spawnSparks(hitPos, 26, counter ? 0x9ff0ff : 0xffe066);
      this.audio.playHit(this.weapon === 'chain' || isKick);
      this.pulseHaptics(0.9, 90);

      if (r.hp <= 0.001) {
        r.alive = false;
        r.koTimer = 0;
        r.swingState = 0;
        this.kos++;
        this.combo++;
        this.comboTimer = 8;
        this.maxCombo = Math.max(this.maxCombo, this.combo);
        this.nitro = Math.min(1, this.nitro + 0.32);
        this.hp = Math.min(1, this.hp + 0.08);
        r.koVel.set(pushDir * (isKick ? 9 : 7), 6.8, -16);
        r.koRot.set(5 + Math.random() * 3, 4 * pushDir, pushDir * (8 + Math.random() * 3));
        this.audio.playKo();
        this.showBanner(
          counter
            ? `反击打断 + KO! (${this.kos})`
            : this.combo >= 2
              ? `连击 x${this.combo} · KO!`
              : isKick
                ? '飞踹淘汰! +NITRO'
                : `KO 击飞! (${this.kos})`,
          1.7
        );
      } else {
        r.targetLaneX = THREE.MathUtils.clamp(r.laneX + pushDir * knock, -5.3, 5.3);
        r.attackCooldown = Math.max(r.attackCooldown, 1.2);
        if (this.combo >= 1) this.comboTimer = 8;
        if (counter) this.showBanner('反击打断! 伤害加成', 1.1);
        else if (this.combo >= 1) this.showBanner(`${isKick ? '重踹命中!' : '暴击命中!'} · 连击 x${this.combo}`, 0.95);
        else this.showBanner(isKick ? '重踹命中!' : this.weapon === 'chain' ? '铁链横扫!' : '暴击命中!', 0.9);
      }
      if (this.weapon === 'fist' && !isKick) this.nitro = Math.min(1, this.nitro + 0.05);
      if (!cfg.arc) break;
    }
  }

  private endRace(finished: boolean): void {
    this.running = false;
    this.finished = finished;
    this.audio.setActive(false);
    if (finished) this.audio.playFinish();
    const ahead = this.rivals.filter((r) => r.alive && r.dist > this.playerDist).length;
    const place = ahead + 1;
    const score = Math.round(
      (finished ? (9 - place) * 1200 : 0) + this.kos * 800 + this.maxCombo * 350 + this.nearMisses * 250 + this.maxSpeedKmh * 10
    );
    this.onFinish({
      place,
      timeSec: Math.round(this.raceTime),
      kos: this.kos,
      nearMisses: this.nearMisses,
      maxSpeed: Math.round(this.maxSpeedKmh),
      score,
      finished,
      maxCombo: this.maxCombo,
    });
  }

  private bindInput(canvas: HTMLCanvasElement): void {
    window.addEventListener('resize', () => {
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
      this.camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
      this.camera.updateProjectionMatrix();
    });
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (!this.running) return;
      if (e.code === 'Digit1') { this.weapon = 'bat'; this.bike?.setWeapon('bat'); }
      else if (e.code === 'Digit2') { this.weapon = 'chain'; this.bike?.setWeapon('chain'); }
      else if (e.code === 'Digit3') { this.weapon = 'fist'; this.bike?.setWeapon('fist'); }
      else if (e.code === 'KeyQ') this.performAttack(-1, false);
      else if (e.code === 'KeyE') this.performAttack(1, false);
      else if (e.code === 'Space') { e.preventDefault(); this.performAttack(1, true); }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    canvas.addEventListener('mousedown', (e) => {
      if (!this.running || this.renderer.xr.isPresenting) return;
      this.audio.unlock();
      if (e.button === 0) this.performAttack(1, false);
      if (e.button === 2) this.performAttack(-1, false);
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private adaptQuality(realDt: number): void {
    this.adaptAcc += realDt;
    this.adaptFrames++;
    if (this.adaptAcc < 1.6) return;
    const fps = this.adaptFrames / this.adaptAcc;
    this.adaptAcc = 0;
    this.adaptFrames = 0;
    if (this.renderer.xr.isPresenting) {
      // PICO 4 浏览器某些版本在运行期动态改 fixedFoveation 易触发层闪烁/黑屏，因此仅在进会话时设置一次
      return;
    } else {
      // 桌面：动态分辨率
      const cap = Math.min(window.devicePixelRatio || 1, 1.5);
      if (fps < 50 && this.curDpr > 0.72) {
        this.curDpr = Math.max(0.72, this.curDpr - 0.14);
        this.renderer.setPixelRatio(this.curDpr);
      } else if (fps > 58 && this.curDpr < cap) {
        this.curDpr = Math.min(cap, this.curDpr + 0.1);
        this.renderer.setPixelRatio(this.curDpr);
      }
    }
  }

  private tick(): void {
    const now = performance.now();
    const realDt = Math.min(0.05, (now - this.lastMs) / 1000);
    this.lastMs = now;
    this.elapsed += realDt;

    this.fpsAcc += realDt;
    this.fpsFrames++;
    if (this.fpsAcc >= 0.4) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAcc);
      this.fpsAcc = 0;
      this.fpsFrames = 0;
    }
    this.adaptQuality(realDt);

    if (this.bannerTimer > 0) {
      this.bannerTimer -= realDt;
      if (this.bannerTimer <= 0) this.banner = '';
    }
    if (this.attackCooldown > 0) this.attackCooldown -= realDt;
    if (this.comboTimer > 0) {
      this.comboTimer -= realDt;
      if (this.comboTimer <= 0) this.combo = 0;
    }
    if (this.invuln > 0) this.invuln -= realDt;

    // 击中顿帧 Hitstop
    let dt = realDt;
    if (this.hitstopTimer > 0) {
      this.hitstopTimer -= realDt;
      dt = realDt * 0.12;
    }

    if (!this.world || !this.bike) {
      this.renderer.render(this.scene, this.camera);
      return;
    }

    let throttle = 0.68;
    let nitroOn = false;
    let steerInput = 0;
    const isVr = this.renderer.xr.isPresenting;

    if (this.running) {
      if (isVr) {
        const lgp = this.leftSrc?.gamepad;
        const rgp = this.rightSrc?.gamepad;
        const ax = lgp ? (lgp.axes.length > 2 ? lgp.axes[2] ?? 0 : lgp.axes[0] ?? 0) : 0;
        steerInput = -ax;
        nitroOn = Boolean(lgp?.buttons[0]?.pressed && this.nitro > 0.04);
        throttle = rgp?.buttons[0]?.pressed ? 1.0 : 0.74;
        // B/Y 切武器
        const btnB = Boolean(rgp?.buttons[5]?.pressed);
        if (btnB && !this.prevBtnB) {
          const order: WeaponKind[] = ['bat', 'chain', 'fist'];
          this.weapon = order[(order.indexOf(this.weapon) + 1) % 3];
          this.bike.setWeapon(this.weapon);
        }
        this.prevBtnB = btnB;
        // 右握把（Grip）飞踹
        const btnGrip = Boolean(rgp?.buttons[1]?.pressed);
        if (btnGrip && !this.prevBtnGrip) this.performAttack(1, true);
        this.prevBtnGrip = btnGrip;

        // 右手柄在头显空间内自由猛挥 → 自动攻击（用 rig 本地坐标，避免前进速度误触发）
        const rc = this.rightCtrl ?? this.ctrl1;
        if (this.rightCtrl) {
          const local = this._v1.copy(rc.position);
          const speed = local.distanceTo(this.prevRightLocal) / Math.max(0.008, realDt);
          if (speed > 2.2 && local.lengthSq() > 0.01) {
            this.performAttack(local.x >= 0 ? 1 : -1, false);
          }
          this.prevRightLocal.copy(local);
        }
      } else {
        if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) steerInput += 1;
        if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) steerInput -= 1;
        if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) throttle = 1.0;
        else if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) throttle = 0.25;
        nitroOn = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) && this.nitro > 0.04;
      }

      // 氮气与速度（m/s → km/h ×3.6）
      if (nitroOn) {
        this.nitro = Math.max(0, this.nitro - dt * 0.26);
        if (this.nitro <= 0.001) nitroOn = false;
      } else {
        this.nitro = Math.min(1, this.nitro + dt * 0.06);
      }
      const targetSpeed = (22 + throttle * 30) * (nitroOn ? 1.42 : 1.0);
      this.speed = THREE.MathUtils.lerp(this.speed, targetSpeed, Math.min(1, dt * 2.2));
      const speedKmh = this.speed * 3.6;
      this.maxSpeedKmh = Math.max(this.maxSpeedKmh, speedKmh);

      this.steer = THREE.MathUtils.lerp(this.steer, steerInput, Math.min(1, dt * 7.5));
      this.playerLaneX = THREE.MathUtils.clamp(this.playerLaneX - this.steer * 10.5 * dt, -5.6, 5.6);
      this.playerDist += this.speed * dt;
      this.raceTime += dt;

      // 检查点奖励
      if (this.playerDist >= this.nextCheckpoint && this.nextCheckpoint < RACE_DISTANCE) {
        this.nitro = Math.min(1, this.nitro + 0.14);
        this.audio.playCheckpoint();
        this.showBanner(`${this.nextCheckpoint} m 检查点! +NITRO`, 1.25);
        this.nextCheckpoint += 500;
      }
      if (this.playerDist >= RACE_DISTANCE) {
        this.playerDist = RACE_DISTANCE;
        this.endRace(true);
      }
      this.audio.update(speedKmh, nitroOn);
    } else {
      // 菜单背景：沿黄金海岸缓慢巡航展示
      this.steer = THREE.MathUtils.lerp(this.steer, 0, Math.min(1, realDt * 3));
      this.playerDist += 18 * realDt;
      if (this.playerDist > RACE_DISTANCE + 4) this.playerDist = 0;
    }

    const speedKmh = this.speed * 3.6;
    const dPlayer = this.playerDist;
    const yaw = getRoadYaw(dPlayer);
    const pitch = getRoadPitch(dPlayer);
    placeOnRoad(dPlayer, this.playerLaneX, this._v1, 0);
    this.rig.position.copy(this._v1);
    if (isVr) this.rig.position.y += this.vrBaseOffsetY;
    const lean = this.steer * (isVr ? 0.08 : 0.19);
    this.rig.rotation.set(pitch, yaw, 0, 'YXZ');

    // 玩家车身 & 相机（桌面）；当参考空间降级为 local/viewer 时把车模下移至胸腹前方
    this.bike.root.position.y = isVr ? -this.vrBaseOffsetY : 0;
    this.bike.root.rotation.z = lean * 1.4;
    this.bike.update(realDt, -this.steer, this.elapsed, this.running ? speedKmh : 118);
    if (!isVr) {
      const shake = this.shakeTimer > 0 ? (Math.random() - 0.5) * 0.09 : 0;
      if (this.shakeTimer > 0) this.shakeTimer -= realDt;
      this.camera.position.set(shake - this.steer * 0.045, 1.48 + shake * 0.5, -0.18);
      this.camera.rotation.z = lean * 0.45;
      this.camera.rotation.x = -0.05;
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, nitroOn ? 80 : 68, Math.min(1, realDt * 6));
      this.camera.updateProjectionMatrix();
    }

    // ================= 对手更新（AI / 蓄力挥击 / 击飞翻滚 / 血条） =================
    const camQ = this.camera.getWorldQuaternion(this._q1);
    const camRight = this._v2.set(1, 0, 0).applyQuaternion(camQ);
    const camFwd = this._v5.set(0, 0, -1).applyQuaternion(camQ);
    const glowPos = this.tailGlowPos;
    let glowIdx = 0;

    for (let ri = 0; ri < this.rivals.length; ri++) {
      const r = this.rivals[ri];
      if (r.hitFlash > 0) r.hitFlash -= dt;

      if (!r.alive) {
        r.koTimer += dt;
        if (r.koTimer < 2.6) {
          r.koVel.y -= 15 * dt;
          r.group.position.addScaledVector(r.koVel, dt);
          r.group.rotation.x += r.koRot.x * dt;
          r.group.rotation.y += r.koRot.y * dt;
          r.group.rotation.z += r.koRot.z * dt;
          r.armPivot.rotation.set(0.6, 0, 0.9);
          r.paintMat.emissiveIntensity = Math.max(0, r.paintMat.emissiveIntensity - realDt * 2.5);
        } else if (r.group.visible) {
          r.group.visible = false;
        }
        this.shadowMesh.setMatrixAt(ri, this.zeroMat);
        this.hpBg.setMatrixAt(ri, this.zeroMat);
        this.hpFill.setMatrixAt(ri, this.zeroMat);
        continue;
      }

      r.swingCooldown -= dt;
      r.attackCooldown -= dt;
      if (r.stun > 0) r.stun -= dt;

      if (this.running) {
        const gap0 = r.dist - dPlayer;
        // 平滑橡皮筋：始终把对手拉回各自偏好的“贴身肉搏”距离区间（加速上限更高，减速更缓和）
        const err = r.preferGap - gap0;
        let desired = this.speed + THREE.MathUtils.clamp(err * 1.0, -11, 22);
        // 蓄力/挥击时加速贴到玩家侧前方（gap ≈ +0.9m）再动手
        if (r.swingState !== 0) desired = this.speed + THREE.MathUtils.clamp((0.9 - gap0) * 2.0, -9, 16);
        if (!Number.isFinite(desired)) desired = r.speed;
        r.dist = Math.min(RACE_DISTANCE + 6, Math.max(0, r.dist + desired * dt));

        const gap = r.dist - dPlayer;
        const relX = r.laneX - this.playerLaneX;

        if (r.stun <= 0 && r.swingState === 0) {
          // 并排靠近挑衅
          if (Math.abs(gap) < 6 && r.attackCooldown <= 0) {
            const side = this.playerLaneX + (Math.random() > 0.5 ? 1.82 : -1.82);
            r.targetLaneX = THREE.MathUtils.clamp(side, -5.0, 5.0);
            r.attackCooldown = 2.6 + Math.random() * 2.2;
          }
          // 贴身蓄力挥击（有 0.52s 前摇，可抢先打断）
          if (
            r.swingCooldown <= 0 &&
            Math.abs(gap) < 2.7 &&
            Math.abs(relX) > 0.7 &&
            Math.abs(relX) < 2.4 &&
            dPlayer < RACE_DISTANCE - 15
          ) {
            r.swingState = 1;
            r.swingT = 0;
            r.swingSide = relX > 0 ? -1 : 1;
            r.targetLaneX = THREE.MathUtils.clamp(this.playerLaneX + (relX > 0 ? 1.78 : -1.78), -5.2, 5.2);
            r.swingCooldown = 3.4 + Math.random() * 2.4;
          }
        }
        if (r.swingState === 1) {
          r.swingT += dt;
          r.targetLaneX = THREE.MathUtils.clamp(this.playerLaneX + (r.swingSide === -1 ? 1.78 : -1.78), -5.2, 5.2);
          if (r.swingT >= RIVAL_TELEGRAPH) {
            r.swingState = 2;
            r.swingT = 0;
            this.resolveRivalStrike(r);
            if (!this.running) break;
          }
        } else if (r.swingState === 2) {
          r.swingT += dt;
          if (r.swingT >= 0.3) {
            r.swingState = 0;
            r.swingT = 0;
          }
        }
        r.laneX = THREE.MathUtils.lerp(r.laneX, r.targetLaneX, Math.min(1, dt * (r.swingState === 1 ? 4.4 : 1.7)));
      } else {
        // 菜单巡航：对手匀速伴跑
        r.dist = Math.min(RACE_DISTANCE + 6, r.dist + 18 * realDt);
        r.laneX = THREE.MathUtils.lerp(r.laneX, r.targetLaneX, Math.min(1, dt * 1.7));
      }

      // 位置 / 姿态
      const rd = r.dist;
      const rYaw = getRoadYaw(rd);
      const rPitch = getRoadPitch(rd);
      placeOnRoad(rd, r.laneX, this._v3, 0);
      r.group.position.copy(this._v3);
      const leanToPlayer = r.swingState === 1 ? -r.swingSide * 0.13 : 0;
      const hitWobble = r.hitFlash > 0 ? Math.sin(r.hitFlash * 70) * 0.14 : 0;
      r.group.rotation.set(rPitch, rYaw, -(r.targetLaneX - r.laneX) * 0.15 + leanToPlayer + hitWobble);
      r.group.visible = Math.abs(rd - dPlayer) < 260;

      // 手臂动画 / 漆面警示闪光
      const pivot = r.armPivot;
      const sx = r.swingSide;
      pivot.position.x = 0.2 * sx;
      pivot.scale.x = sx;
      if (r.swingState === 1) {
        const k = Math.min(1, r.swingT / RIVAL_TELEGRAPH);
        const e = 1 - Math.pow(1 - k, 2);
        pivot.rotation.set(-0.35 * e, 0, THREE.MathUtils.lerp(-1.25, 0.6, e));
        r.paintMat.emissiveIntensity = 0.2 + 0.32 * (0.5 + 0.5 * Math.sin(this.elapsed * 30));
      } else if (r.swingState === 2) {
        const k = Math.min(1, r.swingT / 0.3);
        pivot.rotation.set(THREE.MathUtils.lerp(-0.35, 0.8, k), 0, THREE.MathUtils.lerp(0.6, -0.95, k));
        r.paintMat.emissiveIntensity = 0.36 * (1 - k);
      } else {
        pivot.rotation.set(0.15, 0, -1.25 + Math.max(0, r.stun) * 0.4);
        r.paintMat.emissiveIntensity =
          r.hitFlash > 0 ? (r.hitFlash / 0.18) * 1.5 : Math.max(0, r.paintMat.emissiveIntensity - realDt * 4);
      }

      if (r.strobeRed && r.strobeBlue) {
        const blink = Math.sin(this.elapsed * 16) > 0;
        r.strobeRed.visible = blink;
        r.strobeBlue.visible = !blink;
      }

      // 贴地软阴影（太阳在右侧，影子偏左拉长）
      this._e1.set(0, rYaw, 0);
      this._q2.setFromEuler(this._e1);
      this._s1.set(1.35, 1, 2.7);
      this._v4.set(r.group.position.x - 0.34, r.group.position.y + 0.035, r.group.position.z);
      this._m1.compose(this._v4, this._q2, this._s1);
      this.shadowMesh.setMatrixAt(ri, this._m1);

      // 尾灯光晕
      if (glowIdx < MAX_GLOWS) {
        glowPos[glowIdx * 3] = r.group.position.x + 0.9 * Math.sin(rYaw);
        glowPos[glowIdx * 3 + 1] = r.group.position.y + 1.04;
        glowPos[glowIdx * 3 + 2] = r.group.position.z + 0.9 * Math.cos(rYaw);
        glowIdx++;
      }

      // 血条（受损或蓄力时显示，面向摄像机）
      const relD = rd - dPlayer;
      const showBar = (r.hp < r.maxHp - 0.01 || r.swingState === 1) && relD > -14 && relD < 55;
      if (showBar) {
        const frac = Math.max(0.02, Math.min(1, r.hp / r.maxHp));
        const w = 0.98;
        const h = 0.105;
        const cx = r.group.position.x;
        const cy = r.group.position.y + 2.22;
        const cz = r.group.position.z;
        this._s1.set(w, h, 1);
        this._v4.set(cx, cy, cz);
        this._m1.compose(this._v4, camQ, this._s1);
        this.hpBg.setMatrixAt(ri, this._m1);
        // 填充条：靠左对齐
        const fx = cx - camRight.x * (w * 0.5) * (1 - frac) + camFwd.x * 0.05;
        const fy = cy - camRight.y * (w * 0.5) * (1 - frac) + camFwd.y * 0.05;
        const fz = cz - camRight.z * (w * 0.5) * (1 - frac) + camFwd.z * 0.05;
        this._s1.set(w * frac, h * 0.62, 1);
        this._v4.set(fx, fy, fz);
        this._m1.compose(this._v4, camQ, this._s1);
        this.hpFill.setMatrixAt(ri, this._m1);
        // 头顶提示色：蓄力橙黄、受损红色
        this._c1.setHex(r.swingState === 1 ? 0xffc24d : 0xff4d4d);
        this.hpFill.setColorAt(ri, this._c1);
      } else {
        this.hpBg.setMatrixAt(ri, this.zeroMat);
        this.hpFill.setMatrixAt(ri, this.zeroMat);
      }
    }
    void camQ;

    // ================= 民用车辆更新 =================
    for (let ci = 0; ci < this.traffic.length; ci++) {
      const car = this.traffic[ci];
      car.dist += car.speed * dt;
      const relD = car.dist - dPlayer;
      if (relD < -26 || relD > 330) {
        car.dist = dPlayer + 195 + Math.random() * 85;
        car.laneX = [-4.9, -1.7, 1.7, 4.9][Math.floor(Math.random() * 4)];
        car.nearMissed = false;
      }
      const cd = car.dist;
      const cYaw = getRoadYaw(cd);
      const cPitch = getRoadPitch(cd);
      placeOnRoad(cd, car.laneX, this._v3, 0);
      car.group.position.copy(this._v3);
      car.group.rotation.set(cPitch, cYaw, 0);

      // 阴影
      this._e1.set(0, cYaw, 0);
      this._q2.setFromEuler(this._e1);
      this._s1.set(car.width * 1.2, 1, car.length * 0.96);
      this._v4.set(car.group.position.x - 0.45, car.group.position.y + 0.035, car.group.position.z);
      this._m1.compose(this._v4, this._q2, this._s1);
      this.shadowMesh.setMatrixAt(this.rivals.length + ci, this._m1);

      // 尾灯光晕
      if (glowIdx < MAX_GLOWS) {
        const tz = car.length * 0.5 + 0.08;
        glowPos[glowIdx * 3] = car.group.position.x + tz * Math.sin(cYaw);
        glowPos[glowIdx * 3 + 1] = car.group.position.y + 0.82;
        glowPos[glowIdx * 3 + 2] = car.group.position.z + tz * Math.cos(cYaw);
        glowIdx++;
      }

      // 追尾碰撞 / 擦身而过
      const relNow = car.dist - dPlayer;
      if (this.running && Math.abs(relNow) < car.length * 0.5 + 0.75) {
        const dx = Math.abs(car.laneX - this.playerLaneX);
        const minDx = car.width * 0.5 + 0.42;
        if (dx < minDx) {
          car.nearMissed = true;
          this.playerLaneX = THREE.MathUtils.clamp(
            this.playerLaneX + (this.playerLaneX >= car.laneX ? 1.6 : -1.6),
            -5.6,
            5.6
          );
          this.hp = Math.max(0, this.hp - 0.16);
          this.speed = Math.max(20, this.speed * 0.66);
          this.shakeTimer = 0.28;
          this.combo = 0;
          this.comboTimer = 0;
          this.spawnSparks(this._v4.set(this.rig.position.x, this.rig.position.y + 0.85, this.rig.position.z - 1.6), 22, 0xffd166);
          this.audio.playCrash();
          this.pulseHaptics(1.0, 140);
          this.onHitFlash();
          this.showBanner('擦撞弹开! HP -16', 1.2);
          if (this.hp <= 0) {
            this.endRace(false);
            break;
          }
        } else if (dx < minDx + 1.02 && !car.nearMissed) {
          car.nearMissed = true;
          this.nearMisses++;
          this.nitro = Math.min(1, this.nitro + 0.18);
          this.audio.playNearMiss();
          this.showBanner('擦身而过! +NITRO', 1.1);
        }
      }
    }

    // 玩家阴影（最后一个实例）
    {
      const e = this._e1.set(0, yaw + Math.PI, 0);
      this._q2.setFromEuler(e);
      this._s1.set(0.9, 1, 2.5);
      this._v4.set(this.rig.position.x - 0.4, this.rig.position.y + 0.035, this.rig.position.z + 0.35);
      this._m1.compose(this._v4, this._q2, this._s1);
      this.shadowMesh.setMatrixAt(MAX_SHADOWS - 1, this._m1);
    }
    this.shadowMesh.instanceMatrix.needsUpdate = true;
    this.hpBg.instanceMatrix.needsUpdate = true;
    this.hpFill.instanceMatrix.needsUpdate = true;
    if (this.hpFill.instanceColor) this.hpFill.instanceColor.needsUpdate = true;

    // 尾灯光晕数据写入
    for (let i = glowIdx; i < MAX_GLOWS; i++) glowPos[i * 3 + 1] = -999;
    (this.tailGlow.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    // ================= 火星粒子 =================
    let sDirty = false;
    for (let i = 0; i < SPARK_COUNT; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      sDirty = true;
      s.life -= realDt;
      if (s.life <= 0) {
        s.active = false;
        this.sparkMesh.setMatrixAt(i, this.zeroMat);
        continue;
      }
      s.vel.y -= 18 * realDt;
      s.pos.addScaledVector(s.vel, realDt);
      this.dummy.position.copy(s.pos);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(Math.max(0.1, s.life / s.maxLife));
      this.dummy.updateMatrix();
      this.sparkMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (sDirty) this.sparkMesh.instanceMatrix.needsUpdate = true;

    // ================= 速度线（氮气 / 极速） =================
    const wantStreaks = this.running && (nitroOn || speedKmh > 205);
    const streakTarget = wantStreaks ? (nitroOn ? 50 : 16) : 0;
    let streakActive = 0;
    for (const st of this.streaks) if (st.active) streakActive++;
    let spawnTries = 0;
    while (streakActive < streakTarget && spawnTries < 8) {
      spawnTries++;
      const st = this.streaks.find((x) => !x.active);
      if (!st) break;
      st.active = true;
      st.rel = 26 + Math.random() * 58;
      st.x = this.playerLaneX * 0.35 + (Math.random() - 0.5) * 17;
      st.y = 0.35 + Math.random() * 3.9;
      st.len = 2.2 + Math.random() * 3.2 + (nitroOn ? 1.8 : 0);
      streakActive++;
    }
    const streakRate = this.speed * 1.7 + 28;
    let streakDirty = false;
    for (let i = 0; i < STREAK_COUNT; i++) {
      const st = this.streaks[i];
      if (!st.active) continue;
      streakDirty = true;
      st.rel -= streakRate * realDt;
      if (st.rel < 1.2 || !wantStreaks) {
        st.active = false;
        this.streakMesh.setMatrixAt(i, this.zeroMat);
        continue;
      }
      const wd = dPlayer + st.rel;
      const sy = getRoadYaw(wd);
      placeOnRoad(wd, st.x, this._v4, 0);
      this._v4.y = getRoadY(wd) + st.y;
      this._e1.set(0, sy, 0);
      this._q2.setFromEuler(this._e1);
      this._s1.set(1, 1, st.len);
      this._m1.compose(this._v4, this._q2, this._s1);
      this.streakMesh.setMatrixAt(i, this._m1);
    }
    if (streakDirty) this.streakMesh.instanceMatrix.needsUpdate = true;

    // 世界动态（海面时间 / 灯塔光束 / 终点拱门显隐）+ 天空球跟随玩家永不穿出
    if (this.skyDome) this.skyDome.position.copy(this.rig.position);
    this.world.update(dPlayer, this.elapsed);

    // 仪表盘（含排名 / 里程 / KO / 连击）
    const ahead = this.rivals.filter((r) => r.alive && r.dist > dPlayer).length;
    const place = this.running ? ahead + 1 : 0;
    this.bike.updateDash(this.running ? speedKmh : 118, this.running ? this.nitro : 0.85, this.running ? this.hp : 1.0, {
      place,
      total: this.rivals.length + 1,
      dist: Math.min(RACE_DISTANCE, Math.round(dPlayer)),
      kos: this.kos,
      combo: this.combo,
    });

    try {
      this.renderer.render(this.scene, this.camera);
    } catch (err) {
      // 若 PMREM 环境贴图在某款移动 WebGL 驱动上异常，自动降级剔除环境贴图保画面！
      if (this.scene.environment) {
        this.scene.environment = null;
        this.showBanner('已切换 VR 兼容渲染模式', 3);
      } else {
        this.showBanner(`渲染异常：${(err as Error).message}`, 5);
      }
    }

    this.onHud({
      place: place || 8,
      dist: Math.min(RACE_DISTANCE, Math.round(dPlayer)),
      speedKmh: Math.round(speedKmh),
      hp: this.hp,
      nitro: this.nitro,
      kos: this.kos,
      nearMisses: this.nearMisses,
      weapon: this.weapon,
      banner: this.banner,
      fps: this.currentFps,
      dc: this.renderer.info.render.calls,
      nitroOn,
      combo: this.combo,
      timeSec: this.raceTime,
    });
  }
}
