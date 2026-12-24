import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useToast } from '../hooks/useToast'
import FeatureSettings from '../components/FeatureSettings'
import Switch from '../components/Switch'
import {
  isBiometricSupported, isBiometricEnabled, enableBiometricLock, disableBiometricLock
} from '../lib/biometric'
import { userMessage } from '../lib/friendlyErrors'

const DELETE_CONFIRM_WORD = 'ELIMINAR'

export default function Settings() {
  const { user, signOut, membership } = useAuth()
  const canManage = ['propietario', 'admin'].includes(membership?.role)
  const personalAcct = membership?.organizations?.org_type === 'autonomo'
  const verified = membership?.organizations?.verification_status === 'verified'
  const showToast = useToast()

  const [preview, setPreview] = useState(null)
  const [loadingPreview, setLoadingPreview] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState(null)

  const [biometricAvailable, setBiometricAvailable] = useState(false)
  const [biometricOn, setBiometricOn] = useState(false)
  const [biometricBusy, setBiometricBusy] = useState(false)

  useEffect(() => {
    loadPreview()
    isBiometricSupported().then(setBiometricAvailable)
    setBiometricOn(isBiometricEnabled())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function loadPreview() {
    setLoadingPreview(true)
    const { data, error } = await supabase.rpc('get_account_deletion_preview')
    setLoadingPreview(false)
    if (!error && data) setPreview(data)
  }

  async function handleToggleBiometric() {
    if (biometricBusy) return
    setBiometricBusy(true)
    try {
      if (biometricOn) {
        disableBiometricLock()
        setBiometricOn(false)
        showToast('Bloqueo con Face ID / huella desactivado')
      } else {
        const ok = await enableBiometricLock()
        if (ok) {
          setBiometricOn(true)
          showToast('Bloqueo activado — se pedirá al abrir la app', { tone: 'success' })
        } else {
          showToast('No se pudo verificar tu identidad — inténtalo de nuevo', { tone: 'error' })
        }
      }
    } finally {
      setBiometricBusy(false)
    }
  }

  // La lista de organizaciones bloqueantes (donde la persona es la única
  // propietaria activa) es lo que más importa mostrar ANTES de que intente
  // borrar -- si se entera hasta que la Edge Function le devuelve el error,
  // ya gastó el gesto de escribir "ELIMINAR" para nada.
  const blocking = preview?.blocking_organizations || []
  const orgs = preview?.organizations || []

  async function handleDelete() {
    setDeleteError(null)
    setDeleting(true)
    try {
      const { data, error } = await supabase.functions.invoke('delete-account')
      if (error) {
        // supabase-js no siempre expone el body del error en `error.message`
        // para respuestas non-2xx de una Edge Function -- lo leemos aparte.
        let message = error.message
        try {
          const body = await error.context?.json?.()
          if (body?.error) message = body.error
        } catch {
          // sin body legible, nos quedamos con el mensaje genérico
        }
        throw new Error(message || 'No se pudo eliminar la cuenta')
      }
      if (data?.error) throw new Error(data.error)

      showToast('Tu cuenta fue eliminada', { tone: 'success' })
      await signOut()
    } catch (err) {
      setDeleteError(userMessage(err, 'No se pudo eliminar la cuenta'))
      setDeleting(false)
    }
  }

  return (
    <div className="container settings">
      <h2 style={{ marginTop: 0 }}>Ajustes</h2>

      {/* Orden fijo: Empresa · Cuentas bancarias · Equipo · Funciones · Mi cuenta. */}
      {membership && (
        <div className="settings-group">
          <div className="settings-title">{personalAcct ? 'Mi negocio' : 'Empresa'}</div>
          <Link className="settings-row settings-link" to="/empresa">
            <span>{membership.organizations?.name || 'Mi empresa'}<span className="settings-hint">Datos, correo de contacto y verificación</span></span>
            <span aria-hidden="true">›</span>
          </Link>
          {membership.role === 'propietario' && !verified && (
            <Link className="settings-row settings-link" to="/verificar">
              <span>{personalAcct ? 'Verificar mi identidad' : 'Verificar mi empresa'}</span><span aria-hidden="true">›</span>
            </Link>
          )}
          <Link className="settings-row settings-link" to="/reportes">
            <span>Reportes<span className="settings-hint">Exportar entradas y comprobantes a Excel</span></span><span aria-hidden="true">›</span>
          </Link>
        </div>
      )}

      {membership && canManage && (
        <div className="settings-group">
          <div className="settings-title">Cuentas bancarias</div>
          <Link className="settings-row settings-link" to="/cuentas">
            <span>Cuentas donde recibes pagos<span className="settings-hint">Así Cotejo sabe si el dinero llegó a ti</span></span><span aria-hidden="true">›</span>
          </Link>
        </div>
      )}

      {membership && canManage && !personalAcct && (
        <div className="settings-group">
          <div className="settings-title">Equipo</div>
          <Link className="settings-row settings-link" to="/equipo">
            <span>Mi equipo<span className="settings-hint">Colaboradores, roles y acceso</span></span><span aria-hidden="true">›</span>
          </Link>
          <Link className="settings-row settings-link" to="/invitar">
            <span>Invitar al equipo</span><span aria-hidden="true">›</span>
          </Link>
          <Link className="settings-row settings-link" to="/solicitudes">
            <span>Solicitudes para unirse</span><span aria-hidden="true">›</span>
          </Link>
        </div>
      )}

      {membership && <FeatureSettings />}

      <div className="settings-group">
        <div className="settings-title">Mi cuenta</div>
        <div className="settings-row">
          <span>Correo</span>
          <span className="settings-value">{user?.email}</span>
        </div>
        <div className="settings-row">
          <span>Entras con</span>
          <span className="settings-value">{user?.app_metadata?.provider === 'google' ? 'Google' : user?.app_metadata?.provider === 'apple' ? 'Apple' : 'Correo y contraseña'}</span>
        </div>
        {biometricAvailable && (
          <div className="settings-row">
            <span>
              Face ID o huella al abrir
              <span className="settings-hint">Se pide cada vez que abres Cotejo en este teléfono.</span>
            </span>
            <Switch checked={biometricOn} disabled={biometricBusy} onChange={handleToggleBiometric} label="Face ID o huella al abrir" />
          </div>
        )}
      </div>

      <div className="settings-group">
        <div className="settings-title">Ayuda</div>
        <a className="settings-row settings-link" href="mailto:farohn@outlook.com">
          <span>Escríbenos<span className="settings-hint">farohn@outlook.com</span></span>
          <span aria-hidden="true">›</span>
        </a>
        <Link className="settings-row settings-link" to="/privacidad">
          <span>Política de privacidad</span><span aria-hidden="true">›</span>
        </Link>
        <Link className="settings-row settings-link" to="/terminos">
          <span>Términos de uso</span><span aria-hidden="true">›</span>
        </Link>
      </div>

      <button type="button" className="btn btn-secondary settings-logout" onClick={signOut}>Cerrar sesión</button>

      <div className="settings-danger">
        <div className="settings-title" style={{ color: 'var(--rust-text)' }}>Eliminar cuenta</div>

        {loadingPreview ? (
          <p style={{ fontSize: 13, opacity: 0.6 }}>Revisando tu cuenta...</p>
        ) : blocking.length > 0 ? (
          <>
            <p style={{ fontSize: 13, marginTop: 0, marginBottom: 8 }}>
              No puedes eliminar tu cuenta todavía: eres la única persona propietaria en{' '}
              <strong>{blocking.map((b) => b.name).join(', ')}</strong>. Agrega otro propietario o transfiere la
              cuenta desde <em>Equipo</em> antes de continuar — hay más personas que dependen de ti y se
              quedarían sin nadie que pueda administrarla.
            </p>
          </>
        ) : !confirming ? (
          <>
            <p style={{ fontSize: 13, opacity: 0.7, marginTop: 0, marginBottom: 12 }}>
              Esto elimina tu acceso a Cotejo por completo{orgs.length > 0 ? ` y a ${orgs.length === 1 ? 'la empresa' : `las ${orgs.length} empresas`} donde participas` : ''}.
              Es permanente y no se puede deshacer. Se borran tus datos personales: correo, nombre, teléfono,
              identificación y fotos de asistencia. Los pagos y registros que pertenecen a la empresa se conservan
              para su contabilidad, sin tus datos.
            </p>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ color: 'var(--rust-text)' }}
              onClick={() => setConfirming(true)}
            >
              Eliminar mi cuenta
            </button>
          </>
        ) : (
          <>
            <p style={{ fontSize: 13, marginTop: 0, marginBottom: 8 }}>
              Para confirmar, escribe <strong>{DELETE_CONFIRM_WORD}</strong>:
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder={DELETE_CONFIRM_WORD}
                style={{ flex: '1 1 200px' }}
              />
              <button
                className="btn btn-amber"
                disabled={deleting || confirmText.trim().toUpperCase() !== DELETE_CONFIRM_WORD}
                onClick={handleDelete}
              >
                {deleting ? 'Eliminando...' : 'Eliminar definitivamente'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => { setConfirming(false); setConfirmText(''); setDeleteError(null) }}
                disabled={deleting}
              >
                Cancelar
              </button>
            </div>
            {deleteError && <p className="error-text" style={{ marginTop: 8, marginBottom: 0 }}>{deleteError}</p>}
          </>
        )}
      </div>
    </div>
  )
}
