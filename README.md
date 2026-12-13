# Fútbol de Clavos

Versión web artesanal del clásico juego de mesa **Fútbol de Clavos**, construida con **HTML5 Canvas, CSS3 y JavaScript moderno (ES Modules)** sin frameworks ni pasos de compilación. Lista para publicar directamente en **GitHub Pages** y 100% adaptable a escritorio (mouse) y celulares (pantalla táctil en orientación horizontal y vertical).

---

## Características principales

- **Estética artesanal:** Tablero de madera verde oliva pintado a mano, marco de madera con vetas, líneas irregulares estilo tiza, clavos metálicos con brillo y sombra proyectada, postes perimetrales con hilos elásticos que vibran físicamente en el punto exacto de cada rebote y arcos con malla artesanal.
- **3 estilos de polca:** Vidrio azul translúcido, Acero cromado y Canica clásica con remolino interior.
- **Sonido procedural (Web Audio API):** Sin archivos externos — golpe seco de paletita de madera, tintineo metálico de clavos, golpe de poste, vibración elástica de cuerda, red y celebración de gol, con botón de silencio.
- **Física con sub-stepping adaptativo:** Evita que la polca atraviese clavos o hilos incluso en remates al 100%, con fricción realista sobre madera y restitución diferenciada (los hilos devuelven más energía que los postes).
- **Paletita de madera interactiva:** Recorrido amplio hacia atrás, vibración sutil al tensar al máximo, animación de golpe al soltar, 3 niveles de guía de puntería (*Completa*, *Corta* y *Realista*) y botón **Acomodar 1 mm** si la polca queda encajada.
- **Replay en cámara lenta:** Repetición automática de los últimos 2,5 segundos de cada gol antes de reanudar en el centro.
- **Modos de juego:**
  - **Contra la Máquina (IA Humana):** 3 dificultades (*Fácil*, *Normal*, *Difícil*), error proporcional a la potencia del tiro, animación de pensamiento/corrección de la paletita y visión táctica realista.
  - **2 Jugadores Local:** Turnos en el mismo dispositivo.
  - **2 Jugadores en Línea:** Salas privadas con código corto (`CLAVO-XXXX`), enlace directo (`?sala=CODIGO`) e invitación por **WhatsApp** usando Firebase Realtime Database.
- **Reglas, formaciones y estadísticas:** Partidos por **Meta de goles** (3, 5 o 7) o **Por tiempo** (3 minutos con **Gol de Oro** en caso de empate), 3 formaciones (*Clásica 1-4-3-3*, *Cerrada* y *Abierta*) y resumen final de estadísticas.

---

## Estructura del repositorio

```text
futbol-de-clavos/
├── index.html          # Estructura de menú, HUD, modales y Canvas
├── styles.css          # Diseño artesanal responsive (desktop y móvil)
├── firebase-config.js  # Credenciales de Firebase Realtime Database
├── README.md           # Esta guía
└── js/
    ├── main.js         # Controlador principal, turnos, replay, UI y controles
    ├── physics.js      # Motor de física con sub-stepping y formaciones
    ├── renderer.js     # Renderizado artesanal en Canvas y orientación responsive
    ├── audio.js        # Síntesis procedural de sonidos (Web Audio API)
    ├── ai.js           # IA humana con error proporcional y animación de pensamiento
    └── multiplayer.js  # Salas privadas, WhatsApp y sincronización con Firebase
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

6. Guarda el archivo. Al elegir **2 Jugadores en Línea** en el juego, ya podrás crear salas privadas, copiar el enlace o invitar directamente por WhatsApp.

---

## Guía paso a paso: Publicar en GitHub Pages

### Paso 1: Subir el repositorio a GitHub

1. Crea un repositorio nuevo y público en [github.com/new](https://github.com/new) (por ejemplo `futbol-de-clavos`), sin inicializarlo con README.
2. En tu terminal, dentro de la carpeta `futbol-de-clavos`, ejecuta:

```bash
git init
git add .
git commit -m "Versión inicial de Fútbol de Clavos"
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

¡Listo! Desde esa URL podrás jugar en computadora o celular y compartir enlaces de sala con `?sala=CLAVO-XXXX` directamente por WhatsApp.
