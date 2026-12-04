# Programador — mandar facturas al almacen y seguirlas (grupos 20 y 25)

Contrato del modulo **programador** para disenar la pantalla nueva. Fecha: 02/12/2026.

El vendedor hace dos cosas:

1. **Programar**: elige sus facturas y boletas que el almacen todavia no atendio y las manda a la cola del
   almacen.
2. **Seguir**: ve en que paso va cada una dentro del almacen (impreso, picking, checking, despacho, embalado)
   hasta que termina.

El trabajo dentro del almacen lo hace **otro programa, de otro equipo**. Este modulo solo deja la factura en su
cola y despues **lee** su avance; no lo cambia.

Implementado y probado en bdnava08 el 02/12/2026 (seccion 10). Las rutas de la pantalla actual siguen
funcionando mientras tanto (seccion 9).

**Que cambia frente a la pantalla actual:**

- **JSON normal.** Las rutas viejas devolvian texto con JSON adentro y filas con claves `"0"`, `"1"`...
- La lista mira **15 dias corridos**. La actual solo veia el mes en curso: el 1 de diciembre no mostraba nada de
  noviembre.
- Al programar se responde **a que zonas del almacen va**.
- **Seguimiento**, que es nuevo.
- El **grupo 25** tambien lo tiene en su menu.

---

## 1 · Como funciona

```
  Factura o boleta del vendedor
  (sin guia, de los ultimos 15 dias)
            │
            │  POST /entregar          ← el vendedor la programa
            ▼
  ┌──────────────────── programa del almacen (otro equipo) ────────────────────┐
  │ PROGRAMADO ► IMPRESO ► EN_PICKING ► POR_CHECKING ─┬─► TERMINADO (ventanilla) │
  │                                                   │                          │
  │                       Lima y provincia:           └─► POR_CHECK_DE_DESPACHO  │
  │                                                       ► POR_EMBALAR          │
  │                                                       ► TERMINADO            │
  │ en cualquier momento: RETIRADO (el almacen la saco de la cola)              │
  └─────────────────────────────────────────────────────────────────────────────┘
            ▲
            │  GET /seguimiento        ← el vendedor ve en que va
```

- Una factura **se programa una sola vez**. Programada, deja de salir en la lista de pendientes y pasa al
  seguimiento.
- Desde la intranet **no se cancela ni se reprograma**. Si hay que sacarla de la cola, lo hace el almacen y
  aparece como `RETIRADO`.

## 2 · Quien lo ve

| grupo | en el menu | que facturas |
|---|---|---|
| 20 vendedor | si | solo las **propias** |
| 25 jefatura y especialista | si (**nuevo**) | solo las **propias** |
| 34 y otros | no | las rutas responden `403 sin permiso` (y `GET /v1/programador`, `accesos` vacio) |

- **"Propias"** quiere decir a nombre del usuario en el ERP (`codven_usu`).
- En el grupo 25 son pocas: casi todas sus cotizaciones se facturan a nombre del vendedor del grupo 20 al que se
  las asignan. Que sus listas salgan vacias es lo normal, y la pantalla tiene que verse bien asi.

**Menu.** El modulo llega con la clave `programador` y un texto nuevo: *"Manda tus facturas y boletas al almacen
y sigue en que van"*.

**Acciones.** `GET /v1/programador` devuelve las acciones del usuario. Para los grupos 20 y 25 son:

```
"{\"accesos\":[\"entregar\",\"seguimiento\"]}"
```

- Es la respuesta de siempre: un texto con JSON adentro, que hay que leer dos veces.
- `seguimiento` es nueva. Si la pantalla actual no la conoce, que la ignore.
- `entregar` habilita la pestaña **Por programar** y `seguimiento` la pestaña **En el almacen**.

## 3 · Rutas

