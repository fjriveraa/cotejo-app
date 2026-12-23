// Fechas comerciales: siempre en hora de Honduras (UTC−6), nunca en UTC.
// Con UTC, desde las 6 p. m. ya contaba como el día siguiente (31 dic → 1 ene).
export const TZ = 'America/Tegucigalpa'

export function hnToday(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: TZ })
}

export function hnDaysAgo(days, now = new Date()) {
  const [y, m, d] = hnToday(now).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10)
}

export function hnDateTime(value) {
  return new Date(value).toLocaleString('es-HN', { timeZone: TZ })
}

// "YYYY-MM" del mes de Honduras, desplazado `offset` meses.
export function hnMonthKey(offset = 0, now = new Date()) {
  const [y, m] = hnToday(now).split('-').map(Number)
  const x = new Date(Date.UTC(y, m - 1 + offset, 1))
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`
}

// Fecha "YYYY-MM-DD" en Honduras de un instante (created_at, etc.).
export function hnDateOf(value) {
  return hnToday(new Date(value))
}
