import './style.css';
import { RoadRashEngine } from './game/gameEngine';
import { RACE_DISTANCE } from './game/world';
import type { RaceStats, WeaponKind } from './game/types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('game-canvas');
const menuOverlay = $<HTMLDivElement>('menu-overlay');
const resultOverlay = $<HTMLDivElement>('result-overlay');
const hud = $<HTMLDivElement>('hud');
const speedLines = $<HTMLDivElement>('speed-lines');
const hitFlash = $<HTMLDivElement>('hit-flash');

const hudPos = $<HTMLSpanElement>('hud-pos');
const hudDist = $<HTMLDivElement>('hud-dist');
const distFill = $<HTMLDivElement>('dist-fill');
const hudBanner = $<HTMLDivElement>('hud-banner');
const hudKo = $<HTMLElement>('hud-ko');
const hudNear = $<HTMLElement>('hud-near');
const hudFps = $<HTMLSpanElement>('hud-fps');
const hudDc = $<HTMLSpanElement>('hud-dc');
const hpFill = $<HTMLDivElement>('hp-fill');
const nitroFill = $<HTMLDivElement>('nitro-fill');
const hudSpeed = $<HTMLDivElement>('hud-speed');
const hudCombo = $<HTMLDivElement>('hud-combo');
const hudComboX = $<HTMLElement>('hud-combo-x');

const btnVr = $<HTMLButtonElement>('btn-vr');
const btnDesktop = $<HTMLButtonElement>('btn-desktop');
const btnReplay = $<HTMLButtonElement>('btn-replay');
const btnMenu = $<HTMLButtonElement>('btn-menu');
const vrTip = $<HTMLDivElement>('vr-tip');
const weaponEls = Array.from(document.querySelectorAll<HTMLSpanElement>('#weapon-row .wp'));

// 全局错误捕获：任何 JS 异常或未处理 Promise 错误直接展示在菜单提示栏，绝不静默卡死
window.addEventListener('error', (ev) => {
  vrTip.textContent = `脚本异常：${ev.message || '未知错误'}`;
});
window.addEventListener('unhandledrejection', (ev) => {
  const msg = ev.reason instanceof Error ? ev.reason.message : String(ev.reason);
  vrTip.textContent = `异步异常：${msg}`;
});

function setText(el: HTMLElement, t: string): void {
  if (el.textContent !== t) el.textContent = t;
}

let hitFlashTimer = 0;
let lastBanner = '';
let lastWeapon: WeaponKind | '' = '';
let lastSpeedLines = false;
let lastCombo = -1;
let lastHp = 1;

function gradeOf(st: RaceStats): string {
  if (!st.finished) return 'D';
  if (st.score >= 15000) return 'S';
  if (st.score >= 11000) return 'A';
  if (st.score >= 7500) return 'B';
  return 'C';
}

