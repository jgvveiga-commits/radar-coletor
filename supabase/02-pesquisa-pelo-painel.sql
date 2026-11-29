-- =====================================================================
-- RADAR COLETOR — Parte 2: "Pesquisar agora" pelo painel
-- Rode DEPOIS do banco.sql (SQL Editor → New query → cole tudo → Run).
-- Pode rodar de novo sem perder dados.
--
-- Como funciona:
--   1. O usuário clica em "Pesquisar agora" no painel.
--   2. O banco confere se ele tem acesso válido àquela base e registra o pedido.
--   3. O próprio banco avisa o GitHub para rodar o robô só daquela base.
--      O token do GitHub fica guardado no cofre do Supabase (Vault):
--      não aparece no site e nenhum usuário consegue lê-lo.
--   4. O robô grava o andamento e o resultado, e o painel vai mostrando.
-- =====================================================================

create extension if not exists pg_net with schema extensions;   -- chamadas HTTP saindo do banco
create extension if not exists supabase_vault;                   -- cofre de segredos (já vem ligado)

-- ---------- Correção: permissões do robô (service_role) ---------------
-- Projetos novos do Supabase não dão essas permissões automaticamente.
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;

-- ---------- Tabela de pesquisas (manuais e automáticas) ---------------
create table if not exists public.coletas (
  id uuid primary key default gen_random_uuid(),
  base_id uuid references public.bases(id) on delete cascade,   -- vazio = todas as bases (automática)
  origem text not null default 'manual' check (origem in ('manual','automatica')),
  solicitado_por uuid references auth.users(id) on delete set null,
  status text not null default 'pendente' check (status in ('pendente','executando','concluida','erro')),
  criado_em timestamptz not null default now(),
  iniciado_em timestamptz,
  concluido_em timestamptz,
  fontes_total integer,
  fontes_ok integer,
  fontes_erro integer,
  novos integer,
  mensagem text,
  disparo_id bigint,          -- número do pedido HTTP ao GitHub (para diagnóstico)
  execucao_url text           -- link da execução no GitHub (só o administrador vê no painel)
);
create index if not exists coletas_base_criado on public.coletas (base_id, criado_em desc);
create index if not exists coletas_status on public.coletas (status) where status in ('pendente','executando');

alter table public.coletas enable row level security;
revoke all on public.coletas from anon, authenticated;
grant select on public.coletas to authenticated;
grant select, insert, update, delete on public.coletas to service_role;

drop policy if exists coletas_ver on public.coletas;
create policy coletas_ver on public.coletas for select to authenticated
  using (public.eh_admin() or base_id is null or public.pode_ver(base_id));
-- Ninguém grava direto: só pelas funções abaixo (e o robô, com a chave secreta).

-- ---------- Segredos no cofre (Vault) ---------------------------------
create or replace function public._segredo(nome text) returns text
language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = nome order by created_at desc limit 1
$$;
revoke all on function public._segredo(text) from public, anon, authenticated;

create or replace function public._gravar_segredo(nome text, valor text) returns void
language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid;
begin
  select id into v_id from vault.secrets where name = nome limit 1;
  if v_id is null then
    perform vault.create_secret(valor, nome);
  else
    perform vault.update_secret(v_id, valor);
  end if;
end $$;
revoke all on function public._gravar_segredo(text, text) from public, anon, authenticated;

-- Administrador configura a ligação com o GitHub pelo painel.
-- Token em branco = mantém o token já salvo (só troca repositório/ramo).
create or replace function public.admin_configurar_github(token text, repositorio text, ramo text default 'main')
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'sem permissão'; end if;
  repositorio := trim(both '/' from regexp_replace(trim(coalesce(repositorio,'')), '^https?://github\.com/', '', 'i'));
  if repositorio !~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' then
    raise exception 'Repositório inválido. Use o formato usuario/repositorio, por exemplo jgvveiga-commits/radar-coletor';
  end if;
  ramo := coalesce(nullif(trim(ramo), ''), 'main');
  if ramo !~ '^[A-Za-z0-9_./-]+$' then raise exception 'Nome de ramo inválido'; end if;
  if nullif(trim(coalesce(token,'')), '') is not null then
    if length(trim(token)) < 20 then raise exception 'Esse token parece incompleto.'; end if;
    perform public._gravar_segredo('github_token', trim(token));
  elsif public._segredo('github_token') is null then
    raise exception 'Informe o token do GitHub.';
  end if;
  perform public._gravar_segredo('github_repo', repositorio);
  perform public._gravar_segredo('github_ramo', ramo);
  return public.admin_status_github();
end $$;

-- Mostra se está configurado. NUNCA devolve o token.
create or replace function public.admin_status_github() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'sem permissão'; end if;
  return jsonb_build_object(
    'configurado', public._segredo('github_token') is not null and public._segredo('github_repo') is not null,
    'repositorio', public._segredo('github_repo'),
    'ramo', coalesce(public._segredo('github_ramo'), 'main'),
    'atualizado_em', (select max(updated_at) from vault.secrets where name in ('github_token','github_repo','github_ramo'))
  );
end $$;