| metodo | ruta | para que |
|---|---|---|
| `GET` | `/v1/programador/pendientes?fecha=AAAA-MM-DD` | facturas y boletas de ese dia que se pueden programar |
| `POST` | `/v1/programador/entregar` | programar una |
| `GET` | `/v1/programador/seguimiento?fecha=AAAA-MM-DD` | en que va dentro del almacen lo que ya programo |

Todas:

- piden la sesion de siempre (galleta `cdk`);
- responden JSON con `status` y `codigo`. En exito son `"ok"` y `0`;
- en error traen ademas `msg`, un texto en español que se puede mostrar tal cual (seccion 7).

## 4 · Por programar — `GET /v1/programador/pendientes`

```
GET /v1/programador/pendientes?fecha=2026-11-17
```

**`fecha`**

- Es opcional; sin ella, **hoy**.
- Se puede pedir desde hoy hasta **15 dias atras**, en dias corridos y sin importar el mes. Por ejemplo, el
  02/12 se puede pedir hasta el 17/11.
- La respuesta trae ese rango en `desde` y `hasta`, para limitar el calendario.

```json
{
  "status": "ok", "codigo": 0,
  "fecha": "2026-11-17",
  "desde": "2026-11-17",
  "hasta": "2026-12-02",
  "data": [
    {
      "documento": "F009-0656125",
      "tipo": "factura",
      "fecha": "2026-11-17",
      "registro": "2026-11-17 09:59",
      "cliente": {"codcli": "C21636", "nomcli": "INVERSIONES WIPARC HOYOS E.I.R.L."},
      "entrega": {"tipent": 1, "nombre": "ventanilla"},
      "transportista": {"codtra": "T0001", "nombre": "COMPUDISKETT S.R.L."},
      "almacen": {"codigo": "08", "nombre": "M&M"},
      "moneda": "D",
      "total": 230.1
    }
  ]
}
```

| campo | que es |
|---|---|
| `documento` | numero de la factura o boleta; es lo que se manda a `entregar` |
| `tipo` | `factura` o `boleta` |
| `fecha` / `registro` | dia de emision / dia y hora en que se registro en el ERP (`AAAA-MM-DD HH:MM`) |
| `entrega.nombre` | `ventanilla`, `Lima` o `provincia` |
| `transportista` | el que va al almacen. En provincia, si la factura tiene un segundo transportista, sale ese |
| `almacen` | `Principal` (01) o `M&M` (08) |
| `moneda` / `total` | `S` soles o `D` dolares / total de la factura |

**Que facturas salen.** Todas estas condiciones a la vez:

1. es factura o boleta **del usuario**;
2. no esta anulada y **no tiene guia ni nota de despacho**, es decir, el almacen todavia no la atendio;
3. la entrega es **ventanilla, Lima o provincia**. La ventanilla de Piura no se programa;
4. sale del almacen **Principal o M&M**. Las ventas de otros almacenes (Principal B, M&M B, Piura, Remates) son
   puntuales y se coordinan por oficio y correo;
5. **todavia no esta programada**;
6. es de los **ultimos 15 dias**;
7. tiene algo que recoger en el almacen, no solo el flete.

**Otras reglas de la lista:**

- **Orden:** de la registrada mas tarde a la mas temprana.
- **Sin facturas:** responde `200` con `"data": []`; no es un error.

## 5 · Programar — `POST /v1/programador/entregar`

```
POST /v1/programador/entregar
{"documento": "F009-0656125"}
```

```json
{
  "status": "ok", "codigo": 0,
  "documento": "F009-0656125",
  "tipo": "factura",
  "programado": {"fecha": "2026-12-02", "hora": "11:40", "estado": "NO COMENSADO"},
  "cliente": {"codcli": "C21636", "nomcli": "INVERSIONES WIPARC HOYOS E.I.R.L."},
  "entrega": {"tipent": 1, "nombre": "ventanilla"},
  "transportista": {"codtra": "T0001", "nombre": "COMPUDISKETT S.R.L."},
  "almacen": {"codigo": "08", "nombre": "M&M"},
  "zonas": ["desconocido"],
  "lineas_sin_zona": 1
}
```

