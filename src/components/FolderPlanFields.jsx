import { money } from '../lib/outgoing'
import { splitCents } from '../lib/settlement'

// Número de pagos y monto de una carpeta "Mis pagos". En cuotas se puede
// escribir el monto de cada pago o el total del plan, y siempre se muestra
// la cuenta completa para que no haya sorpresas (4 × L 6,000 = L 24,000).
export function perPayment(form) {
  const typed = Number(form.installment_amount) || 0
  if (!typed) return null
  if (form.mode === 'cuotas' && form.amount_kind === 'total') {
    const n = Number(form.installments) || 0
    return n > 0 ? Math.round((typed / n) * 100) / 100 : null
  }
  return typed
}

// Total del plan tal como se escribió (en cuotas). Se guarda aparte para que
// L 1,000 en 6 pagos siga siendo L 1,000 y no L 1,000.02.
export function planTotal(form) {
  if (form.mode !== 'cuotas') return null
  const typed = Number(form.installment_amount) || 0
  const n = Number(form.installments) || 0
  if (!typed || !n) return null
  return form.amount_kind === 'total' ? Math.round(typed * 100) / 100 : Math.round(typed * n * 100) / 100
}

// "4 pagos de L 166.67 y 2 de L 166.66" cuando el total no divide exacto.
export function splitLabel(total, n, cur) {
  const parts = splitCents(total, n)
  if (!parts.length) return ''
  const hi = parts[0], lo = parts[parts.length - 1]
  const nHi = parts.filter((x) => x === hi).length
  if (hi === lo) return `${n} ${n === 1 ? 'pago' : 'pagos'} de ${money(hi, cur)}`
  return `${nHi} ${nHi === 1 ? 'pago' : 'pagos'} de ${money(hi, cur)} y ${n - nHi} de ${money(lo, cur)}`
}

export default function FolderPlanFields({ form, setForm, idPrefix = 'out' }) {
  if (form.mode === 'libre') return null
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const kind = form.amount_kind || 'cada'
  const n = Number(form.installments) || 0
  const each = perPayment(form)
  const cur = form.currency || 'HNL'
  const total = planTotal(form)
  const summary = form.mode === 'cuotas' && each && n > 0 && total
    ? `${splitLabel(total, n, cur)} · total ${money(total, cur)}`
    : null

  return (
    <>
      {form.mode === 'cuotas' && (
        <div className="field">
          <label htmlFor={`${idPrefix}N`}>Número de pagos</label>
          <input id={`${idPrefix}N`} type="number" inputMode="numeric" min="1" max="360" value={form.installments} onChange={set('installments')} required />
        </div>
      )}
      <div className="field">
        <div className="plan-amount-head">
          <label htmlFor={`${idPrefix}Amt`}>{form.mode === 'cuotas' ? (kind === 'total' ? 'Monto total' : 'Monto de cada pago') : 'Monto al mes'}</label>
          {form.mode === 'cuotas' && (
            <div className="plan-kind" role="radiogroup" aria-label="Cómo escribes el monto">
              {[['cada', 'Por pago'], ['total', 'Total']].map(([v, t]) => (
                <button key={v} type="button" role="radio" aria-checked={kind === v} className={kind === v ? 'active' : ''} onClick={() => setForm((f) => ({ ...f, amount_kind: v }))}>{t}</button>
              ))}
            </div>
          )}
        </div>
        <input id={`${idPrefix}Amt`} type="number" inputMode="decimal" step="0.01" min="0" value={form.installment_amount} onChange={set('installment_amount')} placeholder="Opcional" />
        {summary && <p className="plan-summary">{summary}</p>}
      </div>
    </>
  )
}
