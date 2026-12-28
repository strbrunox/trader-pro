-- Avisos ao vivo (API-Football). Tabelas próprias: não usa nada do robô nem da Betional.
create extension if not exists pg_cron;
create table if not exists ao_cfg (
  id int primary key default 1 check (id = 1), chave text not null, topico text not null,
  segredo text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  ligado boolean not null default false, limite int, restante int, ultimo timestamptz, proximo timestamptz,
  rodando_ate timestamptz, erro text, info jsonb);
create table if not exists ao_foto (id bigserial primary key, fid bigint not null, em timestamptz not null default now(), min int, stats jsonb);
create index if not exists ao_foto_fid on ao_foto (fid, min);
create table if not exists ao_pre (fid bigint primary key, em timestamptz not null default now(), odds jsonb);
create table if not exists ao_aviso (
  id bigserial primary key, em timestamptz not null default now(), mudou timestamptz not null default now(),
  fid bigint not null, jogo text not null, liga text, min int, gols int[] not null, regra text not null, lado text not null, sel text not null, nome_sel text,
  odd numeric not null, limite numeric not null, motivo text, stats jsonb, status text not null default 'aberto', saida text,
  resultado numeric, como text, odd_saida numeric, placar_fim int[], unique (fid, regra));
-- notificação do app
alter table ao_cfg add column if not exists push_pub text, add column if not exists canal jsonb, add column if not exists testar boolean not null default false;
create table if not exists ao_push (endpoint text primary key, p256dh text not null, auth text not null, em timestamptz not null default now());
alter table ao_push enable row level security; revoke all on ao_push from anon, authenticated;
-- lista do dia (guardada), jogos escolhidos e pedidos por nome
create table if not exists ao_dia (dia date primary key, jogos jsonb not null);
create table if not exists ao_jogo (fid bigint primary key, dia date not null, ini timestamptz not null, casa text not null, fora text not null, liga text, fim boolean not null default false);
create table if not exists ao_pedido (id bigserial primary key, dia date not null, a text not null, b text not null, fid bigint);
alter table ao_dia enable row level security; alter table ao_jogo enable row level security; alter table ao_pedido enable row level security;
revoke all on ao_dia, ao_jogo, ao_pedido from anon, authenticated;
alter table ao_cfg enable row level security; alter table ao_foto enable row level security; alter table ao_pre enable row level security; alter table ao_aviso enable row level security;
revoke all on ao_cfg, ao_foto, ao_pre, ao_aviso from anon, authenticated;

-- mesma chave do app e mesmo canal de aviso que o Bruno já usa no celular
insert into ao_cfg (chave, topico) select chave, topico from rt_avisos where topico is not null limit 1 on conflict do nothing;

create or replace function ao_ler(p_chave text) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('agora', now(), 'ligado', ligado, 'limite', limite, 'restante', restante, 'ultimo', ultimo, 'proximo', proximo, 'erro', erro, 'info', info,
    'pushPub', push_pub, 'canal', canal, 'celulares', (select count(*) from ao_push),
    'escolhidos', coalesce((select jsonb_agg(to_jsonb(j) order by ini) from ao_jogo j where dia >= (now() at time zone 'America/Sao_Paulo')::date), '[]'),
    'pedidos', coalesce((select jsonb_agg(a || ' x ' || b) from ao_pedido where fid is null and dia = (now() at time zone 'America/Sao_Paulo')::date), '[]'),
    'temChave', exists (select 1 from vault.secrets where name = 'ao_api_football'),
    'avisos', coalesce((select jsonb_agg(to_jsonb(a) - 'stats' - 'fid' order by a.em desc) from ao_aviso a), '[]'))
  from ao_cfg where chave = p_chave and length(p_chave) >= 24 $$;
create or replace function ao_ligar(p_chave text, p_on boolean) returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_on and not exists (select 1 from vault.secrets where name = 'ao_api_football') then raise exception 'Cole a chave da API-Football primeiro.'; end if;
  update ao_cfg set ligado = p_on, erro = null, proximo = null where chave = p_chave and length(p_chave) >= 24;
  if not found then raise exception 'chave do app não confere'; end if;
  return p_on;
