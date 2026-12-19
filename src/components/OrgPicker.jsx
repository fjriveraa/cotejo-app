import { useEffect, useState } from 'react'
import { roleLabel } from '../lib/roles'
import { useAuth } from '../hooks/useAuth'
import { supabase } from '../lib/supabase'
import { IconChevronRight } from './icons'

const QUEUE_ROLES = ['contador', 'propietario', 'supervisor', 'admin', 'auditor']
const LAST_ORG_KEY = 'cotejo_active_org_id'
const SMALL = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'en'])
// Colores de la marca para las iniciales: cada empresa siempre sale del mismo color.
const TINTS = [
  ['#DEF1E5', '#173D2E'], ['#173D2E', '#DEF1E5'], ['#E8EFE9', '#306950'],
  ['#306950', '#FFFFFF'], ['#F3EADB', '#8A5B15'], ['#E6EEF0', '#2D5560']
]

// Los nombres se guardan en mayúsculas; en pantalla se leen mejor en tipo título.
function niceName(name) {
  return String(name || 'Empresa').toLowerCase().split(/\s+/).map((w, i) =>
    i > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)
  ).join(' ')
}
function initials(name) {
  const words = String(name || '').split(/\s+/).filter((w) => w && !SMALL.has(w.toLowerCase()))
  return ((words[0]?.[0] || '') + (words[1]?.[0] || '')).toUpperCase() || 'C'
}
function tintFor(id) {
  let h = 0
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return TINTS[h % TINTS.length]
}

// Con más de una empresa se elige a propósito antes de entrar (una vez por
// sesión): así nadie registra o confirma pagos en la empresa equivocada.
export default function OrgPicker() {
  const { memberships, confirmActiveOrg } = useAuth()
  const [pending, setPending] = useState({})
  const [choosing, setChoosing] = useState(null)
  let lastId = null
  try { lastId = localStorage.getItem(LAST_ORG_KEY) } catch { /* sin storage */ }

  // Cuántos pagos esperan en cada cuenta: lo que más ayuda a decidir a cuál entrar.
  useEffect(() => {
    let cancelled = false
    const reviewers = memberships.filter((m) => QUEUE_ROLES.includes(m.role))
    Promise.all(reviewers.map((m) => Promise.all([
      supabase.from('payment_records').select('id', { count: 'exact', head: true }).eq('organization_id', m.organization_id).in('verification_status', ['pending', 'under_review']),
      supabase.from('guest_submissions').select('id', { count: 'exact', head: true }).eq('organization_id', m.organization_id).eq('status', 'pending')
    ]).then(([a, b]) => [m.organization_id, (a.count || 0) + (b.count || 0)]).catch(() => [m.organization_id, null])))
      .then((pairs) => { if (!cancelled) setPending(Object.fromEntries(pairs)) })
    return () => { cancelled = true }
  }, [memberships])

  const sorted = [...memberships].sort((a, b) => (a.organization_id === lastId ? -1 : b.organization_id === lastId ? 1 : 0))

  function choose(id) {
    setChoosing(id)
    confirmActiveOrg(id)
  }

  return (
    <div className="picker-wrap">
      <img src="/logo.png" alt="Cotejo" className="picker-logo" />
      <h1 className="picker-title">Elige una cuenta</h1>
      <p className="picker-sub">Puedes cambiarla luego desde el menú.</p>

      <div className="picker-list" role="list">
        {sorted.map((m) => {
          const [bg, fg] = tintFor(m.organization_id)
          const count = pending[m.organization_id]
          const reviews = QUEUE_ROLES.includes(m.role)
          return (
            <button
              key={m.organization_id}
              type="button"
              role="listitem"
              className={`picker-row${choosing === m.organization_id ? ' is-choosing' : ''}`}
              onClick={() => choose(m.organization_id)}
              disabled={Boolean(choosing)}
            >
              <span className="picker-avatar" style={{ background: bg, color: fg }} aria-hidden="true">
                {initials(m.organizations?.name)}
              </span>
              <span className="picker-text">
                <span className="picker-name">{niceName(m.organizations?.name)}</span>
                <span className="picker-meta">
                  {m.organizations?.org_type === 'autonomo' ? 'Personal' : `Empresa · ${roleLabel(m.role)}`}
                  {m.organization_id === lastId && <> · Última usada</>}
                  {!reviews && <> · No revisa pagos</>}
                </span>
              </span>
              {reviews && count > 0 && <span className="picker-count" aria-label={`${count} por revisar`}>{count > 99 ? '99+' : count}</span>}
              <IconChevronRight width={18} height={18} className="picker-chevron" />
            </button>
          )
        })}
      </div>
    </div>
  )
}
