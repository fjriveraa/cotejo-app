import { useEffect, useState } from 'react'
import { useParams, useSearchParams, Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import PublicPageHeader from '../components/PublicPageHeader'
import { getCanonicalOrigin } from '../lib/appUrl'
import Loading from '../components/Loading'

const STATUS_INFO = {
  pending: {
    label: 'Recibido',
    color: 'var(--amber)',
    message: 'Ya llegó. No necesitas enviar nada más: vuelve a este enlace para ver cuando quede confirmado.'
  },
  confirmed: {
    label: 'Confirmado',
    color: 'var(--teal-text)',
    message: 'Tu pago quedó confirmado. No necesitas hacer nada más.'
  },
  discarded: {
    label: 'Envío no registrado',
    color: '#6B7280',
    message: 'Este envío no se registró (era un duplicado o no era un comprobante de pago). Si ya enviaste tu pago, no necesitas hacer nada más.'
  },
  not_confirmed: {
    label: 'No pudimos confirmarlo',
    color: 'var(--rust-text)',
    message: 'Quien recibe el pago no pudo confirmar este comprobante con la información que tiene. Te recomendamos contactarle directamente para resolverlo.'
  }
}

export default function GuestStatus() {
  const { token } = useParams()
  const [searchParams] = useSearchParams()
  const alreadySent = searchParams.get('ya_enviado') === '1'
  const [info, setInfo] = useState(undefined) // undefined = cargando, null = no encontrado
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    supabase.rpc('get_guest_submission_status', { p_tracking_token: token }).then(({ data, error }) => {
      if (cancelled) return
      if (error || !data || data.length === 0) setInfo(null)
      else setInfo(data[0])
    })
    return () => { cancelled = true }
  }, [token])

  function copyLink() {
    navigator.clipboard?.writeText(`${getCanonicalOrigin()}${window.location.pathname}${window.location.search}`).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  if (info === undefined) {
    return (
      <div className="login-wrap">
        <div className="card login-card">
          <PublicPageHeader />
          <Loading label="Cargando" />
        </div>
      </div>
    )
  }

  if (info === null) {
    return (
      <div className="login-wrap">
        <div className="card login-card">
          <PublicPageHeader />
          <h1>No encontramos ese comprobante</h1>
          <p>Revisa que copiaste bien el enlace, o <Link to="/comprobante">envía uno nuevo aquí</Link>.</p>
        </div>
      </div>
    )
  }

  const status = STATUS_INFO[info.status] || STATUS_INFO.pending

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <PublicPageHeader />
        <h1 style={{ textAlign: 'center', marginBottom: 4 }}>{info.organization_name}</h1>
        {alreadySent && (
          <p style={{ fontSize: 13, background: '#FEF3C7', color: 'var(--amber)', padding: '8px 12px', borderRadius: 8, marginTop: -8 }}>
            Ya habíamos recibido este mismo comprobante antes — aquí está su estado.
          </p>
        )}
        <div className="gs-amount">{info.currency} {Number(info.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}</div>

        <ol className={`gs-steps is-${info.status}`} aria-label="Estado del pago">
          <li className="done"><span className="gs-dot">✓</span><span className="gs-step-text"><strong>Enviado</strong><small>{new Date(info.created_at).toLocaleString('es-HN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</small></span></li>
          <li className={info.status === 'pending' ? 'current' : 'done'}><span className="gs-dot">{info.status === 'pending' ? '' : '✓'}</span><span className="gs-step-text"><strong>En revisión</strong><small>Lo comparan con su banco</small></span></li>
          <li className={info.status === 'confirmed' ? 'done' : info.status === 'pending' ? '' : 'bad'}>
            <span className="gs-dot">{info.status === 'confirmed' ? '✓' : info.status === 'pending' ? '' : '!'}</span>
            <span className="gs-step-text"><strong>{info.status === 'confirmed' ? 'Confirmado' : info.status === 'pending' ? 'Confirmado' : status.label}</strong></span>
          </li>
        </ol>

        <p className="gs-message">{status.message}</p>

        {info.status === 'not_confirmed' && info.review_notes && (
          <p style={{ fontSize: 13, opacity: 0.8, marginTop: -8 }}>Nota de quien recibe el pago: {info.review_notes}</p>
        )}

        {info.reference_raw && <div style={{ fontSize: 13, opacity: 0.6, textAlign: 'center' }}>Ref. {info.reference_raw}</div>}

        <button type="button" className="btn btn-secondary" style={{ width: '100%', marginTop: 20 }} onClick={copyLink}>
          {copied ? '✓ Enlace copiado' : 'Copiar enlace para volver después'}
        </button>

        {/* Quien llega hasta acá ya vio lo que necesitaba (el estado de su
            pago) -- este bloque no interrumpe eso, solo deja la puerta
            abierta por si le interesa tener su propio control de pagos. */}
        <div style={{ marginTop: 24, paddingTop: 20, borderTop: '1px solid var(--border, #e5e0d8)', textAlign: 'center' }}>
          <p style={{ fontSize: 13, opacity: 0.75, margin: '0 0 10px' }}>
            ¿Quieres llevar tus propios pagos así de claro?
          </p>
          <Link
            to="/signup"
            className="btn btn-primary"
            style={{ display: 'inline-block', width: '100%', textDecoration: 'none', textAlign: 'center' }}
          >
            Crea tu cuenta gratis en Cotejo
          </Link>
        </div>
      </div>
    </div>
  )
}
