import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { scheduleToPng, tableToPng, saveOrShareImage, rangeText } from '../lib/scheduleImage'
import ScheduleImport from '../components/ScheduleImport'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import EvidenceViewer from '../components/EvidenceViewer'
import Loading from '../components/Loading'
import { useDialog } from '../hooks/useDialog'
import {
  EVENT_LABELS, CORRECTABLE_EVENTS, hondurasDateStr, formatTime, formatDateLong, addDays, mondayOf,
  monthKey, monthLabel, weekKey, weekLabel, formatMinutes, summarize
} from '../lib/attendance'

const OWNER_ROLES = ['propietario', 'admin']
const SUPERVISE_ROLES = ['propietario', 'admin', 'supervisor']

const TABS = [
  { id: 'reporte', label: 'Reportes' },
  { id: 'horarios', label: 'Horarios' },
  { id: 'correcciones', label: 'Correcciones' },
  { id: 'config', label: 'Ajustes' }
]

export default function AttendanceReports() {
  const { membership } = useAuth()
  const orgId = membership?.organization_id
  const canSupervise = SUPERVISE_ROLES.includes(membership?.role)
  const isOwner = OWNER_ROLES.includes(membership?.role)
  const [tab, setTab] = useState('reporte')
  const [employees, setEmployees] = useState([])
  const [branches, setBranches] = useState([])

  const loadEmployees = useCallback(() => {
    if (!orgId) return
    Promise.all([
      supabase.rpc('list_attendance_employees', { p_organization_id: orgId }),
      supabase.rpc('list_attendance_included', { p_organization_id: orgId })
    ]).then(([emp, inc]) => {
      const flags = new Map((inc.data || []).map((x) => [x.membership_id, x.included]))
      // La cuenta Sucursal (reloj) no es una persona con horario: queda fuera salvo que se incluya a propósito.
      setEmployees((emp.data || []).map((e) => ({ ...e, display_name: shortName(e.display_name), included: flags.has(e.membership_id) ? flags.get(e.membership_id) : true })))
    })
  }, [orgId])

  const loadBranches = useCallback(() => {
    if (!orgId) return
    supabase.from('branches').select('id, name').eq('organization_id', orgId).eq('active', true).order('created_at').then(({ data }) => setBranches(data || []))
  }, [orgId])

  useEffect(() => {
    if (!orgId) return
    loadEmployees()
    loadBranches()
  }, [orgId, loadBranches, loadEmployees])

  return (
    <div className="container">
      <div className="att-header">
        <h1 className="page-title att-title">Asistencia</h1>
        <div className="att-actions">
          {isOwner && <Link to="/invitar" className="btn btn-secondary">+ Invitar empleado</Link>}
          {canSupervise && <Link to="/asistencia/marcar" className="btn btn-secondary">Abrir reloj</Link>}
        </div>
      </div>

      <div className="att-tabs" role="tablist">
        {TABS.filter((t) => t.id !== 'config' || isOwner).map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`att-tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>

      {tab === 'reporte' && <ReportTab orgId={orgId} orgName={membership?.organizations?.name || ''} employees={employees} branches={branches} canSupervise={canSupervise} />}
      {tab === 'horarios' && <ScheduleTab orgId={orgId} employees={employees} branches={branches} canEdit={canSupervise} onEmployeesChanged={loadEmployees} />}
      {tab === 'correcciones' && <CorrectionsTab orgId={orgId} canReview={canSupervise} />}
      {tab === 'config' && isOwner && <ConfigTab orgId={orgId} branches={branches} onBranchesChanged={loadBranches} />}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Reportes                                                           */
/* ------------------------------------------------------------------ */

function periodRange(kind, customFrom, customTo) {
  const today = hondurasDateStr()
  if (kind === 'hoy') return [today, today]
  if (kind === 'semana') return [mondayOf(today), addDays(mondayOf(today), 6)]
  if (kind === 'mes') return [`${today.slice(0, 7)}-01`, today]
  if (kind === 'anio') return [`${today.slice(0, 4)}-01-01`, today]
  return [customFrom || today, customTo || today]
}

function groupKeyFor(view, dateStr) {
  if (view === 'dia') return dateStr
  if (view === 'semana') return weekKey(dateStr)
  if (view === 'mes') return monthKey(dateStr)
  return dateStr.slice(0, 4)
}

function groupLabel(view, key) {
  if (view === 'dia') return formatDateLong(key)
  if (view === 'semana') return weekLabel(key)
  if (view === 'mes') return monthLabel(key)
  return `Año ${key}`
}

function ReportTab({ orgId, orgName, employees, branches, canSupervise }) {
  const [period, setPeriod] = useState('semana')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [view, setView] = useState('dia')
  const [employeeId, setEmployeeId] = useState('')
  const [branchId, setBranchId] = useState('')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [detail, setDetail] = useState(null)
  // Solo vale la respuesta del último filtro pedido: si llega tarde una
  // anterior, se ignora (antes quedaba el filtro B con los datos de A).
  const reqSeq = useRef(0)

  const [from, to] = periodRange(period, customFrom, customTo)

  const load = useCallback(async () => {
    if (!orgId) return
    const seq = ++reqSeq.current
    setLoading(true)
    setError(null)
    // Al cambiar el filtro, lo anterior deja de valer: no se muestra ni se descarga.
    setRows([])
    const { data, error: err } = await supabase.rpc('attendance_report', {
      p_organization_id: orgId, p_from: from, p_to: to,
      p_membership_id: employeeId || null, p_branch_id: branchId || null
    })
    if (seq !== reqSeq.current) return
    setLoading(false)
    if (err) { setError(err.message); return }
    setRows(data || [])
  }, [orgId, from, to, employeeId, branchId])
  const canExport = !loading && !error && rows.length > 0

  useEffect(() => { load() }, [load])

  const groups = useMemo(() => {
    const map = new Map()
    for (const r of rows) {
      const k = groupKeyFor(view, r.work_date)
      if (!map.has(k)) map.set(k, [])
      map.get(k).push(r)
    }
    return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))
  }, [rows, view])

  function exportExcel() {
    if (!canExport) return
    const detailRows = [...rows].sort((a, b) => (a.work_date < b.work_date ? -1 : 1)).map((r) => ({
      Fecha: r.work_date,
      Empleado: r.employee_name,
      Sucursal: r.branch_name || '',
      'Hora de entrada asignada': r.scheduled_start ? r.scheduled_start.slice(0, 5) : '',
      'Entrada real': r.first_in ? formatTime(r.first_in) : '',
      'Salida real': r.last_out ? formatTime(r.last_out) : '',
      'Almuerzo efectivo (min)': r.lunch_minutes,
      'Pausas en almuerzo (min)': r.lunch_pause_minutes || 0,
      'Diferencia vs estipulado (min)': r.absent ? '' : r.lunch_diff_minutes,
      'Almuerzo no cuadra (revisar cámaras)': r.lunch_flag ? 'SÍ' : '',
      'Almuerzo excedido (min)': r.lunch_over_minutes,
      'Horas efectivas (sin almuerzo)': Number(((r.worked_minutes || 0) / 60).toFixed(2)),
      'Minutos tarde': r.late_minutes,
      'Horas extra': Number(((r.overtime_minutes || 0) / 60).toFixed(2)),
      Estado: r.absent ? 'Ausente' : r.incomplete ? 'Incompleto' : 'Completo'
    }))
    const byEmp = new Map()
    for (const r of rows) {
      if (!byEmp.has(r.membership_id)) byEmp.set(r.membership_id, { name: shortName(r.employee_name), rows: [] })
      byEmp.get(r.membership_id).rows.push(r)
    }
    const summaryRows = [...byEmp.values()].map(({ name, rows: rs }) => {
      const s = summarize(rs)
      return {
        Empleado: name,
        'Días trabajados': s.days,
        'Horas trabajadas': Number((s.worked / 60).toFixed(2)),
        'Minutos tarde (total)': s.late,
        'Días con tardanza': s.lateDays,
        'Horas extra': Number((s.overtime / 60).toFixed(2)),
        Ausencias: s.absences,
        'Días incompletos': s.incomplete
      }
    })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Resumen')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detailRows), 'Detalle')
    XLSX.writeFile(wb, `asistencia_${from}_a_${to}.xlsx`)
  }

  async function exportImage() {
    if (!canExport) return
    const sorted = [...rows].sort((a, b) => (a.work_date < b.work_date ? -1 : 1))
    const ids = new Set(rows.map((r) => r.membership_id))
    const hm = (m) => `${Math.floor((m || 0) / 60)}:${String(Math.round((m || 0) % 60)).padStart(2, '0')}`
    const red = '#A63A36'
    let cols, tableRows, title
    if (ids.size === 1) {
      title = `Asistencia de ${shortName(rows[0].employee_name)}`
      cols = [
        { label: 'Fecha', w: 130 }, { label: 'Entrada', w: 90, align: 'center' }, { label: 'Salida', w: 90, align: 'center' },
        { label: 'Almuerzo', w: 100, align: 'center' }, { label: 'Horas', w: 80, align: 'right' }, { label: 'Tarde', w: 80, align: 'right' },
        { label: 'Extra', w: 80, align: 'right' }, { label: 'Estado', w: 110 }
      ]
      tableRows = sorted.map((r) => [
        r.work_date.split('-').reverse().join('/'),
        r.first_in ? formatTime(r.first_in) : '',
        r.last_out ? formatTime(r.last_out) : '',
        r.absent ? '' : `${r.lunch_minutes || 0} min`,
        r.absent ? '' : hm(r.worked_minutes),
        (r.late_minutes || 0) > 0 ? { text: `${r.late_minutes} min`, color: red } : '',
        (r.overtime_minutes || 0) > 0 ? hm(r.overtime_minutes) : '',
        r.absent ? { text: 'Ausente', color: red, bold: true } : r.incomplete ? { text: 'Incompleto', color: '#8A5A00', bold: true } : 'Completo'
      ])
    } else {
      title = 'Resumen de asistencia'
      const byEmp = new Map()
      for (const r of rows) {
        if (!byEmp.has(r.membership_id)) byEmp.set(r.membership_id, { name: shortName(r.employee_name), rows: [] })
        byEmp.get(r.membership_id).rows.push(r)
      }
      cols = [
        { label: 'Empleado', w: 200 }, { label: 'Días', w: 70, align: 'right' }, { label: 'Horas', w: 90, align: 'right' },
        { label: 'Tarde (min)', w: 110, align: 'right' }, { label: 'Extra', w: 80, align: 'right' },
        { label: 'Ausencias', w: 100, align: 'right' }, { label: 'Incompletos', w: 110, align: 'right' }
      ]
      tableRows = [...byEmp.values()].map(({ name, rows: rs }) => {
        const s = summarize(rs)
        return [name, String(s.days), hm(s.worked), s.late ? { text: String(s.late), color: red } : '0', s.overtime ? hm(s.overtime) : '', s.absences ? { text: String(s.absences), color: red } : '0', s.incomplete ? String(s.incomplete) : '0']
      })
    }
    const blob = await tableToPng({ orgName, title, period: rangeText(from, to), cols, rows: tableRows, note: 'Horas efectivas, sin contar el almuerzo.' })
    await saveOrShareImage(blob, `asistencia_${from}_a_${to}.png`)
  }

  return (
    <div>
      <div className="card att-panel">
        <div className="att-seg" role="group" aria-label="Período">
          {[['hoy', 'Hoy'], ['semana', 'Semana'], ['mes', 'Mes'], ['anio', 'Año'], ['custom', 'Otro']].map(([id, label]) => (
            <button key={id} type="button" className={period === id ? 'active' : ''} onClick={() => setPeriod(id)}>{label}</button>
          ))}
        </div>
        {period === 'custom' && (
          <div className="att-filters">
            <label>Desde <input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} /></label>
            <label>Hasta <input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} /></label>
          </div>
        )}
        <div className="att-filters">
          <label>Agrupar por
            <select value={view} onChange={(e) => setView(e.target.value)}>
              <option value="dia">Día</option>
              <option value="semana">Semana</option>
              <option value="mes">Mes</option>
              <option value="anio">Año</option>
            </select>
          </label>
          <label>Empleado
            <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">Todos</option>
              {employees.filter((e) => e.included !== false && e.role !== 'marcador').map((e) => <option key={e.membership_id} value={e.membership_id}>{e.display_name}</option>)}
            </select>
          </label>
          <label>Sucursal
            <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">Todas</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        </div>
        <div className="att-foot">
          <span className="range">Del {from ? formatDateLong(from).toLowerCase() : '…'} al {to ? formatDateLong(to).toLowerCase() : '…'}</span>
          <span className="att-downloads">
            <button type="button" className="btn btn-secondary" style={{ fontSize: 13, padding: '8px 12px' }} onClick={exportExcel} disabled={!canExport}>Descargar Excel</button>
            <button type="button" className="btn btn-secondary" style={{ fontSize: 13, padding: '8px 12px' }} onClick={exportImage} disabled={!canExport}>Descargar imagen</button>
          </span>
        </div>
      </div>

      {error && <p className="error-text">{error}</p>}
      {loading ? (
        <Loading label="Cargando" />
      ) : error ? null : groups.length === 0 ? (
        <p style={{ opacity: 0.6, marginTop: 16 }}>No hay marcas en este período.</p>
      ) : (
        <div style={{ marginTop: 16, display: 'grid', gap: 10 }}>
          {groups.map(([key, groupRows], i) => (
            <GroupFolder key={key} view={view} gkey={key} rows={groupRows} defaultOpen={i === 0} onOpenDetail={setDetail} />
          ))}
        </div>
      )}

      {detail && (
        <DayDetail
          orgId={orgId}
          row={detail}
          canEdit={canSupervise}
          onClose={() => setDetail(null)}
          onChanged={load}
        />
      )}
    </div>
  )
}

function Totals({ s }) {
  const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`
  return (
    <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      <span className="att-chip ok">{formatMinutes(s.worked)} efectivas</span>
      {s.late > 0 && <span className="att-chip alert">{s.late} min tarde{s.lateDays ? ` · ${s.lateDays} d` : ''}</span>}
      {s.overtime > 0 && <span className="att-chip">{formatMinutes(s.overtime)} extra</span>}
      {s.pauses > 0 && <span className="att-chip">{formatMinutes(s.pauses)} en pausas</span>}
      {s.lunchFlags > 0 && <span className="att-chip alert">{plural(s.lunchFlags, 'almuerzo no cuadra', 'almuerzos no cuadran')}</span>}
      {s.absences > 0 && <span className="att-chip alert">{plural(s.absences, 'ausencia', 'ausencias')}</span>}
      {s.incomplete > 0 && <span className="att-chip">{plural(s.incomplete, 'incompleto', 'incompletos')}</span>}
    </span>
  )
}

function GroupFolder({ view, gkey, rows, defaultOpen, onOpenDetail }) {
  const s = summarize(rows)
  return (
    <details open={defaultOpen} className="card att-group" style={{ padding: 0 }}>
      <summary className="att-group-summary">
        <span className="att-group-title">{groupLabel(view, gkey)}</span>
        <Totals s={s} />
      </summary>
      <div className="att-scroll" style={{ padding: '0 16px 12px', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
        {view === 'dia' ? <DayRows rows={rows} onOpenDetail={onOpenDetail} /> : <EmployeeRows rows={rows} view={view} onOpenDetail={onOpenDetail} />}
      </div>
    </details>
  )
}

// "Reyna lizeth Ortes Jimenez" -> "Reyna Ortes": primer nombre y primer apellido.
function shortName(full) {
  const w = String(full || '').trim().split(/\s+/).filter(Boolean)
  if (w.length <= 2) return w.join(' ')
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1)
  return cap(w[0]) + ' ' + cap(w.length === 3 ? w[1] : w[2])
}

const th = { textAlign: 'left', fontSize: 11, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', opacity: 0.6, padding: '6px 8px', whiteSpace: 'nowrap' }
const stickyCol = { position: 'sticky', left: 0, width: 150, minWidth: 150, maxWidth: 150, whiteSpace: 'normal', background: 'var(--card)', zIndex: 2, boxShadow: '2px 0 4px -2px rgba(0,0,0,0.15)' }
const stickyName = { position: 'sticky', left: 0, background: 'var(--card)', zIndex: 1 }
const td = { padding: '6px 8px', fontSize: 14, whiteSpace: 'nowrap' }

function DayRows({ rows, onOpenDetail }) {
  return (
    <table className="att-table">
      <thead>
        <tr><th style={{ ...th, ...stickyName }}>Empleado</th><th style={th}>Entrada</th><th style={th}>Salida</th><th style={th}>Almuerzo</th><th style={th}>Efectivas</th><th style={th}>Tarde</th><th style={th}>Extra</th><th style={th}></th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.membership_id}-${r.work_date}`} style={{ borderTop: '1px solid var(--border)', cursor: 'pointer' }} onClick={() => onOpenDetail?.(r)}>
            <td style={{ ...td, ...stickyName }}><strong>{shortName(r.employee_name)}</strong>{r.branch_name && <span style={{ opacity: 0.55 }}> · {r.branch_name}</span>}</td>
            {r.absent ? (
              <td style={{ ...td, color: 'var(--rust-text)' }} colSpan={6}>Ausente{r.scheduled_start ? ` (entraba ${r.scheduled_start.slice(0, 5)})` : ''}</td>
            ) : (
              <>
                <td style={td}>{formatTime(r.first_in)}{r.scheduled_start && <span style={{ opacity: 0.5 }}> / {r.scheduled_start.slice(0, 5)}</span>}</td>
                <td style={td}>{r.last_out ? formatTime(r.last_out) : <span style={{ color: 'var(--rust-text)' }}>sin salida</span>}</td>
                <td style={td}>
                  {r.lunch_minutes ? `${r.lunch_minutes} min` : '—'}
                  {r.lunch_pause_minutes > 0 && <span style={{ opacity: 0.6 }}> · {r.lunch_pause_minutes} min pausa</span>}
                  {r.lunch_flag && <div style={{ color: 'var(--rust-text)', fontWeight: 700, fontSize: 12 }}>⚠ No cuadra ({r.lunch_diff_minutes > 0 ? '+' : ''}{r.lunch_diff_minutes} min) · revisar cámaras</div>}
                </td>
                <td style={td}>{formatMinutes(r.worked_minutes)}</td>
                <td style={{ ...td, color: r.late_minutes > 0 ? '#A63A36' : undefined, fontWeight: r.late_minutes > 0 ? 700 : 400 }}>{r.late_minutes > 0 ? `${r.late_minutes} min` : '—'}</td>
                <td style={td}>{r.overtime_minutes > 0 ? formatMinutes(r.overtime_minutes) : '—'}</td>
                <td style={td}>{r.incomplete ? <span title="Marcas incompletas" style={{ color: 'var(--amber)' }}>⚠</span> : ''}</td>
              </>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function EmployeeRows({ rows, onOpenDetail }) {
  const byEmp = new Map()
  for (const r of rows) {
    if (!byEmp.has(r.membership_id)) byEmp.set(r.membership_id, { name: shortName(r.employee_name), rows: [] })
    byEmp.get(r.membership_id).rows.push(r)
  }
  const list = [...byEmp.values()].sort((a, b) => a.name.localeCompare(b.name))
  return (
    <table className="att-table">
      <thead>
        <tr><th style={{ ...th, ...stickyName }}>Empleado</th><th style={th}>Días</th><th style={th}>Trabajadas</th><th style={th}>Min. tarde</th><th style={th}>Días tarde</th><th style={th}>Extra</th><th style={th}>Ausencias</th></tr>
      </thead>
      <tbody>
        {list.map(({ name, rows: rs }) => {
          const s = summarize(rs)
          return (
            <tr key={name} style={{ borderTop: '1px solid var(--border)' }}>
              <td style={{ ...td, ...stickyName }}><strong>{name}</strong></td>
              <td style={td}>{s.days}</td>
              <td style={td}>{formatMinutes(s.worked)}</td>
              <td style={{ ...td, color: s.late > 0 ? '#A63A36' : undefined, fontWeight: s.late > 0 ? 700 : 400 }}>{s.late}</td>
              <td style={td}>{s.lateDays}</td>
              <td style={td}>{s.overtime > 0 ? formatMinutes(s.overtime) : '—'}</td>
              <td style={{ ...td, color: s.absences > 0 ? '#A63A36' : undefined }}>{s.absences}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function DayDetail({ orgId, row, canEdit, onClose, onChanged }) {
  const dialog = useDialog()
  const [punches, setPunches] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [photo, setPhoto] = useState(null)
  const [showAdd, setShowAdd] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const { data, error: err } = await supabase.rpc('list_attendance_punches', {
      p_organization_id: orgId, p_membership_id: row.membership_id, p_work_date: row.work_date
    })
    setLoading(false)
    if (err) { setError(err.message); return }
    setPunches(data || [])
  }, [orgId, row])

  useEffect(() => { load() }, [load])

  async function voidPunch(p) {
    const reason = await dialog.prompt({
      title: 'Anular marca',
      message: 'Escribe el motivo. Queda en el historial.',
      multiline: true,
      required: true,
      confirmLabel: 'Anular',
      danger: true
    })
    if (!reason) return
    const { error: err } = await supabase.rpc('void_attendance_punch', { p_punch_id: p.punch_id, p_reason: reason })
    if (err) { setError(err.message); return }
    await load()
    onChanged()
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 50, display: 'grid', placeItems: 'center', padding: 12 }} onClick={onClose}>
      <div className="card" style={{ width: '100%', maxWidth: 520, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>{shortName(row.employee_name)}</h2>
            <div style={{ opacity: 0.65 }}>{formatDateLong(row.work_date)}</div>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cerrar</button>
        </div>
        {error && <p className="error-text">{error}</p>}
        {loading ? <Loading label="Cargando" /> : punches.length === 0 ? <p style={{ opacity: 0.6 }}>Sin marcas este día.</p> : (
          <div style={{ marginTop: 12 }}>
            {punches.map((p) => (
              <div key={p.punch_id} style={{ padding: '8px 0', borderTop: '1px solid var(--border)', opacity: p.voided_at ? 0.5 : 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ textDecoration: p.voided_at ? 'line-through' : 'none' }}>
                    <strong>{EVENT_LABELS[p.event_type]}</strong> · {formatTime(p.punched_at)}
                    {p.branch_name && <span style={{ opacity: 0.6 }}> · {p.branch_name}</span>}
                  </span>
                  <span style={{ display: 'flex', gap: 6 }}>
                    {p.photo_path && <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '2px 8px' }} onClick={() => setPhoto(p.photo_path)}>Foto</button>}
                    {canEdit && !p.voided_at && <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '2px 8px' }} onClick={() => voidPunch(p)}>Anular</button>}
                  </span>
                </div>
                {p.source === 'correccion' && <div style={{ fontSize: 12, opacity: 0.65 }}>{p.note}</div>}
                {p.source === 'telefono' && (
                  <div style={{ fontSize: 12, opacity: 0.75 }}>
                    Marcada desde teléfono
                    {p.geo?.lat != null ? (
                      <> · <a href={`https://www.google.com/maps?q=${p.geo.lat},${p.geo.lng}`} target="_blank" rel="noreferrer">ver ubicación</a>{p.geo.accuracy ? ` (±${Math.round(p.geo.accuracy)} m)` : ''}</>
                    ) : ' · sin ubicación'}
                  </div>
                )}
                {p.voided_at && <div style={{ fontSize: 12, color: 'var(--rust-text)' }}>Anulada: {p.void_reason}</div>}
              </div>
            ))}
          </div>
        )}
        {canEdit && (
          <div style={{ marginTop: 12 }}>
            {showAdd ? (
              <AddPunch orgId={orgId} row={row} onDone={async () => { setShowAdd(false); await load(); onChanged() }} />
            ) : (
              <button type="button" className="btn btn-secondary" onClick={() => setShowAdd(true)}>Agregar marca olvidada</button>
            )}
          </div>
        )}
        {photo && <EvidenceViewer bucket="attendance-photos" path={photo} onClose={() => setPhoto(null)} />}
      </div>
    </div>
  )
}

