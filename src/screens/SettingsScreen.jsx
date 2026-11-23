import { useState, useEffect, useRef } from "react";
import {
  Lock, Settings, Trash2, ChevronDown, ArrowLeft, LogIn, LogOut,
  Users, AlertTriangle, HelpCircle, Shield, Sparkles, MessageSquare, UserCheck, Bell,
} from 'lucide-react';
import { SUBSCRIPTIONS_ENABLED, openDoc, CONTACT_EMAIL, APP_VERSION, ENTORNO_LABEL } from "../lib/config";
import { supabase } from "../lib/supabase";
import { comoEntraste } from "../domain/sesion";
import { getSubscriptionInfo, manageSubscriptions } from "../purchases";
import { VOLUMENES } from "../lib/notifications";
import { esAndroid, abrirAjustesDeSonido } from "../lib/permisos";
import PillForm from "../components/PillForm";
import useBackButton from "../hooks/useBackButton";
import { nombreBiometria } from "../lib/biometrics";

export default function SettingsScreen({ session, pills, medicos = [], resolverMedico = null, onBack, onManagePacientes,
  
  pacientesBloqueado, sesionAnonima, onCrearCuenta, onEntrarConCuenta, onRevisarPermisos, criticalAlerts, onToggleCriticalAlerts, criticalVolume, onChangeCriticalVolume, bioEnabled, onDisableBio }) {
  const cuenta = comoEntraste(session);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  // Atrás sobre una confirmación = cancelarla. Nunca confirmarla: borrar la cuenta no puede pasar
  // por un gesto que la gente hace sin mirar.
  // El tercer argumento NO es opcional aquí, y omitirlo costó un fallo real: esta pantalla se abre
  // también como PESTAÑA, y entonces `onBack` es null. Registrado siempre, su manejador se quedaba
  // arriba de la pila y se tragaba el atrás sin hacer nada — con el paywall abierto encima, atrás
  // dejaba de funcionar del todo. Solo se registra cuando hay algo que cerrar de verdad.
  useBackButton(() => {
    if (confirmDelete) { setConfirmDelete(false); return; }
    if (confirmLogout) { setConfirmLogout(false); return; }
    onBack?.();
  }, !!(confirmDelete || confirmLogout || onBack));
  const [deleting, setDeleting] = useState(false);
  const [delError, setDelError] = useState(null);
  const [subInfo, setSubInfo] = useState(null); // detalles de la suscripción (null si no hay / web)
  const [subOpen, setSubOpen] = useState(false); // acordeón "Tu suscripción"
  const [alertsOpen, setAlertsOpen] = useState(false); // acordeón "Alertas críticas"

  // Escucha inmediata al tocar un nivel. Tercer intento, y conviene dejar por qué:
  //
  //  1) `new Audio()` + `.volume` → en el WebView de iOS asignar `volume` se IGNORA: sonaba,
  //     pero los cuatro niveles idénticos.
  //  2) AudioContext + fetch + decodeAudioData + BufferSource → dejó de sonar del todo. Bajar y
  //     decodificar el archivo a mano añade dos puntos de fallo (el esquema capacitor:// y el
  //     decodificador) justo donde no hacía falta: el <audio> ya sabía cargarlo solo.
  //  3) Esto: el <audio> carga como siempre —eso ya funcionaba— y se enruta por un nodo de
  //     ganancia, que es lo único que aporta Web Audio aquí. El elemento y su nodo se crean UNA
  //     vez (iOS solo permite un MediaElementSource por elemento) y luego solo cambia la ganancia.
  //
  // Si algo falla se reproduce igual sin control de volumen, y el motivo se muestra en pantalla:
  // "no se escucha nada" sin más ya nos costó dos rondas de diagnóstico a ciegas.
  const ctxRef = useRef(null);
  const elRef = useRef(null);
  const gainRef = useRef(null);
  const [audioMsg, setAudioMsg] = useState(null);

  useEffect(() => () => {
    try { elRef.current?.pause(); } catch (_) {}
    try { ctxRef.current?.close(); } catch (_) {}
    ctxRef.current = null; elRef.current = null; gainRef.current = null;
  }, []);

  const escuchar = async (valor) => {
    const vol = Math.max(0, Math.min(1, valor));
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error("sin Web Audio");
      if (!ctxRef.current) {
        const ctx = new Ctx();
        const el = new Audio("/sounds/ding.mp3");
        el.preload = "auto";
        const src = ctx.createMediaElementSource(el);
        const gain = ctx.createGain();
        src.connect(gain).connect(ctx.destination);
        ctxRef.current = ctx; elRef.current = el; gainRef.current = gain;
      }
      if (ctxRef.current.state === "suspended") await ctxRef.current.resume();
      gainRef.current.gain.value = vol;
      elRef.current.currentTime = 0;
      await elRef.current.play();
      setAudioMsg(null);
    } catch (e) {
      // Respaldo: que al menos suene, aunque sin poder variar el volumen.
      try { const a = new Audio("/sounds/ding.mp3"); a.play().catch(() => {}); } catch (_) {}
      setAudioMsg(`No se pudo ajustar el volumen de la prueba (${e?.name || "error"}: ${e?.message || "desconocido"}). El ajuste sí quedó guardado.`);
    }
  };

  // Carga los datos de la suscripción activa para la tarjeta "Tu suscripción".
  useEffect(() => {
    if (!SUBSCRIPTIONS_ENABLED) return;
    (async () => { setSubInfo(await getSubscriptionInfo()); })();
  }, []);

  const fmtFecha = (iso) => {
    if (!iso) return null;
    try { return new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" }); }
    catch (e) { return null; }
  };
  const planNombre = (pid) =>
    pid?.includes(".annual") ? "Plan Anual" :
    pid?.includes(".monthly") ? "Plan Mensual" :
    pid?.includes(".weekly") ? "Plan Semanal" : "Premium";

  // Elimina la cuenta y todos los datos (requisito App Store 5.1.1(v)).
  // La Edge Function delete-account borra pastillas/medicamentos/pacientes + el usuario de Auth.
  const handleDeleteAccount = async () => {
    setDeleting(true); setDelError(null);
    const { error } = await supabase.functions.invoke("delete-account");
    if (error) {
      setDelError("No se pudo eliminar la cuenta. Revisa tu conexión e inténtalo de nuevo.");
      setDeleting(false);
      return;
    }
    await supabase.auth.signOut(); // sesión ya invalidada server-side; limpia local y va al login
  };

  return (
    <div style={{ fontFamily: "'Nunito', sans-serif", paddingTop: 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 16px)' }} className="min-h-screen bg-gradient-to-br from-slate-50 via-gray-50 to-stone-100 dark:from-gray-900 dark:via-gray-900 dark:to-gray-950 px-4 pb-6">
      {confirmLogout && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-6" onClick={() => setConfirmLogout(false)}>
          <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-xl p-6 w-full max-w-xs" onClick={e => e.stopPropagation()}>
            <div className="w-12 h-12 rounded-2xl bg-red-50 dark:bg-red-950/40 flex items-center justify-center mx-auto mb-3"><LogOut className="text-red-400" size={22} /></div>
            <h2 className="text-base font-bold text-gray-800 dark:text-gray-100 text-center mb-1">¿Cerrar sesión?</h2>
            <p className="text-xs text-gray-500 text-center mb-5">Tus datos se quedan guardados. Podrás volver a entrar con esta cuenta o con otra.</p>
            <div className="flex gap-2">
              <button onClick={() => setConfirmLogout(false)} className="flex-1 py-3 rounded-xl border border-gray-200 dark:border-gray-700 text-sm font-bold text-gray-500 hover:bg-gray-50 dark:hover:bg-gray-700">Cancelar</button>
              <button onClick={() => { setConfirmLogout(false); supabase.auth.signOut(); }} className="flex-1 py-3 rounded-xl bg-red-500 text-white text-sm font-bold hover:bg-red-600">Cerrar sesión</button>
            </div>
          </div>
        </div>
      )}
      <div className="max-w-md mx-auto">
        <div className="flex items-center gap-3 mb-6">
          {onBack && (<button onClick={onBack} className="w-9 h-9 rounded-xl bg-white dark:bg-gray-800 shadow-sm flex items-center justify-center text-gray-400"><ArrowLeft size={18} /></button>)}
          <h1 className="text-lg text-gray-800 dark:text-gray-100" style={{ fontWeight: 900 }}>Ajustes</h1>
        </div>
        {true ? (
          <>
            {/* Antes era un acordeón con toda la lista, el alta, la edición y el borrado dentro
                de Ajustes. Es la parte más grande de esta pantalla —más que "Gestionar
                pacientes"— así que ahora tiene la suya. */}
            {/* Ojo con el texto: decir "tus datos solo están en este teléfono" era FALSO y encima
                contradecía a la pantalla de cuenta, que promete que ya están guardados. Los datos
                SÍ están en la nube desde el segundo uno; lo que vive solo en el teléfono es la
                LLAVE para llegar a ellos. Por eso se habla de recuperarlos, no de guardarlos.
                Va arriba del todo porque quien tocó "Más tarde" necesita volver aquí sin buscar. */}
            {/* TU CUENTA. La app no decía en ninguna parte que tuvieras una, ni cuál: se buscaba la
                sección de cuenta, no había nada, y de ahí salían dos conclusiones falsas —"ya no
                existe crear cuenta" y "me ofrece eliminar una cuenta que no tengo"—. Las dos veces
                el estado era correcto; lo que faltaba era decirlo.
                ⚠️ NO menciona el plan a propósito. Cuenta y plan son cosas distintas —quién eres y
                qué pagaste— y lo normal en este modelo es tener cuenta y estar en el plan gratis.
                Mezclarlos aquí volvería a sembrar la misma duda. */}
            {cuenta && (
              <div className="w-full px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm flex items-center gap-2 mb-2">
                <UserCheck size={16} className="text-emerald-500 shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-800 dark:text-gray-100" style={{ fontWeight: 800 }}>Tu cuenta</p>
                  <p className="text-[11px] text-gray-400 truncate">
                    {cuenta.email || "Sin correo"}{cuenta.via ? ` · entraste con ${cuenta.via}` : ""}
                  </p>
                </div>
              </div>
            )}
            {sesionAnonima && onCrearCuenta && (
              <button onClick={onCrearCuenta} className="w-full px-4 py-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-sm font-bold text-amber-700 dark:text-amber-400 flex items-center gap-2 mb-2 text-left">
                <Shield size={16} className="shrink-0" />
                <span className="flex-1">Crear mi cuenta
                  {/* "no podrás recuperarlos" no decía QUÉ, y sin antecedente sonaba a amenaza.
                      Se nombra la cosa —los medicamentos— y se dice en positivo: lo que la cuenta
                      te da, no lo que pierdes. */}
                  {/* Nombra el SUJETO. Aquí decía "Sin cuenta viven solo en este teléfono", copiado de la
                      pantalla que abre — y allí funciona porque su título dice "No pierdas tus
                      medicamentos" una línea antes. Aquí encima solo hay "Crear mi cuenta", así que
                      "viven" se quedaba sin antecedente: no se sabía de qué hablaba. */}
                  <span className="block text-[11px] font-medium text-amber-600 dark:text-amber-500">Tus medicamentos viven solo en este teléfono</span>
                </span>
              </button>
            )}
            {/* Quien YA tenía cuenta y reinstaló la app entra como anónimo nuevo. Sin esta
                entrada se quedaba sin ninguna forma de volver a sus datos. */}
            {sesionAnonima && onEntrarConCuenta && (
              <button onClick={onEntrarConCuenta} className="w-full px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-violet-600 flex items-center gap-2 mb-2">
                <LogIn size={16} /> Ya tengo cuenta, entrar
              </button>
            )}
            {/* "Mis medicamentos" y la ficha de emergencia se fueron a la pestaña "Mi salud", que es
                su sitio en el prototipo: Ajustes es para configurar la app, no para consultar la
                salud de nadie. Aquí quedaría duplicado y compitiendo consigo mismo. */}
            {/* La ficha de emergencia. Entrada PROVISIONAL aquí: su sitio del prototipo es la pestaña
                "Mi salud", que todavía no existe (punto A·4). En rojo y no en violeta porque no es
                una opción más de la lista — es la única que se usa el día que algo va mal.
                El aviso de "sin llenar" va en la propia fila: una ficha vacía no sirve de nada y
                nadie va a entrar a comprobar si lo está. */}
            {onManagePacientes && (
              <button onClick={onManagePacientes} className="w-full px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-violet-600 flex items-center gap-2 mb-2">
                <Users size={16} /> Gestionar personas
                {/* El candado también aquí: si la fila se ve igual que las gratis, tocarla y que
                    salte el paywall se siente como una trampa. Con el candado delante, la persona
                    ya sabe a qué entra. */}
                {pacientesBloqueado && <Lock size={13} className="ml-auto text-violet-400" />}
              </button>
            )}
            {/* "Ver reportes" YA NO va aquí: es una pestaña de la barra inferior. Estuvo enterrado
                en Ajustes durante meses —una función de pago que nadie encontraba— y la barra se
                creó justamente para sacarlo. Tenerlo en los dos sitios es la mitad del problema
                que se quiso arreglar. */}
            {SUBSCRIPTIONS_ENABLED && subInfo && (() => {
              const fecha = fmtFecha(subInfo.expirationDate);
              const esPrueba = subInfo.periodType === "TRIAL";
              let estado;
              if (!fecha) estado = subInfo.willRenew ? "Se renueva automáticamente." : "Activa.";
              else if (esPrueba) estado = subInfo.willRenew ? `Termina el ${fecha}. Después se cobra automáticamente.` : `Termina el ${fecha}. No se renovará.`;
              else estado = subInfo.willRenew ? `Se renueva el ${fecha}.` : `Activa hasta el ${fecha}. No se renovará.`;
              return (
                <>
                  <button onClick={() => setSubOpen(o => !o)} className="w-full mt-2 px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-violet-600 flex items-center gap-2">
                    <Sparkles size={16} /> Tu suscripción
                    <ChevronDown size={16} className={`ml-auto transition-transform ${subOpen ? "rotate-180" : ""}`} />
                  </button>
                  {subOpen && (
                    <div className="mt-2 rounded-2xl bg-white dark:bg-gray-800 shadow-sm p-4">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-sm font-bold text-gray-800 dark:text-gray-100">{planNombre(subInfo.productId)}</span>
                        {esPrueba && <span className="text-[10px] font-black text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded-full">Prueba gratis</span>}
                      </div>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{estado}</p>
                      <button onClick={() => manageSubscriptions()} className="w-full mt-3 py-2.5 rounded-xl bg-violet-50 dark:bg-violet-950/40 text-sm font-bold text-violet-600 dark:text-violet-300 flex items-center justify-center gap-2">
                        <Settings size={15} /> Administrar suscripción
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
            {/* Acordeón, como "Mis medicamentos" y "Tu suscripción": con todo desplegado a la vez
                la pantalla se saturaba. Dentro va TODO lo de alertas críticas —encenderlas y su
                volumen— junto, que es donde el usuario lo va a buscar. */}
            <button onClick={() => setAlertsOpen(o => !o)} className="w-full mt-2 px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-violet-600 flex items-center gap-2">
              {/* "Alertas críticas" es el nombre de Apple para una función que en Android no
                  existe con ese nombre. Aquí se llama por lo que hace. */}
              <AlertTriangle size={16} /> {esAndroid() ? "Sonido de los avisos" : "Alertas críticas"}
              <span className={`ml-auto text-xs font-bold ${criticalAlerts ? "text-emerald-500" : "text-gray-400"}`}>
                {criticalAlerts ? "Activadas" : "Desactivadas"}
              </span>
              <ChevronDown size={16} className={`transition-transform ${alertsOpen ? "rotate-180" : ""}`} />
            </button>

            {alertsOpen && (
              <div className="w-full mt-2 py-4 px-4 rounded-2xl bg-white dark:bg-gray-800 shadow-sm">
                <div className="flex items-start gap-3">
                  <div className="flex-1">
                    <p className="text-sm font-bold text-gray-700 dark:text-gray-200">Sonar siempre</p>
                    <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                      {/* "Concentración" es el modo de Apple; en Android no existe. Y prometer el
                          No Molestar en Android sería MENTIRA salvo que el usuario haya concedido
                          el acceso a la política de notificaciones — un permiso aparte que casi
                          nadie da. Lo que sí es cierto siempre en Android es el modo silencio, por
                          el canal de alarma. Se promete solo eso. */}
                      {esAndroid()
                        ? "Los recordatorios suenan aunque el teléfono esté en silencio."
                        : "Los recordatorios suenan aunque el teléfono esté en silencio o en Concentración."}
                    </p>
                  </div>
                  <button
                    onClick={() => onToggleCriticalAlerts(!criticalAlerts)}
                    aria-label="Activar o desactivar alertas críticas"
                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 mt-0.5 ${criticalAlerts ? "bg-violet-500" : "bg-gray-300 dark:bg-gray-600"}`}
                  >
                    <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${criticalAlerts ? "translate-x-5" : ""}`} />
                  </button>
                </div>

                {/* ANDROID (decisión D3): el selector de cuatro niveles NO SE PUEDE implementar
                    aquí. Android no deja fijar el volumen de un aviso por código — lo manda el
                    deslizador del sistema. Y un deslizador que no mueve nada es peor que no
                    tenerlo: la persona cree que lo bajó, le suena igual de fuerte, y concluye que
                    la app está rota.
                    A cambio: una línea que dice la verdad y un botón que la lleva donde sí puede
                    cambiarlo. En iOS el selector se queda — ahí sí funciona, y ya está publicado.
                    Y la línea tiene que nombrar el volumen de ALARMA, no "los botones": sin nada
                    sonando, los botones mueven el de llamadas o el multimedia. El 2026-11-22 el
                    A06 tenía la alarma en 1/15 y los avisos sonaban 28 s sin que se oyeran. */}
                {criticalAlerts && esAndroid() && (
                  <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-700 flex items-center gap-3">
                    <div className="flex-1">
                      <p className="text-sm font-bold text-gray-700 dark:text-gray-200 mb-0.5">Volumen</p>
                      <p className="text-xs text-gray-400 dark:text-gray-500">
                        Lo manda el volumen de alarma del teléfono
                      </p>
                    </div>
                    <button onClick={abrirAjustesDeSonido}
                      className="shrink-0 text-xs font-bold text-violet-600 dark:text-violet-300 border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-3.5 py-2 rounded-xl">
                      Abrir
                    </button>
                  </div>
                )}

                {criticalAlerts && !esAndroid() && (
                  <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-700">
                    <p className="text-sm font-bold text-gray-700 dark:text-gray-200 mb-0.5">Volumen</p>
                    <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">
                      Toca un nivel para escucharlo. Si los escuchas poco —sobre todo en el Apple Watch— súbelo.
                    </p>
                    <div className="grid grid-cols-4 gap-1.5">
                      {VOLUMENES.map(v => (
                        <button
                          key={v.id}
                          onClick={() => { onChangeCriticalVolume(v.id); escuchar(v.valor); }}
                          aria-pressed={criticalVolume === v.id}
                          className={`py-2 rounded-xl text-xs font-bold border transition-all ${
                            criticalVolume === v.id
                              ? "bg-violet-500 border-violet-500 text-white"
                              : "bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-300"
                          }`}
                        >
                          {v.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-gray-400 mt-2">
                      {VOLUMENES.find(v => v.id === criticalVolume)?.ayuda}
                    </p>
                    {audioMsg && (
                      <p className="text-xs text-amber-600 dark:text-amber-400 mt-2 leading-relaxed">{audioMsg}</p>
                    )}
                    {/* Honestidad: la prueba suena por el canal de multimedia, no por el de alertas.
                        Sirve para comparar niveles entre sí, no para demostrar el modo silencio — y
                        de hecho la prueba SÍ se calla con el interruptor de silencio, al revés que el
                        recordatorio real. Sin avisarlo, quien tenga el teléfono en silencio no oye
                        nada y da por hecho que está roto. */}
                    <p className="text-xs text-gray-400 mt-2 leading-relaxed">
                      Esta prueba sirve para comparar los niveles entre sí. Si no escuchas nada,
                      revisa que el teléfono no esté en silencio. El recordatorio real sí suena
                      aunque lo esté.
                    </p>
                  </div>
                )}
              </div>
            )}

            <button onClick={() => openDoc("soporte")} className="w-full mt-2 px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-violet-600 flex items-center gap-2">
              <HelpCircle size={16} /> Ayuda y soporte
            </button>
            {/* LA PUERTA DE VUELTA, que faltaba. Sin ella, una vez concedidos los permisos la
                pantalla no se podía volver a abrir NUNCA: el aviso del inicio solo sale cuando algo
                falta. Y Android revoca permisos de apps que llevan meses sin usarse, que es justo
                el perfil de quien tiene esto instalado "por si acaso". */}
            {esAndroid() && (
              <button onClick={onRevisarPermisos} className="w-full mt-2 px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-violet-600 flex items-center gap-2">
                <Bell size={16} /> Revisar permisos de aviso
              </button>
            )}
            <button onClick={() => window.open(`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Sugerencia — Mi Pastillero")}`, "_system")} className="w-full mt-2 px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-violet-600 flex items-center gap-2">
              <MessageSquare size={16} /> Enviar una sugerencia
            </button>
            <button onClick={() => openDoc("privacidad")} className="w-full mt-2 px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-violet-600 flex items-center gap-2">
              <Shield size={16} /> Política de privacidad
            </button>
            {bioEnabled && (
              <button onClick={onDisableBio} className="w-full mt-2 px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-gray-600 dark:text-gray-300 flex items-center gap-2">
                <Lock size={16} /> Desactivar {nombreBiometria()}
              </button>
            )}
            {/* CERRAR SESIÓN vivía en la esquina del home, y ahí era la acción más prominente de la
                pantalla que se usa a diario siendo la que menos veces se toca. Su sitio es este.
                Y dice "o usar otra cuenta" porque no había ninguna pista de que este fuera el
                camino para cambiarse de cuenta: quien entró con la cuenta equivocada solo veía
                "Eliminar cuenta" como salida, que es lo contrario de lo que quiere.
                ⚠️ Con sesión anónima NO se ofrece, y no es por orden: ahí "cerrar sesión" no te
                devuelve a ningún login, tira todo lo capturado sin ninguna forma de volver. Quien
                está en esa situación ya tiene las dos puertas correctas arriba —crear cuenta y
                "ya tengo cuenta, entrar"—, que es exactamente lo que necesita. */}
            {!sesionAnonima && (
              <button onClick={() => setConfirmLogout(true)} className="w-full mt-2 px-4 py-3 rounded-2xl bg-white dark:bg-gray-800 shadow-sm text-sm font-bold text-gray-600 dark:text-gray-300 flex items-center gap-2">
                <LogOut size={16} /> Cerrar sesión o usar otra cuenta
              </button>
            )}
            {/* Sin cuenta no se puede "eliminar una cuenta": lo que se borra son los datos. Decir
                "eliminar cuenta" a quien no ha creado ninguna se lee como un error de la app —
                comprobado en device. La acción es la misma; lo que cambia es no mentir sobre ella. */}
            <button onClick={() => { setDelError(null); setConfirmDelete(true); }} className="w-full mt-6 px-4 py-3 rounded-2xl text-sm font-bold text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 flex items-center gap-2 transition-all">
              <Trash2 size={16} /> {cuenta ? "Eliminar cuenta" : "Borrar mis datos"}
            </button>
            <p className="text-center text-xs text-gray-400 mt-6">
              Versión {APP_VERSION}
              {/* Solo aparece cuando la compilación NO apunta a producción. En la tienda esto
                  está vacío; si alguna vez se ve, es que se publicó apuntando a dev. */}
              {ENTORNO_LABEL && (
                <span className="ml-2 px-1.5 py-0.5 rounded font-bold bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400">
                  {ENTORNO_LABEL}
                </span>
              )}
            </p>
          </>
        ) : (
          <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-sm p-5">
            <h2 className="text-base font-bold text-gray-800 dark:text-gray-100 mb-4">{editing ? "Editar medicamento" : "Nuevo medicamento"}</h2>
            <PillForm pill={editing} existentes={pills || []} medicos={medicos} resolverMedico={resolverMedico} onSave={editing ? editPill : addPill} onCancel={() => { setShowForm(false); setEditing(null); }} />
          </div>
        )}
      </div>

      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => !deleting && setConfirmDelete(false)}>
          <div className="bg-white dark:bg-gray-800 rounded-3xl p-6 max-w-sm w-full shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="w-12 h-12 rounded-2xl bg-red-100 dark:bg-red-950/40 flex items-center justify-center mx-auto mb-4">
              <AlertTriangle className="text-red-500" size={24} />
            </div>
            <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100 text-center mb-2">¿Eliminar tu cuenta?</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 text-center mb-1">Se borrarán <strong>permanentemente</strong> todas las personas que cuidas, sus medicamentos y su historial de dosis.</p>
            <p className="text-sm text-gray-500 dark:text-gray-400 text-center mb-3">Esta acción <strong>no se puede deshacer.</strong></p>
            <p className="text-xs text-gray-400 dark:text-gray-500 text-center mb-4">¿Solo quieres quitar a una persona? Usa <strong>Gestionar personas</strong>. Esto elimina tu cuenta completa.</p>
            {delError && <p className="text-xs text-red-500 text-center mb-3">{delError}</p>}
            <div className="flex flex-col gap-2">
              <button disabled={deleting} onClick={handleDeleteAccount} className="w-full py-3 rounded-xl bg-red-500 text-white text-sm font-bold hover:bg-red-600 disabled:opacity-60 flex items-center justify-center gap-2">
                {deleting ? "Eliminando…" : <><Trash2 size={16} /> Sí, eliminar mi cuenta</>}
              </button>
              <button disabled={deleting} onClick={() => setConfirmDelete(false)} className="w-full py-3 rounded-xl border border-gray-200 dark:border-gray-700 text-sm font-bold text-gray-500 disabled:opacity-60">Cancelar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
