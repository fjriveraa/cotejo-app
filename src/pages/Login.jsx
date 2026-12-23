import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { getCanonicalOrigin } from '../lib/appUrl'
import Spinner from '../components/Spinner'
import SocialButtons from '../components/SocialButtons'
import { authErrorMessage } from '../lib/authErrors'
import { userMessage } from '../lib/friendlyErrors'
import LegalNote from '../components/LegalNote'

export default function Login() {
  const { signInWithPassword, signInWithOAuth } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [oauthLoading, setOauthLoading] = useState(false)

  // Si el usuario vuelve desde Google con el botón "atrás", la página se
  // restaura desde caché con el estado anterior y quedaba en "Conectando...".
  useEffect(() => {
    const reset = () => setOauthLoading(false)
    window.addEventListener('pageshow', reset)
    return () => window.removeEventListener('pageshow', reset)
  }, [])

  async function handleSubmit(e) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const { error } = await signInWithPassword(email, password)
    setLoading(false)
    if (error) setError(authErrorMessage(error))
  }

  async function handleSocial(provider) {
    setError(null)
    setOauthLoading(true)
    const { error, cancelled } = await signInWithOAuth(provider, `${getCanonicalOrigin()}/`)
    if (error || cancelled) {
      setOauthLoading(false)
      if (error) setError(`No se pudo continuar con ${provider === 'apple' ? 'Apple' : 'Google'}.${userMessage(error, '') ? ' ' + userMessage(error, '') : ' Intenta de nuevo.'}`)
    }
    // Web: el navegador redirige a Google y vuelve solo. App: la sesión
    // llega por onAuthStateChange.
  }

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <h1>Cotejo</h1>
        <p>Control de comprobantes de pago</p>
        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="email">Correo</label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
            />
          </div>
          <div className="field">
            <label htmlFor="password">Contraseña</label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="current-password"
            />
          </div>
          {error && <p className="error-text">{error}</p>}
          <p style={{ margin: '-4px 0 12px', fontSize: 13, textAlign: 'right' }}>
            <Link to={email ? `/recuperar?correo=${encodeURIComponent(email)}` : '/recuperar'}>¿Olvidaste tu contraseña?</Link>
          </p>
          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={loading}>
            {loading && <Spinner />}{loading ? 'Ingresando...' : 'Ingresar'}
          </button>
        </form>
        <SocialButtons onGoogle={() => handleSocial('google')} onApple={() => handleSocial('apple')} loading={oauthLoading} />
        <LegalNote action="ingresar" />
        <p style={{ marginTop: 16, fontSize: 13, opacity: 0.7 }}>
          ¿Aún no tienes cuenta? <Link to="/registro">Crear cuenta</Link>
        </p>
        <p style={{ marginTop: 8, fontSize: 13, opacity: 0.7 }}>
          ¿Solo vienes a confirmar un pago que hiciste? <Link to="/comprobante">Envía tu comprobante aquí</Link>
        </p>
      </div>
    </div>
  )
}
