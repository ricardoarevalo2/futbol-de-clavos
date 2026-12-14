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
const MUSIC_MUTE_STORAGE_KEY = "futbol_clavos_music_muted";
const MUSIC_SRC = "./audio/musica.mp3";
const MUSIC_NORMAL_VOL = 0.22; // ~22%: cálido y presente sin tapar clavos ni silbato
const MUSIC_DUCK_VOL = 0.125; // ~12.5% (~mitad del volumen normal): acompaña el gol sin desaparecer
const MUSIC_RECOVER_SEC = 1.5; // Recuperación gradual de la música tras el gol
const GOAL_CROWD_FADE_SEC = 1.75; // Cola de fade-out progresivo del público (1.5–2 s)
const MAX_GOAL_CELEBRATION_SEC = 5.0; // Tope absoluto en línea de tiempo de AudioContext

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
    this.crowdNoiseBuffer = null;
    this.applauseBuffer = null;
    this.rollingNoiseBuffer = null;
    this.rollingNodes = null;
    this.activeGoalNodes = null;
    this.muted = this._loadMutePref();

    // Música de fondo independiente (audio/musica.mp3)
    this.musicMuted = this._loadMusicMutePref();
    this.musicAudio = null;
    this.musicSourceNode = null;
    this.musicGain = null;
    this.musicViaWebAudio = false;
    this.musicStarted = false;
    this.musicStarting = false;
    this.musicDucked = false;
    this._musicVol = 0;
    this._musicFadeTimer = null;
    this._autoplayFallbackBound = false;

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
      if (document.hidden || document.visibilityState !== "visible") {
        this.handleAppHidden();
      } else {
        this.handleAppVisible();
      }
    });

    window.addEventListener("pagehide", () => {
      this.handleAppHidden();
    });
  }

  /**
   * Llamado al ocultar la pestaña, minimizar o bloquear el dispositivo:
   * corta de inmediato cualquier sonido continuo/celebración, pausa la música y suspende el AudioContext.
   */
  handleAppHidden() {
    this.stopAllContinuousSoundsImmediate();
    this.musicDucked = false;

    if (this._musicFadeTimer) {
      clearInterval(this._musicFadeTimer);
      this._musicFadeTimer = null;
    }

    if (this.musicAudio && !this.musicAudio.paused) {
      try {
        this.musicAudio.pause();
      } catch {
        // Ignorar
      }
    }

    if (this.keepAliveAudio && !this.keepAliveAudio.paused) {
      try {
        this.keepAliveAudio.pause();
      } catch {
        // Ignorar
      }
      this.keepAlivePlaying = false;
    }

    if (this.ctx && this.ctx.state === "running") {
      this.ctx.suspend().catch(() => {});
    }
  }

  /**
   * Llamado al volver a la pestaña: reanuda limpiamente el AudioContext y la música
   * solo si el usuario no la tenía silenciada (sin retomar aplausos viejos).
   */
  handleAppVisible() {
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    if (!this.muted && this.keepAliveAudio && this.keepAliveAudio.paused) {
      this.keepAliveAudio.play().catch(() => {});
    }
    if (!this.musicMuted && this.musicStarted && this.musicAudio && this.musicAudio.paused) {
      this._setMusicLevelImmediate(0.001);
      const p = this.musicAudio.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          if (!this.musicMuted && !(typeof document !== "undefined" && document.hidden)) {
            this._rampMusicLevel(this.musicDucked ? MUSIC_DUCK_VOL : MUSIC_NORMAL_VOL, 0.45);
          }
        }).catch(() => {});
      } else {
        this._rampMusicLevel(this.musicDucked ? MUSIC_DUCK_VOL : MUSIC_NORMAL_VOL, 0.45);
      }
    }
  }

  /**
   * Detiene y desconecta de forma inmediata cualquier sonido continuo en curso (rodadura y aplausos/estadio).
   */
  stopAllContinuousSoundsImmediate() {
    this.stopRollingSound(true);

    const nodes = this.activeGoalNodes;
    this.activeGoalNodes = null;
    if (!nodes) return;

    if (nodes.cleanupTimer) {
      clearTimeout(nodes.cleanupTimer);
    }

    try {
      if (this.ctx) {
        const now = this.ctx.currentTime;
        nodes.bus.gain.cancelScheduledValues(now);
        nodes.bus.gain.setValueAtTime(0, now);
        try {
          nodes.roarSrc.stop(now);
        } catch {
          // Ya detenido
        }
        try {
          nodes.clapSrc.stop(now);
        } catch {
          // Ya detenido
        }
        try {
          nodes.swellLfo.stop(now);
        } catch {
          // Ya detenido
        }
      }
      nodes.bus.disconnect();
    } catch {
      // Ignorar si ya fue desconectado
    }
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

  _loadMusicMutePref() {
    try {
      return localStorage.getItem(MUSIC_MUTE_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  _saveMusicMutePref() {
    try {
      localStorage.setItem(MUSIC_MUTE_STORAGE_KEY, this.musicMuted ? "1" : "0");
    } catch {
      // Ignorar
    }
  }

  isMusicMuted() {
    return this.musicMuted;
  }

  setMusicMuted(muted) {
    this.musicMuted = Boolean(muted);
    this._saveMusicMutePref();

    if (this.musicMuted) {
      if (this._musicFadeTimer) {
        clearInterval(this._musicFadeTimer);
        this._musicFadeTimer = null;
      }
      this._rampMusicLevel(0, 0.18);
      if (this.musicAudio && !this.musicAudio.paused) {
        setTimeout(() => {
          if (this.musicMuted && this.musicAudio && !this.musicAudio.paused) {
            try {
              this.musicAudio.pause();
            } catch {
              // Ignorar
            }
          }
        }, 200);
      }
    } else {
      this.unlock();
      this._ensureAndStartMusic(0.6);
    }
  }

  toggleMusicMute() {
    this.unlock();
    this.setMusicMuted(!this.musicMuted);
    return this.musicMuted;
  }

  /**
   * Intenta iniciar la música de fondo (con fade-in suave de ~1 s) apenas carga el menú principal.
   * Si el navegador bloquea el autoplay inicial, instala listeners globales (pointerdown, touchstart,
   * keydown con { once: true }) para arrancarla de inmediato con el primer toque en cualquier parte.
   */
  tryAutoplayMusicFromMenu() {
    if (typeof window === "undefined" || this.musicMuted || this.musicStarted) return;
    if (typeof document !== "undefined" && document.hidden) {
      this._bindMenuFirstGestureFallback();
      return;
    }

    const el = this._ensureMusicElement();
    if (!el) return;

    this.musicStarting = true;
    this._setMusicLevelImmediate(0.001);

    try {
      const p = el.play();
      const onStarted = () => {
        this.musicStarting = false;
        this.musicStarted = true;
        if (this.musicMuted || (typeof document !== "undefined" && document.hidden)) {
          try {
            el.pause();
          } catch {
            // Ignorar
          }
          return;
        }
        this._rampMusicLevel(this.musicDucked ? MUSIC_DUCK_VOL : MUSIC_NORMAL_VOL, 1.0);
      };
      if (p && typeof p.then === "function") {
        p.then(onStarted).catch(() => {
          this.musicStarting = false;
          this._bindMenuFirstGestureFallback();
        });
      } else {
        onStarted();
      }
    } catch {
      this.musicStarting = false;
      this._bindMenuFirstGestureFallback();
    }
  }

  _bindMenuFirstGestureFallback() {
    if (typeof window === "undefined" || this._autoplayFallbackBound) return;
    this._autoplayFallbackBound = true;

    const triggerFromGesture = () => {
      this._autoplayFallbackBound = false;
      window.removeEventListener("pointerdown", triggerFromGesture, true);
      window.removeEventListener("touchstart", triggerFromGesture, true);
      window.removeEventListener("keydown", triggerFromGesture, true);
      this.unlock();
      if (!this.musicMuted && !this.musicStarted) {
        this._ensureAndStartMusic(1.0);
      }
    };

    const opts = { capture: true, passive: true, once: true };
    window.addEventListener("pointerdown", triggerFromGesture, opts);
    window.addEventListener("touchstart", triggerFromGesture, opts);
    window.addEventListener("keydown", triggerFromGesture, { capture: true, once: true });
  }

  _ensureMusicElement() {
    if (typeof document === "undefined") return null;
    if (!this.musicAudio) {
      const el = document.createElement("audio");
      el.src = MUSIC_SRC;
      el.loop = true;
      el.preload = "none";
      el.setAttribute("playsinline", "");
      el.setAttribute("webkit-playsinline", "");
      el.volume = 0;
      this.musicAudio = el;
    }
    // Conectar vía Web Audio GainNode independiente solo cuando AudioContext está activo
    // (evita silenciar el autoplay si el contexto aún estaba suspendido; permite fade/ducking en iOS)
    if (this.ctx && this.ctx.state === "running" && !this.musicSourceNode) {
      try {
        this.musicSourceNode = this.ctx.createMediaElementSource(this.musicAudio);
        this.musicGain = this.ctx.createGain();
        this.musicGain.gain.value = Math.max(0.0001, this._musicVol || 0.0001);
        this.musicSourceNode.connect(this.musicGain);
        this.musicGain.connect(this.ctx.destination);
        this.musicAudio.volume = 1;
        this.musicViaWebAudio = true;
      } catch {
        this.musicViaWebAudio = false;
      }
    }
    return this.musicAudio;
  }

  _setMusicLevelImmediate(level) {
    const v = Math.max(0, Math.min(1, level));
    this._musicVol = v;
    if (this.musicViaWebAudio && this.musicGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setValueAtTime(v, now);
    } else if (this.musicAudio) {
      try {
        this.musicAudio.volume = v;
      } catch {
        // Ignorar en navegadores donde volume es de solo lectura
      }
    }
  }

  _rampMusicLevel(target, durationSec = 0.5) {
    const clamped = Math.max(0, Math.min(1, target));
    if (this.musicViaWebAudio && this.musicGain && this.ctx) {
      const now = this.ctx.currentTime;
      const current = Number.isFinite(this.musicGain.gain.value) ? this.musicGain.gain.value : this._musicVol;
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setValueAtTime(Math.max(0, current), now);
      this.musicGain.gain.linearRampToValueAtTime(clamped, now + Math.max(0.04, durationSec));
      this._musicVol = clamped;
      return;
    }

    if (!this.musicAudio) return;
    if (this._musicFadeTimer) {
      clearInterval(this._musicFadeTimer);
      this._musicFadeTimer = null;
    }
    const startVol = this._musicVol;
    const steps = Math.max(4, Math.round(durationSec * 30));
    let step = 0;
    this._musicFadeTimer = setInterval(() => {
      step += 1;
      const frac = Math.min(1, step / steps);
      const nextVol = startVol + (clamped - startVol) * frac;
      this._musicVol = nextVol;
      try {
        this.musicAudio.volume = Math.max(0, Math.min(1, nextVol));
      } catch {
        // Ignorar
      }
      if (frac >= 1) {
        clearInterval(this._musicFadeTimer);
        this._musicFadeTimer = null;
      }
    }, Math.max(16, Math.round((durationSec * 1000) / steps)));
  }

  _ensureAndStartMusic(fadeSec = 1.1) {
    if (this.musicMuted || this.musicStarting) return;
    if (typeof document !== "undefined" && document.hidden) return;

    const el = this._ensureMusicElement();
    if (!el) return;
    if (!el.paused && this.musicStarted) {
      this._rampMusicLevel(this.musicDucked ? MUSIC_DUCK_VOL : MUSIC_NORMAL_VOL, 0.35);
      return;
    }

    this.musicStarting = true;
    this._setMusicLevelImmediate(0.001);

    try {
      const p = el.play();
      const onPlaying = () => {
        this.musicStarting = false;
        this.musicStarted = true;
        if (this.musicMuted || (typeof document !== "undefined" && document.hidden)) {
          try {
            el.pause();
          } catch {
            // Ignorar
          }
          return;
        }
        this._rampMusicLevel(this.musicDucked ? MUSIC_DUCK_VOL : MUSIC_NORMAL_VOL, fadeSec);
      };
      if (p && typeof p.then === "function") {
        p.then(onPlaying).catch(() => {
          this.musicStarting = false;
        });
      } else {
        onPlaying();
      }
    } catch {
      this.musicStarting = false;
    }
  }

  duckMusic(ducked) {
    const next = Boolean(ducked);
    if (this.musicDucked === next) return;
    this.musicDucked = next;
    if (this.musicMuted || !this.musicStarted || !this.musicAudio || this.musicAudio.paused) return;
    if (this.musicDucked) {
      // Bajada suave y moderada (~0.125), nunca se pausa la música
      this._rampMusicLevel(MUSIC_DUCK_VOL, 0.45);
    } else {
      // Recuperación gradual de 1.5 s para evitar saltos bruscos de volumen
      this._rampMusicLevel(MUSIC_NORMAL_VOL, MUSIC_RECOVER_SEC);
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
      this.stopRollingSound(true);
      this.stopGoalCelebration(0.06);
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
      this.crowdNoiseBuffer = this._createPinkNoiseBuffer(4.0);
      this.applauseBuffer = this._createApplauseBuffer(4.0);
      this.rollingNoiseBuffer = this._createWoodRollingBuffer(3.5);
    }

    // 4. Reanudar si estaba suspendido o interrumpido + pulso silencioso para despertar CoreAudio
    if (this.ctx.state !== "running") {
      this.ctx
        .resume()
        .then(() => {
          if (!this.musicMuted && this.musicAudio && !this.musicSourceNode) {
            this._ensureMusicElement();
          }
        })
        .catch(() => {});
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
    // 5. Iniciar música de fondo con fade-in suave (~1 s) en la primera interacción del usuario
    if (!this.musicMuted && !this.musicStarted) {
      this._ensureAndStartMusic(1.0);
    } else if (!this.musicMuted && this.musicAudio && !this.musicSourceNode && this.ctx && this.ctx.state === "running") {
      this._ensureMusicElement();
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
   * Ruido rosa orgánico en bucle de 4 s para simular el rugido cálido de estadio sin tonos musicales.
   */
  _createPinkNoiseBuffer(durationSec) {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
    return buffer;
  }

  /**
   * Textura orgánica de aplausos superpuestos (decenas de palmadas cortas distribuidas).
   */
  _createApplauseBuffer(durationSec) {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    // Sembrar ~220 palmadas cortas distribuidas de forma natural en el bucle de 4 s
    const clapCount = Math.floor(durationSec * 58);
    for (let c = 0; c < clapCount; c++) {
      const start = Math.floor(Math.random() * length);
      const clapLen = Math.floor((0.018 + Math.random() * 0.026) * sampleRate);
      const amp = 0.25 + Math.random() * 0.5;
      for (let j = 0; j < clapLen; j++) {
        const idx = (start + j) % length;
        const env = Math.exp((-j / clapLen) * 5.2);
        data[idx] += (Math.random() * 2 - 1) * env * amp;
      }
    }

    // Normalizar suavemente
    let maxAbs = 0.001;
    for (let i = 0; i < length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxAbs) maxAbs = a;
    }
    const norm = 0.85 / maxAbs;
    for (let i = 0; i < length; i++) {
      data[i] *= norm;
    }
    return buffer;
  }

  /**
   * Textura de superficie para rodadura sobre madera dura:
   * mezcla equilibrada rosa/blanca con micro-impulsos sutiles de veta (sin retumbo grave tipo viento).
   */
  _createWoodRollingBuffer(durationSec) {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    let b0 = 0, b1 = 0, b2 = 0, b3 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.994 * b0 + white * 0.055;
      b1 = 0.968 * b1 + white * 0.11;
      b2 = 0.87 * b2 + white * 0.22;
      b3 = 0.62 * b3 + white * 0.32;
      const pink = (b0 + b1 + b2 + b3 + white * 0.28) * 0.42;

      const t = i / sampleRate;
      const grainMod =
        0.82 +
        0.12 * Math.sin(t * Math.PI * 2 * 11.5) +
        0.06 * Math.sin(t * Math.PI * 2 * 27.3 + 0.7);
      data[i] = pink * grainMod;
    }

    // Sembrar micro-irregularidades muy sutiles de veta/poros de madera para evitar un soplido liso
    const grainTicks = Math.floor(durationSec * 72);
    for (let k = 0; k < grainTicks; k++) {
      const start = Math.floor(Math.random() * length);
      const tickLen = Math.floor((0.002 + Math.random() * 0.004) * sampleRate);
      const amp = 0.12 + Math.random() * 0.18;
      for (let j = 0; j < tickLen; j++) {
        const idx = (start + j) % length;
        const env = Math.exp((-j / tickLen) * 4.5);
        data[idx] += (Math.random() * 2 - 1) * env * amp;
      }
    }

    // Enlace circular suave para evitar clics en el loop
    const fadeLen = Math.min(400, Math.floor(length * 0.02));
    for (let i = 0; i < fadeLen; i++) {
      const w = i / fadeLen;
      data[i] *= w;
      data[length - 1 - i] *= w;
    }
    return buffer;
  }

  _ensureRollingSynth() {
    if (this.rollingNodes || !this.ctx || !this.masterGain || !this.rollingNoiseBuffer) return this.rollingNodes;
    if (this.ctx.state !== "running") return null;

    const src = this.ctx.createBufferSource();
    src.buffer = this.rollingNoiseBuffer;
    src.loop = true;

    // 1. Limpiar graves (< 280 Hz) para eliminar por completo el retumbo tipo "viento"
    const highpass = this.ctx.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 280;
    highpass.Q.value = 0.85;

    // 2. Resonancia principal en medios de madera dura (550 Hz – 1400 Hz, Q 2.0–3.2)
    const woodBand = this.ctx.createBiquadFilter();
    woodBand.type = "bandpass";
    woodBand.frequency.value = 720;
    woodBand.Q.value = 2.5;

    const woodGain = this.ctx.createGain();
    woodGain.gain.value = 1.0;

    // 3. Capa sutil de textura de contacto en medios-altos (1.8 kHz – 2.5 kHz)
    const contactBand = this.ctx.createBiquadFilter();
    contactBand.type = "bandpass";
    contactBand.frequency.value = 2050;
    contactBand.Q.value = 1.9;

    const contactGain = this.ctx.createGain();
    contactGain.gain.value = 0.28;

    // Micro-modulación suave imitando el paso sobre la veta de la madera
    const grainLfo = this.ctx.createOscillator();
    const grainDepth = this.ctx.createGain();
    const contactLfoDepth = this.ctx.createGain();
    grainLfo.type = "sine";
    grainLfo.frequency.value = 8.0;
    grainDepth.gain.value = 48;
    contactLfoDepth.gain.value = 110;
    grainLfo.connect(grainDepth);
    grainDepth.connect(woodBand.frequency);
    grainLfo.connect(contactLfoDepth);
    contactLfoDepth.connect(contactBand.frequency);

    const gain = this.ctx.createGain();
    gain.gain.value = 0;

    src.connect(highpass);
    highpass.connect(woodBand);
    woodBand.connect(woodGain);
    woodGain.connect(gain);

    highpass.connect(contactBand);
    contactBand.connect(contactGain);
    contactGain.connect(gain);

    gain.connect(this.masterGain);

    const now = this.ctx.currentTime;
    src.start(now);
    grainLfo.start(now);

    this.rollingNodes = {
      src,
      highpass,
      woodBand,
      woodGain,
      contactBand,
      contactGain,
      grainLfo,
      grainDepth,
      contactLfoDepth,
      gain
    };
    return this.rollingNodes;
  }

  /**
   * Actualiza en tiempo real el sonido nítido de rodadura sobre madera dura según velocidad y pelota.
   * @param {number} speed velocidad lógica actual (px/s)
   * @param {string} marbleStyle 'classic-soccer' | 'cat-eye' | 'chrome-steel' | 'glass-blue'
   */
  updateRollingSound(speed = 0, marbleStyle = "classic-soccer") {
    if (this.muted || (typeof document !== "undefined" && document.hidden)) {
      if (this.rollingNodes) this.stopRollingSound(true);
      return;
    }

    const minAudibleSpeed = 4.5;
    if (!Number.isFinite(speed) || speed <= minAudibleSpeed) {
      if (this.rollingNodes && this.ctx) {
        const now = this.ctx.currentTime;
        this.rollingNodes.gain.gain.setTargetAtTime(0, now, 0.038);
      }
      return;
    }

    const nodes = this._ensureRollingSynth();
    if (!nodes || !this.ctx || this.ctx.state !== "running") return;

    const now = this.ctx.currentTime;
    const s = Math.max(0, Math.min(1, (speed - minAudibleSpeed) / 1180));

    // Perfil tímbrico en medios de madera según el tipo de pelota
    let profile;
    if (marbleStyle === "cat-eye" || marbleStyle === "glass-blue" || marbleStyle === "classic-marble") {
      // Ojo de gato / vidrio: medios-altos más cristalinos y textura de contacto más viva
      profile = {
        hp: 295,
        midBase: 660,
        midSpan: 740,
        q: 2.7,
        contactBase: 1980,
        contactSpan: 520,
        contactMix: 0.36,
        gainScale: 1.05
      };
    } else if (marbleStyle === "chrome-steel") {
      // Acero: resonancia de madera más densa y definida
      profile = {
        hp: 265,
        midBase: 580,
        midSpan: 700,
        q: 3.1,
        contactBase: 1850,
        contactSpan: 480,
        contactMix: 0.32,
        gainScale: 1.16
      };
    } else {
      // Pelota clásica: cuerpo de madera cálido y algo más sordo/mate
      profile = {
        hp: 275,
        midBase: 550,
        midSpan: 600,
        q: 2.15,
        contactBase: 1800,
        contactSpan: 400,
        contactMix: 0.22,
        gainScale: 0.94
      };
    }

    // Presencia clara sobre madera que cae suavemente a 0 en el último tramo
    const tailGate = Math.min(1, (speed - minAudibleSpeed) / 34);
    const targetGain = (0.025 + Math.pow(s, 0.68) * 0.215) * tailGate * profile.gainScale;
    const targetMidFreq = profile.midBase + Math.pow(s, 0.82) * profile.midSpan;
    const targetContactFreq = profile.contactBase + Math.pow(s, 0.85) * profile.contactSpan;
    const targetContactGain = profile.contactMix * (0.35 + 0.65 * Math.pow(s, 0.7));
    const targetLfoHz = 4.5 + s * 16.5;

    nodes.highpass.frequency.setTargetAtTime(profile.hp, now, 0.06);
    nodes.woodBand.Q.setTargetAtTime(profile.q, now, 0.06);
    nodes.woodBand.frequency.setTargetAtTime(targetMidFreq, now, 0.032);
    nodes.contactBand.frequency.setTargetAtTime(targetContactFreq, now, 0.035);
    nodes.contactGain.gain.setTargetAtTime(targetContactGain, now, 0.04);
    nodes.grainLfo.frequency.setTargetAtTime(targetLfoHz, now, 0.045);
    nodes.grainDepth.gain.setTargetAtTime(28 + s * 54, now, 0.05);
    nodes.contactLfoDepth.gain.setTargetAtTime(55 + s * 120, now, 0.05);
    nodes.gain.gain.setTargetAtTime(targetGain, now, 0.03);
  }

  /**
   * Silencia o detiene inmediatamente el sonido continuo de rodadura.
   */
  stopRollingSound(immediate = false) {
    const nodes = this.rollingNodes;
    if (!nodes) return;

    if (immediate) {
      this.rollingNodes = null;
      try {
        if (this.ctx) {
          const now = this.ctx.currentTime;
          nodes.gain.gain.cancelScheduledValues(now);
          nodes.gain.gain.setValueAtTime(0, now);
          try {
            nodes.src.stop(now);
          } catch {
            // Ya detenido
          }
          try {
            nodes.grainLfo.stop(now);
          } catch {
            // Ya detenido
          }
        }
        nodes.gain.disconnect();
      } catch {
        // Ignorar
      }
    } else if (this.ctx) {
      const now = this.ctx.currentTime;
      nodes.gain.gain.cancelScheduledValues(now);
      nodes.gain.gain.setTargetAtTime(0, now, 0.03);
    }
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
   * Golpe de palito de madera contra la pelota:
   * Diferencia claramente el toque suave (pase corto cálido/redondo) del remate fuerte (golpe seco y brillante),
   * con micro-variación aleatoria de tono (±4%) y timbre en cada golpe.
   * @param {number} power 0..1
   */
  playPaddleHit(power = 0.6) {
    this._withRunningContext((t) => {
      const p = Math.max(0.08, Math.min(1, power));
      const pitchVar = 0.96 + Math.random() * 0.08; // ±4%
      const timbreVar = 0.92 + Math.random() * 0.16;
      const isHard = Math.pow(p, 1.35);

      // Capa 1: Cuerpo grave de madera ("thump" suave en pases cortos, más seco y punzante en remates)
      const thumpOsc = this.ctx.createOscillator();
      const thumpFilter = this.ctx.createBiquadFilter();
      const thumpGain = this.ctx.createGain();

      thumpOsc.type = "triangle";
      thumpOsc.frequency.setValueAtTime((165 + isHard * 115) * pitchVar, t);
      thumpOsc.frequency.exponentialRampToValueAtTime((72 - isHard * 10) * pitchVar, t + (0.082 - isHard * 0.022));

      thumpFilter.type = "lowpass";
      thumpFilter.frequency.setValueAtTime((280 + isHard * 640) * timbreVar, t);
      thumpFilter.Q.value = 1.1 + isHard * 0.9;

      const attack = 0.0055 - isHard * 0.0038;
      const decay = 0.085 - isHard * 0.014;
      thumpGain.gain.setValueAtTime(0.001, t);
      thumpGain.gain.linearRampToValueAtTime(0.28 + p * 0.56, t + attack);
      thumpGain.gain.exponentialRampToValueAtTime(0.0008, t + decay);

      thumpOsc.connect(thumpFilter);
      thumpFilter.connect(thumpGain);
      thumpGain.connect(this.masterGain);
      thumpOsc.start(t);
      thumpOsc.stop(t + decay + 0.01);

      // Capa 2: Resonancia de madera del palito (más marcada y aguda en remates fuertes)
      const knockOsc = this.ctx.createOscillator();
      const knockGain = this.ctx.createGain();
      knockOsc.type = "sine";
      knockOsc.frequency.setValueAtTime((460 + isHard * 290) * pitchVar, t);
      knockOsc.frequency.exponentialRampToValueAtTime(215 * pitchVar, t + 0.032);
      knockGain.gain.setValueAtTime(0.001, t);
      knockGain.gain.linearRampToValueAtTime(0.09 + isHard * 0.3, t + 0.002);
      knockGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.036);
      knockOsc.connect(knockGain);
      knockGain.connect(this.masterGain);
      knockOsc.start(t);
      knockOsc.stop(t + 0.042);

      // Capa 3: Chasquido seco de impacto (casi ausente en toques suaves, crujiente y seco en remates)
      if (this.noiseBuffer) {
        const noise = this.ctx.createBufferSource();
        noise.buffer = this.noiseBuffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.setValueAtTime((920 + isHard * 1250) * pitchVar * timbreVar, t);
        filter.Q.value = 1.8 + isHard * 1.4;

        const nGain = this.ctx.createGain();
        const snapAmp = 0.09 + isHard * 0.56;
        nGain.gain.setValueAtTime(snapAmp, t);
        nGain.gain.exponentialRampToValueAtTime(0.001, t + (0.015 + isHard * 0.013));

        noise.connect(filter);
        filter.connect(nGain);
        nGain.connect(this.masterGain);

        noise.start(t);
        noise.stop(t + 0.032);
      }
    });
  }

  /**
   * Tintineo metálico corto al rebotar en un clavo:
   * Armónicos metálicos cortos con micro-variación aleatoria de tono (±4%) y timbre.
   * @param {number} speed velocidad de impacto
   */
  playNailHit(speed = 400) {
    this._withRunningContext((t) => {
      const intensity = Math.max(0.12, Math.min(1, speed / 850));
      const pitchVar = 0.96 + Math.random() * 0.08; // ±4%
      const timbreVar = 0.94 + Math.random() * 0.12;
      const baseFreq = 2280 * pitchVar;
      const harmonicRatio = 1.54 * (0.98 + Math.random() * 0.04);

      const partials = [
        { freq: baseFreq, amp: 0.29, decay: (0.064 + intensity * 0.012) * timbreVar },
        { freq: baseFreq * harmonicRatio, amp: 0.17 + intensity * 0.05, decay: 0.042 * timbreVar }
      ];

      for (const part of partials) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(part.freq, t);

        const peak = part.amp * (0.34 + intensity * 0.86);
        gain.gain.setValueAtTime(0.0005, t);
        gain.gain.linearRampToValueAtTime(peak, t + 0.0012);
        gain.gain.exponentialRampToValueAtTime(0.0006, t + part.decay);

        osc.connect(gain);
        gain.connect(this.masterGain);
        osc.start(t);
        osc.stop(t + part.decay + 0.008);
      }

      if (this.noiseBuffer) {
        const noise = this.ctx.createBufferSource();
        noise.buffer = this.noiseBuffer;
        const hp = this.ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = (3400 + intensity * 900) * timbreVar;
        const ng = this.ctx.createGain();
        ng.gain.setValueAtTime(0.11 * intensity, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.009);

        noise.connect(hp);
        hp.connect(ng);
        ng.connect(this.masterGain);
        noise.start(t);
        noise.stop(t + 0.012);
      }
    });
  }

  /**
   * Golpe en poste/marco perimetral (toc de madera + resonancia metálica con ±4% variación).
   */
  playPostHit(speed = 400) {
    this._withRunningContext((t) => {
      const intensity = Math.max(0.14, Math.min(1, speed / 850));
      const pitchVar = 0.96 + Math.random() * 0.08; // ±4%
      const timbreVar = 0.92 + Math.random() * 0.16;

      const wood = this.ctx.createOscillator();
      const woodLp = this.ctx.createBiquadFilter();
      const wGain = this.ctx.createGain();
      wood.type = "triangle";
      wood.frequency.setValueAtTime(168 * pitchVar, t);
      wood.frequency.exponentialRampToValueAtTime(76 * pitchVar, t + 0.062);
      woodLp.type = "lowpass";
      woodLp.frequency.setValueAtTime((480 + intensity * 420) * timbreVar, t);
      wGain.gain.setValueAtTime(0.35 * intensity, t);
      wGain.gain.exponentialRampToValueAtTime(0.001, t + 0.072);
      wood.connect(woodLp);
      woodLp.connect(wGain);
      wGain.connect(this.masterGain);
      wood.start(t);
      wood.stop(t + 0.078);

      const metal = this.ctx.createOscillator();
      const mGain = this.ctx.createGain();
      metal.type = "sine";
      metal.frequency.setValueAtTime(1420 * pitchVar * timbreVar, t);
      mGain.gain.setValueAtTime(0.2 * intensity, t);
      mGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.062);
      metal.connect(mGain);
      mGain.connect(this.masterGain);
      metal.start(t);
      metal.stop(t + 0.072);
    });
  }

  /**
   * Hilo elástico: sonido elástico corto y tenso de cuerda grave con variación orgánica.
   * @param {number} speed velocidad de impacto
   */
  playStringHit(speed = 450) {
    this._withRunningContext((t) => {
      const intensity = Math.max(0.15, Math.min(1, speed / 900));
      const baseFreq = 132 + Math.random() * 28;

      const bodyOsc = this.ctx.createOscillator();
      const pluckOsc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      bodyOsc.type = "triangle";
      pluckOsc.type = "sawtooth";

      // Flexión elástica corta y tensa (sube un instante al tensar y asienta grave)
      bodyOsc.frequency.setValueAtTime(baseFreq * 1.18, t);
      bodyOsc.frequency.exponentialRampToValueAtTime(baseFreq, t + 0.042);
      bodyOsc.frequency.exponentialRampToValueAtTime(baseFreq * 0.93, t + 0.175);

      pluckOsc.frequency.setValueAtTime(baseFreq * 2.01, t);
      pluckOsc.frequency.exponentialRampToValueAtTime(baseFreq * 1.96, t + 0.11);

      const pluckGain = this.ctx.createGain();
      pluckGain.gain.value = 0.28;

      filter.type = "lowpass";
      filter.frequency.setValueAtTime(760 + intensity * 480, t);
      filter.frequency.exponentialRampToValueAtTime(185, t + 0.165);
      filter.Q.value = 2.6;

      const peak = 0.28 + intensity * 0.36;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(peak, t + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.185);

      bodyOsc.connect(filter);
      pluckOsc.connect(pluckGain);
      pluckGain.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);

      bodyOsc.start(t);
      pluckOsc.start(t);
      bodyOsc.stop(t + 0.195);
      pluckOsc.stop(t + 0.195);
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
      bp.frequency.setValueAtTime(860, t);
      bp.frequency.exponentialRampToValueAtTime(380, t + 0.16);
      bp.Q.value = 1.0;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.3 * intensity, t + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

      noise.connect(bp);
      bp.connect(gain);
      gain.connect(this.masterGain);
      noise.start(t);
      noise.stop(t + 0.2);
    });
  }

  /**
   * Gol: silbato corto de árbitro seguido de rugido de estadio y aplausos orgánicos
   * (sin escalas musicales ni tonos sintéticos). Siempre programa una parada obligatoria
   * (hard stop + fade out <= 5 s) directamente en la línea de tiempo del AudioContext.
   */
  playGoalSound() {
    this.stopAllContinuousSoundsImmediate();
    if (typeof document !== "undefined" && document.hidden) return;
    this.duckMusic(true);
    this.playNetHit(560);

    this._withRunningContext((t) => {
      if (typeof document !== "undefined" && document.hidden) return;
      // 1. Silbato corto de árbitro (trino natural con aire, ~0.27s)
      const whistleFreq = 2810 + (Math.random() - 0.5) * 90;
      const whistle1 = this.ctx.createOscillator();
      const whistle2 = this.ctx.createOscillator();
      const lfo = this.ctx.createOscillator();
      const lfoDepth = this.ctx.createGain();
      const wGain = this.ctx.createGain();

      whistle1.type = "sine";
      whistle2.type = "sine";
      whistle1.frequency.setValueAtTime(whistleFreq * 0.96, t);
      whistle1.frequency.linearRampToValueAtTime(whistleFreq, t + 0.022);
      whistle1.frequency.setValueAtTime(whistleFreq, t + 0.21);
      whistle1.frequency.linearRampToValueAtTime(whistleFreq * 0.93, t + 0.27);

      whistle2.frequency.setValueAtTime(whistleFreq * 1.024, t);
      whistle2.frequency.linearRampToValueAtTime(whistleFreq * 1.02, t + 0.27);

      const w2Gain = this.ctx.createGain();
      w2Gain.gain.value = 0.28;

      lfo.type = "sine";
      lfo.frequency.value = 34;
      lfoDepth.gain.value = 82;
      lfo.connect(lfoDepth);
      lfoDepth.connect(whistle1.frequency);

      wGain.gain.setValueAtTime(0.001, t);
      wGain.gain.linearRampToValueAtTime(0.22, t + 0.016);
      wGain.gain.setValueAtTime(0.21, t + 0.21);
      wGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.28);

      whistle1.connect(wGain);
      whistle2.connect(w2Gain);
      w2Gain.connect(wGain);
      wGain.connect(this.masterGain);

      whistle1.start(t);
      whistle2.start(t);
      lfo.start(t);
      whistle1.stop(t + 0.29);
      whistle2.stop(t + 0.29);
      lfo.stop(t + 0.29);

      if (this.noiseBuffer) {
        const air = this.ctx.createBufferSource();
        air.buffer = this.noiseBuffer;
        const airBp = this.ctx.createBiquadFilter();
        airBp.type = "bandpass";
        airBp.frequency.value = whistleFreq;
        airBp.Q.value = 7.0;
        const airGain = this.ctx.createGain();
        airGain.gain.setValueAtTime(0.001, t);
        airGain.gain.linearRampToValueAtTime(0.09, t + 0.018);
        airGain.gain.exponentialRampToValueAtTime(0.001, t + 0.26);

        air.connect(airBp);
        airBp.connect(airGain);
        airGain.connect(this.masterGain);
        air.start(t);
        air.stop(t + 0.27);
      }

      // 2. Rugido de estadio + aplausos en capas (sin melodías ni tonos musicales)
      if (!this.crowdNoiseBuffer || !this.applauseBuffer) return;

      const hardEnd = t + MAX_GOAL_CELEBRATION_SEC;
      const autoFadeStart = hardEnd - GOAL_CROWD_FADE_SEC;

      const bus = this.ctx.createGain();
      bus.gain.setValueAtTime(0.001, t + 0.08);
      bus.gain.linearRampToValueAtTime(0.68, t + 0.42);
      bus.gain.setValueAtTime(0.62, t + 1.15);
      // Cola de fade-out progresivo largo (1.75 s) y parada obligatoria en la línea de tiempo
      bus.gain.setValueAtTime(0.62, autoFadeStart);
      bus.gain.exponentialRampToValueAtTime(0.0005, hardEnd - 0.04);
      bus.gain.setValueAtTime(0, hardEnd);
      bus.connect(this.masterGain);

      // Capa A: Rugido cálido de hinchada (dos formantes filtrados + respiración orgánica)
      const roarSrc = this.ctx.createBufferSource();
      roarSrc.buffer = this.crowdNoiseBuffer;
      roarSrc.loop = true;

      const roarLow = this.ctx.createBiquadFilter();
      roarLow.type = "bandpass";
      roarLow.frequency.setValueAtTime(480, t);
      roarLow.Q.value = 0.85;

      const roarMid = this.ctx.createBiquadFilter();
      roarMid.type = "bandpass";
      roarMid.frequency.setValueAtTime(1120, t);
      roarMid.Q.value = 1.15;

      const swellLfo = this.ctx.createOscillator();
      const swellDepth = this.ctx.createGain();
      swellLfo.type = "sine";
      swellLfo.frequency.value = 0.75;
      swellDepth.gain.value = 130;
      swellLfo.connect(swellDepth);
      swellDepth.connect(roarMid.frequency);

      const roarLowGain = this.ctx.createGain();
      roarLowGain.gain.value = 0.75;
      const roarMidGain = this.ctx.createGain();
      roarMidGain.gain.value = 0.52;

      roarSrc.connect(roarLow);
      roarSrc.connect(roarMid);
      roarLow.connect(roarLowGain);
      roarMid.connect(roarMidGain);
      roarLowGain.connect(bus);
      roarMidGain.connect(bus);

      // Capa B: Aplausos nítidos de tribuna
      const clapSrc = this.ctx.createBufferSource();
      clapSrc.buffer = this.applauseBuffer;
      clapSrc.loop = true;

      const clapBp = this.ctx.createBiquadFilter();
      clapBp.type = "bandpass";
      clapBp.frequency.value = 1850;
      clapBp.Q.value = 1.1;

      const clapGain = this.ctx.createGain();
      clapGain.gain.value = 0.56;

      clapSrc.connect(clapBp);
      clapBp.connect(clapGain);
      clapGain.connect(bus);

      roarSrc.start(t + 0.08);
      clapSrc.start(t + 0.12);
      swellLfo.start(t + 0.08);

      // Hard stop obligatorio directamente en la línea de tiempo de Web Audio (máximo 5 s)
      roarSrc.stop(hardEnd);
      clapSrc.stop(hardEnd);
      swellLfo.stop(hardEnd);

      const goalNodes = { bus, roarSrc, clapSrc, swellLfo, hardEnd, cleanupTimer: null };
      const release = () => {
        if (this.activeGoalNodes === goalNodes) {
          this.activeGoalNodes = null;
          this.duckMusic(false);
        }
        try {
          bus.disconnect();
        } catch {
          // Ignorar
        }
      };
      roarSrc.onended = release;
      goalNodes.cleanupTimer = setTimeout(release, Math.ceil((MAX_GOAL_CELEBRATION_SEC + 0.3) * 1000));

      this.activeGoalNodes = goalNodes;
    });
  }

  /**
   * Suaviza los aplausos y el rugido a un plano cálido de fondo durante la repetición en cámara lenta,
   * con una cola de fade-out progresivo largo (~1.75 s) antes del hard stop obligatorio.
   */
  duckGoalCelebration() {
    if (!this.activeGoalNodes || !this.ctx) return;
    const t = this.ctx.currentTime;
    const { bus, hardEnd } = this.activeGoalNodes;
    if (t >= hardEnd - 0.1) return;

    const duckTarget = 0.28;
    const duckDoneAt = Math.min(t + 0.4, hardEnd - 0.2);
    const fadeStart = Math.max(duckDoneAt, hardEnd - GOAL_CROWD_FADE_SEC);

    bus.gain.cancelScheduledValues(t);
    bus.gain.setValueAtTime(Math.max(0.001, bus.gain.value), t);
    bus.gain.linearRampToValueAtTime(duckTarget, duckDoneAt);
    bus.gain.setValueAtTime(duckTarget, fadeStart);
    bus.gain.exponentialRampToValueAtTime(0.0005, Math.max(fadeStart + 0.05, hardEnd - 0.04));
    bus.gain.setValueAtTime(0, hardEnd);
  }

  /**
   * Fade-out progresivo largo de la celebración (por defecto ~1.65 s) y recuperación suave de la música.
   */
  stopGoalCelebration(fadeSec = 1.65) {
    this.duckMusic(false);
    if (!this.activeGoalNodes || !this.ctx) {
      this.activeGoalNodes = null;
      return;
    }
    const nodes = this.activeGoalNodes;
    this.activeGoalNodes = null;
    if (nodes.cleanupTimer) {
      clearTimeout(nodes.cleanupTimer);
    }

    try {
      const t = this.ctx.currentTime;
      const safeFade = Math.max(0.06, fadeSec);
      const fadeEnd = Math.min(nodes.hardEnd || t + safeFade, t + safeFade);
      const stopAt = Math.min(nodes.hardEnd || fadeEnd + 0.05, fadeEnd + 0.05);

      nodes.bus.gain.cancelScheduledValues(t);
      nodes.bus.gain.setValueAtTime(Math.max(0.001, nodes.bus.gain.value), t);
      nodes.bus.gain.exponentialRampToValueAtTime(0.0005, Math.max(t + 0.04, fadeEnd));
      nodes.bus.gain.setValueAtTime(0, stopAt);

      try {
        nodes.roarSrc.stop(stopAt);
      } catch {
        // Ignorar si ya tenía un stop anterior
      }
      try {
        nodes.clapSrc.stop(stopAt);
      } catch {
        // Ignorar
      }
      try {
        nodes.swellLfo.stop(stopAt);
      } catch {
        // Ignorar
      }

      setTimeout(() => {
        try {
          nodes.bus.disconnect();
        } catch {
          // Ignorar
        }
      }, Math.ceil((Math.max(0.08, stopAt - t) + 0.12) * 1000));
    } catch {
      // Ignorar si ya estaban detenidos
    }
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
