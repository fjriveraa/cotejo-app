// Palomita dentro de un círculo que se dibuja sola (círculo primero, luego
// la palomita). Con "reducir movimiento" aparece ya dibujada.
export default function DrawCheck({ size = 56, color = 'currentColor', label }) {
  return (
    <svg className="draw-check" width={size} height={size} viewBox="0 0 52 52" fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle className="draw-check-circle" cx="26" cy="26" r="23" />
      <path className="draw-check-mark" d="M15.5 27l7 7 14-15" />
    </svg>
  )
}
