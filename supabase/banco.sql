-- =====================================================================
-- RADAR COLETOR — estrutura do banco (Supabase)
-- Cole tudo no Supabase: SQL Editor → New query → Run. Pode rodar de novo
-- sem perder dados (só cria o que falta e atualiza as regras).
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- Tabelas -------------------------------------------------

-- Donos da plataforma (você). Veem e controlam tudo.
create table if not exists public.administradores (
  user_id uuid primary key references auth.users(id) on delete cascade,
  criado_em timestamptz not null default now()
);

-- Bases = clientes/instituições (SENAC, Fecomércio, CDL Itabaiana...). Uma não vê a outra.
create table if not exists public.bases (
  id uuid primary key default gen_random_uuid(),
  nome text not null unique check (length(trim(nome)) > 1),
  descricao text,
  ativa boolean not null default true,
  criado_em timestamptz not null default now()
);

-- Fontes = páginas que o robô vigia, cada uma pertence a uma base.
create table if not exists public.fontes (
  id uuid primary key default gen_random_uuid(),
  base_id uuid not null references public.bases(id) on delete cascade,
  nome text not null check (length(trim(nome)) > 1),
  uf text not null default 'BR' check (uf ~ '^[A-Z]{2}$'),
  url text not null check (url ~* '^https?://[^\s/$.?#].[^\s]*$'),
  tipo text not null default 'auto' check (tipo in ('auto','rss','html')),
  palavras_chave text[] not null default '{}',
  ativa boolean not null default true,
  observacoes text,
  criado_em timestamptz not null default now(),
  -- preenchido pelo robô
  feed_descoberto text,
  primeira_coleta timestamptz,
  ultima_verificacao timestamptz,
  ultima_ok timestamptz,
  situacao text,
  metodo text,
  encontrados integer,
  novos integer,
  mensagem text,
  unique (base_id, url)
);

-- Itens coletados.
create table if not exists public.itens (
  id bigint generated always as identity primary key,
  base_id uuid not null references public.bases(id) on delete cascade,
  fonte_id uuid not null references public.fontes(id) on delete cascade,
  chave text not null,
  titulo text not null,
  url text not null,
  resumo text,
  categoria text not null default 'Outros',
  uf text not null default 'BR',
  publicado_em timestamptz,
  visto_em timestamptz not null default now(),
  base_inicial boolean not null default false,
  unique (fonte_id, chave)
);
create index if not exists itens_base_visto on public.itens (base_id, visto_em desc);
create index if not exists itens_visto on public.itens (visto_em desc);

-- Acessos = quem pode ver qual base, até quando, e quais estados.
create table if not exists public.acessos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  base_id uuid not null references public.bases(id) on delete cascade,
  nome text,
  email text,
  papel text not null default 'leitor' check (papel in ('leitor','gestor')),
  ufs text[] not null default '{}',          -- vazio = todos os estados da base
  valido_ate date,                           -- vazio = sem prazo
  bloqueado boolean not null default false,
  criado_em timestamptz not null default now(),
  unique (user_id, base_id)
);

-- ---------- Consistência: item sempre herda base e UF da sua fonte ----
create or replace function public.itens_herdar_fonte() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select f.base_id, f.uf into new.base_id, new.uf from public.fontes f where f.id = new.fonte_id;
  if new.base_id is null then raise exception 'fonte inexistente'; end if;
  return new;
end $$;
drop trigger if exists itens_herdar_fonte on public.itens;
create trigger itens_herdar_fonte before insert or update of fonte_id on public.itens
  for each row execute function public.itens_herdar_fonte();

-- ---------- Funções de permissão --------------------------------------
create or replace function public.hoje_brasilia() returns date
language sql stable as $$ select (now() at time zone 'America/Sao_Paulo')::date $$;

create or replace function public.eh_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.administradores where user_id = auth.uid())
$$;

-- Acesso válido: não bloqueado, dentro da validade e base ativa.
create or replace function public.pode_ver(b uuid, estado text default null) returns boolean
language sql stable security definer set search_path = public as $$
  select public.eh_admin() or exists (
    select 1 from public.acessos a join public.bases x on x.id = a.base_id
    where a.user_id = auth.uid() and a.base_id = b and x.ativa and not a.bloqueado
      and (a.valido_ate is null or a.valido_ate >= public.hoje_brasilia())
      and (estado is null or cardinality(a.ufs) = 0 or estado = any(a.ufs))
  )
