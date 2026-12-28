// Acompanha os jogos em ao_segue até o apito final e avisa gol, expulsão e fim. Separado do motor dos avisos.
import postgres from 'npm:postgres@3.4.5';
import { entregar } from './canal.js';
import { comparar } from './seguir.js';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2, idle_timeout: 5 });

Deno.serve(async (req: Request) => {
  const [c] = await sql`select topico from ao_cfg where segredo = ${req.headers.get('x-segredo') || ''}`;
  if (!c) return new Response('nada a fazer', { status: 403 });
  const [v] = await sql`select decrypted_secret s from vault.decrypted_secrets where name = 'ao_vapid'`;
  const manda = async (m: any) => {
    const subs = await sql`select endpoint, p256dh, auth from ao_push`;
    const e = await entregar(m, { subs, vapid: JSON.parse(v.s), topico: c.topico, remover: (x: string) => sql`delete from ao_push where endpoint = ${x}` });
    if (e.erro) console.error('entrega', e.erro);
    return e;
  };
  // recado do vigia (ao_vigia): só entrega, não consulta a API
  const corpo = await req.json().catch(() => ({}));
  if (corpo.aviso) return Response.json({ ok: true, entrega: await manda(corpo.aviso) });

  const [k] = await sql`select decrypted_secret s from vault.decrypted_secrets where name = 'ao_api_football'`;
  const feito: any[] = [];
  // pega o jogo já marcando a leitura, pra duas chamadas juntas não avisarem em dobro
  for (const a of await sql`update ao_segue set tentou_em = now() where not fim and ini <= now() and coalesce(tentou_em, '-infinity') < now() - interval '100 seconds' returning *`) {
    try {
      const r = await fetch('https://v3.football.api-sports.io/fixtures?id=' + a.fid, { headers: { 'x-apisports-key': k.s }, signal: AbortSignal.timeout(12000) });
      const q = r.headers.get('x-ratelimit-requests-remaining'), b = await r.json(), f = b.response && b.response[0];
      if (q) await sql`update ao_cfg set restante = ${+q} where id = 1`;
      if (!f) throw new Error(JSON.stringify(b.errors).slice(0, 150));
      const { novo, msgs } = comparar(a, f);
      await sql`update ao_segue set ${sql({ jogo: novo.jogo, st: novo.st, min: novo.min, gols: sql.json(novo.gols), vermelhos: sql.json(novo.vermelhos), stats: sql.json(novo.stats), fim: novo.fim })}, lido_em = now(), erro = null where fid = ${a.fid}`;
      for (const m of msgs) await manda(m);
      feito.push({ fid: Number(a.fid), min: novo.min, gols: novo.gols, avisos: msgs.length, restante: q });
    } catch (e) {
      const erro = String((e as Error).message || e).slice(0, 200); console.error(erro);
      await sql`update ao_segue set erro = ${erro} where fid = ${a.fid}`; feito.push({ fid: Number(a.fid), erro });
    }
  }
  return Response.json({ ok: true, feito });
});
