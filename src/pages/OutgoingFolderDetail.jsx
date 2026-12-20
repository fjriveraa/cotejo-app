import { useEffect, useState } from 'react'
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
  const { folderId } = useParams()
  const navigate = useNavigate()
  const { membership } = useAuth()
  const dialog = useDialog()
  const showToast = useToast()
  const [folder, setFolder] = useState(null)
  const [payments, setPayments] = useState([])
  const [loading, setLoading] = useState(true)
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

  async function load() {
    const [f, p, li] = await Promise.all([
      supabase.from('outgoing_folders').select('*').eq('id', folderId).maybeSingle(),
      supabase.from('outgoing_payments').select('*').eq('folder_id', folderId).order('paid_on', { ascending: true }).order('created_at', { ascending: true }),
      supabase.rpc('folder_link_info', { p_folder_id: folderId })
    ])
    setFolder(f.data || null)
    // Un pago que quien cobra descartó o no reconoció no cuenta en el avance.
    setPayments((p.data || []).filter((x) => !(x.origin === 'payee' && (x.link_status === 'discarded' || x.link_status === 'not_confirmed'))))
    setLinkInfo(li.data || null)
    setLoading(false)
  }

  useEffect(() => { load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [folderId])

  if (loading) return <div className="container"><SkeletonPaymentList rows={3} /></div>
  if (!folder) {
    return (
      <div className="container">
        <button type="button" className="back-link" onClick={() => navigate('/grupos?tipo=pagos')}>← Pagos</button>
        <p className="error-text">No encontramos esta carpeta.</p>
      </div>
    )
  }

  const pr = progressOf(folder, payments)
  const payee = linkInfo ? niceName(linkInfo.payee_name) : null
  const link = `${getCanonicalOrigin()}/p/${folder.share_token}`
  const shareText = [
    `Hola 👋 Te comparto los comprobantes de *${folder.name}*.`,
    folder.mode === 'cuotas' ? `${pr.headline} · ${pr.detail}` : folder.mode === 'mensual' ? pr.detail : `Pagado: ${sumLabel(payments)} · ${pr.detail}`,
    'Aquí los ves todos, con su imagen:'
  ].join('\n')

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

  async function savePayment(e) {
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
    if (error) { showToast('No se pudo guardar. Inténtalo de nuevo.', { tone: 'error' }); return }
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

  return (
    <div className="container">
      <button type="button" className="back-link" onClick={() => navigate('/grupos?tipo=pagos')}>← Pagos</button>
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
            <p className="share-sub">{linkInfo ? `Cada comprobante que agregues le llega solo a ${payee}. El enlace sirve para que otros vean el avance.` : 'Quien abre el enlace ve el avance y tus comprobantes. Si recibe pagos, puede conectarlo a su Cotejo.'}</p>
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
                  <span className={`out-month-sum${folder.mode === 'mensual' ? (g.items.length ? ' is-ok' : ' is-due') : ''}`}>
                    {folder.mode === 'mensual' ? (g.items.length ? `✓ ${sumLabel(g.items)}` : 'Falta') : sumLabel(g.items)}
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
          {folder.mode === 'cuotas' && folder.installments > payments.length && (
            <section className="out-month">
              <div className="out-month-head"><span className="out-month-name">Pendientes</span><span className="out-month-sum is-due">{folder.installments - payments.length} {folder.installments - payments.length === 1 ? 'pago' : 'pagos'}</span></div>
              {Array.from({ length: Math.min(folder.installments - payments.length, 12) }).map((_, k) => (
                <div key={`f${k}`} className="out-pay is-future">
                  <span className="out-thumb out-thumb-empty" aria-hidden="true" />
                  <div className="out-pay-text">
                    <span className="out-pay-title">Pago {payments.length + k + 1}{folder.installment_amount ? ` · ${money(folder.installment_amount, folder.currency)}` : ''}</span>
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
