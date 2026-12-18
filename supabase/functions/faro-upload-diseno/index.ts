import { createClient } from 'jsr:@supabase/supabase-js@2';

const ALLOWED = ['https://faro.hn', 'https://www.faro.hn', 'https://209908-sr.myshopify.com'];
const BUCKET = 'disenos-faro';

Deno.serve(async (req) => {
  const origin = req.headers.get('origin') || '';
  const cors = {
    'Access-Control-Allow-Origin': ALLOWED.includes(origin) ? origin : ALLOWED[0],
    'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  const out = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return out({ error: 'method' }, 405);
  if (!ALLOWED.includes(origin)) return out({ error: 'origin' }, 403);

  let b: { designId?: string; kind?: string; ext?: string };
  try { b = await req.json(); } catch { return out({ error: 'json' }, 400); }

  const designId = String(b.designId || '');
  const kind = String(b.kind || '');
  const ext = String(b.ext || 'jpg').toLowerCase();
  if (!/^FARO-[A-Z0-9]{6,24}$/.test(designId)) return out({ error: 'designId' }, 400);
  if (!['print', 'original'].includes(kind)) return out({ error: 'kind' }, 400);
  if (!['jpg', 'png', 'webp', 'heic', 'heif'].includes(ext)) return out({ error: 'ext' }, 400);

  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const month = new Date().toISOString().slice(0, 7);
  const path = `${month}/${designId}/${crypto.randomUUID().slice(0, 8)}-${kind}.${ext}`;

  const { data, error } = await supa.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return out({ error: 'sign' }, 500);

  const { data: pub } = supa.storage.from(BUCKET).getPublicUrl(path);
  return out({ signedUrl: data.signedUrl, publicUrl: pub.publicUrl, path });
});
