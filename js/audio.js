/**
 * Motor de sonido procedural (Web Audio API) sin archivos externos.
 * Genera sonidos artesanales: golpe seco de paletita de madera, tintineo metálico de clavos,
 * golpe de poste, vibración elástica de hilo, red y celebración de gol.
 *
 * Incluye soporte reforzado para iPhone / iOS Safari:
 * - Configura navigator.audioSession.type = "playback" (iOS 16.4+) para sonar incluso
 *   con el interruptor lateral de silencio activado.
 * - Desbloqueo síncrono con buffer silencioso y elemento <audio> silencioso en gestos
 *   touchstart / touchend / click para despertar CoreAudio en iOS.
 */

const MUTE_STORAGE_KEY = "futbol_clavos_muted";

// WAV PCM silencioso mínimo (44 bytes + 2 bytes de silencio) para activar sesión de audio en iOS
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.noiseBuffer = null;
    this.muted = this._loadMutePref();
    this.iosUnlocked = false;
    this.unlockAudioEl = null;

    this._installGlobalUnlockListeners();
  }

  _installGlobalUnlockListeners() {
    if (typeof window === "undefined") return;
    const onGesture = () => {
      this.unlock();
    };
    const opts = { capture: true, passive: true };
    window.addEventListener("touchstart", onGesture, opts);
    window.addEventListener("touchend", onGesture, opts);
    window.addEventListener("pointerdown", onGesture, opts);
    window.addEventListener("click", onGesture, opts);

    // En iOS Safari el AudioContext puede pasar a "interrupted" al cambiar de app o bloquear pantalla
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && this.ctx && this.ctx.state !== "running") {
        this.ctx.resume().catch(() => {});
      }
    });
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
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.muted ? 0 : 0.85, now);
    }
  }

  toggleMute() {
    this.unlock();
    this.setMuted(!this.muted);
    if (!this.muted) {
      // Confirmación táctil suave para comprobar de inmediato que el audio suena
      this.playNudge();
    }
    return this.muted;
  }

  /**
   * Desbloquea Web Audio API y la sesión de audio de iOS Safari en gestos del usuario.
   */
  unlock() {
    if (typeof window === "undefined") return;

    // 1. iOS 16.4+: pasar sesión a "playback" para ignorar el botón físico de silencio
    try {
      if ("audioSession" in navigator && navigator.audioSession) {
        if (navigator.audioSession.type !== "playback") {
          navigator.audioSession.type = "playback";
        }
      }
    } catch {
      // Algunos navegadores no permiten modificar audioSession
    }

    // 2. Crear AudioContext si no existe
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.85;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this._createNoiseBuffer(0.35);
    }

    // 3. Reanudar si está suspendido o interrumpido (muy común en iOS)
    if (this.ctx.state === "suspended" || this.ctx.state === "interrupted") {
      this.ctx.resume().catch(() => {});
    }

    // 4. Desbloqueo síncrono de hardware CoreAudio en iOS (buffer silencioso + <audio>)
    if (!this.iosUnlocked || this.ctx.state !== "running") {
      try {
        const silentBuf = this.ctx.createBuffer(1, 1, 22050);
        const src = this.ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(this.ctx.destination);
        src.start(0);
      } catch {
        // Ignorar
      }

      if (!this.iosUnlocked) {
        try {
          if (!this.unlockAudioEl) {
            const el = document.createElement("audio");
            el.setAttribute("playsinline", "");
            el.setAttribute("webkit-playsinline", "");
            el.src = SILENT_WAV_DATA_URI;
            el.volume = 0.01;
            this.unlockAudioEl = el;
          }
          const p = this.unlockAudioEl.play();
          if (p && typeof p.then === "function") {
            p.then(() => {
              this.iosUnlocked = true;
            }).catch(() => {});
          } else {
            this.iosUnlocked = true;
          }
        } catch {
          // Ignorar
        }
      }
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
    if (!this.ctx) return false;
    if (this.ctx.state === "suspended" || this.ctx.state === "interrupted") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx.state !== "closed";
  }

  /**
   * Golpe seco de paletita de madera contra la polca.
   * @param {number} power 0..1
   */
  playPaddleHit(power = 0.6) {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const p = Math.max(0.12, Math.min(1, power));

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
    gain.gain.linearRampToValueAtTime(0.32 + p * 0.38, t + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.068);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(this.masterGain);

    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.075);
    osc2.stop(t + 0.075);

    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(1150 + p * 450, t);
      filter.Q.value = 2.2;

      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.2 + p * 0.28, t);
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

    const baseFreq = 2050 + Math.random() * 480;
    const partials = [
      { mult: 1.0, amp: 0.26, decay: 0.095 },
      { mult: 1.47, amp: 0.17, decay: 0.072 },
      { mult: 2.29, amp: 0.11, decay: 0.048 }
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

    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 3200;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.1 * intensity, t);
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

    const wood = this.ctx.createOscillator();
    const wGain = this.ctx.createGain();
    wood.type = "triangle";
    wood.frequency.setValueAtTime(210, t);
    wood.frequency.exponentialRampToValueAtTime(95, t + 0.065);
    wGain.gain.setValueAtTime(0.26 * intensity, t);
    wGain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
    wood.connect(wGain);
    wGain.connect(this.masterGain);
    wood.start(t);
    wood.stop(t + 0.08);

    const metal = this.ctx.createOscillator();
    const mGain = this.ctx.createGain();
    metal.type = "sine";
    metal.frequency.setValueAtTime(1320 + Math.random() * 140, t);
    mGain.gain.setValueAtTime(0.16 * intensity, t);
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

    osc1.frequency.setValueAtTime(baseFreq * 1.14, t);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq, t + 0.055);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq * 0.94, t + 0.26);

    osc2.frequency.setValueAtTime(baseFreq * 2.02, t);
    osc2.frequency.exponentialRampToValueAtTime(baseFreq * 1.98, t + 0.16);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(980 + intensity * 650, t);
    filter.frequency.exponentialRampToValueAtTime(240, t + 0.25);
    filter.Q.value = 3.2;

    const peak = 0.16 + intensity * 0.25;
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
    gain.gain.linearRampToValueAtTime(0.2 * intensity, t + 0.012);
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
      gain.gain.linearRampToValueAtTime(0.22, start + 0.012);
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
   * Pequeño toque suave de madera (al acomodar 1 mm o confirmar audio activado).
   */
  playNudge() {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(390, t);
    osc.frequency.exponentialRampToValueAtTime(220, t + 0.048);
    gain.gain.setValueAtTime(0.2, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.06);
  }
}
