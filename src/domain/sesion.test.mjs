// Pruebas de domain/sesion.js. Sin framework:
//   node src/domain/sesion.test.mjs
//
// Lo que se prueba de verdad aquí es la clasificación de fallos, y no es cosmética: decide si la
// app REINTENTA en silencio o si grita. Confundir "no está activado en el dashboard" con "no hay
// red" hace que un error de configuración se reintente para siempre sin que nadie se entere.

import { esAnonimo, esPermanente, mismaIdentidad, clasificarFalloAnon, clasificarFalloConversion, comoEntraste, sesionRechazada } from "./sesion.js";

let fallos = 0;
const eq = (nombre, real, esperado) => {
  const ok = JSON.stringify(real) === JSON.stringify(esperado);
  if (!ok) fallos++;
  console.log(`${ok ? "ok   " : "FALLA"} ${nombre.padEnd(52)} → ${JSON.stringify(real)}` +
              (ok ? "" : `  (esperaba ${JSON.stringify(esperado)})`));
};

console.log("── quién es anónimo y quién no ──");
eq("anónimo",                 esAnonimo({ user: { is_anonymous: true } }), true);
eq("permanente no es anónimo",esAnonimo({ user: { is_anonymous: false } }), false);
// Una sesión vieja, de antes de que existiera lo anónimo, NO trae el campo. Tratarla como
// anónima le quitaría a un usuario de pago su cuenta de verdad, así que ausente = permanente.
eq("sin el campo = NO anónimo (sesiones viejas)", esAnonimo({ user: {} }), false);
eq("sin sesión no revienta",  esAnonimo(null), false);
eq("permanente",              esPermanente({ user: { is_anonymous: false } }), true);
eq("permanente sin el campo", esPermanente({ user: { id: "x" } }), true);
eq("anónimo NO es permanente",esPermanente({ user: { is_anonymous: true } }), false);
eq("sin sesión no es permanente", esPermanente(null), false);
eq("los dos no pueden ser ciertos a la vez",
   [esAnonimo({ user: { is_anonymous: true } }), esPermanente({ user: { is_anonymous: true } })], [true, false]);

console.log("\n── el fallo que NO se puede reintentar: falta el interruptor ──");
// Éste es el caso que motiva toda la función. Es exactamente el error que devolvió dev antes de
// activarlo, copiado tal cual de la respuesta real.
const desactivado = { code: "anonymous_provider_disabled", status: 422, message: "Anonymous sign-ins are disabled" };
eq("se reconoce por el código",  clasificarFalloAnon(desactivado).tipo, "config");
eq("y NO se reintenta",          clasificarFalloAnon(desactivado).reintentable, false);
eq("también se reconoce solo por el mensaje",
   clasificarFalloAnon({ message: "Anonymous sign-ins are disabled", status: 422 }).tipo, "config");

console.log("\n── los fallos que SÍ se reintentan ──");
eq("sin red (status 0)",      clasificarFalloAnon({ status: 0, message: "Failed to fetch" }).tipo, "sin-red");
eq("el error envuelto de la librería",
   clasificarFalloAnon({ name: "AuthRetryableFetchError", message: "" }).tipo, "sin-red");
eq("un error sin status ninguno", clasificarFalloAnon({ message: "network error" }).tipo, "sin-red");
eq("sin red es reintentable", clasificarFalloAnon({ status: 0 }).reintentable, true);

eq("límite de peticiones (429)", clasificarFalloAnon({ status: 429 }).tipo, "limite");
eq("límite por código",          clasificarFalloAnon({ code: "over_request_rate_limit", status: 429 }).tipo, "limite");
eq("el límite sí se reintenta",  clasificarFalloAnon({ status: 429 }).reintentable, true);

eq("un 500 del servidor",     clasificarFalloAnon({ status: 500, message: "boom" }).tipo, "desconocido");
eq("y se reintenta",          clasificarFalloAnon({ status: 500 }).reintentable, true);
eq("un 4xx raro también",     clasificarFalloAnon({ status: 418, message: "?" }).reintentable, true);

console.log("\n── bordes ──");
eq("sin error no revienta",   clasificarFalloAnon(null).reintentable, true);
eq("todos traen mensaje",
   ["config","limite","sin-red","desconocido"].every(t =>
     [desactivado, { status: 429 }, { status: 0 }, { status: 500, message: "x" }]
       .some(e => clasificarFalloAnon(e).tipo === t && clasificarFalloAnon(e).mensaje.length > 0)), true);
// El de configuración es el ÚNICO no reintentable: si algún día deja de serlo, el arranque
// entraría en un bucle infinito contra un interruptor apagado.
eq("solo 'config' es no-reintentable",
   [{ status: 0 }, { status: 429 }, { status: 500 }, desactivado].map(e => clasificarFalloAnon(e).reintentable),
   [true, true, true, false]);

