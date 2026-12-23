import { Link } from 'react-router-dom'

// Aviso legal corto, centrado y discreto, junto a los botones de ingresar,
// crear cuenta y enviar comprobante. Los enlaces abren en otra pestaña para
// no perder lo que se está llenando.
export default function LegalNote({ action = 'continuar', style }) {
  return (
    <p className="legal-note" style={{ margin: '10px 0 0', fontSize: 12, lineHeight: 1.5, textAlign: 'center', color: 'var(--muted, #6B7A72)', ...style }}>
      Al {action} aceptas los{' '}
      <Link to="/terminos" target="_blank" rel="noopener">Términos</Link> y la{' '}
      <Link to="/privacidad" target="_blank" rel="noopener">Política de privacidad</Link>.
    </p>
  )
}
