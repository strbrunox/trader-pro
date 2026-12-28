// Avisos ao vivo: lê estatística e odds da API-Football e manda aviso pro celular. Não aposta.
import postgres from 'npm:postgres@3.4.5';
import { acharJogo, rodada } from './motor.js';
import { entregar, novasChaves } from './canal.js';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2, idle_timeout: 5 });
const SAIDA = ['status', 'saida', 'resultado', 'como', 'odd_saida', 'placar_fim'];

Deno.serve(async (req: Request) => {
  const seg = req.headers.get('x-segredo') || '';
  // trava: uma rodada por vez, e só com o segredo certo
  const [c] = await sql`update ao_cfg set rodando_ate = now() + interval '55 seconds'
    where segredo = ${seg} and (ligado or testar) and (rodando_ate is null or rodando_ate < now()) returning *`;
  if (!c) return new Response('nada a fazer', { status: 403 });
  // par de chaves da notificação: criado aqui uma vez, a privada fica no cofre
  let [v] = await sql`select decrypted_secret s from vault.decrypted_secrets where name = 'ao_vapid'`;
  if (!v) {
    const par = novasChaves();
    await sql`select vault.create_secret(${JSON.stringify(par)}, 'ao_vapid')`;
    await sql`update ao_cfg set push_pub = ${par.publicKey} where id = 1`;
    v = { s: JSON.stringify(par) };
  }
  const avisar = async (m: any) => {
    const subs = await sql`select endpoint, p256dh, auth from ao_push`;
    const r = await entregar(m, { subs, vapid: JSON.parse(v.s), topico: c.topico, remover: (e: string) => sql`delete from ao_push where endpoint = ${e}` });
    await sql`update ao_cfg set canal = ${sql.json({ ...r, em: new Date().toISOString() })} where id = 1`;
    if (r.erro) console.error('entrega do aviso', r.erro);
  };
  if (c.testar) {
    await sql`update ao_cfg set testar = false where id = 1`;
    await avisar({ titulo: 'TESTE DO CANAL · não é entrada', msg: 'Se você está lendo isto no celular, os avisos ao vivo chegam aqui.', tags: ['soccer'], prioridade: 4 });
    if (!c.ligado) { await sql`update ao_cfg set rodando_ate = null where id = 1`; return Response.json({ ok: true, teste: true }); }
  }
  const dia = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  // o saldo de consultas zera à 00h UTC: o de ontem não vale
  const hoje0 = new Date().setUTCHours(0, 0, 0, 0);
  let limite = c.limite, restante = c.ultimo && +c.ultimo >= hoje0 ? c.restante : null, erro: string | null = null, res: any = null;
  try {
    const [k] = await sql`select decrypted_secret s from vault.decrypted_secrets where name = 'ao_api_football'`;
    if (!k) throw new Error('Falta a chave da API-Football.');
    const api = async (path: string) => {
      const r = await fetch('https://v3.football.api-sports.io' + path, { headers: { 'x-apisports-key': k.s }, signal: AbortSignal.timeout(12000) });
      const l = r.headers.get('x-ratelimit-requests-limit'), q = r.headers.get('x-ratelimit-requests-remaining');
      if (l) limite = +l; if (q) restante = +q;
      const b = await r.json().catch(() => null);
      const e = b && b.errors && (Array.isArray(b.errors) ? b.errors : Object.values(b.errors));
      if (!r.ok || !b || (e && e.length)) throw new Error('API-Football: ' + ((e && e.join(' ')) || r.status));
      return b.response as any[];
    };
    const db = {
      abertos: async () => (await sql`select * from ao_aviso where status <> 'fechado'`).map((a: any) => ({ ...a, fid: Number(a.fid), odd: +a.odd, limite: +a.limite })),
      fim: (fid: number) => sql`update ao_jogo set fim = true where fid = ${fid}`,
      jaAvisados: async () => (await sql`select fid, regra from ao_aviso where em > now() - interval '12 hours'`).map((x: any) => ({ fid: Number(x.fid), regra: x.regra })),
      fotoAntes: async (fid: number, min: number) => { const [f] = await sql`select min, stats from ao_foto where fid = ${fid} and stats is not null and min between ${min - 18} and ${min - 8} order by min desc limit 1`; return f ? { min: f.min, ...f.stats } : null; },
      foto: (fid: number, min: number, stats: any) => sql`insert into ao_foto (fid, min, stats) values (${fid}, ${min}, ${stats ? sql.json(stats) : null})`,
      // undefined = nunca consultado; null = a API não tinha odd de antes do jogo
      pre: async (fid: number) => { const [p] = await sql`select odds from ao_pre where fid = ${fid}`; return p ? p.odds : undefined; },
      guardaPre: (fid: number, odds: any) => sql`insert into ao_pre (fid, odds) values (${fid}, ${odds ? sql.json(odds) : null}) on conflict (fid) do nothing`,
      historico: async (regra: string) => (await sql`select count(*)::int n, count(*) filter (where resultado > 0.0004)::int g, count(*) filter (where resultado < -0.0004)::int r, coalesce(sum(resultado), 0)::float soma from ao_aviso where regra = ${regra} and status = 'fechado' and como <> 'jogo interrompido'`)[0],
      mudar: async (id: number, m: any) => {
        const v: any = {}; for (const x of SAIDA) if (x in m) v[x] = m[x];
        await sql`update ao_aviso set ${sql(v)}, mudou = now() where id = ${id}`;
      },
      novo: async (a: any) => (await sql`insert into ao_aviso ${sql({ ...a, stats: sql.json(a.stats) })} on conflict (fid, regra) do nothing returning id`).length > 0,
    };
    // lista de jogos do dia: uma consulta por dia, fica guardada pra escolha na tela
    let [l] = await sql`select jogos from ao_dia where dia = ${dia}`;
    if (!l) {
      const js = (await api(`/fixtures?date=${dia}&timezone=America/Sao_Paulo`)).map((f: any) => ({ fid: f.fixture.id, ini: f.fixture.date, casa: f.teams.home.name, fora: f.teams.away.name, liga: [f.league.country, f.league.name].filter(Boolean).join(' · ') }));
      await sql`insert into ao_dia (dia, jogos) values (${dia}, ${sql.json(js)}) on conflict (dia) do nothing`;
      l = { jogos: js };
    }
    for (const p of await sql`select * from ao_pedido where dia = ${dia} and fid is null`) {
      const g = acharJogo(l.jogos, p.a, p.b); if (!g) continue;
      await sql`insert into ao_jogo ${sql({ dia, ...g })} on conflict do nothing`;
      await sql`update ao_pedido set fid = ${g.fid} where id = ${p.id}`;
    }
    const escolhidos = (await sql`select fid, ini from ao_jogo where dia >= ${dia}::date - 1 and not fim`).map((x: any) => ({ fid: Number(x.fid), ini: x.ini }));
    res = await rodada({ api, db, avisar, escolhidos, sobra: () => restante ?? 100, gratis: (limite ?? 100) <= 100 });
  } catch (e) { erro = String((e as Error).message || e).slice(0, 200); console.error(erro); }
  // erro: tenta de novo em 10 min. Sem jogo pra seguir: volta em 6 h (escolher um jogo na tela acorda antes).
  // sem consulta sobrando: volta depois da virada (00h UTC)
  const espera = erro ? 600 : res.proximo ? Math.max(50, Math.min(21600, Math.round((res.proximo - Date.now()) / 1000) - 5)) : 21600;
  const acabou = restante != null && restante <= 3;
  await sql`update ao_cfg set limite = ${limite}, restante = ${restante}, erro = ${erro}, ultimo = now(), rodando_ate = null,
    info = ${sql.json(res || c.info || {})},
    proximo = case when ${acabou} then (date_trunc('day', now() at time zone 'utc') + interval '1 day 2 minutes') at time zone 'utc'
      else now() + make_interval(secs => ${espera}) end where id = 1`;
  return Response.json({ ok: !erro, erro, ...res });
});
