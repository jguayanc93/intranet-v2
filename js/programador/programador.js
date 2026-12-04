/**
 * Programador: mandar facturas y boletas al almacén y seguirlas (grupos 20 y 25, desde el 02/12/2026).
 *
 * Contrato: docs/programador.md. Tres rutas, JSON normal (no texto con JSON adentro):
 *
 *   GET  /programador/pendientes?fecha=     las de ese día que se pueden programar (sin fecha, hoy)
 *   POST /programador/entregar              { documento }: mandarla a la cola del almacén
 *   GET  /programador/seguimiento?fecha=    en qué va lo ya programado (sin fecha, los últimos 16 días)
 *
 * Dos pestañas, cada una con su acceso: «Por programar» (`entregar`) y «En el almacén» (`seguimiento`).
 *
 * Lo que manda el backend no se recalcula aquí: qué facturas se pueden programar, el rango de días
 * (`desde`/`hasta`), la etapa, su `descripcion`, si está `cerrado` y el `resumen`. La pantalla solo
 * sabe dibujar la barra de pasos: ventanilla tiene 5 y Lima y provincia, 7 (sección 6).
 *
 * Desde la intranet no se cancela ni se reprograma: por eso se confirma antes de programar.
 * Programar dos veces no duplica (`409 factura ya programada`), así que reintentar es seguro.
 *
 * «En el almacén» NO se actualiza solo (decisión del 03/12/2026, en vez del refresco de 30 s de la sección 6): se lee
 * al abrir, al cambiar el día, después de programar y cuando el vendedor toca «Actualizar». Nadie que no esté mirando
 * le pregunta nada al almacén.
 */
