import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { dateLabel, todayKey } from '../lib/installments'
import { useDialog } from '../hooks/useDialog'
import { displayName } from '../lib/names'
import { userMessage } from '../lib/friendlyErrors'

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

// Los nombres se guardan en mayúsculas; en mensajes se leen en oración.
export function niceName(s) {
  const t = String(s || '').trim()
  if (/[a-záéíóúñ]/.test(t)) return t
  const low = t.toLowerCase()
  return low.charAt(0).toUpperCase() + low.slice(1)
}

function firstName(s) {
  const t = niceName(s)
  if (/^(casa|apto|apartamento|local|lote|unidad|depto)\b/i.test(t) || /\d/.test(t)) return t
  return t.split(/\s+/)[0] || t
}

const money = (n) => `L ${Number(n || 0).toLocaleString('es-HN', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`

// Texto amable para recordar por WhatsApp (el enlace se agrega después).
export function reminderText({ group, member, inst, exp }) {
  const who = firstName(member.display_name)
  const name = niceName(group.name)
  if (group.period_type === 'installments' && inst?.n) {
    const k = Math.min(inst.paid + 1, inst.n)
    return `Hola ${who} 👋 Te recuerdo la cuota ${k} de ${inst.n} de ${name} (${money(inst.cuota)})${inst.nextDue ? `, ${inst.nextDue < todayKey() ? 'venció' : 'vence'} el ${dateLabel(inst.nextDue)}` : ''}. Aquí subes tu comprobante:`
  }
  if (group.period_type === 'monthly') {
    const mes = MONTHS[new Date().getMonth()]
    return `Hola ${who} 👋 Te recuerdo el pago de ${name} de ${mes}${exp ? ` (${money(exp)})` : ''}. Aquí subes tu comprobante:`
  }
  return `Hola ${who} 👋 Te recuerdo el pago de ${name}${exp ? ` (${money(exp)})` : ''}. Aquí subes tu comprobante:`
}

export function MemberEditSheet({ member, contact, link, groupDefault, onClose, onSaved }) {
  const [name, setName] = useState(member.display_name || '')
  const [identifier, setIdentifier] = useState(member.identifier || '')
  const [phone, setPhone] = useState(member.contact || '')
  const [email, setEmail] = useState(contact?.email || '')
  const [amount, setAmount] = useState(member.expected_amount != null ? String(member.expected_amount) : '')
  const [remind, setRemind] = useState(!contact?.reminders_opt_out)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const dialog = useDialog()

  async function disconnect() {
    const ok = await dialog.confirm({ title: `¿Desconectar de ${displayName(link.payer_name)}?`, message: 'Sus pagos nuevos ya no te llegarán solos. Lo que ya se registró queda en las dos cuentas.', confirmLabel: 'Desconectar', danger: true })
    if (!ok) return
    setBusy(true)
    const { error: err } = await supabase.rpc('disconnect_payment_link', { p_link_id: link.link_id })
    setBusy(false)
    if (err) { setError(userMessage(err)); return }
    onSaved()
  }

  async function save(e) {
    e.preventDefault()
    setError(null)
    const mail = email.trim().toLowerCase()
    if (mail && !EMAIL_RE.test(mail)) { setError('Ese correo no parece válido.'); return }
    setBusy(true)
    const { error: err } = await supabase.rpc('update_payment_group_member', {
      p_member_id: member.member_id,
      p_display_name: name.trim(),
      p_identifier: identifier.trim() || null,
      p_contact: phone.trim() || null,
      p_email: mail || null,
      p_expected_amount: amount === '' ? null : Number(amount),
      p_reminders_opt_out: !remind
    })
    setBusy(false)
    if (err) { setError(userMessage(err)); return }
    onSaved()
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form className="sheet" role="dialog" aria-modal="true" aria-labelledby="mem-edit-title" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="sheet-grip" aria-hidden="true" />
        <h3 id="mem-edit-title" className="sheet-title">Editar persona</h3>
        {link && (
          <div className="link-box">
            <span className="link-box-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" /><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" /></svg>
            </span>
            <span className="link-box-text"><strong>Conectado con la carpeta de {displayName(link.payer_name)}</strong>Sus pagos te llegan solos a Por confirmar.</span>
            <button type="button" className="link-btn link-box-off" onClick={disconnect} disabled={busy}>Desconectar</button>
          </div>
        )}
        <div className="field">
          <label htmlFor="meName">Nombre</label>
          <input id="meName" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
        </div>
        <div className="field">
          <label htmlFor="meId">Identificador (opcional)</label>
          <input id="meId" value={identifier} onChange={(e) => setIdentifier(e.target.value)} maxLength={60} placeholder='ej. "Casa 4", "Depto 2B"' />
        </div>
        <div className="field">
          <label htmlFor="mePhone">WhatsApp (opcional)</label>
          <input id="mePhone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} placeholder="ej. 9876 5432" />
        </div>
        <div className="field">
          <label htmlFor="meEmail">Correo (opcional)</label>
          <input id="meEmail" type="email" inputMode="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={160} placeholder="ej. nombre@gmail.com" />
          <small className="field-hint">Para enviarle recordatorios cuando le falte pagar.</small>
        </div>
        <div className="field">
          <label htmlFor="meAmount">Monto propio (opcional)</label>
          <input id="meAmount" type="number" inputMode="decimal" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={groupDefault ? `Si lo dejas vacío: L ${Number(groupDefault).toLocaleString('es-HN')}` : 'ej. 1500'} />
        </div>
        <label className="check-row">
          <input type="checkbox" checked={remind} onChange={(e) => setRemind(e.target.checked)} />
          <span>Recibe recordatorios por correo</span>
        </label>
        {error && <p className="error-text">{error}</p>}
        <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>{busy ? 'Guardando...' : 'Guardar'}</button>
        <button type="button" className="btn btn-secondary sheet-cancel" onClick={onClose}>Cancelar</button>
      </form>
    </div>
  )
}

