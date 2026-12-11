// ============================================================================
//  Dashboard: motor de filtros y agregaciones (funciones PURAS)
// ============================================================================
//  Sin DOM ni Firebase: reciben registros ya normalizados por app.js
//  ({ id, nombre, categoria, monto, date, anulado, folio }) y
//  devuelven datos. Todos los widgets del dashboard consumen el MISMO
//  resultado de filterDashboardVales(), así nunca hay dos poblaciones distintas.
//
//  Área NO existe en los documentos de `vales` (ver hasOnlyAllowedFields() en
//  firestore.rules), por eso no hay dimensión de área en el filtro.
//  TODO: filtro Área — requiere un campo real `area` en los vales; no derivar
//        el área histórica de PERSONAS.depto.
//  TODO: filtro Unidad — pendiente de producto
// ============================================================================

// "YYYY-MM-DD" de una fecha en hora local.
export function isoDay(d) {
  return (
    d.getFullYear() +
    "-" + String(d.getMonth() + 1).padStart(2, "0") +
    "-" + String(d.getDate()).padStart(2, "0")
  );
}

// "YYYY-MM" de una fecha en hora local.
export function isoMonth(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

// Preset de mes → rango canónico { dateFrom, dateTo } (ambos inclusivos).
export function monthRange(key) {
  const [y, m] = key.split("-").map(Number);
  return { dateFrom: isoDay(new Date(y, m - 1, 1)), dateTo: isoDay(new Date(y, m, 0)) };
}

// Si el rango coincide exactamente con un mes calendario devuelve "YYYY-MM".
export function rangeMonthKey(dateFrom, dateTo) {
  if (!dateFrom || !dateTo) return null;
  const key = dateFrom.slice(0, 7);
  const r = monthRange(key);
  return r.dateFrom === dateFrom && r.dateTo === dateTo ? key : null;
}

export const EMPTY_FILTERS = Object.freeze({ persona: "", tipo: "", dateFrom: "", dateTo: "" });

// Filtro único del dashboard. AND entre campos con valor; vacío = sin filtrar.
// Incluye anulados: cada agregación decide (siempre los excluye de montos).
// `ignorePeriod` sólo lo usa la serie mensual, que necesita meses de contexto
// alrededor del periodo con las MISMAS dimensiones.
export function filterDashboardVales(records, filters, { ignorePeriod = false } = {}) {
  const { persona, tipo, dateFrom, dateTo } = { ...EMPTY_FILTERS, ...filters };
  return records.filter((r) => {
    if (persona && r.nombre !== persona) return false;
    if (tipo && r.categoria !== tipo) return false;
    if (ignorePeriod || (!dateFrom && !dateTo)) return true;
    if (!r.date) return false; // sin fecha no puede pertenecer a un periodo
    const day = isoDay(r.date);
    if (dateFrom && day < dateFrom) return false;
    if (dateTo && day > dateTo) return false;
    return true;
  });
}

const amountOf = (r) => {
  const n = Number(r.monto);
  return Number.isFinite(n) ? n : 0;
};

export function activeOnly(records) {
  return records.filter((r) => !r.anulado);
}

// KPIs del periodo: sólo vales activos.
export function calculateDashboardMetrics(filtered) {
  const active = activeOnly(filtered);
  const byTipo = new Map();
  let total = 0;
  for (const r of active) {
    const amount = amountOf(r);
    total += amount;
    const agg = byTipo.get(r.categoria) || { count: 0, total: 0 };
    agg.count += 1;
    agg.total += amount;
    byTipo.set(r.categoria, agg);
  }
  return {
    count: active.length,
    total,
    annulledCount: filtered.length - active.length,
    byTipo, // categoria → { count, total }
  };
}

// Ranking de solicitantes: importe desc → nº de vales desc → alfabético.
export function aggregateTopRequesters(filtered) {
  const map = new Map();
  for (const r of activeOnly(filtered)) {
    const name = r.nombre || "Sin nombre";
    const agg = map.get(name) || { name, total: 0, count: 0 };
    agg.total += amountOf(r);
    agg.count += 1;
    map.set(name, agg);
  }
  return [...map.values()].sort(
    (a, b) => b.total - a.total || b.count - a.count || a.name.localeCompare(b.name, "es")
  );
}

// Filas del detalle de un solicitante (activos, más reciente primero).
export function requesterDetailRows(filtered, name) {
  return activeOnly(filtered)
    .filter((r) => (r.nombre || "Sin nombre") === name)
    .sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));
}

