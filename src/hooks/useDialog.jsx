import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

const DialogContext = createContext(null)

// Reemplaza window.confirm() y window.prompt(): esas ventanas grises del
// navegador no muestran a qué registro se refieren, se ven distinto a la app
// y en el iPhone son fáciles de aceptar por error. Esta es una sola ventana
// con el diseño de Cotejo que sube desde abajo, puede mostrar el detalle
// (monto, persona, fecha) y, si se pide motivo, no deja aceptar vacío.
//
// Uso:
//   const dialog = useDialog()
//   if (!(await dialog.confirm({ title: '¿Archivar?', danger: true }))) return
//   const reason = await dialog.prompt({ title: 'Motivo', required: true })
//   if (reason === null) return   // canceló
export function DialogProvider({ children }) {
  const [current, setCurrent] = useState(null)
  const [value, setValue] = useState('')
  const [closing, setClosing] = useState(false)
  const resolver = useRef(null)
  const inputRef = useRef(null)

  const open = useCallback((kind, opts) => new Promise((resolve) => {
    resolver.current = resolve
    setValue(opts.defaultValue || '')
    setClosing(false)
    setCurrent({ kind, ...opts })
  }), [])

  const finish = useCallback((result) => {
    setClosing(true)
    // Espera la animación de salida antes de desmontar.
    setTimeout(() => {
      setCurrent(null)
      setClosing(false)
      resolver.current?.(result)
      resolver.current = null
    }, 160)
  }, [])

  const cancel = useCallback(() => {
    finish(current?.kind === 'prompt' ? null : false)
  }, [current, finish])

  const accept = useCallback(() => {
    if (current?.kind === 'prompt') {
      const text = value.trim()
      if (current.required && !text) { inputRef.current?.focus(); return }
      if (current.mustMatch && text !== current.mustMatch) { inputRef.current?.focus(); return }
      finish(text)
    } else {
      finish(true)
    }
  }, [current, value, finish])

  useEffect(() => {
    if (!current) return
    function onKey(e) {
      if (e.key === 'Escape') cancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current, cancel])

  useEffect(() => {
    if (current?.kind === 'prompt') setTimeout(() => inputRef.current?.focus(), 60)
  }, [current])

  const api = useRef({
    confirm: (opts) => open('confirm', typeof opts === 'string' ? { title: opts } : opts),
    prompt: (opts) => open('prompt', typeof opts === 'string' ? { title: opts } : opts),
  }).current

  const text = value.trim()
  const blocked = current?.kind === 'prompt' && (
    (current.required && !text) || (current.mustMatch && text !== current.mustMatch)
  )

  return (
    <DialogContext.Provider value={api}>
      {children}
      {current && (
        <div className={`dlg-backdrop${closing ? ' is-closing' : ''}`} onClick={cancel}>
          <div
            className="dlg-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dlg-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="dlg-title" className="dlg-title">{current.title}</h3>
            {current.detail && <div className="dlg-detail">{current.detail}</div>}
            {current.message && <p className="dlg-message">{current.message}</p>}
            {current.kind === 'prompt' && (
              <form onSubmit={(e) => { e.preventDefault(); accept() }}>
                {current.multiline ? (
                  <textarea
                    ref={inputRef}
                    className="dlg-input"
                    rows={3}
                    value={value}
                    placeholder={current.placeholder || ''}
                    maxLength={current.maxLength || 300}
                    onChange={(e) => setValue(e.target.value)}
                  />
                ) : (
                  <input
                    ref={inputRef}
                    className="dlg-input"
                    value={value}
                    placeholder={current.placeholder || ''}
                    maxLength={current.maxLength || 300}
                    onChange={(e) => setValue(e.target.value)}
                  />
                )}
                {current.hint && <p className="dlg-hint">{current.hint}</p>}
              </form>
            )}
            <div className="dlg-actions">
              <button type="button" className="btn btn-secondary" onClick={cancel}>
                {current.cancelLabel || 'Cancelar'}
              </button>
              <button
                type="button"
                className={`btn ${current.danger ? 'btn-rust' : 'btn-primary'}`}
                onClick={accept}
                disabled={blocked}
              >
                {current.confirmLabel || 'Aceptar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </DialogContext.Provider>
  )
}

export function useDialog() {
  const ctx = useContext(DialogContext)
  if (!ctx) throw new Error('useDialog debe usarse dentro de <DialogProvider>')
  return ctx
}
