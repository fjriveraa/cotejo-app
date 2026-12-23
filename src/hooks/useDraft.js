import { useCallback, useEffect, useRef, useState } from 'react'

// Guarda en este teléfono lo que se está escribiendo en un formulario, para
// que no se pierda si el sistema cierra la app en segundo plano (pasa en iPhone
// al cambiar de app). Dura 24 horas. Nunca se usa para contraseñas.
const PREFIX = 'cotejo:draft:'
const TTL = 24 * 3600 * 1000

function read(key) {
  try {
    const v = JSON.parse(localStorage.getItem(PREFIX + key) || 'null')
    if (!v) return undefined
    if (Date.now() - (v.at || 0) > TTL) { localStorage.removeItem(PREFIX + key); return undefined }
    return v.data
  } catch { return undefined }
}
function write(key, data) {
  try { localStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), data })) } catch { /* sin espacio */ }
}
function remove(key) {
  try { localStorage.removeItem(PREFIX + key) } catch { /* nada */ }
}

// Borra todo lo guardado de un formulario (por ejemplo, después de guardarlo).
// clearStored('grupo:123') borra 'grupo:123' y 'grupo:123:*'.
export function clearStored(scope) {
  try {
    const full = PREFIX + scope
    Object.keys(localStorage).forEach((k) => { if (!scope ? k.startsWith(PREFIX) : (k === full || k.startsWith(full + ':'))) localStorage.removeItem(k) })
  } catch { /* nada */ }
}

// Como useState, pero lo escrito sobrevive a que la app se cierre.
// Si el valor vuelve al inicial (el formulario se limpió), se borra solo.
export function useStoredState(key, initial) {
  const initialRef = useRef(initial)
  const [value, setValue] = useState(() => {
    if (!key) return initial
    const saved = read(key)
    return saved === undefined ? initial : saved
  })
  const timer = useRef(null)
  // Si cambia la clave (otra empresa, otra persona), se carga lo de esa clave.
  const [loadedKey, setLoadedKey] = useState(key)
  if (loadedKey !== key) {
    setLoadedKey(key)
    const saved = key ? read(key) : undefined
    setValue(saved === undefined ? initialRef.current : saved)
  }

  useEffect(() => {
    if (!key || loadedKey !== key) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      if (JSON.stringify(value) === JSON.stringify(initialRef.current)) remove(key)
      else write(key, value)
    }, 200)
    return () => clearTimeout(timer.current)
  }, [key, loadedKey, value])

  // Al irse a otra app (banco, WhatsApp, llamada, bloqueo) se guarda al
  // instante, sin esperar la pausa: el sistema puede cerrar la app enseguida.
  const latest = useRef(value)
  latest.current = value
  useEffect(() => {
    if (!key || loadedKey !== key) return
    const flush = (e) => {
      if (e?.type === 'visibilitychange' && document.visibilityState !== 'hidden') return
      clearTimeout(timer.current)
      if (JSON.stringify(latest.current) === JSON.stringify(initialRef.current)) remove(key)
      else write(key, latest.current)
    }
    document.addEventListener('visibilitychange', flush)
    window.addEventListener('pagehide', flush)
    return () => { document.removeEventListener('visibilitychange', flush); window.removeEventListener('pagehide', flush) }
  }, [key, loadedKey])

  return [value, setValue]
}

// Un objeto entero (formularios con varios campos). Devuelve también clear().
export function useDraft(key, initial) {
  const [value, setValue] = useStoredState(key, initial)
  const clear = useCallback(() => { if (key) remove(key) }, [key])
  // Combina con lo inicial por si el formulario ganó campos nuevos.
  const merged = value && typeof value === 'object' && !Array.isArray(value) && initial && typeof initial === 'object'
    ? { ...initial, ...value } : value
  return [merged, setValue, clear]
}