// Meses de la gráfica: los que cubre el periodo, mínimo 6 (hacia atrás desde
// el mes final) y máximo 12 (los últimos). Sin periodo: 6 meses hasta `today`.
export function chartMonths(dateFrom, dateTo, today = new Date()) {
  const end = dateTo ? new Date(dateTo.slice(0, 7) + "-01T00:00:00") : new Date(today.getFullYear(), today.getMonth(), 1);
  let start = dateFrom ? new Date(dateFrom.slice(0, 7) + "-01T00:00:00") : end;
  const span = (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth() + 1;
  const n = Math.min(12, Math.max(6, span));
  const months = [];
  for (let i = n - 1; i >= 0; i--) months.push(isoMonth(new Date(end.getFullYear(), end.getMonth() - i, 1)));
  return months;
}

// ¿El mes "YYYY-MM" se cruza con el periodo activo?
export function monthInPeriod(key, dateFrom, dateTo) {
  const r = monthRange(key);
  return (!dateTo || r.dateFrom <= dateTo) && (!dateFrom || r.dateTo >= dateFrom);
}

const nameOf = (r) => r.nombre || "Sin nombre";

// Serie mensual apilada: un segmento por solicitante REAL (sin agrupar en
// "Otros"). `dimensionFiltered` = mismas dimensiones sin periodo.
export function aggregateMonthlySeries(dimensionFiltered, months) {
  const keys = new Set(months);
  const rows = new Map(months.map((m) => [m, { month: m, total: 0, count: 0, bySegment: new Map() }]));
  for (const r of activeOnly(dimensionFiltered)) {
    if (!r.date) continue;
    const key = isoMonth(r.date);
    if (!keys.has(key)) continue;
    const row = rows.get(key);
    const amount = amountOf(r);
    row.total += amount;
    row.count += 1;
    row.bySegment.set(nameOf(r), (row.bySegment.get(nameOf(r)) || 0) + amount);
  }
  return months.map((m) => rows.get(m));
}

// Orden de segmentos/leyenda: primero el ranking del periodo (importe desc →
// vales desc → nombre asc); después, con el mismo criterio sobre la ventana,
// quienes sólo tienen actividad en otros meses visibles. Nadie queda fuera.
export function orderChartRequesters(periodRanking, windowRanking) {
  const names = periodRanking.map((r) => r.name);
  const seen = new Set(names);
  for (const r of windowRanking) if (!seen.has(r.name)) names.push(r.name);
  return names;
}

// Paleta para solicitantes en tema oscuro. Elegida por máximo-mínimo de
// distancia perceptual (CIEDE2000) entre candidatos vivos (sin grises ni tonos
// turbios; L* 52–90 para leerse sobre la tarjeta #1a1f27): entre los 20
// primeros ningún par queda por debajo de ΔE≈13. El orden es el de la
// selección, así que colores contiguos en la paleta son muy distintos.
export const REQUESTER_PALETTE = [
  "#ef4444", "#19e619", "#26a3d9", "#e6a819", "#e0acf6", "#88f2e7",
  "#e619a8", "#786ce5", "#f2a788", "#e4e495", "#f2889d", "#e66b19",
  "#95a5e4", "#33cc8f", "#63d2ee", "#197fe6", "#cd6ce5", "#b6edbb",
  "#ea3e72", "#ebc68e", "#bde619", "#e6d119", "#d49454", "#dc74b3",
];

// Color FIJO por solicitante: depende del directorio (orden de PERSONAS) y,
// para nombres históricos fuera de él, del orden alfabético; nunca de los
// filtros. Más allá de la paleta se generan tonos por ángulo áureo.
export function assignRequesterColors(directoryNames, allNames) {
  const order = [...directoryNames];
  const known = new Set(order);
  const extra = [...new Set(allNames)].filter((n) => !known.has(n)).sort((a, b) => a.localeCompare(b, "es"));
  const map = new Map();
  [...order, ...extra].forEach((name, i) => {
    map.set(name, i < REQUESTER_PALETTE.length
      ? REQUESTER_PALETTE[i]
      : `hsl(${Math.round((i * 137.508) % 360)} 70% 62%)`);
  });
  return map;
}

// ============================================================================
//  Claridad de alcance  (no cambian NINGUNA cifra: sólo las describen)
// ============================================================================

/* Etiqueta de "vista filtrada" para las KPI. Sólo habla de las dimensiones
   Persona y Tipo: el periodo ya se ve en el selector de mes y en su chip, y
   repetirlo aquí convertiría el aviso en ruido permanente.

   Devuelve null cuando no hay ninguna de las dos dimensiones activas — es
   decir, cuando las KPI YA son el total del periodo y no hay nada que
   advertir. Ese null es el que apaga el aviso en la interfaz. */
export function filterScopeLabel(filters) {
  const { persona, tipo } = { ...EMPTY_FILTERS, ...filters };
  const partes = [];
  if (persona) partes.push(`Persona: ${persona}`);
  if (tipo) partes.push(`Tipo: ${tipo}`);
  return partes.length ? "Vista filtrada · " + partes.join(" · ") : null;
}

/* Lo que el Top NO está mostrando cuando está colapsado.

   Se calcula por DIFERENCIA contra las filas visibles reales (no contra
   TOP_VISIBLE): el Top mantiene visible al solicitante seleccionado aunque
   caiga fuera de los primeros puestos, y restar una constante contaría ese
   vale dos veces. Así `hiddenTotal + visible = total` se cumple siempre, sean
   cuales sean los filtros, el periodo o el detalle abierto.

   Devuelve null si no hay nadie oculto: entonces el Top ya es completo. */
export function topHiddenSummary(ranking, visibles) {
  const mostrados = new Set(visibles.map((r) => r.name));
  const ocultos = ranking.filter((r) => !mostrados.has(r.name));
  if (!ocultos.length) return null;
  return {
    hiddenCount: ocultos.length,
    hiddenTotal: ocultos.reduce((s, r) => s + r.total, 0),
    hiddenVales: ocultos.reduce((s, r) => s + r.count, 0),
  };
}

/* Comparación por solicitante contra el mes anterior.

   Recibe dos rankings de aggregateTopRequesters() calculados con los MISMOS
   filtros Persona/Tipo: el del periodo actual y el del mes anterior. Devuelve
   un Map nombre → { trend, diff, previous } SÓLO para quien aparece en el
   ranking actual (quien ya no aparece no tiene fila que anotar):
     · trend "up" / "down": diff = actual − anterior (con signo).
     · trend "same": mismo importe (diff 0).
     · trend "new": el mes anterior sumó $0 (no estaba en su ranking).
   Los anulados no cuentan porque los rankings ya los excluyen. */
export function compareWithPrevious(currentRanking, previousRanking) {
  const before = new Map(previousRanking.map((r) => [r.name, r.total]));
  const out = new Map();
  for (const r of currentRanking) {
    const previous = before.get(r.name) || 0;
    const diff = r.total - previous;
    const trend = previous === 0 ? "new" : diff > 0 ? "up" : diff < 0 ? "down" : "same";
    out.set(r.name, { trend, diff, previous });
  }
  return out;
}

/* ===========================================================================
   Pulso de operación: señales de alerta con los vales que ya hay.
   ===========================================================================
   Compara el mes elegido contra los MISMOS DÍAS de meses anteriores: con el
   mes en curso (p. ej. al día 10) se compara contra el 1–10 de cada mes
   anterior, no contra meses completos. Así el comparativo no «baja» sólo
   porque el mes todavía no termina.
     · Gasto: contra el mes anterior y contra el promedio de hasta 3 meses.
     · Personas que gastan bastante más que su propio promedio.
     · Personas que cargan bastante más seguido que antes (días con vales).
     · Anulaciones del periodo.
   Sólo cuentan como meses de referencia los que tienen algún vale (en todo el
   historial): antes de que existiera la app no hay datos, y promediar esos
   ceros haría parecer que todo sube. */

export const PULSE_RULES = Object.freeze({
  meses: 3, // meses de referencia para el promedio
  gastoPct: 0.3, // «gasta más»: al menos +30 % sobre su promedio…
  gastoMin: 500, // …y al menos $500 más (evita alertas por un vale suelto)
  nuevoMin: 1000, // sin gasto en los meses de referencia: alerta desde $1,000
  frecuencia: 1.5, // «carga más seguido»: 1.5× las cargas por día de antes…
  cargasMin: 3, // …con al menos 3 días de carga en el periodo
  pocosDias: 7, // con el mes en curso antes del día 7 las señales son poco firmes
});

// Día de corte para comparar: el día de hoy si `key` es el mes en curso y no
// ha terminado; null si el mes está completo (se compara el mes entero).
export function stretchCutoff(key, today = new Date()) {
  if (key !== isoMonth(today)) return null;
  const last = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  return today.getDate() >= last ? null : today.getDate();
}

// Rango comparable de un mes: del día 1 al día de corte (o el mes completo).
export function comparableRange(key, cutoff) {
  const r = monthRange(key);
  if (!cutoff) return r;
  const [y, m] = key.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return { dateFrom: r.dateFrom, dateTo: isoDay(new Date(y, m - 1, Math.min(cutoff, last))) };
}

// Los `n` meses anteriores a `key`, del más reciente al más antiguo.
export function previousMonthKeys(key, n) {
  const [y, m] = key.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => isoMonth(new Date(y, m - 2 - i, 1)));
}

