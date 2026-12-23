import { Link } from 'react-router-dom'
import PublicPageHeader from '../components/PublicPageHeader'

// Páginas públicas de privacidad y términos. Google las pide para mostrar
// "Cotejo" (y no la dirección de Supabase) en la pantalla de "Continuar con
// Google", y también las piden la App Store y Play Store.
const CONTACT = 'farohn@outlook.com'
const COMPANY = 'FARO HN S. DE R. L.'
const UPDATED = '18 de diciembre de 2026'

function Shell({ title, children }) {
  return (
    <div className="container" style={{ maxWidth: 720, paddingTop: 20, paddingBottom: 48 }}>
      <PublicPageHeader />
      <h1 style={{ margin: '8px 0 4px', fontSize: 28 }}>{title}</h1>
      <p style={{ margin: '0 0 28px', fontSize: 13, opacity: 0.6 }}>Última actualización: {UPDATED}</p>
      <div className="legal-body">{children}</div>
      <p style={{ marginTop: 36, fontSize: 13, opacity: 0.7 }}>
        <Link to="/privacidad">Privacidad</Link> · <Link to="/terminos">Términos</Link> · <Link to="/">Inicio</Link>
      </p>
    </div>
  )
}

export function Privacy() {
  return (
    <Shell title="Política de privacidad">
      <p>Cotejo es una herramienta para que negocios registren y confirmen comprobantes de pago, administren grupos de cobro y lleven el control de asistencia de su equipo. Esta página explica qué datos guardamos, para qué y con quién se comparten.</p>
      <p>El responsable de Cotejo y de estos datos es <strong>{COMPANY}</strong>, Honduras. Contacto: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.</p>

      <h2>Qué datos guardamos</h2>
      <ul>
        <li><strong>Tu cuenta:</strong> nombre, correo y, si entras con Google o Apple, el identificador que ellos nos dan. No recibimos tu contraseña de Google ni de Apple.</li>
        <li><strong>Comprobantes de pago:</strong> la foto o archivo que subes y los datos que se leen de él (monto, banco, fecha, referencia, nombre y número de cuenta de origen).</li>
        <li><strong>Datos de quien paga:</strong> cuando un cliente envía un comprobante por un enlace, guardamos el nombre y el contacto que escribe.</li>
        <li><strong>Asistencia:</strong> si tu empresa la usa, la hora de cada marca y, según cómo esté configurada, una foto y la ubicación en el momento de marcar.</li>
        <li><strong>Verificación de empresa:</strong> documentos que la empresa sube para verificarse (por ejemplo, RTN o identificación).</li>
        <li><strong>Avisos:</strong> el identificador de tu teléfono o navegador para enviarte notificaciones, si las activas.</li>
      </ul>

      <h2>Para qué los usamos</h2>
      <ul>
        <li>Para mostrar a tu empresa los pagos, grupos y marcas que le corresponden, y a nadie más.</li>
        <li>Para leer automáticamente los datos de cada comprobante y avisar de posibles duplicados.</li>
        <li>Para enviarte correos y notificaciones de la app (pagos por confirmar, recordatorios de marcación).</li>
        <li>No vendemos tus datos ni los usamos para publicidad.</li>
      </ul>

      <h2>Con quién se comparten</h2>
      <p>Solo con los servicios que hacen funcionar Cotejo, y solo lo necesario:</p>
      <ul>
        <li><strong>Supabase</strong> (base de datos, archivos y cuentas).</li>
        <li><strong>Vercel</strong> (publica la página web).</li>
        <li><strong>Anthropic</strong> (lee los datos de los comprobantes y listas; no usa esa información para entrenar sus modelos).</li>
        <li><strong>Resend</strong> (envía los correos).</li>
        <li><strong>Google y Apple</strong> (inicio de sesión y notificaciones al teléfono).</li>
      </ul>
      <p>Dentro de una empresa, cada persona ve solo lo que su rol permite (propietario, colaborador, sucursal, etc.).</p>

      <h2>Cuánto tiempo los guardamos</h2>
      <p>Mientras la cuenta o la empresa estén activas. Si eliminas tu cuenta desde <em>Ajustes → Eliminar mi cuenta</em>, se borran tus datos personales (correo, nombre, teléfono, identificación y fotos de asistencia); los pagos y registros que pertenecen a una empresa se conservan para su contabilidad, sin tus datos.</p>

      <h2>Tus derechos</h2>
      <p>Puedes pedirnos ver, corregir o borrar tus datos escribiendo a <a href={`mailto:${CONTACT}`}>{CONTACT}</a>. Respondemos en un máximo de 15 días.</p>

      <h2>Seguridad</h2>
      <p>Los archivos se guardan en espacios privados y solo se abren con enlaces temporales. Las reglas de acceso de la base de datos impiden que una empresa vea los datos de otra.</p>

      <h2>Cambios</h2>
      <p>Si cambiamos esta política, actualizaremos la fecha de arriba y avisaremos en la app cuando el cambio sea importante.</p>
    </Shell>
  )
}

export function Terms() {
  return (
    <Shell title="Términos del servicio">
      <p>Cotejo es un servicio de <strong>{COMPANY}</strong>, Honduras. Al usar Cotejo aceptas estos términos. Si los usas en nombre de una empresa, confirmas que puedes aceptarlos por ella.</p>

      <h2>Qué es Cotejo</h2>
      <p>Una herramienta para registrar comprobantes de pago, confirmarlos contra tu banco, administrar grupos de cobro y llevar la asistencia de tu equipo.</p>

      <h2>Lo que Cotejo no hace</h2>
      <ul>
        <li>Cotejo <strong>no mueve dinero</strong> ni tiene acceso a tus cuentas bancarias.</li>
        <li>La lectura automática de comprobantes ayuda, pero puede equivocarse. <strong>Confirmar un pago siempre es decisión de tu empresa</strong>, después de revisarlo en el banco.</li>
        <li>Detectar un comprobante alterado o duplicado es una ayuda, no una garantía.</li>
      </ul>

      <h2>Tu cuenta</h2>
      <ul>
        <li>Eres responsable de lo que se haga con tu cuenta y de mantener tu acceso seguro.</li>
        <li>La información que subes debe ser real y tener permiso para usarla (por ejemplo, fotos y ubicación de tu equipo en la asistencia, que pueden requerir su consentimiento según la ley de tu país).</li>
        <li>No puedes usar Cotejo para fraude, para suplantar a otra persona o para subir contenido ilegal.</li>
      </ul>

      <h2>Disponibilidad</h2>
      <p>Hacemos lo posible para que Cotejo funcione siempre, pero puede haber interrupciones. No somos responsables por pérdidas causadas por confirmar un pago sin revisarlo en el banco ni por fallas de servicios externos.</p>

      <h2>Cancelación</h2>
      <p>Puedes eliminar tu cuenta cuando quieras desde Ajustes. Podemos suspender cuentas que incumplan estos términos.</p>

      <h2>Contacto</h2>
      <p>Preguntas o reclamos: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.</p>
    </Shell>
  )
}
