/**
 * dev/simulador-programador.js — Simulacro del modulo programador (docs/programador.md, 02/12/2026).
 *
 *   GET  /programador                          {"accesos":["entregar","seguimiento"]}, como texto con JSON adentro
 *   GET  /programador/pendientes?fecha=        las facturas y boletas de ese dia que se pueden programar
 *   POST /programador/entregar                 { documento }: programar una
 *   GET  /programador/seguimiento?fecha=       en que va dentro del almacen lo ya programado
 *
 * Lo comparten dev/servidor.js y dev/pruebas/probar-programador.js. Reproduce lo que importa del documento:
 *
 *   · grupos 20 y 25; el 34 (y cualquier otro) recibe `403 sin permiso` y `accesos` vacio
 *   · el grupo 25 casi no factura a su nombre: sus dos listas salen vacias, como en bdnava08. La demo lo apaga
 *     (`estado.vacio25 = false`) para que el 25 tambien vea facturas de prueba
 *   · pendientes: 15 dias corridos hacia atras (`desde`/`hasta`), sin las anuladas, con guia, de ventanilla Piura,
 *     de otro almacen, ya programadas ni las que solo llevan flete; de la registrada mas tarde a la mas temprana
 *   · entregar: los rechazos en el orden de la seccion 7; dos veces la misma da `409 factura ya programada`;
 *     `zonas` con `desconocido` y `lineas_sin_zona`; lo programado pasa al seguimiento como PROGRAMADO
 *   · seguimiento: 16 dias de programado, `resumen`, etapas por entrega (ventanilla 5 pasos, Lima y provincia 7),
 *     `RETIRADO`, `horas` y `zonas`; puede volver atras (`reabrir`); `503 almacen ocupado` cuando se pide
 *
 * Los clientes y documentos son inventados, y los `msg` tambien: las pantallas no deben depender de ellos.
 * `avanzar` mueve un documento un paso, como lo haria el programa del almacen; la demo lo llama sola cada tanto.
 */
"use strict";

const marcas = require("./simulador-marcas");

const S = marcas.estado;

const CON_PERMISO = ["COBERTURA", "CARTERA", "ESPECIALISTA", "JEFATURA"];
const GRUPO_25 = ["ESPECIALISTA", "JEFATURA"];

const DIAS_PENDIENTES = 15;
const DIAS_SEGUIMIENTO = 16;

const ok = (cuerpo) => ({ status: 200, cuerpo: Object.assign({ status: "ok", codigo: 0 }, cuerpo) });
const error = (status, nombre, codigo, msg) => ({ status: status, cuerpo: { status: nombre, codigo: codigo, msg: msg } });

const ENTREGAS = { 1: "ventanilla", 3: "Lima", 4: "provincia", 6: "ventanilla Piura" };
const ALMACENES = { "01": "Principal", "08": "M&M", "02": "Principal B" };
const PROGRAMABLES = { entregas: [1, 3, 4], almacenes: ["01", "08"] };

const TRANSPORTISTAS = {
    T0001: "COMPUDISKETT S.R.L.",
    T0106: "TRANSPORTES \"SHALOM EXPRESS S.A.C.\"",
    T0044: "OLVA COURIER S.A.C."
};

/* El recorrido de cada entrega (seccion 6). */
const PASOS_VENTANILLA = ["PROGRAMADO", "IMPRESO", "EN_PICKING", "POR_CHECKING", "TERMINADO"];
const PASOS_DESPACHO = ["PROGRAMADO", "IMPRESO", "EN_PICKING", "POR_CHECKING", "POR_CHECK_DE_DESPACHO", "POR_EMBALAR", "TERMINADO"];
const pasosDe = (tipent) => (tipent === 1 ? PASOS_VENTANILLA : PASOS_DESPACHO);

