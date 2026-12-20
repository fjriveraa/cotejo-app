import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

// Pagos conectados: copia la imagen del comprobante a la cuenta del otro lado,
// para que cada quien la vea desde su propio espacio privado.
// La llama la base de datos (request_link_evidence) con x-internal-secret.
//   to_payee: de Mis pagos (bucket evidence) al cobro (bucket guest-evidence)
//   to_payer: del cobro (guest-evidence) a Mis pagos (evidence)
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const INTERNAL_WEBHOOK_SECRET = Deno.env.get("INTERNAL_WEBHOOK_SECRET")

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

function ext(path: string) {
  const e = (path.split(".").pop() || "jpg").toLowerCase()
  return /^[a-z0-9]{2,5}$/.test(e) ? e : "jpg"
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405)
  if (!INTERNAL_WEBHOOK_SECRET || req.headers.get("x-internal-secret") !== INTERNAL_WEBHOOK_SECRET) {
    return json({ error: "unauthorized" }, 401)
  }
  try {
    const { direction, id } = await req.json()
    if (!UUID.test(String(id || ""))) return json({ error: "bad_id" }, 400)
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

    if (direction === "to_payee") {
      const { data: g } = await admin.from("guest_submissions")
        .select("id, organization_id, outgoing_payment_id, evidence_path").eq("id", id).maybeSingle()
      if (!g?.outgoing_payment_id) return json({ skipped: "no_link" })
      const { data: p } = await admin.from("outgoing_payments")
        .select("evidence_path").eq("id", g.outgoing_payment_id).maybeSingle()
      if (!p?.evidence_path) return json({ skipped: "no_file" })
      const dest = `${g.organization_id}/link-${g.id}-${Date.now()}.${ext(p.evidence_path)}`
      const { error } = await admin.storage.from("evidence").copy(p.evidence_path, dest, { destinationBucket: "guest-evidence" })
      if (error) return json({ error: "copy_failed", detail: error.message }, 500)
      const old = g.evidence_path
      await admin.from("guest_submissions").update({ evidence_path: dest, entry_method: "comprobante" }).eq("id", g.id)
      if (old && old.includes("/link-")) await admin.storage.from("guest-evidence").remove([old])
      return json({ ok: true })
    }

    if (direction === "to_payer") {
      const { data: p } = await admin.from("outgoing_payments")
        .select("id, organization_id, guest_submission_id, evidence_path").eq("id", id).maybeSingle()
      if (!p?.guest_submission_id || p.evidence_path) return json({ skipped: "no_link_or_has_file" })
      const { data: g } = await admin.from("guest_submissions")
        .select("evidence_path").eq("id", p.guest_submission_id).maybeSingle()
      if (!g?.evidence_path) return json({ skipped: "no_file" })
      const dest = `${p.organization_id}/out/link-${p.id}.${ext(g.evidence_path)}`
      const { error } = await admin.storage.from("guest-evidence").copy(g.evidence_path, dest, { destinationBucket: "evidence" })
      if (error) return json({ error: "copy_failed", detail: error.message }, 500)
      await admin.from("outgoing_payments").update({ evidence_path: dest }).eq("id", p.id)
      return json({ ok: true })
    }

    return json({ error: "bad_direction" }, 400)
  } catch (_err) {
    return json({ error: "server_error" }, 500)
  }
})
