// Cálculos de "Mis pagos" (carpetas de pagos que la cuenta hace), compartidos
// entre la lista, el detalle y la página pública.

export function money(amount, currency = 'HNL') {
  const sym = currency === 'USD' ? 'US$' : 'L'
  return `${sym} ${Number(amount || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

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
  const list = payments || []
  const paid = list.reduce((t, p) => t + Number(p.amount || 0), 0)
  const cur = folder.currency || 'HNL'

  if (folder.mode === 'cuotas' && folder.installments) {
    const n = list.length
    const N = folder.installments
    const each = Number(folder.installment_amount) || 0
    const total = each ? each * N : null
    if (total) {
      // Con monto definido, el avance se mide en dinero: dos abonos pequeños
      // no son "la mitad" de un plan de cuatro pagos grandes.
      const done = paid >= total - 0.005
      const left = Math.max(0, total - paid)
      const exact = list.every((p) => Math.abs(Number(p.amount || 0) - each) < 0.005)
      return {
        headline: exact ? `${Math.min(n, N)} de ${N} pagos` : `${money(paid, cur)} de ${money(total, cur)}`,
        detail: done
          ? `Completado · ${money(paid, cur)} pagados`
          : exact
            ? `Pagado ${money(paid, cur)} · falta ${money(left, cur)}`
            : `${n} ${n === 1 ? 'comprobante' : 'comprobantes'} · falta ${money(left, cur)}`,
        pct: Math.min(100, (paid / total) * 100),
        done,
        left,
        total
      }
    }
    const done = n >= N
    const leftN = N - n
    return {
      headline: `${Math.min(n, N)} de ${N} pagos`,
      detail: done
        ? `Completado · ${money(paid, cur)} pagados`
        : `Pagado ${money(paid, cur)} · ${leftN === 1 ? 'falta 1 pago' : `faltan ${leftN} pagos`}`,
      pct: Math.min(100, (n / N) * 100),
      done
    }
  }

  if (folder.mode === 'mensual') {
    const cm = currentMonthKey()
    const thisMonth = list.some((p) => p.paid_on && monthKey(p.paid_on) === cm)
    const months = new Set(list.filter((p) => p.paid_on).map((p) => monthKey(p.paid_on))).size
    return {
      headline: thisMonth ? 'Este mes: pagado' : 'Este mes: pendiente',
      detail: `${months} ${months === 1 ? 'mes pagado' : 'meses pagados'} · ${money(paid, cur)} en total`,
      pct: null,
      done: thisMonth,
      monthly: true
    }
  }

  return {
    headline: money(paid, cur),
    detail: `${list.length} ${list.length === 1 ? 'comprobante' : 'comprobantes'}`,
    pct: null,
    done: false
  }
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
  const by = {}
  list.forEach((p) => { by[p.currency || 'HNL'] = (by[p.currency || 'HNL'] || 0) + Number(p.amount || 0) })
  const parts = Object.entries(by).map(([c, v]) => money(v, c))
  return parts.length ? parts.join(' + ') : money(0)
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
