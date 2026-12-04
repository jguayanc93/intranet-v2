/**
 * Prueba del programador (docs/programador.md, 02/12/2026): mandar facturas al almacen y seguirlas.
 *
 * Recorre la pagina real (programador/programador_entregar.html) y el hub (programador.html) contra el simulacro
 * compartido dev/simulador-programador.js:
 *
 *   · el catalogo y el hub: dos tarjetas, «Por programar» y «En el almacen», a la misma pagina
 *   · las pestañas segun los accesos; el grupo 34 sin permiso; el 25 con sus listas vacias
 *   · por programar: el dia y su rango (lo dice el backend), las filas, el orden, la confirmacion, lo que viaja,
 *     las zonas y `lineas_sin_zona`, el boton ocupado, cada rechazo (se quita la fila o no), sin red
 *   · en el almacen: la barra de pasos (5 en ventanilla, 7 en Lima y provincia), el texto del paso, las zonas del
 *     picking, RETIRADO aparte, las horas, en curso primero y lo cerrado aparte, el contador
 *   · sin refresco automatico (decision del 03/12): ningun reloj, ni al volver a la pantalla; «Actualizar» vuelve a
 *     preguntar, avisa lo que se cerro y pinta siempre lo ultimo (una reabierta vuelve a en curso y avisa de nuevo);
 *     `503 almacen ocupado` y otros errores dejan lo que se ve y piden volver a tocar
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const marcasSim = require("../simulador-marcas");
const prog = require("../simulador-programador");

const RAIZ = path.resolve(__dirname, "..", "..");
const HOY = "2026-12-02";

let fallos = 0;
function ok(etiqueta, real, esperado) {
    const bien = JSON.stringify(real) === JSON.stringify(esperado);
    if (!bien) fallos++;
    console.log(`${bien ? "  ok  " : " FALLA"} ${etiqueta}`);
    if (!bien) console.log(`         esperado: ${JSON.stringify(esperado)}\n         real:     ${JSON.stringify(real)}`);
}

/* =====================================================================
 * El backend simulado
 * =================================================================== */
let llamadas = [];
let sinRed = false;               // la proxima programacion no llega
let retener = {};                 // ruta → { soltar }: la proxima respuesta de esa ruta espera a que se suelte
let falloSeguimiento = false;     // la proxima lectura de seguimiento da 500
let accesosForzados = null;

function respuesta(obj, status, doble) {
    const cuerpo = doble ? JSON.stringify(JSON.stringify(obj)) : JSON.stringify(obj);
    return Promise.resolve({
        status: status || 200, ok: (status || 200) < 400, statusText: "",
        text: () => Promise.resolve(cuerpo)
    });
}

function responder(url, opciones) {
    const u = new URL(url);
    const ruta = u.pathname.replace(/^\/v1/, "");
    const consulta = {};
    u.searchParams.forEach((v, k) => { consulta[k] = v; });
    const cuerpo = opciones && opciones.body ? JSON.parse(opciones.body) : null;
    llamadas.push({ ruta, consulta, cuerpo, metodo: (opciones && opciones.method) || "GET" });

    if (ruta === "/vendedor") {
        return respuesta({ status: "ok", codigo: 0, data: { programador: "x" }, nombre: "FIORELLA BENITES", tipo: S.rol }, 200, true);
    }
    /* Como siempre: un texto con JSON adentro (seccion 2). */
    if (ruta === "/programador") return respuesta(accesosForzados ? { accesos: accesosForzados } : prog.accesos(), 200, true);

    let r = null;
    if (ruta === "/programador/pendientes") r = () => prog.pendientes(consulta);
    if (ruta === "/programador/seguimiento") {
        if (falloSeguimiento) {
            falloSeguimiento = false;
            return respuesta({ status: "error query", codigo: 1, msg: "fallo de base" }, 500);
        }
        r = () => prog.seguimiento(consulta);
    }
    if (ruta === "/programador/entregar") {
        if (sinRed) { sinRed = false; return Promise.reject(new TypeError("Failed to fetch")); }
        r = () => prog.entregar(cuerpo);
    }
    if (r) {
        if (retener[ruta]) {
            const h = retener[ruta];
            delete retener[ruta];
            return new Promise((res) => { h.soltar = () => { const x = r(); res(respuesta(x.cuerpo, x.status)); }; });
        }
        const x = r();
        return respuesta(x.cuerpo, x.status);
    }
    return respuesta({ msg: "no simulado: " + ruta }, 404);
}

const S = marcasSim.estado;

/* =====================================================================
 * Montar la pagina real
 * =================================================================== */
function leer(rel) { return fs.readFileSync(path.join(RAIZ, rel), "utf8"); }

