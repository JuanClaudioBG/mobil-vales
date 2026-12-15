# F2 · Espacios Spectro y Personal

Una app, un Firebase, dos inventarios independientes. Ambos operadores tienen acceso completo a los dos.

## Datos

| | Spectro | Personal |
|---|---|---|
| Vales | `vales/` (los de siempre) | `espacios/personal/vales/` |
| Inventario | `inventario/` (los de siempre) | `espacios/personal/inventario/` |
| Personas | directorio fijo (`js/config.js`) | Beneficiario predeterminado: el titular (`ESPACIOS.personal.predeterminado` en `js/espacio.js`; sin documento). Además, `espacios/personal/beneficiarios/` (alta desde el celular; Empleado, Familia o Socio, fija; se oculta, no se borra) |
| Excel | `vales-spectro-AAAA-MM-DD.xlsx`, rojo | `vales-personal-AAAA-MM-DD.xlsx`, azul marino |

Registro global, común a los dos:

- `codigos/{sha256 del contenido del QR}` = {espacio, folio}. Un QR se canjea en un solo folio de un solo espacio.
- `folios/{folio sin ceros a la izquierda}` = {espacio, folio, huella}. Otro QR con el mismo número entra en revisión (D5).
- `control/registroGlobal.completo`. Mientras no sea `true`, Personal no importa. Sólo lo escribe la herramienta de registro inicial.

Las rutas sólo se escriben en `js/espacio.js` (lo vigila `tests/verify-espacios.mjs`). El bloque de Personal en `firestore.rules` es el gemelo generado del de Spectro: `node herramientas/reglas/espacios.mjs --escribir` después de cambiar el de Spectro.

## Uso

- **Espacio activo**: el parámetro `?espacio=`. Al abrir la app desde el icono, el selector (saldo y vales disponibles de cada uno) aparece después del PIN. El chip del encabezado cambia de espacio sin pedir el PIN otra vez. Bloquear con 🔒 conserva el espacio (D9).
- **Registro en Personal**: el titular ya está elegido («Beneficiario … Cambiar ›»). «Cambiar» abre una hoja inferior con el titular («Predeterminado»), las demás personas visibles, «＋ Agregar persona» y «Cancelar». Tras cada entrega y con «Limpiar» vuelve al titular. Si el guardado falla se conservan el beneficiario y los montos. Mientras hay una consulta, confirmación o escritura en curso, no se puede cambiar. Ocultar personas sigue en Admin, donde el titular aparece fijo y sin «Ocultar».
  - **Titular sin documento.** Abrir la app no escribe nada, los dos operadores comparten el mismo titular y no puede duplicarse: su nombre se rechaza al dar de alta, y un documento con su ID no se lista aparte. «Registrado por» sigue siendo la cuenta que registra.
  - **Categoría `Titular`.** Cada vale del titular la lleva. Las reglas (`isValidCategoria`) sólo la admiten en Personal y sólo con su nombre exacto. Spectro y el catálogo de beneficiarios siguen con Empleado, Familia y Socio. Historial y Dashboard la tienen como filtro y Personal suma una tarjeta «Titular»; en el Excel tiene su propio color. `verify-espacios` comprueba que el nombre de las reglas es el de `js/espacio.js`.
- **Importar PDF**: análisis → vista previa con el inventario de destino destacado → PIN (D7) → lotes de 10 (D8). Lo que no entra se lista con su motivo: ya está, QR de otro espacio u otro folio, repetido en el PDF o formato incompatible. Si se interrumpe, se vuelve a importar el mismo PDF: lo guardado se reconoce.
- **Revisión**: «Aprobar» (folio repetido, con PIN) o «Leer QR y aprobar» (QR ilegible: primero la imagen guardada y, si no sirve, una foto del QR impreso; la imagen se regenera y se comprueba) (D6).
- El PDF real de Personal aún no existe. El importador usa el formato de Combusa y no presume proveedor ni numeración global: lo incompatible se bloquea y se explica.

## Registro inicial (folios de Spectro anteriores a F2)

> **Aplicado el 15 dic 2026** con autorización expresa (detalle en `docs/HANDOFF.md`): 710 códigos y 710 números de folio, `control/registroGlobal.completo = true`. **Personal ya importa.** No hay que volver a ejecutarlo; los folios nuevos los registra la app.

