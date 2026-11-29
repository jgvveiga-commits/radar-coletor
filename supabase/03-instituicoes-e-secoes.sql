-- =====================================================================
-- RADAR COLETOR — Parte 3: Instituições, seções, relatórios e descoberta
-- Rode DEPOIS do 02-pesquisa-pelo-painel.sql (SQL Editor → New query → Run).
--
-- SÓ ACRESCENTA: nenhuma tabela, coluna ou dado é apagado.
-- Pode rodar de novo sem problema. Funciona com o painel e o robô antigos.
--
-- O que muda:
--   Base → Instituição → Seções (cada seção é uma "fonte": uma página do site)
--   - As fontes que já existem viram a seção "Página inicial" da sua instituição.
--   - Cada seção pode ter categoria fixa e regras de leitura (config).
--   - Relatório de cada pesquisa, página por página (coletas_fontes).
--   - Sugestões de seções encontradas pelo robô ("Descobrir seções").
-- =====================================================================

-- ---------- 1. Instituições ------------------------------------------
create table if not exists public.instituicoes (
  id uuid primary key default gen_random_uuid(),
  base_id uuid not null references public.bases(id) on delete cascade,
  nome text not null check (length(trim(nome)) > 1),
  segmento text not null default 'Educação',
  uf text not null default 'BR' check (uf ~ '^[A-Z]{2}$'),
  site text check (site is null or site ~* '^https?://[^\s]+$'),
  ativa boolean not null default true,
  observacoes text,
  criado_em timestamptz not null default now(),
  unique (base_id, nome)
);
create index if not exists instituicoes_base on public.instituicoes (base_id);

-- ---------- 2. Fontes viram "seções" (colunas novas, todas opcionais) --
alter table public.fontes add column if not exists instituicao_id uuid references public.instituicoes(id) on delete cascade;
alter table public.fontes add column if not exists secao text;                       -- ex.: "Trabalhe Conosco"
alter table public.fontes add column if not exists categoria_padrao text;            -- ex.: "Vagas e seleções"
alter table public.fontes add column if not exists config jsonb not null default '{}'::jsonb;  -- regras de leitura
alter table public.fontes add column if not exists paginas_lidas integer;
alter table public.fontes add column if not exists gravados integer;
create index if not exists fontes_instituicao on public.fontes (instituicao_id);

-- tipos de leitura: + 'js' (página montada por JavaScript) e 'pdf' (documento)
alter table public.fontes drop constraint if exists fontes_tipo_check;
alter table public.fontes add constraint fontes_tipo_check check (tipo in ('auto','rss','html','js','pdf'));

-- A seção tem que ser da mesma base que a instituição.
create or replace function public.fontes_conferir_instituicao() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_base uuid;
begin
  if new.instituicao_id is not null then
    select base_id into v_base from public.instituicoes where id = new.instituicao_id;
    if v_base is distinct from new.base_id then
      raise exception 'A seção precisa pertencer à mesma base da instituição.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists fontes_conferir_instituicao on public.fontes;
create trigger fontes_conferir_instituicao before insert or update of instituicao_id, base_id on public.fontes
  for each row execute function public.fontes_conferir_instituicao();

-- ---------- 3. Organiza as fontes existentes em instituições -----------
-- "SENAC Sergipe – Cursos gratuitos (PSG)" → instituição "SENAC Sergipe", seção "Cursos gratuitos (PSG)"
with fontes_sem_inst as (
  select f.*, trim(regexp_replace(f.nome, '\s+[–—-]\s+.*$', '')) as nome_inst
  from public.fontes f where f.instituicao_id is null
)
insert into public.instituicoes (base_id, nome, uf, site)
select distinct on (base_id, nome_inst) base_id, nome_inst, uf,
       regexp_replace(url, '^(https?://[^/]+).*$', '\1/')
from fontes_sem_inst
order by base_id, nome_inst, (nome = nome_inst) desc, criado_em
on conflict (base_id, nome) do nothing;