async function montar(pagina, consulta, ahora) {
    let html = leer(pagina);
    const scripts = [...html.matchAll(/<script src="\/([^"]+)"><\/script>/g)].map((m) => m[1]);
    html = html.replace(/<script src="\/[^"]+"><\/script>/g, "");

    const dom = new JSDOM(html, { url: "http://127.0.0.1:8080/" + pagina + (consulta || ""), runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;

    /* El 02/12/2026 a las 9: «Actualizado a las 09:00». */
    const Real = w.Date;
    const t = (ahora || new Date(2026, 11, 2, 9)).getTime();
    w.Date = class extends Real {
        constructor(...a) { if (a.length) super(...a); else super(t); }
        static now() { return t; }
    };

    /* Los temporizadores largos (lo que dura un aviso) no corren solos: asi se ve si alguien dejo un reloj para volver a preguntar. */
    const relojes = [];
    let siguiente = 1e6;
    const setReal = w.setTimeout.bind(w), clearReal = w.clearTimeout.bind(w);
    w.setTimeout = (fn, ms, ...a) => {
        if (ms >= 5000) { const id = siguiente++; relojes.push({ id, fn, ms }); return id; }
        return setReal(fn, ms, ...a);
    };
    w.clearTimeout = (id) => {
        const i = relojes.findIndex((x) => x.id === id);
        if (i !== -1) relojes.splice(i, 1); else clearReal(id);
    };

    let oculto = false;
    Object.defineProperty(w.document, "hidden", { get: () => oculto });

    w.console.warn = () => {};
    w.console.error = () => {};
    w.fetch = (url, opciones) => responder(String(url), opciones);
    w.HTMLElement.prototype.scrollIntoView = function () {};

    for (const rel of scripts) {
        try { w.eval(leer(rel)); }
        catch (e) { console.log(`  FALLA  ${rel}: ${e.message}`); fallos++; }
    }

    await pausa(40);
    return {
        w, doc: w.document, relojes,
        ocultar: (v) => { oculto = v; },
        relojesLargos: () => relojes.filter((x) => x.ms > 10000).length
    };
}

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
const clic = (p, n) => n.dispatchEvent(new p.w.MouseEvent("click", { bubbles: true }));
const sinNbsp = (t) => t.replace(/[  ]/g, " ").replace(/\s+/g, " ").trim();
const texto = (n) => (n ? sinNbsp(n.textContent) : null);
const $ = (p, id) => p.doc.getElementById(id);
const visible = (n) => !!n && !n.classList.contains("hidden");

/* El vendedor toca «Actualizar». */
async function actualizar(p) {
    clic(p, p.doc.getElementById("btn-actualizar"));
    await pausa(40);
}

const filasPendientes = (p) => [...p.doc.querySelectorAll("#pendientes > li")].map((li) => li.id.replace("fila-", ""));
const datosDe = (li) => [...li.querySelectorAll(".cdk-dato")].map(texto);
const enCurso = (p) => [...p.doc.querySelectorAll("#en-curso > li")].map((li) => li.id.replace("seg-", ""));
const cerrados = (p) => [...p.doc.querySelectorAll("#lista-cerrados > li")].map((li) => li.id.replace("seg-", ""));
const barra = (p, doc) => {
    const ol = $(p, "etapas-" + doc);
    return ol ? [...ol.children].map((li) => li.classList.contains("cdk-etapas__paso--hecho") ? "hecho"
                                          : li.classList.contains("cdk-etapas__paso--actual") ? "actual" : "·").join(" ") : null;
};
const toasts = (p) => [...p.doc.querySelectorAll(".cdk-toast__texto")].map(texto);
const modal = (p) => ({ titulo: texto(p.doc.querySelector(".cdk-modal__titulo")), mensaje: texto(p.doc.querySelector(".cdk-modal__mensaje")) });
const hayModal = (p) => !!p.doc.querySelector(".cdk-modal__titulo");
async function botonModal(p, cual) {
    const b = p.doc.querySelectorAll(".cdk-modal__acciones .cdk-boton");
    clic(p, cual === "confirmar" ? b[b.length - 1] : b[0]);
    await pausa(30);
}
const de = (ruta) => llamadas.filter((l) => l.ruta === ruta);
const ultima = (ruta) => { const l = de(ruta); return l.length ? l[l.length - 1] : null; };

async function cambiarDia(p, id, valor) {
    $(p, id).value = valor;
    $(p, id).dispatchEvent(new p.w.Event("change", { bubbles: true }));
    await pausa(30);
}

async function programar(p, doc) {
    clic(p, $(p, "programar-" + doc));
    await pausa(10);
    await botonModal(p, "confirmar");
}

function preparar(rol) {
    marcasSim.reiniciar(rol || "CARTERA");
    prog.reiniciar();
    prog.estado.hoy = HOY;
    prog.estado.hora = "11:40";
    llamadas = [];
    sinRed = false;
    retener = {};
    falloSeguimiento = false;
    accesosForzados = null;
}

const PAGINA = "programador/programador_entregar.html";

(async () => {
    /* =================================================================
     * El catalogo y el hub
     * =============================================================== */
    console.log("\n— el catalogo y el hub: dos tarjetas a la misma pagina —");
    {
        preparar();
        const p = await montar("programador.html");
        const tarjetas = [...p.doc.querySelectorAll("#cdk-acciones a.cdk-tarjeta")];
        ok("dos tarjetas", tarjetas.map((a) => texto(a.querySelector(".cdk-tarjeta__titulo"))), ["Por programar", "En el almacén"]);
        ok("las dos a la pagina nueva, la segunda en su pestaña", tarjetas.map((a) => a.getAttribute("href").replace(/^.*\/programador\//, "")),
           ["programador_entregar.html", "programador_entregar.html?ver=almacen"]);
        ok("el subtitulo del hub", texto(p.doc.querySelector(".cdk-cabecera__sub")), "Manda tus facturas y boletas al almacén y sigue en qué van");
        ok("retirar y reprogramar ya no existen", [p.w.CDK.catalogo.acceso("programador", "retirar"), p.w.CDK.catalogo.acceso("programador", "reprogramar")], [null, null]);
        ok("no se carga la pagina vieja: sin Tailwind ni rutas viejas", /tailwind|caminos\/rutas|factura_programar/.test(leer(PAGINA)), false);
    }

    /* =================================================================
     * Por programar
     * =============================================================== */
    console.log("\n— por programar: hoy, el rango y las filas —");
    {
        preparar();
        const p = await montar(PAGINA);

        ok("las dos pestañas, la de programar activa", [visible($(p, "pestana-programar")), visible($(p, "pestana-almacen")),
            $(p, "pestana-programar").getAttribute("aria-selected"), visible($(p, "seccion-programar")), visible($(p, "seccion-almacen"))],
           [true, true, "true", true, false]);
        ok("pide pendientes sin fecha: hoy lo decide el backend", de("/programador/pendientes")[0].consulta, {});
        ok("el dia y su rango, los del backend", [$(p, "dia").value, $(p, "dia").min, $(p, "dia").max], [HOY, "2026-11-17", HOY]);
        ok("lo dice", texto($(p, "dia-rango")), "Se pueden programar las de los últimos 15 días: del 17/11/2026 al 02/12/2026.");
        ok("la registrada mas tarde primero", filasPendientes(p), ["F009-0656210", "B007-0011501", "F009-0656201"]);
        prog.estado.facturas.reverse();
        ok("el simulacro ordena el, no la semilla", prog.pendientes({}).cuerpo.data.map((f) => f.documento), ["F009-0656210", "B007-0011501", "F009-0656201"]);
        prog.estado.facturas.reverse();
        ok("cuantas", texto($(p, "pendientes-cuantas")), "3 por programar.");

        const fila = $(p, "fila-F009-0656210");
        ok("documento y tipo", texto(fila.querySelector(".cdk-articulo__nombre")), "F009-0656210 · factura");
        ok("el total en su moneda", texto(fila.querySelector(".cdk-articulo__importe")), sinNbsp(p.w.CDK.formato.moneda(4520.75, "D")));
        ok("el cliente", texto(fila.querySelector(".cdk-articulo__detalle")), "OFICINA TOTAL S.A.C.");
        ok("entrega, transportista, almacen y hora", datosDe(fila),
           ["Entrega Lima", "Transportista COMPUDISKETT S.R.L.", "Almacén Principal", "Registrada 15:42"]);
        ok("una boleta en soles, a provincia", [texto($(p, "fila-B007-0011501").querySelector(".cdk-articulo__importe")), datosDe($(p, "fila-B007-0011501"))[0]],
           [sinNbsp(p.w.CDK.formato.moneda(1180, "S")), "Entrega Provincia"]);
        ok("el boton de cada fila", texto($(p, "programar-F009-0656201")), "Programar");

        await cambiarDia(p, "dia", "2026-11-17");
        ok("otro dia: lo pide con su fecha", ultima("/programador/pendientes").consulta, { fecha: "2026-11-17" });
        ok("el ultimo dia del rango", filasPendientes(p), ["F009-0655800"]);
        ok("en singular", texto($(p, "pendientes-cuantas")), "1 por programar.");

        const antes = de("/programador/pendientes").length;
        await cambiarDia(p, "dia", "2026-11-10");
        ok("fuera del rango no viaja", de("/programador/pendientes").length, antes);
        ok("y lo dice", [visible($(p, "error-dia")), texto($(p, "error-dia"))], [true, "Elige un día del 17/11/2026 al 02/12/2026."]);

        await cambiarDia(p, "dia", "2026-11-30");
        ok("un dia sin nada", texto($(p, "lista-pendientes")), "No tienes facturas por programar del 30/11/2026.");
        ok("el error del dia se fue", visible($(p, "error-dia")), false);

        await cambiarDia(p, "dia", HOY);
        ok("de vuelta a hoy", filasPendientes(p).length, 3);

        /* Una respuesta vieja no pisa a la nueva. */
        retener["/programador/pendientes"] = {};
        const lenta = retener["/programador/pendientes"];
        await cambiarDia(p, "dia", "2026-11-17");
        await cambiarDia(p, "dia", "2026-12-01");
        lenta.soltar();
        await pausa(30);
        ok("la lenta (17/11) no pisa la del 01/12", filasPendientes(p), ["F009-0656150"]);
    }

    console.log("\n— programar: la confirmacion, lo que viaja y las zonas —");
    {
        preparar();
        const p = await montar(PAGINA);

        clic(p, $(p, "programar-B007-0011501"));
        await pausa(10);
        ok("se confirma antes", modal(p),
           { titulo: "¿Mandarla al almacén?",
             mensaje: "La boleta B007-0011501, de CARLOS MENDOZA RIVAS, entra en la cola del almacén (Provincia, Principal). " +
                      "Desde aquí no se puede cancelar ni reprogramar: si hubiera que sacarla, lo hace el almacén." });
        await botonModal(p, "cancelar");
        ok("«Todavía no»: no viaja nada", de("/programador/entregar").length, 0);

        retener["/programador/entregar"] = {};
        const h = retener["/programador/entregar"];
        clic(p, $(p, "programar-B007-0011501"));
        await pausa(10);
        await botonModal(p, "confirmar");
        ok("mientras viaja, el boton ocupado", [$(p, "programar-B007-0011501").disabled, texto($(p, "programar-B007-0011501"))], [true, "Mandando…"]);
        clic(p, $(p, "programar-B007-0011501"));
        await pausa(10);
        ok("y un segundo clic no abre otra confirmacion", hayModal(p), false);
        const seguimientos = de("/programador/seguimiento").length;
        h.soltar();
        await pausa(40);

        ok("viaja solo el documento, por POST", [ultima("/programador/entregar").cuerpo, ultima("/programador/entregar").metodo],
           [{ documento: "B007-0011501" }, "POST"]);
        ok("la fila se va", filasPendientes(p), ["F009-0656210", "F009-0656201"]);
        ok("cuando y a que zonas", texto($(p, "programado-texto")), "B007-0011501 quedó programada a las 11:40. Va a las zonas Z1 y Z2 del almacén.");
        ok("el producto sin ubicacion, como aviso suave", texto($(p, "programado-sin-zona")),
           "1 producto todavía no tiene ubicación en el almacén. Igual se programó: lo buscan ellos.");
        ok("el aviso es de que salio bien", $(p, "programado").className, "cdk-aviso cdk-aviso--bien");
        ok("y un toast", toasts(p).includes("B007-0011501 está en la cola del almacén."), true);
        ok("el seguimiento se vuelve a pedir", de("/programador/seguimiento").length, seguimientos + 1);
        ok("y el contador sube", texto($(p, "contador-almacen")), "(6)");

        await programar(p, "F009-0656201");
        ok("una sola zona, en singular y sin aviso de ubicacion", [texto($(p, "programado-texto")), $(p, "programado-sin-zona")],
           ["F009-0656201 quedó programada a las 11:40. Va a la zona Z3 del almacén.", null]);

        await cambiarDia(p, "dia", "2026-11-29");
        await programar(p, "F009-0656099");
        ok("ningun producto ubicado: no dice zonas", texto($(p, "programado-texto")), "F009-0656099 quedó programada a las 11:40.");
        ok("y lo dice en plural", texto($(p, "programado-sin-zona")),
           "2 productos todavía no tienen ubicación en el almacén. Igual se programó: lo buscan ellos.");
        ok("la lista quedo vacia", texto($(p, "lista-pendientes")), "No tienes facturas por programar del 29/11/2026.");

        clic(p, $(p, "programado-ver"));
        await pausa(20);
        ok("«Ver en el almacén» cambia de pestaña", [visible($(p, "seccion-almacen")), $(p, "pestana-almacen").getAttribute("aria-selected"), p.w.location.search],
           [true, "true", "?ver=almacen"]);
        ok("y ahi esta, esperando", texto($(p, "etapa-F009-0656099")), "Paso 1 de 7 · Esperando que el almacen lo tome");
    }

    console.log("\n— los rechazos al programar —");
    {
        preparar();
        const p = await montar(PAGINA);

        prog.entregar({ documento: "F009-0656201" });      // otra pestaña se adelanto
        await programar(p, "F009-0656201");
        ok("ya programada: sin modal, un aviso suave", [hayModal(p), toasts(p).includes("F009-0656201 ya estaba en la cola del almacén.")], [false, true]);
        ok("y la fila se va", filasPendientes(p), ["F009-0656210", "B007-0011501"]);

        prog.estado.facturas.find((f) => f.documento === "F009-0656210").anulada = true;
        await programar(p, "F009-0656210");
        ok("anulada despues de cargar: el titulo y el msg", modal(p), { titulo: "La factura fue anulada", mensaje: "la factura F009-0656210 fue anulada" });
        await botonModal(p, "confirmar");
        ok("se quita la fila", filasPendientes(p), ["B007-0011501"]);

        prog.estado.forzar = { status: 500, nombre: "error query", msg: "fallo de base" };
        await programar(p, "B007-0011501");
        ok("500: no quedo a medias y se puede reintentar", modal(p),
           { titulo: "No se pudo programar", mensaje: "fallo de base. No se pudo programar y no quedó a medias: la factura sigue en la lista. Intenta de nuevo." });
        await botonModal(p, "confirmar");
        ok("la fila se queda, con su boton", [filasPendientes(p), $(p, "programar-B007-0011501").disabled, texto($(p, "programar-B007-0011501"))],
           [["B007-0011501"], false, "Programar"]);

        sinRed = true;
        await programar(p, "B007-0011501");
        ok("sin red: reintentar no la duplica", modal(p).mensaje,
           "No hubo respuesta del servidor. Revisa tu conexión y vuelve a intentarlo: si ya hubiera quedado programada, te lo diremos en vez de mandarla dos veces.");
        await botonModal(p, "confirmar");
        ok("la fila se queda", filasPendientes(p), ["B007-0011501"]);

        prog.estado.forzar = { status: 409, nombre: "factura fuera de plazo", msg: "la factura tiene mas de 15 dias" };
        await programar(p, "B007-0011501");
        ok("fuera de plazo (la lista llevaba abierta desde ayer)", modal(p), { titulo: "Pasó el plazo de 15 días", mensaje: "la factura tiene mas de 15 dias" });
        await botonModal(p, "confirmar");
        ok("se quita", texto($(p, "lista-pendientes")), "No tienes facturas por programar hoy. Puedes mirar otro día de los últimos 15.");

        preparar();
        const q = await montar(PAGINA);
        for (const [status, nombre, titulo] of [[409, "factura con guia", "El almacén ya la atendió"], [403, "factura desconocida", "No se encontró la factura"],
                                                [409, "almacen no programable", "No se puede programar"]]) {
            const fila = filasPendientes(q)[0];
            prog.estado.forzar = { status, nombre, msg: "msg de " + nombre };
            await programar(q, fila);
            ok(nombre + ": su titulo y su msg", modal(q), { titulo, mensaje: "msg de " + nombre });
            await botonModal(q, "confirmar");
            ok(nombre + ": se quita la fila", filasPendientes(q).includes(fila), false);
        }
    }

    /* =================================================================
     * En el almacen
     * =============================================================== */
    console.log("\n— en el almacen: la barra de pasos, en curso primero —");
    {
        preparar();
        const p = await montar(PAGINA, "?ver=almacen");

        ok("?ver=almacen abre esa pestaña", [visible($(p, "seccion-almacen")), visible($(p, "seccion-programar")), $(p, "pestana-almacen").className],
           [true, false, "cdk-pestana es-activa"]);
        ok("pide el seguimiento sin fecha", de("/programador/seguimiento")[0].consulta, {});
        ok("el contador en la pestaña", texto($(p, "pestana-almacen")), "En el almacén (5)");
        ok("en curso, lo programado mas reciente primero", enCurso(p), ["F009-0657008", "F009-0656990", "F009-0656500", "B007-0011480", "F009-0656800"]);
        ok("su titulo", texto($(p, "titulo-curso")), "En curso (5)");
        ok("lo cerrado, aparte", cerrados(p), ["F009-0656747", "F009-0656702", "F009-0656650", "F009-0655900"]);
        ok("su titulo y el resumen", [texto($(p, "titulo-cerrados")), texto($(p, "cerrados").querySelector(".cdk-pista"))],
           ["Terminadas y retiradas (4)", "3 terminadas, 1 retirada."]);
        ok("el rango", texto($(p, "almacen-rango")), "Todo lo que programaste del 16/11/2026 al 02/12/2026.");
        ok("y el calendario limitado a el", [$(p, "dia-almacen").min, $(p, "dia-almacen").max], ["2026-11-16", HOY]);

        const f = $(p, "seg-F009-0657008");
        ok("cliente", texto(f.querySelector(".cdk-articulo__detalle")), "SISTEMAS DEL NORTE E.I.R.L.");
        ok("entrega, almacen y cuando se programo", datosDe(f), ["Entrega Provincia", "Almacén Principal", "Programada 02/12 08:52"]);
        ok("provincia: 7 pasos, en el 3", barra(p, "F009-0657008"), "hecho hecho actual · · · ·");
        ok("dicho en la barra", $(p, "etapas-F009-0657008").getAttribute("aria-label"), "Paso 3 de 7");
        ok("y en texto, con las zonas del picking", texto($(p, "etapa-F009-0657008")), "Paso 3 de 7 · Se esta armando el pedido (1 de 2 zonas)");
        ok("las horas que ya pasaron", [...$(p, "horas-F009-0657008").querySelectorAll("li")].map(texto),
           ["Hoja de picking: 02/12 08:59", "Picking: 02/12 09:06"]);
        ok("lo recien programado no tiene horas", $(p, "horas-F009-0656500"), null);

        ok("ventanilla: 5 pasos", [barra(p, "B007-0011480"), texto($(p, "etapa-B007-0011480"))],
           ["hecho actual · · ·", "Paso 2 de 5 · Ya salio la hoja de picking"]);
        ok("Lima por embalar: el 6 de 7", barra(p, "F009-0656800"), "hecho hecho hecho hecho hecho actual ·");

        ok("terminada: toda la barra hecha", [barra(p, "F009-0656747"), $(p, "etapas-F009-0656747").getAttribute("aria-label")],
           ["hecho hecho hecho hecho hecho hecho hecho", "Terminado"]);
        ok("y su texto, sin «Paso»", [texto($(p, "etapa-F009-0656747")), $(p, "etapa-F009-0656747").className],
           ["Embalado: sale en los carros de despacho", "cdk-etapas__texto cdk-etapas__texto--terminado"]);
        ok("ventanilla terminada", texto($(p, "etapa-F009-0656702")), "Listo: puede recogerlo en ventanilla");
        ok("retirada: fuera de la barra y de otro color", [$(p, "etapas-F009-0656650"), texto($(p, "etapa-F009-0656650")),
            $(p, "etapa-F009-0656650").className, $(p, "seg-F009-0656650").className],
           [null, "Documento retirado o anulado en el almacen", "cdk-etapas__texto cdk-etapas__texto--retirado", "cdk-articulo cdk-articulo--alerta"]);
        ok("lo de hace 17 dias no llega", !!$(p, "seg-F009-0655850"), false);

        ok("dice cuando se actualizo y que hay que tocar para ver mas", texto($(p, "almacen-actualizado")),
           "Actualizado a las 09:00. Toca «Actualizar» para ver si avanzaron.");
        ok("el boton «Actualizar», listo", [visible($(p, "btn-actualizar")), texto($(p, "btn-actualizar")), $(p, "btn-actualizar").disabled],
           [true, "Actualizar", false]);

        clic(p, $(p, "pestana-programar"));
        await pausa(10);
        ok("cambiar de pestaña cambia la direccion", [p.w.location.search, visible($(p, "seccion-programar"))], ["", true]);
    }

    console.log("\n— en el almacen: filtrar por el dia en que se programo —");
    {
        preparar();
        const p = await montar(PAGINA, "?ver=almacen");
        ok("sin dia, no hay «Todos los días»", visible($(p, "btn-todos")), false);
        await cambiarDia(p, "dia-almacen", "2026-12-01");
        ok("pide ese dia", ultima("/programador/seguimiento").consulta, { fecha: "2026-12-01" });
        ok("lo de ese dia", enCurso(p).concat(cerrados(p)), ["B007-0011480", "F009-0656747"]);
        ok("lo dice, y ofrece volver a todos", [texto($(p, "almacen-rango")), visible($(p, "btn-todos"))], ["Solo lo que programaste el 01/12/2026.", true]);
        await cambiarDia(p, "dia-almacen", "2026-11-29");
        ok("un dia con solo una retirada", [texto($(p, "titulo-curso")), cerrados(p)], ["Ninguna en curso", ["F009-0656650"]]);
        ok("sin nada en curso, no invita a actualizar", texto($(p, "almacen-actualizado")), "Actualizado a las 09:00.");
        await cambiarDia(p, "dia-almacen", "2026-11-20");
        ok("un dia sin nada", texto($(p, "lista-curso")), "No programaste facturas el 20/11/2026.");
        clic(p, $(p, "btn-todos"));
        await pausa(30);
        ok("«Todos los días»: sin fecha", [ultima("/programador/seguimiento").consulta, $(p, "dia-almacen").value, enCurso(p).length], [{}, "", 5]);
    }

    console.log("\n— sin refresco automatico: «Actualizar» y los avisos al cerrarse —");
    {
        preparar();
        const p = await montar(PAGINA, "?ver=almacen");
        ok("con algo en curso, no queda ningun reloj para volver a preguntar", p.relojesLargos(), 0);

        prog.avanzar("F009-0656990");                     // Lima: POR_CHECKING → POR_CHECK_DE_DESPACHO, sigue abierta
        let n = de("/programador/seguimiento").length;
        p.ocultar(true);
        p.doc.dispatchEvent(new p.w.Event("visibilitychange"));
        p.ocultar(false);
        p.doc.dispatchEvent(new p.w.Event("visibilitychange"));
        await pausa(40);
        ok("volver a la pantalla no pregunta", de("/programador/seguimiento").length, n);
        ok("y se sigue viendo lo de antes", texto($(p, "etapa-F009-0656990")), "Paso 4 de 7 · Picking terminado: falta el checking");

        retener["/programador/seguimiento"] = {};
        const lenta = retener["/programador/seguimiento"];
        clic(p, $(p, "btn-actualizar"));
        await pausa(20);
        ok("mientras pregunta, el boton ocupado y la lista a la vista", [$(p, "btn-actualizar").disabled, texto($(p, "btn-actualizar")), enCurso(p).length],
           [true, "Actualizando…", 5]);
        clic(p, $(p, "btn-actualizar"));
        await pausa(20);
        ok("un segundo clic no pregunta otra vez", de("/programador/seguimiento").length, n + 1);
        lenta.soltar();
        await pausa(40);
        ok("«Actualizar» pinta el paso nuevo", texto($(p, "etapa-F009-0656990")), "Paso 5 de 7 · Salio del almacen: falta el check de despacho");
        ok("y el boton vuelve", [$(p, "btn-actualizar").disabled, texto($(p, "btn-actualizar"))], [false, "Actualizar"]);
        ok("sin aviso: no se cerro", toasts(p).length, 0);
        ok("y sigue sin reloj", p.relojesLargos(), 0);

        prog.avanzar("F009-0656800");                     // POR_EMBALAR → TERMINADO
        await actualizar(p);
        ok("al cerrarse, el aviso de Lima y provincia", toasts(p), ["F009-0656800 ya está embalada: sale en los carros de despacho."]);
        ok("pasa a lo cerrado, en el orden del backend", [enCurso(p).includes("F009-0656800"), cerrados(p)],
           [false, ["F009-0656747", "F009-0656800", "F009-0656702", "F009-0656650", "F009-0655900"]]);
        ok("y el contador baja", texto($(p, "contador-almacen")), "(4)");

        prog.avanzar("B007-0011480"); prog.avanzar("B007-0011480"); prog.avanzar("B007-0011480");
        prog.retirar("F009-0657008");
        await actualizar(p);
        ok("ventanilla lista, y una retirada", toasts(p).slice(1).sort(),
           ["B007-0011480 está lista para recoger en ventanilla.", "F009-0657008 fue retirada por el almacén."]);

        prog.reabrir("B007-0011480");                     // el almacen la cambia a Lima
        await actualizar(p);
        ok("reabierta: vuelve a en curso, ahora de 7 pasos", [enCurso(p).includes("B007-0011480"), barra(p, "B007-0011480")],
           [true, "hecho hecho hecho hecho actual · ·"]);
        ok("con su entrega nueva", datosDe($(p, "seg-B007-0011480"))[0], "Entrega Lima");
        ok("sin aviso", toasts(p).length, 3);
        prog.avanzar("B007-0011480"); prog.avanzar("B007-0011480");
        await actualizar(p);
        ok("y al cerrarse otra vez, avisa otra vez (embalada)", toasts(p)[3], "B007-0011480 ya está embalada: sale en los carros de despacho.");

        prog.estado.ocupado = 1;
        const antes = enCurso(p);
        n = de("/programador/seguimiento").length;
        await actualizar(p);
        ok("503 almacen ocupado: se ve lo mismo, sin ventana, y pide volver a tocar", [enCurso(p), hayModal(p), texto($(p, "almacen-actualizado"))],
           [antes, false, "El almacén estaba ocupado a las 09:00. Vuelve a tocar «Actualizar» en unos segundos."]);
        ok("y no reintenta solo", [de("/programador/seguimiento").length, p.relojesLargos()], [n + 1, 0]);

        falloSeguimiento = true;
        await actualizar(p);
        ok("otro error: se queda lo que habia y lo dice", [enCurso(p), texto($(p, "almacen-actualizado"))],
           [antes, "No se pudo actualizar a las 09:00. Vuelve a tocar «Actualizar» en un momento."]);
        ok("y el boton sigue sirviendo", $(p, "btn-actualizar").disabled, false);

        ["F009-0656990", "F009-0656500"].forEach((d) => prog.retirar(d));
        await actualizar(p);
        ok("sin nada en curso: sin contador y sin invitar a actualizar", [texto($(p, "contador-almacen")), texto($(p, "almacen-actualizado"))],
           ["", "Actualizado a las 09:00."]);
    }

    console.log("\n— 503 en la primera lectura —");
    {
        preparar();
        prog.estado.ocupado = 1;
        const p = await montar(PAGINA, "?ver=almacen");
        const caja = $(p, "lista-curso");
        ok("lo dice, con «Reintentar», sin ventana", [texto(caja.querySelector(".cdk-estado__texto")), !!caja.querySelector("button"), hayModal(p)],
           ["El almacén está ocupado en este momento. Prueba de nuevo en unos segundos.", true, false]);
        ok("no reintenta solo", p.relojesLargos(), 0);
        clic(p, caja.querySelector("button"));
        await pausa(40);
        ok("«Reintentar»: la lista", enCurso(p).length, 5);

        preparar();
        prog.estado.ocupado = 1;
        const q = await montar(PAGINA, "?ver=almacen");
        await actualizar(q);
        ok("«Actualizar» tambien sirve para reintentar", [enCurso(q).length, texto($(q, "almacen-actualizado"))],
           [5, "Actualizado a las 09:00. Toca «Actualizar» para ver si avanzaron."]);
    }

    /* =================================================================
     * Quien lo ve
     * =============================================================== */
    console.log("\n— el grupo 25: las listas vacias se ven bien —");
    {
        preparar("JEFATURA");
        const p = await montar(PAGINA);
        ok("las dos pestañas", [visible($(p, "pestana-programar")), visible($(p, "pestana-almacen"))], [true, true]);
        ok("por programar, vacio", texto($(p, "lista-pendientes")), "No tienes facturas por programar hoy. Puedes mirar otro día de los últimos 15.");
        clic(p, $(p, "pestana-almacen"));
        await pausa(10);
        ok("en el almacen, vacio", texto($(p, "lista-curso")), "Todavía no programaste facturas.");
        ok("sin contador ni reloj", [texto($(p, "contador-almacen")), p.relojesLargos()], ["", 0]);

        /* La demo (dev/servidor.js) apaga la regla para que el 25 vea facturas de prueba. */
        preparar("ESPECIALISTA");
        prog.estado.vacio25 = false;
        const q = await montar(PAGINA);
        ok("demo: con `vacio25` apagado, el 25 ve las mismas facturas que el 20", filasPendientes(q),
           ["F009-0656210", "B007-0011501", "F009-0656201"]);
        clic(q, $(q, "btn-actualizar"));
        await pausa(40);
        ok("y su seguimiento", [enCurso(q).length, texto($(q, "contador-almacen"))], [5, "(5)"]);
        preparar("ESPECIALISTA");
        ok("reiniciar vuelve a dejarlo vacio", prog.estado.vacio25, true);
    }

    console.log("\n— el grupo 34 y los accesos sueltos —");
    {
        preparar("ZONA");
        const p = await montar(PAGINA);
        ok("sin accesos: lo dice", texto($(p, "sin-permiso")), "Tu grupo no tiene el programador. Si crees que debería, avisa al equipo de sistemas.");
        ok("sin pestañas ni secciones", [visible($(p, "pestana-programar")), visible($(p, "pestana-almacen")),
            visible($(p, "seccion-programar")), visible($(p, "seccion-almacen"))], [false, false, false, false]);
        ok("y no pide nada", [de("/programador/pendientes").length, de("/programador/seguimiento").length], [0, 0]);

        preparar();
        accesosForzados = ["seguimiento"];
        const q = await montar(PAGINA);
        ok("solo `seguimiento`: solo su pestaña, aunque no lo pida la direccion", [visible($(q, "pestana-programar")), visible($(q, "seccion-almacen"))], [false, true]);
        ok("y no pide pendientes", de("/programador/pendientes").length, 0);

        preparar();
        accesosForzados = ["entregar"];
        const r = await montar(PAGINA, "?ver=almacen");
        ok("solo `entregar`: aunque la direccion pida el almacen", [visible($(r, "pestana-almacen")), visible($(r, "seccion-programar"))], [false, true]);
        ok("y no pide el seguimiento", de("/programador/seguimiento").length, 0);
    }

    console.log(fallos ? `\n${fallos} FALLA(S)` : "\nTodo bien");
    process.exit(fallos ? 1 : 0);
})().catch((e) => { console.log(" FALLA", e && e.stack || e); process.exit(1); });
