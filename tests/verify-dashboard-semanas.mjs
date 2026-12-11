// ============================================================================
//  Gasto por semana del detalle de solicitante (js/dashboard-data.js)
// ============================================================================
//  Ejecutar DESDE LA RAÍZ DEL REPO:
//
//      node tests/verify-dashboard-semanas.mjs
//
//  Sólo Node: weeklySpend() y weeklyReading() son puras y reciben «hoy».
// ============================================================================
import assert from "node:assert/strict";
import { weekStart, weeklySpend, weeklyReading, isoDay } from "../js/dashboard-data.js";

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log("  ✓", name); };
const d = (s, h = 12) => new Date(`${s}T${String(h).padStart(2, "0")}:00:00`);
const v = (nombre, monto, fecha, extra = {}) =>
  ({ nombre, categoria: "Empleado", monto, date: d(fecha), anulado: false, ...extra });
const HOY = d("2026-12-11"); // viernes

console.log("\n== Semanas ==");
ok("la semana empieza en lunes (domingo cae en la anterior)", () => {
  assert.equal(isoDay(weekStart(d("2026-12-11"))), "2026-12-07");
  assert.equal(isoDay(weekStart(d("2026-12-07", 0))), "2026-12-07");
  assert.equal(isoDay(weekStart(d("2026-12-13", 23))), "2026-12-07");
  assert.equal(isoDay(weekStart(d("2026-12-06", 23))), "2026-11-30");
});
ok("8 semanas terminando en la de `end`; sólo esa va «en curso»", () => {
  const w = weeklySpend([], "Ana", HOY, HOY);
  assert.equal(w.length, 8);
  assert.equal(isoDay(w[0].start), "2026-10-19");
  assert.equal(isoDay(w[7].start), "2026-12-07");
  assert.deepEqual(w.map((x) => x.enCurso), [false, false, false, false, false, false, false, true]);
});
ok("un mes pasado no tiene semana en curso", () => {
  const w = weeklySpend([], "Ana", d("2026-11-30"), HOY);
  assert.equal(isoDay(w[7].start), "2026-11-30");
  assert.ok(w.every((x) => !x.enCurso));
});
ok("suma sólo vales activos del solicitante dentro de la ventana", () => {
  const datos = [
    v("Ana", 500, "2026-12-08"), v("Ana", 300, "2026-12-13"),
    v("Ana", 900, "2026-12-09", { anulado: true }),
    v("Beto", 700, "2026-12-08"),
    v("Ana", 400, "2026-10-18"),            // domingo antes de la ventana
    v("Ana", 250, "2026-10-19"),            // primer lunes de la ventana
    { nombre: "Ana", monto: 100, date: null, anulado: false },
  ];
  const w = weeklySpend(datos, "Ana", HOY, HOY);
  assert.deepEqual([w[7].total, w[7].count], [800, 2]);
  assert.deepEqual([w[0].total, w[0].count], [250, 1]);
  assert.equal(w.reduce((s, x) => s + x.total, 0), 1050);
});

console.log("\n== Lectura ==");
const semanas = (totales, enCurso = true) => totales.map((total, i) => ({
  start: new Date(2026, 9, 19 + 7 * i), total, count: total ? 1 : 0, enCurso: enCurso && i === totales.length - 1,
}));
ok("compara las 3 semanas completas recientes con las 4 anteriores (sin la en curso)", () => {
  const r = weeklyReading(semanas([1000, 1000, 1000, 1000, 2000, 2000, 2000, 99999]));
  assert.deepEqual([r.recientes, r.previas, r.promReciente, r.promPrevio], [3, 4, 2000, 1000]);
  assert.equal(r.cambio, 1);
  assert.equal(r.pico, null, "nivel sostenido: no es pico");
});
ok("detecta el pico cuando una semana concentra la mitad o más", () => {
  const r = weeklyReading(semanas([500, 500, 500, 500, 6000, 500, 500, 0]));
  assert.equal(isoDay(r.pico.start), "2026-11-16");
  assert.equal(Math.round(r.pico.share * 100), 67);
});
ok("sin gasto previo el cambio queda en null (no divide entre cero)", () => {
  const r = weeklyReading(semanas([0, 0, 0, 0, 800, 800, 800, 0]));
  assert.equal(r.cambio, null);
  assert.equal(r.promReciente, 800);
});
ok("sin semana en curso usa las 8 completas (3 vs 5)", () => {
  const r = weeklyReading(semanas([100, 100, 100, 100, 100, 100, 100, 100], false));
  assert.deepEqual([r.recientes, r.previas, r.cambio, r.pico], [3, 5, 0, null]);
});

console.log(`\n✅ ${n} comprobaciones de las semanas OK\n`);
