// Edge Function "ingest-health": recibe los datos de Apple Health que manda el Atajo del iPhone.
//
//   POST /functions/v1/ingest-health
//   Authorization: Bearer lifeos_…   (token que el dueño crea en Ajustes › Puente con Salud)
//   Cuerpo JSON: ver supabase/functions/_shared/ingest-health.ts
//
// Se despliega con --no-verify-jwt: el emisor es un Atajo, sin sesión de usuario. La autenticación es el
// token del puente, que solo permite INSERTAR estos datos (no lee nada). La función normaliza el cuerpo y
// llama a api.ingest_health, que vuelve a comprobar el token (hash) y los rangos. No escribe datos de salud
// en los registros de la función.
import { INGEST_FROM, IngestError, MAX_BODY_CHARS, normalizePayload, normalizeSessionHr } from '../_shared/ingest-health.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;

// Claves: los proyectos nuevos tienen claves "secret" (JSON con "default"); los antiguos, service_role.
function serviceKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>;
    if (keys.default) return keys.default;
  } catch { /* formato inesperado: probamos la heredada */ }
  const k = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!k) throw new Error('Falta la clave de servicio en el entorno de la función');
  return k;
}
const SERVICE_KEY = serviceKey();

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (!token) return json(401, { error: 'unauthorized' });

  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_CHARS * 2) return json(413, { error: 'cuerpo demasiado grande' });
  const text = await req.text();
  if (text.length > MAX_BODY_CHARS) return json(413, { error: 'cuerpo demasiado grande' });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'JSON no válido' });
  }
  const obj = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};

  // Tres caminos, siempre con el token: 1) qué sesiones de cardio esperan pulso; 2) pulso de una sesión; 3) lo demás.
  let fn = 'ingest_health';
  let args: Record<string, unknown>;
  let before: unknown[] = [];
  try {
    if (obj.want === 'pending_sessions') {
      fn = 'ingest_pending_sessions';
      args = { p_token: token, p_from: INGEST_FROM };
    } else if ('session_hr' in obj) {
      const n = normalizeSessionHr(body);
      fn = 'ingest_session_hr';
      args = { p_token: token, p_payload: n.payload, p_from: INGEST_FROM };
      before = n.rejected;
    } else {
      const n = normalizePayload(body);
      args = { p_token: token, p_payload: n.payload };
      before = n.rejected;
    }
  } catch (e) {
    return json(400, { error: e instanceof IngestError ? e.message : 'cuerpo no válido' });
  }

  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      ...(SERVICE_KEY.startsWith('eyJ') ? { authorization: `Bearer ${SERVICE_KEY}` } : {}),
      'content-type': 'application/json',
      'content-profile': 'api',
      'accept-profile': 'api',
    },
    body: JSON.stringify(args),
  });
  const out = await res.text();
  if (!res.ok) {
    // 28000 = token no válido. Lo demás es un fallo nuestro: se dice el código, nunca los datos.
    if (out.includes('"28000"') || out.includes('invalid token')) return json(401, { error: 'unauthorized' });
    console.error(`${fn}: ${res.status} ${out.slice(0, 160)}`);
    return json(500, { error: 'no se pudo registrar', status: res.status });
  }
  if (fn === 'ingest_pending_sessions') return json(200, { sessions: JSON.parse(out) });
  const db = JSON.parse(out) as { counts: Record<string, number>; errors: unknown[] };
  // Lo rechazado por la normalización se suma a lo rechazado por la base de datos.
  return json(200, { ...db, rejected_before_db: before });
});
