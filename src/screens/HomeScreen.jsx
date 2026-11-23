import { Settings, X, Plus, PackageOpen, ChevronDown, ChevronLeft, ChevronRight, ArrowRight, Bell, BellRing, VolumeX, Fingerprint, Lock, Shield, BarChart3 } from 'lucide-react';
import { getColor } from "../domain/catalogs";
import {
  DAYS_ES, MONTHS_ES, getDaysInMonth, getFirstDay,
  fmtDate, fmtTime, fmt12h, formatTimingDiff, getTimingInfo,
} from "../domain/dates";
import { getHoras, isPillDueOnDay, proximaDosis, confirmacionRecordatorio, estaSuspendido } from "../domain/schedule";
import { diaVisible, TEXTO_CORTE, FUNCIONES, DIAS_HISTORIAL_GRATIS as DIAS_GRATIS } from "../domain/plan";
import { doseLabel } from "../domain/dosage";
import { participioFPara, capitalizar } from "../domain/medTypes";
import { claveMarca, pospuestaVisible } from "../domain/posponer";
import { registerBiometric } from "../lib/biometrics";
import { ajustarVolumenAlarma } from "../lib/permisos";
import DoseConfirmModal from "../components/DoseConfirmModal";
import GroupDoseModal from "../components/GroupDoseModal";
import { nombreBiometria } from "../lib/biometrics";

// La pantalla principal: el día de hoy por bloques horarios y la vista de mes.
// Solo pinta y delega: todo el estado y las acciones viven en App y llegan por props.
// Los cálculos derivados (bloques, conteos, estado de cada día) sí se hacen aquí,
// porque son función pura de `pills` y `records` y no tienen por qué subir.

