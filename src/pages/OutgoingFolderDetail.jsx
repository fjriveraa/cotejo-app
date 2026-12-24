import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import QRCode from 'qrcode'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useDialog } from '../hooks/useDialog'
import { useToast } from '../hooks/useToast'
import { getCanonicalOrigin } from '../lib/appUrl'
import { MODE_LABELS, formatPaidOn, groupByMonth, money, progressOf, sumLabel } from '../lib/outgoing'
import { SkeletonPaymentList } from '../components/Skeleton'
import Spinner from '../components/Spinner'
import { displayName } from '../lib/names'
import { useStoredState } from '../hooks/useDraft'
import FolderPlanFields, { perPayment, planTotal } from '../components/FolderPlanFields'

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })

function Thumb({ path, onOpen }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let off = false
    if (path) supabase.storage.from('evidence').createSignedUrl(path, 600).then(({ data }) => { if (!off) setUrl(data?.signedUrl || null) })
    return () => { off = true }
  }, [path])
  if (!path) return <span className="out-thumb out-thumb-empty" aria-hidden="true">—</span>
  return (
    <button type="button" className="out-thumb" onClick={() => url && onOpen(url)} aria-label="Ver comprobante">
      {url ? <img src={url} alt="" /> : null}
    </button>
  )
}

const niceName = displayName

function LinkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" /><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
    </svg>
  )
}

// Estado del pago del otro lado: confirmado, esperando, no reconocido. Y quién lo subió.
function LinkStatus({ p, payee }) {
  if (!p.link_status) return null
  const pill = {
    confirmed: ['is-ok', `✓ Confirmado por ${payee}`],
    pending: ['is-wait', `Esperando a ${payee}`],
    not_confirmed: ['is-bad', `${payee} no lo reconoce`],
    discarded: ['is-off', 'Descartado']
  }[p.link_status]
  if (!pill) return null
  const who = p.origin === 'payee' ? `Lo registró ${payee}` : p.origin === 'both' ? 'Lo registraron los dos · se unió' : null
  return (
    <span className="link-status">
      <span className={`link-pill ${pill[0]}`}>{pill[1]}</span>
      {who && <span className="link-who">{who}</span>}
    </span>
  )
}

