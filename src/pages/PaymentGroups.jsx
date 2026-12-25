import { useEffect, useState } from 'react'
import { useDraft } from '../hooks/useDraft'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import OutgoingFolders from './OutgoingFolders'
import { useFeatures } from '../lib/features'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { SkeletonPaymentList } from '../components/Skeleton'
import { IconUsers } from '../components/icons'
import { money, sumByCurrency, sumByCurrencyLabel } from '../lib/settlement'
import { groupByMonth } from '../lib/outgoing'
import { hnDateOf, hnToday } from '../lib/dates'
import { formatWhen } from '../lib/when'
import { userMessage } from '../lib/friendlyErrors'

// Plantillas: cada tipo de cobro arranca ya armado. En residenciales y torres
// se crean solas las casas o apartamentos (Casa 1, Casa 2…), cada una con su
// propio enlace, para ver de un vistazo quién ya pagó la cuota del mes.
const TEMPLATES = [
  { id: 'residencial', title: 'Residencial', hint: 'Casas', unit: 'Casa', name: 'Cuota de mantenimiento', period: 'monthly', count: 20 },
  { id: 'torre', title: 'Torre', hint: 'Apartamentos', unit: 'Apto', name: 'Cuota de mantenimiento', period: 'monthly', count: 24 },
  { id: 'academia', title: 'Academia', hint: 'Alumnos', unit: null, name: 'Mensualidad', period: 'monthly' },
  { id: 'otro', title: 'Otro', hint: 'Lo armas tú', unit: null, name: '', period: 'monthly' }
]

const PERIODS = [
  { id: 'monthly', title: 'Cada mes', hint: 'Cuota fija' },
  { id: 'once', title: 'Una vez', hint: 'Un solo pago' },
  { id: 'installments', title: 'En cuotas', hint: '1, 2, 3, 4…' }
]
const PERIOD_LABEL = { monthly: 'cada mes', once: 'una sola vez', installments: 'en cuotas' }

const DONE = new Set(['confirmed', 'confirmed_manual'])
const WAITING = new Set(['pending', 'under_review'])
const IN_STATUS = { pending: 'Por confirmar', under_review: 'En revisión', not_confirmed: 'No confirmado', not_found: 'No encontrado' }

const GROUP_DRAFT = { tpl: 'residencial', unitCount: '20', showForm: false, name: '', periodType: 'monthly', defaultAmount: '', instCount: 4, firstDue: '', dueDay: '' }

