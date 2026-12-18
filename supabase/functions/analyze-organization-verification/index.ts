import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY")
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
const ANTHROPIC_MODEL = "claude-haiku-4-5-20251001"

function mimeFromPath(path) {
  const ext = path.split(".").pop()?.toLowerCase()
  if (ext === "png") return "image/png"
  if (ext === "webp") return "image/webp"
  if (ext === "gif") return "image/gif"
  if (ext === "pdf") return "application/pdf"
  return "image/jpeg"
}

function arrayBufferToBase64(buffer) {
  let binary = ""
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

// El pedido explícito del dueño de Cotejo fue que la identificación y el
// documento legal (escritura/RTN/constancia) queden "amarrados" entre sí: no
// basta con que cada uno por separado se parezca al nombre de la empresa --
// si hay dos documentos, el nombre de la cédula debe ser la misma persona que
// aparece como dueña/representante en el documento legal. Solo cuando esa
// cadena completa cierra (identidad -> documento legal -> nombre de empresa)
// se considera un "match" apto para aprobar sin revisión humana.
function buildPrompt(orgName, rtn, orgType, hasLegalDoc, hasIdDoc) {
  const esAutonomo = orgType === "autonomo"

  let cadenaEsperada
  if (esAutonomo) {
    cadenaEsperada = hasLegalDoc
      ? `Esta es una cuenta de comerciante individual (autónomo). El nombre de la cédula (id_doc.full_name) debe ser la misma persona que "${orgName}" (el nombre con el que se registró), Y el nombre en la constancia/documento legal (legal_doc.business_name u owner_name) también debe ser esa misma persona. Las tres cosas -- cédula, documento legal y nombre registrado -- deben apuntar a la misma persona.`
      : `Esta es una cuenta de comerciante individual (autónomo), y solo se subió la cédula (sin documento legal). El nombre en la cédula (id_doc.full_name) debe ser razonablemente la misma persona que "${orgName}" (el nombre con el que se registró).`
  } else {
    cadenaEsperada = hasLegalDoc && hasIdDoc
      ? `Esta es una empresa. El nombre de la empresa en la escritura/documento legal (legal_doc.business_name) debe coincidir con "${orgName}"${rtn ? `, y su RTN debe coincidir con "${rtn}"` : ""}. ADEMÁS, la persona de la cédula (id_doc.full_name) debe ser la misma persona que aparece como dueña, socia o representante legal en ese documento (legal_doc.owner_name) -- es decir, quien sube la cédula debe ser quien la escritura dice que puede representar a la empresa, no una persona cualquiera. Si la cédula es de alguien que no aparece vinculado a la empresa en el documento legal, esto NO es un match aunque el nombre de la empresa sí coincida.`
      : hasLegalDoc
        ? `Esta es una empresa y solo se subió la escritura/documento legal (sin cédula). El nombre de la empresa ahí debe coincidir con "${orgName}"${rtn ? `, y su RTN debe coincidir con "${rtn}"` : ""}. Como no hay cédula para cruzar la identidad de quien la sube, el veredicto máximo posible aquí es "unclear" -- nunca "match" -- porque falta confirmar que quien envía esto es la persona vinculada a la empresa.`
        : `Esta es una empresa y solo se subió una cédula (sin escritura/documento legal). No hay forma de confirmar que esta persona está vinculada a "${orgName}" sin el documento legal, así que el veredicto máximo posible aquí es "unclear" -- nunca "match".`
  }

  return `Eres un asistente que ayuda a revisar solicitudes de verificación de empresas en Cotejo, una app hondureña/centroamericana de conciliación de pagos. Vas a ver una o dos imágenes: puede ser una escritura pública / constancia de comerciante individual, y/o una identificación personal (cédula).

La cuenta que se está intentando verificar se registró con este nombre: "${orgName}"${rtn ? ` y este RTN: "${rtn}"` : " (no se ingresó ningún RTN)"}.

${cadenaEsperada}

Tu trabajo es leer lo que dicen los documentos y decir si esa cadena completa (identidad + documento legal + nombre registrado) cierra correctamente -- no estás confirmando la identidad legal de nadie con certeza absoluta, solo dando una primera lectura para ayudar a quien revisa manualmente, pero solo debes dar "match" cuando de verdad todo amarra.

Responde ÚNICAMENTE con un objeto JSON válido, sin texto antes ni después, con esta forma exacta:
{
  "legal_doc": { "business_name": string o null, "rtn": string o null, "owner_name": string o null, "doc_type": string o null },
  "id_doc": { "full_name": string o null, "id_number": string o null },
  "identity_linked": true o false o null,
  "verdict": "match" o "mismatch" o "unclear",
  "confidence": number entre 0 y 1,
  "reasoning": string breve en español explicando tu veredicto
}

Reglas:
- "legal_doc.business_name" es el nombre de la empresa o del comerciante individual tal como aparece en la escritura/constancia, si esa imagen está presente. Si no hay ese documento, usa null.
- "legal_doc.owner_name" es el nombre de la persona que aparece como dueña, socia o representante legal en ese documento, si se puede leer. Si no hay ese documento o no se ve, usa null.
- "legal_doc.rtn" es el RTN que aparece en ese documento, si se ve. Si no aparece o no hay documento, usa null.
- "id_doc.full_name" y "id_doc.id_number" son de la cédula/identificación, si esa imagen está presente. Si no hay ese documento, usa null en ambos.
- "identity_linked": true si confirmaste que la persona de la cédula es la misma que aparece vinculada al documento legal (o al nombre registrado, en el caso de autónomo); false si claramente NO es la misma persona; null si no se puede evaluar (falta alguno de los documentos).
- "verdict":
  - "match" solo si toda la cadena descrita arriba cierra correctamente, con pequeñas diferencias de mayúsculas, acentos o "S. de R.L." que no cuentan como discrepancia.
  - "mismatch" si el nombre, el RTN, o la identidad claramente NO corresponden a lo registrado (parece ser de otra empresa o persona distinta, o una cédula que no está vinculada a la empresa).
  - "unclear" si la imagen está borrosa, incompleta, es un PDF que no pudiste leer, falta un documento necesario para cerrar la cadena, o no estás segura.
- "confidence" refleja qué tan segura estás de tu veredicto, no qué tan buena es la cuenta. Si todo es claro y cierra, usa confianza alta (0.85+). Si algo no cuadra o falta info, usa confianza baja.
- Nunca inventes datos que no puedas leer. Si un campo no se ve, usa null.`
}

Deno.serve(async (req) => {
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
  }

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders })
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "content-type": "application/json" }
    })
  }

  if (!ANTHROPIC_API_KEY) {
    return new Response(JSON.stringify({ error: "ANTHROPIC_API_KEY no está configurado en este proyecto." }), {
      status: 500,
      headers: { ...corsHeaders, "content-type": "application/json" }
    })
  }

  try {
    const authHeader = req.headers.get("Authorization") ?? ""
    const { organization_id, org_name, org_type, rtn, legal_doc_path, id_doc_path } = await req.json()

    if (!organization_id || typeof organization_id !== "string" || !org_name) {
      return new Response(JSON.stringify({ error: "Faltan parámetros" }), {
        status: 400,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    if (!legal_doc_path && !id_doc_path) {
      return new Response(JSON.stringify({ error: "No hay ningún documento para analizar" }), {
        status: 400,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const callerClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      global: { headers: { Authorization: authHeader } }
    })
    const { data: userData, error: userErr } = await callerClient.auth.getUser()
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: "No autorizado" }), {
        status: 401,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const { data: membership } = await callerClient
      .from("memberships")
      .select("id, role")
      .eq("user_id", userData.user.id)
      .eq("organization_id", organization_id)
      .eq("status", "active")
      .maybeSingle()

    if (!membership || membership.role !== "propietario") {
      return new Response(JSON.stringify({ error: "No tienes acceso a esta organización" }), {
        status: 403,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const adminClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

    const imagesByKind = {}
    let anyPdfSkipped = false

    for (const [kind, path] of [["legal", legal_doc_path], ["id", id_doc_path]]) {
      if (!path) continue
      const mediaType = mimeFromPath(path)
      if (mediaType === "application/pdf") {
        anyPdfSkipped = true
        continue
      }
      const { data: fileData, error: fileErr } = await adminClient.storage.from("verification-docs").download(path)
      if (fileErr || !fileData) continue
      const arrayBuffer = await fileData.arrayBuffer()
      const base64 = arrayBufferToBase64(arrayBuffer)
      imagesByKind[kind] = { type: "image", source: { type: "base64", media_type: mediaType, data: base64 } }
    }

    const imageBlocks = Object.values(imagesByKind)

    if (imageBlocks.length === 0) {
      return new Response(JSON.stringify({
        result: {
          legal_doc: { business_name: null, rtn: null, owner_name: null, doc_type: null },
          id_doc: { full_name: null, id_number: null },
          identity_linked: null,
          verdict: "unclear",
          confidence: 0,
          reasoning: anyPdfSkipped
            ? "Los documentos son PDF; por ahora la IA solo puede leer imágenes, así que esto necesita revisión manual."
            : "No se pudo leer ningún documento."
        }
      }), { headers: { ...corsHeaders, "content-type": "application/json" } })
    }

    const prompt = buildPrompt(
      org_name,
      rtn || null,
      org_type === "autonomo" ? "autonomo" : "empresa",
      Boolean(imagesByKind.legal),
      Boolean(imagesByKind.id)
    )

    const aiResp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 1024,
        messages: [
          {
            role: "user",
            content: [...imageBlocks, { type: "text", text: prompt }]
          }
        ]
      })
    })

    if (!aiResp.ok) {
      const errText = await aiResp.text()
      console.error("Anthropic API error:", errText)
      return new Response(JSON.stringify({ error: "Error al analizar los documentos con IA" }), {
        status: 502,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const aiJson = await aiResp.json()
    const textBlock = (aiJson.content || []).find((b) => b.type === "text")

    let result = null
    try {
      const raw = textBlock?.text ?? "{}"
      const jsonStart = raw.indexOf("{")
      const jsonEnd = raw.lastIndexOf("}")
      result = JSON.parse(raw.slice(jsonStart, jsonEnd + 1))
    } catch (parseErr) {
      console.error("No se pudo interpretar la respuesta de IA:", textBlock?.text)
      return new Response(JSON.stringify({ error: "La IA no devolvió un resultado interpretable" }), {
        status: 502,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    // Nunca confiar ciegamente en que el modelo respetó la regla de "unclear
    // si falta un documento" -- se refuerza aquí por si acaso, para que la
    // cadena identidad+documento nunca se salte aunque la IA se equivoque.
    const chainComplete = org_type === "autonomo" ? Boolean(imagesByKind.id) : Boolean(imagesByKind.legal) && Boolean(imagesByKind.id)
    if (result && result.verdict === "match" && !chainComplete) {
      result.verdict = "unclear"
      result.confidence = Math.min(result.confidence ?? 0, 0.5)
      result.reasoning = `${result.reasoning || ""} (Ajustado: falta un documento para cerrar la cadena identidad + documento legal, así que no puede ser "match".)`.trim()
    }

    if (anyPdfSkipped && result?.reasoning) {
      result.reasoning = `${result.reasoning} (Nota: al menos uno de los documentos era PDF y no se pudo leer con IA.)`
    }

    return new Response(JSON.stringify({ result }), {
      headers: { ...corsHeaders, "content-type": "application/json" }
    })
  } catch (err) {
    console.error("analyze-organization-verification error:", err)
    return new Response(JSON.stringify({ error: "Error interno al analizar los documentos" }), {
      status: 500,
      headers: { "content-type": "application/json" }
    })
  }
})
