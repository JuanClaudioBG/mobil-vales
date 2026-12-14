# Acceso con cuentas (F1): contención, alta, publicación y rollback

Este documento acompaña a la rama `f1-autenticacion`. **Nada de lo que describe
se ha ejecutado en producción.** Cada paso que toca producción (Firebase
Console, reglas, GitHub Pages) lo hace el propietario del proyecto, en el orden
indicado, después de revisar esta rama.

> En este repositorio público no van correos, contraseñas, PIN ni nombres de
> los operadores. Aquí se les llama **operador 1** y **operador 2**.

---

## 1. Modelo de acceso

| Pieza | Qué hace | Dónde |
| --- | --- | --- |
| **Cuenta** (correo y contraseña) | Identifica al operador. La sesión queda guardada en el icono del teléfono (IndexedDB). La contraseña sólo se escribe en el alta y para recuperar la sesión. | Firebase Authentication |
| **Reglas** | **Autorizan** de verdad: sólo los dos UID de `operadores()` leen o escriben, siempre con proveedor `password`, y sólo con sesiones iniciadas después de su `sesionDesde`. Además validan la forma de cada documento y la asignación, la anulación y la devolución de folios, igual que antes. | `firestore.rules` |
| **PIN local** (4 dígitos) | Protección **complementaria** del teléfono: se pide al abrir la app, tras 5 min sin uso, al volver de segundo plano después de 60 s y para confirmar anulaciones, aprobaciones de folios en revisión e importaciones. Esperas de 30 s, 1, 2, 5 y 10 min desde el 5.º error; al 10.º se cierra la sesión. Se guarda sólo su derivación PBKDF2-SHA-256 (310 000 iteraciones, sal aleatoria) en el teléfono. | `js/pin-local.js`, `js/acceso.js` |
| **Registrado por** | Sale de la cuenta: nombre (`token.name`) y UID. No se teclea. Las reglas exigen que ambos coincidan con el token. Lo mismo para `anuladoPor`, `importadoPor` y `aprobadoPor`. Los documentos históricos, sin UID, siguen siendo válidos y anulables. | `js/app.js`, `js/inventario.js` |

El PIN **no** es la barrera de autorización: quien copiara el almacenamiento
del teléfono podría probar las 10 000 combinaciones fuera de línea. Lo que
protege los datos son la cuenta y las reglas.

---

## 2. Contención urgente (antes de publicar F1)

**Situación verificada (12 dic 2026, sólo lectura):** las reglas publicadas
permiten **leer sin sesión** `vales` e `inventario`. Cualquiera que conozca el
`projectId` (que viaja en `js/config.js`, público) puede descargar todo el
historial **y el `qrImageBase64` de los folios disponibles**. No hay registros
de acceso a datos, así que no se puede saber si alguien lo hizo.

> Si el QR basta para canjear un vale en la gasolinera, cada folio disponible
> expuesto equivale a dinero. Ese es el criterio para decidir la pausa.

### Opción A — Pausa inmediata (recomendada si el QR basta para canjear)

1. Firebase Console → **Firestore Database → Reglas**.
2. Sustituir todo el texto por el de `reglas/pausa.rules` → **Publicar**.
3. En ~1 minuto nadie lee ni escribe desde la app (tampoco los operadores).
   Los datos no se tocan. El respaldo con gcloud sigue funcionando (no pasa por
   las reglas).
4. Mientras dure, la app **no muestra QR ni asigna folios**. Si hay que
   entregar vales, apuntar en papel folio, persona, monto y fecha. Ojo: al
   volver, «¿Vale de fecha anterior?» asigna el **siguiente folio disponible**
   de esa denominación (el número más bajo sin vencer), no necesariamente el
   que se entregó; para
   que coincidan hay que entregar en ese mismo orden o registrar el folio
   exacto con una función que hoy no existe. Lo más seguro es que la pausa
   dure poco.
5. La pausa termina al publicar F1 (sección 5). **No** se sale de la pausa
   volviendo a las reglas anteriores (eso reabre la lectura pública).

### Opción B — Corte directo con pausa breve (si se prefiere no parar antes)

Hacer la sección 5 de una sola vez (30–60 min). La exposición termina en
cuanto se publican las reglas nuevas (paso 5.4); entre ese paso y el alta de
los teléfonos la app vieja ya no lee nada, que equivale a una pausa corta.