update public.fontes f
   set instituicao_id = i.id,
       secao = coalesce(f.secao, case
                 when trim(f.nome) = i.nome then 'Página inicial'
                 else trim(regexp_replace(f.nome, '^.*?\s+[–—-]\s+', '')) end)
  from public.instituicoes i
 where f.instituicao_id is null
   and i.base_id = f.base_id
   and i.nome = trim(regexp_replace(f.nome, '\s+[–—-]\s+.*$', ''));

-- ---------- 4. Itens: chave para não repetir o mesmo link entre seções --
alter table public.itens add column if not exists hash_url text;
create index if not exists itens_base_hash on public.itens (base_id, hash_url) where hash_url is not null;

-- ---------- 5. Pesquisas: escopo (instituição / seção) e modo ----------
alter table public.coletas add column if not exists instituicao_id uuid references public.instituicoes(id) on delete set null;
alter table public.coletas add column if not exists fonte_id uuid references public.fontes(id) on delete set null;
alter table public.coletas add column if not exists modo text not null default 'coleta';
alter table public.coletas drop constraint if exists coletas_modo_check;
alter table public.coletas add constraint coletas_modo_check check (modo in ('coleta','descoberta'));

-- ---------- 6. Relatório: resultado de cada página em cada pesquisa -----
create table if not exists public.coletas_fontes (
  id bigint generated always as identity primary key,
  coleta_id uuid not null references public.coletas(id) on delete cascade,
  fonte_id uuid references public.fontes(id) on delete set null,
  base_id uuid not null references public.bases(id) on delete cascade,
  instituicao text,             -- cópias para o histórico continuar legível
  secao text,                   -- mesmo se a seção for renomeada/excluída
  url text,
  uf text,                      -- para respeitar os estados liberados de cada usuário
  situacao text not null check (situacao in ('ok','vazia','parcial','erro')),
  metodo text,
  paginas_lidas integer not null default 0,
  encontrados integer not null default 0,
  novos integer not null default 0,
  gravados integer not null default 0,
  repetidos integer not null default 0,
  mensagem text,
  duracao_s numeric,
  criado_em timestamptz not null default now()
);
alter table public.coletas_fontes add column if not exists uf text;
create index if not exists coletas_fontes_coleta on public.coletas_fontes (coleta_id);
create index if not exists coletas_fontes_fonte on public.coletas_fontes (fonte_id, criado_em desc);

-- ---------- 7. Sugestões de seções ("Descobrir seções") ----------------
create table if not exists public.sugestoes_secoes (
  id uuid primary key default gen_random_uuid(),
  instituicao_id uuid not null references public.instituicoes(id) on delete cascade,
  base_id uuid not null references public.bases(id) on delete cascade,
  nome text not null,
  url text not null,
  categoria text,
  motivo text,
  status text not null default 'pendente' check (status in ('pendente','aceita','ignorada')),
  criado_em timestamptz not null default now(),
  unique (instituicao_id, url)
);

-- ---------- 8. Permissões e regras de acesso --------------------------
alter table public.instituicoes enable row level security;
alter table public.coletas_fontes enable row level security;
alter table public.sugestoes_secoes enable row level security;

revoke all on public.instituicoes, public.coletas_fontes, public.sugestoes_secoes from anon;
grant select, insert, update, delete on public.instituicoes to authenticated;
grant select on public.coletas_fontes to authenticated;
grant select, update, delete on public.sugestoes_secoes to authenticated;
grant select, insert, update, delete on public.instituicoes, public.coletas_fontes, public.sugestoes_secoes to service_role;
grant usage, select on all sequences in schema public to service_role;

drop policy if exists inst_ver on public.instituicoes;
drop policy if exists inst_inserir on public.instituicoes;
drop policy if exists inst_editar on public.instituicoes;
drop policy if exists inst_apagar on public.instituicoes;
-- quem só tem alguns estados liberados vê só as instituições desses estados
create policy inst_ver on public.instituicoes for select to authenticated using (public.pode_ver(base_id, uf) or public.eh_gestor(base_id));
create policy inst_inserir on public.instituicoes for insert to authenticated with check (public.eh_gestor(base_id));
create policy inst_editar on public.instituicoes for update to authenticated using (public.eh_gestor(base_id)) with check (public.eh_gestor(base_id));
create policy inst_apagar on public.instituicoes for delete to authenticated using (public.eh_gestor(base_id));

