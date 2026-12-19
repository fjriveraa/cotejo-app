import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { SkeletonPaymentList } from '../components/Skeleton'
import { IconDoc } from '../components/icons'
import { progressOf, MODE_LABELS } from '../lib/outgoing'

// "Pagos": carpetas de pagos que haces tú (la doctora, la renta, algo a
// plazos). Cada una junta tus comprobantes y tiene un enlace para enviarla.
export default function OutgoingFolders() {
  const { membership } = useAuth()
  const navigate = useNavigate()
  const [folders, setFolders] = useState([])
  const [payments, setPayments] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [showForm, setShowForm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ name: '', payee_name: '', payee_phone: '', mode: 'cuotas', installments: '4', installment_amount: '', currency: 'HNL' })

  async function load() {
    setLoading(true)
    setError(null)
    const org = membership.organization_id
    const [f, p] = await Promise.all([
      supabase.from('outgoing_folders').select('*').eq('organization_id', org).eq('archived', false).order('created_at', { ascending: false }),
      supabase.from('outgoing_payments').select('folder_id, amount, paid_on').eq('organization_id', org)
    ])
    setLoading(false)
    if (f.error) { setError('No se pudieron cargar tus carpetas. Toca Reintentar.'); return }
    setFolders(f.data || [])
    const byFolder = {}
    ;(p.data || []).forEach((x) => { (byFolder[x.folder_id] ||= []).push(x) })
    setPayments(byFolder)
  }

  useEffect(() => {
    if (membership) load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membership?.organization_id])

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function create(e) {
    e.preventDefault()
    if (!form.name.trim()) return
    setBusy(true)
    setError(null)
    const { data, error } = await supabase.from('outgoing_folders').insert({
      organization_id: membership.organization_id,
      created_by: membership.id,
      name: form.name.trim(),
      payee_name: form.payee_name.trim() || null,
      payee_phone: form.payee_phone.trim() || null,
      mode: form.mode,
      installments: form.mode === 'cuotas' ? Number(form.installments) || null : null,
      installment_amount: form.mode !== 'libre' && form.installment_amount ? Number(form.installment_amount) : null,
      currency: form.currency
    }).select('id').single()
    setBusy(false)
    if (error) { setError('No se pudo crear la carpeta. Inténtalo de nuevo.'); return }
    navigate(`/pagos/${data.id}`)
  }

  if (loading) return <SkeletonPaymentList rows={3} />

  return (
    <>
      <p className="groups-intro">Junta los comprobantes de lo que pagas y envíalos con un enlace. Ves cuánto llevas y cuánto falta.</p>

      {error && <p className="error-text">{error} <button type="button" className="btn btn-secondary btn-sm" onClick={load}>Reintentar</button></p>}

      {!showForm ? (
        <button type="button" className="btn btn-primary" onClick={() => setShowForm(true)} style={{ marginBottom: 20 }}>+ Nueva carpeta</button>
      ) : (
        <form className="card out-form" onSubmit={create}>
          <div className="field">
            <label htmlFor="outName">¿Qué estás pagando?</label>
            <input id="outName" value={form.name} onChange={set('name')} placeholder="ej. Tratamiento dental" maxLength={120} required autoFocus />
          </div>
          <div className="field">
            <label htmlFor="outPayee">¿A quién le pagas? (opcional)</label>
            <input id="outPayee" value={form.payee_name} onChange={set('payee_name')} placeholder="ej. Dra. López" maxLength={120} />
          </div>
          <div className="field">
            <label htmlFor="outPhone">WhatsApp de esa persona (opcional)</label>
            <input id="outPhone" type="tel" inputMode="tel" value={form.payee_phone} onChange={set('payee_phone')} placeholder="ej. 9999 9999" maxLength={30} />
          </div>
          <div className="field">
            <label>¿Cómo pagas?</label>
            <div className="out-modes" role="radiogroup">
              {[
                ['cuotas', 'En cuotas', 'Ej. 4 pagos'],
                ['mensual', 'Cada mes', 'Renta, servicio'],
                ['libre', 'Libre', 'Sin número fijo']
              ].map(([v, t, h]) => (
                <button key={v} type="button" role="radio" aria-checked={form.mode === v} className={`out-mode${form.mode === v ? ' active' : ''}`} onClick={() => setForm((f) => ({ ...f, mode: v }))}>
                  <strong>{t}</strong><small>{h}</small>
                </button>
              ))}
            </div>
          </div>
          {form.mode !== 'libre' && (
            <div className="out-row">
              {form.mode === 'cuotas' && (
                <div className="field">
                  <label htmlFor="outN">Número de pagos</label>
                  <input id="outN" type="number" inputMode="numeric" min="1" max="360" value={form.installments} onChange={set('installments')} required />
                </div>
              )}
              <div className="field">
                <label htmlFor="outAmt">{form.mode === 'cuotas' ? 'Monto de cada uno' : 'Monto al mes'}</label>
                <input id="outAmt" type="number" inputMode="decimal" step="0.01" min="0" value={form.installment_amount} onChange={set('installment_amount')} placeholder="Opcional" />
              </div>
            </div>
          )}
          <div className="field">
            <label htmlFor="outCur">Moneda</label>
            <select id="outCur" value={form.currency} onChange={set('currency')}>
              <option value="HNL">Lempiras (L)</option>
              <option value="USD">Dólares (US$)</option>
            </select>
          </div>
          <div className="out-form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Creando...' : 'Crear carpeta'}</button>
            <button type="button" className="btn btn-secondary" onClick={() => setShowForm(false)}>Cancelar</button>
          </div>
        </form>
      )}

      {folders.length === 0 && !showForm ? (
        <div className="empty-state-friendly">
          <IconDoc width={36} height={36} />
          <div className="title">Todavía no tienes carpetas</div>
          <div className="subtitle">Por ejemplo, los 4 pagos a tu doctora. Subes cada comprobante y le envías el enlace.</div>
        </div>
      ) : (
        <div className="out-list">
          {folders.map((f) => {
            const pr = progressOf(f, payments[f.id])
            return (
              <Link key={f.id} to={`/pagos/${f.id}`} className="out-item">
                <div className="out-item-top">
                  <span className="out-item-name">{f.name}</span>
                  <span className={`out-item-head${pr.done ? ' is-done' : ''}`}>{pr.headline}</span>
                </div>
                <div className="out-item-meta">{[f.payee_name, MODE_LABELS[f.mode]].filter(Boolean).join(' · ')}</div>
                {pr.pct !== null && <div className="share-bar"><span style={{ width: `${pr.pct}%` }} /></div>}
                <div className="out-item-detail">{pr.detail}</div>
              </Link>
            )
          })}
        </div>
      )}
    </>
  )
}
