import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { SkeletonListRow } from '../components/Skeleton'
import { IconBell } from '../components/icons'
import { money } from '../lib/settlement'
import { dayLabel, timeOnly } from '../lib/when'
import { groupNames } from '../lib/groupNames'

// Historial de los últimos 7 días, armado con los pagos mismos. Antes salía de
// los avisos de cada persona, y al dueño que confirma no le llega el aviso de
// "pago confirmado" (va a quien lo registró): por eso salía vacío.
//  - Cada entrada confirmada o revertida: monto, quién pagó, quién la confirmó y la hora.
//  - Alertas: no encontrado en el banco, repetido, usado en otra cuenta, descartado.
const DAYS = 7

const LOOK = {
  confirmed: { icon: '✓', cls: 'ok' },
  reversed: { icon: '↺', cls: 'warn', badge: 'Revertido' },
  not_found: { icon: '!', cls: 'danger', badge: 'No encontrado' },
  repeated: { icon: '!', cls: 'danger', badge: 'Repetido' },
  elsewhere: { icon: '!', cls: 'danger', badge: 'En otra cuenta' },
  discarded: { icon: '–', cls: 'warn', badge: 'Descartado' },
  not_confirmed: { icon: '–', cls: 'warn', badge: 'No confirmado' },
  alert: { icon: '!', cls: 'warn', badge: 'Alerta' }
}

