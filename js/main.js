/**
 * Controlador principal de "Futbolito de Clavos".
 * Coordina el menú minimalista sobre cancha viva, marcador de tablillas abatibles (Azul vs Rojo),
 * perspectiva unificada en línea estilo "Clash Royale", ritmo de gol (1.5 s celebración ->
 * 0.3 s transición -> 2.5 s repetición en cámara lenta con toque para saltar -> reinicio),
 * IA humana y estadísticas finales.
 */

import {
  BOARD,
  FIELD_CONFIGS,
  FIXED_DT,
  FORMATIONS,
  PhysicsWorld,
  SKILL_TUNING,
  applyRedZoneJitter,
  generateBoardSeed
} from "./physics.js?v=73";
import {
  BoardRenderer,
  physicsToVisual,
  visualToPhysics,
  visualAngleToPhysics
} from "./renderer.js?v=91";
import { SoundEngine } from "./audio.js?v=73";
import { HumanAI } from "./ai.js?v=73";
import { OnlineMultiplayer } from "./multiplayer.js?v=73";

const PREFS_KEY = "futbol_clavos_prefs_v4";
const TIMED_MATCH_SECONDS = 180; // 3 minutos
const RECONCILE_DURATION = 0.12; // 120 ms de interpolación suave de diferencias residuales

const GOAL_CELEBRATION_SECONDS = 2.85;
const GOAL_CONFETTI_DELAY_MS = 180; // Retraso breve y natural para ver entrar la pelota a la red antes del confeti
const GOAL_POST_RECORD_SECONDS = 0.85;
const REPLAY_TRANSITION_SECONDS = 0.3;
const REPLAY_SECONDS = 2.5;
const REPLAY_MAX_FRAMES = Math.round(REPLAY_SECONDS * 60) + 24;
const REPLAY_SPEED = 0.34;
const OPPONENT_DISCONNECT_GRACE_MS = 8000;

const DEFAULT_PREFS = {
  mode: "ai", // 'ai' | 'local' | 'online'
  aiDifficulty: "normal", // 'easy' | 'normal' | 'hard'
  matchType: "goals", // 'goals' | 'time'
  goalLimit: 5, // 3 | 5 | 7
  formation: "classic", // 'classic' | 'defensive' | 'open'
  fieldType: "classic", // 'classic' | 'dirt' | 'concrete' | 'parquet' | 'turf'
  marbleStyle: "classic-soccer", // 'classic-soccer' | 'cat-eye' | 'chrome-steel' | 'glass-blue'
  aimGuide: "short", // 'full' | 'short' | 'none'
  viewMode: "3d" // '3d' | '2d'
};

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
    }
    // Migrar preferencias previas (v3/v2) activando la nueva Pelota de Fútbol clásica por defecto
    const legacy =
      localStorage.getItem("futbol_clavos_prefs_v3") ||
      localStorage.getItem("futbol_clavos_prefs_v2");
    if (legacy) {
      const parsed = JSON.parse(legacy);
      return { ...DEFAULT_PREFS, ...parsed, marbleStyle: DEFAULT_PREFS.marbleStyle };
    }
    return { ...DEFAULT_PREFS };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignorar
  }
}

