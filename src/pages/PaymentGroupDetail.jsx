import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import * as XLSX from 'xlsx'
import { supabase } from '../lib/supabase'
import { getCanonicalOrigin } from '../lib/appUrl'
import { groupImageUrl, compressImage, MAX_GROUP_IMAGES } from '../lib/groupImages'
import { fetchGroupReport, reportToPng, reportToPdf, reportToXlsx, reportFilename, saveOrShareFile } from '../lib/groupReport'
import { SkeletonPaymentList } from '../components/Skeleton'
import Loading from '../components/Loading'
import QRCode from 'qrcode'
import { useDialog } from '../hooks/useDialog'
import { installmentState, dateLabel } from '../lib/installments'
import { MemberEditSheet, BillingCard, reminderText } from '../components/GroupExtras'
import { displayName } from '../lib/names'
import { useStoredState, clearStored } from '../hooks/useDraft'
import { money, sumByCurrencyLabel } from '../lib/settlement'
import { hnMonthKey } from '../lib/dates'
import { userMessage } from '../lib/friendlyErrors'

// Personas conectadas con la carpeta de pagos de quien paga: member_id → { link_id, payer_name }.
const LinksCtx = createContext({})
function LinkedMark({ id }) {
  const l = useContext(LinksCtx)[id]
  if (!l) return null
  return (
    <span className="link-mark" title={`Conectado con el grupo de ${displayName(l.payer_name)}`} aria-label="Conectado">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" /><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" /></svg>
    </span>
  )
}

// Palabras que ayudan a reconocer qué columna es cuál en un Excel/CSV con
// encabezados. Si no se reconoce ninguna, se asume el mismo orden que ya
// usa el pegado manual: nombre, identificador, monto.
const NAME_HEADER_RE = /nombre|name/i
const IDENTIFIER_HEADER_RE = /identificador|depto|apart|unidad|local|salon|salón|grado|equipo|casa|lote/i
const AMOUNT_HEADER_RE = /monto|renta|cuota|amount|pago|esperado/i

// Convierte filas ya parseadas (de Excel/CSV o de la lectura por IA de una
// imagen) al mismo formato de texto "nombre, identificador, monto" que ya
// usa el textarea de pegado manual -- así el admin revisa/corrige todo en
// un solo lugar antes de confirmar la importación, sin importar de dónde
// vino cada fila.
const EMAIL_TOKEN_RE = /^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/

function rowsToText(rows) {
  return rows
    .map((r) => {
      if (r.email) return `${rowsToText([{ ...r, email: null }])}, ${r.email}`
      // El monto solo se puede poner en la 3ra posición, así que si hay monto pero no
      // identificador, se deja ese hueco vacío en vez de correr el monto a la 2da posición.
      if (r.amount != null) return `${r.name}, ${r.identifier || ''}, ${r.amount}`
      if (r.identifier) return `${r.name}, ${r.identifier}`
      return r.name
    })
    .join('\n')
}

function parseSpreadsheetFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'))
    reader.onload = () => {
      try {
        const data = new Uint8Array(reader.result)
        const wb = XLSX.read(data, { type: 'array' })
        const sheet = wb.Sheets[wb.SheetNames[0]]
        const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
        if (grid.length === 0) return resolve([])

        // ¿La primera fila es un encabezado reconocible, o ya es una persona?
        const firstRow = grid[0].map((c) => String(c || ''))
        let nameIdx = firstRow.findIndex((c) => NAME_HEADER_RE.test(c))
        let idIdx = firstRow.findIndex((c) => IDENTIFIER_HEADER_RE.test(c))
        let amountIdx = firstRow.findIndex((c) => AMOUNT_HEADER_RE.test(c))
        const emailIdx = firstRow.findIndex((c) => /correo|e-?mail/i.test(c))
        const hasHeader = nameIdx !== -1
        const dataRows = hasHeader ? grid.slice(1) : grid
        if (!hasHeader) { nameIdx = 0; idIdx = 1; amountIdx = 2 }

        const rows = dataRows
          .map((r) => {
            const name = String(r[nameIdx] ?? '').trim()
            if (!name) return null
            const identifier = idIdx !== -1 ? String(r[idIdx] ?? '').trim() : ''
            const rawAmount = amountIdx !== -1 ? r[amountIdx] : ''
            const amount = rawAmount !== '' && Number.isFinite(Number(rawAmount)) ? Number(rawAmount) : null
            // El correo se toma de su columna o de cualquier celda que lo parezca.
            const emailCell = emailIdx !== -1 ? String(r[emailIdx] ?? '').trim() : String(r.find((c) => EMAIL_TOKEN_RE.test(String(c).trim())) ?? '').trim()
            const email = EMAIL_TOKEN_RE.test(emailCell) ? emailCell.toLowerCase() : null
            return { name, identifier: identifier || null, amount, email }
          })
          .filter(Boolean)
        resolve(rows)
      } catch (err) {
        reject(err)
      }
    }
    reader.readAsArrayBuffer(file)
  })
}

const MONTH_NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

// "2026-09" -> "septiembre 2026"
function formatPeriodLabel(period) {
  if (!period) return period
  const [year, month] = period.split('-')
  const name = MONTH_NAMES[Number(month) - 1]
  return name ? `${name} ${year}` : period
}

// Racha de pagos de una persona -- mismo lenguaje visual que las bolitas W/D/L de "forma
// reciente" en FiguSwitch: de un vistazo se ve el patrón (quién falla seguido) sin tener que
// abrir el historial mes por mes. Verde = pagó, rojo = no pagó, gris = todavía no estaba en
// el grupo ese mes (nunca se marca como "no pagó" a alguien que ni existía).
function PaymentStreak({ history }) {
  if (!history || history.length <= 1) return null
  return (
    <div style={{ display: 'flex', gap: 3, marginTop: 4 }} title="Racha de pagos, mes a mes (más reciente a la derecha)">
      {history.map((h) => (
        <span
          key={h.period}
          title={`${formatPeriodLabel(h.period)}${h.paid === null ? ': todavía no estaba en el grupo' : h.paid ? ': pagó' : h.review ? ': en revisión' : ': no pagó'}`}
          style={{
            width: 12,
            height: 12,
            borderRadius: '50%',
            display: 'inline-block',
            background: h.paid === null ? '#e5e7eb' : h.paid ? '#306950' : h.review ? 'var(--amber)' : 'var(--rust-text)'
          }}
        />
      ))}
    </div>
  )
}