end $$;
create or replace function ao_chave(p_chave text, p_api text) returns boolean language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if not exists (select 1 from ao_cfg where chave = p_chave and length(p_chave) >= 24) then raise exception 'chave do app não confere'; end if;
  if p_api !~ '^[A-Za-z0-9]{20,80}$' then raise exception 'Essa chave não parece ser da API-Football.'; end if;
  select id into v from vault.secrets where name = 'ao_api_football';
  if v is null then perform vault.create_secret(p_api, 'ao_api_football'); else perform vault.update_secret(v, p_api); end if;
  update ao_cfg set limite = null, restante = null, erro = null, proximo = null where id = 1;
  return true;
end $$;
create or replace function ao_lista(p_chave text) returns jsonb language sql stable security definer set search_path = public as $$
  select (select jogos from ao_dia where dia = (now() at time zone 'America/Sao_Paulo')::date) from ao_cfg where chave = p_chave and length(p_chave) >= 24 $$;
create or replace function ao_escolher(p_chave text, p_fid bigint, p_on boolean) returns boolean language plpgsql security definer set search_path = public as $$
declare g jsonb; lim int; hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  select coalesce(limite, 100) into lim from ao_cfg where chave = p_chave and length(p_chave) >= 24;
  if lim is null then raise exception 'chave do app não confere'; end if;
  if not p_on then delete from ao_jogo where fid = p_fid;
  else
    if (select count(*) from ao_jogo where dia = hoje) >= (case when lim <= 100 then 3 else 15 end) then raise exception 'No plano grátis dá pra seguir até 3 jogos por dia.'; end if;
    select x into g from ao_dia d, jsonb_array_elements(d.jogos) x where d.dia = hoje and (x->>'fid')::bigint = p_fid;
    if g is null then raise exception 'jogo não está na lista de hoje'; end if;
    insert into ao_jogo (fid, dia, ini, casa, fora, liga) values (p_fid, hoje, (g->>'ini')::timestamptz, g->>'casa', g->>'fora', g->>'liga') on conflict do nothing;
  end if;
  update ao_cfg set proximo = null where id = 1;
  return true;
end $$;
create or replace function ao_testar(p_chave text) returns boolean language plpgsql security definer set search_path = public as $$
begin
  update ao_cfg set testar = true, proximo = null where chave = p_chave and length(p_chave) >= 24;
  if not found then raise exception 'chave do app não confere'; end if;
  perform ao_bater(); return true;
end $$;
create or replace function ao_push_salvar(p_chave text, p_sub jsonb) returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from ao_cfg where chave = p_chave and length(p_chave) >= 24) then raise exception 'chave do app não confere'; end if;
  if p_sub->>'endpoint' !~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)/' then raise exception 'endereço de notificação inválido'; end if;
  insert into ao_push (endpoint, p256dh, auth) values (p_sub->>'endpoint', p_sub->'keys'->>'p256dh', p_sub->'keys'->>'auth')
    on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth;
  return true;
