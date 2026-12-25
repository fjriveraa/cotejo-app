import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../hooks/useAuth'
import { supabase } from '../lib/supabase'
import { formatWhen } from '../lib/when'
import { loadFeed, isAlert, isPending, matches, totalsLabel } from '../lib/receiptFeed'
import { byDay, ReceiptRows } from '../components/ReceiptList'
import { hnDateOf, hnToday } from '../lib/dates'
import { SkeletonListRow } from '../components/Skeleton'
import { IconDoc, IconSearch } from '../components/icons'

const PER = 60
export const ALERT_TYPES = ['risk_flag', 'confirmation_reversed']
// Dos filtros que se combinan: hacia dónde fue el dinero y, aparte, su estado.
const DIRS = [
  { id: 'todo', label: 'Todo', test: () => true },
  { id: 'in', label: 'Entradas', test: (it) => it.dir === 'in' },
  { id: 'out', label: 'Salidas', test: (it) => it.dir === 'out' },
]
const STATES = [
  { id: 'pend', label: 'Por confirmar', test: isPending },
  { id: 'alert', label: 'Alertas', test: isAlert },
]

const VIEWS = [
  { id: 'fecha', label: 'Por fecha', short: 'Fecha' },
  { id: 'banco', label: 'Por banco', short: 'Banco' },
  { id: 'grupo', label: 'Por grupo', short: 'Grupo' },
]
const MONTH_FMT = { month: 'long', year: 'numeric', timeZone: 'America/Tegucigalpa' }
const cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t)
const countLabel = (n) => `${n} comprobante${n === 1 ? '' : 's'}`

