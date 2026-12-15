/**
 * Motor de física propio para "Fútbol de Clavos".
 * Incluye sub-stepping adaptativo (sin túneles incluso al 100% de potencia),
 * fricción realista sobre madera, restitución diferenciada (hilo > clavo > poste > red),
 * vibración física de hilos elásticos, formaciones de clavos y predictor de puntería.
 */

export const FIXED_DT = 1 / 120;
const SUBSTEPS_PER_FIXED_STEP = 8; // 960 Hz interno -> máx ~1.54 px por subpaso al 100% de potencia

// [SKILL-TUNING] Paquete centralizado de ajuste de jugabilidad y habilidad (flag maestro para activar/revertir rápido)
export const SKILL_TUNING = {
  enabled: true,
  maxShotSpeed: 1180, // [SKILL-TUNING] antes: 1480
  baseMaxShotSpeed: 1480,
  restitutionNail: 0.68, // [SKILL-TUNING] antes: 0.78
  baseRestitutionNail: 0.78,
  goalHalfH: 70, // [SKILL-TUNING] antes: 76
  baseGoalHalfH: 76,
  powerExponent: 1.55, // [SKILL-TUNING] antes: 1.15
  basePowerExponent: 1.15,
  redZoneStart: 0.82, // [SKILL-TUNING] último 18% de potencia (antes: sin zona roja)
  redZoneMaxJitterRad: 0.045 // [SKILL-TUNING] ±2.58° máx. al 100% de potencia (antes: 0)
};

const ACTIVE_GOAL_HALF_H = SKILL_TUNING.enabled ? SKILL_TUNING.goalHalfH : SKILL_TUNING.baseGoalHalfH; // [SKILL-TUNING] antes: 76

export const BOARD = {
  W: 1120,
  H: 680,
  FIELD_X: 92,
  FIELD_Y: 64,
  FIELD_W: 936,
  FIELD_H: 552,
  FIELD_RIGHT: 1028,
  FIELD_BOTTOM: 616,
  CENTER_X: 560,
  CENTER_Y: 340,
  GOAL_HALF_H: ACTIVE_GOAL_HALF_H, // [SKILL-TUNING] antes: 76 (ahora: 70)
  GOAL_TOP: 340 - ACTIVE_GOAL_HALF_H, // [SKILL-TUNING] antes: 264 (ahora: 270)
  GOAL_BOTTOM: 340 + ACTIVE_GOAL_HALF_H, // [SKILL-TUNING] antes: 416 (ahora: 410)
  GOAL_DEPTH: 48,
  BALL_RADIUS: 14.56, // +12% sobre 13 px lógicos (física y render 3D sincronizados)
  NAIL_RADIUS: 8.5,
  POST_RADIUS: 9.5,
  STRING_HALF_THICKNESS: 2.0,
  NET_HALF_THICKNESS: 2.5,

  MIN_SHOT_SPEED: 95,
  MAX_SHOT_SPEED: SKILL_TUNING.enabled ? SKILL_TUNING.maxShotSpeed : SKILL_TUNING.baseMaxShotSpeed, // [SKILL-TUNING] antes: 1480 (ahora: 1180)

  RESTITUTION_STRING: 0.90,
  RESTITUTION_NAIL: SKILL_TUNING.enabled ? SKILL_TUNING.restitutionNail : SKILL_TUNING.baseRestitutionNail, // [SKILL-TUNING] antes: 0.78 (ahora: 0.68)
  RESTITUTION_POST: 0.70,
  RESTITUTION_NET: 0.28,

  WOOD_DRAG: 0.61,
  ROLLING_DECEL: 34,
  CREEP_SPEED: 55,
  CREEP_DECEL: 20,
  MICRO_SLOPE_SPEED_MAX: 195,
  MICRO_SLOPE_ACCEL: 26,
  ULTRA_SLOW_SPEED: 16,
  MAX_ULTRA_SLOW_TIME: 1.5, // Red de seguridad gradual (~1.5 s) sin cortes bruscos
  STOP_SPEED: 0.75
};

/**
 * Configuración unificada (física determinista + material 3D + timbre de rodadura)
 * para las 5 superficies/canchas seleccionables.
 */
export const FIELD_CONFIGS = {
  classic: {
    id: "classic",
    name: "Clásica",
    frictionMult: 1.0,
    slopeMult: 1.0,
    borderRestMult: 1.0,
    hasDust: false,
    hasDirtTint: false,
    visual: { roughness: 0.82, envMapIntensity: 0.45, bumpScale: 0.006, clearcoat: 0, clearcoatRoughness: 0.5 },
    audio: { bpMult: 1.0, lpMult: 1.0, qMult: 1.0, gainMult: 1.0, lfoMult: 1.0 }
  },
  dirt: {
    id: "dirt",
    name: "Tierra",
    frictionMult: 1.3,
    slopeMult: 1.55,
    borderRestMult: 0.92,
    hasDust: true,
    hasDirtTint: true,
    visual: { roughness: 0.96, envMapIntensity: 0.22, bumpScale: 0.026, clearcoat: 0, clearcoatRoughness: 0.85 },
    audio: { bpMult: 1.28, lpMult: 1.24, qMult: 0.85, gainMult: 1.15, lfoMult: 1.35 }
  },
  concrete: {
    id: "concrete",
    name: "Multicancha",
    frictionMult: 0.84,
    slopeMult: 0.82,
    borderRestMult: 1.03,
    hasDust: false,
    hasDirtTint: false,
    visual: { roughness: 0.86, envMapIntensity: 0.42, bumpScale: 0.018, clearcoat: 0.06, clearcoatRoughness: 0.65 },
    audio: { bpMult: 1.36, lpMult: 1.22, qMult: 1.28, gainMult: 1.12, lfoMult: 1.18 }
  },
  parquet: {
    id: "parquet",
    name: "Parquet",
    frictionMult: 0.68,
    slopeMult: 0.25,
    borderRestMult: 1.04,
    hasDust: false,
    hasDirtTint: false,
    visual: { roughness: 0.22, envMapIntensity: 1.55, bumpScale: 0.007, clearcoat: 0.92, clearcoatRoughness: 0.14 },
    audio: { bpMult: 1.18, lpMult: 1.26, qMult: 1.22, gainMult: 0.95, lfoMult: 0.85 }
  },
  turf: {
    id: "turf",
    name: "Sintético",
    frictionMult: 1.42,
    slopeMult: 0.55,
    borderRestMult: 0.86,
    hasDust: false,
    hasDirtTint: false,
    visual: { roughness: 0.97, envMapIntensity: 0.18, bumpScale: 0.022, clearcoat: 0, clearcoatRoughness: 0.9 },
    audio: { bpMult: 0.68, lpMult: 0.64, qMult: 0.78, gainMult: 0.88, lfoMult: 0.92 }
  }
};

