import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY")
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
const ANTHROPIC_MODEL = "claude-haiku-4-5-20251001"

// Misma lógica de lectura que analyze-payment-evidence, pero para el flujo
// de invitados: aquí no hay usuario autenticado ni membresía que revisar,
// así que en vez de eso se valida que el path realmente pertenezca a la
// organización indicada y que el archivo exista en el bucket público de
// evidencia de invitados. El nombre del archivo es un UUID aleatorio
// generado por el navegador del invitado justo antes de subirlo, así que
// adivinar un path ajeno no es viable.
const BANK_CATALOG = `Bancos conocidos de Honduras (HN) y sus rasgos visuales típicos (logo/colores), útiles para reconocer el banco aunque el texto no sea perfectamente legible:
- Banco Atlántida: logo rojo, texto "Banco Atlántida"
- Ficohsa: logo azul/turquesa, texto "Ficohsa"
- BAC Credomatic: logo rojo y azul, texto "BAC"
- Banco de Occidente: logo verde, texto "Occidente"
- Banpaís: logo naranja, texto "Banpaís"
- Davivienda Honduras: logo rojo, texto "Davivienda"
- Lafise Honduras: logo azul oscuro, texto "Lafise"
- Banco Promerica: logo verde y azul, texto "Promerica"
- Banco Azteca Honduras: logo verde, texto "Azteca"
- Banco Popular Honduras: texto "Banco Popular"
- BANHCAFE: texto "Banhcafe"

Bancos conocidos de Guatemala (GT) y sus rasgos visuales típicos:
- Banrural: logo verde, texto "Banrural"
- Banco Industrial: logo rojo, texto "Industrial" o "BI"
- G&T Continental: logo azul/dorado, texto "G&T Continental"
- BAC Credomatic Guatemala: logo rojo y azul, texto "BAC"
- Banco Agromercantil (BAM): logo verde, texto "BAM" o "Agromercantil"
- Banco Promerica Guatemala: logo verde y azul, texto "Promerica"
- Bantrab: logo azul, texto "Bantrab"
- Vivibanco: logo morado, texto "Vivibanco"
- CHN: texto "CHN" o "Crédito Hipotecario Nacional"
- Interbanco: texto "Interbanco"`

