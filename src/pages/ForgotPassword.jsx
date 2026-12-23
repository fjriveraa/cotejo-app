import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { getCanonicalOrigin } from '../lib/appUrl'
import { authErrorKind, authErrorMessage } from '../lib/authErrors'
import Spinner from '../components/Spinner'

// Pide el enlace para crear una contraseña nueva (Supabase Auth). Por
// seguridad no dice si el correo tiene cuenta: el mensaje es el mismo.
export default function ForgotPassword() {
  const [params] = useSearchParams()
  const [email, setEmail] = useState(params.get('correo') || '')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${getCanonicalOrigin()}/restablecer` })
    setLoading(false)
    // Un correo sin cuenta no es un error para quien lo pide.
    if (err && ['offline', 'rate', 'service'].includes(authErrorKind(err))) { setError(authErrorMessage(err)); return }
    setSent(true)
  }

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <h1>Recuperar contraseña</h1>
        {sent ? (
          <>
            <p>Si <strong>{email.trim()}</strong> tiene una cuenta en Cotejo, te enviamos un enlace para crear una contraseña nueva.</p>
            <p style={{ fontSize: 13, opacity: 0.7 }}>Revisa también la carpeta de spam. El enlace vence en una hora.</p>
            <Link to="/login" className="btn btn-primary" style={{ width: '100%', marginTop: 8 }}>Volver a ingresar</Link>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <p>Escribe tu correo y te enviamos un enlace para crear una contraseña nueva.</p>
            <div className="field">
              <label htmlFor="email">Correo</label>
              <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus />
            </div>
            {error && <p className="error-text">{error}</p>}
            <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={loading}>
              {loading && <Spinner />}{loading ? 'Enviando...' : 'Enviar enlace'}
            </button>
            <p style={{ marginTop: 16, fontSize: 13, opacity: 0.7 }}><Link to="/login">Volver a ingresar</Link></p>
          </form>
        )}
      </div>
    </div>
  )
}