**`documento`:** el numero completo, tal como viene en la lista. Mayusculas o minusculas da igual.

**`programado`:** cuando quedo en la cola, con hora de Lima. `estado` es siempre `NO COMENSADO`, el texto que usa
el almacen.

**`zonas`:** las zonas del almacen donde estan sus productos (`Z1`, `Z2`, `Z3`). El flete no cuenta.

- Un producto que el almacen todavia no tiene ubicado va a `desconocido`.
- `lineas_sin_zona` dice cuantas lineas fueron a `desconocido`.
- Sirve para un aviso suave, por ejemplo "1 producto sin ubicacion en el almacen". **No impide programar.**

**Repetir.** Programar la misma factura dos veces no la duplica, ni siquiera con un doble clic: la segunda vez
responde `409 factura ya programada`.

**Todo o nada.** Si falla, la factura no queda programada a medias: entra completa a la cola o no entra.

**Despues de programar:**

- deja de salir en `/pendientes`;
- aparece **de inmediato** en `/seguimiento` como `PROGRAMADO`.

## 6 · En el almacen — `GET /v1/programador/seguimiento`

```
GET /v1/programador/seguimiento                    todo lo programado en los ultimos 16 dias
GET /v1/programador/seguimiento?fecha=2026-11-26   solo lo programado ese dia
```

En que va dentro del almacen cada factura o boleta que el usuario programo.

**`fecha`** es el dia en que **se programo**, no el de la factura.

- Sin ella llega todo lo programado en los ultimos **16 dias**, y la respuesta trae `"fecha": null`.
- Con ella, un dia dentro de esos 16.
- Ejemplo: una factura del 17/11 programada el 02/12 se sigue viendo hasta el 18/12.

```json
{
  "status": "ok", "codigo": 0,
  "fecha": null,
  "desde": "2026-11-16",
  "hasta": "2026-12-02",
  "resumen": {"en_curso": 2, "terminados": 1, "retirados": 0},
  "data": [
    {
      "documento": "F009-0657008",
      "programado": {"fecha": "2026-11-26", "hora": "14:52"},
      "cliente": {"codcli": "C13129", "nomcli": "MEGASYSTEM E.I.R.L."},
      "entrega": {"tipent": 4, "nombre": "provincia"},
      "almacen": {"codigo": "01", "nombre": "Principal"},
      "etapa": "EN_PICKING",
      "descripcion": "Se esta armando el pedido",
      "cerrado": false,
      "zonas": {"confirmadas": 1, "total": 2},
      "horas": {"impreso": "2026-11-26 16:15", "picking": "2026-11-26 16:15",
                "checking": null, "check_despacho": null, "embalado": null}
    },
    {
      "documento": "F009-0656747",
      "programado": {"fecha": "2026-11-26", "hora": "10:09"},
      "cliente": {"codcli": "C02388", "nomcli": "HEWLETT - PACKARD PERU S.R.L."},
      "entrega": {"tipent": 3, "nombre": "Lima"},
      "almacen": {"codigo": "08", "nombre": "M&M"},
      "etapa": "TERMINADO",
      "descripcion": "Embalado: sale en los carros de despacho",
      "cerrado": true,
      "zonas": {"confirmadas": 1, "total": 1},
      "horas": {"impreso": "2026-11-26 16:14", "picking": "2026-11-26 16:14", "checking": "2026-11-26 16:14",
                "check_despacho": "2026-11-26 16:14", "embalado": "2026-11-26 16:14"}
    }
  ]
}
```

*(Los dos documentos del ejemplo son de vendedores distintos; estan juntos solo para mostrar dos etapas.)*

