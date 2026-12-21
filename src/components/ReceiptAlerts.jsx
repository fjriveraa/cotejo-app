import { formatPaidOn } from '../lib/outgoing'

// Avisos de "comprobante ya visto" (función check_receipt / check_payment_records).
// La idea de Cotejo: un comprobante por WhatsApp no es dinero. Antes de
// confirmar hay que verlo en la banca en línea, y si algo no cuadra (repetido,
// viejo o usado en otra cuenta) el aviso lo dice claro.
export const OLD_DAYS = 3

const STATUS = {
  confirmed_manual: 'confirmado', confirmed: 'confirmado', approved: 'confirmado',
  pending: 'pendiente', under_review: 'en revisión', not_found: 'no encontrado',
  rejected: 'rechazado', reversed: 'revertido'
}

function when(iso) {
  if (!iso) return ''
  return formatPaidOn(String(iso).slice(0, 10)).toLowerCase()
}

export function receiptWarnings(result) {
  if (!result) return []
  const out = []
  const same = result.same_org || []
  if (same.length) {
    const m = same[0]
    const st = STATUS[m.status] ? ` (${STATUS[m.status]})` : ''
    out.push({
      tone: 'danger',
      title: same.length > 1 ? `Este comprobante ya llegó ${same.length} veces` : 'Este comprobante ya lo recibiste',
      text: `Se registró el ${when(m.created_at)}${st}${m.source === 'enlace' ? ' por enlace' : ''}. No lo cuentes dos veces.`
    })
  }
  const el = result.elsewhere || {}
  if (el.count > 0) {
    const diff = [el.name_differs && 'otro nombre', el.amount_differs && 'otro monto'].filter(Boolean)
    out.push({
      tone: 'danger',
      title: 'Ya se usó en otra cuenta de Cotejo',
      text: diff.length
        ? `Allí aparece con ${diff.join(' y ')}. Puede ser un comprobante editado.`
        : 'El mismo comprobante se presentó en otro negocio.'
    })
  }
  if (typeof result.days_old === 'number' && result.days_old > OLD_DAYS) {
    out.push({
      tone: 'warn',
      title: `Es de hace ${result.days_old} días`,
      text: 'Si es por una venta de hoy, puede ser un comprobante reusado.'
    })
  }
  return out
}

export default function ReceiptAlerts({ result, compact = false }) {
  const list = receiptWarnings(result)
  if (!list.length) return null
  return (
    <div className={`rcpt-alerts${compact ? ' is-compact' : ''}`} role="alert">
      {list.map((w) => (
        <div key={w.title} className={`rcpt-alert is-${w.tone}`}>
          <span className="rcpt-alert-icon" aria-hidden="true">{w.tone === 'danger' ? '!' : '⏱'}</span>
          <div>
            <strong>{w.title}</strong>
            <span>{w.text}</span>
          </div>
        </div>
      ))}
      <p className="rcpt-alert-cta">Revisa en tu banca en línea antes de confirmar.</p>
    </div>
  )
}

export function BankHint() {
  return (
    <p className="bank-hint">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 10h18M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18M12 3l9 5H3z" /></svg>
      Confírmalo solo después de verlo en tu banca en línea.
    </p>
  )
}