export default function RecentActivity({ onSeen }) {
  const { membership, user } = useAuth()
  const [items, setItems] = useState(null)
  const [error, setError] = useState(null)
  const [open, setOpen] = useState(null)

  useEffect(() => {
    if (!membership) return
    let cancelled = false
    ;(async () => {
      const org = membership.organization_id
      const since = new Date(Date.now() - DAYS * 86400000).toISOString()
      const [pr, gs, team, notif] = await Promise.all([
        supabase.from('payment_records')
          .select('id, amount, currency, reference_raw, verification_status, verified_at, verified_by, reversed_at, reversed_by, reversal_reason, not_found_reason, updated_at, created_at, origin_account_holder, duplicate_of')
          .eq('organization_id', org)
          .or(`verified_at.gte.${since},reversed_at.gte.${since},and(verification_status.eq.not_found,updated_at.gte.${since}),and(duplicate_of.not.is.null,created_at.gte.${since})`)
          .limit(200),
        supabase.from('guest_submissions')
          .select('id, amount, currency, reference_raw, status, reviewed_at, reviewed_by, review_notes, created_at, origin_account_holder, submitter_name, hash_seen_elsewhere, group_id, group_member_id')
          .eq('organization_id', org)
          .or(`reviewed_at.gte.${since},and(hash_seen_elsewhere.eq.true,created_at.gte.${since})`)
          .limit(200),
        supabase.rpc('list_team_members', { p_organization_id: org }),
        // Lo que solo llega como aviso (revertidos de enlace, alertas de riesgo).
        supabase.from('notifications')
          .select('id, type, title, body, created_at')
          .eq('membership_id', membership.id)
          .in('type', ['confirmation_reversed', 'risk_flag'])
          .gte('created_at', since)
          .limit(50)
      ])
      if (cancelled) return
      const names = await groupNames(org, gs.data)
      if (cancelled) return
      if (pr.error && gs.error) { setError('No se pudo cargar el historial. Revisa tu conexión.'); setItems([]); return }

      // Quién confirmó: "ti" o el nombre del correo de esa persona del equipo.
      const byMembership = {}, byUser = {}
      ;(team.data || []).forEach((m) => {
        const p = { n: (m.email || '').split('@')[0], me: m.membership_id === membership.id }
        byMembership[m.membership_id] = p
        if (m.user_id) byUser[m.user_id] = p
      })
      if (user?.id) byUser[user.id] = { me: true }
      byMembership[membership.id] = { me: true }
      const who = (p) => (!p ? null : p.me ? 'ti' : p.n || null)

      const out = []
      ;(pr.data || []).forEach((r) => {
        const base = { amount: r.amount, currency: r.currency, ref: r.reference_raw, payer: r.origin_account_holder || 'Comprobante suelto' }
        if (r.verified_at && r.verified_at >= since && !r.reversed_at) {
          out.push({ ...base, key: `pc-${r.id}`, kind: 'confirmed', at: r.verified_at, by: who(byMembership[r.verified_by]) })
        }
        if (r.reversed_at && r.reversed_at >= since) {
          out.push({ ...base, key: `pr-${r.id}`, kind: 'reversed', at: r.reversed_at, by: who(byMembership[r.reversed_by]), note: r.reversal_reason })
        }
        if (r.verification_status === 'not_found' && r.updated_at >= since) {
          out.push({ ...base, key: `pn-${r.id}`, kind: 'not_found', at: r.updated_at, note: r.not_found_reason })
        }
        if (r.duplicate_of && r.created_at >= since) {
          out.push({ ...base, key: `pd-${r.id}`, kind: 'repeated', at: r.created_at })
        }
      })
      ;(gs.data || []).forEach((r) => {
        const payer = names.member[r.group_member_id] || r.origin_account_holder || r.submitter_name || 'Cliente'
        const base = { amount: r.amount, currency: r.currency, ref: r.reference_raw, payer: [payer, names.group[r.group_id]].filter(Boolean).join(' · ') }
        if (r.reviewed_at && r.reviewed_at >= since && ['confirmed', 'discarded', 'not_confirmed'].includes(r.status)) {
          out.push({ ...base, key: `g-${r.id}`, kind: r.status, at: r.reviewed_at, by: who(byUser[r.reviewed_by]), note: r.status === 'confirmed' ? null : r.review_notes })
        }
        if (r.hash_seen_elsewhere && r.created_at >= since) {
          out.push({ ...base, key: `ge-${r.id}`, kind: 'elsewhere', at: r.created_at })
        }
      })
      ;(notif.data || []).forEach((n) => {
        out.push({ key: `n-${n.id}`, kind: n.type === 'confirmation_reversed' ? 'reversed' : 'alert', at: n.created_at, title: n.title, note: n.body })
      })
      out.sort((a, b) => new Date(b.at) - new Date(a.at))
      setItems(out)

      // Al abrir la sección, los avisos informativos se dan por vistos.
      const { data: unread } = await supabase.from('notifications').select('id')
        .eq('membership_id', membership.id).eq('read', false)
        .not('type', 'in', '(payment_pending,guest_submission)')
      const ids = (unread || []).map((n) => n.id)
      if (ids.length) {
        await supabase.from('notifications').update({ read: true }).in('id', ids)
        onSeen && onSeen()
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membership?.id])

  if (items === null) {
    return <div className="container"><SkeletonListRow /><SkeletonListRow /><SkeletonListRow /></div>
  }

  const days = []
  for (const it of items) {
    const label = dayLabel(it.at)
    if (!days.length || days[days.length - 1].label !== label) days.push({ label, rows: [] })
    days[days.length - 1].rows.push(it)
  }

  return (
    <div className="container">
      {error && <p className="error-text">{error}</p>}
      {!error && items.length === 0 && (
        <div className="empty-state-friendly">
          <IconBell width={34} height={34} />
          <div className="title">Todo tranquilo</div>
          <div className="subtitle">Aquí verás las entradas confirmadas, las revertidas y las alertas de los últimos 7 días.</div>
        </div>
      )}
      <div className="recent">
        {days.map((d) => (
          <div key={d.label} className="recent-day">
            <div className="recent-day-label">{d.label}</div>
            <div className="recent-card">
              {d.rows.map((it) => {
                const look = LOOK[it.kind] || LOOK.alert
                const isOpen = open === it.key
                const verb = { reversed: ['revirtió', 'lo revertiste'], confirmed: ['confirmó', 'lo confirmaste'] }[it.kind] || ['lo revisó', 'lo revisaste']
                const byText = it.by ? (it.by === 'ti' ? verb[1] : `${verb[0]} ${it.by}`) : null
                const meta = it.title ? [it.note, timeOnly(it.at)].filter(Boolean).join(' · ') : [it.payer, byText, timeOnly(it.at)].filter(Boolean).join(' · ')
                const detail = [it.ref ? `Referencia ${it.ref}` : (it.title ? null : 'Sin referencia'), it.title ? null : it.note].filter(Boolean).join(' · ')
                return (
                  <button key={it.key} type="button" className={`recent-row${isOpen ? ' open' : ''}`}
                    onClick={() => setOpen(isOpen ? null : it.key)} aria-expanded={isOpen}>
                    <span className={`hist-icon is-${look.cls}`} aria-hidden="true">{look.icon}</span>
                    <span className="recent-main">
                      <span className={`recent-amount${it.title ? ' hist-title' : ''}`}>{it.title || money(it.amount, it.currency)}</span>
                      <span className="recent-meta">{meta}</span>
                      {isOpen && detail && <span className="recent-ref">{detail}</span>}
                    </span>
                    {look.badge && <span className={`recent-status hist-badge is-${look.cls}`}>{look.badge}</span>}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
