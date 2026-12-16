/**
 * Renderizador 3D real en WebGL usando Three.js (vía CDN ES Modules, sin build step)
 * para "Futbolito de Clavos".
 *
 * - Escena artesanal vivida: mesa oscura mate cálida con viñeta suave, tablero grueso de roble
 *   con marco biselado (veta alineada en los 4 listones) y desgaste sutil, cancha verde oliva en textura HD
 * - Clavos 3D metálicos con pátina individual (variación de roughness y tono) y aro de desgaste en la base
 * - Postes perimetrales, hilos elásticos 3D que vibran físicamente en el impacto y arcos 3D con malla
 * - Pelota 3D con rodamiento físico real (cuaterniones): Fútbol clásica por defecto, Ojo de gato, Acero claro y Azul
 * - Palito de helado de madera 3D en posición vertical/inclinada (~22°) con animación de empuje
 * - Cámara PerspectiveCamera equilibrada (~57°) + transición suave a vista cenital 2D (90°)
 * - Raycasting exacto sobre el plano y = 0 para apuntar con mouse y touch
 * - Efectos 3D: ondas/destellos metálicos, estela suave en tiros potentes, micro-vibración y confeti 3D
 */

import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { BOARD, FIELD_CONFIGS, SKILL_TUNING } from "./physics.js?v=73";

const S = 0.01; // Escala de mundo: 100 px lógicos = 1 unidad Three.js (tablero = 11.2 x 6.8)
const BOARD_W_3D = BOARD.W * S;
const BOARD_H_3D = BOARD.H * S;
const SLAB_THICKNESS = 0.36;
const FRAME_RISE = 0.085;
const NAIL_HEIGHT = 0.4;
const POST_HEIGHT = 0.44;
const NET_BACK_HEIGHT = 0.38;
const STRING_Y = 0.175;
const STICK_LEN = 1.28; // Proporción chunky artesanal acorde a pelota y clavos actuales
const STICK_WIDTH = 0.205;
const STICK_THICK = 0.038;
const STICK_BASE_Y = 0.024;
const BALL_R = BOARD.BALL_RADIUS * S;
const BALL_VIS_R = BALL_R * 1.42; // Malla visual equilibrada (-10% respecto a v81, conservando intacto el radio físico)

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

