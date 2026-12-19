// Fecha corta y humana: "Hoy, 9:02 a. m.", "Ayer, 6:10 p. m.", "Lun 14 dic, 9:02 a. m."
// (antes: "18/12/2026, 9:02:57 a. m."). Con año solo si no es el año actual.
const TZ = 'America/Tegucigalpa'
const dayKey = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d)

export function formatWhen(value) {
  if (!value) return ''
  const d = new Date(value)
  const time = new Intl.DateTimeFormat('es-HN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(d)
  const now = new Date()
  const today = dayKey(now)
  const yesterday = dayKey(new Date(now.getTime() - 86400000))
  const k = dayKey(d)
  if (k === today) return `Hoy, ${time}`
  if (k === yesterday) return `Ayer, ${time}`
  const sameYear = k.slice(0, 4) === today.slice(0, 4)
  const date = new Intl.DateTimeFormat('es-HN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
    .format(d).replace(/\./g, '')
  return `${date.charAt(0).toUpperCase()}${date.slice(1)}, ${time}`
}
