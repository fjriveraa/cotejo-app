import { roleLabel } from '../lib/roles'
import { useEffect, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useToast } from '../hooks/useToast'
import { useFeatures } from '../lib/features'
import {
  IconMenu, IconClose, IconDoc, IconCheckCircle, IconInbox,
  IconShield, IconIdCard, IconLink, IconSearch, IconLogout,
  IconBuilding, IconShare, IconHome, IconBell, IconUsers, IconSettings, IconChart, IconArrows, IconMore } from './icons'
import { Capacitor } from '@capacitor/core'
import NotificationBell from './NotificationBell'
import AttendanceSheet from './AttendanceSheet'
import {
  isPushSupported, needsInstallForPush, getExistingPushSubscription,
  subscribeToPush, unsubscribeFromPush
} from '../lib/push'
import {
  isNativePushSupported, getNativePushStatus, registerNativePush, unregisterNativePush
} from '../lib/nativePush'
import { userMessage } from '../lib/friendlyErrors'

const IS_NATIVE = Capacitor.isNativePlatform()

const QUEUE_ROLES = ['contador', 'propietario', 'supervisor', 'admin', 'auditor']

const VERIFICATION_BADGE = {
  verified: { label: '✓ Verificada', color: 'var(--teal-text)' },
  pending: { label: 'Verificación en revisión', color: 'var(--amber)' },
  rejected: { label: 'Verificación rechazada', color: 'var(--rust-text)' }
}

function CountBadge({ count }) {
  if (!count) return null
  return <span key={count} className="nav-count nav-count-pop">{count > 99 ? '99+' : count}</span>
}

