import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"
import webpush from "npm:web-push@3.6.7"
import { SignJWT, importPKCS8 } from "npm:jose@5"

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
const INTERNAL_WEBHOOK_SECRET = Deno.env.get("INTERNAL_WEBHOOK_SECRET")
const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY")
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:notificaciones@cotejo.net"

// Push nativo (iOS/APNs) -- independiente de Web Push, se manda además,
// nunca en su lugar. Mientras estas variables no estén configuradas en
// Supabase (el usuario todavía no genera la key de Apple Developer), esta
// parte simplemente no hace nada -- no rompe el envío de Web Push que ya
// funciona.
const APNS_KEY_ID = Deno.env.get("APNS_KEY_ID")
const APNS_TEAM_ID = Deno.env.get("APNS_TEAM_ID")
const APNS_BUNDLE_ID = Deno.env.get("APNS_BUNDLE_ID") ?? "net.cotejo.app"
const APNS_PRIVATE_KEY = Deno.env.get("APNS_PRIVATE_KEY") // contenido del .p8, con los -----BEGIN/END-----
const APNS_USE_SANDBOX = Deno.env.get("APNS_USE_SANDBOX") === "true"
const APNS_HOST = APNS_USE_SANDBOX ? "api.sandbox.push.apple.com" : "api.push.apple.com"
const apnsConfigured = Boolean(APNS_KEY_ID && APNS_TEAM_ID && APNS_PRIVATE_KEY)

// Espejo de TYPE_ROUTE en NotificationBell.jsx / send-notification-email --
// a qué pantalla debería llevar un tap sobre la notificación push.
const TYPE_ROUTE: Record<string, string> = {
  payment_pending: "/cola",
  payment_confirmed: "/registrar",
  confirmation_reversed: "/cola",
  risk_flag: "/cola",
  guest_submission: "/comprobantes-invitados",
  attendance_reminder: "/mi-asistencia",
}

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
}

// El token de proveedor de APNs (JWT firmado con ES256) es válido hasta una
// hora -- Apple pide no generar uno nuevo en cada request. Se cachea en
// memoria del proceso; como las funciones de Supabase pueden quedar "tibias"
// entre invocaciones, esto evita firmar de más sin complicarse con un
// almacén externo.
let cachedApnsJwt: { token: string; expiresAt: number } | null = null

async function getApnsJwt(): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  if (cachedApnsJwt && cachedApnsJwt.expiresAt > now + 60) {
    return cachedApnsJwt.token
  }
  const key = await importPKCS8(APNS_PRIVATE_KEY!, "ES256")
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: APNS_KEY_ID })
    .setIssuedAt(now)
    .setIssuer(APNS_TEAM_ID!)
    .sign(key)
  cachedApnsJwt = { token, expiresAt: now + 1800 }
  return token
}

async function sendApplePush(deviceToken: string, title: string, body: string, url: string) {
  const jwt = await getApnsJwt()
  const payload = {
    aps: {
      alert: { title, body },
      sound: "default"
    },
    url
  }
  const resp = await fetch(`https://${APNS_HOST}/3/device/${deviceToken}`, {
    method: "POST",
    headers: {
      authorization: `bearer ${jwt}`,
      "apns-topic": APNS_BUNDLE_ID,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json"
    },
    body: JSON.stringify(payload)
  })
  if (resp.ok) return { ok: true }
  let reason = ""
  try {
    const errBody = await resp.json()
    reason = errBody?.reason || ""
  } catch {
    // sin body legible -- se reporta solo el status
  }
  return { ok: false, status: resp.status, reason }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 })
  }

  if (!INTERNAL_WEBHOOK_SECRET || req.headers.get("x-internal-secret") !== INTERNAL_WEBHOOK_SECRET) {
    return new Response(JSON.stringify({ error: "No autorizado" }), { status: 401 })
  }

  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    console.error("Llaves VAPID no configuradas")
    return new Response(JSON.stringify({ error: "VAPID no configurado" }), { status: 500 })
  }

  let notificationId: string | null = null
  try {
    const payload = await req.json()
    notificationId = payload?.notification_id ?? null
  } catch {
    return new Response(JSON.stringify({ error: "Body inválido" }), { status: 400 })
  }

  if (!notificationId) {
    return new Response(JSON.stringify({ error: "notification_id requerido" }), { status: 400 })
  }

  const supabase = createClient(SUPABASE_URL!, SERVICE_ROLE_KEY!)

  const { data: notification, error: notifError } = await supabase
    .from("notifications")
    .select("id, membership_id, type, title, body")
    .eq("id", notificationId)
    .single()

  if (notifError || !notification) {
    console.error("Notificación no encontrada", notifError)
    return new Response(JSON.stringify({ error: "Notificación no encontrada" }), { status: 404 })
  }

  const { data: membership } = await supabase
    .from("memberships")
    .select("user_id")
    .eq("id", notification.membership_id)
    .single()

  if (!membership?.user_id) {
    return new Response(JSON.stringify({ error: "Membresía sin usuario" }), { status: 404 })
  }

  const targetUrl = TYPE_ROUTE[notification.type] ?? "/cola"

  const [{ data: subscriptions, error: subError }, { data: deviceTokens, error: tokenError }] = await Promise.all([
    supabase.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("user_id", membership.user_id),
    supabase.from("push_device_tokens").select("id, platform, token").eq("user_id", membership.user_id)
  ])

  if (subError) {
    console.error("Error cargando suscripciones", subError)
    return new Response(JSON.stringify({ error: "Error cargando suscripciones" }), { status: 500 })
  }
  if (tokenError) {
    console.error("Error cargando device tokens", tokenError)
  }

  let sentWeb = 0
  if (subscriptions && subscriptions.length > 0) {
    const webPayload = JSON.stringify({
      title: notification.title,
      body: notification.body ?? "",
      url: targetUrl,
    })
    await Promise.all(
      subscriptions.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            webPayload
          )
          sentWeb += 1
        } catch (err) {
          const statusCode = err?.statusCode
          // 404/410 = el navegador invalidó esta suscripción (desinstaló la
          // app, borró datos del sitio, etc.) -- limpiarla evita reintentar
          // para siempre contra un endpoint muerto.
          if (statusCode === 404 || statusCode === 410) {
            await supabase.from("push_subscriptions").delete().eq("id", sub.id)
          } else {
            console.error("Error enviando push web", statusCode, err?.body || err)
          }
        }
      })
    )
  }

  let sentNative = 0
  if (apnsConfigured && deviceTokens && deviceTokens.length > 0) {
    await Promise.all(
      deviceTokens
        .filter((d) => d.platform === "ios")
        .map(async (device) => {
          try {
            const result = await sendApplePush(device.token, notification.title, notification.body ?? "", targetUrl)
            if (result.ok) {
              sentNative += 1
            } else if (result.reason === "BadDeviceToken" || result.reason === "Unregistered" || result.reason === "DeviceTokenNotForTopic") {
              // Apple ya no reconoce este token (la persona desinstaló la app,
              // reinstaló, o el token venía de otro entorno/app) -- limpiarlo
              // evita reintentar para siempre contra un token muerto.
              await supabase.from("push_device_tokens").delete().eq("id", device.id)
            } else {
              console.error("Error enviando push nativo (APNs)", result.status, result.reason)
            }
          } catch (err) {
            console.error("Error enviando push nativo (APNs)", err)
          }
        })
    )
  }

  return new Response(JSON.stringify({ sent: sentWeb, sent_native: sentNative }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })
})
