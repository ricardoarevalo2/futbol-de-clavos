/**
 * Multijugador Online por turnos con Firebase Realtime Database (vía CDN ES Modules).
 * - Lee las credenciales desde ../firebase-config.js
 * - Si Firebase no está configurado, informa con claridad sin afectar los modos offline
 * - Salas privadas con código corto (ej. CLAVO-4821), enlace compartible (?sala=CODIGO)
 *   y botón directo de invitación por WhatsApp
 * - Sincronización ligera por turnos: envía ángulo/fuerza/posición inicial al disparar
 *   y estado autoritativo final al detenerse la polca
 */

import { firebaseConfig, isFirebaseConfigured } from "../firebase-config.js";

const FIREBASE_VERSION = "10.12.5";
export const APP_VERSION = "64";

export class OnlineMultiplayer {
  constructor() {
    this.fbApp = null;
    this.fbDb = null;
    this.db = null;

    this.roomCode = null;
    this.playerNum = 0; // 1 o 2
    this.roomRef = null;
    this.unsubscribe = null;
    this.unsubscribeConnected = null;
    this._lastOpponentConnected = null;

    this.lastProcessedSeq = 0;
    this.lastProcessedFinalSeq = 0;
    this.lastRematchSeq = 0;
    this.callbacks = {};

    // Control de throttling (máximo cada 80 ms) para el apuntado en vivo del rival
    this._aimThrottleMs = 80;
    this._lastAimSentAt = 0;
    this._pendingAimPayload = null;
    this._aimTimer = null;
    this._lastRemoteAimKey = "";
  }

  isConfigured() {
    return isFirebaseConfigured();
  }