**Sin regla intermedia.** El plan anterior incluía unas reglas «R1» de
transición. Con la app vieja sin cuentas, R1 sólo serviría de pausa, así que se
va directo de las reglas actuales a las de F1.

---

## 3. Instrucciones para Firebase Console

Todo en el proyecto `mobil-vales`, plan **Spark** (no hace falta cambiarlo: el
inicio de sesión con correo y contraseña no tiene costo en Spark). No se agrega
ningún propietario nuevo al proyecto.

### 3.1 Activar el proveedor

1. **Authentication → Comenzar** (la primera vez).
2. **Sign-in method → Correo electrónico/contraseña → Habilitar.** Dejar
   **desactivado** «Vínculo de correo electrónico (acceso sin contraseña)».
   Guardar.
3. No activar ningún otro proveedor (ni anónimo, ni Google, ni teléfono).

### 3.2 Configuración

En **Authentication → Configuración (Settings)**:

- **Protección contra la enumeración de correos**: comprobar que está
  **activada** (los proyectos nuevos la traen así). La app ya responde con el
  mismo mensaje para correo inexistente y contraseña equivocada.
- **Política de contraseñas** (si aparece): exigir al menos 12 caracteres.
- **Acciones de usuario → «Habilitar la creación (registro)»** (si aparece):
  **desactivarla**, para que nadie cree cuentas con la `apiKey` pública. Si no
  aparece en el plan actual, no cambiar de plan por esto: una cuenta creada por
  un tercero no tiene acceso, porque su UID no está en las reglas (lo prueba
  `tests/verify-reglas-acceso.mjs`).
- **Plantillas → idioma**: Español, para el correo de «restablecer contraseña».

### 3.3 Crear las dos cuentas (sin compartir contraseñas)

1. **Authentication → Users → Agregar usuario.**
2. Correo real del operador 1 y una contraseña **temporal larga y aleatoria**
   que nadie necesita recordar (p. ej. generada por el llavero de iCloud y
   descartada). Agregar.
3. Repetir con el operador 2.
4. Copiar el **UID** de cada fila (columna «UID de usuario»). No es secreto,
   pero sí exacto: 28 caracteres, sin guiones.
5. Cada operador fija **su** contraseña desde la app: en la pantalla de entrada
   escribe su correo y toca **«¿Olvidaste tu contraseña?»**; le llega el
   enlace. Así ninguna contraseña pasa por otra persona, por un chat ni por el
   repositorio.

### 3.4 Poner los UID en las reglas

En `firestore.rules`, función `operadores()`, sustituir los marcadores:

```
'UID-PENDIENTE-OPERADOR-1': 0,   →   '<UID del operador 1>': 0,
'UID-PENDIENTE-OPERADOR-2': 0    →   '<UID del operador 2>': 0
```

El número es `sesionDesde` (0 = todas las sesiones valen). Mientras queden los
marcadores, **nadie** tiene acceso (los marcadores llevan guiones y no pueden
ser UID): un despliegue accidental falla cerrado.

Antes de publicar, correr la suite (sección 7). `verify-reglas-acceso` y
`verify-sin-secretos` comprueban que el mapa tiene exactamente dos entradas
UID → número y nada más.

### 3.5 Publicar las reglas

Una de las dos:

- **Console:** Firestore Database → Reglas → pegar el contenido completo de
  `firestore.rules` → **Publicar**.
- **CLI:** `npx -y firebase-tools@latest deploy --only firestore:rules`
  (con el proyecto `mobil-vales` seleccionado).

Comprobar en **Reglas → Área de pruebas (Rules Playground)**:

| Simulación | Resultado esperado |
| --- | --- |
| `get /vales/<cualquier id>` sin autenticación | **Denegado** |
| Igual, autenticado con el UID del operador 1, proveedor `password` | Permitido |
| Igual, autenticado con otro UID | **Denegado** |

Si la simulación autenticada del operador saliera denegada, puede ser porque el
token simulado no lleva `auth_time`: en ese caso la prueba que vale es el alta
real (sección 4), y las dos filas «Denegado» siguen siendo obligatorias.

**Historial de reglas:** Console guarda versiones anteriores. **No** usar
«Revertir» hacia la versión anterior a F1: reabre la lectura pública.

---

## 4. Alta de los dos celulares

