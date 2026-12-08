// Notificaciones locales de iOS: sonidos, ids estables y programación por lotes.
import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor } from '@capacitor/core';
import { fmtDate } from "../domain/dates";
import { getHoras, isPillDueOnDay } from "../domain/schedule";
import { verboPara } from "../domain/medTypes.js";
import { doseLabel } from "../domain/dosage.js";

// La nota va en el cuerpo solo si existe: para una pomada es el dato más útil ("rodilla derecha").
const pill_nota = (p) => (p?.nota ? ` — ${p.nota}` : "");

// ⚠️ `allowWhileIdle` NO ES UN ADORNO: sin él el aviso llega cuando le apetece al teléfono.
//
// El plugin tiene dos ramas (LocalNotificationManager.setExactIfPossible):
//   con allowWhileIdle → setExactAndAllowWhileIdle(RTC_WAKEUP)  ← despierta el teléfono
//   sin  allowWhileIdle → setExact(RTC)                          ← NO lo despierta
//
// Nunca lo pedimos, así que todo iba por la rama de abajo. "Exacta" y "que despierte" son dos
// cosas distintas: una alarma RTC está puesta a su hora clavada, pero si el teléfono está dormido
// espera a que despierte por su cuenta.
//
// Lo que costó verlo: el 2026-09-25 la dosis de las 10:00 llegó a las 10:00:02 —José estaba
// despierto con el teléfono en la mano, o sea activo— y se dio por buena la prueba de la noche.
// La de las 15:00, con el teléfono solo en la mesa, se entregó a las **15:23:46**. Veinticuatro
// minutos, y en el logcat se ve el broadcast llegando tarde al sistema, no a la pantalla.
//
// Es exactamente el fallo silencioso que el análisis marcó como capaz de matar el proyecto: la app
// dice que todo va bien mientras el aviso llega cuando puede.
export const ALARMA_QUE_DESPIERTA = { allowWhileIdle: true };

// ¿El aviso se queda hasta que lo atiendas?
//
// Solo en Android, y solo las de DOSIS. Un aviso normal deja un banner flotante que Android
// retira a los cinco segundos —eso lo manda el sistema, no la app— y después la notificación
// baja a la persiana, donde compite con las del banco y las del grupo de la familia. Se barre de
// un dedo sin querer, y la dosis se pierde sin que nadie se entere.
//
// Persistente significa que NO se puede descartar deslizando: se queda hasta que se marca la
// toma, y entonces la app la cancela sola (scheduleLocalNotifs ya lo hace al marcar).
//
// NO se pone en los avisos de CITAS: una cita es información, y clavar en la persiana algo que
// pasa dentro de tres días sería castigar a quien ya se enteró.
//
// El precio, dicho claro: si alguien decide no tomarse la pastilla y no marca nada, el aviso se
// le queda ahí hasta que diga "No tomada". Es deliberado — decidido con José el 2026-09-26.
export const persistente = () => (Capacitor.getPlatform?.() === "android" ? { ongoing: true } : {});

// ¿Esta notificación se apodera de la pantalla de bloqueo?
//
// Solo en Android, y solo las de DOSIS. El lado nativo lo lee de `extra.pantallaCompleta`
// (parche en patches/@capacitor+local-notifications+8.1.0.patch) y el sistema solo lo ejecuta con
// la pantalla apagada o bloqueada; con el teléfono en uso lo degrada solo a un aviso normal.
//
// Existe por un fallo que solo se vio con un teléfono delante: Samsung deja poner las
// notificaciones del bloqueo en "Sólo ícono", y ahí «Hora de tomar Rivarixaban» queda reducido a
// un punto entre otros cuatro. Suena y no se lee. Ese ajuste no se puede consultar desde una app,
// así que no basta con avisar: hay que saltárselo.
//
// NO se pone en los avisos de CITAS: una cita es información, no una alarma, y apoderarse del
// teléfono para recordar algo de dentro de tres días sería justo el abuso que Play persigue.
export const pantallaCompleta = () => (Capacitor.getPlatform?.() === "android" ? { pantallaCompleta: true } : {});