| campo | que es |
|---|---|
| `etapa` | en que va (tabla de abajo). Es lo que manda en la pantalla |
| `descripcion` | texto listo para mostrar al vendedor |
| `cerrado` | `true` en `TERMINADO` y `RETIRADO`: el almacen ya no hace nada mas con ella |
| `zonas` | avance del picking, para mostrar "1 de 2 zonas". En M&M es siempre una sola zona |
| `horas` | hora de Lima en que paso cada paso (`AAAA-MM-DD HH:MM`); `null` si todavia no paso |
| `resumen` | cuantas hay `en_curso` (no cerradas), `terminados` y `retirados`; sirve para un contador |

**Otras reglas:**

- **Orden:** lo programado mas reciente primero.
- **Sin documentos:** responde `200` con `"data": []`.
- **No se muestra quien** imprimio, hizo el checking o embalo. Son datos del personal del almacen y no se envian.

### Etapas y barra de pasos

El recorrido depende de la entrega: **ventanilla tiene 5 pasos; Lima y provincia, 7**. El paso actual es la
posicion de `etapa` en la columna de su entrega.

| `etapa` | ventanilla | Lima y provincia | `descripcion` |
|---|:-:|:-:|---|
| `PROGRAMADO` | 1 | 1 | Esperando que el almacen lo tome |
| `IMPRESO` | 2 | 2 | Ya salio la hoja de picking |
| `EN_PICKING` | 3 | 3 | Se esta armando el pedido |
| `POR_CHECKING` | 4 | 4 | Picking terminado: falta el checking |
| `POR_CHECK_DE_DESPACHO` | — | 5 | Salio del almacen: falta el check de despacho |
| `POR_EMBALAR` | — | 6 | En despacho: falta embalar |
| `TERMINADO` | 5 | 7 | ventanilla: "Listo: puede recogerlo en ventanilla" · Lima y provincia: "Embalado: sale en los carros de despacho" |
| `RETIRADO` | fuera de la barra | fuera de la barra | Documento retirado o anulado en el almacen |

- **Final de cada entrega:** ventanilla termina con el checking; Lima y provincia, con el embalado.
- **`RETIRADO`** puede llegar en cualquier paso: el almacen la saco de la cola, por ejemplo porque se anulo. Es
  un final **sin entrega** y conviene que se vea distinto de `TERMINADO`.
- **Puede volver atras.** Un administrador del almacen puede cambiar la entrega, por ejemplo de ventanilla a Lima,
  hasta antes del embalado.
  - Una de ventanilla que ya estaba `TERMINADO` pasa a `POR_CHECK_DE_DESPACHO`, `cerrado` vuelve a `false` y
    `entrega` cambia.
  - Por eso hay que pintar siempre lo de la **ultima** respuesta y no guardar "terminado" para siempre.

### Cada cuanto preguntar y cuando avisar

- **Refrescar cada 30 segundos**, solo mientras:
  - la pestaña este a la vista, y
  - haya alguno `en_curso`.
  Si no, dejar de preguntar.
- **El servidor guarda lo leido 15 segundos** por usuario, para no cargar las tablas del almacen. Preguntar mas
  seguido devuelve lo mismo. Al programar una factura, lo guardado se borra y aparece al instante.
- **Avisar.** Comparar con la respuesta anterior: si un documento pasa de `cerrado: false` a `true`, mostrar un
  aviso. Por ejemplo:
  - "F009-0656747 ya esta embalado";
  - "F009-0656125 esta lista para recoger en ventanilla";
  - "F009-0657008 fue retirada por el almacen".
- **`503 almacen ocupado`.** El almacen estaba escribiendo justo esos documentos. No mostrar nada al vendedor y
  reintentar en la siguiente vuelta.

## 7 · Errores

Todos traen `status` (la clave), `codigo` y `msg`:

- `codigo`: `1` falla del servidor, `2` dato mal enviado, `3` regla del negocio;
- `msg`: texto en español que se puede mostrar tal cual.

