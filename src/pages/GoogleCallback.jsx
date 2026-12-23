import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { finishGoogleWeb } from '../lib/googleWeb'
import { supabase } from '../lib/supabase'
import { userMessage } from '../lib/friendlyErrors'

// Google devuelve aquí al usuario (cotejo.net/auth/google) con un id_token.
// Se canjea por la sesión de Supabase y se vuelve a donde estaba.
export default function GoogleCallback() {
  const [error, setError] = useState(null)
  const ran = useRef(false)

  useEffect(() => {
    if (ran.current) return
    ran.current = true
    finishGoogleWeb().then(({ error, cancelled, redirectTo }) => {
      const origin = window.location.origin
      const safe = typeof redirectTo === 'string' && (redirectTo.startsWith(origin + '/') || redirectTo.startsWith('/'))
        ? redirectTo
        : '/'
      if (cancelled) return window.location.replace(safe.includes('/join/') ? safe : '/login')
      if (error) return setError(userMessage(error, 'No se pudo entrar con Google.'))
      window.location.replace(safe)
    })
  }, [])

  return (
    <div className="container" style={{ maxWidth: 420, paddingTop: 80, textAlign: 'center' }}>
      <img src="/logo.svg" alt="Cotejo" style={{ height: 32, width: 'auto', marginBottom: 24 }} />
      {error ? (
        <>
          <p style={{ color: 'var(--rust-text)' }}>{error}</p>
          {/* Respaldo: el inicio con Google de siempre (por Supabase). */}
          <button
            className="btn btn-primary"
            style={{ width: '100%', marginBottom: 10 }}
            onClick={() => supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${window.location.origin}/` } })}
          >
            Intentar otra vez con Google
          </button>
          <Link to="/login" className="btn" style={{ width: '100%' }}>Volver a iniciar sesión</Link>
        </>
      ) : (
        <p style={{ opacity: 0.7 }}>Entrando con Google…</p>
      )}
    </div>
  )
}
