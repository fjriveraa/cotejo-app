import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

// Sincroniza un comprobante de invitado (guest_submissions) con el pedido de Shopify.
// Reglas: solo actua si la nota trae "(orden <id>)"; nunca marca pagado si el monto
// no coincide con el total del pedido; solo marca pagado cuando una persona aprueba
// en Cotejo (status 'confirmed').

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const INTERNAL_WEBHOOK_SECRET = Deno.env.get("INTERNAL_WEBHOOK_SECRET")
const SHOP = Deno.env.get("SHOPIFY_SHOP")
const STATIC_TOKEN = Deno.env.get("SHOPIFY_ACCESS_TOKEN")
const CLIENT_ID = Deno.env.get("SHOPIFY_CLIENT_ID")
const CLIENT_SECRET = Deno.env.get("SHOPIFY_CLIENT_SECRET")
const SHOPIFY_ORG_ID = Deno.env.get("SHOPIFY_ORG_ID") ?? "402dcf8a-3f4f-4f93-baf8-fa348c7bfa4b"
const API_VERSION = "2026-04"
const TOLERANCE = 1 // lempiras de diferencia aceptados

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

const TAGS_ADD = `mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`
const TAGS_REMOVE = `mutation($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { userErrors { message } } }`
const MARK_PAID = `mutation($id: ID!) { orderMarkAsPaid(input: { id: $id }) { order { id displayFinancialStatus } userErrors { field message } } }`
const ORDER_Q = `query($id: ID!) { order(id: $id) { id name note cancelledAt displayFinancialStatus totalPriceSet { shopMoney { amount currencyCode } } } }`
const NOTE_UPDATE = `mutation($input: OrderInput!) { orderUpdate(input: $input) { userErrors { message } } }`

function parseLoc(notes: string): { lat: number; lng: number } | null {
  const m = /\(ubi\s+(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)/i.exec(notes)
  if (!m) return null
  const lat = parseFloat(m[1]), lng = parseFloat(m[2])
  if (!isFinite(lat) || !isFinite(lng)) return null
  return { lat, lng }
}
const inHonduras = (p: { lat: number; lng: number }) => p.lat >= 12.9 && p.lat <= 16.6 && p.lng >= -89.5 && p.lng <= -83.1

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 })
  if (!INTERNAL_WEBHOOK_SECRET || req.headers.get("x-internal-secret") !== INTERNAL_WEBHOOK_SECRET) {
    return json({ error: "No autorizado" }, 401)
  }
  let submissionId: string | null = null
  try { submissionId = (await req.json())?.submission_id ?? null } catch { return json({ error: "Body invalido" }, 400) }
  if (!submissionId) return json({ error: "submission_id requerido" }, 400)

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)
  const { data: sub, error } = await supabase
    .from("guest_submissions")
    .select("id, organization_id, status, notes, amount, currency, reference_raw, ai_reference_raw")
    .eq("id", submissionId).single()
  if (error || !sub) return json({ error: "Comprobante no encontrado" }, 404)
  if (sub.organization_id !== SHOPIFY_ORG_ID) return json({ skipped: "otra organizacion" })

  const notes = sub.notes ?? ""
  const m = /\(orden\s+(\d+)\)/i.exec(notes)
  if (!m) return json({ skipped: "sin numero de orden" })
  const orderGid = `gid://shopify/Order/${m[1]}`

  try {
    const token = await getToken()
    const o = (await gql(token, ORDER_Q, { id: orderGid })).order
    if (!o) return json({ skipped: "pedido no encontrado en Shopify" })

    // Pedido cancelado: no se toca nada salvo avisar.
    if (o.cancelledAt) {
      await gql(token, TAGS_ADD, { id: orderGid, tags: ["comprobante-en-pedido-cancelado"] })
      return json({ skipped: "pedido cancelado" })
    }

    const total = parseFloat(o.totalPriceSet.shopMoney.amount)
    const sameCurrency = (sub.currency ?? "HNL") === o.totalPriceSet.shopMoney.currencyCode
    const amountOk = sameCurrency && Math.abs(Number(sub.amount) - total) <= TOLERANCE

    if (sub.status === "pending") {
      const tags = ["revisar-comprobante"]
      if (!amountOk) tags.push("monto-no-coincide")
      // Comprobante repetido: otro con la misma referencia en otro pedido.
      const ref = (sub.reference_raw || sub.ai_reference_raw || "").trim()
      if (ref) {
        const { data: dup } = await supabase.from("guest_submissions").select("id, notes")
          .eq("organization_id", SHOPIFY_ORG_ID).neq("id", sub.id)
          .or(`reference_raw.eq.${ref},ai_reference_raw.eq.${ref}`).limit(5)
        if ((dup ?? []).some((d) => d.notes !== notes)) tags.push("referencia-repetida")
      }
      const loc = parseLoc(notes)
      let newNote = o.note ?? ""
      if (loc && !newNote.includes("Ubicación del cliente")) {
        newNote = (newNote ? newNote + "\n" : "") +
          `Ubicación del cliente: https://maps.google.com/?q=${loc.lat},${loc.lng}`
        await gql(token, NOTE_UPDATE, { input: { id: orderGid, note: newNote } })
        if (!inHonduras(loc)) tags.push("ubicacion-revisar")
      }
      if (o.displayFinancialStatus === "PAID") tags.push("comprobante-en-pedido-pagado")
      await gql(token, TAGS_ADD, { id: orderGid, tags })
      return json({ ok: true, order: o.name, status: "pending", amountOk, tags })
    }

    if (sub.status === "confirmed") {
      if (!amountOk) {
        await gql(token, TAGS_ADD, { id: orderGid, tags: ["monto-no-coincide"] })
        return json({ ok: false, blocked: "monto no coincide; no se marco pagado", comprobante: sub.amount, pedido: total }, 409)
      }
      await gql(token, TAGS_REMOVE, { id: orderGid, tags: ["revisar-comprobante", "comprobante-rechazado", "monto-no-coincide"] })
      await gql(token, TAGS_ADD, { id: orderGid, tags: ["pago-validado"] })
      if (o.displayFinancialStatus !== "PAID") {
        const r = await gql(token, MARK_PAID, { id: orderGid })
        const errs = r.orderMarkAsPaid?.userErrors ?? []
        if (errs.length) return json({ ok: false, errors: errs }, 422)
      }
      return json({ ok: true, order: o.name, status: "confirmed" })
    }

    if (sub.status === "not_confirmed") {
      await gql(token, TAGS_REMOVE, { id: orderGid, tags: ["revisar-comprobante"] })
      await gql(token, TAGS_ADD, { id: orderGid, tags: ["comprobante-rechazado"] })
      return json({ ok: true, order: o.name, status: "not_confirmed" })
    }
    return json({ skipped: "estado sin accion" })
  } catch (e) {
    console.error("shopify-sync", e)
    return json({ ok: false, error: String((e as Error).message ?? e) }, 502)
  }
})
