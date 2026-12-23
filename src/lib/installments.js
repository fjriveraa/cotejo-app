import { coveredInstallments, money } from './settlement.js'

// Cobros en cuotas: lo pagado se suma y "Pago X de N" = total / monto de cada cuota.
// La cuota k vence el día de first_due_date, k-1 meses después.

export function todayKey() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
}

export function addMonthsKey(key, months) {
  const [y, m, d] = key.split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 + months, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  const x = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)))
  return x.toISOString().slice(0, 10)
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

export function dateLabel(key, withDay = false) {
  if (!key) return ''
  const [y, m, d] = key.split('-').map(Number)
  const x = new Date(Date.UTC(y, m - 1, d))
  return `${withDay ? `${DAYS[x.getUTCDay()]} ` : ''}${d} de ${MONTHS[m - 1]}`
}

// Estado de una persona en un cobro en cuotas.
export function installmentState(m, { installments, firstDue, groupDefault, today = todayKey() }) {
  const n = Number(installments) || 0
  const cuota = Number(m.expected_amount ?? groupDefault) || 0
  const confirmed = Number(m.confirmed_amount || 0)
  const review = Number(m.review_amount || 0)
  const currency = m.currency || 'HNL'
  // Una cuota cuenta como pagada solo cuando lo CONFIRMADO la cubre completa.
  const paid = coveredInstallments(confirmed, cuota, n)
  const paidWithReview = coveredInstallments(confirmed + review, cuota, n)
  let due = null
  if (firstDue && n) {
    due = 0
    for (let k = 0; k < n; k++) if (addMonthsKey(firstDue, k) <= today) due = k + 1
  }
  const done = n > 0 && paid >= n
  // La mora se mide con lo CONFIRMADO: un comprobante en revisión no la esconde.
  // Solo pasa a "en revisión" si lo que está en revisión cubriría lo vencido.
  const late = !done && due != null && paid < due
  const reviewCovers = late && paidWithReview >= due
  const inReview = !done && review > 0
  const overdue = late ? Math.max(0, due * cuota - confirmed) : 0
  const nextDue = !done && firstDue ? addMonthsKey(firstDue, paid) : null
  const key = done ? 'done' : late && !reviewCovers ? 'late' : inReview ? 'review' : late ? 'late' : 'ontrack'
  const owes = late ? `debe ${due - paid === 1 ? `la cuota ${paid + 1}` : `${due - paid} cuotas`}` : ''
  let label
  if (!cuota || !n) label = 'Falta el monto de cada cuota'
  else if (done) label = `Pago ${n} de ${n} · terminó ✓`
  else if (late && inReview) label = `Pago ${paid} de ${n} · ${owes} · ${money(review, currency)} en revisión`
  else if (inReview) label = `Pago ${paid} de ${n} · cuota ${paid + 1} en revisión`
  else if (late) label = `Pago ${paid} de ${n} · ${owes}`
  else label = `Pago ${paid} de ${n}${nextDue ? ` · la ${paid + 1} vence el ${dateLabel(nextDue)}` : ` · faltan ${n - paid}`}`
  const bars = Array.from({ length: n }, (_, i) => (i < paid ? 'paid' : i < paidWithReview ? 'review' : due != null && i < due ? 'late' : 'todo'))
  return { n, cuota, paid, due, done, late, inReview, overdue, key, label, nextDue, bars, total: cuota * n }
}
