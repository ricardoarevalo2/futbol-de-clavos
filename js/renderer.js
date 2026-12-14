/**
 * Renderizador artesanal con Perspectiva 3D real (punto de fuga + altura Z + Painter's Algorithm)
 * y modo clásico 2D cenital alternable al instante para "Fútbol de Clavos".
 *
 * Incluye:
 * - Proyección trapezoidal con punto de fuga y proyección inversa analítica exacta para apuntar
 * - Grosor físico frontal de la tabla de madera y sombra sobre la mesa
 * - Clavos con altura real (arandela de color en la madera + vástago metálico + cabeza elevada + sombra)
 * - Hilos elásticos elevados con vibración física y arcos 3D con malla en perspectiva
 * - Ordenamiento Painter's Algorithm (de atrás hacia adelante por Y) para oclusión real
 * - Efectos de impacto ("juice"): ondas/destellos metálicos, estela suave en tiros potentes,
 *   micro-vibración del tablero y confeti con color del equipo al meter gol
 */

import { BOARD } from "./physics.js?v=5";

const HEIGHT = {
  BOARD_SLAB: 28, // Grosor frontal de la tabla de madera
  NAIL: 25,       // Altura de los clavos de campo
  POST: 28,       // Altura de los postes perimetrales y de arco
  NET_BACK: 25,   // Altura de los postes traseros del arco
  STRING: 13,     // Altura del hilo elástico tensado (ecuador de la polca)
  PADDLE: 16      // Altura de la paletita de madera sobre el tablero
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class BoardRenderer {
  constructor(canvas, world) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.world = world;

    this.viewMode = "3d"; // '3d' | '2d'
    this.orientation = "landscape"; // 'landscape' | 'landscape-flipped' | 'portrait-p1' | 'portrait-p2'
    this.flipPerspective = false;

    this.viewW = BOARD.W;
    this.viewH = BOARD.H;
    this.stageW = 900;
    this.stageH = 600;
    this.dpr = 1;

    // Parámetros de cámara en perspectiva
    this.tilt = 0.44;
    this.cosTilt = Math.cos(this.tilt);
    this.sinTilt = Math.sin(this.tilt);
    this.camDist = 1620;
    this.camFocal = 1200;
    this.camOriginX = 450;
    this.camOriginY = 300;

    // Cachés offscreen
    this.flatBoardCache = null;      // Tablero plano en espacio lógico (BOARD.W x BOARD.H)
    this.projectedBoardCache = null; // Tablero proyectado (3D con grosor frontal o 2D) al tamaño del canvas
    this.cachedFormation = null;
    this.cacheSignature = "";

    // Efectos "Juice"
    this.particles = [];
    this.impactRings = [];
    this.ballTrail = [];
    this.confetti = [];
    this.shakeTime = 0;
    this.shakeDuration = 0.36;
    this.shakeAmp = 0;

    this._buildFlatBoardCache();
  }

  setWorld(world) {
    this.world = world;
    this.invalidateBoardCache();
  }

  setViewMode(mode) {
    const next = mode === "2d" ? "2d" : "3d";
    if (this.viewMode === next) return;
    this.viewMode = next;
    this._recomputeCamera();
    this.projectedBoardCache = null;
  }

  getViewMode() {
    return this.viewMode;
  }

  setPerspectiveFlip(flipped) {
    const next = Boolean(flipped);
    if (this.flipPerspective !== next) {
      this.flipPerspective = next;
      this.projectedBoardCache = null;
    }
  }

  invalidateBoardCache() {
    this.cachedFormation = null;
    this.projectedBoardCache = null;
  }

  clearEffects() {
    this.particles = [];
    this.impactRings = [];
    this.ballTrail = [];
    this.confetti = [];
    this.shakeTime = 0;
    this.shakeAmp = 0;
  }

  /**
   * Ajusta el canvas para llenar todo el stage (sin cortes ni franjas negras)
   * y calcula la cámara óptima 3D o 2D para encuadrar el tablero completo.
   */
  resize(container, flipPerspective = false) {
    this.flipPerspective = Boolean(flipPerspective);
    const rect = container.getBoundingClientRect();
    this.stageW = Math.max(260, Math.floor(rect.width));
    this.stageH = Math.max(260, Math.floor(rect.height));

    const isCoarsePhone =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(pointer: coarse)").matches &&
      Math.min(window.screen.width, window.screen.height) <= 560;

    const useVertical = isCoarsePhone || this.stageW < 720 || this.stageH > this.stageW * 1.12;

    if (useVertical) {
      this.orientation = this.flipPerspective ? "portrait-p2" : "portrait-p1";
      this.viewW = BOARD.H;
      this.viewH = BOARD.W;
    } else {
      this.orientation = this.flipPerspective ? "landscape-flipped" : "landscape";
      this.viewW = BOARD.W;
      this.viewH = BOARD.H;
    }

    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.stageW * this.dpr);
    this.canvas.height = Math.round(this.stageH * this.dpr);

    this._recomputeCamera();
    this.projectedBoardCache = null;
  }

  _recomputeCamera() {
    const is3D = this.viewMode === "3d";
    const isVertical = this.orientation === "portrait-p1" || this.orientation === "portrait-p2";

    this.tilt = is3D ? (isVertical ? 0.43 : 0.45) : 0;
    this.cosTilt = Math.cos(this.tilt);
    this.sinTilt = Math.sin(this.tilt);
    this.camDist = isVertical ? 2360 : 1640;

    // Calcular caja proyectada normalizada (con focal = 1) de todos los extremos 3D del tablero
    const hw = this.viewW * 0.5;
    const hh = this.viewH * 0.5;
    const topZ = is3D ? HEIGHT.POST + 6 : 4;
    const botZ = is3D ? -HEIGHT.BOARD_SLAB - 8 : -2;

    const testPts = [
      [-hw, -hh, 0],
      [hw, -hh, 0],
      [-hw, hh, 0],
      [hw, hh, 0],
      [-hw, -hh, topZ],
      [hw, -hh, topZ],
      [-hw, hh, botZ],
      [hw, hh, botZ]
    ];

    let minNx = Infinity;
    let maxNx = -Infinity;
    let minNy = Infinity;
    let maxNy = -Infinity;

    for (const [vx, vy, z] of testPts) {
      const cy = vy * this.cosTilt - z * this.sinTilt;
      const cz = this.camDist - vy * this.sinTilt - z * this.cosTilt;
      const nx = vx / cz;
      const ny = cy / cz;
      if (nx < minNx) minNx = nx;
      if (nx > maxNx) maxNx = nx;
      if (ny < minNy) minNy = ny;
      if (ny > maxNy) maxNy = ny;
    }

    const padX = Math.max(12, Math.min(28, this.stageW * 0.032));
    const padY = Math.max(10, Math.min(24, this.stageH * 0.03));
    const availW = Math.max(120, this.stageW - padX * 2);
    const availH = Math.max(120, this.stageH - padY * 2);

    const spanX = maxNx - minNx || 1;
    const spanY = maxNy - minNy || 1;

    this.camFocal = Math.min(availW / spanX, availH / spanY);
    this.camOriginX = this.stageW * 0.5 - ((minNx + maxNx) * 0.5) * this.camFocal;
    this.camOriginY = this.stageH * 0.5 - ((minNy + maxNy) * 0.5) * this.camFocal;
  }

  /* ==================== TRANSFORMACIONES 2D ↔ 3D EXACTAS ==================== */

  logicalToView(lx, ly) {
    if (this.orientation === "portrait-p1") {
      return { vx: ly - BOARD.H * 0.5, vy: BOARD.W * 0.5 - lx };
    }
    if (this.orientation === "portrait-p2") {
      return { vx: BOARD.H * 0.5 - ly, vy: lx - BOARD.W * 0.5 };
    }
    if (this.orientation === "landscape-flipped") {
      return { vx: BOARD.W * 0.5 - lx, vy: BOARD.H * 0.5 - ly };
    }
    return { vx: lx - BOARD.W * 0.5, vy: ly - BOARD.H * 0.5 };
  }

  viewToLogical(vx, vy) {
    if (this.orientation === "portrait-p1") {
      return { x: BOARD.W * 0.5 - vy, y: vx + BOARD.H * 0.5 };
    }
    if (this.orientation === "portrait-p2") {
      return { x: vy + BOARD.W * 0.5, y: BOARD.H * 0.5 - vx };
    }
    if (this.orientation === "landscape-flipped") {
      return { x: BOARD.W * 0.5 - vx, y: BOARD.H * 0.5 - vy };
    }
    return { x: vx + BOARD.W * 0.5, y: vy + BOARD.H * 0.5 };
  }

  projectView(vx, vy, z = 0) {
    const zEff = this.viewMode === "3d" ? z : 0;
    const cy = vy * this.cosTilt - zEff * this.sinTilt;
    const cz = Math.max(80, this.camDist - vy * this.sinTilt - zEff * this.cosTilt);
    const scale = this.camFocal / cz;
    return {
      x: this.camOriginX + vx * scale,
      y: this.camOriginY + cy * scale,
      scale,
      vx,
      vy
    };
  }

  projectLogical(lx, ly, z = 0) {
    const { vx, vy } = this.logicalToView(lx, ly);
    return this.projectView(vx, vy, z);
  }

  /**
   * Proyección inversa analítica exacta: convierte coordenadas del mouse/dedo en pantalla
   * a coordenadas 2D lógicas del tablero (plano z = 0) tanto en vista 3D como 2D.
   */
  clientToLogical(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = ((clientX - rect.left) / (rect.width || 1)) * this.stageW;
    const sy = ((clientY - rect.top) / (rect.height || 1)) * this.stageH;

    const dx = sx - this.camOriginX;
    const dy = sy - this.camOriginY;

    const denom = Math.max(40, this.camFocal * this.cosTilt + dy * this.sinTilt);
    const vy = (dy * this.camDist) / denom;
    const cz = Math.max(80, this.camDist - vy * this.sinTilt);
    const vx = (dx * cz) / this.camFocal;

    return this.viewToLogical(vx, vy);
  }

  /**
   * Calcula la distancia en píxeles de pantalla entre el puntero y la polca proyectada
   * (para que tocar/agarrar la polca en vista 3D sea 100% intuitivo).
   */
  screenDistToBall(clientX, clientY, ball) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = ((clientX - rect.left) / (rect.width || 1)) * this.stageW;
    const sy = ((clientY - rect.top) / (rect.height || 1)) * this.stageH;
    const bp = this.projectLogical(ball.x, ball.y, BOARD.BALL_RADIUS);
    return Math.hypot(sx - bp.x, sy - bp.y);
  }

  /* ==================== EFECTOS DE IMPACTO ("JUICE") ==================== */

  spawnImpactParticles(x, y, kind = "nail", intensity = 0.6) {
    const count = kind === "paddle" ? 7 : Math.max(3, Math.round(intensity * 8));
    const color =
      kind === "nail" || kind === "post"
        ? "#fff1cf"
        : kind === "string"
        ? "#f8f4ea"
        : "#e4be88";

    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 45 + Math.random() * 155 * intensity;
      this.particles.push({
        x,
        y,
        z: BOARD.BALL_RADIUS + Math.random() * 6,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        vz: 40 + Math.random() * 90 * intensity,
        r: 1.7 + Math.random() * 2.2,
        life: 0.22 + Math.random() * 0.2,
        maxLife: 0.42,
        color
      });
    }

    // Onda / destello metálico sutil al chocar fuerte contra clavo o poste
    if ((kind === "nail" || kind === "post") && intensity >= 0.34) {
      this.impactRings.push({
        x,
        y,
        z: BOARD.BALL_RADIUS + 2,
        life: 0,
        maxLife: 0.26,
        maxR: 16 + intensity * 22,
        intensity
      });
    }
  }

  /**
   * Activa micro-vibración del tablero y lluvia de confeti con el color del equipo anotador.
   */
  triggerGoalCelebration(scoredBy, goalX, goalY) {
    this.shakeDuration = 0.38;
    this.shakeTime = this.shakeDuration;
    this.shakeAmp = 7.5;

    const scoredIsBlue = this.flipPerspective ? scoredBy === 2 : scoredBy === 1;
    const palette = scoredIsBlue
      ? ["#2368b0", "#4da3f5", "#9ad0ff", "#fffdf7", "#f5c542"]
      : ["#c93d30", "#f26355", "#ff9e94", "#fffdf7", "#f5c542"];

    const originX = goalX || BOARD.CENTER_X;
    const originY = goalY || BOARD.CENTER_Y;

    for (let i = 0; i < 64; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 70 + Math.random() * 290;
      this.confetti.push({
        x: originX + (Math.random() - 0.5) * 60,
        y: originY + (Math.random() - 0.5) * 110,
        z: 18 + Math.random() * 32,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        vz: 140 + Math.random() * 220,
        w: 6 + Math.random() * 5,
        h: 3.5 + Math.random() * 3,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 14,
        color: palette[i % palette.length],
        life: 1.55 + Math.random() * 0.75,
        maxLife: 2.3
      });
    }
  }

  recordBallTrail(x, y, speed) {
    if (speed < 480) return;
    const strength = Math.min(1, (speed - 480) / 820);
    this.ballTrail.push({
      x,
      y,
      strength,
      life: 0.19,
      maxLife: 0.19
    });
    if (this.ballTrail.length > 16) {
      this.ballTrail.shift();
    }
  }

  clearBallTrail() {
    this.ballTrail = [];
  }

  updateParticles(dt) {
    // Partículas de impacto
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z = Math.max(1, p.z + p.vz * dt);
      p.vz -= 260 * dt;
      p.vx *= Math.exp(-6 * dt);
      p.vy *= Math.exp(-6 * dt);
      p.life -= dt;
      if (p.life <= 0) this.particles.splice(i, 1);
    }

    // Ondas metálicas
    for (let i = this.impactRings.length - 1; i >= 0; i--) {
      const r = this.impactRings[i];
      r.life += dt;
      if (r.life >= r.maxLife) this.impactRings.splice(i, 1);
    }

    // Estela de polca
    for (let i = this.ballTrail.length - 1; i >= 0; i--) {
      const tr = this.ballTrail[i];
      tr.life -= dt;
      if (tr.life <= 0) this.ballTrail.splice(i, 1);
    }

    // Confeti de gol
    for (let i = this.confetti.length - 1; i >= 0; i--) {
      const c = this.confetti[i];
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      c.vz -= 340 * dt;
      if (c.z < 2) {
        c.z = 2;
        c.vz = 0;
        c.vx *= 0.85;
        c.vy *= 0.85;
      } else {
        c.vx *= Math.exp(-1.6 * dt);
        c.vy *= Math.exp(-1.6 * dt);
      }
      c.rot += c.vrot * dt;
      c.life -= dt;
      if (c.life <= 0) this.confetti.splice(i, 1);
    }

    // Micro-vibración del tablero
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
    }
  }

  /* ==================== CACHÉ DEL TABLERO ARTESANAL (PLANO + PROYECTADO 3D) ==================== */

  _buildFlatBoardCache() {
    const cache = document.createElement("canvas");
    cache.width = BOARD.W;
    cache.height = BOARD.H;
    const ctx = cache.getContext("2d");
    const rand = mulberry32(19780421);

    // 1. Marco exterior de madera natural cálida (roble miel)
    const frameGrad = ctx.createLinearGradient(0, 0, BOARD.W, BOARD.H);
    frameGrad.addColorStop(0, "#b6834e");
    frameGrad.addColorStop(0.35, "#9f6d3b");
    frameGrad.addColorStop(0.7, "#8b5c2f");
    frameGrad.addColorStop(1, "#784d24");
    ctx.fillStyle = frameGrad;
    ctx.fillRect(0, 0, BOARD.W, BOARD.H);

    // Vetas de madera en el marco
    ctx.save();
    for (let i = 0; i < 160; i++) {
      const y = rand() * BOARD.H;
      const alpha = 0.04 + rand() * 0.075;
      ctx.strokeStyle =
        rand() > 0.4 ? `rgba(42, 22, 9, ${alpha})` : `rgba(232, 188, 134, ${alpha * 0.7})`;
      ctx.lineWidth = 0.8 + rand() * 2.2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      for (let x = 80; x <= BOARD.W; x += 80) {
        ctx.lineTo(x, y + (rand() - 0.5) * 4);
      }
      ctx.stroke();
    }
    ctx.restore();

    // Juntas en inglete en las 4 esquinas
    ctx.strokeStyle = "rgba(42, 22, 9, 0.44)";
    ctx.lineWidth = 2;
    const cornerLines = [
      [0, 0, BOARD.FIELD_X - 24, BOARD.FIELD_Y - 16],
      [BOARD.W, 0, BOARD.FIELD_RIGHT + 24, BOARD.FIELD_Y - 16],
      [0, BOARD.H, BOARD.FIELD_X - 24, BOARD.FIELD_BOTTOM + 16],
      [BOARD.W, BOARD.H, BOARD.FIELD_RIGHT + 24, BOARD.FIELD_BOTTOM + 16]
    ];
    for (const [x1, y1, x2, y2] of cornerLines) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // Bisel luminoso superior
    ctx.strokeStyle = "rgba(255, 232, 198, 0.28)";
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, BOARD.W - 4, BOARD.H - 4);

    // Tornillos de latón en las 4 esquinas del marco
    const screws = [
      [24, 24],
      [BOARD.W - 24, 24],
      [24, BOARD.H - 24],
      [BOARD.W - 24, BOARD.H - 24]
    ];
    for (const [sx, sy] of screws) {
      const sg = ctx.createRadialGradient(sx - 2, sy - 2, 1, sx, sy, 7);
      sg.addColorStop(0, "#f0d798");
      sg.addColorStop(0.65, "#a68342");
      sg.addColorStop(1, "#4d3917");
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(sx, sy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(45, 30, 10, 0.65)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx - 4, sy - 1.5);
      ctx.lineTo(sx + 4, sy + 1.5);
      ctx.stroke();
    }

    // 2. Superficie pintada verde artesanal luminosa y fresca
    const padX = 56;
    const padY = 26;
    const boardX = BOARD.FIELD_X - padX;
    const boardY = BOARD.FIELD_Y - padY;
    const boardW = BOARD.FIELD_W + padX * 2;
    const boardH = BOARD.FIELD_H + padY * 2;

    ctx.fillStyle = "#312316";
    ctx.fillRect(boardX - 3, boardY - 3, boardW + 6, boardH + 6);

    ctx.save();
    ctx.beginPath();
    ctx.rect(boardX, boardY, boardW, boardH);
    ctx.clip();

    const oliveGrad = ctx.createRadialGradient(
      BOARD.CENTER_X - 80,
      BOARD.CENTER_Y - 70,
      40,
      BOARD.CENTER_X,
      BOARD.CENTER_Y,
      680
    );
    oliveGrad.addColorStop(0, "#759950");
    oliveGrad.addColorStop(0.55, "#618341");
    oliveGrad.addColorStop(1, "#4e6d32");
    ctx.fillStyle = oliveGrad;
    ctx.fillRect(boardX, boardY, boardW, boardH);

    // Pinceladas artesanales sobre madera
    for (let i = 0; i < 240; i++) {
      const x = boardX + rand() * boardW;
      const y = boardY + rand() * boardH;
      const w = 45 + rand() * 140;
      const h = 4 + rand() * 14;
      ctx.fillStyle =
        rand() > 0.5
          ? `rgba(170, 204, 122, ${0.032 + rand() * 0.036})`
          : `rgba(42, 62, 24, ${0.024 + rand() * 0.03})`;
      ctx.fillRect(x, y, w, h);
    }

    // Vetas sutiles de la madera bajo la pintura verde
    for (let i = 0; i < 130; i++) {
      const y = boardY + rand() * boardH;
      ctx.strokeStyle = `rgba(28, 40, 18, ${0.042 + rand() * 0.05})`;
      ctx.lineWidth = 0.7 + rand() * 1.4;
      ctx.beginPath();
      ctx.moveTo(boardX, y);
      for (let x = boardX + 60; x <= boardX + boardW; x += 60) {
        ctx.lineTo(x, y + (rand() - 0.5) * 3.5);
      }
      ctx.stroke();
    }

    // Textura granulada
    for (let i = 0; i < 1500; i++) {
      const gx = boardX + rand() * boardW;
      const gy = boardY + rand() * boardH;
      ctx.fillStyle = rand() > 0.5 ? "rgba(255,250,235,0.035)" : "rgba(18,24,14,0.04)";
      ctx.fillRect(gx, gy, 1.5, 1.5);
    }

    // Sombra suave del marco interior
    const innerShadowTop = ctx.createLinearGradient(0, boardY, 0, boardY + 20);
    innerShadowTop.addColorStop(0, "rgba(18, 14, 9, 0.36)");
    innerShadowTop.addColorStop(1, "rgba(18, 14, 9, 0)");
    ctx.fillStyle = innerShadowTop;
    ctx.fillRect(boardX, boardY, boardW, 20);

    const innerShadowLeft = ctx.createLinearGradient(boardX, 0, boardX + 18, 0);
    innerShadowLeft.addColorStop(0, "rgba(18, 14, 9, 0.3)");
    innerShadowLeft.addColorStop(1, "rgba(18, 14, 9, 0)");
    ctx.fillStyle = innerShadowLeft;
    ctx.fillRect(boardX, boardY, 18, boardH);

    // Suelo de los arcos
    ctx.fillStyle = "rgba(24, 34, 16, 0.42)";
    ctx.beginPath();
    ctx.moveTo(BOARD.FIELD_X, BOARD.GOAL_TOP);
    ctx.lineTo(BOARD.FIELD_X - BOARD.GOAL_DEPTH, BOARD.GOAL_TOP + 8);
    ctx.lineTo(BOARD.FIELD_X - BOARD.GOAL_DEPTH, BOARD.GOAL_BOTTOM - 8);
    ctx.lineTo(BOARD.FIELD_X, BOARD.GOAL_BOTTOM);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(BOARD.FIELD_RIGHT, BOARD.GOAL_TOP);
    ctx.lineTo(BOARD.FIELD_RIGHT + BOARD.GOAL_DEPTH, BOARD.GOAL_TOP + 8);
    ctx.lineTo(BOARD.FIELD_RIGHT + BOARD.GOAL_DEPTH, BOARD.GOAL_BOTTOM - 8);
    ctx.lineTo(BOARD.FIELD_RIGHT, BOARD.GOAL_BOTTOM);
    ctx.closePath();
    ctx.fill();

    // Líneas blancas irregulares de tiza
    this._drawFieldChalkMarkings(ctx, rand);

    // Hendiduras de madera bajo clavos y postes
    if (this.world) {
      for (const n of this.world.nails) {
        ctx.fillStyle = "rgba(20, 28, 14, 0.38)";
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r + 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const p of this.world.posts) {
        ctx.fillStyle = "rgba(20, 28, 14, 0.44)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r + 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();

    this.flatBoardCache = cache;
    this.cachedFormation = this.world ? this.world.formationKey : null;
  }

  /**
   * Pre-renderiza el tablero completo en perspectiva 3D (o 2D) incluyendo la sombra sobre la mesa
   * y el grosor físico frontal de la tabla de madera, para dibujar todo el fondo en 1 solo drawImage.
   */
  _ensureProjectedBoardCache() {
    if (!this.flatBoardCache || this.cachedFormation !== this.world.formationKey) {
      this._buildFlatBoardCache();
    }

    const sig = `${this.stageW}x${this.stageH}@${this.dpr}|${this.orientation}|${this.viewMode}|${this.cachedFormation}`;
    if (this.projectedBoardCache && this.cacheSignature === sig) {
      return;
    }

    // 1. Preparar lienzo plano rotado a espacio de vista (viewW x viewH)
    const viewFlat = document.createElement("canvas");
    viewFlat.width = this.viewW;
    viewFlat.height = this.viewH;
    const vctx = viewFlat.getContext("2d");
    vctx.save();
    if (this.orientation === "portrait-p1") {
      vctx.translate(0, BOARD.W);
      vctx.rotate(-Math.PI / 2);
    } else if (this.orientation === "portrait-p2") {
      vctx.translate(BOARD.H, 0);
      vctx.rotate(Math.PI / 2);
    } else if (this.orientation === "landscape-flipped") {
      vctx.translate(BOARD.W, BOARD.H);
      vctx.rotate(Math.PI);
    }
    vctx.drawImage(this.flatBoardCache, 0, 0);
    vctx.restore();

    // 2. Renderizar el tablero proyectado al tamaño exacto del canvas principal
    const out = document.createElement("canvas");
    out.width = this.canvas.width;
    out.height = this.canvas.height;
    const ctx = out.getContext("2d");
    ctx.scale(this.dpr, this.dpr);

    const hw = this.viewW * 0.5;
    const hh = this.viewH * 0.5;
    const is3D = this.viewMode === "3d";

    const tl = this.projectView(-hw, -hh, 0);
    const tr = this.projectView(hw, -hh, 0);
    const br = this.projectView(hw, hh, 0);
    const bl = this.projectView(-hw, hh, 0);

    // A) Sombra de contacto del tablero apoyado sobre la mesa de madera oscura
    ctx.save();
    const shZ = is3D ? -HEIGHT.BOARD_SLAB : 0;
    const stl = this.projectView(-hw - 6, -hh + 8, shZ);
    const str = this.projectView(hw + 10, -hh + 8, shZ);
    const sbr = this.projectView(hw + 14, hh + 14, shZ);
    const sbl = this.projectView(-hw - 10, hh + 14, shZ);
    ctx.shadowColor = "rgba(5, 2, 0, 0.72)";
    ctx.shadowBlur = is3D ? 28 : 22;
    ctx.shadowOffsetY = is3D ? 10 : 8;
    ctx.fillStyle = "rgba(10, 5, 2, 0.72)";
    ctx.beginPath();
    ctx.moveTo(stl.x, stl.y);
    ctx.lineTo(str.x, str.y);
    ctx.lineTo(sbr.x, sbr.y);
    ctx.lineTo(sbl.x, sbl.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // B) Grosor frontal 3D de la tabla de madera (solo en modo 3D)
    if (is3D) {
      const fbl = this.projectView(-hw, hh, -HEIGHT.BOARD_SLAB);
      const fbr = this.projectView(hw, hh, -HEIGHT.BOARD_SLAB);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(bl.x, bl.y);
      ctx.lineTo(br.x, br.y);
      ctx.lineTo(fbr.x, fbr.y);
      ctx.lineTo(fbl.x, fbl.y);
      ctx.closePath();

      const slabGrad = ctx.createLinearGradient(0, bl.y, 0, fbl.y);
      slabGrad.addColorStop(0, "#7c4e24");
      slabGrad.addColorStop(0.32, "#663e1b");
      slabGrad.addColorStop(0.75, "#4f2e12");
      slabGrad.addColorStop(1, "#3b210b");
      ctx.fillStyle = slabGrad;
      ctx.fill();

      // Vetas horizontales sutiles en el canto frontal de madera
      ctx.clip();
      const slabH = Math.max(6, fbl.y - bl.y);
      for (let i = 1; i <= 5; i++) {
        const yLine = bl.y + (slabH * i) / 6;
        ctx.strokeStyle = i % 2 === 0 ? "rgba(255, 215, 165, 0.08)" : "rgba(22, 10, 2, 0.22)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(fbl.x - 4, yLine);
        ctx.lineTo(fbr.x + 4, yLine);
        ctx.stroke();
      }
      ctx.restore();

      // Arista biselada luminosa entre la cara superior y el canto frontal
      ctx.strokeStyle = "rgba(255, 224, 180, 0.34)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(bl.x, bl.y);
      ctx.lineTo(br.x, br.y);
      ctx.stroke();

      // Borde inferior oscuro del canto
      ctx.strokeStyle = "rgba(18, 9, 2, 0.65)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(fbl.x, fbl.y);
      ctx.lineTo(fbr.x, fbr.y);
      ctx.stroke();
    }

    // C) Cara superior del tablero (proyección trapezoidal por franjas en 3D o directa en 2D)
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(tl.x, tl.y);
    ctx.lineTo(tr.x, tr.y);
    ctx.lineTo(br.x, br.y);
    ctx.lineTo(bl.x, bl.y);
    ctx.closePath();
    ctx.clip();

    if (!is3D) {
      ctx.drawImage(viewFlat, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    } else {
      const strips = 72;
      for (let i = 0; i < strips; i++) {
        const u0 = i / strips;
        const u1 = (i + 1) / strips;
        const vy0 = -hh + u0 * this.viewH;
        const vy1 = -hh + u1 * this.viewH;
        const pL0 = this.projectView(-hw, vy0, 0);
        const pR0 = this.projectView(hw, vy0, 0);
        const pL1 = this.projectView(-hw, vy1, 0);
        const pR1 = this.projectView(hw, vy1, 0);

        const dstX = Math.min(pL0.x, pL1.x);
        const dstW = Math.max(pR0.x, pR1.x) - dstX;
        const dstY = pL0.y;
        const dstH = Math.max(1, pL1.y - pL0.y + 0.9);

        const srcY = u0 * this.viewH;
        const srcH = Math.max(1, (u1 - u0) * this.viewH);
        ctx.drawImage(viewFlat, 0, srcY, this.viewW, srcH, dstX, dstY, dstW, dstH);
      }

      // Sutil gradiente de profundidad atmosférica en el borde superior lejano
      const depthGrad = ctx.createLinearGradient(0, tl.y, 0, bl.y);
      depthGrad.addColorStop(0, "rgba(18, 24, 12, 0.14)");
      depthGrad.addColorStop(0.35, "rgba(255, 250, 232, 0.03)");
      depthGrad.addColorStop(1, "rgba(255, 244, 218, 0.06)");
      ctx.fillStyle = depthGrad;
      ctx.fillRect(bl.x - 10, tl.y - 4, br.x - bl.x + 20, bl.y - tl.y + 8);
    }
    ctx.restore();

    // Contorno exterior fino del marco superior
    ctx.strokeStyle = "rgba(46, 25, 9, 0.45)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(tl.x, tl.y);
    ctx.lineTo(tr.x, tr.y);
    ctx.lineTo(br.x, br.y);
    ctx.lineTo(bl.x, bl.y);
    ctx.closePath();
    ctx.stroke();

    this.projectedBoardCache = out;
    this.cacheSignature = sig;
  }

  _drawFieldChalkMarkings(ctx, rand) {
    const fx = BOARD.FIELD_X;
    const fy = BOARD.FIELD_Y;
    const fr = BOARD.FIELD_RIGHT;
    const fb = BOARD.FIELD_BOTTOM;
    const cx = BOARD.CENTER_X;
    const cy = BOARD.CENTER_Y;

    this._drawChalkLine(ctx, fx, fy, fr, fy, rand, 3.0);
    this._drawChalkLine(ctx, fx, fb, fr, fb, rand, 3.0);
    this._drawChalkLine(ctx, fx, fy, fx, fb, rand, 3.0);
    this._drawChalkLine(ctx, fr, fy, fr, fb, rand, 3.0);

    this._drawChalkLine(ctx, cx, fy + 2, cx, fb - 2, rand, 2.8);
    this._drawChalkArc(ctx, cx, cy, 68, 0, Math.PI * 2, rand, 2.8);
    this._drawChalkSpot(ctx, cx, cy, 5.8, rand);

    const penW = 136;
    const penHalfH = 148;
    this._drawChalkLine(ctx, fx, cy - penHalfH, fx + penW, cy - penHalfH, rand, 2.6);
    this._drawChalkLine(ctx, fx + penW, cy - penHalfH, fx + penW, cy + penHalfH, rand, 2.6);
    this._drawChalkLine(ctx, fx + penW, cy + penHalfH, fx, cy + penHalfH, rand, 2.6);

    this._drawChalkLine(ctx, fr, cy - penHalfH, fr - penW, cy - penHalfH, rand, 2.6);
    this._drawChalkLine(ctx, fr - penW, cy - penHalfH, fr - penW, cy + penHalfH, rand, 2.6);
    this._drawChalkLine(ctx, fr - penW, cy + penHalfH, fr, cy + penHalfH, rand, 2.6);

    const goalBoxW = 52;
    const goalBoxHalfH = 86;
    this._drawChalkLine(ctx, fx, cy - goalBoxHalfH, fx + goalBoxW, cy - goalBoxHalfH, rand, 2.3);
    this._drawChalkLine(ctx, fx + goalBoxW, cy - goalBoxHalfH, fx + goalBoxW, cy + goalBoxHalfH, rand, 2.3);
    this._drawChalkLine(ctx, fx + goalBoxW, cy + goalBoxHalfH, fx, cy + goalBoxHalfH, rand, 2.3);

    this._drawChalkLine(ctx, fr, cy - goalBoxHalfH, fr - goalBoxW, cy - goalBoxHalfH, rand, 2.3);
    this._drawChalkLine(ctx, fr - goalBoxW, cy - goalBoxHalfH, fr - goalBoxW, cy + goalBoxHalfH, rand, 2.3);
    this._drawChalkLine(ctx, fr - goalBoxW, cy + goalBoxHalfH, fr, cy + goalBoxHalfH, rand, 2.3);

    this._drawChalkSpot(ctx, fx + 96, cy, 4.2, rand);
    this._drawChalkSpot(ctx, fr - 96, cy, 4.2, rand);
    this._drawChalkArc(ctx, fx + 96, cy, 56, -0.78, 0.78, rand, 2.4);
    this._drawChalkArc(ctx, fr - 96, cy, 56, Math.PI - 0.78, Math.PI + 0.78, rand, 2.4);

    this._drawChalkArc(ctx, fx, fy, 18, 0, Math.PI / 2, rand, 2.2);
    this._drawChalkArc(ctx, fr, fy, 18, Math.PI / 2, Math.PI, rand, 2.2);
    this._drawChalkArc(ctx, fx, fb, 18, -Math.PI / 2, 0, rand, 2.2);
    this._drawChalkArc(ctx, fr, fb, 18, Math.PI, Math.PI * 1.5, rand, 2.2);
  }

  _drawChalkLine(ctx, x1, y1, x2, y2, rand, baseWidth = 2.8) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(8, Math.floor(dist / 10));

    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      ctx.strokeStyle = pass === 0 ? "rgba(252, 249, 241, 0.76)" : "rgba(255, 253, 246, 0.42)";
      ctx.lineWidth = pass === 0 ? baseWidth : baseWidth * 0.58;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const jx = (rand() - 0.5) * (pass === 0 ? 1.3 : 1.9);
        const jy = (rand() - 0.5) * (pass === 0 ? 1.3 : 1.9);
        const x = x1 + (x2 - x1) * t + jx;
        const y = y1 + (y2 - y1) * t + jy;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    const speckles = Math.floor(dist / 18);
    ctx.fillStyle = "rgba(250, 246, 236, 0.36)";
    for (let i = 0; i < speckles; i++) {
      const t = rand();
      const sx = x1 + (x2 - x1) * t + (rand() - 0.5) * 4.5;
      const sy = y1 + (y2 - y1) * t + (rand() - 0.5) * 4.5;
      ctx.fillRect(sx, sy, 1.4, 1.4);
    }
  }

  _drawChalkArc(ctx, cx, cy, r, aStart, aEnd, rand, baseWidth = 2.6) {
    const arcLen = Math.abs(aEnd - aStart) * r;
    const steps = Math.max(12, Math.floor(arcLen / 8));

    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      ctx.strokeStyle = pass === 0 ? "rgba(252, 249, 241, 0.74)" : "rgba(255, 253, 246, 0.38)";
      ctx.lineWidth = pass === 0 ? baseWidth : baseWidth * 0.55;
      ctx.lineCap = "round";

      for (let i = 0; i <= steps; i++) {
        const a = aStart + ((aEnd - aStart) * i) / steps;
        const jitterR = r + (rand() - 0.5) * 1.4;
        const x = cx + Math.cos(a) * jitterR;
        const y = cy + Math.sin(a) * jitterR;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  _drawChalkSpot(ctx, cx, cy, r, rand) {
    ctx.fillStyle = "rgba(252, 249, 241, 0.8)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = "rgba(255, 253, 246, 0.36)";
      ctx.beginPath();
      ctx.arc(cx + (rand() - 0.5) * 2.5, cy + (rand() - 0.5) * 2.5, r * 0.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /* ==================== RENDERIZADO FRAME A FRAME (PAINTER'S ALGORITHM) ==================== */

  render(state) {
    if (!this.world) return;
    this._ensureProjectedBoardCache();

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    // Aplicar micro-vibración del tablero al anotar un gol
    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeTime > 0 && !state.replaySnapshot) {
      const k = this.shakeTime / this.shakeDuration;
      const amp = this.shakeAmp * k * k;
      shakeX = (Math.random() - 0.5) * 2 * amp;
      shakeY = (Math.random() - 0.5) * 2 * amp;
    }

    ctx.scale(this.dpr, this.dpr);
    ctx.translate(shakeX, shakeY);

    // 1. Tablero proyectado (3D con grosor frontal o 2D) desde caché
    ctx.drawImage(this.projectedBoardCache, 0, 0, this.stageW, this.stageH);

    const snap = state.replaySnapshot || null;
    const ball = snap
      ? {
          x: snap.bx,
          y: snap.by,
          r: BOARD.BALL_RADIUS,
          rollX: snap.rollX,
          rollY: snap.rollY,
          spinAngle: snap.spinAngle
        }
      : this.world.ball;

    const stringStates = snap ? snap.strings : this.world.strings;
    const netStates = snap ? snap.nets : this.world.netSegments;

    // 2. Elementos planos sobre la madera (z = 0): sombras proyectadas, guía, anillo y estela
    this._drawGroundShadows(ctx, ball, stringStates);

    if (!snap && state.aim && state.aim.active && state.aim.power >= 0.03) {
      this._drawAimGuide(ctx, state.aim, state.aimGuideMode || "short");
    }

    if (!snap && state.showReadyRing && !state.aim?.active) {
      this._drawReadyRing(ctx, ball, state.currentTurn, state.timeSec || 0);
    }

    if (!snap && this.ballTrail.length > 0) {
      this._drawBallTrail(ctx, state.marbleStyle || "glass-blue");
    }

    // 3. Cola ordenada de atrás hacia adelante (Painter's Algorithm por coordenada vy)
    const drawQueue = [];

    // Arcos (mallas laterales y traseras con altura 3D)
    for (let i = 0; i < this.world.netSegments.length; i++) {
      const seg = this.world.netSegments[i];
      const st = netStates[i] || seg;
      const v1 = this.logicalToView(seg.x1, seg.y1);
      const v2 = this.logicalToView(seg.x2, seg.y2);
      drawQueue.push({
        sortVy: (v1.vy + v2.vy) * 0.5 - 2,
        draw: () => this._drawGoalNetWall3D(ctx, seg, st)
      });
    }

    // Postes traseros del arco
    for (const np of this.world.netPosts) {
      const { vy } = this.logicalToView(np.x, np.y);
      drawQueue.push({
        sortVy: vy,
        draw: () => this._draw3DNailOrPost(ctx, np.x, np.y, np.r, HEIGHT.NET_BACK, 0, false, 0, false)
      });
    }

    // Hilos elásticos perimetrales elevados
    for (let i = 0; i < this.world.strings.length; i++) {
      const seg = this.world.strings[i];
      const st = stringStates[i] || seg;
      const v1 = this.logicalToView(seg.x1, seg.y1);
      const v2 = this.logicalToView(seg.x2, seg.y2);
      drawQueue.push({
        sortVy: (v1.vy + v2.vy) * 0.5,
        draw: () => this._drawElasticString3D(ctx, seg, st)
      });
    }

    // Postes perimetrales (incluye palos de arco)
    for (const p of this.world.posts) {
      const { vy } = this.logicalToView(p.x, p.y);
      drawQueue.push({
        sortVy: vy,
        draw: () => this._draw3DNailOrPost(ctx, p.x, p.y, p.r, HEIGHT.POST, 0, p.isGoalPost, p.goalSide, true)
      });
    }

    // Clavos de campo con altura real
    for (const n of this.world.nails) {
      const { vy } = this.logicalToView(n.x, n.y);
      drawQueue.push({
        sortVy: vy,
        draw: () => this._draw3DNailOrPost(ctx, n.x, n.y, n.r, HEIGHT.NAIL, n.team, false, 0, false)
      });
    }

    // Polca (ordenada según su vy para pasar detrás o delante de los clavos)
    const ballView = this.logicalToView(ball.x, ball.y);
    drawQueue.push({
      sortVy: ballView.vy,
      draw: () => this._drawMarble3D(ctx, ball, state.marbleStyle || "glass-blue")
    });

    // Paletita de madera interactiva
    const paddle = snap ? snap.paddle : state.paddle;
    if (paddle && paddle.visible) {
      const padView = this.logicalToView(paddle.bx, paddle.by);
      drawQueue.push({
        sortVy: padView.vy + 14,
        draw: () => this._drawWoodenPaddle3D(ctx, paddle, state.timeSec || 0)
      });
    }

    // Ordenar estrictamente de atrás hacia adelante
    drawQueue.sort((a, b) => a.sortVy - b.sortVy);
    for (let i = 0; i < drawQueue.length; i++) {
      drawQueue[i].draw();
    }

    // 4. Efectos "Juice" en primer plano (ondas metálicas, chispas, confeti)
    if (!snap) {
      this._drawImpactRings(ctx);
      this._drawParticles(ctx);
      this._drawConfetti(ctx);
    }

    // 5. Viñeta cálida cinematográfica en modo Repetición
    if (snap) {
      const grad = ctx.createRadialGradient(
        this.stageW * 0.5,
        this.stageH * 0.5,
        Math.min(this.stageW, this.stageH) * 0.28,
        this.stageW * 0.5,
        this.stageH * 0.5,
        Math.max(this.stageW, this.stageH) * 0.65
      );
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(1, "rgba(22, 14, 7, 0.42)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, this.stageW, this.stageH);
    }

    ctx.restore();
  }

  /* ==================== SOMBRAS SOBRE LA MADERA (Z = 0) ==================== */

  _drawGroundShadows(ctx, ball, stringStates) {
    const is3D = this.viewMode === "3d";
    const shDx = 7;
    const shDy = 9;

    // Sombras de los clavos y postes (bastón inclinado + cabeza sobre la madera)
    ctx.save();
    const drawPinShadow = (lx, ly, r, h) => {
      const base = this.projectLogical(lx, ly, 0);
      const tip = this.projectLogical(lx + (h * 0.36), ly + (h * 0.44), 0);
      ctx.strokeStyle = "rgba(16, 22, 10, 0.34)";
      ctx.lineWidth = Math.max(2, r * 0.62 * base.scale);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(tip.x, tip.y);
      ctx.stroke();

      ctx.fillStyle = "rgba(16, 22, 10, 0.32)";
      ctx.beginPath();
      ctx.ellipse(
        tip.x,
        tip.y,
        r * 1.05 * tip.scale,
        r * (is3D ? 0.88 : 1.0) * tip.scale,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    };

    for (const n of this.world.nails) drawPinShadow(n.x, n.y, n.r, HEIGHT.NAIL);
    for (const p of this.world.posts) drawPinShadow(p.x, p.y, p.r, HEIGHT.POST);
    for (const np of this.world.netPosts) drawPinShadow(np.x, np.y, np.r, HEIGHT.NET_BACK);

    // Sombras de los hilos sobre la cancha
    ctx.strokeStyle = "rgba(16, 22, 10, 0.25)";
    ctx.lineCap = "round";
    for (let i = 0; i < this.world.strings.length; i++) {
      const seg = this.world.strings[i];
      const st = stringStates[i] || seg;
      const p1 = this.projectLogical(seg.x1 + 4, seg.y1 + 6, 0);
      const p2 = this.projectLogical(seg.x2 + 4, seg.y2 + 6, 0);
      ctx.lineWidth = Math.max(1.5, 2.8 * ((p1.scale + p2.scale) * 0.5));
      ctx.beginPath();
      if ((st.vibAmp || 0) > 0.1) {
        const mid = this._sampleVibratingPoint(seg, st, 0.5, 0.7);
        const pm = this.projectLogical(mid.x + 4, mid.y + 6, 0);
        ctx.moveTo(p1.x, p1.y);
        ctx.quadraticCurveTo(pm.x, pm.y, p2.x, p2.y);
      } else {
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
      }
      ctx.stroke();
    }

    // Sombra de contacto de la polca sobre la madera
    const bGround = this.projectLogical(ball.x + shDx * 0.42, ball.y + shDy * 0.42, 0);
    const rx = ball.r * 1.18 * bGround.scale;
    const ry = ball.r * (is3D ? 0.96 : 1.15) * bGround.scale;
    const shGrad = ctx.createRadialGradient(bGround.x, bGround.y, rx * 0.15, bGround.x, bGround.y, rx);
    shGrad.addColorStop(0, "rgba(12, 18, 8, 0.5)");
    shGrad.addColorStop(0.65, "rgba(12, 18, 8, 0.22)");
    shGrad.addColorStop(1, "rgba(12, 18, 8, 0)");
    ctx.fillStyle = shGrad;
    ctx.beginPath();
    ctx.ellipse(bGround.x, bGround.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  /* ==================== CLAVOS Y POSTES 3D CON ALTURA REAL ==================== */

  _draw3DNailOrPost(ctx, lx, ly, r, height, team = 0, isGoalPost = false, goalSide = 0, isPerimeterPost = false) {
    const is3D = this.viewMode === "3d";
    const base = this.projectLogical(lx, ly, 0);
    const top = this.projectLogical(lx, ly, height);
    const headRx = r * top.scale;
    const headRy = r * (is3D ? this.cosTilt : 1) * top.scale;

    // 1. Arandela / collar pintado en la base (z = 0) para distinguir equipo Azul vs Rojo
    if (team === 1 || team === 2 || isGoalPost) {
      let color = "#d1aa5c";
      if (team === 1 || team === 2) {
        const isBlue = this.flipPerspective ? team === 2 : team === 1;
        color = isBlue ? "#2368b0" : "#c93d30";
      } else if (isGoalPost && goalSide) {
        const isBlueGoal = this.flipPerspective ? goalSide === 2 : goalSide === 1;
        color = isBlueGoal ? "#2368b0" : "#c93d30";
      }

      const washRx = (r + (is3D ? 2.6 : 1.8)) * base.scale;
      const washRy = washRx * (is3D ? this.cosTilt : 1);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, washRx, washRy, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 18, 12, 0.35)";
      ctx.lineWidth = Math.max(0.8, 1.0 * base.scale);
      ctx.stroke();
    }

    // 2. Vástago metálico cilíndrico desde la madera (z=0) hasta la cabeza (z=height) en 3D
    if (is3D) {
      const shaftHalfW = Math.max(1.8, r * (isPerimeterPost ? 0.54 : 0.42) * base.scale);
      const shaftGrad = ctx.createLinearGradient(base.x - shaftHalfW, 0, base.x + shaftHalfW, 0);
      shaftGrad.addColorStop(0, "#687078");
      shaftGrad.addColorStop(0.32, "#e8edf2");
      shaftGrad.addColorStop(0.7, "#8d959e");
      shaftGrad.addColorStop(1, "#3b4148");

      ctx.fillStyle = shaftGrad;
      ctx.beginPath();
      ctx.moveTo(base.x - shaftHalfW, base.y);
      ctx.lineTo(top.x - shaftHalfW * 0.92, top.y);
      ctx.lineTo(top.x + shaftHalfW * 0.92, top.y);
      ctx.lineTo(base.x + shaftHalfW, base.y);
      ctx.closePath();
      ctx.fill();

      // Amarre de hilo blanco a media altura en los postes perimetrales
      if (isPerimeterPost) {
        const mid = this.projectLogical(lx, ly, HEIGHT.STRING);
        ctx.strokeStyle = "rgba(248, 244, 234, 0.92)";
        ctx.lineWidth = Math.max(1.8, 2.8 * mid.scale);
        ctx.beginPath();
        ctx.moveTo(mid.x - shaftHalfW * 1.18, mid.y);
        ctx.lineTo(mid.x + shaftHalfW * 1.18, mid.y);
        ctx.stroke();
      }

      // Canto inferior metálico de la cabeza del clavo (da grosor a la cabeza)
      ctx.fillStyle = "#484f57";
      ctx.beginPath();
      ctx.ellipse(top.x, top.y + Math.max(1.2, 2.2 * top.scale), headRx, headRy, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (isPerimeterPost) {
      // Amarre blanco en modo 2D
      ctx.strokeStyle = "rgba(246, 241, 230, 0.88)";
      ctx.lineWidth = Math.max(1.6, 2.4 * top.scale);
      ctx.beginPath();
      ctx.arc(top.x, top.y, headRx + 0.8 * top.scale, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 3. Cabeza metálica redondeada brillante (z = height)
    const metalGrad = ctx.createRadialGradient(
      top.x - headRx * 0.34,
      top.y - headRy * 0.34,
      headRx * 0.08,
      top.x,
      top.y,
      headRx * 1.05
    );
    metalGrad.addColorStop(0, "#ffffff");
    metalGrad.addColorStop(0.28, "#e3e8ec");
    metalGrad.addColorStop(0.66, "#9da4ac");
    metalGrad.addColorStop(0.92, "#5b626a");
    metalGrad.addColorStop(1, "#393f46");

    ctx.fillStyle = metalGrad;
    ctx.beginPath();
    ctx.ellipse(top.x, top.y, headRx, headRy, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(30, 34, 38, 0.58)";
    ctx.lineWidth = Math.max(0.8, 0.95 * top.scale);
    ctx.stroke();

    // Brillo especular sutil de martillado
    ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
    ctx.lineWidth = Math.max(0.7, 0.85 * top.scale);
    ctx.beginPath();
    ctx.ellipse(top.x - headRx * 0.1, top.y - headRy * 0.1, headRx * 0.42, headRy * 0.42, 0, -2.5, -0.35);
    ctx.stroke();
  }

  /* ==================== HILOS ELÁSTICOS Y ARCOS CON ALTURA 3D ==================== */

  _sampleVibratingPoint(seg, st, u, scaleMult = 1) {
    const amp = st.vibAmp || 0;
    let d = 0;
    if (amp > 0.08) {
      const vibT = st.vibT !== undefined ? st.vibT : 0.5;
      const env = u <= vibT ? u / Math.max(0.05, vibT) : (1 - u) / Math.max(0.05, 1 - vibT);
      const smoothEnv = Math.sin(env * Math.PI * 0.5);
      d = Math.sin(st.vibPhase || 0) * amp * scaleMult * smoothEnv * (st.vibDir || 1);
    }
    return {
      x: seg.x1 + (seg.x2 - seg.x1) * u + seg.nx * d,
      y: seg.y1 + (seg.y2 - seg.y1) * u + seg.ny * d
    };
  }

  _drawElasticString3D(ctx, seg, st) {
    const amp = st.vibAmp || 0;
    const samples = amp > 0.08 ? 16 : 2;
    const pts = [];
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const lp = this._sampleVibratingPoint(seg, st, u, 1);
      pts.push(this.projectLogical(lp.x, lp.y, HEIGHT.STRING));
    }

    const avgScale = (pts[0].scale + pts[pts.length - 1].scale) * 0.5;
    const lineW = Math.max(1.8, 3.3 * avgScale);

    // Estela de vibración elástica al rebotar fuerte
    if (amp > 1.8) {
      ctx.strokeStyle = "rgba(255, 252, 244, 0.28)";
      ctx.lineWidth = lineW + 1.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const u = i / samples;
        const lp = this._sampleVibratingPoint(
          seg,
          { ...st, vibPhase: (st.vibPhase || 0) + Math.PI * 0.62 },
          u,
          0.74
        );
        const pp = this.projectLogical(lp.x, lp.y, HEIGHT.STRING);
        if (i === 0) ctx.moveTo(pp.x, pp.y);
        else ctx.lineTo(pp.x, pp.y);
      }
      ctx.stroke();
    }

    // Hilo principal tensado
    ctx.strokeStyle = "#f5f0e5";
    ctx.lineWidth = lineW;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
      else ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();

    // Brillo de fibra superior
    ctx.strokeStyle = "rgba(255, 255, 255, 0.62)";
    ctx.lineWidth = Math.max(0.8, lineW * 0.34);
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      if (i === 0) ctx.moveTo(pts[i].x, pts[i].y - 0.5);
      else ctx.lineTo(pts[i].x, pts[i].y - 0.5);
    }
    ctx.stroke();
  }

  _drawGoalNetWall3D(ctx, seg, st) {
    const is3D = this.viewMode === "3d";
    const hTop = HEIGHT.NET_BACK;

    // 4 esquinas de la pared de red (en z=0 y en z=hTop)
    const b1 = this.projectLogical(seg.x1, seg.y1, 0);
    const b2 = this.projectLogical(seg.x2, seg.y2, 0);
    const t1 = this.projectLogical(seg.x1, seg.y1, hTop);
    const t2 = this.projectLogical(seg.x2, seg.y2, hTop);

    // Malla tejida en perspectiva desde la madera hasta la parte superior del arco
    const cols = Math.max(4, Math.round(seg.len / 14));
    const rows = is3D ? 4 : 2;

    ctx.save();
    ctx.strokeStyle = "rgba(246, 240, 226, 0.52)";
    ctx.lineWidth = Math.max(0.9, 1.25 * ((b1.scale + b2.scale) * 0.5));

    // Cuerdas verticales de la red (con ondulación si recibió gol)
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const lp = this._sampleVibratingPoint(seg, st, u, 0.9);
      const pBot = this.projectLogical(lp.x, lp.y, 0);
      const pTop = this.projectLogical(lp.x, lp.y, hTop);
      ctx.beginPath();
      ctx.moveTo(pBot.x, pBot.y);
      ctx.lineTo(pTop.x, pTop.y);
      ctx.stroke();
    }

    // Cuerdas horizontales de la red en distintas alturas Z
    for (let r = 1; r <= rows; r++) {
      const z = (hTop * r) / rows;
      const samples = (st.vibAmp || 0) > 0.1 ? 10 : 2;
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const u = i / samples;
        const lp = this._sampleVibratingPoint(seg, st, u, 0.9 * (r / rows));
        const pp = this.projectLogical(lp.x, lp.y, z);
        if (i === 0) ctx.moveTo(pp.x, pp.y);
        else ctx.lineTo(pp.x, pp.y);
      }
      ctx.stroke();
    }

    // Cuerda superior más gruesa que tensa la boca/borde del arco
    ctx.strokeStyle = "#ede6d6";
    ctx.lineWidth = Math.max(1.6, 2.5 * ((t1.scale + t2.scale) * 0.5));
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(t1.x, t1.y);
    ctx.lineTo(t2.x, t2.y);
    ctx.stroke();

    // Base de la red
    if (is3D) {
      ctx.strokeStyle = "rgba(230, 222, 206, 0.65)";
      ctx.lineWidth = Math.max(1.1, 1.7 * ((b1.scale + b2.scale) * 0.5));
      ctx.beginPath();
      ctx.moveTo(b1.x, b1.y);
      ctx.lineTo(b2.x, b2.y);
      ctx.stroke();
    }

    ctx.restore();
  }

  /* ==================== POLCA 3D, ESTELA, GUÍA Y PALETITA ==================== */

  _drawBallTrail(ctx, marbleStyle) {
    const color =
      marbleStyle === "chrome-steel"
        ? "224, 232, 240"
        : marbleStyle === "classic-marble"
        ? "240, 224, 186"
        : "126, 200, 255";

    ctx.save();
    for (let i = 0; i < this.ballTrail.length; i++) {
      const tr = this.ballTrail[i];
      const frac = Math.max(0, tr.life / tr.maxLife);
      const p = this.projectLogical(tr.x, tr.y, BOARD.BALL_RADIUS * 0.72);
      const r = BOARD.BALL_RADIUS * (0.42 + frac * 0.45) * p.scale;
      ctx.fillStyle = `rgba(${color}, ${frac * tr.strength * 0.28})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawReadyRing(ctx, ball, currentTurn, timeSec) {
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 4.2);
    const isBlueTurn = this.flipPerspective ? currentTurn === 2 : currentTurn === 1;
    const color = isBlueTurn ? "rgba(56, 148, 240," : "rgba(232, 82, 68,";
    const p = this.projectLogical(ball.x, ball.y, 1);
    const rx = (ball.r + 7 + pulse * 3) * p.scale;
    const ry = rx * (this.viewMode === "3d" ? this.cosTilt : 1);

    ctx.save();
    ctx.strokeStyle = `${color} ${0.42 + pulse * 0.36})`;
    ctx.lineWidth = Math.max(1.6, 2.4 * p.scale);
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  _drawAimGuide(ctx, aim, mode) {
    if (mode === "none") return;
    const prediction = this.world.predictAimPath(aim.angle, aim.power, mode);
    if (!prediction) return;

    ctx.save();
    for (const seg of prediction.segments) {
      const dist = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
      const spacing = seg.isBounce ? 11 : 10;
      const count = Math.max(2, Math.floor(dist / spacing));
      const baseAlpha = seg.isBounce ? 0.58 : 0.88;

      for (let i = 1; i <= count; i++) {
        const t = i / count;
        const lx = seg.x1 + (seg.x2 - seg.x1) * t;
        const ly = seg.y1 + (seg.y2 - seg.y1) * t;
        const pp = this.projectLogical(lx, ly, 2);
        const alpha = baseAlpha * (1 - t * 0.65);
        const radius = Math.max(1.2, (seg.isBounce ? 2.2 : 2.7 - t * 0.7) * pp.scale);

        ctx.fillStyle = `rgba(255, 250, 238, ${alpha})`;
        ctx.beginPath();
        ctx.arc(pp.x, pp.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (mode === "full" && prediction.hitPoint) {
      const hp = this.projectLogical(prediction.hitPoint.x, prediction.hitPoint.y, 2);
      const r = 6 * hp.scale;
      ctx.strokeStyle = "rgba(255, 250, 238, 0.82)";
      ctx.lineWidth = Math.max(1.3, 1.8 * hp.scale);
      ctx.beginPath();
      ctx.ellipse(hp.x, hp.y, r, r * (this.viewMode === "3d" ? this.cosTilt : 1), 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawMarble3D(ctx, ball, style) {
    const p = this.projectLogical(ball.x, ball.y, BOARD.BALL_RADIUS);
    const x = p.x;
    const y = p.y;
    const r = ball.r * p.scale;

    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();

    if (style === "chrome-steel") {
      const chrome = ctx.createRadialGradient(x - r * 0.35, y - r * 0.38, r * 0.08, x, y, r * 1.15);
      chrome.addColorStop(0, "#ffffff");
      chrome.addColorStop(0.24, "#eef2f5");
      chrome.addColorStop(0.52, "#8f98a2");
      chrome.addColorStop(0.76, "#3b424a");
      chrome.addColorStop(0.92, "#9aa3ad");
      chrome.addColorStop(1, "#cfd6dc");
      ctx.fillStyle = chrome;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ball.spinAngle * 0.35);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.lineWidth = Math.max(1.5, r * 0.24);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, -0.4, 1.3);
      ctx.stroke();
      ctx.restore();
    } else if (style === "classic-marble") {
      const glassBase = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
      glassBase.addColorStop(0, "#eef9f7");
      glassBase.addColorStop(0.55, "#b7d9d3");
      glassBase.addColorStop(0.88, "#5d8c86");
      glassBase.addColorStop(1, "#355551");
      ctx.fillStyle = glassBase;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ball.spinAngle * 0.9);
      const ox = Math.sin(ball.rollX * 0.5) * r * 0.22;
      const oy = Math.sin(ball.rollY * 0.5) * r * 0.22;
      const ribbons = [
        { color: "#c9442f", w: r * 0.34, off: -r * 0.17 },
        { color: "#e8a538", w: r * 0.27, off: r * 0.05 },
        { color: "#2c8257", w: r * 0.24, off: r * 0.21 },
        { color: "#faf5e6", w: r * 0.14, off: -r * 0.05 }
      ];
      for (const rib of ribbons) {
        ctx.strokeStyle = rib.color;
        ctx.lineWidth = rib.w;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(-r * 0.85, ox + rib.off);
        ctx.bezierCurveTo(
          -r * 0.2,
          oy - r * 0.45 + rib.off,
          r * 0.2,
          oy + r * 0.45 + rib.off,
          r * 0.85,
          -ox + rib.off
        );
        ctx.stroke();
      }
      ctx.restore();

      const caustic = ctx.createRadialGradient(x + r * 0.38, y + r * 0.42, 0.5, x + r * 0.38, y + r * 0.42, r * 0.6);
      caustic.addColorStop(0, "rgba(235, 255, 248, 0.65)");
      caustic.addColorStop(1, "rgba(235, 255, 248, 0)");
      ctx.fillStyle = caustic;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    } else {
      // Vidrio azul translúcido
      const blueGlass = ctx.createRadialGradient(x - r * 0.28, y - r * 0.3, r * 0.1, x, y, r * 1.05);
      blueGlass.addColorStop(0, "#97d8ff");
      blueGlass.addColorStop(0.38, "#2e7bc4");
      blueGlass.addColorStop(0.78, "#184678");
      blueGlass.addColorStop(1, "#0d2644");
      ctx.fillStyle = blueGlass;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ball.spinAngle * 0.8);
      ctx.strokeStyle = "rgba(182, 232, 255, 0.42)";
      ctx.lineWidth = Math.max(1.5, r * 0.28);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(Math.sin(ball.rollX * 0.4) * r * 0.14, Math.cos(ball.rollY * 0.4) * r * 0.14, r * 0.52, 0.3, 2.5);
      ctx.stroke();
      ctx.restore();

      const caustic = ctx.createRadialGradient(x + r * 0.36, y + r * 0.42, 0.5, x + r * 0.36, y + r * 0.42, r * 0.65);
      caustic.addColorStop(0, "rgba(148, 224, 255, 0.76)");
      caustic.addColorStop(1, "rgba(148, 224, 255, 0)");
      ctx.fillStyle = caustic;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }

    // Destellos especulares
    ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
    ctx.beginPath();
    ctx.ellipse(x - r * 0.36, y - r * 0.38, r * 0.28, r * 0.17, -0.65, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(255, 255, 255, 0.52)";
    ctx.beginPath();
    ctx.arc(x - r * 0.14, y - r * 0.56, r * 0.08, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    ctx.strokeStyle = "rgba(12, 18, 26, 0.48)";
    ctx.lineWidth = Math.max(0.9, 1.1 * p.scale);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  /**
   * Dibuja la paletita artesanal de madera proyectada en 3D (o 2D) detrás de la polca.
   */
  _drawWoodenPaddle3D(ctx, paddle, timeSec) {
    const { bx, by, angle, power, strikeProgress = 0, alpha = 1, isStriking = false } = paddle;
    const clampedP = Math.max(0, Math.min(1, power));

    const pullback = 18 + Math.pow(clampedP, 0.92) * 78;
    let currentDist = pullback;
    if (isStriking) {
      const hitT = Math.min(1, strikeProgress / 0.55);
      const eased = hitT * hitT;
      currentDist = pullback * (1 - eased) + (BOARD.BALL_RADIUS + 1) * eased;
      if (strikeProgress > 0.55) {
        const followT = (strikeProgress - 0.55) / 0.45;
        currentDist = BOARD.BALL_RADIUS + 1 - followT * 5;
      }
    }

    let jitterAxial = 0;
    let jitterPerp = 0;
    if (!isStriking && clampedP > 0.8) {
      const strain = (clampedP - 0.8) / 0.2;
      const amp = strain * 2.4;
      jitterAxial = Math.sin(timeSec * 68) * amp * 0.6;
      jitterPerp = Math.cos(timeSec * 82) * amp;
    }

    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const perpX = -dirY;
    const perpY = dirX;

    // Función auxiliar: convierte coordenadas locales de la paletita (u = eje tiro, v = lateral) a pantalla
    const ptAt = (u, v, z) => {
      const dist = -currentDist + jitterAxial + u;
      const lat = jitterPerp + v;
      const lx = bx + dirX * dist + perpX * lat;
      const ly = by + dirY * dist + perpY * lat;
      return this.projectLogical(lx, ly, z);
    };

    ctx.save();
    ctx.globalAlpha = alpha;

    // Arco indicador discreto de potencia sobre la madera detrás de la polca
    if (!isStriking && clampedP > 0.04) {
      const arcR = BOARD.BALL_RADIUS + 12;
      const halfSweep = 0.68;
      const drawArc = (sweep, stroke, width) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width;
        ctx.lineCap = "round";
        ctx.beginPath();
        const steps = 14;
        for (let i = 0; i <= steps; i++) {
          const a = angle + Math.PI - sweep + (2 * sweep * i) / steps;
          const p = this.projectLogical(bx + Math.cos(a) * arcR, by + Math.sin(a) * arcR, 2);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      };

      const baseScale = this.projectLogical(bx, by, 2).scale;
      drawArc(halfSweep, "rgba(255, 248, 234, 0.24)", Math.max(2.5, 3.6 * baseScale));
      const fillColor =
        clampedP > 0.84 ? "#e35a3e" : clampedP > 0.5 ? "#e6ad44" : "#f2e8d2";
      drawArc(halfSweep * clampedP, fillColor, Math.max(2.8, 4.0 * baseScale));
    }

    // Contorno en coordenadas locales (u <= 0 detrás de la polca, v lateral)
    const len = 78;
    const headHalfW = 14.5;
    const handleHalfW = 7.5;
    const outlineLocal = [
      [1, -headHalfW + 3],
      [2, 0],
      [1, headHalfW - 3],
      [-5, headHalfW],
      [-20, headHalfW - 1.5],
      [-34, handleHalfW],
      [-len + handleHalfW, handleHalfW],
      [-len, handleHalfW * 0.55],
      [-len, -handleHalfW * 0.55],
      [-len + handleHalfW, -handleHalfW],
      [-34, -handleHalfW],
      [-20, -(headHalfW - 1.5)],
      [-5, -headHalfW]
    ];

    const traceProjectedPoly = (z, offsetPxX = 0, offsetPxY = 0) => {
      ctx.beginPath();
      for (let i = 0; i < outlineLocal.length; i++) {
        const p = ptAt(outlineLocal[i][0], outlineLocal[i][1], z);
        if (i === 0) ctx.moveTo(p.x + offsetPxX, p.y + offsetPxY);
        else ctx.lineTo(p.x + offsetPxX, p.y + offsetPxY);
      }
      ctx.closePath();
    };

    // Sombra de la paletita sobre la cancha (z = 0)
    traceProjectedPoly(0, 4, 6);
    ctx.fillStyle = "rgba(12, 16, 8, 0.34)";
    ctx.fill();

    // Canto inferior 3D de la madera de la paletita
    if (this.viewMode === "3d") {
      traceProjectedPoly(HEIGHT.PADDLE - 4);
      ctx.fillStyle = "#8a5c30";
      ctx.fill();
    }

    // Cara superior de madera artesanal
    const pTail = ptAt(-len, 0, HEIGHT.PADDLE);
    const pHead = ptAt(0, 0, HEIGHT.PADDLE);
    const woodGrad = ctx.createLinearGradient(pTail.x, pTail.y, pHead.x, pHead.y);
    woodGrad.addColorStop(0, "#cfa26b");
    woodGrad.addColorStop(0.45, "#e7c694");
    woodGrad.addColorStop(0.78, "#dab07a");
    woodGrad.addColorStop(1, "#be8d56");

    traceProjectedPoly(HEIGHT.PADDLE);
    ctx.fillStyle = woodGrad;
    ctx.fill();

    // Banda decorativa pintada en el mango
    ctx.save();
    traceProjectedPoly(HEIGHT.PADDLE);
    ctx.clip();
    const b1 = ptAt(-len + 14, -handleHalfW - 2, HEIGHT.PADDLE);
    const b2 = ptAt(-len + 20, -handleHalfW - 2, HEIGHT.PADDLE);
    const b3 = ptAt(-len + 20, handleHalfW + 2, HEIGHT.PADDLE);
    const b4 = ptAt(-len + 14, handleHalfW + 2, HEIGHT.PADDLE);
    ctx.fillStyle = "rgba(35, 104, 176, 0.55)";
    ctx.beginPath();
    ctx.moveTo(b1.x, b1.y);
    ctx.lineTo(b2.x, b2.y);
    ctx.lineTo(b3.x, b3.y);
    ctx.lineTo(b4.x, b4.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    traceProjectedPoly(HEIGHT.PADDLE);
    ctx.strokeStyle = "#774e26";
    ctx.lineWidth = Math.max(1.0, 1.4 * pHead.scale);
    ctx.stroke();

    ctx.restore();
  }

  /* ==================== ONDAS METÁLICAS, CHISPAS Y CONFETI ==================== */

  _drawImpactRings(ctx) {
    for (let i = 0; i < this.impactRings.length; i++) {
      const ring = this.impactRings[i];
      const u = ring.life / ring.maxLife;
      const ease = 1 - Math.pow(1 - u, 2.5);
      const p = this.projectLogical(ring.x, ring.y, ring.z);
      const rad = (5 + ring.maxR * ease) * p.scale;
      const alpha = (1 - u) * (0.48 + ring.intensity * 0.42);

      ctx.save();
      // Onda metálica expansiva
      ctx.strokeStyle = `rgba(255, 246, 214, ${alpha})`;
      ctx.lineWidth = Math.max(1, (2.6 - u * 1.8) * p.scale);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, rad, rad * (this.viewMode === "3d" ? this.cosTilt : 1), 0, 0, Math.PI * 2);
      ctx.stroke();

      // Destello estelar muy breve en el primer instante del impacto
      if (u < 0.45) {
        const starAlpha = (1 - u / 0.45) * 0.78;
        const arm = (7 + ring.intensity * 8) * p.scale;
        ctx.strokeStyle = `rgba(255, 253, 240, ${starAlpha})`;
        ctx.lineWidth = Math.max(1, 1.6 * p.scale);
        ctx.beginPath();
        ctx.moveTo(p.x - arm, p.y);
        ctx.lineTo(p.x + arm, p.y);
        ctx.moveTo(p.x, p.y - arm);
        ctx.lineTo(p.x, p.y + arm);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _drawParticles(ctx) {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const pp = this.projectLogical(p.x, p.y, p.z);
      const alpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = alpha * 0.85;
      ctx.beginPath();
      ctx.arc(pp.x, pp.y, p.r * (0.5 + alpha * 0.5) * pp.scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  _drawConfetti(ctx) {
    for (let i = 0; i < this.confetti.length; i++) {
      const c = this.confetti[i];
      const p = this.projectLogical(c.x, c.y, c.z);
      const alpha = Math.min(1, c.life / 0.5);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(c.rot);
      const scaleY = 0.35 + 0.65 * Math.abs(Math.cos(c.rot * 1.4));
      ctx.fillStyle = c.color;
      ctx.fillRect(-c.w * 0.5 * p.scale, -c.h * 0.5 * scaleY * p.scale, c.w * p.scale, c.h * scaleY * p.scale);
      ctx.restore();
    }
  }
}
