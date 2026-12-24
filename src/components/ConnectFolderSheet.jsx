import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import Spinner from './Spinner'
import { displayName } from '../lib/names'
import { userMessage } from '../lib/friendlyErrors'

const NEW = '__new__'

// Normaliza para comparar nombres: "FERNANDO RIVERA" ≈ "Fernando Rivera".
function norm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}
const nice = displayName

// Hoja para que quien cobra conecte una carpeta de "Mis pagos" a uno de sus cobros.
export default function ConnectFolderSheet({ token, preview, onClose, onConnected }) {
  const orgs = preview.orgs || []
  const [orgId, setOrgId] = useState(orgs[0]?.id || '')
  const [targets, setTargets] = useState(null)
  const [groupId, setGroupId] = useState(NEW)
  const [groupName, setGroupName] = useState(nice(preview.folder_name))
  const [memberId, setMemberId] = useState(NEW)
  const [memberName, setMemberName] = useState(nice(preview.payer_name))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!orgId) return
    let off = false
    setTargets(null)
    supabase.rpc('link_targets', { p_org: orgId }).then(({ data }) => {
      if (off) return
      const list = data || []
      setTargets(list)
      // Sugerencia: el cobro donde ya está una persona con el mismo nombre.
      const who = norm(preview.payer_name)
      const same = (m) => { const a = norm(m.name); return !!who && (a === who || (a.length > 3 && who.includes(a))) }
      const hit = list.find((g) => g.members.some(same))
      if (hit) {
        setGroupId(hit.id)
        setMemberId(hit.members.find(same).id)
      } else {
        // Sin coincidencia: un cobro nuevo con su nombre es lo más seguro (no se mezcla con otro).
        setGroupId(NEW)
        setMemberId(NEW)
      }
    })
    return () => { off = true }
  }, [orgId, preview.payer_name])

  const group = useMemo(() => (targets || []).find((g) => g.id === groupId) || null, [targets, groupId])
  const members = group?.members || []
  const suggested = (id) => norm(members.find((m) => m.id === id)?.name) === norm(preview.payer_name)

  async function connect() {
    setError(null)
    if (groupId === NEW && !groupName.trim()) { setError('Ponle nombre al grupo.'); return }
    if (memberId === NEW && !memberName.trim()) { setError('Escribe el nombre de quien paga.'); return }
    setSaving(true)
    const { data, error: e } = await supabase.rpc('connect_outgoing_folder', {
      p_token: token,
      p_org: orgId,
      p_group_id: groupId === NEW ? null : groupId,
      p_new_group_name: groupId === NEW ? groupName.trim() : null,
      p_member_id: memberId === NEW ? null : memberId,
      p_new_member_name: memberId === NEW ? memberName.trim() : null
    })
    setSaving(false)
    if (e) { setError(userMessage(e, 'No se pudo conectar.')); return }
    onConnected({ orgId, groupId: data.group_id })
  }

  const n = Number(preview.payments || 0)

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet connect-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-labelledby="connectTitle">
        <div className="sheet-grip" aria-hidden="true" />
        <h3 id="connectTitle" className="sheet-title">Conectar pagos de {nice(preview.payer_name)}</h3>
        <p className="sheet-sub">{nice(preview.folder_name)}{n ? ` · ${n} ${n === 1 ? 'pago ya subido' : 'pagos ya subidos'}` : ''}</p>

        {orgs.length > 1 && (
          <div className="field">
            <label htmlFor="cOrg">Tu empresa</label>
            <select id="cOrg" value={orgId} onChange={(e) => setOrgId(e.target.value)}>
              {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </div>
        )}

        {targets === null ? (
          <div className="connect-loading"><Spinner /> Cargando tus grupos…</div>
        ) : (
          <div className="connect-fields">
            <div className="field">
              <label htmlFor="cGroup">¿En qué grupo lo pongo?</label>
              <select id="cGroup" value={groupId} onChange={(e) => { setGroupId(e.target.value); setMemberId(NEW) }}>
                {targets.map((g) => <option key={g.id} value={g.id}>{nice(g.name)}</option>)}
                <option value={NEW}>+ Grupo nuevo</option>
              </select>
            </div>
            {groupId === NEW && (
              <div className="field">
                <label htmlFor="cGroupName">Nombre del grupo</label>
                <input id="cGroupName" value={groupName} maxLength={80} onChange={(e) => setGroupName(e.target.value)} />
              </div>
            )}
            <div className="field">
              <label htmlFor="cMember">¿Quién paga?</label>
              <select id="cMember" className={memberId !== NEW && suggested(memberId) ? 'is-suggested' : ''} value={memberId} onChange={(e) => setMemberId(e.target.value)}>
                {members.map((m) => <option key={m.id} value={m.id}>{nice(m.name)}{m.identifier ? ` · ${m.identifier}` : ''}{suggested(m.id) ? ' (sugerido)' : ''}</option>)}
                <option value={NEW}>+ Persona nueva</option>
              </select>
            </div>
            {memberId === NEW && (
              <div className="field">
                <label htmlFor="cMemberName">Nombre</label>
                <input id="cMemberName" value={memberName} maxLength={120} onChange={(e) => setMemberName(e.target.value)} />
              </div>
            )}
          </div>
        )}

        <div className="connect-note">
          {n > 0 && <span><strong>{n === 1 ? 'El pago que ya subió entra' : `Los ${n} pagos que ya subió entran`}</strong> a tu grupo, sin repetir los que tú ya registraste.</span>}
          <span>Solo se comparte esta carpeta, no el resto de las cuentas.</span>
        </div>

        {error && <p className="error-text" role="alert">{error}</p>}
        <button type="button" className="btn btn-primary connect-go" disabled={saving || targets === null || !orgId} onClick={connect}>
          {saving ? <><Spinner /> Conectando…</> : 'Conectar'}
        </button>
        <button type="button" className="btn btn-secondary sheet-cancel" onClick={onClose}>Cancelar</button>
      </div>
    </div>
  )
}