/**
 * Formaciones de clavos normalizadas (solo lado izquierdo; el derecho se refleja simétricamente).
 * nx: fracción del ancho de cancha (0 = línea de gol izquierda, 0.5 = mitad de cancha)
 * ny: fracción desde el centro vertical (-1 = banda superior, +1 = banda inferior)
 */
export const FORMATIONS = {
  classic: {
    name: "Clásica (1-4-3-3)",
    description: "22 clavos en disposición 1-4-3-3 por lado",
    sideLayout: [
      // Arquero (1)
      { nx: 0.055, ny: 0.0, role: "gk" },
      // Defensas centrales (2)
      { nx: 0.145, ny: -0.21, role: "def" },
      { nx: 0.145, ny: 0.21, role: "def" },
      // Laterales (2)
      { nx: 0.200, ny: -0.68, role: "def" },
      { nx: 0.200, ny: 0.68, role: "def" },
      // Volante central (1)
      { nx: 0.265, ny: 0.0, role: "mid" },
      // Interiores (2)
      { nx: 0.335, ny: -0.46, role: "mid" },
      { nx: 0.335, ny: 0.46, role: "mid" },
      // Extremos (2)
      { nx: 0.425, ny: -0.66, role: "fwd" },
      { nx: 0.425, ny: 0.66, role: "fwd" },
      // Delantero centro (1)
      { nx: 0.415, ny: 0.0, role: "fwd" }
    ]
  },
  defensive: {
    name: "Cerrada / Defensiva",
    description: "26 clavos con mayor densidad en defensa y mediocampo",
    sideLayout: [
      // Arquero (1)
      { nx: 0.052, ny: 0.0, role: "gk" },
      // Defensores (5)
      { nx: 0.16, ny: -0.76, role: "def" },
      { nx: 0.15, ny: -0.36, role: "def" },
      { nx: 0.185, ny: 0.0, role: "def" },
      { nx: 0.15, ny: 0.36, role: "def" },
      { nx: 0.16, ny: 0.76, role: "def" },
      // Mediocampistas (4)
      { nx: 0.295, ny: -0.65, role: "mid" },
      { nx: 0.295, ny: -0.22, role: "mid" },
      { nx: 0.295, ny: 0.22, role: "mid" },
      { nx: 0.295, ny: 0.65, role: "mid" },
      // Delanteros (3)
      { nx: 0.418, ny: -0.54, role: "fwd" },
      { nx: 0.41, ny: 0.0, role: "fwd" },
      { nx: 0.418, ny: 0.54, role: "fwd" }
    ]
  },
  open: {
    name: "Abierta / Rápida",
    description: "14 clavos para un juego más veloz y con más espacios",
    sideLayout: [
      // Arquero (1)
      { nx: 0.058, ny: 0.0, role: "gk" },
      // Defensas (2)
      { nx: 0.175, ny: -0.34, role: "def" },
      { nx: 0.175, ny: 0.34, role: "def" },
      // Mediocampo en triángulo (3)
      { nx: 0.285, ny: 0.0, role: "mid" },
      { nx: 0.330, ny: -0.62, role: "mid" },
      { nx: 0.330, ny: 0.62, role: "mid" },
      // Delantero (1)
      { nx: 0.420, ny: 0.0, role: "fwd" }
    ]
  }
};

export function powerToSpeed(power) {
  const clamped = Math.max(0.04, Math.min(1, power));
  // [SKILL-TUNING] antes: 1.15 (ahora: 1.55 para mayor control táctico en tiros suaves/medios)
  const exp = SKILL_TUNING.enabled ? SKILL_TUNING.powerExponent : SKILL_TUNING.basePowerExponent;
  return BOARD.MIN_SHOT_SPEED + (BOARD.MAX_SHOT_SPEED - BOARD.MIN_SHOT_SPEED) * Math.pow(clamped, exp);
}

// [SKILL-TUNING] Zona roja de potencia (> 0.82): desvío angular progresivo hasta ±0.045 rad al 100% (antes: 0)
export function applyRedZoneJitter(angle, power) {
  if (!SKILL_TUNING.enabled || power <= SKILL_TUNING.redZoneStart) return angle;
  const span = Math.max(0.001, 1 - SKILL_TUNING.redZoneStart);
  const t = Math.max(0, Math.min(1, (power - SKILL_TUNING.redZoneStart) / span));
  const maxJitter = SKILL_TUNING.redZoneMaxJitterRad * t;
  const jitter = (Math.random() * 2 - 1) * maxJitter;
  return angle + jitter;
}

export function speedToDisplayKmh(speed) {
  // Escala expresiva de tablero (0 - 65 km/h equivalentes)
  return Math.round((speed / BOARD.MAX_SHOT_SPEED) * 65);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function generateBoardSeed() {
  return Math.floor(1 + Math.random() * 999999);
}

/**
 * Calcula una posición de saque central con micro-desplazamiento sutil (~16%–40% del radio de la pelota)
 * para evitar goles memorizados desde el centro. Si se entrega `deterministicKey` (modo online),
 * ambos clientes obtienen exactamente la misma coordenada sin tocar Firebase.
 */
export function computeKickoffPosition(deterministicKey = null) {
  const minR = BOARD.BALL_RADIUS * 0.16;
  const maxR = BOARD.BALL_RADIUS * 0.4;
  let u1;
  let u2;
  if (deterministicKey !== null && deterministicKey !== undefined && deterministicKey !== "") {
    const str = String(deterministicKey);
    let h1 = 2166136261 >>> 0;
    let h2 = 0x9e3779b9 >>> 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ (ch + i * 31), 2246822519) >>> 0;
    }
    h1 = Math.imul(h1 ^ (h1 >>> 15), 0x85ebca6b) >>> 0;
    h1 = (h1 ^ (h1 >>> 13)) >>> 0;
    h2 = Math.imul(h2 ^ (h2 >>> 15), 0xc2b2ae35) >>> 0;
    h2 = (h2 ^ (h2 >>> 13)) >>> 0;
    u1 = h1 / 4294967296;
    u2 = h2 / 4294967296;
  } else {
    u1 = Math.random();
    u2 = Math.random();
  }
  const angle = u1 * Math.PI * 2;
  const radius = minR + Math.sqrt(u2) * (maxR - minR);
  return {
    x: Math.round((BOARD.CENTER_X + Math.cos(angle) * radius) * 100) / 100,
    y: Math.round((BOARD.CENTER_Y + Math.sin(angle) * radius) * 100) / 100
  };
}

/**
 * Mapa determinista de micro-pendientes de la tabla de madera según `boardSeed`.
 * Combina ondas suaves de baja y media frecuencia cuyas fases se desplazan por la semilla
 * del partido, simulando leves irregularidades artesanales de la tabla (cero aleatoriedad en vuelo).
 */
