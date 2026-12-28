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
alter table ao_cfg enable row level security; alter table ao_foto enable row level security; alter table ao_pre enable row level security; alter table ao_aviso enable row level security;
revoke all on ao_cfg, ao_foto, ao_pre, ao_aviso from anon, authenticated;

-- mesma chave do app e mesmo canal de aviso que o Bruno já usa no celular
insert into ao_cfg (chave, topico) select chave, topico from rt_avisos where topico is not null limit 1 on conflict do nothing;

create or replace function ao_ler(p_chave text) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('agora', now(), 'ligado', ligado, 'limite', limite, 'restante', restante, 'ultimo', ultimo, 'proximo', proximo, 'erro', erro, 'info', info,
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
create or replace function ao_bater() returns void language plpgsql security definer set search_path = public as $$
declare s text;
begin
  select segredo into s from ao_cfg where ligado and coalesce(proximo, '-infinity') <= now();
  if s is null then return; end if;
  perform net.http_post(url := 'https://plrbxwknqxsrrymnuqic.supabase.co/functions/v1/ao-vivo', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-segredo', s), timeout_milliseconds := 50000);
end $$;
revoke all on function ao_bater() from public, anon, authenticated;
revoke all on function ao_ler(text), ao_ligar(text, boolean), ao_chave(text, text) from public;
grant execute on function ao_ler(text), ao_ligar(text, boolean), ao_chave(text, text) to anon, authenticated;
select cron.schedule('ao-vivo', '* * * * *', 'select public.ao_bater()');
select cron.schedule('ao-vivo-limpa', '17 6 * * *', $$delete from public.ao_foto where em < now() - interval '2 days'$$);
