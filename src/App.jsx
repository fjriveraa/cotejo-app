import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react'
import { readAfterAuth, clearAfterAuth } from './lib/afterAuth'
import { Routes, Route, Navigate, Link, useNavigate, useLocation, useNavigationType } from 'react-router-dom'
import BackButton from './components/BackButton'
import WelcomeCard from './components/WelcomeCard'
import { useAuth } from './hooks/useAuth'
import { listenForNativePushTaps } from './lib/nativePush'
import Login from './pages/Login'
import Landing from './pages/Landing'
import TopBar from './components/TopBar'
import OrgPicker from './components/OrgPicker'
import BiometricLockScreen from './components/BiometricLockScreen'
import { IconBuilding, IconBriefcase, IconLink, IconSearch } from './components/icons'
import { supabase } from './lib/supabase'

// Cada pantalla se descarga solo cuando se abre: quien entra por el enlace
// de un grupo ya no baja el Excel, el lector de QR ni las pantallas de asistencia.
const Signup = lazy(() => import('./pages/Signup'))
const Join = lazy(() => import('./pages/Join'))
const EmployeeDashboard = lazy(() => import('./pages/EmployeeDashboard'))
const History = lazy(() => import('./pages/History'))
const AccountantQueue = lazy(() => import('./pages/AccountantQueue'))
const InviteTeam = lazy(() => import('./pages/InviteTeam'))
const Team = lazy(() => import('./pages/Team'))
const JoinManual = lazy(() => import('./pages/JoinManual'))
const Directory = lazy(() => import('./pages/Directory'))
const JoinRequests = lazy(() => import('./pages/JoinRequests'))
const Autonomo = lazy(() => import('./pages/Autonomo'))
const NewAccount = lazy(() => import('./pages/NewAccount'))
const Verify = lazy(() => import('./pages/Verify'))
const MyIdentification = lazy(() => import('./pages/MyIdentification'))
const Settings = lazy(() => import('./pages/Settings'))
const AdminVerifications = lazy(() => import('./pages/AdminVerifications'))
const ReceivingAccounts = lazy(() => import('./pages/ReceivingAccounts'))
const GuestSubmit = lazy(() => import('./pages/GuestSubmit'))
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))
const GoogleCallback = lazy(() => import('./pages/GoogleCallback'))
const Privacy = lazy(() => import('./pages/Legal').then((m) => ({ default: m.Privacy })))
const Terms = lazy(() => import('./pages/Legal').then((m) => ({ default: m.Terms })))
const GuestStatus = lazy(() => import('./pages/GuestStatus'))
const GuestQueue = lazy(() => import('./pages/GuestQueue'))
const Reports = lazy(() => import('./pages/Reports'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const AllCompaniesQueue = lazy(() => import('./pages/AllCompaniesQueue'))
const PaymentGroups = lazy(() => import('./pages/PaymentGroups'))
const PaymentGroupDetail = lazy(() => import('./pages/PaymentGroupDetail'))
const OutgoingFolderDetail = lazy(() => import('./pages/OutgoingFolderDetail'))
const OutgoingPublic = lazy(() => import('./pages/OutgoingPublic'))
const CreateAccount = lazy(() => import('./pages/CreateAccount'))
const CompanyHub = lazy(() => import('./pages/CompanyHub'))
const MyAttendance = lazy(() => import('./pages/MyAttendance'))
const MySchedule = lazy(() => import('./pages/MySchedule'))
const QueueHub = lazy(() => import('./pages/QueueHub'))
const AttendanceKiosk = lazy(() => import('./pages/AttendanceKiosk'))
const AttendanceReports = lazy(() => import('./pages/AttendanceReports'))

const OWNER_ROLES = ['propietario', 'admin']
const QUEUE_ROLES = ['contador', 'propietario', 'supervisor', 'admin', 'auditor']

// Transición entre pantallas según cómo se llegó:
//  - back: se desliza desde la izquierda (botón Volver / atrás)
//  - forward: se desliza desde la derecha (abrir un detalle)
//  - up: sube desde abajo (formularios y pasos de registro)
//  - fade: aparece suave (pestañas principales, primera carga)
// Un Link puede forzarla con state={{ anim: 'up' }}.
const ANIM_TOP = ['/', '/registrar', '/cola', '/historial', '/grupos', '/asistencia', '/mi-asistencia', '/login', '/asistencia/marcar']
const ANIM_UP = ['/registro', '/signup', '/unirme', '/empresas', '/autonomo', '/comprobante']
function useNavAnimation() {
  const location = useLocation()
  const type = useNavigationType()
  const first = useRef(true)
  useLayoutEffect(() => {
    const clean = location.pathname.replace(/\/+$/, '') || '/'
    let anim = 'forward'
    if (first.current) anim = 'fade'
    else if (location.state && location.state.anim) anim = location.state.anim
    else if (type === 'POP') anim = 'back'
    else if (ANIM_UP.includes(clean)) anim = 'up'
    else if (ANIM_TOP.includes(clean)) anim = 'fade'
    first.current = false
    document.documentElement.dataset.nav = anim
  }, [location, type])
}

function LoadingScreen() {
  // Esta es la primera pantalla que ve absolutamente cualquiera al abrir la
  // app, aunque sea por una fracción de segundo -- vale la pena que muestre
  // el logo en vez de un texto genérico de "Cargando...".
  return (
    <div className="login-wrap">
      <img src="/logo.png" alt="Cotejo" className="loading-logo" style={{ height: 30, width: 'auto' }} />
    </div>
  )
}

function RoleHome() {
  const { membership } = useAuth()
  if (!membership) return <LoadingScreen />
  // Un empleado hace una sola cosa en Cotejo (registrar pagos), así que va
  // directo a esa pantalla. Los roles que navegan entre varias áreas (cola,
  // comprobantes de invitados, reportes) ven primero un resumen del día en
  // vez de aterrizar directo en una bandeja de pendientes sin contexto.
  // La cuenta del reloj de la sucursal solo hace una cosa: marcar a los empleados.
  if (membership.role === 'marcador') return <Navigate to="/asistencia/marcar" replace />
  if (membership.role === 'empleado') return <Navigate to="/registrar" replace />
  if (['contador', 'propietario', 'supervisor', 'admin', 'auditor'].includes(membership.role)) {
    return <Dashboard />
  }
  return <Navigate to="/registrar" replace />
}

function ErrorScreen({ message }) {
  const { signOut } = useAuth()
  const isNoMembership = message === 'Tu usuario no tiene una membresía activa en ninguna organización.'

  if (isNoMembership) {
    return (
      <div className="login-wrap">
        <div className="card login-card" style={{ maxWidth: 440 }}>
          <h1>¡Cuenta creada! ¿Cómo vas a usar Cotejo?</h1>
          <p style={{ marginBottom: 20 }}>Elige una opción. Después puedes crear otra cuenta desde el menú.</p>

          <div className="choice-row">
            <Link to="/signup" className="choice-card">
              <IconBuilding width={26} height={26} />
              <span className="choice-title">Empresarial</span>
              <span className="choice-subtitle">Tengo una empresa y varias personas usarán Cotejo juntas</span>
            </Link>
            <Link to="/autonomo" className="choice-card">
              <IconBriefcase width={26} height={26} />
              <span className="choice-title">Personal</span>
              <span className="choice-subtitle">Para mí, o para mi negocio propio</span>
            </Link>
          </div>

          <p style={{ marginTop: 24, marginBottom: 10, fontSize: 13, opacity: 0.65 }}>¿Ya deberías estar en una empresa registrada?</p>
          <Link to="/unirme" className="menu-link" style={{ border: '1px solid var(--border)', borderRadius: 8, marginBottom: 8 }}>
            <IconLink /> Unirme con un enlace de invitación
          </Link>
          <Link to="/empresas" className="menu-link" style={{ border: '1px solid var(--border)', borderRadius: 8, marginBottom: 20 }}>
            <IconSearch /> Buscar una empresa registrada
          </Link>

          <button className="btn btn-ghost" style={{ width: '100%' }} onClick={signOut}>Cerrar sesión e intentar de nuevo</button>
        </div>
      </div>
    )
  }

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <h1>No se pudo cargar tu cuenta</h1>
        <p className="error-text" style={{ marginBottom: 16 }}>{message}</p>
        <button className="btn btn-secondary" onClick={signOut}>Cerrar sesión e intentar de nuevo</button>
      </div>
    </div>
  )
}

// Pantallas con barra de pestañas propia o que ya traen su botón Volver:
// ahí no se agrega el automático.
const NO_AUTO_BACK = ['/', '/registrar', '/cola', '/grupos', '/asistencia', '/asistencia/marcar', '/mi-asistencia', '/autonomo', '/nueva-cuenta', '/empresas', '/unirme']
function AutoBack() {
  const { pathname } = useLocation()
  const clean = pathname.replace(/\/+$/, '') || '/'
  if (NO_AUTO_BACK.includes(clean) || /^\/(grupos|pagos)\/[^/]+$/.test(clean)) return null
  return (
    <div style={{ maxWidth: 960, margin: '0 auto', padding: '16px 24px 0', width: '100%', marginBottom: -16, flex: 'none' }}>
      <BackButton />
    </div>
  )
}

// La tarjeta de bienvenida sale en las pantallas de inicio de cada rol, salvo en la
// cuenta del reloj de la sucursal (es una tableta compartida).
const WELCOME_PATHS = ['/', '/registrar']
function WelcomeSlot() {
  const { pathname } = useLocation()
  const { membership } = useAuth()
  if (!WELCOME_PATHS.includes(pathname.replace(/\/+$/, '') || '/') || membership?.role === 'marcador') return null
  return (
    <div style={{ maxWidth: 960, margin: '0 auto', padding: '16px 24px 0', width: '100%', marginBottom: -16, flex: 'none' }}>
      <WelcomeCard />
    </div>
  )
}

function PageAnim({ children }) {
  const { pathname } = useLocation()
  return <div className="page-anim page-anim-fill" key={pathname}>{children}</div>
}

function ProtectedLayout({ children }) {
  const { session, membership, isLoading, membershipError, needsOrgConfirmation } = useAuth()
  const navigate = useNavigate()
  const ready = !!session && !isLoading && !!membership && !needsOrgConfirmation
  // Volver a donde iba antes de crear cuenta o iniciar sesión (ej. conectar una carpeta de pagos).
  useEffect(() => {
    if (!ready) return
    const after = readAfterAuth()
    if (after) { clearAfterAuth(); navigate(after.to, { replace: true }) }
  }, [ready, navigate])

  if (session === undefined) return <LoadingScreen />
  if (session === null) return <Navigate to="/login" replace />
  if (isLoading) return <LoadingScreen />
  if (membershipError) return <ErrorScreen message={membershipError} />
  if (!membership) return <ErrorScreen message="No se encontró tu cuenta." />
  // Con más de una empresa, se pregunta a propósito en cuál se va a
  // trabajar antes de dejar entrar a cualquier pantalla -- así se evita
  // seguir de largo en la empresa que quedó guardada de la sesión anterior
  // sin darse cuenta de que no es la que se necesita ahora.
  if (needsOrgConfirmation) return <OrgPicker />

  return (
    <BiometricLockScreen>
      <div className="app-shell">
        <TopBar />
        <AutoBack />
        <WelcomeSlot />
        <PageAnim>{children}</PageAnim>
      </div>
    </BiometricLockScreen>
  )
}

function RequireOwner({ children }) {
  const { membership } = useAuth()
  if (!membership || !OWNER_ROLES.includes(membership.role)) {
    return <Navigate to="/" replace />
  }
  return children
}

function RequireQueueAccess({ children }) {
  const { membership } = useAuth()
  if (!membership || !QUEUE_ROLES.includes(membership.role)) {
    return <Navigate to="/" replace />
  }
  return children
}

function RequireSupervisor({ children }) {
  const { membership } = useAuth()
  if (!membership || !['propietario', 'admin', 'supervisor', 'marcador'].includes(membership.role)) {
    return <Navigate to="/" replace />
  }
  return children
}

function RequirePlatformAdmin({ children }) {
  const { isPlatformAdmin, loadingPlatformAdmin } = useAuth()
  if (loadingPlatformAdmin) return <LoadingScreen />
  if (!isPlatformAdmin) {
    return <Navigate to="/" replace />
  }
  return children
}

// A diferencia de ProtectedLayout, no exige ya tener una empresa — sirve
// tanto para alguien que ya tiene una y quiere sumarse a otra, como para
// alguien que todavía no tiene ninguna.
function RequireSessionLayout({ children }) {
  const { session, isLoading } = useAuth()
  if (session === undefined) return <LoadingScreen />
  if (session === null) return <Navigate to="/login" replace />
  if (isLoading) return <LoadingScreen />
  return (
    <BiometricLockScreen>
      <div className="app-shell">
        <TopBar />
        {children}
      </div>
    </BiometricLockScreen>
  )
}

export default function App() {
  const { session } = useAuth()
  const navigate = useNavigate()
  useNavAnimation()

  // Traduce un tap sobre una notificación push nativa (la app estaba en
  // segundo plano o cerrada) en una navegación dentro de la app -- en la
  // web, esto mismo lo maneja el service worker (sw.js) con
  // notificationclick, así que aquí solo hace falta para Capacitor.
  useEffect(() => {
    return listenForNativePushTaps((url) => navigate(url))
  }, [navigate])

  // Enlace de "recuperar contraseña": si Supabase lo devuelve a otra página
  // (por ejemplo la raíz), igual se lleva a la pantalla de contraseña nueva.
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY' && window.location.pathname !== '/restablecer') navigate('/restablecer', { replace: true })
    })
    return () => data.subscription.unsubscribe()
  }, [navigate])

  return (
    <Suspense fallback={<LoadingScreen />}>
    <Routes>
      <Route path="/login" element={session ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/recuperar" element={<ForgotPassword />} />
      {/* El enlace del correo abre una sesión de recuperación: esta ruta no
          redirige aunque haya sesión. */}
      <Route path="/restablecer" element={<ResetPassword />} />
      {/* /signup decide por sí mismo qué mostrar: si hay sesión pero sin
          empresa (por ejemplo, entró con Google), tiene que poder abrirse
          igual. Solo Login se cierra automáticamente con sesión. */}
      <Route path="/signup" element={<Signup />} />
      <Route path="/registro" element={session ? <Navigate to="/" replace /> : <CreateAccount />} />
      <Route path="/join/:token" element={<Join />} />
      {/* La raíz es pública: quien no tiene sesión elige primero qué
          necesita (enviar un comprobante o entrar a su negocio) antes de
          que se le pida cuenta. Con sesión, sigue al flujo normal. */}
      <Route
        path="/"
        element={
          session === undefined ? (
            <LoadingScreen />
          ) : session === null ? (
            <Landing />
          ) : (
            <ProtectedLayout>
              <RoleHome />
            </ProtectedLayout>
          )
        }
      />
      <Route
        path="/registrar"
        element={
          <ProtectedLayout>
            <EmployeeDashboard />
          </ProtectedLayout>
        }
      />
      <Route
        path="/historial"
        element={
          <ProtectedLayout>
            <History />
          </ProtectedLayout>
        }
      />
      <Route
        path="/cola"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <QueueHub />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route
        path="/todos-los-comprobantes"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <AllCompaniesQueue />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route
        path="/invitar"
        element={
          <ProtectedLayout>
            <RequireOwner>
              <InviteTeam />
            </RequireOwner>
          </ProtectedLayout>
        }
      />
      <Route
        path="/equipo"
        element={
          <ProtectedLayout>
            <RequireOwner>
              <Team />
            </RequireOwner>
          </ProtectedLayout>
        }
      />
      <Route
        path="/unirme"
        element={
          <RequireSessionLayout>
            <JoinManual />
          </RequireSessionLayout>
        }
      />
      <Route
        path="/empresas"
        element={
          <RequireSessionLayout>
            <Directory />
          </RequireSessionLayout>
        }
      />
      <Route
        path="/empresa"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <CompanyHub />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route
        path="/cuentas"
        element={
          <ProtectedLayout>
            <RequireOwner>
              <ReceivingAccounts />
            </RequireOwner>
          </ProtectedLayout>
        }
      />
      <Route
        path="/solicitudes"
        element={
          <ProtectedLayout>
            <RequireOwner>
              <JoinRequests />
            </RequireOwner>
          </ProtectedLayout>
        }
      />
      <Route
        path="/nueva-cuenta"
        element={
          <RequireSessionLayout>
            <NewAccount />
          </RequireSessionLayout>
        }
      />
      <Route
        path="/autonomo"
        element={
          <RequireSessionLayout>
            <Autonomo />
          </RequireSessionLayout>
        }
      />
      <Route
        path="/verificar"
        element={
          <ProtectedLayout>
            <RequireOwner>
              <Verify />
            </RequireOwner>
          </ProtectedLayout>
        }
      />
      <Route
        path="/admin/verificaciones"
        element={
          <ProtectedLayout>
            <RequirePlatformAdmin>
              <AdminVerifications />
            </RequirePlatformAdmin>
          </ProtectedLayout>
        }
      />
      <Route
        path="/mi-identificacion"
        element={
          <ProtectedLayout>
            <MyIdentification />
          </ProtectedLayout>
        }
      />
      <Route
        path="/mi-asistencia"
        element={
          <ProtectedLayout>
            <MyAttendance />
          </ProtectedLayout>
        }
      />
      <Route
        path="/mi-horario"
        element={
          <ProtectedLayout>
            <MySchedule />
          </ProtectedLayout>
        }
      />
      <Route
        path="/asistencia"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <AttendanceReports />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route
        path="/asistencia/marcar"
        element={
          <ProtectedLayout>
            <RequireSupervisor>
              <AttendanceKiosk />
            </RequireSupervisor>
          </ProtectedLayout>
        }
      />
      <Route
        path="/ajustes"
        element={
          <ProtectedLayout>
            <Settings />
          </ProtectedLayout>
        }
      />
      <Route path="/auth/google" element={<GoogleCallback />} />
      <Route path="/privacidad" element={<Privacy />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/terminos" element={<Terms />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/comprobante" element={<GuestSubmit />} />
      <Route path="/comprobante/estado/:token" element={<GuestStatus />} />
      <Route path="/comprobante/:organizationId" element={<GuestSubmit />} />
      <Route path="/g/:linkCode" element={<GuestSubmit />} />
      <Route path="/p/:token" element={<OutgoingPublic />} />
      <Route path="/g/:linkCode/:memberCode" element={<GuestSubmit />} />
      <Route
        path="/comprobantes-invitados"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <QueueHub />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route
        path="/grupos"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <PaymentGroups />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route
        path="/pagos/:folderId"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <OutgoingFolderDetail />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route
        path="/grupos/:groupId"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <PaymentGroupDetail />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route
        path="/reportes"
        element={
          <ProtectedLayout>
            <RequireQueueAccess>
              <Reports />
            </RequireQueueAccess>
          </ProtectedLayout>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  )
}
