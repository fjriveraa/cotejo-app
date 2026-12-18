// Desactivada el 18-dic-2026 (auditoría de seguridad). Era una función de un
// solo uso para crear la cuenta de demo del revisor de Apple y podía cambiar
// la contraseña de cualquier usuario. Se puede borrar desde el panel de Supabase.
Deno.serve(() => new Response(JSON.stringify({ error: "Función desactivada" }), {
  status: 410,
  headers: { "Content-Type": "application/json" },
}))