// El prompt se arma en cada solicitud con la fecha de HOY en hora de
// Honduras, para que la IA nunca tenga que adivinar el año -- sin esto,
// un comprobante que solo trae día y mes (ej. "25 septiembre") terminaba
// con un año viejo de su entrenamiento en vez del año real.
function buildExtractionPrompt(todayLabel: string, todayISO: string) {
  return `Eres un asistente que lee comprobantes de pago centroamericanos (transferencias bancarias, capturas de apps bancarias, transferencias interbancarias, depósitos) que un cliente está enviando como prueba de pago a un comercio, principalmente de Honduras y Guatemala.

Hoy es ${todayLabel} (${todayISO}, hora de Honduras). Esta fecha es tu referencia real de "ahora" -- no la de tu entrenamiento. Úsala para cualquier fecha que necesites inferir o para dudar de una fecha que creas leer pero que no cuadre con este momento.

${BANK_CATALOG}

Usa ese catálogo para reconocer el banco por patrones visuales (color del logo, forma, tipografía, estructura del comprobante) además del texto, incluso si el nombre del banco no aparece completo o legible en la imagen. Si el diseño coincide claramente con uno de esos bancos, usa su nombre exacto del catálogo en el campo correspondiente. Nunca adivines un banco si no hay ninguna señal visual o textual que lo respalde.

Extrae TODOS los datos que aparezcan en el comprobante de la imagen, con el mayor detalle posible. Responde ÚNICAMENTE con un objeto JSON válido, sin texto antes ni después, con esta forma exacta:
{
  "document_kind": "bank_receipt" o "cotejo_screen" o "other",
  "amount_text": string o null,
  "amount": number o null,
  "currency": "HNL" o "USD" o null,
  "bank": string o null,
  "destination_account_text": string o null,
  "account_last4": string de 4 dígitos o null,
  "origin_bank": string o null,
  "origin_account_holder": string o null,
  "origin_account_number": string o null,
  "reference_raw": string o null,
  "transaction_date": "YYYY-MM-DD" o null,
  "confidence": {
    "amount": 0-1, "bank": 0-1, "account_last4": 0-1, "reference_raw": 0-1,
    "origin_account_holder": 0-1, "origin_account_number": 0-1,
    "transaction_date": 0-1
  },
  "notes": string o null
}

Reglas:
- "document_kind": "bank_receipt" si la imagen es un comprobante, notificación o captura de una transferencia/depósito de un banco o app bancaria. "cotejo_screen" si es una captura de la propia página de Cotejo (se reconoce por el nombre "Cotejo", el texto "Comprobante recibido" / "Comprobante confirmado" / "Copiar este enlace para volver después" o "Crea tu cuenta gratis en Cotejo"): esa NO es un comprobante bancario, es la pantalla de confirmación que ve el cliente después de enviar. "other" para cualquier otra imagen que no sea un comprobante de pago. Si no es "bank_receipt", deja el resto de campos en null (no extraigas el monto, la referencia ni el nombre de una pantalla que no sea del banco).
- Si un dato no aparece claramente en la imagen, usa null en ese campo y confidence 0 para ese campo. Nunca inventes datos.
- "amount" es el monto de la transacción (el campo "Monto" o "Monto debitado"), como número (sin símbolos de moneda ni comas). IMPORTANTE: en Honduras la letra "L" pegada o antes del monto (ej. "L500.00", "L 1,250.00") es el SÍMBOLO de lempiras, NUNCA un dígito: "L500.00" es 500, no 1500. Cuando el comprobante muestre "Monto" y "Monto debitado", deben coincidir; si no coinciden, o si dudas entre dos lecturas de un dígito, baja la confianza de "amount" a 0.5 o menos y explícalo en "notes". Lee los dígitos uno por uno, con cuidado, sobre todo si la foto es una captura tomada a otra pantalla (inclinada o borrosa).
- "amount_text" es la transcripción LITERAL del monto tal como está impreso, INCLUYENDO el símbolo o prefijo de moneda pegado (por ejemplo "L965.00", "L 1,250.00", "HNL 300.00", "Lps. 550"). Transcríbelo PRIMERO, carácter por carácter, y después deriva "amount" de esa transcripción. La "L" (o "Lps") es una letra que indica lempiras, nunca el dígito 1: si el monto se ve como "L965.00" debes transcribir "L965.00" y "amount" es 965. No omitas ese prefijo en la transcripción, porque es lo que permite distinguir "L965" de "1965".
- "bank" es el banco de la cuenta que RECIBE el pago (cuenta destino, del comercio), usando el catálogo de arriba cuando sea reconocible. "account_last4" son los últimos 4 dígitos de esa cuenta destino, si aparecen. Estos dos se usan para comparar contra las cuentas receptoras reales de la empresa, así que solo repórtalos con confianza si de verdad se leen en la imagen -- nunca los inventes ni los asumas iguales al banco de origen.
- "destination_account_text" es la transcripción LITERAL, carácter por carácter, de cómo aparece escrita la cuenta destino en la imagen (por ejemplo "****4281", "756-354-281" o "XXXX XXXX 4281"), incluyendo los asteriscos o guiones tal cual. Transcríbela PRIMERO, con calma, dígito por dígito, y SOLO después deriva "account_last4" a partir de esa transcripción: son los últimos 4 dígitos que aparecen en ella, nada más. Si un dígito se ve dudoso (por ejemplo 4 contra 5, 1 contra 7, 3 contra 8), baja la confianza de "account_last4" a 0.5 o menos y menciónalo en "notes". Si la cuenta destino no aparece, deja ambos campos en null.
- "origin_bank" es el banco de la cuenta que ENVÍA el pago (la cuenta del cliente), si se puede determinar.
- "origin_account_holder" es el nombre completo de la persona o empresa titular de la cuenta ORIGEN (quien envía), tal como aparece en "Cuenta origen".
- "origin_account_number" es el número de cuenta completo de origen, tal como aparece (no solo los últimos 4 dígitos).
- "reference_raw" es el número de referencia, autorización, folio o "N° comprobante" de la transacción, tal como aparece.
- "transaction_date" es la fecha de la transacción en formato YYYY-MM-DD. Si el comprobante muestra el año completo, léelo con cuidado y verifica que sea razonable comparado con la fecha de hoy (${todayISO}) antes de darlo por bueno. Si el comprobante solo trae día y mes sin año (ej. "23 septiembre"), usa el año de hoy (${todayISO.slice(0, 4)}), salvo que el contexto indique claramente otra cosa. Si no estás segura del año, es mejor devolver transaction_date en null con confidence baja que adivinar.
- "notes" puede incluir cualquier detalle relevante que notes pero no encaje en los campos anteriores (ej. "captura borrosa", "fecha dudosa").`
}