// Arma los bloques del Historial. Por fecha: un bloque por mes (el actual
// abierto), con sus días adentro. Por banco o por grupo: un bloque por cada
// banco o grupo (incluido «Sin banco» y «Sin grupo»), con los días adentro.
function sectionsOf(items, view) {
  const map = new Map()
  for (const it of items) {
    const key = view === 'fecha' ? hnDateOf(it.at).slice(0, 7)
      : view === 'banco' ? (it.dir === 'out' ? 'Salidas (sin banco)' : it.bank || 'Sin banco')
      : it.where || 'Sin grupo'
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(it)
  }
  const list = [...map.entries()].map(([key, rows]) => ({
    key, rows,
    label: view === 'fecha' ? cap(new Date(rows[0].at).toLocaleDateString('es-HN', MONTH_FMT)) : key,
  }))
  if (view === 'fecha') return list.sort((a, b) => (a.key < b.key ? 1 : -1))
  // Los que más tienen primero; «Sin …» al final.
  const last = (k) => /^Sin |^Salidas \(/.test(k)
  return list.sort((a, b) => (last(a.key) - last(b.key)) || (b.rows.length - a.rows.length) || a.key.localeCompare(b.key, 'es'))
}

// Historial completo: todos los comprobantes de la cuenta activa, de cualquier
// fecha, de la misma fuente que "Últimos comprobantes" en Registrar. Dueños,
// administradores y contadores ven todo; quien solo registra, lo suyo.
export default function History() {
  const { membership } = useAuth()
  // Quien puede confirmar pagos ve todo; quien solo registra, lo suyo.
  const everyone = ['propietario', 'admin', 'contador', 'supervisor', 'auditor'].includes(membership?.role)
  const [items, setItems] = useState(null)
  const [next, setNext] = useState(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const [dir, setDir] = useState('todo')
  const [state, setState] = useState(null) // null | pend | alert
  const [q, setQ] = useState('')
  const [view, setView] = useState(() => { try { return localStorage.getItem('cotejo:histView') || 'fecha' } catch { return 'fecha' } })
  function changeView(v) { setView(v); try { localStorage.setItem('cotejo:histView', v) } catch { /* sin storage */ } }

  const orgId = membership?.organization_id
  // Avisos que solo llegan como notificación (alertas de riesgo y
  // confirmaciones revertidas): se muestran arriba y, al verlos, quedan leídos.
  const [alerts, setAlerts] = useState([])
  const [alertsLimit, setAlertsLimit] = useState(5)
  const markedRef = useRef(new Set())
  useEffect(() => {
    if (!membership?.id) return
    let alive = true
    const since = new Date(Date.now() - 60 * 864e5).toISOString()
    supabase.from('notifications').select('id, type, title, body, created_at, read')
      .eq('membership_id', membership.id).in('type', ALERT_TYPES)
      .gte('created_at', since).order('created_at', { ascending: false }).limit(30)
      .then(async ({ data }) => {
        if (!alive) return
        const list = data || []
        setAlerts(list)
        // Las nuevas siempre se muestran: nunca se ocultan detrás de "Ver más".
        setAlertsLimit(Math.max(5, list.reduce((last, n, i) => (n.read ? last : i + 1), 0)))
      })
    return () => { alive = false }
  }, [membership?.id])
  // Solo quedan leídas las alertas que de verdad se ven en pantalla.
  const shownAlerts = alerts.slice(0, alertsLimit)
  useEffect(() => {
    const ids = shownAlerts.filter((n) => !n.read && !markedRef.current.has(n.id)).map((n) => n.id)
    if (!ids.length) return
    ids.forEach((id) => markedRef.current.add(id))
    supabase.from('notifications').update({ read: true }).in('id', ids)
      .then(() => window.dispatchEvent(new Event('cotejo:alerts-seen')))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alerts, alertsLimit])

  useEffect(() => {
    if (!orgId) return
    let alive = true
    setItems(null); setNext(null)
    loadFeed({ organizationId: orgId, membershipId: membership.id, everyone, per: PER, team: true }).then((r) => {
      if (!alive) return
      setItems(r.items); setNext(r.next); setFailed(r.failed > 0)
    })
    return () => { alive = false }
  }, [orgId, membership?.id, everyone])

  async function loadOlder() {
    if (!next || loadingMore) return
    setLoadingMore(true)
    const r = await loadFeed({ organizationId: orgId, membershipId: membership.id, everyone, per: PER, before: next, team: true })
    const seen = new Set(items.map((it) => it.key))
    setItems([...items, ...r.items.filter((it) => !seen.has(it.key))])
    setNext(r.next); setFailed(r.failed > 0)
    setLoadingMore(false)
  }

  const query = q.trim()
  const shown = useMemo(() => {
    const d = DIRS.find((x) => x.id === dir)
    const st = STATES.find((x) => x.id === state)
    return (items || []).filter((it) => d.test(it) && (!st || st.test(it)) && matches(it, query))
  }, [items, dir, state, query])
  // Cuántos hay de cada estado dentro de la dirección elegida.
  const stateCount = useMemo(() => {
    const d = DIRS.find((x) => x.id === dir)
    const base = (items || []).filter(d.test)
    return Object.fromEntries(STATES.map((x) => [x.id, base.filter(x.test).length]))
  }, [items, dir])
  const filtered = Boolean(query) || dir !== 'todo' || Boolean(state)

  const sections = useMemo(() => sectionsOf(shown, view), [shown, view])
  const thisMonth = hnToday().slice(0, 7)
  const name = membership?.organizations?.name || 'esta cuenta'
  return (
    <div className="container history">
      <h2 className="history-title">Historial</h2>
      <p className="recent-scope">
        {everyone ? `Todos los comprobantes de ${name}: los que registra tu equipo, los que llegan por enlace y las salidas.` : `Los comprobantes que registraste en ${name}.`}
      </p>

      {alerts.length > 0 && (
        <section className="history-alerts" aria-label="Alertas">
          <h3>Alertas de seguridad</h3>
          {shownAlerts.map((n) => (
            <div key={n.id} className={`history-alert${n.read ? '' : ' is-new'}`}>
              <span className="history-alert-icon" aria-hidden="true">{n.type === 'confirmation_reversed' ? '↺' : '!'}</span>
              <div>
                <b>{n.title || (n.type === 'confirmation_reversed' ? 'Confirmación revertida' : 'Alerta de riesgo')}</b>
                {n.body && <p>{n.body}</p>}
                <small>{formatWhen(n.created_at)}</small>
              </div>
            </div>
          ))}
          {alerts.length > shownAlerts.length && (
            <button type="button" className="link-btn history-alerts-more" onClick={() => setAlertsLimit(alerts.length)}>
              Ver {alerts.length - shownAlerts.length} más
            </button>
          )}
        </section>
      )}

      <label className="history-search">
        <IconSearch width={16} height={16} aria-hidden="true" />
        <input
          type="search"
          inputMode="search"
          placeholder="Buscar por nombre, monto o referencia"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Buscar comprobantes"
        />
      </label>

      <div className="att-seg att-seg-full history-dir seg-slide-n has-pick" style={{ '--n': DIRS.length, '--i': Math.max(0, DIRS.findIndex((d) => d.id === dir)) }} role="tablist" aria-label="Dirección del dinero">
        {DIRS.map((d) => (
          <button key={d.id} type="button" role="tab" aria-selected={dir === d.id} className={dir === d.id ? 'active' : ''} onClick={() => setDir(d.id)}>{d.label}</button>
        ))}
      </div>

      <div className="history-states" aria-label="Estado">
        {STATES.map((x) => (
          <button
            key={x.id}
            type="button"
            aria-pressed={state === x.id}
            className={`history-state history-state-${x.id}${state === x.id ? ' active' : ''}`}
            onClick={() => setState(state === x.id ? null : x.id)}
          >
            <span>{x.label}</span>
            <b className={stateCount[x.id] ? '' : 'is-zero'}>{stateCount[x.id] ?? 0}</b>
          </button>
        ))}
      </div>

      <div className="history-groupby" role="tablist" aria-label="Agrupar">
        <span className="history-groupby-label">Agrupar por</span>
        {VIEWS.map((v) => (
          <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={view === v.id ? 'active' : ''} onClick={() => changeView(v.id)}>{v.short}</button>
        ))}
      </div>

      {failed && <p className="error-text">Una parte no se pudo cargar. Revisa tu conexión y vuelve a abrir esta pantalla.</p>}

      {items === null ? (
        <><SkeletonListRow /><SkeletonListRow /><SkeletonListRow /></>
      ) : shown.length === 0 ? (
        <div className="empty-state-friendly">
          <IconDoc width={34} height={34} />
          <div className="title">{filtered ? 'Nada con ese filtro' : 'Todavía nada por aquí'}</div>
          <div className="subtitle">
            {filtered
              ? (next ? 'Hay comprobantes más antiguos sin cargar; búscalos abajo.' : 'Prueba con otra palabra o quita el filtro.')
              : 'Cuando registres o recibas un comprobante, va a aparecer aquí.'}
          </div>
        </div>
      ) : (
        <div className="history-sections" key={`${dir}-${state || 'all'}-${view}`}>
          {sections.map((sec, i) => {
            const totals = totalsLabel(sec.rows)
            return (
              <details key={`${view}-${sec.key}`} className="history-block" open={view === 'fecha' ? sec.key === thisMonth || i === 0 : sections.length <= 3}>
                <summary>
                  <span className="history-block-name">{sec.label}</span>
                  <span className="history-block-meta">{countLabel(sec.rows.length)}{totals ? ` · ${totals}` : ''}</span>
                </summary>
                {byDay(sec.rows).map((d) => {
                  const dt = totalsLabel(d.rows)
                  return (
                    <div key={d.label} className="history-day">
                      <div className="history-day-head">
                        <span>{d.label}</span>
                        <span>{d.rows.length}{dt ? ` · ${dt.replace('confirmado: ', '')}` : ''}</span>
                      </div>
                      <ReceiptRows rows={d.rows} />
                    </div>
                  )
                })}
              </details>
            )
          })}
        </div>
      )}

      {items !== null && (
        next ? (
          <button type="button" className="recent-all history-more" disabled={loadingMore} onClick={loadOlder}>
            {loadingMore ? 'Cargando…' : 'Cargar más antiguos'}
          </button>
        ) : items.length > 0 && <p className="recent-end history-end">No hay comprobantes más antiguos</p>
      )}
    </div>
  )
}