const DESCRIPCION = {
    PROGRAMADO: "Esperando que el almacen lo tome",
    IMPRESO: "Ya salio la hoja de picking",
    EN_PICKING: "Se esta armando el pedido",
    POR_CHECKING: "Picking terminado: falta el checking",
    POR_CHECK_DE_DESPACHO: "Salio del almacen: falta el check de despacho",
    POR_EMBALAR: "En despacho: falta embalar",
    RETIRADO: "Documento retirado o anulado en el almacen"
};
const descripcion = (etapa, tipent) => etapa === "TERMINADO"
    ? (tipent === 1 ? "Listo: puede recogerlo en ventanilla" : "Embalado: sale en los carros de despacho")
    : DESCRIPCION[etapa];

/* La hora que marca cada etapa al alcanzarse. */
const HORA_DE = {
    IMPRESO: "impreso", EN_PICKING: "picking", POR_CHECK_DE_DESPACHO: "checking", POR_EMBALAR: "check_despacho"
};

/* ------------------------------------------------------------- fechas */

const dosDigitos = (n) => String(n).padStart(2, "0");
const iso = (d) => d.getFullYear() + "-" + dosDigitos(d.getMonth() + 1) + "-" + dosDigitos(d.getDate());

/* «Hoy», en hora local. Las pruebas lo fijan con `estado.hoy`. */
function hoyDate() {
    if (estado.hoy) {
        const p = estado.hoy.split("-").map(Number);
        return new Date(p[0], p[1] - 1, p[2], 12);
    }
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12);
}
const diasAtras = (n) => { const d = hoyDate(); d.setDate(d.getDate() - n); return iso(d); };
function ahora() {
    if (estado.hora) return estado.hora;
    const d = new Date();
    return dosDigitos(d.getHours()) + ":" + dosDigitos(d.getMinutes());
}

function fechaValida(f) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f);
    if (!m) return false;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3];
}

/* ------------------------------------------------------------- los datos */

/**
 * Las facturas y boletas del vendedor de la demo (grupo 20). `dias` es cuantos dias atras se emitio; `zonas`, la zona
 * de cada linea con producto (el flete no cuenta). Las marcadas con `anulada`, `guia`, `ajena` o `soloFlete`, las de
 * ventanilla Piura (6) o de Principal B (02) y las de mas de 15 dias no salen en la lista: sirven para los rechazos.
 */
function semillaFacturas() {
    const f = (documento, dias, hora, cliente, tipent, codtra, alm, moneda, total, zonas, extra) => Object.assign({
        documento, tipo: documento[0] === "B" ? "boleta" : "factura", dias, hora,
        cliente: { codcli: cliente[0], nomcli: cliente[1] }, tipent, codtra, alm, moneda, total, zonas
    }, extra || {});

    return [
        f("F009-0656210", 0, "15:42", ["C30112", "OFICINA TOTAL S.A.C."], 3, "T0001", "01", "D", 4520.75, ["Z1", "Z2"]),
        f("B007-0011501", 0, "11:20", ["C30480", "CARLOS MENDOZA RIVAS"], 4, "T0106", "01", "S", 1180, ["Z1", "Z2", "desconocido"]),
        f("F009-0656201", 0, "09:59", ["C30087", "INVERSIONES LOS ROBLES E.I.R.L."], 1, "T0001", "08", "D", 230.1, ["Z3"]),
        f("F009-0656150", 1, "10:05", ["C30087", "INVERSIONES LOS ROBLES E.I.R.L."], 1, "T0001", "01", "D", 99.5, ["Z2"]),
        f("F009-0656099", 3, "16:10", ["C30251", "TECNO SUR E.I.R.L."], 4, "T0044", "01", "D", 860, ["desconocido", "desconocido"]),
        f("F009-0655800", 15, "08:31", ["C30112", "OFICINA TOTAL S.A.C."], 3, "T0001", "01", "D", 75, ["Z1"]),

        /* No salen en la lista. */
        f("F009-0655700", 16, "12:00", ["C30112", "OFICINA TOTAL S.A.C."], 3, "T0001", "01", "D", 120, ["Z1"]),
        f("F009-0656180", 0, "08:15", ["C30251", "TECNO SUR E.I.R.L."], 3, "T0001", "01", "D", 310, ["Z2"], { anulada: true }),
        f("F008-0013994", 2, "13:30", ["C30251", "TECNO SUR E.I.R.L."], 3, "T0001", "01", "D", 540, ["Z1"], { guia: true }),
        f("B007-0011442", 1, "17:05", ["C30480", "CARLOS MENDOZA RIVAS"], 6, "T0001", "01", "S", 45, ["Z1"]),
        f("F009-0656998", 1, "10:40", ["C30087", "INVERSIONES LOS ROBLES E.I.R.L."], 3, "T0001", "02", "D", 1500, ["Z1"]),
        f("F009-0656300", 0, "14:00", ["C30112", "OFICINA TOTAL S.A.C."], 3, "T0001", "01", "D", 15, [], { soloFlete: true }),
        f("F008-0013979", 0, "09:00", ["C39999", "CLIENTE DE OTRO VENDEDOR S.A."], 3, "T0001", "01", "D", 900, ["Z1"], { ajena: true })
    ];
}