export default function PaymentGroups() {
  const navigate = useNavigate()
  // Lo que se escribe al crear un cobro se guarda en el teléfono: si la app se
  // cierra al cambiar de app, al volver sigue ahí.
  const [draft, setDraft, clearDraft] = useDraft('new-group', GROUP_DRAFT)
  const field = (k) => (v) => setDraft((d) => ({ ...d, [k]: typeof v === 'function' ? v(d[k]) : v }))
  const { tpl, unitCount, showForm, name, periodType, defaultAmount, instCount, firstDue, dueDay } = draft
  const setTpl = field('tpl'), setUnitCount = field('unitCount'), setShowForm = field('showForm'), setName = field('name')
  const setPeriodType = field('periodType'), setDefaultAmount = field('defaultAmount'), setInstCount = field('instCount')
  const setFirstDue = field('firstDue'), setDueDay = field('dueDay')
  const [progress, setProgress] = useState(null)
  const [params, setParams] = useSearchParams()
  const { isOn } = useFeatures()
  const cobrosOn = isOn('cobros')
  const pagosOn = isOn('pagos')
  const tab = (params.get('tipo') === 'pagos' && pagosOn) || !cobrosOn ? 'pagos' : 'cobros'
  const tabs = !(cobrosOn && pagosOn) ? null : (
    <div className={`seg-control groups-seg seg-slide${tab === 'pagos' ? ' is-second' : ''}`} role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'cobros'} className={`seg-item${tab === 'cobros' ? ' active' : ''}`} onClick={() => setParams({}, { replace: true })}><span className="dest-arrow in" aria-hidden="true">↓</span> Entradas</button>
      <button type="button" role="tab" aria-selected={tab === 'pagos'} className={`seg-item${tab === 'pagos' ? ' active' : ''}`} onClick={() => setParams({ tipo: 'pagos' }, { replace: true })}><span className="dest-arrow out" aria-hidden="true">↑</span> Salidas</button>
    </div>
  )
  const { membership } = useAuth()
  const [groups, setGroups] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [parentOf, setParentOf] = useState({})
  const [creating, setCreating] = useState(false)
  // Lo que llegó a cada grupo: para que Entradas muestre lo mismo que Salidas
  // (total del mes, avance, orden y la vista por mes).
  const [subs, setSubs] = useState([])
  // grupos | mes; se recuerda en la sesión para que al volver de un grupo siga igual.
  const [view, setViewState] = useState(() => { try { return sessionStorage.getItem('cotejo:inView') || 'grupos' } catch { return 'grupos' } })
  const setView = (v) => { setViewState(v); try { sessionStorage.setItem('cotejo:inView', v) } catch { /* sin storage */ } }
  const [sortBy, setSortBy] = useState(() => { try { return localStorage.getItem('cotejo:inSort') || 'reciente' } catch { return 'reciente' } })
  function changeSort(v) { setSortBy(v); try { localStorage.setItem('cotejo:inSort', v) } catch { /* sin storage */ } }

  useEffect(() => {
    if (!membership) return
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membership?.organization_id])

  async function load() {
    setLoading(true)
    setError(null)
    let res
    try {
      res = await supabase.rpc('list_payment_groups', { p_organization_id: membership.organization_id })
      // Un corte momentáneo de internet se reintenta una vez antes de avisar.
      if (res.error && /load failed|failed to fetch|network|sin conexión/i.test(res.error.message || '')) {
        await new Promise((r) => setTimeout(r, 1200))
        res = await supabase.rpc('list_payment_groups', { p_organization_id: membership.organization_id })
      }
    } catch (e) {
      res = { error: { message: String(e?.message || e) } }
    }
    try {
      const sr = await supabase.from('guest_submissions')
        .select('id, group_id, group_member_id, amount, currency, status, created_at, submitter_name, reference_raw')
        .eq('organization_id', membership.organization_id).not('group_id', 'is', null)
        .order('created_at', { ascending: false }).limit(2000)
      setSubs(sr.data || [])
    } catch { setSubs([]) }
    try {
      const pr = await supabase.rpc('payment_group_parents', { p_organization_id: membership.organization_id })
      const map = {}
      ;(pr.data || []).forEach((r) => { if (r.parent_group_id) map[r.group_id] = { parent: r.parent_group_id, label: r.option_label } })
      setParentOf(map)
    } catch { /* sin anidar si falla */ }
    setLoading(false)
    if (res.error) setError(/load failed|failed to fetch|network|sin conexión/i.test(res.error.message || '') ? 'No se pudo cargar por la conexión. Toca Reintentar.' : res.error.message)
    else setGroups(res.data || [])
  }

  async function handleCreate(e) {
    e.preventDefault()
    if (!name.trim()) return
    if (periodType === 'installments' && !(Number(defaultAmount) > 0)) { setError('Escribe el monto de cada cuota.'); return }
    setCreating(true)
    setError(null)
    const { data: created, error } = await supabase.rpc('create_payment_group', {
      p_organization_id: membership.organization_id,
      p_name: name.trim(),
      p_period_type: periodType,
      p_default_expected_amount: defaultAmount ? Number(defaultAmount) : null
    })
    if (error) {
      setCreating(false)
      setError(userMessage(error))
      return
    }
    const newId = (Array.isArray(created) ? created[0] : created)?.group_id
    if (newId && (periodType === 'installments' || firstDue || dueDay)) {
      const { error: bErr } = await supabase.rpc('set_group_billing', {
        p_group_id: newId,
        p_installments: periodType === 'installments' ? instCount : null,
        p_first_due_date: periodType !== 'monthly' && firstDue ? firstDue : null,
        p_due_day: periodType === 'monthly' && dueDay ? Number(dueDay) : null
      })
      if (bErr) console.error('No se guardaron las fechas del cobro:', bErr)
    }
    const t = TEMPLATES.find((x) => x.id === tpl)
    const n = Math.min(300, Math.max(0, Number(unitCount) || 0))
    if (newId && t?.unit && n > 0) {
      // De a 6 a la vez: rápido sin saturar la conexión.
      let done = 0
      setProgress({ done: 0, total: n })
      const names = Array.from({ length: n }, (_, i) => `${t.unit} ${i + 1}`)
      for (let i = 0; i < names.length; i += 6) {
        await Promise.all(names.slice(i, i + 6).map((dn) => supabase.rpc('add_payment_group_member', { p_group_id: newId, p_display_name: dn }).then(() => { done += 1; setProgress({ done, total: n }) })))
      }
      setProgress(null)
    }
    setCreating(false)
    clearDraft()
    if (newId) { navigate(`/grupos/${newId}`); return }
    setDraft(GROUP_DRAFT)
    load()
  }

  if (tab === 'pagos') {
    return (
      <div className="container">
        <h2 style={{ marginTop: 0 }}>Grupos</h2>
        {tabs}
        <h3 className="mov-section">Proveedores</h3>
        <OutgoingFolders />
      </div>
    )
  }

  if (loading) {
    return (
      <div className="container">
        <h2 style={{ marginTop: 0 }}>Grupos</h2>
        {tabs}
        <SkeletonPaymentList rows={3} />
      </div>
    )
  }

  return (
    <div className="container">
      <h2 style={{ marginTop: 0 }}>Grupos</h2>
      {tabs}
      <h3 className="mov-section">Clientes</h3>
      <p className="groups-intro">Grupos de quienes te pagan, cada uno con su enlace. Ves quién ya pagó y quién falta.</p>

      {error && (
        <p className="error-text">
          {error}{' '}
          <button type="button" className="btn btn-secondary" style={{ fontSize: 13, padding: '2px 10px' }} onClick={load}>Reintentar</button>
        </p>
      )}

      {!showForm ? (
        <button type="button" className="btn btn-primary" onClick={() => { setShowForm(true); if (!name) setName(TEMPLATES.find((t) => t.id === tpl)?.name || '') }} style={{ marginBottom: 20 }}>
          + Nuevo grupo
        </button>
      ) : (
        <div className="card" style={{ marginBottom: 20, maxWidth: 480 }}>
          <form onSubmit={handleCreate}>
            <div className="field">
              <label>¿Cada cuánto te pagan?</label>
              <div className="out-modes tpl-grid" role="radiogroup">
                {TEMPLATES.map((t) => (
                  <button key={t.id} type="button" role="radio" aria-checked={tpl === t.id} className={`out-mode${tpl === t.id ? ' active' : ''}`}
                    onClick={() => { setTpl(t.id); setPeriodType(t.period); if (t.count) setUnitCount(String(t.count)); if (!name.trim() || TEMPLATES.some((x) => x.name && x.name === name.trim())) setName(t.name) }}>
                    <strong>{t.title}</strong><small>{t.hint}</small>
                  </button>
                ))}
              </div>
            </div>
            {TEMPLATES.find((t) => t.id === tpl)?.unit && (
              <div className="field">
                <label htmlFor="unitCount">¿Cuántas {tpl === 'torre' ? 'unidades' : 'casas'}?</label>
                <input id="unitCount" type="number" inputMode="numeric" min="1" max="300" value={unitCount} onChange={(e) => setUnitCount(e.target.value)} />
                <p className="field-hint">Se crean {TEMPLATES.find((t) => t.id === tpl).unit} 1, {TEMPLATES.find((t) => t.id === tpl).unit} 2… cada una con su enlace. Luego les pones el nombre del dueño si quieres.</p>
              </div>
            )}
            {tpl === 'academia' && <p className="field-hint" style={{ marginTop: -6 }}>Después agregas a tus alumnos uno por uno o importas la lista desde Excel o una foto.</p>}
            <div className="field">
              <label htmlFor="groupName">Nombre del grupo</label>
              <input id="groupName" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="ej. Cuota de mantenimiento — Residencial Los Pinos" required />
            </div>
            <div className="field">
              <label id="periodTypeLabel">¿Cómo se cobra?</label>
              <div className="out-modes pay-modes" role="radiogroup" aria-labelledby="periodTypeLabel">
                {PERIODS.map((p) => (
                  <button key={p.id} type="button" role="radio" aria-checked={periodType === p.id} className={`out-mode${periodType === p.id ? ' active' : ''}`} onClick={() => setPeriodType(p.id)}>
                    <strong>{p.title}</strong><small>{p.hint}</small>
                  </button>
                ))}
              </div>
            </div>
            {periodType === 'installments' && (
              <div className="inst-row">
                <div className="field">
                  <label id="instCountLabel">Número de pagos</label>
                  <div className="stepper" role="group" aria-labelledby="instCountLabel">
                    <button type="button" aria-label="Menos pagos" onClick={() => setInstCount((n) => Math.max(2, n - 1))} disabled={instCount <= 2}>−</button>
                    <output aria-live="polite">{instCount}</output>
                    <button type="button" aria-label="Más pagos" onClick={() => setInstCount((n) => Math.min(60, n + 1))} disabled={instCount >= 60}>+</button>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="defaultAmount">Monto de cada cuota</label>
                  <input id="defaultAmount" type="number" inputMode="decimal" step="0.01" min="0" value={defaultAmount} onChange={(e) => setDefaultAmount(e.target.value)} placeholder="ej. 2500" required />
                </div>
              </div>
            )}
            {periodType === 'installments' && Number(defaultAmount) > 0 && (
              <div className="inst-preview" aria-hidden="true">
                <div className="inst-dots">{Array.from({ length: Math.min(instCount, 12) }, (_, i) => <span key={i}>{i + 1}</span>)}{instCount > 12 && <span>…</span>}</div>
                <div>Total: <strong>L {(instCount * Number(defaultAmount)).toLocaleString('es-HN', { minimumFractionDigits: 2 })}</strong> en {instCount} pagos</div>
              </div>
            )}
            {periodType !== 'installments' && (
              <div className="field">
                <label htmlFor="defaultAmount">Monto por persona (opcional)</label>
                <input id="defaultAmount" type="number" inputMode="decimal" step="0.01" min="0" value={defaultAmount} onChange={(e) => setDefaultAmount(e.target.value)} placeholder="ej. 1500" />
              </div>
            )}
            {periodType === 'monthly' ? (
              <div className="field">
                <label htmlFor="dueDay">Día de pago (opcional)</label>
                <select id="dueDay" value={dueDay} onChange={(e) => setDueDay(e.target.value)}>
                  <option value="">Sin día fijo</option>
                  {Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>El día {i + 1} de cada mes</option>)}
                </select>
                <p className="field-hint">Sirve para los recordatorios. Lo cambias cuando quieras.</p>
              </div>
            ) : (
              <div className="field">
                <label htmlFor="firstDue">{periodType === 'installments' ? 'La primera cuota vence (opcional)' : 'Fecha límite (opcional)'}</label>
                <input id="firstDue" type="date" value={firstDue} onChange={(e) => setFirstDue(e.target.value)} />
                <p className="field-hint">{periodType === 'installments' ? 'Las demás vencen el mismo día de cada mes.' : 'Sirve para los recordatorios.'}</p>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {progress ? `Creando ${progress.done} de ${progress.total}...` : creating ? 'Creando...' : 'Crear grupo'}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => { clearDraft(); setDraft(GROUP_DRAFT) }}>Cancelar</button>
            </div>
          </form>
        </div>
      )}

      {groups.length === 0 ? (
        <div className="empty-state-friendly">
          <IconUsers width={36} height={36} />
          <div className="title">Todavía no tienes grupos</div>
          <div className="subtitle">Por ejemplo, la cuota mensual de tus clientes. Crea el primero con «+ Nuevo grupo».</div>
        </div>
      ) : (() => {
        const month = hnToday().slice(0, 7)
        const bySub = {}
        subs.forEach((x) => { (bySub[x.group_id] ||= []).push(x) })
        const statsOf = (ids, g) => {
          const rows = ids.flatMap((id) => bySub[id] || [])
          const monthDone = rows.filter((x) => DONE.has(x.status) && hnDateOf(x.created_at).slice(0, 7) === month)
          const paid = new Set(monthDone.map((x) => x.group_member_id).filter(Boolean)).size
          const members = ids.reduce((t, id) => t + Number(groups.find((k) => k.group_id === id)?.member_count || 0), 0)
          return {
            total: sumByCurrencyLabel(sumByCurrency(monthDone, { fallback: g.currency || 'HNL' })),
            hasTotal: monthDone.length > 0,
            paid, members,
            waiting: rows.filter((x) => WAITING.has(x.status)).length,
            last: rows[0]?.created_at || g.created_at || '',
          }
        }
        const top = groups.filter((g) => !parentOf[g.group_id])
        const kidsOf = (g) => groups.filter((k) => parentOf[k.group_id]?.parent === g.group_id)
        const withStats = top.map((g) => { const kids = kidsOf(g); return { g, kids, st: statsOf([g.group_id, ...kids.map((k) => k.group_id)], g) } })
        const sorted = [...withStats].sort((x, y) => sortBy === 'nombre' ? x.g.name.localeCompare(y.g.name, 'es', { numeric: true })
          : sortBy === 'falta' ? (y.st.members - y.st.paid) - (x.st.members - x.st.paid)
          : String(y.st.last).localeCompare(String(x.st.last)))
        const card = (g, st, kids, child = false) => {
          const monthly = g.period_type === 'monthly'
          const pct = monthly && st.members > 0 ? Math.min(100, Math.round((st.paid / st.members) * 100)) : null
          const done = monthly && st.members > 0 && st.paid >= st.members
          const label = child ? (parentOf[g.group_id]?.label || g.name) : g.name
          return (
            <Link key={g.group_id} to={`/grupos/${g.group_id}`} className={`out-item${child ? ' in-item-child' : ''}`}>
              <div className="out-item-top">
                <span className="out-item-name">{label}</span>
                <span className={`out-item-head${done ? ' is-done' : ''}`}>{st.hasTotal ? st.total : 'Sin pagos este mes'}</span>
              </div>
              <div className="out-item-meta">
                {[kids.length ? `${kids.length} ${kids.length === 1 ? 'subgrupo' : 'subgrupos'}` : null,
                  `${st.members} ${st.members === 1 ? 'persona' : 'personas'}`,
                  child && g.default_expected_amount ? money(g.default_expected_amount, g.currency || 'HNL') : null,
                  PERIOD_LABEL[g.period_type] ? `Se cobra ${PERIOD_LABEL[g.period_type]}` : null,
                  !g.active ? 'archivado' : null].filter(Boolean).join(' · ')}
              </div>
              {pct !== null && <div className="share-bar"><span style={{ width: `${pct}%` }} /></div>}
              <div className="out-item-detail">
                {[monthly && st.members > 0 ? `${st.paid} de ${st.members} pagaron este mes${st.members - st.paid > 0 ? ` · faltan ${st.members - st.paid}` : ''}` : null,
                  st.waiting ? `${st.waiting} por confirmar` : null].filter(Boolean).join(' · ') || 'Toca para ver quién pagó'}
              </div>
            </Link>
          )
        }
        const groupName = Object.fromEntries(groups.map((g) => [g.group_id, parentOf[g.group_id]?.label || g.name]))
        const monthRows = subs.filter((x) => DONE.has(x.status) || WAITING.has(x.status)).map((x) => ({ ...x, paid_on: hnDateOf(x.created_at) }))
        return (
          <>
            <div className="att-seg att-seg-full out-view" role="tablist">
              <button type="button" role="tab" aria-selected={view === 'grupos'} className={view === 'grupos' ? 'active' : ''} onClick={() => setView('grupos')}>Grupos</button>
              <button type="button" role="tab" aria-selected={view === 'mes'} className={view === 'mes' ? 'active' : ''} onClick={() => setView('mes')}>Por mes</button>
            </div>
            {view === 'grupos' ? (
              <>
                <div className="out-sort">
                  <label htmlFor="inSort">Ordenar</label>
                  <select id="inSort" value={sortBy} onChange={(e) => changeSort(e.target.value)}>
                    <option value="reciente">Actividad reciente</option>
                    <option value="nombre">Nombre</option>
                    <option value="falta">Los que más faltan</option>
                  </select>
                </div>
                <div className="out-list">
                  {sorted.map(({ g, kids, st }) => (
                    <div key={g.group_id} className="in-item-wrap">
                      {card(g, st, kids)}
                      {kids.map((k) => card(k, statsOf([k.group_id], k), [], true))}
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="out-payments out-bymonth">
                {monthRows.length === 0 && <p className="field-hint">Todavía no hay comprobantes en tus grupos.</p>}
                {groupByMonth(monthRows).map((m) => (
                  <section key={m.key} className="out-month">
                    <div className="out-month-head">
                      <span className="out-month-name">{m.label}</span>
                      <span className="out-month-sum">{sumByCurrencyLabel(sumByCurrency(m.items.filter((x) => DONE.has(x.status))))}</span>
                    </div>
                    {m.items.map((x) => (
                      <Link key={x.id} to={`/grupos/${x.group_id}`} className="out-pay out-pay-link">
                        <div className="out-pay-text">
                          <span className="out-pay-title">{groupName[x.group_id] || 'Grupo'}</span>
                          <span className="out-pay-meta">{[x.submitter_name, formatWhen(x.created_at), x.reference_raw ? `Ref. ${x.reference_raw}` : null, IN_STATUS[x.status]].filter(Boolean).join(' · ')}</span>
                        </div>
                        <span className="out-pay-amt">{money(x.amount, x.currency || 'HNL')}</span>
                      </Link>
                    ))}
                  </section>
                ))}
              </div>
            )}
          </>
        )
      })()}
    </div>
  )
}