const daysIn = ({ dateFrom, dateTo }) =>
  Math.round((new Date(dateTo + "T12:00:00") - new Date(dateFrom + "T12:00:00")) / 86400000) + 1;

// Total activo y días con carga (persona + día) por solicitante.
function porSolicitante(rows) {
  const map = new Map();
  for (const r of activeOnly(rows)) {
    const name = nameOf(r);
    const p = map.get(name) || { total: 0, dias: new Set() };
    p.total += amountOf(r);
    if (r.date) p.dias.add(isoDay(r.date));
    map.set(name, p);
  }
  return map;
}

/* `records`: todos los vales normalizados; `dims`: filtros Persona/Tipo;
   `key`: mes elegido "YYYY-MM". El periodo actual es el mes completo (lo
   mismo que suman las KPI); los de referencia se recortan al día de corte. */
export function operationPulse(records, dims, key, today = new Date()) {
  const R = PULSE_RULES;
  const { persona = "", tipo = "" } = dims || {};
  const cutoff = stretchCutoff(key, today);
  const firstMonth = records.reduce((min, r) => {
    if (!r.date) return min;
    const k = isoMonth(r.date);
    return !min || k < min ? k : min;
  }, null);
  const curRange = monthRange(key);
  const cur = filterDashboardVales(records, { persona, tipo, ...curRange });
  const curDias = cutoff || daysIn(curRange);
  const refs = previousMonthKeys(key, R.meses)
    .filter((k) => firstMonth && k >= firstMonth)
    .map((k) => {
      const range = comparableRange(k, cutoff);
      const rows = filterDashboardVales(records, { persona, tipo, ...range });
      return { key: k, range, dias: daysIn(range), rows, total: calculateDashboardMetrics(rows).total };
    });
  const n = refs.length;
  const total = calculateDashboardMetrics(cur).total;
  const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
  const anterior = refs[0] || null;
  const promedio = n ? refs.reduce((s, r) => s + r.total, 0) / n : null;

  // Cada persona contra sí misma.
  const ahora = porSolicitante(cur);
  const antes = new Map();
  for (const ref of refs) {
    for (const [name, p] of porSolicitante(ref.rows)) {
      const a = antes.get(name) || { total: 0, cargas: 0 };
      a.total += p.total;
      a.cargas += p.dias.size;
      antes.set(name, a);
    }
  }
  const diasRef = refs.reduce((s, r) => s + r.dias, 0);
  const gastoAlto = [];
  const masSeguido = [];
  if (n) {
    for (const [name, p] of ahora) {
      const a = antes.get(name) || { total: 0, cargas: 0 };
      const prom = a.total / n;
      if (prom > 0 && p.total >= prom * (1 + R.gastoPct) && p.total - prom >= R.gastoMin) {
        gastoAlto.push({ name, total: p.total, promedio: Math.round(prom), diff: Math.round(p.total - prom), pct: pct(p.total, prom), nuevo: false });
      } else if (prom === 0 && p.total >= R.nuevoMin) {
        gastoAlto.push({ name, total: p.total, promedio: 0, diff: p.total, pct: null, nuevo: true });
      }
      const cargas = p.dias.size;
      if (cargas >= R.cargasMin && a.cargas > 0) {
        const tasa = cargas / curDias;
        const tasaAntes = a.cargas / diasRef;
        if (tasa >= tasaAntes * R.frecuencia) {
          masSeguido.push({ name, cargas, cada: +(1 / tasa).toFixed(1), cadaAntes: +(1 / tasaAntes).toFixed(1), veces: +(tasa / tasaAntes).toFixed(1) });
        }
      }
    }
  }
  // Mayor exceso primero; a igual exceso, antes quien sí tenía historial.
  gastoAlto.sort((a, b) => b.diff - a.diff || a.nuevo - b.nuevo || a.name.localeCompare(b.name, "es"));
  masSeguido.sort((a, b) => b.veces - a.veces || a.name.localeCompare(b.name, "es"));

  const anulados = (rows) => rows.filter((r) => r.anulado).length;
  return {
    key, cutoff, refs: refs.map(({ key, range, dias, total }) => ({ key, range, dias, total })),
    gasto: {
      total,
      anterior: anterior ? anterior.total : null,
      vsAnterior: anterior ? pct(total, anterior.total) : null,
      promedio: promedio === null ? null : Math.round(promedio),
      vsPromedio: promedio ? pct(total, promedio) : null,
    },
    gastoAlto,
    masSeguido,
    anulaciones: {
      actual: anulados(cur),
      vales: cur.length,
      anterior: anterior ? anulados(anterior.rows) : null,
    },
    pocosDias: Boolean(cutoff && cutoff < R.pocosDias),
  };
}