export const SONIDOS = [
  { id: 'ding',        label: 'Ding' },
  { id: 'campana',     label: 'Campana' },
  { id: 'alarma',      label: 'Alarma' },
  { id: 'magico',      label: 'Mágico' },
  { id: 'minimalista', label: 'Minimalista' },
  { id: 'pastillero',  label: 'Pastillero' },
  { id: 'tono',        label: 'Tono' },
  { id: 'ninguno',     label: 'Sin sonido' },
];

// Nivel de interrupción de los recordatorios.
// 'critical' = Alertas Críticas: suenan SIEMPRE, ignoran Focus / silencio / throttle de iOS
// (requiere el entitlement com.apple.developer.usernotifications.critical-alerts + permiso del
// usuario). El usuario puede apagarlas en Ajustes; entonces cae a 'timeSensitive'.
// `_criticalAlerts` se carga desde Preferences al arrancar (default ON).
let _criticalAlerts = true;
export const notifLevel = () => (_criticalAlerts ? 'critical' : 'timeSensitive');

// El nivel vive aquí, no en React: las notificaciones se programan desde efectos y
// callbacks que no siempre tienen el estado a mano. App sincroniza este valor con la
// preferencia guardada al arrancar y cada vez que el usuario lo cambia en Ajustes.
export const setCriticalAlertsEnabled = (val) => { _criticalAlerts = !!val; };

// Volumen de las Alertas Críticas (0..1). Es relativo a cada persona y a cada dispositivo: la
// misma alerta que a uno le asusta, en un Apple Watch se oye suave. Por eso deja de estar fija en
// el código nativo y se vuelve preferencia. Los niveles con nombre evitan un deslizador de
// decimales, que a esta audiencia no le dice nada.
export const VOLUMENES = [
  { id: "suave",  label: "Suave",  valor: 0.20, ayuda: "Discreto, para casa" },
  { id: "normal", label: "Normal", valor: 0.35, ayuda: "El de siempre" },
  { id: "alto",   label: "Alto",   valor: 0.60, ayuda: "Si lo escuchas poco" },
  { id: "maximo", label: "Máximo", valor: 1.00, ayuda: "Lo más fuerte que permite iOS" },
];
export const VOLUMEN_POR_DEFECTO = "normal";
const volDe = (id) => (VOLUMENES.find(v => v.id === id) || VOLUMENES.find(v => v.id === VOLUMEN_POR_DEFECTO)).valor;

let _criticalVolume = volDe(VOLUMEN_POR_DEFECTO);
export const setCriticalVolume = (id) => { _criticalVolume = volDe(id); };

// Campos de sonido/nivel de una notificación según el sonido elegido de la pastilla.
// 'ninguno' = silenciosa: sin campo `sound` (solo banner) y nivel timeSensitive (no crítico,
// porque crítico es justamente para GARANTIZAR sonido). Se esparce con ...soundFields(sonido).
// `criticalVolume` solo lo usa el lado nativo cuando el nivel es 'critical' (ver el parche de
// @capacitor/local-notifications). Va siempre: es inocuo cuando no aplica.
// ── ANDROID: el sonido no viaja con el aviso, vive en el CANAL ────────────────────────────────
//
// Desde Android 8 el sonido, la vibración y la importancia son propiedades del canal de
// notificación, no de cada notificación. Y un canal es INMUTABLE: una vez creado, ni el código ni
// nosotros podemos cambiarle el sonido — solo el usuario, desde los ajustes del sistema.
//
// Como esta app deja elegir el sonido POR MEDICAMENTO, eso obliga a un canal por sonido. Son ocho:
// los siete tonos y el silencioso.
//
// Los ids llevan versión (_v1) desde el primer día y no por pulcritud: el día que haya que
// cambiarle la importancia a un canal, la ÚNICA salida es crear uno nuevo y borrar el viejo. Sin
// versión en el id, ese cambio exigiría que cada usuario desinstalara la app.
// v2 desde el 2026-09-22: los canales pasan a sonar por el canal de ALARMA. Un canal es inmutable,
// así que ese cambio EXIGE ids nuevos — por eso llevan versión desde el primer día. Los v1 se borran
// al arrancar para que no queden ocho canales fantasma en los ajustes del teléfono.
const CANAL_VERSION = 'v2';
const VERSIONES_VIEJAS = ['v1'];
// DOS VARIANTES DEL MISMO SONIDO, y de aquí sale el volumen.
//
// El canal de ALARMA suena fuerte a propósito: se salta el silencio y lo manda el volumen de
// alarma del teléfono, que la gente tiene alto para despertarse. Eso es lo que queremos a las 7
// de la mañana con el móvil en la mesilla, y es lo que José reportó como "suena muy fuerte"
// probando la app de día, con el teléfono en la mano.
//
// La variante SUAVE sale por el canal de notificaciones: la manda el deslizador de notificaciones
// —el que la gente ya tiene ajustado a su gusto— y el modo silencio SÍ la calla.
//
// Cuál se usa lo decide el interruptor "Sonar siempre" de Ajustes. Hasta ahora ese interruptor no
// hacía NADA en Android: `usage: 'alarm'` estaba fijo en los ocho canales y el flag solo afectaba
// a iOS. O sea que la pantalla ofrecía un control que no controlaba nada.
export const canalDe = (sonido) =>
  `dosis_${sonido || 'ding'}${_criticalAlerts ? '' : '_suave'}_${CANAL_VERSION}`;