export default function OutgoingFolderDetail() {
  // Un solo envío a la vez (ver el envío más abajo).
  const sendingRef = useRef(false)
  const { folderId } = useParams()
  const navigate = useNavigate()
  const { membership } = useAuth()
  const dialog = useDialog()
  const showToast = useToast()
  const [folder, setFolder] = useState(null)
  const [payments, setPayments] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  // El pago a medio agregar se guarda en el teléfono (por si la app se cierra al cambiar de app).
  const [adding, setAdding] = useStoredState(`out:${folderId}:adding`, false)
  const [draft, setDraft] = useStoredState(`out:${folderId}:draft`, null) // { path, previewUrl, amount, paid_on, reference, note, status }
  useEffect(() => {
    if (!draft) return
    if (!draft.path) { setDraft(null); setAdding(false); return }
    const status = draft.status === 'uploading' || draft.status === 'reading' ? 'manual' : draft.status
    supabase.storage.from('evidence').createSignedUrl(draft.path, 900).then(({ data }) => {
      setDraft((d) => d && { ...d, status, previewUrl: data?.signedUrl && d.fileName && /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(d.path) ? data.signedUrl : null })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [saving, setSaving] = useState(false)
  const [viewUrl, setViewUrl] = useState(null)
  const [qr, setQr] = useState('')
  const [copied, setCopied] = useState(false)
  const [linkInfo, setLinkInfo] = useState(null)
  const [editing, setEditing] = useState(false)

  async function load() {
    setLoadError(false)
    const [f, p, li] = await Promise.all([
      supabase.from('outgoing_folders').select('*').eq('id', folderId).maybeSingle(),
      supabase.from('outgoing_payments').select('*').eq('folder_id', folderId).order('paid_on', { ascending: true }).order('created_at', { ascending: true }),
      supabase.rpc('folder_link_info', { p_folder_id: folderId })
    ])
    // Un fallo de conexión no se muestra como carpeta vacía o inexistente.
    if (f.error || p.error) { setLoadError(true); setLoading(false); return }
    setFolder(f.data || null)
    // Un pago que quien cobra descartó o no reconoció no cuenta en el avance.
    setPayments((p.data || []).filter((x) => !(x.origin === 'payee' && (x.link_status === 'discarded' || x.link_status === 'not_confirmed'))))
    setLinkInfo(li.data || null)
    setLoading(false)
  }

  useEffect(() => { load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [folderId])

  if (loading) return <div className="container"><SkeletonPaymentList rows={3} /></div>
  if (loadError) {
    return (
      <div className="container">
        <button type="button" className="back-link" onClick={() => navigate('/grupos?tipo=pagos')}>← Salidas</button>
        <p className="error-text">No se pudo cargar la carpeta. Tus comprobantes siguen guardados; revisa tu conexión.</p>
        <button type="button" className="btn btn-secondary" onClick={() => { setLoading(true); load() }}>Reintentar</button>
      </div>
    )
  }
  if (!folder) {
    return (
      <div className="container">
        <button type="button" className="back-link" onClick={() => navigate('/grupos?tipo=pagos')}>← Salidas</button>
        <p className="error-text">No encontramos esta carpeta.</p>
      </div>
    )
  }

  const pr = progressOf(folder, payments)
  const payee = linkInfo ? niceName(linkInfo.payee_name) : null
  const link = `${getCanonicalOrigin()}/p/${folder.share_token}`
  // El mensaje no lleva montos: el enlace se actualiza solo y una cifra fija
  // en el chat queda vieja apenas se registra otro pago.
  const shareText = [
    `Hola 👋 Este es el enlace de mis comprobantes de *${folder.name}*.`,
    'Se actualiza solo cada vez que registro un pago: ábrelo cuando quieras para ver el avance al día, con la imagen de cada comprobante.'].join('\n')

  async function pickFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : ''
    const nextIndex = payments.length
    setDraft({ path: null, previewUrl, fileName: file.name, amount: folder.installment_amount ? String(folder.installment_amount) : '', paid_on: today(), reference: '', note: '', status: 'uploading', index: nextIndex })
    setAdding(true)
    try {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
      const path = `${membership.organization_id}/out/${crypto.randomUUID()}.${ext}`
      const { error: upErr } = await supabase.storage.from('evidence').upload(path, file, { upsert: false })
      if (upErr) throw upErr
      setDraft((d) => d && { ...d, path, status: file.type.startsWith('image/') ? 'reading' : 'manual' })
      if (!file.type.startsWith('image/')) return
      const { data } = await supabase.functions.invoke('analyze-payment-evidence', { body: { path } })
      const x = data?.extraction
      setDraft((d) => d && {
        ...d,
        extraction: x || null,
        amount: x?.amount != null ? String(x.amount) : d.amount,
        paid_on: x?.transaction_date && /^\d{4}-\d{2}-\d{2}$/.test(x.transaction_date) ? x.transaction_date : d.paid_on,
        reference: x?.reference_raw || d.reference,
        status: x ? 'read' : 'manual'
      })
    } catch {
      setDraft((d) => d && { ...d, status: d.path ? 'manual' : 'error' })
    }
  }

  // Un solo envío a la vez: dos toques rápidos (o con conexión lenta) no
  // guardan el pago dos veces. El estado de React tarda un momento en
  // desactivar el botón; esta marca es inmediata.
  async function savePayment(e) {
    e?.preventDefault?.()
    if (sendingRef.current) return
    sendingRef.current = true
    try { await savePaymentOnce(e) } finally { sendingRef.current = false }
  }

  async function savePaymentOnce(e) {
    e.preventDefault()
    if (!draft || !Number(draft.amount)) return
    setSaving(true)
    const { error } = await supabase.from('outgoing_payments').insert({
      folder_id: folder.id,
      organization_id: folder.organization_id,
      created_by: membership.id,
      amount: Number(draft.amount),
      currency: folder.currency,
      paid_on: draft.paid_on || today(),
      reference: draft.reference.trim() || null,
      note: draft.note.trim() || null,
      evidence_path: draft.path,
      extraction: draft.extraction || null
    })
    setSaving(false)
    // 23505: ese mismo comprobante ya quedó guardado en un intento anterior.
    if (error && error.code !== '23505') { showToast('No se pudo guardar. Inténtalo de nuevo.', { tone: 'error' }); return }
    if (draft.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(draft.previewUrl)
    setDraft(null)
    setAdding(false)
    await load()
    try { navigator.vibrate?.(12) } catch { /* sin vibración */ }
    showToast('Comprobante agregado', { tone: 'success' })
  }

  async function removePayment(p) {
    const ok = await dialog.confirm({ title: '¿Quitar este comprobante?', detail: `${money(p.amount, p.currency)} · ${formatPaidOn(p.paid_on)}`, message: 'Deja de contar en el avance de la carpeta.', confirmLabel: 'Quitar', danger: true })
    if (!ok) return
    const { error } = await supabase.from('outgoing_payments').delete().eq('id', p.id)
    if (error) { showToast('No se pudo quitar.', { tone: 'error' }); return }
    if (p.evidence_path) supabase.storage.from('evidence').remove([p.evidence_path]).catch(() => {})
    load()
  }

  async function disconnect() {
    const ok = await dialog.confirm({ title: `¿Desconectar de ${payee}?`, message: 'Los pagos nuevos ya no le llegarán solos. Lo que ya se registró queda en las dos cuentas.', confirmLabel: 'Desconectar', danger: true })
    if (!ok) return
    const { error } = await supabase.rpc('disconnect_payment_link', { p_link_id: linkInfo.link_id })
    if (error) { showToast('No se pudo desconectar.', { tone: 'error' }); return }
    showToast('Carpeta desconectada', { tone: 'success' })
    load()
  }

  async function archive() {
    const ok = await dialog.confirm({ title: '¿Archivar esta carpeta?', message: 'Sale de tu lista y el enlace deja de funcionar. Los comprobantes no se borran.', confirmLabel: 'Archivar', danger: true })
    if (!ok) return
    await supabase.from('outgoing_folders').update({ archived: true, updated_at: new Date().toISOString() }).eq('id', folder.id)
    navigate('/grupos?tipo=pagos')
  }

  function copy() {
    navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })
  }
  function whatsapp() {
    let digits = String(folder.payee_phone || '').replace(/\D/g, '')
    if (digits.length === 8) digits = `504${digits}`
    window.open(`https://wa.me/${digits.length >= 10 ? digits : ''}?text=${encodeURIComponent(`${shareText}\n${link}`)}`, '_blank', 'noopener')
  }
  async function showQr() {
    setQr(await QRCode.toDataURL(link, { width: 560, margin: 1, color: { dark: '#173D2E', light: '#FFFFFF' } }).catch(() => ''))
  }

  const nextLabel = folder.mode === 'cuotas' && folder.installments ? `Pago ${Math.min(payments.length + 1, folder.installments)} de ${folder.installments}` : 'Nuevo comprobante'
  const complete = folder.mode === 'cuotas' && pr.done
  // Cuántos pagos faltan y de cuánto cada uno, según lo que realmente falta.
  const pendingCount = folder.mode !== 'cuotas' || !folder.installments || pr.done ? 0 : Math.max(folder.installments - payments.length, pr.left ? 1 : 0)
  const pendingEach = pendingCount && pr.left ? pr.left / pendingCount : (pendingCount ? Number(folder.installment_amount) || 0 : 0)

  return (
    <div className="container">
      <div className="out-topbar">
        <button type="button" className="back-link" onClick={() => navigate('/grupos?tipo=pagos')}>← Salidas</button>
        <button type="button" className="out-edit-btn" onClick={() => setEditing(true)} aria-label="Editar carpeta">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
          Editar
        </button>
      </div>
      <h2 style={{ marginTop: 0, marginBottom: 4 }}>{folder.name}</h2>
      <p className="out-sub">{[folder.payee_name && `A ${folder.payee_name}`, MODE_LABELS[folder.mode]].filter(Boolean).join(' · ')}</p>
      {linkInfo && (
        <span className="link-chip"><LinkIcon /> Conectado con {payee}</span>
      )}

      <div className="share-hero">
        <div className="share-progress">
          <div className="share-progress-top">
            <span><strong>{pr.headline}</strong></span>
            {pr.pct !== null && <span>{Math.round(pr.pct)}%</span>}
          </div>
          {pr.pct !== null && <div className="share-bar"><span style={{ width: `${pr.pct}%` }} /></div>}
          <div className="out-detail">{pr.detail}</div>
        </div>
        {!complete && (
          <label htmlFor="outFile" className="btn btn-primary share-btn out-add">+ Agregar comprobante</label>
        )}
        <input id="outFile" className="visually-hidden" type="file" accept="image/*,application/pdf" onChange={pickFile} />
        {payments.length > 0 && (
          <>
            <div className="share-title" style={{ marginTop: 16 }}>Enviar la carpeta</div>
            <p className="share-sub">{linkInfo ? `Cada comprobante que agregues le llega solo a ${payee}. El enlace se actualiza solo y sirve para que otros vean el avance.` : 'Envíalo una sola vez: el enlace se actualiza solo con cada pago que agregues. Si quien lo recibe cobra, puede conectarlo a su Cotejo.'}</p>
            <div className="share-actions">
              <button type="button" className="btn btn-primary share-btn share-btn-main" onClick={whatsapp}>Enviar por WhatsApp</button>
              <button type="button" className="btn btn-secondary share-btn" onClick={copy}>{copied ? '✓ Copiado' : 'Copiar enlace'}</button>
              <button type="button" className="btn btn-secondary share-btn" onClick={showQr}>Mostrar QR</button>
            </div>
          </>
        )}
      </div>

      {adding && draft && (
        <form className="card out-draft" onSubmit={savePayment}>
          <div className={`capture-strip is-${draft.status === 'read' ? 'done' : draft.status === 'error' ? 'error' : 'idle'}`}>
            {draft.previewUrl ? <img src={draft.previewUrl} alt="" className="capture-thumb" /> : <span className="capture-thumb capture-thumb-empty" aria-hidden="true">PDF</span>}
            <div className="capture-strip-text">
              <span className="capture-strip-title">{nextLabel}</span>
              <span className="capture-strip-status">
                {(draft.status === 'uploading' || draft.status === 'reading') && <Spinner />}
                {draft.status === 'uploading' && 'Subiendo...'}
                {draft.status === 'reading' && 'Leyendo el comprobante...'}
                {draft.status === 'read' && '✓ Datos detectados. Revísalos.'}
                {draft.status === 'manual' && 'Completa los datos a mano.'}
                {draft.status === 'error' && 'No se pudo subir. Inténtalo de nuevo.'}
              </span>
            </div>
          </div>
          <div className="out-row">
            <div className="field">
              <label htmlFor="dAmt">Monto</label>
              <input id="dAmt" type="number" inputMode="decimal" step="0.01" min="0.01" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} required />
            </div>
            <div className="field">
              <label htmlFor="dDate">Fecha del pago</label>
              <input id="dDate" type="date" value={draft.paid_on} max={today()} onChange={(e) => setDraft({ ...draft, paid_on: e.target.value })} required />
            </div>
          </div>
          <div className="field">
            <label htmlFor="dRef">Referencia (opcional)</label>
            <input id="dRef" value={draft.reference} onChange={(e) => setDraft({ ...draft, reference: e.target.value })} maxLength={120} />
          </div>
          <div className="out-form-actions">
            <button type="submit" className="btn btn-primary" disabled={saving || draft.status === 'uploading' || draft.status === 'error'}>{saving ? 'Guardando...' : 'Guardar'}</button>
            <button type="button" className="btn btn-secondary" onClick={() => { if (draft.path) supabase.storage.from('evidence').remove([draft.path]).catch(() => {}); setDraft(null); setAdding(false) }}>Cancelar</button>
          </div>
        </form>
      )}

      {payments.length > 0 ? (
        <div className="out-payments">
          {(() => {
            const order = new Map(payments.map((p, i) => [p.id, i]))
            const firstMonth = folder.mode === 'mensual'
              ? [String(folder.created_at || '').slice(0, 7), ...payments.map((p) => (p.paid_on || '').slice(0, 7))].filter(Boolean).sort()[0]
              : null
            const months = groupByMonth(payments, { fillFrom: firstMonth, desc: folder.mode !== 'cuotas' })
            return months.map((g) => (
              <section key={g.key} className="out-month">
                <div className="out-month-head">
                  <span className="out-month-name">{g.label}</span>
                  <span className={`out-month-sum${folder.mode === 'mensual' ? (pr.monthCovered?.(g.key) ? ' is-ok' : ' is-due') : ''}`}>
                    {folder.mode === 'mensual'
                      ? (pr.monthCovered?.(g.key) ? `✓ ${sumLabel(g.items)}` : g.items.length ? `Incompleto · ${sumLabel(g.items)}` : 'Falta')
                      : sumLabel(g.items)}
                  </span>
                </div>
                {g.items.map((p) => (
                  <div key={p.id} className="out-pay">
                    <Thumb path={p.evidence_path} onOpen={setViewUrl} />
                    <div className="out-pay-text">
                      <span className="out-pay-title">{folder.mode === 'cuotas' ? `Pago ${order.get(p.id) + 1}` : formatPaidOn(p.paid_on)} · {money(p.amount, p.currency)}</span>
                      <span className="out-pay-meta">{folder.mode === 'cuotas' ? formatPaidOn(p.paid_on) : ''}{p.reference ? `${folder.mode === 'cuotas' ? ' · ' : ''}Ref. ${p.reference}` : ''}</span>
                      <LinkStatus p={p} payee={payee || 'quien cobra'} />
                    </div>
                    {p.origin !== 'payee' && <button type="button" className="link-btn out-pay-remove" onClick={() => removePayment(p)}>Quitar</button>}
                  </div>
                ))}
              </section>
            ))
          })()}
          {pendingCount > 0 && (
            <section className="out-month">
              <div className="out-month-head"><span className="out-month-name">Pendientes</span><span className="out-month-sum is-due">{pr.left ? `${money(pr.left, folder.currency)} · ` : ''}{pendingCount} {pendingCount === 1 ? 'pago' : 'pagos'}</span></div>
              {Array.from({ length: Math.min(pendingCount, 12) }).map((_, k) => (
                <div key={`f${k}`} className="out-pay is-future">
                  <span className="out-thumb out-thumb-empty" aria-hidden="true" />
                  <div className="out-pay-text">
                    <span className="out-pay-title">Pago {payments.length + k + 1}{pendingEach ? ` · ${money(pendingEach, folder.currency)}` : ''}</span>
                    <span className="out-pay-meta">Pendiente</span>
                  </div>
                </div>
              ))}
            </section>
          )}
        </div>
      ) : !adding && (
        <div className="empty-state-friendly">
          <div className="title">Agrega tu primer comprobante</div>
          <div className="subtitle">Sube la captura de la transferencia: Cotejo lee el monto y la fecha.</div>
        </div>
      )}

      <div className="out-foot-actions">
        {linkInfo && <button type="button" className="link-btn out-archive" onClick={disconnect}>Desconectar de {payee}</button>}
        <button type="button" className="link-btn out-archive" onClick={archive}>Archivar carpeta</button>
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
      {editing && <EditFolderSheet hasPayments={payments.length > 0} folder={folder} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load() }} />}
      {qr && (
        <div className="sheet-backdrop" onClick={() => setQr('')}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" aria-hidden="true" />
            <h3 className="sheet-title">{folder.name}</h3>
            <p className="sheet-sub">Que lo escaneen con la cámara para ver tus comprobantes.</p>
            <div className="qr-box"><img src={qr} alt="Código QR de la carpeta" /></div>
            <button type="button" className="btn btn-secondary sheet-cancel" onClick={() => setQr('')}>Listo</button>
          </div>
        </div>
      )}
    </div>
  )
}

