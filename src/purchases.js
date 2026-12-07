// Envoltura de RevenueCat (@revenuecat/purchases-capacitor) para las suscripciones.
// RevenueCat maneja la validación de recibos y el estado de la suscripción/prueba;
// aquí solo exponemos lo que la app necesita: init, ver planes, comprar, restaurar,
// y "¿está suscrito?".
//
// Solo funciona en NATIVO (iOS y Android). En web (o sin API key configurada) todo es no-op,
// para no romper el dev server ni el flujo de las testers.
//
// Config requerida:
//   - .env → VITE_REVENUECAT_IOS_KEY      (Public SDK Key de iOS,     empieza por appl_)
//   - .env → VITE_REVENUECAT_ANDROID_KEY  (Public SDK Key de Android, empieza por goog_)
//   - En RevenueCat: entitlement "premium" + offering "default" con los paquetes anual y mensual.
import { Purchases, LOG_LEVEL } from '@revenuecat/purchases-capacitor';

// ⚠️ UNA CLAVE POR PLATAFORMA, Y NO SON INTERCAMBIABLES. RevenueCat rechaza una clave de iOS
// usada desde Android: `configure` falla y la app se queda sin saber si la persona pagó. Antes
// aquí solo existía la de iOS, así que en Android habría fallado en silencio —initPurchases()
// atrapa la excepción y sigue— y el paywall habría bloqueado a alguien que ya pagó.
//
// Se leen las dos al construir (Vite las incrusta) y se elige al configurar, que es cuando
// Capacitor ya sabe en qué plataforma está.
const RC_IOS_KEY = import.meta.env.VITE_REVENUECAT_IOS_KEY;
const RC_ANDROID_KEY = import.meta.env.VITE_REVENUECAT_ANDROID_KEY;
const claveDeLaPlataforma = () =>
  window.Capacitor?.getPlatform?.() === 'android' ? RC_ANDROID_KEY : RC_IOS_KEY;
const ENTITLEMENT_ID = 'premium'; // debe coincidir con el entitlement en RevenueCat
const OFFERING_ID = 'default';    // offering en RevenueCat

const isNative = () => !!window.Capacitor?.isNativePlatform();

let configured = false;

// Configura RevenueCat una sola vez. Sin API key o en web → no hace nada.
export async function initPurchases() {
  const apiKey = claveDeLaPlataforma();
  if (!isNative() || !apiKey || configured) return;
  try {
    await Purchases.setLogLevel({ level: LOG_LEVEL.WARN });
    await Purchases.configure({ apiKey });
    configured = true;
  } catch (e) {
    console.warn('RevenueCat configure falló', e);
  }
}

// ¿Está listo para operar? (nativo + configurado con API key)
export function purchasesReady() {
  return configured;
}

// Asocia la suscripción a la cuenta del usuario, para reconocerla en otro
// dispositivo o tras reinstalar. Se llama tras iniciar sesión.
// Devuelve si el usuario tiene premium ACTIVO según el customerInfo FRESCO que
// devuelve logIn (evita el caché stale de getCustomerInfo, que causaba el "flash"
// del paywall al abrir la app). Devuelve null si no se pudo determinar.
export async function identifyUser(userId) {
  if (!configured || !userId) return null;
  try {
    const { customerInfo } = await Purchases.logIn({ appUserID: userId });
    return !!customerInfo?.entitlements?.active?.[ENTITLEMENT_ID];
  } catch (e) { return null; }
}

export async function logoutPurchases() {
  if (!configured) return;
  try { await Purchases.logOut(); } catch (e) { /* noop */ }
}

// ¿El usuario tiene la suscripción activa? (incluye el periodo de prueba de 7 días)
export async function isPremium() {
  if (!configured) return false;
  try {
    const { customerInfo } = await Purchases.getCustomerInfo();
    return !!customerInfo?.entitlements?.active?.[ENTITLEMENT_ID];
  } catch (e) {
    return false;
  }
}

