import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import AccountantQueue from './AccountantQueue'
import GuestQueue from './GuestQueue'

// Por confirmar: solo la bandeja de lo que espera confirmación (pagos del
// equipo y comprobantes que llegan por enlace); cada cosa desaparece sola al
// resolverse. Lo ya resuelto vive en el Historial completo (/historial).
export default function QueueHub() {
  const { membership } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const orgId = membership?.organization_id
  const explicitGuests = location.pathname.startsWith('/comprobantes-invitados')
  const [sub, setSub] = useState(explicitGuests ? 'invitados' : null)
  const [counts, setCounts] = useState({ pagos: null, invitados: null })
  const [newAlerts, setNewAlerts] = useState(0)

  async function loadCounts() {
    if (!orgId) return null
    const [{ count: p }, { count: g }, { count: a }] = await Promise.all([
      supabase.from('payment_records').select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId).in('verification_status', ['pending', 'under_review']),
      supabase.from('guest_submissions').select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId).eq('status', 'pending'),
      // Alertas de riesgo y revertidos sin ver: el aviso lleva al Historial.
      supabase.from('notifications').select('id', { count: 'exact', head: true })
        .eq('membership_id', membership.id).eq('read', false)
        .in('type', ['risk_flag', 'confirmation_reversed'])
    ])
    const c = { pagos: p || 0, invitados: g || 0 }
    setCounts(c)
    setNewAlerts(a || 0)
    return c
  }

  useEffect(() => {
    loadCounts().then((c) => {
      if (!c) return
      if (!sub) setSub(c.pagos === 0 && c.invitados > 0 ? 'invitados' : 'pagos')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId])

  useEffect(() => {
    const h = () => loadCounts()
    window.addEventListener('cotejo:queue-changed', h)
    return () => window.removeEventListener('cotejo:queue-changed', h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId])

  const pending = (counts.pagos || 0) + (counts.invitados || 0)

  function chooseSub(next) {
    setSub(next)
    navigate(next === 'invitados' ? '/comprobantes-invitados' : '/cola', { replace: true })
    loadCounts()
  }

  return (
    <>
      <div className="container seg-container">
        <div className="queue-head">
          <h2>Por confirmar{pending > 0 && <span className="seg-count">{pending}</span>}</h2>
          <Link to="/historial" className="queue-history-link">Historial ›</Link>
        </div>
        {newAlerts > 0 && (
          <Link to="/historial" className="queue-alerts-link">
            <span aria-hidden="true">!</span> {newAlerts === 1 ? '1 alerta de seguridad nueva' : `${newAlerts} alertas de seguridad nuevas`} · Ver ›
          </Link>
        )}
        <div className="sub-pills">
          <button type="button" className={`sub-pill${sub === 'pagos' ? ' active' : ''}`} onClick={() => chooseSub('pagos')}>
            Del equipo{counts.pagos > 0 && <b>{counts.pagos}</b>}
          </button>
          <button type="button" className={`sub-pill${sub === 'invitados' ? ' active' : ''}`} onClick={() => chooseSub('invitados')}>
            Por enlace{counts.invitados > 0 && <b>{counts.invitados}</b>}
          </button>
        </div>
      </div>
      {sub && (sub === 'invitados' ? <GuestQueue embedded /> : <AccountantQueue embedded />)}
    </>
  )
}
