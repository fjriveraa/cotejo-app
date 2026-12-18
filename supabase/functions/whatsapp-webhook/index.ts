import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
const WHATSAPP_VERIFY_TOKEN = Deno.env.get("WHATSAPP_VERIFY_TOKEN")
const WHATSAPP_ACCESS_TOKEN = Deno.env.get("WHATSAPP_ACCESS_TOKEN")
const WHATSAPP_APP_SECRET = Deno.env.get("WHATSAPP_APP_SECRET") // opcional: si está, se valida la firma del webhook
const GRAPH_VERSION = "v21.0"
const SESSION_TTL_MINUTES = 30

// Piloto de WhatsApp para "Comprobantes de invitados": UN solo número de
// WhatsApp Business de Cotejo, compartido por todas las empresas clientes
// (en vez de que cada una tenga que crear su propia cuenta de Meta). Cada
// empresa tiene un código corto (organizations.whatsapp_code); quien manda
// el comprobante primero manda ese código como texto (o llega precargado si
// abre un enlace wa.me con el texto ya puesto, igual que el QR/link web de
// hoy), y eso abre una "sesión" de unos minutos para ese número de teléfono
// -- cualquier foto que mande dentro de esa ventana se registra en la
// empresa correcta sin tener que repetir el código en cada mensaje.
//
// Si una empresa concreta llega a tener su PROPIO número dedicado (tabla
// whatsapp_numbers), ese camino tiene prioridad y no necesita código --
// pero el caso normal es el número compartido de arriba.
//
// v1 a propósito NO contesta automáticamente por WhatsApp todavía (fase 2) --
// solo registra el comprobante para que la contadora lo revise en la cola,
// igual que los que llegan por el link, reutilizando la misma función de
// lectura con IA (analyze-guest-evidence) y el mismo RPC de inserción
// (submit_guest_payment) que ya usa el formulario web, para no duplicar esa
// lógica en dos lugares.

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let result = 0
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return result === 0
}

async function verifySignature(rawBody: string, signatureHeader: string | null): Promise<boolean> {
  // Sin app secret no hay forma de saber que el mensaje viene de Meta: se
  // rechaza. Antes se aceptaba, y cualquiera podía enviar mensajes falsos.
  if (!WHATSAPP_APP_SECRET) return false
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false
  const expectedHex = signatureHeader.slice("sha256=".length)
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(WHATSAPP_APP_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )
  const sigBuffer = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody))
  const gotHex = Array.from(new Uint8Array(sigBuffer)).map((b) => b.toString(16).padStart(2, "0")).join("")
  return timingSafeEqual(gotHex, expectedHex)
}

async function sha256Hex(buffer: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer)
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("")
}

function extFromMime(mime: string) {
  if (mime === "image/png") return "png"
  if (mime === "image/webp") return "webp"
  if (mime === "application/pdf") return "pdf"
  return "jpg"
}

async function downloadWhatsappMedia(mediaId: string) {
  const metaResp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
    headers: { Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}` }
  })
  if (!metaResp.ok) throw new Error(`No se pudo obtener metadata del medio (${metaResp.status})`)
  const meta = await metaResp.json()
  const fileResp = await fetch(meta.url, { headers: { Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}` } })
  if (!fileResp.ok) throw new Error(`No se pudo descargar el archivo de WhatsApp (${fileResp.status})`)
  const arrayBuffer = await fileResp.arrayBuffer()
  const mimeType = meta.mime_type || fileResp.headers.get("content-type") || "image/jpeg"
  return { arrayBuffer, mimeType }
}

