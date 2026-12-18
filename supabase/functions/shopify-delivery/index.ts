import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

// Aplica a un pedido de Shopify los datos de entrega que el cliente envio desde faro.hn
// (ubicacion y, en contra entrega, con cuanto paga / si necesita cambio).
// Seguridad: solo actua si el numero (o codigo de confirmacion) coincide con el id, el pedido no esta
// cancelado ni entregado y es reciente.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const INTERNAL_WEBHOOK_SECRET = Deno.env.get("INTERNAL_WEBHOOK_SECRET")
const SHOP = Deno.env.get("SHOPIFY_SHOP")
const STATIC_TOKEN = Deno.env.get("SHOPIFY_ACCESS_TOKEN")
const CLIENT_ID = Deno.env.get("SHOPIFY_CLIENT_ID")
const CLIENT_SECRET = Deno.env.get("SHOPIFY_CLIENT_SECRET")
const API_VERSION = "2026-04"
const MAX_AGE_DAYS = 14

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } })

async function getToken(): Promise<string> {
  if (STATIC_TOKEN) return STATIC_TOKEN
  if (!SHOP || !CLIENT_ID || !CLIENT_SECRET) throw new Error("Faltan credenciales de Shopify")
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: "client_credentials" }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.access_token) throw new Error(`Token Shopify: ${r.status} ${JSON.stringify(j)}`)
  return j.access_token
}

async function gql(token: string, query: string, variables: Record<string, unknown>) {
  const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  })
  const j = await r.json()
  if (!r.ok || j.errors) throw new Error(`Shopify: ${r.status} ${JSON.stringify(j.errors ?? j)}`)
  return j.data
}

const ORDER_Q = `query($id: ID!) { order(id: $id) { id name confirmationNumber note createdAt cancelledAt displayFulfillmentStatus paymentGatewayNames totalPriceSet { shopMoney { amount currencyCode } } } }`
const NOTE_UPDATE = `mutation($input: OrderInput!) { orderUpdate(input: $input) { userErrors { message } } }`
const TAGS_ADD = `mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`
const TAGS_REMOVE = `mutation($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { userErrors { message } } }`

const inHonduras = (lat: number, lng: number) => lat >= 12.9 && lat <= 16.6 && lng >= -89.5 && lng <= -83.1
const L = (n: number) => `L ${n.toFixed(2)}`

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 })
  if (!INTERNAL_WEBHOOK_SECRET || req.headers.get("x-internal-secret") !== INTERNAL_WEBHOOK_SECRET) {
    return json({ error: "No autorizado" }, 401)
  }
  let deliveryId: string | null = null
  try { deliveryId = (await req.json())?.delivery_id ?? null } catch { return json({ error: "Body invalido" }, 400) }
  if (!deliveryId) return json({ error: "delivery_id requerido" }, 400)

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)
  const done = async (result: string, status = 200) => {
    await supabase.from("delivery_info").update({ applied_at: new Date().toISOString(), apply_result: result }).eq("id", deliveryId)
    return json({ result }, status)
  }

  const { data: d, error } = await supabase.from("delivery_info").select("*").eq("id", deliveryId).single()
  if (error || !d) return json({ error: "Registro no encontrado" }, 404)
  if (d.applied_at) return json({ skipped: "ya aplicado" })

  try {
    const token = await getToken()
    const gid = `gid://shopify/Order/${d.shopify_order_id}`
    const o = (await gql(token, ORDER_Q, { id: gid })).order
    if (!o) return await done("pedido no encontrado")
    const given = String(d.order_number ?? "").toUpperCase()
    const matches = o.name === `#${d.order_number}` || String(o.confirmationNumber ?? "").toUpperCase() === given
    if (!matches) return await done("numero de pedido no coincide")
    if (o.cancelledAt) return await done("pedido cancelado")
    if (o.displayFulfillmentStatus === "FULFILLED") return await done("pedido ya entregado")
    if (Date.now() - new Date(o.createdAt).getTime() > MAX_AGE_DAYS * 86400000) return await done("pedido antiguo")

    const total = parseFloat(o.totalPriceSet.shopMoney.amount)
    const esCOD = (o.paymentGatewayNames ?? []).some((g: string) => /cash on delivery|contra entrega|cod/i.test(g))

    // Quita lineas previas de la misma categoria para no duplicar si el cliente reenvia.
    let lines = (o.note ?? "").split("\n").filter((l: string) =>
      !/^Ubicaci[oó]n del cliente:/i.test(l) && !/^Pago en efectivo:/i.test(l))
    const addTags: string[] = []
    const rmTags: string[] = []

    if (d.lat != null && d.lng != null) {
      const lat = Number(d.lat), lng = Number(d.lng)
      lines.push(`Ubicación del cliente: https://maps.google.com/?q=${lat},${lng}`)
      addTags.push("ubicacion-recibida")
      if (!inHonduras(lat, lng)) addTags.push("ubicacion-revisar")
    }

    if (esCOD && d.needs_change != null) {
      rmTags.push("cod-cambio", "cod-sin-cambio", "cod-monto-insuficiente")
      if (d.needs_change === false) {
        lines.push(`Pago en efectivo: paga exacto (${L(total)}), sin cambio`)
        addTags.push("cod-sin-cambio")
      } else if (d.change_for != null) {
        const paga = Number(d.change_for)
        if (paga < total) {
          lines.push(`Pago en efectivo: el cliente indicó pagar con ${L(paga)}, menos que el total ${L(total)}. Confirmar con el cliente`)
          addTags.push("cod-monto-insuficiente")
        } else {
          lines.push(`Pago en efectivo: paga con ${L(paga)}, llevar cambio de ${L(paga - total)} (total ${L(total)})`)
          addTags.push("cod-cambio")
        }
      }
    }

    const newNote = lines.filter((l: string) => l.trim() !== "").join("\n")
    if (newNote !== (o.note ?? "")) {
      await gql(token, NOTE_UPDATE, { input: { id: gid, note: newNote } })
    }
    if (rmTags.length) await gql(token, TAGS_REMOVE, { id: gid, tags: rmTags })
    if (addTags.length) await gql(token, TAGS_ADD, { id: gid, tags: addTags })
    return await done("ok: " + addTags.join(","))
  } catch (e) {
    console.error("shopify-delivery", e)
    return json({ ok: false, error: String((e as Error).message ?? e) }, 502)
  }
})
