// A dónde volver después de crear cuenta o iniciar sesión (por ejemplo, a
// conectar una carpeta de pagos). Vive 1 día en este navegador.
const KEY = 'cotejo_after_auth'

export function writeAfterAuth({ to, label = null }) {
  try { localStorage.setItem(KEY, JSON.stringify({ to, label, at: Date.now() })) } catch { /* sin almacenamiento */ }
}

export function readAfterAuth() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (!v || typeof v.to !== 'string' || !v.to.startsWith('/') || v.to.startsWith('//')) return null
    if (Date.now() - (v.at || 0) > 24 * 3600 * 1000) { localStorage.removeItem(KEY); return null }
    return v
  } catch { return null }
}

export function clearAfterAuth() {
  try { localStorage.removeItem(KEY) } catch { /* sin almacenamiento */ }
}