// Busca a qué empresa pertenece este número de teléfono en este momento:
// 1) si el mensaje llegó a un número DEDICADO de una empresa (whatsapp_numbers), esa gana siempre.
// 2) si no, se busca una sesión activa (código mandado hace menos de SESSION_TTL_MINUTES) para ese remitente.
async function resolveOrganization(adminClient: ReturnType<typeof createClient>, phoneNumberId: string | undefined, fromNumber: string) {
  if (phoneNumberId) {
    const { data: dedicated } = await adminClient
      .from("whatsapp_numbers")
      .select("organization_id")
      .eq("phone_number_id", phoneNumberId)
      .maybeSingle()
    if (dedicated) return dedicated.organization_id as string
  }

  const cutoff = new Date(Date.now() - SESSION_TTL_MINUTES * 60 * 1000).toISOString()
  const { data: session } = await adminClient
    .from("whatsapp_sessions")
    .select("organization_id, updated_at")
    .eq("from_number", fromNumber)
    .maybeSingle()

  if (session && session.updated_at >= cutoff) return session.organization_id as string
  return null
}

async function tryStartSessionFromCode(adminClient: ReturnType<typeof createClient>, fromNumber: string, text: string) {
  const code = text.trim().toUpperCase()
  if (!code) return false
  const { data: org } = await adminClient
    .from("organizations")
    .select("id")
    .eq("whatsapp_code", code)
    .eq("status", "active")
    .maybeSingle()
  if (!org) return false

  await adminClient
    .from("whatsapp_sessions")
    .upsert({ from_number: fromNumber, organization_id: org.id, updated_at: new Date().toISOString() })
  return true
}