Requiere autorización: lee los QR reales y crea documentos administrativos. Antes hay que hacer un respaldo nuevo (`docs/respaldo.md`; ya incluye Personal y el registro).

```sh
export JSQR_JS=…/jsQR.js PNGJS_MODULE=…/node_modules/pngjs   # jsQR 1.4.0, comprobado por SHA-256
node herramientas/registro/registrar.mjs --produccion --simular                  # sólo lee; da recuentos y la huella del plan
CONFIRMO_REGISTRO=mobil-vales node herramientas/registro/registrar.mjs --produccion --aplicar --plan <huella>
```

Sólo crea `codigos/` y `folios/` y nunca modifica documentos históricos. Los folios en revisión se registran al aprobarlos en la app. Si hay excluidos o conflictos, `completo` queda en `false` hasta revisarlos (o `--abrir-personal`).

`control/registroGlobal` se escribe sólo después de releer cada código y folio del plan en el estado **actual**. Hasta `4892009` se releía con el `readTime` del plan y la comprobación fallaba siempre en producción: fue el incidente del 15 dic, con fallo seguro y resuelto reanudando. Si una vuelta se corta o su comprobación falla, `control` no se escribe y Personal sigue cerrado. Para reanudar se simula de nuevo (lo registrado sale como «registrados ya por una vuelta anterior») y se aplica la huella nueva; nada se duplica ni se reescribe, porque cada creación exige que el documento no exista.

## Publicación (orden obligatorio)

> **Hecha**: reglas y app el 14 dic 2026 (ruleset `240c94b0…`, app `2026-12-14-2`, `main` = `6185862`) y registro inicial el 15 dic.

1. Suite completa en verde (incluye la app de F1 contra las reglas F2: registra y anula).
2. **Reglas F2** primero. Con ellas, la app de F1 que siga abierta registra y anula igual; sólo su importación de PDF queda cerrada.
3. **App** después: avance directo de `main` (sin forzar) y `version.json` nuevo.
4. Personal queda con la importación cerrada hasta el registro inicial.

## Recuperación (probada en el emulador)

- **Falla la app F2**: `git revert` de los commits de F2 en `main` y push sin forzar. La app de F1 funciona con las reglas F2 (su prueba de UI completa pasa contra ellas).
- **Fallan las reglas F2**: primero la app (punto anterior) y después las reglas R2: `tests/fixtures/reglas-r2-f1.rules`, copia exacta del ruleset `ab533e83` (SHA-256 `743b0b67…`). Con R2, Spectro registra y anula y Personal y el registro quedan intactos, aunque inaccesibles. Los folios de Spectro importados con F2 esperan a que F2 vuelva. Al publicar F2 de nuevo, todo sigue (`verify-reglas-espacios` §10).
- **Titular (15 dic; reglas `a35729bf…`, app `2026-12-15-1`)**
  - **Condición para cualquier vuelta atrás.** Tiene que conservar la capacidad de consultar y anular los vales con categoría «Titular».
  - **Reglas.** Las de vuelta atrás deben seguir admitiendo «Titular» en Personal (`isValidCategoria`). No se puede volver a `240c94b0…`, ni a R2 ni a reglas anteriores, en cuanto exista un vale «Titular»: con ellas, su anulación se rechaza.
  - **App.** Si falla, `git revert` de `5ec13c8` sin forzar y las reglas actuales se quedan. La app anterior consulta y anula esos vales con estas reglas, aunque no tiene filtro ni tarjeta «Titular».
- **Emergencia de seguridad**: la pausa, sólo con autorización. Nunca las reglas públicas.

## Pruebas de F2

`verify-espacios`, `verify-importacion`, `verify-reglas-espacios` (emulador), `verify-registro-global` y `verify-registro-reanudacion` (emulador; `JSQR_JS`, `PNGJS_MODULE`, `QRCODE_MODULE`; la segunda, con un proxy que interpreta `readTime`, cubre el incidente del 15 dic y la reanudación tras un lote cortado), `verify-personal-ui` y `verify-beneficiario-ui` (SDK real y emuladores; `JSQR_JS`; la segunda usa dos operadores y comprueba titular, tercero, alta simultánea, error, Historial, Excel, Spectro y 360/390/430 px), además de `verify-respaldo` ampliada.
