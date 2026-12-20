// Vista previa de las carpetas de Mis pagos (/p/:token) para WhatsApp y otras
// apps: título con el nombre de la carpeta y lo pagado. Si algo falla, se
// devuelve el index.html normal.
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://leprvnyswebmuohvvabd.supabase.co'
const SUPABASE_KEY = process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_Ql5iOOoHxVH40WM3RqHjsg_jBibFJG_'

const bold = (t) => Array.from(t).map((ch) => {
  if (ch >= '0' && ch <= '9') return String.fromCodePoint(0x1D7EC + Number(ch))
  if (ch >= 'A' && ch <= 'Z') return String.fromCodePoint(0x1D5D4 + ch.charCodeAt(0) - 65)
  return ch
}).join('')
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const fmt = (n) => Number(n).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default async function handler(req, res) {
  const proto = req.headers['x-forwarded-proto'] || 'https'
  const base = `${proto}://${req.headers.host}`
  const token = String(req.query.token || '').slice(0, 64)
  const [html0, data] = await Promise.all([
    fetch(`${base}/index.html`).then((r) => r.text()).catch(() => null),
    /^[a-f0-9]{16,64}$/.test(token)
      ? fetch(`${SUPABASE_URL}/functions/v1/outgoing-folder-public`, {
          method: 'POST',
          headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
          signal: AbortSignal.timeout(3000)
        }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      : null
  ])
  let html = html0
  if (!html) { res.statusCode = 302; res.setHeader('Location', '/'); return res.end() }
  try {
    const f = data?.folder
    if (f?.name) {
      const list = Array.isArray(data.payments) ? data.payments : []
      const byCur = {}
      list.forEach((p) => { const c = p.currency || f.currency || 'HNL'; byCur[c] = (byCur[c] || 0) + Number(p.amount || 0) })
      const total = Object.entries(byCur).map(([c, v]) => bold(`${c === 'USD' ? 'US$' : 'L'} ${fmt(v)}`)).join(' + ')
      const count = list.length
      let progress = ''
      if (f.mode === 'cuotas' && f.installments) progress = `${Math.min(count, f.installments)} de ${f.installments} pagos`
      else progress = `${count} ${count === 1 ? 'comprobante' : 'comprobantes'}`
      const who = [f.payer_name ? `De ${f.payer_name}` : '', f.payee_name ? `para ${f.payee_name}` : ''].filter(Boolean).join(' ')
      const title = esc(`${f.name} · Comprobantes de pago`)
      const desc = esc(`💰 ${total || bold('L 0.00')} pagados · ${progress}${who ? ` · ${who.replace(/\.$/, '')}` : ''}. Toca para ver cada comprobante.`)
      html = html
        .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
        .replace(/(property="og:title" content=")[^"]*"/, `$1${title}"`)
        .replace(/(name="twitter:title" content=")[^"]*"/, `$1${title}"`)
        .replace(/(property="og:description" content=")[^"]*"/, `$1${desc}"`)
        .replace(/(name="twitter:description" content=")[^"]*"/, `$1${desc}"`)
        .replace(/(name="description" content=")[^"]*"/, `$1${desc}"`)
    }
  } catch { /* vista previa general */ }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300')
  res.statusCode = 200
  res.end(html)
}