async function processImageMessage(adminClient: ReturnType<typeof createClient>, organizationId: string, fromNumber: string, mediaId: string) {
  const { arrayBuffer, mimeType } = await downloadWhatsappMedia(mediaId)
  const fileHash = await sha256Hex(arrayBuffer)
  const ext = extFromMime(mimeType)
  const path = `${organizationId}/whatsapp-${crypto.randomUUID()}.${ext}`

  const { error: uploadErr } = await adminClient.storage
    .from("guest-evidence")
    .upload(path, new Blob([arrayBuffer], { type: mimeType }), { contentType: mimeType })
  if (uploadErr) throw new Error(`No se pudo guardar el archivo: ${uploadErr.message}`)

  // Nota: a diferencia del formulario web, aquí no se calcula el hash
  // perceptual (dHash) -- requiere decodificar píxeles de la imagen, algo
  // que el navegador hace gratis con <canvas> pero que en este entorno
  // (sin DOM) no vale la pena replicar todavía. La protección contra
  // duplicados exactos (mismo archivo re-enviado) sigue funcionando por el
  // hash SHA-256; solo se pierde la detección de "imagen muy parecida pero
  // no idéntica" para este canal, por ahora.
  let extraction: Record<string, unknown> | null = null
  if (mimeType !== "application/pdf") {
    try {
      const analyzeResp = await fetch(`${SUPABASE_URL}/functions/v1/analyze-guest-evidence`, {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${SERVICE_ROLE_KEY}` },
        body: JSON.stringify({ path, organization_id: organizationId })
      })
      const analyzeJson = await analyzeResp.json()
      extraction = analyzeJson?.extraction ?? null
    } catch (err) {
      console.error("No se pudo analizar el comprobante de WhatsApp con IA:", err)
    }
  }

  const { data: submitData, error: submitErr } = await adminClient.rpc("submit_guest_payment", {
    p_organization_id: organizationId,
    p_submitter_contact: fromNumber,
    p_amount: extraction?.amount ?? null,
    p_currency: extraction?.currency ?? "HNL",
    p_reference_raw: extraction?.reference_raw ?? null,
    p_transaction_date: /^\d{4}-\d{2}-\d{2}$/.test(String(extraction?.transaction_date || "")) ? extraction?.transaction_date : null,
    p_origin_bank: extraction?.origin_bank ?? null,
    p_origin_account_holder: extraction?.origin_account_holder ?? null,
    p_origin_account_number: extraction?.origin_account_number ?? null,
    p_evidence_path: path,
    p_file_hash: fileHash,
    p_is_in_person: false,
    p_detected_bank: extraction?.bank ?? null,
    p_detected_account_last4: extraction?.account_last4 ?? null,
    p_ai_amount: extraction?.amount ?? null,
    p_ai_currency: extraction?.currency ?? null,
    p_ai_reference_raw: extraction?.reference_raw ?? null,
    p_ai_transaction_date: /^\d{4}-\d{2}-\d{2}$/.test(String(extraction?.transaction_date || "")) ? extraction?.transaction_date : null,
    p_ai_confidence: extraction?.confidence ?? null
  })
  if (submitErr) throw new Error(`No se pudo registrar el comprobante: ${submitErr.message}`)

  if (submitData?.submission_id) {
    await adminClient
      .from("guest_submissions")
      .update({ channel: "whatsapp", whatsapp_from: fromNumber })
      .eq("id", submitData.submission_id)
  }

  // TODO (fase 2): contestar por WhatsApp confirmando que se recibió el
  // comprobante (y, cuando la contadora lo confirme/rechace, avisar por acá
  // en vez de que la persona tenga que revisar un link).
}

Deno.serve(async (req) => {
  const url = new URL(req.url)

  // Meta llama esto UNA vez al configurar el webhook, para confirmar que el
  // endpoint es tuyo -- responde el "challenge" tal cual si el token coincide.
  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode")
    const token = url.searchParams.get("hub.verify_token")
    const challenge = url.searchParams.get("hub.challenge")
    if (mode === "subscribe" && WHATSAPP_VERIFY_TOKEN && token === WHATSAPP_VERIFY_TOKEN) {
      return new Response(challenge ?? "", { status: 200 })
    }
    return new Response("Forbidden", { status: 403 })
  }

  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 })
  }

  const rawBody = await req.text()

  const validSignature = await verifySignature(rawBody, req.headers.get("x-hub-signature-256"))
  if (!validSignature) {
    console.error("Firma de webhook de WhatsApp inválida -- solicitud ignorada")
    return new Response("Forbidden", { status: 403 })
  }

  // Meta espera un 200 rápido; cualquier trabajo pesado no debe bloquear la
  // respuesta ni hacer que Meta reintente de más.
  let payload: any
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return new Response("ok", { status: 200 })
  }

  if (!SERVICE_ROLE_KEY || !SUPABASE_URL) {
    console.error("Faltan credenciales de Supabase para procesar el webhook")
    return new Response("ok", { status: 200 })
  }

  const adminClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

  try {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value ?? {}
        const phoneNumberId = value.metadata?.phone_number_id
        const messages = value.messages ?? []
        if (messages.length === 0) continue

        for (const message of messages) {
          const fromNumber = message.from ?? "desconocido"
          try {
            if (message.type === "text" && message.text?.body) {
              // Un mensaje de puro texto se interpreta como intento de código de
              // empresa -- si coincide, abre sesión; si no, se ignora en
              // silencio (podría ser cualquier otra cosa que alguien escriba).
              await tryStartSessionFromCode(adminClient, fromNumber, message.text.body)
              continue
            }

            if (message.type !== "image" && message.type !== "document") continue
            const mediaId = message.image?.id || message.document?.id
            if (!mediaId) continue

            const organizationId = await resolveOrganization(adminClient, phoneNumberId, fromNumber)
            if (!organizationId) {
              console.error(`Foto de WhatsApp sin empresa identificada (from=${fromNumber}) -- falta el código o expiró la sesión`)
              continue
            }

            await processImageMessage(adminClient, organizationId, fromNumber, mediaId)
          } catch (err) {
            console.error("Error procesando mensaje de WhatsApp:", err)
          }
        }
      }
    }
  } catch (err) {
    console.error("whatsapp-webhook error:", err)
  }

  // Siempre 200 -- si Meta recibe un error, reintenta el mismo webhook varias
  // veces, lo que duplicaría el procesamiento del mismo mensaje.
  return new Response("ok", { status: 200 })
})