export default function HomeScreen({
  // estado
  session, bioEnabled, bioDisponible, pacientes, pacienteActivoId, showPacienteSelector, pills, screen,
  year, month, records, loading, selectedDay, toast, view, collapsedBlocks,
  groupModal, confirmDose, notifPermission, confirmacion, onCerrarConfirmacion, permisosIncompletos, alarmaBaja, onRevisarPermisos,
  pospuestas, onPospuesta, cajas = {}, onRecontar,
  hasPremium, modeloSinMuros, onPedirPremium, sesionAnonima, onCrearCuenta, volviendoDePago, onEditarPill,
  // setters
  setBioEnabled, setShowPacienteSelector, setScreen, abrir, setRecords, setSelectedDay,
  setCollapsedBlocks, setGroupModal, setConfirmDose,
  // acciones
  requestNotifPermission, openNotifSettings, setPacienteActivoId, cacheRecords, loadRecords,
  showToast, recordDose, clearDose, snoozeDose, markBlockDoses, prevMonth, nextMonth, goToday,
}) {
  const today = new Date();
  const todayStr = fmtDate(today.getFullYear(), today.getMonth(), today.getDate());

  const daysInMonth = getDaysInMonth(year, month);
  const firstDay = getFirstDay(year, month);
  const days = [...Array(firstDay).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  const getPillCount = (dayStr) => { const d = records[dayStr]; return d ? Object.values(d).filter(v => v?.tomado).length : 0; };
  const getDayStatus = (dayStr) => {
    const duePills = pills?.filter(p => isPillDueOnDay(p, dayStr)) || [];
    const totalDoses = duePills.reduce((sum, p) => sum + Math.max(1, getHoras(p.hora_toma, p.frecuencia).length), 0);
    if (totalDoses === 0) return "empty"; // no había medicamentos ese día
    const c = getPillCount(dayStr);
    if (c >= totalDoses) return "complete";
    if (c > 0) return "partial";
    return "none";
  };

  const todayData = records[todayStr] || {};
  const todayPills = pills?.filter(p => isPillDueOnDay(p, todayStr)) || [];
  // Las de madrugada van al FINAL del día, no al principio: a la una de la mañana uno sigue en
  // "hoy". Es el mismo criterio con el que se ordenan los bloques de horas de abajo, y por eso la
  // función se define aquí arriba — la usan las dos.
  const sortTime = t => { const [h, m] = t.split(":").map(Number); return h < 6 ? (h + 24) * 60 + m : h * 60 + m; };
  // ⚠️ ORDENADO POR HORA, y no es cosmético. Sin el sort esto salía en el orden de los
  // MEDICAMENTOS, así que la barra de progreso y la lista de abajo contaban el día en dos órdenes
  // distintos. Reportado por una usuaria: "las gotas son en la noche y aparecen casi al inicio, por
  // eso como que no le entiendo". Una barra que dice ser el progreso del día tiene que leerse de
  // izquierda a derecha como pasa el día.
  // El sort es estable, así que dos dosis a la misma hora conservan el orden del medicamento —el
  // mismo que se ve dentro de cada bloque de abajo.
  const todayDoses = todayPills.flatMap(pill => {
    const hs = getHoras(pill.hora_toma, pill.frecuencia);
    return (hs.length ? hs : ["00:00"]).map(h => ({ pill, scheduledTime: h, key: `${pill.id}_${h}` }));
  }).sort((a, b) => sortTime(a.scheduledTime) - sortTime(b.scheduledTime));
  const todayTaken = todayDoses.filter(d => todayData[d.key]?.tomado).length;
  const todayPending = todayDoses.filter(d => !todayData[d.key]).length; // sin registro (ni tomada ni omitida)
  const todayTotal = todayDoses.length;
  const dosesByTime = todayDoses.reduce((acc, d) => {
    (acc[d.scheduledTime] = acc[d.scheduledTime] || []).push(d);
    return acc;
  }, {});
  const timeSlots = Object.keys(dosesByTime).sort((a, b) => sortTime(a) - sortTime(b));
  // Con el plan gratis las estadísticas se calculan SOLO sobre los días visibles. Contarlas sobre
  // el mes entero regalaría por la puerta de atrás justo lo que se está vendiendo —el cumplimiento
  // del periodo completo— y encima no cuadraría con un calendario donde la mitad está velada.
  const soloGratis = modeloSinMuros && !hasPremium;
  const diasContados = Object.keys(records).filter(k => !soloGratis || diaVisible(k, todayStr, hasPremium));
  const monthComplete = diasContados.filter(k => getDayStatus(k) === "complete").length;
  const baseCumplimiento = soloGratis
    ? Math.min(DIAS_GRATIS, today.getDate())
    : Math.min(today.getDate(), daysInMonth);

  // Los que hay que surtir. Un suspendido no consume, así que su cuenta está congelada y no avisa.
  const porAcabarse = (pills || [])
    .filter(p => !estaSuspendido(p) && cajas[p.id]?.avisa)
    .map(p => ({ pill: p, caja: cajas[p.id] }));

  const pacienteActivo = pacientes.find(p => p.id === pacienteActivoId);

  return (
    <div style={{ fontFamily: "'Nunito', sans-serif", paddingTop: 'max(calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 16px), 60px)' }} className="min-h-screen bg-gradient-to-br from-slate-50 via-gray-50 to-stone-100 dark:from-gray-900 dark:via-gray-900 dark:to-gray-950">
      {toast && <div className="fixed left-1/2 -translate-x-1/2 z-50 bg-gray-900 dark:bg-gray-700 text-white dark:text-gray-100 px-5 py-3 rounded-2xl text-sm font-bold shadow-xl" style={{ animation: "slideDown 0.3s ease", top: "calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 12px)" }}>{toast}</div>}

      <div className="max-w-md mx-auto px-4 pb-6">
        {/* TODO ESTO ES DE HOY, y por eso se pinta SOLO en Hoy: el encabezado con la persona, los
            avisos de Face ID y de recordatorios, y el progreso del día. Antes se pintaba también en
            el historial —las dos vistas comparten este componente— y esa pantalla arrastraba cuatro
            bloques que no hablaban de ella. Dicho en device: "al entrar a mi historial se sigue
            viendo la barra de progreso de hoy y las pastillas del día, y eso no tiene nada que ver
            con historial". Tenía razón: no era una pantalla, era Hoy con el calendario en medio. */}
        {view === "calendar" ? (
          <div className="flex items-center gap-3 mb-4">
            <button onClick={() => abrir("salud")} aria-label="Volver"
              className="w-9 h-9 rounded-xl bg-white/70 dark:bg-gray-800/70 flex items-center justify-center text-gray-400 shrink-0">
              <ChevronLeft size={18} />
            </button>
            <div>
              <h1 className="text-lg text-gray-800 dark:text-gray-100 leading-tight" style={{ fontWeight: 900 }}>Mi historial</h1>
              <p className="text-xs text-gray-400">{soloGratis ? `Tus últimos ${DIAS_GRATIS} días` : "Todos tus días"}</p>
            </div>
          </div>
        ) : (<>
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2.5">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center text-xl shadow-lg shadow-violet-200 dark:shadow-none">💊</div>
            <div>
              <h1 className="text-lg text-gray-800 dark:text-gray-100 leading-tight" style={{ fontWeight: 900 }}>Mi Pastillero</h1>
              {pacienteActivo && (
                <button
                  // Tercera puerta del paywall: el avatar. Es el selector de paciente que ya
                  // existía, ahora con candado — cero navegación nueva que aprender. Quien
                  // administra los medicamentos de su madre se reconoce aquí, y suele ser quien
                  // tiene la tarjeta.
                  onClick={() => soloGratis ? onPedirPremium(FUNCIONES.MULTIPACIENTE) : setShowPacienteSelector(true)}
                  className="flex items-center gap-1 text-xs font-bold text-violet-600 hover:text-violet-700 mt-0.5"
                >
                  <span className="text-sm">{pacienteActivo.emoji}</span>
                  <span>{pacienteActivo.nombre}</span>
                  {/* La flecha va SIEMPRE, no solo con más de un paciente. Con uno solo el avatar
                      parecía una etiqueta y no un botón, así que quien pagaba por multipaciente no
                      descubría nunca que se abre desde ahí — y "Gestionar personas" vive dentro
                      de ese selector. Un afordance de 12 px ahorra el manual entero. */}
                  {soloGratis
                    ? <Lock size={10} className="text-violet-400" />
                    : <ChevronDown size={12} className="text-gray-400" />}
                </button>
              )}
            </div>
          </div>
          {/* El interruptor Hoy/Mes y el engrane se fueron a la barra de pestañas: eran dos
              controles pequeños en una esquina, y el calendario en particular casi no se
              descubría.
              Esta esquina la ocupaba CERRAR SESIÓN, que se fue a Ajustes: era la acción más
              prominente de la pantalla que se usa a diario, y es la que menos veces se toca.
              En su sitio va agregar medicamento, por un fallo visto con una usuaria nueva: con
              cuatro medicamentos el botón del fondo queda debajo del pliegue, así que le pedimos
              que agregara uno y no encontró por dónde. La entrada de abajo se queda —enseña, y
              está validada—; esta existe para que la acción esté SIEMPRE a la vista.
              ⚠️ Es una desviación del prototipo, que no tiene "+" en la cabecera. Consciente. */}
          <div className="flex items-center gap-2">
            <button onClick={() => abrir("addmed")} title="Agregar medicamento" aria-label="Agregar medicamento" className="w-11 h-11 rounded-2xl bg-violet-100 dark:bg-violet-900/40 text-violet-600 dark:text-violet-300 flex items-center justify-center hover:bg-violet-200 dark:hover:bg-violet-900/60 active:scale-95 cursor-pointer transition-all">
              {/* 44×44: es el mínimo que pide Apple para un objetivo táctil, y el primero salió a
                  36. El trazo va a 2.5 porque a este tamaño el "+" por defecto se ve alambrado.
                  Mide lo mismo que el cuadro del logo del otro extremo, así que la cabecera queda
                  equilibrada en vez de con un botón de juguete en la esquina. */}
              <Plus size={22} strokeWidth={2.5} />
            </button>
          </div>
        </div>

        {/* El ofrecimiento de Face ID se calla mientras está la confirmación del primer
            medicamento. Ese momento existe para CUMPLIR la promesa de la app antes de pedir
            nada a cambio, y "activa Face ID" es justamente pedir algo. Vuelve en cuanto la
            persona cierra el aviso o entra de nuevo. */}
        {bioDisponible && !bioEnabled && !confirmacion && (
          <button onClick={async () => {
            try {
              await registerBiometric(session.user.id, session.user.email);
              setBioEnabled(true);
              showToast(`${nombreBiometria()} activado ✓`);
            } catch (e) {
              if (e.name !== "NotAllowedError") showToast(`No se pudo activar ${nombreBiometria()}`);
            }
          }} className="w-full flex items-center gap-3 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 rounded-2xl px-4 py-3 mb-4 text-left cursor-pointer">
            <Fingerprint className="text-indigo-500" size={22} />
            <div className="flex-1">
              <p className="text-sm font-bold text-indigo-700">Activar {nombreBiometria()}</p>
              <p className="text-xs text-indigo-400">Desbloquea la app con biometría al abrirla</p>
            </div>
            <ArrowRight className="text-indigo-400" size={16} />
          </button>
        )}

        {/* Confirmación del primer minuto (pantalla a3 del prototipo). Es la promesa de la app
            cumplida ANTES de pedir nada a cambio: la persona acaba de dar de alta su primer
            medicamento y lo primero que ve es que el recordatorio quedó puesto, con hora.
            Solo aparece si el permiso se concedió de verdad — prometerlo sin él sería mentir. */}
        {/* PAGÓ Y NO TIENE CUENTA: el caso con dinero en juego. Si pierde el teléfono o borra la
            app, sus datos se quedan sin llave — el token de este teléfono era la única. Y no puede
            depender de que encuentre Ajustes.
            No se puede cerrar a propósito: desaparece sola en cuanto crea la cuenta.
            ⚠️ Aquí decía que "Restaurar compras le devuelve la suscripción" como si fuera seguro.
            Ya no se puede afirmar: RevenueCat identifica al usuario con el id de Supabase, que en
            este modelo cambia en cada instalación (punto 14 del roadmap). Restaurar SIGUE sin
            probarse en device, así que el aviso no promete nada sobre la suscripción y habla solo
            de lo que sí es seguro: los medicamentos. */}
        {sesionAnonima && hasPremium && onCrearCuenta && (
          <button onClick={onCrearCuenta}
            className="w-full flex items-start gap-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl px-4 py-3 mb-4 text-left">
            <Shield className="text-amber-500 shrink-0 mt-0.5" size={22} />
            <div className="flex-1">
              {/* Dos situaciones distintas detrás del mismo aviso, y confundirlas se vio en device.
                  Decía "Asegura tu suscripción" y daba a entender que se puede perder el dinero
                  pagado. Es FALSO y es lo peor que puede sugerir un aviso a quien acaba de pagar:
                  la suscripción va atada al Apple ID y "Restaurar compras" la devuelve siempre.
                  Lo que de verdad está en riesgo son los DATOS, porque su única llave es este
                  teléfono. El aviso nombra eso.

                  Y `volviendoDePago` separa a QUIEN VUELVE. A esa persona el rescate silencioso le
                  acaba de devolver el premium en una instalación nueva, así que "Termina de crear
                  tu cuenta" es la puerta equivocada —ya tiene una— y "tus medicamentos viven solo
                  en este teléfono" describe el medicamento que acaba de teclear cuando lo que está
                  pensando es "¿dónde están los míos?". Dicho en device: "me abrió la versión
                  premium sin recuperar la cuenta".

                  Se puede mandar a la MISMA pantalla sin riesgo de prometer una puerta que no
                  exista: "Continuar con Apple" vincula si la identidad es nueva y ENTRA si ya
                  existe (ver vincularConToken en lib/anonAuth.js), así que sirve igual a quien
                  tenía cuenta y a quien pagó siendo invitado y nunca la creó. */}
              {volviendoDePago ? (
                <>
                  <p className="text-sm font-bold text-amber-700 dark:text-amber-400">Entra a tu cuenta</p>
                  <p className="text-xs text-amber-600 dark:text-amber-500">Tu suscripción volvió, pero tus medicamentos no.</p>
                </>
              ) : (
                <>
                  <p className="text-sm font-bold text-amber-700 dark:text-amber-400">Termina de crear tu cuenta</p>
                  <p className="text-xs text-amber-600 dark:text-amber-500">Tus medicamentos viven solo en este teléfono.</p>
                </>
              )}
            </div>
            <ArrowRight className="text-amber-400 shrink-0 mt-1" size={16} />
          </button>
        )}

        {/* El texto se calcula AQUÍ, sobre los medicamentos actuales, no cuando se dio de alta:
            si después se agrega otro que toca antes, esto lo refleja en vez de seguir anunciando
            el de la primera vez. */}
        {confirmacion && (() => {
          const prox = proximaDosis(pills || []);
          if (!prox) return null;
          return (
          <div className="w-full flex items-start gap-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-2xl px-4 py-3 mb-4">
            <BellRing className="text-emerald-500 shrink-0 mt-0.5" size={22} />
            <div className="flex-1">
              <p className="text-sm font-bold text-emerald-700 dark:text-emerald-400">Recordatorio activado</p>
              <p className="text-xs text-emerald-600 dark:text-emerald-500">{confirmacionRecordatorio((pills || []).length, prox.at)}</p>
            </div>
            <button onClick={onCerrarConfirmacion} aria-label="Cerrar aviso"
              className="text-emerald-400 hover:text-emerald-600 shrink-0"><X size={16} /></button>
          </div>
          );
        })()}

        {/* ANDROID: aquí el permiso de notificaciones no basta. Aunque esté concedido, si el
            sistema puede apagar la app los avisos no llegan — y eso es lo que el usuario nota.
            Por eso en Android este aviso lo gobierna el estado COMPLETO de permisos y sustituye al
            de iOS, que solo mira las notificaciones.
            El texto habla del riesgo ("pueden no llegar") y no de la tarea ("activa los permisos"):
            a quien usa esto le importa quedarse sin su aviso, no completar un trámite. */}
        {permisosIncompletos ? (
          <button
            onClick={onRevisarPermisos}
            className="w-full flex items-center gap-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl px-4 py-3 mb-4 text-left"
          >
            <Bell className="text-amber-500" size={22} />
            <div className="flex-1">
              <p className="text-sm font-bold text-amber-700 dark:text-amber-500">Tus avisos pueden no llegar</p>
              <p className="text-xs text-amber-500 dark:text-amber-600">Falta un permiso · toca para arreglarlo</p>
            </div>
            <ArrowRight className="text-amber-400" size={16} />
          </button>
        ) : notifPermission !== "granted" && (
          notifPermission === "denied" ? (
            <button
              onClick={openNotifSettings}
              className="w-full flex items-center gap-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl px-4 py-3 mb-4 text-left"
            >
              <Bell className="text-amber-500" size={22} />
              <div className="flex-1">
                <p className="text-sm font-bold text-amber-700 dark:text-amber-500">Recordatorios apagados</p>
                <p className="text-xs text-amber-500 dark:text-amber-600">Actívalos en Ajustes de iOS para recibir tus avisos de medicamentos</p>
              </div>
              <ArrowRight className="text-amber-400" size={16} />
            </button>
          ) : (
            <button
              onClick={requestNotifPermission}
              className="w-full flex items-center gap-3 bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 rounded-2xl px-4 py-3 mb-4 text-left"
            >
              <Bell className="text-violet-500" size={22} />
              <div className="flex-1">
                <p className="text-sm font-bold text-violet-700">Activar recordatorios</p>
                <p className="text-xs text-violet-400">Toca aquí para recibir avisos a la hora de cada medicamento</p>
              </div>
              <ArrowRight className="text-violet-400" size={16} />
            </button>
          )
        )}

        {/* ANDROID: el aviso sale, pero si el volumen de ALARMA está al mínimo no se oye. Pasó en
            el A06 el 2026-11-22 (1 de 15) y parecía un fallo de la app. En iOS no existe: las
            Alertas Críticas llevan su propio volumen. El toque enseña el deslizador de alarma del
            sistema —lo mueve la persona, no la app— y la banda se va sola al subirlo. */}
        {alarmaBaja && (
          <button
            onClick={ajustarVolumenAlarma}
            className="w-full flex items-center gap-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl px-4 py-3 mb-4 text-left"
          >
            <VolumeX className="text-amber-500" size={22} />
            <div className="flex-1">
              <p className="text-sm font-bold text-amber-700 dark:text-amber-500">Tus recordatorios casi no se oyen</p>
              <p className="text-xs text-amber-500 dark:text-amber-600">El volumen de alarma está muy bajo · toca para subirlo</p>
            </div>
            <ArrowRight className="text-amber-400" size={16} />
          </button>
        )}

        {/* SE TE ESTÁ ACABANDO. Va en Hoy porque es la única pantalla que se abre a diario: una
            alarma tiene que salir al paso sin que nadie la busque. El número en sí vive en "Mis
            medicamentos", que es donde se va a consultarlo cuando se piensa en surtir.
            Solo sale si hay algo que surtir; cuando no, no hay banda. Y solo lo ve quien pidió el
            aviso: quien dejó la caja en blanco no tiene nada que avisar. */}
        {porAcabarse.length > 0 && (
          // Con UNO solo se va directo a recontar ese: la banda ya lo nombra, así que pasar por la
          // lista es hacer buscar otra vez lo que la propia banda acaba de decir. Con varios sí se
          // va a la lista, porque ahí hay que elegir.
          <button onClick={() => (porAcabarse.length === 1 && onRecontar)
            ? onRecontar(porAcabarse[0].pill)
            : abrir("medicamentos")}
            className="w-full flex items-center gap-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-2xl p-3.5 mb-4 text-left active:scale-[0.99] transition-all">
            <div className="w-9 h-9 rounded-xl bg-amber-200 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0">
              <PackageOpen size={18} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-amber-800 dark:text-amber-300 truncate">
                {/* El nombre va PRIMERO y sin artículo. Decía "Se te acaba el Metformina", y no hay
                    forma de saber el género de un nombre de medicamento: "el Losartán" y "la
                    Metformina" conviven en la misma lista. Cualquier artículo fijo se equivoca la
                    mitad de las veces. De paso el nombre queda al principio, que es lo que se lee
                    de un vistazo. */}
                {porAcabarse.length === 1 ? `${porAcabarse[0].pill.nombre} se está acabando` : `Se te acaban ${porAcabarse.length} medicamentos`}
              </p>
              <p className="text-xs font-medium text-amber-700 dark:text-amber-400 truncate">
                {porAcabarse.length === 1
                  ? (porAcabarse[0].caja.quedan > 0
                      ? `Te ${porAcabarse[0].caja.quedan === 1 ? "queda" : "quedan"} ${porAcabarse[0].caja.quedan} · para ${porAcabarse[0].caja.dias} ${porAcabarse[0].caja.dias === 1 ? "día" : "días"}`
                      : "Ya no te queda ninguna")
                  : porAcabarse.map(x => x.pill.nombre).join(" · ")}
              </p>
            </div>
            <ArrowRight size={16} className="text-amber-500 shrink-0" />
          </button>
        )}

        <div className="bg-white dark:bg-gray-800 rounded-2xl p-4 shadow-sm mb-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-gray-500">Progreso de hoy</span>
            <span className="text-xs text-gray-800 dark:text-gray-100" style={{ fontWeight: 900 }}>{todayTaken}/{todayTotal}</span>
          </div>
          <div className="h-3 bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden flex gap-0.5">
            {todayDoses.map(d => { const c = getColor(d.pill.color); const rec = todayData[d.key]; return <div key={d.key} className={`flex-1 rounded-full transition-all duration-500 ${rec?.tomado ? c.accent : rec?.tomado === false ? "bg-red-300 dark:bg-red-500/60" : "bg-gray-200 dark:bg-gray-600"}`} />; })}
          </div>
          <div className="flex justify-between mt-2">
            {todayDoses.map(d => (
              <div key={d.key} className={`flex items-center gap-1 text-xs ${todayData[d.key] ? "opacity-100" : "opacity-30"} ${todayData[d.key]?.tomado === false ? "line-through" : ""}`}>
                <span>{d.pill.emoji}</span>
                <span className="hidden sm:inline font-medium text-gray-500">{d.scheduledTime}</span>
              </div>
            ))}
          </div>
        </div>
        </>)}

        {view === "today" ? (
          <div style={{ animation: "fadeIn 0.3s ease" }}>
            {timeSlots.length === 0 && (
              <div className="w-full bg-gray-50 border-2 border-gray-100 dark:border-gray-700 text-gray-400 font-bold py-4 rounded-2xl text-center text-sm">
                No hay medicamentos para hoy
              </div>
            )}
            {timeSlots.map(timeSlot => {
              const doses = dosesByTime[timeSlot];
              const allTaken = doses.every(d => todayData[d.key]?.tomado);
              const blockPending = doses.filter(d => !todayData[d.key]).length;
              const collapsed = !!collapsedBlocks[timeSlot];
              return (
                <div key={timeSlot} className="mb-4">
                  <div className="flex items-center justify-between mb-2 px-1">
                    <button onClick={() => setCollapsedBlocks(prev => ({ ...prev, [timeSlot]: !prev[timeSlot] }))} className="flex items-center gap-2 cursor-pointer">
                      <span className="text-xs text-gray-400">{collapsed ? "▸" : "▾"}</span>
                      <span className="text-sm font-bold text-gray-500">⏰ {fmt12h(timeSlot)}</span>
                    </button>
                    {allTaken
                      ? <span className="text-xs font-bold text-emerald-500">✓ Listo</span>
                      : blockPending > 1
                        ? <button onClick={() => markBlockDoses(timeSlot)} className="text-xs font-bold text-violet-600 bg-violet-50 px-3 py-1 rounded-lg cursor-pointer active:scale-95 transition-all">Marcar todas</button>
                        : null
                    }
                  </div>
                  {!collapsed && (
                    <div className="space-y-2">
                      {doses.map(dose => {
                        const rec = todayData[dose.key];
                        const taken = rec?.tomado === true;
                        const skipped = rec?.tomado === false;
                        // Pospuesta: ni tomada ni omitida, solo aplazada. Es el único de los
                        // cuatro estados que caduca solo, así que se recalcula contra el reloj en
                        // cada pintada en vez de guardarse.
                        const marcaPosp = pospuestas?.[claveMarca(todayStr, dose.key)];
                        const pospuesta = pospuestaVisible(rec, marcaPosp, Date.now());
                        const c = getColor(dose.pill.color);
                        const timing = taken ? getTimingInfo(dose.scheduledTime, rec.time) : null;
                        return (
                          <button key={dose.key} onClick={() => { const d = new Date(); setConfirmDose({ pill: dose.pill, scheduledTime: dose.scheduledTime, dateStr: fmtDate(d.getFullYear(), d.getMonth(), d.getDate()) }); }}
                            className={`w-full flex items-center gap-4 p-4 rounded-2xl transition-all cursor-pointer active:scale-[0.98] ${taken ? `${c.bg} ring-2 ${c.ring}` : skipped ? "bg-red-50 dark:bg-red-950/30 ring-2 ring-red-200 dark:ring-red-900/40" : pospuesta ? "bg-violet-50/70 dark:bg-violet-950/20 ring-2 ring-violet-200 dark:ring-violet-900/40" : "bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 shadow-sm"}`}>
                            <span className={`text-3xl ${skipped ? "opacity-40" : ""}`}>{dose.pill.emoji}</span>
                            <div className="flex-1 text-left">
                              <p className={`font-bold ${taken ? c.text : skipped ? "text-red-600 dark:text-red-300" : "text-gray-800 dark:text-gray-100"}`}>{dose.pill.nombre}</p>
                              <p className="text-xs text-gray-400 mt-0.5">
                                {taken
                                  ? <>Programada {dose.scheduledTime} · {capitalizar(participioFPara(dose.pill))} {fmtTime(rec.time)}</>
                                  : skipped
                                    ? <>No {participioFPara(dose.pill)} · {dose.scheduledTime}</>
                                    : `${doseLabel(dose.pill, dose.scheduledTime) ? doseLabel(dose.pill, dose.scheduledTime) + " · " : ""}${dose.scheduledTime}`}
                              </p>
                              {/* Antes decía "sin sincronizar", que es lenguaje de programador y en una
                                  app de medicación se lee como "algo falló, tu dosis no quedó
                                  registrada" — justo la duda que NO queremos sembrar. El dato
                                  tranquilizador es que sí quedó guardada; que aún no haya subido a la
                                  nube es un detalle técnico que al usuario no le cambia nada.
                                  Dos cosas distintas pueden estar sin subir, y las dos importan igual al
                                  usuario: el ALTA del medicamento (`pill._pending`) y la MARCA de esta
                                  dosis (`rec.pending`, que se pone al fallar la escritura sin red).
                                  Faltaba la segunda: marcar una dosis en avión no mostraba nada, así que
                                  no había forma de saber que aún no estaba en el servidor. */}
                              {(dose.pill._pending || rec?.pending) && (
                                <span className="inline-block mt-1 text-xs font-bold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-300">✓ Guardado en el teléfono</span>
                              )}
                              {pospuesta && (
                                <span className="inline-block mt-1 text-xs font-bold px-2 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300">
                                  ⏰ Pospuesta hasta {marcaPosp.hora}
                                </span>
                              )}
                              {timing && (
                                <span className={`inline-block mt-1 text-xs font-bold px-2 py-0.5 rounded-full ${
                                  timing.kind === 'on-time' ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
                                  : timing.kind === 'late' ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'
                                  : 'bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300'
                                }`}>
                                  {timing.kind === 'on-time' ? '✓ A tiempo'
                                    : timing.kind === 'late' ? `⏰ ${formatTimingDiff(timing.diffMin)} tarde`
                                    : `⏱ ${formatTimingDiff(timing.diffMin)} antes`}
                                </span>
                              )}
                            </div>
                            <div className={`w-8 h-8 rounded-xl flex items-center justify-center text-sm font-bold ${taken ? `${c.accent} text-white` : skipped ? "bg-red-400 text-white" : pospuesta ? "bg-violet-100 dark:bg-violet-900/50 text-violet-500 dark:text-violet-300 text-xs" : "bg-gray-100 dark:bg-gray-600 dark:ring-1 dark:ring-gray-500 text-gray-300 dark:text-gray-400"}`}>
                              {taken ? "✓" : skipped ? "✕" : pospuesta ? "⏰" : ""}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            {todayTotal > 0 && todayPending === 0 && todayTaken === todayTotal && (
              <div className="w-full bg-emerald-50 border-2 border-emerald-200 text-emerald-700 font-bold py-4 rounded-2xl text-center text-sm">
                🎉 ¡Todo lo de hoy registrado!
              </div>
            )}
            {todayTotal > 0 && todayPending === 0 && todayTaken < todayTotal && (
              <div className="w-full bg-gray-50 dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-300 font-bold py-4 rounded-2xl text-center text-sm">
                Día registrado ({todayTaken}/{todayTotal} dosis)
              </div>
            )}
            {/* Alta de un medicamento nuevo directo desde el home (antes solo se podía desde Ajustes,
                nada descubrible). Abre el mismo formulario de "Nuevo medicamento". */}
            <button onClick={() => abrir("addmed")} className="w-full mt-3 py-3 rounded-2xl border-2 border-dashed border-violet-300 dark:border-violet-700 text-sm font-bold text-violet-600 dark:text-violet-300 hover:border-violet-400 hover:bg-violet-50 dark:hover:bg-violet-950/30 active:scale-[0.99] transition-all flex items-center justify-center gap-2">
              <Plus size={18} /> Agregar medicamento
            </button>

          </div>
        ) : (
          <div style={{ animation: "fadeIn 0.3s ease" }}>
            <div className="flex items-center justify-between mb-4 bg-white dark:bg-gray-800 rounded-2xl shadow-sm px-4 py-2.5">
              <button onClick={prevMonth} className="w-9 h-9 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center justify-center text-gray-400 dark:text-gray-300 cursor-pointer"><ChevronLeft size={18} /></button>
              <button onClick={goToday} className="cursor-pointer hover:bg-gray-50 px-3 py-1 rounded-xl transition-all">
                <h2 className="text-base text-gray-800 dark:text-gray-100" style={{ fontWeight: 800 }}>{MONTHS_ES[month]} {year}</h2>
              </button>
              <button onClick={nextMonth} className="w-9 h-9 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center justify-center text-gray-400 dark:text-gray-300 cursor-pointer"><ChevronRight size={18} /></button>
            </div>
            {/* UNA línea, no dos tarjetones. A principio de mes decían "0" y "0%" en grande, y eso
                da una impresión de fracaso que no es cierta — solo es temprano. La misma
                información, sin ocupar media pantalla ni sonar a regaño. */}
            <p className="text-xs text-gray-400 mb-3 px-1" style={{ fontWeight: 700 }}>
              {MONTHS_ES[month]}
              {` · ${monthComplete} ${monthComplete === 1 ? "día completo" : "días completos"}`}
              {baseCumplimiento > 0 && ` de ${baseCumplimiento}`}
            </p>
            <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-sm p-4 mb-4">
              <div className="grid grid-cols-7 gap-1 mb-2">
                {DAYS_ES.map(d => <div key={d} className="text-center text-xs font-bold text-gray-300 uppercase tracking-wider py-1">{d}</div>)}
              </div>
              {loading ? <div className="text-center py-12 text-gray-300 text-sm">Cargando...</div> : (
                <div className="grid grid-cols-7 gap-1">
                  {days.map((day, i) => {
                    if (day === null) return <div key={`e-${i}`} />;
                    const dayStr = fmtDate(year, month, day);
                    const status = getDayStatus(dayStr);
                    const isToday = dayStr === todayStr;
                    const isSel = selectedDay === dayStr;
                    const isPast = new Date(year, month, day) < new Date(today.getFullYear(), today.getMonth(), today.getDate());
                    const isFuture = new Date(year, month, day) > today;
                    // Fuera de la ventana del plan gratis: el día se VE, velado y con candado.
                    // Esconderlo dejaría un calendario cortado sin explicación, que se lee como
                    // un fallo de la app y no como un límite del plan — y eso trae reseñas malas
                    // en vez de compras.
                    const velado = modeloSinMuros && !diaVisible(dayStr, todayStr, hasPremium);
                    return (
                      <button key={day}
                        onClick={() => velado ? onPedirPremium(FUNCIONES.HISTORIAL_COMPLETO) : setSelectedDay(isSel ? null : dayStr)}
                        className={`relative aspect-square rounded-xl flex flex-col items-center justify-center transition-all cursor-pointer text-xs font-bold
                          ${status === "complete" ? "bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300"
                            : status === "partial" ? "bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300"
                            : status === "none" && isPast ? "bg-red-100 dark:bg-red-900/40 text-red-600 dark:text-red-300"
                            : "bg-gray-50 dark:bg-gray-800 text-gray-400 dark:text-gray-500"}
                          ${isSel && !velado ? "ring-2 ring-violet-500 scale-110 shadow-md z-10" : ""}
                          ${velado ? "opacity-40" : ""}`}>
                        <span className="text-sm">{day}</span>
                        {velado && <Lock size={9} className="absolute bottom-0.5 text-gray-400" />}
                        {isToday && <span className="absolute -top-1 -right-1 w-3 h-3 bg-violet-500 rounded-full border-2 border-white dark:border-gray-900" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            {/* El corte se EXPLICA. Un calendario que se corta sin decir por qué se lee como un
                fallo de la app, no como un límite del plan. */}
            {soloGratis && (
              <button onClick={() => onPedirPremium(FUNCIONES.HISTORIAL_COMPLETO)}
                className="w-full flex items-center gap-2 justify-center mb-3 px-4 py-2.5 rounded-2xl bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800">
                <Lock size={13} className="text-violet-500 shrink-0" />
                <span className="text-xs font-bold text-violet-700 dark:text-violet-300">{TEXTO_CORTE}</span>
              </button>
            )}
            <div className="flex items-center justify-center flex-wrap gap-x-4 gap-y-1 mt-3 mb-1 text-xs text-gray-500 dark:text-gray-400 font-medium">
              <div className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-emerald-100 dark:bg-emerald-900/50" /> Completo</div>
              <div className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-amber-100 dark:bg-amber-900/50" /> Parcial</div>
              <div className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-red-100 dark:bg-red-900/40" /> Sin registrar</div>
            </div>
            {selectedDay && !loading && (
              <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm p-4" style={{ animation: "fadeIn 0.25s ease" }}>
                <p className="text-sm font-bold text-gray-800 dark:text-gray-100 mb-3">
                  {new Date(selectedDay + "T12:00:00").toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" })}
                </p>
                <div className="space-y-2">
                  {pills.filter(pill => isPillDueOnDay(pill, selectedDay)).map(pill => {
                    const horas = getHoras(pill.hora_toma, pill.frecuencia);
                    const slots = horas.length ? horas : ["00:00"];
                    const takenSlots = slots.filter(h => records[selectedDay]?.[`${pill.id}_${h}`]?.tomado);
                    const allTaken = slots.length > 0 && takenSlots.length === slots.length;
                    const someTaken = takenSlots.length > 0 && !allTaken;
                    const c = getColor(pill.color);
                    const firstTakenTime = records[selectedDay]?.[`${pill.id}_${takenSlots[0]}`]?.time;
                    return (
                      <div key={pill.id}
                        className={`w-full flex items-center gap-3 p-3 rounded-xl ${allTaken ? c.bg : someTaken ? "bg-amber-50 dark:bg-amber-950/30" : "bg-gray-50"}`}>
                        <span className="text-lg">{pill.emoji}</span>
                        <span className={`text-sm font-bold flex-1 ${allTaken ? c.text : someTaken ? "text-amber-700" : "text-gray-400"}`}>{pill.nombre}</span>
                        {slots.length > 1 && (
                          <span className={`text-xs font-bold ${allTaken ? c.text : someTaken ? "text-amber-600" : "text-gray-400"}`}>
                            {takenSlots.length}/{slots.length}
                          </span>
                        )}
                        {allTaken && slots.length === 1 && firstTakenTime && <span className="text-xs text-gray-400">{fmtTime(firstTakenTime)}</span>}
                        <div className={`w-6 h-6 rounded-lg flex items-center justify-center text-xs font-bold ${allTaken ? `${c.accent} text-white` : someTaken ? "bg-amber-400 text-white" : "bg-gray-200"}`}>
                          {allTaken ? "✓" : someTaken ? "~" : ""}
                        </div>
                      </div>
                    );
                  })}
                  {pills.filter(pill => isPillDueOnDay(pill, selectedDay)).length === 0 && (
                    <p className="text-xs text-gray-400 text-center py-2">No hay pastillas para este día</p>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      <style>{`
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes slideDown { from { opacity: 0; transform: translate(-50%, -20px); } to { opacity: 1; transform: translate(-50%, 0); } }
      `}</style>

      {/* Modal de confirmación de dosis (notificación o tap en la lista) */}
      {confirmDose && (
        <DoseConfirmModal
          dose={confirmDose}
          record={records[confirmDose.dateStr]?.[`${confirmDose.pill.id}_${confirmDose.scheduledTime}`]}
          pospuesta={pospuestas?.[claveMarca(confirmDose.dateStr, `${confirmDose.pill.id}_${confirmDose.scheduledTime}`)]}
          onClose={() => setConfirmDose(null)}
          onTaken={(customTime) => { recordDose(confirmDose.dateStr, confirmDose.pill, confirmDose.scheduledTime, true, customTime); setConfirmDose(null); }}
          onSkip={() => { recordDose(confirmDose.dateStr, confirmDose.pill, confirmDose.scheduledTime, false); setConfirmDose(null); }}
          onSnooze={(min) => { snoozeDose(confirmDose.pill, confirmDose.scheduledTime, min, confirmDose.dateStr); setConfirmDose(null); }}
          onClear={() => { clearDose(confirmDose.dateStr, confirmDose.pill, confirmDose.scheduledTime); setConfirmDose(null); }}
          onEditar={onEditarPill ? () => { const p = confirmDose.pill; setConfirmDose(null); onEditarPill(p); } : null}
        />
      )}

      {/* Lista in-app cuando 2+ dosis coinciden en el mismo minuto (notificación agrupada) */}
      {groupModal && (
        <GroupDoseModal
          session={session}
          dateStr={groupModal.dateStr}
          hora={groupModal.hora}
          pacientes={pacientes}
          showToast={showToast}
          onSnoozed={({ dateStr, doseKey, hasta, hora }) => onPospuesta?.(dateStr, doseKey, hasta, hora)}
          onMarked={({ pacienteId, pillId, hora, dateStr, tomado, horaReal }) => {
            // Reflejar la marca en el home al instante SOLO si la dosis es del paciente activo.
            // Updater FUNCIONAL (usa el records ACTUAL, no un closure viejo que borraría las otras
            // marcas — ese era el bug).
            if (pacienteId !== pacienteActivoId) return;
            const key = `${pillId}_${hora}`;
            setRecords(prev => {
              const next = { ...prev, [dateStr]: { ...(prev[dateStr] || {}), [key]: { ...(prev[dateStr]?.[key] || {}), time: horaReal, tomado } } };
              // El caché TAMBIÉN se actualiza aquí (idempotente): loadRecords es caché-primero, así
              // que al cerrar el modal repintaría el caché viejo —sin la marca— y un instante después
              // la marca de la BD. Eso era el "refresh" visible en el home.
              cacheRecords(next);
              return next;
            });
          }}
          onClose={() => { setGroupModal(null); loadRecords(); }}
        />
      )}

      {/* Selector de paciente */}
      {showPacienteSelector && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center px-4"
          onClick={() => setShowPacienteSelector(false)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="w-full max-w-sm bg-white rounded-3xl shadow-2xl p-5 mb-4 sm:mb-0"
            style={{ paddingBottom: 'max(20px, var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))' }}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-gray-800 dark:text-gray-100">Seleccionar persona</h3>
              <button onClick={() => setShowPacienteSelector(false)} className="w-8 h-8 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-300 flex items-center justify-center"><X size={14} /></button>
            </div>
            <div className="space-y-2 mb-3 max-h-80 overflow-y-auto">
              {pacientes.map(p => (
                <button
                  key={p.id}
                  onClick={() => { setPacienteActivoId(p.id); setShowPacienteSelector(false); }}
                  className={`w-full flex items-center gap-3 p-3 rounded-2xl transition-all ${p.id === pacienteActivoId ? "bg-violet-50 dark:bg-violet-950/40 border-2 border-violet-300 dark:border-violet-700" : "bg-gray-50 dark:bg-gray-700/50 hover:bg-gray-100 dark:hover:bg-gray-700"}`}
                >
                  <span className="text-2xl">{p.emoji}</span>
                  <span className="flex-1 text-left font-bold text-gray-800 dark:text-gray-100 text-sm">{p.nombre}</span>
                  {p.id === pacienteActivoId && <span className="text-violet-500 font-bold text-sm">✓</span>}
                </button>
              ))}
            </div>
            <button
              onClick={() => { setShowPacienteSelector(false); abrir("pacientes"); }}
              className="w-full py-3 rounded-xl border border-violet-200 dark:border-violet-800 bg-violet-50 dark:bg-violet-950/40 text-violet-600 text-sm font-bold"
            >
              <span className="flex items-center justify-center gap-2"><Settings size={16} /> Gestionar personas</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
