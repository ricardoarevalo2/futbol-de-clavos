/**
 * Renderizador 3D real en WebGL usando Three.js (vía CDN ES Modules, sin build step)
 * para "Fútbol de Clavos".
 *
 * - Escena artesanal: mesa oscura mate cálida con viñeta suave, tablero grueso de roble con marco
 *   biselado (veta alineada en los 4 listones) y 4 tornillos de latón, cancha verde oliva en textura HD
 * - Clavos 3D metálicos (vástago + cabeza brillante + arandela Azul/Rojo) con sombras reales
 * - Postes perimetrales, hilos elásticos 3D que vibran físicamente en el impacto y arcos 3D con malla
 * - Polca 3D con rodamiento físico real (cuaterniones) y 4 materiales: marfil, vidrio azul, acero y canica
 * - Paletita de madera 3D interactiva con retroceso, vibración al 100% y golpe
 * - Cámara PerspectiveCamera equilibrada (~57°) + transición suave a vista cenital 2D (90°)
 * - Raycasting exacto sobre el plano y = 0 para apuntar con mouse y touch
 * - Efectos 3D: ondas/destellos metálicos, estela suave en tiros potentes, micro-vibración y confeti 3D
 */

import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { BOARD } from "./physics.js?v=12";

const S = 0.01; // Escala de mundo: 100 px lógicos = 1 unidad Three.js (tablero = 11.2 x 6.8)
const BOARD_W_3D = BOARD.W * S;
const BOARD_H_3D = BOARD.H * S;
const SLAB_THICKNESS = 0.36;
const FRAME_RISE = 0.085;
const NAIL_HEIGHT = 0.26;
const POST_HEIGHT = 0.29;
const NET_BACK_HEIGHT = 0.26;
const STRING_Y = 0.135;
const PADDLE_Y = 0.165;
const BALL_R = BOARD.BALL_RADIUS * S;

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

/**
 * Convierte coordenadas 2D de física a espacio visual del tablero.
 * Para el Jugador 2 online (isPlayer2 = true), aplica una rotación limpia de 180°
 * invirtiendo ambos ejes (x, y) para que siempre ataque hacia adelante como Azul.
 */
export function physicsToVisual(x, y, isPlayer2 = false) {
  if (!isPlayer2) return { x, y };
  return {
    x: BOARD.W - x,
    y: BOARD.H - y
  };
}

/**
 * Convierte coordenadas 2D visuales del tablero a espacio de física (inversa exacta de 180°).
 */
export function visualToPhysics(x, y, isPlayer2 = false) {
  if (!isPlayer2) return { x, y };
  return {
    x: BOARD.W - x,
    y: BOARD.H - y
  };
}

/**
 * Convierte un ángulo de disparo en espacio visual a espacio de física (invierte 180° para J2).
 */
export function visualAngleToPhysics(angle, isPlayer2 = false) {
  if (!isPlayer2) return angle;
  return Math.atan2(-Math.sin(angle), -Math.cos(angle));
}

/**
 * Convierte un ángulo de física a espacio visual (invierte 180° para J2).
 */
export function physicsAngleToVisual(angle, isPlayer2 = false) {
  if (!isPlayer2) return angle;
  return Math.atan2(-Math.sin(angle), -Math.cos(angle));
}

function toWorldX(vx) {
  return (vx - BOARD.CENTER_X) * S;
}

function toWorldZ(vy) {
  return (vy - BOARD.CENTER_Y) * S;
}

function worldToVisual(wx, wz) {
  return {
    x: wx / S + BOARD.CENTER_X,
    y: wz / S + BOARD.CENTER_Y
  };
}

export class BoardRenderer {
  constructor(canvas, world) {
    this.canvas = canvas;
    this.world = world;

    this.viewMode = "3d"; // '3d' | '2d'
    this.orientation = "landscape"; // 'landscape' | 'portrait'
    this.flipPerspective = false; // true cuando es Jugador 2 online (rotación visual 180°)

    this.stageW = 900;
    this.stageH = 600;

    // Estado suave de cámara (transición fluida 3D <-> 2D)
    this.camElevation = THREE.MathUtils.degToRad(57);
    this.targetElevation = THREE.MathUtils.degToRad(57);
    this.camDist = 13.5;
    this.targetCamDist = 13.5;
    this.camFocusOffset = 0;
    this.targetFocusOffset = 0;

    // Raycaster y plano de la cancha (y = 0)
    this.raycaster = new THREE.Raycaster();
    this.boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this._ndc = new THREE.Vector2();
    this._hitPoint = new THREE.Vector3();
    this._projVec = new THREE.Vector3();
    this._rollAxis = new THREE.Vector3();
    this._rollQuat = new THREE.Quaternion();

    // Control de estado dinámico (en espacio visual para rodamiento consistente)
    this.lastVisBallX = BOARD.CENTER_X;
    this.lastVisBallY = BOARD.CENTER_Y;
    this.currentMarbleStyle = null;
    this.builtFormation = null;

    // Efectos 3D ("Juice")
    this.particles = [];
    this.impactRings = [];
    this.ballTrail = [];
    this.confetti = [];
    this.shakeTime = 0;
    this.shakeDuration = 0.36;
    this.shakeAmp = 0;

    // Inicializar Three.js
    this._initRenderer();
    this._initSceneAndLighting();
    this._initMaterialsAndTextures();
    this._buildTableAndBoard();
    this._buildPerimeterAndGoals();
    this._buildNails();
    this._buildBall();
    this._buildPaddle();
    this._buildAimVisuals();
    this._buildEffectPools();
  }