export function getBoardSlope(x, y, boardSeed = 1) {
  const s = Number(boardSeed) || 1;
  const p1 = (s * 0.6180339887) * Math.PI * 2;
  const p2 = (s * 1.4142135623) * Math.PI * 2;
  const p3 = (s * 2.2360679775) * Math.PI * 2;
  const p4 = (s * 1.7320508075) * Math.PI * 2;

  const gx =
    Math.sin(x * 0.011 + y * 0.008 + p1) * 0.48 +
    Math.cos(x * 0.029 - y * 0.022 + p2) * 0.34 +
    Math.sin(x * 0.052 + y * 0.041 + p3) * 0.18;

  const gy =
    Math.cos(x * 0.009 - y * 0.013 + p2) * 0.48 +
    Math.sin(x * 0.024 + y * 0.034 + p4) * 0.34 +
    Math.cos(x * 0.048 - y * 0.055 + p1) * 0.18;

  return { gx, gy };
}

function buildPerimeterGeometry() {
  const posts = [];
  const strings = [];
  const netSegments = [];
  const netPosts = [];

  const fx = BOARD.FIELD_X;
  const fy = BOARD.FIELD_Y;
  const fr = BOARD.FIELD_RIGHT;
  const fb = BOARD.FIELD_BOTTOM;
  const gt = BOARD.GOAL_TOP;
  const gb = BOARD.GOAL_BOTTOM;
  const gd = BOARD.GOAL_DEPTH;

  const topXs = [];
  const topSegments = 6;
  for (let i = 0; i <= topSegments; i++) {
    topXs.push(fx + (BOARD.FIELD_W * i) / topSegments);
  }

  let postId = 0;
  const addPost = (x, y, isGoalPost = false, goalSide = 0) => {
    const p = {
      id: `post-${postId++}`,
      x,
      y,
      r: BOARD.POST_RADIUS,
      isGoalPost,
      goalSide
    };
    posts.push(p);
    return p;
  };

  let segId = 0;
  const addString = (x1, y1, x2, y2, side) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    strings.push({
      id: `str-${segId++}`,
      x1,
      y1,
      x2,
      y2,
      len,
      nx: -dy / len,
      ny: dx / len,
      kind: "string",
      side,
      vibAmp: 0,
      vibPhase: 0,
      vibT: 0.5,
      vibDir: 1
    });
  };

  const addNet = (x1, y1, x2, y2, goalSide) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    netSegments.push({
      id: `net-${segId++}`,
      x1,
      y1,
      x2,
      y2,
      len,
      nx: -dy / len,
      ny: dx / len,
      kind: "net",
      goalSide,
      vibAmp: 0,
      vibPhase: 0,
      vibT: 0.5,
      vibDir: 1
    });
  };

  // Postes superiores y sus hilos
  for (let i = 0; i < topXs.length; i++) {
    addPost(topXs[i], fy);
    if (i < topXs.length - 1) {
      addString(topXs[i], fy, topXs[i + 1], fy, "top");
    }
  }

  // Postes inferiores y sus hilos
  for (let i = 0; i < topXs.length; i++) {
    addPost(topXs[i], fb);
    if (i < topXs.length - 1) {
      addString(topXs[i], fb, topXs[i + 1], fb, "bottom");
    }
  }

  // Banda izquierda (arriba y abajo del arco izquierdo)
  const midLeftTopY = (fy + gt) / 2;
  const midLeftBotY = (gb + fb) / 2;
  addPost(fx, midLeftTopY);
  addPost(fx, gt, true, 1);
  addPost(fx, gb, true, 1);
  addPost(fx, midLeftBotY);

  addString(fx, fy, fx, midLeftTopY, "left");
  addString(fx, midLeftTopY, fx, gt, "left");
  addString(fx, gb, fx, midLeftBotY, "left");
  addString(fx, midLeftBotY, fx, fb, "left");

  // Banda derecha (arriba y abajo del arco derecho)
  addPost(fr, midLeftTopY);
  addPost(fr, gt, true, 2);
  addPost(fr, gb, true, 2);
  addPost(fr, midLeftBotY);

  addString(fr, fy, fr, midLeftTopY, "right");
  addString(fr, midLeftTopY, fr, gt, "right");
  addString(fr, gb, fr, midLeftBotY, "right");
  addString(fr, midLeftBotY, fr, fb, "right");

  // Arcos con malla artesanal (ligeramente ahusados atrás)
  const backInset = 8;
  const lxBack = fx - gd;
  const rxBack = fr + gd;

  // Postes traseros del arco izquierdo
  netPosts.push(
    { id: "netpost-l1", x: lxBack, y: gt + backInset, r: 6.5, goalSide: 1 },
    { id: "netpost-l2", x: lxBack, y: gb - backInset, r: 6.5, goalSide: 1 },
    { id: "netpost-r1", x: rxBack, y: gt + backInset, r: 6.5, goalSide: 2 },
    { id: "netpost-r2", x: rxBack, y: gb - backInset, r: 6.5, goalSide: 2 }
  );

  // Segmentos de red arco izquierdo
  addNet(fx, gt, lxBack, gt + backInset, 1);
  addNet(lxBack, gt + backInset, lxBack, gb - backInset, 1);
  addNet(lxBack, gb - backInset, fx, gb, 1);

  // Segmentos de red arco derecho
  addNet(fr, gt, rxBack, gt + backInset, 2);
  addNet(rxBack, gt + backInset, rxBack, gb - backInset, 2);
  addNet(rxBack, gb - backInset, fr, gb, 2);

  return { posts, strings, netSegments, netPosts };
}

export function buildFormationNails(formationKey = "classic") {
  const def = FORMATIONS[formationKey] || FORMATIONS.classic;
  const nails = [];
  let idx = 0;

  for (const item of def.sideLayout) {
    // Equipo 1 (Izquierda)
    const x1 = BOARD.FIELD_X + item.nx * BOARD.FIELD_W;
    const y1 = BOARD.CENTER_Y + item.ny * (BOARD.FIELD_H * 0.5);
    nails.push({
      id: `nail-${idx++}`,
      x: x1,
      y: y1,
      r: BOARD.NAIL_RADIUS,
      team: 1,
      role: item.role
    });

    // Equipo 2 (Derecha, reflejado simétricamente)
    const x2 = BOARD.FIELD_RIGHT - item.nx * BOARD.FIELD_W;
    const y2 = BOARD.CENTER_Y + item.ny * (BOARD.FIELD_H * 0.5);
    nails.push({
      id: `nail-${idx++}`,
      x: x2,
      y: y2,
      r: BOARD.NAIL_RADIUS,
      team: 2,
      role: item.role
    });
  }

  return nails;
}

