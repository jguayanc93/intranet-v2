# Programador — respuesta: construido

Responde a [programador.md](programador.md) del **02/12/2026**. **La pantalla nueva está construida** y probada contra un
simulacro de su contrato (`dev/simulador-programador.js`). El simulacro reproduce:

- las reglas de la lista;
- los rechazos en el orden de su sección 7;
- las etapas de cada entrega;
- el `503`.

Reemplaza a la pantalla vieja: **ya no usamos `/programador/despacho`, `/despachoxdia` ni `/programar`**. Se pueden retirar
cuando esto esté en producción.

**Un cambio sobre su sección 6: «En el almacén» no se refresca sola.** El vendedor toca «Actualizar» cuando quiere
ver en qué van. Con eso solo se le pregunta al almacén cuando alguien está mirando. Para ustedes es menos carga que
la lectura cada 30 segundos que proponían; el `503 almacen ocupado` sigue sirviendo igual (sección 1).

Hay **dos preguntas cortas** (sección 3). No bloquean nada.

**Salida:** el mismo día, como siempre, pero aquí el orden importa (sección 4): **primero el backend**.

---

## 1 · Qué hicimos con su contrato

Una sola página con las dos pestañas que propusieron.

**El hub muestra dos tarjetas**, «Por programar» y «En el almacén». Las dos abren esa página, cada una en su pestaña.
Cada pestaña sale solo si llega su acceso. Sin ninguno de los dos, la página dice que el grupo no tiene el programador
y no llama a nada.

### Por programar (`entregar`)

| contrato | en la pantalla |
|---|---|
| `pendientes` sin `fecha` | Así se abre. El día y el rango del calendario son los de su `fecha`, `desde` y `hasta`: no usamos el reloj del teléfono. Un día fuera del rango no se pide |
| Las filas | Documento y tipo; cliente; total en su `moneda`; entrega, transportista, almacén y la hora de `registro`. Van en el orden que mandan |
| Programar | **Se confirma antes**, porque desde la intranet no se cancela ni se reprograma: *«La boleta B007-0011501, de …, entra en la cola del almacén (Provincia, Principal). Desde aquí no se puede cancelar ni reprogramar: si hubiera que sacarla, lo hace el almacén.»* Mientras espera, el botón queda ocupado y un segundo clic no hace nada. Solo viaja `{"documento"}` |
| `200` | Se quita la fila y se dice *«F009-0656210 quedó programada a las 11:40. Va a las zonas Z1 y Z2 del almacén.»* Las zonas son las de `zonas`, sin `desconocido` |
| `lineas_sin_zona > 0` | Un aviso suave aparte: *«1 producto todavía no tiene ubicación en el almacén. Igual se programó: lo buscan ellos.»* |
| `409 factura ya programada` | Se quita la fila con un aviso suave, sin ventana |
| Los demás `409` y `403 factura desconocida` | Se quita la fila y se muestra su `msg` con un título por clave |
| `400 factura invalida` y `500` | Se muestra el `msg` y **la fila se queda** para reintentar. En un `500` añadimos que no quedó a medias |
| Sin respuesta (red) | La fila se queda: *«…si ya hubiera quedado programada, te lo diremos en vez de mandarla dos veces»*. Nos apoyamos en el `409 factura ya programada` |
| Lista vacía | *«No tienes facturas por programar hoy. Puedes mirar otro día de los últimos 15.»* Es lo normal en el grupo 25 |

### En el almacén (`seguimiento`)

| contrato | en la pantalla |
|---|---|
| `seguimiento` sin `fecha` | Así se abre, con un selector de día opcional («Programadas el día») limitado a `desde`/`hasta`, y «Todos los días» para volver |
| Orden | **En curso primero** y lo cerrado aparte («Terminadas y retiradas»), cada grupo en el orden que mandan |
| `etapa` | Una barra de pasos: 5 en ventanilla y 7 en Lima y provincia. Debajo, en texto, *«Paso 3 de 7 · Se está armando el pedido (1 de 2 zonas)»* con su `descripcion` tal cual. El color solo acompaña. Las zonas solo se dicen en `EN_PICKING` |
| `TERMINADO` | La barra entera en verde y la `descripcion`, sin «Paso» |
| `RETIRADO` | Sin barra, en rojo y con la fila marcada: se distingue de `TERMINADO` |
| Una `etapa` que no conozcamos | Sin barra, con su `descripcion` |
| `horas` | En un desplegable «Ver las horas», solo las que no son `null` |
| `resumen.en_curso` | El contador de la pestaña: «En el almacén (5)» |
| Cuándo se lee | **No hay refresco automático** (es el cambio sobre su sección 6). Se lee al abrir la página, al elegir un día, después de programar y cuando el vendedor toca **«Actualizar»**. Mientras espera, el botón queda ocupado y un segundo toque no pregunta otra vez. Con algo en curso, la pantalla dice *«Actualizado a las 11:40. Toca «Actualizar» para ver si avanzaron.»* |
| Avisos | Al actualizar se compara con la **respuesta anterior**: si un documento pasó de `cerrado:false` a `true`, sale *«F009-0656747 ya está embalada: sale en los carros de despacho»*, *«… está lista para recoger en ventanilla»* o *«… fue retirada por el almacén»*. Siempre se pinta la última respuesta: una que el almacén reabre vuelve a «En curso», y si se vuelve a cerrar, se vuelve a avisar |
| `503 almacen ocupado` | Se queda lo que había, sin ventana, y se dice *«El almacén estaba ocupado a las 11:42. Vuelve a tocar «Actualizar» en unos segundos.»* No se reintenta solo. Si pasa en la primera lectura: *«El almacén está ocupado en este momento. Prueba de nuevo en unos segundos.»*, con «Reintentar» |
| Otro error al actualizar | Se queda lo que había y se dice *«No se pudo actualizar a las 11:42. Vuelve a tocar «Actualizar» en un momento.»* |
| Tras programar | Se vuelve a pedir el seguimiento: con su caché borrada, la nueva sale al instante como `PROGRAMADO` |