;(function () {
    "use strict";

    var el = CDK.el;

    var RUTA_PENDIENTES = "/programador/pendientes";
    var RUTA_ENTREGAR = "/programador/entregar";
    var RUTA_SEGUIMIENTO = "/programador/seguimiento";

    /* La barra de pasos de cada entrega (sección 6). `RETIRADO` va fuera de la barra. */
    var PASOS_VENTANILLA = ["PROGRAMADO", "IMPRESO", "EN_PICKING", "POR_CHECKING", "TERMINADO"];
    var PASOS_DESPACHO = ["PROGRAMADO", "IMPRESO", "EN_PICKING", "POR_CHECKING", "POR_CHECK_DE_DESPACHO", "POR_EMBALAR", "TERMINADO"];
    var VENTANILLA = 1;

    var ENTREGAS = { 1: "Ventanilla", 3: "Lima", 4: "Provincia" };

    /* Las `horas` del seguimiento, en el orden en que pasan. */
    var HORAS = [
        ["impreso", "Hoja de picking"],
        ["picking", "Picking"],
        ["checking", "Checking"],
        ["check_despacho", "Check de despacho"],
        ["embalado", "Embalado"]
    ];

    /* Los rechazos al programar (sección 7). El texto es el `msg` del backend; estos son el título. */
    var TITULOS = {
        "factura anulada":        "La factura fue anulada",
        "factura con guia":       "El almacén ya la atendió",
        "factura fuera de plazo": "Pasó el plazo de 15 días",
        "factura desconocida":    "No se encontró la factura",
        "entrega no programable": "No se puede programar",
        "almacen no programable": "No se puede programar",
        "factura sin productos":  "No se puede programar",
        "factura invalida":       "Número de factura no válido",
        "sin permiso":            "No tienes permiso"
    };

    /* Después de estos, la factura ya no se puede programar: se quita la fila (sección 7). */
    var SE_QUITA = ["factura anulada", "factura con guia", "factura fuera de plazo", "factura desconocida",
                    "entrega no programable", "almacen no programable", "factura sin productos", "factura ya programada"];

    var $ = function (id) { return document.getElementById(id); };

    var pestanaProgramar = $("pestana-programar");
    var pestanaAlmacen = $("pestana-almacen");
    var seccionProgramar = $("seccion-programar");
    var seccionAlmacen = $("seccion-almacen");
    var contador = $("contador-almacen");

    var entradaDia = $("dia");
    var rotRango = $("dia-rango");
    var errorDia = $("error-dia");
    var listaPendientes = $("lista-pendientes");
    var cajaOk = $("programado-ok");

    var entradaDiaAlmacen = $("dia-almacen");
    var rotRangoAlmacen = $("almacen-rango");
    var rotActualizado = $("almacen-actualizado");
    var btnActualizar = $("btn-actualizar");
    var listaCurso = $("lista-curso");
    var cajaCerrados = $("cerrados");

    if (!seccionProgramar || !seccionAlmacen) return;

    var puedeProgramar = false;
    var puedeSeguir = false;

    var pendientes = [];       // la lista del día que se ve
    var rango = null;          // { desde, hasta } de `pendientes`
    var vueltaP = 0;           // cada carga de pendientes suma uno: una respuesta vieja se descarta
    var enVuelo = {};          // documento → true mientras se programa

    var seguimiento = null;    // la última respuesta buena de `seguimiento`
    var diaAlmacen = "";       // "" = los últimos 16 días
    var vueltaS = 0;

    /* ===============================================================
     * Utilidades
     * ============================================================= */

    function api(ruta, fecha) {
        return CDK.rutas.api(ruta) + (fecha ? "?fecha=" + encodeURIComponent(fecha) : "");
    }

    /* "2026-11-26" → "26/11"; "2026-11-26 14:52" → "26/11 14:52". Sin pasar por Date: ya viene en hora de Lima. */
    function corta(texto) {
        var m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(String(texto || ""));
        if (!m) return String(texto || "");
        return m[3] + "/" + m[2] + (m[4] ? " " + m[4] : "");
    }

    function larga(iso) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
        return m ? m[3] + "/" + m[2] + "/" + m[1] : String(iso || "");
    }

    function horaDe(registro) {
        var m = /(\d{2}:\d{2})/.exec(String(registro || ""));
        return m ? m[1] : "";
    }

    function entregaDe(e) {
        if (!e) return "";
        return ENTREGAS[e.tipent] || (e.nombre ? e.nombre.charAt(0).toUpperCase() + e.nombre.slice(1) : "");
    }

    function lista(xs) {
        if (xs.length <= 1) return xs.join("");
        return xs.slice(0, -1).join(", ") + " y " + xs[xs.length - 1];
    }

    function sinPunto(t) { return String(t || "").replace(/[.\s]+$/, ""); }

    function esSesion(err) { return CDK.http.esError(err) && err.status === 401; }   // el cliente ya lleva al login

    /* ===============================================================
     * Permisos y pestañas
     * ============================================================= */

    CDK.permisos.accesos("programador")
        .then(function (accesos) {
            accesos = accesos || [];
            puedeProgramar = accesos.indexOf("entregar") !== -1;
            puedeSeguir = accesos.indexOf("seguimiento") !== -1;
            if (!puedeProgramar && !puedeSeguir) return sinPermiso();
            montar();
        })
        .catch(function () {
            // Si no se pudo saber, se monta todo: decide el backend.
            puedeProgramar = puedeSeguir = true;
            montar();
        });

    function sinPermiso() {
        CDK.estados.error($("sin-permiso"),
            "Tu grupo no tiene el programador. Si crees que debería, avisa al equipo de sistemas.", null);
    }

    function montar() {
        pestanaProgramar.classList.toggle("hidden", !puedeProgramar);
        pestanaAlmacen.classList.toggle("hidden", !puedeSeguir);

        pestanaProgramar.addEventListener("click", function () { mostrar("programar"); });
        pestanaAlmacen.addEventListener("click", function () { mostrar("almacen"); });

        if (puedeProgramar) {
            entradaDia.addEventListener("change", function () {
                var v = entradaDia.value;
                if (!v) return;
                if (rango && (v < rango.desde || v > rango.hasta)) {
                    errorDia.textContent = "Elige un día del " + larga(rango.desde) + " al " + larga(rango.hasta) + ".";
                    errorDia.classList.remove("hidden");
                    return;
                }
                cargarPendientes(v);
            });
            cargarPendientes(null);
        }

        if (puedeSeguir) {
            entradaDiaAlmacen.addEventListener("change", function () {
                diaAlmacen = entradaDiaAlmacen.value || "";
                cargarSeguimiento(false);
            });
            $("btn-todos").addEventListener("click", function () {
                entradaDiaAlmacen.value = "";
                diaAlmacen = "";
                cargarSeguimiento(false);
            });
            btnActualizar.addEventListener("click", function () {
                // Con algo ya en pantalla, se deja a la vista mientras llega lo nuevo (y se avisa lo que se cerró).
                if (btnActualizar.disabled) return;
                cargarSeguimiento(!!seguimiento);
            });
            cargarSeguimiento(false);
        }

        var pedida = new URLSearchParams(location.search).get("ver");
        mostrar(pedida === "almacen" && puedeSeguir || !puedeProgramar ? "almacen" : "programar");
    }

    function mostrar(cual) {
        var almacen = cual === "almacen";
        seccionProgramar.classList.toggle("hidden", almacen);
        seccionAlmacen.classList.toggle("hidden", !almacen);
        [[pestanaProgramar, !almacen], [pestanaAlmacen, almacen]].forEach(function (p) {
            p[0].classList.toggle("es-activa", p[1]);
            p[0].setAttribute("aria-selected", String(p[1]));
        });
        try { history.replaceState(null, "", location.pathname + (almacen ? "?ver=almacen" : "")); } catch (e) { /* sin historial, da igual */ }
    }

    /* ===============================================================
     * Por programar
     * ============================================================= */

    function cargarPendientes(fecha) {
        var vuelta = ++vueltaP;
        errorDia.classList.add("hidden");
        CDK.estados.cargando(listaPendientes, "Buscando tus facturas por programar…");

        CDK.http.get(api(RUTA_PENDIENTES, fecha))
            .then(function (r) {
                if (vuelta !== vueltaP) return;
                rango = { desde: r.desde, hasta: r.hasta };
                entradaDia.min = r.desde || "";
                entradaDia.max = r.hasta || "";
                entradaDia.value = r.fecha || "";
                rotRango.textContent = "Se pueden programar las de los últimos 15 días: del " +
                    larga(r.desde) + " al " + larga(r.hasta) + ".";
                pendientes = r.data || [];
                pintarPendientes();
            })
            .catch(function (err) {
                if (vuelta !== vueltaP || esSesion(err)) return;
                CDK.estados.error(listaPendientes, err, function () { cargarPendientes(fecha); });
            });
    }

    function esHoy() { return rango && entradaDia.value === rango.hasta; }

    function pintarPendientes() {
        if (!pendientes.length) {
            CDK.estados.vacio(listaPendientes, esHoy()
                ? "No tienes facturas por programar hoy. Puedes mirar otro día de los últimos 15."
                : "No tienes facturas por programar del " + larga(entradaDia.value) + ".");
            return;
        }

        var ul = el("ul", { clase: "cdk-articulos", id: "pendientes" }, pendientes.map(filaPendiente));
        listaPendientes.innerHTML = "";
        listaPendientes.appendChild(el("p", { clase: "cdk-pista", id: "pendientes-cuantas", style: "margin:0 0 8px",
            texto: pendientes.length === 1 ? "1 por programar." : pendientes.length + " por programar." }));
        listaPendientes.appendChild(ul);
    }

    function filaPendiente(f) {
        var boton = el("button", {
            type: "button", clase: "cdk-boton cdk-boton--primario", id: "programar-" + f.documento,
            texto: enVuelo[f.documento] ? "Mandando…" : "Programar"
        });
        if (enVuelo[f.documento]) boton.disabled = true;
        boton.addEventListener("click", function () { confirmar(f); });

        var datos = [
            ["Entrega", entregaDe(f.entrega)],
            ["Transportista", f.transportista && f.transportista.nombre],
            ["Almacén", f.almacen && f.almacen.nombre],
            ["Registrada", horaDe(f.registro)]
        ].filter(function (d) { return d[1]; });

        return el("li", { clase: "cdk-articulo", id: "fila-" + f.documento }, [
            el("div", { clase: "cdk-articulo__cuerpo" }, [
                el("div", { clase: "cdk-articulo__cabecera" }, [
                    el("div", { clase: "cdk-articulo__nombre", texto: f.documento + " · " + (f.tipo || "") }),
                    el("div", { clase: "cdk-articulo__importe", texto: CDK.formato.moneda(f.total, f.moneda) })
                ]),
                el("div", { clase: "cdk-articulo__detalle", texto: f.cliente ? f.cliente.nomcli : "" }),
                el("div", { clase: "cdk-articulo__datos" }, datos.map(function (d) {
                    return el("span", { clase: "cdk-dato" }, [
                        document.createTextNode(d[0] + " "),
                        el("span", { clase: "cdk-dato__valor", texto: d[1] })
                    ]);
                })),
                el("div", { clase: "cdk-articulo__acciones", style: "margin-top:10px" }, [boton])
            ])
        ]);
    }

    function confirmar(f) {
        if (enVuelo[f.documento]) return;
        var que = (f.tipo === "boleta" ? "La boleta " : "La factura ") + f.documento +
                  (f.cliente ? ", de " + f.cliente.nomcli + "," : "");

        CDK.modal.confirmar({
            titulo: "¿Mandarla al almacén?",
            mensaje: que + " entra en la cola del almacén (" + entregaDe(f.entrega) + ", " +
                     (f.almacen ? f.almacen.nombre : "") + "). Desde aquí no se puede cancelar ni reprogramar: " +
                     "si hubiera que sacarla, lo hace el almacén.",
            confirmar: "Mandar al almacén",
            cancelar: "Todavía no"
        }).then(function (si) { if (si) programar(f); });
    }

    function programar(f) {
        enVuelo[f.documento] = true;
        repintarBoton(f.documento);
        cajaOk.innerHTML = "";

        CDK.http.post(CDK.rutas.api(RUTA_ENTREGAR), { documento: f.documento })
            .then(function (r) {
                delete enVuelo[f.documento];
                quitar(f.documento);
                pintarProgramado(r);
                CDK.toast(f.documento + " está en la cola del almacén.", "exito");
                if (puedeSeguir) cargarSeguimiento(true);
            })
            .catch(function (err) {
                delete enVuelo[f.documento];
                if (esSesion(err)) return;
                rechazo(f, err);
            });
    }

    function repintarBoton(documento) {
        var b = $("programar-" + documento);
        if (!b) return;
        b.disabled = !!enVuelo[documento];
        b.textContent = enVuelo[documento] ? "Mandando…" : "Programar";
    }

    function quitar(documento) {
        pendientes = pendientes.filter(function (x) { return x.documento !== documento; });
        pintarPendientes();
    }

    /* Lo que respondió el backend al programar: cuándo quedó en la cola y a qué zonas va. */
    function pintarProgramado(r) {
        var conocidas = (r.zonas || []).filter(function (z) { return z !== "desconocido"; });
        var sinZona = Number(r.lineas_sin_zona) || 0;

        var texto = r.documento + " quedó programada" +
            (r.programado && r.programado.hora ? " a las " + r.programado.hora : "") + ". ";
        if (conocidas.length) {
            texto += (conocidas.length === 1 ? "Va a la zona " : "Va a las zonas ") + lista(conocidas) + " del almacén.";
        }

        var hijos = [el("p", { clase: "cdk-aviso__texto", id: "programado-texto", texto: texto.trim() })];

        if (sinZona > 0) {
            hijos.push(el("p", { clase: "cdk-aviso__texto", id: "programado-sin-zona", style: "margin-top:4px",
                texto: (sinZona === 1 ? "1 producto todavía no tiene ubicación" : sinZona + " productos todavía no tienen ubicación") +
                       " en el almacén. Igual se programó: lo buscan ellos." }));
        }

        if (puedeSeguir) {
            var ir = el("button", { type: "button", clase: "cdk-enlace-accion", id: "programado-ver", texto: "Ver en el almacén" });
            ir.addEventListener("click", function () { mostrar("almacen"); });
            hijos.push(el("p", { style: "margin:6px 0 0" }, [ir]));
        }

        cajaOk.innerHTML = "";
        cajaOk.appendChild(el("div", { clase: "cdk-aviso cdk-aviso--bien", id: "programado", role: "status", style: "margin-bottom:12px" }, [
            el("div", { style: "flex:1;min-width:0" }, hijos)
        ]));
    }

    function rechazo(f, err) {
        var datos = (err && err.datos) || {};
        var clave = datos.status;

        if (clave === "factura ya programada") {
            // Otra pestaña o un doble clic se adelantó: ya está donde tenía que estar.
            quitar(f.documento);
            CDK.toast(f.documento + " ya estaba en la cola del almacén.", "aviso");
            if (puedeSeguir) cargarSeguimiento(true);
            return;
        }

        var quitarla = SE_QUITA.indexOf(clave) !== -1;
        var mensaje;

        if (CDK.http.esError(err) && err.status === 0) {
            mensaje = "No hubo respuesta del servidor. Revisa tu conexión y vuelve a intentarlo: " +
                      "si ya hubiera quedado programada, te lo diremos en vez de mandarla dos veces.";
        } else if (CDK.http.esError(err) && err.status >= 500) {
            mensaje = (datos.msg ? sinPunto(datos.msg) + ". " : "") +
                      "No se pudo programar y no quedó a medias: la factura sigue en la lista. Intenta de nuevo.";
        } else {
            mensaje = datos.msg || "El servidor no confirmó la programación. Vuelve a intentarlo en un momento.";
        }

        if (quitarla) quitar(f.documento);
        else repintarBoton(f.documento);

        CDK.modal.alerta({
            titulo: TITULOS[clave] || "No se pudo programar",
            mensaje: mensaje,
            confirmar: "Entendido",
            peligro: true
        });
    }

    /* ===============================================================
     * En el almacén
     * ============================================================= */

    /* `silencioso`: «Actualizar» o tras programar. Lo que se ve se queda mientras llega lo nuevo, y también si falla. */
    function cargarSeguimiento(silencioso) {
        var vuelta = ++vueltaS;
        var antes = silencioso ? seguimiento : null;

        if (!silencioso) {
            seguimiento = null;
            CDK.estados.cargando(listaCurso, "Mirando en qué van tus facturas…");
            cajaCerrados.innerHTML = "";
        }
        actualizando(true);

        CDK.http.get(api(RUTA_SEGUIMIENTO, diaAlmacen))
            .then(function (r) {
                if (vuelta !== vueltaS) return;
                actualizando(false);
                if (antes && antes.fecha === r.fecha) avisarCerrados(antes, r);
                seguimiento = r;
                pintarSeguimiento();
                rotActualizado.textContent = "Actualizado a las " + horaActual() + "." +
                    (r.resumen && r.resumen.en_curso > 0 ? " Toca «Actualizar» para ver si avanzaron." : "");
            })
            .catch(function (err) {
                if (vuelta !== vueltaS) return;
                actualizando(false);
                if (esSesion(err)) return;

                /* `503 almacen ocupado`: el almacén estaba escribiendo justo esos documentos. Sin refresco automático
                   no hay «siguiente vuelta» (sección 6): se le dice al vendedor que vuelva a tocar en unos segundos. */
                var ocupado = ((err && err.datos) || {}).status === "almacen ocupado";

                if (seguimiento) {
                    rotActualizado.textContent = ocupado
                        ? "El almacén estaba ocupado a las " + horaActual() + ". Vuelve a tocar «Actualizar» en unos segundos."
                        : "No se pudo actualizar a las " + horaActual() + ". Vuelve a tocar «Actualizar» en un momento.";
                    return;
                }
                CDK.estados.error(listaCurso,
                    ocupado ? "El almacén está ocupado en este momento. Prueba de nuevo en unos segundos." : err,
                    function () { cargarSeguimiento(false); });
            });
    }

    function actualizando(si) {
        btnActualizar.disabled = si;
        btnActualizar.textContent = si ? "Actualizando…" : "Actualizar";
    }

    function horaActual() {
        var d = new Date();
        return (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes();
    }

    /* Los que pasaron de abierto a cerrado desde la respuesta anterior. Se compara con la ÚLTIMA respuesta, no con
       un «terminado» guardado: el almacén puede reabrir uno (cambiar la entrega) y entonces vuelve a avisar. */
    function avisarCerrados(antes, ahora) {
        var abiertos = {};
        (antes.data || []).forEach(function (d) { if (!d.cerrado) abiertos[d.documento] = true; });

        (ahora.data || []).forEach(function (d) {
            if (!d.cerrado || !abiertos[d.documento]) return;
            if (d.etapa === "RETIRADO") {
                CDK.toast(d.documento + " fue retirada por el almacén.", "aviso", 10000);
            } else if (d.entrega && d.entrega.tipent === VENTANILLA) {
                CDK.toast(d.documento + " está lista para recoger en ventanilla.", "exito", 10000);
            } else {
                CDK.toast(d.documento + " ya está embalada: sale en los carros de despacho.", "exito", 10000);
            }
        });
    }

    function pintarSeguimiento() {
        var r = seguimiento;
        var data = r.data || [];
        var enCurso = data.filter(function (d) { return !d.cerrado; });
        var cerrados = data.filter(function (d) { return d.cerrado; });

        var n = r.resumen ? r.resumen.en_curso : enCurso.length;
        contador.textContent = n > 0 ? " (" + n + ")" : "";

        entradaDiaAlmacen.min = r.desde || "";
        entradaDiaAlmacen.max = r.hasta || "";
        rotRangoAlmacen.textContent = r.fecha
            ? "Solo lo que programaste el " + larga(r.fecha) + "."
            : "Todo lo que programaste del " + larga(r.desde) + " al " + larga(r.hasta) + ".";
        $("btn-todos").classList.toggle("hidden", !r.fecha);

        if (!data.length) {
            CDK.estados.vacio(listaCurso, r.fecha ? "No programaste facturas el " + larga(r.fecha) + "." : "Todavía no programaste facturas.");
            cajaCerrados.innerHTML = "";
            return;
        }

        listaCurso.innerHTML = "";
        listaCurso.appendChild(el("h3", { clase: "cdk-seccion__titulo", id: "titulo-curso",
            texto: enCurso.length ? "En curso (" + enCurso.length + ")" : "Ninguna en curso" }));
        if (enCurso.length) listaCurso.appendChild(el("ul", { clase: "cdk-articulos", id: "en-curso" }, enCurso.map(filaSeguimiento)));

        cajaCerrados.innerHTML = "";
        if (cerrados.length) {
            var resumen = r.resumen || {};
            cajaCerrados.appendChild(el("h3", { clase: "cdk-seccion__titulo", id: "titulo-cerrados", style: "margin-top:16px",
                texto: "Terminadas y retiradas (" + cerrados.length + ")" }));
            if (resumen.retirados) {
                cajaCerrados.appendChild(el("p", { clase: "cdk-pista", style: "margin:0 0 8px",
                    texto: resumen.terminados + " terminadas, " + resumen.retirados + (resumen.retirados === 1 ? " retirada." : " retiradas.") }));
            }
            cajaCerrados.appendChild(el("ul", { clase: "cdk-articulos cdk-articulos--atenuados", id: "lista-cerrados" }, cerrados.map(filaSeguimiento)));
        }
    }

    function pasosDe(d) {
        return d.entrega && d.entrega.tipent === VENTANILLA ? PASOS_VENTANILLA : PASOS_DESPACHO;
    }

    function filaSeguimiento(d) {
        var pasos = pasosDe(d);
        var posicion = pasos.indexOf(d.etapa);     // -1: RETIRADO o una etapa que no conocemos
        var retirado = d.etapa === "RETIRADO";
        var terminado = d.etapa === "TERMINADO";

        var texto = d.descripcion || d.etapa;
        if (d.etapa === "EN_PICKING" && d.zonas && d.zonas.total > 1) {
            texto += " (" + d.zonas.confirmadas + " de " + d.zonas.total + " zonas)";
        }

        var cuerpo = [
            el("div", { clase: "cdk-articulo__cabecera" }, [
                el("div", { clase: "cdk-articulo__nombre", texto: d.documento })
            ]),
            el("div", { clase: "cdk-articulo__detalle", texto: d.cliente ? d.cliente.nomcli : "" }),
            el("div", { clase: "cdk-articulo__datos" }, [
                ["Entrega", entregaDe(d.entrega)],
                ["Almacén", d.almacen && d.almacen.nombre],
                ["Programada", d.programado ? corta(d.programado.fecha) + " " + (d.programado.hora || "") : ""]
            ].filter(function (x) { return x[1]; }).map(function (x) {
                return el("span", { clase: "cdk-dato" }, [
                    document.createTextNode(x[0] + " "),
                    el("span", { clase: "cdk-dato__valor", texto: String(x[1]).trim() })
                ]);
            }))
        ];

        if (posicion !== -1) {
            cuerpo.push(el("ol", {
                clase: "cdk-etapas", id: "etapas-" + d.documento,
                "aria-label": terminado ? "Terminado" : "Paso " + (posicion + 1) + " de " + pasos.length
            }, pasos.map(function (p, i) {
                var clase = terminado || i < posicion ? "cdk-etapas__paso cdk-etapas__paso--hecho"
                          : i === posicion ? "cdk-etapas__paso cdk-etapas__paso--actual"
                          : "cdk-etapas__paso";
                return el("li", { clase: clase });
            })));
        }

        cuerpo.push(el("p", {
            clase: "cdk-etapas__texto" + (retirado ? " cdk-etapas__texto--retirado" : terminado ? " cdk-etapas__texto--terminado" : ""),
            id: "etapa-" + d.documento,
            texto: (posicion !== -1 && !terminado ? "Paso " + (posicion + 1) + " de " + pasos.length + " · " : "") + texto
        }));

        var horas = HORAS.filter(function (h) { return d.horas && d.horas[h[0]]; });
        if (horas.length) {
            cuerpo.push(el("details", { clase: "cdk-etapas__horas", id: "horas-" + d.documento }, [
                el("summary", { texto: "Ver las horas" }),
                el("ul", null, horas.map(function (h) {
                    return el("li", { texto: h[1] + ": " + corta(d.horas[h[0]]) });
                }))
            ]));
        }

        return el("li", {
            clase: "cdk-articulo" + (retirado ? " cdk-articulo--alerta" : ""),
            id: "seg-" + d.documento
        }, [el("div", { clase: "cdk-articulo__cuerpo" }, cuerpo)]);
    }
})();
