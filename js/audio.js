/**
 * Motor de sonido procedural (Web Audio API) sin archivos externos.
 * Genera sonidos artesanales: golpe seco de paletita de madera, tintineo metálico de clavos,
 * golpe de poste, vibración elástica de hilo, red y celebración de gol.
 *
 * Optimizado para iPhone / iOS Safari y navegadores integrados (WhatsApp, etc.):
 * - Configura navigator.audioSession.type = "playback" (iOS 16.4+)
 * - Mantiene un <audio loop playsinline> silencioso de 1 segundo generado en memoria
 *   mientras el audio está activo, forzando a iOS a usar el canal multimedia (suena incluso
 *   con el interruptor lateral de silencio del iPhone activado).
 * - Desbloquea en eventos de activación válidos en WebKit (touchend / click / pointerup).
 * - Espera ctx.resume() antes de programar sonidos si el contexto estaba suspendido.
 * - Incluye un toque de madera PCM generado en memoria vía <audio> al activar el sonido.
 */

const MUTE_STORAGE_KEY = "futbol_clavos_muted";

/**
 * Codifica muestras Float32 (-1..1) en un Blob WAV PCM 16-bit mono y devuelve su URL.
 */
function createWavBlobUrl(samples, sampleRate = 22050) {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

function buildSilentLoopUrl() {
  // 1 segundo de silencio a 8 kHz (solo ~16 KB en memoria)
  const samples = new Float32Array(8000);
  return createWavBlobUrl(samples, 8000);
}

function buildWoodTapUrl() {
  // Pequeño toque cálido de madera (~85 ms) para confirmar audio en iOS vía <audio>
  const sr = 22050;
  const len = Math.floor(sr * 0.085);
  const samples = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const env = Math.exp(-t * 52) * Math.min(1, t / 0.002);
    const tone = Math.sin(2 * Math.PI * (340 - t * 900) * t) * 0.65 +
                 Math.sin(2 * Math.PI * 720 * t) * 0.25;
    samples[i] = tone * env * 0.55;
  }
  return createWavBlobUrl(samples, sr);
}

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.noiseBuffer = null;
    this.muted = this._loadMutePref();

    this.keepAliveAudio = null;
    this.keepAlivePlaying = false;
    this.woodTapAudio = null;

    this._installGlobalUnlockListeners();
  }

  _installGlobalUnlockListeners() {
    if (typeof window === "undefined") return;
    // En iOS Safari/WKWebView, touchend y click son los gestos válidos de activación de audio
    const onActivation = () => {
      this.unlock();
    };
    const opts = { capture: true, passive: true };
    window.addEventListener("touchend", onActivation, opts);
    window.addEventListener("click", onActivation, opts);
    window.addEventListener("mouseup", onActivation, opts);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (this.ctx && this.ctx.state !== "running") {
          this.ctx.resume().catch(() => {});
        }
        if (!this.muted && this.keepAliveAudio && this.keepAliveAudio.paused) {
          this.keepAliveAudio.play().catch(() => {});
        }
      } else if (this.keepAliveAudio && !this.keepAliveAudio.paused) {
        this.keepAliveAudio.pause();
        this.keepAlivePlaying = false;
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
      this.masterGain.gain.setValueAtTime(this.muted ? 0 : 0.95, now);
    }

    if (this.muted) {
      if (this.keepAliveAudio && !this.keepAliveAudio.paused) {
        this.keepAliveAudio.pause();
        this.keepAlivePlaying = false;
      }
    } else {
      this._startKeepAlive();
    }
  }

  toggleMute() {
    this.unlock();
    this.setMuted(!this.muted);
    if (!this.muted) {
      // Reproducir toque de madera vía <audio> (despierta el altavoz en iOS y da feedback inmediato)
      this._playWoodTapHtmlAudio();
    }
    return this.muted;
  }

  _startKeepAlive() {
    if (typeof document === "undefined" || this.muted) return;
    try {
      if (!this.keepAliveAudio) {
        const el = document.createElement("audio");
        el.setAttribute("playsinline", "");
        el.setAttribute("webkit-playsinline", "");
        el.loop = true;
        el.preload = "auto";
        el.src = buildSilentLoopUrl();
        this.keepAliveAudio = el;
      }
      if (this.keepAliveAudio.paused) {
        const p = this.keepAliveAudio.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            this.keepAlivePlaying = true;
          }).catch(() => {});
        } else {
          this.keepAlivePlaying = true;
        }
      }
    } catch {
      // Ignorar
    }
  }

  _playWoodTapHtmlAudio() {
    if (typeof document === "undefined" || this.muted) return;
    try {
      if (!this.woodTapAudio) {
        const el = document.createElement("audio");
        el.setAttribute("playsinline", "");
        el.setAttribute("webkit-playsinline", "");
        el.preload = "auto";
        el.src = buildWoodTapUrl();
        this.woodTapAudio = el;
      }
      this.woodTapAudio.currentTime = 0;
      this.woodTapAudio.play().catch(() => {});
    } catch {
      // Ignorar
    }
  }

  /**
   * Desbloquea Web Audio API y la sesión multimedia de iOS dentro de un gesto del usuario.
   */
  unlock() {
    if (typeof window === "undefined") return;

    // 1. iOS 16.4+: pasar sesión a "playback" para sonar incluso con el interruptor de silencio
    try {
      if ("audioSession" in navigator && navigator.audioSession) {
        if (navigator.audioSession.type !== "playback") {
          navigator.audioSession.type = "playback";
        }
      }
    } catch {
      // Ignorar si no es modificable
    }

    // 2. Mantener activa la ruta de reproducción multimedia en todos los iOS / WKWebView
    if (!this.muted) {
      this._startKeepAlive();
    }

    // 3. Crear AudioContext si aún no existe
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.95;

      // Compresor suave para buena presencia en altavoces de celular sin distorsión
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.12;

      this.masterGain.connect(this.compressor);
      this.compressor.connect(this.ctx.destination);
      this.noiseBuffer = this._createNoiseBuffer(0.35);
    }

    // 4. Reanudar si estaba suspendido o interrumpido + pulso silencioso para despertar CoreAudio
    if (this.ctx.state !== "running") {
      this.ctx.resume().catch(() => {});
      try {
        const silentBuf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate || 22050);
        const src = this.ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(this.ctx.destination);
        src.start(0);
      } catch {
        // Ignorar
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

  /**
   * Ejecuta la síntesis solo cuando AudioContext está en estado "running"
   * (evita programar nodos en t=0 sobre un contexto suspendido en iOS).
   */
  _withRunningContext(fn) {
    if (this.muted) return;
    if (!this.ctx) this.unlock();
    if (!this.ctx || this.ctx.state === "closed") return;

    if (this.ctx.state === "running") {
      fn(this.ctx.currentTime);
    } else {
      this.ctx
        .resume()
        .then(() => {
          if (!this.muted && this.ctx && this.ctx.state === "running") {
            fn(this.ctx.currentTime);
          }
        })
        .catch(() => {});
    }
  }

  /**
   * Golpe seco de paletita de madera contra la polca.
   * @param {number} power 0..1
   */
  playPaddleHit(power = 0.6) {
    this._withRunningContext((t) => {
      const p = Math.max(0.14, Math.min(1, power));

      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc1.type = "triangle";
      osc1.frequency.setValueAtTime(290 + p * 115, t);
      osc1.frequency.exponentialRampToValueAtTime(118, t + 0.058);

      osc2.type = "sine";
      osc2.frequency.setValueAtTime(660 + p * 165, t);
      osc2.frequency.exponentialRampToValueAtTime(260, t + 0.04);

      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.4 + p * 0.45, t + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.072);

      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(this.masterGain);

      osc1.start(t);
      osc2.start(t);
      osc1.stop(t + 0.08);
      osc2.stop(t + 0.08);

      if (this.noiseBuffer) {
        const noise = this.ctx.createBufferSource();
        noise.buffer = this.noiseBuffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(1180 + p * 450, t);
        filter.Q.value = 2.0;

        const nGain = this.ctx.createGain();
        nGain.gain.setValueAtTime(0.26 + p * 0.32, t);
        nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.03);

        noise.connect(filter);
        filter.connect(nGain);
        nGain.connect(this.masterGain);

        noise.start(t);
        noise.stop(t + 0.036);
      }
    });
  }

  /**
   * Tintineo metálico agudo al rebotar la polca contra un clavo.
   * @param {number} speed velocidad de impacto
   */
  playNailHit(speed = 400) {
    this._withRunningContext((t) => {
      const intensity = Math.max(0.12, Math.min(1, speed / 850));
      const baseFreq = 2050 + Math.random() * 480;
      const partials = [
        { mult: 1.0, amp: 0.34, decay: 0.1 },
        { mult: 1.47, amp: 0.22, decay: 0.076 },
        { mult: 2.29, amp: 0.14, decay: 0.052 }
      ];

      for (const part of partials) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(baseFreq * part.mult, t);

        const peak = part.amp * (0.35 + intensity * 0.85);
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
        ng.gain.setValueAtTime(0.13 * intensity, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.014);

        noise.connect(hp);
        hp.connect(ng);
        ng.connect(this.masterGain);
        noise.start(t);
        noise.stop(t + 0.018);
      }
    });
  }

  /**
   * Golpe en poste perimetral (metal más grueso + madera).
   */
  playPostHit(speed = 400) {
    this._withRunningContext((t) => {
      const intensity = Math.max(0.14, Math.min(1, speed / 850));

      const wood = this.ctx.createOscillator();
      const wGain = this.ctx.createGain();
      wood.type = "triangle";
      wood.frequency.setValueAtTime(215, t);
      wood.frequency.exponentialRampToValueAtTime(95, t + 0.068);
      wGain.gain.setValueAtTime(0.34 * intensity, t);
      wGain.gain.exponentialRampToValueAtTime(0.001, t + 0.078);
      wood.connect(wGain);
      wGain.connect(this.masterGain);
      wood.start(t);
      wood.stop(t + 0.082);

      const metal = this.ctx.createOscillator();
      const mGain = this.ctx.createGain();
      metal.type = "sine";
      metal.frequency.setValueAtTime(1320 + Math.random() * 140, t);
      mGain.gain.setValueAtTime(0.22 * intensity, t);
      mGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.088);
      metal.connect(mGain);
      mGain.connect(this.masterGain);
      metal.start(t);
      metal.stop(t + 0.095);
    });
  }

  /**
   * Vibración de cuerda / hilo elástico al rebotar en una banda.
   * @param {number} speed velocidad de impacto
   */
  playStringHit(speed = 450) {
    this._withRunningContext((t) => {
      const intensity = Math.max(0.14, Math.min(1, speed / 900));
      const baseFreq = 182 + Math.random() * 44;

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
      filter.frequency.setValueAtTime(1020 + intensity * 680, t);
      filter.frequency.exponentialRampToValueAtTime(240, t + 0.25);
      filter.Q.value = 3.0;

      const peak = 0.24 + intensity * 0.34;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(peak, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.28);

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);

      osc1.start(t);
      osc2.start(t);
      osc1.stop(t + 0.29);
      osc2.stop(t + 0.29);
    });
  }

  /**
   * Roce suave de la red de hilo dentro del arco.
   */
  playNetHit(speed = 250) {
    this._withRunningContext((t) => {
      if (!this.noiseBuffer) return;
      const intensity = Math.max(0.18, Math.min(1, speed / 600));

      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(920, t);
      bp.frequency.exponentialRampToValueAtTime(420, t + 0.14);
      bp.Q.value = 1.1;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.28 * intensity, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);

      noise.connect(bp);
      bp.connect(gain);
      gain.connect(this.masterGain);
      noise.start(t);
      noise.stop(t + 0.18);
    });
  }

  /**
   * Sonido de gol: roce de malla + breve acorde acústico artesanal.
   */
  playGoalSound() {
    this.playNetHit(520);
    this._withRunningContext((t) => {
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
        overGain.gain.value = 0.24;

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.3, start + 0.012);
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
    });
  }

  /**
   * Pequeño toque suave de madera (al acomodar 1 mm).
   */
  playNudge() {
    this._withRunningContext((t) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(390, t);
      osc.frequency.exponentialRampToValueAtTime(220, t + 0.048);
      gain.gain.setValueAtTime(0.28, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.06);
    });
  }
}
