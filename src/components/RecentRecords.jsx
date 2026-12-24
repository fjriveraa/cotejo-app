import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { money } from '../lib/settlement'
import { dayLabel, timeOnly } from '../lib/when'
import { IconDoc } from './icons'
import { groupNames } from '../lib/groupNames'

const LIMIT = 5
// "Ver más" alarga la misma lista hasta los últimos 30 registros.
const MORE_MAX = 30
// El ✓ solo para estados confirmados conocidos; cualquier otro estado de una entrada se muestra como pendiente.
const CONFIRMED = new Set(['confirmed', 'confirmed_manual'])
const PROBLEM = { not_found: 'No encontrado', not_confirmed: 'No confirmado', discarded: 'Descartado', rejected: 'Rechazado', reversed: 'Revertido' }

// Los últimos comprobantes de la cuenta activa: sueltos, entradas de grupos
// (también las que llegaron por enlace) y salidas, cada uno con dónde quedó.
// Con everyone=false (empleados) solo lo que registró esta persona.
export default function RecentRecords({ organizationId, membershipId, refreshKey, everyone = false }) {
  const [items, setItems] = useState(null)
  const [open, setOpen] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [capped, setCapped] = useState(false)
  // Al registrar algo nuevo, la lista vuelve a los 5 últimos.
  useEffect(() => { setExpanded(false) }, [refreshKey, organizationId, membershipId])

  useEffect(() => {
    if (!organizationId || !membershipId) return
    let alive = true
    ;(async () => {
      const max = expanded ? MORE_MAX + 1 : LIMIT + 1
      const mine = (q, col) => (everyone ? q : q.eq(col, membershipId))
      const [pr, gs, op] = await Promise.all([
        mine(supabase.from('payment_records')
          .select('id, amount, currency, reference_raw, verification_status, created_at, origin_account_holder')
          .eq('organization_id', organizationId), 'created_by')
          .order('created_at', { ascending: false }).limit(max),
        mine(supabase.from('guest_submissions')
          .select('id, amount, currency, reference_raw, status, created_at, origin_account_holder, submitter_name, registered_by, group_id, group_member_id')
          .eq('organization_id', organizationId), 'registered_by')
          .order('created_at', { ascending: false }).limit(max),
        mine(supabase.from('outgoing_payments')
          .select('id, amount, currency, reference, created_at, outgoing_folders(name, payee_name)')
          .eq('organization_id', organizationId), 'created_by')
          .order('created_at', { ascending: false }).limit(max)
      ])
      const names = await groupNames(organizationId, gs.data)
      const all = [
        ...(pr.data || []).map((r) => ({
          key: `p-${r.id}`, dir: 'in', amount: r.amount, currency: r.currency, at: r.created_at,
          ref: r.reference_raw, who: r.origin_account_holder || 'Comprobante', where: 'Sin grupo', status: r.verification_status
        })),
        ...(gs.data || []).map((r) => ({
          key: `g-${r.id}`, dir: 'in', amount: r.amount, currency: r.currency, at: r.created_at, ref: r.reference_raw,
          who: names.member[r.group_member_id] || r.origin_account_holder || r.submitter_name || 'Cliente',
          where: names.group[r.group_id] ? `Grupo ${names.group[r.group_id]}` : r.group_id ? 'En un grupo' : 'Sin grupo',
          via: !r.registered_by ? 'por enlace' : null,
          status: r.status
        })),
        ...(op.data || []).map((r) => ({
          key: `o-${r.id}`, dir: 'out', amount: r.amount, currency: r.currency, at: r.created_at, ref: r.reference,
          who: r.outgoing_folders?.payee_name || r.outgoing_folders?.name || 'Salida',
          where: r.outgoing_folders?.name ? `Proveedores › ${r.outgoing_folders.name}` : 'Salidas', status: null
        }))
      ].sort((a, b) => new Date(b.at) - new Date(a.at))
      if (!alive) return
      // Con 5 a la vista, "Ver más" solo aparece si de verdad hay un sexto.
      setHasMore(!expanded && all.length > LIMIT)
      setCapped(expanded && all.length > MORE_MAX)
      setItems(expanded ? all.slice(0, MORE_MAX) : all.slice(0, LIMIT))
      setLoadingMore(false)
    })()
    return () => { alive = false }
  }, [organizationId, membershipId, refreshKey, expanded, everyone])

  if (items === null) return null
  if (items.length === 0) {
    return (
      <div className="empty-state-friendly">
        <IconDoc width={36} height={36} />
        <div className="title">Todavía nada por aquí</div>
        <div className="subtitle">Cuando registres o recibas un comprobante, va a aparecer en esta lista.</div>
      </div>
    )
  }

  const days = []
  for (const it of items) {
    const label = dayLabel(it.at)
    if (!days.length || days[days.length - 1].label !== label) days.push({ label, rows: [] })
    days[days.length - 1].rows.push(it)
  }

  return (
    <div className="recent">
      {days.map((d) => (
        <div key={d.label} className="recent-day">
          <div className="recent-day-label">{d.label}</div>
          <div className="recent-card">
          {d.rows.map((it) => {
            const isOpen = open === it.key
            const problem = it.dir === 'in' && PROBLEM[it.status]
            const confirmed = it.dir === 'in' && CONFIRMED.has(it.status)
            const pending = it.dir === 'in' && !problem && !confirmed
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
                  <span className="recent-meta">{[it.who, it.via, timeOnly(it.at)].filter(Boolean).join(' · ')}</span>
                  <span className={`recent-where${it.where === 'Sin grupo' ? ' none' : ''}`}>{it.where}</span>
                  {isOpen && <span className="recent-ref">{it.ref ? `Referencia ${it.ref}` : 'Sin referencia'}</span>}
                </span>
                {pending ? <span className="recent-status pending">{it.status === 'under_review' ? 'En revisión' : 'Por confirmar'}</span>
                  : problem ? <span className="recent-status problem">{problem}</span>
                  : confirmed ? <span className="recent-ok" aria-label="Confirmado">✓</span>
                  : <span className="recent-ok" aria-hidden="true" />}
              </button>
            )
          })}
          </div>
        </div>
      ))}
      {hasMore && (
        <button type="button" className="recent-all" disabled={loadingMore} onClick={() => { setLoadingMore(true); setExpanded(true) }}>
          {loadingMore ? 'Cargando…' : 'Ver más'}
        </button>
      )}
      {capped && <p className="recent-end">Estos son tus últimos {MORE_MAX} registros</p>}
    </div>
  )
}