/**
 * Lo que el vendedor ya programo. `dias` es cuando se programo; `etapa`, en que va. Las horas se arman de la etapa.
 */
function semillaSeguimiento() {
    const s = (documento, dias, hora, cliente, tipent, alm, etapa, zonas) => ({
        documento, dias, hora, cliente: { codcli: cliente[0], nomcli: cliente[1] }, tipent, alm, etapa,
        zonas: zonas || { confirmadas: 0, total: 1 }
    });

    const lista = [
        s("F009-0657008", 0, "08:52", ["C30311", "SISTEMAS DEL NORTE E.I.R.L."], 4, "01", "EN_PICKING", { confirmadas: 1, total: 2 }),
        s("F009-0656990", 0, "08:30", ["C30112", "OFICINA TOTAL S.A.C."], 3, "08", "POR_CHECKING", { confirmadas: 1, total: 1 }),
        s("F009-0656500", 0, "08:05", ["C30087", "INVERSIONES LOS ROBLES E.I.R.L."], 3, "01", "PROGRAMADO", { confirmadas: 0, total: 2 }),
        s("B007-0011480", 1, "17:40", ["C30480", "CARLOS MENDOZA RIVAS"], 1, "01", "IMPRESO", { confirmadas: 0, total: 1 }),
        s("F009-0656800", 2, "15:20", ["C30251", "TECNO SUR E.I.R.L."], 4, "01", "POR_EMBALAR", { confirmadas: 2, total: 2 }),
        s("F009-0656747", 1, "10:09", ["C30520", "COMERCIAL ANDINA S.R.L."], 3, "08", "TERMINADO", { confirmadas: 1, total: 1 }),
        s("F009-0656702", 2, "09:15", ["C30087", "INVERSIONES LOS ROBLES E.I.R.L."], 1, "01", "TERMINADO", { confirmadas: 1, total: 1 }),
        s("F009-0656650", 3, "11:00", ["C30311", "SISTEMAS DEL NORTE E.I.R.L."], 4, "01", "RETIRADO", { confirmadas: 0, total: 2 }),
        s("F009-0655900", 16, "16:00", ["C30520", "COMERCIAL ANDINA S.R.L."], 3, "01", "TERMINADO", { confirmadas: 1, total: 1 }),
        /* Programada hace 17 dias: ya no sale. */
        s("F009-0655850", 17, "10:00", ["C30520", "COMERCIAL ANDINA S.R.L."], 3, "01", "TERMINADO", { confirmadas: 1, total: 1 })
    ];
    return lista;
}

/* Las horas de las etapas ya pasadas: el dia en que se programo, unos minutos despues cada una. Se arman al leer
   (con el «hoy» de ese momento) hasta que el almacen mueve el documento: desde ahi quedan fijas en `horas`. */
