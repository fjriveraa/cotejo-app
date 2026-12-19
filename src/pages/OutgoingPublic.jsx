import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import PublicPageHeader from '../components/PublicPageHeader'
import Loading from '../components/Loading'
import { progressOf, money, formatPaidOn } from '../lib/outgoing'

// Lo que ve quien recibe el enlace de una carpeta de "Mis pagos".
export default function OutgoingPublic() {
  const { token } = useParams()
  const [data, setData] = useState(undefined)
  const [viewUrl, setViewUrl] = useState(null)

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

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <PublicPageHeader />
        <p className="out-pub-from">{folder.payer_name ? `Comprobantes de ${folder.payer_name}` : 'Comprobantes de pago'}</p>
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

        <div className="out-pub-cta">
          <strong>¿Tú también cobras a varias personas?</strong>
          <p>Pacientes, alumnos, inquilinos o una residencial: recibe los comprobantes en un enlace y ve quién ya pagó, sin perseguir a nadie.</p>
          <a href="/signup" className="btn btn-primary">Crear mi cuenta gratis</a>
        </div>
        <p className="out-pub-foot">Enviado con Cotejo · El orden se comprueba.</p>
      </div>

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