export class PhysicsWorld {
  constructor(formationKey = "classic") {
    const geom = buildPerimeterGeometry();
    this.posts = geom.posts;
    this.strings = geom.strings;
    this.netSegments = geom.netSegments;
    this.netPosts = geom.netPosts;
    this.nails = [];
    this.formationKey = formationKey;
    this.fieldType = "classic";
    this.boardSeed = 1;
    this.ultraSlowTime = 0;

    this.ball = {
      x: BOARD.CENTER_X,
      y: BOARD.CENTER_Y,
      vx: 0,
      vy: 0,
      r: BOARD.BALL_RADIUS,
      rollX: 0,
      rollY: 0,
      spinAngle: 0
    };

    this.goalScoredBy = 0; // 0 = ninguno, 1 = Jugador 1 (gol en arco derecho), 2 = Jugador 2 (gol en arco izquierdo)
    this.shotOnGoalRecorded = false;
    this.activeShooter = 1;
    this.hitCooldowns = new Map();
    this.simTime = 0;

    this.setFormation(formationKey);
  }

  setFormation(formationKey) {
    this.formationKey = FORMATIONS[formationKey] ? formationKey : "classic";
    this.nails = buildFormationNails(this.formationKey);
  }

  setFieldType(fieldType) {
    this.fieldType = FIELD_CONFIGS[fieldType] ? fieldType : "classic";
  }

  getFieldConfig() {
    return FIELD_CONFIGS[this.fieldType] || FIELD_CONFIGS.classic;
  }

  setBoardSeed(seed) {
    const parsed = Number(seed);
    this.boardSeed = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 1;
  }

  resetBall(x = BOARD.CENTER_X, y = BOARD.CENTER_Y) {
    this.ball.x = x;
    this.ball.y = y;
    this.ball.vx = 0;
    this.ball.vy = 0;
    this.goalScoredBy = 0;
    this.shotOnGoalRecorded = false;
    this.ultraSlowTime = 0;
    this.hitCooldowns.clear();
  }

  resetBallForKickoff(deterministicKey = null) {
    const pos = computeKickoffPosition(deterministicKey);
    this.resetBall(pos.x, pos.y);
    return pos;
  }

  resetVibrations() {
    for (const s of this.strings) {
      s.vibAmp = 0;
      s.vibPhase = 0;
    }
    for (const n of this.netSegments) {
      n.vibAmp = 0;
      n.vibPhase = 0;
    }
  }

  isBallMoving() {
    return Math.hypot(this.ball.vx, this.ball.vy) > BOARD.STOP_SPEED;
  }

  launchBall(angle, power, shooter = 1) {
    const speed = powerToSpeed(power);
    this.ball.vx = Math.cos(angle) * speed;
    this.ball.vy = Math.sin(angle) * speed;
    this.goalScoredBy = 0;
    this.shotOnGoalRecorded = false;
    this.activeShooter = shooter;
    this.simTime = 0;
    this.ultraSlowTime = 0;
    this.hitCooldowns.clear();
    return speed;
  }