function horasHasta(d) {
    const horas = { impreso: null, picking: null, checking: null, check_despacho: null, embalado: null };
    if (d.etapa === "RETIRADO") return horas;
    const pasos = pasosDe(d.tipent);
    const hasta = pasos.indexOf(d.etapa);
    const [h, m] = d.hora.split(":").map(Number);
    const fecha = diasAtras(d.dias);
    for (let i = 1; i <= hasta; i++) {
        const t = h * 60 + m + i * 7;
        const marca = fecha + " " + dosDigitos(Math.floor(t / 60) % 24) + ":" + dosDigitos(t % 60);
        const etapa = pasos[i];
        if (HORA_DE[etapa]) horas[HORA_DE[etapa]] = marca;
        if (etapa === "TERMINADO") horas[d.tipent === 1 ? "checking" : "embalado"] = marca;
    }
    return horas;
}

const estado = {
    hoy: null,              // "AAAA-MM-DD" para fijar el dia (pruebas); null = el de verdad
    hora: null,             // "HH:MM" de la programacion; null = la de verdad
    facturas: semillaFacturas(),
    seguimiento: semillaSeguimiento(),
    forzar: null,           // { status, nombre, codigo, msg }: la proxima programacion responde esto
    ocupado: 0,             // cuantas lecturas de seguimiento mas responden `503 almacen ocupado`
    vacio25: true,          // el grupo 25 sin facturas, como en bdnava08; la demo lo pone en false
    llamadas: []
};

function reiniciar() {
    estado.hoy = null;
    estado.hora = null;
    estado.facturas = semillaFacturas();
    estado.seguimiento = semillaSeguimiento();
    estado.forzar = null;
    estado.ocupado = 0;
    estado.vacio25 = true;
    estado.llamadas = [];
}

const conPermiso = () => CON_PERMISO.indexOf(S.rol) !== -1;
const sinPermiso = () => error(403, "sin permiso", 3, "tu grupo no tiene el modulo programador");
/* El grupo 25 casi no factura a su nombre: en las pruebas, nada (salvo que se apague `vacio25`). */
const propias = () => !estado.vacio25 || GRUPO_25.indexOf(S.rol) === -1;

/* ------------------------------------------------------------- accesos */

function accesos() {
    return { accesos: conPermiso() ? ["entregar", "seguimiento"] : [] };
}

/* ------------------------------------------------------------- pendientes */

const programada = (doc) => estado.seguimiento.some((s) => s.documento === doc);

function listable(f) {
    return !f.anulada && !f.guia && !f.ajena && !f.soloFlete &&
        PROGRAMABLES.entregas.indexOf(f.tipent) !== -1 && PROGRAMABLES.almacenes.indexOf(f.alm) !== -1 &&
        !programada(f.documento) && f.dias <= DIAS_PENDIENTES;
}

const fila = (f) => ({
    documento: f.documento,
    tipo: f.tipo,
    fecha: diasAtras(f.dias),
    registro: diasAtras(f.dias) + " " + f.hora,
    cliente: Object.assign({}, f.cliente),
    entrega: { tipent: f.tipent, nombre: ENTREGAS[f.tipent] },
    transportista: { codtra: f.codtra, nombre: TRANSPORTISTAS[f.codtra] },
    almacen: { codigo: f.alm, nombre: ALMACENES[f.alm] },
    moneda: f.moneda,
    total: f.total
});

/* `fecha` que no es un dia de verdad, o fuera de [desde, hasta]. */
function validarFecha(fecha, dias) {
    const desde = diasAtras(dias), hasta = diasAtras(0);
    if (fecha === undefined || fecha === null || fecha === "") return { desde, hasta };
    if (!fechaValida(String(fecha))) return { error: error(400, "fecha invalida", 2, "la fecha debe tener la forma AAAA-MM-DD") };
    if (fecha < desde || fecha > hasta) {
        return { error: error(400, "fecha fuera de rango", 2, "solo se puede consultar desde el " + desde + " hasta hoy") };
    }
    return { desde, hasta, fecha };
}

function pendientes(q) {
    q = q || {};
    estado.llamadas.push({ ruta: "pendientes", consulta: q });
    if (!conPermiso()) return sinPermiso();

    const v = validarFecha(q.fecha, DIAS_PENDIENTES);
    if (v.error) return v.error;
    const dia = v.fecha || v.hasta;

    const data = !propias() ? [] : estado.facturas
        .filter((f) => listable(f) && diasAtras(f.dias) === dia)
        .map(fila)
        .sort((a, b) => (a.registro < b.registro ? 1 : a.registro > b.registro ? -1 : 0));

    return ok({ fecha: dia, desde: v.desde, hasta: v.hasta, data });
}