// Importancia de Android: 4 = ALTA (suena y asoma sobre lo que estés haciendo), 2 = BAJA (aparece
// en la persiana, callada). No hay un "suena pero no asoma" que nos sirva.
const IMPORTANCIA_ALTA = 4;
const IMPORTANCIA_BAJA = 2;

// El canal silencioso usa importancia BAJA, y esto es un detalle que muerde: el plugin solo llama
// a setSound() cuando le pasas un sonido, así que un canal "sin sonido" creado con importancia
// alta se quedaría con el sonido POR DEFECTO del sistema — justo lo contrario de lo que pidió el
// usuario. Con importancia baja Android no suena, pase lo que pase.
// ── EL SUCEDÁNEO DE LAS ALERTAS CRÍTICAS ─────────────────────────────────────────────────────
//
// En iOS la app promete sonar aunque el teléfono esté en silencio o en Focus. Android no tiene ese
// concepto, pero tiene dos piezas que juntas se acercan, y las dos hay que pedírselas al canal:
//
//   · `usage: 'alarm'`  → el aviso sale por el canal de ALARMA, que el modo silencio NO calla.
//                         Es la pieza grande, y no necesita ningún permiso.
//   · `bypassDnd: true` → además se salta el No Molestar. Esta SÍ necesita que el usuario haya
//                         concedido el acceso a la política de notificaciones.
//
// ⚠️ Y aquí está la letra pequeña que conviene no olvidar: `bypassDnd` solo queda grabado si el
// permiso YA estaba concedido cuando se creó el canal. Si el usuario lo concede después, estos
// canales seguirán sin saltarse el No Molestar — habría que crear una versión nueva (v3). Por eso
// la pantalla de fiabilidad tiene que pedir ese permiso ANTES de dar por buena la promesa, y por
// eso la app no debe prometerle a nadie que sonará en No Molestar sin haberlo comprobado.
//
// Ninguno de los dos campos los expone el plugin: vienen del parche en `patches/`.
export async function crearCanales() {
  if (window.Capacitor?.getPlatform?.() !== 'android') return;
  const { LocalNotifications } = await import('@capacitor/local-notifications');

  // Fuera los canales de versiones anteriores: si no, el usuario ve ocho categorías muertas en los
  // ajustes de notificaciones de su teléfono y no sabe cuál manda.
  for (const v of VERSIONES_VIEJAS) {
    for (const { id } of SONIDOS) {
      try { await LocalNotifications.deleteChannel({ id: `dosis_${id}_${v}` }); } catch (_) {}
    }
  }

  // Solo se crean los OCHO de la variante activa, y se borran los de la otra. Crear las dieciséis
  // dejaría al usuario mirando el doble de categorías en los ajustes de su teléfono sin saber cuál
  // manda — el mismo problema que ya resolvimos arriba con los canales de la v1.
  const suave = !_criticalAlerts;
  for (const { id } of SONIDOS) {
    const sobra = `dosis_${id}${suave ? '' : '_suave'}_${CANAL_VERSION}`;
    try { await LocalNotifications.deleteChannel({ id: sobra }); } catch (_) {}
  }

  for (const { id, label } of SONIDOS) {
    try {
      if (id === 'ninguno') {
        await LocalNotifications.createChannel({ id: canalDe('ninguno'),
          name: 'Recordatorios sin sonido',
          description: 'Avisos de los medicamentos que elegiste en silencio.',
          importance: IMPORTANCIA_BAJA, vibration: false, visibility: 1 });
      } else if (suave) {
        await LocalNotifications.createChannel({ id: canalDe(id),
          name: `Recordatorios · ${label}`,
          description: 'Avisos a la hora de cada dosis, al volumen de tus notificaciones.',
          importance: IMPORTANCIA_ALTA, sound: `${id}.mp3`, vibration: true, visibility: 1 });
      } else {
        await LocalNotifications.createChannel({ id: canalDe(id),
          name: `Recordatorios · ${label}`,
          description: 'Avisos a la hora de cada dosis. Suenan como una alarma.',
          importance: IMPORTANCIA_ALTA, sound: `${id}.mp3`, vibration: true, visibility: 1,
          usage: 'alarm', bypassDnd: true });
      }
    } catch (e) { console.warn('[canal]', id, e); }
  }
}

