import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useToast } from '../hooks/useToast'
import { writeAfterAuth } from '../lib/afterAuth'
import PublicPageHeader from '../components/PublicPageHeader'
import Loading from '../components/Loading'
import ConnectFolderSheet from '../components/ConnectFolderSheet'
import { progressOf, money, formatPaidOn } from '../lib/outgoing'
import { displayName } from '../lib/names'

function LinkIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" /><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
    </svg>
  )
}

// Lo que ve quien recibe el enlace de una carpeta de "Mis pagos".
export default function OutgoingPublic() {
  const { token } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const showToast = useToast()
  const { session, switchOrg, refreshMemberships } = useAuth()
  const [data, setData] = useState(undefined)
  const [viewUrl, setViewUrl] = useState(null)
  const [preview, setPreview] = useState(null)
  const [connecting, setConnecting] = useState(false)

  // Con sesión: ¿esta carpeta ya está conectada? ¿puedo conectarla a una de mis empresas?
  useEffect(() => {
    if (!session) { setPreview(null); return }
    let off = false
    supabase.rpc('outgoing_link_preview', { p_token: token }).then(({ data: pv }) => {
      if (off) return
      setPreview(pv || null)
      if (pv && params.get('conectar') === '1' && !pv.linked && !pv.own_folder && pv.orgs?.length) setConnecting(true)
    })
    return () => { off = true }
  }, [session, token]) // eslint-disable-line react-hooks/exhaustive-deps

  function startSignup(path) {
    writeAfterAuth({ to: `/p/${token}?conectar=1`, label: displayName(data?.folder?.payer_name) || null })
    navigate(path)
  }

  function connected({ orgId, groupId }) {
    setConnecting(false)
    try { navigator.vibrate?.(12) } catch { /* sin vibración */ }
    showToast('Conectado. Sus pagos ya están en tus entradas.', { tone: 'success' })
    switchOrg(orgId)
    refreshMemberships?.()
    navigate(`/grupos/${groupId}`, { replace: true })
  }

  useEffect(() => {
    supabase.functions.invoke('outgoing-folder-public', { body: { token } })
      .then(({ data, error }) => setData(error || !data?.folder ? null : data))
      .catch(() => setData(null))
  }, [token])

  if (data === undefined) {
    return <div className="login-wrap"><div className="card login-card"><PublicPageHeader /><Loading label="Cargando" /></div></div>
  }
  if (data === null) {
    return (
      <div className="login-wrap"><div className="card login-card"><PublicPageHeader />
        <h1>Enlace no disponible</h1>
        <p>Puede que la carpeta se haya archivado. Pide a quien te lo envió un enlace nuevo.</p>
      </div></div>
    )
  }

  const { folder, payments } = data
  const pr = progressOf(folder, payments)
  const lastPaid = payments.map((p) => p.paid_on).filter(Boolean).sort().pop()

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <PublicPageHeader />
        <p className="out-pub-from">{folder.payer_name ? `Comprobantes de ${displayName(folder.payer_name)}` : 'Comprobantes de pago'}</p>
        <h1 style={{ textAlign: 'center', marginBottom: 4 }}>{folder.name}</h1>
        {folder.payee_name && <p className="out-sub" style={{ textAlign: 'center' }}>Para {folder.payee_name}</p>}

        <div className="share-progress" style={{ marginTop: 12 }}>
          <div className="share-progress-top">
            <span><strong>{pr.headline}</strong></span>
            {pr.pct !== null && <span>{Math.round(pr.pct)}%</span>}
          </div>
          {pr.pct !== null && <div className="share-bar"><span style={{ width: `${pr.pct}%` }} /></div>}
          <div className="out-detail">{pr.detail}</div>
        </div>
        <p className="out-live">
          <span className="out-live-dot" aria-hidden="true" />
          {lastPaid ? `Al día · último pago ${formatPaidOn(lastPaid).toLowerCase()}` : 'Se actualiza con cada pago'}
        </p>

        <div className="out-payments" style={{ marginTop: 8 }}>
          {payments.map((p, i) => (
            <div key={p.id} className="out-pay">
              {p.evidence_url
                ? <button type="button" className="out-thumb" onClick={() => setViewUrl(p.evidence_url)} aria-label="Ver comprobante"><img src={p.evidence_url} alt="" /></button>
                : <span className="out-thumb out-thumb-empty" aria-hidden="true">—</span>}
              <div className="out-pay-text">
                <span className="out-pay-title">{folder.mode === 'cuotas' ? `Pago ${i + 1} · ` : ''}{money(p.amount, p.currency)}</span>
                <span className="out-pay-meta">{formatPaidOn(p.paid_on)}{p.reference ? ` · Ref. ${p.reference}` : ''}</span>
              </div>
              {p.evidence_url && <button type="button" className="link-btn" onClick={() => setViewUrl(p.evidence_url)}>Ver</button>}
            </div>
          ))}
        </div>

        {(() => {
          // Quien abrió su propia carpeta solo ve cómo la ve el otro.
          if (preview?.own_folder) return null
          if (preview?.linked_to_me) {
            return (
              <div className="out-pub-cta link-cta is-done">
                <span className="link-cta-icon"><LinkIcon /></span>
                <strong>Ya está conectado a tu Cotejo</strong>
                <p>Cada pago que suba te llega solo a Por confirmar.</p>
                <Link to={`/grupos/${preview.linked_group_id}`} className="btn btn-primary">Ver mi cobro</Link>
              </div>
            )
          }
          if (preview?.linked) return null
          const who = displayName(folder.payer_name) || 'quien paga'
          return (
            <div className="out-pub-cta link-cta">
              <span className="link-cta-icon"><LinkIcon /></span>
              <strong>¿Tú recibes estos pagos?</strong>
              <p>Conéctalos a tu Cotejo: cada pago que {who} suba te llega solo, con su comprobante. Tú solo confirmas.</p>
              {session ? (
                preview?.orgs?.length
                  ? <button type="button" className="btn btn-primary" onClick={() => setConnecting(true)}>Conectar a mi Cotejo</button>
                  : preview && <button type="button" className="btn btn-primary" onClick={() => startSignup('/signup')}>Crear mi negocio y conectar</button>
              ) : (
                <>
                  <button type="button" className="btn btn-primary" onClick={() => startSignup('/signup')}>Crear cuenta y conectar</button>
                  <button type="button" className="link-btn link-cta-login" onClick={() => startSignup('/login')}>Ya tengo cuenta · Iniciar sesión</button>
                </>
              )}
            </div>
          )
        })()}
        <p className="out-pub-foot">Enviado con Cotejo · El orden se comprueba.</p>
      </div>

      {connecting && preview && (
        <ConnectFolderSheet token={token} preview={preview} onClose={() => setConnecting(false)} onConnected={connected} />
      )}
      {viewUrl && (
        <div className="sheet-backdrop" onClick={() => setViewUrl(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" aria-hidden="true" />
            <img src={viewUrl} alt="Comprobante" className="out-viewer" />
            <button type="button" className="btn btn-secondary sheet-cancel" onClick={() => setViewUrl(null)}>Cerrar</button>
          </div>
        </div>
      )}
    </div>
  )
}