console.log("\n── cuándo una sesión nueva SUSTITUYE a la que hay ──");
// El caso que motiva la función: al vincular, el id NO cambia (esa es toda la gracia del modelo).
// Un guard que solo compare el id descarta la sesión nueva y la app se queda creyéndose anónima:
// el aviso de "termina de crear tu cuenta" no se va hasta reiniciar. Visto en device.
const anon  = { user: { id: "u1", is_anonymous: true } };
const yaEsCuenta = { user: { id: "u1", is_anonymous: false, email: "a@b.com" } };
eq("tras vincular NO es la misma identidad", mismaIdentidad(anon, yaEsCuenta), false);
// Y lo que el guard SÍ debe seguir filtrando: un refresco de token no cambia nada de esto, y
// aplicarlo re-dispararía todos los efectos (el "doble refresco" del home).
eq("un refresco de token sí lo es",          mismaIdentidad(yaEsCuenta, { user: { id: "u1", is_anonymous: false, email: "a@b.com" } }), true);
eq("dos anónimos iguales lo son",            mismaIdentidad(anon, { user: { id: "u1", is_anonymous: true } }), true);
eq("distinto usuario no lo es",              mismaIdentidad(anon, { user: { id: "u2", is_anonymous: true } }), false);
eq("cambiar de correo no lo es",             mismaIdentidad(yaEsCuenta, { user: { id: "u1", is_anonymous: false, email: "otro@b.com" } }), false);
eq("sin sesión a ambos lados lo es",         mismaIdentidad(null, null), true);
eq("de sin sesión a sesión no lo es",        mismaIdentidad(null, anon), false);

console.log("\n── convertir la sesión anónima en cuenta ──");
// El caso que NO se puede callar: si el correo ya tiene cuenta, vincularlo fundiría dos
// identidades. Supabase lo rechaza y hace bien; lo peligroso sería "arreglarlo" creando una
// cuenta nueva, porque ahí el usuario pierde todo justo en el momento en que paga.
const enUso = { code: "email_exists", status: 422, message: "A user with this email address has already been registered" };
eq("correo ya registrado se detecta",     clasificarFalloConversion(enUso).tipo, "correo-en-uso");
eq("y NO se reintenta a ciegas",          clasificarFalloConversion(enUso).reintentable, false);
eq("también por el mensaje solo",
   clasificarFalloConversion({ message: "User already registered", status: 422 }).tipo, "correo-en-uso");
eq("el mensaje propone una salida",       clasificarFalloConversion(enUso).mensaje.includes("Usa otro"), true);
// La salida que propone tiene que EXISTIR. Durante un rato el mensaje mandaba a "Ajustes" a
// buscar una opción que no estaba en ninguna pantalla.
eq("y apunta al botón que sí existe",     clasificarFalloConversion(enUso).mensaje.includes("Ya tengo cuenta"), true);

// El equivalente con Apple/Google: ese Apple ID ya está en otra cuenta. Mismo peligro que el
// correo repetido, y tampoco se puede "arreglar" por debajo.
const idEnUso = { code: "identity_already_exists", status: 422, message: "Identity is already linked to another user" };
eq("identidad de Apple/Google ya en uso", clasificarFalloConversion(idEnUso).tipo, "identidad-en-uso");
eq("y tampoco se reintenta",              clasificarFalloConversion(idEnUso).reintentable, false);
eq("correo mal escrito",  clasificarFalloConversion({ code: "validation_failed", message: "Unable to validate email address: invalid format" }).tipo, "correo-invalido");
eq("enlazado manual apagado", clasificarFalloConversion({ code: "manual_linking_disabled", status: 422 }).tipo, "config");
eq("límite de envíos",    clasificarFalloConversion({ status: 429 }).tipo, "limite");
eq("y ese sí se reintenta", clasificarFalloConversion({ status: 429 }).reintentable, true);
// El dedazo en el código de 6 dígitos. Encontrado en device el 2026-08-24 escribiendo 668922 donde
// el correo decía 668022: caía en "desconocido" y anunciaba "No se pudo crear la cuenta", que es
// alarmante y falso — la cuenta está bien, faltan seis dígitos bien escritos.
eq("código mal escrito o caducado", clasificarFalloConversion({ code: "otp_expired", status: 403 }).tipo, "codigo-invalido");
eq("y se puede reintentar",         clasificarFalloConversion({ code: "otp_expired", status: 403 }).reintentable, true);
eq("también por mensaje",           clasificarFalloConversion({ message: "Token has expired or is invalid" }).tipo, "codigo-invalido");
// ⚠️ Supabase devuelve `otp_expired` tanto si el código está MAL como si CADUCÓ, y no deja
// distinguirlos. Por eso el mensaje nombra las dos: decir solo "caducó" a quien se equivocó de
// dígito lo manda a pedir otro código que tampoco le va a servir, y ahí empieza el bucle.
eq("el mensaje manda a revisarlo",  clasificarFalloConversion({ code: "otp_expired" }).mensaje.includes("Revísalo"), true);
eq("y a pedir uno nuevo",           clasificarFalloConversion({ code: "otp_expired" }).mensaje.includes("pide uno nuevo"), true);
// Y NO dice "no se pudo crear la cuenta": eso era el texto del cajón desconocido y asustaba de más.
eq("sin alarmar sobre la cuenta",
   clasificarFalloConversion({ code: "otp_expired" }).mensaje.includes("No se pudo crear"), false);
