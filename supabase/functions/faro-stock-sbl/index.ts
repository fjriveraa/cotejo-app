// Disponibilidad de la base sublimable (tienda de MrTech Hn) para un cobertor de FARO HN.
// Solo lee el catalogo publico (products.json). No escribe nada.
const HIS = 'https://mrtechhn.myshopify.com/products.json?limit=250&page=';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
const J = (o: unknown, s = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json', ...extra } });

type Item = { key: string; clear: boolean; title: string; available: boolean };
let cache: { at: number; items: Item[] } | null = null;

// Nombre del modelo sin marca ni palabras de relleno (en su tienda a veces falta "SAMSUNG" o "IPHONE").
function norm(s: string): string {
  return s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/COBERTOR PERSONALIZADO|FULL PERSONALIZADO|SUBLIMABLE|GALAXY|DOBLE|CLEAR/g, ' ')
    .replace(/\b(IPHONE|IPH|SAMSUNG)\b/g, ' ').replace(/[-_]/g, ' ')
    .replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim();
}

async function catalog(): Promise<Item[]> {
  if (cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.items;
  const items: Item[] = [];
  for (let pg = 1; pg <= 8; pg++) {
    const r = await fetch(HIS + pg, { headers: { 'User-Agent': 'FARO-stock/1.0' } });
    if (!r.ok) throw new Error('his_' + r.status);
    const j = await r.json();
    if (!j.products || !j.products.length) break;
    for (const p of j.products) {
      const type = String(p.product_type || '').toUpperCase();
      if (!/^SBL/.test(type) || /DOUBLE/.test(type)) continue; // 360 DOUBLE es otro estilo
      const title = String(p.title || '');
      items.push({ key: norm(title), clear: /CLEAR/.test(type) || /CLEAR/i.test(title), title, available: (p.variants || []).some((v: { available: boolean }) => v.available) });
    }
  }
  cache = { at: Date.now(), items };
  return items;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  const t = new URL(req.url).searchParams.get('title') || '';
  if (!t || t.length > 200) return J({ matched: false, error: 'title' }, 400);
  try {
    const items = await catalog();
    const key = norm(t), clear = /CLEAR/i.test(t);
    const hits = items.filter((i) => i.key === key && i.clear === clear);
    if (!hits.length) return J({ matched: false, available: true, key }, 200, { 'Cache-Control': 'public, max-age=60' });
    const available = hits.some((h) => h.available);
    return J({ matched: true, available, his_title: hits[0].title }, 200, { 'Cache-Control': 'public, max-age=60' });
  } catch (_e) {
    // si falla su tienda, no bloqueamos las ventas
    return J({ matched: false, available: true, error: 'upstream' });
  }
});
