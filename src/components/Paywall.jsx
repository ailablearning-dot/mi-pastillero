import { useState, useEffect } from "react";
import { Check, Sparkles, X } from 'lucide-react';
import { TERMS_URL, PRIVACY_URL, linkDoc } from "../lib/config";
import { getPackages, buyPackage, restore } from "../purchases";
import { beneficios, puente } from "../domain/plan";
import useBackButton from "../hooks/useBackButton";
import { esAndroid } from "../lib/permisos";

// Ayudantes privados del paywall: qué planes se ofrecen, su nombre legible y el ahorro del anual.
//
// Desde la 2.2.2 solo hay DOS planes: anual y mensual, en ese orden. El semanal se retiró, y por
// eso la lista es de los que SÍ se muestran y no de los que se esconden: si el offering de
// RevenueCat todavía trae otro paquete (el semanal, mientras no se quite del dashboard), aquí no
// aparece. El anual va primero porque es la opción que se recomienda.
const PLANES = {
  ANNUAL:  { orden: 0, nombre: "Anual",   periodo: "por año" },
  MONTHLY: { orden: 1, nombre: "Mensual", periodo: "por mes" },
};

// Ahorro del anual frente a pagar doce meses del mensual, en dinero y no en porcentaje: "Ahorra
// $329 al año" se entiende sin hacer cuentas. Se calcula con los precios reales de RevenueCat, así
// que vale en cualquier país y moneda. Devuelve null si no aplica: no es el anual, falta el mensual
// o algún precio, cambian de moneda, o no hay ahorro real.
function ahorroAnual(pkgs, pkg) {
  if (pkg?.packageType !== "ANNUAL") return null;
  const mensual = pkgs.find(p => p.packageType === "MONTHLY")?.product;
  const anual = pkg.product;
  if (!mensual?.price || !anual?.price || mensual.currencyCode !== anual.currencyCode) return null;
  const ahorro = Math.round(mensual.price * 12 - anual.price);
  if (ahorro <= 0) return null;
  try {
    return new Intl.NumberFormat("es-MX", { style: "currency", currency: anual.currencyCode, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(ahorro);
  } catch (e) {
    return null;
  }
}

// Pantalla de paywall: 2 planes (anual y mensual) + prueba de 7 días + restaurar + Términos/Privacidad.
// Recibe onPurchased() (cuando queda con suscripción activa). El texto de renovación
// automática y precio es requisito de Apple (guía 3.1.2).
// `funcion` es la puerta que la persona acaba de tocar (una clave de FUNCIONES) y `motivo` su
// {titulo, detalle}. El paywall es SIEMPRE el mismo —entra por una puerta, ve la casa entera— pero
// se ordena alrededor de esa puerta: el encabezado nombra su problema, y la lista de lo incluido
// EMPIEZA por ella. A quien viene de "quiero agendar mi consulta", hablarle de multipaciente es no
// escucharlo; y peor todavía es que en la lista de lo que incluye no aparezcan las citas.
//
// `onCerrar` solo existe en el modelo nuevo, donde el paywall es una hoja que se puede cerrar para
// seguir usando la parte gratis. Sin él se comporta como el muro de siempre, sin salida.
// `onPurchased(fueCompraAqui)` — `true` si compró en este teléfono, `false` si solo restauró.
// `onEntrar` — la puerta de "ya tengo cuenta", que se ofrece al restaurar en vacío.
//
// Hay DOS identidades en juego y la gente las confunde con razón: el Apple ID, donde vive una
// compra, y la cuenta de la app, que es lo que RevenueCat usa para reconocer a alguien. Restaurar
// solo mira la primera; si ahí no hay nada, insistir no sirve, pero entrar a la cuenta sí puede,
// porque el acceso puede estar pegado a ella (los accesos de cortesía son exactamente ese caso).
//
// Se ofrece SIEMPRE, no solo a los anónimos, y la razón la resume una observación del usuario:
// quien está viendo esta pantalla NO tiene premium, luego es imposible que ya esté dentro de la
// cuenta que lo tiene. O es anónimo, o entró con otra. En los dos casos entrar es lo que ayuda, y
// en el único donde no ayuda —nunca tuvo acceso— tampoco estorba.
export default function Paywall({ onPurchased, motivo, funcion, onCerrar, onEntrar }) {
  // Solo si se puede cerrar: un paywall sin salida no la gana por el botón atrás.
  useBackButton(() => onCerrar?.(), !!onCerrar);
  const [pkgs, setPkgs] = useState(null);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Canal APARTE para lo que no es un fallo. "No hay nada que restaurar" es una respuesta correcta
  // —esa cuenta de Apple no tiene suscripción—, y pintarla en rojo junto a los errores de compra
  // la convierte en un susto: parece que la app se rompió cuando solo está contestando.
  const [aviso, setAviso] = useState(null);

  useEffect(() => {
    (async () => {
      // Solo los planes que se ofrecen, y en orden fijo: anual → mensual (RevenueCat los devuelve
      // en otro orden).
      const list = (await getPackages())
        .filter(p => PLANES[p.packageType])
        .sort((a, b) => PLANES[a.packageType].orden - PLANES[b.packageType].orden);
      setPkgs(list);
      // Preselecciona el anual (la mejor opción) si existe.
      const annual = list.find(p => p.packageType === "ANNUAL");
      setSelected(annual || list[0] || null);
    })();
  }, []);

  const comprar = async () => {
    if (!selected) return;
    setBusy(true); setError(null); setAviso(null);
    try {
      const ok = await buyPackage(selected);
      // `true` = la compra se hizo AQUÍ. Restaurar (abajo) pasa `false`, y la diferencia no es
      // cosmética: de ella depende que la app sepa si los datos de esta persona están en este
      // teléfono o en una cuenta a la que tiene que volver. Ver usePremium.
      if (ok) onPurchased(true);
    } catch (e) {
      if (!e?.userCancelled && e?.code !== "1") setError("No se pudo completar la compra. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  };

  const restaurar = async () => {
    setBusy(true); setError(null); setAviso(null);
    try {
      const ok = await restore();
      // Restaurar trae premium de FUERA: la compra se hizo en otra instalación, así que aquí no se
      // marca compra local. Si se marcara, esta persona no volvería a ver la puerta de "entra a tu
      // cuenta" y se quedaría con premium y la app vacía, que es el estado que se está corrigiendo.
      if (ok) onPurchased(false);
      // Sin suscripción que restaurar: no es un fallo, es la respuesta. Y se dice qué significa,
      // porque "no encontramos nada" a secas deja a la persona sin saber si insistir: lo habitual
      // es haber comprado con OTRO Apple ID, y eso no se arregla volviendo a tocar el botón.
      else setAviso("Aquí no hay ninguna compra que recuperar. Si ya tenías acceso, entra a tu cuenta.");
    } catch (e) {
      setError("No se pudo restaurar. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ fontFamily: "'Nunito', sans-serif", paddingTop: 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 16px)', paddingBottom: 'calc(var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 32px)' }} className="min-h-screen bg-gradient-to-br from-slate-50 via-gray-50 to-stone-100 dark:from-gray-900 dark:via-gray-900 dark:to-gray-950 px-4">
      <div className="max-w-md mx-auto">
        {/* Solo en el modelo nuevo: sin esto el paywall es un muro y la parte gratis queda
            inalcanzable. Con él, la persona mira, decide que no, y sigue usando la app.
            ⚠️ FIJA, y grande. Estaba dentro del scroll y desaparecía al bajar a ver los precios:
            justo cuando alguien decide que NO, se quedaba sin salida visible. En un paywall eso no
            es un detalle — es la diferencia entre "mira y decide" y "me han encerrado", y Apple
            mira con lupa las pantallas de pago sin salida. Y pasa de 36 a 44 px, que es el mínimo
            de área táctil que recomienda Apple: la anterior era difícil de acertar. */}
        {onCerrar && (
          <button onClick={onCerrar} aria-label="Cerrar"
            className="fixed right-4 z-50 w-11 h-11 rounded-2xl bg-white/90 dark:bg-gray-800/90 shadow-md flex items-center justify-center text-gray-500 dark:text-gray-300 hover:text-gray-700 active:scale-95 transition-transform"
            style={{ top: 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 12px)', backdropFilter: 'blur(8px)' }}>
            <X size={20} />
          </button>
        )}
        <div className="text-center mb-6 mt-12">
          <div className="w-16 h-16 rounded-3xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center text-3xl shadow-lg shadow-violet-200 dark:shadow-none mx-auto mb-3">💊</div>
          {/* La promesa de los 7 días gratis va SIEMPRE visible, aunque el título hable de lo que
              la persona acaba de tocar. Al hacer contextual el encabezado se perdió de la
              cabecera y quedó solo en el botón y en la letra pequeña — y es la razón más fuerte
              para pulsar: quita el riesgo de la decisión. El título dice su problema, esto dice
              que probarlo no cuesta nada. */}
          <span className="inline-block mb-2 px-3 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 text-xs" style={{ fontWeight: 800 }}>
            7 días gratis
          </span>
          <h1 className="text-2xl text-gray-800 dark:text-gray-100 mb-1" style={{ fontWeight: 900 }}>{motivo?.titulo || "Prueba 7 días gratis"}</h1>
          <p className="text-sm text-gray-400">{motivo?.detalle || "Cuida tu salud y la de tu familia sin límites"}</p>
        </div>

        <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-sm p-5 mb-4">
          {/* La frase puente. Sin ella el encabezado contextual y la lista se leen como dos
              pantallas pegadas: arriba "No olvides tus citas", abajo y de golpe pacientes y
              reportes. Va DENTRO de la tarjeta, encabezándola, porque lo que necesita explicarse
              es justo la lista que sigue. */}
          <p className="text-xs text-gray-400 mb-2.5" style={{ fontWeight: 800 }}>{puente(funcion)}</p>
          {beneficios(funcion).map(b => (
            <div key={b} className="flex items-center gap-2 py-1.5">
              <div className="w-5 h-5 rounded-full bg-violet-100 dark:bg-violet-950/50 flex items-center justify-center flex-shrink-0"><Check size={13} className="text-violet-600 dark:text-violet-300" /></div>
              <span className="text-sm text-gray-700 dark:text-gray-200">{b}</span>
            </div>
          ))}
        </div>

        {pkgs === null ? (
          <p className="text-center text-sm text-gray-400 py-6">Cargando planes…</p>
        ) : pkgs.length === 0 ? (
          <p className="text-center text-sm text-gray-400 py-6">Los planes no están disponibles en este momento.</p>
        ) : (
          <div className="space-y-2 mb-4">
            {pkgs.map(pkg => {
              const { nombre, periodo } = PLANES[pkg.packageType];
              const isSel = selected?.identifier === pkg.identifier;
              const best = pkg.packageType === "ANNUAL";
              const ahorro = ahorroAnual(pkgs, pkg);
              return (
                <button key={pkg.identifier} onClick={() => setSelected(pkg)}
                  className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl border-2 transition-all ${isSel ? "border-violet-400 bg-violet-50 dark:bg-violet-950/30" : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800"}`}>
                  <div className="text-left">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-gray-800 dark:text-gray-100">{nombre}</span>
                      {best && <span className="text-[10px] font-black text-white bg-gradient-to-r from-violet-500 to-indigo-500 px-2 py-0.5 rounded-full">Mejor opción</span>}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="text-xs text-gray-400">{periodo}</span>
                      {ahorro && <span className="text-[10px] font-black text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded-full">Ahorra {ahorro} al año</span>}
                    </div>
                  </div>
                  <span className="text-base font-black text-gray-800 dark:text-gray-100">{pkg.product?.priceString}</span>
                </button>
              );
            })}
          </div>
        )}

        {error && <p className="text-xs text-red-500 text-center mb-3">{error}</p>}
        {aviso && <p className="text-xs text-gray-500 dark:text-gray-400 text-center mb-3 leading-relaxed">{aviso}</p>}
        {/* El botón SOLO aparece tras restaurar en vacío. Ponerlo siempre convertiría el paywall en
            una pantalla de acceso, que es justo el muro que este modelo quitó: quien llega aquí
            viene a ver qué se le ofrece, no a identificarse. */}
        {aviso && onEntrar && (
          <button onClick={onEntrar} className="w-full mb-3 py-2 text-sm font-bold text-violet-600">
            Ya tengo cuenta, entrar
          </button>
        )}

        {/* ⚠️ FIJO sobre la barra del sistema (desviación consciente del prototipo). En Android, con
            la WebView de borde a borde, al abrir el paywall con los tres planes el botón caía justo
            debajo de los botones Atrás/Inicio: el primer toque de una tester SACÓ la app en vez de
            empezar la prueba. El padding inferior solo ayudaba al final del scroll; `sticky` lo
            mantiene encima de la barra en cualquier punto, y al llegar al final vuelve a su sitio. */}
        <div className="sticky z-10" style={{ bottom: 'calc(var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 12px)' }}>
          <button onClick={comprar} disabled={busy || !selected} className="w-full py-4 rounded-2xl bg-gradient-to-r from-violet-500 to-indigo-500 text-white font-bold shadow-lg shadow-violet-200 dark:shadow-black/40 disabled:opacity-60 flex items-center justify-center gap-2" style={{ fontWeight: 800 }}>
            <Sparkles size={18} /> {busy ? "Un momento…" : "Empezar 7 días gratis"}
          </button>
        </div>

        <button onClick={restaurar} disabled={busy} className="w-full py-3 mt-2 text-sm text-gray-400 hover:opacity-80">
          ¿Ya eres suscriptor? <span className="font-bold text-violet-600">Restaurar compras</span>
        </button>

        <p className="text-[11px] text-gray-400 text-center leading-relaxed mt-3">
          {/* DÓNDE SE COBRA Y DÓNDE SE CANCELA, según el teléfono. En Android el cargo va a la
              cuenta de Google Play y se cancela en otro sitio: dejar aquí el texto de Apple manda a
              la persona a buscar una pantalla que en su teléfono no existe. Y esto es sobre dinero,
              así que el que no encuentra dónde cancelar no escribe a soporte — pide la devolución y
              deja una reseña de una estrella. */}
          Prueba de 7 días gratis. Después se cobra el plan elegido a tu {esAndroid() ? "cuenta de Google Play" : "Apple ID"} y se renueva automáticamente. Cancélala cuando quieras en {esAndroid() ? "Google Play → Pagos y suscripciones" : "Ajustes de tu iPhone → Suscripciones"}, al menos 24&nbsp;h antes de que termine el periodo.
        </p>
        <p className="text-[11px] text-center mt-2">
          <a href={TERMS_URL} onClick={linkDoc("terminos")} target="_blank" rel="noreferrer" className="text-violet-500 font-bold underline">Términos</a>
          <span className="text-gray-400"> · </span>
          <a href={PRIVACY_URL} onClick={linkDoc("privacidad")} target="_blank" rel="noreferrer" className="text-violet-500 font-bold underline">Privacidad</a>
        </p>
      </div>
    </div>
  );
}

// Modal para cuando 2+ dosis coinciden en el mismo minuto (mismo o distintos pacientes).
// Se abre al tocar la notificación agrupada. Lista TODAS las dosis de ese horario (cross-
// paciente) y permite decidir por cada una: Tomar / Posponer / No tomar. Es auto-contenido:
// escribe en `medicamentos` con el paciente_id de CADA dosis (no depende del paciente activo).
