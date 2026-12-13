/**
 * Configuración de Firebase Realtime Database para el modo "2 Jugadores en Línea".
 *
 * INSTRUCCIONES:
 * 1. Crea un proyecto gratuito en https://console.firebase.google.com/
 * 2. Activa Realtime Database y agrega una app Web.
 * 3. Reemplaza los valores vacíos de abajo con las credenciales de tu proyecto.
 *
 * Consulta el archivo README.md para ver la guía paso a paso completa.
 * Si dejas estos campos vacíos, los modos Contra la Máquina y 2 Jugadores Local
 * seguirán funcionando normalmente sin conexión.
 */
export const firebaseConfig = {
  apiKey: "AIzaSyDPK9Epw_Tp4CvNajHdFleinYYxnrTVlqQ",
  authDomain: "futbol-de-clavos.firebaseapp.com",
  databaseURL: "https://futbol-de-clavos-default-rtdb.firebaseio.com",
  projectId: "futbol-de-clavos",
  storageBucket: "futbol-de-clavos.firebasestorage.app",
  messagingSenderId: "356672807184",
  appId: "1:356672807184:web:50527c6f2bf67c08914595",
  measurementId: "G-TMR0VR4MTL"
};

/**
 * Comprueba si las credenciales mínimas de Firebase han sido configuradas.
 * @returns {boolean}
 */
export function isFirebaseConfigured() {
  const required = ["apiKey", "databaseURL", "projectId", "appId"];
  return required.every((key) => {
    const value = firebaseConfig[key];
    return typeof value === "string" && value.trim().length > 0 && !value.includes("TU_");
  });
}
