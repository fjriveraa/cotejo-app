import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useToast } from '../hooks/useToast'
import { useFeatures, PERSONAL_FEATURES } from '../lib/features'
import Switch from './Switch'

// Ajustes → Funciones: cada quien deja visible solo lo que usa.
export default function FeatureSettings() {
  const { membership, refreshMemberships } = useAuth()
  const showToast = useToast()
  const { isOn, setOn } = useFeatures()
  const [busy, setBusy] = useState(null)
  const canManageAtt = ['propietario', 'admin'].includes(membership?.role)
  const attOn = membership?.organizations?.attendance_enabled === true
  const personal = membership?.organizations?.org_type === 'autonomo'

  async function togglePersonal(key, on) {
    setBusy(key)
    const ok = await setOn(key, on)
    setBusy(null)
    if (!ok) showToast('No se pudo cambiar. Inténtalo de nuevo.', { tone: 'error' })
  }
  async function toggleAttendance(on) {
    setBusy('att')
    const { error } = await supabase.rpc('set_attendance_enabled', { p_organization_id: membership.organization_id, p_enabled: on })
    if (!error) await refreshMemberships()
    setBusy(null)
    showToast(error ? 'No se pudo cambiar.' : on ? 'Asistencia activada para todo el equipo' : 'Asistencia oculta. No se borró nada.', { tone: error ? 'error' : 'default' })
  }

  return (
    <div className="settings-group">
      <div className="settings-title">Funciones</div>
      <p className="settings-hint" style={{ margin: '0 0 8px' }}>Deja visible solo lo que usas. Apagar algo no borra nada.</p>
      {PERSONAL_FEATURES.map((f) => (
        <div key={f.key} className="feature-row">
          <label className="feature-text" htmlFor={`ft-${f.key}`}>
            <strong>{f.title}</strong>
            <small>{f.hint}</small>
          </label>
          <Switch id={`ft-${f.key}`} checked={isOn(f.key)} disabled={busy === f.key} onChange={(v) => togglePersonal(f.key, v)} label={f.title} />
        </div>
      ))}
      {canManageAtt && !personal && (
        <div className="feature-row">
          <label className="feature-text" htmlFor="ft-att">
            <strong>Asistencia y horarios</strong>
            <small>Llegada, almuerzo y salida del turno de tu equipo, horarios y reportes. Se activa para toda la empresa.</small>
          </label>
          <Switch id="ft-att" checked={attOn} disabled={busy === 'att'} onChange={toggleAttendance} label="Asistencia y horarios" />
        </div>
      )}
    </div>
  )
}