end $$;
create or replace function ao_bater() returns void language plpgsql security definer set search_path = public as $$
declare s text;
begin
  select segredo into s from ao_cfg where testar or (ligado and coalesce(proximo, '-infinity') <= now());
  if s is null then return; end if;
  perform net.http_post(url := 'https://plrbxwknqxsrrymnuqic.supabase.co/functions/v1/ao-vivo', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-segredo', s), timeout_milliseconds := 50000);
end $$;
revoke all on function ao_bater() from public, anon, authenticated;
revoke all on function ao_ler(text), ao_ligar(text, boolean), ao_chave(text, text), ao_lista(text), ao_escolher(text, bigint, boolean), ao_testar(text), ao_push_salvar(text, jsonb) from public;
grant execute on function ao_ler(text), ao_ligar(text, boolean), ao_chave(text, text), ao_lista(text), ao_escolher(text, bigint, boolean), ao_testar(text), ao_push_salvar(text, jsonb) to anon, authenticated;
select cron.schedule('ao-vivo', '* * * * *', 'select public.ao_bater()');
select cron.schedule('ao-vivo-limpa', '17 6 * * *', $$delete from public.ao_foto where em < now() - interval '2 days'; delete from public.ao_dia where dia < current_date - 2$$);

-- Acompanhamento de um jogo até o apito final (função ao-segue, separada do motor)
create table if not exists ao_segue (
  fid bigint primary key, ini timestamptz not null, jogo text, nota text, st text, min int, gols jsonb, vermelhos jsonb, stats jsonb,
  fim boolean not null default false, tentou_em timestamptz, lido_em timestamptz, erro text);
alter table ao_segue enable row level security;
revoke all on ao_segue from anon, authenticated;
create or replace function public.ao_segue_bater() returns void language plpgsql security definer set search_path to 'public' as $$
declare s text;
begin
  select segredo into s from ao_cfg where coalesce(restante, 100) > 6
    and exists (select 1 from ao_segue where not fim and ini <= now() and ini > now() - interval '4 hours');
  if s is null then return; end if;
  perform net.http_post(url := 'https://plrbxwknqxsrrymnuqic.supabase.co/functions/v1/ao-segue', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-segredo', s), timeout_milliseconds := 50000);
end $$;
revoke all on function public.ao_segue_bater() from public, anon, authenticated;
select cron.schedule('ao-segue', '*/3 * * * *', 'select public.ao_segue_bater()');

-- Vigia: avisa no celular quando a leitura para. Conta suspensa: avisa na hora e desliga as consultas.
alter table ao_cfg add column if not exists parou_em timestamptz, add column if not exists parou_avisado boolean not null default false;
create or replace function public.ao_vigia() returns void language plpgsql security definer set search_path to 'public' as $$
declare c ao_cfg; p text; susp boolean; t text; m text;
begin
  select * into c from ao_cfg where id = 1;
  if c.ligado then
    p := case
      when c.erro is not null then c.erro
      when c.proximo < now() - interval '8 minutes' and coalesce(c.ultimo, '-infinity') < now() - interval '8 minutes' then 'o bot parou de rodar'
      when c.restante <= 3 and c.ultimo > date_trunc('day', now() at time zone 'utc') at time zone 'utc'
        and exists (select 1 from ao_jogo where not fim and ini between now() - interval '100 minutes' and now()) then 'acabaram as consultas de hoje' end;
  end if;
  if p is null then
    if c.parou_avisado and c.ligado then t := 'LEITURA VOLTOU'; m := 'O bot voltou a ler os jogos.'; end if;
    if c.parou_em is not null or c.parou_avisado then update ao_cfg set parou_em = null, parou_avisado = false where id = 1; end if;
  else
    susp := p ~* 'suspend';
    if c.parou_em is null then update ao_cfg set parou_em = now() where id = 1; end if;
    if not c.parou_avisado and (susp or p like 'acabaram%' or c.parou_em < now() - interval '9 minutes') then
      t := 'LEITURA PAROU · o bot não está vendo o jogo';
      m := 'Motivo: ' || p || E'\nNão espere aviso de entrada nem de saída. Se você está com entrada aberta, acompanhe pela casa.';
      update ao_cfg set parou_avisado = true where id = 1;
    end if;
    if susp then
      update ao_cfg set ligado = false where id = 1;
      update ao_segue set tentou_em = 'infinity' where not fim;
    end if;
  end if;
  if t is null then return; end if;
  perform net.http_post(url := 'https://plrbxwknqxsrrymnuqic.supabase.co/functions/v1/ao-segue',
    body := jsonb_build_object('aviso', jsonb_build_object('titulo', t, 'msg', m, 'tags', jsonb_build_array('warning'), 'prioridade', 4)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-segredo', c.segredo), timeout_milliseconds := 50000);
end $$;
revoke all on function public.ao_vigia() from public, anon, authenticated;
select cron.schedule('ao-vigia', '* * * * *', 'select public.ao_vigia()');
