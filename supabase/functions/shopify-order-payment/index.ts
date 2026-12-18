import "jsr:@supabase/functions-js/edge-runtime.d.ts"

// Devuelve SOLO el tipo de pago de un pedido ('cod' | 'bank' | 'card' | 'otro'). Exige id + (numero de pedido o codigo de confirmacion) coincidentes y pedido reciente.

const SHOP = Deno.env.get("SHOPIFY_SHOP")
const STATIC_TOKEN = Deno.env.get("SHOPIFY_ACCESS_TOKEN")
const CLIENT_ID = Deno.env.get("SHOPIFY_CLIENT_ID")
const CLIENT_SECRET = Deno.env.get("SHOPIFY_CLIENT_SECRET")
const API_VERSION = "2026-04"

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
}
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...CORS } })

async function getToken(): Promise<string> {
  if (STATIC_TOKEN) return STATIC_TOKEN
  if (!SHOP || !CLIENT_ID || !CLIENT_SECRET) throw new Error("Faltan credenciales de Shopify")
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: "client_credentials" }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.access_token) throw new Error("Token Shopify")
  return j.access_token
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS })
  const url = new URL(req.url)
  const id = url.searchParams.get("id") ?? ""
  const num = url.searchParams.get("num") ?? ""
  if (!/^[0-9]{8,20}$/.test(id) || !/^[A-Za-z0-9]{3,12}$/.test(num)) return json({ error: "datos invalidos" }, 400)
  try {
    const token = await getToken()
    const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({
        query: `query($id: ID!) { order(id: $id) { name confirmationNumber createdAt cancelledAt paymentGatewayNames } }`,
        variables: { id: `gid://shopify/Order/${id}` },
      }),
    })
    const j = await r.json()
    const o = j?.data?.order
    const ok = o && (o.name === `#${num}` || String(o.confirmationNumber ?? "").toUpperCase() === num.toUpperCase())
    if (!ok) return json({ tipo: null })
    if (Date.now() - new Date(o.createdAt).getTime() > 14 * 86400000) return json({ tipo: null })
    const g = (o.paymentGatewayNames ?? []).join(" ")
    const tipo = /cash on delivery|contra entrega|cod/i.test(g)
      ? "cod"
      : /bank|dep[oó]sito|transfer/i.test(g)
      ? "bank"
      : /pixelpay|tarjeta|credit|debit|card/i.test(g)
      ? "card"
      : "otro"
    return json({ tipo, pedido: o.name })
  } catch (_e) {
    return json({ tipo: null }, 502)
  }
})
