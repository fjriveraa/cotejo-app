import { useState } from 'react'
import { money } from '../lib/settlement'
import { dayLabel, timeOnly } from '../lib/when'
import { CONFIRMED, STATUS_LABEL, PROBLEM } from '../lib/receiptFeed'

// La lista de comprobantes por día. Cada fila: monto, quién, dónde quedó y su
// estado; al tocarla se abren la referencia y quién la revisó.
export function byDay(items) {
  const days = []
  for (const it of items) {
    const label = dayLabel(it.at)
    if (!days.length || days[days.length - 1].label !== label) days.push({ label, rows: [] })
    days[days.length - 1].rows.push(it)
  }
  return days
}

export default function ReceiptList({ items }) {
  return (
    <div className="recent">
      {byDay(items).map((d) => (
        <div key={d.label} className="recent-day">
          <div className="recent-day-label">{d.label}</div>
          <ReceiptRows rows={d.rows} />
        </div>
      ))}
    </div>
  )
}

// Las filas de un día (o de cualquier bloque), dentro de una tarjeta.
export function ReceiptRows({ rows }) {
  const [open, setOpen] = useState(null)
  return (
          <div className="recent-card">
            {rows.map((it) => {
              const isOpen = open === it.key
              const confirmed = it.dir === 'in' && CONFIRMED.has(it.status)
              const label = it.dir === 'in' && !confirmed ? STATUS_LABEL[it.status] || 'Estado desconocido' : null
              const tone = PROBLEM.has(it.status) || !STATUS_LABEL[it.status] ? 'problem' : ['discarded', 'voided'].includes(it.status) ? 'muted' : 'pending'
              const doneBy = it.by && it.doneAt
                ? (confirmed ? (it.by === 'ti' ? 'Lo confirmaste' : `Confirmó ${it.by}`) : (it.by === 'ti' ? 'Lo revisaste' : `Revisó ${it.by}`)) + ` · ${dayLabel(it.doneAt)} ${timeOnly(it.doneAt)}`
                : null
              return (
                <button
                  key={it.key}
                  type="button"
                  className={`recent-row${isOpen ? ' open' : ''}`}
                  onClick={() => setOpen(isOpen ? null : it.key)}
                  aria-expanded={isOpen}
                >
                  <span className={`recent-arrow ${it.dir}`} aria-label={it.dir === 'in' ? 'Entrada' : 'Salida'}>{it.dir === 'in' ? '↓' : '↑'}</span>
                  <span className="recent-main">
                    <span className="recent-amount">{money(it.amount, it.currency)}</span>
                    <span className="recent-meta">{[it.who, it.bank, it.via, timeOnly(it.at)].filter(Boolean).join(' · ')}</span>
                    <span className={`recent-where${it.where === 'Sin grupo' ? ' none' : ''}`}>{it.where}</span>
                    {it.alert && <span className="recent-alert">⚠ {it.alert}</span>}
                    {isOpen && <span className="recent-ref">{it.ref ? `Referencia ${it.ref}` : 'Sin referencia'}</span>}
                    {isOpen && doneBy && <span className="recent-ref">{doneBy}</span>}
                    {isOpen && it.note && <span className="recent-ref">{it.note}</span>}
                  </span>
                  {label ? <span className={`recent-status ${tone}`}>{label}</span>
                    : confirmed ? <span className="recent-ok" aria-label="Confirmado">✓</span>
                    : <span className="recent-ok" aria-hidden="true" />}
                </button>
              )
            })}
          </div>
  )
}
