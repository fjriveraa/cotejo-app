import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { SkeletonPaymentList } from '../components/Skeleton'
import { IconDoc } from '../components/icons'
import { progressOf, MODE_LABELS, CATEGORIES, CATEGORY_LABEL, groupByMonth, sumLabel, money, formatPaidOn } from '../lib/outgoing'
import { useDraft } from '../hooks/useDraft'

// "Pagos": carpetas de pagos que haces tú (la doctora, la renta, algo a
// plazos). Cada una junta tus comprobantes y tiene un enlace para enviarla.
const FOLDER_DRAFT = { open: false, name: '', payee_name: '', payee_phone: '', mode: 'cuotas', installments: '4', installment_amount: '', currency: 'HNL', category: 'otro' }

export default function OutgoingFolders() {
  const { membership } = useAuth()
  const navigate = useNavigate()
  const [folders, setFolders] = useState([])
  const [payments, setPayments] = useState({})
  const [loading, setLoading] = useState(true)
  const [linked, setLinked] = useState({})
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  // Se guarda en el teléfono mientras se escribe (por si la app se cierra al cambiar de app).
  const [form, setForm, clearDraft] = useDraft('new-folder', FOLDER_DRAFT)
  const showForm = form.open
  const setShowForm = (v) => setForm((f) => ({ ...f, open: v }))
  const [view, setView] = useState('carpetas') // carpetas | mes
  const [cat, setCat] = useState('todas')
  const [sortBy, setSortBy] = useState(() => { try { return localStorage.getItem('cotejo:outSort') || 'reciente' } catch { return 'reciente' } })
  function changeSort(v) { setSortBy(v); try { localStorage.setItem('cotejo:outSort', v) } catch { /* sin storage */ } }

  async function load() {
    setLoading(true)
    setError(null)
    const org = membership.organization_id
    const [f, p, lk] = await Promise.all([
      supabase.from('outgoing_folders').select('*').eq('organization_id', org).eq('archived', false).order('created_at', { ascending: false }),
      supabase.from('outgoing_payments').select('id, folder_id, amount, currency, paid_on, reference, origin, link_status').eq('organization_id', org),
      supabase.rpc('org_linked_folders', { p_org: org })
    ])
    setLinked(Object.fromEntries((lk.data || []).map((x) => [x.folder_id, x.payee_name])))
    setLoading(false)
    if (f.error) { setError('No se pudieron cargar tus carpetas. Toca Reintentar.'); return }
    setFolders(f.data || [])
    const byFolder = {}
    ;(p.data || []).filter((x) => !(x.origin === 'payee' && (x.link_status === 'discarded' || x.link_status === 'not_confirmed'))).forEach((x) => { (byFolder[x.folder_id] ||= []).push(x) })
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
      currency: form.currency,
      category: form.category
    }).select('id').single()
    setBusy(false)
    if (error) { setError('No se pudo crear la carpeta. Inténtalo de nuevo.'); return }
    clearDraft()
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
            <label>Categoría</label>
            <div className="out-cats" role="radiogroup">
              {CATEGORIES.map((c) => (
                <button key={c.key} type="button" role="radio" aria-checked={form.category === c.key} className={`chip${form.category === c.key ? ' active' : ''}`} onClick={() => setForm((f) => ({ ...f, category: c.key }))}>{c.label}</button>
              ))}
            </div>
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
            <button type="button" className="btn btn-secondary" onClick={() => { clearDraft(); setForm(FOLDER_DRAFT) }}>Cancelar</button>
          </div>
        </form>
      )}

      {folders.length === 0 && !showForm ? (
        <div className="empty-state-friendly">
          <IconDoc width={36} height={36} />
          <div className="title">Todavía no tienes carpetas</div>
          <div className="subtitle">Por ejemplo, los 4 pagos a tu doctora. Subes cada comprobante y le envías el enlace.</div>
        </div>
      ) : folders.length > 0 && (() => {
        const usedCats = CATEGORIES.filter((c) => folders.some((f) => (f.category || 'otro') === c.key))
        const visible = folders.filter((f) => cat === 'todas' || (f.category || 'otro') === cat)
        const lastActivity = (f) => { const d = (payments[f.id] || []).map((p) => p.paid_on || '').sort().pop(); return d || String(f.created_at || '').slice(0, 10) }
        const remaining = (f) => {
          const paid = (payments[f.id] || []).reduce((t, p) => t + Number(p.amount || 0), 0)
          if (f.mode === 'cuotas' && f.installments) return f.installment_amount ? f.installment_amount * f.installments - paid : (f.installments - (payments[f.id] || []).length) * 1e6
          return -1
        }
        const sorted = [...visible].sort((x, y) => sortBy === 'nombre' ? x.name.localeCompare(y.name, 'es', { numeric: true })
          : sortBy === 'falta' ? remaining(y) - remaining(x)
          : lastActivity(y).localeCompare(lastActivity(x)))
        const folderName = Object.fromEntries(folders.map((f) => [f.id, f.name]))
        const allPays = Object.values(payments).flat().filter((p) => cat === 'todas' || visible.some((f) => f.id === p.folder_id))
        return (
          <>
            <div className="att-seg att-seg-full out-view" role="tablist">
              <button type="button" role="tab" aria-selected={view === 'carpetas'} className={view === 'carpetas' ? 'active' : ''} onClick={() => setView('carpetas')}>Carpetas</button>
              <button type="button" role="tab" aria-selected={view === 'mes'} className={view === 'mes' ? 'active' : ''} onClick={() => setView('mes')}>Por mes</button>
            </div>
            {usedCats.length > 1 && (
              <div className="out-cats out-filter" role="tablist" aria-label="Filtrar por categoría">
                <button type="button" className={`chip${cat === 'todas' ? ' active' : ''}`} onClick={() => setCat('todas')}>Todas</button>
                {usedCats.map((c) => <button key={c.key} type="button" className={`chip${cat === c.key ? ' active' : ''}`} onClick={() => setCat(c.key)}>{c.label}</button>)}
              </div>
            )}
            {view === 'carpetas' ? (
              <>
                <div className="out-sort">
                  <label htmlFor="outSort">Ordenar</label>
                  <select id="outSort" value={sortBy} onChange={(e) => changeSort(e.target.value)}>
                    <option value="reciente">Actividad reciente</option>
                    <option value="nombre">Nombre</option>
                    <option value="falta">Lo que falta pagar</option>
                  </select>
                </div>
                <div className="out-list">
                  {sorted.map((f) => {
                    const pr = progressOf(f, payments[f.id])
                    return (
                      <Link key={f.id} to={`/pagos/${f.id}`} className="out-item">
                        <div className="out-item-top">
                          <span className="out-item-name">{f.name}</span>
                          <span className={`out-item-head${pr.done ? ' is-done' : ''}`}>{pr.headline}</span>
                        </div>
                        <div className="out-item-meta">{[CATEGORY_LABEL[f.category || 'otro'], f.payee_name, MODE_LABELS[f.mode]].filter(Boolean).join(' · ')}</div>
                        {linked[f.id] && <span className="link-chip is-small"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" /><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" /></svg> Conectado</span>}
                        {pr.pct !== null && <div className="share-bar"><span style={{ width: `${pr.pct}%` }} /></div>}
                        <div className="out-item-detail">{pr.detail}</div>
                      </Link>
                    )
                  })}
                </div>
              </>
            ) : (
              <div className="out-payments out-bymonth">
                {allPays.length === 0 && <p className="field-hint">Todavía no hay comprobantes.</p>}
                {groupByMonth(allPays).map((g) => (
                  <section key={g.key} className="out-month">
                    <div className="out-month-head">
                      <span className="out-month-name">{g.label}</span>
                      <span className="out-month-sum">{sumLabel(g.items)}</span>
                    </div>
                    {[...g.items].sort((x, y) => (y.paid_on || '').localeCompare(x.paid_on || '')).map((p) => (
                      <Link key={p.id} to={`/pagos/${p.folder_id}`} className="out-pay out-pay-link">
                        <div className="out-pay-text">
                          <span className="out-pay-title">{folderName[p.folder_id]}</span>
                          <span className="out-pay-meta">{formatPaidOn(p.paid_on)}{p.reference ? ` · Ref. ${p.reference}` : ''}</span>
                        </div>
                        <span className="out-pay-amt">{money(p.amount, p.currency)}</span>
                      </Link>
                    ))}
                  </section>
                ))}
              </div>
            )}
          </>
        )
      })()}
    </>
  )
}