const engine = new RoadRashEngine(canvas, {
  onHud: (s) => {
    setText(hudPos, String(s.place));
    setText(hudDist, `${s.dist} / ${RACE_DISTANCE} m`);
    const pct = `${Math.round((s.dist / RACE_DISTANCE) * 100)}%`;
    if (distFill.style.width !== pct) distFill.style.width = pct;
    setText(hudKo, String(s.kos));
    setText(hudNear, String(s.nearMisses));
    const fpsTxt = `${s.fps} FPS`;
    if (hudFps.textContent !== fpsTxt) hudFps.textContent = fpsTxt;
    const dcTxt = `${s.dc} DC`;
    if (hudDc.textContent !== dcTxt) hudDc.textContent = dcTxt;
    const hpW = `${Math.round(s.hp * 100)}%`;
    if (hpFill.style.width !== hpW) hpFill.style.width = hpW;
    const nW = `${Math.round(s.nitro * 100)}%`;
    if (nitroFill.style.width !== nW) nitroFill.style.width = nW;
    setText(hudSpeed, String(s.speedKmh));

    if (s.nitroOn !== lastSpeedLines) {
      lastSpeedLines = s.nitroOn;
      speedLines.hidden = !s.nitroOn;
    }
    if (s.banner !== lastBanner) {
      lastBanner = s.banner;
      if (s.banner) {
        hudBanner.hidden = false;
        hudBanner.textContent = s.banner;
        // 重触发入场动画
        hudBanner.style.animation = 'none';
        void hudBanner.offsetWidth;
        hudBanner.style.animation = '';
      } else {
        hudBanner.hidden = true;
      }
    }
    if (s.combo !== lastCombo) {
      lastCombo = s.combo;
      hudCombo.hidden = s.combo < 2;
      setText(hudComboX, `x${s.combo}`);
    }
    if (s.weapon !== lastWeapon) {
      lastWeapon = s.weapon;
      for (const el of weaponEls) el.classList.toggle('active', el.dataset.w === s.weapon);
    }
    if (s.hp < lastHp - 0.001) {
      // 血量下降时血条闪一下
      hpFill.classList.remove('hit');
      void hpFill.offsetWidth;
      hpFill.classList.add('hit');
    }
    lastHp = s.hp;
  },
  onFinish: (st: RaceStats) => {
    hud.hidden = true;
    speedLines.hidden = true;
    resultOverlay.hidden = false;
    const grade = gradeOf(st);
    $('res-eyebrow').textContent = st.finished ? `冲过终点线 · 综合评级 ${grade}` : '战车损毁 · 遗憾退赛';
    $('res-title').textContent = st.finished ? `第 ${st.place} 名！` : '遗憾退赛';
    $('res-grid').innerHTML = `
      <div class="res-cell"><div class="k">总得分</div><div class="v">${st.score.toLocaleString()}</div></div>
      <div class="res-cell"><div class="k">击飞对手 (KO)</div><div class="v">${st.kos}</div></div>
      <div class="res-cell"><div class="k">最高连击</div><div class="v">${st.maxCombo >= 2 ? 'x' + st.maxCombo : '—'}</div></div>
      <div class="res-cell"><div class="k">擦身而过</div><div class="v">${st.nearMisses}</div></div>
      <div class="res-cell"><div class="k">极速</div><div class="v">${st.maxSpeed} km/h</div></div>
      <div class="res-cell"><div class="k">用时</div><div class="v">${st.timeSec}s</div></div>
    `;
  },
  onVrStatus: (supported, msg) => {
    vrTip.textContent = msg;
    btnVr.disabled = !supported;
  },
  onHitFlash: () => {
    hitFlash.hidden = false;
    window.clearTimeout(hitFlashTimer);
    hitFlashTimer = window.setTimeout(() => { hitFlash.hidden = true; }, 200);
  },
  onVrEnd: () => {
    resultOverlay.hidden = true;
    hud.hidden = true;
    speedLines.hidden = true;
    hitFlash.hidden = true;
    menuOverlay.hidden = false;
  },
});

btnVr.addEventListener('click', () => {
  void engine.startVr().then((ok) => {
    if (ok) {
      menuOverlay.hidden = true;
      resultOverlay.hidden = true;
      hud.hidden = false;
    }
  });
});

btnDesktop.addEventListener('click', () => {
  menuOverlay.hidden = true;
  resultOverlay.hidden = true;
  hud.hidden = false;
  engine.startDesktop();
});

btnReplay.addEventListener('click', () => {
  resultOverlay.hidden = true;
  hud.hidden = false;
  engine.restart();
});

btnMenu.addEventListener('click', () => {
  resultOverlay.hidden = true;
  hud.hidden = true;
  menuOverlay.hidden = false;
});

// 开发模式暴露引擎，方便调试 / 截图定位
if (import.meta.env.DEV) {
  (window as unknown as { __rr?: RoadRashEngine }).__rr = engine;
}