// Escucha cambios de customerInfo (login, compra, grant de cortesía, renovación,
// expiración) y avisa reactivamente si el usuario tiene premium activo. Así el
// candado del paywall se actualiza solo, sin depender de un chequeo puntual.
// Devuelve el id del listener (para removerlo) o null.
export async function addPremiumListener(onChange) {
  if (!configured) return null;
  try {
    return await Purchases.addCustomerInfoUpdateListener((customerInfo) => {
      onChange(!!customerInfo?.entitlements?.active?.[ENTITLEMENT_ID]);
    });
  } catch (e) { return null; }
}

export async function removePremiumListener(listenerToRemove) {
  if (!configured || !listenerToRemove) return;
  try { await Purchases.removeCustomerInfoUpdateListener({ listenerToRemove }); } catch (e) { /* noop */ }
}

// Detalles de la suscripción activa para mostrarlos en Ajustes (plan, vencimiento,
// si está en prueba, si se renovará). Devuelve null si no hay suscripción activa.
export async function getSubscriptionInfo() {
  if (!configured) return null;
  try {
    const { customerInfo } = await Purchases.getCustomerInfo();
    const ent = customerInfo?.entitlements?.active?.[ENTITLEMENT_ID];
    if (!ent) return null;
    return {
      productId: ent.productIdentifier || '',
      expirationDate: ent.expirationDate || null, // ISO string (o null si es lifetime)
      willRenew: !!ent.willRenew,
      periodType: ent.periodType || 'NORMAL',      // 'TRIAL' | 'INTRO' | 'NORMAL'
      isSandbox: !!ent.isSandbox,
    };
  } catch (e) {
    return null;
  }
}

// Paquetes disponibles del offering "default" (el paywall muestra solo el anual y el mensual).
export async function getPackages() {
  if (!configured) return [];
  try {
    const offerings = await Purchases.getOfferings();
    const current = offerings?.current || offerings?.all?.[OFFERING_ID];
    return current?.availablePackages || [];
  } catch (e) {
    return [];
  }
}

// Compra un paquete. Devuelve true si queda con entitlement activo.
// Lanza si el usuario cancela o hay error (el paywall lo maneja).
export async function buyPackage(pkg) {
  if (!configured) throw new Error('purchases_not_ready');
  const { customerInfo } = await Purchases.purchasePackage({ aPackage: pkg });
  return !!customerInfo?.entitlements?.active?.[ENTITLEMENT_ID];
}

// Restaura compras previas. Devuelve true si recupera entitlement activo.
export async function restore() {
  if (!configured) return false;
  const { customerInfo } = await Purchases.restorePurchases();
  return !!customerInfo?.entitlements?.active?.[ENTITLEMENT_ID];
}

// Abre la pantalla de gestión de suscripciones de Apple (Ajustes → Apple ID →
// Suscripciones), donde el usuario puede cambiar de plan o cancelar. La app no
// puede cancelar por su cuenta: Apple obliga a que se haga aquí.
// Usa la managementURL de RevenueCat si hay suscripción activa; si no, la URL
// estándar de Apple. Se abre en el navegador del sistema.
export async function manageSubscriptions() {
  // Cada tienda gestiona LO SUYO. Mandar a un usuario de Android a apps.apple.com es dejarlo sin
  // forma de cancelar — y quien no encuentra dónde cancelar no escribe a soporte: pide la
  // devolución y deja una reseña de una estrella.
  //
  // RevenueCat devuelve la managementURL correcta de cada plataforma cuando hay suscripción activa;
  // esto es solo el respaldo para cuando no la hay o no se pudo consultar.
  const esAndroid = window.Capacitor?.getPlatform?.() === 'android';
  let url = esAndroid
    ? 'https://play.google.com/store/account/subscriptions'
    : 'https://apps.apple.com/account/subscriptions';
  if (configured) {
    try {
      const { customerInfo } = await Purchases.getCustomerInfo();
      if (customerInfo?.managementURL) url = customerInfo.managementURL;
    } catch (e) { /* usa el fallback */ }
  }
  try { window.open(url, '_system'); } catch (e) { /* noop */ }
}
