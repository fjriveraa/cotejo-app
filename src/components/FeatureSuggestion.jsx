import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import Switch from './Switch'

const SNOOZE_DAYS = 30

// Recomendación de activación: solo aparece cuando tiene sentido para esa
// cuenta (ej. ya tiene 3 o más personas en el equipo y no usa asistencia),
// en lugar de anunciar todas las funciones a todo el mundo.
export default function FeatureSuggestion() {
  const { membership, refreshMemberships } = useAuth()
  const navigate = useNavigate()
  const [team, setTeam] = useState(0)
  const [busy, setBusy] = useState(false)
  const org = membership?.organization_id
  const key = `cotejo:suggest:att:${org}`
  const [snoozed, setSnoozed] = useState(() => {
    try { const t = Number(localStorage.getItem(key) || 0); return t && Date.now() - t < SNOOZE_DAYS * 864e5 } catch { return false }
  })
  const eligible = ['propietario', 'admin'].includes(membership?.role) && membership?.organizations?.org_type !== 'autonomo' && membership?.organizations?.attendance_enabled !== true

  useEffect(() => {
    if (!eligible || snoozed || !org) return
    supabase.from('memberships').select('id', { count: 'exact', head: true }).eq('organization_id', org).eq('status', 'active').then(({ count }) => setTeam(count || 0))
  }, [eligible, snoozed, org])

  if (!eligible || snoozed || team < 3) return null

  function later() {
    try { localStorage.setItem(key, String(Date.now())) } catch { /* sin storage */ }
    setSnoozed(true)
  }
  async function activate() {
    setBusy(true)
    const { error } = await supabase.rpc('set_attendance_enabled', { p_organization_id: org, p_enabled: true })
    if (!error) { await refreshMemberships(); navigate('/asistencia') }
    setBusy(false)
  }

  return (
    <div className="suggest-card">
      <div className="suggest-top">
        <span className="suggest-label">Recomendado para ti</span>
        <Switch checked={false} disabled={busy} onChange={activate} label="Activar asistencia y horarios" />
      </div>
      <strong className="suggest-title">Asistencia y horarios</strong>
      <p className="suggest-text">Tienes {team} personas en tu equipo. Lleva su entrada, almuerzo y salida, y arma los turnos desde aquí.</p>
      <button type="button" className="link-btn" onClick={later}>Ahora no</button>
    </div>
  )
}
