// Nombres guardados en MAYÚSCULAS ("FERNANDO RIVERA") se muestran como
// "Fernando Rivera". Los que ya traen mayúsculas y minúsculas se respetan.
const SMALL = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'en', 'el'])

export function displayName(s) {
  const t = String(s || '').trim().replace(/\s+/g, ' ')
  if (!t || t !== t.toUpperCase() || !/[A-ZÁÉÍÓÚÑ]/.test(t)) return t
  return t.toLowerCase().split(' ').map((w, i) => {
    if (i > 0 && SMALL.has(w)) return w
    if (/^(s\.?|r\.?|l\.?)$/.test(w)) return w.toUpperCase()
    return w.charAt(0).toUpperCase() + w.slice(1)
  }).join(' ')
}