// Campos de sonido/nivel de una notificación según el sonido elegido de la pastilla.
//
// Las dos plataformas necesitan cosas OPUESTAS y por eso se bifurca aquí, en un solo sitio: los
// seis lugares que llaman a esto no tienen por qué saber en qué teléfono están.
//   · Android → solo el canal. Todo lo demás (sonido, importancia, vibración) ya está en él.
//   · iOS     → el sonido y el nivel de interrupción viajan en cada notificación.
//
// En iOS, 'ninguno' = silenciosa: sin campo `sound` (solo banner) y nivel timeSensitive (no
// crítico, porque crítico es justamente para GARANTIZAR sonido). `criticalVolume` solo lo usa el
// lado nativo cuando el nivel es 'critical' (ver el parche de @capacitor/local-notifications); va
// siempre porque es inocuo cuando no aplica.
export const soundFields = (sonido) => {
  if (window.Capacitor?.getPlatform?.() === 'android') return { channelId: canalDe(sonido) };
  return sonido === 'ninguno'
    ? { interruptionLevel: 'timeSensitive' }
    : { sound: `${sonido || 'ding'}.caf`, interruptionLevel: notifLevel(), criticalVolume: _criticalVolume };
};

export const notifId = (pillId, dateStr, hora) => {
  const str = `${pillId}_${dateStr}_${hora}`;
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) & 0x7fffffff;
  return h || 1;
};

// Cancela la notificación local de una dosis específica (idempotente)
export const cancelDoseNotif = async (pill, dayStr, hora) => {
  if (!window.Capacitor?.isNativePlatform()) return;
  try {
    // Cancela la notif de la dosis Y su posible "posponer" pendiente (id estable por dosis),
    // para que al marcarla tomada/omitida no vuelva a sonar el recordatorio pospuesto.
    await LocalNotifications.cancel({ notifications: [{ id: notifId(pill.id, dayStr, hora) }, { id: notifId(pill.id, 'snooze', hora) }] });
  } catch (_) { /* noop */ }
};

// Reprograma la notificación local de una dosis específica si su hora aún no ha pasado.
export const scheduleDoseNotif = async (pill, dayStr, hora) => {
  if (!window.Capacitor?.isNativePlatform()) return;
  try {
    const { display } = await LocalNotifications.checkPermissions();
    if (display !== 'granted') return;
    const [hh, mm] = hora.split(':').map(Number);
    const [Y, M, D] = dayStr.split('-').map(Number);
    const at = new Date(Y, M - 1, D, hh, mm, 0, 0);
    if (at <= new Date()) return; // ya pasó, no tiene sentido reprogramar
    await LocalNotifications.schedule({
      notifications: [{
        id: notifId(pill.id, dayStr, hora),
        title: '💊 Mi Pastillero',
        body: `Hora de ${verboPara(pill)} ${pill.emoji} ${pill.nombre}${doseLabel(pill, hora) ? ` (${doseLabel(pill, hora)})` : ''}${pill.nota ? ` — ${pill.nota}` : ''}`,
        schedule: { at, ...ALARMA_QUE_DESPIERTA },
        ...soundFields(pill.sonido),
        actionTypeId: 'PILL_ACTIONS',
        extra: { pillId: pill.id, scheduledTime: hora, dateStr: dayStr, doseKey: `${pill.id}_${hora}`, pacienteId: pill.paciente_id, ...pantallaCompleta() },
        ...persistente(),
      }],
    });
  } catch (_) { /* noop */ }
};