Requisitos: reglas de F1 publicadas con los dos UID (3.5) y la app nueva
publicada (5.5).

En **cada** iPhone, con **su** cuenta. Se hace **dentro del icono instalado**:
el icono guarda la sesión aparte de Safari, y lo que se haga en Safari no le
sirve.

1. Abrir el icono. Si aparece la pantalla vieja («Ingresa el PIN de acceso»),
   esperar un minuto con la app abierta: se actualiza sola. También vale
   cerrarla desde el selector de apps y volver a abrirla.
2. **«Entra con tu cuenta»**: correo y contraseña. El llavero de iCloud puede
   guardarla.
3. **«¿Con qué nombre quieres aparecer en los registros?»** (sólo la primera vez
   de cada cuenta): el nombre que debe verse en «Registrado por». Puede ser el
   mismo que ya aparece en los registros históricos.
4. **«Crea el PIN de 4 dígitos de este teléfono»**, dos veces. Puede ser el
   mismo en los dos teléfonos si así lo prefieren. No reutilizar los PIN que
   estaban escritos en `js/config.js` antes de F1 (están en el historial
   público del repositorio), ni el código de desbloqueo del teléfono.
5. Comprobar **sin escribir nada**:
   - Registro muestra «Registrado por **tu nombre**» y el 🔒 arriba a la derecha.
   - Admin → «Sesión en este teléfono» muestra tu nombre y tu correo.
   - El historial carga; un QR existente se abre con «Ver».
   - 🔒 bloquea; el PIN desbloquea y todo sigue igual.

No hacer registros de prueba en producción: el primer registro real sirve de
comprobación (debe guardar sin error y mostrar el QR).

---

## 5. Publicación (orden y tiempos)

**Antes (cualquier día previo, sin cortar el servicio):**

- 5.0 Respaldo cifrado de producción y su restauración de prueba en el
  emulador: `docs/respaldo.md`. Activar la protección contra eliminación de la
  base de datos (paso 0 de ese documento).
- Revisar esta rama y la vista previa (sección 6).

**El día del corte (30–60 min, los dos operadores disponibles):**

| Paso | Acción | Efecto |
| --- | --- | --- |
| 5.1 | (Opción A) Publicar `reglas/pausa.rules`, si no está ya. | Exposición cerrada. Operación en papel. |
| 5.2 | Console: activar correo/contraseña y crear las dos cuentas (3.1–3.3). | Sin efecto en la app. |
| 5.3 | Poner los UID en `firestore.rules` (3.4), correr la suite (7) y hacer commit. | Local. |
| 5.4 | Publicar `firestore.rules` (3.5) y comprobar en el Rules Playground. | **Fin de la exposición.** La app vieja deja de leer. |
| 5.5 | Subir `version.json` (formato `AAAA-MM-DD-N`, commit `chore: version …`) y hacer push de `main` a GitHub. | GitHub Pages publica en 1–2 min. Los iconos abiertos se recargan solos. Algunos archivos pueden tardar hasta 10 min por caché. |
| 5.6 | Cada operador fija su contraseña (3.3.5) y da de alta su teléfono (4). | Servicio restablecido. |
| 5.7 | Comprobar desde una ventana privada, sin cuenta: pantalla de entrada y ningún dato. | |

**Orden obligatorio: reglas (5.4) antes que app (5.5).** Con las reglas
anteriores, la app nueva no puede guardar: escribe `registradoPorUid`, que esas
reglas no admiten. Con las reglas nuevas, la app vieja no lee nada. Por eso no
hay un estado intermedio útil y el corte se hace de una vez.

**Cachés mezcladas.** Si un teléfono combina archivos nuevos con viejos:

- `index.html` viejo con módulos nuevos: avisa «Hay una versión nueva de la
  app. Ciérrala y vuelve a abrirla».
- `app.js` viejo con `config.js` nuevo: `ACCESS_PIN` y `ADMIN_PIN` valen `null`,
  así que ningún PIN la desbloquea.

En los dos casos no se ve ningún dato, porque las reglas ya lo impiden.

---

## 6. Vista previa local (cuentas y datos ficticios)

```bash
node herramientas/vista-previa/vista-previa.mjs
# abrir http://127.0.0.1:8780 con la vista móvil del navegador
```