| http | `status` | cuando | que hacer en pantalla |
|---|---|---|---|
| 400 | `factura invalida` | falta `documento` o no tiene la forma `F009-0649171` | no deberia pasar si se programa desde la lista |
| 400 | `fecha invalida` | `fecha` no es `AAAA-MM-DD` o no existe (2026-02-31) | limitar el calendario |
| 400 | `fecha fuera de rango` | `fecha` futura, o de hace mas de 15 dias (pendientes) o 16 (seguimiento) | limitar el calendario a `desde`/`hasta` |
| 401 | `falsa galleta` | sin sesion | volver al login |
| 403 | `sin permiso` | el grupo no tiene el modulo | no mostrar el modulo |
| 403 | `factura desconocida` | no existe o no es del usuario | quitar la fila y mostrar `msg` |
| 409 | `factura anulada` | se anulo despues de cargar la lista | quitar la fila y mostrar `msg` |
| 409 | `factura con guia` | el almacen ya la atendio | quitar la fila y mostrar `msg` |
| 409 | `factura ya programada` | ya esta en la cola: otra pestaña o un doble clic se adelanto | quitar la fila; aviso suave |
| 409 | `factura fuera de plazo` | paso de los 15 dias, por ejemplo con la lista abierta desde ayer | quitar la fila y mostrar `msg` |
| 409 | `entrega no programable` | entrega por ventanilla Piura u otra que no sea ventanilla, Lima o provincia | quitar la fila y mostrar `msg` |
| 409 | `almacen no programable` | sale de un almacen que no es Principal ni M&M | quitar la fila y mostrar `msg` |
| 409 | `factura sin productos` | solo tiene el flete | quitar la fila y mostrar `msg` |
| 503 | `almacen ocupado` | solo en seguimiento: el almacen estaba escribiendo esos documentos | nada; reintentar en la siguiente vuelta |
| 500 | `ERROR` / `error query` | fallo del servidor o de la base | "No se pudo programar, intenta de nuevo". La factura **no** quedo programada: dejar la fila |

`entrega no programable`, `almacen no programable` y `factura sin productos` no deberian verse desde la lista,
porque esas facturas no salen en ella.

Si una factura falla por varios motivos, se responde el primero en este orden: desconocida, anulada, con guia,
entrega no programable, almacen no programable, ya programada, fuera de plazo.

## 8 · Pantalla sugerida

Es solo una propuesta para empezar; el diseño es de ustedes.

Dos pestañas: **Por programar** y **En el almacen**.

**Por programar**

```
┌ Por programar ─┬─ En el almacen (2) ┐
│ Dia: [ 17/11/2026 ▾ ]   (de 17/11 a 02/12)                                  │
│                                                                             │
│ F009-0656125  factura  INVERSIONES WIPARC HOYOS E.I.R.L.                    │
│ Ventanilla · Compudiskett · M&M · US$ 230.10 · 09:59      [ Programar ]     │
│ ─────────────────────────────────────────────────────────────────────────── │
│ ...                                                                         │
└─────────────────────────────────────────────────────────────────────────────┘
```

- Un selector de dia, limitado a `desde`/`hasta`, que abre en hoy.
- Una fila por factura con: documento, tipo, cliente, entrega, transportista, almacen, total y hora de registro.
- Un boton **Programar** por fila. Desactivarlo mientras espera la respuesta.
- Al responder:
  - `200`: quitar la fila y confirmar con las zonas. Si `lineas_sin_zona > 0`, añadir un aviso suave;
  - `409`: quitar la fila y mostrar `msg`;
  - `500`: dejar la fila y permitir reintentar.
- Lista vacia: "No tienes facturas por programar este dia". Pasa mucho en el grupo 25.

**En el almacen**

```
│ F009-0657008  MEGASYSTEM E.I.R.L.  · Provincia · programada 26/11 14:52     │
│ ●──●──◉──○──○──○──○   Se esta armando el pedido (1 de 2 zonas)              │
│ ─────────────────────────────────────────────────────────────────────────── │
│ F009-0656747  HEWLETT - PACKARD PERU S.R.L.  · Lima · programada 26/11 10:09 │
│ ●──●──●──●──●──●──●   Embalado: sale en los carros de despacho   ✓          │
```

