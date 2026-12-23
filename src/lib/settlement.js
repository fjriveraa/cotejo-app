// Reglas de dinero de Cotejo: UNA sola fuente para pantallas, Excel y PDF.
// Las mismas reglas están en SQL (cotejo_settle_state, migración 20261223a);
// si cambias una, cambia la otra y corre `npm test`.
//
// Definiciones:
//   obligación              lo que se debe, en SU moneda
//   comprobantes recibidos  cuántos llegaron (confirmados + en revisión)
//   confirmado              dinero ya visto en la banca y confirmado
//   en revisión             dinero con comprobante, aún sin confirmar
//   saldo sin confirmar     obligación − confirmado
//   saldo sin comprobante   obligación − confirmado − en revisión
// Solo cuenta lo que está en la moneda de la obligación. Lo que llega en otra
// moneda se muestra aparte y nunca se suma ni se convierte por su cuenta.

export const CENT = 0.005

export function money(amount, currency = 'HNL') {
  const sym = currency === 'USD' ? 'US$' : 'L'
  return `${sym} ${Number(amount || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const num = (v) => Number(v || 0)
const round2 = (v) => Math.round(v * 100) / 100

// Suma por moneda: { HNL: 400, USD: 25 }.
export function sumByCurrency(list, { amount = 'amount', currency = 'currency', fallback = 'HNL' } = {}) {
  const by = {}
  for (const p of list || []) {
    const c = p[currency] || fallback
    by[c] = round2((by[c] || 0) + num(p[amount]))
  }
  return by
}

// "L 400.00 + US$ 25.00"
export function sumByCurrencyLabel(by) {
  const parts = Object.entries(by || {}).filter(([, v]) => v).map(([c, v]) => money(v, c))
  return parts.length ? parts.join(' + ') : money(0)
}

// Cifras de una obligación. `required` null = sin monto definido.
export function figures({ required = null, currency = 'HNL', confirmed = 0, review = 0, receipts = 0, other = null }) {
  const req = required == null || required === '' ? null : num(required)
  const c = round2(num(confirmed))
  const r = round2(num(review))
  return {
    currency,
    obligation: req,
    receipts: Number(receipts) || 0,
    confirmed: c,
    review: r,
    unconfirmedBalance: req == null ? null : round2(Math.max(0, req - c)),
    uncoveredBalance: req == null ? null : round2(Math.max(0, req - c - r)),
    other: other && Object.keys(other).length ? other : null,
    state: settleState({ required: req, confirmed: c, review: r })
  }
}

// Estado: solo es "paid" cuando lo CONFIRMADO cubre la obligación.
//   paid     confirmado ≥ obligación (o, sin monto definido, hay algo confirmado)
//   review   hay dinero en revisión
//   partial  hay algo confirmado pero no alcanza
//   missing  nada
export function settleState({ required = null, confirmed = 0, review = 0 }) {
  const c = num(confirmed), r = num(review)
  if (required == null || num(required) <= 0) {
    if (c > 0) return 'paid'
  } else if (c >= num(required) - CENT) return 'paid'
  if (r > 0) return 'review'
  if (c > 0) return 'partial'
  return 'missing'
}

// Separa una lista de comprobantes por moneda y estado respecto a una obligación.
//   statusOf(p) -> 'confirmed' | 'review' | otro (se ignora)
export function tally(list, { currency = 'HNL', statusOf = () => 'confirmed' } = {}) {
  let confirmed = 0, review = 0, receipts = 0
  const other = {}
  for (const p of list || []) {
    const s = statusOf(p)
    if (s !== 'confirmed' && s !== 'review') continue
    receipts += 1
    const c = p.currency || 'HNL'
    if (c !== currency) { other[c] = round2((other[c] || 0) + num(p.amount)); continue }
    if (s === 'confirmed') confirmed += num(p.amount)
    else review += num(p.amount)
  }
  return { confirmed: round2(confirmed), review: round2(review), receipts, other }
}

// Cuántas cuotas completas cubre un monto (nunca cuenta una cuota a medias).
export function coveredInstallments(amount, each, n) {
  if (!(num(each) > 0)) return 0
  return Math.min(Number(n) || 0, Math.floor(num(amount) / num(each) + 1e-6))
}

// Reparte un total en n pagos trabajando en centavos enteros: los primeros
// llevan un centavo más si no divide exacto. L 1,000 en 6 → 4 × 166.67 + 2 × 166.66.
export function splitCents(total, n) {
  const cents = Math.round(Number(total || 0) * 100)
  if (!(n > 0)) return []
  const base = Math.floor(cents / n)
  const extra = cents - base * n
  return Array.from({ length: n }, (_, i) => (base + (i < extra ? 1 : 0)) / 100)
}
