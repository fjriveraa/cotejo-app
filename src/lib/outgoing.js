import { money, sumByCurrency, sumByCurrencyLabel, tally, CENT } from './settlement.js'
// Cálculos de "Mis pagos" (carpetas de pagos que la cuenta hace), compartidos
// entre la lista, el detalle y la página pública.

export { money }

function monthKey(d) {
  return d.slice(0, 7)
}

export function currentMonthKey() {
  const now = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
  return monthKey(now)
}

export const MODE_LABELS = {
  cuotas: 'En cuotas',
  mensual: 'Cada mes',
  libre: 'Libre'
}

// Devuelve lo que se muestra arriba de cada carpeta: título del avance, una
// línea de detalle, el porcentaje (o null si no aplica) y si ya está completa.
export function progressOf(folder, payments) {
  const cur = folder.currency || 'HNL'
  // Solo cuenta lo que está en la moneda de la carpeta; lo demás se muestra aparte.
  // Un pago que quien recibe no reconoce, o que se descartó, no cuenta como pagado.
  const all = (payments || []).filter((p) => p.link_status !== 'not_confirmed' && p.link_status !== 'discarded')
  const list = all.filter((p) => (p.currency || 'HNL') === cur)
  const { other } = tally(all, { currency: cur })
  const otherLabel = Object.keys(other).length ? sumByCurrencyLabel(other) : null
  const withOther = (t) => (otherLabel ? `${t} · además ${otherLabel} en otra moneda` : t)
  // Se suma en centavos enteros para no arrastrar errores de punto flotante.
  const paid = list.reduce((t, p) => t + Math.round(Number(p.amount || 0) * 100), 0) / 100

  if (folder.mode === 'cuotas' && folder.installments) {
    const n = list.length
    const N = folder.installments
    const each = Number(folder.installment_amount) || 0
    // El total del plan es el que se escribió (plan_total); cada × N solo si no hay.
    const total = folder.plan_total != null ? Number(folder.plan_total) : each ? Math.round(each * N * 100) / 100 : null
    if (total) {
      // Con monto definido, el avance se mide en dinero: dos abonos pequeños
      // no son "la mitad" de un plan de cuatro pagos grandes.
      const done = paid >= total - CENT
      const left = Math.max(0, Math.round((total - paid) * 100) / 100)
      // Un centavo de diferencia por reparto (166.67 / 166.66) sigue siendo un pago exacto.
      const exact = list.every((p) => Math.abs(Number(p.amount || 0) - each) < 0.015)
      return {
        headline: exact ? `${Math.min(n, N)} de ${N} pagos` : `${money(paid, cur)} de ${money(total, cur)}`,
        detail: withOther(done
          ? `Completado · ${money(paid, cur)} pagados`
          : exact
            ? `Pagado ${money(paid, cur)} · falta ${money(left, cur)}`
            : `${n} ${n === 1 ? 'comprobante' : 'comprobantes'} · falta ${money(left, cur)}`),
        pct: Math.min(100, (paid / total) * 100),
        done,
        left,
        total,
        other
      }
    }
    const done = n >= N
    const leftN = N - n
    return {
      headline: `${Math.min(n, N)} de ${N} pagos`,
      detail: withOther(done
        ? `Completado · ${money(paid, cur)} pagados`
        : `Pagado ${money(paid, cur)} · ${leftN === 1 ? 'falta 1 pago' : `faltan ${leftN} pagos`}`),
      pct: Math.min(100, (n / N) * 100),
      done,
      other
    }
  }

  if (folder.mode === 'mensual') {
    const cm = currentMonthKey()
    const each = Number(folder.installment_amount) || 0
    // Un mes está pagado cuando lo pagado ese mes cubre la mensualidad
    // (sin mensualidad definida, basta con un pago).
    const perMonth = sumByMonth(list)
    const covered = (k) => (each ? (perMonth[k] || 0) >= each - CENT : (perMonth[k] || 0) > 0)
    const thisPaid = perMonth[cm] || 0
    const thisMonth = covered(cm)
    const months = Object.keys(perMonth).filter(covered).length
    return {
      headline: thisMonth ? 'Este mes: pagado' : thisPaid > 0 ? `Este mes: ${money(thisPaid, cur)} de ${money(each, cur)}` : 'Este mes: pendiente',
      detail: withOther(`${months} ${months === 1 ? 'mes pagado' : 'meses pagados'} · ${money(paid, cur)} en total`),
      pct: null,
      done: thisMonth,
      monthly: true,
      monthCovered: covered,
      other
    }
  }

  return {
    headline: money(paid, cur),
    detail: withOther(`${list.length} ${list.length === 1 ? 'comprobante' : 'comprobantes'}`),
    pct: null,
    done: false,
    other
  }
}

function sumByMonth(list) {
  const by = {}
  list.forEach((p) => { if (p.paid_on) { const k = monthKey(p.paid_on); by[k] = (by[k] || 0) + Number(p.amount || 0) } })
  return by
}

export function formatPaidOn(d) {
  if (!d) return ''
  const [y, m, day] = d.split('-').map(Number)
  const date = new Date(y, m - 1, day)
  const s = date.toLocaleDateString('es-HN', { weekday: 'short', day: 'numeric', month: 'short', year: y === new Date().getFullYear() ? undefined : 'numeric' }).replace(/\./g, '')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export const CATEGORIES = [
  { key: 'salud', label: 'Salud' },
  { key: 'vivienda', label: 'Vivienda' },
  { key: 'educacion', label: 'Educación' },
  { key: 'servicios', label: 'Servicios' },
  { key: 'plazos', label: 'Compras a plazo' },
  { key: 'otro', label: 'Otro' }
]
export const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label]))

export function monthLabel(key) {
  const [y, m] = key.split('-').map(Number)
  const s = new Date(y, m - 1, 1).toLocaleDateString('es-HN', { month: 'long', year: 'numeric' })
  return s.charAt(0).toUpperCase() + s.slice(1)
}

// Suma por moneda: "L 1,500.00 + US$ 20.00".
export function sumLabel(list) {
  return sumByCurrencyLabel(sumByCurrency(list))
}

// Agrupa pagos por mes (AAAA-MM). Con fillFrom, agrega los meses vacíos hasta el actual.
export function groupByMonth(list, { fillFrom = null, desc = true } = {}) {
  const map = {}
  list.forEach((p) => { const k = (p.paid_on || '').slice(0, 7) || 'sin-fecha'; (map[k] ||= []).push(p) })
  if (fillFrom) {
    const end = currentMonthKey()
    let [y, m] = fillFrom.split('-').map(Number)
    for (let i = 0; i < 120; i++) {
      const k = `${y}-${String(m).padStart(2, '0')}`
      map[k] ||= []
      if (k >= end) break
      m += 1; if (m > 12) { m = 1; y += 1 }
    }
  }
  const keys = Object.keys(map).sort()
  if (desc) keys.reverse()
  return keys.map((k) => ({ key: k, label: k === 'sin-fecha' ? 'Sin fecha' : monthLabel(k), items: map[k] }))
}