function todayInHonduras() {
  const isoParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Tegucigalpa",
    year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date())
  const get = (type) => isoParts.find((p) => p.type === type)?.value
  const todayISO = `${get("year")}-${get("month")}-${get("day")}`

  const label = new Intl.DateTimeFormat("es-HN", {
    timeZone: "America/Tegucigalpa",
    day: "numeric", month: "long", year: "numeric"
  }).format(new Date())

  return { todayISO, todayLabel: label }
}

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
    const { path, organization_id } = await req.json()

    if (!path || typeof path !== "string" || !organization_id || typeof organization_id !== "string") {
      return new Response(JSON.stringify({ error: "Faltan parámetros" }), {
        status: 400,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    if (path.split("/")[0] !== organization_id) {
      return new Response(JSON.stringify({ error: "El archivo no corresponde a esta empresa" }), {
        status: 403,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const adminClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

    // Esta llamada cuesta dinero real (API de Anthropic) en un endpoint
    // público sin cuenta, así que es el punto más importante donde frenar
    // una ráfaga de abuso. El umbral es generoso — nunca debería tocar a un
    // cliente real leyendo varios comprobantes propios — y si algo falla
    // aquí, se deja pasar la solicitud (nunca se bloquea el pago por un
    // problema del limitador).
    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim()
    if (ip) {
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const { count } = await adminClient
        .from("guest_rate_events")
        .select("id", { count: "exact", head: true })
        .eq("scope", "analyze")
        .eq("ip", ip)
        .gte("created_at", since)

      if ((count || 0) >= 8) {
        return new Response(JSON.stringify({ extraction: null, rate_limited: true }), {
          headers: { ...corsHeaders, "content-type": "application/json" }
        })
      }

      await adminClient.from("guest_rate_events").insert({ scope: "analyze", ip, organization_id })
    }

    const { data: org } = await adminClient
      .from("organizations")
      .select("id")
      .eq("id", organization_id)
      .maybeSingle()

    if (!org) {
      return new Response(JSON.stringify({ error: "Empresa no encontrada" }), {
        status: 404,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const { data: fileData, error: fileErr } = await adminClient.storage.from("guest-evidence").download(path)
    if (fileErr || !fileData) {
      return new Response(JSON.stringify({ error: "No se pudo leer el comprobante subido" }), {
        status: 404,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const mediaType = mimeFromPath(path)
    if (mediaType === "application/pdf") {
      // El modelo de visión solo procesa imágenes por ahora; se omite el análisis para PDFs.
      return new Response(JSON.stringify({ extraction: null, skipped: "pdf" }), {
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const arrayBuffer = await fileData.arrayBuffer()
    const base64 = arrayBufferToBase64(arrayBuffer)

    const { todayISO, todayLabel } = todayInHonduras()
    const extractionPrompt = buildExtractionPrompt(todayLabel, todayISO)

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
            content: [
              { type: "image", source: { type: "base64", media_type: mediaType, data: base64 } },
              { type: "text", text: extractionPrompt }
            ]
          }
        ]
      })
    })

    if (!aiResp.ok) {
      const errText = await aiResp.text()
      console.error("Anthropic API error:", errText)
      return new Response(JSON.stringify({ error: "Error al analizar la imagen con IA" }), {
        status: 502,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const aiJson = await aiResp.json()
    const textBlock = (aiJson.content || []).find((b) => b.type === "text")

    let extraction = null
    try {
      const raw = textBlock?.text ?? "{}"
      const jsonStart = raw.indexOf("{")
      const jsonEnd = raw.lastIndexOf("}")
      extraction = JSON.parse(raw.slice(jsonStart, jsonEnd + 1))
    } catch (parseErr) {
      console.error("No se pudo interpretar la respuesta de IA:", textBlock?.text)
      return new Response(JSON.stringify({ error: "La IA no devolvió un resultado interpretable" }), {
        status: 502,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    // Coherencia: amount debe salir de la transcripción literal. El prefijo "L"
    // (lempiras) a veces se lee como un "1" y infla el monto (L965 -> 1,965).
    try {
      const raw = String(extraction?.amount_text ?? "").trim()
      const m = raw.match(/^(?:L(?:ps?)?\.?|HNL|Lempiras?)\s*([0-9][0-9.,\s]*)$/i)
      if (m) {
        const num = parseFloat(m[1].replace(/[\s,]/g, ""))
        if (isFinite(num) && num > 0) {
          if (extraction.amount != null && Number(extraction.amount) !== num) {
            extraction.notes = [extraction.notes, `monto corregido desde la transcripción (${extraction.amount} → ${num})`].filter(Boolean).join(" · ")
          }
          extraction.amount = num
        }
      }
    } catch (_e) { /* no bloquear el flujo por esto */ }

    // Coherencia: account_last4 debe salir de la transcripción. Si la IA los
    // dejó inconsistentes, manda la transcripción (es la lectura más cuidadosa).
    try {
      const digits = String(extraction?.destination_account_text ?? "").replace(/\D/g, "")
      if (digits.length >= 4) {
        const fromText = digits.slice(-4)
        if (extraction.account_last4 && extraction.account_last4 !== fromText) {
          extraction.notes = [extraction.notes, `last4 corregido desde la transcripción (${extraction.account_last4} → ${fromText})`].filter(Boolean).join(" · ")
        }
        extraction.account_last4 = fromText
      }
    } catch (_e) { /* no bloquear el flujo por esto */ }

    return new Response(JSON.stringify({ extraction }), {
      headers: { ...corsHeaders, "content-type": "application/json" }
    })
  } catch (err) {
    console.error("analyze-guest-evidence error:", err)
    return new Response(JSON.stringify({ error: "Error interno al analizar el comprobante" }), {
      status: 500,
      headers: { "content-type": "application/json" }
    })
  }
})