const TIMINGS = [
  { id: 'before3', label: '3 días antes' },
  { id: 'due', label: 'El día que vence' },
  { id: 'after2', label: '2 días después' },
  { id: 'weekly', label: 'Cada semana hasta pagar' }
]

export function BillingCard({ group, billing, withEmail, total, onSaved }) {
  const type = group.period_type
  const [count, setCount] = useState(billing?.installments || 4)
  const [firstDue, setFirstDue] = useState(billing?.first_due_date || '')
  const [dueDay, setDueDay] = useState(billing?.due_day ? String(billing.due_day) : '')
  const [on, setOn] = useState(Boolean(billing?.reminders_enabled))
  const [timing, setTiming] = useState(billing?.reminders_timing || 'before3')
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState(null)
  const hasDate = type === 'monthly' ? Boolean(dueDay) : Boolean(firstDue)

  async function save() {
    setBusy(true); setInfo(null)
    const b = await supabase.rpc('set_group_billing', {
      p_group_id: group.group_id,
      p_installments: type === 'installments' ? count : null,
      p_first_due_date: type !== 'monthly' && firstDue ? firstDue : null,
      p_due_day: type === 'monthly' && dueDay ? Number(dueDay) : null
    })
    const r = b.error ? null : await supabase.rpc('set_group_reminders', { p_group_id: group.group_id, p_enabled: on, p_timing: timing })
    setBusy(false)
    const err = b.error || r?.error
    if (err) { setInfo({ error: userMessage(err) }); return }
    setInfo({ ok: 'Guardado.' })
    onSaved()
  }

  return (
    <div className="card billing-card">
      <div className="billing-title">Fechas y recordatorios</div>
      {type === 'installments' && (
        <div className="inst-row">
          <div className="field">
            <label id="bcCountLabel">Número de pagos</label>
            <div className="stepper" role="group" aria-labelledby="bcCountLabel">
              <button type="button" aria-label="Menos pagos" onClick={() => { setCount((n) => Math.max(2, n - 1)); setInfo(null) }} disabled={count <= 2}>−</button>
              <output aria-live="polite">{count}</output>
              <button type="button" aria-label="Más pagos" onClick={() => { setCount((n) => Math.min(60, n + 1)); setInfo(null) }} disabled={count >= 60}>+</button>
            </div>
          </div>
          <div className="field">
            <label htmlFor="bcFirst">Vence la cuota 1</label>
            <input id="bcFirst" type="date" value={firstDue} onChange={(e) => { setFirstDue(e.target.value); setInfo(null) }} />
          </div>
        </div>
      )}
      {type === 'monthly' && (
        <div className="field">
          <label htmlFor="bcDay">Día de pago</label>
          <select id="bcDay" value={dueDay} onChange={(e) => { setDueDay(e.target.value); setInfo(null) }}>
            <option value="">Sin día fijo</option>
            {Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>El día {i + 1} de cada mes</option>)}
          </select>
        </div>
      )}
      {type === 'once' && (
        <div className="field">
          <label htmlFor="bcDate">Fecha límite</label>
          <input id="bcDate" type="date" value={firstDue} onChange={(e) => { setFirstDue(e.target.value); setInfo(null) }} />
        </div>
      )}

      <div className="switch-row">
        <div>
          <strong>Recordatorios por correo</strong>
          <small>Solo a quien aún no ha pagado · 9:00 a. m.</small>
        </div>
        <button type="button" role="switch" aria-checked={on} aria-label="Recordatorios por correo" className={`switch${on ? ' is-on' : ''}`} onClick={() => { setOn(!on); setInfo(null) }}><span className="switch-knob" /></button>
      </div>
      {on && (
        <>
          <div className="chip-row" role="radiogroup" aria-label="¿Cuándo se envían?">
            {TIMINGS.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={timing === t.id} className={`chip${timing === t.id ? ' active' : ''}`} onClick={() => { setTiming(t.id); setInfo(null) }}>{t.label}</button>
            ))}
          </div>
          <ul className="billing-notes">
            {!hasDate && <li className="warn">{type === 'monthly' ? 'Elige el día de pago' : type === 'installments' ? 'Pon la fecha de la cuota 1' : 'Pon la fecha límite'} para poder enviarlos.</li>}
            <li className={withEmail === 0 ? 'warn' : ''}>{withEmail} de {total} {total === 1 ? 'persona tiene' : 'personas tienen'} correo. Lo agregas con «Editar» en cada persona.</li>
            <li>Máximo uno cada 3 días por persona, con la opción de darse de baja.</li>
          </ul>
        </>
      )}
      <div className="billing-actions">
        <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>{busy ? 'Guardando...' : 'Guardar'}</button>
        {info?.ok && <span className="ok-text">{info.ok}</span>}
        {info?.error && <span className="error-text">{info.error}</span>}
      </div>
    </div>
  )
}