function AddPunch({ orgId, row, onDone }) {
  const [type, setType] = useState('entrada')
  const [time, setTime] = useState('08:00')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error: err } = await supabase.rpc('add_manual_attendance_punch', {
      p_organization_id: orgId, p_membership_id: row.membership_id, p_work_date: row.work_date,
      p_event_type: type, p_time: time, p_reason: reason
    })
    setBusy(false)
    if (err) { setError(err.message); return }
    onDone()
  }

  return (
    <form onSubmit={submit} style={{ display: 'grid', gap: 8 }}>
      <select value={type} onChange={(e) => setType(e.target.value)}>
        {CORRECTABLE_EVENTS.map((k) => <option key={k} value={k}>{EVENT_LABELS[k]}</option>)}
      </select>
      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo (obligatorio)" required />
      {error && <p className="error-text" style={{ margin: 0 }}>{error}</p>}
      <button className="btn" disabled={busy}>{busy ? 'Guardando...' : 'Guardar marca'}</button>
    </form>
  )
}

/* ------------------------------------------------------------------ */
/* Horarios                                                           */
/* ------------------------------------------------------------------ */

// Un color por sucursal (como en la hoja de papel). El rojo se reserva para los días libres.
const BRANCH_COLORS = [
  { bg: '#DCEFD6', border: '#9CCB8F' }, // verde
  { bg: '#EAD6F2', border: '#C39BDB' }, // morado
  { bg: '#D3E9F8', border: '#8FC0E6' }, // azul
  { bg: '#FBE2CF', border: '#EFB68B' }, // naranja
  { bg: '#F8F0BF', border: '#DCCB62' }, // amarillo
  { bg: '#D1EFE9', border: '#86CBBE' }  // turquesa
]
const branchColor = (branches, id) => {
  const i = branches.findIndex((b) => b.id === id)
  return i < 0 ? { bg: 'rgba(0,0,0,0.05)', border: 'rgba(0,0,0,0.2)' } : BRANCH_COLORS[i % BRANCH_COLORS.length]
}