Levanta los emuladores de Firestore y Authentication en `127.0.0.1` (proyecto
`demo-vales-vista-previa`, que no existe en Firebase) y sirve la app con un
`config.js` ficticio. Crea dos cuentas `@ejemplo.invalid` (la consola muestra
las contraseñas de ejemplo) y siembra un inventario y un historial inventados.
Mientras corre acepta `revocar uno`, `revocar dos`, `restaurar` y `salir`.

**En el iPhone real no sirve por la red local:** el PIN necesita WebCrypto, que
Safari sólo ofrece en `https` o en `localhost`. La prueba en el teléfono real
es el alta del paso 4, ya publicado.

---

## 7. Pruebas

Suite completa (ver comandos en `docs/HANDOFF.md`), con un emulador de
Firestore, uno de Authentication y servidores locales:

- **Reglas:** `verify-reglas` (71 comprobaciones, con token de operador),
  `verify-reglas-acceso` (matriz de identidades, revocación, autoría,
  históricos, pausa) y `verify-reglas-margen` (margen de expresiones ≥ 60).
- **PIN:** `verify-pin-local` (derivación, esperas, cierre al 10.º error).
- **Navegador:** `verify-acceso-ui` (alta, desbloqueo, esperas, inactividad,
  segundo plano, bloqueo, cierre de sesión, acceso revocado, sin
  almacenamiento) y `verify-ui-release` (SDK real + emuladores: alta completa,
  registro con autoría, anulación con PIN, históricos, revocación, cuenta
  ajena rechazada).
- **Estáticas:** `verify-sin-secretos` (sin PIN, correos ni emuladores en lo
  publicado).

---

## 8. Rollback y recuperación

**Principio:** volver a las reglas anteriores **no** es un rollback admisible,
porque reabre la lectura pública. Sólo se haría con una decisión expresa del
propietario, y por escrito.

| Problema | Qué hacer |
| --- | --- |
| La app nueva tiene un fallo que impide trabajar | Corregir y publicar una versión nueva. Mientras tanto, pausa (`reglas/pausa.rules`) y operación en papel. **No** volver a publicar la app vieja: sin cuentas no lee nada con las reglas nuevas. |
| Las reglas rechazan algo legítimo | Pausa si urge; corregir `firestore.rules`, correr la suite y volver a publicar. No usar «Revertir» del historial de reglas. |
| Teléfono perdido o robado | 1) En `operadores()`, poner el `sesionDesde` de esa cuenta en «ahora» (`date +%s` en la Mac) y publicar las reglas: en ~1 min se rechaza toda sesión anterior, aunque su token siga vigente. 2) Console → Users → **Inhabilitar** la cuenta y restablecer su contraseña. 3) Para volver: habilitar la cuenta y entrar con la contraseña nueva (sesión posterior a `sesionDesde`). |
| Olvido del PIN | «Olvidé mi PIN» → entrar con correo y contraseña → crear un PIN nuevo. |
| Olvido de la contraseña | «¿Olvidaste tu contraseña?» → enlace por correo. |
| 10 errores de PIN | La sesión se cierra en ese teléfono; volver a entrar con la contraseña. |
| Cambio de teléfono | Alta en el nuevo (4). En el viejo: Admin → «Cerrar sesión». Si el viejo ya no está a mano, revocar como si se hubiera perdido. |
| Datos dañados | Hay respaldo cifrado (`docs/respaldo.md`). Restaurar en producción **no** está cubierto: requiere una autorización aparte. |

`sesionDesde` revoca **todas** las sesiones de esa cuenta anteriores a ese
instante, en todos sus teléfonos. La persona vuelve a entrar con su contraseña
y conserva su PIN.

---

## 9. Límites conocidos

- Un teléfono **desbloqueado y con la app abierta** da acceso hasta que se
  bloquea (5 min sin uso, 60 s en segundo plano o 🔒).
- El nombre de «Registrado por» lo elige cada operador en su alta. Lo que
  identifica sin ambigüedad es `registradoPorUid`.
- Las reglas sólo evalúan el token: inhabilitar una cuenta en Console no corta
  su token vigente (dura hasta 1 h). Para cortar al momento, usar `sesionDesde`.
- El presupuesto de expresiones de las reglas está cerca del límite: margen de
  75 unidades con F1, frente a 83 antes. Ver `docs/HANDOFF.md`.
