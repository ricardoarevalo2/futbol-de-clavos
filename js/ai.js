/**
 * Inteligencia Artificial con comportamiento humano para "Fútbol de Clavos".
 * - 3 dificultades: Fácil ("easy"), Normal ("normal") y Difícil ("hard")
 * - Error angular y de potencia proporcional a la fuerza del tiro (toques suaves precisos,
 *   remates al 100% con desvío humano realista)
 * - Visión táctica realista: prioriza espacios abiertos, tiros directos y rebotes simples en banda,
 *   penalizando jugadas robóticas de 3-4 rebotes en nivel Normal y Fácil
 * - Animación de pensamiento: la paletita se acomoda, duda/corrige ángulo ~1s y se tensa antes de golpear
 */

import { BOARD } from "./physics.js?v=71";

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function lerpAngle(a, b, t) {
  return a + normalizeAngle(b - a) * t;
}

/**
 * Distribución suave tipo campana centrada en 0 (rango aproximado -1..+1).
 */
function humanBellRandom() {
  return ((Math.random() + Math.random() + Math.random()) / 3 - 0.5) * 2;
}

export class HumanAI {
  constructor(difficulty = "normal") {
    this.difficulty = difficulty;
  }

  setDifficulty(difficulty) {
    this.difficulty = ["easy", "normal", "hard"].includes(difficulty) ? difficulty : "normal";
  }

  /**
   * Calcula la jugada elegida por la IA (jugador 2, atacando el arco izquierdo)
   * y devuelve tanto la decisión como el plan de animación de pensamiento.
   */
  planTurn(world) {
    const candidates = this._buildCandidates(world);
    const evaluated = [];

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      const result = this._simulateCandidate(world, cand.angle, cand.power);
      const score = this._scoreOutcome(world, cand, result);
      evaluated.push({ ...cand, result, score });
    }

    evaluated.sort((a, b) => b.score - a.score);

    // Elección con ligera imperfección táctica según dificultad
    let chosen = evaluated[0];
    if (this.difficulty === "easy" && evaluated.length >= 4) {
      const pool = evaluated.slice(0, Math.min(4, evaluated.length));
      chosen = pool[Math.floor(Math.random() * pool.length)];
    } else if (this.difficulty === "normal" && evaluated.length >= 2) {
      // Si el primero es un gol claro, elegirlo casi siempre; si no, variar ligeramente entre top 2
      if (evaluated[0].result.scoredBy !== 2 && evaluated[1].score > evaluated[0].score - 45) {
        chosen = Math.random() < 0.72 ? evaluated[0] : evaluated[1];
      }
    }

    if (!chosen) {
      chosen = {
        angle: Math.atan2(BOARD.CENTER_Y - world.ball.y, BOARD.FIELD_X - world.ball.x),
        power: 0.55
      };
    }

    // Aplicar error humano proporcional a la potencia del tiro
    const finalShot = this._applyHumanError(chosen.angle, chosen.power);

    // Construir animación de pensamiento (~1.05s - 1.35s)
    const thinkDuration =
      this.difficulty === "hard"
        ? 0.95 + Math.random() * 0.25
        : 1.05 + Math.random() * 0.35;

    const initialAngleDrift = (Math.random() < 0.5 ? -1 : 1) * (0.14 + Math.random() * 0.16);
    const hesitateAngleDrift = -initialAngleDrift * (0.28 + Math.random() * 0.25);

