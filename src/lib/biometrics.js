import { NativeBiometric } from '@capgo/capacitor-native-biometric';
import { safeStorage } from "./storage";

// --- Biometric helpers ---
// En Capacitor nativo (iOS/Android) usa el plugin NativeBiometric (LAContext / BiometricPrompt).
// En web (PWA, navegador) usa WebAuthn como fallback.
export const isNative = () => !!window.Capacitor?.isNativePlatform();

export const biometricSupported = () => {
  if (isNative()) return true; // El plugin nativo determinará disponibilidad real en runtime
  return typeof window !== "undefined" &&
    window.PublicKeyCredential !== undefined &&
    navigator.credentials !== undefined;
};

export const registerBiometric = async (userId, email) => {
  if (isNative()) {
    const avail = await NativeBiometric.isAvailable();
    if (!avail.isAvailable) {
      const err = new Error("Biometría no disponible en este dispositivo");
      err.name = "BiometricNotAvailable";
      throw err;
    }
    // Forzamos un verifyIdentity como confirmación al activar. Si el usuario cancela,
    // el plugin lanza un error con name="NotAllowedError" (lo mapeamos para mantener compatibilidad).
    try {
      await NativeBiometric.verifyIdentity({
        reason: "Activa Face ID / huella para Mi Pastillero",
        title: "Activar Face ID / huella",
        subtitle: "Confirma tu identidad",
      });
    } catch (e) {
      const err = new Error("Cancelado");
      err.name = "NotAllowedError";
      throw err;
    }
    await safeStorage.set("bio_enabled", "true");
    return;
  }
  // Web: WebAuthn
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: "Mi Pastillero", id: window.location.hostname },
      user: { id: new TextEncoder().encode(userId), name: email, displayName: "Mi Pastillero" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
      timeout: 60000,
    },
  });
  localStorage.setItem("bio_cred_id", btoa(String.fromCharCode(...new Uint8Array(cred.rawId))));
  await safeStorage.set("bio_enabled", "true");
};

// El prompt nativo puede no contestar NUNCA. Si la app pasa a segundo plano con el prompt puesto
// —cambiar de app, o abrirla desde una notificación mientras se presentaba—, el sistema lo descarta
// y el plugin se queda sin llamar a su callback: la promesa no se asienta ni para bien ni para mal.
// Arriba eso deja el botón en "Verificando…" y DESHABILITADO para siempre, sin prompt y sin
// mensaje: el cuelgue que se reportó, con "Usar contraseña" —que cierra la sesión— como única
// salida. Pasa igual en iOS y en Android porque el que se queda a medias es el puente JS, no el
// lector: la captura del cuelgue que lo destapó es de Android. Y en Android hay además una vía
// propia de llegar aquí —si la Activity se recrea con el BiometricPrompt puesto, su callback va a
// parar a una instancia muerta—, así que no es un caso raro de iOS que allí se dé por casualidad.
//
// ⚠️ El tope tiene que RECHAZAR, no resolver. `withTimeout` de offlineQueue resuelve con un valor
// de respaldo, y aquí eso sería ABRIR LA APP SIN HABER VERIFICADO A NADIE: el `await` de abajo
// pasaría de largo y el llamante haría `onUnlock()`. Por eso no se reutiliza, por mucho que se
// parezca.
const BIO_TIMEOUT_MS = 60000;

const conTopeQueRechaza = (promesa, ms) => new Promise((resolver, rechazar) => {
  const id = setTimeout(() => {
    // Rastro a propósito. Llegar aquí significa que el plugin no contestó en un minuto entero,
    // que es el cuelgue que se está persiguiendo. Si en device vuelve a pasar, esto lo nombra.
    console.warn(`[candado] el lector no contestó en ${ms} ms — se corta el intento`);
    const err = new Error("El lector no contestó");
    err.name = "BiometricTimeout";
    rechazar(err);
  }, ms);
  Promise.resolve(promesa).then(
    v => { clearTimeout(id); resolver(v); },
    e => { clearTimeout(id); rechazar(e); },
  );
});

export const authenticateBiometric = async () => {
  if (isNative()) {
    try {
      await conTopeQueRechaza(NativeBiometric.verifyIdentity({
        reason: "Desbloquea Mi Pastillero",
        title: "Mi Pastillero",
        subtitle: "Verifica tu identidad para continuar",
      }), BIO_TIMEOUT_MS);
    } catch (e) {
      // El tope NO es una cancelación y no se disfraza de una: la pantalla lo distingue para
      // poder decir otra cosa, y sobre todo para que no se confunda con el código 13.
      if (e?.name === "BiometricTimeout") throw e;
      const err = new Error("Cancelado");
      err.name = "NotAllowedError";
      err.bioCode = e?.code; // preservamos el código nativo (p.ej. "13" = interacción requerida)
      throw err;
    }
    return;
  }
  // Web: WebAuthn
  const idStr = localStorage.getItem("bio_cred_id");
  if (!idStr) throw new Error("no-credential");
  const credId = Uint8Array.from(atob(idStr), c => c.charCodeAt(0));
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: window.location.hostname,
      allowCredentials: [{ type: "public-key", id: credId }],
      userVerification: "required",
      timeout: 60000,
    },
  });
};
