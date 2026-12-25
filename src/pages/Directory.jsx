import { useState } from 'react'
import { supabase } from '../lib/supabase'
import BackButton from '../components/BackButton'
import { userMessage } from '../lib/friendlyErrors'

const ROLE_LABELS = {
  empleado: 'Colaborador',
  contador: 'Contador',
  supervisor: 'Supervisor'
}

export default function Directory() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [error, setError] = useState(null)
  const [roleByOrg, setRoleByOrg] = useState({})
  const [busyOrgId, setBusyOrgId] = useState(null)
  const [message, setMessage] = useState(null)

  // No se lista nada hasta que la persona busca: así no se expone el
  // directorio completo de empresas a cualquiera que cree una cuenta.
  async function search(e) {
    e?.preventDefault()
    const q = query.trim()
    if (q.length < 3) {
      setError('Escribe al menos 3 letras del nombre de la empresa.')
      return
    }
    setLoading(true)
    setError(null)
    const { data, error } = await supabase.rpc('search_organizations', { p_query: q })
    setLoading(false)
    setSearched(true)
    if (error) setError(userMessage(error))
    else setResults(data || [])
  }

  async function handleRequest(org) {
    setBusyOrgId(org.organization_id)
    setError(null)
    setMessage(null)
    const role = roleByOrg[org.organization_id] || 'empleado'
    const { error } = await supabase.rpc('request_to_join', { p_organization_id: org.organization_id, p_role: role })
    setBusyOrgId(null)
    if (error) {
      setError(userMessage(error, 'No se pudo enviar la solicitud.'))
      return
    }
    setMessage(`Solicitud enviada a ${org.name}. El dueño la tiene que aprobar.`)
    search()
  }

  return (
    <div className="container">
      <BackButton />
      <h2 style={{ marginTop: 0 }}>Buscar empresas en Cotejo</h2>
      <p style={{ opacity: 0.7, fontSize: 14, marginTop: -8, marginBottom: 24 }}>
        Busca una empresa ya registrada y pide unirte, sin necesitar un enlace. El dueño de esa empresa aprueba
        o rechaza tu solicitud.
      </p>

      <form onSubmit={search} style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Nombre de la empresa..."
          style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
        />
        <button type="submit" className="btn btn-secondary" disabled={loading}>
          {loading ? 'Buscando...' : 'Buscar'}
        </button>
      </form>

      {error && <p className="error-text">{error}</p>}
      {message && <p style={{ color: 'var(--teal-text)', fontSize: 13, marginBottom: 12 }}>{message}</p>}

      {!searched ? (
        <p className="empty-state">Escribe el nombre de la empresa para buscarla.</p>
      ) : results.length === 0 && !loading ? (
        <p className="empty-state">No se encontraron empresas con ese nombre.</p>
      ) : (
        <div className="payment-list">
          {results.map((org) => (
            <div key={org.organization_id} className="payment-row" style={{ flexWrap: 'wrap', gap: 12 }}>
              <div>
                <div className="amount" style={{ fontSize: 14 }}>
                  {org.name}
                  {org.verification_status === 'verified' && (
                    <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 600, color: 'var(--teal-text)' }}>✓ Verificada</span>
                  )}
                </div>
                <div className="meta">
                  {org.country || 'HN'} · {org.org_type === 'autonomo' ? 'Personal' : 'Empresa'}
                </div>
              </div>
              <div className="actions-row" style={{ alignItems: 'center' }}>
                {org.already_member ? (
                  <span style={{ fontSize: 13, opacity: 0.7 }}>Ya perteneces aquí</span>
                ) : org.pending_request ? (
                  <span style={{ fontSize: 13, opacity: 0.7 }}>Solicitud pendiente</span>
                ) : (
                  <>
                    <select
                      value={roleByOrg[org.organization_id] || 'empleado'}
                      onChange={(e) => setRoleByOrg((prev) => ({ ...prev, [org.organization_id]: e.target.value }))}
                      style={{ fontSize: 13 }}
                    >
                      {Object.entries(ROLE_LABELS).map(([role, label]) => (
                        <option key={role} value={role}>{label}</option>
                      ))}
                    </select>
                    <button
                      className="btn btn-primary"
                      disabled={busyOrgId === org.organization_id}
                      onClick={() => handleRequest(org)}
                    >
                      {busyOrgId === org.organization_id ? 'Enviando...' : 'Solicitar unirme'}
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
