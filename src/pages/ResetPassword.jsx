import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase, isRecoverySession, clearRecovery } from '../lib/supabase'
import { authErrorMessage } from '../lib/authErrors'
import Spinner from '../components/Spinner'

// Llega desde el enlace del correo. Supabase lee el enlace y abre una sesión
// de recuperación; aquí se escribe la contraseña nueva.
export default function ResetPassword() {
  const navigate = useNavigate()
  const [ready, setReady] = useState(null) // null = revisando, true = listo, false = enlace inválido
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1))
    const query = new URLSearchParams(window.location.search)
    if (hash.get('error') || query.get('error')) { setReady(false); return }
    // Solo con una sesión que vino del enlace del correo; una sesión normal
    // abierta no basta para cambiar la contraseña sin la actual.
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      // Si cambia la sesión (otra cuenta, cierre de sesión), el formulario se cierra.
      setReady(isRecoverySession(session) ? true : (r) => (r === null ? null : false))
    })
    supabase.auth.getSession().then(({ data }) => { if (isRecoverySession(data.session)) setReady(true) })
    const t = setTimeout(() => setReady((r) => (r === null ? false : r)), 6000)
    return () => { sub.subscription.unsubscribe(); clearTimeout(t) }
  }, [])

  async function handleSubmit(e) {
    e.preventDefault()
    setError(null)
    if (password.length < 6) { setError('La contraseña debe tener al menos 6 caracteres.'); return }
    if (password !== confirm) { setError('Las contraseñas no coinciden.'); return }
    setLoading(true)
    const { data: current } = await supabase.auth.getSession()
    if (!isRecoverySession(current.session)) { setLoading(false); setReady(false); return }
    const { error: err } = await supabase.auth.updateUser({ password })
    setLoading(false)
    if (err) {
      setError(err.code === 'same_password' ? 'La contraseña nueva debe ser distinta a la anterior.'
        : err.code === 'weak_password' ? 'Esa contraseña es muy débil. Usa una más larga o con números.'
        : authErrorMessage(err))
      return
    }
    clearRecovery()
    setDone(true)
    setTimeout(() => navigate('/', { replace: true }), 1500)
  }

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <h1>Contraseña nueva</h1>
        {ready === null && <p><Spinner /> Revisando el enlace...</p>}
        {ready === false && (
          <>
            <p className="error-text">El enlace no es válido o ya venció.</p>
            <Link to="/recuperar" className="btn btn-primary" style={{ width: '100%' }}>Pedir otro enlace</Link>
          </>
        )}
        {ready && done && <p>✓ Listo. Tu contraseña quedó cambiada.</p>}
        {ready && !done && (
          <form onSubmit={handleSubmit}>
            <div className="field">
              <label htmlFor="password">Contraseña nueva</label>
              <input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} autoComplete="new-password" autoFocus />
            </div>
            <div className="field">
              <label htmlFor="confirm">Repite la contraseña</label>
              <input id="confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={6} autoComplete="new-password" />
            </div>
            {error && <p className="error-text">{error}</p>}
            <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={loading}>
              {loading && <Spinner />}{loading ? 'Guardando...' : 'Guardar contraseña'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