-- ---------- Disparo do robô no GitHub ---------------------------------
create or replace function public._disparar_github(pedido uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  c public.coletas;
  v_token text := public._segredo('github_token');
  v_repo  text := public._segredo('github_repo');
  v_ramo  text := coalesce(public._segredo('github_ramo'), 'main');
  v_req   bigint;
begin
  select * into c from public.coletas where id = pedido;
  if c.id is null then return; end if;
  if v_token is null or v_repo is null then
    update public.coletas set status = 'erro', concluido_em = now(),
      mensagem = 'A pesquisa pelo painel ainda não foi configurada (falta ligar o GitHub em Configurações). A coleta automática de hora em hora continua normal.'
    where id = pedido;
    return;
  end if;
  select net.http_post(
    url := 'https://api.github.com/repos/' || v_repo || '/actions/workflows/coletar.yml/dispatches',
    body := jsonb_build_object('ref', v_ramo, 'inputs',
              jsonb_build_object('base_id', coalesce(c.base_id::text, ''), 'pedido_id', c.id::text)),
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'radar-coletor',
      'Content-Type', 'application/json'),
    timeout_milliseconds := 15000
  ) into v_req;
  update public.coletas set disparo_id = v_req where id = pedido;
end $$;
revoke all on function public._disparar_github(uuid) from public, anon, authenticated;

-- ---------- O que o painel chama ---------------------------------------
-- Pedir pesquisa de uma base. Só quem tem acesso válido à base consegue.
create or replace function public.solicitar_coleta(base uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_ultima timestamptz;
  v_espera interval := interval '5 minutes';
begin
  if auth.uid() is null then raise exception 'Faça login novamente.'; end if;
  if base is null or not public.pode_ver(base) then raise exception 'Você não tem acesso a esta base.'; end if;
  if not exists (select 1 from public.bases where id = base and ativa) then raise exception 'Esta base está desativada.'; end if;
  if not exists (select 1 from public.fontes where base_id = base and ativa) then
    raise exception 'Esta base ainda não tem fontes ativas para pesquisar.';
  end if;

  -- trava para dois cliques ao mesmo tempo
  perform pg_advisory_xact_lock(hashtext('coleta:' || base::text));

  -- Já tem pesquisa desta base em andamento? Acompanha a mesma, não cria outra.
  select id into v_id from public.coletas
   where base_id = base and status in ('pendente','executando') and criado_em > now() - interval '30 minutes'
   order by criado_em desc limit 1;
  if v_id is not null then return v_id; end if;

  -- Intervalo mínimo entre pesquisas manuais da mesma base (o administrador não tem limite).
  if not public.eh_admin() then
    select max(criado_em) into v_ultima from public.coletas
     where base_id = base and origem = 'manual' and status <> 'erro';   -- pedido que falhou não conta
    if v_ultima is not null and v_ultima > now() - v_espera then
      raise exception 'Uma pesquisa desta base foi feita há pouco. Tente de novo em % minuto(s).',
        greatest(1, ceil(extract(epoch from (v_ultima + v_espera - now())) / 60)::int);
    end if;
  end if;

  insert into public.coletas (base_id, origem, solicitado_por) values (base, 'manual', auth.uid()) returning id into v_id;
  perform public._disparar_github(v_id);
  return v_id;
end $$;

-- Acompanhar o andamento de uma pesquisa.
create or replace function public.acompanhar_coleta(pedido uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c public.coletas;
  v_codigo int;
  v_corpo text;
  v_erro text;
  v_msg text;
begin
  select * into c from public.coletas where id = pedido;
  if c.id is null or not (public.eh_admin() or (c.base_id is not null and public.pode_ver(c.base_id))) then
    raise exception 'Pesquisa não encontrada.';
  end if;

  -- Ainda pendente: confere se o GitHub aceitou o pedido.
  if c.status = 'pendente' and c.disparo_id is not null then
    begin
      execute 'select status_code, content::text, error_msg from net._http_response where id = $1'
        into v_codigo, v_corpo, v_erro using c.disparo_id;
    exception when others then v_codigo := null;
    end;
    if v_erro is not null or (v_codigo is not null and v_codigo not between 200 and 299) then
      v_msg := case
        when v_codigo = 401 then 'O GitHub recusou o token (inválido ou vencido). O administrador precisa gerar um token novo em Configurações.'
        when v_codigo = 403 then 'O token do GitHub não tem permissão para rodar o robô (precisa de "Actions: Read and write").'
        when v_codigo = 404 then 'O GitHub não encontrou o repositório ou o robô. Confira o repositório em Configurações e se o token tem acesso a ele.'
        when v_codigo = 422 then 'O GitHub não aceitou o pedido: confira o ramo em Configurações e se o arquivo coletar.yml está atualizado.'
        when v_erro is not null then 'Não foi possível falar com o GitHub (' || left(v_erro, 120) || ').'
        else 'O GitHub respondeu com erro ' || v_codigo || '.'
      end;
      update public.coletas set status = 'erro', concluido_em = now(), mensagem = v_msg where id = c.id
        returning * into c;
    end if;
  end if;

  return jsonb_build_object(
    'id', c.id, 'base_id', c.base_id, 'origem', c.origem, 'status', c.status,
    'criado_em', c.criado_em, 'iniciado_em', c.iniciado_em, 'concluido_em', c.concluido_em,
    'fontes_total', c.fontes_total, 'fontes_ok', c.fontes_ok, 'fontes_erro', c.fontes_erro,
    'novos', c.novos, 'mensagem', c.mensagem,
    'github_aceitou', v_codigo between 200 and 299,
    'execucao_url', case when public.eh_admin() then c.execucao_url end
  );
end $$;

revoke all on function public.solicitar_coleta(uuid), public.acompanhar_coleta(uuid),
  public.admin_configurar_github(text, text, text), public.admin_status_github() from public, anon;
grant execute on function public.solicitar_coleta(uuid), public.acompanhar_coleta(uuid),
  public.admin_configurar_github(text, text, text), public.admin_status_github() to authenticated;
