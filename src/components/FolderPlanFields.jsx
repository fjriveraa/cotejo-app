import { money } from '../lib/outgoing'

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

export default function FolderPlanFields({ form, setForm, idPrefix = 'out' }) {
  if (form.mode === 'libre') return null
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const kind = form.amount_kind || 'cada'
  const n = Number(form.installments) || 0
  const each = perPayment(form)
  const cur = form.currency || 'HNL'
  const summary = form.mode === 'cuotas' && each && n > 0
    ? `${n} ${n === 1 ? 'pago' : 'pagos'} de ${money(each, cur)} · total ${money(each * n, cur)}`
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
