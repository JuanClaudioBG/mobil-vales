// ============================================================================
//  Pulso de operación (js/dashboard-data.js)
// ============================================================================
//  Ejecutar DESDE LA RAÍZ DEL REPO:
//
//      node tests/verify-dashboard-pulso.mjs
//
//  Sólo Node, sin dependencias: operationPulse() es pura (no toca DOM ni
//  Firebase) y recibe «hoy» como parámetro.
// ============================================================================
import assert from "node:assert/strict";
import {
  stretchCutoff, comparableRange, previousMonthKeys, operationPulse, PULSE_RULES,
} from "../js/dashboard-data.js";

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log("  ✓", name); };
const d = (s) => new Date(s + "T12:00:00");
let id = 0;
const v = (nombre, monto, fecha, extra = {}) =>
  ({ id: "v" + id++, nombre, categoria: extra.categoria || "Empleado", monto, date: d(fecha), anulado: false, ...extra });
const HOY = d("2026-12-10");

console.log("\n== Tramo comparable ==");
ok("mes en curso sin terminar → corte en el día de hoy", () => {
  assert.equal(stretchCutoff("2026-12", HOY), 10);
  assert.equal(stretchCutoff("2026-11", HOY), null, "mes pasado: completo");
  assert.equal(stretchCutoff("2026-12", d("2026-12-31")), null, "último día: completo");
});
ok("el corte se ajusta a meses más cortos", () => {
  assert.deepEqual(comparableRange("2026-11", 10), { dateFrom: "2026-11-01", dateTo: "2026-11-10" });
  assert.deepEqual(comparableRange("2027-02", 30), { dateFrom: "2027-02-01", dateTo: "2027-02-28" });
  assert.deepEqual(comparableRange("2026-11", null), { dateFrom: "2026-11-01", dateTo: "2026-11-30" });
});
ok("meses anteriores, del más reciente al más antiguo (cruza el año)", () => {
  assert.deepEqual(previousMonthKeys("2027-01", 3), ["2026-12", "2026-11", "2026-10"]);
});

console.log("\n== Gasto contra los mismos días ==");
const base = [
  // Septiembre–noviembre: 1–10 de cada mes suman $1,000; después del 10 hay más gasto.
  v("Ana", 1000, "2026-09-05"), v("Ana", 1000, "2026-09-25"),
  v("Ana", 500, "2026-10-03"), v("Ana", 500, "2026-10-08"), v("Ana", 1000, "2026-10-20"),
  v("Ana", 1000, "2026-11-04"), v("Ana", 1000, "2026-11-28"),
  // Diciembre al día 10: $1,200.
  v("Ana", 1000, "2026-12-02"), v("Ana", 200, "2026-12-09"),
];
ok("al día 10 compara contra el 1–10 de cada mes, no contra meses completos", () => {
  const p = operationPulse(base, {}, "2026-12", HOY);
  assert.equal(p.cutoff, 10);
  assert.deepEqual(p.refs.map((r) => [r.key, r.total]), [["2026-11", 1000], ["2026-10", 1000], ["2026-09", 1000]]);
  assert.equal(p.gasto.total, 1200);
  assert.equal(p.gasto.vsAnterior, 20);
  assert.equal(p.gasto.promedio, 1000);
  assert.equal(p.gasto.vsPromedio, 20);
});
ok("un mes ya cerrado se compara completo", () => {
  const p = operationPulse(base, {}, "2026-11", HOY);
  assert.equal(p.cutoff, null);
  assert.equal(p.gasto.total, 2000);
  assert.equal(p.gasto.anterior, 2000);
  assert.equal(p.gasto.vsAnterior, 0);
});
ok("meses sin ningún vale (antes de la app) no bajan el promedio", () => {
  const p = operationPulse([v("Ana", 500, "2026-11-03"), v("Ana", 1000, "2026-12-03")], {}, "2026-12", HOY);
  assert.deepEqual(p.refs.map((r) => r.key), ["2026-11"]);
  assert.equal(p.gasto.promedio, 500);
  const solo = operationPulse([v("Ana", 1000, "2026-12-03")], {}, "2026-12", HOY);
  assert.equal(solo.refs.length, 0);
  assert.equal(solo.gasto.vsAnterior, null);
  assert.equal(solo.gasto.vsPromedio, null);
  assert.deepEqual(solo.gastoAlto, []);
});
ok("los anulados no suman gasto; respeta Persona y Tipo", () => {
  const datos = [...base, v("Ana", 1000, "2026-12-05", { anulado: true }), v("Beto", 1000, "2026-12-05", { categoria: "Familia" })];
  assert.equal(operationPulse(datos, { persona: "Ana" }, "2026-12", HOY).gasto.total, 1200);
  assert.equal(operationPulse(datos, { tipo: "Familia" }, "2026-12", HOY).gasto.total, 1000);
});