function lastDayOfMonth(firstDay) {
  const [y, m] = firstDay.split('-').map(Number)
  return `${firstDay.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}

function ScheduleTab({ orgId, employees: allEmployees, branches, canEdit, onEmployeesChanged }) {
  const dialog = useDialog()
  const { membership: authMembership } = useAuth()
  const orgDisplayName = authMembership?.organizations?.name || ''
  // Quien está fuera del horario (ej. el reloj de la tienda o el propietario) no sale en la cuadrícula.
  const employees = allEmployees.filter((e) => e.included !== false && e.role !== 'marcador')
  const hidden = allEmployees.filter((e) => e.included === false && e.role !== 'marcador')
  const [showHidden, setShowHidden] = useState(false)
  async function setIncluded(mid, value) {
    const { error: err } = await supabase.rpc('set_attendance_included', { p_organization_id: orgId, p_membership_id: mid, p_included: value })
    if (err) { setError(err.message); return }
    onEmployeesChanged?.()
  }
  const [span, setSpan] = useState('semana') // semana | mes
  const [anchor, setAnchor] = useState(() => hondurasDateStr())
  const from = span === 'semana' ? mondayOf(anchor) : `${anchor.slice(0, 8)}01`
  const to = span === 'semana' ? addDays(from, 6) : lastDayOfMonth(from)
  const [items, setItems] = useState([])
  const [offs, setOffs] = useState([])
  const [vacs, setVacs] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [edit, setEdit] = useState(null) // { membership_id, name, date, current }
  const [msg, setMsg] = useState(null)
  const [profiles, setProfiles] = useState([])
  const [profileEdit, setProfileEdit] = useState(null) // { membership_id, name, current }
  const [importOpen, setImportOpen] = useState(false)
  const [view, setView] = useState('grid') // grid | branch | person

  const reqSeq = useRef(0)
  const load = useCallback(async () => {
    if (!orgId) return
    const seq = ++reqSeq.current
    setLoading(true)
    setError(null)
    const [{ data, error: err }, { data: prof }, { data: offData }, { data: vacData }] = await Promise.all([
      supabase.rpc('list_attendance_schedule', { p_organization_id: orgId, p_from: from, p_to: to }),
      supabase.rpc('list_attendance_profiles', { p_organization_id: orgId }),
      supabase.rpc('list_attendance_days_off', { p_organization_id: orgId, p_from: from, p_to: to }),
      supabase.rpc('list_attendance_vacations', { p_organization_id: orgId, p_from: from, p_to: to })
    ])
    if (seq !== reqSeq.current) return
    setOffs(offData || [])
    setVacs(vacData || [])
    setProfiles(prof || [])
    setLoading(false)
    if (err) { setError(err.message); setItems([]); return }
    setItems(data || [])
  }, [orgId, from, to])

  useEffect(() => { load() }, [load])

  const dayCount = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1
  const days = Array.from({ length: dayCount }, (_, i) => addDays(from, i))
  const compact = span === 'mes'

  function step(dir) {
    if (span === 'semana') { setAnchor(addDays(from, 7 * dir)); return }
    const [y, m] = from.split('-').map(Number)
    const d = new Date(Date.UTC(y, m - 1 + dir, 1))
    setAnchor(d.toISOString().slice(0, 10))
  }
  const cell = (mid, d) => items.find((x) => x.membership_id === mid && x.work_date === d)
  const isOff = (mid, d) => offs.some((x) => x.membership_id === mid && x.work_date === d)
  const isVac = (mid, d) => vacs.some((x) => x.membership_id === mid && x.work_date === d)


  async function downloadImage() {
    if (loading || error) return
    const minsOf = (c) => {
      if (!c?.start_time || !c?.end_time) return 0
      const [h1, m1] = c.start_time.split(':').map(Number)
      const [h2, m2] = c.end_time.split(':').map(Number)
      return Math.max(0, h2 * 60 + m2 - (h1 * 60 + m1))
    }
    const rows = employees.map((e) => {
      let total = 0
      const cells = days.map((d) => {
        if (isVac(e.membership_id, d)) return { vac: true }
        if (isOff(e.membership_id, d)) return { off: true }
        const c = cell(e.membership_id, d)
        if (!c || !c.start_time) return null
        total += minsOf(c)
        const col = branchColor(branches, c.branch_id)
        return { border: col.border, main: `${c.start_time.slice(0, 5)}${c.end_time ? ' – ' + c.end_time.slice(0, 5) : ''}`, sub: c.branch_name || branches.find((b) => b.id === c.branch_id)?.name || '' }
      })
      return { name: e.display_name, total: total ? `${Math.round(total / 6) / 10} h en el periodo` : '', cells }
    })
    const legend = [...branches.filter((b) => b.active !== false).map((b) => ({ border: branchColor(branches, b.id).border, label: b.name })), { border: '#C9921E', label: 'Vacaciones' }]
    const blob = await scheduleToPng({ orgName: orgDisplayName, title: 'Horario del personal', period: `${span === 'semana' ? 'Semana' : 'Mes'} del ${rangeText(from, to)}`, days, rows, legend })
    await saveOrShareImage(blob, `horario-${from}.png`)
  }

  async function copyPrevious() {
    setMsg(null)
    const { data, error: err } = await supabase.rpc('copy_attendance_week', {
      p_organization_id: orgId, p_from_monday: addDays(from, -7), p_to_monday: from
    })
    if (err) { setError(err.message); return }
    setMsg(`Se copiaron ${data} turnos de la semana anterior (lo que ya estaba asignado no se tocó).`)
    load()
  }

  return (
    <div>
      <div className="card sched-head">
        <div className="sched-nav">
          <button type="button" className="sched-step" aria-label="Anterior" onClick={() => step(-1)}>←</button>
          <strong className="sched-label">{span === 'semana' ? weekLabel(from) : monthLabel(from.slice(0, 7))}</strong>
          <button type="button" className="sched-step" aria-label="Siguiente" onClick={() => step(1)}>→</button>
        </div>
        <div className="att-seg att-seg-full">
          {[['semana', 'Semana'], ['mes', 'Mes']].map(([k, l]) => (
            <button key={k} type="button" className={span === k ? 'active' : ''} onClick={() => setSpan(k)}>{l}</button>
          ))}
        </div>
        <div className="sched-actions">
          {canEdit && <button type="button" className="btn btn-primary" onClick={() => setImportOpen(true)}>Importar horario</button>}
          {canEdit && span === 'semana' && <button type="button" className="btn btn-secondary" onClick={copyPrevious}>Copiar semana anterior</button>}
          <button type="button" className="btn btn-secondary" onClick={downloadImage} disabled={loading || Boolean(error)}>Descargar imagen</button>
        </div>
      </div>
      <div className="att-seg att-seg-full" style={{ margin: '12px 0 0' }}>
        {[['grid', 'Cuadrícula'], ['branch', 'Por sucursal'], ['person', 'Por persona']].map(([k, l]) => (
          <button key={k} type="button" className={view === k ? 'active' : ''} onClick={() => setView(k)}>{l}</button>
        ))}
      </div>
      {msg && <p style={{ color: 'var(--teal-text)' }}>{msg}</p>}
      {error && <p className="error-text">{error}</p>}
      {branches.length > 0 && (
        <div className="sched-legend">
          {branches.map((b) => {
            const col = branchColor(branches, b.id)
            return <span key={b.id} className="legend-chip" style={{ background: col.bg, borderColor: col.border }}>{b.name}</span>
          })}
          <span className="legend-chip" style={{ background: 'rgba(162,72,58,0.12)', borderColor: 'rgba(162,72,58,0.45)', color: 'var(--rust-text)' }}>Libre</span>
          <span className="legend-chip" style={{ background: 'rgba(201,146,30,0.16)', borderColor: 'rgba(201,146,30,0.55)', color: '#8A5A00' }}>🏖 Vacaciones</span>
        </div>
      )}
      {!loading && view === 'branch' && <BranchView days={days} items={items} offs={offs} employees={employees} branches={branches} />}
      {!loading && view === 'person' && <PersonView days={days} items={items} offs={offs} employees={employees} profiles={profiles} />}
      {loading ? <Loading label="Cargando" /> : view === 'grid' && (
        <div className="card att-grid-card" style={{ marginTop: 12, overflowX: 'auto', padding: 6, WebkitOverflowScrolling: 'touch' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: '4px 6px', width: 'max-content', minWidth: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...stickyCol, width: 140, minWidth: 140, maxWidth: 140, background: 'var(--card)', zIndex: 3, textAlign: 'left', fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', opacity: 1, color: 'var(--ink-soft, #7d7668)', padding: '4px 6px' }}>Equipo</th>
                {days.map((d) => {
                  const dow = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7
                  const isToday = d === hondurasDateStr()
                  return (
                    <th key={d} style={{ minWidth: compact ? 58 : 92, padding: '4px 2px', textAlign: 'center', fontWeight: 600, borderRadius: 10, background: isToday ? '#306950' : dow >= 5 ? 'rgba(0,0,0,0.04)' : 'transparent', color: isToday ? '#fff' : 'var(--ink-soft, #7d7668)' }}>
                      <div style={{ fontSize: 11, letterSpacing: '0.08em', textTransform: 'uppercase' }}>{['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'][dow]}</div>
                      <div style={{ fontSize: 18, fontWeight: 700, color: isToday ? '#fff' : 'var(--ink, #1f1b14)' }}>{d.slice(8)}</div>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {employees.map((e) => {
                const mins = days.reduce((acc, d) => {
                  const c = cell(e.membership_id, d)
                  if (!c || !c.start_time || !c.end_time || isOff(e.membership_id, d)) return acc
                  const [h1, m1] = c.start_time.split(':').map(Number)
                  const [h2, m2] = c.end_time.split(':').map(Number)
                  return acc + Math.max(0, h2 * 60 + m2 - (h1 * 60 + m1))
                }, 0)
                const workDays = days.filter((d) => cell(e.membership_id, d) && !isOff(e.membership_id, d)).length
                const freeDays = days.filter((d) => isOff(e.membership_id, d) && !isVac(e.membership_id, d)).length
                const vacDays = days.filter((d) => isVac(e.membership_id, d)).length
                const initials = (e.display_name || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase()
                return (
                  <tr key={e.membership_id}>
                    <td style={{ ...stickyCol, width: 140, minWidth: 140, maxWidth: 140, padding: '2px 6px 2px 2px', verticalAlign: 'middle' }}>
                      <button type="button" disabled={!canEdit} onClick={() => setProfileEdit({ membership_id: e.membership_id, name: e.display_name, current: profiles.find((x) => x.membership_id === e.membership_id) })}
                        style={{ all: 'unset', cursor: canEdit ? 'pointer' : 'default', display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
                        <span style={{ flex: '0 0 30px', height: 30, borderRadius: '50%', background: 'rgba(43,100,89,0.14)', color: 'var(--teal-text)', fontWeight: 700, fontSize: 12, display: 'grid', placeItems: 'center' }}>{initials}</span>
                        <span style={{ minWidth: 0 }}>
                          <strong style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', fontSize: 14, lineHeight: 1.2, overflow: 'hidden', wordBreak: 'break-word' }}>{e.display_name}</strong>
                          <span style={{ display: 'block', fontSize: 11, opacity: 0.65, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {workDays ? `${Math.round(mins / 6) / 10 || '—'} h · ${workDays} d` : 'Sin turnos'}
                          </span>
                          {(freeDays > 0 || vacDays > 0) && (
                            <span style={{ display: 'flex', gap: 4, marginTop: 2, flexWrap: 'nowrap' }}>
                              {freeDays > 0 && <em className="sched-tag sched-tag-free">{freeDays} libre</em>}
                              {vacDays > 0 && <em className="sched-tag sched-tag-vac">{vacDays} vac.</em>}
                            </span>
                          )}

                        </span>
                      </button>
                    </td>
                    {days.map((d) => {
                      const c = cell(e.membership_id, d)
                      const off = isOff(e.membership_id, d)
                      const vac = isVac(e.membership_id, d)
                      const col = c ? branchColor(branches, c.branch_id) : null
                      const isToday = d === hondurasDateStr()
                      return (
                        <td key={d} style={{ padding: 0, verticalAlign: 'middle', background: isToday ? 'rgba(43,100,89,0.06)' : 'transparent', borderRadius: 10 }}>
                          <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() => setEdit({ membership_id: e.membership_id, name: e.display_name, date: d, current: c, off, vac })}
                            style={{
                              width: '100%', minHeight: 54, overflow: 'hidden', borderRadius: 10, fontSize: 12, lineHeight: 1.25, padding: '4px 2px', cursor: canEdit ? 'pointer' : 'default',
                              display: 'grid', placeItems: 'center', alignContent: 'center',
                              color: vac ? '#8A5A00' : off ? '#A63A36' : 'var(--ink, #1f1b14)',
                              border: vac ? '1px solid rgba(201,146,30,0.55)' : off ? '1px solid rgba(162,72,58,0.35)' : c ? `1px ${c.is_default ? 'dashed' : 'solid'} ${col.border}` : '1px dashed rgba(0,0,0,0.12)',
                              background: vac ? 'rgba(201,146,30,0.16)' : off ? 'rgba(162,72,58,0.10)' : c ? col.bg : 'transparent'
                            }}
                          >
                            {vac ? <><span style={{ fontSize: 15 }}>🏖</span><strong style={{ letterSpacing: '0.04em', fontSize: 11 }}>{compact ? 'VAC.' : 'VACACIONES'}</strong></> : off ? <strong style={{ letterSpacing: '0.08em', fontSize: 11 }}>LIBRE</strong> : c ? (
                              <>
                                <strong style={{ fontSize: compact ? 12 : 14 }}>{c.start_time.slice(0, 5)}{!compact && c.end_time ? <span style={{ fontWeight: 500, opacity: 0.8 }}>–{c.end_time.slice(0, 5)}</span> : null}</strong>
                                {!compact && c.lunch_start && <span style={{ opacity: 0.7, fontSize: 11 }}>🍽 {c.lunch_start.slice(0, 5)}</span>}
                                <span style={{ fontSize: 11, opacity: 0.7 }}>{compact ? (c.branch_name || '').slice(0, 7) : (c.branch_name || '')}</span>
                              </>
                            ) : <span style={{ opacity: 0.25, fontSize: 16 }}>+</span>}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {canEdit && hidden.length > 0 && (
        <div className="card" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-secondary" style={{ fontSize: 13 }} onClick={() => setShowHidden(!showHidden)}>
            {showHidden ? 'Ocultar' : 'Ver'} personas fuera del horario ({hidden.length})
          </button>
          {showHidden && hidden.map((e) => (
            <div key={e.membership_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 0', borderTop: '1px solid var(--border)' }}>
              <span>{e.display_name}</span>
              <button type="button" className="btn btn-secondary" style={{ fontSize: 12 }} onClick={() => setIncluded(e.membership_id, true)}>Incluir en el horario</button>
            </div>
          ))}
        </div>
      )}
      {importOpen && <ScheduleImport orgId={orgId} employees={employees} branches={branches} onClose={() => setImportOpen(false)} onSaved={() => { setImportOpen(false); load() }} />}
      {profileEdit && <ProfileEditor orgId={orgId} branches={branches} edit={profileEdit} onClose={() => setProfileEdit(null)} onRemove={async () => { if (await dialog.confirm({ title: `¿Sacar a ${profileEdit.name} del horario?`, message: 'Sus marcas y turnos ya guardados se conservan.', confirmLabel: 'Sacar del horario', danger: true })) { setIncluded(profileEdit.membership_id, false); setProfileEdit(null) } }} onSaved={(ok) => { setProfileEdit(null); setMsg(ok ? '✓ Horario base guardado.' : null); load() }} />}
      {edit && <ScheduleEditor orgId={orgId} branches={branches} edit={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} />}
    </div>
  )
}

const DAY_NAMES = ['L', 'M', 'X', 'J', 'V', 'S', 'D']

const hmShort = (t) => (t ? t.slice(0, 5) : '')

// Como la hoja de papel: una tarjeta por sucursal, un renglón por día con quién entra y a qué hora.
function BranchView({ days, items, offs, employees, branches }) {
  const nameOf = (mid) => (employees.find((e) => e.membership_id === mid)?.display_name || '—').split(' ')[0]
  const groups = [...branches.map((b) => ({ id: b.id, name: b.name })), { id: null, name: 'Sin sucursal' }]
  return (
    <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
      {groups.map((g) => {
        const rows = items.filter((x) => (x.branch_id || null) === g.id)
        if (rows.length === 0 && g.id === null) return null
        return (
          <div key={g.id || 'none'} className="card" style={{ overflowX: 'auto' }}>
            <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>{g.name}</h3>
            {rows.length === 0 ? <p style={{ margin: 0, opacity: 0.6, fontSize: 13 }}>Sin turnos esta semana.</p> : days.map((d) => {
              const todays = rows.filter((x) => x.work_date === d).sort((a, b) => (a.start_time < b.start_time ? -1 : 1))
              if (todays.length === 0) return null
              return (
                <div key={d} style={{ display: 'flex', gap: 10, padding: '6px 0', borderTop: '1px solid var(--border)', fontSize: 13 }}>
                  <strong style={{ minWidth: 86 }}>{formatDateLong(d).split(',')[0]}</strong>
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {todays.map((x) => (
                      <span key={x.membership_id} style={{ background: branchColor(branches, g.id).bg, border: `1px solid ${branchColor(branches, g.id).border}`, borderRadius: 10, padding: '2px 8px', opacity: x.is_default ? 0.8 : 1 }}>
                        {nameOf(x.membership_id)} <strong>{hmShort(x.start_time)}</strong>{x.end_time ? `–${hmShort(x.end_time)}` : ''}{x.lunch_start ? ` · 🍽${hmShort(x.lunch_start)}` : ''}
                      </span>
                    ))}
                  </span>
                </div>
              )
            })}
          </div>
        )
      })}
      {offs.length > 0 && (
        <div className="card">
          <h3 style={{ margin: '0 0 8px', fontSize: 16, color: 'var(--rust-text)' }}>Días libres</h3>
          {days.map((d) => {
            const o = offs.filter((x) => x.work_date === d)
            if (o.length === 0) return null
            return <div key={d} style={{ fontSize: 13, padding: '3px 0' }}><strong style={{ textTransform: 'capitalize' }}>{formatDateLong(d).split(',')[0]}:</strong> {o.map((x) => nameOf(x.membership_id)).join(', ')}</div>
          })}
        </div>
      )}
    </div>
  )
}

// Un renglón por colaborador: tipo de horario, entradas, libres y sucursales.
function PersonView({ days, items, offs, employees, profiles }) {
  return (
    <div className="card" style={{ marginTop: 12, overflowX: 'auto', padding: 8 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
        <thead><tr><th style={th}>Colaborador</th><th style={th}>Tipo</th><th style={th}>Entrada</th><th style={th}>Salida</th><th style={th}>Libres esta semana</th><th style={th}>Sucursal</th></tr></thead>
        <tbody>
          {employees.map((e) => {
            const mine = items.filter((x) => x.membership_id === e.membership_id)
            const starts = [...new Set(mine.map((x) => hmShort(x.start_time)))].sort()
            const ends = [...new Set(mine.filter((x) => x.end_time).map((x) => hmShort(x.end_time)))].sort()
            const myOffs = offs.filter((x) => x.membership_id === e.membership_id).map((x) => formatDateLong(x.work_date).split(',')[0])
            const brs = [...new Set(mine.map((x) => x.branch_name).filter(Boolean))]
            const pr = profiles.find((x) => x.membership_id === e.membership_id)
            const type = pr ? (pr.mode === 'variable' ? 'Variable' : 'Fijo') : mine.length ? (starts.length > 1 ? 'Rotativo' : 'Por turno') : '—'
            return (
              <tr key={e.membership_id} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={td}><strong>{e.display_name}</strong></td>
                <td style={td}>{type}</td>
                <td style={td}>{pr?.mode === 'variable' ? 'Libre' : starts.length ? starts.join(' / ') : '—'}</td>
                <td style={td}>{ends.length ? ends.join(' / ') : '—'}</td>
                <td style={{ ...td, color: myOffs.length ? '#A63A36' : undefined, textTransform: 'capitalize' }}>{myOffs.length ? myOffs.join(', ') : '—'}</td>
                <td style={td}>{brs.length ? brs.join(', ') : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p style={{ margin: '8px 4px 0', fontSize: 12, opacity: 0.65 }}>{days.length ? 'Semana mostrada arriba.' : ''}</p>
    </div>
  )
}

function profileSummary(pr) {
  if (!pr) return 'Sin horario base (solo turnos de la cuadrícula)'
  if (pr.mode === 'variable') return `Variable${pr.daily_hours ? ` · ${pr.daily_hours} h` : ''}: cuenta de entrada a salida`
  return `Fijo ${pr.start_time.slice(0, 5)} · ${(pr.work_days || []).map((d) => DAY_NAMES[d - 1]).join(' ')}`
}

function ProfileEditor({ orgId, branches, edit, onClose, onSaved, onRemove }) {
  const cur = edit.current
  const [mode, setMode] = useState(cur?.mode || 'fijo')
  const [start, setStart] = useState(cur?.start_time?.slice(0, 5) || '08:00')
  const [days, setDays] = useState(cur?.work_days?.length ? cur.work_days : [1, 2, 3, 4, 5])
  const [hours, setHours] = useState(cur?.daily_hours ?? '')
  const [branchId, setBranchId] = useState(cur?.branch_id || branches[0]?.id || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const toggle = (d) => setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()))

  async function save(e) {
    e.preventDefault()
    setBusy(true)
    const { error: err } = await supabase.rpc('set_attendance_profile', {
      p_organization_id: orgId, p_membership_id: edit.membership_id, p_mode: mode,
      p_start_time: mode === 'fijo' ? start : null, p_work_days: mode === 'fijo' ? days : null,
      p_daily_hours: hours === '' ? null : Number(hours), p_branch_id: branchId || null
    })
    if (err) { setBusy(false); setError(err.message); return }
    // Verifica que de verdad quedó guardado antes de cerrar.
    const { data: check, error: checkErr } = await supabase.rpc('list_attendance_profiles', { p_organization_id: orgId })
    setBusy(false)
    if (checkErr) { setError(checkErr.message); return }
    if (!(check || []).some((x) => x.membership_id === edit.membership_id)) {
      setError('No se pudo confirmar el guardado. Inténtalo de nuevo o recarga la página.')
      return
    }
    onSaved(true)
  }

  async function clear() {
    setBusy(true)
    const { error: err } = await supabase.rpc('clear_attendance_profile', { p_organization_id: orgId, p_membership_id: edit.membership_id })
    setBusy(false)
    if (err) { setError(err.message); return }
    onSaved()
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 50, display: 'grid', placeItems: 'center', padding: 12 }} onClick={onClose}>
      <form className="card" onSubmit={save} onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 400, display: 'grid', gap: 10, maxHeight: '92vh', overflowY: 'auto' }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Horario de {edit.name}</h2>
        <div style={{ display: 'grid', gap: 6 }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <input type="radio" checked={mode === 'fijo'} onChange={() => setMode('fijo')} />
            <span><strong>Fijo</strong><small style={{ display: 'block', opacity: 0.65 }}>Misma hora de entrada los días elegidos; se avisa si llega tarde o no viene.</small></span>
          </label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <input type="radio" checked={mode === 'variable'} onChange={() => setMode('variable')} />
            <span><strong>Variable</strong><small style={{ display: 'block', opacity: 0.65 }}>Sin hora fija: solo cuenta las horas desde que entra hasta que sale. No hay tarde ni ausencia.</small></span>
          </label>
        </div>
        {mode === 'fijo' && (
          <>
            <label>Hora de entrada <input type="time" value={start} onChange={(e) => setStart(e.target.value)} required /></label>
            <div>
              <div style={{ fontSize: 14, marginBottom: 4 }}>Días de trabajo</div>
              <div style={{ display: 'flex', gap: 6 }}>
                {DAY_NAMES.map((n, i) => (
                  <button key={n} type="button" className={`btn ${days.includes(i + 1) ? '' : 'btn-secondary'}`} style={{ padding: '6px 0', flex: 1 }} onClick={() => toggle(i + 1)}>{n}</button>
                ))}
              </div>
            </div>
          </>
        )}
        <label>Horas de trabajo por día (opcional)
          <input type="number" min="1" max="24" step="0.5" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="Ej. 8" />
          <small style={{ display: 'block', opacity: 0.65 }}>Con esto el empleado ve a qué hora le corresponde salir (entrada + horas + almuerzo).</small>
        </label>
        <label>Sucursal habitual
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">—</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <small style={{ opacity: 0.65 }}>Un turno puesto a mano en la cuadrícula siempre tiene prioridad sobre este horario.</small>
        {error && <p className="error-text" style={{ margin: 0 }}>{error}</p>}
        <button className="btn" disabled={busy}>Guardar horario</button>
        {cur && <button type="button" className="btn btn-secondary" disabled={busy} onClick={clear}>Quitar horario base</button>}
        <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
        {onRemove && <button type="button" className="btn btn-secondary" style={{ color: 'var(--rust-text)' }} onClick={onRemove}>Quitar del horario</button>}
      </form>
    </div>
  )
}

function ScheduleEditor({ orgId, branches, edit, onClose, onSaved }) {
  const cur = edit.current
  const [start, setStart] = useState(cur?.start_time?.slice(0, 5) || '08:00')
  const [end, setEnd] = useState(cur?.end_time?.slice(0, 5) || '')
  const [lunch, setLunch] = useState(cur?.lunch_start?.slice(0, 5) || '')
  const [branchId, setBranchId] = useState(cur?.branch_id || branches[0]?.id || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  // Se puede aplicar lo mismo a varios días de esa semana (ej. lunes a viernes en una sucursal,
  // sábado y domingo en otra).
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(mondayOf(edit.date), i))
  const [picked, setPicked] = useState(() => new Set([edit.date]))
  const dates = weekDays.filter((d) => picked.has(d))
  const togglePick = (d) => setPicked((prev) => {
    const n = new Set(prev)
    if (n.has(d)) { if (n.size > 1) n.delete(d) } else n.add(d)
    return n
  })
  const pickRange = (idxs) => setPicked(new Set(idxs.map((i) => weekDays[i])))

  async function runAll(fn) {
    setBusy(true)
    for (const d of dates) {
      const { error: err } = await fn(d)
      if (err) { setBusy(false); setError(err.message); return }
    }
    setBusy(false)
    onSaved()
  }

  function save(e) {
    e.preventDefault()
    runAll((d) => supabase.rpc('set_attendance_schedule', {
      p_organization_id: orgId, p_membership_id: edit.membership_id, p_work_date: d,
      p_branch_id: branchId || null, p_start_time: start, p_end_time: end || null, p_lunch_start: lunch || null
    }))
  }

  function setOff(value) {
    runAll((d) => supabase.rpc('set_attendance_day_off', {
      p_organization_id: orgId, p_membership_id: edit.membership_id, p_work_date: d, p_off: value
    }))
  }

  function setVacation(value) {
    runAll((d) => supabase.rpc('set_attendance_vacation', {
      p_organization_id: orgId, p_membership_id: edit.membership_id, p_work_date: d, p_on: value
    }))
  }

  function clear() {
    runAll((d) => supabase.rpc('clear_attendance_schedule', {
      p_organization_id: orgId, p_membership_id: edit.membership_id, p_work_date: d
    }))
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 50, display: 'grid', placeItems: 'center', padding: 12 }} onClick={onClose}>
      <form className="card" onSubmit={save} onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 380, display: 'grid', gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>{edit.name}</h2>
        <div style={{ opacity: 0.65, textTransform: 'capitalize' }}>{formatDateLong(edit.date)}</div>
        <div>
          <div style={{ fontSize: 13, marginBottom: 4 }}>Aplicar a estos días</div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {weekDays.map((d, i) => (
              <button key={d} type="button" onClick={() => togglePick(d)} className={`btn ${picked.has(d) ? '' : 'btn-secondary'}`} style={{ fontSize: 12, padding: '4px 8px', minWidth: 42 }}>
                {DAY_NAMES[i]} {d.slice(8)}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '2px 8px' }} onClick={() => pickRange([0, 1, 2, 3, 4])}>Lun–Vie</button>
            <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '2px 8px' }} onClick={() => pickRange([5, 6])}>Sáb–Dom</button>
            <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '2px 8px' }} onClick={() => pickRange([0, 1, 2, 3, 4, 5, 6])}>Toda la semana</button>
          </div>
        </div>
        {edit.off && <p style={{ margin: 0, color: edit.vac ? '#8A5A00' : '#A63A36', fontWeight: 700 }}>{edit.vac ? 'Este día está registrado como vacaciones.' : 'Este día está marcado como libre.'} Si guardas un turno, deja de serlo.</p>}
        <label>Hora de entrada <input type="time" value={start} onChange={(e) => setStart(e.target.value)} required /></label>
        <label>Hora de almuerzo asignada (opcional) <input type="time" value={lunch} onChange={(e) => setLunch(e.target.value)} /></label>
        <label>Hora de salida (opcional) <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        <label>Sucursal
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        {error && <p className="error-text" style={{ margin: 0 }}>{error}</p>}
        <button className="btn" disabled={busy}>{dates.length > 1 ? `Guardar en ${dates.length} días` : 'Guardar'}</button>
        {(cur || dates.length > 1) && <button type="button" className="btn btn-secondary" disabled={busy} onClick={clear}>{dates.length > 1 ? 'Quitar turno de esos días' : 'Quitar turno'}</button>}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setVacation(dates.length > 1 ? true : !edit.vac)}>🏖 {dates.length > 1 ? 'Registrar esos días como vacaciones' : edit.vac ? 'Quitar vacaciones' : 'Registrar vacaciones'}</button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOff(dates.length > 1 ? true : !(edit.off && !edit.vac))}>{dates.length > 1 ? 'Marcar esos días libres' : edit.off && !edit.vac ? 'Quitar día libre' : 'Marcar día libre'}</button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
      </form>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Correcciones                                                       */
/* ------------------------------------------------------------------ */

function CorrectionsTab({ orgId, canReview }) {
  const dialog = useDialog()
  const [status, setStatus] = useState('pending')
  const [list, setList] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [busyId, setBusyId] = useState(null)

  const reqSeq = useRef(0)
  const load = useCallback(async () => {
    if (!orgId) return
    const seq = ++reqSeq.current
    setLoading(true)
    setError(null)
    setList([])
    const { data, error: err } = await supabase.rpc('list_attendance_corrections', { p_organization_id: orgId, p_status: status })
    if (seq !== reqSeq.current) return
    setLoading(false)
    if (err) { setError(err.message); return }
    setList(data || [])
  }, [orgId, status])

  useEffect(() => { load() }, [load])

  async function review(c, approve) {
    let notes = null
    if (!approve) {
      notes = await dialog.prompt({
        title: 'Rechazar corrección',
        message: 'Motivo del rechazo (opcional).',
        multiline: true,
        confirmLabel: 'Rechazar',
        danger: true
      })
      if (notes === null) return
      notes = notes || null
    }
    setBusyId(c.correction_id)
    const { error: err } = await supabase.rpc('review_attendance_correction', { p_correction_id: c.correction_id, p_approve: approve, p_notes: notes })
    setBusyId(null)
    if (err) { setError(err.message); return }
    load()
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        {[['pending', 'Pendientes'], ['approved', 'Aprobadas'], ['rejected', 'Rechazadas']].map(([id, label]) => (
          <button key={id} type="button" className={`btn ${status === id ? '' : 'btn-secondary'}`} style={{ fontSize: 13 }} onClick={() => setStatus(id)}>{label}</button>
        ))}
      </div>
      {error && <p className="error-text">{error}</p>}
      {loading ? <Loading label="Cargando" /> : error ? null : list.length === 0 ? <p style={{ opacity: 0.6 }}>No hay solicitudes.</p> : (
        <div style={{ display: 'grid', gap: 8 }}>
          {list.map((c) => (
            <div key={c.correction_id} className="card">
              <div><strong>{shortName(c.employee_name)}</strong> · {EVENT_LABELS[c.event_type]} a las {c.requested_time.slice(0, 5)}</div>
              <div style={{ opacity: 0.65, textTransform: 'capitalize' }}>{formatDateLong(c.work_date)}</div>
              <div style={{ marginTop: 4 }}>“{c.reason}”</div>
              {c.review_notes && <div style={{ fontSize: 13, opacity: 0.7 }}>Nota: {c.review_notes}</div>}
              {canReview && c.status === 'pending' && (
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button type="button" className="btn" disabled={busyId === c.correction_id} onClick={() => review(c, true)}>Aprobar</button>
                  <button type="button" className="btn btn-secondary" disabled={busyId === c.correction_id} onClick={() => review(c, false)}>Rechazar</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Dispositivos y reglas                                              */
/* ------------------------------------------------------------------ */

function BranchesCard({ orgId, branches, onChanged }) {
  const dialog = useDialog()
  const [newName, setNewName] = useState('')
  const [editing, setEditing] = useState(null) // { id, name }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function save(args) {
    setBusy(true)
    setError(null)
    const { error: err } = await supabase.rpc('save_branch', { p_organization_id: orgId, ...args })
    setBusy(false)
    if (err) { setError(err.message); return false }
    onChanged()
    return true
  }

  return (
    <div className="card" style={{ display: 'grid', gap: 8, marginBottom: 12 }}>
      <h3 style={{ margin: 0, fontSize: 16 }}>Sucursales</h3>
      <p style={{ margin: 0, fontSize: 13, opacity: 0.7 }}>Las sucursales aparecen al armar horarios, al invitar una cuenta Sucursal (reloj) y en los reportes.</p>
      {branches.map((b) => (
        <div key={b.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {editing?.id === b.id ? (
            <>
              <input value={editing.name} onChange={(e) => setEditing({ id: b.id, name: e.target.value })} style={{ flex: 1, minWidth: 160 }} />
              <button type="button" className="btn" disabled={busy} onClick={async () => { if (await save({ p_branch_id: b.id, p_name: editing.name })) setEditing(null) }}>Guardar</button>
              <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>Cancelar</button>
            </>
          ) : (
            <>
              <strong style={{ flex: 1 }}>{b.name}</strong>
              <button type="button" className="btn btn-secondary" style={{ fontSize: 12 }} onClick={() => setEditing({ id: b.id, name: b.name })}>Renombrar</button>
              <button type="button" className="btn btn-secondary" style={{ fontSize: 12 }} disabled={busy || branches.length <= 1}
                onClick={async () => { if (await dialog.confirm({ title: `¿Desactivar la sucursal ${b.name}?`, message: 'Los turnos ya guardados se conservan.', confirmLabel: 'Desactivar', danger: true })) save({ p_branch_id: b.id, p_name: b.name, p_active: false }) }}>
                Desactivar
              </button>
            </>
          )}
        </div>
      ))}
      <form style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} onSubmit={async (e) => { e.preventDefault(); if (await save({ p_name: newName })) setNewName('') }}>
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nueva sucursal (ej. Unicah)" style={{ flex: 1, minWidth: 180 }} />
        <button className="btn" disabled={busy || !newName.trim()}>Agregar sucursal</button>
      </form>
      {error && <p className="error-text" style={{ margin: 0 }}>{error}</p>}
    </div>
  )
}

function ConfigTab({ orgId, branches, onBranchesChanged }) {
  const dialog = useDialog()
  const [settings, setSettings] = useState(null)
  const [devices, setDevices] = useState([])
  const [error, setError] = useState(null)
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const [s, d] = await Promise.all([
      supabase.rpc('get_attendance_settings', { p_organization_id: orgId }),
      supabase.rpc('list_attendance_devices', { p_organization_id: orgId })
    ])
    if (s.error) setError(s.error.message); else setSettings(s.data)
    if (!d.error) setDevices(d.data || [])
  }, [orgId])

  useEffect(() => { if (orgId) load() }, [orgId, load])

  async function save(e) {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    const { error: err } = await supabase.rpc('set_attendance_settings', {
      p_organization_id: orgId,
      p_tolerance_minutes: Number(settings.tolerance_minutes),
      p_daily_hours_cap: Number(settings.daily_hours_cap),
      p_lunch_max_minutes: Number(settings.lunch_max_minutes),
      p_allow_self_punch: !!settings.allow_self_punch,
      p_method_qr: settings.method_qr !== false,
      p_photo_kiosk: settings.photo_kiosk !== false
    })
    setBusy(false)
    if (err) { setError(err.message); return }
    setError(null)
    setMsg('Reglas guardadas. Aplican a los reportes desde ahora (también a los días anteriores al consultarlos).')
  }

  async function deactivate(d) {
    if (!(await dialog.confirm({ title: `¿Desactivar "${d.name}"?`, message: 'Dejará de poder registrar marcas.', confirmLabel: 'Desactivar', danger: true }))) return
    const { error: err } = await supabase.rpc('deactivate_attendance_device', { p_device_id: d.device_id })
    if (err) { setError(err.message); return }
    load()
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {error && <p className="error-text">{error}</p>}
      <BranchesCard orgId={orgId} branches={branches} onChanged={onBranchesChanged} />
      {settings && (
        <form onSubmit={save} className="card" style={{ display: 'grid', gap: 10, maxWidth: 520 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>Cómo marcan tus empleados</h2>
          <small style={{ opacity: 0.65, marginTop: -6 }}>Activa solo lo que tu negocio necesita y lo que permita la ley de tu país.</small>

          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <input type="checkbox" checked={!!settings.method_qr} onChange={(e) => setSettings({ ...settings, method_qr: e.target.checked })} style={{ marginTop: 4 }} />
            <span>
              Código QR en el dispositivo de la sucursal
              <small style={{ display: 'block', opacity: 0.65 }}>El empleado muestra su QR (de un solo uso, vale menos de un minuto) y el dispositivo de la sucursal lo lee. Solo se marca estando en el lugar.</small>
            </span>
          </label>
          {settings.method_qr && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginLeft: 24 }}>
              <input type="checkbox" checked={!!settings.photo_kiosk} onChange={(e) => setSettings({ ...settings, photo_kiosk: e.target.checked })} style={{ marginTop: 4 }} />
              <span>
                Tomar foto de evidencia en cada marca
                <small style={{ display: 'block', opacity: 0.65 }}>Ayuda a comprobar quién marcó. Revisa que tu país permita guardar la imagen del empleado y avísale.</small>
              </span>
            </label>
          )}

          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <input type="checkbox" checked={!!settings.allow_self_punch} onChange={(e) => setSettings({ ...settings, allow_self_punch: e.target.checked })} style={{ marginTop: 4 }} />
            <span>
              Marcar desde su teléfono, con selfie y ubicación
              <small style={{ display: 'block', opacity: 0.65 }}>Más cómodo, pero se puede marcar sin estar en el lugar. Cada marca queda etiquetada “desde teléfono” con su foto y ubicación para que la revises.</small>
            </span>
          </label>

          <h2 style={{ margin: '8px 0 0', fontSize: 18 }}>Reglas de tiempo</h2>
          <label>Almuerzo estipulado (minutos)
            <input type="number" min="0" max="240" value={settings.lunch_max_minutes} onChange={(e) => setSettings({ ...settings, lunch_max_minutes: e.target.value })} />
          </label>
          <small style={{ opacity: 0.65, marginTop: -6 }}>Si se pasa de este tiempo, el reporte muestra los minutos de más.</small>
          <label>Tolerancia de entrada (minutos)
            <input type="number" min="0" max="120" value={settings.tolerance_minutes} onChange={(e) => setSettings({ ...settings, tolerance_minutes: e.target.value })} />
          </label>
          <small style={{ opacity: 0.65, marginTop: -6 }}>Si llega dentro de la tolerancia no cuenta como tarde; si la pasa, se cuentan todos los minutos desde su hora de entrada.</small>

          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <input type="checkbox" checked={Number(settings.daily_hours_cap) < 24} onChange={(e) => setSettings({ ...settings, daily_hours_cap: e.target.checked ? 8 : 24 })} style={{ marginTop: 4 }} />
            <span>
              Calcular horas extras
              <small style={{ display: 'block', opacity: 0.65 }}>Apagado: el reporte solo muestra entrada, salida, almuerzo y minutos tarde.</small>
            </span>
          </label>
          {Number(settings.daily_hours_cap) < 24 && (
            <label style={{ marginLeft: 24 }}>Horas por día antes de contar horas extras
              <input type="number" min="1" max="23.5" step="0.5" value={settings.daily_hours_cap} onChange={(e) => setSettings({ ...settings, daily_hours_cap: e.target.value })} />
            </label>
          )}

          {msg && <p style={{ color: 'var(--teal-text)', margin: 0 }}>{msg}</p>}
          <button className="btn" disabled={busy}>Guardar</button>
        </form>
      )}

      <div className="card" style={{ maxWidth: 480 }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>Dispositivos de marcación</h2>
        {devices.filter((d) => d.active).length === 0 ? (
          <p style={{ opacity: 0.65 }}>Aún no hay dispositivos. Abre “modo marcación” en la tableta de la sucursal para registrarla.</p>
        ) : devices.filter((d) => d.active).map((d) => (
          <div key={d.device_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--border)' }}>
            <span><strong>{d.name}</strong> <span style={{ opacity: 0.6 }}>· {d.branch_name}</span></span>
            <button type="button" className="btn btn-secondary" style={{ fontSize: 12 }} onClick={() => deactivate(d)}>Desactivar</button>
          </div>
        ))}
      </div>
    </div>
  )
}
