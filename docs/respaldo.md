# Respaldo cifrado de Firestore y verificación de recuperación

Este procedimiento lo ejecuta **Juan, en su Mac**, con su sesión de `gcloud`.
El respaldo contiene los QR de los vales (tienen valor económico) y nombres de
personas: trátalo como efectivo.

Cuándo hacerlo:

- **Antes de cualquier cambio de reglas o de acceso** (obligatorio antes del corte a F1).
- Después, de forma periódica (sugerido: cada semana y antes de cada publicación).
  En el plan Spark no hay respaldos automáticos ni PITR.

Herramientas, ambas sin dependencias (Node 18 o posterior):

| Archivo | Qué hace |
|---|---|
| `herramientas/respaldo/leer.mjs` | **Sólo lee** producción (o un emulador) y escribe el respaldo dentro de una imagen cifrada. |
| `herramientas/respaldo/verificar.mjs` | Comprueba la integridad y la coherencia, y hace una restauración de prueba **sólo en un emulador local**. |
| `tests/verify-respaldo.mjs` | Prueba ambas herramientas con datos ficticios contra el emulador. |

## Garantías de `leer.mjs`

- Al arrancar se lee a sí mismo y **aborta** si contiene un verbo de escritura de la API.
- Cada petición pasa por una lista cerrada de lecturas: `GET` de colecciones, `COUNT` y la lista de colecciones.
- Producción sólo con `--produccion` explícito y el proyecto fijo `mobil-vales`.
- El destino tiene que estar **dentro de una imagen de disco cifrada y montada** (lo comprueba con `hdiutil info`) y nunca dentro del repositorio.
- Todas las lecturas usan el **mismo `readTime`**, así que el resultado es una foto coherente de `vales` e `inventario`. Además compara lo exportado con un `COUNT` del servidor en ese mismo instante.
- Por consola sólo muestra recuentos, rutas y hashes. El token de `gcloud` no se imprime ni se guarda.
- Si algo falla a mitad de camino, deja `INCOMPLETO.txt` en la carpeta y `verificar.mjs` la rechaza.

**Limitación conocida:** el emulador no admite `readTime`, `COUNT` ni `listCollectionIds` por REST, así que esa parte sólo se ejercita en producción. Si fallara, el script termina sin escribir nada fuera del destino. Las demás comprobaciones están probadas con datos ficticios.

## 0. Una sola vez: protección contra eliminación

Google Cloud Console → *Firestore* → *Bases de datos* → `(default)` → **Protección contra la eliminación: Habilitar**.
Es gratis e impide borrar la base de datos completa por accidente.

## 1. Una sola vez: crear la imagen cifrada

```bash
hdiutil create -size 1g -fs APFS -encryption AES-256 \
  -volname RespaldoVales ~/Documents/RespaldoVales.dmg
```

macOS pide una **frase de contraseña**. Genérala con tu gestor de contraseñas y guárdala ahí. Sin ella no se puede recuperar nada.
Con unos 6 KB de QR por folio, 1 GB alcanza para decenas de miles de vales.

## 2. Hacer el respaldo

```bash
hdiutil attach ~/Documents/RespaldoVales.dmg          # pide la frase; monta /Volumes/RespaldoVales
gcloud auth login                                      # si la sesión de gcloud caducó
cd ~/Proyectos/Gasolinera-Familiar/mobil-vales
node herramientas/respaldo/leer.mjs --produccion --destino /Volumes/RespaldoVales
```

Crea `/Volumes/RespaldoVales/respaldo-AAAAMMDD-HHMMSSZ/` con:

- `vales.jsonl` e `inventario.jsonl`: un documento por línea, con los tipos exactos de Firestore.
- `manifest.json`: `readTime`, recuentos, SHA-256, versión de reglas vigente y hash del script.
- `SHA256SUMS`: se puede comprobar también con `shasum -a 256 -c SHA256SUMS`.

**Costo:** una lectura por documento, más unas pocas de control. Cabe holgadamente en las 50,000 lecturas diarias de Spark.

## 3. Verificar

```bash
node herramientas/respaldo/verificar.mjs --respaldo /Volumes/RespaldoVales/respaldo-AAAAMMDD-HHMMSSZ
```

- **Integridad** (debe salir OK): hashes, recuentos y que cada línea sea un documento.
- **Coherencia** (avisos, sólo con ID y folio): vales activos con su folio asignado, folios repetidos y folios sin QR.
  Un histórico puede generar avisos. Revísalos antes del corte.

## 4. Restauración de prueba (emulador local)

Demuestra que el respaldo se puede volver a cargar documento por documento. No toca producción: el script rechaza cualquier host que no sea local y cualquier proyecto que no empiece con `demo-`.

```bash
export PATH="/opt/homebrew/opt/openjdk/bin:$PATH"
java -jar ~/.cache/firebase/emulators/cloud-firestore-emulator-v1.22.0.jar \
  --host 127.0.0.1 --port 8089 &
node herramientas/respaldo/verificar.mjs \
  --respaldo /Volumes/RespaldoVales/respaldo-AAAAMMDD-HHMMSSZ \
  --restaurar-en-emulador 127.0.0.1:8089 --proyecto demo-restauracion
kill %1
```

Debe terminar con `Restauración OK … cada documento es idéntico al respaldo`.
`createTime` y `updateTime` no se restauran porque los fija el servidor, pero quedan guardados en el `.jsonl`.

## 5. Guardar

```bash
hdiutil detach /Volumes/RespaldoVales
```

Copia `RespaldoVales.dmg` (sigue cifrado) a un **segundo lugar**, por ejemplo un disco externo.
Nunca lo copies al repositorio, a una carpeta sin cifrar ni a un chat.

## Respaldos hechos

Todos dentro de `RespaldoVales.dmg` (AES-256), cada uno en su carpeta; ninguno sobrescribe a otro.

| Carpeta | Cuándo | Contenido |
| --- | --- | --- |
| `respaldo-20261214-033817Z` | 13 dic 2026, 21:38 CST (antes del corte a F1) | `vales` e `inventario` |
| `respaldo-20261215-171447Z` | 15 dic 2026, 11:14 CST (antes del registro global) | colecciones de F2; registro global y Personal todavía vacíos |

Los dos están verificados (hashes, recuentos con el `COUNT` del servidor y restauración idéntica en un emulador). El siguiente ya incluirá el registro global.

## Qué NO cubre

- **Cuentas de Firebase Authentication.** Son dos y se recrean en minutos. Habría que actualizar los UID en `firestore.rules`.
- **Restaurar en producción.** Sería un procedimiento aparte: sólo crear documentos que no existan, nunca sobrescribir datos más nuevos, y únicamente con autorización expresa.
- **Copias que un tercero haya podido hacer** mientras las lecturas fueron públicas.

## Prueba automática de las herramientas

```bash
FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 node tests/verify-respaldo.mjs
```

Crea su propia imagen cifrada temporal con una clave aleatoria y la borra al terminar. Siembra 656 documentos ficticios y cubre:

- respaldo y restauración, con varias páginas;
- que el origen no cambie;
- permisos de los archivos;
- detección de un byte alterado;
- los rechazos: destino sin cifrar, emulador remoto, proyecto que no es `demo-` y script con un verbo de escritura;
- que, con las reglas de F1, sin credencial de operador la lectura se niega y el respaldo queda marcado `INCOMPLETO`. En el emulador la prueba lee con el token **ficticio** de un operador (`RESPALDO_TOKEN_EMULADOR`, que `leer.mjs` rechaza junto con `--produccion`). En producción se lee con la cuenta de gcloud (IAM), a la que las reglas no se aplican.
