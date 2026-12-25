import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// "¿Dónde lo guardo?" al registrar un comprobante.
//   cobro: dinero que recibiste (va a Revisar; opcional, a un grupo de cobro)
//   pago:  dinero que tú pagaste (va a una carpeta de Mis pagos, sin revisión)
// El valor lo maneja el padre: { kind, folderId, newFolderName, groupId, memberId, payerName }.
// En un grupo, memberId es una persona de la lista o NEW_PAYER: entonces se usa
// payerName (por defecto, quien aparece en el comprobante) y se agrega al grupo.

export const NEW_PAYER = 'nuevo'

export function normName(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(s\.?\s*de\s*r\.?\s*l\.?|s\.?\s*a\.?(\s*de\s*c\.?\s*v\.?)?|sociedad|de|responsabilidad|limitada|anonima|del|la|el|y)\b/g, ' ')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
}

// ¿Dos nombres son la misma persona o empresa? (FARO HN S DE RL ~ FARO HN SOCIEDAD DE RESPONSABILIDAD LIMITADA)
export function sameName(a, b) {
  const x = normName(a), y = normName(b)
  if (!x || !y) return false
  if (x === y || x.includes(y) || y.includes(x)) return true
  const tx = new Set(x.split(' ').filter((t) => t.length > 2))
  const ty = y.split(' ').filter((t) => t.length > 2)
  const hits = ty.filter((t) => tx.has(t)).length
  return hits >= 2 && hits >= Math.min(tx.size, ty.length) - 1
}

// Sugiere si el comprobante es un pago que hiciste.
export function guessKind({ orgName, originHolder, destHolder, destIsMine }) {
  if (originHolder && sameName(originHolder, orgName)) return 'pago'
  if (destIsMine) return 'cobro'
  if (destHolder && !sameName(destHolder, orgName)) return 'pago'
  return 'cobro'
}

