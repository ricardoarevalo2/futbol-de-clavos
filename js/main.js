/**
 * Controlador principal de "Fútbol de Clavos".
 * Coordina el ciclo de juego, controles mouse/touch (horizontal y vertical),
 * física, renderizado, audio, IA humana, multijugador online, replay en cámara lenta
 * y estadísticas finales.
 */

import { BOARD, FORMATIONS, PhysicsWorld, speedToDisplayKmh } from "./physics.js";
import { BoardRenderer } from "./renderer.js";
import { SoundEngine } from "./audio.js?v=3";
import { HumanAI } from "./ai.js";
import { OnlineMultiplayer } from "./multiplayer.js";

const PREFS_KEY = "futbol_clavos_prefs_v1";
const TIMED_MATCH_SECONDS = 180; // 3 minutos
const FIXED_DT = 1 / 60;
const REPLAY_SECONDS = 2.5;
const REPLAY_MAX_FRAMES = Math.round(REPLAY_SECONDS * 60) + 18; // ~2.8s de margen
const REPLAY_SPEED = 0.34; // Cámara lenta suave

const DEFAULT_PREFS = {
  mode: "ai", // 'ai' | 'local' | 'online'
  aiDifficulty: "normal", // 'easy' | 'normal' | 'hard'
  matchType: "goals", // 'goals' | 'time'
  goalLimit: 5, // 3 | 5 | 7
  formation: "classic", // 'classic' | 'defensive' | 'open'
  marbleStyle: "glass-blue", // 'glass-blue' | 'chrome-steel' | 'classic-marble'
  aimGuide: "short" // 'full' | 'short' | 'none'
};

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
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

    // Referencias DOM
    this.el = {
      menuScreen: document.getElementById("menu-screen"),
      gameScreen: document.getElementById("game-screen"),
      canvasStage: document.getElementById("canvas-stage"),
      canvas: document.getElementById("game-canvas"),

      modeBtns: Array.from(document.querySelectorAll(".mode-btn")),
      aiOptions: document.getElementById("ai-options"),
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
      btnCopyLink: document.getElementById("btn-copy-link"),
      btnWhatsappInvite: document.getElementById("btn-whatsapp-invite"),
      btnCancelRoom: document.getElementById("btn-cancel-room"),

      goalLimitGroup: document.getElementById("goal-limit-group"),
      matchRulesSection: document.getElementById("match-rules-section"),
      btnStartMatch: document.getElementById("btn-start-match"),
      btnMenuMute: document.getElementById("btn-menu-mute"),
      btnHowTo: document.getElementById("btn-how-to"),

      btnBackMenu: document.getElementById("btn-back-menu"),
      hudRoomBadge: document.getElementById("hud-room-badge"),
      scoreSideP1: document.getElementById("score-side-p1"),
      scoreSideP2: document.getElementById("score-side-p2"),
      labelP1: document.getElementById("label-p1"),
      labelP2: document.getElementById("label-p2"),
      scoreP1: document.getElementById("score-p1"),
      scoreP2: document.getElementById("score-p2"),
      hudTimer: document.getElementById("hud-timer"),
      hudTurnPill: document.getElementById("hud-turn-pill"),
      btnNudge: document.getElementById("btn-nudge"),
      btnSettingsIngame: document.getElementById("btn-settings-ingame"),
      btnGameMute: document.getElementById("btn-game-mute"),
      muteIcon: document.getElementById("mute-icon"),

      goalBanner: document.getElementById("goal-banner"),
      goalBannerKicker: document.getElementById("goal-banner-kicker"),
      goalBannerTitle: document.getElementById("goal-banner-title"),
      replayHud: document.getElementById("replay-hud"),
      btnSkipReplay: document.getElementById("btn-skip-replay"),
      gameToast: document.getElementById("game-toast"),

      settingsModal: document.getElementById("settings-modal"),
      howtoModal: document.getElementById("howto-modal"),
      summaryModal: document.getElementById("summary-modal"),
      btnRestartMatch: document.getElementById("btn-restart-match"),
      summaryKicker: document.getElementById("summary-kicker"),
      summaryTitle: document.getElementById("summary-title"),
      summaryP1Name: document.getElementById("summary-p1-name"),
      summaryP2Name: document.getElementById("summary-p2-name"),
      summaryScoreVal: document.getElementById("summary-score-val"),
      summaryStats: document.getElementById("summary-stats"),
      btnRematch: document.getElementById("btn-rematch"),
      btnSummaryMenu: document.getElementById("btn-summary-menu")
    };

    this.renderer = new BoardRenderer(this.el.canvas, this.world);

    // Estado de la partida
    this.phase = "menu"; // 'menu' | 'ready' | 'ai_thinking' | 'striking' | 'simulating' | 'replay' | 'finished'
    this.mode = this.prefs.mode;
    this.matchConfig = {
      formation: this.prefs.formation,
      matchType: this.prefs.matchType,
      goalLimit: Number(this.prefs.goalLimit),
      aiDifficulty: this.prefs.aiDifficulty
    };

    this.currentTurn = 1;
    this.scores = { p1: 0, p2: 0 };
    this.timeLeft = TIMED_MATCH_SECONDS;
    this.goldenGoal = false;
    this.winner = 0;
    this.stats = createEmptyStats();
    this.nudgeUsedThisTurn = false;

    // Puntería interactiva
    this.aim = {
      active: false,
      pointerId: null,
      angle: 0,
      power: 0
    };

    // Paletita y animación de golpe
    this.strike = {
      active: false,
      elapsed: 0,
      duration: 0.16,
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

    // Replay en cámara lenta
    this.replayBuffer = [];
    this.replayFrames = [];
    this.replayCursor = 0;
    this.pendingGoalBy = 0;
    this.goalSettleTimer = 0;

    // Sincronización Online
    this.onlineSeq = 0;
    this.pendingRemoteFinalState = null;
    this.toastTimer = null;

    // Bucle principal
    this.lastFrameTs = 0;
    this.accumulator = 0;
    this.elapsedTime = 0;

    this._bindUI();
    this._bindCanvasInput();
    this._syncMenuUIFromPrefs();
    this._syncMuteUI();
    this._handleInitialUrlRoom();

    requestAnimationFrame((ts) => this._loop(ts));
  }

  /* ==================== CONFIGURACIÓN Y EVENTOS DE UI ==================== */
  _bindUI() {
    // Selección de modo en menú
    for (const btn of this.el.modeBtns) {
      btn.addEventListener("click", () => {
        this.audio.unlock();
        const mode = btn.dataset.mode;
        this.prefs.mode = mode;
        savePrefs(this.prefs);
        this._syncMenuUIFromPrefs();
      });
    }

    // Controles segmentados (tanto en menú como en ajustes en partida)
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

    // Comenzar partido offline
    this.el.btnStartMatch.addEventListener("click", () => {
      this.audio.unlock();
      if (this.prefs.mode === "online") return;
      this.startMatch(this.prefs.mode, {
        formation: this.prefs.formation,
        matchType: this.prefs.matchType,
        goalLimit: Number(this.prefs.goalLimit),
        aiDifficulty: this.prefs.aiDifficulty
      });
    });

    // Botones Online
    this.el.btnCreateRoom.addEventListener("click", () => {
      this.audio.unlock();
      this._createOnlineRoom();
    });

    this.el.btnJoinRoom.addEventListener("click", () => {
      this.audio.unlock();
      this._joinOnlineRoom(this.el.inputRoomCode.value);
    });

    this.el.inputRoomCode.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.audio.unlock();
        this._joinOnlineRoom(this.el.inputRoomCode.value);
      }
    });

    this.el.btnCopyLink.addEventListener("click", async () => {
      const url = this.multiplayer.getShareUrl();
      try {
        await navigator.clipboard.writeText(url);
        this.el.btnCopyLink.textContent = "¡Enlace copiado!";
        setTimeout(() => {
          this.el.btnCopyLink.textContent = "Copiar enlace";
        }, 2000);
      } catch {
        window.prompt("Copia este enlace de invitación:", url);
      }
    });

    this.el.btnCancelRoom.addEventListener("click", () => {
      this.multiplayer.leaveRoom();
      this._clearRoomQueryParam();
      this._updateOnlinePanel();
    });

    // Audio mute
    const toggleMute = () => {
      this.audio.unlock();
      this.audio.toggleMute();
      this._syncMuteUI();
    };
    this.el.btnMenuMute.addEventListener("click", toggleMute);
    this.el.btnGameMute.addEventListener("click", toggleMute);

    // Modales
    this.el.btnHowTo.addEventListener("click", () => {
      this.el.howtoModal.classList.remove("hidden");
    });

    this.el.btnSettingsIngame.addEventListener("click", () => {
      this.el.settingsModal.classList.remove("hidden");
    });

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
      if (this.mode === "online") {
        this.multiplayer.sendRematch().catch(() => {});
      }
      this.startMatch(this.mode, this.matchConfig);
    });

    this.el.btnNudge.addEventListener("click", () => {
      this._handlePlayerNudge();
    });

    this.el.btnSkipReplay.addEventListener("click", () => {
      if (this.phase === "replay") {
        this._finishReplay();
      }
    });

    this.el.btnRematch.addEventListener("click", () => {
      this.el.summaryModal.classList.add("hidden");
      if (this.mode === "online") {
        this.multiplayer.sendRematch().catch(() => {});
      }
      this.startMatch(this.mode, this.matchConfig);
    });

    this.el.btnSummaryMenu.addEventListener("click", () => {
      this.el.summaryModal.classList.add("hidden");
      this.returnToMenu();
    });

    // Redimensionado y cambio de orientación en móvil
    const onResize = () => {
      if (this.phase !== "menu") {
        this._resizeBoard();
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", () => setTimeout(onResize, 120));

    // Tecla Escape para cancelar puntería o cerrar modales
    window.addEventListener("keydown", (e) => {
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
    for (const btn of this.el.modeBtns) {
      btn.classList.toggle("is-selected", btn.dataset.mode === this.prefs.mode);
    }

    this._syncSegmentedButtons("aiDifficulty", this.prefs.aiDifficulty);
    this._syncSegmentedButtons("matchType", this.prefs.matchType);
    this._syncSegmentedButtons("goalLimit", this.prefs.goalLimit);
    this._syncSegmentedButtons("formation", this.prefs.formation);
    this._syncSegmentedButtons("marbleStyle", this.prefs.marbleStyle);
    this._syncSegmentedButtons("aimGuide", this.prefs.aimGuide);

    this.el.aiOptions.classList.toggle("hidden", this.prefs.mode !== "ai");
    this.el.onlinePanel.classList.toggle("hidden", this.prefs.mode !== "online");
    this.el.btnStartMatch.classList.toggle("hidden", this.prefs.mode === "online");
    this.el.goalLimitGroup.classList.toggle("hidden", this.prefs.matchType !== "goals");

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
    }
  }

  _syncMuteUI() {
    const muted = this.audio.isMuted();
    this.el.btnMenuMute.textContent = muted ? "Sonido: Silenciado" : "Sonido: Activado";
    this.el.btnMenuMute.setAttribute("aria-pressed", String(muted));
    this.el.btnGameMute.setAttribute("aria-pressed", String(muted));
    this.el.muteIcon.textContent = muted ? "🔇" : "🔊";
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
    this.el.onlineStatusMsg.textContent = "";
    this.el.onlineStatusMsg.classList.remove("is-error");
  }

  _handleInitialUrlRoom() {
    const params = new URLSearchParams(window.location.search);
    const sala = params.get("sala");
    if (!sala) return;

    const code = this.multiplayer.normalizeRoomCode(sala);
    if (!code) return;

    this.prefs.mode = "online";
    this._syncMenuUIFromPrefs();
    this.el.inputRoomCode.value = code;

    if (this.multiplayer.isConfigured()) {
      this._joinOnlineRoom(code);
    }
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
    this.el.onlineStatusMsg.textContent = "Creando sala privada...";
    this.el.onlineStatusMsg.classList.remove("is-error");
    this.el.btnCreateRoom.disabled = true;

    try {
      const cfg = {
        formation: this.prefs.formation,
        matchType: this.prefs.matchType,
        goalLimit: Number(this.prefs.goalLimit)
      };

      const code = await this.multiplayer.createRoom(cfg, this._buildOnlineCallbacks());
      this.el.lobbyRoomCode.textContent = code;
      this.el.lobbyWaitMsg.textContent = "Esperando a que el Jugador 2 abra el enlace...";
      this.el.btnWhatsappInvite.href = this.multiplayer.getWhatsAppInviteUrl(code);

      const url = new URL(window.location.href);
      url.searchParams.set("sala", code);
      window.history.replaceState({}, "", url.toString());

      this._updateOnlinePanel();
    } catch (err) {
      this.el.onlineStatusMsg.textContent = err?.message || "No se pudo crear la sala.";
      this.el.onlineStatusMsg.classList.add("is-error");
    } finally {
      this.el.btnCreateRoom.disabled = false;
    }
  }

  async _joinOnlineRoom(rawCode) {
    this.el.onlineStatusMsg.textContent = "Conectando a la sala...";
    this.el.onlineStatusMsg.classList.remove("is-error");
    this.el.btnJoinRoom.disabled = true;

    try {
      const { code, config } = await this.multiplayer.joinRoom(rawCode, this._buildOnlineCallbacks());
      this.el.onlineStatusMsg.textContent = `Conectado a ${code}. Iniciando partido...`;
      this.startMatch("online", {
        formation: config?.formation || "classic",
        matchType: config?.matchType || "goals",
        goalLimit: Number(config?.goalLimit || 5)
      });
    } catch (err) {
      this.el.onlineStatusMsg.textContent = err?.message || "No se pudo unir a la sala.";
      this.el.onlineStatusMsg.classList.add("is-error");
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
            matchType: roomData.config?.matchType || this.prefs.matchType,
            goalLimit: Number(roomData.config?.goalLimit || this.prefs.goalLimit)
          });
          this.showToast("¡Jugador 2 conectado! Comienza el partido.");
        }
      },
      onOpponentStatus: (connected) => {
        if (this.phase !== "menu" && this.phase !== "finished") {
          if (!connected) {
            this.showToast("El otro jugador se desconectó temporalmente...", 4000);
          } else {
            this.showToast("Rival reconectado.", 2000);
          }
        }
      },
      onRemoteAction: (action) => {
        this._handleRemoteAction(action);
      },
      onRemoteFinalState: (finalState) => {
        this._handleRemoteFinalState(finalState);
      },
      onRemoteRematch: () => {
        this.el.summaryModal.classList.add("hidden");
        this.startMatch("online", this.matchConfig);
        this.showToast("¡Revancha iniciada!");
      },
      onRoomClosed: () => {
        if (this.mode === "online" && this.phase !== "menu") {
          this.showToast("La sala fue cerrada.");
          this.returnToMenu();
        }
      }
    };
  }

  _handleRemoteAction(action) {
    if (this.mode !== "online" || this.phase === "menu") return;
    this.onlineSeq = Math.max(this.onlineSeq, action.seq || 0);

    if (action.type === "nudge") {
      this.world.ball.x = action.x;
      this.world.ball.y = action.y;
      this.world.ball.vx = 0;
      this.world.ball.vy = 0;
      this.audio.playNudge();
      this.showToast(`Jugador ${action.player} acomodó la polca 1 mm`, 1800);
      return;
    }

    if (action.type === "shot") {
      // Sincronizar posición inicial exacta antes de reproducir el disparo remoto
      if (this.phase === "replay") {
        this._finishReplay(true);
      }
      this.world.resetBall(action.startX, action.startY);
      this.currentTurn = action.player;
      this._beginStrike(action.angle, action.power, action.player, true);
    }
  }

  _handleRemoteFinalState(finalState) {
    if (this.mode !== "online") return;
    // Si aún estamos simulando el tiro remoto o viendo replay, guardar para reconciliar al terminar
    if (this.phase === "striking" || this.phase === "simulating" || this.phase === "replay") {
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
      this.winner = st.winner;
      this._enterFinishedState();
      return;
    }

    this.world.resetBall(st.ballX, st.ballY);
    this.nudgeUsedThisTurn = false;
    this.phase = "ready";
    this._updateHUD();
  }

  /* ==================== INICIO / REINICIO DE PARTIDO ==================== */
  startMatch(mode, config) {
    this.mode = mode;
    this.matchConfig = {
      formation: FORMATIONS[config.formation] ? config.formation : "classic",
      matchType: config.matchType === "time" ? "time" : "goals",
      goalLimit: Number(config.goalLimit || 5),
      aiDifficulty: config.aiDifficulty || this.prefs.aiDifficulty
    };

    this.ai.setDifficulty(this.matchConfig.aiDifficulty);
    this.world.setFormation(this.matchConfig.formation);
    this.world.resetBall(BOARD.CENTER_X, BOARD.CENTER_Y);
    this.world.resetVibrations();
    this.renderer.invalidateBoardCache();

    this.scores = { p1: 0, p2: 0 };
    this.currentTurn = 1;
    this.timeLeft = TIMED_MATCH_SECONDS;
    this.goldenGoal = false;
    this.winner = 0;
    this.stats = createEmptyStats();
    this.nudgeUsedThisTurn = false;

    this.aim.active = false;
    this.aim.pointerId = null;
    this.strike.active = false;
    this.aiPlan = null;
    this.aiDelayTimer = 0;
    this.replayBuffer = [];
    this.replayFrames = [];
    this.pendingGoalBy = 0;
    this.goalSettleTimer = 0;
    this.pendingRemoteFinalState = null;

    // Mostrar pantalla de juego
    this.el.menuScreen.classList.remove("active");
    this.el.gameScreen.classList.add("active");
    this.el.goalBanner.classList.add("hidden");
    this.el.replayHud.classList.add("hidden");
    this.el.summaryModal.classList.add("hidden");

    // Etiquetas de jugadores
    if (this.mode === "ai") {
      const diffNames = { easy: "IA Fácil", normal: "IA Normal", hard: "IA Difícil" };
      this.el.labelP1.textContent = "Tú";
      this.el.labelP2.textContent = diffNames[this.matchConfig.aiDifficulty] || "Máquina";
    } else if (this.mode === "online") {
      this.el.labelP1.textContent = this.multiplayer.playerNum === 1 ? "Tú (J1)" : "Jugador 1";
      this.el.labelP2.textContent = this.multiplayer.playerNum === 2 ? "Tú (J2)" : "Jugador 2";
    } else {
      this.el.labelP1.textContent = "Jugador 1";
      this.el.labelP2.textContent = "Jugador 2";
    }

    // Insignia de sala online
    if (this.mode === "online" && this.multiplayer.roomCode) {
      this.el.hudRoomBadge.textContent = this.multiplayer.roomCode;
      this.el.hudRoomBadge.classList.remove("hidden");
    } else {
      this.el.hudRoomBadge.classList.add("hidden");
    }

    this.phase = "ready";
    this._resizeBoard();
    this._updateHUD();
  }

  returnToMenu() {
    this._cancelAim();
    if (this.mode === "online") {
      this.multiplayer.leaveRoom();
      this._clearRoomQueryParam();
    }
    this.phase = "menu";
    this.el.gameScreen.classList.remove("active");
    this.el.menuScreen.classList.add("active");
    this.el.goalBanner.classList.add("hidden");
    this.el.replayHud.classList.add("hidden");
    this.el.summaryModal.classList.add("hidden");
    this.el.settingsModal.classList.add("hidden");
    this._syncMenuUIFromPrefs();
  }

  _resizeBoard() {
    const portraitVariant =
      this.mode === "online" && this.multiplayer.playerNum === 2 ? "portrait-p2" : "portrait-p1";
    this.renderer.resize(this.el.canvasStage, portraitVariant);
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

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button === 2) {
        if (this.aim.active) this._cancelAim();
        return;
      }
      this.audio.unlock();
      if (!this._canLocalPlayerAct()) return;

      const pt = this.renderer.clientToLogical(e.clientX, e.clientY);
      const distToBall = Math.hypot(pt.x - this.world.ball.x, pt.y - this.world.ball.y);
      const grabRadius = e.pointerType === "touch" ? 105 : 84;

      if (distToBall <= grabRadius) {
        this.aim.active = true;
        this.aim.pointerId = e.pointerId;
        this.aim.power = 0;
        this.aim.angle = this.currentTurn === 1 ? 0 : Math.PI;
        canvas.classList.add("is-aiming");
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignorar si el navegador no soporta capture
        }
        this._updateAimFromPointer(e.clientX, e.clientY);
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this.aim.active || e.pointerId !== this.aim.pointerId) return;
      this._updateAimFromPointer(e.clientX, e.clientY);
    });

    const releasePointer = (e) => {
      if (!this.aim.active || e.pointerId !== this.aim.pointerId) return;
      this.audio.unlock();
      this._updateAimFromPointer(e.clientX, e.clientY);

      const power = this.aim.power;
      const angle = this.aim.angle;
      this._cancelAim();

      if (power >= 0.04) {
        this._executeHumanShot(angle, power);
      }
    };

    canvas.addEventListener("pointerup", releasePointer);
    canvas.addEventListener("pointercancel", () => this._cancelAim());
  }

  _updateAimFromPointer(clientX, clientY) {
    const pt = this.renderer.clientToLogical(clientX, clientY);
    // Arrastrar hacia atrás desde la polca (resorte / paletita hacia atrás)
    const dx = this.world.ball.x - pt.x;
    const dy = this.world.ball.y - pt.y;
    const dist = Math.hypot(dx, dy);

    const deadzone = 14;
    const maxPull = 165;

    if (dist < deadzone) {
      this.aim.power = 0;
      return;
    }

    this.aim.angle = Math.atan2(dy, dx);
    this.aim.power = Math.max(0, Math.min(1, (dist - deadzone) / (maxPull - deadzone)));
  }

  _cancelAim() {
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
    this.el.canvas.classList.remove("is-aiming");
  }

  _handlePlayerNudge() {
    if (!this._canLocalPlayerAct() || this.nudgeUsedThisTurn) return;
    if (!this.world.isBallWedged()) return;

    const res = this.world.nudgeBall();
    if (!res.moved) return;

    this.nudgeUsedThisTurn = true;
    this.audio.playNudge();
    this._updateHUD();
    this.showToast("Polca acomodada 1 mm", 1400);

    if (this.mode === "online") {
      this.onlineSeq += 1;
      this.multiplayer.sendNudge({ seq: this.onlineSeq, x: res.x, y: res.y }).catch(() => {});
    }
  }

  _executeHumanShot(angle, power) {
    const shooter = this.currentTurn;
    const startX = this.world.ball.x;
    const startY = this.world.ball.y;

    if (this.mode === "online") {
      this.onlineSeq += 1;
      this.multiplayer
        .sendShot({ seq: this.onlineSeq, startX, startY, angle, power })
        .catch(() => {});
    }

    this._beginStrike(angle, power, shooter, false);
  }

  _beginStrike(angle, power, shooter, isRemote = false) {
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
      isRemote
    };
    this.phase = "striking";
    this.el.btnNudge.classList.add("hidden");
    this.replayBuffer = [];
  }

  /* ==================== BUCLE DE JUEGO Y SIMULACIÓN ==================== */
  _loop(ts) {
    if (!this.lastFrameTs) this.lastFrameTs = ts;
    const rawDt = Math.min(0.05, Math.max(0, (ts - this.lastFrameTs) / 1000));
    this.lastFrameTs = ts;
    this.elapsedTime += rawDt;

    if (this.phase !== "menu") {
      this._update(rawDt);
      this._renderFrame();
    }

    requestAnimationFrame((nextTs) => this._loop(nextTs));
  }

  _update(dt) {
    this.renderer.updateParticles(dt);

    // Temporizador del modo "Por tiempo" (corre mientras se juega, pausa en replay y fin)
    if (
      this.matchConfig.matchType === "time" &&
      !this.goldenGoal &&
      this.phase !== "replay" &&
      this.phase !== "finished" &&
      this.pendingGoalBy === 0
    ) {
      this.timeLeft = Math.max(0, this.timeLeft - dt);
      if (this.timeLeft <= 0 && this.phase === "ready") {
        this._handleTimeExpired();
      }
      this._updateTimerDisplay();
    }

    // Estado: Esperando turno (dispara IA si corresponde)
    if (this.phase === "ready") {
      this.world.updateVibrations(dt);

      if (this.mode === "ai" && this.currentTurn === 2) {
        this.aiDelayTimer += dt;
        if (this.aiDelayTimer >= 0.28) {
          this.aiDelayTimer = 0;
          // Si la IA quedó encajada contra un clavo, también puede acomodar 1 mm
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

    // Estado: IA pensando y corrigiendo la paletita (~1s)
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

      // Registrar frames previos al golpe para que el Replay muestre el paletazo inicial
      this.replayBuffer.push(
        this.world.captureSnapshot({
          visible: true,
          bx: this.strike.bx,
          by: this.strike.by,
          angle: this.strike.angle,
          power: this.strike.power,
          isStriking: true,
          strikeProgress: progress,
          alpha: 1
        })
      );

      // En progress >= 0.55 la paletita hace contacto con la polca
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

        // Registrar estadística de tiro más fuerte
        const st = this.stats[this.strike.shooter];
        if (st && speed > st.maxSpeed) {
          st.maxSpeed = speed;
          st.maxPower = Math.round(this.strike.power * 100);
        }

        this.phase = "simulating";
        this.accumulator = 0;
      }
      return;
    }

    // Estado: Simulación física de la polca en movimiento
    if (this.phase === "simulating") {
      // Continuar breve fade-out de la paletita tras el impacto
      if (this.strike.active) {
        this.strike.elapsed += dt;
        if (this.strike.elapsed >= this.strike.duration + 0.12) {
          this.strike.active = false;
        }
      }

      this.accumulator += dt;
      while (this.accumulator >= FIXED_DT) {
        this.accumulator -= FIXED_DT;
        const events = this.world.step(FIXED_DT);
        this._handlePhysicsEvents(events);

        // Grabar instantánea para Replay en cámara lenta
        const paddleSnap = this.strike.active ? this._getActivePaddleState() : null;
        this.replayBuffer.push(this.world.captureSnapshot(paddleSnap));
        if (this.replayBuffer.length > REPLAY_MAX_FRAMES) {
          this.replayBuffer.shift();
        }

        if (this.pendingGoalBy !== 0) {
          this.goalSettleTimer -= FIXED_DT;
          if (this.goalSettleTimer <= 0) {
            this._startReplay();
            return;
          }
        } else if (!this.world.isBallMoving()) {
          this._onShotSettled();
          return;
        }
      }
      return;
    }

    // Estado: Replay automático en cámara lenta tras gol
    if (this.phase === "replay") {
      this.replayCursor += dt * 60 * REPLAY_SPEED;
      if (this.replayCursor >= this.replayFrames.length - 1) {
        this._finishReplay();
      }
    }
  }

  _handlePhysicsEvents(events) {
    const shooter = this.world.activeShooter;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (e.type === "nail") {
        this.audio.playNailHit(e.speed);
        this.renderer.spawnImpactParticles(e.x, e.y, "nail", Math.min(1, e.speed / 750));
        if (this.stats[shooter]) this.stats[shooter].nailBounces++;
      } else if (e.type === "post") {
        this.audio.playPostHit(e.speed);
        this.renderer.spawnImpactParticles(e.x, e.y, "post", Math.min(1, e.speed / 750));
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
        this._onGoalScored(e.scoredBy);
      }
    }
  }

  _onGoalScored(scoredBy) {
    this.pendingGoalBy = scoredBy;
    this.goalSettleTimer = 0.62;
    this.audio.playGoalSound();

    if (scoredBy === 1) {
      this.scores.p1 += 1;
      this.stats[1].goals += 1;
    } else {
      this.scores.p2 += 1;
      this.stats[2].goals += 1;
    }

    const scorerName = scoredBy === 1 ? this.el.labelP1.textContent : this.el.labelP2.textContent;
    this.el.goalBannerKicker.textContent = this.goldenGoal ? "¡GOL DE ORO!" : "¡GOL!";
    this.el.goalBannerTitle.textContent = `${scorerName} anota`;
    this.el.goalBanner.classList.remove("hidden");

    this._updateHUD();
  }

  _startReplay() {
    this.el.goalBanner.classList.add("hidden");
    const targetCount = Math.round(REPLAY_SECONDS * 60);
    const startIdx = Math.max(0, this.replayBuffer.length - targetCount);
    this.replayFrames = this.replayBuffer.slice(startIdx);
    this.replayCursor = 0;

    if (this.replayFrames.length < 10) {
      this._finishReplay();
      return;
    }

    this.phase = "replay";
    this.el.replayHud.classList.remove("hidden");
  }

  _finishReplay(silentSkip = false) {
    this.el.replayHud.classList.add("hidden");
    this.el.goalBanner.classList.add("hidden");

    const scoredBy = this.pendingGoalBy;
    this.pendingGoalBy = 0;

    // Verificar si el gol decidió el partido
    const winner = this._checkWinnerAfterGoal(scoredBy);
    if (winner !== 0) {
      this.winner = winner;
      if (!silentSkip && this.mode === "online" && !this.strike.isRemote) {
        this._publishFinalState(scoredBy, this.currentTurn, winner);
      }
      this._enterFinishedState();
      return;
    }

    // Reanudar desde el centro; saca quien recibió el gol
    const nextTurn = scoredBy === 1 ? 2 : 1;
    this.currentTurn = nextTurn;
    this.nudgeUsedThisTurn = false;
    this.world.resetBall(BOARD.CENTER_X, BOARD.CENTER_Y);
    this.world.resetVibrations();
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
    // ¿Expiró el tiempo durante el disparo?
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
    this.showToast("¡Empate! Definición por Gol de Oro — el próximo gol gana.", 3600);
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
    this._updateHUD();

    const p1Name = this.el.labelP1.textContent;
    const p2Name = this.el.labelP2.textContent;
    const winnerName = this.winner === 1 ? p1Name : p2Name;

    this.el.summaryKicker.textContent = this.goldenGoal ? "Definición por Gol de Oro" : "Final del partido";
    this.el.summaryTitle.textContent = `¡Victoria de ${winnerName}!`;
    this.el.summaryP1Name.textContent = p1Name;
    this.el.summaryP2Name.textContent = p2Name;
    this.el.summaryScoreVal.textContent = `${this.scores.p1} - ${this.scores.p2}`;

    const s1 = this.stats[1];
    const s2 = this.stats[2];
    const fmtPower = (s) =>
      s.maxSpeed > 0 ? `${s.maxPower}% (${speedToDisplayKmh(s.maxSpeed)} km/h)` : "—";

    const rows = [
      { label: "Goles", v1: s1.goals, v2: s2.goals },
      { label: "Tiros al arco", v1: s1.shotsOnGoal, v2: s2.shotsOnGoal },
      { label: "Rebotes en clavos", v1: s1.nailBounces, v2: s2.nailBounces },
      { label: "Rebotes en hilos", v1: s1.stringBounces, v2: s2.stringBounces },
      { label: "Tiro más potente", v1: fmtPower(s1), v2: fmtPower(s2) }
    ];

    this.el.summaryStats.innerHTML = rows
      .map(
        (r) => `
        <div class="stat-row">
          <span class="stat-row__p1">${r.v1}</span>
          <span class="stat-row__label">${r.label}</span>
          <span class="stat-row__p2">${r.v2}</span>
        </div>`
      )
      .join("");

    this.el.summaryModal.classList.remove("hidden");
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
        alpha: 1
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
        alpha: fadeIn
      };
    }

    if (this.strike.active) {
      const progress = Math.min(1, this.strike.elapsed / this.strike.duration);
      const fadeOut =
        this.strike.elapsed > this.strike.duration
          ? Math.max(0, 1 - (this.strike.elapsed - this.strike.duration) / 0.12)
          : 1;
      return {
        visible: fadeOut > 0.02,
        bx: this.strike.bx,
        by: this.strike.by,
        angle: this.strike.angle,
        power: this.strike.power,
        isStriking: true,
        strikeProgress: progress,
        alpha: fadeOut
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

  _renderFrame() {
    const replaySnapshot = this.phase === "replay" ? this._getInterpolatedReplaySnapshot() : null;

    this.renderer.render({
      marbleStyle: this.prefs.marbleStyle,
      aimGuideMode: this.prefs.aimGuide,
      aim: this.aim,
      paddle: this._getActivePaddleState(),
      currentTurn: this.currentTurn,
      showReadyRing: this._canLocalPlayerAct(),
      replaySnapshot,
      timeSec: this.elapsedTime
    });
  }

  _updateHUD() {
    this.el.scoreP1.textContent = String(this.scores.p1);
    this.el.scoreP2.textContent = String(this.scores.p2);

    this.el.scoreSideP1.classList.toggle("is-turn", this.currentTurn === 1);
    this.el.scoreSideP2.classList.toggle("is-turn", this.currentTurn === 2);

    this._updateTimerDisplay();

    // Indicador de turno
    if (this.phase === "finished") {
      this.el.hudTurnPill.textContent = "Finalizado";
    } else if (this.mode === "ai") {
      this.el.hudTurnPill.textContent = this.currentTurn === 1 ? "Tu turno" : "Turno: Máquina";
    } else if (this.mode === "online") {
      const myTurn = this.currentTurn === this.multiplayer.playerNum;
      this.el.hudTurnPill.textContent = myTurn ? "Tu turno" : "Turno rival";
    } else {
      this.el.hudTurnPill.textContent = this.currentTurn === 1 ? "Turno: J1" : "Turno: J2";
    }

    // Mostrar botón "Acomodar 1 mm" solo si es turno del jugador local y la polca está encajada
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
      this.el.hudTimer.textContent = `A ${this.matchConfig.goalLimit} goles`;
    } else {
      const sec = Math.ceil(this.timeLeft);
      const mins = Math.floor(sec / 60);
      const rem = sec % 60;
      this.el.hudTimer.textContent = `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
    }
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
