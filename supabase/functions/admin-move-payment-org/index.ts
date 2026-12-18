// Herramienta de migración de un solo uso -- ya cumplió su propósito y queda
// desactivada permanentemente (no se puede borrar por API, pero ya no hace
// nada).
Deno.serve(async () => new Response('Gone', { status: 410 }))
