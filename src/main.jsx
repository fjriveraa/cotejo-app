import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import { AuthProvider } from './hooks/useAuth.jsx'
import { ToastProvider } from './hooks/useToast.jsx'
import { DialogProvider } from './hooks/useDialog.jsx'
import { isNativeApp } from './lib/appUrl'

// Con la carga por partes, quien tenía la app abierta durante una
// actualización pide archivos que ya no existen. En ese caso se recarga una
// vez para tomar la versión nueva, en lugar de quedarse en blanco.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'cotejo-reload-after-update'
  if (sessionStorage.getItem(key)) return
  sessionStorage.setItem(key, '1')
  event.preventDefault()
  window.location.reload()
})
window.addEventListener('load', () => setTimeout(() => sessionStorage.removeItem('cotejo-reload-after-update'), 10000))
import './index.css'

// En la app del teléfono, iOS puede cerrar la página por dentro al bloquear
// la pantalla o al cambiar de app, y al volver arrancaba desde el inicio.
// Se recuerda la última pantalla (y dónde ibas en ella) por 2 horas y se
// vuelve ahí al reabrir. Lo escrito en formularios lo guardan los borradores.
if (isNativeApp()) {
  const KEY = 'cotejo_last_screen'
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null')
    const fresh = saved && Date.now() - saved.at < 2 * 3600 * 1000
    if (fresh && window.location.pathname === '/' && !window.location.search && saved.path && saved.path !== '/' && saved.path.startsWith('/') && !saved.path.startsWith('//')) {
      window.history.replaceState(null, '', saved.path)
      if (saved.y > 0) {
        let tries = 0
        const t = setInterval(() => {
          tries += 1
          if (document.documentElement.scrollHeight > saved.y + window.innerHeight / 2 || tries > 20) {
            window.scrollTo(0, saved.y); clearInterval(t)
          }
        }, 150)
      }
    }
  } catch { /* nada */ }
  let timer = null
  const remember = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      try {
        const path = window.location.pathname + window.location.search
        if (/^\/(login|registro|recuperar|restablecer)/.test(path)) return
        localStorage.setItem(KEY, JSON.stringify({ path, y: Math.round(window.scrollY), at: Date.now() }))
      } catch { /* nada */ }
    }, 300)
  }
  window.addEventListener('scroll', remember, { passive: true })
  window.addEventListener('popstate', remember)
  document.addEventListener('visibilitychange', remember)
  for (const m of ['pushState', 'replaceState']) {
    const orig = window.history[m]
    window.history[m] = function (...args) { const r = orig.apply(this, args); remember(); return r }
  }
}

// En la app nativa no se permite el zoom de la página: un toque accidental al
// escribir en un campo dejaba la pantalla ampliada sin forma de volver.
if (isNativeApp()) {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute('content', 'width=device-width, initial-scale=1.0, maximum-scale=1.0')
}

// Se registra apenas carga la app -- sin esto no hay dónde recibir un evento
// push ni mostrar la notificación cuando la pestaña está cerrada. No hace
// falta esperar a que alguien lo pida: registrar el service worker no pide
// permiso de notificaciones por sí solo, eso queda para cuando la persona
// activa push desde el menú.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.error('No se pudo registrar el service worker', err)
    })
  })
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <DialogProvider>
          <AuthProvider>
            <App />
          </AuthProvider>
        </DialogProvider>
      </ToastProvider>
    </BrowserRouter>
  </React.StrictMode>
)