  /**
   * Carga los módulos ESM oficiales de Firebase desde CDN solo cuando el usuario usa el modo Online.
   */
  async _ensureFirebase() {
    if (!this.isConfigured()) {
      throw new Error("FIREBASE_NOT_CONFIGURED");
    }
    if (this.db) return;

    const [appMod, dbMod] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-database.js`)
    ]);

    this.fbApp = appMod;
    this.fbDb = dbMod;

    const existing = appMod.getApps();
    const app = existing.length > 0 ? existing[0] : appMod.initializeApp(firebaseConfig);
    this.db = dbMod.getDatabase(app);
  }

  _generateRoomCode() {
    const num = Math.floor(1000 + Math.random() * 9000);
    return `CLAVO-${num}`;
  }

  formatDisplayCode(code = this.roomCode) {
    const raw = String(code || "").trim();
    const m = raw.match(/(\d{4})/);
    return m ? m[1] : raw.replace(/^CLAVO-/i, "");
  }

  normalizeRoomCode(raw) {
    const clean = String(raw || "")
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, "");
    if (!clean) return "";
    // Extraer los 4 dígitos ya sea que ingresen "4829" o peguen "CLAVO-4829"
    const fourDigits = clean.match(/(\d{4})/);
    if (fourDigits) return `CLAVO-${fourDigits[1]}`;
    return clean;
  }

  getShareUrl(code = this.roomCode) {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    const shortCode = this.formatDisplayCode(code);
    if (shortCode) {
      url.searchParams.set("sala", shortCode);
    }
    return url.toString();
  }

  getWhatsAppInviteUrl(code = this.roomCode) {
    const shareUrl = this.getShareUrl(code);
    const shortCode = this.formatDisplayCode(code);
    const text = `Te reto a un partido de Futbolito de Clavos (código: ${shortCode}): ${shareUrl}`;
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }

  /**
   * Crea una nueva sala privada como Jugador 1.
   */
  async createRoom(matchConfig, callbacks = {}) {
    await this._ensureFirebase();
    this.leaveRoom();
    this.callbacks = callbacks;

    const { ref, get, set, onDisconnect } = this.fbDb;

    // Buscar un código libre
    let code = this._generateRoomCode();
    for (let attempt = 0; attempt < 6; attempt++) {
      const snap = await get(ref(this.db, `salas/${code}`));
      if (!snap.exists()) break;
      code = this._generateRoomCode();
    }

    this.roomCode = code;
    this.playerNum = 1;
    this.lastProcessedSeq = 0;
    this.lastProcessedFinalSeq = 0;
    this.lastRematchSeq = 0;
    this.roomRef = ref(this.db, `salas/${code}`);

    const boardSeed = Number(matchConfig.boardSeed) || Math.floor(1 + Math.random() * 999999);
    const fieldType = matchConfig.fieldType || "classic";

    const initialData = {
      code,
      createdAt: Date.now(),
      status: "waiting",
      boardSeed,
      fieldType,
      config: {
        formation: matchConfig.formation || "classic",
        fieldType,
        matchType: matchConfig.matchType || "goals",
        goalLimit: Number(matchConfig.goalLimit || 5),
        aimGuide: matchConfig.aimGuide || "short",
        boardSeed
      },
      players: {
        p1: { connected: true, joinedAt: Date.now() },
        p2: { connected: false, joinedAt: 0 }
      },
      turn: 1,
      scores: { p1: 0, p2: 0 },
      actionSeq: 0,
      rematchSeq: 0,
      aim: { active: false, player: 0, angle: 0, power: 0 },
      lastAction: null,
      finalState: null
    };

    await set(this.roomRef, initialData);
    onDisconnect(ref(this.db, `salas/${code}/players/p1/connected`)).set(false);
    onDisconnect(ref(this.db, `salas/${code}/aim`)).set({ active: false, player: 0, angle: 0, power: 0 });
    this._bindPresence();
    this._subscribe();

    return code;
  }

  /**
   * Se une a una sala existente como Jugador 2.
   */
  async joinRoom(rawCode, callbacks = {}) {
    await this._ensureFirebase();
    const code = this.normalizeRoomCode(rawCode);
    if (!code) {
      throw new Error("Ingresa un código de 4 dígitos (ej. 4829).");
    }

    this.leaveRoom();
    this.callbacks = callbacks;

    const { ref, get, update, onDisconnect } = this.fbDb;
    const roomRef = ref(this.db, `salas/${code}`);
    const snap = await get(roomRef);

    const shortCode = this.formatDisplayCode(code);
    if (!snap.exists()) {
      throw new Error(`No se encontró la sala "${shortCode}". Verifica el código o crea una nueva.`);
    }

    const data = snap.val();
    if (data.players?.p2?.connected) {
      throw new Error(`La sala "${shortCode}" ya tiene 2 jugadores conectados.`);
    }

    this.roomCode = code;
    this.playerNum = 2;
    this.roomRef = roomRef;
    this.lastProcessedSeq = data.lastAction?.seq || 0;
    this.lastProcessedFinalSeq = data.finalState?.seq || 0;
    this.lastRematchSeq = data.rematchSeq || 0;

    await update(roomRef, {
      status: "playing",
      "players/p2": { connected: true, joinedAt: Date.now() }
    });

    onDisconnect(ref(this.db, `salas/${code}/players/p2/connected`)).set(false);
    onDisconnect(ref(this.db, `salas/${code}/aim`)).set({ active: false, player: 0, angle: 0, power: 0 });
    this._bindPresence();
    this._subscribe();

    return { code, config: data.config, roomData: data };
  }

  /**
   * Mantiene la presencia local sincronizada ante micro-suspensiones de red en iOS/móviles:
   * al reconectarse el socket de Firebase (.info/connected), re-arma onDisconnect y restaura connected=true.
   */
  _bindPresence() {
    if (!this.db || !this.fbDb || !this.roomCode || !this.playerNum) return;
    if (this.unsubscribeConnected) {
      this.unsubscribeConnected();
      this.unsubscribeConnected = null;
    }
    const { ref, onValue, set, onDisconnect } = this.fbDb;
    const myKey = this.playerNum === 1 ? "p1" : "p2";
    const myConnRef = ref(this.db, `salas/${this.roomCode}/players/${myKey}/connected`);
    const aimRef = ref(this.db, `salas/${this.roomCode}/aim`);
    const infoRef = ref(this.db, ".info/connected");

    this.unsubscribeConnected = onValue(infoRef, (snap) => {
      if (!snap.val() || !this.roomCode) return;
      onDisconnect(myConnRef).set(false);
      onDisconnect(aimRef).set({ active: false, player: 0, angle: 0, power: 0 });
      set(myConnRef, true).catch(() => {});
    });
  }

  _subscribe() {
    if (!this.roomRef || !this.fbDb) return;
    const { onValue } = this.fbDb;
    let startedNotified = false;
    this._lastOpponentConnected = null;

    this.unsubscribe = onValue(this.roomRef, (snap) => {
      if (!snap.exists()) {
        if (this.callbacks.onRoomClosed) this.callbacks.onRoomClosed();
        return;
      }

      const data = snap.val();

      // Notificar inicio cuando ambos están conectados
      if (!startedNotified && data.status === "playing" && data.players?.p1?.connected && data.players?.p2?.connected) {
        startedNotified = true;
        this._lastOpponentConnected = true;
        if (this.callbacks.onMatchReady) {
          this.callbacks.onMatchReady(data);
        }
      }

      // Notificar cambios reales de presencia del rival (solo en transiciones, nunca en cada acción/apuntado)
      if (startedNotified) {
        const opponentKey = this.playerNum === 1 ? "p2" : "p1";
        const oppConnected = Boolean(data.players?.[opponentKey]?.connected);
        if (oppConnected !== this._lastOpponentConnected) {
          this._lastOpponentConnected = oppConnected;
          if (this.callbacks.onOpponentStatus) {
            this.callbacks.onOpponentStatus(oppConnected);
          }
        }
      }

      // Apuntado en tiempo real del rival (nodo ligero `aim`)
      if (this.callbacks.onRemoteAim) {
        const aim = data.aim || { active: false, player: 0, angle: 0, power: 0 };
        const aimKey = `${aim.active ? 1 : 0}|${aim.player || 0}|${aim.angle || 0}|${aim.power || 0}`;
        if (aimKey !== this._lastRemoteAimKey) {
          this._lastRemoteAimKey = aimKey;
          this.callbacks.onRemoteAim(aim);
        }
      }

      // Nueva acción del rival (disparo o acomodar 1 mm)
      if (data.lastAction && data.lastAction.seq > this.lastProcessedSeq) {
        this.lastProcessedSeq = data.lastAction.seq;
        if (data.lastAction.player !== this.playerNum && this.callbacks.onRemoteAction) {
          this.callbacks.onRemoteAction(data.lastAction);
        }
      }

      // Estado final autoritativo tras detenerse la polca
      if (data.finalState && data.finalState.seq > this.lastProcessedFinalSeq) {
        this.lastProcessedFinalSeq = data.finalState.seq;
        if (data.finalState.author !== this.playerNum && this.callbacks.onRemoteFinalState) {
          this.callbacks.onRemoteFinalState(data.finalState);
        }
      }

      // Solicitud de revancha
      if (data.rematchSeq && data.rematchSeq > this.lastRematchSeq) {
        this.lastRematchSeq = data.rematchSeq;
        this.lastProcessedSeq = 0;
        this.lastProcessedFinalSeq = 0;
        if (data.rematchBy !== this.playerNum && this.callbacks.onRemoteRematch) {
          this.callbacks.onRemoteRematch(data);
        }
      }
    });
  }

  /**
   * Publica el estado de apuntado en vivo del jugador activo en el nodo ligero `aim`
   * con throttling de máximo 1 actualización cada 80 ms mientras arrastra.
   * Al soltar o cancelar (active: false), envía de inmediato para ocultar la paletita.
   */
  sendAim({ active, angle = 0, power = 0 }) {
    if (!this.roomRef || !this.fbDb || !this.roomCode) return;
    const { update } = this.fbDb;

    if (!active) {
      if (this._aimTimer) {
        clearTimeout(this._aimTimer);
        this._aimTimer = null;
      }
      this._pendingAimPayload = null;
      this._lastAimSentAt = Date.now();
      update(this.roomRef, {
        aim: { active: false, player: this.playerNum, angle: 0, power: 0, ts: Date.now() }
      }).catch((err) => console.warn("[Online aim clear]", err));
      return;
    }

    const normalizedAngle = Math.atan2(Math.sin(angle), Math.cos(angle));
    const now = Date.now();
    const payload = {
      active: true,
      player: this.playerNum,
      angle: Number(normalizedAngle.toFixed(4)),
      power: Number(Math.max(0, Math.min(1, power)).toFixed(3)),
      ts: now
    };

    const elapsed = now - this._lastAimSentAt;
    if (elapsed >= this._aimThrottleMs) {
      if (this._aimTimer) {
        clearTimeout(this._aimTimer);
        this._aimTimer = null;
      }
      this._pendingAimPayload = null;
      this._lastAimSentAt = now;
      update(this.roomRef, { aim: payload }).catch((err) => console.warn("[Online aim]", err));
    } else {
      this._pendingAimPayload = payload;
      if (!this._aimTimer) {
        const waitMs = Math.max(10, this._aimThrottleMs - elapsed);
        this._aimTimer = setTimeout(() => {
          this._aimTimer = null;
          if (!this._pendingAimPayload || !this.roomRef || !this.fbDb || !this.roomCode) return;
          const nextPayload = this._pendingAimPayload;
          this._pendingAimPayload = null;
          this._lastAimSentAt = Date.now();
          update(this.roomRef, { aim: nextPayload }).catch((err) => console.warn("[Online aim]", err));
        }, waitMs);
      }
    }
  }

  /**
   * Publica el disparo del jugador actual en coordenadas canónicas de FÍSICA
   * junto con su trayectoria autoritativa compacta (traj) para que ambos clientes
   * reproduzcan exactamente el mismo recorrido y punto final sin saltos.
   */
  async sendShot({ seq, startX, startY, angle, power, traj = null }) {
    if (!this.roomRef || !this.fbDb) return;
    this.lastProcessedSeq = Math.max(this.lastProcessedSeq, seq);
    const normalizedAngle = Math.atan2(Math.sin(angle), Math.cos(angle));
    const { update } = this.fbDb;
    await update(this.roomRef, {
      actionSeq: seq,
      aim: { active: false, player: this.playerNum, angle: 0, power: 0, ts: Date.now() },
      lastAction: {
        seq,
        type: "shot",
        player: this.playerNum,
        startX: Number(startX.toFixed(2)),
        startY: Number(startY.toFixed(2)),
        angle: Number(normalizedAngle.toFixed(5)),
        power: Number(power.toFixed(4)),
        traj: traj || null,
        timestamp: Date.now()
      }
    });
  }

  /**
   * Publica el uso de "Acomodar 1 mm".
   */
  async sendNudge({ seq, x, y }) {
    if (!this.roomRef || !this.fbDb) return;
    this.lastProcessedSeq = Math.max(this.lastProcessedSeq, seq);
    const { update } = this.fbDb;
    await update(this.roomRef, {
      actionSeq: seq,
      aim: { active: false, player: this.playerNum, angle: 0, power: 0 },
      lastAction: {
        seq,
        type: "nudge",
        player: this.playerNum,
        x: Number(x.toFixed(2)),
        y: Number(y.toFixed(2)),
        timestamp: Date.now()
      }
    });
  }

  /**
   * Publica el estado autoritativo final cuando la polca se detiene tras el disparo del jugador local.
   */
  async sendFinalState(state) {
    if (!this.roomRef || !this.fbDb) return;
    this.lastProcessedFinalSeq = Math.max(this.lastProcessedFinalSeq, state.seq);
    const { update } = this.fbDb;
    await update(this.roomRef, {
      turn: state.nextTurn,
      scores: state.scores,
      finalState: {
        seq: state.seq,
        author: this.playerNum,
        ballX: Number(state.ballX.toFixed(2)),
        ballY: Number(state.ballY.toFixed(2)),
        scoredBy: state.scoredBy,
        nextTurn: state.nextTurn,
        scores: state.scores,
        timeLeft: Number((state.timeLeft ?? 180).toFixed(2)),
        goldenGoal: Boolean(state.goldenGoal),
        winner: state.winner || 0,
        stats: state.stats || null
      }
    });
  }

  /**
   * Inicia una revancha sincronizada en la misma sala con una nueva `boardSeed` y `fieldType` compartidos.
   */
  async sendRematch(boardSeed = null, fieldType = null) {
    if (!this.roomRef || !this.fbDb) return;
    const nextRematch = this.lastRematchSeq + 1;
    const nextSeed = Number(boardSeed) || Math.floor(1 + Math.random() * 999999);
    this.lastRematchSeq = nextRematch;
    this.lastProcessedSeq = 0;
    this.lastProcessedFinalSeq = 0;
    const { update } = this.fbDb;
    const payload = {
      turn: 1,
      actionSeq: 0,
      boardSeed: nextSeed,
      "config/boardSeed": nextSeed,
      scores: { p1: 0, p2: 0 },
      rematchSeq: nextRematch,
      rematchBy: this.playerNum,
      aim: { active: false, player: 0, angle: 0, power: 0 },
      lastAction: null,
      finalState: null
    };
    if (fieldType) {
      payload.fieldType = fieldType;
      payload["config/fieldType"] = fieldType;
    }
    await update(this.roomRef, payload);
  }

  leaveRoom() {
    if (this._aimTimer) {
      clearTimeout(this._aimTimer);
      this._aimTimer = null;
    }
    this._pendingAimPayload = null;
    this._lastRemoteAimKey = "";
    this._lastOpponentConnected = null;
    if (this.unsubscribeConnected) {
      this.unsubscribeConnected();
      this.unsubscribeConnected = null;
    }
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    if (this.roomRef && this.fbDb && this.playerNum) {
      const { ref, set } = this.fbDb;
      const key = this.playerNum === 1 ? "p1" : "p2";
      set(ref(this.db, `salas/${this.roomCode}/aim`), { active: false, player: 0, angle: 0, power: 0 }).catch(() => {});
      set(ref(this.db, `salas/${this.roomCode}/players/${key}/connected`), false).catch(() => {});
    }
    this.roomRef = null;
    this.roomCode = null;
    this.playerNum = 0;
    this.callbacks = {};
  }
}
