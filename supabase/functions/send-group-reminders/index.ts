import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

// Recordatorios de cobro por correo (grupos con recordatorios activos).
// - POST con x-internal-secret: lo llama la tarea diaria (9:00 a. m. Honduras).
//   Body opcional: { dry: true } devuelve a quién se le enviaría, sin enviar.
// - GET ?unsub=<token>: la persona deja de recibir recordatorios.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY")
const INTERNAL_WEBHOOK_SECRET = Deno.env.get("INTERNAL_WEBHOOK_SECRET")
const APP_URL = "https://cotejo.net"
const FN_URL = `${SUPABASE_URL}/functions/v1/send-group-reminders`
const MAX_PER_RUN = 200

type Row = {
  member_id: string; group_id: string; email: string; display_name: string; group_name: string; org_name: string
  kind: "monthly" | "installments" | "once"; amount: number | null; installment_no: number | null; installments: number | null
  due_date: string; due_key: string; link_code: string; member_code: string; unsub_token: string; sends_before: number
  currency?: string | null
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]
const DAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"]

const esc = (s: string) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const money = (n: number | null, currency?: string | null) => n == null ? "" : `${currency === "USD" ? "US$" : "L"} ${Number(n).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`
const firstName = (s: string) => {
  const t = String(s || "").trim()
  // "Casa 4", "Apto 2B": se usa completo; un nombre de persona, solo el primero.
  if (/^(casa|apto|apartamento|local|lote|unidad|depto)\b/i.test(t) || /\d/.test(t)) return t
  return t.split(/\s+/)[0] || t
}

// Los nombres de grupo se guardan en mayúsculas: en el correo se leen en
// oración ("Cuota de mantenimiento"), que no suena a grito.
function nice(s: string) {
  const t = String(s || "").trim()
  if (/[a-záéíóúñ]/.test(t)) return t
  const low = t.toLowerCase()
  return low.charAt(0).toUpperCase() + low.slice(1)
}

function todayHN() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Tegucigalpa", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
  return p // YYYY-MM-DD
}
function parse(d: string) { return new Date(`${d}T12:00:00Z`) }
function longDate(d: string) { const x = parse(d); return `${DAYS[x.getUTCDay()]} ${x.getUTCDate()} de ${MONTHS[x.getUTCMonth()]}` }
function daysBetween(a: string, b: string) { return Math.round((parse(b).getTime() - parse(a).getTime()) / 86400000) }

function whenText(due: string, today: string) {
  const d = daysBetween(today, due)
  if (d === 0) return { short: "hoy", line: "vence hoy" }
  if (d === 1) return { short: "mañana", line: "vence mañana" }
  if (d > 1) return { short: `el ${longDate(due)}`, line: `vence el ${longDate(due)}` }
  return { short: `desde el ${longDate(due)}`, line: `venció el ${longDate(due)}` }
}

