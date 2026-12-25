import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { loadFeed } from '../lib/receiptFeed'
import ReceiptList from './ReceiptList'
import { IconDoc } from './icons'

const LIMIT = 5

// Los últimos 5 comprobantes de la cuenta activa, sacados de la misma fuente
// que el Historial completo (sueltos, grupos, por enlace y salidas). Con
// everyone=false (quien solo registra) nada más lo que registró esta persona.
export default function RecentRecords({ organizationId, membershipId, refreshKey, everyone = false }) {
  const [items, setItems] = useState(null)

  useEffect(() => {
    if (!organizationId || !membershipId) return
    let alive = true
    loadFeed({ organizationId, membershipId, everyone, per: LIMIT, team: true }).then(({ items: all }) => {
      if (alive) setItems(all.slice(0, LIMIT))
    })
    return () => { alive = false }
  }, [organizationId, membershipId, refreshKey, everyone])

  if (items === null) return null
  if (items.length === 0) {
    return (
      <div className="empty-state-friendly">
        <IconDoc width={36} height={36} />
        <div className="title">Todavía nada por aquí</div>
        <div className="subtitle">Cuando registres o recibas un comprobante, va a aparecer en esta lista.</div>
      </div>
    )
  }
  return (
    <>
      <ReceiptList items={items} />
      <Link to="/historial" className="recent-all recent-all-link">Ver más en el historial ›</Link>
    </>
  )
}