  /* ==================== INICIALIZACIÓN DE THREE.JS ==================== */

  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      powerPreference: "high-performance"
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
  }

  _initSceneAndLighting() {
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(35, 1.5, 0.2, 80);
    this.scene.add(this.camera);

    // Entorno fotorrealista oficial RoomEnvironment para reflejos metálicos y de vidrio reales
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
    roomEnv.dispose();
    pmrem.dispose();

    // Luz hemisférica reducida para aumentar el contraste y dar sombras profundas sobre la madera
    this.hemiLight = new THREE.HemisphereLight(0xfff1dc, 0x1b120a, 0.34);
    this.scene.add(this.hemiLight);

    // Luz direccional cálida principal desde arriba a la izquierda (sombras oscuras y definidas)
    this.mainLight = new THREE.DirectionalLight(0xffefd0, 2.35);
    this.mainLight.position.set(-4.4, 9.8, -3.2);
    this.mainLight.castShadow = true;
    this.mainLight.shadow.mapSize.width = 2048;
    this.mainLight.shadow.mapSize.height = 2048;
    this.mainLight.shadow.camera.near = 2;
    this.mainLight.shadow.camera.far = 24;
    const d = 6.2;
    this.mainLight.shadow.camera.left = -d;
    this.mainLight.shadow.camera.right = d;
    this.mainLight.shadow.camera.top = d;
    this.mainLight.shadow.camera.bottom = -d;
    this.mainLight.shadow.bias = -0.00035;
    this.mainLight.shadow.normalBias = 0.014;
    this.scene.add(this.mainLight);

    // Luz de borde muy sutil para recortar el brillo cromado sin lavar las sombras
    this.rimLight = new THREE.DirectionalLight(0xd6e8ff, 0.22);
    this.rimLight.position.set(5.2, 5.4, 4.6);
    this.scene.add(this.rimLight);
  }

  /**
   * Mantiene la luz principal cálida entrando desde arriba a la izquierda según la orientación,
   * proyectando sombras nítidas y naturales hacia abajo-derecha en cualquier dispositivo.
   */
  _updateLightForOrientation() {
    if (!this.mainLight) return;
    if (this.orientation === "portrait") {
      // +X es arriba, -Z es izquierda -> luz arriba-izquierda = (+X, +Y, -Z)
      this.mainLight.position.set(4.2, 9.8, -3.8);
      this.rimLight.position.set(-4.8, 5.2, 4.6);
    } else {
      // -Z es arriba, -X es izquierda -> luz arriba-izquierda = (-X, +Y, -Z)
      this.mainLight.position.set(-4.4, 9.8, -3.2);
      this.rimLight.position.set(5.2, 5.4, 4.6);
    }
  }

  _initMaterialsAndTextures() {
    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    // Superficie de mesa oscura cálida y mate (nogal oscuro / pizarra cálida con grano fino y viñeta, sin ondas)
    this.tableMatteBundle = this._createMatteTableBundle(1024, 1024, 101);
    this.tableMatteBundle.map.anisotropy = maxAniso;

    // Texturas orgánicas de madera barnizada con veta más fina y natural para el marco y la paletita
    this.frameWoodBundle = this._createOrganicWoodBundle(
      512,
      256,
      { base: [156, 102, 54], dark: [98, 58, 25], light: [196, 138, 82], knots: 1, warpScale: 0.55 },
      202,
      1.35
    );
    this.frameWoodBundle.map.anisotropy = maxAniso;

    this.paddleWoodBundle = this._createOrganicWoodBundle(
      256,
      128,
      { base: [216, 178, 124], dark: [162, 118, 68], light: [242, 214, 166], knots: 1, warpScale: 0.6 },
      303,
      1
    );
    this.paddleWoodBundle.map.anisotropy = maxAniso;

    // Textura HD de la cancha verde oliva profundo pintado a mano + marcas de desgaste y tiza nítida
    this.texPitch = this._createPitchTexture();
    this.texPitch.anisotropy = maxAniso;

    // Textura de malla blanca de los arcos
    this.texNet = this._createNetTexture();
    this.texNet.wrapS = THREE.RepeatWrapping;
    this.texNet.wrapT = THREE.RepeatWrapping;

    // Materiales metálicos realistas potenciados por RoomEnvironment
    this.matMetalNail = new THREE.MeshStandardMaterial({
      color: 0xeaf0f6,
      metalness: 0.94,
      roughness: 0.16,
      envMapIntensity: 1.45
    });

    this.matMetalShaft = new THREE.MeshStandardMaterial({
      color: 0xd0d8e0,
      metalness: 0.9,
      roughness: 0.24,
      envMapIntensity: 1.3
    });

    this.matBrassScrew = new THREE.MeshStandardMaterial({
      color: 0xe2bc6a,
      metalness: 0.9,
      roughness: 0.2,
      envMapIntensity: 1.4
    });

    this.matTeamBlue = new THREE.MeshStandardMaterial({
      color: 0x1e6ec4,
      roughness: 0.34,
      metalness: 0.16,
      envMapIntensity: 1.0
    });

    this.matTeamRed = new THREE.MeshStandardMaterial({
      color: 0xd4382a,
      roughness: 0.34,
      metalness: 0.16,
      envMapIntensity: 1.0
    });

    this.matString = new THREE.MeshStandardMaterial({
      color: 0xfaf6ec,
      roughness: 0.68,
      metalness: 0.02
    });

    this.matNetMesh = new THREE.MeshStandardMaterial({
      map: this.texNet,
      alphaMap: this.texNet,
      transparent: true,
      opacity: 0.86,
      side: THREE.DoubleSide,
      roughness: 0.78,
      depthWrite: false
    });

    // 4 materiales de polca con reflejos reales del entorno (Marfil brillante por defecto: máximo contraste)
    this.marbleMaterials = {
      "ivory-white": new THREE.MeshPhysicalMaterial({
        color: 0xfffdf8,
        map: this._createMarbleSwirlTexture("ivory"),
        roughness: 0.07,
        metalness: 0.04,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        envMapIntensity: 1.65
      }),
      "glass-blue": new THREE.MeshPhysicalMaterial({
        color: 0x2f8cf0,
        map: this._createMarbleSwirlTexture("blue"),
        roughness: 0.05,
        metalness: 0.08,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        envMapIntensity: 1.75,
        transparent: true,
        opacity: 0.93
      }),
      "chrome-steel": new THREE.MeshStandardMaterial({
        color: 0xf4f8fc,
        metalness: 1.0,
        roughness: 0.04,
        envMapIntensity: 1.55
      }),
      "classic-marble": new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: this._createMarbleSwirlTexture("classic"),
        roughness: 0.07,
        metalness: 0.04,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        envMapIntensity: 1.55
      })
    };
  }

  /**
   * Genera una superficie de mesa sobria, oscura, cálida y mate (nogal muy oscuro / pizarra cálida)
   * con grano mineral/orgánico muy fino y viñeta suave centrada en la cancha, sin vetas onduladas.
   */
  _createMatteTableBundle(w, h, seed) {
    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = w;
    colorCanvas.height = h;
    const cctx = colorCanvas.getContext("2d");

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = w;
    bumpCanvas.height = h;
    const bctx = bumpCanvas.getContext("2d");

    const rand = mulberry32(seed);
    const cImg = cctx.createImageData(w, h);
    const bImg = bctx.createImageData(w, h);
    const cd = cImg.data;
    const bd = bImg.data;

    const cx = w * 0.5;
    const cy = h * 0.5;
    const maxR = Math.hypot(cx, cy);

    for (let y = 0; y < h; y++) {
      const dy = y - cy;
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        const rNorm = Math.min(1, Math.hypot(dx, dy) / maxR);
        // Viñeta suave: centro cálido nogal/pizarra (#2d221b) hacia bordes muy oscuros (#110d0a)
        const vig = Math.pow(1 - rNorm, 1.45);

        // Grano muy fino y uniforme (sin bandas ni ondas)
        const grain = (rand() - 0.5) * 9.5;
        const micro = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1 + 1) % 1;
        const speckle = (micro - 0.5) * 5.0;

        const baseR = 17 + vig * 27 + grain + speckle;
        const baseG = 13 + vig * 20 + grain * 0.88 + speckle * 0.85;
        const baseB = 10 + vig * 15 + grain * 0.78 + speckle * 0.75;

        const idx = (y * w + x) * 4;
        cd[idx] = Math.max(0, Math.min(255, baseR));
        cd[idx + 1] = Math.max(0, Math.min(255, baseG));
        cd[idx + 2] = Math.max(0, Math.min(255, baseB));
        cd[idx + 3] = 255;

        const bVal = Math.max(0, Math.min(255, Math.round(128 + grain * 3.2 + speckle * 2.4)));
        bd[idx] = bVal;
        bd[idx + 1] = bVal;
        bd[idx + 2] = bVal;
        bd[idx + 3] = 255;
      }
    }

    cctx.putImageData(cImg, 0, 0);
    bctx.putImageData(bImg, 0, 0);

    const map = new THREE.CanvasTexture(colorCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.ClampToEdgeWrapping;
    map.wrapT = THREE.ClampToEdgeWrapping;

    const bumpMap = new THREE.CanvasTexture(bumpCanvas);
    bumpMap.wrapS = THREE.ClampToEdgeWrapping;
    bumpMap.wrapT = THREE.ClampToEdgeWrapping;

    return { map, bumpMap };
  }

  /**
   * Genera un juego orgánico de texturas de madera barnizada (color, relieve bumpMap y roughnessMap)
   * con vetas sinuosas, anillos y nudos sutiles (sin rayas uniformes).
   */
  _createOrganicWoodBundle(w, h, palette, seed, repeatFactor = 1) {
    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = w;
    colorCanvas.height = h;
    const cctx = colorCanvas.getContext("2d");

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = w;
    bumpCanvas.height = h;
    const bctx = bumpCanvas.getContext("2d");

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = w;
    roughCanvas.height = h;
    const rctx = roughCanvas.getContext("2d");

    const rand = mulberry32(seed);
    const knots = [];
    for (let k = 0; k < (palette.knots || 2); k++) {
      knots.push({
        x: rand() * w,
        y: rand() * h,
        r: 18 + rand() * 34,
        str: 8 + rand() * 14
      });
    }

    const cImg = cctx.createImageData(w, h);
    const bImg = bctx.createImageData(w, h);
    const rImg = rctx.createImageData(w, h);
    const cd = cImg.data;
    const bd = bImg.data;
    const rd = rImg.data;

    const p1 = rand() * 10;
    const p2 = rand() * 10;
    const p3 = rand() * 10;

    const warpScale = palette.warpScale !== undefined ? palette.warpScale : 1;

    for (let y = 0; y < h; y++) {
      const ny = y / h;
      for (let x = 0; x < w; x++) {
        const nx = x / w;

        // Deformación orgánica de las vetas (sinuosidad controlada + nudos sutiles)
        let warp =
          (Math.sin(nx * Math.PI * 2 + p1) * 0.055 +
            Math.sin(nx * Math.PI * 6 + ny * 3.1 + p2) * 0.022 +
            Math.cos(nx * Math.PI * 10 - ny * 5.2 + p3) * 0.008) *
          warpScale;

        for (let k = 0; k < knots.length; k++) {
          const kn = knots[k];
          const dx = x - kn.x;
          const dy = (y - kn.y) * 2.2;
          const dist = Math.hypot(dx, dy);
          if (dist < kn.r * 2.4) {
            const falloff = Math.exp(-(dist * dist) / (kn.r * kn.r * 1.4));
            warp += (falloff * kn.str) / h;
          }
        }

        // Anillos principales de veta + fibras finas longitudinales
        const ringCoord = (ny + warp) * 18.0;
        const ringWave = 0.5 + 0.5 * Math.sin(ringCoord * Math.PI * 2);
        const sharpRing = Math.pow(ringWave, 1.7);
        const fineFiber =
          0.5 +
          0.5 *
            Math.sin((ny + warp * 0.6) * 140 + Math.sin(nx * 24 + p2) * 1.8) *
            Math.cos(nx * 40 + ny * 12);
        const grainNoise = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1 + 1) % 1;

        const blend = sharpRing * 0.65 + fineFiber * 0.25 + grainNoise * 0.1;

        // Mezcla cálida entre tono oscuro, base y brillo de madera barnizada
        let r, g, b;
        if (blend < 0.5) {
          const t = blend * 2;
          r = palette.dark[0] + (palette.base[0] - palette.dark[0]) * t;
          g = palette.dark[1] + (palette.base[1] - palette.dark[1]) * t;
          b = palette.dark[2] + (palette.base[2] - palette.dark[2]) * t;
        } else {
          const t = (blend - 0.5) * 2;
          r = palette.base[0] + (palette.light[0] - palette.base[0]) * t;
          g = palette.base[1] + (palette.light[1] - palette.base[1]) * t;
          b = palette.base[2] + (palette.light[2] - palette.base[2]) * t;
        }

        const idx = (y * w + x) * 4;
        cd[idx] = Math.max(0, Math.min(255, r));
        cd[idx + 1] = Math.max(0, Math.min(255, g));
        cd[idx + 2] = Math.max(0, Math.min(255, b));
        cd[idx + 3] = 255;

        // Relieve (bumpMap): surcos finos más oscuros en los poros de la veta
        const bumpVal = Math.max(0, Math.min(255, Math.round(110 + fineFiber * 95 + sharpRing * 40)));
        bd[idx] = bumpVal;
        bd[idx + 1] = bumpVal;
        bd[idx + 2] = bumpVal;
        bd[idx + 3] = 255;

        // Rugosidad de barniz (roughnessMap): vetas lisas más satinadas (~95), poros más mates (~175)
        const roughVal = Math.max(0, Math.min(255, Math.round(172 - sharpRing * 56 - fineFiber * 24)));
        rd[idx] = roughVal;
        rd[idx + 1] = roughVal;
        rd[idx + 2] = roughVal;
        rd[idx + 3] = 255;
      }
    }

    cctx.putImageData(cImg, 0, 0);
    bctx.putImageData(bImg, 0, 0);
    rctx.putImageData(rImg, 0, 0);

    const wrap = (tex, isColor) => {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(repeatFactor, repeatFactor);
      if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    };

    return {
      map: wrap(new THREE.CanvasTexture(colorCanvas), true),
      bumpMap: wrap(new THREE.CanvasTexture(bumpCanvas), false),
      roughnessMap: wrap(new THREE.CanvasTexture(roughCanvas), false)
    };
  }

  _createPitchTexture() {
    const scale = 1.8;
    const w = Math.round(BOARD.W * scale);
    const h = Math.round(BOARD.H * scale);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.scale(scale, scale);

    const rand = mulberry32(19780421);

    // Verde oliva profundo y saturado (alto contraste contra clavos metálicos, tiza y polca)
    const oliveGrad = ctx.createRadialGradient(
      BOARD.CENTER_X - 50,
      BOARD.CENTER_Y - 40,
      40,
      BOARD.CENTER_X,
      BOARD.CENTER_Y,
      620
    );
    oliveGrad.addColorStop(0, "#4d6e34");
    oliveGrad.addColorStop(0.55, "#3d5a28");
    oliveGrad.addColorStop(1, "#2c441c");
    ctx.fillStyle = oliveGrad;
    ctx.fillRect(0, 0, BOARD.W, BOARD.H);

    // Pinceladas artesanales con riqueza tonal
    for (let i = 0; i < 280; i++) {
      const x = rand() * BOARD.W;
      const y = rand() * BOARD.H;
      const pw = 45 + rand() * 145;
      const ph = 4 + rand() * 14;
      ctx.fillStyle =
        rand() > 0.48
          ? `rgba(116, 152, 74, ${0.032 + rand() * 0.036})`
          : `rgba(18, 30, 10, ${0.035 + rand() * 0.04})`;
      ctx.fillRect(x, y, pw, ph);
    }

    // Vetas finas de la madera asomando bajo la pintura mate
    for (let i = 0; i < 170; i++) {
      const y = rand() * BOARD.H;
      ctx.strokeStyle = `rgba(16, 26, 9, ${0.055 + rand() * 0.06})`;
      ctx.lineWidth = 0.7 + rand() * 1.4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      for (let x = 60; x <= BOARD.W; x += 60) {
        ctx.lineTo(x, y + (rand() - 0.5) * 3.5);
      }
      ctx.stroke();
    }

    // Sutiles marcas de desgaste artesanal por uso (en el círculo central y frente a los arcos)
    const wearSpots = [
      [BOARD.CENTER_X, BOARD.CENTER_Y, 85, 0.075],
      [BOARD.FIELD_X + 75, BOARD.CENTER_Y, 72, 0.065],
      [BOARD.FIELD_RIGHT - 75, BOARD.CENTER_Y, 72, 0.065]
    ];
    for (const [wx, wy, wr, alpha] of wearSpots) {
      const wg = ctx.createRadialGradient(wx, wy, 4, wx, wy, wr);
      wg.addColorStop(0, `rgba(196, 178, 134, ${alpha})`);
      wg.addColorStop(0.6, `rgba(160, 150, 112, ${alpha * 0.45})`);
      wg.addColorStop(1, "rgba(160, 150, 112, 0)");
      ctx.fillStyle = wg;
      ctx.beginPath();
      ctx.arc(wx, wy, wr, 0, Math.PI * 2);
      ctx.fill();
    }

    // Finas rayitas y polvo sutil de tiza por uso de la polca
    for (let i = 0; i < 1800; i++) {
      const gx = rand() * BOARD.W;
      const gy = rand() * BOARD.H;
      ctx.fillStyle = rand() > 0.52 ? "rgba(255,250,235,0.038)" : "rgba(12,18,8,0.05)";
      ctx.fillRect(gx, gy, 1.5, 1.5);
    }

    // Suelo oscurecido dentro de los arcos
    ctx.fillStyle = "rgba(15, 24, 9, 0.48)";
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

    // Líneas blancas de tiza más marcadas y legibles en pantallas pequeñas
    this._drawFieldChalkMarkings(ctx, rand);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _createNetTexture() {
    const s = 128;
    const c = document.createElement("canvas");
    c.width = s;
    c.height = s;
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, s, s);

    ctx.strokeStyle = "#f7f3e8";
    ctx.lineWidth = 4.5;
    const step = 32;
    for (let i = -s; i <= s * 2; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + s, s);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(i, s);
      ctx.lineTo(i + s, 0);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _createMarbleSwirlTexture(kind) {
    const w = 256;
    const h = 128;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");

    if (kind === "ivory") {
      // Blanco marfil perlado brillante con sutiles vetas alabastro para percibir el rodamiento 3D
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#f2ead8");
      g.addColorStop(0.28, "#fffdf8");
      g.addColorStop(0.56, "#faf4e6");
      g.addColorStop(0.82, "#fffcf5");
      g.addColorStop(1, "#ebe0c8");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      // Vetas nacaradas muy sutiles (dan sensación táctil de bola de marfil/billar al girar)
      ctx.strokeStyle = "rgba(218, 202, 174, 0.36)";
      ctx.lineWidth = 7;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = h * 0.44 + Math.sin((x / w) * Math.PI * 2) * 18;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
      ctx.lineWidth = 5;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = h * 0.6 + Math.cos((x / w) * Math.PI * 2) * 15;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Pequeño punto nacarado dorado muy discreto para resaltar el giro
      ctx.fillStyle = "rgba(196, 172, 128, 0.32)";
      ctx.beginPath();
      ctx.arc(w * 0.35, h * 0.48, 9, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === "blue") {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#143e70");
      g.addColorStop(0.45, "#2b7fd1");
      g.addColorStop(0.6, "#6cc4ff");
      g.addColorStop(1, "#12345e");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = "rgba(198, 238, 255, 0.55)";
      ctx.lineWidth = 10;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = h * 0.5 + Math.sin((x / w) * Math.PI * 4) * 28;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#d7efeb");
      g.addColorStop(0.5, "#f2faf8");
      g.addColorStop(1, "#9cc8c2");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      const ribbons = [
        { color: "#cc422d", off: -16, w: 14 },
        { color: "#eab03c", off: 0, w: 12 },
        { color: "#2c8a5a", off: 14, w: 11 },
        { color: "#ffffff", off: -5, w: 6 }
      ];
      for (const rib of ribbons) {
        ctx.strokeStyle = rib.color;
        ctx.lineWidth = rib.w;
        ctx.beginPath();
        for (let x = 0; x <= w; x += 8) {
          const y = h * 0.5 + rib.off + Math.sin((x / w) * Math.PI * 2) * 24;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _drawFieldChalkMarkings(ctx, rand) {
    const fx = BOARD.FIELD_X;
    const fy = BOARD.FIELD_Y;
    const fr = BOARD.FIELD_RIGHT;
    const fb = BOARD.FIELD_BOTTOM;
    const cx = BOARD.CENTER_X;
    const cy = BOARD.CENTER_Y;

    this._drawChalkLine(ctx, fx, fy, fr, fy, rand, 3.8);
    this._drawChalkLine(ctx, fx, fb, fr, fb, rand, 3.8);
    this._drawChalkLine(ctx, fx, fy, fx, fb, rand, 3.8);
    this._drawChalkLine(ctx, fr, fy, fr, fb, rand, 3.8);

    this._drawChalkLine(ctx, cx, fy + 2, cx, fb - 2, rand, 3.5);
    this._drawChalkArc(ctx, cx, cy, 68, 0, Math.PI * 2, rand, 3.5);
    this._drawChalkSpot(ctx, cx, cy, 6.6, rand);

    const penW = 136;
    const penHalfH = 148;
    this._drawChalkLine(ctx, fx, cy - penHalfH, fx + penW, cy - penHalfH, rand, 3.3);
    this._drawChalkLine(ctx, fx + penW, cy - penHalfH, fx + penW, cy + penHalfH, rand, 3.3);
    this._drawChalkLine(ctx, fx + penW, cy + penHalfH, fx, cy + penHalfH, rand, 3.3);

    this._drawChalkLine(ctx, fr, cy - penHalfH, fr - penW, cy - penHalfH, rand, 3.3);
    this._drawChalkLine(ctx, fr - penW, cy - penHalfH, fr - penW, cy + penHalfH, rand, 3.3);
    this._drawChalkLine(ctx, fr - penW, cy + penHalfH, fr, cy + penHalfH, rand, 3.3);

    const goalBoxW = 52;
    const goalBoxHalfH = 86;
    this._drawChalkLine(ctx, fx, cy - goalBoxHalfH, fx + goalBoxW, cy - goalBoxHalfH, rand, 3.0);
    this._drawChalkLine(ctx, fx + goalBoxW, cy - goalBoxHalfH, fx + goalBoxW, cy + goalBoxHalfH, rand, 3.0);
    this._drawChalkLine(ctx, fx + goalBoxW, cy + goalBoxHalfH, fx, cy + goalBoxHalfH, rand, 3.0);

    this._drawChalkLine(ctx, fr, cy - goalBoxHalfH, fr - goalBoxW, cy - goalBoxHalfH, rand, 3.0);
    this._drawChalkLine(ctx, fr - goalBoxW, cy - goalBoxHalfH, fr - goalBoxW, cy + goalBoxHalfH, rand, 3.0);
    this._drawChalkLine(ctx, fr - goalBoxW, cy + goalBoxHalfH, fr, cy + goalBoxHalfH, rand, 3.0);

    this._drawChalkSpot(ctx, fx + 96, cy, 5.0, rand);
    this._drawChalkSpot(ctx, fr - 96, cy, 5.0, rand);
    this._drawChalkArc(ctx, fx + 96, cy, 56, -0.78, 0.78, rand, 3.1);
    this._drawChalkArc(ctx, fr - 96, cy, 56, Math.PI - 0.78, Math.PI + 0.78, rand, 3.1);

    this._drawChalkArc(ctx, fx, fy, 18, 0, Math.PI / 2, rand, 2.8);
    this._drawChalkArc(ctx, fr, fy, 18, Math.PI / 2, Math.PI, rand, 2.8);
    this._drawChalkArc(ctx, fx, fb, 18, -Math.PI / 2, 0, rand, 2.8);
    this._drawChalkArc(ctx, fr, fb, 18, Math.PI, Math.PI * 1.5, rand, 2.8);
  }

  _drawChalkLine(ctx, x1, y1, x2, y2, rand, baseWidth = 3.4) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(8, Math.floor(dist / 10));
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      ctx.strokeStyle = pass === 0 ? "rgba(255, 252, 244, 0.9)" : "rgba(255, 255, 250, 0.56)";
      ctx.lineWidth = pass === 0 ? baseWidth : baseWidth * 0.58;
      ctx.lineCap = "round";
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
  }

  _drawChalkArc(ctx, cx, cy, r, aStart, aEnd, rand, baseWidth = 3.2) {
    const arcLen = Math.abs(aEnd - aStart) * r;
    const steps = Math.max(12, Math.floor(arcLen / 8));
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      ctx.strokeStyle = pass === 0 ? "rgba(255, 252, 244, 0.88)" : "rgba(255, 255, 250, 0.52)";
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
    ctx.fillStyle = "rgba(255, 253, 246, 0.94)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = "rgba(255, 253, 246, 0.35)";
      ctx.beginPath();
      ctx.arc(cx + (rand() - 0.5) * 2.4, cy + (rand() - 0.5) * 2.4, r * 0.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /* ==================== CONSTRUCCIÓN DE MESA, TABLERO, CLAVOS Y ARCOS ==================== */

  /**
   * Construye un listón de madera 3D con bordes suavemente biselados y redondeados,
   * orientado siempre con su largo sobre el eje X local para que la veta corra longitudinalmente
   * en todas sus caras (al rotar 90° en Y los listones laterales/horizontales conservan su veta alineada).
   */
  _createBeveledRailGeometry(length, width, height) {
    const bevelSize = 0.022;
    const bevelThick = 0.016;
    const cornerR = 0.028;

    const innerL = Math.max(0.06, length - bevelSize * 2);
    const innerW = Math.max(0.06, width - bevelSize * 2);
    const hl = innerL * 0.5;
    const hw = innerW * 0.5;
    const r = Math.min(cornerR, hl * 0.45, hw * 0.45);

    const shape = new THREE.Shape();
    shape.moveTo(-hl + r, -hw);
    shape.lineTo(hl - r, -hw);
    shape.quadraticCurveTo(hl, -hw, hl, -hw + r);
    shape.lineTo(hl, hw - r);
    shape.quadraticCurveTo(hl, hw, hl - r, hw);
    shape.lineTo(-hl + r, hw);
    shape.quadraticCurveTo(-hl, hw, -hl, hw - r);
    shape.lineTo(-hl, -hw + r);
    shape.quadraticCurveTo(-hl, -hw, -hl + r, -hw);

    const extrudeDepth = Math.max(0.015, height - bevelThick * 2);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: extrudeDepth,
      bevelEnabled: true,
      bevelSize,
      bevelThickness: bevelThick,
      bevelSegments: 3,
      curveSegments: 6
    });

    // Normalizar UVs generadas en unidades de mundo para que la veta corra natural a lo largo del listón
    const uvAttr = geo.attributes.uv;
    for (let i = 0; i < uvAttr.count; i++) {
      uvAttr.setXY(i, uvAttr.getX(i) * 0.22, uvAttr.getY(i) * 0.78);
    }
    uvAttr.needsUpdate = true;

    // Acostar el listón en el plano XZ con base apoyada en y = 0 y tope en y = height
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, bevelThick, 0);
    return geo;
  }

  _buildTableAndBoard() {
    // 1. Mesa oscura cálida y mate con grano fino y viñeta centrada (sin ondas tipo chocolate)
    const tableMat = new THREE.MeshStandardMaterial({
      map: this.tableMatteBundle.map,
      bumpMap: this.tableMatteBundle.bumpMap,
      bumpScale: 0.006,
      roughness: 0.93,
      metalness: 0.02,
      envMapIntensity: 0.24
    });
    const tableMesh = new THREE.Mesh(new THREE.PlaneGeometry(36, 36), tableMat);
    tableMesh.rotation.x = -Math.PI / 2;
    tableMesh.position.y = -SLAB_THICKNESS - 0.004;
    tableMesh.receiveShadow = true;
    this.scene.add(tableMesh);

    // 2. Cuerpo sólido grueso del tablero de madera barnizada
    const woodMat = new THREE.MeshStandardMaterial({
      map: this.frameWoodBundle.map,
      bumpMap: this.frameWoodBundle.bumpMap,
      bumpScale: 0.016,
      roughnessMap: this.frameWoodBundle.roughnessMap,
      roughness: 0.62,
      metalness: 0.05,
      envMapIntensity: 0.85
    });
    const slabMesh = new THREE.Mesh(
      new THREE.BoxGeometry(BOARD_W_3D, SLAB_THICKNESS, BOARD_H_3D),
      woodMat
    );
    slabMesh.position.y = -SLAB_THICKNESS * 0.5;
    slabMesh.castShadow = true;
    slabMesh.receiveShadow = true;
    this.scene.add(slabMesh);

    // 3. Superficie pintada verde oliva profundo con tiza y sutil relieve de madera
    const railThickX = 0.36;
    const railThickZ = 0.38;
    const innerH = BOARD_H_3D - railThickZ * 2;

    const pitchMat = new THREE.MeshStandardMaterial({
      map: this.texPitch,
      bumpMap: this.frameWoodBundle.bumpMap,
      bumpScale: 0.006,
      roughness: 0.82,
      metalness: 0.02,
      envMapIntensity: 0.45
    });
    const pitchMesh = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_W_3D, BOARD_H_3D), pitchMat);
    pitchMesh.rotation.x = -Math.PI / 2;
    pitchMesh.position.y = 0.002;
    pitchMesh.receiveShadow = true;
    this.scene.add(pitchMesh);

    // 4. Marco de madera elevado con bordes suavemente biselados y veta alineada en los 4 listones
    const railMat = new THREE.MeshStandardMaterial({
      map: this.frameWoodBundle.map,
      bumpMap: this.frameWoodBundle.bumpMap,
      bumpScale: 0.018,
      roughnessMap: this.frameWoodBundle.roughnessMap,
      roughness: 0.54,
      metalness: 0.06,
      envMapIntensity: 0.98
    });

    const addBeveledRail = (length, width, x, z, rotY = 0) => {
      const geo = this._createBeveledRailGeometry(length, width, FRAME_RISE);
      const m = new THREE.Mesh(geo, railMat);
      m.position.set(x, 0, z);
      m.rotation.y = rotY;
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);
    };

    // Listones a lo largo del eje X (laterales en vertical, superior/inferior en horizontal)
    addBeveledRail(BOARD_W_3D + 0.04, railThickZ, 0, -(BOARD_H_3D - railThickZ) * 0.5, 0);
    addBeveledRail(BOARD_W_3D + 0.04, railThickZ, 0, (BOARD_H_3D - railThickZ) * 0.5, 0);
    // Listones a lo largo del eje Z (superior/inferior en vertical, laterales en horizontal) — rotados 90° para alinear la veta
    addBeveledRail(innerH + 0.03, railThickX, -(BOARD_W_3D - railThickX) * 0.5, 0, Math.PI / 2);
    addBeveledRail(innerH + 0.03, railThickX, (BOARD_W_3D - railThickX) * 0.5, 0, Math.PI / 2);

    // 5. 4 tornillos metálicos de latón en las esquinas del marco
    const screwGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.016, 16);
    const slotGeo = new THREE.BoxGeometry(0.095, 0.006, 0.014);
    const slotMat = new THREE.MeshStandardMaterial({ color: 0x3b2810, roughness: 0.9 });

    const cornerX = (BOARD_W_3D - railThickX) * 0.5;
    const cornerZ = (BOARD_H_3D - railThickZ) * 0.5;
    const corners = [
      [-cornerX, -cornerZ],
      [cornerX, -cornerZ],
      [-cornerX, cornerZ],
      [cornerX, cornerZ]
    ];
    for (const [cx, cz] of corners) {
      const screw = new THREE.Mesh(screwGeo, this.matBrassScrew);
      screw.position.set(cx, FRAME_RISE + 0.008, cz);
      screw.castShadow = true;
      this.scene.add(screw);

      const slot = new THREE.Mesh(slotGeo, slotMat);
      slot.position.set(cx, FRAME_RISE + 0.017, cz);
      slot.rotation.y = 0.45;
      this.scene.add(slot);
    }
  }

  _buildPerimeterAndGoals() {
    this.goalPostRings = [];

    // 1. Postes perimetrales (cabezas ~10% más nítidas en móvil)
    const shaftGeo = new THREE.CylinderGeometry(0.04, 0.044, POST_HEIGHT, 12);
    const headGeo = new THREE.CylinderGeometry(0.106, 0.102, 0.032, 18);
    const wrapGeo = new THREE.TorusGeometry(0.052, 0.015, 8, 16);
    const ringGeo = new THREE.CylinderGeometry(0.126, 0.132, 0.02, 18);

    for (const p of this.world.posts) {
      const grp = new THREE.Group();
      grp.position.set(toWorldX(p.x), 0, toWorldZ(p.y));

      const shaft = new THREE.Mesh(shaftGeo, this.matMetalShaft);
      shaft.position.y = POST_HEIGHT * 0.5;
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      grp.add(shaft);

      const head = new THREE.Mesh(headGeo, this.matMetalNail);
      head.position.y = POST_HEIGHT;
      head.castShadow = true;
      grp.add(head);

      const wrap = new THREE.Mesh(wrapGeo, this.matString);
      wrap.rotation.x = Math.PI / 2;
      wrap.position.y = STRING_Y;
      grp.add(wrap);

      if (p.isGoalPost) {
        const ring = new THREE.Mesh(ringGeo, p.goalSide === 1 ? this.matTeamBlue : this.matTeamRed);
        ring.position.y = 0.01;
        ring.receiveShadow = true;
        grp.add(ring);
        this.goalPostRings.push({ mesh: ring, goalSide: p.goalSide });
      }

      this.scene.add(grp);
    }

    // 2. Postes traseros de los arcos + travesaños superiores
    const backShaftGeo = new THREE.CylinderGeometry(0.028, 0.032, NET_BACK_HEIGHT, 10);
    const backHeadGeo = new THREE.CylinderGeometry(0.068, 0.065, 0.022, 14);
    for (const np of this.world.netPosts) {
      const grp = new THREE.Group();
      grp.position.set(toWorldX(np.x), 0, toWorldZ(np.y));

      const shaft = new THREE.Mesh(backShaftGeo, this.matMetalShaft);
      shaft.position.y = NET_BACK_HEIGHT * 0.5;
      shaft.castShadow = true;
      grp.add(shaft);

      const head = new THREE.Mesh(backHeadGeo, this.matMetalNail);
      head.position.y = NET_BACK_HEIGHT;
      head.castShadow = true;
      grp.add(head);

      this.scene.add(grp);
    }

    // Travesaños frontales de ambos arcos (conectan los 2 palos de cada arco arriba)
    const addBar = (x1, y1, z1, x2, y2, z2, r = 0.022, mat = this.matMetalNail) => {
      const v1 = new THREE.Vector3(x1, y1, z1);
      const v2 = new THREE.Vector3(x2, y2, z2);
      const len = v1.distanceTo(v2);
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), mat);
      bar.position.copy(v1).add(v2).multiplyScalar(0.5);
      bar.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        v2.clone().sub(v1).normalize()
      );
      bar.castShadow = true;
      this.scene.add(bar);
    };

    const lx = toWorldX(BOARD.FIELD_X);
    const rx = toWorldX(BOARD.FIELD_RIGHT);
    const gt = toWorldZ(BOARD.GOAL_TOP);
    const gb = toWorldZ(BOARD.GOAL_BOTTOM);
    addBar(lx, POST_HEIGHT - 0.015, gt, lx, POST_HEIGHT - 0.015, gb, 0.024, this.matMetalNail);
    addBar(rx, POST_HEIGHT - 0.015, gt, rx, POST_HEIGHT - 0.015, gb, 0.024, this.matMetalNail);

    // 3. Hilos elásticos perimetrales 3D (mallas tubulares dinámicas deformables al vibrar)
    this.stringMeshes = [];
    for (const seg of this.world.strings) {
      const ribbon = this._createDynamicTubeRibbon(12, 0.018, this.matString);
      this._updateStringGeometry(ribbon, seg, seg, STRING_Y);
      this.scene.add(ribbon.mesh);
      this.stringMeshes.push({ seg, ribbon });
    }

    // 4. Paredes de malla blanca de los arcos (se ondulan al recibir gol)
    this.netWalls = [];
    for (const seg of this.world.netSegments) {
      const segsX = 8;
      const geo = new THREE.PlaneGeometry(1, NET_BACK_HEIGHT, segsX, 2);
      const mesh = new THREE.Mesh(geo, this.matNetMesh);
      mesh.castShadow = false;
      this.scene.add(mesh);

      // Borde superior de hilo en cada pared del arco
      const topCord = this._createDynamicTubeRibbon(8, 0.015, this.matString);
      this.scene.add(topCord.mesh);

      const entry = { seg, mesh, geo, segsX, topCord };
      this._updateNetWallGeometry(entry, seg);
      this.netWalls.push(entry);
    }
  }

  /**
   * Crea un tubo 3D deformable con `segments` tramos y 6 caras radiales para los hilos elásticos.
   */
  _createDynamicTubeRibbon(segments, radius, material) {
    const radial = 6;
    const vertCount = (segments + 1) * radial;
    const positions = new Float32Array(vertCount * 3);
    const indices = [];

    for (let i = 0; i < segments; i++) {
      for (let j = 0; j < radial; j++) {
        const nextJ = (j + 1) % radial;
        const a = i * radial + j;
        const b = (i + 1) * radial + j;
        const c = (i + 1) * radial + nextJ;
        const d = i * radial + nextJ;
        indices.push(a, b, d, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = true;

    return { mesh, geo, positions, segments, radial, radius, dirty: true };
  }

  _sampleVibratingLogical(seg, st, u) {
    const amp = st.vibAmp || 0;
    let d = 0;
    if (amp > 0.06) {
      const vibT = st.vibT !== undefined ? st.vibT : 0.5;
      const env = u <= vibT ? u / Math.max(0.05, vibT) : (1 - u) / Math.max(0.05, 1 - vibT);
      const smoothEnv = Math.sin(env * Math.PI * 0.5);
      d = Math.sin(st.vibPhase || 0) * amp * smoothEnv * (st.vibDir || 1);
    }
    return {
      x: seg.x1 + (seg.x2 - seg.x1) * u + seg.nx * d,
      y: seg.y1 + (seg.y2 - seg.y1) * u + seg.ny * d
    };
  }

  _updateStringGeometry(ribbon, seg, st, yHeight) {
    const { positions, segments, radial, radius, geo } = ribbon;
    const sign = this.flipPerspective ? -1 : 1;
    const nx = seg.nx * sign;
    const nz = seg.ny * sign;

    let ptr = 0;
    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      const lp = this._sampleVibratingLogical(seg, st, u);
      const vp = physicsToVisual(lp.x, lp.y, this.flipPerspective);
      const cx = toWorldX(vp.x);
      const cz = toWorldZ(vp.y);

      for (let j = 0; j < radial; j++) {
        const ang = (j / radial) * Math.PI * 2;
        const cosA = Math.cos(ang) * radius;
        const sinA = Math.sin(ang) * radius;
        positions[ptr++] = cx + nx * cosA;
        positions[ptr++] = yHeight + sinA;
        positions[ptr++] = cz + nz * cosA;
      }
    }

    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
    ribbon.dirty = false;
  }

  _updateNetWallGeometry(entry, st) {
    const { seg, geo, segsX, topCord } = entry;
    const pos = geo.attributes.position;
    const rows = 2;

    for (let r = 0; r <= rows; r++) {
      const yFrac = 1 - r / rows; // 1 = arriba, 0 = abajo
      const wy = yFrac * NET_BACK_HEIGHT + 0.005;
      for (let c = 0; c <= segsX; c++) {
        const u = c / segsX;
        const lp = this._sampleVibratingLogical(
          seg,
          { ...st, vibAmp: (st.vibAmp || 0) * (0.25 + 0.75 * yFrac) },
          u
        );
        const vp = physicsToVisual(lp.x, lp.y, this.flipPerspective);
        const idx = r * (segsX + 1) + c;
        pos.setXYZ(idx, toWorldX(vp.x), wy, toWorldZ(vp.y));
      }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();

    this._updateStringGeometry(topCord, seg, st, NET_BACK_HEIGHT);
  }

  _buildNails() {
    if (this.nailsGroup) {
      this.scene.remove(this.nailsGroup);
    }
    this.nailsGroup = new THREE.Group();
    this.nailRingEntries = [];

    // Cabezas de clavos ~13% más gruesas y definidas para máxima legibilidad en celular
    const shaftGeo = new THREE.CylinderGeometry(0.034, 0.038, NAIL_HEIGHT, 12);
    const headGeo = new THREE.CylinderGeometry(0.1, 0.095, 0.028, 20);
    const capGeo = new THREE.SphereGeometry(0.1, 18, 8, 0, Math.PI * 2, 0, Math.PI * 0.36);
    const ringGeo = new THREE.CylinderGeometry(0.118, 0.124, 0.02, 20);

    for (const n of this.world.nails) {
      const vp = physicsToVisual(n.x, n.y, this.flipPerspective);
      const grp = new THREE.Group();
      grp.position.set(toWorldX(vp.x), 0, toWorldZ(vp.y));

      // Aro pintado en la base (Azul = equipo local en nuestro arco, Rojo = rival)
      const ring = new THREE.Mesh(ringGeo, this._teamMaterial(n.team));
      ring.position.y = 0.01;
      ring.receiveShadow = true;
      grp.add(ring);
      this.nailRingEntries.push({ mesh: ring, grp, nail: n, team: n.team });

      // Vástago cilíndrico metálico
      const shaft = new THREE.Mesh(shaftGeo, this.matMetalShaft);
      shaft.position.y = NAIL_HEIGHT * 0.5;
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      grp.add(shaft);

      // Cabeza redonda metálica con brillo
      const head = new THREE.Mesh(headGeo, this.matMetalNail);
      head.position.y = NAIL_HEIGHT;
      head.castShadow = true;
      grp.add(head);

      const cap = new THREE.Mesh(capGeo, this.matMetalNail);
      cap.scale.y = 0.28;
      cap.position.y = NAIL_HEIGHT + 0.008;
      grp.add(cap);

      this.nailsGroup.add(grp);
    }

    this.scene.add(this.nailsGroup);
    this.builtFormation = this.world.formationKey;
  }

  _teamMaterial(team) {
    const isBlue = this.flipPerspective ? team === 2 : team === 1;
    return isBlue ? this.matTeamBlue : this.matTeamRed;
  }

  _refreshTeamColors() {
    if (this.nailRingEntries) {
      for (const item of this.nailRingEntries) {
        const vp = physicsToVisual(item.nail.x, item.nail.y, this.flipPerspective);
        item.grp.position.set(toWorldX(vp.x), 0, toWorldZ(vp.y));
        item.mesh.material = this._teamMaterial(item.team);
      }
    }
    // Como la cámara siempre mira desde el arco local (-X = Azul) hacia el arco rival (+X = Rojo),
    // los palos del arco en x = FIELD_X siempre son Azul y los de x = FIELD_RIGHT siempre son Rojo.
    if (this.goalPostRings) {
      for (const item of this.goalPostRings) {
        item.mesh.material = item.goalSide === 1 ? this.matTeamBlue : this.matTeamRed;
      }
    }
    if (this.stringMeshes) {
      for (const item of this.stringMeshes) {
        item.ribbon.dirty = true;
      }
    }
    if (this.netWalls) {
      for (const entry of this.netWalls) {
        entry.topCord.dirty = true;
      }
    }
  }

  _buildBall() {
    const geo = new THREE.SphereGeometry(BALL_R, 36, 26);
    this.ballMesh = new THREE.Mesh(geo, this.marbleMaterials["ivory-white"]);
    this.ballMesh.position.set(0, BALL_R, 0);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = true;
    this.scene.add(this.ballMesh);
    this.currentMarbleStyle = "ivory-white";
  }

  _buildPaddle() {
    // Paletita artesanal de madera 3D (extrusión de silueta redondeada)
    const shape = new THREE.Shape();
    const len = 0.78;
    const headHW = 0.145;
    const handleHW = 0.075;

    shape.moveTo(0, -headHW + 0.03);
    shape.quadraticCurveTo(0.025, 0, 0, headHW - 0.03);
    shape.quadraticCurveTo(-0.01, headHW, -0.05, headHW);
    shape.lineTo(-0.2, headHW - 0.015);
    shape.quadraticCurveTo(-0.29, handleHW + 0.01, -0.36, handleHW);
    shape.lineTo(-len + handleHW, handleHW);
    shape.absarc(-len + handleHW, 0, handleHW, Math.PI * 0.5, Math.PI * 1.5, false);
    shape.lineTo(-0.36, -handleHW);
    shape.quadraticCurveTo(-0.29, -handleHW - 0.01, -0.2, -(headHW - 0.015));
    shape.lineTo(-0.05, -headHW);
    shape.quadraticCurveTo(-0.01, -headHW, 0, -headHW + 0.03);

    const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.034,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.008,
      bevelThickness: 0.008
    });
    // Acostar la paletita horizontalmente (plano XZ)
    extrudeGeo.rotateX(Math.PI / 2);

    this.paddleMat = new THREE.MeshStandardMaterial({
      map: this.paddleWoodBundle.map,
      bumpMap: this.paddleWoodBundle.bumpMap,
      bumpScale: 0.012,
      roughnessMap: this.paddleWoodBundle.roughnessMap,
      roughness: 0.56,
      metalness: 0.05,
      envMapIntensity: 0.9,
      transparent: true,
      opacity: 1
    });

    this.paddleGroup = new THREE.Group();
    this.paddleMesh = new THREE.Mesh(extrudeGeo, this.paddleMat);
    this.paddleMesh.castShadow = true;
    this.paddleMesh.receiveShadow = true;
    this.paddleGroup.add(this.paddleMesh);

    // Banda decorativa en el mango (Azul para jugador local, Rojo para rival/IA)
    this.paddleBandMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.052, handleHW * 2 + 0.012),
      this.matTeamBlue
    );
    this.paddleBandMesh.position.set(-len + 0.17, -0.017, 0);
    this.paddleGroup.add(this.paddleBandMesh);

    this.paddleGroup.visible = false;
    this.scene.add(this.paddleGroup);
  }

  _buildAimVisuals() {
    // Pool de puntos de tiza sobre el plano de la cancha (y = 0.012)
    this.aimDotPool = [];
    const dotGeo = new THREE.CircleGeometry(0.028, 12);
    dotGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 65; i++) {
      const m = new THREE.Mesh(
        dotGeo,
        new THREE.MeshBasicMaterial({ color: 0xfffaf0, transparent: true, opacity: 0.85 })
      );
      m.visible = false;
      m.position.y = 0.014;
      this.scene.add(m);
      this.aimDotPool.push(m);
    }

    // Aro de punto de impacto previsto (Guía completa)
    const hitGeo = new THREE.RingGeometry(0.045, 0.068, 22);
    hitGeo.rotateX(-Math.PI / 2);
    this.aimHitRing = new THREE.Mesh(
      hitGeo,
      new THREE.MeshBasicMaterial({ color: 0xfffaf0, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
    );
    this.aimHitRing.position.y = 0.015;
    this.aimHitRing.visible = false;
    this.scene.add(this.aimHitRing);

    // Arco indicador discreto de potencia detrás de la polca
    this.powerArcGroup = new THREE.Group();
    this.powerArcDots = [];
    const pDotGeo = new THREE.CircleGeometry(0.022, 10);
    pDotGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 15; i++) {
      const m = new THREE.Mesh(
        pDotGeo,
        new THREE.MeshBasicMaterial({ color: 0xf4ead4, transparent: true, opacity: 0.85 })
      );
      m.position.y = 0.015;
      this.powerArcGroup.add(m);
      this.powerArcDots.push(m);
    }
    this.powerArcGroup.visible = false;
    this.scene.add(this.powerArcGroup);

    // Anillo pulsante de turno listo alrededor de la polca
    const readyGeo = new THREE.RingGeometry(BALL_R + 0.065, BALL_R + 0.095, 32);
    readyGeo.rotateX(-Math.PI / 2);
    this.readyRing = new THREE.Mesh(
      readyGeo,
      new THREE.MeshBasicMaterial({ color: 0x3894f0, transparent: true, opacity: 0.65, side: THREE.DoubleSide })
    );
    this.readyRing.position.y = 0.013;
    this.readyRing.visible = false;
    this.scene.add(this.readyRing);
  }

  _buildEffectPools() {
    this.effectsGroup = new THREE.Group();
    this.scene.add(this.effectsGroup);

    // Pool de esferas para la estela de velocidad
    this.trailPool = [];
    const trailGeo = new THREE.SphereGeometry(BALL_R * 0.7, 12, 10);
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(
        trailGeo,
        new THREE.MeshBasicMaterial({ color: 0x8ed2ff, transparent: true, opacity: 0, depthWrite: false })
      );
      m.visible = false;
      this.effectsGroup.add(m);
      this.trailPool.push(m);
    }

    // Geometrías reutilizables para partículas, ondas y confeti 3D
    this.geoSpark = new THREE.SphereGeometry(0.02, 6, 6);
    this.geoRing = new THREE.RingGeometry(0.06, 0.095, 24);
    this.geoRing.rotateX(-Math.PI / 2);
    this.geoConfetti = new THREE.PlaneGeometry(0.09, 0.055);
  }

  /* ==================== API PÚBLICA Y CÁMARA 3D / 2D ==================== */

  setWorld(world) {
    this.world = world;
    this.invalidateBoardCache();
  }

  setViewMode(mode) {
    const next = mode === "2d" ? "2d" : "3d";
    if (this.viewMode === next) return;
    this.viewMode = next;
    this._computeTargetCamera();
  }

  getViewMode() {
    return this.viewMode;
  }

  setPerspectiveFlip(flipped) {
    const next = Boolean(flipped);
    if (this.flipPerspective !== next) {
      this.flipPerspective = next;
      this._refreshTeamColors();
    }
  }

  invalidateBoardCache() {
    this.builtFormation = null;
  }

  clearEffects() {
    this.ballTrail = [];
    for (const m of this.trailPool) m.visible = false;

    for (const p of this.particles) this.effectsGroup.remove(p.mesh);
    this.particles = [];

    for (const r of this.impactRings) this.effectsGroup.remove(r.mesh);
    this.impactRings = [];

    for (const c of this.confetti) this.effectsGroup.remove(c.mesh);
    this.confetti = [];

    this.shakeTime = 0;
    this.shakeAmp = 0;
  }

  resize(container, flipPerspective = false) {
    this.flipPerspective = Boolean(flipPerspective);
    this._refreshTeamColors();

    const rect = container.getBoundingClientRect();
    this.stageW = Math.max(260, Math.floor(rect.width));
    this.stageH = Math.max(260, Math.floor(rect.height));

    const isCoarsePhone =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(pointer: coarse)").matches &&
      Math.min(window.screen.width, window.screen.height) <= 560;

    const useVertical = isCoarsePhone || this.stageW < 720 || this.stageH > this.stageW * 1.12;
    this.orientation = useVertical ? "portrait" : "landscape";

    this.renderer.setSize(this.stageW, this.stageH, false);
    this.camera.fov = useVertical ? 34 : 35;
    this.camera.aspect = this.stageW / this.stageH;
    this.camera.updateProjectionMatrix();

    this._updateLightForOrientation();
    this._computeTargetCamera(true);
  }

  _cameraBasisForOrientation() {
    // Una sola cámara consistente por orientación:
    // - Móvil vertical: arco local (-X) siempre abajo mirando hacia arriba (+X)
    // - Escritorio horizontal: arco local (-X) siempre a la izquierda atacando hacia la derecha (+X)
    if (this.orientation === "portrait") {
      return { backX: -1, backZ: 0, upX: 1, upZ: 0 };
    }
    return { backX: 0, backZ: 1, upX: 0, upZ: -1 };
  }

  /**
   * Calcula por búsqueda binaria la distancia exacta y el desplazamiento vertical de enfoque
   * para que el tablero 3D completo quede centrado y sin recortes en cualquier pantalla.
   */
  _computeTargetCamera(snapImmediate = false) {
    const is3D = this.viewMode === "3d";
    const isVert = this.orientation === "portrait";
    const elev = is3D ? THREE.MathUtils.degToRad(isVert ? 54 : 57) : Math.PI * 0.5;
    this.targetElevation = elev;

    const { backX, backZ, upX, upZ } = this._cameraBasisForOrientation();
    const hw = BOARD_W_3D * 0.5 + 0.025;
    const hh = BOARD_H_3D * 0.5 + 0.025;
    const corners = [
      new THREE.Vector3(-hw, -SLAB_THICKNESS, -hh),
      new THREE.Vector3(hw, -SLAB_THICKNESS, -hh),
      new THREE.Vector3(-hw, -SLAB_THICKNESS, hh),
      new THREE.Vector3(hw, -SLAB_THICKNESS, hh),
      new THREE.Vector3(-hw, POST_HEIGHT + 0.04, -hh),
      new THREE.Vector3(hw, POST_HEIGHT + 0.04, -hh),
      new THREE.Vector3(-hw, POST_HEIGHT + 0.04, hh),
      new THREE.Vector3(hw, POST_HEIGHT + 0.04, hh)
    ];

    const testCam = this.camera.clone();
    testCam.up.set(upX, 0, upZ);

    const measureBounds = (dist, focusOff) => {
      const cosE = Math.cos(elev);
      const sinE = Math.sin(elev);
      const tx = backX * focusOff;
      const tz = backZ * focusOff;
      testCam.position.set(tx + backX * dist * cosE, dist * sinE, tz + backZ * dist * cosE);
      testCam.lookAt(tx, 0, tz);
      testCam.updateMatrixWorld();

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < corners.length; i++) {
        const p = corners[i].clone().project(testCam);
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return { minX, maxX, minY, maxY, spanX: maxX - minX, spanY: maxY - minY };
    };

    // 1. Búsqueda binaria de distancia: llenar ~97-98% en móvil y ~94% en escritorio
    let lo = 5;
    let hi = 36;
    const targetFillX = isVert ? 1.96 : 1.9;
    const targetFillY = isVert ? 1.96 : 1.88;
    for (let iter = 0; iter < 16; iter++) {
      const mid = (lo + hi) * 0.5;
      const b = measureBounds(mid, 0);
      if (b.spanX > targetFillX || b.spanY > targetFillY) lo = mid;
      else hi = mid;
    }
    const bestDist = hi;

    // 2. Ajuste fino de enfoque para centrar verticalmente el trapecio 3D sin espacio muerto
    let bestOffset = 0;
    if (is3D) {
      let oLo = -1.4;
      let oHi = 1.4;
      for (let iter = 0; iter < 14; iter++) {
        const oMid = (oLo + oHi) * 0.5;
        const b = measureBounds(bestDist, oMid);
        const centerY = (b.minY + b.maxY) * 0.5;
        if (centerY > 0) oHi = oMid;
        else oLo = oMid;
      }
      bestOffset = (oLo + oHi) * 0.5;

      // Re-ajustar ligeramente la distancia tras centrar verticalmente para aprovechar todo el ancho
      const bAfter = measureBounds(bestDist, bestOffset);
      const maxRatio = Math.max(bAfter.spanX / targetFillX, bAfter.spanY / targetFillY);
      if (maxRatio > 0.7 && maxRatio < 1.25) {
        this.targetCamDist = bestDist * maxRatio;
      } else {
        this.targetCamDist = bestDist;
      }
    } else {
      this.targetCamDist = bestDist;
    }

    this.targetFocusOffset = bestOffset;

    if (snapImmediate) {
      this.camElevation = this.targetElevation;
      this.camDist = this.targetCamDist;
      this.camFocusOffset = this.targetFocusOffset;
      this._applyCameraPose(0, 0);
    }
  }

  _applyCameraPose(shakeX, shakeZ) {
    const { backX, backZ, upX, upZ } = this._cameraBasisForOrientation();
    const cosE = Math.cos(this.camElevation);
    const sinE = Math.sin(this.camElevation);
    const tx = backX * this.camFocusOffset + shakeX;
    const tz = backZ * this.camFocusOffset + shakeZ;

    this.camera.up.set(upX, 0, upZ);
    this.camera.position.set(
      tx + backX * this.camDist * cosE,
      this.camDist * sinE,
      tz + backZ * this.camDist * cosE
    );
    this.camera.lookAt(tx, 0, tz);
    this.camera.updateMatrixWorld();
  }

  /* ==================== RAYCASTING EXACTO (MOUSE / TOUCH -> VISUAL / FÍSICA) ==================== */

  /**
   * Proyecta un evento de puntero en pantalla sobre el plano de la cancha (y = 0)
   * y devuelve coordenadas en espacio VISUAL del tablero.
   */
  clientToVisual(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const u = (clientX - rect.left) / (rect.width || 1);
    const v = (clientY - rect.top) / (rect.height || 1);

    this._ndc.set(u * 2 - 1, -(v * 2 - 1));
    this.raycaster.setFromCamera(this._ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.boardPlane, this._hitPoint);
    if (!hit) {
      return { x: BOARD.CENTER_X, y: BOARD.CENTER_Y };
    }
    return worldToVisual(this._hitPoint.x, this._hitPoint.z);
  }

  /**
   * Proyecta el toque sobre y = 0 y lo convierte a coordenadas de FÍSICA mediante visualToPhysics.
   */
  clientToLogical(clientX, clientY) {
    const vis = this.clientToVisual(clientX, clientY);
    return visualToPhysics(vis.x, vis.y, this.flipPerspective);
  }

  screenDistToBall(clientX, clientY, ball) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;

    const vp = physicsToVisual(ball.x, ball.y, this.flipPerspective);
    this._projVec.set(toWorldX(vp.x), BALL_R, toWorldZ(vp.y)).project(this.camera);
    const bx = (this._projVec.x * 0.5 + 0.5) * rect.width;
    const by = (-this._projVec.y * 0.5 + 0.5) * rect.height;
    return Math.hypot(sx - bx, sy - by);
  }

  /* ==================== EFECTOS 3D ("JUICE") ==================== */

  spawnImpactParticles(x, y, kind = "nail", intensity = 0.6) {
    const vp = physicsToVisual(x, y, this.flipPerspective);
    const wx = toWorldX(vp.x);
    const wz = toWorldZ(vp.y);
    const count = kind === "paddle" ? 6 : Math.max(3, Math.round(intensity * 7));
    const colorHex =
      kind === "nail" || kind === "post" ? 0xfff1cc : kind === "string" ? 0xf8f4ea : 0xe4be88;

    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.9 });
      const mesh = new THREE.Mesh(this.geoSpark, mat);
      mesh.position.set(wx, BALL_R + 0.02, wz);
      this.effectsGroup.add(mesh);

      const ang = Math.random() * Math.PI * 2;
      const spd = (0.55 + Math.random() * 1.55) * intensity;
      this.particles.push({
        mesh,
        mat,
        vx: Math.cos(ang) * spd,
        vy: 0.7 + Math.random() * 1.1 * intensity,
        vz: Math.sin(ang) * spd,
        life: 0.24 + Math.random() * 0.18,
        maxLife: 0.42
      });
    }

    // Onda / destello metálico 3D al chocar fuerte contra clavo o poste
    if ((kind === "nail" || kind === "post") && intensity >= 0.34) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xfff6d8,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(this.geoRing, mat);
      mesh.position.set(wx, BALL_R + 0.02, wz);
      this.effectsGroup.add(mesh);

      this.impactRings.push({
        mesh,
        mat,
        life: 0,
        maxLife: 0.28,
        maxScale: 1.8 + intensity * 2.2
      });
    }
  }

  triggerGoalCelebration(scoredBy, goalX, goalY) {
    this.shakeDuration = 0.38;
    this.shakeTime = this.shakeDuration;
    this.shakeAmp = 0.11;

    const scoredIsBlue = this.flipPerspective ? scoredBy === 2 : scoredBy === 1;
    const palette = scoredIsBlue
      ? [0x2368b0, 0x4da3f5, 0x9ad0ff, 0xfffdf7, 0xf5c542]
      : [0xc93d30, 0xf26355, 0xff9e94, 0xfffdf7, 0xf5c542];

    const vp = physicsToVisual(goalX || BOARD.CENTER_X, goalY || BOARD.CENTER_Y, this.flipPerspective);
    const ox = toWorldX(vp.x);
    const oz = toWorldZ(vp.y);

    for (let i = 0; i < 68; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: palette[i % palette.length],
        roughness: 0.45,
        metalness: 0.1,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 1
      });
      const mesh = new THREE.Mesh(this.geoConfetti, mat);
      mesh.position.set(
        ox + (Math.random() - 0.5) * 0.65,
        0.25 + Math.random() * 0.35,
        oz + (Math.random() - 0.5) * 1.15
      );
      mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      this.effectsGroup.add(mesh);

      const ang = Math.random() * Math.PI * 2;
      const spd = 0.65 + Math.random() * 2.8;
      this.confetti.push({
        mesh,
        mat,
        vx: Math.cos(ang) * spd,
        vy: 1.7 + Math.random() * 2.3,
        vz: Math.sin(ang) * spd,
        rx: (Math.random() - 0.5) * 11,
        ry: (Math.random() - 0.5) * 11,
        rz: (Math.random() - 0.5) * 11,
        life: 1.8 + Math.random() * 0.9,
        maxLife: 2.7
      });
    }
  }

  recordBallTrail(x, y, speed) {
    if (speed < 480) return;
    const strength = Math.min(1, (speed - 480) / 820);
    const vp = physicsToVisual(x, y, this.flipPerspective);
    this.ballTrail.push({
      wx: toWorldX(vp.x),
      wz: toWorldZ(vp.y),
      strength,
      life: 0.19,
      maxLife: 0.19
    });
    if (this.ballTrail.length > this.trailPool.length) {
      this.ballTrail.shift();
    }
  }

  clearBallTrail() {
    this.ballTrail = [];
    for (const m of this.trailPool) m.visible = false;
  }

  updateParticles(dt) {
    // Interpolación suave de la cámara al alternar 3D <-> 2D
    const camLerp = 1 - Math.exp(-9.5 * dt);
    this.camElevation = THREE.MathUtils.lerp(this.camElevation, this.targetElevation, camLerp);
    this.camDist = THREE.MathUtils.lerp(this.camDist, this.targetCamDist, camLerp);
    this.camFocusOffset = THREE.MathUtils.lerp(this.camFocusOffset, this.targetFocusOffset, camLerp);

    // Chispas 3D
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y = Math.max(0.02, p.mesh.position.y + p.vy * dt);
      p.mesh.position.z += p.vz * dt;
      p.vy -= 3.2 * dt;
      p.vx *= Math.exp(-5.5 * dt);
      p.vz *= Math.exp(-5.5 * dt);
      p.life -= dt;
      const frac = Math.max(0, p.life / p.maxLife);
      p.mat.opacity = frac;
      p.mesh.scale.setScalar(0.4 + frac * 0.7);
      if (p.life <= 0) {
        this.effectsGroup.remove(p.mesh);
        p.mat.dispose();
        this.particles.splice(i, 1);
      }
    }

    // Ondas metálicas 3D
    for (let i = this.impactRings.length - 1; i >= 0; i--) {
      const r = this.impactRings[i];
      r.life += dt;
      const u = Math.min(1, r.life / r.maxLife);
      const ease = 1 - Math.pow(1 - u, 2.4);
      r.mesh.scale.setScalar(0.6 + r.maxScale * ease);
      r.mat.opacity = (1 - u) * 0.82;
      if (r.life >= r.maxLife) {
        this.effectsGroup.remove(r.mesh);
        r.mat.dispose();
        this.impactRings.splice(i, 1);
      }
    }

    // Estela de la polca
    for (let i = this.ballTrail.length - 1; i >= 0; i--) {
      this.ballTrail[i].life -= dt;
      if (this.ballTrail[i].life <= 0) this.ballTrail.splice(i, 1);
    }

    // Confeti 3D con gravedad y rotación
    for (let i = this.confetti.length - 1; i >= 0; i--) {
      const c = this.confetti[i];
      c.mesh.position.x += c.vx * dt;
      c.mesh.position.y += c.vy * dt;
      c.mesh.position.z += c.vz * dt;
      c.vy -= 3.6 * dt;

      if (c.mesh.position.y < 0.015) {
        c.mesh.position.y = 0.015;
        c.vy = 0;
        c.vx *= 0.82;
        c.vz *= 0.82;
        c.mesh.rotation.x = Math.PI / 2;
      } else {
        c.vx *= Math.exp(-1.5 * dt);
        c.vz *= Math.exp(-1.5 * dt);
        c.mesh.rotation.x += c.rx * dt;
        c.mesh.rotation.y += c.ry * dt;
        c.mesh.rotation.z += c.rz * dt;
      }

      c.life -= dt;
      c.mat.opacity = Math.min(1, c.life / 0.55);
      if (c.life <= 0) {
        this.effectsGroup.remove(c.mesh);
        c.mat.dispose();
        this.confetti.splice(i, 1);
      }
    }

    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
    }
  }

  /* ==================== RENDER FRAME A FRAME ==================== */

  render(state) {
    if (!this.world) return;

    if (this.builtFormation !== this.world.formationKey) {
      this._buildNails();
    }

    const snap = state.replaySnapshot || null;

    // 1. Cámara con micro-vibración en gol
    let shakeX = 0;
    let shakeZ = 0;
    if (this.shakeTime > 0 && !snap) {
      const k = this.shakeTime / this.shakeDuration;
      const amp = this.shakeAmp * k * k;
      shakeX = (Math.random() - 0.5) * 2 * amp;
      shakeZ = (Math.random() - 0.5) * 2 * amp;
    }
    this._applyCameraPose(shakeX, shakeZ);

    // 2. Actualizar polca 3D usando physicsToVisual (rodamiento físico real en espacio visual)
    const bx = snap ? snap.bx : this.world.ball.x;
    const by = snap ? snap.by : this.world.ball.y;
    const ballVis = physicsToVisual(bx, by, this.flipPerspective);

    const style = state.marbleStyle || "ivory-white";
    if (this.currentMarbleStyle !== style && this.marbleMaterials[style]) {
      this.ballMesh.material = this.marbleMaterials[style];
      this.currentMarbleStyle = style;
    }

    const dx = (ballVis.x - this.lastVisBallX) * S;
    const dz = (ballVis.y - this.lastVisBallY) * S;
    const moveDist = Math.hypot(dx, dz);
    if (moveDist > 0.0001 && moveDist < 2.0) {
      this._rollAxis.set(dz / moveDist, 0, -dx / moveDist);
      this._rollQuat.setFromAxisAngle(this._rollAxis, moveDist / BALL_R);
      this.ballMesh.quaternion.premultiply(this._rollQuat);
    }
    this.lastVisBallX = ballVis.x;
    this.lastVisBallY = ballVis.y;
    this.ballMesh.position.set(toWorldX(ballVis.x), BALL_R, toWorldZ(ballVis.y));

    // 3. Actualizar hilos elásticos 3D y mallas de los arcos
    const stringStates = snap ? snap.strings : this.world.strings;
    for (let i = 0; i < this.stringMeshes.length; i++) {
      const item = this.stringMeshes[i];
      const st = stringStates[i] || item.seg;
      if ((st.vibAmp || 0) > 0.05 || item.ribbon.dirty || snap) {
        this._updateStringGeometry(item.ribbon, item.seg, st, STRING_Y);
        item.ribbon.dirty = (st.vibAmp || 0) > 0.05;
      }
    }

    const netStates = snap ? snap.nets : this.world.netSegments;
    for (let i = 0; i < this.netWalls.length; i++) {
      const entry = this.netWalls[i];
      const st = netStates[i] || entry.seg;
      if ((st.vibAmp || 0) > 0.05 || entry.topCord.dirty || snap) {
        this._updateNetWallGeometry(entry, st);
        entry.topCord.dirty = (st.vibAmp || 0) > 0.05;
      }
    }

    // 4. Actualizar estela de velocidad
    const trailColor =
      style === "ivory-white"
        ? 0xfff6e0
        : style === "chrome-steel"
          ? 0xe0e8f0
          : style === "classic-marble"
            ? 0xf2e2ba
            : 0x7ec8ff;
    for (let i = 0; i < this.trailPool.length; i++) {
      const m = this.trailPool[i];
      const tr = !snap && i < this.ballTrail.length ? this.ballTrail[i] : null;
      if (tr) {
        const frac = Math.max(0, tr.life / tr.maxLife);
        m.visible = true;
        m.position.set(tr.wx, BALL_R * 0.85, tr.wz);
        m.scale.setScalar(0.45 + frac * 0.55);
        m.material.color.setHex(trailColor);
        m.material.opacity = frac * tr.strength * 0.28;
      } else {
        m.visible = false;
      }
    }

    // 5. Anillo de turno listo (siempre en la posición visual de la polca)
    if (!snap && state.showReadyRing && !state.aim?.active) {
      const pulse = 0.5 + 0.5 * Math.sin((state.timeSec || 0) * 4.2);
      const isBlueTurn = this.flipPerspective ? state.currentTurn === 2 : state.currentTurn === 1;
      this.readyRing.visible = true;
      this.readyRing.position.set(toWorldX(ballVis.x), 0.014, toWorldZ(ballVis.y));
      this.readyRing.scale.setScalar(0.95 + pulse * 0.14);
      this.readyRing.material.color.setHex(isBlueTurn ? 0x3894f0 : 0xe85244);
      this.readyRing.material.opacity = 0.42 + pulse * 0.36;
    } else {
      this.readyRing.visible = false;
    }

    // 6. Guía de puntería sobre el plano de la cancha (transformada con physicsToVisual)
    this._updateAimGuide(snap ? null : state.aim, state.aimGuideMode || "short");

    // 7. Paletita de madera 3D (transformada con physicsToVisual y physicsAngleToVisual)
    const paddle = snap ? snap.paddle : state.paddle;
    this._updatePaddle3D(paddle, state.timeSec || 0);

    // 8. Renderizar escena WebGL
    this.renderer.render(this.scene, this.camera);
  }

  _updateAimGuide(aim, mode) {
    let dotIdx = 0;
    this.aimHitRing.visible = false;

    if (aim && aim.active && aim.power >= 0.03 && mode !== "none") {
      const pred = this.world.predictAimPath(aim.angle, aim.power, mode);
      const guideColor = aim.isOpponent ? 0xff6e62 : 0x6ec0ff;
      const guideAlphaMult = aim.alpha !== undefined ? Math.max(0, Math.min(1, aim.alpha)) : 1;

      if (pred) {
        for (const seg of pred.segments) {
          const dist = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
          const spacing = seg.isBounce ? 14 : 13;
          const count = Math.max(2, Math.floor(dist / spacing));
          const baseAlpha = (seg.isBounce ? 0.6 : 0.92) * guideAlphaMult;

          for (let i = 1; i <= count && dotIdx < this.aimDotPool.length; i++) {
            const t = i / count;
            const lx = seg.x1 + (seg.x2 - seg.x1) * t;
            const ly = seg.y1 + (seg.y2 - seg.y1) * t;
            const vp = physicsToVisual(lx, ly, this.flipPerspective);
            const m = this.aimDotPool[dotIdx++];
            m.visible = true;
            m.position.set(toWorldX(vp.x), 0.015, toWorldZ(vp.y));
            m.scale.setScalar(seg.isBounce ? 0.85 : 1.05 - t * 0.25);
            m.material.color.setHex(guideColor);
            m.material.opacity = baseAlpha * (1 - t * 0.58);
          }
        }

        if (mode === "full" && pred.hitPoint) {
          const hvp = physicsToVisual(pred.hitPoint.x, pred.hitPoint.y, this.flipPerspective);
          this.aimHitRing.visible = true;
          this.aimHitRing.position.set(toWorldX(hvp.x), 0.016, toWorldZ(hvp.y));
          this.aimHitRing.material.color.setHex(guideColor);
          this.aimHitRing.material.opacity = 0.88 * guideAlphaMult;
        }
      }
    }

    for (let i = dotIdx; i < this.aimDotPool.length; i++) {
      this.aimDotPool[i].visible = false;
    }
  }

  _updatePaddle3D(paddle, timeSec) {
    if (!paddle || !paddle.visible) {
      this.paddleGroup.visible = false;
      this.powerArcGroup.visible = false;
      return;
    }

    const {
      bx,
      by,
      angle,
      power,
      strikeProgress = 0,
      isStriking = false,
      alpha = 1,
      isOpponent = false
    } = paddle;
    const visBall = physicsToVisual(bx, by, this.flipPerspective);
    const visAngle = physicsAngleToVisual(angle, this.flipPerspective);
    const clampedP = Math.max(0, Math.min(1, power));

    const pullback = (18 + Math.pow(clampedP, 0.92) * 78) * S;
    let currentDist = pullback;
    if (isStriking) {
      const hitT = Math.min(1, strikeProgress / 0.55);
      const eased = hitT * hitT;
      currentDist = pullback * (1 - eased) + (BALL_R + 0.01) * eased;
      if (strikeProgress > 0.55) {
        const followT = (strikeProgress - 0.55) / 0.45;
        currentDist = BALL_R + 0.01 - followT * 0.05;
      }
    }

    let jitterAxial = 0;
    let jitterPerp = 0;
    if (!isStriking && clampedP > 0.8) {
      const strain = (clampedP - 0.8) / 0.2;
      const amp = strain * 0.024;
      jitterAxial = Math.sin(timeSec * 68) * amp * 0.6;
      jitterPerp = Math.cos(timeSec * 82) * amp;
    }

    const dirX = Math.cos(visAngle);
    const dirZ = Math.sin(visAngle);
    const perpX = -dirZ;
    const perpZ = dirX;

    const bwx = toWorldX(visBall.x);
    const bwz = toWorldZ(visBall.y);
    const wx = bwx - dirX * (currentDist - jitterAxial) + perpX * jitterPerp;
    const wz = bwz - dirZ * (currentDist - jitterAxial) + perpZ * jitterPerp;

    this.paddleGroup.visible = true;
    this.paddleGroup.position.set(wx, PADDLE_Y, wz);
    // En XZ de Three.js, rotation.y = -visAngle alinea +X local con (cos(visAngle), 0, sin(visAngle))
    this.paddleGroup.rotation.y = -visAngle;

    // Color del mango (Azul = propio, Rojo = rival/IA) y opacidad suave
    if (this.paddleBandMesh) {
      this.paddleBandMesh.material = isOpponent ? this.matTeamRed : this.matTeamBlue;
    }
    if (this.paddleMat) {
      this.paddleMat.opacity = Math.max(0.05, Math.min(1, alpha));
    }

    // Arco indicador de potencia detrás de la polca (solo para el jugador local, nunca para el rival)
    if (!isStriking && !isOpponent && clampedP > 0.04) {
      this.powerArcGroup.visible = true;
      const arcR = BALL_R + 0.12;
      const halfSweep = 0.68;
      const activeCount = Math.max(1, Math.round(clampedP * this.powerArcDots.length));
      const fillHex = clampedP > 0.84 ? 0xe35a3e : clampedP > 0.5 ? 0xe6ad44 : 0xf6ebd4;

      for (let i = 0; i < this.powerArcDots.length; i++) {
        const dot = this.powerArcDots[i];
        const frac = i / (this.powerArcDots.length - 1) - 0.5;
        const a = visAngle + Math.PI + frac * 2 * halfSweep;
        dot.position.set(bwx + Math.cos(a) * arcR, 0.016, bwz + Math.sin(a) * arcR);
        const distFromMid = Math.abs(i - (this.powerArcDots.length - 1) * 0.5);
        const threshold = (activeCount - 1) * 0.5;
        const isLit = distFromMid <= threshold + 0.15;
        dot.material.color.setHex(isLit ? fillHex : 0xffffff);
        dot.material.opacity = isLit ? 0.92 : 0.22;
      }
    } else {
      this.powerArcGroup.visible = false;
    }
  }
}
