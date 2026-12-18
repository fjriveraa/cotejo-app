import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { IconUsers } from '../components/icons'
import { INVITE_ROLES, roleLabel } from '../lib/roles'
import Loading from '../components/Loading'
import { useDialog } from '../hooks/useDialog'


function ViewIdDoc({ path }) {
  const [loading, setLoading] = useState(false)

  async function open() {
    setLoading(true)
    const { data, error } = await supabase.storage.from('id-docs').createSignedUrl(path, 300)
    setLoading(false)
    if (!error && data?.signedUrl) window.open(data.signedUrl, '_blank', 'noopener')
  }

  if (!path) return null
  return (
    <button type="button" className="btn btn-secondary" onClick={open} disabled={loading} style={{ fontSize: 12, padding: '2px 8px' }}>
      {loading ? 'Abriendo...' : 'Ver foto de ID'}
    </button>
  )
}

function OrgTeam({ membership: myMembership }) {
  const dialog = useDialog()
  const { refreshMemberships } = useAuth()
  const [members, setMembers] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [branches, setBranches] = useState([])
  const [pendingReloj, setPendingReloj] = useState(null)
  const [visibilityBusy, setVisibilityBusy] = useState(false)

  useEffect(() => {
    loadMembers()
    if (myMembership?.organization_id) {
      supabase.from('branches').select('id, name').eq('organization_id', myMembership.organization_id).eq('active', true)
        .then(({ data }) => setBranches(data || []))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myMembership?.organization_id])

  async function handleToggleVisibility() {
    if (!myMembership) return
    const nextValue = !myMembership.organizations?.is_public
    setVisibilityBusy(true)
    setError(null)
    const { error } = await supabase.rpc('set_organization_visibility', {
      p_organization_id: myMembership.organization_id,
      p_is_public: nextValue
    })
    setVisibilityBusy(false)
    if (error) setError(error.message)
    else refreshMemberships()
  }

  async function loadMembers() {
    if (!myMembership) return
    setLoading(true)
    setError(null)
    const { data, error } = await supabase.rpc('list_team_members', { p_organization_id: myMembership.organization_id })
    if (error) setError(error.message)
    else setMembers(data || [])
    setLoading(false)
  }

  async function handleRemove(m) {
    if (!(await dialog.confirm({
      title: '¿Quitar del equipo?',
      detail: m.email,
      message: 'Va a perder acceso, pero puedes reactivarlo después.',
      confirmLabel: 'Quitar',
      danger: true
    }))) return
    setBusyId(m.membership_id)
    setError(null)
    const { error } = await supabase.rpc('remove_team_member', { p_membership_id: m.membership_id })
    setBusyId(null)
    if (error) setError(error.message)
    else loadMembers()
  }

  async function handleReactivate(m) {
    setBusyId(m.membership_id)
    setError(null)
    const { error } = await supabase.rpc('reactivate_team_member', { p_membership_id: m.membership_id })
    setBusyId(null)
    if (error) setError(error.message)
    else loadMembers()
  }

  async function handleRoleChange(m, newRole, branchId = null) {
    if (newRole === m.role && !branchId) return
    // Un reloj necesita su sucursal: si hay varias, se pregunta antes de guardar.
    if (newRole === 'marcador' && !branchId && branches.length > 1) {
      setPendingReloj({ m, branchId: m.branch_scope?.[0] || branches[0].id })
      return
    }
    setBusyId(m.membership_id)
    setError(null)
    setPendingReloj(null)
    const { error } = await supabase.rpc('update_member_role', { p_membership_id: m.membership_id, p_new_role: newRole, p_branch_id: newRole === 'marcador' ? (branchId || branches[0]?.id || null) : null })
    setBusyId(null)
    if (error) setError(error.message)
    else loadMembers()
  }

  if (loading) {
    return <Loading label="Cargando equipo" />
  }

  return (
    <div style={{ marginBottom: 40 }}>
      <h3 style={{ margin: '0 0 12px', fontSize: 18 }}>{myMembership?.organizations?.name}</h3>

      {error && <p className="error-text">{error}</p>}

      <div className="card" style={{ marginBottom: 24, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Visible en el directorio de Cotejo</div>
          <div style={{ fontSize: 13, opacity: 0.7 }}>
            {myMembership?.organizations?.is_public === false
              ? 'Está oculta. Nadie puede encontrarla buscando; solo entra quien tenga un enlace de invitación.'
              : 'Cualquier usuario de Cotejo puede encontrarla buscando y pedir unirse.'}
          </div>
        </div>
        <button className="btn btn-secondary" disabled={visibilityBusy} onClick={handleToggleVisibility}>
          {visibilityBusy
            ? 'Un momento...'
            : myMembership?.organizations?.is_public === false
              ? 'Hacer visible'
              : 'Ocultar del directorio'}
        </button>
      </div>

      {members.length === 0 ? (
        <div className="empty-state-friendly">
          <IconUsers width={36} height={36} />
          <div className="title">Todavía es solo vos</div>
          <div className="subtitle">Invita a alguien desde "Invitar equipo" para que aparezca aquí.</div>
        </div>
      ) : (
        <div className="payment-list">
          {members.map((m) => (
            <div key={m.membership_id} className="payment-row" style={{ flexWrap: 'wrap', gap: 12, opacity: m.status === 'disabled' ? 0.5 : 1 }}>
              <div>
                <div className="amount" style={{ fontSize: 14 }}>
                  {m.email}
                  {m.membership_id === myMembership?.id && <span style={{ marginLeft: 8, fontSize: 12, opacity: 0.7 }}>(tú)</span>}
                </div>
                <div className="meta">
                  {m.status === 'disabled' ? roleLabel(m.role) : null}
                  {m.status === 'disabled' && <span style={{ marginLeft: 8 }}>· fuera del equipo</span>}
                  {' · desde '}{new Date(m.created_at).toLocaleDateString('es-HN')}
                  {' · '}
                  <span style={{ color: m.has_id ? '#2B6459' : '#B45309' }}>
                    {m.has_id ? `✓ ID: ${m.id_number || 'foto agregada'}` : 'Sin identificación'}
                  </span>
                </div>
              </div>
              {m.membership_id !== myMembership?.id && (
                <div className="actions-row" style={{ alignItems: 'center' }}>
                  {m.id_doc_path && <ViewIdDoc path={m.id_doc_path} />}
                  {m.status !== 'disabled' && (
                    <>
                    <select
                      value={m.role}
                      disabled={busyId === m.membership_id}
                      onChange={(e) => handleRoleChange(m, e.target.value)}
                      style={{ fontSize: 12.5, padding: '4px 6px' }}
                    >
                      {/* Quien ya tiene un rol anterior lo conserva en la lista; para los demás solo hay tres. */}
                      {!INVITE_ROLES.some((r) => r.value === m.role) && <option value={m.role}>{roleLabel(m.role)}</option>}
                      {INVITE_ROLES.map((r) => (
                        <option key={r.value} value={r.value}>{r.label}</option>
                      ))}
                    </select>
                    {pendingReloj?.m.membership_id === m.membership_id && (
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <select value={pendingReloj.branchId} onChange={(e) => setPendingReloj({ ...pendingReloj, branchId: e.target.value })} style={{ fontSize: 12.5, padding: '4px 6px' }}>
                          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                        </select>
                        <button type="button" className="btn btn-secondary" style={{ fontSize: 12.5 }} onClick={() => handleRoleChange(m, 'marcador', pendingReloj.branchId)}>Confirmar sucursal</button>
                      </span>
                    )}
                    </>
                  )}
                  {m.status === 'disabled' ? (
                    <button className="btn btn-secondary" disabled={busyId === m.membership_id} onClick={() => handleReactivate(m)}>
                      {busyId === m.membership_id ? 'Un momento...' : 'Reactivar'}
                    </button>
                  ) : (
                    <button className="btn btn-amber" disabled={busyId === m.membership_id} onClick={() => handleRemove(m)}>
                      {busyId === m.membership_id ? 'Un momento...' : 'Quitar del equipo'}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function Team() {
  const { membership, memberships } = useAuth()
  // Todas las empresas donde esta persona puede administrar el equipo; la activa va primero.
  const owned = (memberships || []).filter((m) => ['propietario', 'admin'].includes(m.role))
  const list = [
    ...owned.filter((m) => m.id === membership?.id),
    ...owned.filter((m) => m.id !== membership?.id)
  ]
  const shown = list.length ? list : (membership ? [membership] : [])

  return (
    <div className="container">
      <h2 style={{ marginTop: 0 }}>Mi equipo</h2>
      <p style={{ opacity: 0.7, fontSize: 14, marginTop: -8, marginBottom: 24 }}>
        Las personas de cada una de tus empresas. Aquí cambias el rol de cada quien. Puedes quitar a alguien sin
        borrar su cuenta — solo pierde acceso, y lo puedes reactivar cuando quieras.
      </p>
      {shown.map((m) => <OrgTeam key={m.id} membership={m} />)}
    </div>
  )
}