console.log("\n== Cada persona contra sí misma ==");
const personas = [
  // Promedio 1–10 de $1,000 en sep–nov.
  ...["09", "10", "11"].flatMap((m) => [v("Sube", 1000, `2026-${m}-04`), v("Leve", 1000, `2026-${m}-04`), v("Poco", 300, `2026-${m}-04`)]),
  v("Sube", 1000, "2026-12-02"), v("Sube", 1000, "2026-12-06"), // $2,000: +100 %
  v("Leve", 1000, "2026-12-02"), v("Leve", 200, "2026-12-06"), // $1,200: +20 %, no alerta
  v("Poco", 500, "2026-12-02"), // +67 % pero sólo $200 más: no alerta
  v("Nueva", 1000, "2026-12-03"), // sin gasto antes, ≥ $1,000
  v("Nueva chica", 500, "2026-12-03"), // sin gasto antes, < $1,000
];
ok("marca a quien gasta ≥30 % y ≥$500 más que su promedio, y a quien no gastaba", () => {
  const p = operationPulse(personas, {}, "2026-12", HOY);
  assert.deepEqual(p.gastoAlto.map((x) => [x.name, x.total, x.promedio, x.pct, x.nuevo]), [
    ["Sube", 2000, 1000, 100, false],
    ["Nueva", 1000, 0, null, true],
  ]);
});
ok("el umbral está en PULSE_RULES", () => {
  assert.equal(PULSE_RULES.gastoPct, 0.3);
  assert.equal(PULSE_RULES.gastoMin, 500);
});

console.log("\n== Frecuencia de cargas ==");
const cargas = [
  // Antes: 1 día de carga en cada 1–10 (3 cargas en 30 días → cada 10 días).
  ...["09", "10", "11"].flatMap((m) => [v("Seguido", 200, `2026-${m}-05`), v("Igual", 200, `2026-${m}-05`)]),
  // Diciembre 1–10: Seguido carga 4 días distintos (cada 2.5 días); dos vales el mismo día cuentan una carga.
  v("Seguido", 200, "2026-12-01"), v("Seguido", 200, "2026-12-03"), v("Seguido", 200, "2026-12-03"),
  v("Seguido", 200, "2026-12-06"), v("Seguido", 200, "2026-12-09"),
  v("Igual", 200, "2026-12-05"),
  // Sin historial: no hay con qué comparar su frecuencia.
  v("Sin antes", 200, "2026-12-01"), v("Sin antes", 200, "2026-12-04"), v("Sin antes", 200, "2026-12-07"),
];
ok("marca a quien carga 1.5× más seguido, con al menos 3 días de carga", () => {
  const p = operationPulse(cargas, {}, "2026-12", HOY);
  assert.deepEqual(p.masSeguido, [{ name: "Seguido", cargas: 4, cada: 2.5, cadaAntes: 10, veces: 4 }]);
});

console.log("\n== Anulaciones y pocos días ==");
ok("cuenta anulaciones del periodo y del mismo tramo del mes anterior", () => {
  const datos = [
    v("Ana", 200, "2026-11-03", { anulado: true }), v("Ana", 200, "2026-11-20", { anulado: true }),
    v("Ana", 200, "2026-12-03", { anulado: true }), v("Ana", 200, "2026-12-04", { anulado: true }), v("Ana", 200, "2026-12-05"),
  ];
  assert.deepEqual(operationPulse(datos, {}, "2026-12", HOY).anulaciones, { actual: 2, vales: 3, anterior: 1 });
});
ok("avisa cuando el mes en curso lleva pocos días", () => {
  assert.equal(operationPulse(base, {}, "2026-12", d("2026-12-03")).pocosDias, true);
  assert.equal(operationPulse(base, {}, "2026-12", HOY).pocosDias, false);
  assert.equal(operationPulse(base, {}, "2026-11", HOY).pocosDias, false);
});

console.log(`\n✅ ${n} comprobaciones del pulso OK\n`);