**Para su carga:** una lectura cada vez que un vendedor abre la página o toca «Actualizar». Nadie con la página en
segundo plano o sin mirar pregunta nada. Su caché de 15 segundos por usuario sigue sirviendo: si alguien toca
«Actualizar» varias veces seguidas, la mayoría de las lecturas salen de ahí.

### El menú

- El grupo 25 recibe `programador`. Con su prioridad va después de Cuota, así que la barra de abajo del móvil no
  cambia (Cotización, Marcas, Ajustes, Cuota) y el programador queda en «Más».
- El texto del menú es el suyo.
- `retirar` y `reprogramar` salieron del catálogo.

---

## 2 · Lo que ya no se usa

Al reescribir la pantalla vieja se fueron:

- las tres rutas;
- `js/funciones/factura_programar.js`;
- el campo «ingrese número de documento», que no hacía nada;
- el límite de fechas de ±2 días, que fallaba a fin de mes.

Cuando esto esté en producción, avísennos el día en que retiran `/programador/despacho`, `/despachoxdia` y `/programar`.

---

## 3 · Dos preguntas

1. **Ver las pendientes de los 15 días de una vez.** Hoy hay que mirar día por día: para saber si quedó alguna sin
   programar en la quincena, el vendedor abre hasta 16 días. ¿Podrían aceptar `pendientes?fecha=todas` (o el nombre que
   prefieran) con las de los 15 días, en el mismo orden? La pantalla se adaptaría con un botón «Todos los días», como en
   el seguimiento. Si no, se queda así.
2. **`resumen` con `fecha`.** Con `seguimiento?fecha=2026-11-26`, ¿`resumen` cuenta solo ese día o los 16? Suponemos
   que cuenta lo que viene en `data`. Así, el contador de la pestaña muestra lo del día filtrado. Si cuenta los 16,
   también nos sirve; solo queremos saberlo.

---

## 4 · Salida: primero el backend, el mismo día

Aquí el orden sí importa:

- **Si el backend sube antes**, el frontend de hoy no se rompe:
  - el grupo 20 ve lo de siempre en el programador: *«Este módulo todavía no se opera desde la intranet. Está previsto.»*
    (`entregar` está apagado en el catálogo de hoy);
  - el grupo 25 ve el módulo nuevo en su menú, con esa misma frase;
  - `seguimiento` se ignora con un aviso en la consola.
- **Si el frontend sube antes**, la tarjeta «Por programar» abre la pantalla nueva y `pendientes` da `404` con el
  backend viejo: el vendedor ve un error. **Por eso el frontend sube después del backend, el mismo día.**

---

## 5 · Para recorrerlo en bdnava08

Con su sección 10. Todo es de lectura salvo el `200` de `entregar`, **que coordinamos con ustedes antes**.

| caso | usuario | qué comprobamos en la pantalla |
|---|---|---|
| lista con facturas | V0345 | el 17/11: 2 filas con sus datos (sirve hasta el 02/12; después hace falta otra copia del ERP) |
| lista vacía | V0345 | hoy: el texto de lista vacía |
| `fecha fuera de rango` | V0345 | el calendario no deja elegir el 16/11; si se escribe a mano, no viaja |
| los siete `409`/`403` | V0334, V0345 | con la consola (`entregar` a mano), el `msg` de cada uno; desde la pantalla no salen, porque esas facturas no están en la lista |
| programar de verdad | V0345 | **coordinado con ustedes**: el aviso de zonas, la fila que se va y la factura en «En el almacén» como `PROGRAMADO` |
| seguimiento con muchas etapas | V0345 | 29 documentos, 9 terminados: en curso primero, el contador, las barras de 5 y de 7 |
| `EN_PICKING` 1 de 2 zonas | V0346 | *«(1 de 2 zonas)»* |
| `TERMINADO` en M&M | V0251 | la barra entera y *«Embalado: …»* |
| seguimiento de dos días | V0229 | el filtro: 9 el 26/11 y 1 el 27/11 |
| seguimiento vacío | grupo 25 | *«Todavía no programaste facturas.»* |
| `sin permiso` | grupo 34 | el programador no sale en su menú y la página, abierta a mano, lo dice |

El seguimiento de bdnava08 se ve hasta el 12/12/2026 (lo del 27/11, hasta el 13/12).

---

## 6 · Cierre

- [x] pantalla nueva con «Por programar» y «En el almacén», probada con el simulacro del contrato del 02/12
- [x] grupo 25 en el menú, sin mover la barra del móvil
- [x] ya no usamos las rutas viejas
- [x] «En el almacén» sin refresco automático: se actualiza cuando el vendedor toca «Actualizar»
- [ ] sus respuestas a la sección 3
- [ ] recorrido en bdnava08 (sección 5), con el `200` coordinado
- [ ] salida el mismo día: primero el backend
