import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"

// Elimina la cuenta de quien llama. Dos pasos, en este orden:
//   1. RPC request_account_deletion() -- corre como el usuario (su propio
//      JWT), así que auth.uid() adentro es confiable. Ahí se valida que no
//      sea la única persona propietaria de alguna organización (si lo es,
//      la función lanza una excepción y NO se borra nada) y, si pasa la
//      validación, borra su identificación, quita fotos y ubicación de sus
//      marcas de asistencia y deja sus membresías en status='disabled'.
//      Devuelve las rutas de archivos personales que se borran aquí.
//   2. Solo si el paso 1 tuvo éxito: se borra el login real de auth.users
//      con el Admin API (adminClient.auth.admin.deleteUser), algo que solo
//      se puede hacer con la service role key, nunca desde SQL/RPC.
// Si el paso 2 fallara después de que el paso 1 ya deshabilitó las
// membresías, la cuenta queda sin acceso a ninguna organización aunque el
// login siga existiendo -- se reporta el error para reintentar, pero no se
// deja a la persona en un estado peor que antes (ya no podía operar de
// todas formas al perder sus membresías).

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")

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

  try {
    const authHeader = req.headers.get("Authorization") ?? ""

    // Cliente con el JWT de quien llama -- así auth.uid() en el RPC es el de
    // esta persona, y RLS/permisos aplican como si lo hubiera llamado directo.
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

    const userId = userData.user.id

    const { data: rpcData, error: rpcErr } = await callerClient.rpc("request_account_deletion")
    if (rpcErr) {
      // El mensaje de la excepción de Postgres ya trae el texto en español
      // explicando qué organización bloquea el borrado -- se lo pasamos tal
      // cual al frontend en vez de un genérico.
      return new Response(JSON.stringify({ error: rpcErr.message || "No se pudo procesar la eliminación" }), {
        status: 400,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    const adminClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

    // Archivos personales: foto de identificación y fotos de asistencia. Solo
    // rutas devueltas por la base para esta persona; si fallan no se detiene
    // el borrado de la cuenta (las referencias ya quedaron vacías).
    const removeFiles = async (bucket: string, paths: unknown) => {
      const list = Array.isArray(paths) ? paths.filter((x) => typeof x === "string" && x) : []
      for (let i = 0; i < list.length; i += 100) {
        const { error } = await adminClient.storage.from(bucket).remove(list.slice(i, i + 100))
        if (error) console.error(`delete-account: no se pudieron borrar archivos de ${bucket}`, error)
      }
    }
    const clean = (paths: unknown) =>
      (Array.isArray(paths) ? paths : []).filter((x): x is string =>
        typeof x === "string" && x.length > 0 && !x.split("/").some((seg) => seg === ".." || seg === "."))
    // Identificación: solo archivos dentro de la carpeta de esta persona.
    const idDocs = clean(rpcData?.id_docs).filter((x) => x.startsWith(`${userId}/`))
    // Asistencia: solo fotos que ya ninguna otra marca usa (la base ya quitó
    // las referencias de esta persona; lo que quede es de alguien más).
    // Rutas con caracteres raros se omiten (no se mandan a un filtro), y cada
    // una se revisa por separado con igualdad exacta.
    const photos = clean(rpcData?.attendance_photos).filter((x) => /^[A-Za-z0-9_\-\/.]+$/.test(x))
    const freePhotos: string[] = []
    for (const path of photos) {
      const { count, error: stillErr } = await adminClient
        .from("attendance_punches").select("photo_path", { count: "exact", head: true }).eq("photo_path", path)
      if (stillErr) console.error("delete-account: no se pudo revisar una foto; no se borra", stillErr)
      else if (count === 0) freePhotos.push(path)
    }
    await removeFiles("id-docs", idDocs)
    await removeFiles("attendance-photos", freePhotos)
    const { error: deleteErr } = await adminClient.auth.admin.deleteUser(userId)
    if (deleteErr) {
      console.error("delete-account: fallo al borrar auth.users pero las membresías ya quedaron deshabilitadas", deleteErr)
      return new Response(JSON.stringify({
        error: "Tu acceso a las organizaciones ya fue removido, pero hubo un problema al borrar tu cuenta por completo. Intenta de nuevo o contáctanos."
      }), {
        status: 500,
        headers: { ...corsHeaders, "content-type": "application/json" }
      })
    }

    return new Response(JSON.stringify({ status: "deleted" }), {
      headers: { ...corsHeaders, "content-type": "application/json" }
    })
  } catch (err) {
    console.error("delete-account error:", err)
    return new Response(JSON.stringify({ error: "Error interno al eliminar la cuenta" }), {
      status: 500,
      headers: { "content-type": "application/json" }
    })
  }
})
