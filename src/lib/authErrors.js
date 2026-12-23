// Mensajes de inicio de sesión: distinguir contraseña incorrecta, falta de
// conexión y servicio no disponible (antes todo decía "correo o contraseña
// incorrectos", aunque el problema fuera la red).
export function authErrorKind(error, { online = typeof navigator === 'undefined' ? true : navigator.onLine !== false } = {}) {
  if (!error) return null
  const code = error.code || ''
  const status = Number(error.status || 0)
  const msg = String(error.message || '').toLowerCase()
  if (!online) return 'offline'
  // Supabase marca los 502/503/504 como "reintentables" igual que un corte de
  // red: si hay código del servidor, es el servicio, no la conexión.
  if (status >= 500) return 'service'
  if (error.name === 'AuthRetryableFetchError' || msg.includes('failed to fetch') || msg.includes('network') || msg.includes('load failed') || (status === 0 && !code)) return 'offline'
  if (code === 'invalid_credentials' || msg.includes('invalid login credentials')) return 'credentials'
  if (code === 'email_not_confirmed' || msg.includes('email not confirmed')) return 'unconfirmed'
  if (status === 429 || code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit') return 'rate'
  if (status >= 500) return 'service'
  if (status === 400) return 'credentials'
  return 'service'
}

export function authErrorMessage(error, opts) {
  switch (authErrorKind(error, opts)) {
    case null: return null
    case 'credentials': return 'Correo o contraseña incorrectos.'
    case 'unconfirmed': return 'Todavía no confirmas tu correo. Abre el enlace que te enviamos y vuelve a intentar.'
    case 'offline': return 'No hay conexión. Revisa tu internet e intenta de nuevo.'
    case 'rate': return 'Demasiados intentos seguidos. Espera unos minutos e intenta de nuevo.'
    default: return 'El servicio no está disponible en este momento. Intenta de nuevo en unos minutos.'
  }
}
