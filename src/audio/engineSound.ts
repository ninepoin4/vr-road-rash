/** 程序化暴力摩托音效引擎：真实转速爬升咆哮、氮气啸叫、疾风、金属打击、多普勒擦身、警笛 */
export class EngineAudio {
  private ctx: AudioContext | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private engOsc1: OscillatorNode | null = null;
  private engOsc2: OscillatorNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private engGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private nitroGain: GainNode | null = null;
  private unlocked = false;

  unlock(): void {
    if (this.unlocked) {
      if (this.ctx?.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    this.ctx = new AudioCtx();

    const len = this.ctx.sampleRate * 2;
    this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // 重型双缸摩托引擎持续合成
    this.engOsc1 = this.ctx.createOscillator();
    this.engOsc2 = this.ctx.createOscillator();
    this.engOsc1.type = 'sawtooth';
    this.engOsc2.type = 'square';
    this.engOsc1.frequency.value = 54;
    this.engOsc2.frequency.value = 108;

    this.engFilter = this.ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.frequency.value = 260;
    this.engFilter.Q.value = 3.2;

    this.engGain = this.ctx.createGain();
    this.engGain.gain.value = 0.0;

    this.engOsc1.connect(this.engFilter);
    this.engOsc2.connect(this.engFilter);
    this.engFilter.connect(this.engGain);
    this.engGain.connect(this.ctx.destination);
    this.engOsc1.start();
    this.engOsc2.start();

    // 疾风噪音层
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.noiseBuf;
    windSrc.loop = true;
    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 420;
    this.windFilter.Q.value = 0.8;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.ctx.destination);
    windSrc.start();

    // 氮气火焰啸叫层
    const nitroSrc = this.ctx.createBufferSource();
    nitroSrc.buffer = this.noiseBuf;
    nitroSrc.loop = true;
    const nFilter = this.ctx.createBiquadFilter();
    nFilter.type = 'bandpass';
    nFilter.frequency.value = 1100;
    nFilter.Q.value = 1.6;
    this.nitroGain = this.ctx.createGain();
    this.nitroGain.gain.value = 0.0;
    nitroSrc.connect(nFilter);
    nFilter.connect(this.nitroGain);
    this.nitroGain.connect(this.ctx.destination);
    nitroSrc.start();

    this.unlocked = true;
  }

  setActive(active: boolean): void {
    if (!this.ctx || !this.engGain || !this.windGain || !this.nitroGain) return;
    const now = this.ctx.currentTime;
    if (!active) {
      this.engGain.gain.setTargetAtTime(0, now, 0.12);
      this.windGain.gain.setTargetAtTime(0, now, 0.12);
      this.nitroGain.gain.setTargetAtTime(0, now, 0.08);
    }
  }

  update(speedKmh: number, nitroActive: boolean): void {
    if (!this.ctx || !this.engOsc1 || !this.engOsc2 || !this.engFilter || !this.engGain || !this.windGain || !this.windFilter || !this.nitroGain) return;
    const now = this.ctx.currentTime;
    const norm = Math.max(0, Math.min(1, speedKmh / 270));
    // 模拟 6 档变速转速循环攀升！
    const gear = Math.min(6, Math.max(1, Math.floor(speedKmh / 42) + 1));
    const rpmNorm = ((speedKmh - (gear - 1) * 40) / 52);
    const freq = 46 + norm * 70 + Math.max(0, Math.min(1, rpmNorm)) * 58 + (nitroActive ? 28 : 0);

    this.engOsc1.frequency.setTargetAtTime(freq, now, 0.04);
    this.engOsc2.frequency.setTargetAtTime(freq * 1.98, now, 0.04);
    this.engFilter.frequency.setTargetAtTime(240 + norm * 620 + (nitroActive ? 500 : 0), now, 0.05);
    this.engGain.gain.setTargetAtTime(0.08 + norm * 0.06, now, 0.06);

    this.windFilter.frequency.setTargetAtTime(300 + norm * 1400, now, 0.08);
    this.windGain.gain.setTargetAtTime(norm * norm * 0.11, now, 0.08);
    this.nitroGain.gain.setTargetAtTime(nitroActive ? 0.14 : 0, now, 0.05);
  }

  playHit(heavy = false): void {
    if (!this.ctx || !this.noiseBuf || this.ctx.state === 'suspended') return;
    const t = this.ctx.currentTime;
    // 金属重击 + 闷拳冲击
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(heavy ? 180 : 320, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    g.gain.setValueAtTime(heavy ? 0.45 : 0.34, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.24);

    // 合金清脆铛鸣
    const clang = this.ctx.createOscillator();
    const cg = this.ctx.createGain();
    clang.type = 'square';
    clang.frequency.setValueAtTime(heavy ? 920 : 1240, t);
    clang.frequency.exponentialRampToValueAtTime(480, t + 0.14);
    cg.gain.setValueAtTime(0.14, t);
    cg.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    clang.connect(cg);
    cg.connect(this.ctx.destination);
    clang.start(t);
    clang.stop(t + 0.18);
  }

  playKo(): void {
    if (!this.ctx || !this.noiseBuf || this.ctx.state === 'suspended') return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(1600, t);
    f.frequency.exponentialRampToValueAtTime(160, t + 0.48);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.42, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.ctx.destination);
    src.start(t);
    src.stop(t + 0.58);
  }

  playNearMiss(): void {
    if (!this.ctx || !this.noiseBuf || this.ctx.state === 'suspended') return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(2200, t);
    f.frequency.exponentialRampToValueAtTime(320, t + 0.24);
    f.Q.value = 1.8;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.24, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.ctx.destination);
    src.start(t);
    src.stop(t + 0.28);
  }

  playSwing(): void {
    if (!this.ctx || !this.noiseBuf || this.ctx.state === 'suspended') return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(980, t);
    f.frequency.exponentialRampToValueAtTime(340, t + 0.14);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.18, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.ctx.destination);
    src.start(t);
    src.stop(t + 0.18);
  }

  playCrash(): void {
    this.playKo();
    this.playHit(true);
  }

  /** 玩家被对手反击命中：低频闷响 + 短促金属刮擦 */
  playRivalHit(): void {
    if (!this.ctx || !this.noiseBuf || this.ctx.state === 'suspended') return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(46, t + 0.2);
    g.gain.setValueAtTime(0.42, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.26);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(1900, t);
    f.frequency.exponentialRampToValueAtTime(520, t + 0.16);
    f.Q.value = 1.4;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.26, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.ctx.destination);
    src.start(t);
    src.stop(t + 0.2);
  }

  /** 通过检查点：双音提示 */
  playCheckpoint(): void {
    if (!this.ctx || this.ctx.state === 'suspended') return;
    const t = this.ctx.currentTime;
    [880, 1318.5].forEach((fr, i) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(fr, t + i * 0.09);
      g.gain.setValueAtTime(0.16, t + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.09 + 0.28);
      osc.connect(g);
      g.connect(this.ctx!.destination);
      osc.start(t + i * 0.09);
      osc.stop(t + i * 0.09 + 0.3);
    });
  }

  playFinish(): void {
    if (!this.ctx || this.ctx.state === 'suspended') return;
    const t = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((fr, i) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(fr, t + i * 0.11);
      g.gain.setValueAtTime(0.18, t + i * 0.11);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.11 + 0.5);
      osc.connect(g);
      g.connect(this.ctx!.destination);
      osc.start(t + i * 0.11);
      osc.stop(t + i * 0.11 + 0.52);
    });
  }
}