    return {
      targetAngle: finalShot.angle,
      targetPower: finalShot.power,
      intendedAngle: chosen.angle,
      intendedPower: chosen.power,
      thinkDuration,
      elapsed: 0,
      initialAngle: finalShot.angle + initialAngleDrift,
      midAngle: finalShot.angle + hesitateAngleDrift,
      currentAngle: finalShot.angle + initialAngleDrift,
      currentPower: 0.1
    };
  }

  /**
   * Avanza la animación de pensamiento de la paletita de la IA frame a frame.
   * Devuelve true cuando terminó de pensar y está lista para golpear.
   */
  updateThinking(plan, dt) {
    plan.elapsed += dt;
    const u = clamp(plan.elapsed / plan.thinkDuration, 0, 1);

    if (u < 0.34) {
      // 1. La paletita se posiciona detrás de la polca con un ángulo tentativo
      const k = u / 0.34;
      const ease = 1 - Math.pow(1 - k, 2);
      plan.currentAngle = lerpAngle(plan.initialAngle, plan.midAngle, ease * 0.6);
      plan.currentPower = 0.08 + ease * Math.min(0.24, plan.targetPower * 0.4);
    } else if (u < 0.72) {
      // 2. Duda / corrige ligeramente la puntería y tantea la fuerza
      const k = (u - 0.34) / 0.38;
      const smooth = k * k * (3 - 2 * k);
      const microWobble = Math.sin(k * Math.PI * 2.2) * 0.03 * (1 - k);
      plan.currentAngle = lerpAngle(plan.midAngle, plan.targetAngle, smooth) + microWobble;
      const midTargetP = plan.targetPower * 0.52;
      plan.currentPower =
        0.18 + (midTargetP - 0.18) * smooth + Math.sin(k * Math.PI) * 0.06;
    } else {
      // 3. Se decide y estira la paletita hacia atrás hasta la potencia final
      const k = (u - 0.72) / 0.28;
      const easeOut = 1 - Math.pow(1 - k, 2.2);
      plan.currentAngle = lerpAngle(plan.currentAngle, plan.targetAngle, Math.min(1, k * 2.4));
      plan.currentPower =
        plan.targetPower * 0.52 + (plan.targetPower - plan.targetPower * 0.52) * easeOut;
    }

    if (u >= 1) {
      plan.currentAngle = plan.targetAngle;
      plan.currentPower = plan.targetPower;
      return true;
    }
    return false;
  }

  _buildCandidates(world) {
    const bx = world.ball.x;
    const by = world.ball.y;
    const candidates = [];

    const add = (angle, power, tag) => {
      candidates.push({ angle: normalizeAngle(angle), power: clamp(power, 0.18, 1), tag });
    };

    // 1. Tiros directos hacia distintos puntos del arco rival (izquierdo)
    const goalTargetX = BOARD.FIELD_X - 18;
    const goalYs =
      this.difficulty === "hard"
        ? [BOARD.GOAL_TOP + 22, BOARD.GOAL_TOP + 48, BOARD.CENTER_Y, BOARD.GOAL_BOTTOM - 48, BOARD.GOAL_BOTTOM - 22]
        : [BOARD.GOAL_TOP + 28, BOARD.CENTER_Y, BOARD.GOAL_BOTTOM - 28];

    const directPowers =
      this.difficulty === "easy" ? [0.62, 0.86] : this.difficulty === "hard" ? [0.58, 0.8, 0.98] : [0.62, 0.88];

    for (const gy of goalYs) {
      const ang = Math.atan2(gy - by, goalTargetX - bx);
      for (const p of directPowers) {
        add(ang, p, "direct");
      }
    }

    // 2. Rebotes simples en las bandas superior e inferior (geometría de espejo hacia el arco)
    if (this.difficulty !== "easy" || Math.random() < 0.45) {
      const mirrorTopY = 2 * (BOARD.FIELD_Y + BOARD.BALL_RADIUS) - BOARD.CENTER_Y;
      const mirrorBotY = 2 * (BOARD.FIELD_BOTTOM - BOARD.BALL_RADIUS) - BOARD.CENTER_Y;
      const bankOffsets = this.difficulty === "hard" ? [-34, 0, 34] : [0];
      const bankPowers = this.difficulty === "hard" ? [0.72, 0.94] : [0.78];

      for (const off of bankOffsets) {
        const angTop = Math.atan2(mirrorTopY + off - by, goalTargetX - bx);
        const angBot = Math.atan2(mirrorBotY + off - by, goalTargetX - bx);
        for (const p of bankPowers) {
          add(angTop, p, "bank");
          add(angBot, p, "bank");
        }
      }
    }

    // 3. Toques tácticos para buscar espacios abiertos y acomodar la jugada
    const sweepCount = this.difficulty === "hard" ? 13 : this.difficulty === "normal" ? 10 : 7;
    const sweepPowers = this.difficulty === "hard" ? [0.3, 0.48, 0.68] : [0.32, 0.54];
    for (let i = 0; i < sweepCount; i++) {
      // Abanico principal hacia campo rival (centrado en PI, rango ±1.35 rad)
      const frac = sweepCount > 1 ? i / (sweepCount - 1) - 0.5 : 0;
      const ang = Math.PI + frac * 2.55;
      for (const p of sweepPowers) {
        add(ang, p, "advance");
      }
    }

    // 4. Despejes defensivos si la polca está cerca del arco propio (derecho)
    if (bx > BOARD.CENTER_X + 110) {
      const clearAngles = [Math.PI - 0.65, Math.PI - 0.35, Math.PI + 0.35, Math.PI + 0.65];
      for (const ang of clearAngles) {
        add(ang, 0.72, "clear");
      }
    }

    return candidates;
  }

  _simulateCandidate(world, angle, power) {
    const sim = world.cloneForSimulation();
    sim.launchBall(angle, power, 2);

    let nailHits = 0;
    let stringHits = 0;
    let postHits = 0;
    const dt = 1 / 60;
    const maxFrames = 175; // ~2.9 segundos

    for (let f = 0; f < maxFrames; f++) {
      const evs = sim.step(dt, { silent: false });
      for (let i = 0; i < evs.length; i++) {
        const e = evs[i];
        if (e.type === "nail") nailHits++;
        else if (e.type === "string") stringHits++;
        else if (e.type === "post") postHits++;
      }
      if (sim.goalScoredBy !== 0) break;
      if (!sim.isBallMoving()) break;
    }

    return {
      endX: sim.ball.x,
      endY: sim.ball.y,
      scoredBy: sim.goalScoredBy,
      nailHits,
      stringHits,
      postHits,
      totalBounces: nailHits + stringHits + postHits
    };
  }

  _scoreOutcome(world, cand, res) {
    // Nunca marcar autogol en el arco derecho (jugador 1)
    if (res.scoredBy === 1) {
      return -10000;
    }

    // Gol a favor de la IA (jugador 2)
    if (res.scoredBy === 2) {
      let score = 1200;

      // Visión táctica realista: evitar jugadas robóticas de 3-4 rebotes en Normal y Fácil
      if (this.difficulty === "easy") {
        if (res.totalBounces >= 2) score -= 950;
        else if (res.nailHits >= 1) score -= 320;
      } else if (this.difficulty === "normal") {
        if (res.totalBounces >= 3) {
          // Descartar carambolas robóticas de 3 o 4 rebotes
          score -= 880;
        } else if (res.nailHits >= 2) {
          score -= 520;
        } else if (res.stringHits === 1 && res.nailHits === 0) {
          // Rebote simple en banda: jugada natural y elegante
          score -= 40;
        }
      } else {
        // Difícil: acepta hasta 2 rebotes buenos, penaliza carambolas absurdas de 4+
        if (res.totalBounces >= 4) score -= 450;
      }

      // Premiar tiros limpios que no dependan de demasiada potencia si no hace falta
      score -= cand.power * 35;
      return score;
    }

    // Evaluación posicional cuando no entra directamente en gol
    let score = 0;

    // 1. Progreso hacia el arco rival (izquierdo)
    const progress = (BOARD.FIELD_RIGHT - res.endX) / BOARD.FIELD_W; // 0..1
    score += progress * 155;

    // 2. Evitar dejar la polca servida frente al propio arco (derecho)
    if (res.endX > BOARD.FIELD_RIGHT - 210) {
      const centerDanger = 1 - Math.min(1, Math.abs(res.endY - BOARD.CENTER_Y) / 180);
      score -= 130 + centerDanger * 140;
    }

    // 3. Premiar dejar la polca en un espacio abierto con tiro claro hacia el arco rival
    if (res.endX < BOARD.CENTER_X + 80) {
      const clearShot = this._hasClearLaneToGoal(world, res.endX, res.endY);
      if (clearShot) {
        score += 105;
      }
    }

    // 4. Preferir posición centrada verticalmente en zona ofensiva (mejor ángulo)
    const distFromCenterY = Math.abs(res.endY - BOARD.CENTER_Y) / (BOARD.FIELD_H * 0.5);
    score -= distFromCenterY * 26;

    // 5. Evitar quedar pegado contra un clavo o esquina sin espacio
    const clearance = this._roughClearance(world, res.endX, res.endY);
    if (clearance < 12) {
      score -= 55;
    }

    // 6. Penalizar en Normal/Fácil los tiros caóticos con muchos rebotes sin gol
    if (res.totalBounces >= 3) {
      score -= this.difficulty === "hard" ? 20 : 58;
    }

    // 7. Pequeña ventaja a toques suaves de acomodo si mejoran posición claramente
    if (cand.power < 0.5 && res.endX < world.ball.x - 40) {
      score += 14;
    }

    return score;
  }

  _hasClearLaneToGoal(world, x, y) {
    const targetYs = [BOARD.GOAL_TOP + 34, BOARD.CENTER_Y, BOARD.GOAL_BOTTOM - 34];
    const br = BOARD.BALL_RADIUS + 1.5;

    for (const ty of targetYs) {
      const dx = BOARD.FIELD_X - x;
      const dy = ty - y;
      const len = Math.hypot(dx, dy);
      if (len < 10) return true;
      const ux = dx / len;
      const uy = dy / len;

      let blocked = false;
      for (let i = 0; i < world.nails.length; i++) {
        const n = world.nails[i];
        const proj = (n.x - x) * ux + (n.y - y) * uy;
        if (proj <= 0 || proj >= len) continue;
        const perp = Math.abs((n.x - x) * -uy + (n.y - y) * ux);
        if (perp < br + n.r) {
          blocked = true;
          break;
        }
      }
      if (!blocked) return true;
    }
    return false;
  }

  _roughClearance(world, x, y) {
    let minD = Math.min(
      y - BOARD.FIELD_Y - BOARD.BALL_RADIUS,
      BOARD.FIELD_BOTTOM - y - BOARD.BALL_RADIUS
    );
    for (let i = 0; i < world.nails.length; i++) {
      const n = world.nails[i];
      const d = Math.hypot(x - n.x, y - n.y) - (BOARD.BALL_RADIUS + n.r);
      if (d < minD) minD = d;
    }
    return minD;
  }

  /**
   * Error humano proporcional a la potencia:
   * - Toques suaves (20-35%): margen muy pequeño, precisos.
   * - Remates potentes (85-100%): desviación angular y de fuerza realista.
   */
  _applyHumanError(angle, power) {
    const profiles = {
      easy: { maxAngleErr: 0.17, maxPowerErr: 0.16, baseFloor: 0.014 },
      normal: { maxAngleErr: 0.098, maxPowerErr: 0.095, baseFloor: 0.008 },
      hard: { maxAngleErr: 0.044, maxPowerErr: 0.046, baseFloor: 0.004 }
    };
    const prof = profiles[this.difficulty] || profiles.normal;

    const powerScale = Math.pow(clamp(power, 0.1, 1), 1.55);
    const angleSigma = prof.baseFloor + prof.maxAngleErr * powerScale;
    const powerSigma = 0.015 + prof.maxPowerErr * powerScale;

    const noisyAngle = normalizeAngle(angle + humanBellRandom() * angleSigma);
    const noisyPower = clamp(power + humanBellRandom() * powerSigma, 0.14, 1);

    return { angle: noisyAngle, power: noisyPower };
  }
}
