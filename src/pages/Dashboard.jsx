import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import FeatureSuggestion from '../components/FeatureSuggestion'
import { useFeatures } from '../lib/features'
import { money } from '../lib/settlement'
import { IconShield } from '../components/icons'
import CountUp from '../components/CountUp'
import { SkeletonBar } from '../components/Skeleton'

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
  const { membership, user } = useAuth()
  const [counts, setCounts] = useState({ payments: 0, guests: 0, confirmedToday: 0, oldest: null })
  const [loading, setLoading] = useState(true)
  const [setup, setSetup] = useState(null) // primeros pasos: { account, payment, share }
  const isManager = ['propietario', 'admin'].includes(membership?.role)
  const { isOn } = useFeatures()
  // Primer uso: para qué usará Cotejo (entradas, salidas o ambas). Se guarda
  // en su perfil y esconde lo que no eligió; se cambia en Ajustes.
  const useChoice = user?.user_metadata?.use_choice || null
  const [savingUse, setSavingUse] = useState(false)
  async function chooseUse(choice) {
    setSavingUse(true)
    const prev = Array.isArray(user?.user_metadata?.hidden_features) ? user.user_metadata.hidden_features : []
    const keep = prev.filter((k) => k !== 'cobros' && k !== 'pagos')
    const hidden = choice === 'in' ? [...keep, 'pagos'] : choice === 'out' ? [...keep, 'cobros'] : keep
    await supabase.auth.updateUser({ data: { use_choice: choice, hidden_features: hidden } })
    setSavingUse(false)
  }
  const pagosOn = isOn('pagos')
  // Hoy: cuánto entró (confirmado hoy) y cuánto salió (pagos con fecha de hoy).
  const [today, setToday] = useState(null)

  useEffect(() => {
    if (!membership) return
    let cancelled = false

    async function load() {
      setLoading(true)
      const todayStart = new Date()
      todayStart.setHours(0, 0, 0, 0)

      const [{ count: payments }, { count: guests }, { count: confirmedToday }, oldestPay, oldestGuest, { count: guestConfirmedToday }] = await Promise.all([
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
          .limit(1),
        // Confirmados hoy también cuenta los de grupos y del enlace.
        supabase
          .from('guest_submissions')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', membership.organization_id)
          .eq('status', 'confirmed')
          .gte('reviewed_at', todayStart.toISOString())
      ])
      const oldest = [oldestPay?.data?.[0]?.created_at, oldestGuest?.data?.[0]?.created_at].filter(Boolean).sort()[0] || null

      if (!cancelled) {
        setCounts({ payments: payments || 0, guests: guests || 0, confirmedToday: (confirmedToday || 0) + (guestConfirmedToday || 0), oldest })
        setLoading(false)
      }
    }

    load()
    return () => { cancelled = true }
  }, [membership?.organization_id])

  useEffect(() => {
    if (!membership) return
    let cancelled = false
    const org = membership.organization_id
    const start = new Date(); start.setHours(0, 0, 0, 0)
    const d = new Date()
    const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    Promise.all([
      supabase.from('payment_records').select('amount, currency').eq('organization_id', org)
        .eq('verification_status', 'confirmed_manual').gte('verified_at', start.toISOString()),
      supabase.from('guest_submissions').select('amount, currency').eq('organization_id', org)
        .eq('status', 'confirmed').gte('reviewed_at', start.toISOString()),
      pagosOn
        ? supabase.from('outgoing_payments').select('amount, currency').eq('organization_id', org).eq('paid_on', todayStr)
        : Promise.resolve({ data: [] })
    ]).then(([pr, gs, op]) => {
      if (cancelled) return
      if (pr.error || gs.error || op.error) { setToday({ failed: true }); return }
      setToday({ inRows: [...(pr.data || []), ...(gs.data || [])], outRows: op.data || [] })
    })
    return () => { cancelled = true }
  }, [membership?.organization_id, pagosOn])

  // Primeros pasos: en vez de un tour de pantallas (que la gente salta y no
  // recuerda), una lista corta que se marca sola al hacer cada cosa.
  useEffect(() => {
    if (!membership || !isManager) return
    try { if (localStorage.getItem(`cotejo:setupDone:${membership.organization_id}`) === '1') { setSetup({ done: true }); return } } catch { /* sin storage */ }
    let cancelled = false
    const org = membership.organization_id
    Promise.all([
      supabase.from('receiving_accounts').select('id', { count: 'exact', head: true }).eq('organization_id', org),
      supabase.from('memberships').select('id', { count: 'exact', head: true }).eq('organization_id', org),
      supabase.from('guest_submissions').select('id', { count: 'exact', head: true }).eq('organization_id', org),
      supabase.from('outgoing_folders').select('id', { count: 'exact', head: true }).eq('organization_id', org),
      supabase.from('outgoing_payments').select('id', { count: 'exact', head: true }).eq('organization_id', org)
    ]).then(([acc, mem, guest, folders, outPays]) => {
      if (cancelled) return
      const next = {
        use: Boolean(useChoice),
        account: (acc.count || 0) > 0,
        share: (mem.count || 0) > 1 || (guest.count || 0) > 0,
        folder: (folders.count || 0) > 0,
        outPayment: (outPays.count || 0) > 0
      }
      const outOnly = useChoice === 'out'
      if (next.use && (outOnly ? next.folder && next.outPayment : next.account && next.share)) {
        try { localStorage.setItem(`cotejo:setupDone:${org}`, '1') } catch { /* sin storage */ }
        setSetup({ done: true })
      } else setSetup(next)
    })
    return () => { cancelled = true }
  }, [membership?.organization_id, isManager, useChoice])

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


      <div className={`home-day${pagosOn ? '' : ' single'}`}>
        <Link to="/grupos" className="home-day-cell in">
          <span className="home-day-label"><span className="dest-arrow in" aria-hidden="true">↓</span> Entró hoy</span>
          <span className="home-day-value">{!today ? <SkeletonBar width={120} height={22} /> : today.failed ? '—' : <Totals rows={today.inRows} />}</span>
          <span className="home-day-sub">{!today || today.failed ? ' ' : countLabel(today.inRows.length, 'entrada confirmada', 'entradas confirmadas')}</span>
        </Link>
        {pagosOn && (
          <Link to="/grupos?tipo=pagos" className="home-day-cell out">
            <span className="home-day-label"><span className="dest-arrow out" aria-hidden="true">↑</span> Salió hoy</span>
            <span className="home-day-value">{!today ? <SkeletonBar width={120} height={22} /> : today.failed ? '—' : <Totals rows={today.outRows} />}</span>
            <span className="home-day-sub">{!today || today.failed ? ' ' : countLabel(today.outRows.length, 'salida', 'salidas')}</span>
          </Link>
        )}
      </div>

      {loading ? (
        <div className="home-now home-now-loading" aria-busy="true" />
      ) : totalPending > 0 ? (
        <Link to={counts.payments > 0 ? '/cola' : '/comprobantes-invitados'} className="home-now">
          <span className="home-now-label">Pendiente ahora</span>
          <span className="home-now-value">{totalPending} {totalPending === 1 ? 'entrada' : 'entradas'} por confirmar</span>
          {counts.oldest && <span className="home-now-sub">La más antigua espera desde hace {waitingFor(counts.oldest)}</span>}
          <span className="home-now-cta">Confirmar</span>
        </Link>
      ) : (
        <div className="home-now home-now-calm">
          <span className="home-now-label">Todo al día</span>
          <span className="home-now-value">No hay entradas por confirmar</span>
          <Link to="/registrar" className="home-now-cta">Registrar un pago</Link>
        </div>
      )}

      {setup && !setup.done && (() => {
        const outOnly = useChoice === 'out'
        const steps = [
          { key: 'use', done: setup.use, title: '¿Para qué usarás Cotejo?', hint: 'Así te mostramos solo lo que necesitas.' },
          outOnly
            ? { key: 'folder', done: setup.folder, to: '/grupos?tipo=pagos', title: 'Crea el grupo de un proveedor', hint: 'Ahí juntas los comprobantes de lo que le pagas.' }
            : { key: 'account', done: setup.account, to: '/cuentas', title: 'Agrega tu cuenta bancaria', hint: 'Así Cotejo sabe si el dinero llegó a ti.' },
          outOnly
            ? { key: 'outPayment', done: setup.outPayment, to: '/registrar', title: 'Sube tu primer comprobante de pago', hint: 'Luego le envías el enlace del grupo a tu proveedor.' }
            : { key: 'share', done: setup.share, to: '/grupos', title: 'Comparte tu enlace para recibir pagos', hint: 'Tus clientes envían su comprobante sin crear cuenta. O invita a tu equipo.' }
        ]
        const doneCount = steps.filter((x) => x.done).length
        const nextKey = steps.find((x) => !x.done)?.key
        return (
          <div className="setup-card" style={{ marginTop: 20 }}>
            <div className="setup-head">
              <span className="setup-title">Primeros pasos</span>
              <span className="setup-count">{doneCount} de 3</span>
            </div>
            <div className="share-bar"><span style={{ width: `${(doneCount / 3) * 100}%` }} /></div>
            {steps.map((st, i) => st.key === 'use' && !st.done ? (
              <div key={st.key} className={`setup-step setup-step-open${nextKey === st.key ? ' is-next' : ''}`}>
                <span className="setup-check" aria-hidden="true">{i + 1}</span>
                <span className="setup-text">
                  <strong>{st.title}</strong><small>{st.hint}</small>
                  <span className="use-options">
                    <button type="button" disabled={savingUse} onClick={() => chooseUse('in')}><span className="dest-arrow in" aria-hidden="true">↓</span> Recibir pagos</button>
                    <button type="button" disabled={savingUse} onClick={() => chooseUse('out')}><span className="dest-arrow out" aria-hidden="true">↑</span> Pagar a proveedores</button>
                    <button type="button" disabled={savingUse} onClick={() => chooseUse('both')}>Las dos</button>
                  </span>
                  <small className="use-note">Lo cambias cuando quieras en Ajustes.</small>
                </span>
              </div>
            ) : st.key === 'use' ? (
              <div key={st.key} className="setup-step is-done">
                <span className="setup-check" aria-hidden="true">✓</span>
                <span className="setup-text"><strong>{useChoice === 'in' ? 'Recibir pagos' : useChoice === 'out' ? 'Pagar a proveedores' : 'Recibir y pagar'}</strong></span>
              </div>
            ) : (
              <Link key={st.key} to={st.to} className={`setup-step${st.done ? ' is-done' : ''}${nextKey === st.key ? ' is-next' : ''}`} aria-disabled={st.done || undefined}>
                <span className="setup-check" aria-hidden="true">{st.done ? '✓' : i + 1}</span>
                <span className="setup-text"><strong>{st.title}</strong>{!st.done && <small>{st.hint}</small>}</span>
                {!st.done && <span className="setup-arrow" aria-hidden="true">›</span>}
              </Link>
            ))}
          </div>
        )
      })()}

      <div className="home-today">
        <div className="home-today-title">Por confirmar</div>
        <div className="home-today-grid two">
          <Link to="/cola" className="home-stat">
            <span className="home-stat-value">{loading ? <SkeletonBar width={30} height={22} /> : <CountUp value={counts.payments} />}</span>
            <span className="home-stat-label">Del equipo</span>
          </Link>
          <Link to="/comprobantes-invitados" className="home-stat">
            <span className="home-stat-value">{loading ? <SkeletonBar width={30} height={22} /> : <CountUp value={counts.guests} />}</span>
            <span className="home-stat-label">Enlace y grupos</span>
          </Link>
        </div>
      </div>

      <div style={{ marginTop: 22 }}><FeatureSuggestion /></div>
    </div>
  )
}

// Total del día que cuenta hasta su valor. Con una sola moneda se anima;
// si hubo varias, se muestra el texto tal cual.
function Totals({ rows }) {
  const cur = new Set(rows.map((r) => r.currency || 'HNL'))
  if (cur.size > 1) return totalsLabel(rows)
  const c = cur.size ? [...cur][0] : 'HNL'
  const sum = rows.reduce((a, r) => a + Number(r.amount || 0), 0)
  return <CountUp value={sum} format={(n) => money(n, c)} />
}

// L 1,230.00 (+ US$ 50.00 si hubo dólares). Sin movimientos: L 0.00.
function totalsLabel(rows) {
  const by = {}
  for (const r of rows) { const c = r.currency || 'HNL'; by[c] = (by[c] || 0) + Number(r.amount || 0) }
  const parts = Object.keys(by).sort((a, b) => (a === 'HNL' ? -1 : b === 'HNL' ? 1 : 0)).map((c) => money(by[c], c))
  return parts.length ? parts.join(' + ') : money(0, 'HNL')
}

function countLabel(n, one, many) {
  return n === 0 ? 'Nada todavía' : `${n} ${n === 1 ? one : many}`
}
