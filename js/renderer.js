/**
 * Renderizador artesanal en HTML5 Canvas para "Fútbol de Clavos".
 * - Tablero de madera verde oliva pintado a mano con vetas y líneas de tiza irregulares (en caché offscreen)
 * - Clavos metálicos con brillo y sombra proyectada + anillo sutil de equipo
 * - Hilos elásticos perimetrales que vibran físicamente en el punto exacto del impacto
 * - Arcos con malla de hilo artesanal
 * - 3 estilos de polca: Vidrio azul, Acero cromado y Canica clásica
 * - Paletita de madera interactiva con recorrido visual, vibración al 100% y animación de golpe
 * - Soporte responsive automático horizontal (landscape) y vertical (portrait)
 */

import { BOARD } from "./physics.js";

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

    this.orientation = "landscape"; // 'landscape' | 'landscape-flipped' | 'portrait-p1' | 'portrait-p2'
    this.flipPerspective = false;
    this.displayW = BOARD.W;
    this.displayH = BOARD.H;
    this.cssWidth = BOARD.W;
    this.cssHeight = BOARD.H;
    this.dpr = 1;

    this.boardCache = null;
    this.cachedFormation = null;
    this.particles = [];

    this._buildBoardCache();
  }

  setWorld(world) {
    this.world = world;
    this.invalidateBoardCache();
  }

  invalidateBoardCache() {
    this.cachedFormation = null;
  }

  setPerspectiveFlip(flipped) {
    this.flipPerspective = Boolean(flipped);
  }

  /**
   * Ajusta el tamaño del canvas al contenedor:
   * - En celulares (pantallas angostas / táctiles): fijo en orientación vertical (arco propio abajo).
   * - En computador (pantallas anchas): fijo en orientación horizontal (atacando de izquierda a derecha).
   * - En modo online Jugador 2 (flipPerspective = true): invierte visualmente el eje para que ambos
   *   ataquen siempre hacia adelante como equipo Azul.
   */
  resize(container, flipPerspective = false) {
    this.flipPerspective = Boolean(flipPerspective);
    const rect = container.getBoundingClientRect();
    const availW = Math.max(240, rect.width - 8);
    const availH = Math.max(240, rect.height - 8);

    const isCoarsePhone =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(pointer: coarse)").matches &&
      Math.min(window.screen.width, window.screen.height) <= 560;

    const useVertical = isCoarsePhone || availW < 720 || availH > availW * 1.12;

    if (useVertical) {
      this.orientation = this.flipPerspective ? "portrait-p2" : "portrait-p1";
    } else {
      this.orientation = this.flipPerspective ? "landscape-flipped" : "landscape";
    }

    this.displayW = useVertical ? BOARD.H : BOARD.W;
    this.displayH = useVertical ? BOARD.W : BOARD.H;

    const scale = Math.min(availW / this.displayW, availH / this.displayH);
    this.cssWidth = Math.floor(this.displayW * scale);
    this.cssHeight = Math.floor(this.displayH * scale);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.style.width = `${this.cssWidth}px`;
    this.canvas.style.height = `${this.cssHeight}px`;
    this.canvas.width = Math.round(this.cssWidth * this.dpr);
    this.canvas.height = Math.round(this.cssHeight * this.dpr);
  }

  /**
   * Convierte coordenadas de puntero (clientX, clientY) al espacio lógico del tablero.
   */
  clientToLogical(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const u = (clientX - rect.left) / (rect.width || 1);
    const v = (clientY - rect.top) / (rect.height || 1);

    const dx = u * this.displayW;
    const dy = v * this.displayH;

    if (this.orientation === "portrait-p1") {
      // Rotación -90°: screenX = ly, screenY = BOARD.W - lx
      return { x: BOARD.W - dy, y: dx };
    }
    if (this.orientation === "portrait-p2") {
      // Rotación +90°: screenX = BOARD.H - ly, screenY = lx
      return { x: dy, y: BOARD.H - dx };
    }
    if (this.orientation === "landscape-flipped") {
      // Rotación 180°: screenX = BOARD.W - lx, screenY = BOARD.H - ly
      return { x: BOARD.W - dx, y: BOARD.H - dy };
    }
    return { x: dx, y: dy };
  }

  spawnImpactParticles(x, y, kind = "nail", intensity = 0.6) {
    const count = kind === "paddle" ? 7 : Math.max(3, Math.round(intensity * 7));
    const color =
      kind === "nail" || kind === "post"
        ? "#f6e8c8"
        : kind === "string"
        ? "#f4efe4"
        : "#d9b482";

    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 40 + Math.random() * 140 * intensity;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 1.5 + Math.random() * 2.2,
        life: 0.22 + Math.random() * 0.2,
        maxLife: 0.42,
        color
      });
    }
  }

  updateParticles(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-6 * dt);
      p.vy *= Math.exp(-6 * dt);
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
      }
    }
  }

  /**
   * Construye el lienzo en caché con el marco de madera, superficie verde oliva y tiza artesanal.
   */
  _buildBoardCache() {
    const cache = document.createElement("canvas");
    cache.width = BOARD.W;
    cache.height = BOARD.H;
    const ctx = cache.getContext("2d");
    const rand = mulberry32(19780421);

    // 1. Marco exterior de madera natural cálida y luminosa (pino/roble miel)
    const frameGrad = ctx.createLinearGradient(0, 0, BOARD.W, BOARD.H);
    frameGrad.addColorStop(0, "#ad7b48");
    frameGrad.addColorStop(0.35, "#986737");
    frameGrad.addColorStop(0.7, "#85572c");
    frameGrad.addColorStop(1, "#724923");
    ctx.fillStyle = frameGrad;
    ctx.fillRect(0, 0, BOARD.W, BOARD.H);

    // Vetas de madera en el marco
    ctx.save();
    for (let i = 0; i < 160; i++) {
      const y = rand() * BOARD.H;
      const alpha = 0.04 + rand() * 0.08;
      ctx.strokeStyle = rand() > 0.4 ? `rgba(42, 22, 9, ${alpha})` : `rgba(218, 174, 122, ${alpha * 0.7})`;
      ctx.lineWidth = 0.8 + rand() * 2.2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      for (let x = 80; x <= BOARD.W; x += 80) {
        ctx.lineTo(x, y + (rand() - 0.5) * 4);
      }
      ctx.stroke();
    }
    ctx.restore();

    // Juntas en inglete en las 4 esquinas del marco
    ctx.strokeStyle = "rgba(38, 20, 8, 0.45)";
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

    // Bisel luminoso exterior
    ctx.strokeStyle = "rgba(255, 224, 185, 0.22)";
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, BOARD.W - 4, BOARD.H - 4);

    // Tornillos de latón discretos en las esquinas del marco
    const screws = [
      [24, 24],
      [BOARD.W - 24, 24],
      [24, BOARD.H - 24],
      [BOARD.W - 24, BOARD.H - 24]
    ];
    for (const [sx, sy] of screws) {
      const sg = ctx.createRadialGradient(sx - 2, sy - 2, 1, sx, sy, 7);
      sg.addColorStop(0, "#e7cd8f");
      sg.addColorStop(0.65, "#9c7b3e");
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

    // 2. Superficie pintada verde oliva artesanal (tablero interior)
    const padX = 56;
    const padY = 26;
    const boardX = BOARD.FIELD_X - padX;
    const boardY = BOARD.FIELD_Y - padY;
    const boardW = BOARD.FIELD_W + padX * 2;
    const boardH = BOARD.FIELD_H + padY * 2;

    // Sombra hundida del marco sobre el tablero
    ctx.fillStyle = "#2b2015";
    ctx.fillRect(boardX - 3, boardY - 3, boardW + 6, boardH + 6);

    ctx.save();
    ctx.beginPath();
    ctx.rect(boardX, boardY, boardW, boardH);
    ctx.clip();

    // Base verde artesanal más luminosa y fresca (pintura mate sobre madera)
    const oliveGrad = ctx.createRadialGradient(
      BOARD.CENTER_X - 110,
      BOARD.CENTER_Y - 90,
      40,
      BOARD.CENTER_X,
      BOARD.CENTER_Y,
      680
    );
    oliveGrad.addColorStop(0, "#70904e");
    oliveGrad.addColorStop(0.55, "#5f7e41");
    oliveGrad.addColorStop(1, "#4d6933");
    ctx.fillStyle = oliveGrad;
    ctx.fillRect(boardX, boardY, boardW, boardH);

    // Pinceladas sutiles de pintura mate sobre madera
    for (let i = 0; i < 240; i++) {
      const x = boardX + rand() * boardW;
      const y = boardY + rand() * boardH;
      const w = 45 + rand() * 140;
      const h = 4 + rand() * 14;
      ctx.fillStyle =
        rand() > 0.5
          ? `rgba(156, 186, 114, ${0.03 + rand() * 0.035})`
          : `rgba(42, 60, 26, ${0.022 + rand() * 0.03})`;
      ctx.fillRect(x, y, w, h);
    }

    // Vetas finas de la madera que asoman bajo la pintura oliva
    for (let i = 0; i < 130; i++) {
      const y = boardY + rand() * boardH;
      ctx.strokeStyle = `rgba(28, 36, 20, ${0.04 + rand() * 0.05})`;
      ctx.lineWidth = 0.7 + rand() * 1.4;
      ctx.beginPath();
      ctx.moveTo(boardX, y);
      for (let x = boardX + 60; x <= boardX + boardW; x += 60) {
        ctx.lineTo(x, y + (rand() - 0.5) * 3.5);
      }
      ctx.stroke();
    }

    // Textura granulada suave
    for (let i = 0; i < 1600; i++) {
      const gx = boardX + rand() * boardW;
      const gy = boardY + rand() * boardH;
      ctx.fillStyle = rand() > 0.5 ? "rgba(255,250,235,0.035)" : "rgba(18,24,14,0.045)";
      ctx.fillRect(gx, gy, 1.5, 1.5);
    }

    // Sombra interior alrededor de los bordes del marco
    const innerShadowTop = ctx.createLinearGradient(0, boardY, 0, boardY + 22);
    innerShadowTop.addColorStop(0, "rgba(18, 14, 9, 0.42)");
    innerShadowTop.addColorStop(1, "rgba(18, 14, 9, 0)");
    ctx.fillStyle = innerShadowTop;
    ctx.fillRect(boardX, boardY, boardW, 22);

    const innerShadowLeft = ctx.createLinearGradient(boardX, 0, boardX + 20, 0);
    innerShadowLeft.addColorStop(0, "rgba(18, 14, 9, 0.34)");
    innerShadowLeft.addColorStop(1, "rgba(18, 14, 9, 0)");
    ctx.fillStyle = innerShadowLeft;
    ctx.fillRect(boardX, boardY, 20, boardH);

    // 3. Zona interior de los arcos (madera ligeramente oscurecida)
    ctx.fillStyle = "rgba(26, 33, 19, 0.45)";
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

    // 4. Líneas blancas irregulares estilo tiza pintadas a mano
    this._drawFieldChalkMarkings(ctx, rand);

    // 5. Pequeñas hendiduras en la madera debajo de cada clavo y poste
    if (this.world) {
      for (const n of this.world.nails) {
        ctx.fillStyle = "rgba(20, 26, 15, 0.42)";
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r + 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const p of this.world.posts) {
        ctx.fillStyle = "rgba(20, 26, 15, 0.48)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r + 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();

    this.boardCache = cache;
    this.cachedFormation = this.world ? this.world.formationKey : null;
  }

  _drawFieldChalkMarkings(ctx, rand) {
    const fx = BOARD.FIELD_X;
    const fy = BOARD.FIELD_Y;
    const fr = BOARD.FIELD_RIGHT;
    const fb = BOARD.FIELD_BOTTOM;
    const cx = BOARD.CENTER_X;
    const cy = BOARD.CENTER_Y;

    // Rectángulo perimetral
    this._drawChalkLine(ctx, fx, fy, fr, fy, rand, 3.0);
    this._drawChalkLine(ctx, fx, fb, fr, fb, rand, 3.0);
    this._drawChalkLine(ctx, fx, fy, fx, fb, rand, 3.0);
    this._drawChalkLine(ctx, fr, fy, fr, fb, rand, 3.0);

    // Línea de mediocampo
    this._drawChalkLine(ctx, cx, fy + 2, cx, fb - 2, rand, 2.8);

    // Círculo central y punto central
    this._drawChalkArc(ctx, cx, cy, 68, 0, Math.PI * 2, rand, 2.8);
    this._drawChalkSpot(ctx, cx, cy, 5.8, rand);

    // Área grande izquierda y derecha
    const penW = 136;
    const penHalfH = 148;
    // Izquierda
    this._drawChalkLine(ctx, fx, cy - penHalfH, fx + penW, cy - penHalfH, rand, 2.6);
    this._drawChalkLine(ctx, fx + penW, cy - penHalfH, fx + penW, cy + penHalfH, rand, 2.6);
    this._drawChalkLine(ctx, fx + penW, cy + penHalfH, fx, cy + penHalfH, rand, 2.6);
    // Derecha
    this._drawChalkLine(ctx, fr, cy - penHalfH, fr - penW, cy - penHalfH, rand, 2.6);
    this._drawChalkLine(ctx, fr - penW, cy - penHalfH, fr - penW, cy + penHalfH, rand, 2.6);
    this._drawChalkLine(ctx, fr - penW, cy + penHalfH, fr, cy + penHalfH, rand, 2.6);

    // Área chica izquierda y derecha
    const goalBoxW = 52;
    const goalBoxHalfH = 86;
    this._drawChalkLine(ctx, fx, cy - goalBoxHalfH, fx + goalBoxW, cy - goalBoxHalfH, rand, 2.3);
    this._drawChalkLine(ctx, fx + goalBoxW, cy - goalBoxHalfH, fx + goalBoxW, cy + goalBoxHalfH, rand, 2.3);
    this._drawChalkLine(ctx, fx + goalBoxW, cy + goalBoxHalfH, fx, cy + goalBoxHalfH, rand, 2.3);

    this._drawChalkLine(ctx, fr, cy - goalBoxHalfH, fr - goalBoxW, cy - goalBoxHalfH, rand, 2.3);
    this._drawChalkLine(ctx, fr - goalBoxW, cy - goalBoxHalfH, fr - goalBoxW, cy + goalBoxHalfH, rand, 2.3);
    this._drawChalkLine(ctx, fr - goalBoxW, cy + goalBoxHalfH, fr, cy + goalBoxHalfH, rand, 2.3);

    // Puntos penales y semicírculos de área
    this._drawChalkSpot(ctx, fx + 96, cy, 4.2, rand);
    this._drawChalkSpot(ctx, fr - 96, cy, 4.2, rand);
    this._drawChalkArc(ctx, fx + 96, cy, 56, -0.78, 0.78, rand, 2.4);
    this._drawChalkArc(ctx, fr - 96, cy, 56, Math.PI - 0.78, Math.PI + 0.78, rand, 2.4);

    // Pequeños arcos de córner
    this._drawChalkArc(ctx, fx, fy, 18, 0, Math.PI / 2, rand, 2.2);
    this._drawChalkArc(ctx, fr, fy, 18, Math.PI / 2, Math.PI, rand, 2.2);
    this._drawChalkArc(ctx, fx, fb, 18, -Math.PI / 2, 0, rand, 2.2);
    this._drawChalkArc(ctx, fr, fb, 18, Math.PI, Math.PI * 1.5, rand, 2.2);
  }

  _drawChalkLine(ctx, x1, y1, x2, y2, rand, baseWidth = 2.8) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(8, Math.floor(dist / 10));

    // Dos pasadas suaves para efecto de pincel seco / tiza sobre madera
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      ctx.strokeStyle = pass === 0 ? "rgba(250, 247, 238, 0.72)" : "rgba(255, 253, 246, 0.4)";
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

    // Motas de tiza irregulares
    const speckles = Math.floor(dist / 18);
    ctx.fillStyle = "rgba(245, 240, 228, 0.35)";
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
      ctx.strokeStyle = pass === 0 ? "rgba(250, 247, 238, 0.7)" : "rgba(255, 253, 246, 0.36)";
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
    ctx.fillStyle = "rgba(244, 239, 226, 0.72)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = "rgba(248, 244, 234, 0.32)";
      ctx.beginPath();
      ctx.arc(cx + (rand() - 0.5) * 2.5, cy + (rand() - 0.5) * 2.5, r * 0.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /**
   * Dibuja un frame completo del juego (en vivo o en Replay).
   */
  render(state) {
    if (!this.world) return;
    if (!this.boardCache || this.cachedFormation !== this.world.formationKey) {
      this._buildBoardCache();
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    // Escalar de espacio CSS/display al respaldo DPR
    const scaleX = this.canvas.width / this.displayW;
    const scaleY = this.canvas.height / this.displayH;
    ctx.scale(scaleX, scaleY);

    // Aplicar rotación según dispositivo y perspectiva unificada
    if (this.orientation === "portrait-p1") {
      ctx.translate(0, BOARD.W);
      ctx.rotate(-Math.PI / 2);
    } else if (this.orientation === "portrait-p2") {
      ctx.translate(BOARD.H, 0);
      ctx.rotate(Math.PI / 2);
    } else if (this.orientation === "landscape-flipped") {
      ctx.translate(BOARD.W, BOARD.H);
      ctx.rotate(Math.PI);
    }

    // 1. Tablero artesanal cacheado
    ctx.drawImage(this.boardCache, 0, 0);

    // Datos activos (del replay o del mundo en vivo)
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

    // 2. Mallas artesanales de los arcos
    this._drawGoalNets(ctx, snap ? snap.nets : this.world.netSegments);

    // 3. Hilos elásticos perimetrales (con vibración física real)
    this._drawElasticStrings(ctx, snap ? snap.strings : this.world.strings);

    // 4. Sombras proyectadas y clavos metálicos + postes
    this._drawNailsAndPosts(ctx);

    // 5. Guía de puntería (solo cuando el jugador local apunta, no durante replay)
    if (!snap && state.aim && state.aim.active && state.aim.power >= 0.03) {
      this._drawAimGuide(ctx, state.aim, state.aimGuideMode || "short");
    }

    // 6. Indicador discreto de turno alrededor de la polca cuando está lista para golpear
    if (!snap && state.showReadyRing && !state.aim?.active) {
      this._drawReadyRing(ctx, ball, state.currentTurn, state.timeSec || 0);
    }

    // 7. Polca (pelota) según estilo elegido
    this._drawMarble(ctx, ball, state.marbleStyle || "glass-blue");

    // 8. Paletita de madera interactiva (jugador, IA o replay)
    const paddle = snap ? snap.paddle : state.paddle;
    if (paddle && paddle.visible) {
      this._drawWoodenPaddle(ctx, paddle, state.timeSec || 0);
    }

    // 9. Partículas sutiles de impacto
    if (!snap) {
      this._drawParticles(ctx);
    }

    // 10. Marco cálido sutil en modo Replay
    if (snap) {
      ctx.save();
      const grad = ctx.createRadialGradient(
        BOARD.CENTER_X,
        BOARD.CENTER_Y,
        BOARD.H * 0.35,
        BOARD.CENTER_X,
        BOARD.CENTER_Y,
        BOARD.W * 0.62
      );
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(1, "rgba(25, 18, 10, 0.34)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, BOARD.W, BOARD.H);
      ctx.restore();
    }

    ctx.restore();
  }

  _drawGoalNets(ctx, netStates) {
    const drawPocket = (goalSide) => {
      const isLeft = goalSide === 1;
      const gxFront = isLeft ? BOARD.FIELD_X : BOARD.FIELD_RIGHT;
      const gxBack = isLeft ? BOARD.FIELD_X - BOARD.GOAL_DEPTH : BOARD.FIELD_RIGHT + BOARD.GOAL_DEPTH;
      const gt = BOARD.GOAL_TOP;
      const gb = BOARD.GOAL_BOTTOM;
      const inset = 8;

      // Buscar mayor vibración de red de este arco para ondular la malla
      let ripple = 0;
      for (let i = 0; i < this.world.netSegments.length; i++) {
        const seg = this.world.netSegments[i];
        if (seg.goalSide === goalSide) {
          const st = netStates[i] || seg;
          if (st.vibAmp > 0.05) {
            ripple += Math.sin(st.vibPhase) * st.vibAmp * 0.65;
          }
        }
      }

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(gxFront, gt);
      ctx.lineTo(gxBack + (isLeft ? -ripple : ripple), gt + inset);
      ctx.lineTo(gxBack + (isLeft ? -ripple : ripple), gb - inset);
      ctx.lineTo(gxFront, gb);
      ctx.closePath();
      ctx.clip();

      // Malla de hilo artesanal tejida en rombos suaves
      ctx.strokeStyle = "rgba(241, 235, 222, 0.42)";
      ctx.lineWidth = 1.25;
      const step = 12;
      const minX = Math.min(gxFront, gxBack) - 10;
      const maxX = Math.max(gxFront, gxBack) + 10;

      for (let y = gt - 60; y <= gb + 60; y += step) {
        ctx.beginPath();
        ctx.moveTo(minX, y);
        ctx.lineTo(maxX, y + (maxX - minX) * 0.8 + ripple * 0.4);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(minX, y);
        ctx.lineTo(maxX, y - (maxX - minX) * 0.8 + ripple * 0.4);
        ctx.stroke();
      }
      ctx.restore();
    };

    drawPocket(1);
    drawPocket(2);

    // Bordes tensados de la malla de los arcos (con vibración)
    for (let i = 0; i < this.world.netSegments.length; i++) {
      const seg = this.world.netSegments[i];
      const st = netStates[i] || seg;
      this._drawSingleVibratingRope(ctx, seg, st, 2.4, "#e8e0cf", true);
    }
  }

  _drawElasticStrings(ctx, stringStates) {
    for (let i = 0; i < this.world.strings.length; i++) {
      const seg = this.world.strings[i];
      const st = stringStates[i] || seg;
      this._drawSingleVibratingRope(ctx, seg, st, 3.2, "#f3eee3", false);
    }
  }

  _drawSingleVibratingRope(ctx, seg, st, width, color, isNet) {
    const amp = st.vibAmp || 0;
    const phase = st.vibPhase || 0;
    const vibT = st.vibT !== undefined ? st.vibT : 0.5;
    const vibDir = st.vibDir || 1;
    const samples = amp > 0.08 ? 18 : 2;

    const displacementAt = (u, phaseOffset = 0, scale = 1) => {
      if (amp <= 0.08) return 0;
      // Envolvente de cuerda pulsada exactamente en vibT (cero en ambos postes, pico en vibT)
      const env = u <= vibT ? u / Math.max(0.05, vibT) : (1 - u) / Math.max(0.05, 1 - vibT);
      const smoothEnv = Math.sin(env * Math.PI * 0.5);
      return Math.sin(phase + phaseOffset) * amp * scale * smoothEnv * vibDir;
    };

    const tracePath = (offsetX, offsetY, phaseOffset = 0, scale = 1) => {
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const u = i / samples;
        const d = displacementAt(u, phaseOffset, scale);
        const px = seg.x1 + (seg.x2 - seg.x1) * u + seg.nx * d + offsetX;
        const py = seg.y1 + (seg.y2 - seg.y1) * u + seg.ny * d + offsetY;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    };

    // Sombra proyectada sobre la madera
    ctx.strokeStyle = "rgba(18, 22, 12, 0.34)";
    ctx.lineWidth = width + 0.6;
    ctx.lineCap = "round";
    tracePath(2.5, 4.5, 0, 0.85);

    // Estela sutil de vibración rápida cuando está vibrando fuerte
    if (amp > 2.0 && !isNet) {
      ctx.strokeStyle = "rgba(246, 242, 232, 0.28)";
      ctx.lineWidth = width + 1.2;
      tracePath(0, 0, Math.PI * 0.65, 0.72);
    }

    // Cuerda principal
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    tracePath(0, 0, 0, 1);

    // Brillo central de fibra del hilo
    ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
    ctx.lineWidth = Math.max(0.9, width * 0.34);
    tracePath(-0.4, -0.5, 0, 1);
  }

  _drawNailsAndPosts(ctx) {
    // 1. Sombras proyectadas primero (luz desde arriba-izquierda)
    ctx.save();
    for (const n of this.world.nails) {
      this._drawNailShadow(ctx, n.x, n.y, n.r, 5.5, 7.2);
    }
    for (const p of this.world.posts) {
      this._drawNailShadow(ctx, p.x, p.y, p.r, 6.2, 8.2);
    }
    for (const np of this.world.netPosts) {
      this._drawNailShadow(ctx, np.x, np.y, np.r, 4.5, 6.0);
    }
    ctx.restore();

    // 2. Clavos de campo (con arandela sutil de color de equipo + cabeza metálica)
    for (const n of this.world.nails) {
      this._drawMetalNailHead(ctx, n.x, n.y, n.r, n.team);
    }

    // 3. Postes perimetrales (con amarre de hilo blanco y cabeza galvanizada)
    for (const p of this.world.posts) {
      // Amarre de hilo alrededor del poste
      ctx.strokeStyle = "rgba(242, 236, 224, 0.88)";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + 0.6, 0, Math.PI * 2);
      ctx.stroke();

      this._drawMetalNailHead(ctx, p.x, p.y, p.r, 0, p.isGoalPost, p.goalSide);
    }

    // 4. Postes traseros de los arcos
    for (const np of this.world.netPosts) {
      this._drawMetalNailHead(ctx, np.x, np.y, np.r, 0, false);
    }
  }

  _drawNailShadow(ctx, x, y, r, ox, oy) {
    const grad = ctx.createRadialGradient(x + ox, y + oy, r * 0.2, x + ox, y + oy, r * 1.45);
    grad.addColorStop(0, "rgba(15, 20, 10, 0.52)");
    grad.addColorStop(0.65, "rgba(15, 20, 10, 0.24)");
    grad.addColorStop(1, "rgba(15, 20, 10, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(x + ox * 0.72, y + oy * 0.72, r * 1.25, r * 1.0, 0.65, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawMetalNailHead(ctx, x, y, r, team = 0, isGoalPost = false, goalSide = 0) {
    // Arandela de color Azul (equipo local) vs Rojo (equipo rival), invertida en perspectiva J2 online
    if (team === 1 || team === 2) {
      const isBlue = this.flipPerspective ? team === 2 : team === 1;
      ctx.fillStyle = isBlue ? "#2368b0" : "#c93d30";
      ctx.beginPath();
      ctx.arc(x, y, r + 1.8, 0, Math.PI * 2);
      ctx.fill();
    } else if (isGoalPost) {
      const isBlueGoal = this.flipPerspective ? goalSide === 2 : goalSide === 1;
      ctx.fillStyle = goalSide ? (isBlueGoal ? "#2368b0" : "#c93d30") : "#d1aa5c";
      ctx.beginPath();
      ctx.arc(x, y, r + 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Cabeza metálica redondeada vista desde arriba
    const metalGrad = ctx.createRadialGradient(
      x - r * 0.34,
      y - r * 0.34,
      r * 0.08,
      x,
      y,
      r
    );
    metalGrad.addColorStop(0, "#ffffff");
    metalGrad.addColorStop(0.28, "#dfe4e8");
    metalGrad.addColorStop(0.68, "#9ba2aa");
    metalGrad.addColorStop(0.92, "#596068");
    metalGrad.addColorStop(1, "#393e44");

    ctx.fillStyle = metalGrad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();

    // Borde biselado sutil
    ctx.strokeStyle = "rgba(35, 38, 42, 0.55)";
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // Pequeña marca central de martillado
    ctx.strokeStyle = "rgba(255, 255, 255, 0.38)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(x - r * 0.12, y - r * 0.12, r * 0.38, -2.5, -0.4);
    ctx.stroke();
  }

  _drawReadyRing(ctx, ball, currentTurn, timeSec) {
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 4.2);
    const isBlueTurn = this.flipPerspective ? currentTurn === 2 : currentTurn === 1;
    const color = isBlueTurn ? "rgba(44, 128, 214," : "rgba(218, 72, 58,";
    ctx.save();
    ctx.strokeStyle = `${color} ${0.36 + pulse * 0.34})`;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, ball.r + 7 + pulse * 3, 0, Math.PI * 2);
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
      const baseAlpha = seg.isBounce ? 0.52 : 0.82;

      for (let i = 1; i <= count; i++) {
        const t = i / count;
        const px = seg.x1 + (seg.x2 - seg.x1) * t;
        const py = seg.y1 + (seg.y2 - seg.y1) * t;
        const alpha = baseAlpha * (1 - t * 0.65);
        const radius = seg.isBounce ? 2.1 : 2.6 - t * 0.7;

        ctx.fillStyle = `rgba(248, 243, 232, ${alpha})`;
        ctx.beginPath();
        ctx.arc(px, py, Math.max(1.2, radius), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (mode === "full" && prediction.hitPoint) {
      ctx.strokeStyle = "rgba(248, 243, 232, 0.72)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(prediction.hitPoint.x, prediction.hitPoint.y, 5.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawMarble(ctx, ball, style) {
    const { x, y, r } = ball;

    // Sombra suave proyectada sobre el tablero
    ctx.save();
    const shGrad = ctx.createRadialGradient(x + 4.5, y + 6.5, r * 0.2, x + 4.5, y + 6.5, r * 1.35);
    shGrad.addColorStop(0, "rgba(12, 16, 8, 0.48)");
    shGrad.addColorStop(0.65, "rgba(12, 16, 8, 0.2)");
    shGrad.addColorStop(1, "rgba(12, 16, 8, 0)");
    ctx.fillStyle = shGrad;
    ctx.beginPath();
    ctx.arc(x + 4.5, y + 6.5, r * 1.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();

    if (style === "chrome-steel") {
      // Acero cromado pulido (rodamiento metálico)
      const chrome = ctx.createRadialGradient(x - r * 0.35, y - r * 0.38, r * 0.08, x, y, r * 1.15);
      chrome.addColorStop(0, "#ffffff");
      chrome.addColorStop(0.24, "#eef2f5");
      chrome.addColorStop(0.52, "#8f98a2");
      chrome.addColorStop(0.76, "#3b424a");
      chrome.addColorStop(0.92, "#9aa3ad");
      chrome.addColorStop(1, "#cfd6dc");
      ctx.fillStyle = chrome;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      // Banda de reflejo ambiental sutil
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ball.spinAngle * 0.35);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.26)";
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, -0.4, 1.3);
      ctx.stroke();
      ctx.restore();
    } else if (style === "classic-marble") {
      // Canica clásica de vidrio transparente con remolino multicolor interior
      const glassBase = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
      glassBase.addColorStop(0, "#eef9f7");
      glassBase.addColorStop(0.55, "#b7d9d3");
      glassBase.addColorStop(0.88, "#5d8c86");
      glassBase.addColorStop(1, "#355551");
      ctx.fillStyle = glassBase;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      // Cinta interna ("ojo de gato") que gira con el rodamiento
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ball.spinAngle * 0.9);
      const ox = Math.sin(ball.rollX * 0.5) * r * 0.22;
      const oy = Math.sin(ball.rollY * 0.5) * r * 0.22;

      const ribbons = [
        { color: "#c9442f", w: 4.5, off: -2.2 },
        { color: "#e8a538", w: 3.6, off: 0.6 },
        { color: "#2c8257", w: 3.2, off: 2.8 },
        { color: "#faf5e6", w: 1.8, off: -0.6 }
      ];
      for (const rib of ribbons) {
        ctx.strokeStyle = rib.color;
        ctx.lineWidth = rib.w;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(-r * 0.85, ox + rib.off);
        ctx.bezierCurveTo(-r * 0.2, oy - r * 0.45 + rib.off, r * 0.2, oy + r * 0.45 + rib.off, r * 0.85, -ox + rib.off);
        ctx.stroke();
      }
      ctx.restore();

      // Cáustica cálida en borde inferior derecho
      const caustic = ctx.createRadialGradient(x + r * 0.38, y + r * 0.42, 0.5, x + r * 0.38, y + r * 0.42, r * 0.6);
      caustic.addColorStop(0, "rgba(235, 255, 248, 0.6)");
      caustic.addColorStop(1, "rgba(235, 255, 248, 0)");
      ctx.fillStyle = caustic;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    } else {
      // Vidrio azul translúcido (estilo por defecto)
      const blueGlass = ctx.createRadialGradient(x - r * 0.28, y - r * 0.3, r * 0.1, x, y, r * 1.05);
      blueGlass.addColorStop(0, "#8ed1ff");
      blueGlass.addColorStop(0.38, "#2e78be");
      blueGlass.addColorStop(0.78, "#184678");
      blueGlass.addColorStop(1, "#0d2644");
      ctx.fillStyle = blueGlass;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      // Remolino translúcido interior que rota suavemente
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ball.spinAngle * 0.8);
      ctx.strokeStyle = "rgba(182, 232, 255, 0.38)";
      ctx.lineWidth = 3.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(Math.sin(ball.rollX * 0.4) * 2, Math.cos(ball.rollY * 0.4) * 2, r * 0.52, 0.3, 2.5);
      ctx.stroke();
      ctx.restore();

      // Reflejo cáustico translúcido inferior derecho
      const caustic = ctx.createRadialGradient(x + r * 0.36, y + r * 0.42, 0.5, x + r * 0.36, y + r * 0.42, r * 0.65);
      caustic.addColorStop(0, "rgba(148, 224, 255, 0.72)");
      caustic.addColorStop(1, "rgba(148, 224, 255, 0)");
      ctx.fillStyle = caustic;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }

    // Brillo especular principal (arriba-izquierda)
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
    ctx.beginPath();
    ctx.ellipse(x - r * 0.36, y - r * 0.38, r * 0.28, r * 0.17, -0.65, 0, Math.PI * 2);
    ctx.fill();

    // Segundo destello puntual
    ctx.fillStyle = "rgba(255, 255, 255, 0.48)";
    ctx.beginPath();
    ctx.arc(x - r * 0.14, y - r * 0.56, r * 0.08, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    // Contorno sutil del borde de la polca
    ctx.strokeStyle = "rgba(12, 18, 26, 0.45)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  /**
   * Dibuja la paletita artesanal de madera detrás de la polca.
   * Recorrido generoso hacia atrás al acercarse al 100%, vibración sutil al tensar al máximo,
   * y animación rápida de impacto al soltar.
   */
  _drawWoodenPaddle(ctx, paddle, timeSec) {
    const { bx, by, angle, power, strikeProgress = 0, alpha = 1, isStriking = false } = paddle;
    const clampedP = Math.max(0, Math.min(1, power));

    // Recorrido visual amplio hacia atrás (de 18px hasta 96px al 100% de potencia)
    const pullback = 18 + Math.pow(clampedP, 0.92) * 78;

    // Durante el golpe, la paletita avanza rápidamente hasta golpear la polca
    let currentDist = pullback;
    if (isStriking) {
      // strikeProgress: 0 -> 1 (en 0.55 toca la polca, luego leve acompañamiento)
      const hitT = Math.min(1, strikeProgress / 0.55);
      const eased = hitT * hitT;
      currentDist = pullback * (1 - eased) + (BOARD.BALL_RADIUS + 1) * eased;
      if (strikeProgress > 0.55) {
        const followT = (strikeProgress - 0.55) / 0.45;
        currentDist = BOARD.BALL_RADIUS + 1 - followT * 5;
      }
    }

    // Vibración sutil al tensarse cerca del 100%
    let jitterX = 0;
    let jitterY = 0;
    if (!isStriking && clampedP > 0.8) {
      const strain = (clampedP - 0.8) / 0.2;
      const amp = strain * 2.4;
      jitterX = Math.sin(timeSec * 68) * amp * 0.6;
      jitterY = Math.cos(timeSec * 82) * amp;
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(bx, by);
    ctx.rotate(angle);

    // Indicador discreto de potencia (arco artesanal detrás de la polca, sin neón)
    if (!isStriking && clampedP > 0.04) {
      const arcR = BOARD.BALL_RADIUS + 11;
      const halfSweep = 0.68;
      ctx.strokeStyle = "rgba(244, 238, 226, 0.22)";
      ctx.lineWidth = 3.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(0, 0, arcR, Math.PI - halfSweep, Math.PI + halfSweep);
      ctx.stroke();

      const fillColor =
        clampedP > 0.84 ? "#d45d42" : clampedP > 0.5 ? "#d8a24a" : "#e8dfcb";
      ctx.strokeStyle = fillColor;
      ctx.lineWidth = 3.8;
      ctx.beginPath();
      ctx.arc(
        0,
        0,
        arcR,
        Math.PI - halfSweep * clampedP,
        Math.PI + halfSweep * clampedP
      );
      ctx.stroke();
    }

    // Posicionar la paletita detrás de la polca (en -X del sistema rotado)
    ctx.translate(-currentDist + jitterX, jitterY);

    const paddleLen = 78;
    const headHalfW = 14.5;
    const handleHalfW = 7.5;

    // Sombra proyectada de la paletita flotando ligeramente sobre la madera
    ctx.save();
    ctx.translate(4, 7);
    ctx.fillStyle = "rgba(12, 16, 8, 0.34)";
    this._tracePaddleShape(ctx, paddleLen, headHalfW, handleHalfW);
    ctx.fill();
    ctx.restore();

    // Cuerpo de madera artesanal (tono abedul/pino claro como bajalenguas/paletita)
    const woodGrad = ctx.createLinearGradient(-paddleLen, -headHalfW, 0, headHalfW);
    woodGrad.addColorStop(0, "#cfa26b");
    woodGrad.addColorStop(0.45, "#e2be8b");
    woodGrad.addColorStop(0.75, "#d6ab74");
    woodGrad.addColorStop(1, "#b88751");

    ctx.fillStyle = woodGrad;
    this._tracePaddleShape(ctx, paddleLen, headHalfW, handleHalfW);
    ctx.fill();

    // Vetas finas longitudinales en la paletita
    ctx.save();
    this._tracePaddleShape(ctx, paddleLen, headHalfW, handleHalfW);
    ctx.clip();
    ctx.strokeStyle = "rgba(112, 72, 32, 0.22)";
    ctx.lineWidth = 1;
    for (let vy = -headHalfW + 3; vy <= headHalfW - 3; vy += 4.2) {
      ctx.beginPath();
      ctx.moveTo(-paddleLen, vy);
      ctx.quadraticCurveTo(-paddleLen * 0.5, vy + (vy > 0 ? 1.5 : -1.5), 2, vy);
      ctx.stroke();
    }
    // Borde de impacto reforzado ligeramente oscurecido por el uso
    ctx.fillStyle = "rgba(92, 56, 24, 0.22)";
    ctx.fillRect(-5, -headHalfW, 6, headHalfW * 2);
    ctx.restore();

    // Contorno tallado
    ctx.strokeStyle = "#7a5229";
    ctx.lineWidth = 1.4;
    this._tracePaddleShape(ctx, paddleLen, headHalfW, handleHalfW);
    ctx.stroke();

    // Pequeña banda decorativa pintada en el mango
    ctx.fillStyle = "rgba(138, 69, 44, 0.55)";
    ctx.fillRect(-paddleLen + 14, -handleHalfW + 0.8, 5, (handleHalfW - 0.8) * 2);

    ctx.restore();
  }

  _tracePaddleShape(ctx, len, headHalfW, handleHalfW) {
    // Punta plana-redondeada en x = 0 (cara que golpea la polca), mango hacia x = -len
    const headDepth = 20;
    ctx.beginPath();
    ctx.moveTo(0, -headHalfW + 3);
    ctx.quadraticCurveTo(2.2, 0, 0, headHalfW - 3);
    ctx.quadraticCurveTo(-1, headHalfW, -5, headHalfW);
    ctx.lineTo(-headDepth, headHalfW - 1.5);
    ctx.quadraticCurveTo(-headDepth - 9, handleHalfW + 1, -headDepth - 16, handleHalfW);
    ctx.lineTo(-len + handleHalfW, handleHalfW);
    ctx.arc(-len + handleHalfW, 0, handleHalfW, Math.PI * 0.5, Math.PI * 1.5);
    ctx.lineTo(-headDepth - 16, -handleHalfW);
    ctx.quadraticCurveTo(-headDepth - 9, -handleHalfW - 1, -headDepth, -headHalfW + 1.5);
    ctx.lineTo(-5, -headHalfW);
    ctx.quadraticCurveTo(-1, -headHalfW, 0, -headHalfW + 3);
    ctx.closePath();
  }

  _drawParticles(ctx) {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const alpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = alpha * 0.8;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * (0.5 + alpha * 0.5), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}
