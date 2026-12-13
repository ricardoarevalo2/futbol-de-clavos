/**
 * Motor de sonido procedural (Web Audio API) sin archivos externos.
 * Genera sonidos artesanales: golpe seco de paletita de madera, tintineo metálico de clavos,
 * golpe de poste, vibración elástica de hilo, red y celebración de gol.
 */

const MUTE_STORAGE_KEY = "futbol_clavos_muted";

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.noiseBuffer = null;
    this.muted = this._loadMutePref();
  }

  _loadMutePref() {
    try {
      return localStorage.getItem(MUTE_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  _saveMutePref() {
    try {
      localStorage.setItem(MUTE_STORAGE_KEY, this.muted ? "1" : "0");
    } catch {
      // Ignorar si almacenamiento no está disponible
    }
  }

  isMuted() {
    return this.muted;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._saveMutePref();
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.78, this.ctx.currentTime, 0.015);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /**
   * Debe llamarse tras una interacción del usuario para desbloquear AudioContext.
   */
  unlock() {
    if (typeof window === "undefined") return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.78;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this._createNoiseBuffer(0.35);
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  _createNoiseBuffer(durationSec) {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  _ready() {
    if (this.muted) return false;
    if (!this.ctx) this.unlock();
    if (!this.ctx || this.ctx.state !== "running") return false;
    return true;
  }

  /**
   * Golpe seco de paletita de madera contra la polca.
   * @param {number} power 0..1
   */
  playPaddleHit(power = 0.6) {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const p = Math.max(0.12, Math.min(1, power));

    // Cuerpo de madera (dos resonancias cortas)
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc1.type = "triangle";
    osc1.frequency.setValueAtTime(280 + p * 110, t);
    osc1.frequency.exponentialRampToValueAtTime(115, t + 0.055);

    osc2.type = "sine";
    osc2.frequency.setValueAtTime(640 + p * 160, t);
    osc2.frequency.exponentialRampToValueAtTime(260, t + 0.038);

    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.28 + p * 0.36, t + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.068);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(this.masterGain);

    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.075);
    osc2.stop(t + 0.075);

    // Transiente seco (impacto de madera)
    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(1150 + p * 450, t);
      filter.Q.value = 2.2;

      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.18 + p * 0.28, t);
      nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.028);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.masterGain);

      noise.start(t);
      noise.stop(t + 0.035);
    }
  }

  /**
   * Tintineo metálico agudo al rebotar la polca contra un clavo.
   * @param {number} speed velocidad de impacto
   */
  playNailHit(speed = 400) {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const intensity = Math.max(0.08, Math.min(1, speed / 900));

    // Ligera variación orgánica de tono por clavo
    const baseFreq = 2050 + Math.random() * 480;
    const partials = [
      { mult: 1.0, amp: 0.24, decay: 0.095 },
      { mult: 1.47, amp: 0.16, decay: 0.072 },
      { mult: 2.29, amp: 0.1, decay: 0.048 }
    ];

    for (const part of partials) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(baseFreq * part.mult, t);

      const peak = part.amp * (0.3 + intensity * 0.85);
      gain.gain.setValueAtTime(0.0005, t);
      gain.gain.linearRampToValueAtTime(peak, t + 0.0015);
      gain.gain.exponentialRampToValueAtTime(0.0006, t + part.decay);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + part.decay + 0.01);
    }

    // Pequeño chasquido de contacto cristal/metal
    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 3200;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.09 * intensity, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.012);

      noise.connect(hp);
      hp.connect(ng);
      ng.connect(this.masterGain);
      noise.start(t);
      noise.stop(t + 0.016);
    }
  }

  /**
   * Golpe en poste perimetral (metal más grueso + madera).
   */
  playPostHit(speed = 400) {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const intensity = Math.max(0.1, Math.min(1, speed / 900));

    // Golpe grave de poste fijo en madera
    const wood = this.ctx.createOscillator();
    const wGain = this.ctx.createGain();
    wood.type = "triangle";
    wood.frequency.setValueAtTime(210, t);
    wood.frequency.exponentialRampToValueAtTime(95, t + 0.065);
    wGain.gain.setValueAtTime(0.24 * intensity, t);
    wGain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
    wood.connect(wGain);
    wGain.connect(this.masterGain);
    wood.start(t);
    wood.stop(t + 0.08);

    // Tintineo metálico más grave que los clavos centrales
    const metal = this.ctx.createOscillator();
    const mGain = this.ctx.createGain();
    metal.type = "sine";
    metal.frequency.setValueAtTime(1320 + Math.random() * 140, t);
    mGain.gain.setValueAtTime(0.14 * intensity, t);
    mGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.085);
    metal.connect(mGain);
    mGain.connect(this.masterGain);
    metal.start(t);
    metal.stop(t + 0.09);
  }

  /**
   * Vibración de cuerda / hilo elástico al rebotar en una banda.
   * @param {number} speed velocidad de impacto
   */
  playStringHit(speed = 450) {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const intensity = Math.max(0.1, Math.min(1, speed / 950));
    const baseFreq = 178 + Math.random() * 44;

    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc1.type = "sawtooth";
    osc2.type = "triangle";

    // Flexión elástica de tono: sube un instante al tensarse y cae a la fundamental
    osc1.frequency.setValueAtTime(baseFreq * 1.14, t);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq, t + 0.055);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq * 0.94, t + 0.26);

    osc2.frequency.setValueAtTime(baseFreq * 2.02, t);
    osc2.frequency.exponentialRampToValueAtTime(baseFreq * 1.98, t + 0.16);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(980 + intensity * 650, t);
    filter.frequency.exponentialRampToValueAtTime(240, t + 0.25);
    filter.Q.value = 3.2;

    const peak = 0.14 + intensity * 0.24;
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(peak, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.27);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.28);
    osc2.stop(t + 0.28);
  }

  /**
   * Roce suave de la red de hilo dentro del arco.
   */
  playNetHit(speed = 250) {
    if (!this._ready() || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const intensity = Math.max(0.15, Math.min(1, speed / 600));

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(920, t);
    bp.frequency.exponentialRampToValueAtTime(420, t + 0.14);
    bp.Q.value = 1.1;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.18 * intensity, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);

    noise.connect(bp);
    bp.connect(gain);
    gain.connect(this.masterGain);
    noise.start(t);
    noise.stop(t + 0.18);
  }

  /**
   * Sonido de gol: roce de malla + breve acorde acústico artesanal.
   */
  playGoalSound() {
    if (!this._ready()) return;
    this.playNetHit(520);

    const t = this.ctx.currentTime;
    // Acorde cálido tipo marimba/madera afinada (Do mayor con novena)
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const start = t + 0.04 + idx * 0.068;
      const osc = this.ctx.createOscillator();
      const overtone = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, start);

      overtone.type = "sine";
      overtone.frequency.setValueAtTime(freq * 2, start);

      const overGain = this.ctx.createGain();
      overGain.gain.value = 0.22;

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.2, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, start + 0.48);

      osc.connect(gain);
      overtone.connect(overGain);
      overGain.connect(gain);
      gain.connect(this.masterGain);

      osc.start(start);
      overtone.start(start);
      osc.stop(start + 0.52);
      overtone.stop(start + 0.52);
    });
  }

  /**
   * Pequeño toque suave al acomodar 1 mm la polca.
   */
  playNudge() {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(340, t);
    osc.frequency.exponentialRampToValueAtTime(210, t + 0.04);
    gain.gain.setValueAtTime(0.14, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.05);
  }
}