function compose(r: Row, today: string) {
  r = { ...r, group_name: nice(r.group_name), display_name: nice(r.display_name) }
  const name = firstName(r.display_name)
  const w = whenText(r.due_date, today)
  const v = (r.sends_before + r.member_id.charCodeAt(0)) % 4
  const amt = money(r.amount, r.currency)
  let subject = ""
  let lead = ""
  if (r.kind === "installments") {
    const k = r.installment_no!, n = r.installments!
    const done = k - 1
    subject = [
      `${name}, tu cuota ${k} de ${n} ${w.line}`,
      `Un recordatorio amable: cuota ${k} de ${n}`,
      `${name}, ¿nos ayudas con tu cuota ${k}?`,
      done > 0 ? `Ya llevas ${done} de ${n}: ¡falta poco!` : `${name}, tu primera cuota ${w.line}`,
    ][v]
    lead = done > 0
      ? `Ya llevas <b>${done} de ${n} pagos</b> de ${esc(r.group_name)}. ¡Vas muy bien! La cuota ${k}${amt ? ` de <b>${amt}</b>` : ""} ${w.line}.`
      : `Te recordamos la primera cuota de ${esc(r.group_name)}${amt ? `: <b>${amt}</b>` : ""}. ${w.line[0].toUpperCase()}${w.line.slice(1)}.`
  } else if (r.kind === "monthly") {
    const mes = MONTHS[parse(r.due_date).getUTCMonth()]
    subject = [
      `${name}, tu pago de ${mes} ${w.line}`,
      `Recordatorio amable: ${r.group_name} de ${mes}`,
      `${name}, ¿nos ayudas con el pago de ${mes}?`,
      `Tu pago de ${mes} está pendiente`,
    ][v]
    lead = `Te recordamos amablemente ${esc(r.group_name)} de ${mes}${amt ? `: <b>${amt}</b>` : ""}. ${w.line[0].toUpperCase()}${w.line.slice(1)}.`
  } else {
    subject = [
      `${name}, tu pago ${w.line}`,
      `Recordatorio amable: ${r.group_name}`,
      `${name}, ¿nos ayudas con tu pago?`,
      `Tu pago de ${r.group_name} está pendiente`,
    ][v]
    lead = `Te recordamos amablemente ${esc(r.group_name)}${amt ? `: <b>${amt}</b>` : ""}. ${w.line[0].toUpperCase()}${w.line.slice(1)}.`
  }
  const greet = ["Hola", "¡Hola", "Hola", "Buen día"][v]
  const link = `${APP_URL}/g/${encodeURIComponent(r.link_code)}/${encodeURIComponent(r.member_code)}`
  const unsub = `${FN_URL}?unsub=${r.unsub_token}`

  let bar = ""
  if (r.kind === "installments" && r.installments) {
    const cells = Array.from({ length: r.installments }, (_, i) => {
      const color = i < r.installment_no! - 1 ? "#306950" : i === r.installment_no! - 1 ? "#E3A72F" : "#E3E7E2"
      return `<td style="padding:0 2px;"><div style="height:6px;border-radius:6px;background:${color};font-size:0;line-height:0;">&nbsp;</div></td>`
    }).join("")
    bar = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 4px;"><tr>${cells}</tr></table>`
  }

  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#F6F6F4;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#14231C;">
<div style="display:none;max-height:0;overflow:hidden;">${esc(r.org_name)} · ${esc(r.group_name)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F6F4;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #E6E8E4;border-radius:16px;">
<tr><td style="padding:22px 26px 6px;font-size:13px;color:#5B6761;">${esc(r.org_name)}</td></tr>
<tr><td style="padding:6px 26px 0;font-size:16px;line-height:1.55;">
<p style="margin:0 0 12px;">${greet}, ${esc(name)} 👋</p>
<p style="margin:0;">${lead}</p>${bar}
</td></tr>
<tr><td style="padding:20px 26px 6px;"><a href="${link}" style="display:block;text-align:center;background:#306950;color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;padding:14px 18px;border-radius:12px;">Subir mi comprobante</a></td></tr>
<tr><td style="padding:10px 26px 22px;font-size:14px;color:#5B6761;">Si ya pagaste, ignora este mensaje 🙂</td></tr>
</table>
<p style="max-width:520px;margin:14px auto 0;font-size:12px;line-height:1.5;color:#7B857F;text-align:center;">Te escribimos de parte de ${esc(r.org_name)} a través de Cotejo.<br><a href="${unsub}" style="color:#7B857F;">No quiero recibir más recordatorios</a></p>
</td></tr></table></body></html>`

  const text = `${greet}, ${name}\n\n${lead.replace(/<[^>]+>/g, "")}\n\nSube tu comprobante aquí: ${link}\n\nSi ya pagaste, ignora este mensaje.\n\n— ${r.org_name} (vía Cotejo)\nNo quiero recibir más recordatorios: ${unsub}`
  return { subject, html, text, unsub }
}

function page(title: string, body: string) {
  return new Response(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;background:#F6F6F4;color:#14231C;display:flex;min-height:100vh;align-items:center;justify-content:center;">
<div style="max-width:420px;margin:24px;background:#fff;border:1px solid #E6E8E4;border-radius:16px;padding:28px;text-align:center;">
<div style="font-weight:800;color:#173D2E;font-size:20px;margin-bottom:12px;">Cotejo</div><h1 style="font-size:20px;margin:0 0 8px;">${esc(title)}</h1><p style="margin:0;color:#5B6761;line-height:1.5;">${esc(body)}</p></div></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } })
}

Deno.serve(async (req) => {
  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  const url = new URL(req.url)

  // Baja de recordatorios (enlace del correo y cabecera List-Unsubscribe).
  const unsub = url.searchParams.get("unsub")
  if (unsub) {
    if (!/^[0-9a-f-]{36}$/i.test(unsub)) return page("Enlace no válido", "Revisa que el enlace esté completo.")
    const { data, error } = await admin.rpc("unsubscribe_group_reminders", { p_token: unsub })
    if (error || !data) return page("Enlace no válido", "No encontramos este enlace.")
    return page("Listo", "Ya no recibirás recordatorios de cobro por correo.")
  }

  if (req.method !== "POST") return new Response("Not found", { status: 404 })
  if (!INTERNAL_WEBHOOK_SECRET || req.headers.get("x-internal-secret") !== INTERNAL_WEBHOOK_SECRET) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })
  }
  let body: { dry?: boolean; today?: string; sample?: boolean } = {}
  try { body = await req.json() } catch { /* vacío */ }
  const today = body.today && /^\d{4}-\d{2}-\d{2}$/.test(body.today) ? body.today : todayHN()

  const { data, error } = await admin.rpc("group_reminders_due", { p_today: today })
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 })
  const rows = (data || []) as Row[]

  if (body.dry) {
    return Response.json({ today, count: rows.length, items: rows.slice(0, 20).map((r) => ({ group: r.group_name, kind: r.kind, due: r.due_date, key: r.due_key, subject: compose(r, today).subject })), sample: body.sample && rows[0] ? compose(rows[0], today).html : undefined })
  }
  if (!RESEND_API_KEY) return new Response(JSON.stringify({ error: "RESEND_API_KEY no configurado" }), { status: 500 })

  let sent = 0, failed = 0
  for (const r of rows.slice(0, MAX_PER_RUN)) {
    const m = compose(r, today)
    const fromName = String(r.org_name || "Cotejo").replace(/[<>"\r\n]/g, "").slice(0, 60)
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: `${fromName} vía Cotejo <notificaciones@cotejo.net>`,
          to: [r.email],
          subject: m.subject,
          html: m.html,
          text: m.text,
          headers: { "List-Unsubscribe": `<${m.unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        }),
      })
      if (res.ok) {
        sent++
        await admin.rpc("log_group_reminder", { p_member_id: r.member_id, p_group_id: r.group_id, p_due_key: r.due_key, p_sent_on: today })
      } else {
        failed++
        console.error("Resend", res.status, (await res.text()).slice(0, 300))
      }
    } catch (e) {
      failed++
      console.error("Resend error", String(e))
    }
    await new Promise((ok) => setTimeout(ok, 550))
  }
  return Response.json({ today, due: rows.length, sent, failed })
})
