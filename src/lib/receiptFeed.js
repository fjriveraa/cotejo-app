import { supabase } from './supabase'
import { groupNames } from './groupNames'

// Una sola fuente para "todos los comprobantes de la cuenta": la usan
// Registrar (los últimos 5) y el Historial completo, así lo que se ve en un
// lado siempre cuadra con el otro.
//  - Sueltos del equipo (payment_records), entradas de grupos y por enlace
//    (guest_submissions) y salidas a proveedores (outgoing_payments).
//  - everyone=false (quien solo registra): nada más lo que registró esa persona.
//  - Paginado por fecha: `before` trae lo anterior a esa fecha.

export const CONFIRMED = new Set(['confirmed', 'confirmed_manual'])
export const STATUS_LABEL = {
  pending: 'Por confirmar', under_review: 'En revisión',
  not_found: 'No encontrado', not_confirmed: 'No confirmado', discarded: 'Descartado',
  rejected: 'Rechazado', voided: 'Anulado', reversed: 'Revertido',
}
export const PROBLEM = new Set(['not_found', 'not_confirmed', 'rejected', 'reversed'])

export async function loadFeed({ organizationId, membershipId, everyone, before = null, per = 50, team = false }) {
  const scope = (q, col) => {
    q = q.eq('organization_id', organizationId)
    if (!everyone) q = q.eq(col, membershipId)
    if (before) q = q.lt('created_at', before)
    return q.order('created_at', { ascending: false }).limit(per)
  }
  const [pr, gs, op, tm] = await Promise.all([
    scope(supabase.from('payment_records')
      .select('id, amount, currency, reference_raw, verification_status, created_at, verified_at, verified_by, origin_account_holder, duplicate_of, not_found_reason, bank, origin_bank, reversed_at, reversed_by, reversal_reason'), 'created_by'),
    scope(supabase.from('guest_submissions')
      .select('id, amount, currency, reference_raw, status, created_at, reviewed_at, reviewed_by, review_notes, origin_account_holder, submitter_name, registered_by, group_id, group_member_id, hash_seen_elsewhere, detected_bank, origin_bank'), 'registered_by'),
    scope(supabase.from('outgoing_payments')
      .select('id, amount, currency, reference, created_at, note, outgoing_folders(name, payee_name)'), 'created_by'),
    team ? supabase.rpc('list_team_members', { p_organization_id: organizationId }) : Promise.resolve({ data: [] }),
  ])
  const failed = [pr, gs, op].filter((r) => r.error).length
  const names = await groupNames(organizationId, gs.data)

  // Quién confirmó: "ti" o el nombre del correo de esa persona del equipo.
  const byMembership = {}, byUser = {}
  ;(tm.data || []).forEach((m) => {
    const n = m.membership_id === membershipId ? 'ti' : (m.email || '').split('@')[0] || null
    byMembership[m.membership_id] = n
    if (m.user_id) byUser[m.user_id] = n
  })

  const items = [
    ...(pr.data || []).map((r) => ({
      key: `p-${r.id}`, dir: 'in', amount: r.amount, currency: r.currency, at: r.created_at, ref: r.reference_raw,
      who: r.origin_account_holder || 'Comprobante', where: 'Sin grupo',
      // Una confirmación revertida vuelve a "pendiente" en la base; aquí se
      // marca aparte para que no pase por un pendiente cualquiera.
      status: r.reversed_at && r.verification_status === 'pending' ? 'reversed' : r.verification_status,
      bank: cleanBank(r.bank || r.origin_bank),
      alert: r.reversed_at ? `Confirmación revertida${byMembership[r.reversed_by] ? ` por ${byMembership[r.reversed_by]}` : ''}` : r.duplicate_of ? 'Comprobante repetido' : null,
      note: [r.reversal_reason ? `Motivo: ${r.reversal_reason}` : null, r.not_found_reason].filter(Boolean).join(' · ') || null,
      doneAt: r.verified_at, by: byMembership[r.verified_by] || null,
    })),
    ...(gs.data || []).map((r) => ({
      key: `g-${r.id}`, dir: 'in', amount: r.amount, currency: r.currency, at: r.created_at, ref: r.reference_raw,
      who: names.member[r.group_member_id] || r.origin_account_holder || r.submitter_name || 'Cliente',
      where: names.group[r.group_id] ? `Grupo ${names.group[r.group_id]}` : r.group_id ? 'En un grupo' : 'Sin grupo',
      via: !r.registered_by ? 'por enlace' : null, status: r.status,
      bank: cleanBank(r.detected_bank || r.origin_bank),
      alert: r.hash_seen_elsewhere ? 'Ya se usó en otra cuenta' : null,
      note: r.review_notes || null,
      doneAt: r.reviewed_at, by: byUser[r.reviewed_by] || null,
    })),
    ...(op.data || []).map((r) => ({
      key: `o-${r.id}`, dir: 'out', amount: r.amount, currency: r.currency, at: r.created_at, ref: r.reference,
      who: r.outgoing_folders?.payee_name || r.outgoing_folders?.name || 'Salida',
      where: r.outgoing_folders?.name ? `Proveedores › ${r.outgoing_folders.name}` : 'Salidas', status: null, bank: null,
      alert: null, note: r.note || null,
    })),
  ]

  // Corte seguro al mezclar tres listas paginadas: si una llegó al tope, lo
  // más viejo que trajo marca hasta dónde la mezcla está completa.
  let cutoff = null
  for (const r of [pr, gs, op]) {
    const rows = r.data || []
    if (rows.length === per) {
      const oldest = rows[rows.length - 1].created_at
      if (!cutoff || oldest > cutoff) cutoff = oldest
    }
  }
  const kept = (cutoff ? items.filter((it) => it.at >= cutoff) : items).sort((a, b) => (a.at < b.at ? 1 : -1))
  return { items: kept, next: cutoff, failed }
}

// El banco tal como lo escribió la persona o lo leyó el comprobante:
// "banco atlantida" y "BANCO ATLÁNTIDA" deben caer en el mismo grupo.
function cleanBank(b) {
  const t = String(b || '').trim().replace(/\s+/g, ' ')
  if (!t) return null
  return t.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase())
}

// Totales para encabezados: lo confirmado que entró y lo que salió, por moneda.
export function totalsLabel(items) {
  const inT = {}, outT = {}
  for (const it of items) {
    const cur = it.currency || 'HNL'
    if (it.dir === 'out') outT[cur] = (outT[cur] || 0) + Number(it.amount || 0)
    else if (CONFIRMED.has(it.status)) inT[cur] = (inT[cur] || 0) + Number(it.amount || 0)
  }
  const fmt = (t) => Object.entries(t).map(([c, v]) => `${c} ${v.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(' · ')
  return [Object.keys(inT).length ? `confirmado: ${fmt(inT)}` : null, Object.keys(outT).length ? `salió: ${fmt(outT)}` : null].filter(Boolean).join(' · ')
}

// Para filtros y buscador.
export function isAlert(it) {
  return Boolean(it.alert) || PROBLEM.has(it.status)
}
export function isPending(it) {
  return it.dir === 'in' && (it.status === 'pending' || it.status === 'under_review' || it.status === 'reversed')
}
export function matches(it, q) {
  if (!q) return true
  const hay = [it.who, it.where, it.bank, it.ref, it.via, it.note, String(it.amount), Number(it.amount).toFixed(2)]
    .filter(Boolean).join(' ').toLowerCase()
  const digits = q.replace(/[^\d.]/g, '')
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w.replace(/,/g, '')))
    || (digits.length >= 2 && hay.includes(digits))
}