function createEmptyStats() {
  return {
    1: { goals: 0, shotsOnGoal: 0, nailBounces: 0, stringBounces: 0, maxSpeed: 0, maxPower: 0 },
    2: { goals: 0, shotsOnGoal: 0, nailBounces: 0, stringBounces: 0, maxSpeed: 0, maxPower: 0 }
  };
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

class GameApp {
  constructor() {
    this.prefs = loadPrefs();
    this.audio = new SoundEngine();
    this.ai = new HumanAI(this.prefs.aiDifficulty);
    this.multiplayer = new OnlineMultiplayer();
    this.world = new PhysicsWorld(this.prefs.formation);
    this.world.setFieldType(this.prefs.fieldType);

    // Referencias DOM
    this.el = {
      app: document.getElementById("app"),
      menuScreen: document.getElementById("menu-screen"),
      gameHud: document.getElementById("game-hud"),
      canvasStage: document.getElementById("canvas-stage"),
      canvas: document.getElementById("game-canvas"),

      btnMenuHowTo: document.getElementById("btn-menu-howto"),
      btnMenuFullscreen: document.getElementById("btn-menu-fullscreen"),
      menuFullscreenIcon: document.getElementById("menu-fullscreen-icon"),
      btnMenuMusic: document.getElementById("btn-menu-music"),
      btnMenuSettings: document.getElementById("btn-menu-settings"),
      modeTiles: Array.from(document.querySelectorAll(".wood-tile[data-mode]")),
      aiOptions: document.getElementById("ai-options"),
      menuFieldStrip: document.getElementById("menu-field-strip"),
      onlinePanel: document.getElementById("online-panel"),
      onlineNotConfigured: document.getElementById("online-not-configured"),
      onlineReady: document.getElementById("online-ready"),
      onlineLobby: document.getElementById("online-lobby"),
      onlineStatusMsg: document.getElementById("online-status-msg"),
      lobbyRoomCode: document.getElementById("lobby-room-code"),
      lobbyWaitMsg: document.getElementById("lobby-wait-msg"),
      inputRoomCode: document.getElementById("input-room-code"),
      btnCreateRoom: document.getElementById("btn-create-room"),
      btnJoinRoom: document.getElementById("btn-join-room"),
      btnWhatsappInvite: document.getElementById("btn-whatsapp-invite"),
      btnCopyLink: document.getElementById("btn-copy-link"),
      btnCancelRoom: document.getElementById("btn-cancel-room"),
      btnStartMatch: document.getElementById("btn-start-match"),

      joiningOverlay: document.getElementById("joining-overlay"),
      joiningTitle: document.getElementById("joining-title"),
      joiningSub: document.getElementById("joining-sub"),
      btnJoiningBack: document.getElementById("btn-joining-back"),

      btnBackMenu: document.getElementById("btn-back-menu"),
      hudRoomBadge: document.getElementById("hud-room-badge"),
      scoreSideBlue: document.getElementById("score-side-blue"),
      scoreSideRed: document.getElementById("score-side-red"),
      labelBlue: document.getElementById("label-blue"),
      labelRed: document.getElementById("label-red"),
      tileScoreBlue: document.getElementById("tile-score-blue"),
      tileScoreRed: document.getElementById("tile-score-red"),
      scoreBlue: document.getElementById("score-blue"),
      scoreRed: document.getElementById("score-red"),
      hudTimer: document.getElementById("hud-timer"),
      hudTurnPill: document.getElementById("hud-turn-pill"),
      btnNudge: document.getElementById("btn-nudge"),
      btnViewMode: document.getElementById("btn-view-mode"),
      btnFullscreen: document.getElementById("btn-fullscreen"),
      fullscreenIcon: document.getElementById("fullscreen-icon"),
      btnSettingsIngame: document.getElementById("btn-settings-ingame"),
      btnGameMusic: document.getElementById("btn-game-music"),
      btnGameMute: document.getElementById("btn-game-mute"),
      muteIcon: document.getElementById("mute-icon"),

      replayFlash: document.getElementById("replay-flash"),
      goalBanner: document.getElementById("goal-banner"),
      goalBannerKicker: document.getElementById("goal-banner-kicker"),
      goalBannerSub: document.getElementById("goal-banner-sub"),
      replayHud: document.getElementById("replay-hud"),
      gameToast: document.getElementById("game-toast"),

      settingsModal: document.getElementById("settings-modal"),
      howtoModal: document.getElementById("howto-modal"),
      summaryModal: document.getElementById("summary-modal"),
      goalLimitGroup: document.getElementById("goal-limit-group"),
      settingRulesBlock: document.getElementById("setting-rules-block"),
      settingFormationBlock: document.getElementById("setting-formation-block"),
      settingFieldBlock: document.getElementById("setting-field-block"),
      btnSettingsMute: document.getElementById("btn-settings-mute"),
      btnSettingsMusic: document.getElementById("btn-settings-music"),
      btnRestartMatch: document.getElementById("btn-restart-match"),

      summaryKicker: document.getElementById("summary-kicker"),
      summaryTitle: document.getElementById("summary-title"),
      summarySideBlue: document.getElementById("summary-side-blue"),
      summarySideRed: document.getElementById("summary-side-red"),
      summaryBlueRole: document.getElementById("summary-blue-role"),
      summaryRedRole: document.getElementById("summary-red-role"),
      summaryScoreBlue: document.getElementById("summary-score-blue"),
      summaryScoreRed: document.getElementById("summary-score-red"),
      btnRematch: document.getElementById("btn-rematch"),
      btnSummaryMenu: document.getElementById("btn-summary-menu")
    };

    this.renderer = new BoardRenderer(this.el.canvas, this.world);
    this.renderer.setFieldType(this.prefs.fieldType);
    this.renderer.setViewMode(this.prefs.viewMode || "3d");

    // Estado de la partida
    // 'menu' | 'ready' | 'ai_thinking' | 'striking' | 'simulating' | 'goal_celebration' | 'replay_transition' | 'replay' | 'finished'
    this.phase = "menu";
    this.mode = this.prefs.mode;
    this.isAutoJoining = false;
    this.matchConfig = {
      formation: this.prefs.formation,
      fieldType: this.prefs.fieldType,
      matchType: this.prefs.matchType,
      goalLimit: Number(this.prefs.goalLimit),
      aimGuide: this.prefs.aimGuide,
      aiDifficulty: this.prefs.aiDifficulty,
      boardSeed: generateBoardSeed()
    };

    this.currentTurn = 1;
    this.scores = { p1: 0, p2: 0 };
    this.timeLeft = TIMED_MATCH_SECONDS;
    this.goldenGoal = false;
    this.winner = 0;
    this.stats = createEmptyStats();
    this.nudgeUsedThisTurn = false;
    this.hasFirstShotOccurred = false;
    this.kickoffCount = 0;

    // Puntería interactiva (soporta resortera global desde cualquier punto de la cancha)
    this.aim = {
      active: false,
      pointerId: null,
      anchorVisX: BOARD.CENTER_X,
      anchorVisY: BOARD.CENTER_Y,
      angle: 0,
      power: 0
    };

    // Apuntado en vivo del rival (interpolado suavemente a 60fps en modo online)
    this.remoteAim = {
      active: false,
      player: 0,
      targetAngle: 0,
      targetPower: 0,
      displayAngle: 0,
      displayPower: 0,
      alpha: 0
    };
    this._sentActiveAim = false;

    // Reproducción de trayectoria autoritativa recibida del rival (cero divergencia V8 vs WebKit)
    this.remotePlayback = {
      active: false,
      traj: null,
      cursor: 0,
      nextEvIdx: 0,
      shooter: 1,
      snapAcc: 0
    };

    // Interpolación suave (~120 ms) al reconciliar estado final autoritativo de Firebase
    this.ballReconcile = {
      active: false,
      elapsed: 0,
      duration: RECONCILE_DURATION,
      fromX: BOARD.CENTER_X,
      fromY: BOARD.CENTER_Y,
      toX: BOARD.CENTER_X,
      toY: BOARD.CENTER_Y
    };

    this.replayStepCounter = 0;

    // Paletita y animación de golpe
    this.strike = {
      active: false,
      elapsed: 0,
      duration: 0.165,
      launched: false,
      bx: BOARD.CENTER_X,
      by: BOARD.CENTER_Y,
      angle: 0,
      power: 0,
      shooter: 1,
      isRemote: false
    };

    // Pensamiento de la IA
    this.aiPlan = null;
    this.aiDelayTimer = 0;

    // Ritmo de gol y repetición
    this.replayBuffer = [];
    this.replayFrames = [];
    this.replayCursor = 0;
    this.pendingGoalBy = 0;
    this.replayGoalMeta = {
      scoredBy: 0,
      goalX: BOARD.CENTER_X,
      goalY: BOARD.CENTER_Y,
      frameIdx: 0,
      triggered: false
    };
    this.goalCelebrationTimer = 0;
    this.goalPostRecordTimer = 0;
    this.replayTransitionTimer = 0;
    this.confettiDelayTimer = null;

    // Sincronización Online
    this.onlineSeq = 0;
    this.pendingRemoteFinalState = null;
    this.toastTimer = null;
    this.disconnectGraceTimer = null;
    this.hasShownDisconnectNotice = false;

    // Bucle principal (bajo demanda en menú para ahorrar GPU/batería) y control de orientación horizontal en móvil
    this.lastFrameTs = 0;
    this.accumulator = 0;
    this.elapsedTime = 0;
    this.isPortraitBlocked = false;
    this.rafId = null;
    this.menuDirty = true;

    this._bindUI();
    this._bindCanvasInput();
    this._syncMenuUIFromPrefs();
    this._syncMuteUI();
    this._syncMusicUI();
    this._syncViewModeUI();
    this._syncOrientationGate(true);
    this._resizeBoard();
    this._handleInitialUrlRoom();
    // Intentar iniciar música suavemente desde la pantalla del menú (con fallback al primer toque)
    this.audio.tryAutoplayMusicFromMenu();

    this._requestMenuRender();
  }

  _ensureLoopRunning() {
    if (this.rafId !== null || this.isPortraitBlocked) return;
    this.rafId = requestAnimationFrame((ts) => this._loop(ts));
  }

  _requestMenuRender() {
    this.menuDirty = true;
    if (this.phase === "menu" && !this.isPortraitBlocked) {
      this._ensureLoopRunning();
    }
  }

  _isPortraitBlocked() {
    // Prueba jugable en vertical (portrait) habilitada en móviles
    return false;
  }

  _syncOrientationGate(initial = false) {
    const wasBlocked = this.isPortraitBlocked;
    const blocked = this._isPortraitBlocked();
    this.isPortraitBlocked = blocked;
    if (this.el.app) {
      this.el.app.classList.toggle("is-portrait-blocked", blocked);
    }

    if (blocked) {
      if (this.aim.active) {
        this._cancelAim();
      }
      this.audio.stopRollingSound(true);
    } else if (wasBlocked && !initial) {
      // Al girar a horizontal, reanudar limpio y recalcular el tamaño del canvas de inmediato
      this.lastFrameTs = 0;
      this._resizeBoard();
      setTimeout(() => this._resizeBoard(), 140);
      if (this.phase === "menu") {
        this._requestMenuRender();
      } else {
        this._ensureLoopRunning();
      }
    }
  }

  /* ==================== PERSPECTIVA UNIFICADA (SIEMPRE AZUL VS ROJO) ==================== */
  _isFlipped() {
    return this.mode === "online" && this.multiplayer.playerNum === 2;
  }

  _bluePlayer() {
    return this._isFlipped() ? 2 : 1;
  }

  _redPlayer() {
    return this._isFlipped() ? 1 : 2;
  }

  _scoreForPlayer(pNum) {
    return pNum === 1 ? this.scores.p1 : this.scores.p2;
  }

  _teamRoles() {
    if (this.mode === "ai") return { blue: "Tú", red: "Máquina" };
    if (this.mode === "online") return { blue: "Tú", red: "Rival" };
    return { blue: "Jugador 1", red: "Jugador 2" };
  }

  /* ==================== CONFIGURACIÓN Y EVENTOS DE UI ==================== */
  _bindUI() {
    // Selección de modo en menú
    for (const tile of this.el.modeTiles) {
      tile.addEventListener("click", () => {
        this.audio.unlock();
        const mode = tile.dataset.mode;
        this.prefs.mode = mode;
        savePrefs(this.prefs);
        this._syncMenuUIFromPrefs();
      });
    }

    // Controles segmentados (dificultad en menú + opciones en modal Ajustes)
    document.querySelectorAll(".segmented").forEach((group) => {
      const setting = group.dataset.setting;
      group.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.audio.unlock();
          const val = setting === "goalLimit" ? Number(btn.dataset.value) : btn.dataset.value;
          this.prefs[setting] = val;
          savePrefs(this.prefs);
          this._syncSegmentedButtons(setting, val);
          this._onSettingChanged(setting, val);
        });
      });
    });

    // Botón principal Jugar
    this.el.btnStartMatch.addEventListener("click", () => {
      this.audio.unlock();
      if (this.prefs.mode === "online") return;
      this.startMatch(this.prefs.mode, {
        formation: this.prefs.formation,
        fieldType: this.prefs.fieldType,
        matchType: this.prefs.matchType,
        goalLimit: Number(this.prefs.goalLimit),
        aiDifficulty: this.prefs.aiDifficulty
      });
    });

    // Botones de Ajustes y Cómo jugar
    const openSettings = () => {
      this.audio.unlock();
      const inMatch = this.phase !== "menu";
      // Ocultar reglas/formación en línea cuando eres invitado (el anfitrión manda)
      const isOnlineGuest = inMatch && this.mode === "online" && this.multiplayer.playerNum === 2;
      this.el.settingRulesBlock.classList.toggle("hidden", isOnlineGuest);
      this.el.goalLimitGroup.classList.toggle("hidden", isOnlineGuest || this.prefs.matchType !== "goals");
      this.el.settingFormationBlock.classList.toggle("hidden", isOnlineGuest);
      if (this.el.settingFieldBlock) {
        this.el.settingFieldBlock.classList.toggle("hidden", isOnlineGuest);
      }
      this.el.btnRestartMatch.classList.toggle("hidden", !inMatch);
      this.el.settingsModal.classList.remove("hidden");
    };

    this.el.btnMenuSettings.addEventListener("click", openSettings);
    this.el.btnSettingsIngame.addEventListener("click", openSettings);
    this.el.btnMenuHowTo.addEventListener("click", () => {
      this.audio.unlock();
      this.el.howtoModal.classList.remove("hidden");
    });

    // Botones Online
    this.el.btnCreateRoom.addEventListener("click", () => {
      this.audio.unlock();
      this._createOnlineRoom();
    });

    this.el.btnJoinRoom.addEventListener("click", () => {
      this.audio.unlock();
      this._joinOnlineRoom(this.el.inputRoomCode.value, false);
    });

    this.el.inputRoomCode.addEventListener("input", () => {
      const digits = this.el.inputRoomCode.value.replace(/\D/g, "").slice(0, 4);
      if (this.el.inputRoomCode.value !== digits) {
        this.el.inputRoomCode.value = digits;
      }
    });

    this.el.inputRoomCode.addEventListener("paste", (e) => {
      const text = (e.clipboardData || window.clipboardData)?.getData("text") || "";
      const match = text.match(/(\d{4})/);
      if (match) {
        e.preventDefault();
        this.el.inputRoomCode.value = match[1];
      }
    });

    this.el.inputRoomCode.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.audio.unlock();
        this._joinOnlineRoom(this.el.inputRoomCode.value, false);
      }
    });

    this.el.btnCopyLink.addEventListener("click", async () => {
      this.audio.unlock();
      const inviteUrl = this.multiplayer.getShareUrl();
      if (!inviteUrl) return;
      try {
        await navigator.clipboard.writeText(inviteUrl);
        this.el.btnCopyLink.textContent = "¡Copiado!";
        if (this._copyBtnTimer) clearTimeout(this._copyBtnTimer);
        this._copyBtnTimer = setTimeout(() => {
          this.el.btnCopyLink.textContent = "Copiar enlace";
        }, 2000);
      } catch {
        window.prompt("Copia este enlace de invitación:", inviteUrl);
      }
    });

    this.el.btnCancelRoom.addEventListener("click", () => {
      this._clearDisconnectGraceState();
      this.multiplayer.leaveRoom();
      this._clearRoomQueryParam();
      this._updateOnlinePanel();
    });

    this.el.btnJoiningBack.addEventListener("click", () => {
      this.isAutoJoining = false;
      this.el.joiningOverlay.classList.add("hidden");
      this.el.app.classList.remove("is-joining");
      this._clearRoomQueryParam();
      this.returnToMenu();
    });

    // Botón rápido 3D / 2D
    this.el.btnViewMode.addEventListener("click", () => {
      this.audio.unlock();
      const next = this.renderer.getViewMode() === "3d" ? "2d" : "3d";
      this.prefs.viewMode = next;
      savePrefs(this.prefs);
      this.renderer.setViewMode(next);
      this._syncViewModeUI();
    });

    // Botón discreto de pantalla completa (solo en navegadores con soporte Fullscreen API)
    this._initFullscreenControl();

    // Audio mute de efectos (en HUD y en modal Ajustes)
    const toggleMute = () => {
      this.audio.toggleMute();
      this._syncMuteUI();
    };
    this.el.btnGameMute.addEventListener("click", toggleMute);
    this.el.btnSettingsMute.addEventListener("click", toggleMute);

    // Control independiente de música de fondo (en menú, HUD y modal Ajustes)
    const toggleMusic = () => {
      this.audio.toggleMusicMute();
      this._syncMusicUI();
    };
    if (this.el.btnGameMusic) this.el.btnGameMusic.addEventListener("click", toggleMusic);
    if (this.el.btnMenuMusic) this.el.btnMenuMusic.addEventListener("click", toggleMusic);
    if (this.el.btnSettingsMusic) this.el.btnSettingsMusic.addEventListener("click", toggleMusic);

    // Cierre de modales
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.closeModal;
        document.getElementById(id)?.classList.add("hidden");
      });
    });

    [this.el.settingsModal, this.el.howtoModal].forEach((modal) => {
      modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.classList.add("hidden");
      });
    });

    // Acciones en partida
    this.el.btnBackMenu.addEventListener("click", () => {
      this.returnToMenu();
    });

    this.el.btnRestartMatch.addEventListener("click", () => {
      this.el.settingsModal.classList.add("hidden");
      const freshSeed = generateBoardSeed();
      const nextCfg = {
        formation: this.prefs.formation,
        fieldType: this.prefs.fieldType,
        matchType: this.prefs.matchType,
        goalLimit: Number(this.prefs.goalLimit),
        aiDifficulty: this.prefs.aiDifficulty,
        boardSeed: freshSeed
      };
      if (this.mode === "online") {
        const nextField =
          this.multiplayer.playerNum === 1 ? this.prefs.fieldType : this.matchConfig.fieldType;
        const rematchCfg = { ...this.matchConfig, fieldType: nextField, boardSeed: freshSeed };
        this.multiplayer.sendRematch(freshSeed, nextField).catch(() => {});
        this.startMatch(this.mode, rematchCfg);
      } else {
        this.startMatch(this.mode, nextCfg);
      }
    });

    this.el.btnNudge.addEventListener("click", () => {
      this._handlePlayerNudge();
    });

    this.el.btnRematch.addEventListener("click", () => {
      this.el.summaryModal.classList.add("hidden");
      const freshSeed = generateBoardSeed();
      const nextField =
        this.mode === "online"
          ? this.multiplayer.playerNum === 1
            ? this.prefs.fieldType
            : this.matchConfig.fieldType
          : this.prefs.fieldType;
      const rematchCfg = { ...this.matchConfig, fieldType: nextField, boardSeed: freshSeed };
      if (this.mode === "online") {
        this.multiplayer.sendRematch(freshSeed, nextField).catch(() => {});
      }
      this.startMatch(this.mode, rematchCfg);
    });

    this.el.btnSummaryMenu.addEventListener("click", () => {
      this.el.summaryModal.classList.add("hidden");
      this.returnToMenu();
    });

    // Redimensionado responsive + detección instantánea de giro vertical <-> horizontal (incluye safe-area iOS)
    const onResize = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      this._syncOrientationGate();
      this._resizeBoard();
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", () => {
      onResize();
      setTimeout(onResize, 150);
      setTimeout(onResize, 320);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", onResize);
      window.visualViewport.addEventListener("scroll", onResize);
    }
    if (window.matchMedia) {
      const portraitMql = window.matchMedia("(max-width: 900px) and (orientation: portrait)");
      const onOrientChange = () => {
        this._syncOrientationGate();
        this._resizeBoard();
      };
      if (portraitMql.addEventListener) {
        portraitMql.addEventListener("change", onOrientChange);
      } else if (portraitMql.addListener) {
        portraitMql.addListener(onOrientChange);
      }
    }

    // Ciclo de vida de pestaña/ventana: cortar audio continuo y cancelar arrastre al ocultarse
    const onHidden = () => {
      if (this.aim.active) {
        this._cancelAim();
      }
      this.audio.handleAppHidden();
      this.lastFrameTs = 0;
    };
    document.addEventListener("visibilitychange", () => {
      if (document.hidden || document.visibilityState !== "visible") {
        onHidden();
      } else {
        this.lastFrameTs = 0;
        this.audio.handleAppVisible();
        if (this.phase === "menu") {
          this._requestMenuRender();
        } else {
          this._ensureLoopRunning();
        }
      }
    });
    window.addEventListener("pagehide", onHidden);

    // Teclado: Escape cancela puntería / cierra modales; Espacio o Escape salta repetición
    window.addEventListener("keydown", (e) => {
      if (this.phase === "replay" && (e.key === " " || e.key === "Escape" || e.key === "Enter")) {
        e.preventDefault();
        this._finishReplay();
        return;
      }
      if (e.key === "Escape") {
        if (this.aim.active) {
          this._cancelAim();
        } else {
          this.el.settingsModal.classList.add("hidden");
          this.el.howtoModal.classList.add("hidden");
        }
      }
    });
  }

  _syncMenuUIFromPrefs() {
    for (const tile of this.el.modeTiles) {
      tile.classList.toggle("is-selected", tile.dataset.mode === this.prefs.mode);
    }

    this._syncSegmentedButtons("aiDifficulty", this.prefs.aiDifficulty);
    this._syncSegmentedButtons("matchType", this.prefs.matchType);
    this._syncSegmentedButtons("goalLimit", this.prefs.goalLimit);
    this._syncSegmentedButtons("formation", this.prefs.formation);
    this._syncSegmentedButtons("fieldType", this.prefs.fieldType);
    this._syncSegmentedButtons("marbleStyle", this.prefs.marbleStyle);
    this._syncSegmentedButtons("aimGuide", this.prefs.aimGuide);

    this.el.aiOptions.classList.toggle("hidden", this.prefs.mode !== "ai");
    this.el.onlinePanel.classList.toggle("hidden", this.prefs.mode !== "online");
    this.el.btnStartMatch.classList.toggle("hidden", this.prefs.mode === "online");
    if (this.prefs.mode === "ai") {
      this.el.btnStartMatch.textContent = "Jugar";
    } else if (this.prefs.mode === "local") {
      this.el.btnStartMatch.textContent = "Jugar";
    }
    this.el.goalLimitGroup.classList.toggle("hidden", this.prefs.matchType !== "goals");
    if (this.el.menuFieldStrip) {
      this.el.menuFieldStrip.classList.remove("hidden");
    }

    if (this.prefs.mode === "online") {
      this._updateOnlinePanel();
    }
  }

  _syncSegmentedButtons(setting, val) {
    document.querySelectorAll(`.segmented[data-setting="${setting}"] .seg-btn`).forEach((btn) => {
      btn.classList.toggle("is-active", String(btn.dataset.value) === String(val));
    });
  }

  _onSettingChanged(setting, val) {
    if (setting === "matchType") {
      this.el.goalLimitGroup.classList.toggle("hidden", val !== "goals");
    } else if (setting === "aiDifficulty") {
      this.ai.setDifficulty(val);
    } else if (setting === "formation" && this.phase === "menu") {
      // Actualizar vista previa de la cancha desenfocada en el menú (render bajo demanda)
      this.world.setFormation(val);
      this.renderer.invalidateBoardCache();
      this._requestMenuRender();
    } else if (setting === "fieldType") {
      const safeField = FIELD_CONFIGS[val] ? val : "classic";
      // Aplicar al instante en el menú o en partida offline (en online el anfitrión define al crear/revancha)
      if (this.phase === "menu" || this.mode !== "online") {
        this.matchConfig.fieldType = safeField;
        this.world.setFieldType(safeField);
        this.renderer.setFieldType(safeField);
        if (this.phase === "menu") {
          this._requestMenuRender();
        }
      }
    } else if (setting === "marbleStyle" && this.phase === "menu") {
      this._requestMenuRender();
    }
  }

  _syncMuteUI() {
    const muted = this.audio.isMuted();
    this.el.btnSettingsMute.textContent = muted ? "Silenciados" : "Activados";
    this.el.btnSettingsMute.setAttribute("aria-pressed", String(muted));
    this.el.btnSettingsMute.classList.toggle("is-active-toggle", !muted);
    this.el.btnGameMute.setAttribute("aria-pressed", String(muted));
    this.el.btnGameMute.classList.toggle("is-active-pill", !muted);
    this.el.muteIcon.textContent = muted ? "🔇" : "🔊";
  }

  _syncMusicUI() {
    const musicMuted = this.audio.isMusicMuted();
    const label = musicMuted ? "Activar música" : "Silenciar música";
    if (this.el.btnSettingsMusic) {
      this.el.btnSettingsMusic.textContent = musicMuted ? "Silenciada" : "Activada";
      this.el.btnSettingsMusic.setAttribute("aria-pressed", String(musicMuted));
      this.el.btnSettingsMusic.classList.toggle("is-active-toggle", !musicMuted);
    }
    for (const btn of [this.el.btnGameMusic, this.el.btnMenuMusic]) {
      if (!btn) continue;
      btn.classList.toggle("is-muted", musicMuted);
      btn.classList.toggle("is-active-pill", !musicMuted);
      btn.setAttribute("aria-pressed", String(musicMuted));
      btn.title = label;
      btn.setAttribute("aria-label", label);
    }
  }

  _syncViewModeUI() {
    const is3D = this.renderer.getViewMode() === "3d";
    this.el.btnViewMode.textContent = is3D ? "3D" : "2D";
    this.el.btnViewMode.classList.toggle("is-3d", is3D);
    this.el.btnViewMode.setAttribute("aria-pressed", String(is3D));
  }

  _initFullscreenControl() {
    const entries = [
      { btn: this.el.btnFullscreen, icon: this.el.fullscreenIcon },
      { btn: this.el.btnMenuFullscreen, icon: this.el.menuFullscreenIcon }
    ].filter((e) => Boolean(e.btn));
    if (entries.length === 0) return;

    const rootEl = document.documentElement;
    const isStandalone =
      (window.matchMedia &&
        (window.matchMedia("(display-mode: standalone)").matches ||
          window.matchMedia("(display-mode: fullscreen)").matches)) ||
      Boolean(window.navigator.standalone);
    const isIOSPhone = /iPhone|iPod/i.test(navigator.userAgent || "");
    const canFullscreen =
      !isStandalone &&
      !isIOSPhone &&
      Boolean(document.fullscreenEnabled && rootEl.requestFullscreen);

    if (!canFullscreen) {
      for (const { btn } of entries) {
        btn.classList.add("hidden");
        btn.classList.remove("is-supported");
      }
      return;
    }

    for (const { btn } of entries) {
      btn.classList.remove("hidden");
      btn.classList.add("is-supported");
    }

    const isFullscreenActive = () =>
      Boolean(document.fullscreenElement || document.webkitFullscreenElement);

    const syncFullscreenUI = () => {
      const active = isFullscreenActive();
      const title = active ? "Salir de pantalla completa" : "Pantalla completa";
      for (const { btn, icon } of entries) {
        btn.setAttribute("aria-pressed", String(active));
        btn.title = title;
        btn.setAttribute("aria-label", title);
        btn.classList.toggle("is-3d", active);
        if (icon) {
          icon.textContent = active ? "⤡" : "⛶";
        }
      }
      setTimeout(() => this._resizeBoard(), 80);
    };

    const toggleFullscreen = async () => {
      this.audio.unlock();
      try {
        if (isFullscreenActive()) {
          if (document.exitFullscreen) await document.exitFullscreen();
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        } else {
          if (rootEl.requestFullscreen) await rootEl.requestFullscreen({ navigationUI: "hide" });
          else if (rootEl.webkitRequestFullscreen) rootEl.webkitRequestFullscreen();
        }
      } catch {
        // Ignorar si el navegador bloquea la transición
      }
    };

    for (const { btn } of entries) {
      btn.addEventListener("click", toggleFullscreen);
    }

    document.addEventListener("fullscreenchange", syncFullscreenUI);
    document.addEventListener("webkitfullscreenchange", syncFullscreenUI);
    syncFullscreenUI();
  }

  _updateOnlinePanel() {
    const configured = this.multiplayer.isConfigured();
    this.el.onlineNotConfigured.classList.toggle("hidden", configured);

    if (!configured) {
      this.el.onlineReady.classList.add("hidden");
      this.el.onlineLobby.classList.add("hidden");
      return;
    }

    const inLobby = Boolean(this.multiplayer.roomCode) && this.phase === "menu";
    this.el.onlineReady.classList.toggle("hidden", inLobby);
    this.el.onlineLobby.classList.toggle("hidden", !inLobby);
    if (this.el.menuFieldStrip) {
      this.el.menuFieldStrip.classList.toggle("hidden", inLobby);
    }
    this.el.onlineStatusMsg.textContent = "";
    this.el.onlineStatusMsg.classList.remove("is-error");
  }

  /**
   * Flujo estilo Clash Royale: si el amigo abre ?sala=CODIGO, salta el menú principal
   * y entra directo a la partida con las reglas del anfitrión.
   */
  _handleInitialUrlRoom() {
    const params = new URLSearchParams(window.location.search);
    const sala = params.get("sala");
    if (!sala) return;

    const code = this.multiplayer.normalizeRoomCode(sala);
    if (!code) return;
    const shortCode = this.multiplayer.formatDisplayCode(code);

    if (!this.multiplayer.isConfigured()) {
      this.prefs.mode = "online";
      this._syncMenuUIFromPrefs();
      this.el.inputRoomCode.value = shortCode;
      return;
    }

    this.isAutoJoining = true;
    this.el.app.classList.add("is-joining");
    this.el.app.classList.remove("is-menu-open");
    this.el.menuScreen.classList.add("hidden");
    this.el.joiningOverlay.classList.remove("hidden");
    this.el.joiningTitle.textContent = `Sala ${shortCode}`;
    this.el.joiningSub.textContent = "Un momento";
    this.el.btnJoiningBack.classList.add("hidden");

    this._joinOnlineRoom(code, true);
  }

  _clearRoomQueryParam() {
    const url = new URL(window.location.href);
    if (url.searchParams.has("sala")) {
      url.searchParams.delete("sala");
      window.history.replaceState({}, "", url.toString());
    }
  }

  /* ==================== FLUJO MULTIJUGADOR ONLINE ==================== */
  async _createOnlineRoom() {
    this.el.onlineStatusMsg.textContent = "Creando sala...";
    this.el.onlineStatusMsg.classList.remove("is-error");
    this.el.btnCreateRoom.disabled = true;

    try {
      // El anfitrión define y guarda las reglas actuales, tipo de cancha y semilla única para la sala
      const cfg = {
        formation: this.prefs.formation,
        fieldType: this.prefs.fieldType,
        matchType: this.prefs.matchType,
        goalLimit: Number(this.prefs.goalLimit),
        aimGuide: this.prefs.aimGuide,
        boardSeed: generateBoardSeed()
      };

      const code = await this.multiplayer.createRoom(cfg, this._buildOnlineCallbacks());
      const shortCode = this.multiplayer.formatDisplayCode(code);
      this.el.lobbyRoomCode.textContent = shortCode;
      this.el.lobbyWaitMsg.textContent = "Esperando a tu rival...";
      this.el.btnWhatsappInvite.href = this.multiplayer.getWhatsAppInviteUrl(code);
      this.el.btnCopyLink.textContent = "Copiar enlace";

      const url = new URL(window.location.href);
      url.searchParams.set("sala", shortCode);
      window.history.replaceState({}, "", url.toString());

      this._updateOnlinePanel();
    } catch (err) {
      this.el.onlineStatusMsg.textContent = err?.message || "No se pudo crear la sala.";
      this.el.onlineStatusMsg.classList.add("is-error");
    } finally {
      this.el.btnCreateRoom.disabled = false;
    }
  }

  async _joinOnlineRoom(rawCode, directFromUrl = false) {
    if (!directFromUrl) {
      this.el.onlineStatusMsg.textContent = "Conectando...";
      this.el.onlineStatusMsg.classList.remove("is-error");
      this.el.btnJoinRoom.disabled = true;
    }

    try {
      const { code, config, roomData } = await this.multiplayer.joinRoom(rawCode, this._buildOnlineCallbacks());
      this.isAutoJoining = false;
      this.el.app.classList.remove("is-joining");
      this.el.joiningOverlay.classList.add("hidden");

      this.startMatch(
        "online",
        {
          formation: config?.formation || "classic",
          fieldType: roomData?.fieldType || config?.fieldType || "classic",
          matchType: config?.matchType || "goals",
          goalLimit: Number(config?.goalLimit || 5),
          aimGuide: config?.aimGuide || this.prefs.aimGuide,
          boardSeed: Number(roomData?.boardSeed || config?.boardSeed || 1)
        },
        roomData
      );
      const shortCode = this.multiplayer.formatDisplayCode(code);
      this.showToast(`Sala ${shortCode} conectada`, 2400);
    } catch (err) {
      const msg = err?.message || "No se pudo unir a la sala.";
      if (directFromUrl) {
        this.el.joiningTitle.textContent = "No se pudo entrar a la sala";
        this.el.joiningSub.textContent = msg;
        this.el.btnJoiningBack.classList.remove("hidden");
      } else {
        this.el.onlineStatusMsg.textContent = msg;
        this.el.onlineStatusMsg.classList.add("is-error");
      }
    } finally {
      this.el.btnJoinRoom.disabled = false;
    }
  }

  _buildOnlineCallbacks() {
    return {
      onMatchReady: (roomData) => {
        if (this.phase === "menu") {
          this.startMatch("online", {
            formation: roomData.config?.formation || this.prefs.formation,
            fieldType: roomData.fieldType || roomData.config?.fieldType || this.prefs.fieldType,
            matchType: roomData.config?.matchType || this.prefs.matchType,
            goalLimit: Number(roomData.config?.goalLimit || this.prefs.goalLimit),
            aimGuide: roomData.config?.aimGuide || this.prefs.aimGuide,
            boardSeed: Number(roomData.boardSeed || roomData.config?.boardSeed || 1)
          });
          this.showToast("Rival conectado", 2400);
        }
      },
      onOpponentStatus: (connected) => {
        if (this.mode !== "online" || this.phase === "menu" || this.phase === "finished") {
          this._clearDisconnectGraceState();
          return;
        }
        if (!connected) {
          // Período de gracia de 8 s antes de avisar desconexión (evita falsos positivos en iOS/móviles)
          if (!this.hasShownDisconnectNotice && !this.disconnectGraceTimer) {
            this.disconnectGraceTimer = setTimeout(() => {
              this.disconnectGraceTimer = null;
              if (this.mode === "online" && this.phase !== "menu" && this.phase !== "finished") {
                this.hasShownDisconnectNotice = true;
                this.showToast("Rival sin conexión", 4000);
              }
            }, OPPONENT_DISCONNECT_GRACE_MS);
          }
        } else {
          // Si reconecta antes de los 8 s, cancelar silenciosamente sin mostrar ningún aviso
          if (this.disconnectGraceTimer) {
            clearTimeout(this.disconnectGraceTimer);
            this.disconnectGraceTimer = null;
          }
          // Mostrar aviso de reconexión únicamente si el usuario llegó a ver el aviso de desconexión
          if (this.hasShownDisconnectNotice) {
            this.hasShownDisconnectNotice = false;
            this.showToast("Rival de vuelta", 2200);
          }
        }
      },
      onRemoteAction: (action) => {
        this._handleRemoteAction(action);
      },
      onRemoteAim: (aimData) => {
        this._handleRemoteAim(aimData);
      },
      onRemoteFinalState: (finalState) => {
        this._handleRemoteFinalState(finalState);
      },
      onRemoteRematch: (roomData) => {
        this.el.summaryModal.classList.add("hidden");
        const nextSeed = Number(roomData?.boardSeed || roomData?.config?.boardSeed || this.matchConfig.boardSeed || 1);
        const nextField = roomData?.fieldType || roomData?.config?.fieldType || this.matchConfig.fieldType || "classic";
        this.startMatch("online", { ...this.matchConfig, fieldType: nextField, boardSeed: nextSeed });
        this.showToast("Revancha", 2200);
      },
      onRoomClosed: () => {
        this._clearDisconnectGraceState();
        if (this.mode === "online" && this.phase !== "menu") {
          this.showToast("La sala fue cerrada.");
          this.returnToMenu();
        }
      }
    };
  }

  _handleRemoteAim(aimData) {
    if (this.mode !== "online" || this.phase === "menu") return;
    if (!aimData || !aimData.active || aimData.player === this.multiplayer.playerNum) {
      this.remoteAim.active = false;
      return;
    }

    const angle = Number(aimData.angle) || 0;
    const power = Math.max(0, Math.min(1, Number(aimData.power) || 0));

    // Guardar siempre aunque estemos terminando los últimos ms de simulación/replay para no perder el gesto
    if (!this.remoteAim.active && this.remoteAim.alpha < 0.05) {
      this.remoteAim.displayAngle = angle;
      this.remoteAim.displayPower = power;
    }
    this.remoteAim.active = true;
    this.remoteAim.player = aimData.player;
    this.remoteAim.targetAngle = angle;
    this.remoteAim.targetPower = power;
  }

  _handleRemoteAction(action) {
    if (this.mode !== "online" || this.phase === "menu") return;
    this.onlineSeq = Math.max(this.onlineSeq, action.seq || 0);
    this.remoteAim.active = false;
    this.remoteAim.alpha = 0;
    this.ballReconcile.active = false;
    this.remotePlayback.active = false;

    if (action.type === "nudge") {
      this.world.ball.x = action.x;
      this.world.ball.y = action.y;
      this.world.ball.vx = 0;
      this.world.ball.vy = 0;
      this.audio.playNudge();
      this.showToast("Rival despegó la pelota", 1800);
      return;
    }

    if (action.type === "shot") {
      if (this.phase === "replay" || this.phase === "replay_transition" || this.phase === "goal_celebration") {
        this._finishReplay(true);
      }
      this.world.resetBall(action.startX, action.startY);
      this.currentTurn = action.player;
      this._beginStrike(action.angle, action.power, action.player, true, action.traj || null);
    }
  }

  _handleRemoteFinalState(finalState) {
    if (this.mode !== "online") return;
    if (
      this.phase === "striking" ||
      this.phase === "simulating" ||
      this.phase === "goal_celebration" ||
      this.phase === "replay_transition" ||
      this.phase === "replay"
    ) {
      this.pendingRemoteFinalState = finalState;
      return;
    }
    this._applyAuthoritativeState(finalState);
  }

  _applyAuthoritativeState(st) {
    this.pendingRemoteFinalState = null;
    this.scores = { p1: st.scores?.p1 ?? this.scores.p1, p2: st.scores?.p2 ?? this.scores.p2 };
    this.timeLeft = st.timeLeft ?? this.timeLeft;
    this.goldenGoal = Boolean(st.goldenGoal);
    this.currentTurn = st.nextTurn || this.currentTurn;
    if (st.stats) {
      this.stats = st.stats;
    }

    if (st.winner) {
      this.ballReconcile.active = false;
      this.winner = st.winner;
      this._enterFinishedState();
      return;
    }

    this.remoteAim.active = false;
    this.remoteAim.alpha = 0;

    // Si hay una pequeña diferencia residual tras un tiro normal, interpolar suavemente (~120 ms)
    // en lugar de teletransportar la polca de golpe.
    const diff = Math.hypot(st.ballX - this.world.ball.x, st.ballY - this.world.ball.y);
    if (st.scoredBy === 0 && diff > 0.4 && diff < 260) {
      this.world.ball.vx = 0;
      this.world.ball.vy = 0;
      this.world.goalScoredBy = 0;
      this.ballReconcile = {
        active: true,
        elapsed: 0,
        duration: RECONCILE_DURATION,
        fromX: this.world.ball.x,
        fromY: this.world.ball.y,
        toX: st.ballX,
        toY: st.ballY
      };
    } else {
      this.ballReconcile.active = false;
      this.world.resetBall(st.ballX, st.ballY);
      if (st.scoredBy !== 0) {
        this.renderer.resetBallDirt();
      }
    }

    this.nudgeUsedThisTurn = false;
    this.phase = "ready";
    this._updateHUD();
  }

  /* ==================== INICIO / REINICIO DE PARTIDO ==================== */
  startMatch(mode, config, initialRoomData = null) {
    this.mode = mode;
    this.isAutoJoining = false;
    const resolvedBoardSeed =
      mode === "online"
        ? Number(config.boardSeed || initialRoomData?.boardSeed || initialRoomData?.config?.boardSeed || 1)
        : Number(config.boardSeed || generateBoardSeed());

    const resolvedFieldType = FIELD_CONFIGS[config.fieldType]
      ? config.fieldType
      : FIELD_CONFIGS[initialRoomData?.fieldType]
        ? initialRoomData.fieldType
        : FIELD_CONFIGS[initialRoomData?.config?.fieldType]
          ? initialRoomData.config.fieldType
          : this.prefs.fieldType || "classic";

    this.matchConfig = {
      formation: FORMATIONS[config.formation] ? config.formation : "classic",
      fieldType: resolvedFieldType,
      matchType: config.matchType === "time" ? "time" : "goals",
      goalLimit: Number(config.goalLimit || 5),
      aimGuide: ["full", "short", "none"].includes(config.aimGuide) ? config.aimGuide : this.prefs.aimGuide,
      aiDifficulty: config.aiDifficulty || this.prefs.aiDifficulty,
      boardSeed: resolvedBoardSeed
    };

    this._cancelPendingConfettiTimer();
    this._clearDisconnectGraceState();
    this.ai.setDifficulty(this.matchConfig.aiDifficulty);
    this.audio.stopRollingSound(true);
    this.audio.stopGoalCelebration(0.1);
    this.world.setFormation(this.matchConfig.formation);
    this.world.setFieldType(this.matchConfig.fieldType);
    this.world.setBoardSeed(this.matchConfig.boardSeed);
    this.world.resetVibrations();
    this.renderer.clearEffects();
    this.renderer.setFieldType(this.matchConfig.fieldType);
    this.renderer.resetBallDirt();
    this.renderer.setPerspectiveFlip(this._isFlipped());
    this.renderer.invalidateBoardCache();

    this.scores = {
      p1: initialRoomData?.scores?.p1 || 0,
      p2: initialRoomData?.scores?.p2 || 0
    };
    this.kickoffCount = 0;
    this._resetBallForKickoff();
    this.currentTurn = initialRoomData?.turn || 1;
    this.onlineSeq = initialRoomData?.actionSeq || 0;
    this.timeLeft = TIMED_MATCH_SECONDS;
    this.goldenGoal = false;
    this.winner = 0;
    this.stats = createEmptyStats();
    this.nudgeUsedThisTurn = false;
    this.hasFirstShotOccurred = false;

    this.aim.active = false;
    this.aim.pointerId = null;
    this._sentActiveAim = false;
    this.remoteAim.active = false;
    this.remoteAim.alpha = 0;
    this.remotePlayback.active = false;
    this.ballReconcile.active = false;
    this.strike.active = false;
    this.aiPlan = null;
    this.aiDelayTimer = 0;
    this.replayBuffer = [];
    this.replayFrames = [];
    this.pendingGoalBy = 0;
    this.goalCelebrationTimer = 0;
    this.goalPostRecordTimer = 0;
    this.replayTransitionTimer = 0;
    this.confettiDelayTimer = null;
    this.pendingRemoteFinalState = null;

    // Transición limpia de menú a juego (quita desenfoque de la cancha)
    this.el.app.classList.remove("is-menu-open", "is-joining");
    this.el.menuScreen.classList.add("hidden");
    this.el.joiningOverlay.classList.add("hidden");
    this.el.gameHud.classList.remove("hidden");
    this.el.goalBanner.classList.add("hidden");
    this.el.replayFlash.classList.add("hidden");
    this.el.replayHud.classList.add("hidden");
    this.el.summaryModal.classList.add("hidden");

    // Etiquetas compactas y coherentes en el marcador superior (AZUL vs ROJO)
    this.el.labelBlue.textContent = "AZUL";
    this.el.labelRed.textContent = "ROJO";

    // Insignia compacta de código de sala (4 dígitos)
    if (this.mode === "online" && this.multiplayer.roomCode) {
      this.el.hudRoomBadge.textContent = `#${this.multiplayer.formatDisplayCode()}`;
      this.el.hudRoomBadge.classList.remove("hidden");
    } else {
      this.el.hudRoomBadge.classList.add("hidden");
    }

    this.phase = "ready";
    this.lastFrameTs = 0;
    this.renderer.resetAimZoom();
    this._resizeBoard();
    this._updateHUD();
    this._ensureLoopRunning();
  }

  _resetBallForKickoff() {
    this.kickoffCount += 1;
    if (this.mode === "online") {
      // Semilla determinista idéntica en ambos dispositivos online (sin cambiar estructura de Firebase)
      const key = `${this.multiplayer.roomCode || "room"}:${this.matchConfig.boardSeed}:${this.scores.p1}-${this.scores.p2}:${this.kickoffCount}`;
      return this.world.resetBallForKickoff(key);
    }
    return this.world.resetBallForKickoff(null);
  }

  returnToMenu() {
    this._cancelAim();
    this._cancelPendingConfettiTimer();
    this._clearDisconnectGraceState();
    this.audio.stopRollingSound(true);
    this.audio.stopGoalCelebration(0.15);
    this.renderer.clearEffects();
    this.renderer.resetAimZoom();
    if (this.mode === "online") {
      this.multiplayer.leaveRoom();
      this._clearRoomQueryParam();
    }
    this.phase = "menu";
    this.mode = this.prefs.mode;
    this.renderer.setPerspectiveFlip(false);
    this.world.setFormation(this.prefs.formation);
    this.world.setFieldType(this.prefs.fieldType);
    this.world.resetBall(BOARD.CENTER_X, BOARD.CENTER_Y);
    this.world.resetVibrations();
    this.renderer.setFieldType(this.prefs.fieldType);
    this.renderer.resetBallDirt();
    this.renderer.invalidateBoardCache();

    this.el.app.classList.add("is-menu-open");
    this.el.app.classList.remove("is-joining");
    this.el.menuScreen.classList.remove("hidden");
    this.el.joiningOverlay.classList.add("hidden");
    this.el.gameHud.classList.add("hidden");
    this.el.goalBanner.classList.add("hidden");
    this.el.replayFlash.classList.add("hidden");
    this.el.replayHud.classList.add("hidden");
    this.el.summaryModal.classList.add("hidden");
    this.el.settingsModal.classList.add("hidden");

    this._syncMenuUIFromPrefs();
    this._resizeBoard();
    this._requestMenuRender();
  }

  _resizeBoard() {
    this.renderer.resize(this.el.canvasStage, this._isFlipped());
    if (this.phase === "menu") {
      this._requestMenuRender();
    } else {
      this._updateTimerDisplay();
    }
  }

  /* ==================== CONTROLES MOUSE & TOUCH ==================== */
  _canLocalPlayerAct() {
    if (this.phase !== "ready") return false;
    if (this.mode === "local") return true;
    if (this.mode === "ai") return this.currentTurn === 1;
    if (this.mode === "online") return this.currentTurn === this.multiplayer.playerNum;
    return false;
  }

  _bindCanvasInput() {
    const canvas = this.el.canvas;

    canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.aim.active) this._cancelAim();
    });

    // Tocar en cualquier parte de la cancha durante la repetición permite saltarla
    this.el.canvasStage.addEventListener("pointerdown", (e) => {
      if (this.isPortraitBlocked) return;
      if (this.phase === "replay") {
        e.preventDefault();
        this._finishReplay();
      }
    });

    canvas.addEventListener(
      "pointerdown",
      (e) => {
        if (this.isPortraitBlocked) return;
        if (e.button === 2) {
          if (this.aim.active) this._cancelAim();
          return;
        }
        if (this.phase === "replay") return;
        this.audio.unlock();
        if (!this._canLocalPlayerAct()) return;
        // Ignorar dedos adicionales mientras ya hay un arrastre activo (multi-touch seguro en Android)
        if (this.aim.active) return;

        // Si estaba terminando la micro-interpolación de 120 ms, fijar destino final antes de apuntar
        if (this.ballReconcile.active) {
          this.world.resetBall(this.ballReconcile.toX, this.ballReconcile.toY);
          this.ballReconcile.active = false;
        }

        // Resortera (slingshot) global desacoplada del zoom: raycasting siempre contra la cámara base
        // para que el acercamiento dinámico 1.4x nunca desplace ni haga "resbalar" el ángulo ni la potencia.
        const isPlayer2 = this._isFlipped();
        const visTouchBase = this.renderer.clientToVisualBase(e.clientX, e.clientY);
        const visTouchActive = this.renderer.clientToVisual(e.clientX, e.clientY);
        const physTouch = visualToPhysics(visTouchActive.x, visTouchActive.y, isPlayer2);
        const physDist = Math.hypot(physTouch.x - this.world.ball.x, physTouch.y - this.world.ball.y);
        const screenDist = this.renderer.screenDistToBall(e.clientX, e.clientY, this.world.ball);
        const visBall = physicsToVisual(this.world.ball.x, this.world.ball.y, isPlayer2);

        const nearBall = physDist <= 64 || screenDist <= 46;
        const anchorVis = nearBall && this.renderer.getAimZoomProgress() < 0.08 ? visBall : visTouchBase;

        e.preventDefault();
        this.aim.active = true;
        this.aim.pointerId = e.pointerId;
        this.aim.anchorVisX = anchorVis.x;
        this.aim.anchorVisY = anchorVis.y;
        this.aim.power = 0;
        this.aim.angle = visualAngleToPhysics(0, isPlayer2);
        canvas.classList.add("is-aiming");
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignorar si el navegador no soporta capture
        }
        this._updateAimFromPointer(e.clientX, e.clientY);
      },
      { passive: false }
    );

    canvas.addEventListener(
      "pointermove",
      (e) => {
        if (!this.aim.active || e.pointerId !== this.aim.pointerId) return;
        e.preventDefault();
        this._updateAimFromPointer(e.clientX, e.clientY);
      },
      { passive: false }
    );

    const releasePointer = (e) => {
      if (!this.aim.active || e.pointerId !== this.aim.pointerId) return;
      e.preventDefault();
      this.audio.unlock();
      this._updateAimFromPointer(e.clientX, e.clientY);

      const power = this.aim.power;
      const physicsAngle = this.aim.angle;
      const willShoot = power >= 0.04;
      this._cancelAim(!willShoot);

      if (willShoot) {
        this._executeHumanShot(physicsAngle, power);
      }
    };

    const abortAim = (e) => {
      if (!this.aim.active) return;
      if (e && e.pointerId !== undefined && e.pointerId !== this.aim.pointerId) return;
      this._cancelAim(true);
    };

    canvas.addEventListener("pointerup", releasePointer, { passive: false });
    canvas.addEventListener("pointercancel", abortAim);
    canvas.addEventListener("lostpointercapture", abortAim);
    window.addEventListener("blur", () => {
      if (this.aim.active) this._cancelAim(true);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" && this.aim.active) {
        this._cancelAim(true);
      }
    });
  }

  _updateAimFromPointer(clientX, clientY) {
    const isPlayer2 = this._isFlipped();
    // Calcular el arrastre usando la cámara base sin zoom ni pan (cero deriva mientras la cámara se acerca)
    const visPtr = this.renderer.clientToVisualBase(clientX, clientY);
    const visDx = this.aim.anchorVisX - visPtr.x;
    const visDy = this.aim.anchorVisY - visPtr.y;
    const dist = Math.hypot(visDx, visDy);

    const deadzone = 14;
    const maxPull = 165;

    if (dist < deadzone) {
      this.aim.power = 0;
      if (this.mode === "online" && this._sentActiveAim) {
        this._sentActiveAim = false;
        this.multiplayer.sendAim({ active: false });
      }
      return;
    }

    // Convertir el ángulo visual a ángulo de física (invirtiendo 180° para J2) antes de simular y enviar a Firebase
    const visualAngle = Math.atan2(visDy, visDx);
    this.aim.angle = visualAngleToPhysics(visualAngle, isPlayer2);
    this.aim.power = Math.max(0, Math.min(1, (dist - deadzone) / (maxPull - deadzone)));

    // Enviar apuntado en vivo (throttled a 80 ms) para que el rival vea nuestra paletita 3D
    if (this.mode === "online") {
      this._sentActiveAim = true;
      this.multiplayer.sendAim({
        active: true,
        angle: this.aim.angle,
        power: this.aim.power
      });
    }
  }

  _cancelAim(notifyOnline = true) {
    const hadSentAim = this._sentActiveAim;
    if (this.aim.pointerId !== null) {
      try {
        this.el.canvas.releasePointerCapture(this.aim.pointerId);
      } catch {
        // Ignorar
      }
    }
    this.aim.active = false;
    this.aim.pointerId = null;
    this.aim.power = 0;
    this._sentActiveAim = false;
    this.el.canvas.classList.remove("is-aiming");

    if (notifyOnline && hadSentAim && this.mode === "online") {
      this.multiplayer.sendAim({ active: false });
    }
  }

  _handlePlayerNudge() {
    if (!this._canLocalPlayerAct() || this.nudgeUsedThisTurn) return;
    if (!this.world.isBallWedged()) return;

    const res = this.world.nudgeBall();
    if (!res.moved) return;

    this.nudgeUsedThisTurn = true;
    this.audio.playNudge();
    this._updateHUD();
    this.showToast("Pelota despegada", 1400);

    if (this.mode === "online") {
      this.onlineSeq += 1;
      this.multiplayer.sendNudge({ seq: this.onlineSeq, x: res.x, y: res.y }).catch(() => {});
    }
  }

  _executeHumanShot(angle, power) {
    this.hasFirstShotOccurred = true;
    const shooter = this.currentTurn;
    // Cuantizar localmente con la misma precisión enviada a Firebase
    const startX = Number(this.world.ball.x.toFixed(2));
    const startY = Number(this.world.ball.y.toFixed(2));
    const qPower = Number(Math.max(0.04, Math.min(1, power)).toFixed(4));
    // [SKILL-TUNING] Aplicar imprecisión de zona roja ANTES de grabar trayectoria online y lanzar la pelota (antes: ángulo directo)
    const tunedAngle = SKILL_TUNING.enabled ? applyRedZoneJitter(angle, qPower) : angle;
    const qAngle = Number(Math.atan2(Math.sin(tunedAngle), Math.cos(tunedAngle)).toFixed(5));
    this.world.ball.x = startX;
    this.world.ball.y = startY;

    let traj = null;
    if (this.mode === "online") {
      // Pre-calcular trayectoria autoritativa (< 2 ms) para que ambos dispositivos reproduzcan
      // exactamente el mismo recorrido pixel a pixel sin divergencias entre motores JS ni saltos.
      traj = this.world.recordAuthoritativeShot(startX, startY, qAngle, qPower, shooter);
      this.onlineSeq += 1;
      this.multiplayer
        .sendShot({ seq: this.onlineSeq, startX, startY, angle: qAngle, power: qPower, traj })
        .catch(() => {});
    }

    this._beginStrike(qAngle, qPower, shooter, false, null);
  }

  _beginStrike(angle, power, shooter, isRemote = false, traj = null) {
    this.ballReconcile.active = false;
    this.remoteAim.active = false;
    this.remoteAim.alpha = 0;
    this.remotePlayback.active = false;
    this.replayStepCounter = 0;
    this.strike = {
      active: true,
      elapsed: 0,
      duration: 0.165,
      launched: false,
      bx: this.world.ball.x,
      by: this.world.ball.y,
      angle,
      power,
      shooter,
      isRemote,
      traj
    };
    this.phase = "striking";
    this.el.btnNudge.classList.add("hidden");
    this.replayBuffer = [];
  }

  /* ==================== BUCLE DE JUEGO Y SIMULACIÓN ==================== */
  _loop(ts) {
    this.rafId = null;

    if (this.isPortraitBlocked) {
      this.audio.stopRollingSound(true);
      this.lastFrameTs = ts;
      return;
    }

    if (this.phase === "menu") {
      // Render bajo demanda en el menú: dibuja 1 frame solo cuando cambia cancha/formación/tamaño y pausa la GPU
      if (this.menuDirty) {
        this.menuDirty = false;
        this._renderFrame();
      }
      this.lastFrameTs = 0;
      return;
    }

    if (!this.lastFrameTs) this.lastFrameTs = ts;
    const rawDt = Math.min(0.05, Math.max(0, (ts - this.lastFrameTs) / 1000));
    this.lastFrameTs = ts;
    this.elapsedTime += rawDt;

    this._update(rawDt);
    this._renderFrame();

    this.rafId = requestAnimationFrame((nextTs) => this._loop(nextTs));
  }

  _update(dt) {
    // En la repetición, escalar partículas y confeti 3D al mismo factor de cámara lenta (~0.34x)
    this.renderer.updateParticles(dt, this.phase === "replay" ? REPLAY_SPEED : 1);

    // Zoom dinámico suave (1.4x) con encuadre direccional (look-ahead) solo mientras el jugador local apunta
    const localAimZoomActive =
      this.phase === "ready" && this.aim.active && this._canLocalPlayerAct();
    this.renderer.updateAimCamera(
      dt,
      localAimZoomActive
        ? {
            active: true,
            ballX: this.world.ball.x,
            ballY: this.world.ball.y,
            angle: this.aim.angle,
            power: this.aim.power,
            attackSignX: this.mode === "local" && this.currentTurn === 2 ? -1 : 1
          }
        : null
    );

    // Temporizador del modo "Por tiempo" (pausa durante celebración, transición, repetición y fin)
    const isGoalSequence =
      this.phase === "goal_celebration" ||
      this.phase === "replay_transition" ||
      this.phase === "replay" ||
      this.phase === "finished";

    if (this.matchConfig.matchType === "time" && !this.goldenGoal && !isGoalSequence) {
      this.timeLeft = Math.max(0, this.timeLeft - dt);
      if (this.timeLeft <= 0 && this.phase === "ready") {
        this._handleTimeExpired();
      }
      this._updateTimerDisplay();
    }

    // Estado: Esperando turno (dispara IA si corresponde; interpola reconciliación y paletita rival)
    if (this.phase === "ready") {
      this.world.updateVibrations(dt);

      // Reconciliación suave (~120 ms) de cualquier micro-diferencia residual en modo online
      if (this.ballReconcile.active) {
        this.ballReconcile.elapsed += dt;
        const t = Math.min(1, this.ballReconcile.elapsed / this.ballReconcile.duration);
        const ease = 1 - Math.pow(1 - t, 3);
        this.world.ball.x = lerp(this.ballReconcile.fromX, this.ballReconcile.toX, ease);
        this.world.ball.y = lerp(this.ballReconcile.fromY, this.ballReconcile.toY, ease);
        if (t >= 1) {
          this.world.ball.x = this.ballReconcile.toX;
          this.world.ball.y = this.ballReconcile.toY;
          this.ballReconcile.active = false;
        }
      }

      // Interpolación fluida a 60fps de la paletita 3D del rival apuntando en vivo
      if (this.mode === "online" && !this._canLocalPlayerAct()) {
        const smooth = 1 - Math.exp(-15 * dt);
        const angleDiff = Math.atan2(
          Math.sin(this.remoteAim.targetAngle - this.remoteAim.displayAngle),
          Math.cos(this.remoteAim.targetAngle - this.remoteAim.displayAngle)
        );
        this.remoteAim.displayAngle += angleDiff * smooth;
        this.remoteAim.displayPower = lerp(this.remoteAim.displayPower, this.remoteAim.targetPower, smooth);
        const targetAlpha = this.remoteAim.active ? 1 : 0;
        this.remoteAim.alpha = lerp(this.remoteAim.alpha, targetAlpha, 1 - Math.exp(-16 * dt));
      } else {
        this.remoteAim.alpha = 0;
      }

      if (this.mode === "ai" && this.currentTurn === 2) {
        this.aiDelayTimer += dt;
        if (this.aiDelayTimer >= 0.28) {
          this.aiDelayTimer = 0;
          if (this.world.isBallWedged() && !this.nudgeUsedThisTurn) {
            const nudged = this.world.nudgeBall();
            if (nudged.moved) {
              this.nudgeUsedThisTurn = true;
              this.audio.playNudge();
            }
          }
          this.aiPlan = this.ai.planTurn(this.world);
          this.phase = "ai_thinking";
        }
      }
      return;
    }

    // Estado: IA pensando y corrigiendo la paletita (~1 s)
    if (this.phase === "ai_thinking" && this.aiPlan) {
      this.world.updateVibrations(dt);
      const done = this.ai.updateThinking(this.aiPlan, dt);
      if (done) {
        const { targetAngle, targetPower } = this.aiPlan;
        this.aiPlan = null;
        this._beginStrike(targetAngle, targetPower, 2, false);
      }
      return;
    }

    // Estado: Animación de golpe de la paletita
    if (this.phase === "striking") {
      this.world.updateVibrations(dt);
      this.strike.elapsed += dt;
      const progress = Math.min(1, this.strike.elapsed / this.strike.duration);

      const isRedStrike = this._isRedTeamPlayer(this.strike.shooter);
      this.replayBuffer.push(
        this.world.captureSnapshot({
          visible: true,
          bx: this.strike.bx,
          by: this.strike.by,
          angle: this.strike.angle,
          power: this.strike.power,
          isStriking: true,
          strikeProgress: progress,
          alpha: 1,
          isOpponent: isRedStrike
        })
      );

      if (!this.strike.launched && progress >= 0.55) {
        this.strike.launched = true;
        const speed = this.world.launchBall(this.strike.angle, this.strike.power, this.strike.shooter);
        this.audio.playPaddleHit(this.strike.power);
        this.renderer.spawnImpactParticles(
          this.strike.bx - Math.cos(this.strike.angle) * BOARD.BALL_RADIUS,
          this.strike.by - Math.sin(this.strike.angle) * BOARD.BALL_RADIUS,
          "paddle",
          0.4 + this.strike.power * 0.6
        );
        if (this.strike.power > 0.75) {
          const shakeK = Math.min(1, (this.strike.power - 0.75) / 0.25);
          this.renderer.triggerImpactShake(
            0.32 + shakeK * 0.58,
            Math.cos(this.strike.angle),
            Math.sin(this.strike.angle)
          );
        }

        const st = this.stats[this.strike.shooter];
        if (st && speed > st.maxSpeed) {
          st.maxSpeed = speed;
          st.maxPower = Math.round(this.strike.power * 100);
        }

        // Si es un disparo remoto con trayectoria autoritativa, reproducirla con exactitud
        if (this.strike.isRemote && this.strike.traj && Array.isArray(this.strike.traj.pts) && this.strike.traj.pts.length >= 4) {
          this.world.ball.vx = 0;
          this.world.ball.vy = 0;
          this.remotePlayback = {
            active: true,
            traj: this.strike.traj,
            cursor: 0,
            nextEvIdx: 0,
            shooter: this.strike.shooter,
            snapAcc: 0
          };
        } else {
          this.remotePlayback.active = false;
        }

        this.phase = "simulating";
        this.accumulator = 0;
      }
      return;
    }

    // Estado: Simulación física de la polca en movimiento (o reproducción exacta de trayectoria autoritativa)
    if (this.phase === "simulating") {
      if (this.strike.active) {
        this.strike.elapsed += dt;
        if (this.strike.elapsed >= this.strike.duration + 0.12) {
          this.strike.active = false;
        }
      }

      if (this.remotePlayback.active) {
        this._stepRemoteTrajectoryPlayback(dt, false);
        return;
      }

      this.accumulator += dt;
      while (this.accumulator >= FIXED_DT) {
        this.accumulator -= FIXED_DT;
        const events = this.world.step(FIXED_DT);
        this._handlePhysicsEvents(events);

        this.replayStepCounter += 1;
        if (this.replayStepCounter % 2 === 0) {
          const curSpeed = Math.hypot(this.world.ball.vx, this.world.ball.vy);
          this.renderer.recordBallTrail(this.world.ball.x, this.world.ball.y, curSpeed);

          const paddleSnap = this.strike.active ? this._getActivePaddleState() : null;
          this.replayBuffer.push(this.world.captureSnapshot(paddleSnap));
          if (this.replayBuffer.length > REPLAY_MAX_FRAMES) {
            this.replayBuffer.shift();
          }
        }

        if (this.phase !== "simulating") {
          this.audio.stopRollingSound(false);
          return;
        }

        if (!this.world.isBallMoving()) {
          this.audio.stopRollingSound(false);
          this._onShotSettled();
          return;
        }
      }

      // Actualizar sonido continuo y dinámico de bolita rodando según pelota y superficie
      const liveSpeed = Math.hypot(this.world.ball.vx, this.world.ball.vy);
      this.audio.updateRollingSound(liveSpeed, this.prefs.marbleStyle, this.matchConfig.fieldType);
      return;
    }

    // Silenciar suavemente la rodadura fuera de la simulación activa
    this.audio.stopRollingSound(false);

    // Fase 1 de gol: Celebración (1.5 s) mientras vibra la red y luce el cartel ¡GOL!
    if (this.phase === "goal_celebration") {
      if (this.remotePlayback.active) {
        this._stepRemoteTrajectoryPlayback(dt, true);
      } else {
        this.accumulator += dt;
        while (this.accumulator >= FIXED_DT) {
          this.accumulator -= FIXED_DT;
          const events = this.world.step(FIXED_DT);
          this._handlePhysicsEvents(events);

          if (this.goalPostRecordTimer > 0) {
            this.goalPostRecordTimer -= FIXED_DT;
            this.replayStepCounter += 1;
            if (this.replayStepCounter % 2 === 0) {
              this.replayBuffer.push(this.world.captureSnapshot(null));
              if (this.replayBuffer.length > REPLAY_MAX_FRAMES) {
                this.replayBuffer.shift();
              }
            }
          }
        }
      }

      this.goalCelebrationTimer -= dt;
      if (this.goalCelebrationTimer <= 0) {
        this.remotePlayback.active = false;
        this._beginReplayTransition();
      }
      return;
    }

    // Fase 2 de gol: Transición breve (0.3 s) hacia la repetición
    if (this.phase === "replay_transition") {
      this.world.updateVibrations(dt);
      this.replayTransitionTimer -= dt;
      if (this.replayTransitionTimer <= 0) {
        this.el.replayFlash.classList.add("hidden");
        this._startReplay();
      }
      return;
    }

    // Fase 3 de gol: Repetición en cámara lenta (últimos 2.5 s) + confeti sincronizado al cruce de gol
    if (this.phase === "replay") {
      this.replayCursor += dt * 60 * REPLAY_SPEED;

      if (
        !this.replayGoalMeta.exitTriggered &&
        this.matchConfig.fieldType === "dirt" &&
        this.replayCursor >= this.replayGoalMeta.crossIdx
      ) {
        this.replayGoalMeta.exitTriggered = true;
        this.renderer.startReplayGoalExit(
          this.replayGoalMeta.crossX,
          this.replayGoalMeta.crossY,
          this.replayGoalMeta.crossVx,
          this.replayGoalMeta.crossVy
        );
      }

      if (
        !this.replayGoalMeta.triggered &&
        this.replayGoalMeta.scoredBy !== 0 &&
        this.replayCursor >= this.replayGoalMeta.frameIdx
      ) {
        this.replayGoalMeta.triggered = true;
        this.renderer.triggerGoalCelebration(
          this.replayGoalMeta.scoredBy,
          this.replayGoalMeta.goalX,
          this.replayGoalMeta.goalY,
          { shake: false }
        );
      }

      if (this.replayCursor >= this.replayFrames.length - 1) {
        this._finishReplay();
      }
    }
  }

  /**
   * Reproduce en el receptor la trayectoria autoritativa exacta grabada por el tirador:
   * garantiza 0 px de divergencia entre Chrome/V8, Safari/WebKit y pantallas de 60/120 Hz.
   */
  _stepRemoteTrajectoryPlayback(dt, isInGoalCelebration) {
    const pb = this.remotePlayback;
    const traj = pb.traj;
    if (!traj || !Array.isArray(traj.pts)) {
      pb.active = false;
      return;
    }

    this.world.updateVibrations(dt);

    const hz = traj.hz || 30;
    const totalPts = Math.floor(traj.pts.length / 2);
    const maxIdx = Math.max(0, totalPts - 1);

    const prevX = this.world.ball.x;
    const prevY = this.world.ball.y;

    pb.cursor = Math.min(maxIdx, pb.cursor + dt * hz);

    const i0 = Math.min(maxIdx, Math.floor(pb.cursor));
    const i1 = Math.min(maxIdx, i0 + 1);
    const frac = pb.cursor - i0;

    const x0 = traj.pts[i0 * 2] / 10;
    const y0 = traj.pts[i0 * 2 + 1] / 10;
    const x1 = traj.pts[i1 * 2] / 10;
    const y1 = traj.pts[i1 * 2 + 1] / 10;

    this.world.ball.x = lerp(x0, x1, frac);
    this.world.ball.y = lerp(y0, y1, frac);

    const curSpeed = dt > 0.0001 ? Math.hypot(this.world.ball.x - prevX, this.world.ball.y - prevY) / dt : 0;
    this.renderer.recordBallTrail(this.world.ball.x, this.world.ball.y, curSpeed);
    if (!isInGoalCelebration) {
      this.audio.updateRollingSound(curSpeed, this.prefs.marbleStyle, this.matchConfig.fieldType);
    } else {
      this.audio.stopRollingSound(false);
    }

    // Disparar eventos de impacto sincronizados (sonidos, vibración de cuerdas, clavos, chispas y gol)
    const evs = Array.isArray(traj.evs) ? traj.evs : [];
    const syntheticEvents = [];
    while (pb.nextEvIdx < evs.length && evs[pb.nextEvIdx][0] <= pb.cursor + 0.01) {
      const ev = evs[pb.nextEvIdx++];
      const code = ev[1];
      if (code === "n") {
        syntheticEvents.push({
          type: "nail",
          x: ev[2],
          y: ev[3],
          speed: ev[4],
          id: ev[5] || "",
          nx: ev[6] || 0,
          ny: ev[7] || 0
        });
      } else if (code === "p") {
        syntheticEvents.push({
          type: "post",
          x: ev[2],
          y: ev[3],
          speed: ev[4],
          id: ev[5] || "",
          nx: ev[6] || 0,
          ny: ev[7] || 0
        });
      } else if (code === "s") {
        const seg = this.world.strings[ev[5]];
        if (seg) {
          seg.vibT = ev[6] ?? 0.5;
          seg.vibAmp = Math.min(18, Math.max(seg.vibAmp, (ev[4] || 300) * 0.017));
          seg.vibPhase = 0;
          seg.vibDir = ev[7] ?? 1;
        }
        syntheticEvents.push({ type: "string", x: ev[2], y: ev[3], speed: ev[4] });
      } else if (code === "m") {
        const seg = this.world.netSegments[ev[5]];
        if (seg) {
          seg.vibT = ev[6] ?? 0.5;
          seg.vibAmp = Math.min(12, Math.max(seg.vibAmp, (ev[4] || 220) * 0.014));
          seg.vibPhase = 0;
          seg.vibDir = ev[7] ?? 1;
        }
        syntheticEvents.push({ type: "net", x: ev[2], y: ev[3], speed: ev[4] });
      } else if (code === "o") {
        syntheticEvents.push({ type: "shotOnGoal", shooter: ev[2] });
      } else if (code === "g") {
        syntheticEvents.push({ type: "goal", scoredBy: ev[2], x: ev[3], y: ev[4] });
      }
    }

    if (syntheticEvents.length > 0) {
      this._handlePhysicsEvents(syntheticEvents);
    }

    // Grabar snapshots a 60 Hz para el Replay en cámara lenta del receptor
    pb.snapAcc += dt;
    const snapStep = 1 / 60;
    while (pb.snapAcc >= snapStep) {
      pb.snapAcc -= snapStep;
      if (!isInGoalCelebration || this.goalPostRecordTimer > 0) {
        if (isInGoalCelebration) this.goalPostRecordTimer -= snapStep;
        const paddleSnap = this.strike.active ? this._getActivePaddleState() : null;
        this.replayBuffer.push(this.world.captureSnapshot(paddleSnap));
        if (this.replayBuffer.length > REPLAY_MAX_FRAMES) {
          this.replayBuffer.shift();
        }
      }
    }

    // Al llegar al punto final exacto
    if (pb.cursor >= maxIdx && !isInGoalCelebration && this.phase === "simulating") {
      this.audio.stopRollingSound(false);
      this.world.ball.x = traj.finalX;
      this.world.ball.y = traj.finalY;
      this.world.ball.vx = 0;
      this.world.ball.vy = 0;
      pb.active = false;
      this._onShotSettled();
    }
  }

  _handlePhysicsEvents(events) {
    const shooter = this.world.activeShooter;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (e.type === "nail") {
        this.audio.playNailHit(e.speed);
        this.renderer.spawnImpactParticles(e.x, e.y, "nail", Math.min(1, e.speed / 750));
        this.renderer.triggerNailVibration(e.id, e.x, e.y, e.nx || 0, e.ny || 0, e.speed);
        if (e.speed >= 450) {
          const shakeK = Math.min(1, (e.speed - 450) / 550);
          this.renderer.triggerImpactShake(0.3 + shakeK * 0.68, e.nx || 0, e.ny || 0);
        }
        if (this.stats[shooter]) this.stats[shooter].nailBounces++;
      } else if (e.type === "post") {
        this.audio.playPostHit(e.speed);
        this.renderer.spawnImpactParticles(e.x, e.y, "post", Math.min(1, e.speed / 750));
        if (e.speed >= 420) {
          const shakeK = Math.min(1, (e.speed - 420) / 540);
          const base = e.isGoalPost ? 0.44 : 0.28;
          this.renderer.triggerImpactShake(Math.min(1, base + shakeK * 0.62), e.nx || 0, e.ny || 0);
        }
        if (this.stats[shooter]) this.stats[shooter].nailBounces++;
      } else if (e.type === "string") {
        this.audio.playStringHit(e.speed);
        this.renderer.spawnImpactParticles(e.x, e.y, "string", Math.min(1, e.speed / 800));
        if (this.stats[shooter]) this.stats[shooter].stringBounces++;
      } else if (e.type === "net") {
        this.audio.playNetHit(e.speed);
      } else if (e.type === "shotOnGoal") {
        if (this.stats[e.shooter]) this.stats[e.shooter].shotsOnGoal++;
      } else if (e.type === "goal" && this.pendingGoalBy === 0) {
        this._onGoalScored(e.scoredBy, e.x, e.y);
      }
    }
  }

  _cancelPendingConfettiTimer() {
    if (this.confettiDelayTimer !== null) {
      clearTimeout(this.confettiDelayTimer);
      this.confettiDelayTimer = null;
    }
  }

  _onGoalScored(scoredBy, goalX = BOARD.CENTER_X, goalY = BOARD.CENTER_Y) {
    this._cancelPendingConfettiTimer();
    this.pendingGoalBy = scoredBy;
    this.replayGoalMeta = {
      scoredBy,
      goalX,
      goalY,
      crossX: this.world.ball.x,
      crossY: this.world.ball.y,
      crossVx: this.world.ball.vx,
      crossVy: this.world.ball.vy,
      crossIdx: 0,
      exitTriggered: false,
      frameIdx: 0,
      triggered: false
    };
    this.goalCelebrationTimer = GOAL_CELEBRATION_SECONDS;
    this.goalPostRecordTimer = GOAL_POST_RECORD_SECONDS;
    this.phase = "goal_celebration";
    this.audio.playGoalSound();
    // Micro-vibración inmediata del tablero; el confeti se dispara ~380 ms después al tocar la red
    this.renderer.triggerGoalCelebration(scoredBy, goalX, goalY, { shake: true, confetti: false });
    this.confettiDelayTimer = setTimeout(() => {
      this.confettiDelayTimer = null;
      if (this.phase !== "goal_celebration" || this.pendingGoalBy !== scoredBy) return;
      this.renderer.triggerGoalCelebration(scoredBy, this.world.ball.x, this.world.ball.y, {
        shake: false,
        confetti: true
      });
    }, GOAL_CONFETTI_DELAY_MS);

    if (scoredBy === 1) {
      this.scores.p1 += 1;
      this.stats[1].goals += 1;
    } else {
      this.scores.p2 += 1;
      this.stats[2].goals += 1;
    }

    const scoredIsBlue = scoredBy === this._bluePlayer();
    const blueScore = this._scoreForPlayer(this._bluePlayer());
    const redScore = this._scoreForPlayer(this._redPlayer());

    // Animar la tablilla abatible del equipo que anotó
    this._triggerScoreTileFlip(scoredIsBlue ? this.el.tileScoreBlue : this.el.tileScoreRed);

    this.el.goalBanner.classList.toggle("is-blue", scoredIsBlue);
    this.el.goalBanner.classList.toggle("is-red", !scoredIsBlue);
    this.el.goalBannerKicker.textContent = this.goldenGoal ? "¡GOL DE ORO!" : "¡GOL!";
    this.el.goalBannerSub.textContent = `${blueScore} - ${redScore}`;
    // Reiniciar limpiamente la animación de entrada y salida en cada gol
    this.el.goalBanner.classList.add("hidden");
    void this.el.goalBanner.offsetWidth;
    this.el.goalBanner.classList.remove("hidden");

    this._updateHUD();
  }

  _triggerScoreTileFlip(tileEl) {
    if (!tileEl) return;
    tileEl.classList.remove("is-flipping");
    void tileEl.offsetWidth;
    tileEl.classList.add("is-flipping");
  }

  _beginReplayTransition() {
    this._cancelPendingConfettiTimer();
    this.el.goalBanner.classList.add("hidden");
    this.phase = "replay_transition";
    this.replayTransitionTimer = REPLAY_TRANSITION_SECONDS;

    // Reiniciar destello suave de 0.3 s
    this.el.replayFlash.classList.add("hidden");
    void this.el.replayFlash.offsetWidth;
    this.el.replayFlash.classList.remove("hidden");
  }

  _startReplay() {
    const targetCount = Math.round(REPLAY_SECONDS * 60);
    const startIdx = Math.max(0, this.replayBuffer.length - targetCount);
    this.replayFrames = this.replayBuffer.slice(startIdx);
    this.replayCursor = 0;

    if (this.replayFrames.length < 10) {
      this._finishReplay();
      return;
    }

    // Limpiar confeti previo y cancelar cualquier temporizador pendiente
    this._cancelPendingConfettiTimer();
    this.renderer.clearConfetti();
    this.replayGoalMeta.triggered = false;
    this.replayGoalMeta.exitTriggered = false;

    // Detectar el frame en que la pelota cruza la línea de gol y aplicar el retraso realista
    // escalado al replay (dispara cuando la pelota ya impacta el fondo de la malla)
    const scoredBy = this.replayGoalMeta.scoredBy || this.pendingGoalBy;
    let crossIdx = -1;
    for (let i = 0; i < this.replayFrames.length; i++) {
      const f = this.replayFrames[i];
      const crossedRight = scoredBy === 1 && f.bx >= BOARD.FIELD_RIGHT + BOARD.BALL_RADIUS * 0.2;
      const crossedLeft = scoredBy === 2 && f.bx <= BOARD.FIELD_X - BOARD.BALL_RADIUS * 0.2;
      if (crossedRight || crossedLeft) {
        crossIdx = i;
        break;
      }
    }
    if (crossIdx < 0) {
      crossIdx = Math.max(0, this.replayFrames.length - Math.round(GOAL_POST_RECORD_SECONDS * 60) - 2);
    }
    this.replayGoalMeta.crossIdx = crossIdx;
    const crossFrame = this.replayFrames[crossIdx];
    if (crossFrame) {
      this.replayGoalMeta.crossX = crossFrame.bx;
      this.replayGoalMeta.crossY = crossFrame.by;
    }

    const delayFrames = Math.round((GOAL_CONFETTI_DELAY_MS / 1000) * 60);
    const maxSafeIdx = Math.max(crossIdx, this.replayFrames.length - 16);
    const burstIdx = Math.min(maxSafeIdx, crossIdx + delayFrames);
    const burstFrame = this.replayFrames[Math.min(burstIdx, this.replayFrames.length - 1)];
    if (burstFrame) {
      this.replayGoalMeta.goalX = burstFrame.bx;
      this.replayGoalMeta.goalY = burstFrame.by;
    }
    this.replayGoalMeta.frameIdx = burstIdx;

    this.phase = "replay";
    this.audio.duckGoalCelebration();
    this.el.replayHud.classList.remove("hidden");
  }

  _finishReplay(silentSkip = false) {
    this._cancelPendingConfettiTimer();
    this.el.replayHud.classList.add("hidden");
    this.el.replayFlash.classList.add("hidden");
    this.el.goalBanner.classList.add("hidden");
    this.audio.stopGoalCelebration(silentSkip ? 0.6 : 1.7);
    this.renderer.clearBallTrail();
    this.renderer.clearConfetti();

    const scoredBy = this.pendingGoalBy;
    this.pendingGoalBy = 0;

    const winner = this._checkWinnerAfterGoal(scoredBy);
    if (winner !== 0) {
      this.winner = winner;
      if (!silentSkip && this.mode === "online" && !this.strike.isRemote) {
        this._publishFinalState(scoredBy, this.currentTurn, winner);
      }
      this._enterFinishedState();
      return;
    }

    // Reinicio limpio al centro con micro-desplazamiento anti-goles memorizados; saca quien recibió el gol
    const nextTurn = scoredBy === 1 ? 2 : 1;
    this.currentTurn = nextTurn;
    this.nudgeUsedThisTurn = false;
    this._resetBallForKickoff();
    this.world.resetVibrations();
    this.renderer.resetBallDirt();
    this.phase = "ready";

    if (!silentSkip && this.mode === "online") {
      if (!this.strike.isRemote) {
        this._publishFinalState(scoredBy, nextTurn, 0);
      } else if (this.pendingRemoteFinalState) {
        this._applyAuthoritativeState(this.pendingRemoteFinalState);
        return;
      }
    }

    this._updateHUD();
  }

  _onShotSettled() {
    if (this.matchConfig.matchType === "time" && !this.goldenGoal && this.timeLeft <= 0) {
      if (this.scores.p1 !== this.scores.p2) {
        this.winner = this.scores.p1 > this.scores.p2 ? 1 : 2;
        if (this.mode === "online" && !this.strike.isRemote) {
          this._publishFinalState(0, this.currentTurn, this.winner);
        }
        this._enterFinishedState();
        return;
      } else {
        this._activateGoldenGoal();
      }
    }

    const nextTurn = this.currentTurn === 1 ? 2 : 1;
    this.currentTurn = nextTurn;
    this.nudgeUsedThisTurn = false;
    this.phase = "ready";

    if (this.mode === "online") {
      if (!this.strike.isRemote) {
        this._publishFinalState(0, nextTurn, 0);
      } else if (this.pendingRemoteFinalState) {
        this._applyAuthoritativeState(this.pendingRemoteFinalState);
        return;
      }
    }

    this._updateHUD();
  }

  _handleTimeExpired() {
    if (this.scores.p1 !== this.scores.p2) {
      this.winner = this.scores.p1 > this.scores.p2 ? 1 : 2;
      if (this.mode === "online" && this.multiplayer.playerNum === 1) {
        this._publishFinalState(0, this.currentTurn, this.winner);
      }
      this._enterFinishedState();
    } else {
      this._activateGoldenGoal();
    }
  }

  _activateGoldenGoal() {
    if (this.goldenGoal) return;
    this.goldenGoal = true;
    this.showToast("Empate: Gol de Oro", 3600);
    this._updateHUD();
  }

  _checkWinnerAfterGoal(scoredBy) {
    if (this.goldenGoal) return scoredBy;
    if (this.matchConfig.matchType === "goals") {
      if (this.scores.p1 >= this.matchConfig.goalLimit) return 1;
      if (this.scores.p2 >= this.matchConfig.goalLimit) return 2;
    } else if (this.timeLeft <= 0 && this.scores.p1 !== this.scores.p2) {
      return this.scores.p1 > this.scores.p2 ? 1 : 2;
    }
    return 0;
  }

  _publishFinalState(scoredBy, nextTurn, winner) {
    this.multiplayer
      .sendFinalState({
        seq: this.onlineSeq,
        ballX: this.world.ball.x,
        ballY: this.world.ball.y,
        scoredBy,
        nextTurn,
        scores: { ...this.scores },
        timeLeft: this.timeLeft,
        goldenGoal: this.goldenGoal,
        winner,
        stats: this.stats
      })
      .catch(() => {});
  }

  _enterFinishedState() {
    this.phase = "finished";
    this._cancelAim();
    this._clearDisconnectGraceState();
    this.audio.stopRollingSound(true);
    this._updateHUD();

    const roles = this._teamRoles();
    const blueP = this._bluePlayer();
    const redP = this._redPlayer();
    const blueWon = this.winner === blueP;
    const redWon = this.winner === redP;

    this.el.summaryKicker.textContent = this.goldenGoal ? "GOL DE ORO" : "FINAL";
    if (this.el.summaryTitle) {
      this.el.summaryTitle.textContent = blueWon
        ? "Gana el Azul"
        : redWon
          ? "Gana el Rojo"
          : "Empate";
      this.el.summaryTitle.classList.toggle("is-blue", blueWon);
      this.el.summaryTitle.classList.toggle("is-red", redWon);
    }
    this.el.summaryBlueRole.textContent = roles.blue;
    this.el.summaryRedRole.textContent = roles.red;
    this.el.summaryScoreBlue.textContent = String(this._scoreForPlayer(blueP));
    this.el.summaryScoreRed.textContent = String(this._scoreForPlayer(redP));

    this.el.summarySideBlue.classList.toggle("is-winner", blueWon);
    this.el.summarySideBlue.classList.toggle("is-loser", redWon);
    this.el.summarySideRed.classList.toggle("is-winner", redWon);
    this.el.summarySideRed.classList.toggle("is-loser", blueWon);

    this.el.summaryModal.classList.remove("hidden");
  }

  _isRedTeamPlayer(playerNum) {
    return playerNum === this._redPlayer();
  }

  _shouldShowKickoffCue() {
    return (
      this.phase === "ready" &&
      this._canLocalPlayerAct() &&
      !this.hasFirstShotOccurred &&
      !this.aim.active
    );
  }

  /* ==================== RENDERIZADO Y HUD ==================== */
  _getActivePaddleState() {
    if (this.aim.active && this.aim.power >= 0.01) {
      return {
        visible: true,
        bx: this.world.ball.x,
        by: this.world.ball.y,
        angle: this.aim.angle,
        power: this.aim.power,
        isStriking: false,
        strikeProgress: 0,
        alpha: 1,
        isOpponent: this._isRedTeamPlayer(this.currentTurn)
      };
    }

    // Palito del rival apuntando en tiempo real (siempre equipo Rojo desde nuestra perspectiva)
    if (
      this.mode === "online" &&
      this.phase === "ready" &&
      !this._canLocalPlayerAct() &&
      this.remoteAim.player !== this.multiplayer.playerNum &&
      this.remoteAim.alpha > 0.02
    ) {
      return {
        visible: true,
        bx: this.world.ball.x,
        by: this.world.ball.y,
        angle: this.remoteAim.displayAngle,
        power: this.remoteAim.displayPower,
        isStriking: false,
        strikeProgress: 0,
        alpha: this.remoteAim.alpha,
        isOpponent: true
      };
    }

    if (this.phase === "ai_thinking" && this.aiPlan) {
      const fadeIn = Math.min(1, this.aiPlan.elapsed / 0.16);
      return {
        visible: true,
        bx: this.world.ball.x,
        by: this.world.ball.y,
        angle: this.aiPlan.currentAngle,
        power: this.aiPlan.currentPower,
        isStriking: false,
        strikeProgress: 0,
        alpha: fadeIn,
        isOpponent: true
      };
    }

    if (this.strike.active) {
      const progress = Math.min(1, this.strike.elapsed / this.strike.duration);
      const fadeOut =
        this.strike.elapsed > this.strike.duration
          ? Math.max(0, 1 - (this.strike.elapsed - this.strike.duration) / 0.12)
          : 1;
      const isRedStrike = this._isRedTeamPlayer(this.strike.shooter);
      return {
        visible: fadeOut > 0.02,
        bx: this.strike.bx,
        by: this.strike.by,
        angle: this.strike.angle,
        power: this.strike.power,
        isStriking: true,
        strikeProgress: progress,
        alpha: fadeOut,
        isOpponent: isRedStrike
      };
    }

    if (this._shouldShowKickoffCue()) {
      const breath = 0.5 + 0.5 * Math.sin(this.elapsedTime * 2.6);
      return {
        visible: true,
        bx: this.world.ball.x,
        by: this.world.ball.y,
        angle: visualAngleToPhysics(0, this._isFlipped()),
        power: 0.13 + breath * 0.035,
        isStriking: false,
        strikeProgress: 0,
        alpha: 0.94,
        isOpponent: this._isRedTeamPlayer(this.currentTurn),
        isIdleCue: true
      };
    }

    return null;
  }

  _getInterpolatedReplaySnapshot() {
    const idx = Math.floor(this.replayCursor);
    const frac = this.replayCursor - idx;
    const f0 = this.replayFrames[Math.min(idx, this.replayFrames.length - 1)];
    const f1 = this.replayFrames[Math.min(idx + 1, this.replayFrames.length - 1)];
    if (!f0) return null;
    if (!f1 || f0 === f1) return f0;

    return {
      bx: lerp(f0.bx, f1.bx, frac),
      by: lerp(f0.by, f1.by, frac),
      rollX: lerp(f0.rollX, f1.rollX, frac),
      rollY: lerp(f0.rollY, f1.rollY, frac),
      spinAngle: lerp(f0.spinAngle, f1.spinAngle, frac),
      strings: f0.strings.map((s0, i) => {
        const s1 = f1.strings[i] || s0;
        return {
          vibAmp: lerp(s0.vibAmp, s1.vibAmp, frac),
          vibPhase: lerp(s0.vibPhase, s1.vibPhase, frac),
          vibT: s0.vibT,
          vibDir: s0.vibDir
        };
      }),
      nets: f0.nets.map((n0, i) => {
        const n1 = f1.nets[i] || n0;
        return {
          vibAmp: lerp(n0.vibAmp, n1.vibAmp, frac),
          vibPhase: lerp(n0.vibPhase, n1.vibPhase, frac),
          vibT: n0.vibT,
          vibDir: n0.vibDir
        };
      }),
      paddle: f0.paddle
    };
  }

  _getActiveAimForRender() {
    if (this.phase === "menu") return null;

    if (this.aim.active && this.aim.power >= 0.03) {
      const isLocalRed = this.mode === "local" && this.currentTurn === 2;
      return {
        active: true,
        angle: this.aim.angle,
        power: this.aim.power,
        isOpponent: isLocalRed,
        alpha: 1
      };
    }

    // En modo online, mostrar también la línea guía punteada del rival en vivo (en color rojo)
    if (
      this.mode === "online" &&
      this.phase === "ready" &&
      !this._canLocalPlayerAct() &&
      this.remoteAim.player !== this.multiplayer.playerNum &&
      this.remoteAim.alpha > 0.02 &&
      this.remoteAim.displayPower >= 0.03
    ) {
      return {
        active: true,
        angle: this.remoteAim.displayAngle,
        power: this.remoteAim.displayPower,
        isOpponent: true,
        alpha: this.remoteAim.alpha
      };
    }

    return null;
  }

  _renderFrame() {
    const replaySnapshot = this.phase === "replay" ? this._getInterpolatedReplaySnapshot() : null;
    const activeAimGuideMode =
      this.mode === "online" ? this.matchConfig.aimGuide || this.prefs.aimGuide : this.prefs.aimGuide;

    this.renderer.render({
      marbleStyle: this.prefs.marbleStyle,
      aimGuideMode: activeAimGuideMode,
      aim: this._getActiveAimForRender(),
      paddle: this.phase === "menu" ? null : this._getActivePaddleState(),
      currentTurn: this.currentTurn,
      showReadyRing: this.phase !== "menu" && this._canLocalPlayerAct(),
      showKickoffCue: this._shouldShowKickoffCue(),
      replaySnapshot,
      timeSec: this.elapsedTime
    });
  }

  _updateHUD() {
    const blueP = this._bluePlayer();
    const redP = this._redPlayer();

    this.el.labelBlue.textContent = "AZUL";
    this.el.labelRed.textContent = "ROJO";

    this.el.scoreBlue.textContent = String(this._scoreForPlayer(blueP));
    this.el.scoreRed.textContent = String(this._scoreForPlayer(redP));

    const isBlueTurn = this.currentTurn === blueP;
    const isRedTurn = this.currentTurn === redP;
    this.el.scoreSideBlue.classList.toggle("is-turn", isBlueTurn);
    this.el.scoreSideRed.classList.toggle("is-turn", isRedTurn);

    this._updateTimerDisplay();

    // Indicador breve y claro del turno actual
    this.el.hudTurnPill.classList.toggle("is-blue-turn", this.phase !== "finished" && isBlueTurn);
    this.el.hudTurnPill.classList.toggle("is-red-turn", this.phase !== "finished" && isRedTurn);
    if (this.phase === "finished") {
      this.el.hudTurnPill.textContent = "FINAL";
    } else if (this.mode === "ai") {
      this.el.hudTurnPill.textContent = this.currentTurn === 1 ? "TU TURNO" : "RIVAL";
    } else if (this.mode === "online") {
      const myTurn = this.currentTurn === this.multiplayer.playerNum;
      this.el.hudTurnPill.textContent = myTurn ? "TU TURNO" : "RIVAL";
    } else {
      this.el.hudTurnPill.textContent = this.currentTurn === 1 ? "AZUL" : "ROJO";
    }

    const showNudge =
      this._canLocalPlayerAct() && !this.nudgeUsedThisTurn && this.world.isBallWedged();
    this.el.btnNudge.classList.toggle("hidden", !showNudge);
  }

  _updateTimerDisplay() {
    if (this.goldenGoal) {
      this.el.hudTimer.textContent = "GOL DE ORO";
      this.el.hudTimer.classList.add("is-golden");
      return;
    }

    this.el.hudTimer.classList.remove("is-golden");
    if (this.matchConfig.matchType === "goals") {
      const isNarrow = typeof window !== "undefined" && window.innerWidth < 680;
      const limit = this.matchConfig.goalLimit;
      this.el.hudTimer.textContent = isNarrow ? `A ${limit}` : `${limit} GOLES`;
    } else {
      const sec = Math.ceil(this.timeLeft);
      const mins = Math.floor(sec / 60);
      const rem = sec % 60;
      this.el.hudTimer.textContent = `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
    }
  }

  _clearDisconnectGraceState() {
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
    this.hasShownDisconnectNotice = false;
  }

  showToast(message, durationMs = 2600) {
    this.el.gameToast.textContent = message;
    this.el.gameToast.classList.remove("hidden");
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.el.gameToast.classList.add("hidden");
    }, durationMs);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  new GameApp();
});

// Registro seguro del Service Worker para soporte PWA y caché offline ligera
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}