// `takenDoseKeys` es un Set con strings "pillId_YYYY-MM-DD_HH:MM" — dosis ya marcadas
// como tomadas que NO deben sonar aunque su hora esté en el futuro.
// Serializa las llamadas a la programación: cancelar+reprogramar nunca se interpone
// con otra corrida. Antes, al cambiar de paciente podían dispararse dos reagendados a
// la vez (efecto + permiso) y pisarse → notifs sin sonido o desfasadas.
let _schedChain = Promise.resolve();
export const scheduleLocalNotifs = (pillsList, takenDoseKeys = new Set(), pacientesById = {}) => {
  _schedChain = _schedChain
    .then(() => _doScheduleLocalNotifs(pillsList, takenDoseKeys, pacientesById))
    .catch(() => {});
  return _schedChain;
};

// iOS solo mantiene ~64 notificaciones locales pendientes por app y descarta el resto
// EN SILENCIO. Con varias pastillas/pacientes, las dosis de varios días superan ese tope.
// Para que no se caiga nadie injustamente el reparto es en dos fases:
//   1) se RESERVA primero la próxima dosis de CADA pastilla (así una pastilla de `orden`
//      alto, de otro paciente, o un tratamiento que inicia a futuro nunca se queda sin su
//      siguiente recordatorio), y
//   2) se rellena el resto de espacios con las dosis más CERCANAS en el tiempo.
export const NOTIF_CAP = 62;             // margen de seguridad bajo el límite duro de iOS (~64)
export const SCHED_HORIZON_DAYS = 120;   // suficiente para hallar la próxima dosis aun de "Cada 3 meses"

// El presupuesto de iOS ya NO es solo de las dosis: los avisos de citas salen del mismo bote.
// Se les reserva una cuota FIJA y las dosis programan contra el resto. Fija a propósito: si
// dependiera de cuántas citas hay pendientes, el reparto cambiaría según cuál de los dos
// programadores hubiera corrido primero, y los dos corren en cualquier orden.
//
// El coste de reservar sin tener citas es bajo: la fase 1 del reparto de abajo ya garantiza la
// PRÓXIMA dosis de cada medicamento antes de repartir el resto, así que nadie se queda sin su
// siguiente recordatorio — solo se acorta cuántos días hacia adelante llega la cola.
// Sube a 8 desde que una cita puede llevar DOS avisos (el segundo es opcional): con 6 solo
// cabrían tres citas con aviso doble. El coste son 2 huecos menos para las dosis, y lo absorbe
// el reparto en dos fases de abajo, que garantiza la próxima dosis de cada medicamento antes de
// repartir el resto.
export const CITAS_CAP = 8;
export const DOSIS_CAP = NOTIF_CAP - CITAS_CAP;