  /**
   * Avanza la simulación un paso de tiempo fijo determinista dt (por defecto FIXED_DT = 1/120 s)
   * usando sub-stepping fijo para trayectorias idénticas en pantallas de 60Hz y 120Hz.
   * Devuelve la lista de eventos ocurridos en este paso (rebotes, gol, tiro al arco).
   */
  step(dt = FIXED_DT, options = {}) {
    const events = [];
    const silent = Boolean(options.silent);
    const speed = Math.hypot(this.ball.vx, this.ball.vy);

    this.updateVibrations(dt);

    if (speed <= 0.001) {
      this.ball.vx = 0;
      this.ball.vy = 0;
      return events;
    }

    // Sub-stepping determinista: 8 subpasos fijos cuando dt == FIXED_DT (1/120s),
    // o escalado determinista si se invoca con otro dt (p. ej. IA).
    const steps =
      Math.abs(dt - FIXED_DT) < 1e-6
        ? SUBSTEPS_PER_FIXED_STEP
        : clamp(Math.ceil((speed * dt) / 1.8), 8, 36);
    const subDt = dt / steps;

    for (let s = 0; s < steps; s++) {
      this.simTime += subDt;
      const curSpeed = Math.hypot(this.ball.vx, this.ball.vy);
      if (curSpeed <= BOARD.STOP_SPEED && this.goalScoredBy === 0) {
        this.ball.vx = 0;
        this.ball.vy = 0;
        break;
      }

      // Fricción orgánica según superficie (FIELD_CONFIGS) con cola de inercia determinista:
      // cada cancha ajusta fricción, micro-pendientes (boardSeed) y restitución de bordes
      const fc = this.getFieldConfig();
      if (curSpeed > 0.001) {
        const expFactor = Math.exp(-BOARD.WOOD_DRAG * fc.frictionMult * subDt);
        let afterDrag = curSpeed * expFactor;

        // Desaceleración lineal suave y baja escalada por la superficie activa
        let decel = BOARD.ROLLING_DECEL * fc.frictionMult;
        if (curSpeed < BOARD.CREEP_SPEED) {
          const creepFrac = curSpeed / BOARD.CREEP_SPEED;
          decel =
            (BOARD.CREEP_DECEL + (BOARD.ROLLING_DECEL - BOARD.CREEP_DECEL) * creepFrac) *
            fc.frictionMult;
        }

        // Fase ultra-lenta (< 16 px/s): amortiguamiento exponencial muy gradual como red de seguridad
        // (1.5 s máx) para que nunca quede oscilando indefinidamente ni se corte de golpe
        if (this.goalScoredBy === 0 && curSpeed < BOARD.ULTRA_SLOW_SPEED) {
          this.ultraSlowTime += subDt;
          const safetyFrac = clamp(this.ultraSlowTime / BOARD.MAX_ULTRA_SLOW_TIME, 0, 1);
          afterDrag *= Math.exp(-3.6 * safetyFrac * safetyFrac * subDt);
          decel += 22 * safetyFrac * safetyFrac;
        } else {
          this.ultraSlowTime = 0;
        }

        const afterRoll = Math.max(0, afterDrag - decel * subDt);
        const ratio = afterRoll / curSpeed;
        this.ball.vx *= ratio;
        this.ball.vy *= ratio;

        // Micro-pendientes deterministas de la tabla (boardSeed + factor de superficie):
        // imperceptibles a velocidad media/alta; dan un suave serpenteo/acomodo en el tramo final
        if (
          this.goalScoredBy === 0 &&
          afterRoll > 2.2 &&
          afterRoll < BOARD.MICRO_SLOPE_SPEED_MAX &&
          this.ultraSlowTime < BOARD.MAX_ULTRA_SLOW_TIME * 0.82
        ) {
          const slowFrac = 1 - afterRoll / BOARD.MICRO_SLOPE_SPEED_MAX;
          // La fricción estática vence gradualmente a la pendiente cuando casi se detiene
          const staticFade = clamp((afterRoll - 2.2) / 11.0, 0, 1);
          const timeFade =
            this.ultraSlowTime <= 0.45
              ? 1
              : 1 - clamp((this.ultraSlowTime - 0.45) / (BOARD.MAX_ULTRA_SLOW_TIME * 0.82 - 0.45), 0, 1);
          const slopeWeight = Math.pow(slowFrac, 1.25) * staticFade * timeFade;
          const { gx, gy } = getBoardSlope(this.ball.x, this.ball.y, this.boardSeed);
          const mag = BOARD.MICRO_SLOPE_ACCEL * fc.slopeMult * slopeWeight * subDt;
          this.ball.vx += gx * mag;
          this.ball.vy += gy * mag;
        }

        // Red de seguridad final: solo si agotó el tiempo máximo en fase ultra-lenta
        if (this.goalScoredBy === 0 && this.ultraSlowTime >= BOARD.MAX_ULTRA_SLOW_TIME && Math.hypot(this.ball.vx, this.ball.vy) < 4.5) {
          this.ball.vx = 0;
          this.ball.vy = 0;
          break;
        }
      }

      this.ball.x += this.ball.vx * subDt;
      this.ball.y += this.ball.vy * subDt;

      // Rotación visual de la polca al rodar
      this.ball.rollX += (this.ball.vx * subDt) / this.ball.r;
      this.ball.rollY += (this.ball.vy * subDt) / this.ball.r;
      this.ball.spinAngle += (Math.hypot(this.ball.vx, this.ball.vy) * subDt) / (this.ball.r * 1.6);

      // 2 pasadas de resolución para evitar encajes entre dos obstáculos simultáneos
      for (let pass = 0; pass < 2; pass++) {
        this._resolveCircleList(this.nails, BOARD.RESTITUTION_NAIL, "nail", events, silent);
        this._resolveCircleList(this.posts, BOARD.RESTITUTION_POST, "post", events, silent);
        this._resolveCircleList(this.netPosts, BOARD.RESTITUTION_NET, "net", events, silent);
        this._resolveSegmentList(this.strings, BOARD.STRING_HALF_THICKNESS, BOARD.RESTITUTION_STRING, "string", events, silent);
        this._resolveSegmentList(this.netSegments, BOARD.NET_HALF_THICKNESS, BOARD.RESTITUTION_NET, "net", events, silent);
      }

      // Límites absolutos de seguridad dentro del marco exterior
      const minX = BOARD.FIELD_X - BOARD.GOAL_DEPTH + this.ball.r;
      const maxX = BOARD.FIELD_RIGHT + BOARD.GOAL_DEPTH - this.ball.r;
      const minY = BOARD.FIELD_Y + this.ball.r;
      const maxY = BOARD.FIELD_BOTTOM - this.ball.r;
      if (this.ball.x < minX) {
        this.ball.x = minX;
        this.ball.vx = Math.abs(this.ball.vx) * 0.3;
      } else if (this.ball.x > maxX) {
        this.ball.x = maxX;
        this.ball.vx = -Math.abs(this.ball.vx) * 0.3;
      }
      if (this.ball.y < minY && (this.ball.x >= BOARD.FIELD_X && this.ball.x <= BOARD.FIELD_RIGHT)) {
        this.ball.y = minY;
        this.ball.vy = Math.abs(this.ball.vy) * BOARD.RESTITUTION_STRING;
      } else if (this.ball.y > maxY && (this.ball.x >= BOARD.FIELD_X && this.ball.x <= BOARD.FIELD_RIGHT)) {
        this.ball.y = maxY;
        this.ball.vy = -Math.abs(this.ball.vy) * BOARD.RESTITUTION_STRING;
      }

      // Detección de tiro al arco (una vez por jugada)
      if (!this.shotOnGoalRecorded && this.goalScoredBy === 0) {
        const inGoalY = this.ball.y > BOARD.GOAL_TOP - 14 && this.ball.y < BOARD.GOAL_BOTTOM + 14;
        if (this.activeShooter === 1 && inGoalY && this.ball.x > BOARD.FIELD_RIGHT - 78 && this.ball.vx > 80) {
          this.shotOnGoalRecorded = true;
          events.push({ type: "shotOnGoal", shooter: 1 });
        } else if (this.activeShooter === 2 && inGoalY && this.ball.x < BOARD.FIELD_X + 78 && this.ball.vx < -80) {
          this.shotOnGoalRecorded = true;
          events.push({ type: "shotOnGoal", shooter: 2 });
        }
      }

      // Detección de Gol
      if (this.goalScoredBy === 0) {
        const inGoalOpening = this.ball.y > BOARD.GOAL_TOP && this.ball.y < BOARD.GOAL_BOTTOM;
        if (inGoalOpening && this.ball.x > BOARD.FIELD_RIGHT + this.ball.r * 0.6) {
          this.goalScoredBy = 1; // Jugador 1 anota en arco derecho
          if (!this.shotOnGoalRecorded && this.activeShooter === 1) {
            this.shotOnGoalRecorded = true;
            events.push({ type: "shotOnGoal", shooter: 1 });
          }
          events.push({ type: "goal", scoredBy: 1, x: this.ball.x, y: this.ball.y });
        } else if (inGoalOpening && this.ball.x < BOARD.FIELD_X - this.ball.r * 0.6) {
          this.goalScoredBy = 2; // Jugador 2 anota en arco izquierdo
          if (!this.shotOnGoalRecorded && this.activeShooter === 2) {
            this.shotOnGoalRecorded = true;
            events.push({ type: "shotOnGoal", shooter: 2 });
          }
          events.push({ type: "goal", scoredBy: 2, x: this.ball.x, y: this.ball.y });
        }
      }
    }

    if (Math.hypot(this.ball.vx, this.ball.vy) <= BOARD.STOP_SPEED) {
      this.ball.vx = 0;
      this.ball.vy = 0;
    }

    return events;
  }

  _canEmitHit(id, cooldown = 0.035) {
    const last = this.hitCooldowns.get(id);
    if (last !== undefined && this.simTime - last < cooldown) {
      return false;
    }
    this.hitCooldowns.set(id, this.simTime);
    return true;
  }