export default function TopBar() {
  const { membership, memberships, switchOrg, signOut, user, isPlatformAdmin, refreshMemberships } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const showToast = useToast()

  // Cambiar de empresa no navega a ningún lado por sí solo — si la persona
  // estaba en una pantalla que no depende de la empresa (como "Buscar
  // empresas"), no se ve ningún cambio y parece que el selector no hizo
  // nada. Por eso, al cambiar, la llevamos directo al inicio de la empresa
  // recién elegida, para que el cambio se sienta confirmado.
  function handleSwitchOrg(orgId) {
    switchOrg(orgId)
    navigate('/')
  }
  const [menuOpen, setMenuOpen] = useState(false)
  // El menú se queda montado un instante al cerrarse para que salga con un
  // fundido en vez de desaparecer de golpe (sin espera si el teléfono pide
  // reducir movimiento).
  const [menuMounted, setMenuMounted] = useState(false)
  useEffect(() => {
    if (menuOpen) { setMenuMounted(true); return undefined }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setMenuMounted(false); return undefined }
    const t = setTimeout(() => setMenuMounted(false), 160)
    return () => clearTimeout(t)
  }, [menuOpen])
  const menuClosing = !menuOpen && menuMounted
  const [pendingPayments, setPendingPayments] = useState(0)
  const [pendingGuests, setPendingGuests] = useState(0)
  const [attendanceOpen, setAttendanceOpen] = useState(false)
  const [orgPendingCounts, setOrgPendingCounts] = useState({})
  const [installPromptEvent, setInstallPromptEvent] = useState(null)
  const [isStandalone, setIsStandalone] = useState(false)
  const [pushEnabled, setPushEnabled] = useState(false)
  const [pushBusy, setPushBusy] = useState(false)

  // Chrome/Android avisan con este evento cuando la app cumple los requisitos
  // para instalarse (manifest.json + íconos) -- sin capturarlo, no hay forma
  // de disparar el diálogo nativo de instalación desde un botón propio. Si la
  // persona ya la tiene instalada (abierta en modo standalone), no tiene
  // sentido ofrecerle instalarla de nuevo.
  useEffect(() => {
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true
    setIsStandalone(standalone)
    function handleBeforeInstallPrompt(e) {
      e.preventDefault()
      setInstallPromptEvent(e)
    }
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt)
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt)
  }, [])

  // Al abrir la app, se revisa el estado actual de las notificaciones push
  // para que el botón del menú muestre el estado correcto desde el primer
  // render -- en la app nativa eso es el permiso del sistema operativo; en
  // la web, si este navegador ya tiene una suscripción activa (pudo haberse
  // activado en una sesión anterior).
  useEffect(() => {
    if (IS_NATIVE) {
      if (!isNativePushSupported()) return
      let cancelled = false
      getNativePushStatus().then((status) => {
        if (cancelled) return
        const granted = status === 'granted'
        setPushEnabled(granted)
        // Si el permiso ya estaba concedido de una sesión anterior, se
        // vuelve a registrar en silencio (sin pedir permiso otra vez) para
        // mantener el token al día -- Apple puede rotarlo ocasionalmente.
        if (granted) registerNativePush().catch((err) => console.error('push re-registro silencioso', err))
      })
      return () => { cancelled = true }
    }
    if (!isPushSupported()) return
    let cancelled = false
    getExistingPushSubscription().then((sub) => {
      if (!cancelled) setPushEnabled(Boolean(sub))
    })
    return () => { cancelled = true }
  }, [])

  async function handleTogglePush() {
    if (pushBusy) return
    setPushBusy(true)
    try {
      if (IS_NATIVE) {
        if (pushEnabled) {
          await unregisterNativePush()
          setPushEnabled(false)
          showToast('Notificaciones push desactivadas')
        } else {
          await registerNativePush()
          setPushEnabled(true)
          showToast('Notificaciones push activadas', { tone: 'success' })
        }
        return
      }
      if (pushEnabled) {
        await unsubscribeFromPush()
        setPushEnabled(false)
        showToast('Notificaciones push desactivadas')
      } else if (needsInstallForPush()) {
        showToast('Primero agrega Cotejo a la pantalla de inicio — en iPhone, push solo funciona así', { duration: 4500 })
      } else {
        await subscribeToPush()
        setPushEnabled(true)
        showToast('Notificaciones push activadas', { tone: 'success' })
      }
    } catch (err) {
      console.error('push subscribe error', err)
      if (err?.message === 'permission_denied') {
        showToast(
          IS_NATIVE
            ? 'Bloqueaste los permisos de notificación — actívalos desde Ajustes del sistema en tu teléfono'
            : 'Bloqueaste los permisos de notificación — actívalos desde los ajustes del navegador',
          { duration: 4500 }
        )
      } else {
        // Mensaje temporal con el detalle técnico -- ayuda a diagnosticar
        // mientras se activa por primera vez en distintos navegadores; una
        // vez confirmado que funciona en todos lados, esto vuelve a un
        // mensaje genérico.
        showToast(`No se pudo activar. ${userMessage(err, 'Inténtalo de nuevo.')}`, { tone: 'error', duration: 6000 })
      }
    } finally {
      setPushBusy(false)
    }
  }

  // iOS Safari nunca dispara "beforeinstallprompt" -- no existe un diálogo
  // nativo que se pueda invocar desde código ahí, así que la única opción es
  // guiar a la persona a hacerlo manualmente desde el menú de compartir.
  async function handleAddToHome() {
    if (installPromptEvent) {
      installPromptEvent.prompt()
      await installPromptEvent.userChoice
      setInstallPromptEvent(null)
      return
    }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
    showToast(
      isIOS
        ? 'Toca el ícono de compartir de Safari y elige "Agregar a inicio"'
        : 'Buscá "Instalar app" o "Agregar a inicio" en el menú de tu navegador',
      { duration: 4500 }
    )
  }

  // En el teléfono usamos el selector nativo de compartir (WhatsApp, correo,
  // etc. ya instalados); en escritorio ese selector no existe, así que ahí
  // simplemente copiamos el mensaje al portapapeles.
  //
  // El texto y el link van por separado en navigator.share: si el link va
  // adentro del texto Y también en "url", varias apps (Mensajes de iOS
  // incluido) lo agregan dos veces al mensaje final. El texto tampoco puede
  // asumir que quien comparte es una empresa -- una cuenta autónoma pondría
  // ahí su propio nombre de persona ("el control de pagos de Fernando..."),
  // que suena a error, no a invitación.
  async function handleShareCotejo() {
    const shareBody = 'Te recomiendo Cotejo: verifica cada comprobante de pago automáticamente y detecta duplicados o alteraciones antes de que sean un problema. Me ha ahorrado más de un dolor de cabeza.'
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Cotejo', text: shareBody, url: 'https://cotejo.net' })
      } catch {
        // La persona cerró el selector de compartir -- no es un error real.
      }
      return
    }
    try {
      await navigator.clipboard.writeText(`${shareBody} https://cotejo.net`)
      showToast('Copiado — pégalo donde quieras', { tone: 'success' })
    } catch {
      showToast('No se pudo copiar', { tone: 'error' })
    }
  }

  const canSeeQueue = membership && QUEUE_ROLES.includes(membership.role)
  const { isOn: featureOn } = useFeatures()
  const showGroups = canSeeQueue && (featureOn('cobros') || featureOn('pagos'))

  // Brillo del botón + : invita a registrar el primer comprobante del día.
  // Solo si hoy la empresa aún no tiene comprobantes, una vez al día por
  // empresa en este dispositivo, y se apaga al tocarlo o al terminar.
  const [fabGlow, setFabGlow] = useState(false)
  const orgId = membership?.organization_id
  const fabGlowKey = (() => { const d = new Date(); return `cotejo:fabGlow:${orgId}:${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` })()
  const stopFabGlow = () => { setFabGlow(false); try { localStorage.setItem(fabGlowKey, '1') } catch { /* sin almacenamiento */ } }
  useEffect(() => {
    setFabGlow(false)
    if (!canSeeQueue || !orgId) return undefined
    try { if (localStorage.getItem(fabGlowKey)) return undefined } catch { return undefined }
    let alive = true
    const start = new Date(); start.setHours(0, 0, 0, 0)
    supabase.from('payment_records').select('id', { count: 'exact', head: true })
      .eq('organization_id', orgId).gte('created_at', start.toISOString())
      .then(({ count, error }) => { if (alive && !error && count === 0) setFabGlow(true) })
    return () => { alive = false }
  }, [canSeeQueue, orgId, fabGlowKey])
  const isMarcador = membership?.role === 'marcador'
  // Asistencia/horarios/reloj son opcionales: escondidos hasta que el
  // propietario o un admin los activa (menú → "Activar asistencia del personal").
  const attOn = membership?.organizations?.attendance_enabled === true
  const canManageAtt = membership && ['propietario', 'admin'].includes(membership.role)
  const canOperateKiosk = attOn && membership && ['propietario', 'admin', 'supervisor'].includes(membership.role)
  async function handleEnableAttendance() {
    const { error } = await supabase.rpc('set_attendance_enabled', { p_organization_id: membership.organization_id, p_enabled: true })
    if (error) { showToast(userMessage(error, 'No se pudo activar'), { tone: 'error' }); return }
    await refreshMemberships()
    showToast('Asistencia activada', { tone: 'success' })
    navigate('/asistencia')
  }
  // Rojo: abre el modo reloj (el dispositivo donde los colaboradores marcan).
  const relojButton = (attOn && (canOperateKiosk || isMarcador)) ? (
    <NavLink to="/asistencia/marcar" className="tabbar-mark tabbar-mark-reloj" aria-label="Modo reloj">
      <span className="tabbar-mark-circle">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5" y="2" width="14" height="20" rx="3" /><circle cx="12" cy="18" r="1" /><path d="M9 6h6" />
        </svg>
      </span>
      <span>Reloj</span>
    </NavLink>
  ) : null
  const markButton = (
    <button type="button" className="tabbar-mark" onClick={() => setAttendanceOpen(true)} aria-label="Marcar asistencia">
      <span className="tabbar-mark-circle">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
        </svg>
      </span>
      <span>Marcar</span>
    </button>
  )
  // Solo el propietario puede certificar legalmente la empresa — un admin
  // que solo la configuró no debería ver esta opción como si pudiera usarla.
  const canVerify = membership && membership.role === 'propietario'
  // Cuenta personal (autónomo) vs empresa: el menú no debe decirle "empresa"
  // a quien creó una cuenta personal.
  const isPersonalOrg = membership?.organizations?.org_type === 'autonomo'
  const verificationStatus = membership?.organizations?.verification_status
  const verificationBadge = VERIFICATION_BADGE[verificationStatus]

  // El menú se cierra solo al cambiar de página, para no dejarlo abierto
  // tapando la pantalla después de que la persona ya eligió a dónde ir.
  useEffect(() => {
    setMenuOpen(false)
  }, [location.pathname])
  // Si se toca un enlace a la página en la que ya estás, la ruta no cambia y el
  // menú se quedaba abierto encima: parecía trabado. Se cierra con cualquier enlace.
  const closeOnLink = (e) => { if (e.target.closest('a')) setMenuOpen(false) }

  useEffect(() => {
    if (!canSeeQueue || !membership) {
      setPendingPayments(0)
      setPendingGuests(0)
      return
    }
    let cancelled = false
    async function loadCounts() {
      const [{ count: paymentsCount }, { count: guestsCount }] = await Promise.all([
        supabase
          .from('payment_records')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', membership.organization_id)
          .in('verification_status', ['pending', 'under_review']),
        supabase
          .from('guest_submissions')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', membership.organization_id)
          .eq('status', 'pending')
      ])
      if (!cancelled) {
        setPendingPayments(paymentsCount || 0)
        setPendingGuests(guestsCount || 0)
      }
    }
    loadCounts()
    const interval = setInterval(loadCounts, 45000)
    window.addEventListener('cotejo:queue-changed', loadCounts)
    return () => { cancelled = true; clearInterval(interval); window.removeEventListener('cotejo:queue-changed', loadCounts) }
    // location.pathname entra como dependencia para que, al salir de "Cola" o
    // "Invitados" justo después de confirmar/rechazar algo, el número del
    // badge se recalcule de inmediato en vez de esperar hasta 45s.
  }, [canSeeQueue, membership?.organization_id, location.pathname])

  // La persona puede pertenecer a varias empresas a la vez (por ejemplo, un
  // contador que lleva la contabilidad de varios clientes). El contador de
  // "Cola" de arriba solo mira la empresa activa — esto además calcula
  // cuántos comprobantes esperan revisión en CADA empresa donde tiene un rol
  // que puede revisar, para que el menú le muestre dónde falta trabajo sin
  // tener que ir cambiando de empresa una por una para averiguarlo.
  useEffect(() => {
    const queueMemberships = (memberships || []).filter((m) => QUEUE_ROLES.includes(m.role))
    if (queueMemberships.length === 0) {
      setOrgPendingCounts({})
      return
    }
    let cancelled = false
    async function loadAllCounts() {
      const results = await Promise.all(
        queueMemberships.map((m) =>
          supabase
            .from('payment_records')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', m.organization_id)
            .in('verification_status', ['pending', 'under_review'])
            .then(({ count }) => [m.organization_id, count || 0])
        )
      )
      if (!cancelled) setOrgPendingCounts(Object.fromEntries(results))
    }
    loadAllCounts()
    const interval = setInterval(loadAllCounts, 45000)
    return () => { cancelled = true; clearInterval(interval) }
  }, [memberships])

  function handleGoToCompanyQueue(orgId) {
    if (orgId !== membership?.organization_id) switchOrg(orgId)
    navigate('/cola')
    setMenuOpen(false)
  }

  // Barra inferior de la Sucursal: Registrar y Reloj, pegados y al centro, en todas las pantallas.
  const marcadorNav = (
    <nav className="bottom-tabbar" style={{ justifyContent: 'center', gap: 6 }}>
      <NavLink to="/registrar" className={({ isActive }) => `tabbar-item tabbar-item-primary${isActive || location.pathname === '/historial' ? ' active' : ''}`} style={{ flex: '0 0 72px' }}>
        <IconDoc width={21} height={21} />
        <span>Registrar</span>
      </NavLink>
      {relojButton}
    </nav>
  )

  // Dentro del reloj, la cuenta Sucursal ve una barra mínima (el reloj tiene su propio Atrás/Salir)
  // con un acceso al menú; fuera del reloj tiene el encabezado normal.
  if (isMarcador && location.pathname === '/asistencia/marcar') {
    return (
      <header className="topbar">
        <div className="topbar-top">
          <img src="/logo.png" alt="Cotejo" className="brand" style={{ height: 24, width: 'auto' }} />
          <button type="button" className="menu-toggle" onClick={() => navigate('/registrar')}>
            <IconMenu /> Menú
          </button>
        </div>
        {marcadorNav}
      </header>
    )
  }

  return (
    <header className="topbar">
      <div className="topbar-top">
        <Link to="/" className="brand-link" aria-label="Ir al inicio">
          <img src="/logo.png" alt="Cotejo" className="brand" style={{ height: 24, width: 'auto' }} />
        </Link>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <NotificationBell />
          {/* Quien tiene «Más» en la barra de abajo no necesita este botón en
              el teléfono (abrían el mismo menú). En computadora no hay barra
              abajo, así que ahí se queda. */}
          <button
            type="button"
            className={`menu-toggle${canSeeQueue ? ' menu-toggle-has-more' : ''}`}
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
          >
            {menuOpen ? <IconClose /> : <IconMenu />}
            Menú
          </button>
        </div>
      </div>

      {/* Antes esto vivía abajo del todo, como un detalle chico y fácil de
          pasar por alto -- por eso alguien terminó registrando pagos en una
          sucursal pensando que estaba en la empresa principal. Ahora es lo
          primero que se ve, con suficiente peso visual para que el contexto
          (en cuál empresa, con qué rol) nunca quede en duda. */}
      {membership && (
        <div className="working-in-banner">
          <IconBuilding width={15} height={15} style={{ flexShrink: 0, opacity: 0.7 }} />
          <span className="wi-label">Trabajando en</span>
          {memberships.length > 1 ? (
            <select
              value={membership?.organization_id || ''}
              onChange={(e) => handleSwitchOrg(e.target.value)}
              className="org-select"
            >
              {memberships.map((m) => (
                <option key={m.organization_id} value={m.organization_id}>
                  {m.organizations?.name || 'Empresa'}
                </option>
              ))}
            </select>
          ) : (
            <strong className="org-name">{membership.organizations?.name}</strong>
          )}
          <span className={`badge badge-${membership.role}`}>{roleLabel(membership.role)}</span>
        </div>
      )}

      <nav className="topbar-primary" onClickCapture={closeOnLink}>
        <NavLink to="/registrar" className={({ isActive }) => `nav-pill nav-pill-primary${isActive ? ' active' : ''}`}>
          <IconDoc /> Registrar comprobante
        </NavLink>
        {canSeeQueue && (
          <NavLink to="/cola" className={({ isActive }) => `nav-pill${isActive || location.pathname === '/comprobantes-invitados' ? ' active' : ''}`}>
            <IconCheckCircle /> Por confirmar <CountBadge count={pendingPayments + pendingGuests} />
          </NavLink>
        )}
        {!isMarcador && (
          <NavLink to="/historial" className={({ isActive }) => `nav-pill${isActive ? ' active' : ''}`}>
            <IconDoc /> Historial
          </NavLink>
        )}
        {showGroups && (
          <NavLink to="/grupos" className={({ isActive }) => `nav-pill${isActive ? ' active' : ''}`}>
            <IconArrows /> Grupos
          </NavLink>
        )}
        {attOn && (
          <button type="button" className="nav-pill" onClick={() => setAttendanceOpen(true)}>
            <IconCheckCircle /> Marcar asistencia
          </button>
        )}
        {canOperateKiosk && (
          <NavLink to="/asistencia/marcar" className="nav-pill nav-pill-reloj">
            Modo reloj
          </NavLink>
        )}
      </nav>

      {(menuOpen || menuMounted) && (
        <>
          <button type="button" className={`menu-overlay${menuClosing ? ' is-closing' : ''}`} aria-label="Cerrar menú" onClick={() => setMenuOpen(false)} tabIndex={menuClosing ? -1 : undefined} />
          <div className={`menu-drawer${canSeeQueue ? ' menu-drawer-bar' : ''}${menuClosing ? ' is-closing' : ''}`} aria-hidden={menuClosing || undefined} role="dialog" aria-label="Más opciones" onClickCapture={closeOnLink}>
            <div className="menu-account-card">
              <div style={{ fontWeight: 600, fontSize: 14 }}>{membership?.organizations?.name}</div>
              {/* El correo de contacto de la empresa (informativo, no una
                  credencial) es lo que identifica a esta empresa de un
                  vistazo -- el correo real con el que entraste queda debajo,
                  más chico, para no perder de vista quién hizo la acción. */}
              <div style={{ fontSize: 13, opacity: 0.65, marginTop: 2 }}>
                {membership?.organizations?.contact_email || user?.email}
              </div>
              {membership?.organizations?.contact_email && membership.organizations.contact_email !== user?.email && (
                <div style={{ fontSize: 11, opacity: 0.5, marginTop: 1 }}>conectado como {user?.email}</div>
              )}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
                {membership?.branch_name && (
                  <span style={{ fontSize: 12, opacity: 0.6 }}>{membership.branch_name}</span>
                )}
                {verificationBadge && (
                  <span style={{ fontSize: 12, fontWeight: 600, color: verificationBadge.color }}>{verificationBadge.label}</span>
                )}
              </div>
            </div>

            {memberships.length > 1 && (
              <div className="menu-section">
                <div className="menu-section-title">Mis cuentas</div>
                {/* Solo tiene sentido ver todo mezclado desde la cuenta personal
                    (autónomo) -- entrando a una empresa puntual, lo esperado es
                    ver nada más lo de esa empresa. */}
                {membership?.organizations?.org_type === 'autonomo' && memberships.filter((m) => QUEUE_ROLES.includes(m.role)).length > 1 && (
                  <NavLink to="/todos-los-comprobantes" className="menu-link">
                    <IconCheckCircle /> Ver todos los comprobantes juntos
                  </NavLink>
                )}
                {memberships.map((m) => {
                  const isQueueRole = QUEUE_ROLES.includes(m.role)
                  const count = orgPendingCounts[m.organization_id] || 0
                  const isActive = m.organization_id === membership?.organization_id
                  return (
                    <button
                      key={m.organization_id}
                      type="button"
                      className="menu-link"
                      style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        width: '100%', background: isActive ? 'rgba(43, 100, 89, 0.06)' : 'transparent'
                      }}
                      onClick={() => handleGoToCompanyQueue(m.organization_id)}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <IconBuilding width={16} height={16} style={{ flexShrink: 0 }} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {m.organizations?.name || 'Empresa'}
                        </span>
                        <span style={{ fontSize: 11, opacity: 0.6, flexShrink: 0 }}>· {m.role}</span>
                      </span>
                      {isQueueRole && count > 0 && <CountBadge count={count} />}
                    </button>
                  )
                })}
              </div>
            )}

            {canSeeQueue && (
              <div className="menu-section">
                <div className="menu-section-title">{isPersonalOrg ? 'Mi negocio' : 'Empresa'}</div>
                {/* Equipo, cuentas, invitaciones, solicitudes y reportes vivían
                    como links sueltos acá -- ahora son una sola pantalla que
                    junta todo lo que le pertenece a esta empresa. */}
                {showGroups && <NavLink to="/" end className="menu-link"><IconHome /> Inicio: resumen del día</NavLink>}
                <NavLink to="/empresa" className="menu-link"><IconBuilding /> {isPersonalOrg ? 'Mi negocio' : 'Mi empresa'}</NavLink>
                {attOn ? (
                  <NavLink to="/asistencia" className="menu-link"><IconUsers /> Asistencia del personal</NavLink>
                ) : canManageAtt && (
                  <button type="button" className="menu-link" onClick={handleEnableAttendance}>
                    <IconUsers /> Activar asistencia y horarios del personal
                  </button>
                )}
                {canOperateKiosk && (
                  <NavLink to="/asistencia/marcar" className="menu-link"><IconCheckCircle /> Modo marcador (reloj de la sucursal)</NavLink>
                )}
                {/* Una vez verificada, este paso ya se hizo — no tiene sentido seguir
                    mostrándolo junto a las tareas recurrentes del día a día. */}
                {canVerify && verificationStatus !== 'verified' && (
                  <NavLink to="/verificar" className="menu-link"><IconShield /> {isPersonalOrg ? 'Verificar mi identidad' : 'Verificar mi empresa'}</NavLink>
                )}
              </div>
            )}

            {isMarcador && (
              <div className="menu-section">
                <div className="menu-section-title">Sucursal</div>
                <NavLink to="/asistencia/marcar" className="menu-link"><IconCheckCircle /> Reloj de la sucursal</NavLink>
                <NavLink to="/registrar" className="menu-link"><IconDoc /> Registrar comprobante</NavLink>
              </div>
            )}

            <div className="menu-section">
              <div className="menu-section-title">Cuenta</div>
              {!isMarcador && (
                <>
                  <NavLink to="/historial" className="menu-link"><IconDoc /> Historial de comprobantes</NavLink>
                  {attOn && canSeeQueue && <button type="button" className="menu-link" onClick={() => { setMenuOpen(false); setAttendanceOpen(true) }}><IconCheckCircle /> Marcar llegada o salida del turno</button>}
                  {attOn && <NavLink to="/mi-asistencia" className="menu-link"><IconCheckCircle /> Mi asistencia (QR)</NavLink>}
                  {attOn && <NavLink to="/mi-horario" className="menu-link"><IconCheckCircle /> Mi horario</NavLink>}
                  <NavLink to="/mi-identificacion" className="menu-link"><IconIdCard /> Mi identificación</NavLink>
                  <NavLink to="/unirme" className="menu-link"><IconLink /> {isPersonalOrg ? 'Unirme a un equipo o empresa' : 'Unirme a otra empresa'}</NavLink>
                  <NavLink to="/nueva-cuenta" className="menu-link"><IconBuilding /> Crear otra cuenta</NavLink>
                  <NavLink to="/empresas" className="menu-link"><IconSearch /> {isPersonalOrg ? 'Buscar negocios' : 'Buscar empresas'}</NavLink>
                </>
              )}
              <NavLink to="/ajustes" className="menu-link"><IconSettings /> Ajustes</NavLink>
            </div>

            <div className="menu-section">
              <button type="button" className="menu-link" onClick={handleShareCotejo}>
                <IconShare /> Compartir Cotejo
              </button>
              {!IS_NATIVE && !isStandalone && (
                <button type="button" className="menu-link" onClick={handleAddToHome}>
                  <IconHome /> Agregar a inicio
                </button>
              )}
              {(IS_NATIVE ? isNativePushSupported() : isPushSupported()) && (
                <button type="button" className="menu-link" onClick={handleTogglePush} disabled={pushBusy}>
                  <IconBell /> {pushEnabled ? 'Desactivar notificaciones push' : 'Activar notificaciones push'}
                </button>
              )}
            </div>

            {isPlatformAdmin && (
              <div className="menu-section">
                <div className="menu-section-title">Administración</div>
                <NavLink to="/admin/verificaciones" className="menu-link"><IconShield /> Verificaciones</NavLink>
              </div>
            )}

            <div className="menu-section">
              <button type="button" className="menu-link menu-link-danger" onClick={signOut}>
                <IconLogout /> Cerrar sesión
              </button>
            </div>
          </div>
        </>
      )}

      {isMarcador ? marcadorNav : (
      <nav className="bottom-tabbar" onClickCapture={closeOnLink}>
        {/* Barra (25-dic, la que eligió Fernando): Por confirmar e Historial a
            la izquierda, Registrar como botón redondo al centro, Grupos y Más a
            la derecha. Inicio se abre tocando el logo o desde Más; si la cuenta
            no usa Grupos, Inicio ocupa ese lugar. */}
        {!canSeeQueue && (
          <NavLink to="/registrar" className={({ isActive }) => `tabbar-item${isActive || location.pathname === '/historial' ? ' active' : ''}`}>
            <span className="tabbar-icon-wrap"><IconDoc width={21} height={21} /></span>
            <span>Registrar</span>
          </NavLink>
        )}
        {canSeeQueue ? (
          <>
            <NavLink
              to="/cola"
              className={({ isActive }) => `tabbar-item${!menuOpen && (isActive || location.pathname === '/comprobantes-invitados') ? ' active' : ''}`}
            >
              <span className="tabbar-icon-wrap">
                <IconCheckCircle width={21} height={21} />
                <CountBadge count={pendingPayments + pendingGuests} />
              </span>
              <span>Por confirmar</span>
            </NavLink>
            <NavLink to="/historial" className={({ isActive }) => `tabbar-item${!menuOpen && isActive ? ' active' : ''}`}>
              <span className="tabbar-icon-wrap"><IconDoc width={21} height={21} /></span>
              <span>Historial</span>
            </NavLink>
            <NavLink to="/registrar" onClick={() => fabGlow && stopFabGlow()} className={({ isActive }) => `tabbar-mark tabbar-fab${!menuOpen && isActive ? ' active' : ''}${fabGlow && !isActive && !menuOpen ? ' is-glowing' : ''}`} aria-label="Registrar comprobante">
              <span className="tabbar-mark-circle">
                {fabGlow && <span className="fab-ring" aria-hidden="true" onAnimationEnd={stopFabGlow} />}
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
              </span>
              <span>Registrar</span>
            </NavLink>
            {showGroups ? (
              <NavLink to="/grupos" className={({ isActive }) => `tabbar-item${!menuOpen && (isActive || location.pathname.startsWith('/pagos/')) ? ' active' : ''}`}>
                <span className="tabbar-icon-wrap"><IconArrows width={21} height={21} /></span>
                <span>Grupos</span>
              </NavLink>
            ) : (
              <NavLink to="/" end className={({ isActive }) => `tabbar-item${!menuOpen && isActive ? ' active' : ''}`}>
                <span className="tabbar-icon-wrap"><IconHome width={21} height={21} /></span>
                <span>Inicio</span>
              </NavLink>
            )}
            <button type="button" className={`tabbar-item${menuOpen ? ' active' : ''}`} onClick={() => setMenuOpen((v) => !v)} aria-label={menuOpen ? 'Cerrar menú' : 'Más opciones'} aria-expanded={menuOpen}>
              <span className="tabbar-icon-wrap"><IconMore width={21} height={21} /></span>
              <span>Más</span>
            </button>
          </>
        ) : isMarcador || !attOn ? null : (
          <>
            {/* Empleados: Marcar va al centro, entre Registrar y Mis marcas. */}
            {markButton}
            <NavLink to="/mi-asistencia" className={({ isActive }) => `tabbar-item${isActive ? ' active' : ''}`}>
              <span className="tabbar-icon-wrap"><IconChart width={21} height={21} /></span>
              <span>Mis marcas</span>
            </NavLink>
          </>
        )}
      </nav>
      )}

      {attendanceOpen && membership && (
        <AttendanceSheet orgId={membership.organization_id} onClose={() => setAttendanceOpen(false)} />
      )}
    </header>
  )
}