drop policy if exists relat_ver on public.coletas_fontes;
create policy relat_ver on public.coletas_fontes for select to authenticated using (public.pode_ver(base_id, uf));

drop policy if exists sug_ver on public.sugestoes_secoes;
drop policy if exists sug_editar on public.sugestoes_secoes;
drop policy if exists sug_apagar on public.sugestoes_secoes;
create policy sug_ver on public.sugestoes_secoes for select to authenticated using (public.eh_gestor(base_id));
create policy sug_editar on public.sugestoes_secoes for update to authenticated using (public.eh_gestor(base_id)) with check (public.eh_gestor(base_id));
create policy sug_apagar on public.sugestoes_secoes for delete to authenticated using (public.eh_gestor(base_id));

-- ---------- 9. Disparo do robô com escopo -----------------------------
-- Só envia ao GitHub os campos extras quando forem usados: assim os pedidos
-- simples continuam funcionando mesmo com o robô antigo.
create or replace function public._disparar_github(pedido uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  c public.coletas;
  v_token text := public._segredo('github_token');
  v_repo  text := public._segredo('github_repo');
  v_ramo  text := coalesce(public._segredo('github_ramo'), 'main');
  v_inputs jsonb;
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
  v_inputs := jsonb_build_object('base_id', coalesce(c.base_id::text, ''), 'pedido_id', c.id::text);
  if c.instituicao_id is not null then v_inputs := v_inputs || jsonb_build_object('instituicao_id', c.instituicao_id::text); end if;
  if c.fonte_id is not null then v_inputs := v_inputs || jsonb_build_object('fonte_id', c.fonte_id::text); end if;
  if c.modo <> 'coleta' then v_inputs := v_inputs || jsonb_build_object('modo', c.modo); end if;
  select net.http_post(
    url := 'https://api.github.com/repos/' || v_repo || '/actions/workflows/coletar.yml/dispatches',
    body := jsonb_build_object('ref', v_ramo, 'inputs', v_inputs),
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

-- ---------- 10. Pedir pesquisa: base, instituição ou seção -------------
-- p_modo: 'coleta' (pesquisar) ou 'descoberta' (procurar seções no site).
-- Pesquisar base/instituição: quem tem acesso válido à base.
-- Testar uma seção ou descobrir seções: gestor da base ou administrador.
create or replace function public.solicitar_pesquisa(p_base uuid, p_instituicao uuid default null,
                                                     p_fonte uuid default null, p_modo text default 'coleta')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_ultima timestamptz;
  v_espera interval := interval '5 minutes';
  v_inst public.instituicoes;
  v_fonte public.fontes;
begin
  if auth.uid() is null then raise exception 'Faça login novamente.'; end if;
  p_modo := coalesce(p_modo, 'coleta');
  if p_modo not in ('coleta','descoberta') then raise exception 'Tipo de pesquisa inválido.'; end if;
  if p_base is null or not public.pode_ver(p_base) then raise exception 'Você não tem acesso a esta base.'; end if;
  if not exists (select 1 from public.bases where id = p_base and ativa) then raise exception 'Esta base está desativada.'; end if;

  if p_fonte is not null then
    select * into v_fonte from public.fontes where id = p_fonte;
    if v_fonte.id is null or v_fonte.base_id <> p_base then raise exception 'Seção não encontrada nesta base.'; end if;
    p_instituicao := coalesce(p_instituicao, v_fonte.instituicao_id);
  end if;
  if p_instituicao is not null then
    select * into v_inst from public.instituicoes where id = p_instituicao;
    if v_inst.id is null or v_inst.base_id <> p_base then raise exception 'Instituição não encontrada nesta base.'; end if;
    if p_fonte is not null and v_fonte.instituicao_id is distinct from p_instituicao then raise exception 'A seção não é desta instituição.'; end if;
  end if;

  if (p_fonte is not null or p_modo = 'descoberta') and not public.eh_gestor(p_base) then
    raise exception 'Só o gestor da base ou o administrador pode testar seções e descobrir seções.';
  end if;
  if p_modo = 'descoberta' and p_instituicao is null then raise exception 'Escolha a instituição para descobrir seções.'; end if;
  if p_modo = 'coleta' and p_fonte is null and not exists (
      select 1 from public.fontes where base_id = p_base and ativa
        and (p_instituicao is null or instituicao_id = p_instituicao)) then
    raise exception 'Não há seções ativas para pesquisar aqui.';
  end if;

  perform pg_advisory_xact_lock(hashtext('coleta:' || p_base::text));

  -- mesma pesquisa já em andamento? acompanha a mesma
  select id into v_id from public.coletas
   where base_id = p_base and status in ('pendente','executando') and criado_em > now() - interval '30 minutes'
     and instituicao_id is not distinct from p_instituicao and fonte_id is not distinct from p_fonte and modo = p_modo
   order by criado_em desc limit 1;
  if v_id is not null then return v_id; end if;

  if not public.eh_admin() then
    select max(criado_em) into v_ultima from public.coletas
     where base_id = p_base and origem = 'manual' and status <> 'erro' and modo = p_modo
       and instituicao_id is not distinct from p_instituicao and fonte_id is not distinct from p_fonte;
    if v_ultima is not null and v_ultima > now() - v_espera then
      raise exception 'Uma pesquisa igual foi feita há pouco. Tente de novo em % minuto(s).',
        greatest(1, ceil(extract(epoch from (v_ultima + v_espera - now())) / 60)::int);
    end if;
  end if;

  insert into public.coletas (base_id, instituicao_id, fonte_id, modo, origem, solicitado_por)
  values (p_base, p_instituicao, p_fonte, p_modo, 'manual', auth.uid()) returning id into v_id;
  perform public._disparar_github(v_id);
  return v_id;
end $$;

-- O botão antigo "Pesquisar agora" (base inteira) continua funcionando.
create or replace function public.solicitar_coleta(base uuid) returns uuid
language sql security definer set search_path = public as $$
  select public.solicitar_pesquisa(base, null, null, 'coleta')
$$;

-- Acompanhar: mesmo de antes + escopo e modo.
create or replace function public.acompanhar_coleta(pedido uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c public.coletas;
  v_codigo int; v_corpo text; v_erro text; v_msg text;
begin
  select * into c from public.coletas where id = pedido;
  if c.id is null or not (public.eh_admin() or (c.base_id is not null and public.pode_ver(c.base_id))) then
    raise exception 'Pesquisa não encontrada.';
  end if;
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
        when v_codigo = 422 then 'O GitHub não aceitou o pedido: o arquivo coletar.yml do repositório precisa estar atualizado (ou confira o ramo em Configurações).'
        when v_erro is not null then 'Não foi possível falar com o GitHub (' || left(v_erro, 120) || ').'
        else 'O GitHub respondeu com erro ' || v_codigo || '.'
      end;
      update public.coletas set status = 'erro', concluido_em = now(), mensagem = v_msg where id = c.id returning * into c;
    end if;
  end if;
  return jsonb_build_object(
    'id', c.id, 'base_id', c.base_id, 'instituicao_id', c.instituicao_id, 'fonte_id', c.fonte_id, 'modo', c.modo,
    'origem', c.origem, 'status', c.status,
    'criado_em', c.criado_em, 'iniciado_em', c.iniciado_em, 'concluido_em', c.concluido_em,
    'fontes_total', c.fontes_total, 'fontes_ok', c.fontes_ok, 'fontes_erro', c.fontes_erro,
    'novos', c.novos, 'mensagem', c.mensagem,
    'github_aceitou', v_codigo between 200 and 299,
    'execucao_url', case when public.eh_admin() then c.execucao_url end
  );
end $$;

revoke all on function public.solicitar_pesquisa(uuid, uuid, uuid, text), public.solicitar_coleta(uuid),
  public.acompanhar_coleta(uuid) from public, anon;
grant execute on function public.solicitar_pesquisa(uuid, uuid, uuid, text), public.solicitar_coleta(uuid),
  public.acompanhar_coleta(uuid) to authenticated;
