import { useCallback } from 'react'
import { supabase } from './supabase'
import { useAuth } from '../hooks/useAuth'

// Funciones que cada persona puede esconder de SU pantalla (no afecta al
// resto del equipo). Se guardan en su perfil, así siguen igual en cualquier
// teléfono. Asistencia es distinta: la activa la empresa para todos.
export const PERSONAL_FEATURES = [
  { key: 'cobros', title: 'Entradas: clientes con enlace', hint: 'Grupos de quienes te pagan: residenciales, alumnos, clientes.' },
  { key: 'pagos', title: 'Salidas: proveedores', hint: 'Carpetas con los comprobantes de lo que tú pagas, para enviarlas.' }
]

export function useFeatures() {
  const { user } = useAuth()
  const hidden = Array.isArray(user?.user_metadata?.hidden_features) ? user.user_metadata.hidden_features : []
  const isOn = useCallback((key) => !hidden.includes(key), [hidden])
  const setOn = useCallback(async (key, on) => {
    const next = on ? hidden.filter((k) => k !== key) : Array.from(new Set([...hidden, key]))
    const { error } = await supabase.auth.updateUser({ data: { hidden_features: next } })
    return !error
  }, [hidden])
  return { isOn, setOn }
}