function EditFolderSheet({ folder, hasPayments, onClose, onSaved }) {
  const showToast = useToast()
  const [form, setForm] = useState({
    name: folder.name || '',
    payee_name: folder.payee_name || '',
    payee_phone: folder.payee_phone || '',
    mode: folder.mode,
    installments: folder.installments ? String(folder.installments) : '4',
    // Si el plan se definió por total, se edita por total (así no se pierden centavos).
    installment_amount: folder.plan_total != null && folder.mode === 'cuotas' ? String(Number(folder.plan_total))
      : folder.installment_amount ? String(Number(folder.installment_amount)) : '',
    amount_kind: folder.plan_total != null && folder.mode === 'cuotas' ? 'total' : 'cada',
    currency: folder.currency || 'HNL'
  })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function save(e) {
    e.preventDefault()
    if (!form.name.trim()) return
    setBusy(true)
    const { error } = await supabase.from('outgoing_folders').update({
      name: form.name.trim(),
      payee_name: form.payee_name.trim() || null,
      payee_phone: form.payee_phone.trim() || null,
      mode: form.mode,
      installments: form.mode === 'cuotas' ? Number(form.installments) || null : null,
      installment_amount: form.mode !== 'libre' ? perPayment(form) : null,
      plan_total: planTotal(form),
      // Con pagos guardados la moneda queda fija: cambiarla reinterpretaría el historial.
      ...(hasPayments ? {} : { currency: form.currency }),
      updated_at: new Date().toISOString()
    }).eq('id', folder.id)
    setBusy(false)
    if (error) { showToast('No se pudo guardar. Inténtalo de nuevo.', { tone: 'error' }); return }
    showToast('Carpeta actualizada', { tone: 'success' })
    onSaved()
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form className="sheet" role="dialog" aria-modal="true" aria-labelledby="fold-edit-title" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="sheet-grip" aria-hidden="true" />
        <h3 id="fold-edit-title" className="sheet-title">Editar carpeta</h3>
        <div className="field">
          <label htmlFor="efName">¿Qué estás pagando?</label>
          <input id="efName" value={form.name} onChange={set('name')} maxLength={80} required />
        </div>
        <div className="field">
          <label htmlFor="efPayee">¿A quién le pagas? (opcional)</label>
          <input id="efPayee" value={form.payee_name} onChange={set('payee_name')} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="efPhone">WhatsApp de esa persona (opcional)</label>
          <input id="efPhone" type="tel" inputMode="tel" value={form.payee_phone} onChange={set('payee_phone')} maxLength={20} />
        </div>
        <div className="field">
          <label>¿Cómo pagas?</label>
          <div className="out-modes" role="radiogroup">
            {[['cuotas', 'En cuotas', 'Ej. 4 pagos'], ['mensual', 'Cada mes', 'Renta, servicio'], ['libre', 'Libre', 'Sin número fijo']].map(([v, t, h]) => (
              <button key={v} type="button" role="radio" aria-checked={form.mode === v} className={`out-mode${form.mode === v ? ' active' : ''}`} onClick={() => setForm((f) => ({ ...f, mode: v }))}>
                <strong>{t}</strong><small>{h}</small>
              </button>
            ))}
          </div>
        </div>
        <FolderPlanFields form={form} setForm={setForm} idPrefix="ef" />
        <div className="field">
          <label htmlFor="efCur">Moneda</label>
          <select id="efCur" value={form.currency} onChange={set('currency')} disabled={hasPayments}>
            <option value="HNL">Lempiras (L)</option>
            <option value="USD">Dólares (US$)</option>
          </select>
          {hasPayments && <small className="field-hint">La moneda no se cambia porque ya hay pagos guardados en esta carpeta.</small>}
        </div>
        <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>{busy ? 'Guardando...' : 'Guardar'}</button>
        <button type="button" className="btn btn-secondary sheet-cancel" onClick={onClose}>Cancelar</button>
      </form>
    </div>
  )
}
