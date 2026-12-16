# Futbolito de Clavos

Versión web artesanal en 3D del clásico juego de mesa **Futbolito de Clavos**, construida con **Three.js (WebGL), HTML5, CSS3 y JavaScript moderno (ES Modules)** sin pasos de compilación, con soporte **PWA instalable y offline**. Lista para publicar directamente en **GitHub Pages** y adaptable a escritorio (mouse) y móviles (pantalla táctil en orientación vertical y horizontal).

---

## Características principales

- **Renderizado Three.js en 3D y 2D:** Alterna al instante entre vista perspectiva 3D y vista cenital 2D, con zoom dinámico ~1.2x con *look-ahead* al apuntar, clavos metálicos con micro-vibración y sombras de contacto, hilos elásticos vibrantes, arcos 3D y palito de madera artesanal.
- **5 canchas con física y entorno propios:** `classic` (Cajón artesanal de madera), `dirt` (Cancha de tierra de barrio con neumáticos), `concrete` (Multicancha de cemento), `parquet` (Gimnasio techado con reflejos) y `turf` (Cancha sintética nocturna).
- **4 estilos de pelota:** Fútbol clásica, Ojo de gato, Acero cromado y Vidrio azul.
- **Audio híbrido (Web Audio + música):** Síntesis procedural de golpes, rodadura sobre cada superficie, red y silbato, junto con música de fondo (`audio/musica.mp3`) con controles independientes.
- **Física determinista con sub-stepping:** Evita que la pelota atraviese clavos o hilos incluso en remates al 100%, con perfil físico determinista por superficie (`boardSeed` + `fieldType`).
- **Puntería y repetición:** Flecha unificada de dirección/potencia, 3 niveles de guía (*Completa*, *Corta* y *Realista*), botón **1 mm** para despegar la pelota si queda trabada y **REPETICIÓN** en cámara lenta de cada gol.
- **Modos de juego:**
  - **Contra la Máquina:** 3 dificultades (*Fácil*, *Normal*, *Difícil*).
  - **2 Jugadores Local:** Turnos en el mismo dispositivo.
  - **Jugar Online:** Salas privadas con código de 4 dígitos (almacenadas en `salas/CLAVO-XXXX`), enlace directo (`?sala=XXXX`) e invitación por **WhatsApp** o **Copiar enlace** usando Firebase Realtime Database.
- **Soporte PWA instalable y offline:** `manifest.json` y `sw.js` cachean los recursos locales y Three.js para jugar **Contra la Máquina** y **2 Jugadores Local** incluso sin conexión.

---

## Estructura del repositorio

```text
futbol-de-clavos/
├── index.html          # Menú, HUD, modales y escenario WebGL
├── styles.css          # Diseño artesanal responsive (móvil vertical y escritorio)
├── manifest.json       # Manifiesto PWA instalable
├── sw.js               # Service Worker (caché offline local + Three.js)
├── firebase-config.js  # Credenciales de Firebase Realtime Database
├── README.md           # Esta guía
├── img/
│   ├── logo.png        # Logotipo principal
│   ├── icon.png        # Ícono base (512x512)
│   ├── icon-192.png    # Ícono PWA (192x192)
│   └── icon-512.png    # Ícono PWA / Apple Touch (512x512)
├── audio/
│   └── musica.mp3      # Música de fondo
└── js/
    ├── main.js         # Controlador principal, turnos, repetición, UI y controles
    ├── physics.js      # Motor de física determinista, canchas y formaciones
    ├── renderer.js     # Renderizado 3D/2D en Three.js y efectos visuales
    ├── audio.js        # Síntesis procedural (Web Audio) y mezcla de música
    ├── ai.js           # IA con dificultad escalada y puntería realista
    └── multiplayer.js  # Salas privadas, ?sala= y sincronización con Firebase
```

---

## Cómo probarlo en tu computadora

Como el proyecto usa **ES Modules** (`<script type="module">`), debe abrirse mediante un servidor HTTP local (no con doble clic directo sobre `index.html`). Desde la carpeta del proyecto ejecuta:

```bash
python3 -m http.server 8080
```

Luego abre `http://localhost:8080` en tu navegador. Los modos **Contra la Máquina** y **2 Jugadores Local** funcionan de inmediato sin configurar Firebase.

---

## Guía paso a paso: Configurar el modo Online gratis con Firebase