function hash2D(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2D(x, y, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const n00 = hash2D(ix, iy, seed);
  const n10 = hash2D(ix + 1, iy, seed);
  const n01 = hash2D(ix, iy + 1, seed);
  const n11 = hash2D(ix + 1, iy + 1, seed);
  const nx0 = n00 + (n10 - n00) * u;
  const nx1 = n01 + (n11 - n01) * u;
  return nx0 + (nx1 - nx0) * v;
}

function fbm2D(x, y, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise2D(x * freq, y * freq, seed + o * 101) * amp;
    norm += amp;
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum / norm;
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

    // Estado de zoom dinámico suave al apuntar (1.0x -> 1.4x) y desplazamiento de encuadre
    this.aimZoomProgress = 0;
    this.aimPanX = 0;
    this.aimPanZ = 0;
    this._lastAppliedZoom = 1;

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
    this.fieldType = world?.fieldType || "classic";
    this.pitchBundles = {};
    this.surroundTextures = new Map();
    this.parquetBaseCanvas = null;
    this.parquetCompositeCanvas = null;
    this.parquetCacheKey = null;
    this.ballDirtLevel = 0;
    this._dirtTintColor = new THREE.Color(0xb47942);
    this._tmpColor = new THREE.Color();
    // [SKILL-TUNING] Colores reutilizables para degradado longitudinal vibrante (cero allocaciones por frame)
    this._aimColorSky = new THREE.Color(0x38bdf8);
    this._aimColorSkyTip = new THREE.Color(0x7dd3fc);
    this._aimColorLemon = new THREE.Color(0xfde047);
    this._aimColorGold = new THREE.Color(0xfbbf24);
    this._aimColorAmber = new THREE.Color(0xf59e0b);
    this._aimColorOrange = new THREE.Color(0xf97316);
    this._aimColorRed = new THREE.Color(0xef4444);
    this._aimColorCoral = new THREE.Color(0xff9488);
    this._aimColorOut = new THREE.Color();
    this._aimColorBase = new THREE.Color();
    this._aimColorMid = new THREE.Color();
    this._aimColorTip = new THREE.Color();
    this._aimHslA = { h: 0, s: 0, l: 0 };
    this._aimHslB = { h: 0, s: 0, l: 0 };

    // Efectos 3D ("Juice") gestionados mediante pools fijos reutilizables (cero allocaciones por impacto o gol)
    this.sparkPool = [];
    this.ringPool = [];
    this.confettiPool = [];
    this.ballTrail = [];
    // Salida visual desacoplada de la pelota en gol potente sobre tierra (solo render; no toca la física)
    this.goalExit = { active: false, held: false, t: 0, dur: 1.0, holdT: 0, x0: 0, z0: 0, dx: 0, dz: 0, v0: 0, dist: 0, lastDist: 0 };
    this.goalExitMesh = null;
    this.shakeTime = 0;
    this.shakeDuration = 0.36;
    this.shakeAmp = 0;
    this.shakeDirX = 0;
    this.shakeDirZ = 0;
    this.shakeMode = "goal";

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

    // Cámara base de referencia (sin zoom ni pan) para desacoplar el raycasting del apuntado
    this.baseCamera = new THREE.PerspectiveCamera(35, 1.5, 0.2, 80);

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
    this.mainLight.position.set(-4.5, 9.2, -3.3);
    this.mainLight.castShadow = true;
    // Resolución adaptativa del shadow map: 1024x1024 en móviles/pantallas táctiles y 2048x2048 en escritorio
    const isMobileOrCompact =
      typeof window !== "undefined" &&
      (window.innerWidth <= 1024 ||
        (window.matchMedia && window.matchMedia("(pointer: coarse)").matches));
    const shadowMapRes = isMobileOrCompact ? 1024 : 2048;
    this.mainLight.shadow.mapSize.width = shadowMapRes;
    this.mainLight.shadow.mapSize.height = shadowMapRes;
    this.mainLight.shadow.camera.near = 2;
    this.mainLight.shadow.camera.far = 24;
    const d = 6.4;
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
   * Aplica la iluminación y dirección de sombras óptima según el tipo de cancha y la orientación
   * (estudio cálido en Clásica, sol de tarde en Tierra, luz diurna en Cemento, techo cenital
   * difuso en Parquet y foco nocturno frío en Sintético).
   */
  _updateLightForOrientation() {
    if (!this.mainLight) return;
    const isVert = this.orientation === "portrait";
    const f = this.fieldType || "classic";

    if (f === "parquet") {
      // Iluminación cenital pareja de gimnasio interior: sombras direccionales desactivadas, prioridad a reflejos
      this.mainLight.color.setHex(0xfff8ec);
      this.mainLight.intensity = 1.9;
      this.mainLight.castShadow = false;
      this.mainLight.position.set(isVert ? 1.1 : -1.0, 11.8, isVert ? -0.9 : -1.1);
      this.hemiLight.color.setHex(0xffffff);
      this.hemiLight.groundColor.setHex(0x4c3720);
      this.hemiLight.intensity = 0.8;
      this.rimLight.color.setHex(0xfff4df);
      this.rimLight.intensity = 0.36;
      this.rimLight.position.set(isVert ? -2.2 : 2.6, 8.0, 2.2);
    } else if (f === "turf") {
      // Foco nocturno de estadio blanco-frío con mayor contraste de sombras y volumen 3D
      this.mainLight.color.setHex(0xeef5ff);
      this.mainLight.intensity = 2.76;
      this.mainLight.castShadow = true;
      this.mainLight.position.set(isVert ? 2.6 : -2.5, 10.2, isVert ? -2.4 : -2.2);
      this.hemiLight.color.setHex(0xd4e6ff);
      this.hemiLight.groundColor.setHex(0x0a120d);
      this.hemiLight.intensity = 0.27;
      this.rimLight.color.setHex(0xc8e4ff);
      this.rimLight.intensity = 0.34;
      this.rimLight.position.set(isVert ? -4.4 : 4.6, 6.2, 4.2);
    } else if (f === "dirt") {
      // Sol cálido de tarde más marcado para sombras con peso y volumen 3D sobre la arcilla
      this.mainLight.color.setHex(0xffe6bf);
      this.mainLight.intensity = 2.78;
      this.mainLight.castShadow = true;
      this.mainLight.position.set(isVert ? 4.8 : -5.0, 8.4, isVert ? -4.2 : -3.6);
      this.hemiLight.color.setHex(0xffeed2);
      this.hemiLight.groundColor.setHex(0x2e1b0c);
      this.hemiLight.intensity = 0.31;
      this.rimLight.color.setHex(0xffe0b2);
      this.rimLight.intensity = 0.26;
      this.rimLight.position.set(isVert ? -4.8 : 5.0, 5.2, 4.6);
    } else if (f === "concrete") {
      // Luz diurna neutra-cálida con mayor contraste direccional sobre el cemento
      this.mainLight.color.setHex(0xfffaf0);
      this.mainLight.intensity = 2.68;
      this.mainLight.castShadow = true;
      this.mainLight.position.set(isVert ? 4.4 : -4.5, 9.0, isVert ? -3.8 : -3.4);
      this.hemiLight.color.setHex(0xedf2f8);
      this.hemiLight.groundColor.setHex(0x221f1c);
      this.hemiLight.intensity = 0.33;
      this.rimLight.color.setHex(0xdcebff);
      this.rimLight.intensity = 0.25;
      this.rimLight.position.set(isVert ? -4.8 : 5.2, 5.4, 4.6);
    } else {
      // Clásica: luz cálida de estudio (#FFF4E0) con mayor contraste entre sol y ambiente para volumen 3D
      this.mainLight.color.setHex(0xfff4e0);
      this.mainLight.intensity = 2.68;
      this.mainLight.castShadow = true;
      this.mainLight.position.set(isVert ? 4.5 : -4.7, 8.8, isVert ? -4.1 : -3.5);
      this.hemiLight.color.setHex(0xffefd6);
      this.hemiLight.groundColor.setHex(0x140d07);
      this.hemiLight.intensity = 0.27;
      this.rimLight.color.setHex(0xd6e8ff);
      this.rimLight.intensity = 0.24;
      this.rimLight.position.set(isVert ? -4.8 : 5.2, 5.4, 4.6);
    }

    this._updateEnvPropsForOrientation();
  }

  _initMaterialsAndTextures() {
    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.maxAniso = maxAniso;

    // Superficie de mesa oscura cálida y mate (nogal oscuro / pizarra cálida con grano fino y viñeta, sin ondas)
    this.tableMatteBundle = this._createMatteTableBundle(1024, 1024, 101);
    this.tableMatteBundle.map.anisotropy = maxAniso;

    // Texturas orgánicas de madera barnizada con leve desgaste artesanal para el marco
    this.frameWoodBundle = this._createOrganicWoodBundle(
      512,
      256,
      { base: [154, 100, 52], dark: [94, 55, 24], light: [194, 136, 80], knots: 1, warpScale: 0.55, addWear: true },
      202,
      1.35
    );
    this.frameWoodBundle.map.anisotropy = maxAniso;

    // Textura de madera clara tipo abedul para el palito de helado (con desgaste sutil en la punta inferior)
    this.birchStickBundle = this._createBirchStickBundle(256, 512, 309);
    this.birchStickBundle.map.anisotropy = maxAniso;

    // Texturas PBR HD de la cancha activa (color + bump + roughness, cacheadas bajo demanda)
    this.pitchBundle = this._getOrCreatePitchBundle(this.fieldType);
    this.texPitch = this.pitchBundle.map;

    // Textura de malla blanca de los arcos
    this.texNet = this._createNetTexture();
    this.texNet.wrapS = THREE.RepeatWrapping;
    this.texNet.wrapT = THREE.RepeatWrapping;

    // Textura de desgaste y sombreado sutil alrededor de la base de cada clavo (oculta en Parquet)
    this.texNailWear = this._createNailWearTexture();
    this.matNailWear = new THREE.MeshBasicMaterial({
      map: this.texNailWear,
      transparent: true,
      opacity: 0.52,
      depthWrite: false
    });
    this.matPitchNailWear = this.matNailWear.clone();
    this.matPitchNailWear.visible = this.fieldType !== "parquet";

    // Textura sutil de micro-marcas de martillo/uso para la parte superior de las cabezas de clavo
    this.texNailHeadBump = this._createNailHeadBumpTexture();

    // Pool de materiales metálicos con pátina y micro-variación real de roughness (0.28..0.48) y tinte envejecido
    const nailPatinaSpecs = [
      { color: 0xe0e5ea, roughness: 0.28, metalness: 0.88, env: 1.25 },
      { color: 0xd8dce0, roughness: 0.33, metalness: 0.86, env: 1.18 },
      { color: 0xdad5c9, roughness: 0.36, metalness: 0.84, env: 1.12 },
      { color: 0xd2d7dc, roughness: 0.31, metalness: 0.87, env: 1.2 },
      { color: 0xd6cfc2, roughness: 0.42, metalness: 0.82, env: 1.05 },
      { color: 0xccd0d4, roughness: 0.39, metalness: 0.84, env: 1.1 },
      { color: 0xd1cac0, roughness: 0.46, metalness: 0.8, env: 1.0 },
      { color: 0xd7dbe0, roughness: 0.48, metalness: 0.79, env: 0.98 }
    ];
    this.nailMetalPool = nailPatinaSpecs.map(
      (sp) =>
        new THREE.MeshStandardMaterial({
          color: sp.color,
          metalness: sp.metalness,
          roughness: sp.roughness,
          bumpMap: this.texNailHeadBump,
          bumpScale: 0.0045,
          envMapIntensity: sp.env
        })
    );
    this.nailShaftPool = nailPatinaSpecs.map(
      (sp) =>
        new THREE.MeshStandardMaterial({
          color: sp.color,
          metalness: Math.max(0.76, sp.metalness - 0.04),
          roughness: Math.min(0.52, sp.roughness + 0.05),
          envMapIntensity: sp.env * 0.9
        })
    );

    this.matMetalNail = this.nailMetalPool[0];
    this.matMetalShaft = this.nailShaftPool[1];

    this.matBrassScrew = new THREE.MeshStandardMaterial({
      color: 0xd4ae5c,
      metalness: 0.84,
      roughness: 0.34,
      envMapIntensity: 1.15
    });

    // Latón envejecido para los 4 esquineros en "L" del cajón artesanal (classic)
    this.matBrassCorner = new THREE.MeshStandardMaterial({
      color: 0xb59449,
      metalness: 0.78,
      roughness: 0.34,
      envMapIntensity: 1.2
    });

    // Tubos 3D blancos sólidos para los arcos (+ metálico gris en cemento + tronco/palo rústico en tierra)
    this.matGoalTube = new THREE.MeshStandardMaterial({
      color: 0xf6f7f9,
      roughness: 0.34,
      metalness: 0.12,
      envMapIntensity: 0.94
    });
    this.matGoalTubeConcrete = new THREE.MeshStandardMaterial({
      color: 0xd1d5db,
      roughness: 0.3,
      metalness: 0.42,
      envMapIntensity: 1.1
    });
    this.matGoalWoodDirt = new THREE.MeshStandardMaterial({
      color: 0x7b5636,
      map: this.frameWoodBundle.map,
      bumpMap: this.frameWoodBundle.bumpMap,
      bumpScale: 0.022,
      roughness: 0.88,
      metalness: 0.02,
      envMapIntensity: 0.28
    });

    // Materiales específicos de postes perimetrales según tipo de cancha (cero allocaciones al cambiar)
    this.matPostDirtWood = new THREE.MeshStandardMaterial({
      color: 0x7a5434,
      roughness: 0.88,
      metalness: 0.02,
      envMapIntensity: 0.35
    });
    this.matPostConcreteSteel = new THREE.MeshStandardMaterial({
      color: 0x374151,
      metalness: 0.62,
      roughness: 0.38,
      envMapIntensity: 1.0
    });
    this.matPostParquetDark = new THREE.MeshStandardMaterial({
      color: 0x2d3748,
      metalness: 0.68,
      roughness: 0.34,
      envMapIntensity: 1.05
    });
    this.matPostTurfGraphite = new THREE.MeshStandardMaterial({
      color: 0x4a5058,
      metalness: 0.55,
      roughness: 0.45,
      envMapIntensity: 0.92
    });

    // Arandelas de equipo bien saturadas para máxima separación figura-fondo
    this.matTeamBlue = new THREE.MeshStandardMaterial({
      color: 0x2a5fd0,
      roughness: 0.5,
      metalness: 0.06,
      envMapIntensity: 0.68
    });

    this.matTeamRed = new THREE.MeshStandardMaterial({
      color: 0xc82c2c,
      roughness: 0.5,
      metalness: 0.06,
      envMapIntensity: 0.68
    });

    // Borde oscuro fino de contacto alrededor de cada arandela de equipo
    // (sutil y translúcido: integra la arandela con la superficie en lugar de recortarla)
    this.matNailContactRing = new THREE.MeshBasicMaterial({
      color: 0x1a120b,
      transparent: true,
      opacity: 0.2,
      depthWrite: false
    });

    // Textura de pátina suave para zonas de apoyo de manos y esquinas del marco
    this.texHandPatina = this._createSoftPatinaTexture();

    this.matStickBandBlue = new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      roughness: 0.42,
      metalness: 0.06,
      transparent: true,
      opacity: 1
    });

    this.matStickBandRed = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      roughness: 0.42,
      metalness: 0.06,
      transparent: true,
      opacity: 1
    });

    this.matString = new THREE.MeshStandardMaterial({
      color: 0xede5d3,
      roughness: 0.74,
      metalness: 0.02
    });

    this.matStringWhite = new THREE.MeshStandardMaterial({
      color: 0xf4f6f9,
      roughness: 0.7,
      metalness: 0.02
    });

    this.matStringDark = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.62,
      metalness: 0.12
    });

    this.matStringParquet = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.58,
      metalness: 0.14
    });

    this.matNetMesh = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.texNet,
      transparent: true,
      alphaTest: 0.12,
      opacity: 0.96,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.04,
      emissive: 0x2b2822,
      emissiveIntensity: 0.18,
      depthWrite: false
    });
    this.matNetDirt = new THREE.MeshStandardMaterial({
      color: 0xd9cbb4,
      map: this.texNet,
      transparent: true,
      alphaTest: 0.14,
      opacity: 0.82,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.01,
      depthWrite: false
    });

    // Materiales de pelota/canica (Fútbol clásica por defecto + Ojo de gato + Acero claro + Azul)
    const soccerBundle = this._createSoccerBallBundle(512, 256);
    soccerBundle.map.anisotropy = maxAniso;
    const texCatEyeSwirl = this._createMarbleSwirlTexture("cat-eye");
    const texBlueSwirl = this._createMarbleSwirlTexture("blue");

    const matSoccer = new THREE.MeshStandardMaterial({
      map: soccerBundle.map,
      bumpMap: soccerBundle.bumpMap,
      bumpScale: 0.015,
      roughness: 0.38,
      metalness: 0.05,
      envMapIntensity: 0.85
    });

    const matCatEye = new THREE.MeshPhysicalMaterial({
      color: 0xffe49e,
      map: texCatEyeSwirl,
      roughness: 0.05,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMapIntensity: 1.85,
      transparent: true,
      opacity: 0.94
    });

    const matChromeBright = new THREE.MeshPhysicalMaterial({
      color: 0xf8fbff,
      metalness: 0.84,
      roughness: 0.09,
      clearcoat: 0.92,
      clearcoatRoughness: 0.04,
      emissive: 0x333c47,
      emissiveIntensity: 0.32,
      envMapIntensity: 1.9
    });

    const matGlassBlue = new THREE.MeshPhysicalMaterial({
      color: 0x2f8cf0,
      map: texBlueSwirl,
      roughness: 0.05,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.75,
      transparent: true,
      opacity: 0.93
    });

    this.marbleMaterials = {
      "classic-soccer": matSoccer,
      "cat-eye": matCatEye,
      "chrome-steel": matChromeBright,
      "glass-blue": matGlassBlue,
      // Alias de respaldo para preferencias heredadas
      "classic-marble": matCatEye,
      "ivory-white": matSoccer
    };

    // Materiales luminosos (AdditiveBlending) para el reflejo de la pelota sobre el barniz del Parquet:
    // coherente en brillo cálido y tramo corto (~12px) con el reflejo luminoso de todos los clavos y postes
    const texSoccerRefl = this._createLuminousBallReflTexture(soccerBundle.map);
    const matMirrorSoccer = this._applyMirrorHeightFade(
      new THREE.MeshBasicMaterial({
        map: texSoccerRefl,
        color: 0xfff2dc,
        transparent: true,
        opacity: 0.23,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      }),
      -0.095,
      -0.205
    );
    const matMirrorCatEye = this._applyMirrorHeightFade(
      new THREE.MeshBasicMaterial({
        color: 0xffdd94,
        map: texCatEyeSwirl,
        transparent: true,
        opacity: 0.21,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      }),
      -0.095,
      -0.205
    );
    const matMirrorChrome = this._applyMirrorHeightFade(
      new THREE.MeshBasicMaterial({
        color: 0xf4f8fc,
        transparent: true,
        opacity: 0.23,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      }),
      -0.095,
      -0.205
    );
    const matMirrorGlassBlue = this._applyMirrorHeightFade(
      new THREE.MeshBasicMaterial({
        color: 0x76c2ff,
        map: texBlueSwirl,
        transparent: true,
        opacity: 0.21,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      }),
      -0.095,
      -0.205
    );
    this.mirrorBallMaterials = {
      "classic-soccer": matMirrorSoccer,
      "cat-eye": matMirrorCatEye,
      "chrome-steel": matMirrorChrome,
      "glass-blue": matMirrorGlassBlue,
      "classic-marble": matMirrorCatEye,
      "ivory-white": matMirrorSoccer
    };

    // Micro-sombra de contacto mínima pegada a la base de la pelota (solo en Parquet, sin sombra diagonal larga)
    this.texSoftBallShadow = this._createSoftBallShadowTexture();
    this.matParquetBallShadow = new THREE.MeshBasicMaterial({
      map: this.texSoftBallShadow,
      transparent: true,
      opacity: 0.36,
      depthWrite: false
    });

    // Colores base limpios para restaurar al limpiar el polvo de la cancha de tierra
    this.marbleBaseColors = new Map();
    for (const mat of Object.values(this.marbleMaterials)) {
      if (!this.marbleBaseColors.has(mat)) {
        this.marbleBaseColors.set(mat, mat.color.clone());
      }
    }
  }

  /**
   * Genera la textura de alta resolución (color + bumpMap de costuras) de la pelota de fútbol clásica
   * mediante geometría esférica exacta de icosaedro truncado (12 pentágonos negros + 20 hexágonos blancos),
   * sin deformación polar y con leves marcas de uso/roce realistas.
   */
  _createSoccerBallBundle(w, h) {
    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = w;
    colorCanvas.height = h;
    const cctx = colorCanvas.getContext("2d");

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = w;
    bumpCanvas.height = h;
    const bctx = bumpCanvas.getContext("2d");

    const cImg = cctx.createImageData(w, h);
    const bImg = bctx.createImageData(w, h);
    const cd = cImg.data;
    const bd = bImg.data;

    // 1. Construir los 12 vértices del icosaedro regular (centros exactos de los 12 pentágonos negros)
    const phi = (1 + Math.sqrt(5)) * 0.5;
    const inv = 1 / Math.hypot(1, phi);
    const a = inv;
    const b = phi * inv;
    const rawVerts = [
      [0, a, b], [0, -a, b], [0, a, -b], [0, -a, -b],
      [a, b, 0], [-a, b, 0], [a, -b, 0], [-a, -b, 0],
      [b, 0, a], [-b, 0, a], [b, 0, -a], [-b, 0, -a]
    ];

    // Vecinos de cada vértice y normales de corte para cada arista del pentágono (truncamiento 1/3)
    const vertEdgeNormals = rawVerts.map((v, i) => {
      const normals = [];
      for (let j = 0; j < 12; j++) {
        if (i === j) continue;
        const u = rawVerts[j];
        const dot = v[0] * u[0] + v[1] * u[1] + v[2] * u[2];
        if (dot > 0.35) {
          const dx = u[0] - v[0];
          const dy = u[1] - v[1];
          const dz = u[2] - v[2];
          const len = Math.hypot(dx, dy, dz);
          normals.push([dx / len, dy / len, dz / len]);
        }
      }
      return normals;
    });

    // 2. Construir los 20 centros de caras del icosaedro (centros exactos de los 20 hexágonos blancos)
    const faces = [];
    for (let i = 0; i < 12; i++) {
      for (let j = i + 1; j < 12; j++) {
        const vij = rawVerts[i][0] * rawVerts[j][0] + rawVerts[i][1] * rawVerts[j][1] + rawVerts[i][2] * rawVerts[j][2];
        if (vij < 0.35) continue;
        for (let k = j + 1; k < 12; k++) {
          const vik = rawVerts[i][0] * rawVerts[k][0] + rawVerts[i][1] * rawVerts[k][1] + rawVerts[i][2] * rawVerts[k][2];
          const vjk = rawVerts[j][0] * rawVerts[k][0] + rawVerts[j][1] * rawVerts[k][1] + rawVerts[j][2] * rawVerts[k][2];
          if (vik > 0.35 && vjk > 0.35) {
            const fx = rawVerts[i][0] + rawVerts[j][0] + rawVerts[k][0];
            const fy = rawVerts[i][1] + rawVerts[j][1] + rawVerts[k][1];
            const fz = rawVerts[i][2] + rawVerts[j][2] + rawVerts[k][2];
            const fl = Math.hypot(fx, fy, fz);
            faces.push([fx / fl, fy / fl, fz / fl]);
          }
        }
      }
    }

    const PENT_CUT = -0.20177; // Plano exacto de truncamiento 1/3 del icosaedro truncado

    for (let py = 0; py < h; py++) {
      const vNorm = (py + 0.5) / h;
      const polar = vNorm * Math.PI;
      const sinP = Math.sin(polar);
      const cosP = Math.cos(polar);

      for (let px = 0; px < w; px++) {
        const uNorm = (px + 0.5) / w;
        const az = uNorm * Math.PI * 2;
        const x = Math.cos(az) * sinP;
        const y = cosP;
        const z = Math.sin(az) * sinP;

        // Encontrar el vértice más cercano (posible pentágono)
        let bestV = 0;
        let bestVDot = -2;
        for (let i = 0; i < 12; i++) {
          const rv = rawVerts[i];
          const d = x * rv[0] + y * rv[1] + z * rv[2];
          if (d > bestVDot) {
            bestVDot = d;
            bestV = i;
          }
        }

        // Evaluar si está dentro del pentágono esférico de bestV
        const norms = vertEdgeNormals[bestV];
        let maxEdge = -2;
        for (let m = 0; m < 5; m++) {
          const nm = norms[m];
          const val = x * nm[0] + y * nm[1] + z * nm[2];
          if (val > maxEdge) maxEdge = val;
        }

        // Anti-aliasing suave en el borde del pentágono
        const edgeDist = maxEdge - PENT_CUT;
        const pentMask = Math.max(0, Math.min(1, 0.5 - edgeDist / 0.018));

        // Costura entre pentágono y hexágono
        const pentSeam = Math.max(0, 1 - Math.abs(edgeDist) / 0.017);

        // Costura entre hexágonos blancos adyacentes
        let hexSeam = 0;
        if (pentMask < 0.85) {
          let f1 = -2;
          let f2 = -2;
          for (let f = 0; f < 20; f++) {
            const fc = faces[f];
            const d = x * fc[0] + y * fc[1] + z * fc[2];
            if (d > f1) {
              f2 = f1;
              f1 = d;
            } else if (d > f2) {
              f2 = d;
            }
          }
          const diff = f1 - f2;
          if (diff < 0.019) {
            hexSeam = 1 - diff / 0.019;
          }
        }

        const seamDepth = Math.max(pentSeam, hexSeam * (1 - pentMask));

        // Grano de cuero sintético y marcas de uso/roce perceptibles en 3D (sin costuras UV)
        const scuffField =
          Math.sin(x * 7.3 + y * 5.1 - z * 6.4) * Math.cos(y * 8.2 + z * 4.7) +
          0.62 * Math.sin(x * 15.1 - z * 12.8 + y * 9.3);
        const scuff = Math.max(0, scuffField - 0.36) * 0.82;
        const streakField = Math.sin(x * 26.4 + z * 19.2 - y * 11.5) * Math.cos(x * 9.1 - y * 21.3);
        const microScuff = Math.max(0, streakField - 0.56) * 0.9;
        const totalWear = Math.min(1.15, scuff + microScuff);

        const fineGrain =
          (((Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453) % 1) + 1) % 1;
        const grainDelta = (fineGrain - 0.5) * 13;

        // Blanco cuero clásico levemente vivido (#f0ebe0) con roces cálidos/grisáceos sutiles
        const wR = 240 - totalWear * 46 + grainDelta;
        const wG = 235 - totalWear * 45 + grainDelta;
        const wB = 224 - totalWear * 54 + grainDelta;

        // Negro carbón de cuero con leve desgaste satinado en zonas rozadas (#1e2024)
        const bR = 28 + totalWear * 26 + grainDelta * 0.48;
        const bG = 30 + totalWear * 26 + grainDelta * 0.48;
        const bB = 33 + totalWear * 23 + grainDelta * 0.48;

        let r = wR + (bR - wR) * pentMask;
        let g = wG + (bG - wG) * pentMask;
        let bl = wB + (bB - wB) * pentMask;

        // Oscurecer suavemente las ranuras de costura entre paneles
        const seamShade = 1 - seamDepth * 0.38;
        r *= seamShade;
        g *= seamShade;
        bl *= seamShade;

        const idx = (py * w + px) * 4;
        cd[idx] = Math.max(0, Math.min(255, r));
        cd[idx + 1] = Math.max(0, Math.min(255, g));
        cd[idx + 2] = Math.max(0, Math.min(255, bl));
        cd[idx + 3] = 255;

        // Relieve (bumpMap): paneles ligeramente acolchados y costuras hundidas
        const bVal = Math.max(0, Math.min(255, Math.round(168 - seamDepth * 125 + grainDelta * 1.4)));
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
    const bumpMap = new THREE.CanvasTexture(bumpCanvas);
    return { map, bumpMap };
  }

  /**
   * Textura procedural de madera clara tipo abedul para el palito de helado vertical,
   * con fibras verticales finas y un leve desgaste/oscurecimiento en la punta inferior (v = 0).
   */
  _createBirchStickBundle(w, h, seed) {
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

    const p1 = rand() * 8;
    const p2 = rand() * 8;

    for (let y = 0; y < h; y++) {
      // y = 0 es la punta superior del palito; y = h es la punta inferior que golpea la pelota
      const ny = y / h;
      // Oscurecimiento/desgaste cálido claro en el 26% inferior del palito por los golpes
      const tipWear = ny > 0.72 ? Math.pow((ny - 0.72) / 0.28, 1.35) : 0;
      // Leve pátina de agarre con los dedos cerca de la mitad superior
      const gripWear = Math.exp(-Math.pow((ny - 0.36) / 0.18, 2)) * 0.35;

      for (let x = 0; x < w; x++) {
        const nx = x / w;
        const warp =
          Math.sin(ny * Math.PI * 2 + p1) * 0.032 +
          Math.sin(ny * 16 + nx * 4.5 + p2) * 0.011;
        const longGrain = 0.5 + 0.5 * Math.sin((nx + warp) * 58);
        const fineFiber =
          0.5 +
          0.5 * Math.sin((nx + warp) * 128) * 0.6 +
          0.25 * Math.cos((nx + warp * 0.6) * 230 + ny * 7);
        const micro = (((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) + 1) % 1;
        const stain = Math.max(0, Math.sin(nx * 19 + ny * 27 + p1) * Math.cos(ny * 13 - nx * 9) - 0.45);

        // Madera natural de abedul con veta definida y tono artesanal cálido
        const tone = longGrain * 0.45 + fineFiber * 0.38 + micro * 0.17;
        let r = 204 + tone * 40 - stain * 24 - gripWear * 14;
        let g = 176 + tone * 40 - stain * 25 - gripWear * 15;
        let b = 132 + tone * 36 - stain * 22 - gripWear * 14;

        // Oscurecimiento suave hacia los cantos laterales del palito
        const edgeShade = Math.pow(Math.abs(nx - 0.5) * 2, 2.2) * 16;
        r -= edgeShade;
        g -= edgeShade * 1.05;
        b -= edgeShade * 1.1;

        // Desgaste y roce en la punta inferior que empuja la pelota
        if (tipWear > 0) {
          const spot = 0.74 + 0.26 * Math.sin(nx * 26 + ny * 34);
          const wearAmt = tipWear * spot;
          r -= wearAmt * 56;
          g -= wearAmt * 58;
          b -= wearAmt * 52;
        }

        const idx = (y * w + x) * 4;
        cd[idx] = Math.max(0, Math.min(255, r));
        cd[idx + 1] = Math.max(0, Math.min(255, g));
        cd[idx + 2] = Math.max(0, Math.min(255, b));
        cd[idx + 3] = 255;

        const bVal = Math.max(0, Math.min(255, Math.round(105 + fineFiber * 85 + longGrain * 30 + micro * 20)));
        bd[idx] = bVal;
        bd[idx + 1] = bVal;
        bd[idx + 2] = bVal;
        bd[idx + 3] = 255;
      }
    }

    cctx.putImageData(cImg, 0, 0);
    bctx.putImageData(bImg, 0, 0);

    // Pequeñas marcas sutiles de uso en la madera del palito
    for (let i = 0; i < 18; i++) {
      const sx = rand() * w;
      const sy = rand() * h;
      const sl = 8 + rand() * 24;
      cctx.strokeStyle = `rgba(92, 62, 30, ${0.08 + rand() * 0.12})`;
      cctx.lineWidth = 0.9 + rand() * 1.2;
      cctx.beginPath();
      cctx.moveTo(sx, sy);
      cctx.lineTo(sx + (rand() - 0.5) * 6, sy + sl);
      cctx.stroke();
    }

    const map = new THREE.CanvasTexture(colorCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const bumpMap = new THREE.CanvasTexture(bumpCanvas);
    return { map, bumpMap };
  }

  /**
   * Textura suave de pátina oscura para zonas de apoyo de manos y esquinas del marco de madera.
   */
  _createSoftPatinaTexture() {
    const s = 128;
    const c = document.createElement("canvas");
    c.width = s;
    c.height = s;
    const ctx = c.getContext("2d");
    const cx = s * 0.5;
    const cy = s * 0.5;
    const g = ctx.createRadialGradient(cx, cy, s * 0.05, cx, cy, s * 0.5);
    g.addColorStop(0, "rgba(38, 19, 6, 0.42)");
    g.addColorStop(0.5, "rgba(44, 22, 8, 0.2)");
    g.addColorStop(1, "rgba(44, 22, 8, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Genera una vez al iniciar una textura de reflejo luminoso para la pelota clásica sobre Parquet:
   * realza los gajos blancos y atenúa los pentágonos negros para que no se sumen a la sombra oscura.
   */
  _createLuminousBallReflTexture(sourceTex) {
    const w = 128;
    const h = 64;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (sourceTex && sourceTex.image) {
      ctx.drawImage(sourceTex.image, 0, 0, w, h);
    }
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255;
      // Pentágonos oscuros quedan muy tenues (~0.18) y gajos blancos destacan limpios (~1.0)
      const lifted = lum < 0.35 ? 0.18 + lum * 0.45 : Math.min(1, 0.32 + lum * 0.72);
      d[i] = Math.round(lifted * 255);
      d[i + 1] = Math.round(lifted * 246);
      d[i + 2] = Math.round(lifted * 230);
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Textura de sombra suave proyectada de la pelota usada únicamente en la cancha Parquet (~28% más ligera).
   */
  _createSoftBallShadowTexture() {
    const s = 64;
    const c = document.createElement("canvas");
    c.width = s;
    c.height = s;
    const ctx = c.getContext("2d");
    const cx = s * 0.5;
    const cy = s * 0.5;
    const g = ctx.createRadialGradient(cx, cy, s * 0.08, cx, cy, s * 0.48);
    g.addColorStop(0, "rgba(24, 12, 4, 0.95)");
    g.addColorStop(0.5, "rgba(24, 12, 4, 0.52)");
    g.addColorStop(0.82, "rgba(24, 12, 4, 0.14)");
    g.addColorStop(1, "rgba(24, 12, 4, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    return new THREE.CanvasTexture(c);
  }

  /**
   * Gradiente vertical limpio desde `fadeStartY` (opacidad máxima al asomar bajo la base)
   * hasta `fadeEndY` (opacidad 0.0), fundiendo el reflejo orgánicamente en la madera encerada.
   */
  _applyMirrorHeightFade(mat, fadeStartY = -0.02, fadeEndY = -0.2) {
    const startStr = Number(fadeStartY).toFixed(4);
    const endStr = Number(fadeEndY).toFixed(4);
    const spanStr = Math.max(0.01, fadeStartY - fadeEndY).toFixed(4);
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying float vMirrorWorldY;")
        .replace(
          "#include <project_vertex>",
          "#include <project_vertex>\nvMirrorWorldY = (modelMatrix * vec4(transformed, 1.0)).y;"
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vMirrorWorldY;")
        .replace(
          "#include <dithering_fragment>",
          `float _mFade = clamp((vMirrorWorldY - (${endStr})) / ${spanStr}, 0.0, 1.0);\nfloat _mSmooth = _mFade * _mFade * (3.0 - 2.0 * _mFade);\ngl_FragColor.a *= _mSmooth * _mFade;\n#include <dithering_fragment>`
        );
    };
    mat.customProgramCacheKey = () => `parquet-mirror-${startStr}-${endStr}`;
    return mat;
  }

  /**
   * Relieve sutil de golpes de martillo y textura estriada clásica de cabeza de clavo de carpintería.
   */
  _createNailHeadBumpTexture() {
    const s = 64;
    const c = document.createElement("canvas");
    c.width = s;
    c.height = s;
    const ctx = c.getContext("2d");
    const rand = mulberry32(55123);

    ctx.fillStyle = "#888888";
    ctx.fillRect(0, 0, s, s);

    // Finísima textura cruzada típica de la cabeza de clavo de acero + micro-marcas de martillo
    ctx.strokeStyle = "rgba(40, 40, 40, 0.28)";
    ctx.lineWidth = 1;
    for (let i = 4; i < s; i += 7) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, s);
      ctx.moveTo(0, i);
      ctx.lineTo(s, i);
      ctx.stroke();
    }

    // Ligeras mellas e imperfecciones de golpe de martillo
    for (let i = 0; i < 14; i++) {
      const mx = rand() * s;
      const my = rand() * s;
      const mr = 2 + rand() * 5;
      const g = ctx.createRadialGradient(mx, my, 0, mx, my, mr);
      g.addColorStop(0, rand() > 0.5 ? "rgba(210, 210, 210, 0.36)" : "rgba(50, 50, 50, 0.4)");
      g.addColorStop(1, "rgba(136, 136, 136, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(mx, my, mr, 0, Math.PI * 2);
      ctx.fill();
    }

    return new THREE.CanvasTexture(c);
  }

  /**
   * Halo circular muy tenue de desgaste/sombreado en la madera alrededor de la base de cada clavo.
   */
  _createNailWearTexture() {
    const s = 64;
    const c = document.createElement("canvas");
    c.width = s;
    c.height = s;
    const ctx = c.getContext("2d");
    const cx = s * 0.5;
    const cy = s * 0.5;

    const g = ctx.createRadialGradient(cx, cy, s * 0.14, cx, cy, s * 0.48);
    g.addColorStop(0, "rgba(14, 20, 8, 0.72)");
    g.addColorStop(0.52, "rgba(22, 30, 12, 0.34)");
    g.addColorStop(0.76, "rgba(186, 170, 128, 0.14)");
    g.addColorStop(1, "rgba(186, 170, 128, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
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

    // Leves marcas de uso artesanal y pátina en los bordes del listón si está habilitado
    if (palette.addWear) {
      for (let i = 0; i < 68; i++) {
        const sx = rand() * w;
        const sy = rand() * h;
        const sl = 8 + rand() * 28;
        const ang = (rand() - 0.5) * 0.5;
        cctx.strokeStyle =
          rand() > 0.32
            ? `rgba(38, 19, 6, ${0.11 + rand() * 0.14})`
            : `rgba(232, 198, 148, ${0.07 + rand() * 0.08})`;
        cctx.lineWidth = 0.8 + rand() * 1.4;
        cctx.beginPath();
        cctx.moveTo(sx, sy);
        cctx.lineTo(sx + Math.cos(ang) * sl, sy + Math.sin(ang) * sl);
        cctx.stroke();
      }
      // Pequeñas muescas/golpes muy sutiles en la madera barnizada
      for (let i = 0; i < 18; i++) {
        const dx = rand() * w;
        const dy = rand() * h;
        cctx.fillStyle = `rgba(34, 16, 5, ${0.12 + rand() * 0.12})`;
        cctx.beginPath();
        cctx.ellipse(dx, dy, 1.5 + rand() * 3.5, 0.9 + rand() * 1.8, rand() * Math.PI, 0, Math.PI * 2);
        cctx.fill();
      }
      // Sutil oscurecimiento longitudinal hacia los bordes del listón
      const edgeGrad = cctx.createLinearGradient(0, 0, 0, h);
      edgeGrad.addColorStop(0, "rgba(34, 17, 6, 0.28)");
      edgeGrad.addColorStop(0.18, "rgba(34, 17, 6, 0)");
      edgeGrad.addColorStop(0.82, "rgba(34, 17, 6, 0)");
      edgeGrad.addColorStop(1, "rgba(34, 17, 6, 0.3)");
      cctx.fillStyle = edgeGrad;
      cctx.fillRect(0, 0, w, h);
    }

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

  _getOrCreatePitchBundle(fieldType = "classic") {
    const key = FIELD_CONFIGS[fieldType] ? fieldType : "classic";
    if (!this.pitchBundles[key]) {
      const bundle = this._createPitchBundle(key);
      if (this.maxAniso && bundle.map) bundle.map.anisotropy = this.maxAniso;
      if (this.maxAniso && bundle.bumpMap) bundle.bumpMap.anisotropy = this.maxAniso;
      if (this.maxAniso && bundle.roughnessMap) bundle.roughnessMap.anisotropy = this.maxAniso;
      this.pitchBundles[key] = bundle;
    }
    return this.pitchBundles[key];
  }

  _drawGoalInteriors(ctx, fillStyle) {
    ctx.fillStyle = fillStyle;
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
  }

  _createPitchBundle(fieldType = "classic") {
    const scale = 1.8;
    const w = Math.round(BOARD.W * scale);
    const h = Math.round(BOARD.H * scale);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.scale(scale, scale);

    let bumpMap = this.frameWoodBundle.bumpMap;
    let roughnessMap = null;

    let mapCanvas = c;
    if (fieldType === "dirt") {
      const maps = this._paintDirtPitch(ctx, mulberry32(442019));
      bumpMap = maps.bumpMap;
      roughnessMap = maps.roughnessMap;
    } else if (fieldType === "concrete") {
      const maps = this._paintConcretePitch(ctx, mulberry32(618203));
      bumpMap = maps.bumpMap;
      roughnessMap = maps.roughnessMap;
    } else if (fieldType === "parquet") {
      const maps = this._paintParquetPitch(ctx, mulberry32(773901));
      bumpMap = maps.bumpMap;
      roughnessMap = maps.roughnessMap;
      // Caché offscreen en memoria: separa madera/líneas base de la capa compuesta con reflejos estáticos
      this.parquetBaseCanvas = c;
      this.parquetCompositeCanvas = document.createElement("canvas");
      this.parquetCompositeCanvas.width = w;
      this.parquetCompositeCanvas.height = h;
      this.parquetCompositeCanvas.getContext("2d").drawImage(c, 0, 0);
      this.parquetCacheKey = null;
      mapCanvas = this.parquetCompositeCanvas;
    } else if (fieldType === "turf") {
      const maps = this._paintTurfPitch(ctx, mulberry32(991247));
      bumpMap = maps.bumpMap;
      roughnessMap = maps.roughnessMap;
    } else {
      this._paintClassicPitch(ctx, mulberry32(19780421));
    }

    const map = new THREE.CanvasTexture(mapCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return { map, bumpMap, roughnessMap };
  }

  /**
   * Pre-renderiza en un canvas offscreen la capa estática del Parquet:
   * madera + líneas base (1 drawImage) + micro-sombras de contacto (1–2 px) + reflejos verticales
   * luminosos unificados (globalCompositeOperation = "lighter", scale(1, -0.45)) de todos los clavos
   * de jugadores, clavos de contorno, postes, arcos y marco interior.
   * Solo se regenera si cambia fieldType, formación, boardSeed, perspectiva (3D/2D) u orientación.
   */
  _rebuildParquetStaticCacheIfNeeded(force = false) {
    if (this.fieldType !== "parquet" || !this.parquetBaseCanvas || !this.parquetCompositeCanvas || !this.world) {
      return;
    }

    const cacheKey = `${this.world.formationKey}|${this.flipPerspective ? 1 : 0}|${this.viewMode}|${this.orientation}|${this.world.boardSeed || 0}`;
    if (!force && cacheKey === this.parquetCacheKey) return;
    this.parquetCacheKey = cacheKey;

    const comp = this.parquetCompositeCanvas;
    const ctx = comp.getContext("2d");
    const scale = comp.width / BOARD.W;

    // 1. Limpiar y copiar de un solo drawImage el piso de madera y líneas base desde el canvas oculto
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, comp.width, comp.height);
    ctx.drawImage(this.parquetBaseCanvas, 0, 0);

    ctx.save();
    ctx.scale(scale, scale);

    // Mapeo exacto al plano de la cancha (PlaneGeometry mide BOARD_W_3D - 0.06 x BOARD_H_3D - 0.06)
    const toTexX = (bx) => ((bx - 3) / (BOARD.W - 6)) * BOARD.W;
    const toTexY = (by) => ((by - 3) / (BOARD.H - 6)) * BOARD.H;

    // Dirección estrictamente vertical hacia abajo en pantalla (landscape = +Y, portrait = -X)
    const isPortrait = this.orientation === "portrait";
    const is2D = this.viewMode === "2d";
    const screenDownRot = isPortrait ? Math.PI * 0.5 : 0;
    const vScale = is2D ? -0.14 : -0.45;
    const lenFactor = is2D ? 0.3 : 1.0;

    // Recorte exacto al rectángulo de duela interior (sin invadir el entorno azul petróleo abierto)
    const innerL = toTexX(36);
    const innerR = toTexX(BOARD.W - 36);
    const innerT = toTexY(40);
    const innerB = toTexY(BOARD.H - 40);

    // ==================== PASE A: MICRO-SOMBRAS DE CONTACTO (1–2 px, sin sombras diagonales) ====================
    ctx.globalCompositeOperation = "source-over";

    const paintContactDot = (tx, ty, innerR0, outerR, peakAlpha) => {
      const cg = ctx.createRadialGradient(tx, ty, innerR0, tx, ty, outerR);
      cg.addColorStop(0, `rgba(18, 9, 2, ${peakAlpha})`);
      cg.addColorStop(0.76, `rgba(18, 9, 2, ${(peakAlpha * 0.55).toFixed(3)})`);
      cg.addColorStop(1, "rgba(18, 9, 2, 0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(tx, ty, outerR, 0, Math.PI * 2);
      ctx.fill();
    };

    for (const p of this.world.posts) {
      const tx = toTexX(p.x);
      const ty = toTexY(p.y);
      if (p.isGoalPost) {
        paintContactDot(tx, ty, 6.2, 10.6, 0.44);
      } else {
        paintContactDot(tx, ty, 2.2, 5.2, 0.46);
      }
    }
    for (const np of this.world.netPosts) {
      paintContactDot(toTexX(np.x), toTexY(np.y), 1.8, 4.4, 0.42);
    }
    for (const n of this.world.nails) {
      const vp = physicsToVisual(n.x, n.y, this.flipPerspective);
      paintContactDot(toTexX(vp.x), toTexY(vp.y), 6.2, 11.4, 0.44);
    }

    // ==================== PASE B: REFLEJOS VERTICALES UNIFICADOS EN PARQUET (scale(1, -0.45)) ====================
    ctx.save();
    ctx.beginPath();
    ctx.rect(innerL, innerT, innerR - innerL, innerB - innerT);
    ctx.clip();

    // 3. Reflejo vertical corto de los arcos (travesaños y redes laterales)
    const goalReflLen = 17 * lenFactor;
    if (goalReflLen > 2) {
      const gxL0 = toTexX(BOARD.FIELD_X - BOARD.GOAL_DEPTH);
      const gxL1 = toTexX(BOARD.FIELD_X);
      const gxR0 = toTexX(BOARD.FIELD_RIGHT);
      const gxR1 = toTexX(BOARD.FIELD_RIGHT + BOARD.GOAL_DEPTH);
      const gyTop = toTexY(BOARD.GOAL_TOP);
      const gyBot = toTexY(BOARD.GOAL_BOTTOM);

      const paintGoalRailRefl = (x0, x1, yRef, alpha) => {
        ctx.save();
        if (!isPortrait) {
          const gg = ctx.createLinearGradient(0, yRef, 0, yRef + goalReflLen);
          gg.addColorStop(0, `rgba(255, 248, 236, ${alpha})`);
          gg.addColorStop(0.5, `rgba(255, 242, 222, ${(alpha * 0.45).toFixed(3)})`);
          gg.addColorStop(1, "rgba(255, 242, 222, 0)");
          ctx.fillStyle = gg;
          ctx.fillRect(x0, yRef, x1 - x0, goalReflLen);
        } else {
          const gg = ctx.createLinearGradient(x1, 0, x1 - goalReflLen, 0);
          gg.addColorStop(0, `rgba(255, 248, 236, ${alpha})`);
          gg.addColorStop(0.5, `rgba(255, 242, 222, ${(alpha * 0.45).toFixed(3)})`);
          gg.addColorStop(1, "rgba(255, 242, 222, 0)");
          ctx.fillStyle = gg;
          ctx.fillRect(x1 - goalReflLen, gyTop, goalReflLen, gyBot - gyTop);
        }
        ctx.restore();
      };

      paintGoalRailRefl(gxL0, gxL1, gyTop, 0.22);
      paintGoalRailRefl(gxL0, gxL1, gyBot, 0.18);
      paintGoalRailRefl(gxR0, gxR1, gyTop, 0.22);
      paintGoalRailRefl(gxR0, gxR1, gyBot, 0.18);
    }

    // Helper unificado de reflejo vertical real (ctx.scale(1, -0.45)) que proyecta claramente
    // POR DEBAJO del borde frontal opaco de la arandela/base 3D, conservando colores reales
    // (azul/rojo nítidos en arandelas + acero metálico con brillo luminoso en el vástago).
    const absVScale = Math.abs(vScale);
    const paintParquetNailReflection = (tx, ty, {
      washerRgb = null,
      washerR = 0,
      baseR = 3.5,
      shaftW = 6.6,
      visibleDropPx = 25,
      washerAlpha = 0.36,
      steelAlpha = 0.36,
      luminousAlpha = 0.3,
      hasStringWrap = false
    }) => {
      ctx.save();
      ctx.translate(tx, ty);
      if (screenDownRot) ctx.rotate(screenDownRot);
      // Inversión vertical real: scale(1, -0.45) en 3D (en coordenadas locales, Y negativo proyecta hacia abajo en pantalla)
      ctx.scale(1, vScale);

      // Borde frontal de la geometría 3D en coordenadas locales pre-escala (para que el reflejo asome limpio por fuera)
      const rimLocalY = -((washerR > 0 ? washerR : baseR) * 0.92) / absVScale;
      const tipLocalY = rimLocalY - (visibleDropPx * lenFactor) / absVScale;

      // a) Reflejo de la arandela con su color real (source-over evita que el azul se vuelva beige sobre madera cálida)
      if (washerRgb && washerR > 0) {
        const wSpanLocal = (11.5 * lenFactor) / absVScale;
        const wCenterY = rimLocalY - wSpanLocal * 0.32;
        const wg = ctx.createLinearGradient(0, rimLocalY + 2, 0, rimLocalY - wSpanLocal);
        wg.addColorStop(0, `rgba(${washerRgb}, ${washerAlpha})`);
        wg.addColorStop(0.45, `rgba(${washerRgb}, ${(washerAlpha * 0.52).toFixed(3)})`);
        wg.addColorStop(1, `rgba(${washerRgb}, 0)`);

        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.ellipse(0, wCenterY, washerR * 1.06, wSpanLocal * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();

        // Toque especular sutil sobre el borde reflejado de la arandela
        ctx.globalCompositeOperation = "lighter";
        const hg = ctx.createLinearGradient(0, rimLocalY, 0, rimLocalY - wSpanLocal * 0.65);
        hg.addColorStop(0, "rgba(255, 250, 240, 0.16)");
        hg.addColorStop(1, "rgba(255, 250, 240, 0)");
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.ellipse(0, rimLocalY - wSpanLocal * 0.2, washerR * 0.78, wSpanLocal * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // b) Cuerpo metálico del vástago reflejado (source-over tono acero pulido visible sobre parquet cálido)
      ctx.globalCompositeOperation = "source-over";
      const sg = ctx.createLinearGradient(0, rimLocalY, 0, tipLocalY);
      sg.addColorStop(0, `rgba(224, 232, 244, ${steelAlpha})`);
      sg.addColorStop(0.45, `rgba(204, 214, 228, ${(steelAlpha * 0.5).toFixed(3)})`);
      sg.addColorStop(1, "rgba(196, 206, 220, 0)");

      ctx.strokeStyle = sg;
      ctx.lineCap = "round";
      ctx.lineWidth = shaftW;
      ctx.beginPath();
      ctx.moveTo(0, rimLocalY);
      ctx.lineTo(0, tipLocalY);
      ctx.stroke();

      // c) Núcleo especular luminoso (lighter) coherente con el reflejo aditivo de la pelota
      ctx.globalCompositeOperation = "lighter";
      const coreEndY = rimLocalY + (tipLocalY - rimLocalY) * 0.78;
      const cg = ctx.createLinearGradient(0, rimLocalY, 0, coreEndY);
      cg.addColorStop(0, `rgba(255, 253, 246, ${luminousAlpha})`);
      cg.addColorStop(0.5, `rgba(255, 246, 230, ${(luminousAlpha * 0.42).toFixed(3)})`);
      cg.addColorStop(1, "rgba(255, 246, 230, 0)");

      ctx.strokeStyle = cg;
      ctx.lineWidth = Math.max(2.0, shaftW * 0.46);
      ctx.beginPath();
      ctx.moveTo(0, rimLocalY);
      ctx.lineTo(0, coreEndY);
      ctx.stroke();

      // d) Reflejo de la liga blanca enrollada en los postes perimetrales
      if (hasStringWrap) {
        const sy = rimLocalY + (tipLocalY - rimLocalY) * 0.42;
        const sr = shaftW * 0.85;
        ctx.globalCompositeOperation = "source-over";
        const eg = ctx.createRadialGradient(0, sy, 0.5, 0, sy, sr);
        eg.addColorStop(0, "rgba(252, 248, 240, 0.30)");
        eg.addColorStop(1, "rgba(252, 248, 240, 0)");
        ctx.fillStyle = eg;
        ctx.beginPath();
        ctx.ellipse(0, sy, sr * 1.15, sr * 0.7, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    };

    // 4. TODOS los clavos del perímetro/borde y los 4 postes de los arcos
    for (const p of this.world.posts) {
      const tx = toTexX(p.x);
      const ty = toTexY(p.y);
      if (p.isGoalPost) {
        const washerRgb = p.goalSide === 1 ? "24, 130, 252" : "236, 52, 38";
        paintParquetNailReflection(tx, ty, {
          washerRgb,
          washerR: 9.2,
          baseR: 3.5,
          shaftW: 7.2,
          visibleDropPx: 27,
          washerAlpha: 0.36,
          steelAlpha: 0.36,
          luminousAlpha: 0.3,
          hasStringWrap: false
        });
      } else {
        paintParquetNailReflection(tx, ty, {
          washerRgb: null,
          washerR: 0,
          baseR: 3.5,
          shaftW: 7.0,
          visibleDropPx: 26,
          steelAlpha: 0.35,
          luminousAlpha: 0.28,
          hasStringWrap: true
        });
      }
    }

    // 5. TODOS los postes traseros de ambos arcos
    for (const np of this.world.netPosts) {
      paintParquetNailReflection(toTexX(np.x), toTexY(np.y), {
        washerRgb: null,
        washerR: 0,
        baseR: 2.7,
        shaftW: 5.4,
        visibleDropPx: 22,
        steelAlpha: 0.31,
        luminousAlpha: 0.24
      });
    }

    // 6. TODOS los clavos de jugadores (equipo Azul y equipo Rojo, respetando flipPerspective online)
    for (const n of this.world.nails) {
      const vp = physicsToVisual(n.x, n.y, this.flipPerspective);
      const isBlue = this.flipPerspective ? n.team === 2 : n.team === 1;
      const washerRgb = isBlue ? "37, 99, 235" : "220, 38, 38";
      paintParquetNailReflection(toTexX(vp.x), toTexY(vp.y), {
        washerRgb,
        washerR: 14.3,
        baseR: 7.2,
        shaftW: 13.6,
        visibleDropPx: 30,
        washerAlpha: 0.38,
        steelAlpha: 0.38,
        luminousAlpha: 0.32
      });
    }

    ctx.restore(); // fin del clip interior
    ctx.restore();

    const bundle = this.pitchBundles.parquet;
    if (bundle && bundle.map) {
      bundle.map.needsUpdate = true;
    }
  }

  _paintClassicPitch(ctx, rand) {
    // Verde oliva profundo y saturado (alto contraste contra clavos metálicos, tiza y pelota)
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

    // Decoloración y desgaste perceptible (zonas ligeramente deslavadas en círculo central y áreas)
    const wearSpots = [
      [BOARD.CENTER_X, BOARD.CENTER_Y, 108, 0.17],
      [BOARD.CENTER_X + 18, BOARD.CENTER_Y - 12, 62, 0.11],
      [BOARD.FIELD_X + 86, BOARD.CENTER_Y, 96, 0.16],
      [BOARD.FIELD_X + 42, BOARD.CENTER_Y + 8, 54, 0.12],
      [BOARD.FIELD_RIGHT - 86, BOARD.CENTER_Y, 96, 0.16],
      [BOARD.FIELD_RIGHT - 42, BOARD.CENTER_Y - 8, 54, 0.12],
      [BOARD.CENTER_X - 185, BOARD.CENTER_Y + 26, 78, 0.075],
      [BOARD.CENTER_X + 185, BOARD.CENTER_Y - 26, 78, 0.075]
    ];
    for (const [wx, wy, wr, alpha] of wearSpots) {
      const wg = ctx.createRadialGradient(wx, wy, 4, wx, wy, wr);
      wg.addColorStop(0, `rgba(202, 186, 138, ${alpha})`);
      wg.addColorStop(0.55, `rgba(168, 158, 114, ${alpha * 0.52})`);
      wg.addColorStop(1, "rgba(168, 158, 114, 0)");
      ctx.fillStyle = wg;
      ctx.beginPath();
      ctx.arc(wx, wy, wr, 0, Math.PI * 2);
      ctx.fill();
    }

    // Marcas suaves de rodadura de pelota y micro-rayones (especialmente en centro y áreas)
    for (let i = 0; i < 118; i++) {
      const zone = rand();
      let sx, sy;
      if (zone < 0.4) {
        sx = BOARD.CENTER_X + (rand() - 0.5) * 280;
        sy = BOARD.CENTER_Y + (rand() - 0.5) * 230;
      } else if (zone < 0.68) {
        sx = BOARD.FIELD_X + 20 + rand() * 190;
        sy = BOARD.CENTER_Y + (rand() - 0.5) * 260;
      } else if (zone < 0.94) {
        sx = BOARD.FIELD_RIGHT - 210 + rand() * 190;
        sy = BOARD.CENTER_Y + (rand() - 0.5) * 260;
      } else {
        sx = BOARD.FIELD_X + rand() * (BOARD.FIELD_RIGHT - BOARD.FIELD_X);
        sy = BOARD.FIELD_Y + rand() * (BOARD.FIELD_BOTTOM - BOARD.FIELD_Y);
      }
      const ang = rand() * Math.PI * 2;
      const len = 18 + rand() * 72;
      const cxp = sx + Math.cos(ang + 0.24) * len * 0.5;
      const cyp = sy + Math.sin(ang + 0.24) * len * 0.5;
      const ex = sx + Math.cos(ang) * len;
      const ey = sy + Math.sin(ang) * len;

      ctx.strokeStyle =
        rand() > 0.3
          ? `rgba(224, 214, 176, ${0.042 + rand() * 0.044})`
          : `rgba(18, 28, 10, ${0.042 + rand() * 0.042})`;
      ctx.lineWidth = 0.9 + rand() * 1.9;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(cxp, cyp, ex, ey);
      ctx.stroke();
    }

    // Finas rayitas y polvo sutil de tiza por uso de la pelota
    for (let i = 0; i < 1800; i++) {
      const gx = rand() * BOARD.W;
      const gy = rand() * BOARD.H;
      ctx.fillStyle = rand() > 0.52 ? "rgba(255,250,235,0.038)" : "rgba(12,18,8,0.05)";
      ctx.fillRect(gx, gy, 1.5, 1.5);
    }

    this._drawGoalInteriors(ctx, "rgba(15, 24, 9, 0.48)");
    this._drawFieldChalkMarkings(ctx, rand);

    // Oclusión ambiental horneada pegada al borde interno del cajón de roble
    ctx.save();
    const aoDepth = 38;
    const innerL = 34;
    const innerR = BOARD.W - 34;
    const innerT = 36;
    const innerB = BOARD.H - 36;
    const drawAO = (x0, y0, x1, y1, rx, ry, rw, rh) => {
      const g = ctx.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, "rgba(10, 14, 5, 0.46)");
      g.addColorStop(0.42, "rgba(10, 14, 5, 0.16)");
      g.addColorStop(1, "rgba(10, 14, 5, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(rx, ry, rw, rh);
    };
    drawAO(0, innerT, 0, innerT + aoDepth, innerL, innerT, innerR - innerL, aoDepth);
    drawAO(0, innerB, 0, innerB - aoDepth, innerL, innerB - aoDepth, innerR - innerL, aoDepth);
    drawAO(innerL, 0, innerL + aoDepth, 0, innerL, innerT, aoDepth, innerB - innerT);
    drawAO(innerR, 0, innerR - aoDepth, 0, innerR - aoDepth, innerT, aoDepth, innerB - innerT);
    ctx.restore();
  }

  /**
   * Recorta limpiamente la superficie jugable en las canchas abiertas (con borde suave o nítido)
   * para integrarse sin costuras sobre `openSurroundMesh`.
   */
  _maskOpenPitchCanvas(ctx, { padX = 56, padY = 26, feather = 0, borderColor = null }) {
    const x0 = BOARD.FIELD_X - padX;
    const y0 = BOARD.FIELD_Y - padY;
    const rw = BOARD.FIELD_W + padX * 2;
    const rh = BOARD.FIELD_H + padY * 2;

    if (borderColor) {
      ctx.save();
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 3.2;
      ctx.strokeRect(x0 + 1.6, y0 + 1.6, rw - 3.2, rh - 3.2);
      ctx.restore();
    }

    ctx.save();
    ctx.globalCompositeOperation = "destination-in";
    if (feather > 0) {
      const mCanvas = document.createElement("canvas");
      mCanvas.width = BOARD.W;
      mCanvas.height = BOARD.H;
      const mctx = mCanvas.getContext("2d");
      mctx.filter = `blur(${feather}px)`;
      mctx.fillStyle = "#ffffff";
      mctx.fillRect(x0 + feather * 0.5, y0 + feather * 0.5, rw - feather, rh - feather);
      ctx.drawImage(mCanvas, 0, 0);
    } else {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x0, y0, rw, rh);
    }
    ctx.restore();
  }

  /**
   * Aplica desgaste orgánico por ruido fBm sobre un canvas auxiliar de líneas pintadas,
   * creando erosión natural, porosidad de sustrato y opacidad irregular (sin cuadraditos artificiales).
   */
  _erodePaintLayer(lineCanvas, seed, strength = 0.55, wearZones = [], options = {}) {
    const w = lineCanvas.width;
    const h = lineCanvas.height;
    const lctx = lineCanvas.getContext("2d");
    const img = lctx.getImageData(0, 0, w, h);
    const d = img.data;
    const invW = BOARD.W / w;
    const invH = BOARD.H / h;
    const poreStrength = options.poreStrength || 0;
    const minKeep = options.minKeep ?? 0.12;

    for (let y = 0; y < h; y++) {
      const ly = y * invH;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const a = d[idx + 3];
        if (a < 2) continue;
        const lx = x * invW;
        const macro = fbm2D(lx * 0.022, ly * 0.022, seed, 3);
        const micro = valueNoise2D(lx * 0.16, ly * 0.16, seed + 41);
        const grain = hash2D(x, y, seed + 89);

        let wearBoost = 0;
        for (let z = 0; z < wearZones.length; z++) {
          const wz = wearZones[z];
          const dist = Math.hypot(lx - wz[0], ly - wz[1]);
          if (dist < wz[2]) {
            const f = 1 - dist / wz[2];
            wearBoost = Math.max(wearBoost, f * f * wz[3]);
          }
        }

        // Ruido continuo que produce partes suavemente desvanecidas, micro-descascarado y porosidad
        let poreBreak = 0;
        if (poreStrength > 0) {
          const finePore = valueNoise2D(lx * 0.55, ly * 0.55, seed + 173);
          const chip = hash2D(x >> 1, y >> 1, seed + 227);
          const edgeFactor = a < 215 ? 1.55 : 1.0; // Bordes del trazo más irregulares sobre hormigón poroso
          poreBreak =
            (Math.max(0, 0.54 - finePore) * 1.35 + (chip < 0.14 ? 0.42 : 0)) *
            poreStrength *
            edgeFactor;
        }

        const erosion = Math.max(
          0,
          (0.58 - macro) * 1.45 +
            (0.5 - micro) * 0.65 +
            (grain - 0.5) * (0.28 + poreStrength * 0.22) +
            wearBoost +
            poreBreak
        );
        const keep = Math.max(minKeep, Math.min(1, 1 - erosion * strength));
        d[idx + 3] = Math.round(a * keep);
      }
    }
    lctx.putImageData(img, 0, 0);
  }

  /**
   * Cancha de Tierra (Pichanga de barrio): tierra compactada natural mediante fBm multicapa
   * con variaciones reales entre arcilla oscura y polvo seco claro, más líneas de cal desgastadas.
   */
  _paintDirtPitch(ctx, rand) {
    const pw = 672;
    const ph = 408;
    const baseC = document.createElement("canvas");
    baseC.width = pw;
    baseC.height = ph;
    const bctx = baseC.getContext("2d");

    const bumpC = document.createElement("canvas");
    bumpC.width = pw;
    bumpC.height = ph;
    const bumpCtx = bumpC.getContext("2d");

    const roughC = document.createElement("canvas");
    roughC.width = pw;
    roughC.height = ph;
    const roughCtx = roughC.getContext("2d");

    const cImg = bctx.createImageData(pw, ph);
    const bImg = bumpCtx.createImageData(pw, ph);
    const rImg = roughCtx.createImageData(pw, ph);
    const cd = cImg.data;
    const bd = bImg.data;
    const rd = rImg.data;

    const sx = BOARD.W / pw;
    const sy = BOARD.H / ph;

    for (let y = 0; y < ph; y++) {
      const ly = y * sy;
      const ny = (ly - BOARD.CENTER_Y) / (BOARD.H * 0.5);
      for (let x = 0; x < pw; x++) {
        const lx = x * sx;
        const nx = (lx - BOARD.CENTER_X) / (BOARD.W * 0.5);

        // Domain warping orgánico para manchas naturales de tierra húmeda/compactada vs polvo seco
        const warpX = (fbm2D(lx * 0.0085, ly * 0.0085, 4411, 3) - 0.5) * 34;
        const warpY = (fbm2D(lx * 0.0085 + 17.3, ly * 0.0085 - 9.1, 4457, 3) - 0.5) * 34;
        const wx = lx + warpX;
        const wy = ly + warpY;

        const macroSoil = fbm2D(wx * 0.011, wy * 0.011, 4501, 4);
        const midClod = fbm2D(wx * 0.038, wy * 0.038, 4603, 4);
        const fineSand = valueNoise2D(lx * 0.24, ly * 0.24, 4709);
        const microGrit = hash2D(x, y, 4813);

        // Desgaste orgánico natural en las áreas chicas y círculo central (bordes irregulares por ruido)
        const noiseRad = (macroSoil - 0.5) * 42;
        const dCenter = Math.hypot(lx - BOARD.CENTER_X, ly - BOARD.CENTER_Y) + noiseRad;
        const dLeftBox = Math.hypot((lx - (BOARD.FIELD_X + 74)) * 1.15, ly - BOARD.CENTER_Y) + noiseRad;
        const dRightBox = Math.hypot((lx - (BOARD.FIELD_RIGHT - 74)) * 1.15, ly - BOARD.CENTER_Y) + noiseRad;
        const wearCenter = Math.max(0, 1 - dCenter / 138);
        const wearLeft = Math.max(0, 1 - dLeftBox / 128);
        const wearRight = Math.max(0, 1 - dRightBox / 128);
        const dustyWear = Math.min(1, Math.pow(Math.max(wearCenter, wearLeft, wearRight), 1.45));

        // Mezcla tonal realista: arcilla compactada oscura (#7e4d2b) -> tierra ocre (#a87346) -> polvo seco (#caa072)
        const dryMix = Math.max(0, Math.min(1, macroSoil * 0.62 + midClod * 0.38 + dustyWear * 0.34 - 0.14));
        const rBase = 122 + dryMix * 84 + (fineSand - 0.5) * 16 + (microGrit - 0.5) * 11;
        const gBase = 76 + dryMix * 76 + (fineSand - 0.5) * 13 + (microGrit - 0.5) * 9;
        const bBase = 44 + dryMix * 60 + (fineSand - 0.5) * 10 + (microGrit - 0.5) * 7;

        // Sutil viñeta cálida natural hacia el perímetro de la cancha
        const edgeDist = Math.min(1, Math.hypot(nx * 0.85, ny * 0.92));
        const vig = 1 - Math.pow(edgeDist, 2.2) * 0.22;

        const idx = (y * pw + x) * 4;
        cd[idx] = Math.max(0, Math.min(255, rBase * vig));
        cd[idx + 1] = Math.max(0, Math.min(255, gBase * vig));
        cd[idx + 2] = Math.max(0, Math.min(255, bBase * vig));
        cd[idx + 3] = 255;

        // Relieve (bumpMap): ondulaciones suaves del terreno + textura arenosa fina
        const bumpVal = Math.max(
          0,
          Math.min(255, Math.round(92 + midClod * 86 + fineSand * 48 + (microGrit - 0.5) * 34 - dustyWear * 20))
        );
        bd[idx] = bumpVal;
        bd[idx + 1] = bumpVal;
        bd[idx + 2] = bumpVal;
        bd[idx + 3] = 255;

        // Rugosidad: tierra seca mate (225–252), zonas pisoteadas/compactadas ligeramente menos ásperas (~202)
        const roughVal = Math.max(
          188,
          Math.min(255, Math.round(238 - dustyWear * 24 + (midClod - 0.5) * 26 + (microGrit - 0.5) * 14))
        );
        rd[idx] = roughVal;
        rd[idx + 1] = roughVal;
        rd[idx + 2] = roughVal;
        rd[idx + 3] = 255;
      }
    }

    bctx.putImageData(cImg, 0, 0);
    bumpCtx.putImageData(bImg, 0, 0);
    roughCtx.putImageData(rImg, 0, 0);

    ctx.drawImage(baseC, 0, 0, BOARD.W, BOARD.H);

    // Líneas de cal blanca en capa separada con bordes suaves y erosión orgánica por ruido
    const limeC = document.createElement("canvas");
    limeC.width = pw;
    limeC.height = ph;
    const lctx = limeC.getContext("2d");
    lctx.scale(pw / BOARD.W, ph / BOARD.H);

    // Halo externo espolvoreado suave de cal
    lctx.save();
    lctx.filter = "blur(1.4px)";
    this._drawFieldChalkMarkings(lctx, rand, {
      widthScale: 1.55,
      jitterScale: 1.9,
      wearChance: 0.38,
      baseAlpha: 0.42
    });
    lctx.restore();

    // Núcleo irregular de cal blanca
    this._drawFieldChalkMarkings(lctx, rand, {
      widthScale: 1.08,
      jitterScale: 1.45,
      wearChance: 0.34,
      baseAlpha: 0.82
    });

    this._erodePaintLayer(limeC, 4931, 0.92, [
      [BOARD.CENTER_X, BOARD.CENTER_Y, 130, 0.42],
      [BOARD.FIELD_X + 68, BOARD.CENTER_Y, 120, 0.48],
      [BOARD.FIELD_RIGHT - 68, BOARD.CENTER_Y, 120, 0.48]
    ]);
    ctx.drawImage(limeC, 0, 0, BOARD.W, BOARD.H);

    // Fusión orgánica suave (sin corte rectangular duro) de la tierra interior hacia el suelo exterior
    this._maskOpenPitchCanvas(ctx, { padX: 74, padY: 42, feather: 36 });

    return {
      bumpMap: new THREE.CanvasTexture(bumpC),
      roughnessMap: new THREE.CanvasTexture(roughC)
    };
  }

  /**
   * Multicancha de Colegio (Cemento realista): losas de hormigón colado con variación tonal por paño,
   * textura granular mineral, manchas suaves de uso/lluvia, juntas con relieve, micro-fisuras discretas
   * y demarcaciones deportivas con desgaste natural sobre el poro del cemento (cero aspecto vectorial).
   */
  _paintConcretePitch(ctx, rand) {
    const pw = 960;
    const ph = 584;
    const baseC = document.createElement("canvas");
    baseC.width = pw;
    baseC.height = ph;
    const bctx = baseC.getContext("2d");

    const bumpC = document.createElement("canvas");
    bumpC.width = pw;
    bumpC.height = ph;
    const bumpCtx = bumpC.getContext("2d");

    const roughC = document.createElement("canvas");
    roughC.width = pw;
    roughC.height = ph;
    const roughCtx = roughC.getContext("2d");

    const cImg = bctx.createImageData(pw, ph);
    const bImg = bumpCtx.createImageData(pw, ph);
    const rImg = roughCtx.createImageData(pw, ph);
    const cd = cImg.data;
    const bd = bImg.data;
    const rd = rImg.data;

    const sx = BOARD.W / pw;
    const sy = BOARD.H / ph;

    // Límites de paños de losa (4 columnas x 3 filas) para dar micro-variación real entre coladas de hormigón
    const jXs = [
      BOARD.FIELD_X + BOARD.FIELD_W * 0.25,
      BOARD.CENTER_X,
      BOARD.FIELD_X + BOARD.FIELD_W * 0.75
    ];
    const jYs = [
      BOARD.FIELD_Y + BOARD.FIELD_H * 0.33,
      BOARD.FIELD_Y + BOARD.FIELD_H * 0.67
    ];
    const slabTone = [];
    for (let sr = 0; sr < 3; sr++) {
      for (let sc = 0; sc < 4; sc++) {
        slabTone.push({
          lum: (hash2D(sc * 7 + 3, sr * 11 + 5, 6803) - 0.5) * 9.5,
          warm: (hash2D(sc * 13 + 1, sr * 5 + 9, 6841) - 0.5) * 4.2
        });
      }
    }

    for (let y = 0; y < ph; y++) {
      const ly = y * sy;
      const ny = (ly - BOARD.CENTER_Y) / (BOARD.H * 0.5);
      const slabRow = ly < jYs[0] ? 0 : ly < jYs[1] ? 1 : 2;
      for (let x = 0; x < pw; x++) {
        const lx = x * sx;
        const nx = (lx - BOARD.CENTER_X) / (BOARD.W * 0.5);
        const slabCol = lx < jXs[0] ? 0 : lx < jXs[1] ? 1 : lx < jXs[2] ? 2 : 3;
        const sTone = slabTone[slabRow * 4 + slabCol];

        // Manchas orgánicas de intemperie, lluvia y desgaste por zonas amplias + grano mineral real
        const warpX = (fbm2D(lx * 0.0044, ly * 0.0044, 6101, 3) - 0.5) * 48;
        const warpY = (fbm2D(lx * 0.0044 + 11.4, ly * 0.0044 + 5.2, 6143, 3) - 0.5) * 48;
        const blotch = fbm2D((lx + warpX) * 0.0062, (ly + warpY) * 0.0062, 6197, 4);
        const dampStain = fbm2D((lx - warpY * 0.6) * 0.013, (ly + warpX * 0.6) * 0.013, 6229, 3);
        const trowel = fbm2D(lx * 0.028, ly * 0.028, 6257, 3);
        const coarseAgg = valueNoise2D(lx * 0.17, ly * 0.17, 6299);
        const aggregate = valueNoise2D(lx * 0.42, ly * 0.42, 6311);
        const finePore = hash2D(x, y, 6373);
        // Pequeñas motas minerales (arena/gravilla fina del hormigón)
        const mineralSpeck = finePore > 0.945 ? 11 : finePore < 0.06 ? -13 : 0;

        // Zonas pulidas por pisadas y juego cotidiano (centro y áreas) + leve oscurecimiento perimetral
        const wearNoise = (blotch - 0.5) * 70;
        const dCenter = Math.hypot((lx - BOARD.CENTER_X) * 0.72, ly - BOARD.CENTER_Y) + wearNoise;
        const dLeft = Math.hypot((lx - (BOARD.FIELD_X + 115)) * 0.95, ly - BOARD.CENTER_Y) + wearNoise;
        const dRight = Math.hypot((lx - (BOARD.FIELD_RIGHT - 115)) * 0.95, ly - BOARD.CENTER_Y) + wearNoise;
        const polish = Math.min(
          1,
          Math.pow(Math.max(0, 1 - Math.min(dCenter / 245, dLeft / 185, dRight / 185)), 1.25)
        );
        const waterDark = Math.max(0, 0.42 - dampStain) * 28;

        // Hormigón gris medio realista con micro-variación por losa y grano mineral
        const lum =
          134 +
          sTone.lum +
          (blotch - 0.5) * 26 +
          (trowel - 0.5) * 12 +
          (coarseAgg - 0.5) * 10 +
          (aggregate - 0.5) * 11 +
          (finePore - 0.5) * 9 +
          mineralSpeck +
          polish * 7 -
          waterDark;

        // Matices minerales cálidos/fríos sutiles propios del cemento envejecido al sol
        const warmTint = sTone.warm + (blotch - 0.5) * 5.2 - (dampStain - 0.5) * 3.0;
        const edgeDist = Math.min(1, Math.hypot(nx * 0.86, ny * 0.93));
        const vig = 1 - Math.pow(edgeDist, 2.3) * 0.14;

        const idx = (y * pw + x) * 4;
        cd[idx] = Math.max(0, Math.min(255, (lum + warmTint) * vig));
        cd[idx + 1] = Math.max(0, Math.min(255, (lum + warmTint * 0.35 + 1.0) * vig));
        cd[idx + 2] = Math.max(0, Math.min(255, (lum - warmTint * 0.3 + 2.5) * vig));
        cd[idx + 3] = 255;

        // Relieve poroso mineral fino más nítido (más liso en zonas pulidas por tráfico)
        const poreRelief =
          108 +
          trowel * 42 +
          coarseAgg * 34 +
          aggregate * 46 +
          (finePore - 0.5) * 48 +
          mineralSpeck * 1.4;
        const bumpVal = Math.max(0, Math.min(255, Math.round(poreRelief * (1 - polish * 0.22) + polish * 28)));
        bd[idx] = bumpVal;
        bd[idx + 1] = bumpVal;
        bd[idx + 2] = bumpVal;
        bd[idx + 3] = 255;

        // Rugosidad: cemento poroso mate con variación natural entre parches húmedos/pulidos y árido áspero
        const roughVal = Math.max(
          194,
          Math.min(250, Math.round(228 - polish * 26 + (trowel - 0.5) * 20 + (aggregate - 0.5) * 16 + (finePore - 0.5) * 14))
        );
        rd[idx] = roughVal;
        rd[idx + 1] = roughVal;
        rd[idx + 2] = roughVal;
        rd[idx + 3] = 255;
      }
    }

    bctx.putImageData(cImg, 0, 0);
    bumpCtx.putImageData(bImg, 0, 0);
    roughCtx.putImageData(rImg, 0, 0);

    ctx.drawImage(baseC, 0, 0, BOARD.W, BOARD.H);

    // Manchas sutiles de uso, suciedad de bordes y marcas de calzado/rodadura sobre el hormigón
    ctx.save();
    for (let i = 0; i < 22; i++) {
      const sx0 = BOARD.FIELD_X - 24 + rand() * (BOARD.FIELD_W + 48);
      const sy0 = BOARD.FIELD_Y - 12 + rand() * (BOARD.FIELD_H + 24);
      const rad = 28 + rand() * 88;
      const g = ctx.createRadialGradient(sx0, sy0, 4, sx0, sy0, rad);
      const isDark = rand() > 0.38;
      const col = isDark ? "56, 58, 54" : "188, 186, 178";
      const al = isDark ? 0.045 + rand() * 0.05 : 0.04 + rand() * 0.045;
      g.addColorStop(0, `rgba(${col}, ${al.toFixed(3)})`);
      g.addColorStop(0.55, `rgba(${col}, ${(al * 0.4).toFixed(3)})`);
      g.addColorStop(1, `rgba(${col}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(sx0, sy0, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    // Raspones sutiles de suela de goma en zonas de juego
    for (let i = 0; i < 42; i++) {
      const mx = BOARD.FIELD_X + 35 + rand() * (BOARD.FIELD_W - 70);
      const my = BOARD.FIELD_Y + 35 + rand() * (BOARD.FIELD_H - 70);
      const ang = rand() * Math.PI * 2;
      const len = 10 + rand() * 28;
      ctx.strokeStyle = `rgba(42, 44, 46, ${(0.045 + rand() * 0.055).toFixed(3)})`;
      ctx.lineWidth = 1.2 + rand() * 1.8;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.quadraticCurveTo(
        mx + Math.cos(ang + 0.35) * len * 0.5,
        my + Math.sin(ang + 0.35) * len * 0.5,
        mx + Math.cos(ang) * len,
        my + Math.sin(ang) * len
      );
      ctx.stroke();
    }
    ctx.restore();

    // Juntas de dilatación realistas (ranura oscura + bisel sutil desgastado y variaciones orgánicas)
    ctx.save();
    const drawExpansionJoint = (x0, y0, x1, y1) => {
      const steps = 32;
      for (let i = 0; i < steps; i++) {
        const t0 = i / steps;
        const t1 = (i + 1) / steps;
        const ax = x0 + (x1 - x0) * t0;
        const ay = y0 + (y1 - y0) * t0;
        const bx = x0 + (x1 - x0) * t1;
        const by = y0 + (y1 - y0) * t1;
        const alpha = 0.2 + rand() * 0.16;
        // Borde iluminado adyacente muy suave
        ctx.strokeStyle = `rgba(186, 188, 184, ${(alpha * 0.55).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(ax + 1.1, ay + 1.1);
        ctx.lineTo(bx + 1.1, by + 1.1);
        ctx.stroke();
        // Hendidura oscura de la junta
        ctx.strokeStyle = `rgba(44, 48, 48, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.3 + rand() * 0.6;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
    };
    for (const jx of jXs) {
      drawExpansionJoint(jx, BOARD.FIELD_Y - 22, jx, BOARD.FIELD_BOTTOM + 22);
    }
    for (const jy of jYs) {
      drawExpansionJoint(BOARD.FIELD_X - 52, jy, BOARD.FIELD_RIGHT + 52, jy);
    }

    // 4 micro-fisuras capilares discretas cerca del borde del hormigón (sin ensuciar el centro)
    const crackOrigins = [
      [BOARD.FIELD_X + 26, BOARD.FIELD_Y + 14, 0.72, 64],
      [BOARD.FIELD_RIGHT - 42, BOARD.FIELD_BOTTOM - 18, -2.35, 58],
      [BOARD.CENTER_X + 122, BOARD.FIELD_Y + 6, 1.48, 46],
      [BOARD.FIELD_X + 185, BOARD.FIELD_BOTTOM - 8, -1.62, 52]
    ];
    for (const [cx0, cy0, baseAng, totalLen] of crackOrigins) {
      ctx.strokeStyle = "rgba(42, 44, 43, 0.28)";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      let px = cx0;
      let py = cy0;
      let ang = baseAng;
      ctx.moveTo(px, py);
      const segs = 12;
      for (let s = 0; s < segs; s++) {
        ang += (rand() - 0.5) * 0.55;
        px += Math.cos(ang) * (totalLen / segs);
        py += Math.sin(ang) * (totalLen / segs);
        ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.restore();

    this._drawGoalInteriors(ctx, "rgba(40, 44, 48, 0.30)");

    // Líneas secundarias deportivas de multicancha: vóleibol azul envejecido + básquetbol naranjo gastado (simétrico)
    const linesC = document.createElement("canvas");
    linesC.width = pw;
    linesC.height = ph;
    const lctx = linesC.getContext("2d");
    lctx.scale(pw / BOARD.W, ph / BOARD.H);

    const fx = BOARD.FIELD_X;
    const fy = BOARD.FIELD_Y;
    const fr = BOARD.FIELD_RIGHT;
    const fb = BOARD.FIELD_BOTTOM;
    const cx = BOARD.CENTER_X;
    const cy = BOARD.CENTER_Y;

    const paintMultisportStrokes = (targetCtx, widthOffset = 0, alphaMul = 1) => {
      targetCtx.save();
      targetCtx.lineCap = "round";
      targetCtx.lineJoin = "round";
      targetCtx.lineWidth = 4.3 + widthOffset;

      // Cancha interior de vóleibol en azul pintura acrílica ligeramente envejecida
      targetCtx.strokeStyle = `rgba(48, 96, 178, ${(0.64 * alphaMul).toFixed(3)})`;
      const vMarginX = 94;
      const vMarginY = 58;
      targetCtx.strokeRect(fx + vMarginX, fy + vMarginY, fr - fx - vMarginX * 2, fb - fy - vMarginY * 2);
      targetCtx.beginPath();
      targetCtx.moveTo(cx - 118, fy + vMarginY);
      targetCtx.lineTo(cx - 118, fb - vMarginY);
      targetCtx.moveTo(cx + 118, fy + vMarginY);
      targetCtx.lineTo(cx + 118, fb - vMarginY);
      targetCtx.stroke();

      // Llaves, tiros libres y arcos de triple de básquetbol en naranjo terroso realista (ambos lados idénticos)
      targetCtx.strokeStyle = `rgba(202, 94, 42, ${(0.78 * alphaMul).toFixed(3)})`;
      const drawKey = (baseX, dir) => {
        targetCtx.beginPath();
        targetCtx.moveTo(baseX, cy - 86);
        targetCtx.lineTo(baseX + dir * 172, cy - 56);
        targetCtx.lineTo(baseX + dir * 172, cy + 56);
        targetCtx.lineTo(baseX, cy + 86);
        targetCtx.stroke();
        targetCtx.beginPath();
        targetCtx.arc(baseX + dir * 172, cy, 56, 0, Math.PI * 2);
        targetCtx.stroke();
      };
      drawKey(fx, 1);
      drawKey(fr, -1);

      const threeR = 222;
      const threeAng = 1.18;
      const cornerYOff = Math.sin(threeAng) * threeR;
      const leftArcEndX = fx + 28 + Math.cos(threeAng) * threeR;
      const rightArcEndX = fr - 28 - Math.cos(threeAng) * threeR;
      targetCtx.beginPath();
      targetCtx.moveTo(fx, cy - cornerYOff);
      targetCtx.lineTo(leftArcEndX, cy - cornerYOff);
      targetCtx.arc(fx + 28, cy, threeR, -threeAng, threeAng);
      targetCtx.lineTo(fx, cy + cornerYOff);
      targetCtx.stroke();
      targetCtx.beginPath();
      targetCtx.moveTo(fr, cy - cornerYOff);
      targetCtx.lineTo(rightArcEndX, cy - cornerYOff);
      targetCtx.arc(fr - 28, cy, threeR, Math.PI + threeAng, Math.PI - threeAng, true);
      targetCtx.lineTo(fr, cy + cornerYOff);
      targetCtx.stroke();
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, 42, 0, Math.PI * 2);
      targetCtx.stroke();
      targetCtx.restore();
    };

    // Halo sutil de pintura absorbida en el poro del cemento + trazo principal
    lctx.save();
    lctx.filter = "blur(0.75px)";
    paintMultisportStrokes(lctx, 1.1, 0.34);
    lctx.restore();
    paintMultisportStrokes(lctx, 0, 1.0);

    this._erodePaintLayer(
      linesC,
      6421,
      0.56,
      [
        [BOARD.CENTER_X, BOARD.CENTER_Y, 165, 0.3],
        [BOARD.FIELD_X + 90, BOARD.CENTER_Y, 140, 0.32],
        [BOARD.FIELD_RIGHT - 90, BOARD.CENTER_Y, 140, 0.32]
      ],
      { poreStrength: 0.72, minKeep: 0.16 }
    );
    ctx.drawImage(linesC, 0, 0, BOARD.W, BOARD.H);

    // Capa de líneas blancas de fútbol (pintura vial blanca levemente gastada y porosa, con borde natural)
    const whiteC = document.createElement("canvas");
    whiteC.width = pw;
    whiteC.height = ph;
    const wctx = whiteC.getContext("2d");
    wctx.scale(pw / BOARD.W, ph / BOARD.H);

    wctx.save();
    wctx.filter = "blur(0.65px)";
    this._drawFieldCleanMarkings(wctx, rand, {
      lineColor: "rgba(232, 234, 228, 0.36)",
      lineWidth: 5.0,
      chipping: false
    });
    wctx.restore();

    this._drawFieldCleanMarkings(wctx, rand, {
      lineColor: "rgba(238, 240, 235, 0.92)",
      lineWidth: 4.1,
      chipping: true
    });
    this._erodePaintLayer(
      whiteC,
      6529,
      0.36,
      [
        [BOARD.CENTER_X, BOARD.CENTER_Y, 150, 0.2],
        [BOARD.FIELD_X + 75, BOARD.CENTER_Y, 130, 0.22],
        [BOARD.FIELD_RIGHT - 75, BOARD.CENTER_Y, 130, 0.22]
      ],
      { poreStrength: 0.62, minKeep: 0.24 }
    );
    ctx.drawImage(whiteC, 0, 0, BOARD.W, BOARD.H);

    // Borde exterior de la losa con leve sombreado/desgaste orgánico (sin filete vectorial plano)
    const slabX = BOARD.FIELD_X - 52;
    const slabY = BOARD.FIELD_Y - 20;
    const slabW = BOARD.FIELD_W + 104;
    const slabH = BOARD.FIELD_H + 40;
    ctx.save();
    ctx.strokeStyle = "rgba(74, 78, 72, 0.42)";
    ctx.lineWidth = 6.5;
    ctx.strokeRect(slabX + 3, slabY + 3, slabW - 6, slabH - 6);
    ctx.strokeStyle = "rgba(186, 188, 182, 0.46)";
    ctx.lineWidth = 2.0;
    ctx.strokeRect(slabX + 1.2, slabY + 1.2, slabW - 2.4, slabH - 2.4);
    ctx.restore();

    // Recorte limpio al paño de hormigón (deja amplio margen de pasto verde antes de la pista de atletismo)
    this._maskOpenPitchCanvas(ctx, { padX: 52, padY: 20, borderColor: null });

    return {
      bumpMap: new THREE.CanvasTexture(bumpC),
      roughnessMap: new THREE.CanvasTexture(roughC)
    };
  }

  /**
   * Gimnasio Techado (Parquet pulido): tablillas estrechas de roble/miel natural cálido,
   * junturas muy finas y sutiles entre tablas, veta detallada y acabado encerado de alto brillo.
   */
  _paintParquetPitch(ctx, rand) {
    const pw = 960;
    const ph = 584;
    const baseC = document.createElement("canvas");
    baseC.width = pw;
    baseC.height = ph;
    const bctx = baseC.getContext("2d");

    const bumpC = document.createElement("canvas");
    bumpC.width = pw;
    bumpC.height = ph;
    const bumpCtx = bumpC.getContext("2d");

    const roughC = document.createElement("canvas");
    roughC.width = pw;
    roughC.height = ph;
    const roughCtx = roughC.getContext("2d");

    const cImg = bctx.createImageData(pw, ph);
    const bImg = bumpCtx.createImageData(pw, ph);
    const rImg = roughCtx.createImageData(pw, ph);
    const cd = cImg.data;
    const bd = bImg.data;
    const rd = rImg.data;

    // Paleta miel/ámbar barnizada un punto más profunda y contrastada (#A86E32 .. #8A5522)
    const oakPalette = [
      [164, 108, 48],
      [172, 114, 52],
      [150, 96, 41],
      [178, 120, 56],
      [158, 102, 44],
      [138, 86, 35]
    ];

    const plankH = 16; // Misma proporción visual (~18.6 px lógicos) pero con junturas 1 px ultra-finas
    const numRows = Math.ceil(ph / plankH);
    const rowPlanks = [];
    for (let r = 0; r < numRows; r++) {
      const planks = [];
      let px = -Math.floor(rand() * 145);
      while (px < pw + 10) {
        const len = 96 + Math.floor(rand() * 130);
        const col = oakPalette[Math.floor(rand() * oakPalette.length)];
        const toneShift = (rand() - 0.5) * 18;
        planks.push({
          x0: px,
          x1: px + len,
          r: col[0] + toneShift,
          g: col[1] + toneShift * 0.8,
          b: col[2] + toneShift * 0.58,
          seed: Math.floor(rand() * 9000) + 100,
          grainFreq: 0.34 + rand() * 0.26,
          grainPhase: rand() * 6.28,
          glossBias: (rand() - 0.5) * 14
        });
        px += len;
      }
      rowPlanks.push(planks);
    }

    for (let y = 0; y < ph; y++) {
      const rowIdx = Math.min(numRows - 1, Math.floor(y / plankH));
      const localY = y - rowIdx * plankH;
      const isRowSeam = localY === 0;
      const planks = rowPlanks[rowIdx];
      let pIdx = 0;
      const ny = (y / ph - 0.5) * 2;

      for (let x = 0; x < pw; x++) {
        while (pIdx < planks.length - 1 && x >= planks[pIdx].x1) {
          pIdx++;
        }
        const pl = planks[pIdx];
        const isEndSeam = x === pl.x0;
        const seam = isRowSeam || isEndSeam;

        // Veta orgánica longitudinal propia de cada tablilla de roble
        const grainWarp =
          (valueNoise2D(x * 0.024 + pl.seed * 0.1, localY * 0.105 + pl.seed * 0.07, 7717) - 0.5) * 4.4;
        const ring = 0.5 + 0.5 * Math.sin((localY * pl.grainFreq + grainWarp) * 2.1 + pl.grainPhase);
        const fineFiber = valueNoise2D(x * 0.065, localY * 0.68, pl.seed + 31);
        const pore = hash2D(x, y, pl.seed + 79);

        const woodDelta = (ring - 0.5) * 24 + (fineFiber - 0.5) * 14 + (pore - 0.5) * 5;
        let rr = pl.r + woodDelta;
        let gg = pl.g + woodDelta * 0.82;
        let bb = pl.b + woodDelta * 0.62;

        // Juntura ultra-fina y sutil (1 px suave, bajo contraste oscuro para parquet fino lustrada)
        if (seam) {
          const seamShade = isEndSeam ? 0.87 : 0.84;
          rr *= seamShade;
          gg *= seamShade * 0.99;
          bb *= seamShade * 0.98;
        }

        // Iluminación cálida de gimnasio techado (leve foco central + profundidad en esquinas)
        const nx = (x / pw - 0.5) * 2;
        const rad = Math.min(1, Math.hypot((nx + 0.12) * 0.85, (ny + 0.1) * 0.9));
        const lamp = 1.07 - rad * rad * 0.22;

        const idx = (y * pw + x) * 4;
        cd[idx] = Math.max(0, Math.min(255, rr * lamp));
        cd[idx + 1] = Math.max(0, Math.min(255, gg * lamp));
        cd[idx + 2] = Math.max(0, Math.min(255, bb * lamp));
        cd[idx + 3] = 255;

        // Relieve muy fino: tablas lisas con porosidad sutil y junturas apenas marcadas bajo la laca
        const bumpVal = seam
          ? 112
          : Math.max(0, Math.min(255, Math.round(142 + fineFiber * 38 + ring * 20 + (pore - 0.5) * 14)));
        bd[idx] = bumpVal;
        bd[idx + 1] = bumpVal;
        bd[idx + 2] = bumpVal;
        bd[idx + 3] = 255;

        // RoughnessMap satinado-encerado limpio (108..152): brillo cálido sin veladura blanca
        const wearScuff = fbm2D(x * 0.019, y * 0.019, 7823, 3);
        const roughVal = seam
          ? 148
          : Math.max(108, Math.min(156, Math.round(126 + pl.glossBias * 0.7 + (wearScuff - 0.5) * 22 - ring * 8)));
        rd[idx] = roughVal;
        rd[idx + 1] = roughVal;
        rd[idx + 2] = roughVal;
        rd[idx + 3] = 255;
      }
    }

    bctx.putImageData(cImg, 0, 0);
    bumpCtx.putImageData(bImg, 0, 0);
    roughCtx.putImageData(rImg, 0, 0);

    ctx.drawImage(baseC, 0, 0, BOARD.W, BOARD.H);

    // Reflejos especulares suaves de luminarias de techo de gimnasio sobre el barniz
    ctx.save();
    for (const [lx, ly, rx, ry] of [
      [BOARD.CENTER_X - 240, BOARD.CENTER_Y - 120, 140, 44],
      [BOARD.CENTER_X + 240, BOARD.CENTER_Y - 120, 140, 44],
      [BOARD.CENTER_X - 240, BOARD.CENTER_Y + 120, 140, 44],
      [BOARD.CENTER_X + 240, BOARD.CENTER_Y + 120, 140, 44]
    ]) {
      const lg = ctx.createRadialGradient(lx, ly, 4, lx, ly, rx);
      lg.addColorStop(0, "rgba(255, 252, 240, 0.14)");
      lg.addColorStop(0.55, "rgba(255, 248, 228, 0.05)");
      lg.addColorStop(1, "rgba(255, 248, 228, 0)");
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.ellipse(lx, ly, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Líneas secundarias gris suave de gimnasio cubierto (sin competir con el equipo Azul)
    ctx.save();
    ctx.strokeStyle = "rgba(90, 96, 104, 0.35)";
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.arc(BOARD.CENTER_X, BOARD.CENTER_Y, 52, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeRect(BOARD.FIELD_X + 86, BOARD.FIELD_Y + 52, BOARD.FIELD_W - 172, BOARD.FIELD_H - 104);
    ctx.restore();

    this._drawGoalInteriors(ctx, "rgba(48, 26, 10, 0.34)");
    // Líneas blancas nítidas de futsal
    this._drawFieldCleanMarkings(ctx, rand, {
      lineColor: "rgba(254, 252, 246, 0.95)",
      lineWidth: 3.9,
      chipping: false
    });

    // Recorte limpio al rectángulo de duela (deja visible el borde azul petróleo mate de openSurroundMesh)
    this._maskOpenPitchCanvas(ctx, { padX: 56, padY: 24, borderColor: "rgba(255, 252, 244, 0.65)" });

    return {
      bumpMap: new THREE.CanvasTexture(bumpC),
      roughnessMap: new THREE.CanvasTexture(roughC)
    };
  }

  /**
   * Pasto Sintético (Cancha de futbolito): textura densa y realista de fibra corta con micro-ruido
   * direccional, matices verdes naturales y franjas suaves (sin puntos negros dispersos).
   */
  _paintTurfPitch(ctx, rand) {
    const pw = 720;
    const ph = 438;
    const baseC = document.createElement("canvas");
    baseC.width = pw;
    baseC.height = ph;
    const bctx = baseC.getContext("2d");

    const bumpC = document.createElement("canvas");
    bumpC.width = pw;
    bumpC.height = ph;
    const bumpCtx = bumpC.getContext("2d");

    const roughC = document.createElement("canvas");
    roughC.width = pw;
    roughC.height = ph;
    const roughCtx = roughC.getContext("2d");

    const cImg = bctx.createImageData(pw, ph);
    const bImg = bumpCtx.createImageData(pw, ph);
    const rImg = roughCtx.createImageData(pw, ph);
    const cd = cImg.data;
    const bd = bImg.data;
    const rd = rImg.data;

    const sx = BOARD.W / pw;
    const sy = BOARD.H / ph;
    const stripeCount = 12;
    const stripeW = BOARD.FIELD_W / stripeCount;

    for (let y = 0; y < ph; y++) {
      const ly = y * sy;
      const ny = (ly - BOARD.CENTER_Y) / (BOARD.H * 0.5);
      for (let x = 0; x < pw; x++) {
        const lx = x * sx;
        const nx = (lx - BOARD.CENTER_X) / (BOARD.W * 0.5);

        // Franjas suaves de cepillado de césped artificial (transición anti-aliased natural)
        const stripePos = (lx - BOARD.FIELD_X) / stripeW;
        const stripeWave = Math.sin(stripePos * Math.PI);
        const stripeBlend = 0.5 + 0.5 * Math.tanh(stripeWave * 4.5);

        // Variación natural de tono de cancha (luz y uso leve)
        const macroTone = fbm2D(lx * 0.013, ly * 0.013, 9103, 3);
        const tuftCluster = fbm2D(lx * 0.095, ly * 0.095, 9209, 3);

        // Micro-ruido direccional denso de fibra corta (dos direcciones entrelazadas como hebras reales)
        const bladeA = valueNoise2D(lx * 0.58, ly * 0.24, 9311);
        const bladeB = valueNoise2D(lx * 0.26, ly * 0.56, 9419);
        const fineBlade = hash2D(x, y, 9521);
        const fiber = bladeA * 0.42 + bladeB * 0.36 + fineBlade * 0.22;

        // Profundidad microscópica entre fibras (el caucho oscuro queda integrado orgánicamente en la base)
        const deepInfill = fiber < 0.22 ? (0.22 - fiber) / 0.22 : 0;

        // Franjas alternadas en dos tonos verde esmeralda (#3F8233 y #316B27)
        const baseR = 49 + stripeBlend * 14 + (macroTone - 0.5) * 9 + (tuftCluster - 0.5) * 7 + (fiber - 0.5) * 16;
        const baseG = 107 + stripeBlend * 23 + (macroTone - 0.5) * 14 + (tuftCluster - 0.5) * 12 + (fiber - 0.5) * 28;
        const baseB = 39 + stripeBlend * 12 + (macroTone - 0.5) * 6 + (tuftCluster - 0.5) * 5 + (fiber - 0.5) * 12;

        // Oscurecimiento microscópico natural de micro-granulado de caucho integrado
        const infillShade = 1 - deepInfill * 0.36;

        const edgeDist = Math.min(1, Math.hypot(nx * 0.86, ny * 0.92));
        const vig = 1 - Math.pow(edgeDist, 2.3) * 0.14;

        const idx = (y * pw + x) * 4;
        cd[idx] = Math.max(0, Math.min(255, baseR * infillShade * vig));
        cd[idx + 1] = Math.max(0, Math.min(255, baseG * infillShade * vig));
        cd[idx + 2] = Math.max(0, Math.min(255, baseB * infillShade * vig));
        cd[idx + 3] = 255;

        // Relieve fibroso denso de césped corto
        const bumpVal = Math.max(0, Math.min(255, Math.round(70 + fiber * 138 + (tuftCluster - 0.5) * 38)));
        bd[idx] = bumpVal;
        bd[idx + 1] = bumpVal;
        bd[idx + 2] = bumpVal;
        bd[idx + 3] = 255;

        // Rugosidad aterciopelada alta con ligera diferencia de brillo por dirección de cepillado
        const roughVal = Math.max(
          212,
          Math.min(255, Math.round(240 - stripeBlend * 10 + (1 - fiber) * 16))
        );
        rd[idx] = roughVal;
        rd[idx + 1] = roughVal;
        rd[idx + 2] = roughVal;
        rd[idx + 3] = 255;
      }
    }

    bctx.putImageData(cImg, 0, 0);
    bumpCtx.putImageData(bImg, 0, 0);
    roughCtx.putImageData(rImg, 0, 0);

    ctx.drawImage(baseC, 0, 0, BOARD.W, BOARD.H);
    this._drawGoalInteriors(ctx, "rgba(10, 28, 12, 0.48)");

    // Líneas blancas nítidas integradas en la fibra del pasto (leve micro-textura en bordes)
    const turfLinesC = document.createElement("canvas");
    turfLinesC.width = pw;
    turfLinesC.height = ph;
    const tctx = turfLinesC.getContext("2d");
    tctx.scale(pw / BOARD.W, ph / BOARD.H);
    this._drawFieldCleanMarkings(tctx, rand, {
      lineColor: "rgba(248, 252, 248, 0.94)",
      lineWidth: 3.9,
      chipping: false
    });
    this._erodePaintLayer(turfLinesC, 9631, 0.12, []);
    ctx.drawImage(turfLinesC, 0, 0, BOARD.W, BOARD.H);

    // Recorte limpio al paño interior (deja visible el margen de césped oscuro + solera + asfalto en openSurroundMesh)
    this._maskOpenPitchCanvas(ctx, { padX: 54, padY: 22 });

    return {
      bumpMap: new THREE.CanvasTexture(bumpC),
      roughnessMap: new THREE.CanvasTexture(roughC)
    };
  }

  /**
   * Líneas pintadas limpias y definidas (para Multicancha, Parquet y Pasto Sintético).
   */
  _drawFieldCleanMarkings(ctx, rand, { lineColor, lineWidth = 3.8, chipping = false }) {
    const fx = BOARD.FIELD_X;
    const fy = BOARD.FIELD_Y;
    const fr = BOARD.FIELD_RIGHT;
    const fb = BOARD.FIELD_BOTTOM;
    const cx = BOARD.CENTER_X;
    const cy = BOARD.CENTER_Y;

    ctx.save();
    ctx.strokeStyle = lineColor;
    ctx.fillStyle = lineColor;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.strokeRect(fx, fy, fr - fx, fb - fy);

    ctx.beginPath();
    ctx.moveTo(cx, fy);
    ctx.lineTo(cx, fb);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 68, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 6.2, 0, Math.PI * 2);
    ctx.fill();

    const penW = 136;
    const penHalfH = 148;
    ctx.strokeRect(fx, cy - penHalfH, penW, penHalfH * 2);
    ctx.strokeRect(fr - penW, cy - penHalfH, penW, penHalfH * 2);

    const goalBoxW = 52;
    const goalBoxHalfH = 86;
    ctx.lineWidth = lineWidth * 0.88;
    ctx.strokeRect(fx, cy - goalBoxHalfH, goalBoxW, goalBoxHalfH * 2);
    ctx.strokeRect(fr - goalBoxW, cy - goalBoxHalfH, goalBoxW, goalBoxHalfH * 2);

    ctx.beginPath();
    ctx.arc(fx + 96, cy, 4.8, 0, Math.PI * 2);
    ctx.arc(fr - 96, cy, 4.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(fx + 96, cy, 56, -0.78, 0.78);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(fr - 96, cy, 56, Math.PI - 0.78, Math.PI + 0.78);
    ctx.stroke();

    ctx.lineWidth = lineWidth * 0.8;
    ctx.beginPath();
    ctx.arc(fx, fy, 18, 0, Math.PI / 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(fr, fy, 18, Math.PI / 2, Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(fx, fb, 18, -Math.PI / 2, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(fr, fb, 18, Math.PI, Math.PI * 1.5);
    ctx.stroke();

    if (chipping) {
      for (let i = 0; i < 240; i++) {
        ctx.fillStyle = "rgba(112, 117, 122, 0.42)";
        ctx.fillRect(rand() * BOARD.W, rand() * BOARD.H, 2.4, 2.4);
      }
    }
    ctx.restore();
  }

  _createNetTexture() {
    const s = 128;
    const c = document.createElement("canvas");
    c.width = s;
    c.height = s;
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, s, s);

    // Malla tejida de alta legibilidad: sombra fina detrás de cada hilo + cordón blanco hueso nítido
    const step = 25.6;
    const drawMeshPass = (strokeStyle, lineWidth) => {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = "round";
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
    };

    // Contorno oscuro sutil para que la malla se lea incluso sobre cemento o parquet claro
    drawMeshPass("rgba(22, 20, 18, 0.56)", 7.4);
    // Cordón principal blanco hueso brillante
    drawMeshPass("rgba(248, 245, 236, 0.98)", 4.6);

    // Pequeños nudos en los cruces para textura artesanal real
    ctx.fillStyle = "rgba(255, 253, 248, 0.96)";
    for (let y = 0; y <= s; y += step * 0.5) {
      for (let x = 0; x <= s; x += step * 0.5) {
        if ((Math.round(x / (step * 0.5)) + Math.round(y / (step * 0.5))) % 2 === 0) {
          ctx.beginPath();
          ctx.arc(x, y, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3.2, 1.5);
    return tex;
  }

  _createMarbleSwirlTexture(kind) {
    const w = 256;
    const h = 128;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");

    if (kind === "cat-eye") {
      // Canica "Ojo de gato": vidrio translúcido cálido ámbar/dorado con veta interna en espiral
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#a85c10");
      g.addColorStop(0.24, "#e69f28");
      g.addColorStop(0.5, "#fff2c2");
      g.addColorStop(0.76, "#e39522");
      g.addColorStop(1, "#964d0c");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      // Vetas internas en espiral clásicas del ojo de gato (núcleo crema + cintas ámbar y miel)
      const ribbons = [
        { color: "rgba(156, 62, 10, 0.85)", off: -15, w: 14, freq: 2 },
        { color: "rgba(255, 220, 110, 0.92)", off: -4, w: 15, freq: 2 },
        { color: "rgba(255, 252, 236, 0.96)", off: 3, w: 9, freq: 2 },
        { color: "rgba(218, 112, 18, 0.88)", off: 13, w: 11, freq: 2 }
      ];
      for (const rib of ribbons) {
        ctx.strokeStyle = rib.color;
        ctx.lineWidth = rib.w;
        ctx.lineCap = "round";
        ctx.beginPath();
        for (let x = 0; x <= w; x += 6) {
          const y = h * 0.5 + rib.off + Math.sin((x / w) * Math.PI * rib.freq) * 26;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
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

  _drawFieldChalkMarkings(ctx, rand, opts = {}) {
    const ws = opts.widthScale || 1;
    const fx = BOARD.FIELD_X;
    const fy = BOARD.FIELD_Y;
    const fr = BOARD.FIELD_RIGHT;
    const fb = BOARD.FIELD_BOTTOM;
    const cx = BOARD.CENTER_X;
    const cy = BOARD.CENTER_Y;

    this._drawChalkLine(ctx, fx, fy, fr, fy, rand, 3.8 * ws, opts);
    this._drawChalkLine(ctx, fx, fb, fr, fb, rand, 3.8 * ws, opts);
    this._drawChalkLine(ctx, fx, fy, fx, fb, rand, 3.8 * ws, opts);
    this._drawChalkLine(ctx, fr, fy, fr, fb, rand, 3.8 * ws, opts);

    this._drawChalkLine(ctx, cx, fy + 2, cx, fb - 2, rand, 3.5 * ws, opts);
    this._drawChalkArc(ctx, cx, cy, 68, 0, Math.PI * 2, rand, 3.5 * ws, opts);
    this._drawChalkSpot(ctx, cx, cy, 6.6 * ws, rand);

    const penW = 136;
    const penHalfH = 148;
    this._drawChalkLine(ctx, fx, cy - penHalfH, fx + penW, cy - penHalfH, rand, 3.3 * ws, opts);
    this._drawChalkLine(ctx, fx + penW, cy - penHalfH, fx + penW, cy + penHalfH, rand, 3.3 * ws, opts);
    this._drawChalkLine(ctx, fx + penW, cy + penHalfH, fx, cy + penHalfH, rand, 3.3 * ws, opts);

    this._drawChalkLine(ctx, fr, cy - penHalfH, fr - penW, cy - penHalfH, rand, 3.3 * ws, opts);
    this._drawChalkLine(ctx, fr - penW, cy - penHalfH, fr - penW, cy + penHalfH, rand, 3.3 * ws, opts);
    this._drawChalkLine(ctx, fr - penW, cy + penHalfH, fr, cy + penHalfH, rand, 3.3 * ws, opts);

    const goalBoxW = 52;
    const goalBoxHalfH = 86;
    this._drawChalkLine(ctx, fx, cy - goalBoxHalfH, fx + goalBoxW, cy - goalBoxHalfH, rand, 3.0 * ws, opts);
    this._drawChalkLine(ctx, fx + goalBoxW, cy - goalBoxHalfH, fx + goalBoxW, cy + goalBoxHalfH, rand, 3.0 * ws, opts);
    this._drawChalkLine(ctx, fx + goalBoxW, cy + goalBoxHalfH, fx, cy + goalBoxHalfH, rand, 3.0 * ws, opts);

    this._drawChalkLine(ctx, fr, cy - goalBoxHalfH, fr - goalBoxW, cy - goalBoxHalfH, rand, 3.0 * ws, opts);
    this._drawChalkLine(ctx, fr - goalBoxW, cy - goalBoxHalfH, fr - goalBoxW, cy + goalBoxHalfH, rand, 3.0 * ws, opts);
    this._drawChalkLine(ctx, fr - goalBoxW, cy + goalBoxHalfH, fr, cy + goalBoxHalfH, rand, 3.0 * ws, opts);

    this._drawChalkSpot(ctx, fx + 96, cy, 5.0 * ws, rand);
    this._drawChalkSpot(ctx, fr - 96, cy, 5.0 * ws, rand);
    this._drawChalkArc(ctx, fx + 96, cy, 56, -0.78, 0.78, rand, 3.1 * ws, opts);
    this._drawChalkArc(ctx, fr - 96, cy, 56, Math.PI - 0.78, Math.PI + 0.78, rand, 3.1 * ws, opts);

    this._drawChalkArc(ctx, fx, fy, 18, 0, Math.PI / 2, rand, 2.8 * ws, opts);
    this._drawChalkArc(ctx, fr, fy, 18, Math.PI / 2, Math.PI, rand, 2.8 * ws, opts);
    this._drawChalkArc(ctx, fx, fb, 18, -Math.PI / 2, 0, rand, 2.8 * ws, opts);
    this._drawChalkArc(ctx, fr, fb, 18, Math.PI, Math.PI * 1.5, rand, 2.8 * ws, opts);
  }

  _drawChalkLine(ctx, x1, y1, x2, y2, rand, baseWidth = 3.4, opts = {}) {
    const js = opts.jitterScale || 1;
    const wearChance = opts.wearChance ?? 0.2;
    const baseAlpha = opts.baseAlpha ?? 1;
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(8, Math.floor(dist / 10));
    for (let pass = 0; pass < 2; pass++) {
      ctx.lineCap = "round";
      let px = x1;
      let py = y1;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const jx = (rand() - 0.5) * (pass === 0 ? 1.45 : 2.1) * js;
        const jy = (rand() - 0.5) * (pass === 0 ? 1.45 : 2.1) * js;
        const x = x1 + (x2 - x1) * t + jx;
        const y = y1 + (y2 - y1) * t + jy;
        // Pequeñas variaciones de opacidad y tramos ligeramente borrados por el uso
        const wear = rand() < wearChance ? 0.2 + rand() * 0.28 : 0.72 + rand() * 0.26;
        const alpha = (pass === 0 ? 0.88 : 0.48) * wear * baseAlpha;
        ctx.strokeStyle = `rgba(252, 248, 236, ${alpha.toFixed(3)})`;
        ctx.lineWidth = (pass === 0 ? baseWidth : baseWidth * 0.56) * (0.84 + rand() * 0.26);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(x, y);
        ctx.stroke();
        px = x;
        py = y;
      }
    }
  }

  _drawChalkArc(ctx, cx, cy, r, aStart, aEnd, rand, baseWidth = 3.2, opts = {}) {
    const js = opts.jitterScale || 1;
    const wearChance = opts.wearChance ?? 0.22;
    const baseAlpha = opts.baseAlpha ?? 1;
    const arcLen = Math.abs(aEnd - aStart) * r;
    const steps = Math.max(12, Math.floor(arcLen / 8));
    for (let pass = 0; pass < 2; pass++) {
      ctx.lineCap = "round";
      let px = cx + Math.cos(aStart) * r;
      let py = cy + Math.sin(aStart) * r;
      for (let i = 1; i <= steps; i++) {
        const a = aStart + ((aEnd - aStart) * i) / steps;
        const jitterR = r + (rand() - 0.5) * 1.5 * js;
        const x = cx + Math.cos(a) * jitterR;
        const y = cy + Math.sin(a) * jitterR;
        const wear = rand() < wearChance ? 0.2 + rand() * 0.28 : 0.72 + rand() * 0.26;
        const alpha = (pass === 0 ? 0.86 : 0.46) * wear * baseAlpha;
        ctx.strokeStyle = `rgba(252, 248, 236, ${alpha.toFixed(3)})`;
        ctx.lineWidth = (pass === 0 ? baseWidth : baseWidth * 0.54) * (0.84 + rand() * 0.26);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(x, y);
        ctx.stroke();
        px = x;
        py = y;
      }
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

  /* ==================== TEXTURAS PROCEDURALES DE ENTORNO ABIERTO (CACHÉ) ==================== */

  _getOrCreateSurroundTexture(fieldType) {
    const key = FIELD_CONFIGS[fieldType] ? fieldType : "classic";
    if (key === "classic") return null;
    if (this.surroundTextures.has(key)) {
      return this.surroundTextures.get(key);
    }

    const w = 1024;
    const h = 664;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");

    // Conversión de coordenadas mundo 3D (plano openSurroundMesh = 34 x 22) a píxeles del canvas
    const SW = 34;
    const SH = 22;
    const wxToPx = (wx) => ((wx + SW * 0.5) / SW) * w;
    const wzToPx = (wz) => ((wz + SH * 0.5) / SH) * h;
    const scaleX = w / SW;
    const scaleZ = h / SH;

    if (key === "dirt") {
      this._paintDirtSurround(ctx, w, h, wxToPx, wzToPx, scaleX, scaleZ);
    } else if (key === "concrete") {
      this._paintConcreteSurround(ctx, w, h, wxToPx, wzToPx, scaleX, scaleZ);
    } else if (key === "parquet") {
      this._paintParquetSurround(ctx, w, h, wxToPx, wzToPx, scaleX, scaleZ);
    } else if (key === "turf") {
      this._paintTurfSurround(ctx, w, h, wxToPx, wzToPx, scaleX, scaleZ);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    if (this.maxAniso) tex.anisotropy = this.maxAniso;
    this.surroundTextures.set(key, tex);
    return tex;
  }

  _paintDirtSurround(ctx, w, h) {
    // Terreno exterior granular real con ruido fBm multicapa (parches secos/húmedos, surcos suaves, cero puntos negros)
    const pw = 512;
    const ph = 332;
    const tmp = document.createElement("canvas");
    tmp.width = pw;
    tmp.height = ph;
    const tctx = tmp.getContext("2d");
    const img = tctx.createImageData(pw, ph);
    const d = img.data;

    for (let y = 0; y < ph; y++) {
      const ny = (y / ph - 0.5) * 2;
      for (let x = 0; x < pw; x++) {
        const nx = (x / pw - 0.5) * 2;

        const wx = x + (fbm2D(x * 0.014, y * 0.014, 8801, 3) - 0.5) * 32;
        const wy = y + (fbm2D(x * 0.014 + 13.7, y * 0.014 - 7.9, 8821, 3) - 0.5) * 32;

        const macroPatch = fbm2D(wx * 0.016, wy * 0.016, 8849, 4);
        const midClod = fbm2D(wx * 0.055, wy * 0.055, 8887, 3);
        const fineSand = valueNoise2D(x * 0.32, y * 0.32, 8923);
        const grit = hash2D(x, y, 8963);

        // Sutiles surcos / huellas orgánicas de pisadas y desgaste perimetral
        const rut = Math.sin((wx * 0.08 + macroPatch * 5.2)) * 0.5 + 0.5;
        const soilMix = Math.max(
          0,
          Math.min(1, macroPatch * 0.56 + midClod * 0.34 + rut * 0.1 + (fineSand - 0.5) * 0.14)
        );

        // Tierra exterior más oscura y cálida (#4A2F1B -> #7A5433) con transición natural hacia el centro
        const dist = Math.min(1, Math.hypot(nx * 0.92, ny * 0.95));
        const vig = 1 - Math.pow(dist, 1.85) * 0.44;
        const centerWarm = Math.max(0, 1 - dist / 0.62) * 18;

        const r = (74 + soilMix * 56 + centerWarm + (fineSand - 0.5) * 14 + (grit - 0.5) * 9) * vig;
        const g = (48 + soilMix * 42 + centerWarm * 0.76 + (fineSand - 0.5) * 11 + (grit - 0.5) * 7) * vig;
        const b = (28 + soilMix * 28 + centerWarm * 0.52 + (fineSand - 0.5) * 8 + (grit - 0.5) * 5) * vig;

        const idx = (y * pw + x) * 4;
        d[idx] = Math.max(0, Math.min(255, r));
        d[idx + 1] = Math.max(0, Math.min(255, g));
        d[idx + 2] = Math.max(0, Math.min(255, b));
        d[idx + 3] = 255;
      }
    }
    tctx.putImageData(img, 0, 0);
    ctx.drawImage(tmp, 0, 0, w, h);

    // Manchas orgánicas discretas de pasto seco/maleza rala en el terreno exterior de barrio
    const rand = mulberry32(884101);
    for (let i = 0; i < 68; i++) {
      const ang = rand() * Math.PI * 2;
      const distX = w * (0.20 + rand() * 0.28);
      const distY = h * (0.20 + rand() * 0.28);
      const gx = w * 0.5 + Math.cos(ang) * distX;
      const gy = h * 0.5 + Math.sin(ang) * distY;
      const rx = 18 + rand() * 44;
      const ry = 12 + rand() * 28;
      const gg = ctx.createRadialGradient(gx, gy, 2, gx, gy, rx);
      const olive = rand() > 0.45 ? "98, 110, 56" : "122, 112, 64";
      gg.addColorStop(0, `rgba(${olive}, ${(0.16 + rand() * 0.14).toFixed(3)})`);
      gg.addColorStop(0.6, `rgba(${olive}, ${(0.07 + rand() * 0.06).toFixed(3)})`);
      gg.addColorStop(1, `rgba(${olive}, 0)`);
      ctx.save();
      ctx.translate(gx, gy);
      ctx.rotate(rand() * Math.PI);
      ctx.scale(1, ry / rx);
      ctx.fillStyle = gg;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Suave anillo de transición orgánica alrededor de la cancha de tierra interior
    for (let i = 0; i < 42; i++) {
      const ang = (i / 42) * Math.PI * 2;
      const rx = w * 0.5 + Math.cos(ang) * (w * 0.17 + (rand() - 0.5) * 32);
      const ry = h * 0.5 + Math.sin(ang) * (h * 0.15 + (rand() - 0.5) * 26);
      const rad = 28 + rand() * 52;
      const g = ctx.createRadialGradient(rx, ry, 2, rx, ry, rad);
      g.addColorStop(0, "rgba(154, 112, 72, 0.18)");
      g.addColorStop(1, "rgba(154, 112, 72, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(rx, ry, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // Viñeta envolvente cálida para máximo protagonismo de la cancha
    const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, w * 0.18, w * 0.5, h * 0.5, w * 0.56);
    vig.addColorStop(0, "rgba(18, 10, 4, 0)");
    vig.addColorStop(0.66, "rgba(18, 10, 4, 0.22)");
    vig.addColorStop(1, "rgba(12, 7, 3, 0.62)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
  }

  _paintConcreteSurround(ctx, w, h, wxToPx, wzToPx, scaleX, scaleZ) {
    const cx = wxToPx(0);
    const cy = wzToPx(0);
    const halfStraight = 4.75;
    const innerRx = 1.55;
    const innerRy = 3.3;
    const laneCount = 4;
    const laneW = 0.38;
    const outerRx = innerRx + laneCount * laneW;
    const outerRy = innerRy + laneCount * laneW;

    // Helper de óvalo atlético sin solape con las 4 esquinas del cemento
    const traceTrackOval = (targetCtx, halfStraightW, rxW, ryW) => {
      const hs = halfStraightW * scaleX;
      const rx = rxW * scaleX;
      const ry = ryW * scaleZ;
      targetCtx.beginPath();
      targetCtx.moveTo(cx - hs, cy - ry);
      targetCtx.lineTo(cx + hs, cy - ry);
      targetCtx.ellipse(cx + hs, cy, rx, ry, 0, -Math.PI * 0.5, Math.PI * 0.5, false);
      targetCtx.lineTo(cx - hs, cy + ry);
      targetCtx.ellipse(cx - hs, cy, rx, ry, 0, Math.PI * 0.5, Math.PI * 1.5, false);
      targetCtx.closePath();
    };

    // Síntesis orgánica de mayor detalle (768x498, cacheada 1 sola vez) para pasto natural y pista de tartán granulada
    const pw = 768;
    const ph = 498;
    const tmp = document.createElement("canvas");
    tmp.width = pw;
    tmp.height = ph;
    const tctx = tmp.getContext("2d");
    const img = tctx.createImageData(pw, ph);
    const d = img.data;
    const SW = 34;
    const SH = 22;

    for (let y = 0; y < ph; y++) {
      const wz = (y / ph - 0.5) * SH;
      const ny = (y / ph - 0.5) * 2;
      for (let x = 0; x < pw; x++) {
        const wx = (x / pw - 0.5) * SW;
        const nx = (x / pw - 0.5) * 2;

        // Distancia elíptica normalizada al óvalo interior (pasto) y exterior (pista)
        const dxEnd = Math.max(0, Math.abs(wx) - halfStraight);
        const dIn = Math.hypot(dxEnd / innerRx, wz / innerRy);
        const dOut = Math.hypot(dxEnd / outerRx, wz / outerRy);

        const warpX = (fbm2D(x * 0.011, y * 0.011, 6173, 3) - 0.5) * 22;
        const warpY = (fbm2D(x * 0.011 + 9.2, y * 0.011 - 6.4, 6199, 3) - 0.5) * 22;
        const macro = fbm2D((x + warpX) * 0.018, (y + warpY) * 0.018, 6211, 4);
        const mid = fbm2D(x * 0.068, y * 0.068, 6269, 3);
        const fine = valueNoise2D(x * 0.36, y * 0.36, 6323);
        const tuft = valueNoise2D(x * 0.62, y * 0.42, 6353);
        const grit = hash2D(x, y, 6379);

        let r, g, b;
        if (dIn < 1.0) {
          // Pasto urbano natural con grano orgánico, parches secos y borde pisoteado pegado a la losa
          const slabEdgeDist = Math.max(0, Math.max(Math.abs(wx) - 5.2, Math.abs(wz) - 2.9));
          const footWear = Math.exp(-slabEdgeDist * 2.8) * (0.45 + mid * 0.55);
          const curbEdgeWear = Math.max(0, (dIn - 0.91) / 0.09) * 0.55;
          const dryPatch = Math.max(0, macro - 0.48) * 1.45;
          const grassMix = macro * 0.46 + mid * 0.3 + fine * 0.14 + tuft * 0.1;
          const bladeSpeck = grit > 0.91 ? 9 : grit < 0.09 ? -10 : 0;

          r = 45 + grassMix * 32 + dryPatch * 26 + footWear * 26 + curbEdgeWear * 14 + (grit - 0.5) * 12 + bladeSpeck;
          g = 69 + grassMix * 38 + dryPatch * 11 + footWear * 11 + curbEdgeWear * 5 + (grit - 0.5) * 14 + bladeSpeck * 1.1;
          b = 37 + grassMix * 18 + dryPatch * 7 + footWear * 6 + curbEdgeWear * 4 + (grit - 0.5) * 9 + bladeSpeck * 0.6;
        } else if (dOut < 1.0) {
          // Pista de tartán/caucho granulado realista con desgaste desigual por carril y grano mineral
          const lanePos = (Math.hypot(dxEnd, wz * (innerRx / innerRy)) % laneW) / laneW;
          const laneWear = Math.sin(lanePos * Math.PI) * (9 + macro * 6);
          const crumbSpeck = grit > 0.88 ? 14 : grit < 0.12 ? -15 : 0;
          const trackMix = macro * 0.44 + mid * 0.3 + fine * 0.16 + tuft * 0.1;
          r = 90 + trackMix * 38 - laneWear + (grit - 0.5) * 16 + crumbSpeck;
          g = 45 + trackMix * 22 - laneWear * 0.55 + (grit - 0.5) * 11 + crumbSpeck * 0.6;
          b = 37 + trackMix * 17 - laneWear * 0.45 + (grit - 0.5) * 9 + crumbSpeck * 0.5;
        } else {
          // Explanada exterior de asfalto/hormigón oscuro envejecido con grano fino
          const asp = macro * 0.46 + mid * 0.24 + fine * 0.16 + grit * 0.14;
          const base = 24 + asp * 24 + (grit > 0.94 ? 6 : grit < 0.06 ? -5 : 0);
          r = base + 1.2;
          g = base + 0.4;
          b = base - 0.8;
        }

        const dist = Math.min(1, Math.hypot(nx * 0.88, ny * 0.94));
        const vig = 1 - Math.pow(dist, 2.0) * 0.42;
        const idx = (y * pw + x) * 4;
        d[idx] = Math.max(0, Math.min(255, r * vig));
        d[idx + 1] = Math.max(0, Math.min(255, g * vig));
        d[idx + 2] = Math.max(0, Math.min(255, b * vig));
        d[idx + 3] = 255;
      }
    }
    tctx.putImageData(img, 0, 0);
    ctx.drawImage(tmp, 0, 0, w, h);

    // Carriles de pista + solera en capa auxiliar con desgaste orgánico (cero óvalos vectoriales planos)
    const trackMarkC = document.createElement("canvas");
    trackMarkC.width = w;
    trackMarkC.height = h;
    const mctx = trackMarkC.getContext("2d");

    // 4 carriles concéntricos en blanco hueso envejecido
    mctx.save();
    mctx.strokeStyle = "rgba(224, 218, 206, 0.66)";
    mctx.lineWidth = 2.0;
    for (let l = 1; l <= laneCount; l++) {
      traceTrackOval(mctx, halfStraight, innerRx + l * laneW, innerRy + l * laneW);
      mctx.stroke();
    }
    mctx.restore();

    // Solera de hormigón con sombra interior + filo iluminado sutil separando pasto y pista
    mctx.save();
    traceTrackOval(mctx, halfStraight, innerRx - 0.025, innerRy - 0.025);
    mctx.strokeStyle = "rgba(28, 36, 22, 0.42)";
    mctx.lineWidth = 5.0;
    mctx.stroke();

    traceTrackOval(mctx, halfStraight, innerRx, innerRy);
    mctx.strokeStyle = "rgba(196, 198, 190, 0.84)";
    mctx.lineWidth = 3.2;
    mctx.stroke();
    mctx.restore();

    // Erosión orgánica y grano sobre las líneas de la pista y la solera
    const mImg = mctx.getImageData(0, 0, w, h);
    const md = mImg.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const a = md[idx + 3];
        if (a < 3) continue;
        const n1 = fbm2D(x * 0.025, y * 0.025, 6619, 3);
        const n2 = hash2D(x, y, 6673);
        const keep = Math.max(0.32, Math.min(1, 0.56 + n1 * 0.56 + (n2 - 0.5) * 0.24));
        md[idx + 3] = Math.round(a * keep);
      }
    }
    mctx.putImageData(mImg, 0, 0);
    ctx.drawImage(trackMarkC, 0, 0, w, h);

    // Sombra suave multicapa de contacto alrededor de la losa de hormigón sobre el pasto
    const cLeft = wxToPx(-5.22);
    const cTop = wzToPx(-2.9);
    const cW = wxToPx(5.22) - cLeft;
    const cH = wzToPx(2.9) - cTop;
    ctx.save();
    ctx.strokeStyle = "rgba(16, 24, 12, 0.22)";
    ctx.lineWidth = 14;
    ctx.strokeRect(cLeft - 3, cTop - 3, cW + 6, cH + 6);
    ctx.strokeStyle = "rgba(12, 20, 10, 0.44)";
    ctx.lineWidth = 5;
    ctx.strokeRect(cLeft - 1, cTop - 1, cW + 2, cH + 2);
    ctx.restore();

    // Viñeta suave en los bordes extremos para foco total en el juego
    const vig = ctx.createRadialGradient(cx, cy, w * 0.22, cx, cy, w * 0.56);
    vig.addColorStop(0, "rgba(14, 12, 12, 0)");
    vig.addColorStop(0.7, "rgba(14, 12, 12, 0.2)");
    vig.addColorStop(1, "rgba(10, 10, 12, 0.6)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
  }

  _paintParquetSurround(ctx, w, h, wxToPx, wzToPx) {
    const rand = mulberry32(741299);
    const cx = wxToPx(0);
    const cy = wzToPx(0);

    // 1. Grada/piso exterior oscuro de arena detrás de las vallas LED
    const outerBg = ctx.createRadialGradient(cx, cy, 120, cx, cy, w * 0.58);
    outerBg.addColorStop(0, "#12213d");
    outerBg.addColorStop(0.6, "#0b1426");
    outerBg.addColorStop(1, "#060b16");
    ctx.fillStyle = outerBg;
    ctx.fillRect(0, 0, w, h);

    // 2. Borde exterior en AZUL REY VIBRANTE (#1D4ED8 / #1E40AF) limpio y geométrico (sin textos borrosos)
    const apLeft = wxToPx(-6.18);
    const apTop = wzToPx(-3.72);
    const apW = wxToPx(6.18) - apLeft;
    const apH = wzToPx(3.72) - apTop;

    const apronGrad = ctx.createRadialGradient(cx, cy, 60, cx, cy, apW * 0.74);
    apronGrad.addColorStop(0, "#2563eb");
    apronGrad.addColorStop(0.54, "#1d4ed8");
    apronGrad.addColorStop(1, "#1e3a8a");
    ctx.fillStyle = apronGrad;
    ctx.fillRect(apLeft, apTop, apW, apH);

    // Textura fina barnizada del borde azul rey + detalles geométricos limpios estilo Arena NBA
    ctx.save();
    ctx.beginPath();
    ctx.rect(apLeft, apTop, apW, apH);
    ctx.clip();
    for (let i = 0; i < 1100; i++) {
      const px = apLeft + rand() * apW;
      const py = apTop + rand() * apH;
      ctx.fillStyle = rand() > 0.5 ? "rgba(191, 219, 254, 0.06)" : "rgba(12, 26, 68, 0.08)";
      ctx.fillRect(px, py, 1.8, 1.8);
    }

    const cLeft = wxToPx(-5.24);
    const cRight = wxToPx(5.24);
    const cTop = wzToPx(-2.92);
    const cBottom = wzToPx(2.92);

    // Franjas geométricas sutiles en las zonas de fondo (sin letras)
    ctx.fillStyle = "rgba(255, 255, 255, 0.09)";
    const stripeW = 9;
    for (let sy = apTop; sy < apTop + apH; sy += 24) {
      ctx.fillRect(apLeft, sy, cLeft - apLeft - 4, stripeW);
      ctx.fillRect(cRight + 4, sy, apLeft + apW - cRight - 4, stripeW);
    }

    // Líneas geométricas limpias de encuadre en blanco y acento dorado en las esquinas
    ctx.strokeStyle = "rgba(255, 255, 255, 0.38)";
    ctx.lineWidth = 2.0;
    ctx.strokeRect(apLeft + 8, apTop + 8, apW - 16, apH - 16);

    ctx.strokeStyle = "rgba(250, 204, 21, 0.72)";
    ctx.lineWidth = 3.2;
    const brk = 24;
    const drawCornerBracket = (bx, by, sx, sy) => {
      ctx.beginPath();
      ctx.moveTo(bx + sx * brk, by);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx, by + sy * brk);
      ctx.stroke();
    };
    drawCornerBracket(apLeft + 8, apTop + 8, 1, 1);
    drawCornerBracket(apLeft + apW - 8, apTop + 8, -1, 1);
    drawCornerBracket(apLeft + 8, apTop + apH - 8, 1, -1);
    drawCornerBracket(apLeft + apW - 8, apTop + apH - 8, -1, -1);
    ctx.restore();

    // Filete blanco nítido separando el parquet del borde azul rey
    ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    ctx.lineWidth = 2.6;
    ctx.strokeRect(cLeft - 2.5, cTop - 2.5, cRight - cLeft + 5, cBottom - cTop + 5);

    // Sombra de contacto interior pegada a las vallas LED
    ctx.strokeStyle = "rgba(6, 12, 28, 0.52)";
    ctx.lineWidth = 7;
    ctx.strokeRect(apLeft + 2, apTop + 2, apW - 4, apH - 4);

    // Viñeta suave de arena techada
    const vig = ctx.createRadialGradient(cx, cy, w * 0.22, cx, cy, w * 0.58);
    vig.addColorStop(0, "rgba(8, 12, 24, 0)");
    vig.addColorStop(0.72, "rgba(8, 12, 24, 0.18)");
    vig.addColorStop(1, "rgba(5, 8, 18, 0.58)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
  }

  _paintTurfSurround(ctx, w, h, wxToPx, wzToPx) {
    const rand = mulberry32(931771);
    const cx = wxToPx(0);
    const cy = wzToPx(0);

    // 1. Asfalto oscuro grafito (#22262C -> #0E1013) de estadio nocturno detrás de los carteles LED
    const bg = ctx.createRadialGradient(cx, cy, 100, cx, cy, w * 0.58);
    bg.addColorStop(0, "#23272d");
    bg.addColorStop(0.55, "#171a1f");
    bg.addColorStop(1, "#0d0f12");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Grano fino de asfalto nocturno
    for (let i = 0; i < 2600; i++) {
      const px = rand() * w;
      const py = rand() * h;
      ctx.fillStyle =
        rand() > 0.5
          ? `rgba(110, 118, 130, ${(0.05 + rand() * 0.06).toFixed(3)})`
          : `rgba(8, 10, 12, ${(0.14 + rand() * 0.15).toFixed(3)})`;
      ctx.fillRect(px, py, 1.5, 1.5);
    }

    // 2. Margen compacto de césped sintético oscuro (#234C1D) ceñido a las vallas LED cercanas (sin rectángulos punteados)
    const turfL = wxToPx(-5.68);
    const turfT = wzToPx(-3.26);
    const turfW = wxToPx(5.68) - turfL;
    const turfH = wzToPx(3.26) - turfT;

    // Sombra exterior de las vallas sobre el asfalto
    ctx.fillStyle = "rgba(5, 7, 10, 0.55)";
    ctx.fillRect(turfL - 7, turfT - 7, turfW + 14, turfH + 14);

    // Césped sintético exterior oscuro compacto y limpio
    const darkTurfGrad = ctx.createRadialGradient(cx, cy, 50, cx, cy, turfW * 0.7);
    darkTurfGrad.addColorStop(0, "#26511f");
    darkTurfGrad.addColorStop(0.7, "#1e4218");
    darkTurfGrad.addColorStop(1, "#163111");
    ctx.fillStyle = darkTurfGrad;
    ctx.fillRect(turfL, turfT, turfW, turfH);

    // Micro-textura de fibra y caucho en el césped perimetral oscuro
    for (let i = 0; i < 1200; i++) {
      const px = turfL + rand() * turfW;
      const py = turfT + rand() * turfH;
      ctx.fillStyle = rand() > 0.45 ? "rgba(12, 24, 10, 0.26)" : "rgba(64, 112, 52, 0.14)";
      ctx.fillRect(px, py, 1.5, 1.5);
    }

    // Sombra interior pegada a las vallas LED del estadio
    ctx.strokeStyle = "rgba(6, 10, 8, 0.56)";
    ctx.lineWidth = 7;
    ctx.strokeRect(turfL + 2, turfT + 2, turfW - 4, turfH - 4);

    // Viñeta nocturna suave
    const vig = ctx.createRadialGradient(cx, cy, w * 0.2, cx, cy, w * 0.56);
    vig.addColorStop(0, "rgba(8, 10, 14, 0)");
    vig.addColorStop(0.65, "rgba(8, 10, 14, 0.26)");
    vig.addColorStop(1, "rgba(6, 8, 10, 0.72)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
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
    const isClassic = this.fieldType === "classic";
    const isParquet = this.fieldType === "parquet";

    // ==================== GRUPO A: CAJÓN ARTESANAL DE ROBLE (SOLO EN CANCHA CLASSIC) ====================
    this.classicFrameGroup = new THREE.Group();
    this.classicFrameGroup.visible = isClassic;
    this.scene.add(this.classicFrameGroup);

    // 1. Mesa oscura cálida y mate con grano fino y viñeta centrada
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
    tableMesh.renderOrder = -3;
    this.classicFrameGroup.add(tableMesh);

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
    this.slabTopMat = woodMat.clone();
    this.slabTopMat.visible = true;
    const slabMesh = new THREE.Mesh(
      new THREE.BoxGeometry(BOARD_W_3D, SLAB_THICKNESS, BOARD_H_3D),
      [woodMat, woodMat, this.slabTopMat, woodMat, woodMat, woodMat]
    );
    slabMesh.position.y = -SLAB_THICKNESS * 0.5;
    slabMesh.castShadow = true;
    slabMesh.receiveShadow = true;
    slabMesh.renderOrder = -2;
    this.classicFrameGroup.add(slabMesh);

    // 3. Marco de madera elevado con bordes suavemente biselados y veta alineada en los 4 listones
    const railThickX = 0.36;
    const railThickZ = 0.38;
    const innerH = BOARD_H_3D - railThickZ * 2;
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
      this.classicFrameGroup.add(m);
    };

    addBeveledRail(BOARD_W_3D + 0.04, railThickZ, 0, -(BOARD_H_3D - railThickZ) * 0.5, 0);
    addBeveledRail(BOARD_W_3D + 0.04, railThickZ, 0, (BOARD_H_3D - railThickZ) * 0.5, 0);
    addBeveledRail(innerH + 0.03, railThickX, -(BOARD_W_3D - railThickX) * 0.5, 0, Math.PI / 2);
    addBeveledRail(innerH + 0.03, railThickX, (BOARD_W_3D - railThickX) * 0.5, 0, Math.PI / 2);

    // 4. Pátina más oscura en las esquinas, bordes interiores y zonas de apoyo de manos del marco
    const cornerWearMat = new THREE.MeshBasicMaterial({
      color: 0x201004,
      transparent: true,
      opacity: 0.34,
      depthWrite: false
    });
    const innerEdgeW = BOARD_W_3D - railThickX * 2;
    const innerEdgeH = BOARD_H_3D - railThickZ * 2;
    const lipGeoX = new THREE.PlaneGeometry(innerEdgeW + 0.04, 0.11);
    const lipGeoZ = new THREE.PlaneGeometry(0.11, innerEdgeH + 0.04);
    const lipPos = [
      { geo: lipGeoX, x: 0, z: -(innerEdgeH * 0.5) + 0.055 },
      { geo: lipGeoX, x: 0, z: innerEdgeH * 0.5 - 0.055 },
      { geo: lipGeoZ, x: -(innerEdgeW * 0.5) + 0.055, z: 0 },
      { geo: lipGeoZ, x: innerEdgeW * 0.5 - 0.055, z: 0 }
    ];
    for (const lp of lipPos) {
      const strip = new THREE.Mesh(lp.geo, cornerWearMat);
      strip.rotation.x = -Math.PI / 2;
      strip.position.set(lp.x, 0.0032, lp.z);
      this.classicFrameGroup.add(strip);
    }

    const patinaMat = new THREE.MeshBasicMaterial({
      map: this.texHandPatina,
      transparent: true,
      opacity: 0.82,
      depthWrite: false
    });
    const railMidZ = (BOARD_H_3D - railThickZ) * 0.5;
    const railMidX = (BOARD_W_3D - railThickX) * 0.5;
    const handPatches = [
      { w: 2.2, d: railThickZ * 0.94, x: -2.3, z: railMidZ },
      { w: 2.2, d: railThickZ * 0.94, x: 2.3, z: railMidZ },
      { w: 2.2, d: railThickZ * 0.94, x: -2.3, z: -railMidZ },
      { w: 2.2, d: railThickZ * 0.94, x: 2.3, z: -railMidZ },
      { w: railThickX * 0.94, d: 1.9, x: -railMidX, z: -1.45 },
      { w: railThickX * 0.94, d: 1.9, x: -railMidX, z: 1.45 },
      { w: railThickX * 0.94, d: 1.9, x: railMidX, z: -1.45 },
      { w: railThickX * 0.94, d: 1.9, x: railMidX, z: 1.45 }
    ];
    for (const hp of handPatches) {
      const patch = new THREE.Mesh(new THREE.PlaneGeometry(hp.w, hp.d), patinaMat);
      patch.rotation.x = -Math.PI / 2;
      patch.position.set(hp.x, FRAME_RISE + 0.0018, hp.z);
      this.classicFrameGroup.add(patch);
    }

    // 5. Esquineros metálicos de latón envejecido en L + tornillos en las 4 esquinas del marco
    const screwGeo = new THREE.CylinderGeometry(0.056, 0.056, 0.015, 16);
    const rivetGeo = new THREE.CylinderGeometry(0.032, 0.034, 0.012, 12);
    const slotGeo = new THREE.BoxGeometry(0.078, 0.006, 0.013);
    const slotMat = new THREE.MeshStandardMaterial({ color: 0x3b2810, roughness: 0.9 });
    const cornerHaloGeo = new THREE.CircleGeometry(0.24, 18);
    cornerHaloGeo.rotateX(-Math.PI / 2);

    const armLen = 0.68;
    const armW = 0.16;
    const plateH = 0.015;
    const lipDrop = 0.11;
    const armGeoX = new THREE.BoxGeometry(armLen, plateH, armW);
    const armGeoZ = new THREE.BoxGeometry(armW, plateH, armLen);
    const sideLipX = new THREE.BoxGeometry(armLen, lipDrop, 0.018);
    const sideLipZ = new THREE.BoxGeometry(0.018, lipDrop, armLen);

    const outerHalfX = BOARD_W_3D * 0.5 + 0.012;
    const outerHalfZ = BOARD_H_3D * 0.5 + 0.012;
    const cornerX = (BOARD_W_3D - railThickX) * 0.5;
    const cornerZ = (BOARD_H_3D - railThickZ) * 0.5;
    const corners = [
      [-1, -1, 0.42],
      [1, -1, 1.18],
      [-1, 1, -0.35],
      [1, 1, 0.85]
    ];
    for (const [sx, sz, slotAng] of corners) {
      const cx = sx * cornerX;
      const cz = sz * cornerZ;
      const ex = sx * outerHalfX;
      const ez = sz * outerHalfZ;

      // Placa superior en L abrazando el borde exterior
      const topX = new THREE.Mesh(armGeoX, this.matBrassCorner);
      topX.position.set(ex - sx * (armLen * 0.5), FRAME_RISE + plateH * 0.5, ez - sz * (armW * 0.5));
      topX.castShadow = true;
      topX.receiveShadow = true;
      this.classicFrameGroup.add(topX);

      const topZ = new THREE.Mesh(armGeoZ, this.matBrassCorner);
      topZ.position.set(ex - sx * (armW * 0.5), FRAME_RISE + plateH * 0.5, ez - sz * (armLen * 0.5));
      topZ.castShadow = true;
      topZ.receiveShadow = true;
      this.classicFrameGroup.add(topZ);

      // Solapas exteriores del esquinero bajando por el canto de madera
      const lipX = new THREE.Mesh(sideLipX, this.matBrassCorner);
      lipX.position.set(ex - sx * (armLen * 0.5), FRAME_RISE - lipDrop * 0.5 + plateH, ez);
      this.classicFrameGroup.add(lipX);

      const lipZ = new THREE.Mesh(sideLipZ, this.matBrassCorner);
      lipZ.position.set(ex, FRAME_RISE - lipDrop * 0.5 + plateH, ez - sz * (armLen * 0.5));
      this.classicFrameGroup.add(lipZ);

      // Remaches en ambos brazos de la L
      const riv1 = new THREE.Mesh(rivetGeo, this.matBrassScrew);
      riv1.position.set(ex - sx * (armLen - 0.14), FRAME_RISE + plateH + 0.005, ez - sz * (armW * 0.5));
      this.classicFrameGroup.add(riv1);

      const riv2 = new THREE.Mesh(rivetGeo, this.matBrassScrew);
      riv2.position.set(ex - sx * (armW * 0.5), FRAME_RISE + plateH + 0.005, ez - sz * (armLen - 0.14));
      this.classicFrameGroup.add(riv2);

      // Tornillo principal de latón en el centro de la esquina
      const halo = new THREE.Mesh(cornerHaloGeo, this.matNailWear);
      halo.position.set(cx, FRAME_RISE + 0.002, cz);
      this.classicFrameGroup.add(halo);

      const screw = new THREE.Mesh(screwGeo, this.matBrassScrew);
      screw.position.set(cx, FRAME_RISE + 0.008, cz);
      screw.castShadow = true;
      this.classicFrameGroup.add(screw);

      const slot = new THREE.Mesh(slotGeo, slotMat);
      slot.position.set(cx, FRAME_RISE + 0.016, cz);
      slot.rotation.y = slotAng;
      this.classicFrameGroup.add(slot);
    }

    // ==================== GRUPO B: ENTORNO ABIERTO (DIRT, CONCRETE, PARQUET, TURF) ====================
    this.openSurroundMat = new THREE.MeshStandardMaterial({
      map: isClassic ? null : this._getOrCreateSurroundTexture(this.fieldType),
      roughness: 0.9,
      metalness: 0.02,
      envMapIntensity: 0.25,
      depthWrite: !isParquet
    });
    this.openSurroundMesh = new THREE.Mesh(new THREE.PlaneGeometry(34, 22), this.openSurroundMat);
    this.openSurroundMesh.rotation.x = -Math.PI / 2;
    this.openSurroundMesh.position.y = -0.003;
    this.openSurroundMesh.receiveShadow = !isParquet;
    this.openSurroundMesh.renderOrder = -3;
    this.openSurroundMesh.visible = !isClassic;
    this.scene.add(this.openSurroundMesh);

    // ==================== GRUPO C: PROPS DE ENTORNO LOW-POLY (DIRT, PARQUET NBA, TURF ESTADIO) ====================
    this.envPropsGroup = new THREE.Group();
    this.scene.add(this.envPropsGroup);

    // C1. Cancha de tierra de barrio: piedritas mate + neumáticos semienterrados irregulares + banca rústica
    this.dirtPropsGroup = new THREE.Group();
    const pebbleGeo = new THREE.DodecahedronGeometry(0.088, 0);
    const pebbleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.01,
      envMapIntensity: 0.22
    });
    const pebbleSpots = [
      [-6.08, -3.48, 1.15, 0.52, 0.88, 0.3],
      [-5.82, 3.55, 0.82, 0.44, 0.7, 1.4],
      [-2.4, -3.76, 1.22, 0.46, 0.92, 2.1],
      [2.9, -3.68, 0.95, 0.48, 0.82, 1.7],
      [6.12, -3.38, 1.04, 0.46, 0.78, 2.5],
      [6.24, 1.85, 1.16, 0.5, 0.88, 0.5],
      [5.94, 3.54, 0.84, 0.42, 0.74, 1.9],
      [-2.8, 3.72, 1.05, 0.46, 0.84, 1.1]
    ];
    const pebbleInst = new THREE.InstancedMesh(pebbleGeo, pebbleMat, pebbleSpots.length);
    const dummy = new THREE.Object3D();
    const pColor = new THREE.Color();
    const pebblePalette = [0x82705e, 0x917e6b, 0x776656, 0x8c7b67];
    for (let i = 0; i < pebbleSpots.length; i++) {
      const [px, pz, sx, sy, sz, ry] = pebbleSpots[i];
      dummy.position.set(px, sy * 0.036, pz);
      dummy.rotation.set(0.2 * (i % 3), ry, 0.15 * ((i + 1) % 3));
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      pebbleInst.setMatrixAt(i, dummy.matrix);
      pColor.setHex(pebblePalette[i % pebblePalette.length]);
      pebbleInst.setColorAt(i, pColor);
    }
    pebbleInst.instanceMatrix.needsUpdate = true;
    if (pebbleInst.instanceColor) pebbleInst.instanceColor.needsUpdate = true;
    pebbleInst.castShadow = true;
    pebbleInst.receiveShadow = true;
    this.dirtPropsGroup.add(pebbleInst);

    // Neumáticos reales de auto (perfil ancho de banda de rodadura vía LatheGeometry + huella con polvo de tierra)
    const tireProfilePts = [
      new THREE.Vector2(0.162, -0.078),
      new THREE.Vector2(0.172, -0.09),
      new THREE.Vector2(0.218, -0.105),
      new THREE.Vector2(0.262, -0.099),
      new THREE.Vector2(0.281, -0.083),
      new THREE.Vector2(0.288, -0.064),
      new THREE.Vector2(0.289, -0.025),
      new THREE.Vector2(0.289, 0.025),
      new THREE.Vector2(0.288, 0.064),
      new THREE.Vector2(0.281, 0.083),
      new THREE.Vector2(0.262, 0.099),
      new THREE.Vector2(0.218, 0.105),
      new THREE.Vector2(0.172, 0.09),
      new THREE.Vector2(0.162, 0.078),
      new THREE.Vector2(0.158, 0.04),
      new THREE.Vector2(0.158, -0.04),
      new THREE.Vector2(0.162, -0.078)
    ];
    const tireGeo = new THREE.LatheGeometry(tireProfilePts, 22);
    const tireTexBundle = this._createTireTextureBundle();
    const tireMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: tireTexBundle.map,
      bumpMap: tireTexBundle.bumpMap,
      bumpScale: 0.02,
      roughness: 0.91,
      metalness: 0.04,
      envMapIntensity: 0.24
    });

    const tireRand = mulberry32(44929);
    const tireEntries = [];
    // Zona despejada para la banca rústica en el lateral superior (se omite 1 neumático para evitar solape)
    const benchX = -1.41;
    const benchZ = -3.22;
    const inBenchClearZone = (tx, tz) => tz < -2.8 && Math.abs(tx - benchX) < 0.95;

    // Dos neumáticos tirados planos cerca del perímetro exterior (sin invadir la zona de juego y visibles en encuadre)
    const flatTires = [
      { x: 5.18, y: 0.092, z: -2.96, rx: 0.05, ry: 0.42, rz: -0.04, sc: 0.96 },
      { x: -5.12, y: 0.089, z: 2.98, rx: -0.04, ry: -0.78, rz: 0.05, sc: 0.92 }
    ];
    const tooCloseToFlat = (tx, tz) =>
      flatTires.some((ft) => Math.hypot(tx - ft.x, tz - ft.z) < 0.84);

    // Marcación perimetral irregular de cancha de barrio: orientación coherente con cada lado (orden Euler YXZ)
    for (const sz of [-1, 1]) {
      let x = -4.65 + tireRand() * 0.42;
      while (x <= 4.65) {
        if (tireRand() > 0.14) {
          const tx = x + (tireRand() - 0.5) * 0.26;
          const tz = sz * (3.04 + tireRand() * 0.22);
          if (!tooCloseToFlat(tx, tz)) {
            const ty = 0.025 + tireRand() * 0.055;
            const rx = Math.PI * 0.5 + (tireRand() - 0.5) * 0.14;
            const ry = (tireRand() - 0.5) * 0.24;
            const rz = (tireRand() - 0.5) * 0.12;
            const sc = 0.86 + tireRand() * 0.2;
            if (!inBenchClearZone(tx, tz)) {
              tireEntries.push({ x: tx, y: ty, z: tz, rx, ry, rz, sc });
            }
          }
        }
        x += 1.36 + tireRand() * 0.52;
      }
    }
    // Fondos tras los arcos (orientados a lo largo del eje Z siguiendo las líneas de fondo)
    for (const sx of [-1, 1]) {
      for (const zBase of [-2.38, -1.48, 1.48, 2.38]) {
        if (tireRand() < 0.1) continue;
        const tx = sx * (5.26 + tireRand() * 0.26);
        const tz = zBase + (tireRand() - 0.5) * 0.28;
        if (!tooCloseToFlat(tx, tz)) {
          tireEntries.push({
            x: tx,
            y: 0.025 + tireRand() * 0.055,
            z: tz,
            rx: Math.PI * 0.5 + (tireRand() - 0.5) * 0.14,
            ry: Math.PI * 0.5 + (tireRand() - 0.5) * 0.24,
            rz: (tireRand() - 0.5) * 0.12,
            sc: 0.86 + tireRand() * 0.18
          });
        }
      }
    }
    for (const ft of flatTires) {
      tireEntries.push(ft);
    }

    const tireInst = new THREE.InstancedMesh(tireGeo, tireMat, tireEntries.length);
    // Orden YXZ: primero se levanta la rueda (rx ≈ PI/2) y luego ry la orienta en el plano horizontal del suelo
    const tireDummy = new THREE.Object3D();
    tireDummy.rotation.order = "YXZ";
    // Exclusivamente tonos caucho oscuro / grisáceo terroso empolvado (sin piezas claras tipo tubo blanco/gris)
    const tirePalette = [0x46403a, 0x524a42, 0x3b3632, 0x5b4f44, 0x4b443d, 0x3f3a34];
    for (let i = 0; i < tireEntries.length; i++) {
      const t = tireEntries[i];
      tireDummy.position.set(t.x, t.y, t.z);
      tireDummy.rotation.set(t.rx, t.ry, t.rz);
      tireDummy.scale.setScalar(t.sc);
      tireDummy.updateMatrix();
      tireInst.setMatrixAt(i, tireDummy.matrix);
      pColor.setHex(tirePalette[i % tirePalette.length]);
      tireInst.setColorAt(i, pColor);
    }
    tireInst.instanceMatrix.needsUpdate = true;
    if (tireInst.instanceColor) tireInst.instanceColor.needsUpdate = true;
    tireInst.castShadow = true;
    tireInst.receiveShadow = true;
    this.dirtPropsGroup.add(tireInst);

    // Banca rústica sencilla de tablón de madera cerca del borde exterior lateral (3 BoxGeometry en su hueco libre)
    const benchMat = new THREE.MeshStandardMaterial({
      color: 0x7d5938,
      roughness: 0.9,
      metalness: 0.02,
      envMapIntensity: 0.25
    });
    const benchGroup = new THREE.Group();
    benchGroup.position.set(benchX, 0, benchZ);
    benchGroup.rotation.y = 0.035;
    const benchPlank = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.06, 0.24), benchMat);
    benchPlank.position.set(0, 0.22, 0);
    benchPlank.castShadow = true;
    benchPlank.receiveShadow = true;
    const legGeo = new THREE.BoxGeometry(0.11, 0.21, 0.2);
    const legL = new THREE.Mesh(legGeo, benchMat);
    legL.position.set(-0.57, 0.105, 0);
    legL.castShadow = true;
    legL.receiveShadow = true;
    const legR = new THREE.Mesh(legGeo, benchMat);
    legR.position.set(0.57, 0.105, 0);
    legR.castShadow = true;
    legR.receiveShadow = true;
    benchGroup.add(benchPlank, legL, legR);
    this.dirtPropsGroup.add(benchGroup);

    this.dirtPropsGroup.visible = this.fieldType === "dirt";
    this.envPropsGroup.add(this.dirtPropsGroup);

    // Helper liviano (4 BoxGeometry) para rodear la cancha con vallas LED coloridas y luminosas (NBA / Estadio)
    const buildPerimeterBoards = (theme, { halfX = 6.18, halfZ = 3.72, height = 0.36, thick = 0.14 }) => {
      const grp = new THREE.Group();
      const longTex = this._createPerimeterBoardTexture(theme, 2.0);
      const shortTex = longTex.clone();
      shortTex.repeat.set(1.2, 1);
      shortTex.needsUpdate = true;

      const isStadium = theme === "turf";
      const makeFaceMat = (tex) =>
        new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.36,
          metalness: 0.12,
          emissive: 0xffffff,
          emissiveMap: tex,
          emissiveIntensity: isStadium ? 0.5 : 0.44,
          envMapIntensity: 0.42
        });

      const longFaceMat = makeFaceMat(longTex);
      const shortFaceMat = makeFaceMat(shortTex);
      const topCapMat = new THREE.MeshStandardMaterial({
        color: isStadium ? 0x1e293b : 0x1e3a8a,
        roughness: 0.38,
        metalness: 0.45,
        envMapIntensity: 0.72
      });
      const sideCapMat = new THREE.MeshStandardMaterial({
        color: isStadium ? 0x0f172a : 0x0f1d3a,
        roughness: 0.7,
        metalness: 0.2
      });

      const longLen = halfX * 2 + thick;
      const shortLen = halfZ * 2 - thick;

      const longGeo = new THREE.BoxGeometry(longLen, height, thick);
      const longMats = [sideCapMat, sideCapMat, topCapMat, sideCapMat, longFaceMat, longFaceMat];
      const north = new THREE.Mesh(longGeo, longMats);
      north.position.set(0, height * 0.5, -halfZ);
      const south = new THREE.Mesh(longGeo, longMats);
      south.position.set(0, height * 0.5, halfZ);

      const shortGeo = new THREE.BoxGeometry(shortLen, height, thick);
      const shortMats = [sideCapMat, sideCapMat, topCapMat, sideCapMat, shortFaceMat, shortFaceMat];
      const east = new THREE.Mesh(shortGeo, shortMats);
      east.rotation.y = Math.PI * 0.5;
      east.position.set(halfX, height * 0.5, 0);
      const west = new THREE.Mesh(shortGeo, shortMats);
      west.rotation.y = Math.PI * 0.5;
      west.position.set(-halfX, height * 0.5, 0);

      // Esquineros metálicos limpios uniendo las 4 vallas
      const cornerGeo = new THREE.BoxGeometry(thick + 0.04, height + 0.02, thick + 0.04);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const post = new THREE.Mesh(cornerGeo, topCapMat);
          post.position.set(sx * halfX, (height + 0.02) * 0.5, sz * halfZ);
          grp.add(post);
        }
      }

      grp.add(north, south, east, west);
      return grp;
    };

    // C2. Vallas LED geométricas y luminosas estilo Arena NBA (sin textos borrosos) rodeando el parquet
    this.parquetPropsGroup = buildPerimeterBoards("parquet", { halfX: 6.18, halfZ: 3.72, height: 0.36, thick: 0.14 });
    this.parquetPropsGroup.visible = isParquet;
    this.envPropsGroup.add(this.parquetPropsGroup);

    // C3. Vallas LED luminosas compactas pegadas al perímetro de juego (Fútbol 7 Nocturno, sin reja tenue)
    this.turfPropsGroup = buildPerimeterBoards("turf", { halfX: 5.66, halfZ: 3.24, height: 0.36, thick: 0.14 });
    this.turfPropsGroup.visible = this.fieldType === "turf";
    this.envPropsGroup.add(this.turfPropsGroup);

    this._updateEnvPropsForOrientation();

    // ==================== SUPERFICIE PRINCIPAL DE LA CANCHA ====================
    const fcVis = this._resolvePitchVisuals(this.fieldType);

    this.pitchMat = new THREE.MeshPhysicalMaterial({
      map: this.pitchBundle.map,
      bumpMap: this.pitchBundle.bumpMap,
      bumpScale: fcVis.bumpScale,
      roughnessMap: this.pitchBundle.roughnessMap,
      roughness: this.pitchBundle.roughnessMap ? 1.0 : fcVis.roughness,
      metalness: fcVis.metalness ?? 0.02,
      clearcoat: fcVis.clearcoat || 0,
      clearcoatRoughness: fcVis.clearcoatRoughness ?? 0.5,
      envMapIntensity: fcVis.envMapIntensity,
      transparent: !isClassic,
      depthWrite: !isParquet
    });
    this.pitchMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(BOARD_W_3D - 0.06, BOARD_H_3D - 0.06),
      this.pitchMat
    );
    this.pitchMesh.rotation.x = -Math.PI / 2;
    this.pitchMesh.position.y = 0.002;
    this.pitchMesh.receiveShadow = !isParquet;
    this.pitchMesh.renderOrder = -2;
    this.scene.add(this.pitchMesh);

    // Grupo dinámico exclusivo para el reflejo luminoso de la pelota en Parquet
    this.parquetMirrorGroup = new THREE.Group();
    this.parquetMirrorGroup.scale.set(1, -1, 1);
    this.parquetMirrorGroup.visible = isParquet;
    this.scene.add(this.parquetMirrorGroup);
  }

  /**
   * Genera textura procedural liviana (256x128) + bumpMap para neumáticos de caucho gastado:
   * banda de rodadura con surcos circunferenciales, tacos en ángulo y polvo de tierra en los canales.
   */
  _createTireTextureBundle() {
    const w = 256;
    const h = 128;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");

    const bc = document.createElement("canvas");
    bc.width = w;
    bc.height = h;
    const bctx = bc.getContext("2d");

    const rand = mulberry32(44987);

    // Base caucho oscuro desgastado (en LatheGeometry, v = 0..1 recorre el perfil: banda de rodadura en el centro)
    ctx.fillStyle = "#b8b0a6"; // Neutro claro para multiplicar limpio con instanceColor (caucho oscuro terroso)
    ctx.fillRect(0, 0, w, h);
    bctx.fillStyle = "#808080";
    bctx.fillRect(0, 0, w, h);

    // Flancos (sidewalls) ligeramente más oscuros con costillas concéntricas moldeadas y polvo de tierra
    const drawSidewall = (y0, y1) => {
      const g = ctx.createLinearGradient(0, y0, 0, y1);
      g.addColorStop(0, "#8e867d");
      g.addColorStop(0.5, "#aca499");
      g.addColorStop(1, "#948a7e");
      ctx.fillStyle = g;
      ctx.fillRect(0, y0, w, y1 - y0);

      ctx.strokeStyle = "rgba(58, 52, 46, 0.35)";
      ctx.lineWidth = 1.6;
      const midY = (y0 + y1) * 0.5;
      ctx.beginPath();
      ctx.moveTo(0, midY - 4);
      ctx.lineTo(w, midY - 4);
      ctx.moveTo(0, midY + 4);
      ctx.lineTo(w, midY + 4);
      ctx.stroke();

      bctx.strokeStyle = "#b4b4b4";
      bctx.lineWidth = 2.0;
      bctx.beginPath();
      bctx.moveTo(0, midY);
      bctx.lineTo(w, midY);
      bctx.stroke();
    };
    drawSidewall(0, 38);
    drawSidewall(90, h);

    // Banda de rodadura central (y = 36..92): tacos en ángulo + 3 surcos circunferenciales con polvo ocre
    const treadY0 = 36;
    const treadH = 56;
    ctx.fillStyle = "#c2b8ac";
    ctx.fillRect(0, treadY0, w, treadH);
    bctx.fillStyle = "#c8c8c8";
    bctx.fillRect(0, treadY0, w, treadH);

    // Tacos / ranuras diagonales de huella
    const lugs = 26;
    const lugStep = w / lugs;
    for (let i = -1; i <= lugs; i++) {
      const x0 = i * lugStep;
      // Ranuras diagonales de hombro a centro (empolvadas en tono tierra cálida)
      ctx.strokeStyle = "rgba(116, 88, 60, 0.72)";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(x0, treadY0);
      ctx.lineTo(x0 + lugStep * 0.45, treadY0 + treadH * 0.48);
      ctx.moveTo(x0 + lugStep * 0.55, treadY0 + treadH * 0.52);
      ctx.lineTo(x0 + lugStep * 0.1, treadY0 + treadH);
      ctx.stroke();

      bctx.strokeStyle = "#2e2e2e";
      bctx.lineWidth = 3.0;
      bctx.beginPath();
      bctx.moveTo(x0, treadY0);
      bctx.lineTo(x0 + lugStep * 0.45, treadY0 + treadH * 0.48);
      bctx.moveTo(x0 + lugStep * 0.55, treadY0 + treadH * 0.52);
      bctx.lineTo(x0 + lugStep * 0.1, treadY0 + treadH);
      bctx.stroke();
    }

    // 3 canales circunferenciales de drenaje (oscuros y con polvo terroso en el fondo)
    for (const gy of [treadY0 + 15, treadY0 + 28, treadY0 + 41]) {
      ctx.fillStyle = "rgba(96, 74, 52, 0.78)";
      ctx.fillRect(0, gy - 1.6, w, 3.2);
      bctx.fillStyle = "#222222";
      bctx.fillRect(0, gy - 2.0, w, 4.0);
    }

    // Manchas irregulares de polvo de tierra y grano fino sobre el caucho
    for (let i = 0; i < 420; i++) {
      const px = rand() * w;
      const py = rand() * h;
      const pr = 1.0 + rand() * 3.2;
      ctx.fillStyle =
        rand() > 0.42
          ? `rgba(176, 136, 94, ${(0.08 + rand() * 0.16).toFixed(3)})`
          : `rgba(52, 46, 40, ${(0.1 + rand() * 0.14).toFixed(3)})`;
      ctx.fillRect(px, py, pr, pr * 0.8);
    }

    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.ClampToEdgeWrapping;
    if (this.maxAniso) map.anisotropy = this.maxAniso;

    const bumpMap = new THREE.CanvasTexture(bc);
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.ClampToEdgeWrapping;
    if (this.maxAniso) bumpMap.anisotropy = this.maxAniso;

    return { map, bumpMap };
  }

  /**
   * Genera la textura procedural de alta nitidez (sin textos borrosos) para las vallas LED:
   * bloques geométricos vibrantes, chevrones, rombos y barras deportivas con emisivo controlado.
   */
  _createPerimeterBoardTexture(theme, repeatX = 2.0) {
    const w = 1024;
    const h = 128;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");

    const blocks =
      theme === "parquet"
        ? [
            { bg: "#2563eb", hi: "#60a5fa", acc: "#facc15", kind: "chevrons" },
            { bg: "#f97316", hi: "#fdba74", acc: "#ffffff", kind: "diamond" },
            { bg: "#facc15", hi: "#fef08a", acc: "#1e3a8a", kind: "bars" },
            { bg: "#06b6d4", hi: "#67e8f9", acc: "#ffffff", kind: "stripes" },
            { bg: "#ef4444", hi: "#fca5a5", acc: "#fef08a", kind: "rings" }
          ]
        : [
            { bg: "#16a34a", hi: "#86efac", acc: "#ffffff", kind: "chevrons" },
            { bg: "#0284c7", hi: "#7dd3fc", acc: "#facc15", kind: "bars" },
            { bg: "#facc15", hi: "#fef08a", acc: "#0f172a", kind: "stripes" },
            { bg: "#e11d48", hi: "#fda4af", acc: "#ffffff", kind: "diamond" },
            { bg: "#f8fafc", hi: "#ffffff", acc: "#16a34a", kind: "rings" }
          ];

    const segW = w / blocks.length;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const sx = i * segW;
      const cx = sx + segW * 0.5;
      const cy = h * 0.52;

      // Bloque LED saturado con degradado vertical limpio
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, b.hi);
      grad.addColorStop(0.2, b.bg);
      grad.addColorStop(0.84, b.bg);
      grad.addColorStop(1, "#0b1120");
      ctx.fillStyle = grad;
      ctx.fillRect(sx, 0, segW, h);

      ctx.save();
      ctx.beginPath();
      ctx.rect(sx + 6, 8, segW - 12, h - 18);
      ctx.clip();

      if (b.kind === "chevrons") {
        // Triple chevrón deportivo de alta nitidez
        ctx.fillStyle = b.acc;
        for (let k = -1; k <= 1; k++) {
          const ox = cx + k * 42;
          ctx.beginPath();
          ctx.moveTo(ox - 16, cy - 28);
          ctx.lineTo(ox + 2, cy - 28);
          ctx.lineTo(ox + 22, cy);
          ctx.lineTo(ox + 2, cy + 28);
          ctx.lineTo(ox - 16, cy + 28);
          ctx.lineTo(ox + 4, cy);
          ctx.closePath();
          ctx.fill();
        }
      } else if (b.kind === "diamond") {
        // Rombo central con barras laterales simétricas
        ctx.fillStyle = b.acc;
        ctx.beginPath();
        ctx.moveTo(cx, cy - 30);
        ctx.lineTo(cx + 30, cy);
        ctx.lineTo(cx, cy + 30);
        ctx.lineTo(cx - 30, cy);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = b.bg;
        ctx.beginPath();
        ctx.moveTo(cx, cy - 14);
        ctx.lineTo(cx + 14, cy);
        ctx.lineTo(cx, cy + 14);
        ctx.lineTo(cx - 14, cy);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = b.acc;
        ctx.fillRect(sx + 18, cy - 6, 36, 12);
        ctx.fillRect(sx + segW - 54, cy - 6, 36, 12);
      } else if (b.kind === "bars") {
        // Módulos rectangulares tipo ecualizador LED
        ctx.fillStyle = b.acc;
        const heights = [28, 52, 38, 60, 38, 52, 28];
        const barW = 14;
        const gap = 8;
        const totalW = heights.length * barW + (heights.length - 1) * gap;
        let bx = cx - totalW * 0.5;
        for (let k = 0; k < heights.length; k++) {
          const bh = heights[k];
          ctx.fillRect(bx, cy - bh * 0.5, barW, bh);
          bx += barW + gap;
        }
      } else if (b.kind === "stripes") {
        // Franjas diagonales dinámicas de alto contraste
        ctx.fillStyle = b.acc;
        for (let ox = sx - 20; ox < sx + segW + 40; ox += 40) {
          ctx.beginPath();
          ctx.moveTo(ox, 8);
          ctx.lineTo(ox + 18, 8);
          ctx.lineTo(ox - 10, h - 10);
          ctx.lineTo(ox - 28, h - 10);
          ctx.closePath();
          ctx.fill();
        }
      } else {
        // Círculo / insignia deportiva geométrica con franjas horizontales
        ctx.strokeStyle = b.acc;
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.arc(cx, cy, 24, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = b.acc;
        ctx.fillRect(sx + 16, cy - 12, 42, 8);
        ctx.fillRect(sx + 16, cy + 4, 42, 8);
        ctx.fillRect(sx + segW - 58, cy - 12, 42, 8);
        ctx.fillRect(sx + segW - 58, cy + 4, 42, 8);
      }
      ctx.restore();

      // Separador oscuro metálico entre módulos LED
      ctx.fillStyle = "#0b1120";
      ctx.fillRect(sx, 0, 6, h);
    }

    // Marco superior e inferior LED brillante
    ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
    ctx.fillRect(0, 0, w, 6);
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, h - 8, w, 8);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.repeat.set(repeatX, 1);
    if (this.maxAniso) tex.anisotropy = this.maxAniso;
    return tex;
  }

  _updateEnvPropsForOrientation() {
    const is2D = this.viewMode === "2d";
    if (this.parquetPropsGroup) {
      this.parquetPropsGroup.visible = this.fieldType === "parquet" && !is2D;
    }
    if (this.turfPropsGroup) {
      this.turfPropsGroup.visible = this.fieldType === "turf" && !is2D;
    }
  }

  _buildPerimeterAndGoals() {
    this.goalPostRings = [];
    this.perimeterPostEntries = [];
    this.postWrapMeshes = [];
    this.goalFrameMeshes = [];
    this.goalFrontPostMeshes = [];
    this.goalCageOnlyMeshes = [];

    const GOAL_BAR_Y = POST_HEIGHT + 0.035;
    const isParquet = this.fieldType === "parquet";

    // 1. Clavos perimetrales (adaptables por cancha) + postes tubulares blancos sólidos en los 4 palos de arco
    const shaftGeo = new THREE.CylinderGeometry(0.036, 0.04, POST_HEIGHT, 12);
    const neckGeo = new THREE.CylinderGeometry(0.056, 0.036, 0.024, 14);
    const headGeo = new THREE.CylinderGeometry(0.075, 0.072, 0.018, 18);
    const wrapGeo = new THREE.TorusGeometry(0.047, 0.014, 8, 16);

    const goalFrontPostGeo = new THREE.CylinderGeometry(0.048, 0.048, GOAL_BAR_Y, 16);
    const goalFrontJointGeo = new THREE.SphereGeometry(0.05, 14, 10);
    const ringGeo = new THREE.CylinderGeometry(0.098, 0.102, 0.016, 20);
    const contactRingGeo = new THREE.RingGeometry(0.099, 0.111, 20);
    contactRingGeo.rotateX(-Math.PI / 2);
    const postWearGeo = new THREE.CircleGeometry(0.145, 16);
    postWearGeo.rotateX(-Math.PI / 2);

    const postRand = mulberry32(4177);
    for (const p of this.world.posts) {
      const wx = toWorldX(p.x);
      const wz = toWorldZ(p.y);
      const grp = new THREE.Group();
      grp.position.set(wx, 0, wz);

      const wear = new THREE.Mesh(postWearGeo, this.matPitchNailWear);
      wear.position.y = 0.0038;
      grp.add(wear);

      if (p.isGoalPost) {
        // Palo frontal tubular 3D (en Tierra pasa a tronco rústico solo, sin travesaño ni malla)
        const postTube = new THREE.Mesh(goalFrontPostGeo, this.matGoalTube);
        postTube.position.y = GOAL_BAR_Y * 0.5;
        postTube.castShadow = !isParquet;
        postTube.receiveShadow = true;
        grp.add(postTube);
        this.goalFrameMeshes.push(postTube);
        this.goalFrontPostMeshes.push(postTube);

        const elbow = new THREE.Mesh(goalFrontJointGeo, this.matGoalTube);
        elbow.position.y = GOAL_BAR_Y;
        elbow.castShadow = !isParquet;
        grp.add(elbow);
        this.goalFrameMeshes.push(elbow);
        this.goalCageOnlyMeshes.push(elbow);

        const cRing = new THREE.Mesh(contactRingGeo, this.matNailContactRing);
        cRing.position.y = 0.0046;
        grp.add(cRing);

        const ring = new THREE.Mesh(ringGeo, p.goalSide === 1 ? this.matTeamBlue : this.matTeamRed);
        ring.position.y = 0.008;
        ring.receiveShadow = true;
        grp.add(ring);
        this.goalPostRings.push({ mesh: ring, goalSide: p.goalSide });
      } else {
        const pIdx = Math.floor(postRand() * this.nailMetalPool.length);
        const defaultShaftMat = this.nailShaftPool[pIdx];
        const defaultMetalMat = this.nailMetalPool[pIdx];

        const shaft = new THREE.Mesh(shaftGeo, defaultShaftMat);
        shaft.position.y = POST_HEIGHT * 0.5;
        shaft.castShadow = !isParquet;
        shaft.receiveShadow = true;
        grp.add(shaft);

        const neck = new THREE.Mesh(neckGeo, defaultShaftMat);
        neck.position.y = POST_HEIGHT - 0.014;
        neck.castShadow = !isParquet;
        grp.add(neck);

        const headRotY = postRand() * Math.PI * 2;
        const headTiltX = (postRand() - 0.5) * 0.032;
        const headTiltZ = (postRand() - 0.5) * 0.032;
        const head = new THREE.Mesh(headGeo, defaultMetalMat);
        head.position.y = POST_HEIGHT;
        head.rotation.set(headTiltX, headRotY, headTiltZ);
        head.castShadow = !isParquet;
        grp.add(head);

        this.perimeterPostEntries.push({ shaft, neck, head, defaultShaftMat, defaultMetalMat });
      }

      const wrap = new THREE.Mesh(wrapGeo, this.matString);
      wrap.rotation.x = Math.PI / 2;
      wrap.position.y = STRING_Y;
      grp.add(wrap);
      this.postWrapMeshes.push(wrap);

      this.scene.add(grp);
    }

    // 2. Estructura tubular 3D completa de ambos arcos (parantes traseros, travesaño frontal y jaula posterior)
    const backPostGeo = new THREE.CylinderGeometry(0.033, 0.035, NET_BACK_HEIGHT, 12);
    const backJointGeo = new THREE.SphereGeometry(0.035, 10, 8);
    for (const np of this.world.netPosts) {
      const nwx = toWorldX(np.x);
      const nwz = toWorldZ(np.y);
      const grp = new THREE.Group();
      grp.position.set(nwx, 0, nwz);

      const post = new THREE.Mesh(backPostGeo, this.matGoalTube);
      post.position.y = NET_BACK_HEIGHT * 0.5;
      post.castShadow = !isParquet;
      post.receiveShadow = true;
      grp.add(post);
      this.goalFrameMeshes.push(post);
      this.goalCageOnlyMeshes.push(post);

      const joint = new THREE.Mesh(backJointGeo, this.matGoalTube);
      joint.position.y = NET_BACK_HEIGHT;
      joint.castShadow = !isParquet;
      grp.add(joint);
      this.goalFrameMeshes.push(joint);
      this.goalCageOnlyMeshes.push(joint);

      this.scene.add(grp);
    }

    const addBar = (x1, y1, z1, x2, y2, z2, r = 0.032, mat = this.matGoalTube, parent = this.scene) => {
      const v1 = new THREE.Vector3(x1, y1, z1);
      const v2 = new THREE.Vector3(x2, y2, z2);
      const len = v1.distanceTo(v2);
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12), mat);
      bar.position.copy(v1).add(v2).multiplyScalar(0.5);
      bar.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        v2.clone().sub(v1).normalize()
      );
      bar.castShadow = !isParquet;
      bar.receiveShadow = true;
      parent.add(bar);
      this.goalFrameMeshes.push(bar);
      this.goalCageOnlyMeshes.push(bar);
    };

    const lx = toWorldX(BOARD.FIELD_X);
    const rx = toWorldX(BOARD.FIELD_RIGHT);
    const gt = toWorldZ(BOARD.GOAL_TOP);
    const gb = toWorldZ(BOARD.GOAL_BOTTOM);
    const lBackX = toWorldX(BOARD.FIELD_X - BOARD.GOAL_DEPTH);
    const rBackX = toWorldX(BOARD.FIELD_RIGHT + BOARD.GOAL_DEPTH);
    const bTop = toWorldZ(BOARD.GOAL_TOP + 8);
    const bBot = toWorldZ(BOARD.GOAL_BOTTOM - 8);

    // Travesaños frontales gruesos + jaula tubular superior e inferior + techo de red visible desde arriba
    const buildGoalCage = (fx, bx) => {
      // Travesaño frontal superior
      addBar(fx, GOAL_BAR_Y, gt, fx, GOAL_BAR_Y, gb, 0.046);
      // Travesaño trasero superior
      addBar(bx, NET_BACK_HEIGHT, bTop, bx, NET_BACK_HEIGHT, bBot, 0.031);
      // Soportes superiores laterales inclinados (frente -> fondo)
      addBar(fx, GOAL_BAR_Y, gt, bx, NET_BACK_HEIGHT, bTop, 0.032);
      addBar(fx, GOAL_BAR_Y, gb, bx, NET_BACK_HEIGHT, bBot, 0.032);
      // Tubos base a ras del suelo que anclan el arco y la red
      addBar(fx, 0.022, gt, bx, 0.022, bTop, 0.022);
      addBar(fx, 0.022, gb, bx, 0.022, bBot, 0.022);
      addBar(bx, 0.022, bTop, bx, 0.022, bBot, 0.022);

      // Techo inclinado de malla tejida (clave para leer la red real desde cámara superior 60°)
      const roofGeo = new THREE.BufferGeometry();
      const roofVerts = new Float32Array([
        fx, GOAL_BAR_Y - 0.004, gt,
        fx, GOAL_BAR_Y - 0.004, gb,
        bx, NET_BACK_HEIGHT - 0.004, bBot,
        bx, NET_BACK_HEIGHT - 0.004, bTop
      ]);
      const roofUvs = new Float32Array([
        0, 0,
        1, 0,
        1, 1,
        0, 1
      ]);
      roofGeo.setAttribute("position", new THREE.BufferAttribute(roofVerts, 3));
      roofGeo.setAttribute("uv", new THREE.BufferAttribute(roofUvs, 2));
      roofGeo.setIndex([0, 1, 2, 0, 2, 3]);
      roofGeo.computeVertexNormals();
      const roofMesh = new THREE.Mesh(roofGeo, this.matNetMesh);
      roofMesh.castShadow = !isParquet;
      this.scene.add(roofMesh);
      this.goalRoofNets.push(roofMesh);
    };
    this.goalRoofNets = [];
    buildGoalCage(lx, lBackX);
    buildGoalCage(rx, rBackX);

    // 3. Hilos/ligas elásticas perimetrales 3D abrazando la altura media del vástago
    this.stringMeshes = [];
    for (const seg of this.world.strings) {
      const ribbon = this._createDynamicTubeRibbon(12, 0.017, this.matString);
      this._updateStringGeometry(ribbon, seg, seg, STRING_Y);
      this.scene.add(ribbon.mesh);
      this.stringMeshes.push({ seg, ribbon });
    }

    // 4. Paredes de malla de los arcos (blanco hueso legible + sombra sutil proyectada en canchas con sol)
    this.netWalls = [];
    for (const seg of this.world.netSegments) {
      const segsX = 8;
      const geo = new THREE.PlaneGeometry(1, NET_BACK_HEIGHT, segsX, 2);
      const mesh = new THREE.Mesh(geo, this.matNetMesh);
      mesh.castShadow = !isParquet;
      this.scene.add(mesh);

      // Borde superior de hilo en cada pared del arco
      const topCord = this._createDynamicTubeRibbon(8, 0.014, this.matStringWhite);
      this.scene.add(topCord.mesh);

      const entry = { seg, mesh, geo, segsX, topCord };
      this._updateNetWallGeometry(entry, seg);
      this.netWalls.push(entry);
    }

    this._applyPerimeterFieldMaterials(this.fieldType);
  }

  _applyPerimeterFieldMaterials(fieldType) {
    const isDirt = fieldType === "dirt";
    let strMat = this.matString;
    if (fieldType === "turf") strMat = this.matStringWhite;
    else if (fieldType === "concrete") strMat = this.matStringDark;
    else if (fieldType === "parquet") strMat = this.matStringParquet;

    let goalMat = this.matGoalTube;
    if (fieldType === "concrete") goalMat = this.matGoalTubeConcrete;
    else if (isDirt) goalMat = this.matGoalWoodDirt;

    if (this.goalFrameMeshes) {
      for (const m of this.goalFrameMeshes) {
        m.material = goalMat;
      }
    }
    // En Tierra (pichanga de barrio): solo los 2 postes/troncos rústicos en cada boca de arco (sin travesaño ni red)
    if (this.goalFrontPostMeshes) {
      for (const p of this.goalFrontPostMeshes) {
        if (isDirt) {
          p.scale.set(1.24, 1.05, 1.24);
        } else {
          p.scale.set(1, 1, 1);
        }
      }
    }
    if (this.goalCageOnlyMeshes) {
      for (const m of this.goalCageOnlyMeshes) {
        m.visible = !isDirt;
      }
    }
    if (this.netWalls) {
      for (const entry of this.netWalls) {
        entry.mesh.material = this.matNetMesh;
        entry.mesh.visible = !isDirt;
        entry.topCord.mesh.material = this.matStringWhite;
        entry.topCord.mesh.visible = !isDirt;
      }
    }
    if (this.goalRoofNets) {
      for (const m of this.goalRoofNets) {
        m.material = this.matNetMesh;
        m.visible = !isDirt;
      }
    }
    if (this.stringMeshes) {
      for (const item of this.stringMeshes) {
        item.ribbon.mesh.material = strMat;
      }
    }
    if (this.postWrapMeshes) {
      for (const w of this.postWrapMeshes) {
        w.material = strMat;
      }
    }
    if (this.perimeterPostEntries) {
      for (const entry of this.perimeterPostEntries) {
        if (fieldType === "dirt") {
          entry.shaft.material = this.matPostDirtWood;
          entry.neck.material = this.matPostDirtWood;
          entry.head.material = this.matPostDirtWood;
        } else if (fieldType === "concrete") {
          entry.shaft.material = this.matPostConcreteSteel;
          entry.neck.material = this.matPostConcreteSteel;
          entry.head.material = this.matPostConcreteSteel;
        } else if (fieldType === "parquet") {
          entry.shaft.material = this.matPostParquetDark;
          entry.neck.material = this.matPostParquetDark;
          entry.head.material = this.matPostParquetDark;
        } else if (fieldType === "turf") {
          entry.shaft.material = this.matPostTurfGraphite;
          entry.neck.material = this.matPostTurfGraphite;
          entry.head.material = this.matPostTurfGraphite;
        } else {
          entry.shaft.material = entry.defaultShaftMat;
          entry.neck.material = entry.defaultShaftMat;
          entry.head.material = entry.defaultMetalMat;
        }
      }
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
      this.nailsGroup.traverse((child) => {
        if (child.isMesh && child.geometry) {
          child.geometry.dispose();
        }
      });
      this.scene.remove(this.nailsGroup);
    }
    this.nailsGroup = new THREE.Group();
    this.nailRingEntries = [];
    this.nailEntriesById = new Map();

    // Clavos 3D con un poco más de cuerpo en vástago (r ~0.072) y cabeza (r ~0.134),
    // conservando la misma altura y arandelas equilibradas (sin tocar física)
    const shaftGeo = new THREE.CylinderGeometry(0.07, 0.074, NAIL_HEIGHT, 16);
    const neckGeo = new THREE.CylinderGeometry(0.108, 0.07, 0.038, 18);
    const headGeo = new THREE.CylinderGeometry(0.133, 0.136, 0.04, 22);
    const bevelCapGeo = new THREE.CylinderGeometry(0.108, 0.133, 0.02, 22);
    const ringGeo = new THREE.CylinderGeometry(0.14, 0.145, 0.032, 22);
    const contactRingGeo = new THREE.RingGeometry(0.144, 0.158, 22);
    contactRingGeo.rotateX(-Math.PI / 2);
    const nailWearGeo = new THREE.CircleGeometry(0.205, 16);
    nailWearGeo.rotateX(-Math.PI / 2);

    const nailRand = mulberry32(90210);
    for (const n of this.world.nails) {
      const vp = physicsToVisual(n.x, n.y, this.flipPerspective);
      const wx = toWorldX(vp.x);
      const wz = toWorldZ(vp.y);
      const grp = new THREE.Group();
      grp.position.set(wx, 0, wz);

      const matIdx = Math.floor(nailRand() * this.nailMetalPool.length);
      const nailMat = this.nailMetalPool[matIdx];
      const shaftMat = this.nailShaftPool[matIdx];

      // Sombreado / desgaste sutil alrededor de la base del clavo
      const wearHalo = new THREE.Mesh(nailWearGeo, this.matPitchNailWear);
      wearHalo.position.y = 0.0038;
      grp.add(wearHalo);

      // Borde oscuro firme de contacto para separar la arandela sobre cualquier superficie
      const contactBorder = new THREE.Mesh(contactRingGeo, this.matNailContactRing);
      contactBorder.position.y = 0.0048;
      grp.add(contactBorder);

      // Arandela de equipo saturada (#2563EB Azul / #DC2626 Rojo) equilibrada alrededor del vástago
      const ring = new THREE.Mesh(ringGeo, this._teamMaterial(n.team));
      ring.position.y = 0.016;
      ring.receiveShadow = true;
      grp.add(ring);

      // Vástago metálico robusto con micro-inclinación artesanal y soporte para micro-vibración al impacto
      const stem = new THREE.Group();
      const baseRx = (nailRand() - 0.5) * 0.022;
      const baseRz = (nailRand() - 0.5) * 0.022;
      stem.rotation.x = baseRx;
      stem.rotation.z = baseRz;

      const shaft = new THREE.Mesh(shaftGeo, shaftMat);
      shaft.position.y = NAIL_HEIGHT * 0.5;
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      stem.add(shaft);

      // Cuello cónico sólido bajo la cabeza del clavo
      const neck = new THREE.Mesh(neckGeo, shaftMat);
      neck.position.y = NAIL_HEIGHT - 0.019;
      neck.castShadow = true;
      stem.add(neck);

      // Cabeza metálica "chunky" con mayor volumen y bisel superior limpio
      const headRotY = nailRand() * Math.PI * 2;
      const headTiltX = (nailRand() - 0.5) * 0.026;
      const headTiltZ = (nailRand() - 0.5) * 0.026;

      const head = new THREE.Mesh(headGeo, nailMat);
      head.position.y = NAIL_HEIGHT + 0.007;
      head.rotation.set(headTiltX, headRotY, headTiltZ);
      head.castShadow = true;
      stem.add(head);

      const bevelCap = new THREE.Mesh(bevelCapGeo, nailMat);
      bevelCap.position.y = NAIL_HEIGHT + 0.036;
      bevelCap.rotation.set(headTiltX, headRotY, headTiltZ);
      stem.add(bevelCap);

      grp.add(stem);
      this.nailsGroup.add(grp);

      const entry = {
        mesh: ring,
        grp,
        stem,
        nail: n,
        team: n.team,
        baseRx,
        baseRz,
        vibAmp: 0,
        vibPhase: 0,
        vibDirX: 1,
        vibDirZ: 0
      };
      this.nailRingEntries.push(entry);
      this.nailEntriesById.set(n.id, entry);
    }

    this.scene.add(this.nailsGroup);
    this.builtFormation = this.world.formationKey;
    this._syncParquetReflections();
  }

  _teamMaterial(team) {
    const isBlue = this.flipPerspective ? team === 2 : team === 1;
    return isBlue ? this.matTeamBlue : this.matTeamRed;
  }

  _syncParquetReflections() {
    const isParquet = this.fieldType === "parquet";

    if (this.pitchMesh) {
      this.pitchMesh.receiveShadow = !isParquet;
    }
    if (this.openSurroundMesh) {
      this.openSurroundMesh.receiveShadow = !isParquet;
    }
    if (this.openSurroundMat) {
      this.openSurroundMat.depthWrite = !isParquet;
    }
    if (this.matPitchNailWear) {
      this.matPitchNailWear.visible = !isParquet;
    }
    if (this.pitchMat) {
      this.pitchMat.depthWrite = !isParquet;
    }
    if (this.parquetMirrorGroup) {
      this.parquetMirrorGroup.visible = isParquet;
    }
    if (this.ballMesh) {
      this.ballMesh.castShadow = !isParquet;
    }
    if (this.paddleMesh) {
      this.paddleMesh.castShadow = !isParquet;
    }
    if (this.netWalls) {
      for (const entry of this.netWalls) {
        entry.mesh.castShadow = !isParquet;
      }
    }
    if (this.goalRoofNets) {
      for (const m of this.goalRoofNets) {
        m.castShadow = !isParquet;
      }
    }
    if (this.goalFrameMeshes) {
      for (const m of this.goalFrameMeshes) {
        m.castShadow = !isParquet;
      }
    }
    if (this.parquetBallShadowMesh) {
      this.parquetBallShadowMesh.visible = isParquet;
    }
    this._updateLightForOrientation();
    if (isParquet) {
      this._rebuildParquetStaticCacheIfNeeded();
    }
  }

  _resolvePitchVisuals(fieldType) {
    const base = (FIELD_CONFIGS[fieldType] || FIELD_CONFIGS.classic).visual;
    if (fieldType === "parquet") {
      return {
        ...base,
        roughness: 0.22,
        metalness: 0.06,
        envMapIntensity: 0.8,
        clearcoat: 0.42,
        clearcoatRoughness: 0.22
      };
    }
    if (fieldType === "dirt") {
      return { ...base, roughness: 0.92, metalness: 0.01, envMapIntensity: 0.28 };
    }
    if (fieldType === "concrete") {
      return {
        ...base,
        roughness: 0.87,
        metalness: 0.02,
        envMapIntensity: 0.32,
        bumpScale: Math.max(base.bumpScale || 0.012, 0.017)
      };
    }
    if (fieldType === "turf") {
      return { ...base, roughness: 0.88, metalness: 0.02, envMapIntensity: 0.34 };
    }
    return { ...base, metalness: 0.02 };
  }

  _refreshTeamColors() {
    if (this.nailRingEntries) {
      for (const item of this.nailRingEntries) {
        const vp = physicsToVisual(item.nail.x, item.nail.y, this.flipPerspective);
        item.grp.position.set(toWorldX(vp.x), 0, toWorldZ(vp.y));
        item.mesh.material = this._teamMaterial(item.team);
      }
    }
    if (this.fieldType === "parquet") {
      this._rebuildParquetStaticCacheIfNeeded();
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
    // Malla visual ~18% más grande ("chunky") conservando intacto el radio físico de colisión
    const geo = new THREE.SphereGeometry(BALL_VIS_R, 36, 26);
    this.ballMesh = new THREE.Mesh(geo, this.marbleMaterials["classic-soccer"]);
    this.ballMesh.position.set(0, BALL_VIS_R, 0);
    this.ballMesh.castShadow = this.fieldType !== "parquet";
    this.ballMesh.receiveShadow = true;
    this.scene.add(this.ballMesh);
    this.currentMarbleStyle = "classic-soccer";

    // Pelota auxiliar (una sola vez) para la salida visual de gol potente en tierra
    this.goalExitMesh = new THREE.Mesh(geo, this.marbleMaterials["classic-soccer"]);
    this.goalExitMesh.castShadow = true;
    this.goalExitMesh.visible = false;
    this.scene.add(this.goalExitMesh);

    // Sombra de contacto circular natural bajo la pelota en TODAS las canchas para máxima separación del piso
    const contactGeo = new THREE.PlaneGeometry(BALL_VIS_R * 2.38, BALL_VIS_R * 2.38);
    contactGeo.rotateX(-Math.PI / 2);
    const contactMat = new THREE.MeshBasicMaterial({
      map: this.texSoftBallShadow,
      color: 0xffffff,
      transparent: true,
      opacity: 0.78,
      depthWrite: false
    });
    this.ballContactShadowMesh = new THREE.Mesh(contactGeo, contactMat);
    this.ballContactShadowMesh.position.set(0, 0.0042, 0);
    this.ballContactShadowMesh.renderOrder = 0;
    this.scene.add(this.ballContactShadowMesh);

    // Micro-sombra adicional suave exclusiva de Parquet
    const softShadowGeo = new THREE.PlaneGeometry(BALL_VIS_R * 1.72, BALL_VIS_R * 1.72);
    softShadowGeo.rotateX(-Math.PI / 2);
    this.parquetBallShadowMesh = new THREE.Mesh(softShadowGeo, this.matParquetBallShadow);
    this.parquetBallShadowMesh.position.set(0, 0.0038, 0);
    this.parquetBallShadowMesh.visible = this.fieldType === "parquet";
    this.parquetBallShadowMesh.renderOrder = 0;
    this.scene.add(this.parquetBallShadowMesh);

    // Reflejo vertical luminoso corto en Parquet ajustado al nuevo radio visual de la pelota
    const mirrorGeo = new THREE.SphereGeometry(BALL_VIS_R, 24, 16);
    this.ballMirrorMesh = new THREE.Mesh(mirrorGeo, this.mirrorBallMaterials["classic-soccer"]);
    this.ballMirrorMesh.scale.set(0.95, 0.86, 0.95);
    this.ballMirrorMesh.position.set(0, BALL_VIS_R * 0.88, 0);
    this.ballMirrorMesh.renderOrder = -1;
    this.parquetMirrorGroup.add(this.ballMirrorMesh);
  }

  _buildPaddle() {
    // Palito de helado de madera 3D chunky y artesanal, proporcionado a los clavos y la pelota
    // Forma de cápsula plana con ambos extremos redondeados y bisel suave estilo madera lijada
    const bevelSize = 0.009;
    const bevelThick = 0.009;
    const hw = (STICK_WIDTH - bevelSize * 2) * 0.5;
    const bottomCenterY = hw + bevelSize;
    const topCenterY = STICK_LEN - hw - bevelSize;

    const shape = new THREE.Shape();
    shape.absarc(0, bottomCenterY, hw, Math.PI, Math.PI * 2, false);
    shape.lineTo(hw, topCenterY);
    shape.absarc(0, topCenterY, hw, 0, Math.PI, false);
    shape.closePath();

    const coreDepth = Math.max(0.012, STICK_THICK - bevelThick * 2);
    const stickGeo = new THREE.ExtrudeGeometry(shape, {
      depth: coreDepth,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize,
      bevelThickness: bevelThick,
      curveSegments: 14
    });

    // Centrar el grosor en Z y normalizar UVs (v = 0 en la punta inferior desgastada, v = 1 arriba)
    stickGeo.translate(0, 0, -coreDepth * 0.5);
    const posAttr = stickGeo.attributes.position;
    const uvAttr = stickGeo.attributes.uv;
    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      uvAttr.setXY(i, vx / STICK_WIDTH + 0.5, vy / STICK_LEN);
    }
    uvAttr.needsUpdate = true;

    // Rotar 90° en Y para que la cara plana ancha mire hacia +X (dirección de empuje de la pelota)
    stickGeo.rotateY(Math.PI / 2);

    this.paddleMat = new THREE.MeshStandardMaterial({
      map: this.birchStickBundle.map,
      bumpMap: this.birchStickBundle.bumpMap,
      bumpScale: 0.009,
      roughness: 0.68,
      metalness: 0.02,
      envMapIntensity: 0.65,
      transparent: true,
      opacity: 1
    });

    this.paddleGroup = new THREE.Group();
    // Pivote en la punta inferior del palito para inclinarlo limpiamente hacia atrás (~22°)
    this.stickPivot = new THREE.Group();

    this.paddleMesh = new THREE.Mesh(stickGeo, this.paddleMat);
    this.paddleMesh.castShadow = this.fieldType !== "parquet";
    this.paddleMesh.receiveShadow = true;
    this.stickPivot.add(this.paddleMesh);

    // Franja horizontal de identificación de equipo cerca de la parte superior (Azul / Rojo)
    this.paddleBandMesh = new THREE.Mesh(
      new THREE.BoxGeometry(STICK_THICK + 0.007, 0.062, STICK_WIDTH + 0.007),
      this.matStickBandBlue
    );
    this.paddleBandMesh.position.set(0, STICK_LEN - 0.22, 0);
    this.stickPivot.add(this.paddleBandMesh);

    this.paddleGroup.add(this.stickPivot);
    this.paddleGroup.visible = false;
    this.scene.add(this.paddleGroup);
  }

  _createAimShaftTexture() {
    // Textura procedural nítida y vibrante con bordes definidos y chevrones luminosos que avanzan por offset.x
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 32;
    const ctx = c.getContext("2d");

    // 1. Cuerpo firme y saturado con bordes bien definidos (sin aspecto lavado)
    const vGrad = ctx.createLinearGradient(0, 0, 0, 32);
    vGrad.addColorStop(0.0, "rgba(255,255,255,0.0)");
    vGrad.addColorStop(0.1, "rgba(255,255,255,0.88)");
    vGrad.addColorStop(0.5, "rgba(255,255,255,0.96)");
    vGrad.addColorStop(0.9, "rgba(255,255,255,0.88)");
    vGrad.addColorStop(1.0, "rgba(255,255,255,0.0)");
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 128, 32);

    // 2. Pulso luminoso nítido en forma de chevrón que fluye hacia la punta (+X)
    const pulseGrad = ctx.createLinearGradient(16, 0, 114, 0);
    pulseGrad.addColorStop(0.0, "rgba(255,255,255,0.0)");
    pulseGrad.addColorStop(0.45, "rgba(255,255,255,0.46)");
    pulseGrad.addColorStop(0.8, "rgba(255,255,255,1.0)");
    pulseGrad.addColorStop(0.95, "rgba(255,255,255,0.28)");
    pulseGrad.addColorStop(1.0, "rgba(255,255,255,0.0)");

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(22, 4);
    ctx.lineTo(80, 4);
    ctx.lineTo(114, 16);
    ctx.lineTo(80, 28);
    ctx.lineTo(22, 28);
    ctx.lineTo(54, 16);
    ctx.closePath();
    ctx.fillStyle = pulseGrad;
    ctx.fill();
    ctx.restore();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  _createAimShadowTexture() {
    // Halo de sombra suave debajo de la flecha (sin bordes duros ni cortes)
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 32;
    const ctx = c.getContext("2d");

    const vGrad = ctx.createLinearGradient(0, 0, 0, 32);
    vGrad.addColorStop(0.0, "rgba(255,255,255,0.0)");
    vGrad.addColorStop(0.28, "rgba(255,255,255,0.72)");
    vGrad.addColorStop(0.5, "rgba(255,255,255,1.0)");
    vGrad.addColorStop(0.72, "rgba(255,255,255,0.72)");
    vGrad.addColorStop(1.0, "rgba(255,255,255,0.0)");
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 64, 32);

    // Desvanecimiento sutil justo al salir de la pelota
    ctx.globalCompositeOperation = "destination-in";
    const hGrad = ctx.createLinearGradient(0, 0, 64, 0);
    hGrad.addColorStop(0.0, "rgba(255,255,255,0.18)");
    hGrad.addColorStop(0.16, "rgba(255,255,255,1.0)");
    hGrad.addColorStop(1.0, "rgba(255,255,255,1.0)");
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 0, 64, 32);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  _createAimOutlineTexture() {
    // Borde suave y armónico con fade-in progresivo en el nacimiento junto a la pelota (sin corte negro duro)
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 32;
    const ctx = c.getContext("2d");

    const vGrad = ctx.createLinearGradient(0, 0, 0, 32);
    vGrad.addColorStop(0.0, "rgba(255,255,255,0.0)");
    vGrad.addColorStop(0.14, "rgba(255,255,255,0.82)");
    vGrad.addColorStop(0.5, "rgba(255,255,255,1.0)");
    vGrad.addColorStop(0.86, "rgba(255,255,255,0.82)");
    vGrad.addColorStop(1.0, "rgba(255,255,255,0.0)");
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 128, 32);

    ctx.globalCompositeOperation = "destination-in";
    const hGrad = ctx.createLinearGradient(0, 0, 128, 0);
    hGrad.addColorStop(0.0, "rgba(255,255,255,0.0)");
    hGrad.addColorStop(0.26, "rgba(255,255,255,0.95)");
    hGrad.addColorStop(1.0, "rgba(255,255,255,1.0)");
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 0, 128, 32);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  _createAimArrowRig(baseShaftGeo, baseHeadGeo, shaftTex, shadowTex, outlineTex) {
    const group = new THREE.Group();

    // Geometrías con atributo `color` pre-alocado (1 sola vez) para degradado longitudinal real sin allocaciones
    const coreShaftGeo = baseShaftGeo.clone();
    const shaftCount = coreShaftGeo.attributes.position.count;
    const shaftColors = new Float32Array(shaftCount * 3);
    shaftColors.fill(1);
    coreShaftGeo.setAttribute("color", new THREE.BufferAttribute(shaftColors, 3));

    const coreHeadGeo = baseHeadGeo.clone();
    const headCount = coreHeadGeo.attributes.position.count;
    const headColors = new Float32Array(headCount * 3);
    headColors.fill(1);
    coreHeadGeo.setAttribute("color", new THREE.BufferAttribute(headColors, 3));

    const shadowShaftMat = new THREE.MeshBasicMaterial({
      color: 0x0a131c,
      map: shadowTex,
      transparent: true,
      opacity: 0.24,
      depthWrite: false
    });
    const shadowHeadMat = new THREE.MeshBasicMaterial({
      color: 0x0a131c,
      transparent: true,
      opacity: 0.22,
      depthWrite: false
    });
    const outlineShaftMat = new THREE.MeshBasicMaterial({
      color: 0x0b1628,
      map: outlineTex,
      transparent: true,
      opacity: 0.56,
      depthTest: false,
      depthWrite: false
    });
    const outlineHeadMat = new THREE.MeshBasicMaterial({
      color: 0x0b1628,
      transparent: true,
      opacity: 0.58,
      depthTest: false,
      depthWrite: false
    });
    const glowShaftMat = new THREE.MeshBasicMaterial({
      color: 0xff5a36,
      map: outlineTex,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false
    });
    const glowHeadMat = new THREE.MeshBasicMaterial({
      color: 0xff5a36,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false
    });
    const coreShaftMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: shaftTex,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false
    });
    // Fade-in progresivo y limpio en el nacimiento de la flecha junto a la pelota (cero corte duro)
    coreShaftMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying float vAimShaftU;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvAimShaftU = position.x;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vAimShaftU;")
        .replace(
          "#include <dithering_fragment>",
          "gl_FragColor.a *= smoothstep(0.0, 0.22, vAimShaftU);\n#include <dithering_fragment>"
        );
    };
    coreShaftMat.customProgramCacheKey = () => "aim-shaft-base-fade-v1";

    const coreHeadMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false
    });

    const shadowShaft = new THREE.Mesh(baseShaftGeo, shadowShaftMat);
    shadowShaft.position.y = 0.013;
    shadowShaft.renderOrder = 2;

    const shadowHead = new THREE.Mesh(baseHeadGeo, shadowHeadMat);
    shadowHead.position.y = 0.0135;
    shadowHead.renderOrder = 2;

    const outlineShaft = new THREE.Mesh(baseShaftGeo, outlineShaftMat);
    outlineShaft.position.y = 0.015;
    outlineShaft.renderOrder = 8;

    const outlineHead = new THREE.Mesh(baseHeadGeo, outlineHeadMat);
    outlineHead.position.y = 0.0152;
    outlineHead.renderOrder = 8;

    const glowShaft = new THREE.Mesh(baseShaftGeo, glowShaftMat);
    glowShaft.position.y = 0.0155;
    glowShaft.renderOrder = 9;

    const glowHead = new THREE.Mesh(baseHeadGeo, glowHeadMat);
    glowHead.position.y = 0.0158;
    glowHead.renderOrder = 9;

    const coreShaft = new THREE.Mesh(coreShaftGeo, coreShaftMat);
    coreShaft.position.y = 0.016;
    coreShaft.renderOrder = 10;

    const coreHead = new THREE.Mesh(coreHeadGeo, coreHeadMat);
    coreHead.position.y = 0.0165;
    coreHead.renderOrder = 10;

    group.add(shadowShaft, shadowHead, outlineShaft, outlineHead, glowShaft, glowHead, coreShaft, coreHead);
    group.visible = false;
    this.scene.add(group);

    return {
      group,
      shaftTex,
      coreShaftGeo,
      coreHeadGeo,
      shadowShaft,
      shadowHead,
      outlineShaft,
      outlineHead,
      glowShaft,
      glowHead,
      coreShaft,
      coreHead,
      shadowShaftMat,
      shadowHeadMat,
      outlineShaftMat,
      outlineHeadMat,
      glowShaftMat,
      glowHeadMat,
      coreShaftMat,
      coreHeadMat
    };
  }

  _buildAimVisuals() {
    // Flecha con cuerpo subdividido en 16 tramos y perfil ligeramente cónico (más ancho atrás, se afina hacia la punta)
    const shaftGeo = new THREE.PlaneGeometry(1, 1, 16, 1);
    shaftGeo.rotateX(-Math.PI / 2);
    shaftGeo.translate(0.5, 0, 0);
    const shaftPos = shaftGeo.attributes.position;
    for (let i = 0; i < shaftPos.count; i++) {
      const u = THREE.MathUtils.clamp(shaftPos.getX(i), 0, 1);
      // Ancho 1.18x en el nacimiento junto a la pelota -> se afina suavemente a 0.76x justo antes de abrirse en la cabeza
      const taper = THREE.MathUtils.lerp(1.18, 0.76, Math.pow(u, 0.85));
      shaftPos.setZ(i, shaftPos.getZ(i) * taper);
    }
    shaftPos.needsUpdate = true;

    // Punta estilizada tipo dardo/chevrón robusto apuntando a +X
    const headShape = new THREE.Shape();
    headShape.moveTo(0, -0.5);
    headShape.lineTo(1, 0);
    headShape.lineTo(0, 0.5);
    headShape.lineTo(0.18, 0);
    headShape.closePath();
    const headGeo = new THREE.ShapeGeometry(headShape);
    headGeo.rotateX(-Math.PI / 2);

    const primaryShaftTex = this._createAimShaftTexture();
    const bounceShaftTex = primaryShaftTex.clone();
    bounceShaftTex.needsUpdate = true;
    const shadowTex = this._createAimShadowTexture();
    const outlineTex = this._createAimOutlineTexture();

    this.aimArrowPrimary = this._createAimArrowRig(shaftGeo, headGeo, primaryShaftTex, shadowTex, outlineTex);
    this.aimArrowBounce = this._createAimArrowRig(shaftGeo, headGeo, bounceShaftTex, shadowTex, outlineTex);

    // Aro de punto de impacto previsto (Guía completa)
    const hitGeo = new THREE.RingGeometry(0.044, 0.068, 24);
    hitGeo.rotateX(-Math.PI / 2);
    this.aimHitRing = new THREE.Mesh(
      hitGeo,
      new THREE.MeshBasicMaterial({
        color: 0x67d5fa,
        transparent: true,
        opacity: 0.74,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    this.aimHitRing.position.y = 0.017;
    this.aimHitRing.renderOrder = 3;
    this.aimHitRing.visible = false;
    this.scene.add(this.aimHitRing);

    // Anillo pulsante de turno listo alrededor de la polca (ajustado al tamaño visual chunky)
    const readyGeo = new THREE.RingGeometry(BALL_VIS_R + 0.055, BALL_VIS_R + 0.088, 32);
    readyGeo.rotateX(-Math.PI / 2);
    this.readyRing = new THREE.Mesh(
      readyGeo,
      new THREE.MeshBasicMaterial({ color: 0x3894f0, transparent: true, opacity: 0.65, side: THREE.DoubleSide })
    );
    this.readyRing.position.y = 0.013;
    this.readyRing.visible = false;
    this.scene.add(this.readyRing);

    // Doble chevrón translúcido azul (») de dirección de ataque antes del primer tiro (creado 1 sola vez)
    const chH = 0.65; // Alto total = 1.30 unidades en eje Z
    const chW = 0.62; // Ancho horizontal de la punta en eje X
    const chT = 0.24; // Grosor real perpendicular de los brazos
    const shiftX = (chT * Math.hypot(chW, chH)) / chH;
    const chevShape = new THREE.Shape();
    chevShape.moveTo(0, chH);
    chevShape.lineTo(shiftX, chH);
    chevShape.lineTo(chW + shiftX, 0);
    chevShape.lineTo(shiftX, -chH);
    chevShape.lineTo(0, -chH);
    chevShape.lineTo(chW, 0);
    chevShape.closePath();

    const chevGeo = new THREE.ShapeGeometry(chevShape);
    chevGeo.rotateX(-Math.PI / 2);

    this.kickoffCueGroup = new THREE.Group();
    this.kickoffChevrons = [];
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x3894f0,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const m = new THREE.Mesh(chevGeo, mat);
      m.position.set(0.42 + i * 0.58, 0, 0);
      this.kickoffCueGroup.add(m);
      this.kickoffChevrons.push(m);
    }
    this.kickoffCueGroup.position.y = 0.015;
    this.kickoffCueGroup.visible = false;
    this.scene.add(this.kickoffCueGroup);
  }

  _buildEffectPools() {
    this.effectsGroup = new THREE.Group();
    this.scene.add(this.effectsGroup);

    // Pool de esferas para la estela de velocidad
    this.trailPool = [];
    const trailGeo = new THREE.SphereGeometry(BALL_VIS_R * 0.65, 12, 10);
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

    // Pool fijo de chispas 3D (sin crear ni destruir materiales en cada rebote)
    this.sparkPool = [];
    for (let i = 0; i < 36; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xfff1cc, transparent: true, opacity: 0, depthWrite: false });
      const mesh = new THREE.Mesh(this.geoSpark, mat);
      mesh.visible = false;
      this.effectsGroup.add(mesh);
      this.sparkPool.push({
        active: false,
        mesh,
        mat,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 0.42
      });
    }

    // Pool fijo de ondas metálicas 3D
    this.ringPool = [];
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xfff6d8,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(this.geoRing, mat);
      mesh.visible = false;
      this.effectsGroup.add(mesh);
      this.ringPool.push({
        active: false,
        mesh,
        mat,
        life: 0,
        maxLife: 0.28,
        maxScale: 2.5
      });
    }

    // Pool fijo de confeti 3D (76 piezas reutilizables, evita allocaciones y compilación de shaders en cada gol)
    this.confettiPool = [];
    for (let i = 0; i < 76; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.48,
        metalness: 0.08,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0
      });
      const mesh = new THREE.Mesh(this.geoConfetti, mat);
      mesh.visible = false;
      this.effectsGroup.add(mesh);
      this.confettiPool.push({
        active: false,
        mesh,
        mat,
        delay: 0,
        age: 0,
        spawnDur: 0.16,
        fadeDur: 0.75,
        baseScale: 1,
        ax: 0,
        ay: 0,
        az: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        flutterPhase: 0,
        flutterFreq: 6,
        flutterAmp: 0.35,
        termVy: -0.65,
        life: 0,
        maxLife: 2
      });
    }
  }

  _acquirePoolSlot(pool, countsUp = false) {
    let oldest = pool[0];
    let minRem = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const slot = pool[i];
      if (!slot.active) return slot;
      const rem = countsUp ? slot.maxLife - slot.life : slot.life;
      if (rem < minRem) {
        minRem = rem;
        oldest = slot;
      }
    }
    return oldest;
  }

  /* ==================== API PÚBLICA Y CÁMARA 3D / 2D ==================== */

  setWorld(world) {
    this.world = world;
    this.invalidateBoardCache();
  }

  setFieldType(fieldType) {
    const next = FIELD_CONFIGS[fieldType] ? fieldType : "classic";
    this._clearGoalExit();
    this.fieldType = next;
    const isClassic = next === "classic";
    const bundle = this._getOrCreatePitchBundle(next);
    this.pitchBundle = bundle;
    this.texPitch = bundle.map;
    const fcVis = this._resolvePitchVisuals(next);

    // 1. Sistema híbrido de escenarios: cajón artesanal solo en classic; entorno abierto en las otras 4
    if (this.classicFrameGroup) {
      this.classicFrameGroup.visible = isClassic;
    }
    if (this.openSurroundMesh && this.openSurroundMat) {
      this.openSurroundMesh.visible = !isClassic;
      if (!isClassic) {
        this.openSurroundMat.map = this._getOrCreateSurroundTexture(next);
        this.openSurroundMat.roughness = next === "parquet" ? 0.68 : 0.92;
        this.openSurroundMat.needsUpdate = true;
      }
    }
    if (this.dirtPropsGroup) {
      this.dirtPropsGroup.visible = next === "dirt";
    }
    if (this.parquetPropsGroup) {
      this.parquetPropsGroup.visible = next === "parquet";
    }
    if (this.turfPropsGroup) {
      this.turfPropsGroup.visible = next === "turf";
    }
    this._updateEnvPropsForOrientation();

    // 2. Superficie principal de la cancha
    if (this.pitchMat) {
      this.pitchMat.map = bundle.map;
      this.pitchMat.bumpMap = bundle.bumpMap;
      this.pitchMat.roughnessMap = bundle.roughnessMap;
      this.pitchMat.roughness = bundle.roughnessMap ? 1.0 : fcVis.roughness;
      this.pitchMat.metalness = fcVis.metalness ?? 0.02;
      this.pitchMat.envMapIntensity = fcVis.envMapIntensity;
      this.pitchMat.bumpScale = fcVis.bumpScale;
      this.pitchMat.clearcoat = fcVis.clearcoat || 0;
      this.pitchMat.clearcoatRoughness = fcVis.clearcoatRoughness ?? 0.5;
      this.pitchMat.transparent = !isClassic;
      this.pitchMat.needsUpdate = true;
    }

    // 3. Materiales de postes perimetrales e hilos adaptados al entorno
    this._applyPerimeterFieldMaterials(next);

    if (!FIELD_CONFIGS[next].hasDirtTint) {
      this.resetBallDirt();
    } else {
      this._applyBallDirtTint();
    }
    this._syncParquetReflections();
    if (this.stageW > 0 && this.stageH > 0) {
      this._computeTargetCamera(true);
    }
  }

  resetBallDirt() {
    this.ballDirtLevel = 0;
    this._applyBallDirtTint();
  }

  _applyBallDirtTint() {
    if (!this.ballMesh || !this.ballMesh.material || !this.marbleBaseColors) return;
    const mat = this.ballMesh.material;
    const base = this.marbleBaseColors.get(mat);
    if (!base) return;
    const fc = FIELD_CONFIGS[this.fieldType] || FIELD_CONFIGS.classic;
    // Tinte terroso perceptible al rodar sobre tierra (máximo 38% para no tapar nunca el diseño de la pelota)
    const tintAmt = fc.hasDirtTint ? Math.min(0.38, this.ballDirtLevel * 0.38) : 0;
    if (tintAmt <= 0.002) {
      mat.color.copy(base);
    } else {
      this._tmpColor.copy(base).lerp(this._dirtTintColor, tintAmt);
      mat.color.copy(this._tmpColor);
    }
  }

  setViewMode(mode) {
    const next = mode === "2d" ? "2d" : "3d";
    if (this.viewMode === next) return;
    this.viewMode = next;
    this._computeTargetCamera();
    this._updateEnvPropsForOrientation();
    if (this.fieldType === "parquet") {
      this._rebuildParquetStaticCacheIfNeeded();
    }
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
    this.parquetCacheKey = null;
  }

  _clearGoalExit() {
    const g = this.goalExit;
    if (!g || (!g.active && !g.held)) return;
    g.active = false;
    g.held = false;
    g.holdT = 0;
    if (this.goalExitMesh) this.goalExitMesh.visible = false;
    if (this.ballMesh) this.ballMesh.visible = true;
    if (this.ballContactShadowMesh) {
      this.ballContactShadowMesh.visible = true;
      this.ballContactShadowMesh.scale.setScalar(1);
    }
  }

  _startGoalExit(vxOverride = null, vyOverride = null, xOverride = null, yOverride = null) {
    const ball = this.world && this.world.ball;
    if (!ball || !this.goalExitMesh || !this.ballMesh) return;
    const vx = vxOverride !== null ? vxOverride : ball.vx;
    const vy = vyOverride !== null ? vyOverride : ball.vy;
    const speed = Math.hypot(vx, vy);
    if (speed < 5) return; // solo evita división por cero si la pelota estuviera detenida
    const bx = xOverride !== null ? xOverride : ball.x;
    const by = yOverride !== null ? yOverride : ball.y;
    const p0 = physicsToVisual(bx, by, this.flipPerspective);
    const p1 = physicsToVisual(bx + (vx / speed) * 40, by + (vy / speed) * 40, this.flipPerspective);
    let dx = toWorldX(p1.x) - toWorldX(p0.x);
    let dz = toWorldZ(p1.y) - toWorldZ(p0.y);
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const speedFrac = Math.min(1, speed / 950);
    const g = this.goalExit;
    g.active = true;
    g.held = true;
    g.t = 0;
    g.holdT = 0;
    g.dur = 1.0 + speedFrac * 0.75;
    g.x0 = xOverride !== null ? toWorldX(p0.x) : this.ballMesh.position.x;
    g.z0 = yOverride !== null ? toWorldZ(p0.y) : this.ballMesh.position.z;
    g.dx = dx;
    g.dz = dz;
    g.v0 = Math.min(speed, 1180) * S;
    g.dist = 0;
    g.lastDist = 0;
    this.goalExitMesh.material = this.ballMesh.material;
    this.goalExitMesh.quaternion.copy(this.ballMesh.quaternion);
    this.goalExitMesh.scale.setScalar(1);
    this.goalExitMesh.position.set(g.x0, BALL_VIS_R, g.z0);
    this.goalExitMesh.visible = true;
    this.ballMesh.visible = false;
    if (this.ballContactShadowMesh) {
      this.ballContactShadowMesh.visible = true;
      this.ballContactShadowMesh.scale.setScalar(1);
      this.ballContactShadowMesh.position.set(g.x0, 0.0042, g.z0);
    }
  }

  startReplayGoalExit(bx, by, vx, vy) {
    if (this.fieldType !== "dirt") return;
    this._startGoalExit(vx, vy, bx, by);
  }

  _updateGoalExit(dt) {
    const g = this.goalExit;
    if (!g.held) return;
    // Seguro anti-colgado: nunca mantener la pelota real oculta más de 3.5 s
    g.holdT += dt;
    if (g.holdT > 3.5) {
      this._clearGoalExit();
      return;
    }
    if (!g.active) return;
    g.t += dt;
    const u = Math.min(1, g.t / g.dur);
    const k = 2.1;
    const dist = (g.v0 / k) * (1 - Math.exp(-k * g.t));
    const step = dist - g.lastDist;
    g.lastDist = dist;
    const m = this.goalExitMesh;
    m.position.x = g.x0 + g.dx * dist;
    m.position.z = g.z0 + g.dz * dist;
    m.position.y = BALL_VIS_R;
    m.scale.setScalar(1);
    if (step > 0.00001) {
      this._rollAxis.set(g.dz, 0, -g.dx);
      this._rollQuat.setFromAxisAngle(this._rollAxis, step / BALL_VIS_R);
      m.quaternion.premultiply(this._rollQuat);
    }
    if (this.ballContactShadowMesh) {
      this.ballContactShadowMesh.position.set(m.position.x, 0.0042, m.position.z);
      this.ballContactShadowMesh.scale.setScalar(1);
    }

    // Proyección aproximada según cámara/encuadre/zoom activos: solo se oculta si sale del área visible
    this._projVec.set(m.position.x, BALL_VIS_R, m.position.z).project(this.camera);
    const outOfView = Math.abs(this._projVec.x) > 1.08 || Math.abs(this._projVec.y) > 1.08;
    if (outOfView) {
      g.active = false;
      m.visible = false;
      if (this.ballContactShadowMesh) this.ballContactShadowMesh.visible = false;
      return;
    }
    if (u >= 1) {
      // Si frenó dentro del área visible, permanece a escala normal hasta el fin de la celebración/repetición
      g.active = false;
    }
  }

  clearConfetti() {
    this._clearGoalExit();
    for (let i = 0; i < this.confettiPool.length; i++) {
      const c = this.confettiPool[i];
      c.active = false;
      c.mesh.visible = false;
      c.mat.opacity = 0;
    }
  }

  clearEffects() {
    this._clearGoalExit();
    this.ballTrail = [];
    for (const m of this.trailPool) m.visible = false;

    for (let i = 0; i < this.sparkPool.length; i++) {
      const p = this.sparkPool[i];
      p.active = false;
      p.mesh.visible = false;
    }

    for (let i = 0; i < this.ringPool.length; i++) {
      const r = this.ringPool[i];
      r.active = false;
      r.mesh.visible = false;
    }

    this.clearConfetti();

    if (this.nailRingEntries) {
      for (const entry of this.nailRingEntries) {
        entry.vibAmp = 0;
        entry.vibPhase = 0;
        if (entry.stem) {
          entry.stem.rotation.x = entry.baseRx;
          entry.stem.rotation.z = entry.baseRz;
          entry.stem.position.set(0, 0, 0);
        }
      }
    }

    this.shakeTime = 0;
    this.shakeAmp = 0;
  }

  /**
   * Activa una micro-vibración amortiguada muy rápida (~140–170 ms) en el clavo golpeado
   * cuando la pelota impacta con fuerza media o alta, proporcional a la intensidad del golpe.
   */
  triggerNailVibration(nailId, hitX, hitY, nx = 0, ny = 0, speed = 0) {
    if (!this.nailRingEntries || speed < 150) return;

    let entry = nailId && this.nailEntriesById ? this.nailEntriesById.get(nailId) : null;
    if (!entry && Number.isFinite(hitX) && Number.isFinite(hitY)) {
      let bestDistSq = 900; // Hasta 30 px lógicos del centro del clavo
      for (let i = 0; i < this.nailRingEntries.length; i++) {
        const cand = this.nailRingEntries[i];
        const dx = cand.nail.x - hitX;
        const dy = cand.nail.y - hitY;
        const dSq = dx * dx + dy * dy;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          entry = cand;
        }
      }
    }
    if (!entry) return;

    const k = Math.max(0.14, Math.min(1, (speed - 150) / 880));
    const sign = this.flipPerspective ? -1 : 1;
    let dx = -nx * sign;
    let dz = -ny * sign;
    const len = Math.hypot(dx, dz);
    if (len < 0.01) {
      dx = 1;
      dz = 0;
    } else {
      dx /= len;
      dz /= len;
    }

    entry.vibDirX = dx;
    entry.vibDirZ = dz;
    entry.vibAmp = Math.max(entry.vibAmp, 0.045 + k * 0.115);
    entry.vibPhase = 0;
  }

  resize(container, flipPerspective = false) {
    this.flipPerspective = Boolean(flipPerspective);
    this._refreshTeamColors();

    const canvasRect = this.canvas.getBoundingClientRect();
    const rect =
      canvasRect.width > 0 && canvasRect.height > 0 ? canvasRect : container.getBoundingClientRect();
    const rawW = rect.width || container.clientWidth || window.innerWidth;
    const rawH = rect.height || container.clientHeight || window.innerHeight;
    this.stageW = Math.max(260, Math.round(rawW));
    this.stageH = Math.max(260, Math.round(rawH));

    const useVertical = this.stageH > this.stageW * 1.05;
    this.orientation = useVertical ? "portrait" : "landscape";

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(this.stageW, this.stageH, false);
    this.camera.fov = useVertical ? 34 : this.stageH <= 500 ? 34 : 35;
    this.camera.aspect = this.stageW / this.stageH;
    this.camera.updateProjectionMatrix();

    this.baseCamera.fov = this.camera.fov;
    this.baseCamera.aspect = this.camera.aspect;
    this.baseCamera.zoom = 1;
    this.baseCamera.updateProjectionMatrix();

    this._updateLightForOrientation();
    this._computeTargetCamera(true);
    if (this.fieldType === "parquet") {
      this._rebuildParquetStaticCacheIfNeeded();
    }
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
    const isClassic = this.fieldType === "classic";
    // Elevación 3D equilibrada: mantiene profundidad clara con menor pérdida de área útil arriba/abajo
    const elev = is3D ? THREE.MathUtils.degToRad(isVert ? 64 : 58.5) : Math.PI * 0.5;
    this.targetElevation = elev;

    const { backX, backZ, upX, upZ } = this._cameraBasisForOrientation();
    // Envolvente real de geometría (evita padding artificial de altura en los bordes del marco exterior)
    const playHw = 5.2;
    const playHh = 2.88;
    const outerHw = isClassic ? BOARD_W_3D * 0.5 - 0.04 : 5.34;
    const outerHh = isClassic ? BOARD_H_3D * 0.5 - 0.06 : 3.06;
    const topPostY = POST_HEIGHT + 0.02;
    const baseRimY = isClassic ? -0.08 : 0;
    const corners = [
      // Perímetro exterior del tablero/cancha a ras de superficie
      new THREE.Vector3(-outerHw, baseRimY, -outerHh),
      new THREE.Vector3(outerHw, baseRimY, -outerHh),
      new THREE.Vector3(-outerHw, baseRimY, outerHh),
      new THREE.Vector3(outerHw, baseRimY, outerHh),
      new THREE.Vector3(-outerHw, FRAME_RISE, -outerHh),
      new THREE.Vector3(outerHw, FRAME_RISE, -outerHh),
      new THREE.Vector3(-outerHw, FRAME_RISE, outerHh),
      new THREE.Vector3(outerHw, FRAME_RISE, outerHh),
      // Zona jugable real incluyendo altura de arcos y postes perimetrales
      new THREE.Vector3(-playHw, topPostY, -playHh),
      new THREE.Vector3(playHw, topPostY, -playHh),
      new THREE.Vector3(-playHw, topPostY, playHh),
      new THREE.Vector3(playHw, topPostY, playHh)
    ];

    const testCam = this.baseCamera.clone();
    testCam.zoom = 1;
    testCam.updateProjectionMatrix();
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

    // 1. Búsqueda binaria de distancia: aprovechar ~97-98.5% del espacio útil sin recortar elementos clave
    let lo = 5;
    let hi = 36;
    const isCompactLandscape = !isVert && this.stageH <= 500;
    const targetFillX = isVert ? 1.97 : isCompactLandscape ? 1.97 : 1.95;
    const targetFillY = isVert ? 1.96 : isCompactLandscape ? 1.96 : 1.94;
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

  getAimZoomProgress() {
    return this.aimZoomProgress;
  }

  resetAimZoom() {
    this.aimZoomProgress = 0;
    this.aimPanX = 0;
    this.aimPanZ = 0;
    if (this._lastAppliedZoom !== 1) {
      this.camera.zoom = 1;
      this.camera.updateProjectionMatrix();
      this._lastAppliedZoom = 1;
    }
  }

  /**
   * Calcula límites de pan seguros para zoom ~1.2x según el aspecto y elevación actuales
   * para alcanzar cómodamente los bordes y esquinas del tablero sin mostrar vacío fuera de la mesa.
   */
  _computeAimPanLimits() {
    const zoomMax = 1.2;
    const frameHalfX = BOARD_W_3D * 0.5 + 0.36;
    const frameHalfZ = BOARD_H_3D * 0.5 + 0.36;

    const halfFovRad = THREE.MathUtils.degToRad((this.baseCamera.fov || 35) * 0.5);
    const aspect = this.baseCamera.aspect || 1.5;
    const sinElev = Math.max(0.55, Math.sin(this.camElevation || Math.PI * 0.32));
    const visHalfScreenY = (this.camDist * Math.tan(halfFovRad)) / zoomMax;
    const visHalfScreenX = visHalfScreenY * aspect;

    if (this.orientation === "portrait") {
      const visHalfWorldX = visHalfScreenY / sinElev;
      const visHalfWorldZ = visHalfScreenX;
      return {
        maxPanX: THREE.MathUtils.clamp(frameHalfX - visHalfWorldX + 0.12, 0.55, 1.55),
        maxPanZ: THREE.MathUtils.clamp(frameHalfZ - visHalfWorldZ + 0.1, 0.4, 1.05)
      };
    }

    const visHalfWorldX = visHalfScreenX;
    const visHalfWorldZ = visHalfScreenY / sinElev;
    return {
      maxPanX: THREE.MathUtils.clamp(frameHalfX - visHalfWorldX + 0.1, 0.55, 1.5),
      maxPanZ: THREE.MathUtils.clamp(frameHalfZ - visHalfWorldZ + 0.12, 0.55, 1.15)
    };
  }

  /**
   * Actualiza de forma suave e independiente de los FPS el zoom dinámico al apuntar (~1.2x)
   * y el encuadre direccional (look-ahead) hacia donde apunta el jugador en X y Z.
   */
  updateAimCamera(dt, target) {
    const active = Boolean(target && target.active);
    if (active) {
      const ballVis = physicsToVisual(target.ballX, target.ballY, this.flipPerspective);
      const ballWX = toWorldX(ballVis.x);
      const ballWZ = toWorldZ(ballVis.y);

      const power = Number.isFinite(target.power) ? Math.max(0, Math.min(1, target.power)) : 0;
      let aimDirX = target.attackSignX === -1 ? -1 : 1;
      let aimDirZ = 0;
      let lookAheadDist = 0.75;

      if (power >= 0.03 && Number.isFinite(target.angle)) {
        const visAngle = physicsAngleToVisual(target.angle, this.flipPerspective);
        aimDirX = Math.cos(visAngle);
        aimDirZ = Math.sin(visAngle);
        // Look-ahead equilibrado (1.65 -> 2.15 unidades de mundo) adaptado al zoom cómodo ~1.2x
        lookAheadDist = 1.65 + power * 0.5;
      }

      const { maxPanX, maxPanZ } = this._computeAimPanLimits();
      const desiredPanX = THREE.MathUtils.clamp(ballWX + aimDirX * lookAheadDist, -maxPanX, maxPanX);
      const desiredPanZ = THREE.MathUtils.clamp(ballWZ + aimDirZ * lookAheadDist, -maxPanZ, maxPanZ);

      // Velocidades contenidas y serenas: entrada progresiva (3.6) y seguimiento suave del giro (4.0)
      const zoomInLerp = 1 - Math.exp(-3.6 * dt);
      const panLerp = 1 - Math.exp(-4.0 * dt);
      if (this.aimZoomProgress < 0.01) {
        // Al iniciar desde vista completa, orientar suavemente hacia el objetivo inicial
        this.aimPanX = desiredPanX;
        this.aimPanZ = desiredPanZ;
      } else {
        this.aimPanX = THREE.MathUtils.lerp(this.aimPanX, desiredPanX, panLerp);
        this.aimPanZ = THREE.MathUtils.lerp(this.aimPanZ, desiredPanZ, panLerp);
      }
      this.aimZoomProgress = THREE.MathUtils.lerp(this.aimZoomProgress, 1, zoomInLerp);
      if (this.aimZoomProgress > 0.9995) this.aimZoomProgress = 1;
    } else if (this.aimZoomProgress > 0) {
      // Regreso suave y ágil (7.5) al soltar el tiro para recuperar cancha completa sin tirón brusco
      const zoomOutLerp = 1 - Math.exp(-7.5 * dt);
      this.aimZoomProgress = THREE.MathUtils.lerp(this.aimZoomProgress, 0, zoomOutLerp);
      if (this.aimZoomProgress < 0.001) {
        this.aimZoomProgress = 0;
        this.aimPanX = 0;
        this.aimPanZ = 0;
      }
    }
  }

  _applyCameraPose(shakeX, shakeZ) {
    const { backX, backZ, upX, upZ } = this._cameraBasisForOrientation();
    const cosE = Math.cos(this.camElevation);
    const sinE = Math.sin(this.camElevation);
    const baseTx = backX * this.camFocusOffset;
    const baseTz = backZ * this.camFocusOffset;

    // 1. Mantener la cámara base fija (zoom = 1, sin pan ni vibración) para raycasting estable al apuntar
    this.baseCamera.up.set(upX, 0, upZ);
    this.baseCamera.position.set(
      baseTx + backX * this.camDist * cosE,
      this.camDist * sinE,
      baseTz + backZ * this.camDist * cosE
    );
    this.baseCamera.lookAt(baseTx, 0, baseTz);
    this.baseCamera.updateMatrixWorld();

    // 2. Curva smoothstep sobre el progreso para un arranque progresivo sin golpe (1.0x -> 1.2x)
    const rawP = this.aimZoomProgress > 0.001 ? Math.min(1, this.aimZoomProgress) : 0;
    const zp = rawP * rawP * (3 - 2 * rawP);
    const targetZoom = zp > 0 ? 1 + 0.2 * zp : 1;
    if (Math.abs(targetZoom - this._lastAppliedZoom) > 1e-5) {
      this.camera.zoom = targetZoom;
      this.camera.updateProjectionMatrix();
      this._lastAppliedZoom = targetZoom;
    }

    const tx = baseTx + this.aimPanX * zp + shakeX;
    const tz = baseTz + this.aimPanZ * zp + shakeZ;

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

  _clientToVisualWithCamera(clientX, clientY, cam) {
    const rect = this.canvas.getBoundingClientRect();
    const u = (clientX - rect.left) / (rect.width || 1);
    const v = (clientY - rect.top) / (rect.height || 1);

    this._ndc.set(u * 2 - 1, -(v * 2 - 1));
    this.raycaster.setFromCamera(this._ndc, cam);
    const hit = this.raycaster.ray.intersectPlane(this.boardPlane, this._hitPoint);
    if (!hit) {
      return { x: BOARD.CENTER_X, y: BOARD.CENTER_Y };
    }
    return worldToVisual(this._hitPoint.x, this._hitPoint.z);
  }

  /**
   * Proyecta un evento de puntero en pantalla sobre el plano de la cancha (y = 0)
   * usando la cámara activa actual.
   */
  clientToVisual(clientX, clientY) {
    return this._clientToVisualWithCamera(clientX, clientY, this.camera);
  }

  /**
   * Proyecta un evento de puntero usando la cámara base sin zoom ni pan,
   * garantizando que el vector de arrastre responda 100% al dedo y nunca derive por el zoom.
   */
  clientToVisualBase(clientX, clientY) {
    return this._clientToVisualWithCamera(clientX, clientY, this.baseCamera);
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
      const slot = this._acquirePoolSlot(this.sparkPool);
      if (!slot) break;
      slot.mat.color.setHex(colorHex);
      slot.mat.opacity = 0.9;
      slot.mesh.position.set(wx, BALL_R + 0.02, wz);
      slot.mesh.scale.setScalar(1);
      slot.mesh.visible = true;

      const ang = Math.random() * Math.PI * 2;
      const spd = (0.55 + Math.random() * 1.55) * intensity;
      slot.vx = Math.cos(ang) * spd;
      slot.vy = 0.7 + Math.random() * 1.1 * intensity;
      slot.vz = Math.sin(ang) * spd;
      slot.life = 0.24 + Math.random() * 0.18;
      slot.maxLife = 0.42;
      slot.active = true;
    }

    // Onda / destello metálico 3D al chocar fuerte contra clavo o poste (reutilizando pool)
    if ((kind === "nail" || kind === "post") && intensity >= 0.34) {
      const slot = this._acquirePoolSlot(this.ringPool, true);
      if (slot) {
        slot.mat.opacity = 0.85;
        slot.mesh.position.set(wx, BALL_R + 0.02, wz);
        slot.mesh.scale.setScalar(0.6);
        slot.mesh.visible = true;
        slot.life = 0;
        slot.maxLife = 0.28;
        slot.maxScale = 1.8 + intensity * 2.2;
        slot.active = true;
      }
    }
  }

  /**
   * Micro-vibración amortiguada breve y seca (~115–160 ms) en tiros muy potentes
   * o impactos de alta velocidad contra clavos y postes del arco.
   */
  triggerImpactShake(intensity = 0.5, physDirX = 0, physDirY = 0) {
    const k = Math.max(0.15, Math.min(1, intensity));
    const nextAmp = 0.024 + k * 0.036;
    const curRemainingAmp =
      this.shakeTime > 0 && this.shakeDuration > 0
        ? this.shakeAmp * Math.pow(this.shakeTime / this.shakeDuration, 1.5)
        : 0;
    if (curRemainingAmp > nextAmp * 1.15) return;

    const sign = this.flipPerspective ? -1 : 1;
    let dx = physDirX * sign;
    let dz = physDirY * sign;
    const len = Math.hypot(dx, dz);
    if (len > 0.01) {
      dx /= len;
      dz /= len;
    } else {
      dx = 1;
      dz = 0;
    }

    this.shakeMode = "impact";
    this.shakeDuration = 0.115 + k * 0.045;
    this.shakeTime = this.shakeDuration;
    this.shakeAmp = nextAmp;
    this.shakeDirX = dx;
    this.shakeDirZ = dz;
  }

  triggerGoalCelebration(scoredBy, goalX, goalY, opts = {}) {
    const { shake = true, confetti = true } = opts;
    if (shake && this.fieldType === "dirt") {
      this._startGoalExit();
    }
    if (shake) {
      this.shakeMode = "goal";
      this.shakeDuration = 0.38;
      this.shakeTime = this.shakeDuration;
      this.shakeAmp = 0.11;
    }
    if (!confetti) return;

    const scoredIsBlue = this.flipPerspective ? scoredBy === 2 : scoredBy === 1;
    const palette = scoredIsBlue
      ? [0x2368b0, 0x4da3f5, 0x9ad0ff, 0xfffdf7, 0xf5c542]
      : [0xc93d30, 0xf26355, 0xff9e94, 0xfffdf7, 0xf5c542];

    const vp = physicsToVisual(goalX || BOARD.CENTER_X, goalY || BOARD.CENTER_Y, this.flipPerspective);
    const ox = toWorldX(vp.x);
    const oz = toWorldZ(vp.y);

    for (let i = 0; i < this.confettiPool.length; i++) {
      const slot = this.confettiPool[i];
      slot.mat.color.setHex(palette[i % palette.length]);
      slot.mat.opacity = 0;

      const baseScale = 0.8 + Math.random() * 0.45;
      slot.mesh.scale.setScalar(0.05);
      slot.mesh.visible = false;
      slot.mesh.position.set(
        ox + (Math.random() - 0.5) * 0.42,
        0.18 + Math.random() * 0.24,
        oz + (Math.random() - 0.5) * 0.72
      );
      slot.mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);

      const ang = Math.random() * Math.PI * 2;
      const burstSpd = 1.6 + Math.random() * 3.1;
      const totalLife = 1.85 + Math.random() * 0.95;

      slot.delay = Math.random() * 0.085;
      slot.age = 0;
      slot.spawnDur = 0.14 + Math.random() * 0.08;
      slot.fadeDur = 0.65 + Math.random() * 0.3;
      slot.baseScale = baseScale;
      slot.ax = Math.cos(ang) * burstSpd * 3.8;
      slot.ay = (2.6 + Math.random() * 2.5) * 3.4;
      slot.az = Math.sin(ang) * burstSpd * 3.8;
      slot.vx = Math.cos(ang) * burstSpd * 0.45;
      slot.vy = (1.2 + Math.random() * 1.4) * 0.45;
      slot.vz = Math.sin(ang) * burstSpd * 0.45;
      slot.rx = (Math.random() - 0.5) * 12;
      slot.ry = (Math.random() - 0.5) * 12;
      slot.rz = (Math.random() - 0.5) * 12;
      slot.flutterPhase = Math.random() * Math.PI * 2;
      slot.flutterFreq = 4.5 + Math.random() * 4.5;
      slot.flutterAmp = 0.28 + Math.random() * 0.38;
      slot.termVy = -(0.52 + Math.random() * 0.36);
      slot.life = totalLife;
      slot.maxLife = totalLife;
      slot.active = true;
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

  updateParticles(dt, fxScale = 1) {
    // Interpolación suave de la cámara al alternar 3D <-> 2D (siempre en tiempo real)
    const camLerp = 1 - Math.exp(-9.5 * dt);
    this.camElevation = THREE.MathUtils.lerp(this.camElevation, this.targetElevation, camLerp);
    this.camDist = THREE.MathUtils.lerp(this.camDist, this.targetCamDist, camLerp);
    this.camFocusOffset = THREE.MathUtils.lerp(this.camFocusOffset, this.targetFocusOffset, camLerp);

    // Escala temporal de efectos (0.34x en cámara lenta durante la repetición de gol)
    const fxDt = dt * fxScale;

    this._updateGoalExit(fxDt);

    // Chispas 3D (pool fijo reutilizable, sin allocaciones ni dispose)
    for (let i = 0; i < this.sparkPool.length; i++) {
      const p = this.sparkPool[i];
      if (!p.active) continue;
      p.mesh.position.x += p.vx * fxDt;
      p.mesh.position.y = Math.max(0.02, p.mesh.position.y + p.vy * fxDt);
      p.mesh.position.z += p.vz * fxDt;
      p.vy -= 3.2 * fxDt;
      p.vx *= Math.exp(-5.5 * fxDt);
      p.vz *= Math.exp(-5.5 * fxDt);
      p.life -= fxDt;
      const frac = Math.max(0, p.life / p.maxLife);
      p.mat.opacity = frac;
      p.mesh.scale.setScalar(0.4 + frac * 0.7);
      if (p.life <= 0) {
        p.active = false;
        p.mesh.visible = false;
      }
    }

    // Ondas metálicas 3D (pool fijo reutilizable)
    for (let i = 0; i < this.ringPool.length; i++) {
      const r = this.ringPool[i];
      if (!r.active) continue;
      r.life += fxDt;
      const u = Math.min(1, r.life / r.maxLife);
      const ease = 1 - Math.pow(1 - u, 2.4);
      r.mesh.scale.setScalar(0.6 + r.maxScale * ease);
      r.mat.opacity = (1 - u) * 0.82;
      if (r.life >= r.maxLife) {
        r.active = false;
        r.mesh.visible = false;
      }
    }

    // Estela de la pelota
    for (let i = this.ballTrail.length - 1; i >= 0; i--) {
      this.ballTrail[i].life -= fxDt;
      if (this.ballTrail[i].life <= 0) this.ballTrail.splice(i, 1);
    }

    // Confeti 3D orgánico en pool fijo reutilizable (aceleración al brotar, planeo y desaceleración al desaparecer)
    for (let i = 0; i < this.confettiPool.length; i++) {
      const c = this.confettiPool[i];
      if (!c.active) continue;

      if (c.delay > 0) {
        c.delay -= fxDt;
        if (c.delay > 0) continue;
        c.mesh.visible = true;
      }

      c.age += fxDt;
      c.life -= fxDt;

      // 1. Fase de aparición: breve empuje acelerado que cede hacia el planeo aéreo
      if (c.age < c.spawnDur) {
        const u = Math.min(1, c.age / c.spawnDur);
        const thrust = (1 - u) * (1 - u);
        c.vx += c.ax * thrust * fxDt;
        c.vy += c.ay * thrust * fxDt;
        c.vz += c.az * thrust * fxDt;
      }

      // 2. Arrastre aerodinámico (desaceleración orgánica) + velocidad terminal de papel + vaivén suave
      const grounded = c.mesh.position.y <= 0.016 && c.vy <= 0;
      if (grounded) {
        c.mesh.position.y = 0.015;
        c.vy = 0;
        const groundDrag = Math.exp(-10 * fxDt);
        c.vx *= groundDrag;
        c.vz *= groundDrag;
        c.mesh.rotation.x = THREE.MathUtils.lerp(c.mesh.rotation.x, Math.PI / 2, 1 - Math.exp(-14 * fxDt));
      } else {
        // Desaceleración horizontal rápida como papel real en el aire
        const airDrag = Math.exp(-3.1 * fxDt);
        c.vx *= airDrag;
        c.vz *= airDrag;

        // Gravedad moderada que converge suavemente hacia la velocidad terminal de caída
        c.vy -= 3.2 * fxDt;
        if (c.vy < c.termVy) {
          c.vy = THREE.MathUtils.lerp(c.vy, c.termVy, 1 - Math.exp(-5.2 * fxDt));
        }

        // Oscilación lateral orgánica (planeo de papelitos)
        c.flutterPhase += c.flutterFreq * fxDt;
        const flutter = Math.sin(c.flutterPhase) * c.flutterAmp * Math.min(1, c.age * 2.5);
        c.mesh.position.x += (c.vx + flutter * 0.65) * fxDt;
        c.mesh.position.y += c.vy * fxDt;
        c.mesh.position.z += (c.vz + Math.cos(c.flutterPhase * 0.8) * c.flutterAmp * 0.5) * fxDt;

        // Desaceleración gradual del giro mientras cae
        const spinDrag = Math.exp(-0.85 * fxDt);
        c.rx *= spinDrag;
        c.ry *= spinDrag;
        c.rz *= spinDrag;
        c.mesh.rotation.x += c.rx * fxDt;
        c.mesh.rotation.y += c.ry * fxDt;
        c.mesh.rotation.z += c.rz * fxDt;

        if (c.mesh.position.y < 0.015) {
          c.mesh.position.y = 0.015;
          c.vy = 0;
        }
      }

      // 3. Curvas suaves (ease-out / ease-in-out) de escala y opacidad al aparecer y desaparecer
      const inT = Math.min(1, c.age / c.spawnDur);
      const easeInScale = 1 - Math.pow(1 - inT, 3); // Ease-out cúbico ágil al brotar
      const easeInAlpha = inT * inT * (3 - 2 * inT); // Smoothstep al aparecer

      let outScale = 1;
      let outAlpha = 1;
      if (c.life < c.fadeDur) {
        const outT = Math.max(0, c.life / c.fadeDur);
        // Smoothstep cúbico para desaparición orgánica con desaceleración final
        outAlpha = outT * outT * (3 - 2 * outT);
        outScale = 0.52 + 0.48 * outAlpha;
        const settleDrag = Math.exp(-3.5 * fxDt);
        c.vx *= settleDrag;
        c.vz *= settleDrag;
      }

      c.mesh.scale.setScalar(c.baseScale * easeInScale * outScale);
      c.mat.opacity = easeInAlpha * outAlpha;

      if (c.life <= 0) {
        c.active = false;
        c.mesh.visible = false;
        c.mat.opacity = 0;
      }
    }

    if (this.nailRingEntries) {
      for (let i = 0; i < this.nailRingEntries.length; i++) {
        const entry = this.nailRingEntries[i];
        if (entry.vibAmp > 0.0015) {
          entry.vibPhase += fxDt * 88; // ~14 Hz vibración metálica rápida
          entry.vibAmp *= Math.exp(-22 * fxDt); // Amortiguado en ~150 ms
          const osc = Math.sin(entry.vibPhase) * entry.vibAmp;
          entry.stem.rotation.x = entry.baseRx + osc * entry.vibDirZ;
          entry.stem.rotation.z = entry.baseRz - osc * entry.vibDirX;
          entry.stem.position.x = osc * entry.vibDirX * 0.05;
          entry.stem.position.z = osc * entry.vibDirZ * 0.05;
        } else if (entry.vibAmp > 0) {
          entry.vibAmp = 0;
          entry.stem.rotation.x = entry.baseRx;
          entry.stem.rotation.z = entry.baseRz;
          entry.stem.position.set(0, 0, 0);
        }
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
    if (this.fieldType === "parquet" && !this.parquetCacheKey) {
      this._rebuildParquetStaticCacheIfNeeded();
    }

    const snap = state.replaySnapshot || null;
    if (snap && this.aimZoomProgress > 0) {
      this.resetAimZoom();
    }

    // 1. Cámara con micro-vibración en gol o impacto potente (breve y amortiguada)
    let shakeX = 0;
    let shakeZ = 0;
    if (this.shakeTime > 0 && !snap) {
      const k = Math.max(0, this.shakeTime / (this.shakeDuration || 0.14));
      if (this.shakeMode === "impact") {
        const elapsed = this.shakeDuration - this.shakeTime;
        const env = k * k;
        const osc = Math.cos(elapsed * 86) * this.shakeAmp * env;
        const perp = Math.sin(elapsed * 118) * this.shakeAmp * 0.36 * env;
        shakeX = this.shakeDirX * osc - this.shakeDirZ * perp;
        shakeZ = this.shakeDirZ * osc + this.shakeDirX * perp;
      } else {
        const amp = this.shakeAmp * k * k;
        shakeX = (Math.random() - 0.5) * 2 * amp;
        shakeZ = (Math.random() - 0.5) * 2 * amp;
      }
    }
    this._applyCameraPose(shakeX, shakeZ);

    // 2. Actualizar polca 3D usando physicsToVisual (rodamiento físico real en espacio visual)
    const bx = snap ? snap.bx : this.world.ball.x;
    const by = snap ? snap.by : this.world.ball.y;
    const ballVis = physicsToVisual(bx, by, this.flipPerspective);

    const style = state.marbleStyle || "classic-soccer";
    const resolvedStyle = this.marbleMaterials[style] ? style : "classic-soccer";
    if (this.currentMarbleStyle !== resolvedStyle) {
      this.ballMesh.material = this.marbleMaterials[resolvedStyle];
      if (this.ballMirrorMesh && this.mirrorBallMaterials[resolvedStyle]) {
        this.ballMirrorMesh.material = this.mirrorBallMaterials[resolvedStyle];
      }
      this.currentMarbleStyle = resolvedStyle;
      this._applyBallDirtTint();
    }

    const dx = (ballVis.x - this.lastVisBallX) * S;
    const dz = (ballVis.y - this.lastVisBallY) * S;
    const moveDist = Math.hypot(dx, dz);
    if (moveDist > 0.0001 && moveDist < 2.0) {
      this._rollAxis.set(dz / moveDist, 0, -dx / moveDist);
      this._rollQuat.setFromAxisAngle(this._rollAxis, moveDist / BALL_VIS_R);
      this.ballMesh.quaternion.premultiply(this._rollQuat);

      // En cancha de tierra, la pelota se empolva progresivamente de tono tierra al rodar
      if (!snap && FIELD_CONFIGS[this.fieldType]?.hasDirtTint && this.ballDirtLevel < 1) {
        this.ballDirtLevel = Math.min(1, this.ballDirtLevel + moveDist * 0.145);
        this._applyBallDirtTint();
      }
    }
    this.lastVisBallX = ballVis.x;
    this.lastVisBallY = ballVis.y;
    const ballWorldX = toWorldX(ballVis.x);
    const ballWorldZ = toWorldZ(ballVis.y);
    this.ballMesh.position.set(ballWorldX, BALL_VIS_R, ballWorldZ);
    if (this.ballContactShadowMesh && !this.goalExit.held) {
      this.ballContactShadowMesh.position.set(ballWorldX, 0.0042, ballWorldZ);
    }

    // Elementos dinámicos exclusivos de Parquet: reflejo luminoso + micro-sombra de contacto centrada bajo la pelota
    if (this.fieldType === "parquet") {
      if (this.ballMirrorMesh) {
        this.ballMirrorMesh.position.set(ballWorldX, BALL_VIS_R * 0.88, ballWorldZ);
        this.ballMirrorMesh.quaternion.copy(this.ballMesh.quaternion);
      }
      if (this.parquetBallShadowMesh) {
        this.parquetBallShadowMesh.position.set(ballWorldX, 0.0038, ballWorldZ);
      }
    }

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
      resolvedStyle === "classic-soccer"
        ? 0xf7f5ee
        : resolvedStyle === "cat-eye" || resolvedStyle === "classic-marble"
          ? 0xf8cf70
          : resolvedStyle === "chrome-steel"
            ? 0xe8f0f8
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

    // 5b. Doble chevrón translúcido azul (») antes del primer tiro indicando dirección de ataque hacia +X
    if (this.kickoffCueGroup) {
      if (!snap && state.showKickoffCue) {
        const t = state.timeSec || 0;
        const cycleSec = 1.35;
        this.kickoffCueGroup.visible = true;
        this.kickoffCueGroup.position.set(toWorldX(ballVis.x), 0.015, toWorldZ(ballVis.y));
        for (let i = 0; i < this.kickoffChevrons.length; i++) {
          const m = this.kickoffChevrons[i];
          const baseX = 0.42 + i * 0.58;
          const phase = (((t / cycleSec - i * 0.24) % 1) + 1) % 1;
          const easeMove = 1 - Math.pow(1 - phase, 2.0);
          const waveAlpha = Math.sin(phase * Math.PI);
          m.position.x = baseX + easeMove * 0.42;
          m.material.opacity = 0.06 + Math.pow(waveAlpha, 1.25) * 0.42;
        }
      } else {
        this.kickoffCueGroup.visible = false;
      }
    }

    // 6. Guía de puntería sobre el plano de la cancha (transformada con physicsToVisual)
    this._updateAimGuide(snap ? null : state.aim, state.aimGuideMode || "short", state.timeSec || 0);

    // 7. Paletita de madera 3D (transformada con physicsToVisual y physicsAngleToVisual)
    const paddle = snap ? snap.paddle : state.paddle;
    this._updatePaddle3D(paddle, state.timeSec || 0);

    // 8. Renderizar escena WebGL principal
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Actualiza in-place el degradado longitudinal real en vértices de la flecha (base -> medio -> punta)
   * evitando tonos grises/sucios intermedios y sin crear objetos nuevos por frame.
   */
  _updateArrowGradient(rig, power, isOpponent = false) {
    const redStart = SKILL_TUNING.redZoneStart;
    if (isOpponent) {
      this._aimColorBase.copy(this._aimColorCoral);
      this._aimColorMid.setHex(0xf87171);
      this._aimColorTip.copy(this._aimColorRed);
    } else if (power <= 0.45) {
      // Potencia suave (0.00–0.45): celeste luminoso limpio (#38BDF8 -> #7DD3FC)
      this._aimColorBase.copy(this._aimColorSky);
      this._aimColorMid.copy(this._aimColorSky).lerp(this._aimColorSkyTip, 0.5);
      this._aimColorTip.copy(this._aimColorSkyTip);
    } else if (power <= redStart) {
      // Potencia media (0.45–0.82): celeste en la base -> amarillo dorado luminoso -> ámbar en la punta
      const m = (power - 0.45) / Math.max(0.001, redStart - 0.45);
      this._aimColorBase.copy(this._aimColorSky).lerp(this._aimColorSkyTip, m * 0.45);
      this._aimColorMid.copy(this._aimColorSkyTip).lerp(this._aimColorLemon, Math.pow(m, 0.72));
      if (m < 0.55) {
        this._aimColorTip.copy(this._aimColorSkyTip).lerp(this._aimColorGold, m / 0.55);
      } else {
        this._aimColorTip.copy(this._aimColorGold).lerp(this._aimColorAmber, (m - 0.55) / 0.45);
      }
    } else {
      // Potencia alta / zona roja (0.82–1.00): ámbar dorado -> naranja vivo -> rojo intenso
      const r = Math.max(0, Math.min(1, (power - redStart) / Math.max(0.001, 1 - redStart)));
      this._aimColorBase.copy(this._aimColorGold).lerp(this._aimColorAmber, r);
      this._aimColorMid.copy(this._aimColorAmber).lerp(this._aimColorOrange, r);
      this._aimColorTip.copy(this._aimColorAmber).lerp(this._aimColorRed, Math.pow(r, 0.75));
    }

    const sampleGrad = (t) => {
      if (t <= 0.5) {
        this._aimColorOut.copy(this._aimColorBase).lerp(this._aimColorMid, t * 2);
      } else {
        this._aimColorOut.copy(this._aimColorMid).lerp(this._aimColorTip, (t - 0.5) * 2);
      }
      return this._aimColorOut;
    };

    const sPos = rig.coreShaftGeo.attributes.position;
    const sCol = rig.coreShaftGeo.attributes.color;
    for (let i = 0; i < sPos.count; i++) {
      // Shaft abarca t ∈ [0.0, 0.84]
      const t = Math.max(0, Math.min(1, sPos.getX(i))) * 0.84;
      const c = sampleGrad(t);
      sCol.setXYZ(i, c.r, c.g, c.b);
    }
    sCol.needsUpdate = true;

    const hPos = rig.coreHeadGeo.attributes.position;
    const hCol = rig.coreHeadGeo.attributes.color;
    for (let i = 0; i < hPos.count; i++) {
      // Punta abarca t ∈ [0.80, 1.00]
      const t = 0.8 + Math.max(0, Math.min(1, hPos.getX(i))) * 0.2;
      const c = sampleGrad(t);
      hCol.setXYZ(i, c.r, c.g, c.b);
    }
    hCol.needsUpdate = true;
  }

  _placeAimArrow(rig, startWX, startWZ, angleRad, totalLen, power, isOpponent, alphaMult, timeSec = 0, isBounce = false) {
    if (!rig || totalLen < 0.08) {
      if (rig) rig.group.visible = false;
      return;
    }

    // Flecha firme, más chunky y ligeramente cónica (más ancha atrás, se afina antes de abrirse en la cabeza)
    const coreWidth = isBounce ? 0.19 : 0.248;
    const borderPad = isBounce ? 0.024 : 0.03;
    const shadowWidth = coreWidth + borderPad * 2.1;

    const baseHeadLen = isBounce ? 0.32 : 0.4;
    const baseHeadWidth = isBounce ? 0.42 : 0.54;
    const headLen = Math.min(baseHeadLen, totalLen * 0.46);
    const headScale = headLen / baseHeadLen;
    const headWidth = baseHeadWidth * headScale;
    const shaftLen = Math.max(0.01, totalLen - headLen * 0.84);

    const shadowHeadLen = headLen + borderPad * 1.4;
    const shadowHeadWidth = headWidth + borderPad * 2.0;
    const shadowHeadStart = Math.max(0, shaftLen - borderPad * 0.35);
    const shadowShaftLen = Math.max(0.01, shadowHeadStart + headLen * 0.16);

    // Flotación vertical sutil únicamente en vista 3D; completamente plana a ras de cancha en vista 2D
    const blend3D =
      this.viewMode === "3d"
        ? THREE.MathUtils.clamp((Math.PI * 0.5 - this.camElevation) / 0.35, 0, 1)
        : 0;
    const floatOffsetY = blend3D > 0.001 ? blend3D * (0.056 + Math.sin(timeSec * 3.2) * 0.025) : 0;
    const coreY = 0.016 + floatOffsetY;

    // Animación continua de pulso de avance hacia la punta (sin crear objetos nuevos)
    if (rig.shaftTex) {
      rig.shaftTex.repeat.set(Math.max(1.0, shaftLen * 1.05), 1);
      rig.shaftTex.offset.x = -((timeSec * 1.55) % 1);
    }

    this._updateArrowGradient(rig, power, isOpponent);

    rig.group.visible = true;
    rig.group.position.set(startWX, 0, startWZ);
    rig.group.rotation.y = -angleRad;

    rig.shadowShaft.position.set(0, 0.013, 0);
    rig.shadowShaft.scale.set(shadowShaftLen, 1, shadowWidth);

    rig.shadowHead.position.set(shadowHeadStart, 0.0135, 0);
    rig.shadowHead.scale.set(shadowHeadLen, 1, shadowHeadWidth);

    // Contorno suave y armónico con fade-in en la base (nunca sobresale hacia atrás sobre la pelota)
    const outPad = isBounce ? 0.018 : 0.022;
    const outHeadLen = headLen + outPad * 1.65;
    const outHeadWidth = headWidth + outPad * 2.1;
    const outHeadStart = shaftLen - headLen * 0.16 - outPad * 0.45;
    const outShaftLen = Math.max(0.01, shaftLen + outPad * 0.25);
    rig.outlineShaft.position.set(0, coreY - 0.0012, 0);
    rig.outlineShaft.scale.set(outShaftLen, 1, coreWidth + outPad * 2.2);
    rig.outlineHead.position.set(outHeadStart, coreY - 0.001, 0);
    rig.outlineHead.scale.set(outHeadLen, 1, outHeadWidth);

    rig.coreShaft.position.set(0, coreY, 0);
    rig.coreShaft.scale.set(shaftLen, 1, coreWidth);

    rig.coreHead.position.set(shaftLen - headLen * 0.16, coreY + 0.0005, 0);
    rig.coreHead.scale.set(headLen, 1, headWidth);

    // Halo luminoso sutil en zona de potencia máxima (> 0.82) para comunicar tensión sin temblor
    const redStart = SKILL_TUNING.redZoneStart;
    const redT =
      !isOpponent && power > redStart
        ? Math.max(0, Math.min(1, (power - redStart) / Math.max(0.001, 1 - redStart)))
        : 0;
    const glowActive = redT > 0.01;
    rig.glowShaft.visible = glowActive;
    rig.glowHead.visible = glowActive;
    if (glowActive) {
      const pulse = 0.88 + 0.12 * Math.sin(timeSec * 7.5);
      const glowW = coreWidth * (1.72 + redT * 0.26);
      rig.glowShaft.position.set(0, coreY - 0.0006, 0);
      rig.glowShaft.scale.set(shaftLen + headLen * 0.14, 1, glowW);
      rig.glowHead.position.set(shaftLen - headLen * 0.22, coreY - 0.0003, 0);
      rig.glowHead.scale.set(headLen * 1.2, 1, headWidth * 1.26);
      rig.glowShaftMat.opacity = redT * 0.34 * pulse * alphaMult;
      rig.glowHeadMat.opacity = redT * 0.4 * pulse * alphaMult;
    }

    const coreBaseAlpha = isBounce ? 0.64 : 0.96;
    const headBaseAlpha = isBounce ? 0.7 : 0.99;
    const outlineBaseAlpha = isBounce ? 0.36 : 0.56;
    const shadowBaseAlpha = isBounce ? 0.2 : 0.34;

    rig.coreShaftMat.opacity = coreBaseAlpha * alphaMult;
    rig.coreHeadMat.opacity = headBaseAlpha * alphaMult;
    rig.outlineShaftMat.opacity = outlineBaseAlpha * alphaMult;
    rig.outlineHeadMat.opacity = (outlineBaseAlpha + 0.04) * alphaMult;
    rig.shadowShaftMat.opacity = shadowBaseAlpha * alphaMult;
    rig.shadowHeadMat.opacity = shadowBaseAlpha * 0.92 * alphaMult;
  }

  _updateAimGuide(aim, mode, timeSec = 0) {
    if (this.aimArrowPrimary) this.aimArrowPrimary.group.visible = false;
    if (this.aimArrowBounce) this.aimArrowBounce.group.visible = false;
    if (this.aimHitRing) this.aimHitRing.visible = false;

    if (!aim || !aim.active || aim.power < 0.03 || mode === "none") return;

    // Proyección unificada de dirección y potencia (sin recorte por colisiones; pasa libre sobre los clavos)
    const guideAlphaMult = aim.alpha !== undefined ? Math.max(0, Math.min(1, aim.alpha)) : 1;
    const clampedP = Math.max(0, Math.min(1, aim.power));

    const ballVis = physicsToVisual(this.world.ball.x, this.world.ball.y, this.flipPerspective);
    const wx1 = toWorldX(ballVis.x);
    const wz1 = toWorldZ(ballVis.y);
    // Flecha firme y precisa (sin vibración lateral nerviosa incluso al 100% de potencia)
    const visAngle = physicsAngleToVisual(aim.angle, this.flipPerspective);

    // Longitud realmente proporcional a la fuerza: corta en toques suaves y progresiva hasta el máximo
    const pCurve = Math.pow(clampedP, 1.15);
    let desiredTotalDist =
      mode === "full" ? 0.78 + pCurve * 4.47 : 0.62 + pCurve * 3.23;

    // [SKILL-TUNING] Contracción leve en zona roja (> 0.82) indicando riesgo de dispersión sin temblar
    const redStart = SKILL_TUNING.redZoneStart;
    if (SKILL_TUNING.enabled && clampedP > redStart) {
      const redT = Math.max(0, Math.min(1, (clampedP - redStart) / Math.max(0.001, 1 - redStart)));
      desiredTotalDist *= 1 - 0.14 * redT;
    }

    const startOffset = BALL_VIS_R + 0.025;
    const visibleLen = desiredTotalDist - startOffset;

    if (visibleLen > 0.08) {
      const sx = wx1 + Math.cos(visAngle) * startOffset;
      const sz = wz1 + Math.sin(visAngle) * startOffset;
      this._placeAimArrow(
        this.aimArrowPrimary,
        sx,
        sz,
        visAngle,
        visibleLen,
        clampedP,
        Boolean(aim.isOpponent),
        guideAlphaMult,
        timeSec,
        false
      );
    }
  }

  _updatePaddle3D(paddle, timeSec) {
    if (!paddle || !paddle.visible) {
      this.paddleGroup.visible = false;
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

    const stickHalfThick = STICK_THICK * 0.5;
    const hitContactDist = BALL_VIS_R + stickHalfThick + 0.008;
    const pullback = BALL_VIS_R + stickHalfThick + 0.036 + Math.pow(clampedP, 0.92) * 0.66;
    // Inclinación natural hacia atrás (~20°..30° respecto a la vertical) que crece con la potencia
    const aimTiltRad = THREE.MathUtils.degToRad(20 + clampedP * 10);
    let currentDist = pullback;
    let tiltRad = aimTiltRad;
    let finalAlpha = alpha;

    if (isStriking) {
      if (strikeProgress <= 0.52) {
        // Empuje rápido y seco hacia adelante contra la pelota
        const hitT = strikeProgress / 0.52;
        const eased = hitT * hitT;
        currentDist = pullback * (1 - eased) + hitContactDist * eased;
        tiltRad = THREE.MathUtils.lerp(aimTiltRad, THREE.MathUtils.degToRad(8), eased);
      } else {
        // Seguimiento breve y desvanecimiento suave tras el impacto
        const followT = (strikeProgress - 0.52) / 0.48;
        currentDist = hitContactDist - followT * 0.055;
        tiltRad = THREE.MathUtils.lerp(THREE.MathUtils.degToRad(8), THREE.MathUtils.degToRad(5), followT);
        finalAlpha = alpha * Math.max(0, 1 - followT * 1.15);
      }
    }

    let jitterAxial = 0;
    let jitterPerp = 0;
    if (!isStriking && clampedP > 0.8) {
      const strain = (clampedP - 0.8) / 0.2;
      const amp = strain * 0.022;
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

    this.paddleGroup.visible = finalAlpha > 0.02;
    this.paddleGroup.position.set(wx, STICK_BASE_Y, wz);
    // En XZ de Three.js, rotation.y = -visAngle alinea +X local con (cos(visAngle), 0, sin(visAngle))
    this.paddleGroup.rotation.y = -visAngle;

    // Inclinar el palito hacia atrás respecto a la vertical (+Z inclina +Y hacia -X)
    if (this.stickPivot) {
      this.stickPivot.rotation.z = tiltRad;
    }

    // Color de banda superior (Azul = propio, Rojo = rival/IA) y opacidad suave
    const clampedAlpha = Math.max(0.02, Math.min(1, finalAlpha));
    if (this.paddleBandMesh) {
      const bandMat = isOpponent ? this.matStickBandRed : this.matStickBandBlue;
      bandMat.opacity = clampedAlpha;
      this.paddleBandMesh.material = bandMat;
    }
    if (this.paddleMat) {
      this.paddleMat.opacity = clampedAlpha;
    }
  }
}
