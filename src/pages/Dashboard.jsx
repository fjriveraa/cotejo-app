import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import AccessControlNotice from '../components/AccessControlNotice'
import { IconShield } from '../components/icons'

// Mensajes de verificación: solo se muestran cuando hace falta actuar
// (pendiente o rechazada). Una vez verificada, esta alerta desaparece sola.
const VERIFICATION_ALERTS = {
  pending: { text: 'Tu empresa está en revisión. Te avisamos apenas quede verificada.', personal: 'Tu identidad está en revisión. Te avisamos apenas quede verificada.', color: 'var(--amber)', bg: 'rgba(138, 91, 21, 0.1)' },
  rejected: { text: 'La verificación de tu empresa fue rechazada. Revisa los documentos y vuelve a enviarlos.', personal: 'La verificación de tu identidad fue rechazada. Revisa los documentos y vuelve a enviarlos.', color: 'var(--rust-text)', bg: 'rgba(166, 58, 54, 0.1)' }
}

function waitingFor(iso) {
  const min = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  if (min < 60) return `${min} min`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h`
  const d = Math.round(h / 24)
  return d === 1 ? '1 día' : `${d} días`
}

function greeting() {
  const hour = new Date().getHours()
  if (hour < 12) return 'Buenos días'
  if (hour < 19) return 'Buenas tardes'
  return 'Buenas noches'
}

// Punto de partida real al entrar a Cotejo: un vistazo de la situación
// antes de meterse a trabajar, en vez de aterrizar directo en una bandeja
// de pendientes sin contexto.
export default function Dashboard() {
  const { membership } = useAuth()
  const [counts, setCounts] = useState({ payments: 0, guests: 0, confirmedToday: 0, oldest: null })
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!membership) return
    let cancelled = false

    async function load() {
      setLoading(true)
      const todayStart = new Date()
      todayStart.setHours(0, 0, 0, 0)

      const [{ count: payments }, { count: guests }, { count: confirmedToday }, oldestPay, oldestGuest] = await Promise.all([
        supabase
          .from('payment_records')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', membership.organization_id)
          .in('verification_status', ['pending', 'under_review']),
        supabase
          .from('guest_submissions')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', membership.organization_id)
          .eq('status', 'pending'),
        supabase
          .from('payment_records')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', membership.organization_id)
          .eq('verification_status', 'confirmed_manual')
          .gte('verified_at', todayStart.toISOString()),
        supabase
          .from('payment_records')
          .select('created_at')
          .eq('organization_id', membership.organization_id)
          .in('verification_status', ['pending', 'under_review'])
          .order('created_at', { ascending: true })
          .limit(1),
        supabase
          .from('guest_submissions')
          .select('created_at')
          .eq('organization_id', membership.organization_id)
          .eq('status', 'pending')
          .order('created_at', { ascending: true })
          .limit(1)
      ])
      const oldest = [oldestPay?.data?.[0]?.created_at, oldestGuest?.data?.[0]?.created_at].filter(Boolean).sort()[0] || null

      if (!cancelled) {
        setCounts({ payments: payments || 0, guests: guests || 0, confirmedToday: confirmedToday || 0, oldest })
        setLoading(false)
      }
    }

    load()
    return () => { cancelled = true }
  }, [membership?.organization_id])

  const verificationStatus = membership?.organizations?.verification_status
  const verificationAlert = VERIFICATION_ALERTS[verificationStatus]
  const totalPending = counts.payments + counts.guests

  return (
    <div className="container">
      <h2 style={{ marginTop: 0, marginBottom: 16 }}>{greeting()}</h2>

      {verificationAlert && (
        <div
          className="card"
          style={{ marginBottom: 20, display: 'flex', alignItems: 'center', gap: 10, background: verificationAlert.bg, borderColor: 'transparent' }}
        >
          <IconShield width={20} height={20} style={{ color: verificationAlert.color, flexShrink: 0 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: verificationAlert.color }}>{membership?.organizations?.org_type === 'autonomo' ? verificationAlert.personal : verificationAlert.text}</span>
        </div>
      )}

      {loading ? (
        <div className="home-now home-now-loading" aria-busy="true" />
      ) : totalPending > 0 ? (
        <Link to={counts.payments > 0 ? '/cola' : '/comprobantes-invitados'} className="home-now">
          <span className="home-now-label">Pendiente ahora</span>
          <span className="home-now-value">{totalPending} {totalPending === 1 ? 'pago' : 'pagos'} por revisar</span>
          {counts.oldest && <span className="home-now-sub">El más antiguo espera desde hace {waitingFor(counts.oldest)}</span>}
          <span className="home-now-cta">Revisar</span>
        </Link>
      ) : (
        <div className="home-now home-now-calm">
          <span className="home-now-label">Todo al día</span>
          <span className="home-now-value">No hay pagos por revisar</span>
          <Link to="/registrar" className="home-now-cta">Registrar un pago</Link>
        </div>
      )}

      <div className="home-today">
        <div className="home-today-title">Resumen</div>
        <div className="home-today-grid">
          <Link to="/cola" className="home-stat">
            <span className="home-stat-value">{loading ? '—' : counts.payments}</span>
            <span className="home-stat-label">Del equipo</span>
          </Link>
          <Link to="/comprobantes-invitados" className="home-stat">
            <span className="home-stat-value">{loading ? '—' : counts.guests}</span>
            <span className="home-stat-label">Por enlace</span>
          </Link>
          <div className="home-stat">
            <span className="home-stat-value">{loading ? '—' : counts.confirmedToday}</span>
            <span className="home-stat-label">Confirmados hoy</span>
          </div>
        </div>
      </div>

      {['propietario', 'admin'].includes(membership?.role) && <div style={{ marginTop: 22 }}><AccessControlNotice /></div>}
    </div>
  )
}