eq("sin red",             clasificarFalloConversion({ status: 0 }).tipo, "sin-red");
// ⚠️ La regresión que costó una sesión de depuración en device: un error SIN status no es un error
// de red. Antes se anunciaba como "revisa tu internet" con el wifi perfecto, y eso tapaba la causa.
eq("un error sin status NO es sin red",
   clasificarFalloConversion({ code: "unexpected_failure" }).tipo, "desconocido");
eq("ni uno que solo trae mensaje",
   clasificarFalloConversion({ message: "algo raro pasó" }).tipo, "desconocido");
// Y las dos que no sabemos qué son llevan pista técnica, que es lo único que permite diagnosticar
// un fallo que solo se reproduce en el teléfono.
eq("el desconocido lleva su pista",
   clasificarFalloConversion({ code: "unexpected_failure" }).detalle, "unexpected_failure");
eq("y si no hay código, el status",
   clasificarFalloConversion({ status: 418 }).detalle, "status 418");
eq("y si no hay nada, lo dice",
   clasificarFalloConversion({}).detalle, "sin código");
// La pista NUNCA lleva el mensaje del servidor: ahí puede venir el correo de la persona.
eq("la pista no filtra el mensaje",
   clasificarFalloConversion({ message: "algo raro con tomas@gmail.com dentro" }).detalle.includes("@"), false);
eq("un 500 es reintentable", clasificarFalloConversion({ status: 500, message: "boom" }).reintentable, true);
// Los tres no-reintentables son los que dependen de que la persona cambie algo (o de una
// configuración): insistir con el mismo correo no arregla ninguno.
eq("solo tres NO se reintentan",
   ["correo-en-uso","correo-invalido","config"].map(t => [enUso, { code: "validation_failed" }, { code: "manual_linking_disabled" }]
     .map(e => clasificarFalloConversion(e).reintentable)).flat().slice(0,3), [false,false,false]);

console.log("\n── con qué cuenta estás dentro ──");
// El hueco que esto tapa: la app no decía si tenías cuenta, y sin eso "Eliminar cuenta" se lee como
// un error y "Crear mi cuenta" se echa de menos aunque ya no haga falta.
eq("con Apple", comoEntraste({ user: { email: "a@b.com", app_metadata: { provider: "apple" } } }),
   { email: "a@b.com", via: "Apple" });
eq("con Google", comoEntraste({ user: { email: "a@b.com", app_metadata: { provider: "google" } } }).via, "Google");
eq("con correo", comoEntraste({ user: { email: "a@b.com", app_metadata: { provider: "email" } } }).via, "tu correo");
// Si el proveedor no viene en app_metadata, la identidad lo sabe.
eq("lo saca de las identidades", comoEntraste({ user: { email: "a@b.com", identities: [{ provider: "apple" }] } }).via, "Apple");
eq("un proveedor desconocido no inventa", comoEntraste({ user: { email: "a@b.com", app_metadata: { provider: "kakao" } } }).via, null);
// Un anónimo NO tiene cuenta: devolver algo aquí sería justo la mentira que se quiere evitar.
eq("un anónimo no tiene cuenta", comoEntraste({ user: { is_anonymous: true, email: null } }), null);
eq("sin sesión tampoco",         comoEntraste(null), null);
eq("y aguanta una cuenta sin correo",
   comoEntraste({ user: { app_metadata: { provider: "apple" } } }), { email: null, via: "Apple" });

console.log("\n── ¿la sesión ya no vale, o solo no hubo red? ──");
// Los errores tienen la forma que dan de verdad las clases de auth-js 2.103 (name + status).
// Confundir el primer grupo con el segundo es lo que sacaba al login sin red (2026-12-09).
eq("sin red al renovar NO es rechazo",
   sesionRechazada({ name: "AuthRetryableFetchError", status: 0, message: "Load failed" }), false);
eq("gateway caído (502) NO es rechazo",
   sesionRechazada({ name: "AuthRetryableFetchError", status: 502 }), false);
eq("error 500 del servidor NO es rechazo",  sesionRechazada({ name: "AuthApiError", status: 500 }), false);
eq("error sin status NO es rechazo",        sesionRechazada(new TypeError("Load failed")), false);
eq("sin error no hay rechazo",              sesionRechazada(null), false);
eq("token de renovación inválido SÍ",
   sesionRechazada({ name: "AuthApiError", status: 400, code: "refresh_token_not_found" }), true);
eq("usuario borrado SÍ",
   sesionRechazada({ name: "AuthApiError", status: 403, code: "user_not_found" }), true);
eq("JWT rechazado SÍ",                      sesionRechazada({ name: "AuthApiError", status: 401 }), true);
eq("sesión ausente SÍ",
   sesionRechazada({ name: "AuthSessionMissingError", status: 400 }), true);

console.log(fallos ? `\n${fallos} FALLAN` : "\nTodas pasan ✓");
process.exit(fallos ? 1 : 0);