- La lista de `/seguimiento` sin fecha. Primero lo que esta en curso; lo cerrado, aparte o atenuado.
- En cada fila:
  - una barra de pasos segun la entrega (seccion 6);
  - la `descripcion`;
  - en `EN_PICKING`, el avance de zonas.
- Las `horas` pueden ir en un detalle al tocar la fila o en la misma barra.
- `RETIRADO` con otro color que `TERMINADO`.
- El contador `resumen.en_curso` puede ir en la pestaña.
- Un selector de dia opcional, si quieren filtrar.
- Lista vacia: "Todavia no programaste facturas".

## 9 · La pantalla actual

La pantalla de hoy usa `POST /v1/programador/despacho`, `/despachoxdia` y `/programar`, y **sigue funcionando**
con este backend. Desde esta version esas rutas:

- piden el permiso del modulo;
- `/programar` programa con las mismas reglas que `/entregar` (secciones 4 y 5).

Se retiran **cuando la pantalla nueva este en produccion**; la pantalla nueva no las usa.

## 10 · Para probar en bdnava08

- **Ver las listas, el seguimiento y los rechazos no escribe nada.**
- **Programar de verdad**, con un `200` en `entregar`, manda la factura a la cola de prueba del almacen, donde
  trabaja el otro equipo. Antes de hacerlo en su recorrido, avisennos para coordinarlo.
- Ese `200` es el unico caso que todavia no probamos contra la cola real.

| prueba | usuario | que pedir |
|---|---|---|
| lista con facturas | V0345 (grupo 20) | `pendientes?fecha=2026-11-17` (2 facturas) |
| lista vacia | V0345 | `pendientes` sin fecha |
| `fecha fuera de rango` | V0345 | `pendientes?fecha=2026-11-16` |
| `factura anulada` | V0334 | `entregar` F009-0654410 |
| `factura con guia` | V0334 | `entregar` F008-0013994 |
| `entrega no programable` | V0334 | `entregar` B007-0011442 (ventanilla Piura) |
| `almacen no programable` | V0345 | `entregar` F009-0656998 (almacen Principal B) |
| `factura fuera de plazo` | V0334 | `entregar` F008-0012228 |
| `factura ya programada` | V0334 | `entregar` F009-0656991 |
| `factura desconocida` | V0334 | `entregar` F008-0013979 (es de otro vendedor) |
| `sin permiso` | cualquiera del grupo 34 | cualquier ruta |
| seguimiento con muchas etapas | V0345 | `seguimiento` sin fecha (29 documentos, 9 terminados) |
| seguimiento con `EN_PICKING`, 1 de 2 zonas | V0346 | `seguimiento` sin fecha (F009-0657008) |
| seguimiento con `TERMINADO` en M&M | V0251 | `seguimiento` sin fecha (F009-0656747) |
| seguimiento de dos dias | V0229 | `seguimiento?fecha=2026-11-26` (9) y `?fecha=2026-11-27` (1) |
| seguimiento vacio | cualquiera del grupo 25 | `seguimiento` sin fecha |

**Vigencia de los datos de prueba:**

- **Pendientes.** Las facturas de bdnava08 llegan hasta el 20/11/2026, y las ultimas que se pueden programar son
  del 17/11. La "lista con facturas" sirve solo **hasta el 02/12/2026**; despues hace falta una copia mas nueva
  del ERP en bdnava08.
- **Rechazos.** No dependen del dia: siguen sirviendo.
- **Seguimiento.** Lo programado en bdnava08 es del 26 y 27/11/2026. Se ve hasta el 12/12/2026 (lo del 27/11,
  hasta el 13/12).
- **Etapas.** El equipo del almacen tambien prueba en bdnava08, asi que pueden cambiar entre una prueba y otra.
