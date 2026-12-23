import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { sameName } from './SaveDestination'
import { userMessage } from '../lib/friendlyErrors'

// Mueve un comprobante registrado:
//   kind 'pago'  -> a una carpeta de Mis pagos (de esta u otra de mis empresas)
//   kind 'cobro' -> a otra de mis empresas, como cobro
export default function MovePaymentSheet({ payment, kind, memberships, currentOrgId, onDone, onClose }) {
  const eligible = (memberships || []).filter((m) => ['propietario', 'admin', 'contador'].includes(m.role))
  const targets = kind === 'cobro' ? eligible.filter((m) => m.organization_id !== currentOrgId) : eligible
  const [orgId, setOrgId] = useState(targets.find((m) => m.organization_id === currentOrgId)?.organization_id || targets[0]?.organization_id || '')
  const [folders, setFolders] = useState([])
  const [folderId, setFolderId] = useState('')
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const payee = payment.destination_account_holder || ''

  useEffect(() => {
    if (kind !== 'pago' || !orgId) return
    supabase.from('outgoing_folders').select('id, name, payee_name').eq('organization_id', orgId).eq('archived', false)
      .order('updated_at', { ascending: false }).then(({ data, error: err }) => {
        // Sin conexión no es "no tienes carpetas": se avisa para no crear una repetida.
        if (err) { setError('No se pudieron cargar tus carpetas. Revisa tu conexión e inténtalo de nuevo.'); return }
        const list = data || []
        setFolders(list)
        const hit = payee ? list.find((f) => sameName(f.payee_name, payee) || sameName(f.name, payee)) : null
        setFolderId(hit ? hit.id : '')
        setNewName(hit ? '' : titleCase(payee))
      })
  }, [kind, orgId, payee])

  async function submit() {
    setError(null)
    if (!orgId) return
    if (kind === 'pago' && !folderId && !newName.trim()) { setError('Elige una carpeta o escribe el nombre de una nueva.'); return }
    setBusy(true)
    try {
      let newPath = null
      if (payment.evidence_path && orgId !== currentOrgId) {
        newPath = `${orgId}/${crypto.randomUUID()}.${payment.evidence_path.split('.').pop()}`
        const { error: cErr } = await supabase.storage.from('evidence').copy(payment.evidence_path, newPath)
        if (cErr) newPath = null
      }
      const { error: rErr } = await supabase.rpc('move_payment_record', {
        p_payment_id: payment.id, p_target_org: orgId, p_kind: kind,
        p_folder_id: kind === 'pago' ? (folderId || null) : null,
        p_folder_name: kind === 'pago' && !folderId ? newName.trim() : null,
        p_payee_name: payee || null,
        p_evidence_path: newPath
      })
      if (rErr) throw rErr
      onDone(orgId)
    } catch (err) {
      setError(userMessage(err, 'No se pudo mover.'))
      setBusy(false)
    }
  }

  const orgName = (m) => m.organizations?.name || 'Empresa'

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="move-title" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" aria-hidden="true" />
        <h3 id="move-title" className="sheet-title">{kind === 'pago' ? 'Guardar como pago que hice' : 'Mover a otra de mis empresas'}</h3>
        <p className="sheet-sub">
          {payment.currency} {Number(payment.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
          {payee ? ` · a ${payee}` : ''}
        </p>

        {targets.length === 0 ? (
          <p className="field-hint">No tienes otra empresa donde puedas moverlo.</p>
        ) : (
          <>
            {(targets.length > 1 || kind === 'cobro') && (
              <div className="field">
                <label htmlFor="mvOrg">Empresa</label>
                <select id="mvOrg" value={orgId} onChange={(e) => setOrgId(e.target.value)}>
                  {targets.map((m) => <option key={m.organization_id} value={m.organization_id}>{orgName(m)}</option>)}
                </select>
              </div>
            )}
            {kind === 'pago' && (
              <div className="field">
                <label htmlFor="mvFolder">Carpeta de Mis pagos</label>
                <select id="mvFolder" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
                  <option value="">+ Carpeta nueva</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                {!folderId && <input aria-label="Nombre de la carpeta nueva" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="ej. Renta del local" maxLength={120} style={{ marginTop: 8 }} />}
                <small className="field-hint">Sale de Por revisar: un pago que tú hiciste no se confirma.</small>
              </div>
            )}
            {error && <p className="error-text">{error}</p>}
            <button type="button" className="btn btn-primary" style={{ width: '100%' }} disabled={busy} onClick={submit}>
              {busy ? 'Moviendo...' : kind === 'pago' ? 'Guardar en Mis pagos' : 'Mover'}
            </button>
          </>
        )}
        <button type="button" className="btn btn-secondary sheet-cancel" onClick={onClose}>Cancelar</button>
      </div>
    </div>
  )
}

function titleCase(s) {
  return (s || '').toLowerCase().replace(/\b(s\.?\s*a\.?\s*de\s*c\.?\s*v\.?|s\.?\s*de\s*r\.?\s*l\.?)\.?$/i, '').trim()
    .replace(/(^|\s)\S/g, (c) => c.toUpperCase()).slice(0, 120)
}