// Sección de un mes anterior en el historial -- colapsada por defecto si ya se completó
// (todos pagaron), abierta si a alguien le falta, igual que las fases del mundial en
// FiguSwitch (una fase se colapsa sola solo cuando ya se jugó completa). La lista de
// integrantes de ese mes se carga solo al abrir la sección, no de una vez con todo lo demás.
function MonthHistorySection({ groupId, period, paidCount, totalCount, defaultOpen, groupDefault }) {
  const [open, setOpen] = useState(defaultOpen)
  const [members, setMembers] = useState(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)

  // Si la consulta falla no se guarda una lista vacía: eso hacía parecer que
  // nadie pagó ese mes y además ya no se volvía a intentar.
  async function fetchMembers() {
    setLoading(true)
    setLoadError(false)
    const { data, error } = await supabase.rpc('list_payment_group_members', { p_group_id: groupId, p_period: period })
    setLoading(false)
    if (error) { setLoadError(true); return }
    setMembers(data || [])
  }

  async function toggle() {
    const next = !open
    setOpen(next)
    if (next && members === null && !loading) fetchMembers()
  }

  const complete = totalCount > 0 && paidCount >= totalCount

  return (
    <div style={{ marginBottom: 8, background: 'var(--card)', border: `1px solid ${complete ? 'var(--border)' : '#f3c9c9'}`, borderRadius: 12, overflow: 'hidden' }}>
      <button
        type="button"
        onClick={toggle}
        style={{ width: '100%', padding: '10px 14px', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left' }}
      >
        <span style={{ flex: 1, fontSize: 13, fontWeight: 700, textTransform: 'capitalize' }}>{formatPeriodLabel(period)}</span>
        <span style={{ fontSize: 12, opacity: 0.65 }}>{paidCount}/{totalCount} pagaron</span>
        <span style={{ fontSize: 11, opacity: 0.5 }}>{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div style={{ padding: '0 14px 12px' }}>
          {loading && <Loading label="Cargando" small />}
          {loadError && !loading && (
            <p style={{ fontSize: 12, margin: '4px 0' }}>
              <span className="error-text">No se pudo cargar este mes.</span>{' '}
              <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '4px 10px', marginLeft: 4 }} onClick={fetchMembers}>Reintentar</button>
            </p>
          )}
          {members && members.length === 0 && <p style={{ fontSize: 12, opacity: 0.6 }}>Nadie en la lista ese mes.</p>}
          {members && members.map((m) => (
            <div key={m.member_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '6px 0', borderTop: '1px solid var(--border)' }}>
              <span style={{ fontSize: 13 }}>{m.display_name}{m.identifier ? ` · ${m.identifier}` : ''}</span>
              <span style={{ fontSize: 12, opacity: 0.7 }}>
                {m.pay_state === 'paid' ? `✓ ${stateLine(m, groupDefault)}` : m.pay_state === 'missing' ? '✗ No pagó' : stateLine(m, groupDefault)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ViewEvidence({ path }) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  async function open() {
    setLoading(true)
    setError(null)
    const { data, error: fetchError } = await supabase.storage.from('guest-evidence').createSignedUrl(path, 300)
    setLoading(false)
    if (fetchError || !data?.signedUrl) {
      setError('No se pudo abrir. Intenta de nuevo.')
      return
    }
    window.open(data.signedUrl, '_blank', 'noopener')
  }

  if (!path) return null
  return (
    <span>
      <button type="button" className="btn btn-secondary" onClick={open} disabled={loading} style={{ fontSize: 12, padding: '4px 10px' }}>
        {loading ? 'Abriendo...' : 'Ver comprobante'}
      </button>
      {error && <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--rust-text)' }}>{error}</span>}
    </span>
  )
}

function CopyLink({ link, big = false }) {
  const [copied, setCopied] = useState(false)
  function copy() {
    navigator.clipboard?.writeText(link).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }
  return (
    <button type="button" className={`btn btn-secondary${big ? ' share-btn' : ''}`} onClick={copy} style={big ? undefined : { fontSize: 12, padding: '4px 10px' }}>
      {copied ? '✓ Copiado' : big ? 'Copiar enlace' : 'Copiar link'}
    </button>
  )
}

// QR del enlace, para cobrar en persona: el cliente lo escanea con la cámara.
function QrSheet({ link, title, onClose }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    QRCode.toDataURL(link, { width: 560, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#173D2E', light: '#FFFFFF' } }).then(setSrc).catch(() => setSrc(''))
  }, [link])
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="qr-title" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" aria-hidden="true" />
        <h3 id="qr-title" className="sheet-title">{title}</h3>
        <p className="sheet-sub">Pide que lo escaneen con la cámara del teléfono.</p>
        <div className="qr-box">{src ? <img src={src} alt="Código QR del enlace" /> : null}</div>
        <button type="button" className="btn btn-secondary sheet-cancel" onClick={onClose}>Listo</button>
      </div>
    </div>
  )
}

// Abre WhatsApp con el mensaje y el enlace listos. Si se pasa un teléfono, va directo a esa persona.
function WhatsAppShare({ link, text, phone, label = 'WhatsApp', big = false }) {
  function send() {
    let digits = String(phone || '').replace(/\D/g, '')
    if (digits.length === 8) digits = `504${digits}`
    const to = digits.length >= 10 ? digits : ''
    const sep = String(text).includes('\n') ? '\n\n' : '\n'
    window.open(`https://wa.me/${to}?text=${encodeURIComponent(`${text}${sep}${link}`)}`, '_blank', 'noopener')
  }
  return (
    big ? (
      <button type="button" className="btn btn-primary share-btn share-btn-main" onClick={send}>{label}</button>
    ) : (
    <button type="button" className="btn btn-secondary" onClick={send} style={{ fontSize: 12, padding: '4px 10px', color: 'var(--teal-text)', borderColor: 'rgba(27,127,75,0.5)' }}>
      {label}
    </button>
    )
  )
}

// Estado de una persona, en palabras claras. Las cifras siguen las reglas de
// src/lib/settlement.js: "pagado" solo cuando lo confirmado cubre lo esperado,
// y lo que llega en otra moneda se muestra aparte, sin sumarlo.
function stateLine(m, groupDefault = null) {
  const cur = m.currency || m.paid_currency || 'HNL'
  const exp = m.required_amount ?? m.expected_amount ?? groupDefault
  const qty = m.paid_quantity > 1 ? ` · ×${m.paid_quantity}` : ''
  const other = m.other_currency && Object.keys(m.other_currency).length ? ` · además ${sumByCurrencyLabel(m.other_currency)} en otra moneda` : ''
  let line
  if (m.pay_state === 'paid') line = `${money(m.confirmed_amount, cur)}${qty} · ${m.entry_method === 'manual' ? 'Registrado a mano' : 'Confirmado'}`
  else if (m.pay_state === 'review') line = `${money(m.review_amount, cur)} en revisión${Number(m.confirmed_amount) > 0 ? ` · ${money(m.confirmed_amount, cur)} confirmado` : ''}${exp ? ` de ${money(exp, cur)}` : ''}`
  else if (m.pay_state === 'partial') line = `Abonó ${money(m.confirmed_amount, cur)}${exp ? ` de ${money(exp, cur)} · falta ${money(Math.max(0, exp - m.confirmed_amount), cur)}` : ''}`
  else line = exp ? `Esperado: ${money(exp, cur)}` : 'Sin monto esperado'
  return line + other
}

function lastMonths(n = 6) {
  const out = []
  for (let i = -1; i < n; i++) out.push(hnMonthKey(-i))
  return out
}

function currentMonthKey() {
  return hnMonthKey(0)
}

// Mover el último pago de una persona a otro mes (por si lo mandó en el mes equivocado).
function MovePeriod({ submissionId, period, onMoved }) {
  const [busy, setBusy] = useState(false)
  if (!submissionId) return null
  async function change(e) {
    const next = e.target.value
    if (!next || next === period) return
    setBusy(true)
    const { error } = await supabase.rpc('set_guest_submission_period', { p_submission_id: submissionId, p_period: next })
    setBusy(false)
    if (!error) onMoved()
  }
  return (
    <select className="move-period" value={period} disabled={busy} onChange={change} aria-label="Mes al que corresponde este pago">
      {lastMonths(11).map((k) => <option key={k} value={k}>{formatPeriodLabel(k)}</option>)}
    </select>
  )
}

function AddMemberForm({ groupId, onAdded }) {
  // Un solo envío a la vez (ver el envío más abajo).
  const sendingRef = useRef(false)
  const dk = `grp:${groupId}:add`
  const [open, setOpen] = useStoredState(`${dk}:open`, false)
  const [displayName, setDisplayName] = useStoredState(`${dk}:name`, '')
  const [identifier, setIdentifier] = useStoredState(`${dk}:id`, '')
  const [expectedAmount, setExpectedAmount] = useStoredState(`${dk}:amount`, '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  // Un solo envío a la vez (dos toques rápidos no lo guardan dos veces).
  async function submit(e) {
    e?.preventDefault?.()
    if (sendingRef.current) return
    sendingRef.current = true
    try { await submitOnce(e) } finally { sendingRef.current = false }
  }

  async function submitOnce(e) {
    e.preventDefault()
    if (!displayName.trim()) return
    setBusy(true)
    setError(null)
    const { error } = await supabase.rpc('add_payment_group_member', {
      p_group_id: groupId,
      p_display_name: displayName.trim(),
      p_identifier: identifier.trim() || null,
      p_expected_amount: expectedAmount ? Number(expectedAmount) : null
    })
    setBusy(false)
    if (error) {
      setError(userMessage(error))
      return
    }
    setDisplayName('')
    setIdentifier('')
    setExpectedAmount('')
    setOpen(false)
    onAdded()
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
        + Agregar persona
      </button>
    )
  }

  return (
    <div className="card" style={{ maxWidth: 420, marginBottom: 16 }}>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="displayName">Nombre</label>
          <input id="displayName" type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="identifier">Identificador (opcional — ej. "Local 4", "Depto 2B")</label>
          <input id="identifier" type="text" value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="expectedAmount">Monto esperado (opcional)</label>
          <input id="expectedAmount" type="number" step="0.01" min="0" value={expectedAmount} onChange={(e) => setExpectedAmount(e.target.value)} />
        </div>
        {error && <p className="error-text">{error}</p>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Agregando...' : 'Agregar'}</button>
          <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>Cancelar</button>
        </div>
      </form>
    </div>
  )
}

// Importa varias personas de un pegado tipo CSV (una por línea:
// nombre,identificador,monto), de un archivo Excel/CSV, o de una foto/
// captura de una lista (la IA la lee). Las tres vías terminan en el mismo
// textarea para que el admin revise y corrija antes de confirmar -- ni el
// parseo del Excel ni la lectura de la IA son perfectos, así que nunca se
// crea a nadie en la lista sin que alguien lo vea primero.
function ImportMembersForm({ groupId, organizationId, onImported }) {
  // Un solo envío a la vez (ver el envío más abajo).
  const sendingRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [fileStatus, setFileStatus] = useState(null) // mensaje de progreso/errores de la carga de archivo
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)

  async function handleFile(e) {
    const file = e.target.files?.[0]
    e.target.value = '' // permite volver a elegir el mismo archivo si hace falta reintentar
    if (!file) return
    setError(null)
    setResult(null)

    const isImage = file.type.startsWith('image/')
    const isSpreadsheet = /\.(xlsx|xls|csv)$/i.test(file.name)

    if (!isImage && !isSpreadsheet) {
      setFileStatus('Formato no reconocido. Sube una imagen, o un archivo .xlsx/.xls/.csv.')
      return
    }

    try {
      if (isSpreadsheet) {
        setFileStatus('Leyendo archivo...')
        const rows = await parseSpreadsheetFile(file)
        if (rows.length === 0) {
          setFileStatus('No se encontró ninguna fila con nombre en el archivo.')
          return
        }
        setText((prev) => (prev ? `${prev}\n${rowsToText(rows)}` : rowsToText(rows)))
        setFileStatus(`✓ ${rows.length} persona(s) leídas del archivo. Revisa la lista antes de importar.`)
        return
      }

      // Imagen: se sube primero a Storage (mismo patrón que el comprobante manual)
      // y la Edge Function la lee con IA con el usuario ya autenticado -- no es el
      // formulario público de invitado.
      setFileStatus('Subiendo imagen...')
      const ext = file.name.split('.').pop()
      const path = `${organizationId}/roster-${crypto.randomUUID()}.${ext}`
      const { error: uploadError } = await supabase.storage.from('guest-evidence').upload(path, file)
      if (uploadError) throw uploadError

      setFileStatus('Leyendo la lista con IA...')
      const { data: fnData, error: fnError } = await supabase.functions.invoke('extract-roster-list', { body: { path } })
      if (fnError) throw fnError
      if (fnData?.error) throw new Error(fnData.error)

      const rows = fnData?.members || []
      if (rows.length === 0) {
        setFileStatus('La IA no pudo leer nombres en esa imagen. Prueba con una foto más clara, o pega la lista a mano.')
        return
      }
      setText((prev) => (prev ? `${prev}\n${rowsToText(rows)}` : rowsToText(rows)))
      setFileStatus(`✓ ${rows.length} persona(s) leídas de la imagen. Revisa la lista antes de importar: la IA puede equivocarse en nombres poco claros.`)
    } catch (err) {
      console.error('Error importando archivo:', err)
      setFileStatus(userMessage(err, 'No se pudo leer el archivo. Prueba con otro, o pega la lista a mano.'))
    }
  }

  // Un solo envío a la vez (dos toques rápidos no lo guardan dos veces).
  async function submit(e) {
    e?.preventDefault?.()
    if (sendingRef.current) return
    sendingRef.current = true
    try { await submitOnce(e) } finally { sendingRef.current = false }
  }

  async function submitOnce(e) {
    e.preventDefault()
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length === 0) return
    setBusy(true)
    setError(null)
    setResult(null)
    let ok = 0
    let failed = 0
    for (const line of lines) {
      const parts = line.split(',').map((v) => v?.trim())
      const email = parts.find((v) => EMAIL_TOKEN_RE.test(v || ''))
      const [rawName, rawIdentifier, rawAmount] = parts.filter((v) => v !== email)
      if (!rawName) { failed += 1; continue }
      const amountNum = rawAmount && Number.isFinite(Number(rawAmount)) ? Number(rawAmount) : null
      const { data: added, error } = await supabase.rpc('add_payment_group_member', {
        p_group_id: groupId,
        p_display_name: rawName,
        p_identifier: rawIdentifier || null,
        p_expected_amount: amountNum
      })
      if (error) { failed += 1; continue }
      ok += 1
      const newId = (Array.isArray(added) ? added[0] : added)?.member_id
      if (email && newId) {
        await supabase.rpc('update_payment_group_member', {
          p_member_id: newId, p_display_name: rawName, p_identifier: rawIdentifier || null,
          p_email: email.toLowerCase(), p_expected_amount: amountNum
        })
      }
    }
    setBusy(false)
    setResult(`${ok} agregados${failed > 0 ? `, ${failed} con error` : ''}.`)
    setText('')
    setFileStatus(null)
    onImported()
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
        Importar lista
      </button>
    )
  }

  return (
    <div className="card" style={{ maxWidth: 480, marginBottom: 16 }}>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="importFile">O sube una foto de la lista, o un archivo Excel/CSV</label>
          <input id="importFile" type="file" accept="image/*,.xlsx,.xls,.csv" onChange={handleFile} />
          {fileStatus && <p style={{ fontSize: 12, marginTop: 4, color: fileStatus.startsWith('✓') ? '#306950' : 'inherit', opacity: fileStatus.startsWith('✓') ? 1 : 0.7 }}>{fileStatus}</p>}
        </div>
        <div className="field">
          <label htmlFor="importText">Una persona por línea: nombre, identificador, monto y correo (todo opcional menos el nombre)</label>
          <textarea
            id="importText"
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'Juan Pérez, Local 4, 1500, juan@gmail.com\nMaría Gómez, Local 5, 1500'}
            required
          />
        </div>
        {error && <p className="error-text">{error}</p>}
        {result && <p style={{ color: 'var(--teal-text)', fontSize: 13 }}>{result}</p>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Importando...' : 'Importar'}</button>
          <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>Cerrar</button>
        </div>
      </form>
    </div>
  )
}

function RegisterPaymentForm({ groupId, organizationId, member, onDone, onCancel, monthly, groupDefault }) {
  // Un solo envío a la vez (ver el envío más abajo).
  const sendingRef = useRef(false)
  const exp = member.expected_amount ?? groupDefault
  const owed = exp && Number(member.confirmed_amount) > 0 ? Math.max(0, Number(exp) - Number(member.confirmed_amount)) : exp
  // Lo escrito se guarda en el teléfono hasta guardar o cancelar.
  const dk = `grp:${groupId}:reg:${member.member_id}`
  const [amount, setAmount] = useStoredState(`${dk}:amount`, owed || '')
  const [period, setPeriod] = useStoredState(`${dk}:period`, currentMonthKey())
  const [currency, setCurrency] = useStoredState(`${dk}:currency`, 'HNL')
  const [transactionDate, setTransactionDate] = useStoredState(`${dk}:date`, '')
  const [notes, setNotes] = useStoredState(`${dk}:notes`, '')
  const [evidencePath, setEvidencePath] = useStoredState(`${dk}:path`, null)
  const [aiStatus, setAiStatus] = useStoredState(`${dk}:ai`, 'idle') // idle | uploading | analyzing | done | error
  const [fileHash, setFileHash] = useStoredState(`${dk}:hash`, null)
  useEffect(() => {
    if (aiStatus === 'uploading' || aiStatus === 'analyzing') setAiStatus(evidencePath ? 'error' : 'idle')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [aiMessage, setAiMessage] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  // Para cuando el inquilino/persona le manda la foto del comprobante por
  // WhatsApp u otro medio y quien administra el grupo prefiere subirla
  // directamente aquí, sin tener que ir al formulario público y salir de
  // esta pantalla. La IA intenta leerla igual que en el envío normal, para
  // no tener que copiar los datos a mano si ya se pueden leer solos.
  async function handleFileChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setAiStatus('uploading')
    setAiMessage('Subiendo comprobante...')
    try {
      const ext = file.name.split('.').pop()
      const path = `${organizationId}/manual-${crypto.randomUUID()}.${ext}`
      const { error: uploadError } = await supabase.storage.from('guest-evidence').upload(path, file)
      if (uploadError) throw uploadError
      setEvidencePath(path)
      // Huella del archivo, para detectar el mismo comprobante en otro pago.
      file.arrayBuffer().then((buf) => crypto.subtle.digest('SHA-256', buf))
        .then((d) => setFileHash(Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, '0')).join('')))
        .catch(() => setFileHash(null))

      if (!file.type.startsWith('image/')) {
        setAiStatus('done')
        setAiMessage('Comprobante adjunto. Completa el monto a mano.')
        return
      }

      setAiStatus('analyzing')
      setAiMessage('Leyendo comprobante con IA...')
      const { data: fnData, error: fnError } = await supabase.functions.invoke('analyze-guest-evidence', {
        body: { path, organization_id: organizationId }
      })
      if (fnError) throw fnError
      const extraction = fnData?.extraction
      if (extraction) {
        if (extraction.amount && !amount) setAmount(String(extraction.amount))
        if (extraction.transaction_date && !transactionDate) setTransactionDate(extraction.transaction_date)
        setAiStatus('done')
        setAiMessage('✓ Comprobante adjunto. Revisa los datos antes de guardar.')
      } else {
        setAiStatus('done')
        setAiMessage('Comprobante adjunto. No se pudieron leer los datos; complétalos a mano.')
      }
    } catch (err) {
      console.error('Error subiendo/leyendo comprobante:', err)
      setAiStatus('error')
      setAiMessage('No se pudo subir el comprobante. Puedes registrar el pago sin foto.')
    }
  }

  // Un solo envío a la vez (dos toques rápidos no lo guardan dos veces).
  async function submit(e) {
    e?.preventDefault?.()
    if (sendingRef.current) return
    sendingRef.current = true
    try { await submitOnce(e) } finally { sendingRef.current = false }
  }

  async function submitOnce(e) {
    e.preventDefault()
    if (!amount || Number(amount) <= 0) {
      setError('Ingresa un monto válido.')
      return
    }
    setBusy(true)
    setError(null)
    const { error } = await supabase.rpc('register_manual_group_payment', {
      p_group_id: groupId,
      p_member_id: member.member_id,
      p_amount: Number(amount),
      p_transaction_date: transactionDate || null,
      p_notes: notes.trim() || null,
      p_evidence_path: evidencePath,
      p_period: monthly ? period : null,
      p_currency: currency,
      p_file_hash: evidencePath ? fileHash : null
    })
    setBusy(false)
    if (error) {
      setError(userMessage(error))
      return
    }
    clearStored(`grp:${groupId}:reg`)
    onDone()
  }

  return (
    <div className="card" style={{ marginTop: 8, background: 'rgba(43, 100, 89, 0.05)' }}>
      <form onSubmit={submit}>
        <p style={{ fontSize: 13, marginTop: 0, fontWeight: 600 }}>Registrar entrada de {member.display_name}</p>
        <p style={{ fontSize: 12, opacity: 0.65, marginTop: -8, marginBottom: 12 }}>
          Para cuando tú tienes el comprobante (te lo mandó por WhatsApp, por ejemplo) o la persona pagó sin mandar
          nada (efectivo, o ya lo confirmaste por tu cuenta).
        </p>
        <div className="field">
          <label htmlFor="regFile">Foto del comprobante (opcional)</label>
          <input id="regFile" type="file" accept="image/*,application/pdf" onChange={handleFileChange} />
          {aiMessage && (
            <p style={{ fontSize: 12, marginTop: 4, color: aiStatus === 'error' ? '#A63A36' : aiStatus === 'done' ? '#306950' : 'inherit' }}>
              {(aiStatus === 'uploading' || aiStatus === 'analyzing') && '⏳ '}
              {aiMessage}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="regAmount">Monto</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <select aria-label="Moneda" value={currency} onChange={(e) => setCurrency(e.target.value)} style={{ flex: '0 0 84px' }}>
              <option value="HNL">L</option>
              <option value="USD">$</option>
            </select>
            <input id="regAmount" type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }} />
          </div>
        </div>
        {monthly && (
          <div className="field">
            <label htmlFor="regPeriod">Mes que paga</label>
            <select id="regPeriod" value={period} onChange={(e) => setPeriod(e.target.value)}>
              {lastMonths(11).map((k) => <option key={k} value={k}>{formatPeriodLabel(k)}</option>)}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="regDate">Fecha (opcional)</label>
          <input id="regDate" type="date" value={transactionDate} onChange={(e) => setTransactionDate(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="regNotes">Nota (opcional)</label>
          <input id="regNotes" type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ej. Pagó en efectivo" />
        </div>
        {error && <p className="error-text">{error}</p>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" className="btn btn-primary" disabled={busy || aiStatus === 'uploading' || aiStatus === 'analyzing'}>
            {busy ? 'Guardando...' : 'Registrar pago'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => { clearStored(`grp:${groupId}:reg`); onCancel() }}>Cancelar</button>
        </div>
      </form>
    </div>
  )
}

const INST_SECTIONS = [
  { key: 'late', title: 'Deben una cuota', hint: null },
  { key: 'review', title: 'En revisión', hint: 'Mandaron comprobante y falta confirmarlo.' },
  { key: 'ontrack', title: 'Al día', hint: null },
  { key: 'done', title: 'Terminaron', hint: null }
]

function InstallmentSections({ groups, canManage, group, groupId, registeringFor, setRegisteringFor, onChanged, remindLink, editBtn, missingConfig }) {
  const total = Object.values(groups).reduce((n, l) => n + l.length, 0)
  if (total === 0) return null
  return (
    <>
      {missingConfig && canManage && (
        <p className="inst-warn">Para contar las cuotas, pon el número de pagos y el monto de cada una en «Ajustes del grupo».</p>
      )}
      {INST_SECTIONS.map((sec) => groups[sec.key].length > 0 && (
        <div key={sec.key} style={{ marginBottom: 24 }}>
          <h3 style={{ fontSize: 15, marginBottom: 8 }}>{sec.title} ({groups[sec.key].length})</h3>
          {sec.hint && <p style={{ fontSize: 12.5, opacity: 0.65, margin: '-4px 0 10px' }}>{sec.hint}</p>}
          <div className="payment-list">
            {groups[sec.key].map(({ m, st }) => (
              <div key={m.member_id} className="payment-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="amount" style={{ fontSize: 15 }}>{m.display_name}{m.identifier ? ` · ${m.identifier}` : ''}<LinkedMark id={m.member_id} /></div>
                    <div className={`meta inst-state inst-${st.key}`}>{st.label}</div>
                  </div>
                  <div className="actions-row">
                    {!st.done && (
                      <WhatsAppShare link={remindLink(m)} phone={m.contact} label="Recordar"
                        text={reminderText({ group, member: m, inst: st })} />
                    )}
                    {m.evidence_path && <ViewEvidence path={m.evidence_path} />}
                    {!st.done && canManage && (
                      <button type="button" className="btn btn-primary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setRegisteringFor(m.member_id)}>Registrar pago</button>
                    )}
                    {st.done && <CopyLink link={remindLink(m)} />}
                    {editBtn(m)}
                  </div>
                </div>
                {st.n > 0 && (
                  <div className="inst-bars" style={{ gridTemplateColumns: `repeat(${st.n}, minmax(0, 1fr))` }} aria-label={st.label}>
                    {st.bars.map((b, i) => <span key={i} className={`inst-bar ${b}`} />)}
                  </div>
                )}
                {registeringFor === m.member_id && (
                  <RegisterPaymentForm
                    groupDefault={group?.default_expected_amount}
                    monthly={false}
                    groupId={groupId}
                    organizationId={group.organization_id}
                    member={{ ...m, confirmed_amount: 0 }}
                    onCancel={() => setRegisteringFor(null)}
                    onDone={() => { setRegisteringFor(null); onChanged() }}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  )
}

export default function PaymentGroupDetail() {
  const dialog = useDialog()
  const { groupId } = useParams()
  const navigate = useNavigate()
  const { membership } = useAuth()
  const canManage = ['propietario', 'admin'].includes(membership?.role)
  const [showQr, setShowQr] = useState(false)
  const [manageBusy, setManageBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [shareMsg, setShareMsg] = useState('')
  const [msgDraft, setMsgDraft] = useState('')
  const [msgBusy, setMsgBusy] = useState(false)
  const [msgInfo, setMsgInfo] = useState(null)
  const [qtyOn, setQtyOn] = useState(false)
  const [qtyLabel, setQtyLabel] = useState('')
  const [qtyMax, setQtyMax] = useState('10')
  const [qtyBusy, setQtyBusy] = useState(false)
  const [qtyInfo, setQtyInfo] = useState(null)
  const [editName, setEditName] = useState('')
  const [editAmount, setEditAmount] = useState('')
  const [editCur, setEditCur] = useState('HNL')
  const [group, setGroup] = useState(null)
  const [images, setImages] = useState([])
  const [kids, setKids] = useState([])
  const [orgGroups, setOrgGroups] = useState([])
  const [parentInfo, setParentInfo] = useState({ parent: null, label: '' })
  const [parentBusy, setParentBusy] = useState(false)
  const [parentMsg, setParentMsg] = useState(null)
  const [reportBusy, setReportBusy] = useState(null)
  const [reportError, setReportError] = useState(null)
  const [pkgOpen, setPkgOpen] = useState(false)
  const [pkgLabel, setPkgLabel] = useState('')
  const [pkgAmount, setPkgAmount] = useState('')
  const [pkgBusy, setPkgBusy] = useState(false)
  const [pkgError, setPkgError] = useState(null)
  const [imgBusy, setImgBusy] = useState(false)
  const [imgError, setImgError] = useState(null)
  const [members, setMembers] = useState([])
  const [periods, setPeriods] = useState([])
  const [memberHistory, setMemberHistory] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [registeringFor, setRegisteringFor] = useStoredState(`grp:${groupId}:regFor`, null)
  const [billing, setBilling] = useState(null)
  const [contacts, setContacts] = useState({})
  const [editingMember, setEditingMember] = useState(null)
  const [links, setLinks] = useState({})

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId])

  async function load() {
    setLoading(true)
    setError(null)
    const [
      { data: groupData, error: groupError },
      { data: memberData, error: memberError },
      { data: periodData, error: periodError },
      { data: historyData, error: historyError }
    ] = await Promise.all([
      supabase.rpc('get_payment_group', { p_group_id: groupId }),
      supabase.rpc('list_payment_group_members', { p_group_id: groupId }),
      supabase.rpc('list_payment_group_periods', { p_group_id: groupId }),
      supabase.rpc('list_payment_group_member_history', { p_group_id: groupId })
    ])
    setLoading(false)
    if (groupError || memberError) {
      setError(userMessage(groupError) || userMessage(memberError))
      return
    }
    setGroup(groupData?.[0] || null)
    try {
      const { data: msg } = await supabase.rpc('get_payment_group_message', { p_group_id: groupId })
      setShareMsg(msg || ''); setMsgDraft(msg || '')
    } catch { /* sin mensaje si falla */ }
    if (groupData?.[0]?.link_code) {
      const { data: info } = await supabase.rpc('payment_group_public_info', { p_link_code: groupData[0].link_code })
      setImages(info?.[0]?.image_paths || [])
      setQtyOn(Boolean(info?.[0]?.allow_quantity)); setQtyLabel(info?.[0]?.quantity_label || ''); setQtyMax(String(info?.[0]?.quantity_max || 10))
    }
    // Subgrupos dentro de este grupo y a qué grupo principal pertenece (si falla, se ignora).
    try {
      const orgId = groupData?.[0]?.organization_id
      const [kidsRes, treeRes, listRes] = await Promise.all([
        supabase.rpc('list_payment_group_children', { p_group_id: groupId }),
        supabase.rpc('payment_group_parents', { p_organization_id: orgId }),
        supabase.rpc('list_payment_groups', { p_organization_id: orgId })
      ])
      setKids(kidsRes.data || [])
      const mine = (treeRes.data || []).find((r) => r.group_id === groupId)
      setParentInfo({ parent: mine?.parent_group_id || null, label: mine?.option_label || '' })
      const hasParent = new Set((treeRes.data || []).filter((r) => r.parent_group_id).map((r) => r.group_id))
      setOrgGroups((listRes.data || []).filter((g) => g.group_id !== groupId && !hasParent.has(g.group_id)))
    } catch { /* sin subgrupos si falla */ }
    setMembers(memberData || [])
    // Cuotas, fechas, recordatorios y correos (si fallan, la pantalla sigue).
    try {
      const [bRes, cRes, lRes] = await Promise.all([
        supabase.rpc('get_group_billing', { p_group_id: groupId }),
        supabase.rpc('list_group_member_contacts', { p_group_id: groupId }),
        supabase.rpc('group_links', { p_group_id: groupId })
      ])
      setLinks(Object.fromEntries((lRes.data || []).map((x) => [x.member_id, x])))
      setBilling(bRes.data?.[0] || null)
      const map = {}
      ;(cRes.data || []).forEach((c) => { map[c.member_id] = c })
      setContacts(map)
    } catch { /* sin extras */ }
    // Periodos e historial son "extra" -- si fallan (ej. rol sin acceso a auditor, o el RPC
    // todavía no está desplegado), no se bloquea la pantalla principal por eso.
    setPeriods(periodError ? [] : (periodData || []))
    setMemberHistory(historyError ? [] : (historyData || []))
  }

  function startEdit() {
    setEditName(group.name)
    setEditAmount(group.default_expected_amount != null ? String(group.default_expected_amount) : '')
    setEditCur(members[0]?.currency || 'HNL')
    setEditing(true)
  }

  async function saveEdit(e) {
    e.preventDefault()
    setManageBusy(true)
    setError(null)
    const { error: err } = await supabase.rpc('update_payment_group', {
      p_group_id: groupId,
      p_name: editName,
      p_default_expected_amount: editAmount === '' ? null : Number(editAmount)
    })
    if (!err && editCur !== (members[0]?.currency || 'HNL')) {
      const { error: cErr } = await supabase.rpc('set_payment_group_currency', { p_group_id: groupId, p_currency: editCur })
      if (cErr) { setManageBusy(false); setError(userMessage(cErr)); return }
    }
    setManageBusy(false)
    if (err) { setError(userMessage(err)); return }
    setEditing(false)
    load()
  }

  async function saveMessage() {
    setMsgBusy(true); setMsgInfo(null)
    const { error: err } = await supabase.rpc('set_payment_group_message', { p_group_id: groupId, p_message: msgDraft })
    setMsgBusy(false)
    if (err) { setMsgInfo({ error: userMessage(err) }); return }
    setShareMsg(msgDraft.trim())
    setMsgInfo({ ok: msgDraft.trim() ? 'Mensaje guardado.' : 'Mensaje quitado.' })
  }

  async function saveQuantity() {
    setQtyBusy(true); setQtyInfo(null)
    const { error: err } = await supabase.rpc('set_payment_group_quantity', { p_group_id: groupId, p_allow: qtyOn, p_label: qtyLabel, p_max: Number(qtyMax) || 10 })
    setQtyBusy(false)
    setQtyInfo(err ? { error: userMessage(err) } : { ok: 'Guardado.' })
  }

  async function toggleArchive() {
    const archiving = group.active
    if (archiving && !(await dialog.confirm({
      title: `¿Archivar "${group.name}"?`,
      message: 'El enlace del grupo dejará de funcionar y ya no se podrán enviar comprobantes por él. Todo se conserva y puedes reactivarlo cuando quieras.',
      confirmLabel: 'Archivar'
    }))) return
    setManageBusy(true)
    const { error: e } = await supabase.rpc('set_payment_group_active', { p_group_id: groupId, p_active: !archiving })
    setManageBusy(false)
    if (e) { setError(userMessage(e)); return }
    load()
  }

  async function downloadReport(kind) {
    setReportBusy(kind); setReportError(null)
    try {
      const report = await fetchGroupReport(supabase, { groupId, group, kids, orgName: membership?.organizations?.name, billing })
      if (kind === 'png') await saveOrShareFile(await reportToPng(report), reportFilename(report, 'png'))
      else if (kind === 'pdf') await saveOrShareFile(await reportToPdf(report), reportFilename(report, 'pdf'))
      else await saveOrShareFile(reportToXlsx(report), reportFilename(report, 'xlsx'))
    } catch (err) {
      setReportError(userMessage(err, 'No se pudo generar el informe.'))
    }
    setReportBusy(null)
  }

  async function createPackage(e) {
    e.preventDefault()
    const label = pkgLabel.trim()
    if (!label) return
    setPkgBusy(true); setPkgError(null)
    try {
      const { data, error: cErr } = await supabase.rpc('create_payment_group', {
        p_organization_id: group.organization_id,
        p_name: `${label} – ${group.name}`,
        p_period_type: group.period_type,
        p_default_expected_amount: pkgAmount ? Number(pkgAmount) : null
      })
      if (cErr) throw cErr
      const childId = data?.[0]?.group_id
      const { error: pErr } = await supabase.rpc('set_payment_group_parent', { p_group_id: childId, p_parent_group_id: groupId, p_option_label: label })
      if (pErr) throw pErr
      setPkgLabel(''); setPkgAmount(''); setPkgOpen(false)
      await load()
    } catch (err) {
      setPkgError(userMessage(err, 'No se pudo crear el subgrupo.'))
    }
    setPkgBusy(false)
  }

  async function saveParent() {
    setParentBusy(true); setParentMsg(null)
    const { error: e } = await supabase.rpc('set_payment_group_parent', {
      p_group_id: groupId,
      p_parent_group_id: parentInfo.parent || null,
      p_option_label: parentInfo.label || null
    })
    setParentBusy(false)
    if (e) { setParentMsg(userMessage(e)); return }
    setParentMsg('✓ Guardado.')
    load()
  }

  async function saveImages(paths) {
    const { error: e } = await supabase.rpc('set_payment_group_images', { p_group_id: groupId, p_image_paths: paths })
    if (e) throw e
    setImages(paths)
  }

  async function addImages(e) {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!files.length) return
    setImgError(null)
    const room = MAX_GROUP_IMAGES - images.length
    if (room <= 0) { setImgError(`Máximo ${MAX_GROUP_IMAGES} imágenes.`); return }
    setImgBusy(true)
    try {
      const added = []
      for (const f of files.slice(0, room)) {
        const blob = await compressImage(f)
        const path = `${membership.organization_id}/${groupId}-${Date.now()}-${added.length}.jpg`
        const { error: upErr } = await supabase.storage.from('group-images').upload(path, blob, { contentType: 'image/jpeg' })
        if (upErr) throw upErr
        added.push(path)
      }
      await saveImages([...images, ...added])
      if (files.length > room) setImgError(`Solo se agregaron ${room}: el máximo es ${MAX_GROUP_IMAGES}.`)
    } catch (err) {
      setImgError(userMessage(err, 'No se pudo subir la imagen.'))
    }
    setImgBusy(false)
  }

  async function removeImage(path) {
    if (!(await dialog.confirm({ title: '¿Quitar esta imagen del grupo?', confirmLabel: 'Quitar', danger: true }))) return
    setImgError(null)
    try { await saveImages(images.filter((p) => p !== path)) } catch (err) { setImgError(userMessage(err, 'No se pudo quitar.')) }
  }

  async function deleteGroup() {
    const typed = await dialog.prompt({
      title: `¿Eliminar "${group.name}"?`,
      message: 'Es definitivo: se borra la lista de personas y el enlace.\nLos comprobantes ya enviados se conservan, pero sin grupo.\n\nEscribe el nombre del grupo para confirmar.',
      placeholder: group.name,
      required: true,
      confirmLabel: 'Eliminar',
      danger: true
    })
    if (typed === null) return
    if (typed.trim().toLowerCase() !== group.name.trim().toLowerCase()) { setError('El nombre no coincide. No se eliminó nada.'); return }
    setManageBusy(true)
    const { error: e } = await supabase.rpc('delete_payment_group', { p_group_id: groupId })
    setManageBusy(false)
    if (e) { setError(userMessage(e)); return }
    navigate('/grupos')
  }

  if (loading) {
    return (
      <div className="container">
        <SkeletonPaymentList rows={4} />
      </div>
    )
  }

  if (!group) {
    return (
      <div className="container">
        <button type="button" onClick={() => navigate('/grupos')} style={{ background: 'none', border: 'none', padding: '4px 0', color: 'var(--teal-text)', fontWeight: 600, fontSize: 15, cursor: 'pointer' }}>← Grupos</button>
        <p className="error-text">{error || 'Grupo no encontrado.'}</p>
      </div>
    )
  }

  const origin = getCanonicalOrigin()
  const groupLink = `${origin}/g/${group.link_code}`
  const activeMembers = members.filter((m) => m.active !== false)
  const gcur = members[0]?.currency || 'HNL'
  const paidCount = activeMembers.filter((m) => m.pay_state === 'paid').length
  const pending = activeMembers.filter((m) => m.pay_state === 'missing' || m.pay_state === 'partial')
  const inReview = activeMembers.filter((m) => m.pay_state === 'review')
  const paidList = activeMembers.filter((m) => m.pay_state === 'paid')
  const isInst = group.period_type === 'installments'
  const instCfg = { installments: billing?.installments, firstDue: billing?.first_due_date, groupDefault: group.default_expected_amount }
  const instOf = (m) => installmentState(m, instCfg)
  const instRows = isInst ? activeMembers.map((m) => ({ m, st: instOf(m) })) : []
  const instGroups = {
    late: instRows.filter((r) => r.st.key === 'late'),
    review: instRows.filter((r) => r.st.key === 'review'),
    ontrack: instRows.filter((r) => r.st.key === 'ontrack'),
    done: instRows.filter((r) => r.st.key === 'done')
  }
  const progressDone = isInst ? instGroups.done.length + instGroups.ontrack.length : paidCount
  const withEmail = activeMembers.filter((m) => contacts[m.member_id]?.email).length
  const remindLink = (m) => `${origin}/g/${group.link_code}/${m.member_code}`
  const editBtn = (m) => canManage && (
    <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setEditingMember(m)}>Editar</button>
  )
  const isMonthly = group.period_type === 'monthly'
  const thisMonth = currentMonthKey()
  const historyByMember = {}
  memberHistory.forEach((h) => { historyByMember[h.member_id] = h.history })
  // El mes actual ya se muestra completo arriba (Faltan / Ya pagaron), así que el historial
  // solo lista los meses anteriores -- evitar mostrar el mismo mes dos veces.
  const currentPeriod = group.period_type === 'monthly' ? periods[0]?.period : null
  const pastPeriods = periods.filter((p) => p.period !== currentPeriod)

  return (
    <LinksCtx.Provider value={links}>
    <div className="container">
      <button type="button" onClick={() => navigate('/grupos')} style={{ background: 'none', border: 'none', padding: '4px 0', margin: '0 0 8px', color: 'var(--teal-text)', fontWeight: 600, fontSize: 15, cursor: 'pointer' }}>← Grupos</button>
      <h2 style={{ marginTop: 0 }}>{group.name}</h2>
      <p style={{ opacity: 0.7, fontSize: 14, marginTop: -8, marginBottom: 20 }}>
        {isInst
          ? `En cuotas${billing?.installments ? ` · ${billing.installments} pagos` : ''}${group.default_expected_amount ? ` de ${money(group.default_expected_amount, gcur)}` : ''}${billing?.first_due_date ? ` · vencen el día ${Number(billing.first_due_date.slice(8))}` : ''}`
          : group.period_type === 'monthly'
            ? `Cada mes.${billing?.due_day ? ` Vence el día ${billing.due_day}.` : ''}`
            : `Una sola vez.${billing?.first_due_date ? ` Fecha límite: ${dateLabel(billing.first_due_date)}.` : ''}`}
      </p>

      {error && <p className="error-text">{error}</p>}
      {!group.active && <p style={{ background: 'rgba(0,0,0,0.06)', borderRadius: 8, padding: '8px 12px', fontSize: 14 }}>Grupo archivado: el enlace está desactivado.</p>}

      <div className="share-hero">
        {members.length > 0 && (
          <div className="share-progress" aria-label={`${progressDone} de ${activeMembers.length} ${isInst ? 'al día' : 'pagaron'}`}>
            <div className="share-progress-top">
              <span><strong>{progressDone}</strong> de {activeMembers.length} {isInst ? 'al día' : 'pagaron'}{isInst ? (instGroups.late.length ? ` · ${instGroups.late.length} deben` : '') : (inReview.length ? ` · ${inReview.length} en revisión` : '')}</span>
              <span>{activeMembers.length ? Math.round((progressDone / activeMembers.length) * 100) : 0}%</span>
            </div>
            <div className="share-bar"><span style={{ width: `${activeMembers.length ? (progressDone / activeMembers.length) * 100 : 0}%` }} /></div>
          </div>
        )}
        <div className="share-title">Enlace para cobrar</div>
        <p className="share-sub">Quien lo abre ve tus cuentas y sube su comprobante. Si no está en la lista, se agrega solo.</p>
        <div className="share-actions">
          <WhatsAppShare link={groupLink} big text={shareMsg || (kids.length > 0 ? 'Hola 👋 Aquí eliges tu grupo y envías tu comprobante de pago:' : 'Hola 👋 Aquí puedes enviar tu comprobante de pago:')} label="Enviar por WhatsApp" />
          <CopyLink link={groupLink} big />
          <button type="button" className="btn btn-secondary share-btn" onClick={() => setShowQr(true)}>Mostrar QR</button>
        </div>
      </div>

      {editingMember && (
        <MemberEditSheet
          member={editingMember}
          contact={contacts[editingMember.member_id]}
          link={links[editingMember.member_id]}
          groupDefault={group.default_expected_amount}
          onClose={() => setEditingMember(null)}
          onSaved={() => { setEditingMember(null); load() }}
        />
      )}

      {showQr && <QrSheet link={groupLink} title={group.name} onClose={() => setShowQr(false)} />}

      {(kids.length > 0 || (canManage && members.length === 0 && !parentInfo.parent)) && (
        <div className="card" style={{ marginBottom: 20, maxWidth: 480 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{kids.length > 0 ? 'Subgrupos' : 'Subgrupos'}</div>
          <p style={{ fontSize: 12, opacity: 0.65, margin: '0 0 10px' }}>
            {kids.length > 0 ? 'Quien abre el enlace de este grupo elige su opción y sube el comprobante. Cada pago queda en el subgrupo elegido.' : 'Si este grupo tiene opciones (Prek 1, Prek 2…), crea aquí cada una: se comparte un solo enlace y cada persona elige. Cada subgrupo también tiene su propio enlace.'}
          </p>
          <div style={{ display: 'grid', gap: 8 }}>
            {kids.map((k) => {
              const kLink = `${origin}/g/${k.link_code}`
              return (
                <div key={k.group_id} style={{ padding: '12px 14px', borderRadius: 12, border: '1px solid var(--border)', background: 'var(--card)' }}>
                  <button type="button" onClick={() => navigate(`/grupos/${k.group_id}`)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: 0, border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong>{k.option_label || k.name}{!k.active ? ' · archivado' : ''}</strong>
                      <strong>{k.default_expected_amount ? money(k.default_expected_amount, gcur) : ''}</strong>
                    </div>
                    <div style={{ fontSize: 13, opacity: 0.75, marginTop: 2 }}>
                      {k.confirmed_count} {Number(k.confirmed_count) === 1 ? 'comprobante confirmado' : 'comprobantes confirmados'} ({money(k.confirmed_amount, gcur)}){k.pending_count > 0 ? ` · ${k.pending_count} por confirmar` : ''}
                    </div>
                  </button>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                    <CopyLink link={kLink} />
                    <WhatsAppShare link={kLink} text={shareMsg || 'Hola 👋 Aquí puedes enviar tu comprobante de pago:'} />
                  </div>
                </div>
              )
            })}
          </div>
          {canManage && (
            <div style={{ marginTop: 12 }}>
              {!pkgOpen ? (
                <button type="button" className="btn btn-secondary" style={{ fontSize: 13, padding: '6px 14px' }} onClick={() => setPkgOpen(true)}>+ Nuevo subgrupo</button>
              ) : (
                <form onSubmit={createPackage}>
                  <div className="field">
                    <label htmlFor="pkgLabel">Nombre del subgrupo (ej. Prek 4)</label>
                    <input id="pkgLabel" type="text" maxLength={40} value={pkgLabel} onChange={(e) => setPkgLabel(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="pkgAmount">Monto (opcional)</label>
                    <input id="pkgAmount" type="number" step="0.01" min="0" value={pkgAmount} onChange={(e) => setPkgAmount(e.target.value)} />
                  </div>
                  {pkgError && <p className="error-text" style={{ fontSize: 13 }}>{pkgError}</p>}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="submit" className="btn btn-primary" disabled={pkgBusy}>{pkgBusy ? 'Creando...' : 'Crear subgrupo'}</button>
                    <button type="button" className="btn btn-secondary" onClick={() => setPkgOpen(false)}>Cancelar</button>
                  </div>
                </form>
              )}
            </div>
          )}
          {kids.length > 0 && (
          <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid rgba(0,0,0,0.08)', fontSize: 14 }}>
            <strong>Total confirmado: L {kids.reduce((t, k) => t + Number(k.confirmed_amount || 0), 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })}</strong>
            {' · '}{kids.reduce((t, k) => t + Number(k.confirmed_count || 0), 0)} comprobantes confirmados
          </div>
          )}
        </div>
      )}

      {(canManage || images.length > 0 || shareMsg) && (
        <details className="group-settings" open={editing || undefined}>
          <summary>
            <span>Ajustes del grupo</span>
            <span className="group-settings-hint">Fechas, recordatorios, nombre, monto, mensaje e imágenes</span>
          </summary>
          <div className="group-settings-body">
      {canManage && kids.length === 0 && (
        <BillingCard key={`${billing?.installments}-${billing?.first_due_date}-${billing?.due_day}-${billing?.reminders_enabled}-${billing?.reminders_timing}`}
          group={group} billing={billing} withEmail={withEmail} total={activeMembers.length} onSaved={load} />
      )}
      {canManage && !editing && (
        <p style={{ margin: '-8px 0 16px' }}>
          <button type="button" className="btn btn-secondary" style={{ fontSize: 13, padding: '4px 12px' }} onClick={startEdit}>Editar nombre y monto</button>
        </p>
      )}
      {editing && (
        <form className="card" onSubmit={saveEdit} style={{ marginBottom: 20, maxWidth: 480, display: 'grid', gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Editar grupo</div>
          <div>
            <label htmlFor="groupEditName">Nombre del grupo</label>
            <input id="groupEditName" value={editName} onChange={(e) => setEditName(e.target.value)} required maxLength={120} />
          </div>
          <div>
            <label htmlFor="groupEditAmount">Monto esperado por persona (opcional)</label>
            <input id="groupEditAmount" type="number" step="0.01" min="0" value={editAmount} onChange={(e) => setEditAmount(e.target.value)} placeholder="ej. 350" />
            <p style={{ fontSize: 12, opacity: 0.65, margin: '4px 0 0' }}>
              Se usa para las personas que no tienen un monto propio. Las que ya tienen monto individual no cambian.
            </p>
          </div>
          {!parentInfo?.parent && (
            <div>
              <label htmlFor="groupEditCur">Moneda del grupo</label>
              <select id="groupEditCur" value={editCur} onChange={(e) => setEditCur(e.target.value)} disabled={members.some((m) => Number(m.submissions_count) > 0)}>
                <option value="HNL">Lempiras (L)</option>
                <option value="USD">Dólares (US$)</option>
              </select>
              <p style={{ fontSize: 12, opacity: 0.65, margin: '4px 0 0' }}>
                {members.some((m) => Number(m.submissions_count) > 0)
                  ? 'No se cambia porque ya hay pagos. Lo que llegue en otra moneda se muestra aparte, sin sumarse.'
                  : 'Solo se suman los pagos en esta moneda; los demás se muestran aparte. Los subgrupos usan esta misma moneda.'}
              </p>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn btn-primary" disabled={manageBusy}>{manageBusy ? 'Guardando...' : 'Guardar'}</button>
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(false)}>Cancelar</button>
          </div>
        </form>
      )}

      {(canManage || images.length > 0) && (
        <div className="card" style={{ marginBottom: 20, maxWidth: 480 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Imágenes de referencia</div>
          <p style={{ fontSize: 13, opacity: 0.7, margin: '0 0 10px' }}>
            Las ve quien va a pagar (afiche, grupo, precios). La primera sale también en la vista previa del enlace.
          </p>
          {images.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              {images.map((p, i) => (
                <div key={p} style={{ position: 'relative' }}>
                  <a href={groupImageUrl(p)} target="_blank" rel="noreferrer">
                    <img src={groupImageUrl(p)} alt={`Referencia ${i + 1}`} style={{ width: 96, height: 96, objectFit: 'cover', borderRadius: 10, border: '1px solid rgba(0,0,0,0.12)', display: 'block' }} />
                  </a>
                  {i === 0 && <span style={{ position: 'absolute', left: 4, bottom: 4, fontSize: 11, fontWeight: 700, background: 'var(--teal)', color: '#fff', borderRadius: 6, padding: '1px 6px' }}>Portada</span>}
                  {canManage && <button type="button" aria-label="Quitar imagen" onClick={() => removeImage(p)} style={{ position: 'absolute', top: -6, right: -6, width: 24, height: 24, borderRadius: 12, border: 'none', background: 'var(--rust)', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>×</button>}
                </div>
              ))}
            </div>
          )}
          {canManage && images.length < MAX_GROUP_IMAGES && (
            <label className="btn btn-secondary" style={{ display: 'inline-block', fontSize: 13, padding: '6px 14px', cursor: imgBusy ? 'wait' : 'pointer' }}>
              {imgBusy ? 'Subiendo...' : 'Agregar imagen'}
              <input type="file" accept="image/*" multiple disabled={imgBusy} onChange={addImages} style={{ display: 'none' }} />
            </label>
          )}
          {imgError && <p className="error-text" style={{ margin: '8px 0 0', fontSize: 13 }}>{imgError}</p>}
        </div>
      )}

      {canManage && !parentInfo?.parent && (
        <div className="card" style={{ marginBottom: 20, maxWidth: 480 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Cantidad</div>
          <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, cursor: 'pointer' }}>
            <input type="checkbox" checked={qtyOn} onChange={(e) => { setQtyOn(e.target.checked); setQtyInfo(null) }} style={{ marginTop: 3 }} />
            <span>Quien paga puede elegir cuántas unidades quiere. El monto a pagar se multiplica solo.</span>
          </label>
          {qtyOn && (
            <div style={{ display: 'grid', gap: 10, marginTop: 12, gridTemplateColumns: '1fr 110px' }}>
              <div>
                <label htmlFor="qtyLabel">Qué se cuenta (opcional)</label>
                <input id="qtyLabel" value={qtyLabel} onChange={(e) => { setQtyLabel(e.target.value); setQtyInfo(null) }} maxLength={30} placeholder="ej. casitas, entradas" />
              </div>
              <div>
                <label htmlFor="qtyMax">Máximo</label>
                <input id="qtyMax" type="number" min="2" max="100" value={qtyMax} onChange={(e) => { setQtyMax(e.target.value); setQtyInfo(null) }} />
              </div>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
            <button type="button" className="btn btn-secondary" style={{ fontSize: 13, padding: '6px 14px' }} onClick={saveQuantity} disabled={qtyBusy}>{qtyBusy ? 'Guardando...' : 'Guardar'}</button>
            {qtyInfo?.ok && <span style={{ fontSize: 13, color: 'var(--teal-text)' }}>{qtyInfo.ok}</span>}
            {qtyInfo?.error && <span className="error-text" style={{ fontSize: 13 }}>{qtyInfo.error}</span>}
          </div>
        </div>
      )}

      {(canManage || shareMsg) && (
        <div className="card" style={{ marginBottom: 20, maxWidth: 480 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Mensaje para compartir</div>
          <p style={{ fontSize: 13, opacity: 0.7, margin: '0 0 10px' }}>
            Es el texto que se envía por WhatsApp junto con el enlace: la descripción, precio, fecha de entrega, etc.
          </p>
          {canManage ? (
            <>
              <textarea
                value={msgDraft}
                onChange={(e) => { setMsgDraft(e.target.value); setMsgInfo(null) }}
                rows={10}
                maxLength={3000}
                placeholder={'ej. 🎄 *¡Arrancamos la PREVENTA!* ...\nPrecio: L.550'}
                style={{ width: '100%', fontSize: 14, lineHeight: 1.45, resize: 'vertical', boxSizing: 'border-box' }}
              />
              <p style={{ fontSize: 12, opacity: 0.6, margin: '4px 0 10px' }}>
                Para negrita en WhatsApp escribe *así*. Si lo dejas vacío se envía el saludo normal. El enlace se agrega solo al final.
              </p>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-secondary" style={{ fontSize: 13, padding: '6px 14px' }} onClick={saveMessage} disabled={msgBusy || msgDraft.trim() === shareMsg}>{msgBusy ? 'Guardando...' : 'Guardar mensaje'}</button>
                {msgInfo?.ok && <span style={{ fontSize: 13, color: 'var(--teal-text)' }}>{msgInfo.ok}</span>}
                {msgInfo?.error && <span className="error-text" style={{ fontSize: 13 }}>{msgInfo.error}</span>}
              </div>
            </>
          ) : (
            <p style={{ fontSize: 14, whiteSpace: 'pre-wrap', margin: 0 }}>{shareMsg}</p>
          )}
        </div>
      )}

      {canManage && (
        <p style={{ margin: '0 0 16px', fontSize: 13 }}>
          Quien paga ve tus cuentas con número completo para copiar.{' '}
          <button type="button" onClick={() => navigate('/cuentas')} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--teal-text)', textDecoration: 'underline', cursor: 'pointer', fontSize: 13 }}>Administrar cuentas</button>
        </p>
      )}

          </div>
        </details>
      )}

      <div className="card" style={{ marginBottom: 20, maxWidth: 480 }}>
        <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Descargar informe</div>
        <p style={{ fontSize: 12, opacity: 0.65, margin: '0 0 10px' }}>
          {kids.length > 0 ? 'Incluye todos los subgrupos de este grupo, con el total y quién pagó, está en revisión o falta.' : 'Quién pagó, quién está en revisión y quién falta, con el total confirmado.'}
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" disabled={Boolean(reportBusy)} onClick={() => downloadReport('png')}>{reportBusy === 'png' ? 'Generando...' : 'Imagen'}</button>
          <button type="button" className="btn btn-secondary" disabled={Boolean(reportBusy)} onClick={() => downloadReport('pdf')}>{reportBusy === 'pdf' ? 'Generando...' : 'PDF'}</button>
          <button type="button" className="btn btn-secondary" disabled={Boolean(reportBusy)} onClick={() => downloadReport('xlsx')}>{reportBusy === 'xlsx' ? 'Generando...' : 'Excel'}</button>
        </div>
        {reportError && <p className="error-text" style={{ margin: '8px 0 0', fontSize: 13 }}>{reportError}</p>}
      </div>

      {kids.length === 0 && (<>
      <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
        <AddMemberForm groupId={groupId} onAdded={load} />
        <ImportMembersForm groupId={groupId} organizationId={group.organization_id} onImported={load} />
      </div>

      {isInst && (
        <InstallmentSections
          groups={instGroups}
          canManage={canManage}
          group={group}
          groupId={groupId}
          registeringFor={registeringFor}
          setRegisteringFor={setRegisteringFor}
          onChanged={load}
          remindLink={remindLink}
          editBtn={editBtn}
          missingConfig={!billing?.installments || !group.default_expected_amount}
        />
      )}

      {!isInst && pending.length > 0 && (
        <>
          <h3 style={{ fontSize: 15, marginBottom: 8 }}>Faltan ({pending.length})</h3>
          <div className="payment-list" style={{ marginBottom: 24 }}>
            {pending.map((m) => (
              <div key={m.member_id} className="payment-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <div className="amount" style={{ fontSize: 15 }}>
                      {m.display_name}{m.identifier ? ` · ${m.identifier}` : ''}<LinkedMark id={m.member_id} />
                    </div>
                    <div className="meta">
                      <span className={m.pay_state === 'partial' ? 'state-partial' : ''}>{stateLine(m, group?.default_expected_amount)}</span>
                      {m.source === 'auto' && ' · nuevo, no estaba en la lista'}
                    </div>
                    <PaymentStreak history={historyByMember[m.member_id]} />
                  </div>
                  <div className="actions-row">
                    <CopyLink link={`${origin}/g/${group.link_code}/${m.member_code}`} />
                    <WhatsAppShare
                      link={`${origin}/g/${group.link_code}/${m.member_code}`}
                      phone={m.contact}
                      label="Recordar"
                      text={reminderText({ group, member: m, exp: m.expected_amount ?? group.default_expected_amount })}
                    />
                    {editBtn(m)}
                    <button type="button" className="btn btn-primary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setRegisteringFor(m.member_id)}>
                      Registrar pago
                    </button>
                  </div>
                </div>
                {registeringFor === m.member_id && (
                  <RegisterPaymentForm
                    groupDefault={group?.default_expected_amount}
                    monthly={isMonthly}
                    groupId={groupId}
                    organizationId={group.organization_id}
                    member={m}
                    onCancel={() => setRegisteringFor(null)}
                    onDone={() => { setRegisteringFor(null); load() }}
                  />
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {!isInst && inReview.length > 0 && (
        <>
          <h3 style={{ fontSize: 15, marginBottom: 8 }}>En revisión ({inReview.length})</h3>
          <p style={{ fontSize: 12.5, opacity: 0.65, margin: '-4px 0 10px' }}>Mandaron comprobante y falta confirmarlo. Todavía no cuentan como pagados.</p>
          <div className="payment-list" style={{ marginBottom: 24 }}>
            {inReview.map((m) => (
              <div key={m.member_id} className="payment-row">
                <div>
                  <div className="amount" style={{ fontSize: 15 }}>{m.display_name}{m.identifier ? ` · ${m.identifier}` : ''}<LinkedMark id={m.member_id} /></div>
                  <div className="meta"><span className="state-review">{stateLine(m, group?.default_expected_amount)}</span></div>
                  <PaymentStreak history={historyByMember[m.member_id]} />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {isMonthly && canManage && <MovePeriod submissionId={m.submission_id} period={thisMonth} onMoved={load} />}
                  {m.evidence_path && <ViewEvidence path={m.evidence_path} />}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {!isInst && paidCount > 0 && (
        <>
          <h3 style={{ fontSize: 15, marginBottom: 8 }}>Ya pagaron ({paidCount})</h3>
          <div className="payment-list">
            {paidList.map((m) => (
              <div key={m.member_id} className="payment-row">
                <div>
                  <div className="amount" style={{ fontSize: 15 }}>{m.display_name}{m.identifier ? ` · ${m.identifier}` : ''}<LinkedMark id={m.member_id} /></div>
                  <div className="meta">{stateLine(m, group?.default_expected_amount)}</div>
                  <PaymentStreak history={historyByMember[m.member_id]} />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {isMonthly && canManage && <MovePeriod submissionId={m.submission_id} period={thisMonth} onMoved={load} />}
                  {m.evidence_path && <ViewEvidence path={m.evidence_path} />}
                  <CopyLink link={`${origin}/g/${group.link_code}/${m.member_code}`} />
                  {editBtn(m)}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {members.length === 0 && (
        <p className="empty-state">Todavía no hay nadie en la lista. Agrega personas o importa una lista arriba.</p>
      )}
      </>)}

      {pastPeriods.length > 0 && (
        <>
          <h3 style={{ fontSize: 15, marginTop: 28, marginBottom: 8 }}>Historial</h3>
          {pastPeriods.map((p) => (
            <MonthHistorySection
              groupDefault={group?.default_expected_amount}
              key={p.period}
              groupId={groupId}
              period={p.period}
              paidCount={p.paid_count}
              totalCount={p.total_count}
              defaultOpen={p.total_count > 0 && p.paid_count < p.total_count}
            />
          ))}
        </>
      )}

      {canManage && kids.length === 0 && (
        <div className="card" style={{ marginTop: 28, maxWidth: 480 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Dentro de un grupo principal</div>
          <p style={{ fontSize: 12, opacity: 0.65, margin: '0 0 10px' }}>
            Si este grupo es un subgrupo u opción de otro grupo, elígelo aquí: se comparte un solo enlace y cada persona escoge.
          </p>
          <div className="field">
            <label htmlFor="parentSel">Grupo principal</label>
            <select id="parentSel" value={parentInfo.parent || ''} onChange={(e) => setParentInfo((p) => ({ ...p, parent: e.target.value || null }))}>
              <option value="">Ninguno (grupo independiente)</option>
              {orgGroups.map((g) => <option key={g.group_id} value={g.group_id}>{g.name}</option>)}
            </select>
          </div>
          {parentInfo.parent && (
            <div className="field">
              <label htmlFor="optLabel">Nombre corto que verá quien paga (ej. Prek 1)</label>
              <input id="optLabel" type="text" maxLength={40} value={parentInfo.label} onChange={(e) => setParentInfo((p) => ({ ...p, label: e.target.value }))} />
            </div>
          )}
          <button type="button" className="btn btn-secondary" disabled={parentBusy} onClick={saveParent}>{parentBusy ? 'Guardando...' : 'Guardar'}</button>
          {parentMsg && <span style={{ marginLeft: 10, fontSize: 13 }}>{parentMsg}</span>}
        </div>
      )}

      {canManage && (
        <div className="card" style={{ marginTop: 28, maxWidth: 480 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Administrar grupo</div>
          <p style={{ fontSize: 12, opacity: 0.65, margin: '0 0 10px' }}>
            Archivar desactiva el enlace pero conserva todo (se puede reactivar). Eliminar es definitivo.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary" disabled={manageBusy} onClick={toggleArchive}>{group.active ? 'Archivar grupo' : 'Reactivar grupo'}</button>
            <button type="button" className="btn btn-secondary" disabled={manageBusy} onClick={deleteGroup} style={{ color: 'var(--rust-text)', borderColor: 'rgba(162,72,58,0.5)' }}>Eliminar grupo</button>
          </div>
        </div>
      )}
    </div>
    </LinksCtx.Provider>
  )
}