export default function SaveDestination({ organizationId, value, onChange, payeeHint, payerHint }) {
  const [folders, setFolders] = useState([])
  const [foldersFailed, setFoldersFailed] = useState(false)
  const [groups, setGroups] = useState([])
  const [members, setMembers] = useState([])
  const [membersFor, setMembersFor] = useState(null)
  // Si quién pagó salió del comprobante, se muestra en una línea; se abre
  // para cambiarlo.
  const [payerOpen, setPayerOpen] = useState(false)

  useEffect(() => {
    if (!organizationId) return
    supabase.from('outgoing_folders').select('id, name, payee_name').eq('organization_id', organizationId).eq('archived', false)
      .order('updated_at', { ascending: false }).then(({ data, error }) => { setFoldersFailed(Boolean(error)); setFolders(data || []) })
    supabase.rpc('list_payment_groups', { p_organization_id: organizationId })
      .then(({ data }) => setGroups((data || []).filter((g) => g.active !== false)))
  }, [organizationId])

  // Sugiere la carpeta según a quién le pagaste.
  useEffect(() => {
    if (value.kind !== 'pago' || value.folderTouched) return
    const hit = payeeHint ? folders.find((f) => sameName(f.payee_name, payeeHint) || sameName(f.name, payeeHint)) : null
    const next = hit ? { folderId: hit.id, newFolderName: '' } : { folderId: '', newFolderName: value.newFolderName || titleCase(payeeHint) }
    if (next.folderId !== value.folderId || next.newFolderName !== value.newFolderName) onChange({ ...value, ...next })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.kind, folders, payeeHint])

  useEffect(() => {
    setMembers([]); setMembersFor(null)
    if (!value.groupId) return
    let off = false
    const gid = value.groupId
    supabase.rpc('list_payment_group_members', { p_group_id: gid })
      .then(({ data }) => { if (!off) { setMembers((data || []).filter((m) => m.active !== false)); setMembersFor(gid) } })
    return () => { off = true }
  }, [value.groupId])

  // Quién pagó: se sugiere según el nombre del comprobante. Si coincide con
  // alguien del grupo se elige esa persona; si no, se propone agregarla.
  useEffect(() => {
    if (!value.groupId || membersFor !== value.groupId || value.payerTouched) return
    const hit = payerHint ? members.find((m) => sameName(m.display_name, payerHint)) : null
    const next = hit ? { memberId: hit.member_id, payerName: '' }
      : members.length === 0 || payerHint ? { memberId: NEW_PAYER, payerName: titleCase(payerHint) } : { memberId: '', payerName: '' }
    if (next.memberId !== value.memberId || next.payerName !== (value.payerName || '')) onChange({ ...value, ...next })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.groupId, membersFor, members, payerHint])

  const set = (patch) => onChange({ ...value, ...patch })

  return (
    <div className="field save-dest">
      <label>¿Dónde lo guardo?</label>
      <div className={`att-seg att-seg-full seg-slide-n${value.kind === 'cobro' || value.kind === 'pago' ? ' has-pick' : ''}`} style={{ '--n': 2, '--i': value.kind === 'pago' ? 1 : 0 }} role="radiogroup" aria-label="Tipo de comprobante">
        <button type="button" role="radio" aria-checked={value.kind === 'cobro'} className={value.kind === 'cobro' ? 'active' : ''} onClick={() => set({ kind: 'cobro' })}><span className="dest-arrow in" aria-hidden="true">↓</span> Me pagaron <small className="dest-sub">entrada</small></button>
        <button type="button" role="radio" aria-checked={value.kind === 'pago'} className={value.kind === 'pago' ? 'active' : ''} onClick={() => set({ kind: 'pago' })}><span className="dest-arrow out" aria-hidden="true">↑</span> Yo pagué <small className="dest-sub">salida</small></button>
      </div>

      {value.kind === 'pago' ? (
        <div className="save-dest-body">
          <label htmlFor="sdFolder" className="save-dest-sub">Grupo de Salidas</label>
          <select id="sdFolder" value={value.folderId || ''} onChange={(e) => set({ folderId: e.target.value, folderTouched: true })}>
            <option value="">+ Grupo nuevo</option>
            {folders.map((f) => <option key={f.id} value={f.id}>{f.name}{f.payee_name && f.payee_name !== f.name ? ` · ${f.payee_name}` : ''}</option>)}
          </select>
          {!value.folderId && (
            <input aria-label="Nombre del grupo nuevo" value={value.newFolderName || ''} onChange={(e) => set({ newFolderName: e.target.value, folderTouched: true })} placeholder="ej. Renta del local" maxLength={120} style={{ marginTop: 8 }} />
          )}
          {foldersFailed && <small className="error-text" style={{ display: 'block', marginTop: 6 }}>No se pudieron cargar tus grupos; revisa tu conexión antes de crear una nueva.</small>}
          <small className="field-hint">No necesita confirmarse: es dinero que tú pagaste.</small>
        </div>
      ) : groups.length > 0 && (
        <div className="save-dest-body">
          <label htmlFor="sdGroup" className="save-dest-sub">Grupo (opcional)</label>
          <select id="sdGroup" value={value.groupId || ''} onChange={(e) => { setPayerOpen(false); set({ groupId: e.target.value, memberId: '', payerName: '', payerTouched: false }) }}>
            <option value="">Ninguno · solo guardar</option>
            {groups.map((g) => <option key={g.group_id} value={g.group_id}>{g.name}</option>)}
          </select>
          {value.groupId && membersFor === value.groupId && !payerOpen && payerHint && value.memberId && (value.memberId !== NEW_PAYER || (value.payerName || '').trim()) ? (
            <div className="account-row" style={{ marginTop: 10 }}>
              <span>Pagó <strong>{value.memberId === NEW_PAYER ? value.payerName : (members.find((m) => m.member_id === value.memberId)?.display_name || '')}</strong>{value.memberId === NEW_PAYER ? <small className="dest-sub" style={{ marginLeft: 6 }}>se agrega al grupo</small> : null}</span>
              <button type="button" className="capture-change" onClick={() => setPayerOpen(true)}>Cambiar</button>
            </div>
          ) : value.groupId && membersFor === value.groupId && (
            <>
              <label htmlFor="sdPayer" className="save-dest-sub" style={{ marginTop: 12 }}>¿Quién pagó?</label>
              {members.length > 0 && (
                <select id="sdPayer" value={value.memberId || ''} onChange={(e) => set({ memberId: e.target.value, payerTouched: true, payerName: e.target.value === NEW_PAYER ? (value.payerName || titleCase(payerHint)) : '' })}>
                  <option value="" disabled>Elige una persona</option>
                  {members.map((m) => <option key={m.member_id} value={m.member_id}>{m.display_name}{m.identifier ? ` · ${m.identifier}` : ''}</option>)}
                  <option value={NEW_PAYER}>+ Otra persona</option>
                </select>
              )}
              {value.memberId === NEW_PAYER && (
                <input id={members.length ? undefined : 'sdPayer'} aria-label="Nombre de quien pagó" value={value.payerName || ''} onChange={(e) => set({ payerName: e.target.value, payerTouched: true })}
                  placeholder="Nombre de quien pagó" maxLength={120} style={{ marginTop: members.length ? 8 : 0 }} />
              )}
              <small className="field-hint">
                {value.memberId === NEW_PAYER ? 'Se agrega a este grupo con ese nombre.' : 'Lo sugerimos según el nombre del comprobante.'}
              </small>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function titleCase(s) {
  return (s || '').toLowerCase().replace(/\b(s\.?\s*a\.?\s*de\s*c\.?\s*v\.?|s\.?\s*de\s*r\.?\s*l\.?)\.?$/i, '').trim()
    .replace(/(^|\s)\S/g, (c) => c.toUpperCase()).slice(0, 120)
}