// ---------------------------------------------------------------------------
//  Gasto por semana de un solicitante (detalle del Dashboard)
// ---------------------------------------------------------------------------
// Semanas de lunes a domingo, en hora local. La última es la que contiene
// `end`; si además contiene `today`, va marcada como «en curso» (incompleta).
// Ignora el periodo y los filtros a propósito: responde «¿el aumento fue un
// pico o es un nivel nuevo?», y eso sólo se ve con las semanas de antes.
export const WEEK_RULES = Object.freeze({ semanas: 8, recientes: 3, picoPct: 0.5 });

export function weekStart(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return new Date(x.getFullYear(), x.getMonth(), x.getDate() - ((x.getDay() + 6) % 7));
}

const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

export function weeklySpend(records, name, end, today = new Date(), n = WEEK_RULES.semanas) {
  const last = weekStart(end);
  const weeks = [];
  for (let i = n - 1; i >= 0; i--) {
    const start = addDays(last, -7 * i);
    weeks.push({ start, end: addDays(start, 6), total: 0, count: 0, enCurso: false });
  }
  const hoy = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  for (const w of weeks) w.enCurso = hoy >= w.start && hoy <= w.end;
  const index = new Map(weeks.map((w, i) => [isoDay(w.start), i]));
  for (const r of activeOnly(records)) {
    if (nameOf(r) !== name || !r.date) continue;
    const i = index.get(isoDay(weekStart(r.date)));
    if (i == null) continue;
    weeks[i].total += amountOf(r);
    weeks[i].count += 1;
  }
  return weeks;
}

// Lectura de las semanas COMPLETAS (la «en curso» no cuenta: aún le faltan
// días). Compara el promedio de las `recientes` más nuevas con el de las
// anteriores, y avisa si una sola semana concentra la mitad o más del gasto.
export function weeklyReading(weeks, rules = WEEK_RULES) {
  const completas = weeks.filter((w) => !w.enCurso);
  const recientes = completas.slice(-rules.recientes);
  const previas = completas.slice(0, -rules.recientes);
  const avg = (ws) => (ws.length ? ws.reduce((s, w) => s + w.total, 0) / ws.length : 0);
  const total = completas.reduce((s, w) => s + w.total, 0);
  const max = completas.reduce((m, w) => (w.total > m.total ? w : m), { total: 0 });
  return {
    recientes: recientes.length,
    previas: previas.length,
    promReciente: avg(recientes),
    promPrevio: avg(previas),
    cambio: previas.length && avg(previas) > 0 ? avg(recientes) / avg(previas) - 1 : null,
    pico: total > 0 && completas.length > 1 && max.total / total >= rules.picoPct
      ? { start: max.start, share: max.total / total } : null,
  };
}
