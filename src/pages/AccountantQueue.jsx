import MovePaymentSheet from '../components/MovePaymentSheet'
import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { IconCheckCircle, IconSearch, IconClose } from '../components/icons'
import { SkeletonPaymentList } from '../components/Skeleton'
import OnboardingTour from '../components/OnboardingTour'
import { isPlausibleTransactionDate, parseLocalDate } from '../lib/dateSanity'
import Loading from '../components/Loading'
import { useDialog } from '../hooks/useDialog'
import { useToast } from '../hooks/useToast'

import { formatWhen } from '../lib/when'
import ReceiptAlerts, { BankHint, receiptWarnings } from '../components/ReceiptAlerts'
import { userMessage } from '../lib/friendlyErrors'

const STATUS_LABELS = {
  pending: 'Pendiente',
  under_review: 'En revisión',
  confirmed_manual: 'Confirmado',
  not_found: 'No encontrado',
  rejected: 'Rechazado',
  voided: 'Anulado'
}

// Las RPCs devuelven errores técnicos en inglés/prefijo (ej.
// "separation_of_duties: ...") pensados para depurar, no para mostrárselos
// tal cual a quien está usando la cola. Esto los traduce a algo que
// cualquiera entiende sin explicación.
export function friendlyRpcError(message) {
  if (!message) return 'No se pudo completar la acción.'
  if (message.startsWith('separation_of_duties')) {
    return 'Quien registró este pago no puede confirmarlo — pídele a otra persona del equipo que lo revise.'
  }
  if (message.startsWith('version_conflict')) {
    return 'Este pago cambió mientras lo revisabas. Se actualizó la lista — inténtalo de nuevo.'
  }
  if (message.startsWith('invalid_state_transition')) {
    return 'Este pago ya no está pendiente de confirmación (alguien más ya lo revisó).'
  }
  if (message.startsWith('revert_window_expired')) {
    return 'Ya pasaron más de 24 horas desde que se confirmó — no se puede revertir desde aquí.'
  }
  if (message.startsWith('forbidden')) {
    return 'Tu rol no tiene permiso para hacer esto.'
  }
  return message
}

// Orden pensado como se coteja un comprobante en la práctica: primero lo que
// descarta rápido si no cuadra (monto, fecha), luego a quién le llegó — lo
// más importante para detectar que el pago fue a la cuenta correcta — y por
// último quién lo envió, que sirve más para identificar al cliente que para
// validar el pago en sí.
const FIELD_LABELS = {
  amount: 'Monto',
  transaction_date: 'Fecha',
  bank: 'Banco destino',
  account_last4: 'Últimos 4 dígitos',
  destination_account_holder: 'Cuenta destino (nombre)',
  reference_raw: 'Referencia',
  origin_bank: 'Banco origen',
  origin_account_holder: 'Cuenta origen (nombre)',
  origin_account_number: 'Cuenta origen (número)'
}