/* ------------------------------------------------------------- entregar */

const DOCUMENTO = /^[FB]\d{3}-\d{7}$/;

function entregar(d) {
    d = d || {};
    estado.llamadas.push({ ruta: "entregar", cuerpo: d });
    if (!conPermiso()) return sinPermiso();

    const doc = String(d.documento || "").trim().toUpperCase();
    if (!DOCUMENTO.test(doc)) return error(400, "factura invalida", 2, "el documento debe tener la forma F009-0649171");

    if (estado.forzar) {
        const x = estado.forzar;
        estado.forzar = null;
        return error(x.status, x.nombre, x.codigo || (x.status >= 500 ? 1 : 3), x.msg);
    }

    const f = estado.facturas.find((x) => x.documento === doc);
    /* El orden de la seccion 7: desconocida, anulada, con guia, entrega, almacen, ya programada, fuera de plazo. */
    if (!f || f.ajena || !propias()) return error(403, "factura desconocida", 3, "la factura no existe o no es tuya");
    if (f.anulada) return error(409, "factura anulada", 3, "la factura " + doc + " fue anulada");
    if (f.guia) return error(409, "factura con guia", 3, "el almacen ya atendio la factura " + doc);
    if (PROGRAMABLES.entregas.indexOf(f.tipent) === -1) {
        return error(409, "entrega no programable", 3, "solo se programan entregas por ventanilla, Lima o provincia");
    }
    if (PROGRAMABLES.almacenes.indexOf(f.alm) === -1) {
        return error(409, "almacen no programable", 3, "solo se programan facturas de los almacenes Principal y M&M");
    }
    if (programada(doc)) return error(409, "factura ya programada", 3, "la factura " + doc + " ya esta en la cola del almacen");
    if (f.dias > DIAS_PENDIENTES) return error(409, "factura fuera de plazo", 3, "la factura " + doc + " tiene mas de 15 dias");
    if (f.soloFlete || !f.zonas.length) return error(409, "factura sin productos", 3, "la factura solo tiene el flete");

    const zonas = f.zonas.filter((z, i, a) => a.indexOf(z) === i).sort((a, b) =>
        (a === "desconocido") - (b === "desconocido") || (a < b ? -1 : a > b ? 1 : 0));
    const hora = ahora();

    estado.seguimiento.unshift({
        documento: doc, dias: 0, hora: hora, cliente: Object.assign({}, f.cliente), tipent: f.tipent, alm: f.alm,
        etapa: "PROGRAMADO", zonas: { confirmadas: 0, total: zonas.length },
        horas: { impreso: null, picking: null, checking: null, check_despacho: null, embalado: null }
    });

    return ok({
        documento: doc,
        tipo: f.tipo,
        programado: { fecha: diasAtras(0), hora: hora, estado: "NO COMENSADO" },
        cliente: Object.assign({}, f.cliente),
        entrega: { tipent: f.tipent, nombre: ENTREGAS[f.tipent] },
        transportista: { codtra: f.codtra, nombre: TRANSPORTISTAS[f.codtra] },
        almacen: { codigo: f.alm, nombre: ALMACENES[f.alm] },
        zonas: zonas,
        lineas_sin_zona: f.zonas.filter((z) => z === "desconocido").length
    });
}

/* ------------------------------------------------------------- seguimiento */