const _doScheduleLocalNotifs = async (pillsList, takenDoseKeys = new Set(), pacientesById = {}) => {
  try {
    const { display } = await LocalNotifications.checkPermissions();
    if (display !== 'granted') return;
    const now = new Date();
    // Reprogramar = cancelar lo pendiente + reconstruir agrupado. Se conservan SOLO las notifs
    // de "posponer" (extra.snooze): una vez que el usuario pospone, ese one-off no debe borrarse
    // hasta que suene. Todo lo demás se cancela y se reconstruye.
    // OJO: NO se conservan las "inminentes". Con la agrupación por minuto no hay desfase +1min
    // que perder; y conservar una notif INDIVIDUAL que a los segundos se agrupó causaba un
    // DUPLICADO (sonaba la individual vieja + la del grupo).
    const pending = await LocalNotifications.getPending();
    const preservedIds = new Set();
    const toCancel = [];
    for (const n of (pending.notifications || [])) {
      // `extra.cita` marca los avisos de las CITAS, que tienen su propio programador
      // (src/lib/citaNotifs.js). Sin esta línea, cada reprogramación de dosis —tocar un
      // medicamento, volver del fondo, recuperar la red— los borraría EN SILENCIO.
      if (n.extra?.snooze === true || n.extra?.cita === true) preservedIds.add(n.id);
      else toCancel.push({ id: n.id });
    }
    if (toCancel.length) await LocalNotifications.cancel({ notifications: toCancel });
    // Si hay varias personas, mostramos el nombre del paciente en la notif para saber de quién es.
    const multiPatient = new Set(pillsList.map(p => p.paciente_id)).size > 1;

    // 1) Genera todas las dosis candidatas (futuras y no tomadas) dentro del horizonte.
    const candidates = [];
    for (let day = 0; day < SCHED_HORIZON_DAYS; day++) {
      const d = new Date(now); d.setDate(d.getDate() + day);
      const dateStr = fmtDate(d.getFullYear(), d.getMonth(), d.getDate());
      for (const pill of pillsList) {
        if (!isPillDueOnDay(pill, dateStr)) continue;
        for (const hora of getHoras(pill.hora_toma, pill.frecuencia)) {
          const [hh, mm] = hora.split(':').map(Number);
          const at = new Date(d); at.setHours(hh, mm, 0, 0);
          if (at <= now) continue;
          if (takenDoseKeys.has(`${pill.id}_${dateStr}_${hora}`)) continue; // ya tomada
          candidates.push({ pill, dateStr, hora, at });
        }
      }
    }
    candidates.sort((a, b) => a.at - b.at);

    // 2) Selección con presupuesto: primero la próxima dosis de cada pastilla (equidad),
    //    luego rellena por cercanía sin duplicar la ya reservada.
    const keyOf = c => `${c.pill.id}_${c.dateStr}_${c.hora}`;
    const chosen = new Set();
    const selected = [];
    const firstByPill = new Map();
    for (const c of candidates) if (!firstByPill.has(c.pill.id)) firstByPill.set(c.pill.id, c);
    for (const c of firstByPill.values()) {
      if (selected.length >= DOSIS_CAP) break;
      selected.push(c); chosen.add(keyOf(c));
    }
    for (const c of candidates) {
      if (selected.length >= DOSIS_CAP) break;
      if (chosen.has(keyOf(c))) continue;
      selected.push(c); chosen.add(keyOf(c));
    }
    selected.sort((a, b) => a.at - b.at); // orden determinista (más cercanas primero) antes de agrupar

    // 3) Agrupa las dosis por minuto exacto (fecha + hora). En un minuto dado:
    //    - 1 sola dosis  → notificación normal con sus acciones Tomar/Posponer (como siempre).
    //    - 2+ dosis (mismo o distintos pacientes) → UNA sola notificación que, al tocarse,
    //      abre la lista in-app para decidir por pastilla (extra.group). Una sola notificación
    //      por minuto = entrega y sonido garantizados (evita el fallo de iOS con dos notifs
    //      casi simultáneas). El id de las individuales se deriva de (pill, fecha, hora) para
    //      que cancelDoseNotif (al marcar tomada) la siga encontrando.
    const groups = new Map();
    for (const c of selected) {
      const k = `${c.dateStr}_${c.hora}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    const notifications = [];
    for (const members of groups.values()) {
      const at = new Date(members[0].at);
      if (members.length === 1) {
        const c = members[0];
        const id = notifId(c.pill.id, c.dateStr, c.hora);
        if (preservedIds.has(id)) continue; // ya está programada y por sonar; no la re-tocamos
        const pacNombre = pacientesById[c.pill.paciente_id]?.nombre;
        const suffix = (multiPatient && pacNombre) ? ` · ${pacNombre}` : '';
        notifications.push({
          id,
          title: '💊 Mi Pastillero',
          body: `Hora de ${verboPara(c.pill)} ${c.pill.emoji} ${c.pill.nombre}${doseLabel(c.pill, c.hora) ? ` (${doseLabel(c.pill, c.hora)})` : ''}${pill_nota(c.pill)}${suffix}`,
          schedule: { at, ...ALARMA_QUE_DESPIERTA },
          ...soundFields(c.pill.sonido),
          actionTypeId: 'PILL_ACTIONS',
          extra: { pillId: c.pill.id, scheduledTime: c.hora, dateStr: c.dateStr, doseKey: `${c.pill.id}_${c.hora}`, pacienteId: c.pill.paciente_id, ...pantallaCompleta() },
        ...persistente(),
        });
      } else {
        const first = members[0];
        const id = notifId('grupo', first.dateStr, first.hora);
        if (preservedIds.has(id)) continue;
        const lista = members.map(m => {
          const pn = pacientesById[m.pill.paciente_id]?.nombre;
          return `${m.pill.emoji} ${m.pill.nombre}${(multiPatient && pn) ? ` (${pn})` : ''}`;
        }).join(', ');
        // Un solo sonido para todo el grupo: el del primer medicamento que NO esté en
        // "Sin sonido". Si todas son silenciosas, el grupo es silencioso.
        const grpSonido = members.find(m => m.pill.sonido !== 'ninguno')?.pill.sonido || 'ninguno';
        notifications.push({
          id,
          title: '💊 Mi Pastillero',
          body: `Hora de tomar ${members.length} medicamentos: ${lista}`,
          schedule: { at, ...ALARMA_QUE_DESPIERTA },
          ...soundFields(grpSonido),
          extra: { group: true, dateStr: first.dateStr, hora: first.hora, ...pantallaCompleta() },
        ...persistente(),
        });
      }
    }
    if (notifications.length) await LocalNotifications.schedule({ notifications });
  } catch (e) { console.warn('[LocalNotifications]', e); }
};


// Retira los avisos de DOSIS ya entregados. Se llama al volver a primer plano.
//
// POR QUÉ: en Android, una vez que un aviso suena, el sonido va hasta el final —y ahora son 28
// segundos— aunque abras la app. Retirar la notificación es lo ÚNICO que lo corta. En iOS esto no
// hacía falta porque lo hace el sistema al abrir desde el aviso; por eso nadie lo había escrito.
// Reportado por José el 2026-09-26: "entré a la app y siguió sonando".
//
// Y tiene sentido más allá del sonido: si estás mirando la lista de hoy, el aviso ya cumplió.
//
// NO toca los de CITAS: ésos no suenan como una alarma y puede que la persona quiera conservarlos
// en la persiana hasta el día de la consulta.
//
// Convive con `ongoing`: mientras nadie abra la app ni marque la toma, el aviso sigue sin poder
// descartarse deslizando. Lo que lo retira es atenderlo, de una de las dos formas.
export async function limpiarAvisosEntregados() {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    // ⚠️ SE RETIRAN TODOS, y no solo los de dosis, porque filtrar NO SE PUEDE.
    //
    // El plan era leer los entregados y dejar fuera los de citas. Pero
    // `getDeliveredNotifications()` del plugin devuelve CERO en Android aunque el aviso esté en la
    // persiana —comprobado contra `dumpsys`, que sí lo veía—, así que no hay lista que filtrar.
    //
    // SE RETIRAN TODOS, y no solo los de dosis, porque filtrar no se puede: el
    // `getDeliveredNotifications()` del plugin devuelve CERO en Android aunque haya un aviso en la
    // persiana (comprobado llamándolo directamente, con el aviso delante). Sin lista no hay filtro.
    //
    // Se lleva también los recordatorios de citas ya entregados. Se acepta: uno que YA SONÓ ha
    // cumplido, y la cita sigue en su pestaña. Es además lo que hace iOS al abrir la app.
    //
    // Se llama a los dos, y es a propósito: el del plugin es el que vale en iOS, y el nuestro
    // (PermisosPlugin.limpiarAvisos) usa el contexto de la app directamente. Cuál de los dos hace
    // el trabajo en Android no está aislado — lo que SÍ está verificado, mirando la persiana de
    // verdad con uiautomator, es que juntos lo retiran.
    await LocalNotifications.removeAllDeliveredNotifications();   // iOS: aquí sí funciona
    const { limpiarAvisosNativo } = await import('./permisos');   // Android: por nuestro plugin
    await limpiarAvisosNativo();
  } catch (e) { console.warn('[limpiarAvisos]', e); }
}