### Paso 1: Crear el proyecto en Firebase y activar Realtime Database

1. Ingresa a [Firebase Console](https://console.firebase.google.com/) con tu cuenta de Google.
2. Haz clic en **Agregar proyecto** (o *Create a project*), escribe un nombre (por ejemplo `futbol-de-clavos`) y pulsa **Continuar**.
3. Puedes desactivar Google Analytics si no lo necesitas y hacer clic en **Crear proyecto**.
4. En el menú lateral izquierdo entra en **Compilación (Build) → Realtime Database** y haz clic en **Crear base de datos**.
5. Elige la ubicación más cercana (por ejemplo `United States` o `Belgium`) y selecciona **Comenzar en modo bloqueado** (*Start in locked mode*). Pulsa **Habilitar**.
6. Ahora ve a la pestaña **Reglas (Rules)** dentro de Realtime Database, reemplaza el contenido por estas reglas básicas de seguridad y pulsa **Publicar (Publish)**:

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "salas": {
      "$salaId": {
        ".read": "$salaId.matches(/^CLAVO-[0-9]{4}$/)",
        ".write": "$salaId.matches(/^CLAVO-[0-9]{4}$/)",
        ".validate": "newData.hasChildren(['code', 'status', 'players', 'turn'])"
      }
    }
  }
}
```

> **Qué hacen estas reglas:** bloquean el acceso a la raíz de la base de datos (nadie puede listar todas las salas) y permiten leer y escribir únicamente en nodos de sala con el formato `salas/CLAVO-XXXX` que contengan la estructura esperada del juego.

### Paso 2: Obtener las credenciales y pegarlas en `firebase-config.js`

1. En la consola de Firebase, haz clic en el ícono de **engranaje (⚙) → Configuración del proyecto** (*Project settings*).
2. Baja hasta la sección **Tus apps** y haz clic en el botón **Web (`</>`)**.
3. Ponle un alias (por ejemplo `futbol-de-clavos-web`), **no** hace falta marcar Firebase Hosting, y haz clic en **Registrar app**.
4. Firebase mostrará un bloque `const firebaseConfig = { ... }`. Copia esos valores (asegúrate de incluir `databaseURL`, que puedes ver también en la parte superior de la pestaña *Datos* de Realtime Database, con el formato `https://tu-proyecto-default-rtdb.firebaseio.com`).
5. Abre el archivo `firebase-config.js` en este repositorio y pega tus credenciales:

```javascript
export const firebaseConfig = {
  apiKey: "AIzaSy...",
  authDomain: "tu-proyecto.firebaseapp.com",
  databaseURL: "https://tu-proyecto-default-rtdb.firebaseio.com",
  projectId: "tu-proyecto",
  storageBucket: "tu-proyecto.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abcdef123456"
};
```

6. Guarda el archivo. Al elegir **Jugar Online** en el juego, ya podrás crear salas privadas, invitar por WhatsApp o copiar el enlace.

---

## Guía paso a paso: Publicar en GitHub Pages

### Paso 1: Subir el repositorio a GitHub

1. Crea un repositorio nuevo y público en [github.com/new](https://github.com/new) (por ejemplo `futbol-de-clavos`), sin inicializarlo con README.
2. En tu terminal, dentro de la carpeta `futbol-de-clavos`, ejecuta:

```bash
git init
git add .
git commit -m "Versión inicial de Futbolito de Clavos"
git branch -M main
git remote add origin https://github.com/TU_USUARIO/futbol-de-clavos.git
git push -u origin main
```

*(Reemplaza `TU_USUARIO` por tu nombre de usuario de GitHub).*

### Paso 2: Activar GitHub Pages

1. Abre tu repositorio en GitHub y entra a la pestaña **Settings** (Configuración).
2. En el menú lateral izquierdo haz clic en **Pages**.
3. En **Build and deployment → Source**, elige **Deploy from a branch**.
4. En **Branch**, selecciona **`main`** y la carpeta **`/ (root)`**, luego haz clic en **Save**.
5. Espera entre 1 y 2 minutos y recarga la página: GitHub mostrará la URL pública de tu juego, por ejemplo:

```text
https://TU_USUARIO.github.io/futbol-de-clavos/
```

¡Listo! Desde esa URL podrás jugar en computadora o celular y compartir enlaces de sala con `?sala=XXXX` directamente por WhatsApp.