$$;

create or replace function public.eh_gestor(b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.eh_admin() or exists (
    select 1 from public.acessos a join public.bases x on x.id = a.base_id
    where a.user_id = auth.uid() and a.base_id = b and x.ativa and not a.bloqueado and a.papel = 'gestor'
      and (a.valido_ate is null or a.valido_ate >= public.hoje_brasilia())
  )
$$;

-- Admin: achar usuário já existente pelo e-mail (para dar acesso a mais de uma base).
create or replace function public.admin_buscar_usuario(email_busca text) returns uuid
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.eh_admin() then raise exception 'sem permissão'; end if;
  return (select id from auth.users where lower(email) = lower(trim(email_busca)) limit 1);
end $$;

-- Admin: trocar a senha de um usuário.
create or replace function public.admin_definir_senha(usuario uuid, nova_senha text) returns void
language plpgsql security definer set search_path = public, auth, extensions as $$
begin
  if not public.eh_admin() then raise exception 'sem permissão'; end if;
  if length(nova_senha) < 8 then raise exception 'a senha precisa ter pelo menos 8 caracteres'; end if;
  update auth.users set encrypted_password = extensions.crypt(nova_senha, extensions.gen_salt('bf')), updated_at = now()
   where id = usuario;
end $$;

revoke all on function public.admin_buscar_usuario(text) from public, anon;
revoke all on function public.admin_definir_senha(uuid, text) from public, anon;
grant execute on function public.admin_buscar_usuario(text), public.admin_definir_senha(uuid, text),
  public.eh_admin(), public.pode_ver(uuid, text), public.eh_gestor(uuid) to authenticated;

-- ---------- Regras de acesso (RLS) ------------------------------------
alter table public.administradores enable row level security;
alter table public.bases enable row level security;
alter table public.fontes enable row level security;
alter table public.itens enable row level security;
alter table public.acessos enable row level security;

revoke all on public.administradores, public.bases, public.fontes, public.itens, public.acessos from anon;
grant select on public.administradores to authenticated;
grant select, insert, update, delete on public.bases, public.fontes, public.acessos to authenticated;
grant select, delete on public.itens to authenticated;

drop policy if exists adm_ver on public.administradores;
create policy adm_ver on public.administradores for select to authenticated using (user_id = auth.uid());

drop policy if exists bases_ver on public.bases;
drop policy if exists bases_admin on public.bases;
create policy bases_ver on public.bases for select to authenticated using (public.pode_ver(id));
create policy bases_admin on public.bases for all to authenticated using (public.eh_admin()) with check (public.eh_admin());

drop policy if exists fontes_ver on public.fontes;
drop policy if exists fontes_inserir on public.fontes;
drop policy if exists fontes_editar on public.fontes;
drop policy if exists fontes_apagar on public.fontes;
create policy fontes_ver on public.fontes for select to authenticated using (public.pode_ver(base_id, uf));
create policy fontes_inserir on public.fontes for insert to authenticated with check (public.eh_gestor(base_id));
create policy fontes_editar on public.fontes for update to authenticated using (public.eh_gestor(base_id)) with check (public.eh_gestor(base_id));
create policy fontes_apagar on public.fontes for delete to authenticated using (public.eh_gestor(base_id));

drop policy if exists itens_ver on public.itens;
drop policy if exists itens_apagar on public.itens;
create policy itens_ver on public.itens for select to authenticated using (public.pode_ver(base_id, uf));
create policy itens_apagar on public.itens for delete to authenticated using (public.eh_admin());

drop policy if exists acessos_ver on public.acessos;
drop policy if exists acessos_admin on public.acessos;
create policy acessos_ver on public.acessos for select to authenticated using (public.eh_admin() or user_id = auth.uid());
create policy acessos_admin on public.acessos for all to authenticated using (public.eh_admin()) with check (public.eh_admin());

-- =====================================================================
-- DEPOIS de criar sua conta no painel, rode UMA VEZ trocando o e-mail
-- (isso faz de você o dono da plataforma):
--
--   insert into public.administradores (user_id)
--   select id from auth.users where email = 'SEU-EMAIL@exemplo.com';
-- =====================================================================