export function EvidenceModal({ payment, onClose }) {
  const [signedUrl, setSignedUrl] = useState(null)
  const [loadingUrl, setLoadingUrl] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [retryTick, setRetryTick] = useState(0)

  useEffect(() => {
    if (!payment.evidence_path) {
      setLoadingUrl(false)
      return
    }
    let cancelled = false
    async function loadUrl() {
      setLoadingUrl(true)
      setLoadError(null)
      const { data, error } = await supabase.storage
        .from('evidence')
        .createSignedUrl(payment.evidence_path, 300)
      if (!cancelled) {
        // Antes, cualquier error (conexión débil, permiso, lo que sea) se
        // mostraba igual que "nunca se adjuntó un comprobante" — un mensaje
        // engañoso cuando el archivo sí existe. Ahora se distingue: sin
        // ruta guardada vs. error al cargarlo (con opción de reintentar).
        if (error) setLoadError(userMessage(error, 'No se pudo cargar el comprobante.'))
        else setSignedUrl(data?.signedUrl ?? null)
        setLoadingUrl(false)
      }
    }
    loadUrl()
    return () => { cancelled = true }
  }, [payment.evidence_path, retryTick])

  const extraction = payment.extraction

  // Compara lo que la IA detectó contra lo que quedó registrado, campo por
  // campo, para que un desajuste salte a la vista en vez de tener que leer
  // dos listas por separado y comparar de memoria.
  const norm = (v) => (v === null || v === undefined ? '' : String(v).toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, ''))
  const compareRows = Object.entries(FIELD_LABELS).map(([key, label]) => {
    const iaValue = extraction?.[key] ?? null
    const niceDate = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('es-HN', { day: 'numeric', month: 'short', year: 'numeric' }) : v }
    const registeredValue = key === 'amount'
      ? `${payment.currency} ${Number(payment.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}`
      : key === 'transaction_date' && payment[key] ? niceDate(payment[key]) : (payment[key] ?? null)
    let iaN = norm(iaValue)
    let regN = norm(payment[key])
    if (key === 'amount') { iaN = String(Number(iaValue)); regN = String(Number(payment.amount)) }
    // Números enmascarados (**-***-9493): basta con que coincidan los dígitos visibles.
    if (key === 'origin_account_number' && iaN && regN) { const d = (x) => x.replace(/\D/g, '').slice(-4); iaN = d(iaN); regN = d(regN) }
    const mismatch = Boolean(iaN) && Boolean(regN) && iaN !== regN
    const conf = extraction?.confidence?.[key]
    return {
      key, label, iaValue, registeredValue, mismatch,
      onlyIa: !regN && Boolean(iaN),
      lowConf: typeof conf === 'number' && conf < 0.7
    }
  }).filter((r) => r.iaValue != null || r.registeredValue != null)
  const mismatchCount = compareRows.filter((r) => r.mismatch).length

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: 16
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ maxWidth: 720, width: '100%', maxHeight: '90vh', overflow: 'auto', background: 'var(--card)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>Comprobante</h3>
          <button type="button" className="ev-close" onClick={onClose} aria-label="Cerrar">×</button>
        </div>

        <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 260px', minWidth: 220 }}>
            {loadingUrl && <Loading label="Cargando imagen" />}
            {!loadingUrl && !payment.evidence_path && <p className="empty-state">Este pago no tiene comprobante adjunto.</p>}
            {!loadingUrl && payment.evidence_path && loadError && (
              <div className="empty-state" style={{ textAlign: 'left' }}>
                <p style={{ margin: '0 0 8px', color: 'var(--rust-text)' }}>No se pudo cargar la imagen ({loadError}). El archivo sigue guardado, solo falló mostrarlo — puede ser la conexión.</p>
                <button type="button" className="btn btn-secondary" onClick={() => setRetryTick((t) => t + 1)}>Reintentar</button>
              </div>
            )}
            {signedUrl && (
              <img
                src={signedUrl}
                alt="Comprobante"
                className="img-fade"
                onLoad={(e) => e.currentTarget.classList.add('is-loaded')}
                style={{ maxWidth: '100%', borderRadius: 12, border: '1px solid var(--border)', display: 'block', margin: '0 auto' }}
              />
            )}
          </div>

          <div style={{ flex: '2 1 320px', minWidth: 280 }}>
            {extraction ? (
              <div className={`ev-summary${mismatchCount ? ' is-warn' : ''}`}>
                <span className="ev-summary-icon" aria-hidden="true">{mismatchCount ? '!' : '✓'}</span>
                <span>
                  <strong>{mismatchCount ? `${mismatchCount} ${mismatchCount === 1 ? 'dato no coincide' : 'datos no coinciden'}` : 'Todo coincide con el comprobante'}</strong>
                  <small>{mismatchCount ? 'Revísalo antes de confirmar.' : 'Cotejo leyó la imagen y comparó cada dato.'}</small>
                </span>
              </div>
            ) : (
              <p className="ev-manual">Registrado a mano, sin lectura del comprobante.</p>
            )}

            <dl className="ev-list">
              {compareRows.map((row) => (
                <div key={row.key} className={`ev-row${row.mismatch ? ' is-warn' : ''}`}>
                  <dt>{row.label.replace(' (nombre)', '').replace(' (número)', ' · número')}</dt>
                  <dd>
                    <span className="ev-value">{row.registeredValue ?? row.iaValue}</span>
                    {row.mismatch && <span className="ev-sub">En la imagen dice: {String(row.iaValue)}</span>}
                    {row.onlyIa && <span className="ev-sub">Leído del comprobante</span>}
                    {!row.mismatch && !row.onlyIa && row.lowConf && <span className="ev-sub">Lectura poco clara, confírmalo</span>}
                  </dd>
                  {extraction && <span className={`ev-mark${row.mismatch ? ' is-warn' : row.lowConf ? ' is-soft' : ''}`} aria-hidden="true">{row.mismatch ? '!' : '✓'}</span>}
                </div>
              ))}
            </dl>
            {extraction?.notes && (
              <details className="ev-notes">
                <summary>Nota de la lectura</summary>
                <p>{extraction.notes}</p>
              </details>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// Antes, "Duplicado" pedía pegar a mano el UUID del pago original con un
// prompt() del navegador — sin mostrar nombre, monto ni fecha de a qué
// registro te iba a vincular. Un error de copiar/pegar anulaba en silencio
// el pago equivocado. Este modal muestra los candidatos con sus datos
// reales para elegir con un clic, preseleccionando el que ya detectamos por
// referencia repetida cuando existe.
function DuplicateModal({ payment, candidates, onConfirm, onClose, busy }) {
  const preselected = candidates.find((c) => c.sameReference)?.id || candidates[0]?.id || ''
  const [selectedId, setSelectedId] = useState(preselected)

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: 16
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ maxWidth: 480, width: '100%', maxHeight: '85vh', overflow: 'auto', background: 'var(--card)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Marcar como duplicado</h3>
          <button className="btn btn-secondary" onClick={onClose}>Cerrar</button>
        </div>
        <p style={{ fontSize: 13, opacity: 0.75, marginTop: 0 }}>
          Este pago ({payment.currency} {Number(payment.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
          {payment.origin_account_holder ? ` — ${payment.origin_account_holder}` : ''}) va a quedar anulado como
          copia de cuál de estos:
        </p>

        {candidates.length === 0 ? (
          <p className="empty-state">No hay otros pagos pendientes de este banco para comparar.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
            {candidates.map((c) => (
              <label
                key={c.id}
                style={{
                  display: 'flex', gap: 8, alignItems: 'flex-start', border: '1px solid #e5e0d8',
                  borderRadius: 8, padding: 10, cursor: 'pointer',
                  background: selectedId === c.id ? 'rgba(43, 100, 89, 0.08)' : 'transparent'
                }}
              >
                <input
                  type="radio"
                  name="duplicateCandidate"
                  checked={selectedId === c.id}
                  onChange={() => setSelectedId(c.id)}
                  style={{ marginTop: 3 }}
                />
                <div>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>
                    {c.currency} {Number(c.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
                    {c.origin_account_holder ? ` — ${c.origin_account_holder}` : ''}
                    {c.sameReference && (
                      <span style={{ color: 'var(--rust-text)', fontWeight: 700, marginLeft: 6 }}>· misma referencia</span>
                    )}
                  </div>
                  <div className="meta">
                    {c.transaction_date ? parseLocalDate(c.transaction_date).toLocaleDateString('es-HN') : 'sin fecha'}
                    {c.reference_raw ? ` · ref: ${c.reference_raw}` : ''}
                  </div>
                </div>
              </label>
            ))}
          </div>
        )}

        <button
          className="btn btn-rust"
          style={{ width: '100%' }}
          disabled={!selectedId || busy}
          onClick={() => onConfirm(selectedId)}
        >
          {busy ? 'Anulando...' : 'Confirmar duplicado'}
        </button>
      </div>
    </div>
  )
}

// Revertir una confirmación no debería ser un botón que la borra sin dejar
// rastro — por eso pide un motivo obligatorio, que queda en la bitácora de
// auditoría junto con quién lo hizo (revert_confirmation en la base de
// datos ya lo exige, esto solo evita el viaje redondo de un error trivial).
function RevertConfirmationModal({ payment, onConfirm, onClose, busy }) {
  const [reason, setReason] = useState('')

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: 16
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ maxWidth: 420, width: '100%', background: 'var(--card)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Revertir confirmación</h3>
          <button className="btn btn-secondary" onClick={onClose}>Cerrar</button>
        </div>
        <p style={{ fontSize: 13, opacity: 0.75, marginTop: 0 }}>
          {payment.currency} {Number(payment.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
          {payment.origin_account_holder ? ` — ${payment.origin_account_holder}` : ''} vuelve a quedar pendiente.
          Esto queda registrado en la bitácora con el motivo que escribas.
        </p>
        <div className="field">
          <label htmlFor="revertReason">Motivo (obligatorio)</label>
          <textarea
            id="revertReason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="ej. confirmé el pago equivocado por error"
          />
        </div>
        <button
          className="btn btn-amber"
          style={{ width: '100%' }}
          disabled={!reason.trim() || busy}
          onClick={() => onConfirm(reason.trim())}
        >
          {busy ? 'Revirtiendo...' : 'Revertir'}
        </button>
      </div>
    </div>
  )
}

export function EvidenceThumb({ path, onClick }) {
  const [url, setUrl] = useState(null)

  useEffect(() => {
    if (!path) return
    let cancelled = false
    supabase.storage.from('evidence').createSignedUrl(path, 300).then(({ data, error }) => {
      if (!cancelled && !error) setUrl(data?.signedUrl ?? null)
    })
    return () => { cancelled = true }
  }, [path])

  if (!path) return null

  return (
    <button type="button" onClick={onClick} className="evidence-thumb" aria-label="Ver comprobante">
      {url ? <img src={url} alt="" className="img-fade" onLoad={(e) => e.currentTarget.classList.add('is-loaded')} /> : <span className="evidence-thumb-placeholder"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></svg></span>}
    </button>
  )
}

export default function AccountantQueue({ embedded = false }) {
  const dialog = useDialog()
  const showToast = useToast()
  const { membership, memberships } = useAuth()
  const [problemPayment, setProblemPayment] = useState(null)
  const [moving, setMoving] = useState(null) // { payment, kind }
  const canMove = ['propietario', 'admin', 'contador'].includes(membership?.role)
  const [payments, setPayments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [viewingPayment, setViewingPayment] = useState(null)
  const [duplicatePayment, setDuplicatePayment] = useState(null)
  const [history, setHistory] = useState({})
  const [confirmedToday, setConfirmedToday] = useState([])
  const [showConfirmed, setShowConfirmed] = useState(false)
  const [revertingPayment, setRevertingPayment] = useState(null)
  const [flashId, setFlashId] = useState(null)
  const [leavingId, setLeavingId] = useState(null) // fila que sale de la cola (no encontrado, en revisión...)
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  // Si la empresa nunca configuró sus cuentas receptoras, todos los pagos
  // aparecerían como "cuenta desconocida" — una alerta que no distingue
  // nada. Solo tiene sentido mostrarla si existe al menos una cuenta
  // conocida contra la cual comparar.
  const [hasKnownAccounts, setHasKnownAccounts] = useState(false)
  // Cada contador cotejea distinto: unos priorizan al cliente que está
  // esperando respuesta, otros van banco por banco desde el comprobante más
  // viejo. No hay un único orden correcto, así que se deja elegir y se
  // recuerda la preferencia entre sesiones.
  const [sortBy, setSortBy] = useState(() => {
    try {
      return localStorage.getItem('cotejo:queueSortBy') || 'customer_waiting'
    } catch {
      return 'customer_waiting'
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem('cotejo:queueSortBy', sortBy)
    } catch {
      // almacenamiento no disponible (modo privado, etc.) — no es crítico
    }
  }, [sortBy])

  useEffect(() => {
    if (!membership) return
    loadQueue()
    loadConfirmedToday()
    loadHasKnownAccounts()
  }, [membership])

  useEffect(() => {
    // El tour de tarjetas se quitó: la tarjeta de cada pago ya explica qué hacer.
  }, [])

  async function loadHasKnownAccounts() {
    const { count, error } = await supabase
      .from('receiving_accounts')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', membership.organization_id)
      .eq('active', true)
    if (!error) setHasKnownAccounts((count || 0) > 0)
  }

  // Honduras no tiene horario de verano — el desfase con UTC es siempre -6,
  // así que se puede calcular el inicio del día local sin librerías de
  // zona horaria.
  function startOfTodayHonduras() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Tegucigalpa', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date())
    const get = (type) => parts.find((p) => p.type === type)?.value
    return `${get('year')}-${get('month')}-${get('day')}T00:00:00-06:00`
  }

  async function loadConfirmedToday() {
    const { data, error } = await supabase.rpc('list_confirmed_today', {
      p_organization_id: membership.organization_id,
      p_since: startOfTodayHonduras()
    })
    if (!error) setConfirmedToday(data || [])
  }

  async function loadQueue() {
    setLoading(true)
    setError(null)
    const { data, error } = await supabase
      .from('payment_records')
      .select(`
        id, amount, currency, reference_raw, notes, bank, account_last4,
        verification_status, processing_status, customer_waiting, version, created_at,
        evidence_path, extraction, transaction_date, origin_bank, receiving_account_id,
        origin_account_holder, origin_account_number, destination_account_holder
      `)
      .eq('organization_id', membership.organization_id)
      .in('verification_status', ['pending', 'under_review'])
      .order('customer_waiting', { ascending: false })
      .order('transaction_date', { ascending: true, nullsFirst: false })

    if (error) {
      setError(userMessage(error))
    } else {
      setPayments(data || [])
      loadHistoryChecks(data || [])
    }
    setLoading(false)
    window.dispatchEvent(new Event('cotejo:queue-changed'))
  }

  // Busca cada comprobante en todo el historial (no solo en lo pendiente) y
  // en otras cuentas de Cotejo, sin revelar de cuáles.
  async function loadHistoryChecks(list) {
    if (!list.length) { setHistory({}); return }
    const { data } = await supabase.rpc('check_payment_records', { p_org: membership.organization_id, p_ids: list.map((p) => p.id) })
    const map = {}
    for (const row of data || []) map[row.id] = row.result
    setHistory(map)
  }

  // Fecha del banco confiable primero, sin fecha (o fecha dudosa) al final —
  // un pago sin fecha no debería enterrarse ni tampoco saltar al frente por
  // "vacío"; se trata como el caso menos informativo, no como el más urgente.
  function compareByTransactionDate(a, b) {
    const aOk = a.transaction_date && isPlausibleTransactionDate(a.transaction_date)
    const bOk = b.transaction_date && isPlausibleTransactionDate(b.transaction_date)
    if (aOk && bOk) return new Date(a.transaction_date) - new Date(b.transaction_date)
    if (aOk) return -1
    if (bOk) return 1
    return new Date(a.created_at) - new Date(b.created_at)
  }

  function sortPayments(list) {
    const arr = [...list]
    if (sortBy === 'customer_waiting') {
      arr.sort((a, b) => {
        if (a.customer_waiting !== b.customer_waiting) return a.customer_waiting ? -1 : 1
        return compareByTransactionDate(a, b)
      })
    } else if (sortBy === 'transaction_date') {
      arr.sort(compareByTransactionDate)
    } else if (sortBy === 'amount') {
      arr.sort((a, b) => Number(b.amount) - Number(a.amount))
    }
    return arr
  }

  // Búsqueda simple sobre lo que ya está cargado en memoria — la cola de
  // pendientes de una empresa no suele ser tan grande como para necesitar
  // buscar en el servidor, y así el filtro responde al instante mientras se
  // escribe.
  const filteredPayments = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    if (!term) return payments
    return payments.filter((p) => {
      const haystack = [
        p.origin_account_holder,
        p.destination_account_holder,
        p.reference_raw,
        p.bank,
        p.account_last4,
        p.notes,
        Number(p.amount).toFixed(2)
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(term)
    })
  }, [payments, searchTerm])

  const grouped = useMemo(() => {
    const groups = {}
    for (const p of filteredPayments) {
      const key = `${p.bank}${p.account_last4 ? ` (${p.account_last4})` : ''}`
      if (!groups[key]) groups[key] = []
      groups[key].push(p)
    }
    for (const key of Object.keys(groups)) {
      groups[key] = sortPayments(groups[key])
    }
    return groups
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredPayments, sortBy])

  // La referencia es lo que la IA puede comparar mejor para detectar que el
  // mismo comprobante entró dos veces (o dos personas subieron el mismo pago
  // por error) — si dos pagos pendientes del mismo banco comparten
  // referencia, es señal fuerte de duplicado y merece una alerta visible,
  // no que el contador tenga que notarlo leyendo una por una.
  const duplicateRefCounts = useMemo(() => {
    const counts = {}
    for (const p of payments) {
      if (!p.reference_raw) continue
      const key = `${p.bank}::${p.reference_raw.trim().toLowerCase()}`
      counts[key] = (counts[key] || 0) + 1
    }
    return counts
  }, [payments])

  function isDuplicateRef(p) {
    if (!p.reference_raw) return false
    const key = `${p.bank}::${p.reference_raw.trim().toLowerCase()}`
    return duplicateRefCounts[key] > 1
  }

  async function callRpc(fnName, payment, extraParams = {}) {
    setBusyId(payment.id)
    setError(null)
    try {
      const { error } = await supabase.rpc(fnName, {
        p_payment_id: payment.id,
        p_expected_version: payment.version,
        ...extraParams
      })
      if (error) throw error
      // La fila se desliza fuera antes de recargar, para que se note qué pasó.
      setLeavingId(payment.id)
      await new Promise((r) => setTimeout(r, 200))
      await Promise.all([loadQueue(), loadConfirmedToday()])
    } catch (err) {
      console.error(err)
      setError(friendlyRpcError(err.message))
    } finally {
      setBusyId(null)
      setLeavingId(null)
    }
  }

  // A diferencia de las otras acciones (que solo recargan la cola), confirmar
  // primero muestra un check animado sobre la fila y espera a que se vea
  // antes de recargar — si se recargara de inmediato, la fila desaparecería
  // sin que la animación llegara a jugarse.
  async function handleConfirm(p) {
    if (receiptWarnings(history[p.id]).length || isDuplicateRef(p)) {
      const ok = await dialog.confirm({
        title: '¿Ya lo viste en tu banca en línea?',
        message: 'Este comprobante tiene avisos. Confírmalo solo si el dinero ya aparece en tu cuenta.',
        confirmLabel: 'Sí, ya llegó · Confirmar',
        cancelLabel: 'Todavía no'
      })
      if (!ok) return
    }
    setBusyId(p.id)
    setError(null)
    try {
      const { data, error } = await supabase.rpc('confirm_payment', {
        p_payment_id: p.id,
        p_expected_version: p.version
      })
      if (error) throw error
      setFlashId(p.id)
      try { navigator.vibrate?.(12) } catch { /* sin vibración */ }
      await new Promise((resolve) => setTimeout(resolve, 650))
      await Promise.all([loadQueue(), loadConfirmedToday()])
      const confirmed = Array.isArray(data) ? data[0] : data
      showToast(`Confirmado ${p.currency} ${Number(p.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}${p.origin_account_holder ? ` · ${p.origin_account_holder}` : ''}`, {
        tone: 'success',
        duration: 6000,
        action: confirmed?.version != null ? { label: 'Deshacer', onClick: () => undoConfirm(confirmed) } : null
      })
    } catch (err) {
      console.error(err)
      setError(friendlyRpcError(err.message))
    } finally {
      setBusyId(null)
      setFlashId(null)
    }
  }
  const handleUnderReview = (p) => callRpc('mark_under_review', p)

  // Deshacer usa la misma reversión de siempre (queda en el historial con su motivo).
  async function undoConfirm(confirmed) {
    const { error } = await supabase.rpc('revert_confirmation', {
      p_payment_id: confirmed.id,
      p_expected_version: confirmed.version,
      p_reason: 'Deshecho justo después de confirmar'
    })
    if (error) { showToast(friendlyRpcError(error.message), { tone: 'error' }); return }
    await Promise.all([loadQueue(), loadConfirmedToday()])
    showToast('Listo, volvió a "Por confirmar"')
  }

  function checksFor(p) {
    const rows = []
    if (hasKnownAccounts) {
      rows.push(p.receiving_account_id
        ? { ok: true, label: 'Cuenta destino', value: 'Es tu cuenta' }
        : { ok: false, label: 'Cuenta destino', value: 'No es ninguna de tus cuentas' })
    }
    if (p.reference_raw) {
      const h = history[p.id]
      const seen = isDuplicateRef(p) || (h && ((h.same_org || []).length > 0 || h.elsewhere?.count > 0))
      rows.push(seen
        ? { ok: false, label: 'Referencia', value: 'Ya se había presentado' }
        : { ok: true, label: 'Referencia', value: h ? 'No se repite en tu historial' : 'No se repite' })
    }
    if (!p.transaction_date) rows.push({ ok: false, label: 'Fecha', value: 'No se detectó' })
    else if (!isPlausibleTransactionDate(p.transaction_date)) rows.push({ ok: false, label: 'Fecha', value: 'Parece incorrecta' })
    else rows.push({ ok: true, label: 'Fecha', value: parseLocalDate(p.transaction_date).toLocaleDateString('es-HN', { day: 'numeric', month: 'short' }).replace('.', '') })
    const iaAmount = p.extraction?.amount
    if (iaAmount != null && iaAmount !== '') {
      const same = Math.abs(Number(iaAmount) - Number(p.amount)) < 0.005
      rows.push(same
        ? { ok: true, label: 'Monto', value: 'Igual al comprobante' }
        : { ok: false, label: 'Monto', value: `El comprobante dice ${Number(iaAmount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}` })
    }
    return rows
  }

  async function handleNotFound(p) {
    const reason = await dialog.prompt({
      title: 'No aparece en el banco',
      detail: [
        `${p.currency} ${Number(p.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}`,
        p.origin_account_holder,
        p.bank,
        p.transaction_date ? parseLocalDate(p.transaction_date).toLocaleDateString('es-HN') : null
      ].filter(Boolean).join(' · '),
      message: '¿Por qué no aparece este pago? Queda en el historial.',
      placeholder: 'Ej.: revisé el 21 y el 22 de nov. y no está',
      multiline: true,
      required: true,
      confirmLabel: 'Marcar no encontrado',
      danger: true
    })
    if (reason === null) return
    callRpc('mark_not_found', p, { p_reason: reason })
  }

  function duplicateCandidatesFor(p) {
    return payments
      .filter((other) => other.id !== p.id && other.bank === p.bank)
      .map((other) => ({ ...other, sameReference: isDuplicateRef(p) && isDuplicateRef(other) }))
      .sort((a, b) => (a.sameReference === b.sameReference ? 0 : a.sameReference ? -1 : 1))
  }

  async function handleConfirmDuplicate(originalId) {
    if (!duplicatePayment) return
    await callRpc('void_as_duplicate', duplicatePayment, { p_original_payment_id: originalId })
    setDuplicatePayment(null)
  }

  async function handleRevertConfirmation(reason) {
    if (!revertingPayment) return
    await callRpc('revert_confirmation', revertingPayment, { p_reason: reason })
    setRevertingPayment(null)
  }

  if (loading) {
    return (
      <div className="container">
        <h2 style={{ marginTop: 0 }}>Entradas por confirmar</h2>
        <SkeletonPaymentList rows={5} />
      </div>
    )
  }

  return (
    <div className="container">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        {embedded ? <p className="hub-intro" style={{ margin: 0, flex: 1 }}>Registrados por tu equipo.</p> : <h2 style={{ marginTop: 0, marginBottom: 0 }}>Entradas por confirmar</h2>}
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, maxWidth: '100%', minWidth: 0 }}>
          <span style={{ opacity: 0.6, whiteSpace: 'nowrap' }}>Ordenar por</span>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="select-sm"
          >
            <option value="customer_waiting">Cliente esperando primero</option>
            <option value="transaction_date">Fecha del banco (más antigua primero)</option>
            <option value="amount">Monto (mayor primero)</option>
          </select>
        </label>
      </div>

      {payments.length > 0 && (
        <div style={{ position: 'relative', margin: '14px 0 20px' }}>
          <IconSearch
            width={16} height={16}
            style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', opacity: 0.4 }}
          />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Buscar por nombre, monto, referencia o banco..."
            style={{ width: '100%', padding: '9px 34px', fontSize: 14 }}
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              aria-label="Limpiar búsqueda"
              style={{
                position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
                background: 'none', border: 'none', cursor: 'pointer', padding: 4, opacity: 0.5, display: 'flex'
              }}
            >
              <IconClose width={14} height={14} />
            </button>
          )}
        </div>
      )}

      {error && <p className="error-text">{error}</p>}

      {confirmedToday.length > 0 && (
        <div className="card" style={{ marginBottom: 20 }}>
          <button
            type="button"
            onClick={() => setShowConfirmed((v) => !v)}
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%',
              background: 'none', border: 'none', cursor: 'pointer', padding: 0, font: 'inherit', color: 'inherit'
            }}
          >
            <strong style={{ fontSize: 14 }}>Confirmados hoy ({confirmedToday.length})</strong>
            <span style={{ fontSize: 12, opacity: 0.6 }}>{showConfirmed ? 'Ocultar ▲' : 'Ver ▼'}</span>
          </button>
          {showConfirmed && (
            <div className="payment-list" style={{ marginTop: 12 }}>
              {confirmedToday.map((c) => (
                <div key={c.id} className="payment-row" style={{ flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <div className="amount" style={{ fontSize: 14 }}>
                      {c.currency} {Number(c.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
                      {c.origin_account_holder ? ` — ${c.origin_account_holder}` : ''}
                    </div>
                    <div className="meta">
                      Confirmado por {c.confirmed_by_email} a las {new Date(c.verified_at).toLocaleTimeString('es-HN')}
                      {c.reference_raw ? ` · ref: ${c.reference_raw}` : ''}
                    </div>
                    {c.self_confirmed && (
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--amber)', marginTop: 2 }}>
                        ⚠ Autoconfirmado por el propietario — sin doble revisión
                      </div>
                    )}
                  </div>
                  <button
                    className="btn btn-secondary"
                    disabled={busyId === c.id}
                    onClick={() => setRevertingPayment(c)}
                  >
                    Deshacer
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {payments.length === 0 ? (
        <div className="empty-state-friendly">
          <IconCheckCircle width={36} height={36} />
          <div className="title">¡Todo al día!</div>
          <div className="subtitle">No hay entradas por confirmar en este momento.</div>
        </div>
      ) : filteredPayments.length === 0 ? (
        <div className="empty-state-friendly">
          <IconSearch width={36} height={36} />
          <div className="title">Sin resultados</div>
          <div className="subtitle">Nada coincide con "{searchTerm}" — probá con otro nombre, monto o referencia.</div>
        </div>
      ) : (
        Object.entries(grouped).map(([bankLabel, items]) => (
          <div key={bankLabel}>
            <div className="group-header">{bankLabel} <span style={{ opacity: 0.5, fontWeight: 400 }}>({items.length})</span></div>
            <div className="payment-list">
              {items.map((p) => (
                <div
                  key={p.id}
                  className={`payment-row payment-row-with-thumb${flashId === p.id ? ' payment-row-confirmed-flash' : ''}${leavingId === p.id ? ' row-leaving' : ''}`}
                  style={{ flexWrap: 'wrap', gap: 12 }}
                >
                  {flashId === p.id && (
                    <div className="confirm-flash-overlay">
                      <IconCheckCircle width={40} height={40} />
                    </div>
                  )}
                  <div className="pay-card">
                    <div className="pay-top">
                      <span className="pay-meta">Registrado {formatWhen(p.created_at)}</span>
                      <span className={`status-pill status-${p.verification_status}`}>
                        {STATUS_LABELS[p.verification_status] || p.verification_status}
                      </span>
                    </div>
                    <div className="pay-main">
                      <div style={{ minWidth: 0 }}>
                        <div className="pay-amount">{p.currency} {Number(p.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}</div>
                        {p.origin_account_holder && <div className="pay-name">{p.origin_account_holder}</div>}
                        {p.customer_waiting && <span className="pay-waiting">Cliente esperando</span>}
                      </div>
                      <EvidenceThumb path={p.evidence_path} onClick={() => setViewingPayment(p)} />
                    </div>
                    <div className="pay-checks">
                      <div className="pay-checks-head">
                        <span>{p.extraction ? 'Cotejo revisó' : 'Revisión'}</span>
                        {p.evidence_path && (
                          <button type="button" className="link-btn" onClick={() => setViewingPayment(p)}>Ver comprobante</button>
                        )}
                      </div>
                      {checksFor(p).map((c) => (
                        <div key={c.label} className={`pay-check ${c.ok ? 'is-ok' : 'is-warn'}`}>
                          <span className="pay-check-label">{c.label}</span>
                          <span className="pay-check-value">{c.ok ? '✓' : '⚠'} {c.value}</span>
                        </div>
                      ))}
                      {p.reference_raw && <div className="pay-ref">Ref. {p.reference_raw}</div>}
                      {p.notes && <div className="pay-ref">{p.notes}</div>}
                    </div>
                    <ReceiptAlerts result={history[p.id]} compact />
                    <div className="pay-actions">
                      <button className="btn btn-primary" disabled={busyId === p.id} onClick={() => handleConfirm(p)}>
                        Confirmar
                      </button>
                      <button className="btn btn-secondary" disabled={busyId === p.id} onClick={() => setProblemPayment(p)}>
                        Hay un problema
                      </button>
                    </div>
                    {!receiptWarnings(history[p.id]).length && <BankHint />}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))
      )}

      {problemPayment && (
        <div className="sheet-backdrop" onClick={() => setProblemPayment(null)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="problem-title" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" aria-hidden="true" />
            <h3 id="problem-title" className="sheet-title">¿Qué pasa con este pago?</h3>
            <p className="sheet-sub">
              {problemPayment.currency} {Number(problemPayment.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
              {problemPayment.origin_account_holder ? ` · ${problemPayment.origin_account_holder}` : ''}
            </p>
            <button type="button" className="sheet-option" onClick={() => { const p = problemPayment; setProblemPayment(null); handleNotFound(p) }}>
              <span className="sheet-option-title">No aparece en el banco</span>
              <span className="sheet-option-hint">Lo marcas como no encontrado y escribes por qué.</span>
            </button>
            <button type="button" className="sheet-option" onClick={() => { const p = problemPayment; setProblemPayment(null); setDuplicatePayment(p) }}>
              <span className="sheet-option-title">Ya se registró antes</span>
              <span className="sheet-option-hint">Es el mismo comprobante repetido. Eliges cuál es el original.</span>
            </button>
            {problemPayment.verification_status !== 'under_review' && (
              <button type="button" className="sheet-option" onClick={() => { const p = problemPayment; setProblemPayment(null); handleUnderReview(p) }}>
                <span className="sheet-option-title">Lo reviso después</span>
                <span className="sheet-option-hint">Queda aparte como "En revisión", sin avisarle a nadie.</span>
              </button>
            )}
            {canMove && (
              <button type="button" className="sheet-option" onClick={() => { const p = problemPayment; setProblemPayment(null); setMoving({ payment: p, kind: 'pago' }) }}>
                <span className="sheet-option-title">Es una salida: yo pagué</span>
                <span className="sheet-option-hint">Lo guardas en un grupo de Salidas. No necesita confirmarse.</span>
              </button>
            )}
            {canMove && (memberships || []).filter((m) => ['propietario', 'admin', 'contador'].includes(m.role) && m.organization_id !== membership.organization_id).length > 0 && (
              <button type="button" className="sheet-option" onClick={() => { const p = problemPayment; setProblemPayment(null); setMoving({ payment: p, kind: 'cobro' }) }}>
                <span className="sheet-option-title">Va en otra de mis empresas</span>
                <span className="sheet-option-hint">Lo mueves como entrada a la empresa correcta.</span>
              </button>
            )}
            <button type="button" className="btn btn-secondary sheet-cancel" onClick={() => setProblemPayment(null)}>Cancelar</button>
          </div>
        </div>
      )}

      {moving && (
        <MovePaymentSheet
          payment={moving.payment}
          kind={moving.kind}
          memberships={memberships}
          currentOrgId={membership.organization_id}
          onClose={() => setMoving(null)}
          onDone={() => { const id = moving.payment.id; setMoving(null); setPayments((list) => list.filter((x) => x.id !== id)) }}
        />
      )}

      {viewingPayment && (
        <EvidenceModal payment={viewingPayment} onClose={() => setViewingPayment(null)} />
      )}

      {duplicatePayment && (
        <DuplicateModal
          payment={duplicatePayment}
          candidates={duplicateCandidatesFor(duplicatePayment)}
          busy={busyId === duplicatePayment.id}
          onConfirm={handleConfirmDuplicate}
          onClose={() => setDuplicatePayment(null)}
        />
      )}

      {revertingPayment && (
        <RevertConfirmationModal
          payment={revertingPayment}
          busy={busyId === revertingPayment.id}
          onConfirm={handleRevertConfirmation}
          onClose={() => setRevertingPayment(null)}
        />
      )}

      {showOnboarding && <OnboardingTour onClose={() => setShowOnboarding(false)} />}
    </div>
  )
}