function seguimiento(q) {
    q = q || {};
    estado.llamadas.push({ ruta: "seguimiento", consulta: q });
    if (!conPermiso()) return sinPermiso();

    const v = validarFecha(q.fecha, DIAS_SEGUIMIENTO);
    if (v.error) return v.error;

    if (estado.ocupado > 0) {
        estado.ocupado--;
        return error(503, "almacen ocupado", 1, "el almacen esta actualizando esos documentos; intenta en unos segundos");
    }

    const data = !propias() ? [] : estado.seguimiento
        .filter((s) => s.dias <= DIAS_SEGUIMIENTO && (!v.fecha || diasAtras(s.dias) === v.fecha))
        .map((s) => ({
            documento: s.documento,
            programado: { fecha: diasAtras(s.dias), hora: s.hora },
            cliente: Object.assign({}, s.cliente),
            entrega: { tipent: s.tipent, nombre: ENTREGAS[s.tipent] },
            almacen: { codigo: s.alm, nombre: ALMACENES[s.alm] },
            etapa: s.etapa,
            descripcion: descripcion(s.etapa, s.tipent),
            cerrado: s.etapa === "TERMINADO" || s.etapa === "RETIRADO",
            zonas: Object.assign({}, s.zonas),
            horas: Object.assign({}, s.horas || horasHasta(s))
        }))
        .sort((a, b) => {
            const ka = a.programado.fecha + " " + a.programado.hora, kb = b.programado.fecha + " " + b.programado.hora;
            return ka < kb ? 1 : ka > kb ? -1 : 0;
        });

    return ok({
        fecha: v.fecha || null,
        desde: v.desde,
        hasta: v.hasta,
        resumen: {
            en_curso: data.filter((x) => !x.cerrado).length,
            terminados: data.filter((x) => x.etapa === "TERMINADO").length,
            retirados: data.filter((x) => x.etapa === "RETIRADO").length
        },
        data
    });
}

/* ------------------------------------------------------------- el almacen */

/** Un paso mas para ese documento, como lo haria el programa del almacen. En EN_PICKING, primero las zonas. */
function avanzar(documento) {
    const s = estado.seguimiento.find((x) => x.documento === documento);
    if (!s || s.etapa === "TERMINADO" || s.etapa === "RETIRADO") return false;
    if (!s.horas) s.horas = horasHasta(s);
    if (s.etapa === "EN_PICKING" && s.zonas.confirmadas < s.zonas.total - 1) {
        s.zonas.confirmadas++;
        return true;
    }
    const pasos = pasosDe(s.tipent);
    s.etapa = pasos[pasos.indexOf(s.etapa) + 1];
    if (s.etapa === "POR_CHECKING") s.zonas.confirmadas = s.zonas.total;
    marcarHora(s);
    return true;
}

function marcarHora(s) {
    const marca = diasAtras(0) + " " + ahora();
    if (HORA_DE[s.etapa]) s.horas[HORA_DE[s.etapa]] = marca;
    if (s.etapa === "TERMINADO") s.horas[s.tipent === 1 ? "checking" : "embalado"] = marca;
}

/** El almacen la saca de la cola. */
function retirar(documento) {
    const s = estado.seguimiento.find((x) => x.documento === documento);
    if (s) s.etapa = "RETIRADO";
}

/** Un administrador cambia la entrega a Lima: una de ventanilla ya terminada vuelve a `POR_CHECK_DE_DESPACHO`. */
function reabrir(documento) {
    const s = estado.seguimiento.find((x) => x.documento === documento);
    if (!s) return;
    if (!s.horas) s.horas = horasHasta(s);
    s.tipent = 3;
    s.etapa = "POR_CHECK_DE_DESPACHO";
    s.horas.embalado = null;
}

/** Para la demo: un paso del primer documento en curso que no se movio la ultima vez (en ronda). */
let ronda = 0;
function avanzarAlguno() {
    const enCurso = estado.seguimiento.filter((s) => s.dias <= DIAS_SEGUIMIENTO && s.etapa !== "TERMINADO" && s.etapa !== "RETIRADO");
    if (!enCurso.length) return null;
    const s = enCurso[ronda++ % enCurso.length];
    avanzar(s.documento);
    return s.documento + " → " + s.etapa;
}

module.exports = {
    estado, reiniciar, accesos, pendientes, entregar, seguimiento, avanzar, avanzarAlguno, retirar, reabrir,
    PASOS_VENTANILLA, PASOS_DESPACHO
};