  _resolveCircleList(circles, restitution, kind, events, silent) {
    const ball = this.ball;
    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      const dx = ball.x - c.x;
      const dy = ball.y - c.y;
      const minDist = ball.r + c.r;
      const distSq = dx * dx + dy * dy;

      if (distSq < minDist * minDist) {
        const dist = Math.sqrt(distSq) || 0.0001;
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = minDist - dist;

        // Corrección posicional exacta
        ball.x += nx * (overlap + 0.02);
        ball.y += ny * (overlap + 0.02);

        const vn = ball.vx * nx + ball.vy * ny;
        if (vn < 0) {
          const impactSpeed = -vn;
          // Restitución sensible a la fuerza del impacto y superficie (postes/bordes)
          const fc = this.getFieldConfig();
          let effRest = restitution;
          if (kind === "nail" || kind === "post") {
            const forceFrac = clamp((impactSpeed - 40) / 760, 0, 1);
            const scale =
              kind === "nail"
                ? 0.88 + 0.15 * Math.pow(forceFrac, 0.75)
                : (0.86 + 0.17 * Math.pow(forceFrac, 0.75)) * fc.borderRestMult;
            effRest = clamp(restitution * scale, 0.45, 0.88);
          }

          // Descomposición normal + tangencial para pérdida orgánica en roces rasantes contra clavos/postes
          const tx = -ny;
          const ty = nx;
          const vt = ball.vx * tx + ball.vy * ty;
          const vnOut = -effRest * vn;
          let vtOut = vt;
          if (kind === "nail" || kind === "post") {
            const grazeRatio = clamp(Math.abs(vt) / (Math.abs(vt) + impactSpeed + 1), 0, 1);
            const tangLoss = clamp(0.03 + 0.075 * grazeRatio, 0, 0.11);
            vtOut = vt * (1 - tangLoss);
          }

          ball.vx = nx * vnOut + tx * vtOut;
          ball.vy = ny * vnOut + ty * vtOut;

          if (!silent && impactSpeed > 18 && this._canEmitHit(c.id)) {
            events.push({
              type: kind,
              id: c.id,
              x: c.x + nx * c.r,
              y: c.y + ny * c.r,
              nx,
              ny,
              speed: impactSpeed,
              isGoalPost: Boolean(c.isGoalPost),
              goalSide: c.goalSide || 0
            });
            // Golpear un palo del arco rival también cuenta como tiro al arco
            if (c.isGoalPost && !this.shotOnGoalRecorded) {
              if ((this.activeShooter === 1 && c.goalSide === 2) || (this.activeShooter === 2 && c.goalSide === 1)) {
                this.shotOnGoalRecorded = true;
                events.push({ type: "shotOnGoal", shooter: this.activeShooter });
              }
            }
          }
        }
      }
    }
  }

  _resolveSegmentList(segments, halfThick, restitution, kind, events, silent) {
    const ball = this.ball;
    const minDist = ball.r + halfThick;
    const minDistSq = minDist * minDist;

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const abx = seg.x2 - seg.x1;
      const aby = seg.y2 - seg.y1;
      const lenSq = abx * abx + aby * aby;
      if (lenSq < 0.0001) continue;

      const t = clamp(((ball.x - seg.x1) * abx + (ball.y - seg.y1) * aby) / lenSq, 0, 1);
      const cx = seg.x1 + abx * t;
      const cy = seg.y1 + aby * t;

      const dx = ball.x - cx;
      const dy = ball.y - cy;
      const distSq = dx * dx + dy * dy;

      if (distSq < minDistSq) {
        const dist = Math.sqrt(distSq) || 0.0001;
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = minDist - dist;

        ball.x += nx * (overlap + 0.02);
        ball.y += ny * (overlap + 0.02);

        const vn = ball.vx * nx + ball.vy * ny;
        if (vn < 0) {
          const impactSpeed = -vn;
          // Restitución sensible a la velocidad y a la superficie en hilos/bordes
          const fc = this.getFieldConfig();
          let effRest = restitution;
          if (kind === "string") {
            const forceFrac = clamp((impactSpeed - 40) / 780, 0, 1);
            effRest = clamp(
              restitution * (0.86 + 0.17 * Math.pow(forceFrac, 0.75)) * fc.borderRestMult,
              0.62,
              0.95
            );
          }
          const j = -(1 + effRest) * vn;
          ball.vx += j * nx;
          ball.vy += j * ny;

          // Activar vibración física de cuerda en el punto exacto del impacto
          if (!silent && impactSpeed > 14) {
            seg.vibT = clamp(t, 0.08, 0.92);
            const targetAmp = kind === "string"
              ? clamp(impactSpeed * 0.017, 2.2, 18)
              : clamp(impactSpeed * 0.014, 1.8, 12);
            seg.vibAmp = Math.max(seg.vibAmp, targetAmp);
            seg.vibPhase = 0;
            // La cuerda se deflecta en sentido opuesto a la normal de rebote (hacia donde iba la polca)
            const dotSegN = (-nx) * seg.nx + (-ny) * seg.ny;
            seg.vibDir = dotSegN >= 0 ? 1 : -1;
          }

          if (!silent && impactSpeed > 18 && this._canEmitHit(seg.id)) {
            events.push({
              type: kind,
              id: seg.id,
              x: cx,
              y: cy,
              t,
              speed: impactSpeed
            });
          }
        }
      }
    }
  }

  updateVibrations(dt) {
    for (let i = 0; i < this.strings.length; i++) {
      const s = this.strings[i];
      if (s.vibAmp > 0.05) {
        s.vibPhase += dt * 52;
        s.vibAmp *= Math.exp(-5.6 * dt);
      } else {
        s.vibAmp = 0;
      }
    }
    for (let i = 0; i < this.netSegments.length; i++) {
      const n = this.netSegments[i];
      if (n.vibAmp > 0.05) {
        n.vibPhase += dt * 28;
        n.vibAmp *= Math.exp(-4.0 * dt);
      } else {
        n.vibAmp = 0;
      }
    }
  }

  /**
   * Comprueba si la polca quedó encajada o pegada a un clavo, poste o esquina/banda.
   */
  isBallWedged() {
    if (this.isBallMoving() || this.goalScoredBy !== 0) return false;

    const bx = this.ball.x;
    const by = this.ball.y;
    const br = this.ball.r;

    let minGap = Infinity;
    let tightContacts = 0;

    for (const n of this.nails) {
      const gap = Math.hypot(bx - n.x, by - n.y) - (br + n.r);
      if (gap < minGap) minGap = gap;
      if (gap < 14) tightContacts++;
    }
    for (const p of this.posts) {
      const gap = Math.hypot(bx - p.x, by - p.y) - (br + p.r);
      if (gap < minGap) minGap = gap;
      if (gap < 14) tightContacts++;
    }
    for (const s of this.strings) {
      const gap = this._pointToSegmentDist(bx, by, s) - (br + BOARD.STRING_HALF_THICKNESS);
      if (gap < minGap) minGap = gap;
      if (gap < 12) tightContacts++;
    }

    return minGap < 6.5 || tightContacts >= 2;
  }

  /**
   * Mueve suavemente la polca ~1 mm lógico (9 px) hacia espacio libre si quedó encajada.
   * Devuelve { moved, x, y }.
   */
  nudgeBall() {
    const bx = this.ball.x;
    const by = this.ball.y;
    const br = this.ball.r;

    let rx = 0;
    let ry = 0;

    const addRepulsion = (ox, oy, dist, range) => {
      if (dist < range && dist > 0.001) {
        const weight = (range - dist) / range;
        rx += ((bx - ox) / dist) * weight;
        ry += ((by - oy) / dist) * weight;
      }
    };

    for (const n of this.nails) {
      const d = Math.hypot(bx - n.x, by - n.y);
      addRepulsion(n.x, n.y, d, br + n.r + 32);
    }
    for (const p of this.posts) {
      const d = Math.hypot(bx - p.x, by - p.y);
      addRepulsion(p.x, p.y, d, br + p.r + 32);
    }
    for (const s of this.strings) {
      const closest = this._closestPointOnSegment(bx, by, s);
      const d = Math.hypot(bx - closest.x, by - closest.y);
      addRepulsion(closest.x, closest.y, d, br + 28);
    }

    // Sesgo suave al centro por si los vectores se cancelan exactamente
    const toCx = BOARD.CENTER_X - bx;
    const toCy = BOARD.CENTER_Y - by;
    const toCLen = Math.hypot(toCx, toCy) || 1;
    rx += (toCx / toCLen) * 0.25;
    ry += (toCy / toCLen) * 0.25;

    const baseAngle = Math.atan2(ry, rx);
    const stepDist = 9.5;
    let bestPos = null;
    let bestClearance = this._minClearanceAt(bx, by);

    // Evaluar el ángulo principal y variaciones alrededor para elegir el desatasco más limpio
    const offsets = [0, 0.3, -0.3, 0.65, -0.65, 1.05, -1.05, 1.5, -1.5, Math.PI];
    for (const off of offsets) {
      const ang = baseAngle + off;
      const tx = clamp(bx + Math.cos(ang) * stepDist, BOARD.FIELD_X + br + 3, BOARD.FIELD_RIGHT - br - 3);
      const ty = clamp(by + Math.sin(ang) * stepDist, BOARD.FIELD_Y + br + 3, BOARD.FIELD_BOTTOM - br - 3);
      const clearance = this._minClearanceAt(tx, ty);
      if (clearance > bestClearance + 0.5) {
        bestClearance = clearance;
        bestPos = { x: tx, y: ty };
      }
    }

    if (!bestPos) {
      return { moved: false, x: bx, y: by };
    }

    this.ball.x = bestPos.x;
    this.ball.y = bestPos.y;
    this.ball.vx = 0;
    this.ball.vy = 0;
    return { moved: true, x: bestPos.x, y: bestPos.y };
  }

  _minClearanceAt(x, y) {
    const br = this.ball.r;
    let minGap = Infinity;
    for (const n of this.nails) {
      const g = Math.hypot(x - n.x, y - n.y) - (br + n.r);
      if (g < minGap) minGap = g;
    }
    for (const p of this.posts) {
      const g = Math.hypot(x - p.x, y - p.y) - (br + p.r);
      if (g < minGap) minGap = g;
    }
    for (const s of this.strings) {
      const g = this._pointToSegmentDist(x, y, s) - (br + BOARD.STRING_HALF_THICKNESS);
      if (g < minGap) minGap = g;
    }
    return minGap;
  }

  _closestPointOnSegment(px, py, seg) {
    const abx = seg.x2 - seg.x1;
    const aby = seg.y2 - seg.y1;
    const lenSq = abx * abx + aby * aby || 1;
    const t = clamp(((px - seg.x1) * abx + (py - seg.y1) * aby) / lenSq, 0, 1);
    return { x: seg.x1 + abx * t, y: seg.y1 + aby * t, t };
  }

  _pointToSegmentDist(px, py, seg) {
    const c = this._closestPointOnSegment(px, py, seg);
    return Math.hypot(px - c.x, py - c.y);
  }

  /**
   * Predicción geométrica exacta de la guía de puntería ("full" o "short").
   * Usa avance fino con esfera del radio de la polca para predecir el primer rebote.
   */
  predictAimPath(angle, power, mode = "short") {
    if (mode === "none") return null;

    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const maxFirstDist = mode === "short" ? 55 + power * 115 : 140 + power * 520;

    const first = this._castBallRay(this.ball.x, this.ball.y, dirX, dirY, maxFirstDist);
    const segments = [{ x1: this.ball.x, y1: this.ball.y, x2: first.x, y2: first.y }];

    if (mode === "full" && first.hit) {
      const bounceLen = 70 + power * 125;
      const second = this._castBallRay(
        first.x + first.nx * 0.5,
        first.y + first.ny * 0.5,
        first.rx,
        first.ry,
        bounceLen
      );
      segments.push({
        x1: first.x,
        y1: first.y,
        x2: second.x,
        y2: second.y,
        isBounce: true
      });
    }

    return {
      segments,
      hitPoint: first.hit ? { x: first.x, y: first.y, kind: first.kind } : null
    };
  }

  _castBallRay(startX, startY, dirX, dirY, maxDist) {
    const step = 3.0;
    const br = this.ball.r;
    let x = startX;
    let y = startY;
    let traveled = 0;

    while (traveled < maxDist) {
      const nextStep = Math.min(step, maxDist - traveled);
      x += dirX * nextStep;
      y += dirY * nextStep;
      traveled += nextStep;

      // Verificar clavos
      for (let i = 0; i < this.nails.length; i++) {
        const n = this.nails[i];
        const dx = x - n.x;
        const dy = y - n.y;
        const minD = br + n.r;
        if (dx * dx + dy * dy <= minD * minD) {
          const d = Math.hypot(dx, dy) || 1;
          const nx = dx / d;
          const ny = dy / d;
          const dot = dirX * nx + dirY * ny;
          if (dot < 0) {
            return {
              hit: true,
              kind: "nail",
              x: n.x + nx * minD,
              y: n.y + ny * minD,
              nx,
              ny,
              rx: dirX - 2 * dot * nx,
              ry: dirY - 2 * dot * ny
            };
          }
        }
      }

      // Verificar postes
      for (let i = 0; i < this.posts.length; i++) {
        const p = this.posts[i];
        const dx = x - p.x;
        const dy = y - p.y;
        const minD = br + p.r;
        if (dx * dx + dy * dy <= minD * minD) {
          const d = Math.hypot(dx, dy) || 1;
          const nx = dx / d;
          const ny = dy / d;
          const dot = dirX * nx + dirY * ny;
          if (dot < 0) {
            return {
              hit: true,
              kind: "post",
              x: p.x + nx * minD,
              y: p.y + ny * minD,
              nx,
              ny,
              rx: dirX - 2 * dot * nx,
              ry: dirY - 2 * dot * ny
            };
          }
        }
      }

      // Verificar hilos elásticos
      for (let i = 0; i < this.strings.length; i++) {
        const s = this.strings[i];
        const c = this._closestPointOnSegment(x, y, s);
        const dx = x - c.x;
        const dy = y - c.y;
        const minD = br + BOARD.STRING_HALF_THICKNESS;
        if (dx * dx + dy * dy <= minD * minD) {
          const d = Math.hypot(dx, dy) || 1;
          const nx = dx / d;
          const ny = dy / d;
          const dot = dirX * nx + dirY * ny;
          if (dot < 0) {
            return {
              hit: true,
              kind: "string",
              x: c.x + nx * minD,
              y: c.y + ny * minD,
              nx,
              ny,
              rx: dirX - 2 * dot * nx,
              ry: dirY - 2 * dot * ny
            };
          }
        }
      }

      // Si entra al arco, detener la guía en el fondo del arco
      if (x < BOARD.FIELD_X - BOARD.GOAL_DEPTH + br || x > BOARD.FIELD_RIGHT + BOARD.GOAL_DEPTH - br) {
        return { hit: false, x, y };
      }
    }

    return { hit: false, x, y };
  }

  /**
   * Clona el mundo físico de forma ligera para las evaluaciones tácticas de la IA
   * y el pre-cálculo autoritativo de trayectorias en modo online.
   */
  cloneForSimulation() {
    const copy = new PhysicsWorld(this.formationKey);
    copy.setFieldType(this.fieldType);
    copy.setBoardSeed(this.boardSeed);
    copy.ball.x = this.ball.x;
    copy.ball.y = this.ball.y;
    copy.ball.vx = 0;
    copy.ball.vy = 0;
    return copy;
  }

  /**
   * Pre-simula el tiro completo de forma determinista (FIXED_DT = 1/120 s) en < 2 ms
   * y genera una trayectoria compacta autoritativa (puntos a 30 Hz + eventos de impacto)
   * para que ambos dispositivos (Mac/iPhone/Android) reproduzcan EXACTAMENTE el mismo
   * recorrido y punto final sin saltos ni divergencias entre motores JS (V8 vs WebKit).
   */
  recordAuthoritativeShot(startX, startY, angle, power, shooter = 1) {
    const sim = this.cloneForSimulation();
    sim.resetBall(startX, startY);
    sim.launchBall(angle, power, shooter);

    const sampleStride = 4; // 120 Hz / 4 = 30 Hz de waypoints (compacto y ultra fluido)
    const pts = [Math.round(startX * 10), Math.round(startY * 10)];
    const evs = [];

    const stringIdxById = new Map();
    sim.strings.forEach((s, i) => stringIdxById.set(s.id, i));
    const netIdxById = new Map();
    sim.netSegments.forEach((n, i) => netIdxById.set(n.id, i));

    const maxSteps = 120 * 8; // Hasta 8 s de seguridad
    let stepCount = 0;
    let goalScoredBy = 0;
    let postGoalSteps = -1;
    const postGoalLimit = Math.round(0.65 / FIXED_DT);

    for (let s = 1; s <= maxSteps; s++) {
      const stepEvents = sim.step(FIXED_DT);
      stepCount = s;

      for (let i = 0; i < stepEvents.length; i++) {
        const e = stepEvents[i];
        const framePos = Number((s / sampleStride).toFixed(2));
        if (e.type === "nail") {
          evs.push([
            framePos,
            "n",
            Math.round(e.x),
            Math.round(e.y),
            Math.round(e.speed),
            e.id || "",
            Number((e.nx || 0).toFixed(2)),
            Number((e.ny || 0).toFixed(2))
          ]);
        } else if (e.type === "post") {
          evs.push([
            framePos,
            "p",
            Math.round(e.x),
            Math.round(e.y),
            Math.round(e.speed),
            e.id || "",
            Number((e.nx || 0).toFixed(2)),
            Number((e.ny || 0).toFixed(2))
          ]);
        } else if (e.type === "string") {
          const idx = stringIdxById.get(e.id) ?? -1;
          const seg = idx >= 0 ? sim.strings[idx] : null;
          evs.push([
            framePos,
            "s",
            Math.round(e.x),
            Math.round(e.y),
            Math.round(e.speed),
            idx,
            Number((e.t ?? 0.5).toFixed(2)),
            seg ? seg.vibDir : 1
          ]);
        } else if (e.type === "net") {
          const idx = netIdxById.get(e.id) ?? -1;
          const seg = idx >= 0 ? sim.netSegments[idx] : null;
          evs.push([
            framePos,
            "m",
            Math.round(e.x),
            Math.round(e.y),
            Math.round(e.speed),
            idx,
            Number((e.t ?? 0.5).toFixed(2)),
            seg ? seg.vibDir : 1
          ]);
        } else if (e.type === "shotOnGoal") {
          evs.push([framePos, "o", e.shooter]);
        } else if (e.type === "goal" && goalScoredBy === 0) {
          goalScoredBy = e.scoredBy;
          postGoalSteps = 0;
          evs.push([framePos, "g", e.scoredBy, Math.round(e.x), Math.round(e.y)]);
        }
      }

      if (s % sampleStride === 0) {
        pts.push(Math.round(sim.ball.x * 10), Math.round(sim.ball.y * 10));
      }

      if (goalScoredBy !== 0) {
        postGoalSteps += 1;
        if (postGoalSteps >= postGoalLimit) break;
      } else if (!sim.isBallMoving()) {
        break;
      }
    }

    // Asegurar que el último punto exacto de reposo esté incluido
    const fx = Number(sim.ball.x.toFixed(2));
    const fy = Number(sim.ball.y.toFixed(2));
    const lastPx = Math.round(fx * 10);
    const lastPy = Math.round(fy * 10);
    if (pts[pts.length - 2] !== lastPx || pts[pts.length - 1] !== lastPy) {
      pts.push(lastPx, lastPy);
    }

    return {
      hz: 120 / sampleStride, // 30 Hz
      pts,
      evs,
      finalX: fx,
      finalY: fy,
      scoredBy: goalScoredBy,
      durationSec: Number((stepCount * FIXED_DT).toFixed(3))
    };
  }

  /**
   * Captura una instantánea ligera del estado visual para el sistema de Replay.
   */
  captureSnapshot(paddleState = null) {
    return {
      bx: this.ball.x,
      by: this.ball.y,
      rollX: this.ball.rollX,
      rollY: this.ball.rollY,
      spinAngle: this.ball.spinAngle,
      strings: this.strings.map((s) => ({
        vibAmp: s.vibAmp,
        vibPhase: s.vibPhase,
        vibT: s.vibT,
        vibDir: s.vibDir
      })),
      nets: this.netSegments.map((n) => ({
        vibAmp: n.vibAmp,
        vibPhase: n.vibPhase,
        vibT: n.vibT,
        vibDir: n.vibDir
      })),
      paddle: paddleState ? { ...paddleState } : null
    };
  }
}
