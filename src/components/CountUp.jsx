import { useEffect, useRef, useState } from 'react'

// Número que "cuenta" hasta su valor en vez de saltar de golpe (0,65 s, se
// frena al final). Sin animación si el teléfono pide reducir movimiento.
const reduceMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

export default function CountUp({ value, format = (n) => String(Math.round(n)), duration = 650 }) {
  const target = Number(value) || 0
  const [shown, setShown] = useState(() => (reduceMotion() ? target : 0))
  const shownRef = useRef(0)
  useEffect(() => {
    const reduce = reduceMotion()
    const start = shownRef.current
    if (reduce || start === target) { shownRef.current = target; setShown(target); return undefined }
    let raf = 0
    const t0 = performance.now()
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / duration)
      const e = 1 - Math.pow(1 - k, 3)
      shownRef.current = start + (target - start) * e
      setShown(shownRef.current)
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, duration])
  return <span className="count-up" aria-label={format(target)}><span aria-hidden="true">{format(shown)}</span></span>
}
