import { createClient } from '@supabase/supabase-js'
import { makeFriendlyFetch } from './friendlyErrors'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://leprvnyswebmuohvvabd.supabase.co'
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_Ql5iOOoHxVH40WM3RqHjsg_jBibFJG_'

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  // Errores del servidor con mensajes claros (ver friendlyErrors.js).
  global: { fetch: makeFriendlyFetch() },
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  }
})

// Recuperar contraseña: la pantalla /restablecer solo deja cambiar la
// contraseña si se llegó desde el enlace del correo (evento PASSWORD_RECOVERY),
// no a cualquiera con una sesión abierta. El oyente se registra aquí, al
// cargar el cliente, para no perder el evento antes de que cargue la página.
export const RECOVERY_KEY = 'cotejo_recovery_user'
supabase.auth.onAuthStateChange((event, session) => {
  try {
    if (event === 'PASSWORD_RECOVERY' && session?.user?.id) sessionStorage.setItem(RECOVERY_KEY, session.user.id)
    if (event === 'SIGNED_OUT') sessionStorage.removeItem(RECOVERY_KEY)
  } catch { /* sin sessionStorage no hay recuperación */ }
})

export function isRecoverySession(session) {
  try { return !!session?.user?.id && sessionStorage.getItem(RECOVERY_KEY) === session.user.id } catch { return false }
}

export function clearRecovery() {
  try { sessionStorage.removeItem(RECOVERY_KEY) } catch { /* nada */ }
}

