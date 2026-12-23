import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

// Vista pública de una carpeta de "Mis pagos": quien recibe el enlace (la
// doctora, el arrendador) ve el avance y los comprobantes sin crear cuenta.
// Los comprobantes viven en un bucket privado: aquí se firman por 30 minutos.
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "content-type": "application/json" } })
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders })
  try {
    const { token } = await req.json()
    if (!token || typeof token !== "string" || !/^[a-f0-9]{16,64}$/.test(token)) return json({ error: "not_found" }, 404)

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)
    const { data: folder } = await admin
      .from("outgoing_folders")
      .select("id, name, payee_name, mode, installments, installment_amount, plan_total, currency, archived, organization_id, organizations(name)")
      .eq("share_token", token)
      .maybeSingle()
    if (!folder || folder.archived) return json({ error: "not_found" }, 404)

    const { data: payments } = await admin
      .from("outgoing_payments")
      .select("id, amount, currency, paid_on, reference, evidence_path")
      .eq("folder_id", folder.id)
      // Lo que quien recibe no reconoce, o lo descartado, no se muestra ni se suma.
      .or("link_status.is.null,link_status.not.in.(not_confirmed,discarded)")
      .order("paid_on", { ascending: true })
      .order("created_at", { ascending: true })

    const list = []
    for (const p of payments || []) {
      let url = null
      if (p.evidence_path) {
        const { data } = await admin.storage.from("evidence").createSignedUrl(p.evidence_path, 1800)
        url = data?.signedUrl || null
      }
      list.push({ id: p.id, amount: p.amount, currency: p.currency, paid_on: p.paid_on, reference: p.reference, evidence_url: url })
    }

    return json({
      folder: {
        name: folder.name,
        payee_name: folder.payee_name,
        mode: folder.mode,
        installments: folder.installments,
        installment_amount: folder.installment_amount,
        plan_total: folder.plan_total,
        currency: folder.currency,
        // deno-lint-ignore no-explicit-any
        payer_name: (folder as any).organizations?.name || null
      },
      payments: list
    })
  } catch (_err) {
    return json({ error: "server_error" }, 500)
  }
})
