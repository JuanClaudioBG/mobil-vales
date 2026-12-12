// ============================================================================
//  CONFIGURACIÓN  —  Reemplaza los valores de marcador de posición
// ============================================================================
//
//  1) FIREBASE
//     Pega aquí la configuración real de tu proyecto de Firebase.
//     La obtienes en:  Consola de Firebase → Configuración del proyecto →
//     "Tus apps" → App web → SDK de Firebase → Config.
//     O por CLI:  npx -y firebase-tools@latest apps:sdkconfig web <APP_ID>
//
export const firebaseConfig = {
  apiKey: "AIzaSyCK5In_kXB2GQ8HrPu0c76d7CO7IkkBH9M",
  authDomain: "mobil-vales.firebaseapp.com",
  projectId: "mobil-vales",
  storageBucket: "mobil-vales.firebasestorage.app",
  messagingSenderId: "344444918306",
  appId: "1:344444918306:web:3e24c858a85054231d087b",
};

// ============================================================================
//  2) ACCESO
//
//  Quién puede leer y escribir lo deciden Firebase Authentication (una cuenta
//  de correo y contraseña por operador) y las reglas de Firestore
//  (firestore.rules → operadores()). El PIN de 4 dígitos es LOCAL de cada
//  teléfono: lo crea cada operador al dar de alta su teléfono y sólo se guarda
//  como derivación PBKDF2 (js/pin-local.js). Aquí no hay PIN, contraseñas ni
//  correos.
//
//  ACCESS_PIN y ADMIN_PIN quedan en null A PROPÓSITO: un app.js antiguo que
//  siga en la caché del teléfono importa estos nombres; con null sigue
//  cargando pero ningún PIN lo desbloquea, y la versión nueva lo reemplaza.
//  No borrarlos hasta que ningún teléfono pueda tener esa versión en caché.
// ============================================================================
export const ACCESS_PIN = null;
export const ADMIN_PIN = null;

// Nombre de la colección en Firestore.
export const COLLECTION = "vales";

// Colección del inventario de vales físicos de Combusa (uno por folio).
export const INVENTARIO_COLLECTION = "inventario";

// Opciones permitidas (deben coincidir con firestore.rules).
export const CATEGORIAS = ["Empleado", "Familia", "Socio"];

// Denominaciones que se OFRECEN en el formulario (los botones de monto).
// Es a propósito un SUBCONJUNTO de lo que aceptan las reglas: firestore.rules
// sigue admitiendo 4000 porque hay vales históricos guardados con ese monto y
// `hasValidCommonFields()` revalida `monto` también al actualizar —quitarlo de
// las reglas impediría anularlos. Combusa sólo surte 200/300/500/1000.
export const MONTOS = [200, 300, 500, 1000];

// Denominaciones que surte Combusa en el PDF de vales físicos. Hoy coincide
// con MONTOS: todo lo que puede registrarse sale del inventario. Si algún día
// se ofrece una denominación fuera de esta lista, esa seguiría usando el QR
// generado por la app en vez de un folio real.
export const INVENTARIO_MONTOS = [200, 300, 500, 1000];

// Estados posibles de un vale del inventario (deben coincidir con las reglas).
export const INVENTARIO_STATUS = [
  "disponible",
  "revision_requerida",
  "asignado",
  "canjeado",
  "vencido",
];

// Orden de los departamentos en el selector de persona.
export const DEPARTAMENTOS = [
  "Socios",
  "Familia",
  "Ventas",
  "Administración",
  "Operaciones",
  "Logística",
  "Soporte",
];

// Directorio fijo de personas. `categoria` se autocompleta a partir de aquí.
// `label` (opcional) es el texto a mostrar en el selector.
export const PERSONAS = [
  // Socios
  { nombre: "Eugenio Galán", categoria: "Socio", depto: "Socios" },
  // Familia
  { nombre: "Juan Jr", categoria: "Familia", depto: "Familia" },
  { nombre: "Andrea", categoria: "Familia", depto: "Familia" },
  { nombre: "Lorena", categoria: "Familia", depto: "Familia" },
  { nombre: "Juan Claudio Belloc", categoria: "Familia", depto: "Familia", label: "Juan Claudio Belloc (Jefe · Socio · Familia)" },
  // Empleados — Ventas
  { nombre: "Erick", categoria: "Empleado", depto: "Ventas" },
  { nombre: "Marcelino", categoria: "Empleado", depto: "Ventas" },
  { nombre: "Ventas (General)", categoria: "Empleado", depto: "Ventas" },
  // Empleados — Administración
  { nombre: "Karen", categoria: "Empleado", depto: "Administración" },
  { nombre: "Aracely", categoria: "Empleado", depto: "Administración" },
  // Empleados — Operaciones
  { nombre: "Yankee", categoria: "Empleado", depto: "Operaciones" },
  { nombre: "Juanjo", categoria: "Empleado", depto: "Operaciones" },
  { nombre: "Héctor", categoria: "Empleado", depto: "Operaciones" },
  { nombre: "Operaciones (General)", categoria: "Empleado", depto: "Operaciones" },
  // Empleados — Logística
  { nombre: "Juan Ramon", categoria: "Empleado", depto: "Logística" },
  // `vehiculos`: Registro pide elegir uno y lo guarda en toda la entrega.
  { nombre: "Quiroz", categoria: "Empleado", depto: "Logística", vehiculos: ["Ram", "Suburban"] },
  { nombre: "Daniel", categoria: "Empleado", depto: "Logística" },
  // Empleados — Soporte
  { nombre: "Lucio", categoria: "Empleado", depto: "Soporte" },
  { nombre: "Emmanuel", categoria: "Empleado", depto: "Soporte" },
  { nombre: "Soporte (General)", categoria: "Empleado", depto: "Soporte" },
];

// Color por persona (gráfica del dashboard y leaderboard).
export const PERSONA_COLORS = {
  "Eugenio Galán": "#7c4dff",
  "Juan Jr": "#3aa0ff",
  "Andrea": "#22c98e",
  "Lorena": "#f5a623",
  "Juan Claudio Belloc": "#e6567a",
  "Erick": "#9b7bf0",
  "Marcelino": "#5bc8ff",
  "Karen": "#7fe0b0",
  "Aracely": "#ffd166",
  "Yankee": "#ff6b6b",
  "Juanjo": "#c9a8ff",
  "Héctor": "#4ecdc4",
  "Alex": "#ff9f43",
  "Juan Ramon": "#a8e6cf",
  "Quiroz": "#c0ca33",
  "Operaciones (General)": "#e31e24",
  "Ventas (General)": "#d946ef",
};
// Color de respaldo para nombres no listados (p. ej. datos antiguos).
export const COLOR_DEFAULT = "#8892a0";
