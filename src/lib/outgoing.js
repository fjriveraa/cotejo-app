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
    const total = folder.installment_amount ? folder.installment_amount * folder.installments : null
    const done = n >= folder.installments
    const left = folder.installments - n
    return {
      headline: `${Math.min(n, folder.installments)} de ${folder.installments} pagos`,
      detail: done
        ? `Completado · ${money(paid, cur)} pagados`
        : total
          ? `Pagado ${money(paid, cur)} · falta ${money(Math.max(0, total - paid), cur)}`
          : `Pagado ${money(paid, cur)} · ${left === 1 ? 'falta 1 pago' : `faltan ${left} pagos`}`,
      pct: Math.min(100, (n / folder.installments) * 100),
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
