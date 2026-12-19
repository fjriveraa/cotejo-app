// Inicio de sesión con Google en la web sin pasar por la dirección de
// Supabase. Antes, la pantalla de Google decía "continuar a
// leprvnyswebmuohvvabd.supabase.co", que no da confianza. Ahora Google
// devuelve al usuario directo a cotejo.net/auth/google con un id_token, y
// ese token se canjea en Supabase con signInWithIdToken (igual que en la app
// de iOS). Así Google muestra "cotejo.net".
import { supabase } from './supabase'

// ID de cliente OAuth "COTEJO WEB" (Google Cloud). No es secreto.
const GOOGLE_WEB_CLIENT_ID =
  '586447784686-qsarjc49sfsriugs0ro6vmsqm9svdtcu.apps.googleusercontent.com'

const STORE_KEY = 'cotejo-google-web'
const CALLBACK_PATH = '/auth/google'

// Solo donde la dirección de regreso está registrada en Google.
const ALLOWED_ORIGINS = ['https://cotejo.net', 'http://localhost:5179']

export function canUseGoogleWeb() {
  return typeof window !== 'undefined' && ALLOWED_ORIGINS.includes(window.location.origin)
}

function randomHex(n) {
  const bytes = new Uint8Array(n)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

// Lleva al usuario a Google. redirectTo es adónde volver dentro de Cotejo
// cuando la sesión quede lista.
export async function startGoogleWeb(redirectTo) {
  // Google recibe el hash del nonce; Supabase recibe el original y compara.
  const nonce = randomHex(16)
  const state = randomHex(16)
  sessionStorage.setItem(STORE_KEY, JSON.stringify({ nonce, state, redirectTo: redirectTo || '/' }))
  const params = new URLSearchParams({
    client_id: GOOGLE_WEB_CLIENT_ID,
    redirect_uri: `${window.location.origin}${CALLBACK_PATH}`,
    response_type: 'id_token',
    scope: 'openid email profile',
    nonce: await sha256Hex(nonce),
    state,
    prompt: 'select_account',
  })
  window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params}`)
  return { error: null }
}

// Se llama en /auth/google. Devuelve { error, redirectTo }.
export async function finishGoogleWeb() {
  const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null')
  sessionStorage.removeItem(STORE_KEY)
  const hash = new URLSearchParams(window.location.hash.slice(1))
  // Borra el token de la barra de direcciones cuanto antes.
  window.history.replaceState(null, '', window.location.pathname)

  if (hash.get('error')) {
    const cancelled = hash.get('error') === 'access_denied'
    return { error: cancelled ? null : new Error(hash.get('error')), cancelled, redirectTo: saved?.redirectTo }
  }
  const token = hash.get('id_token')
  if (!saved || !token) return { error: new Error('El inicio con Google expiró. Vuelve a intentarlo.') }
  if (hash.get('state') !== saved.state) return { error: new Error('La respuesta de Google no coincide. Vuelve a intentarlo.') }

  const { error } = await supabase.auth.signInWithIdToken({ provider: 'google', token, nonce: saved.nonce })
  return { error, redirectTo: saved.redirectTo }
}
