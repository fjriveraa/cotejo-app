// Mensajes claros en vez de errores internos del servidor.
//
// Los avisos que escribimos nosotros en la base (raise exception, en español,
// código P0001) se muestran tal cual. Todo lo demás (errores de Postgres, de
// la API o de la red, en inglés y con detalles técnicos) se cambia por una
// frase que cualquiera entiende. El código del error (code) no se toca, para
// que la app pueda seguir decidiendo por él (por ejemplo 23505 = ya guardado).

export const MSG = {
  offline: 'Revisa tu conexión e intenta nuevamente.',
  generic: 'No pudimos completar la operación. Inténtalo nuevamente en unos minutos.',
  duplicate: 'Esto ya estaba guardado.',
  forbidden: 'No tienes permiso para hacer esto.',
  data: 'Revisa los datos e intenta nuevamente.',
  session: 'Tu sesión venció. Vuelve a ingresar.',
  file: 'Selecciona una imagen o PDF compatible.',
  tooBig: 'El archivo es muy grande. Prueba con una foto o un PDF más liviano.'
}

// Avisos internos con nombre en inglés que escribe la base.
const CODES = {
  separation_of_duties: 'Quien registró este pago no puede confirmarlo: pídele a otra persona del equipo que lo revise.',
  version_conflict: 'Este pago cambió mientras lo revisabas. Actualiza e inténtalo de nuevo.',
  invalid_state_transition: 'Este pago ya no está pendiente (alguien más ya lo revisó).',
  revert_window_expired: 'Ya pasaron más de 24 horas desde que se confirmó: no se puede revertir.',
  forbidden: 'Tu rol no tiene permiso para hacer esto.',
  payment_not_found: 'No encontramos ese pago. Actualiza la lista.',
  original_payment_invalid: 'El pago original ya no es válido. Actualiza la lista.'
}

const AUTH = {
  user_already_exists: 'Ya existe una cuenta con ese correo. Ingresa o recupera tu contraseña.',
  email_exists: 'Ya existe una cuenta con ese correo. Ingresa o recupera tu contraseña.',
  weak_password: 'Esa contraseña es muy débil. Usa una más larga o con números.',
  email_address_invalid: 'Ese correo no es válido. Revísalo e intenta nuevamente.',
  validation_failed: 'Revisa los datos e intenta nuevamente.',
  over_email_send_rate_limit: 'Demasiados intentos seguidos. Espera unos minutos e intenta de nuevo.',
  over_request_rate_limit: 'Demasiados intentos seguidos. Espera unos minutos e intenta de nuevo.',
  signup_disabled: 'Por ahora no se pueden crear cuentas nuevas.',
  email_not_confirmed: 'Todavía no confirmas tu correo. Abre el enlace que te enviamos.'
}

// ¿Es un aviso nuestro, escrito para la persona?
function isOwnMessage(code, message) {
  return code === 'P0001' && typeof message === 'string' && message.trim() !== ''
}

// Mensaje claro para un error de la base o de la API (cuerpo JSON y estado HTTP).
export function friendlyServerMessage({ code, message, status, error } = {}) {
  const c = String(code || '')
  const m = String(message || '')
  if (isOwnMessage(c, m)) {
    const key = Object.keys(CODES).find((k) => m === k || m.startsWith(k + ':') || m.startsWith(k + ' '))
    if (key) return CODES[key]
    if (/^[a-z]+(_[a-z]+)+$/.test(m.trim())) return MSG.generic
    return m
  }
  const e = String(error || '').toLowerCase()
  if (c === '23505') return MSG.duplicate
  if (c === '42501' || status === 403) return MSG.forbidden
  if (c === 'PGRST301' || c === 'PGRST303' || status === 401 || /jwt/i.test(m)) return MSG.session
  if (status === 413 || e.includes('payload too large') || /exceeded the maximum/i.test(m)) return MSG.tooBig
  if (e.includes('mime') || /mime type/i.test(m) || status === 415) return MSG.file
  if (/^2[23]/.test(c) || status === 400 || status === 422) return MSG.data
  return MSG.generic
}

// Para mostrar cualquier error en pantalla (también los de funciones y de red).
export function userMessage(err, fallback = MSG.generic) {
  if (!err) return fallback
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return MSG.offline
  const m = String(err.message || err.error_description || err || '')
  if (/failed to fetch|load failed|networkerror|network request failed|sin conexión|failed to send a request/i.test(m)) return MSG.offline
  if (err.code === 'P0001') return friendlyServerMessage(err)
  // Cuentas (registro, invitaciones): códigos conocidos de Supabase Auth.
  const auth = AUTH[err.code] || (String(err.name || '').startsWith('Auth') && (err.status >= 500 ? MSG.generic : null))
  if (auth) return auth
  // Si ya es un mensaje traducido por el cliente, se deja.
  if (Object.values(MSG).includes(m) || Object.values(CODES).includes(m)) return m
  // Mensajes en español escritos por la app se dejan; lo técnico, no.
  if (/\b(the|is|not|failed|invalid|unable|cannot|already|must|request|object|found|user|signups?|password should)\b/i.test(m)) return fallback
  if (/edge function|non-2xx|status code|violates|constraint|relation|column|syntax|permission denied|duplicate key|jwt|pgrst|typeerror|undefined|null value|invalid input|row-level|function .*\(|could not|unexpected/i.test(m)) return fallback
  return m || fallback
}

// fetch para el cliente de Supabase: cambia el mensaje de los errores de la
// base, del almacenamiento y de la red. No toca el inicio de sesión (tiene sus
// propios mensajes en authErrors.js).
export function makeFriendlyFetch(baseFetch = (...a) => fetch(...a)) {
  return async function friendlyFetch(input, init) {
    const url = typeof input === 'string' ? input : input?.url || ''
    const handled = /\/(rest|storage)\/v1\//.test(url)
    let res
    try {
      res = await baseFetch(input, init)
    } catch (err) {
      if (!handled || err?.name === 'AbortError') throw err
      const e = new Error(MSG.offline)
      e.name = 'Sin conexión'
      e.cause = err
      throw e
    }
    if (!handled || res.ok) return res
    const type = res.headers.get('content-type') || ''
    if (!type.includes('json')) return res
    let body
    try { body = await res.clone().json() } catch { return res }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return res
    const friendly = friendlyServerMessage({ code: body.code, message: body.message, status: res.status, error: body.error })
    if (friendly === body.message) return res
    const next = { ...body, message: friendly }
    // El texto técnico queda para quien depura, no para la pantalla.
    if (body.message) next.technical_message = body.message
    return new Response(JSON.stringify(next), { status: res.status, statusText: res.statusText, headers: res.headers })
  }
}
