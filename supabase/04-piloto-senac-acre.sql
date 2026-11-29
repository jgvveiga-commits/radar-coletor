-- =====================================================================
-- RADAR COLETOR — Parte 4: piloto SENAC Acre (revisão de 29/11/2026)
-- Rode DEPOIS do 03-instituicoes-e-secoes.sql. Pode rodar de novo.
-- Não apaga nada.
--
-- Validação dos endereços em 29/11/2026, por leitura simples, sem contornar
-- nenhum bloqueio:
--   https://portal.ac.senac.br/psg               → 403 (acesso proibido): NÃO usar
--   https://portal.ac.senac.br/psg/editais       → abriu; lista os editais do PSG (PDFs)
--   https://portal.ac.senac.br/trabalhe-conosco  → abriu; lista os processos seletivos (PDFs)
--   https://portal.ac.senac.br/                  → não foi possível validar (erro na leitura)
--
-- Regra deste arquivo:
--   validada      → seção ATIVA, com observação "validado em 29/11/2026"
--   não validada  → seção PAUSADA, com observação "pendente de validação".
--                   O robô não a lê. Use "Testar" no painel (funciona com a
--                   seção pausada) ou "Descobrir seções", e ative só se funcionar.
-- =====================================================================
do $$
declare
  v_base uuid;
  v_inst uuid;
  v_psg_antiga uuid;
  v_editais uuid;
begin
  select id into v_base from public.bases where nome ilike 'SENAC' order by criado_em limit 1;
  if v_base is null then
    raise notice 'Base SENAC não encontrada: nada a fazer.';
    return;
  end if;

  insert into public.instituicoes (base_id, nome, segmento, uf, site)
  values (v_base, 'SENAC Acre', 'Educação', 'AC', 'https://portal.ac.senac.br/')
  on conflict (base_id, nome) do update set site = excluded.site, segmento = excluded.segmento
  returning id into v_inst;

  -- ---------------------------------------------------------------
  -- 1) Cursos gratuitos (PSG): editais — VALIDADA
  --    Se a versão anterior deste arquivo cadastrou /psg (que dá 403),
  --    a mesma seção passa a apontar para /psg/editais (o histórico é mantido).
  --    Se as duas já existirem, /psg é só pausada (não é apagada).
  -- ---------------------------------------------------------------
  select id into v_psg_antiga from public.fontes where base_id = v_base and url = 'https://portal.ac.senac.br/psg';
  select id into v_editais    from public.fontes where base_id = v_base and url = 'https://portal.ac.senac.br/psg/editais';

  if v_psg_antiga is not null and v_editais is null then
    update public.fontes
       set url = 'https://portal.ac.senac.br/psg/editais', feed_descoberto = null,
           instituicao_id = v_inst, ativa = true
     where id = v_psg_antiga;
    v_editais := v_psg_antiga;
  elsif v_psg_antiga is not null then
    update public.fontes
       set ativa = false,
           observacoes = 'Pausada em 29/11/2026: https://portal.ac.senac.br/psg retorna 403 (acesso proibido). Substituída pela seção de editais (/psg/editais).'
     where id = v_psg_antiga;
  end if;

  if v_editais is null then
    insert into public.fontes (base_id, instituicao_id, nome, secao, uf, url, tipo, categoria_padrao, config)
    values (v_base, v_inst, 'SENAC Acre – Cursos gratuitos (PSG) – Editais', 'Cursos gratuitos (PSG) – Editais', 'AC',
            'https://portal.ac.senac.br/psg/editais', 'auto', 'Cursos gratuitos', '{}'::jsonb)
    returning id into v_editais;
  end if;

  -- A lista tem mais de 125 editais em PDF numa página só: sem paginação,
  -- limite de itens maior e só os PDFs da pasta de arquivos do PSG.
  update public.fontes
     set nome = 'SENAC Acre – Cursos gratuitos (PSG) – Editais',
         secao = 'Cursos gratuitos (PSG) – Editais',
         categoria_padrao = coalesce(categoria_padrao, 'Cursos gratuitos'),
         config = '{"incluir": "/psg/assets/arquivos/", "max_itens": 400}'::jsonb,
         observacoes = 'Endereço validado em 29/11/2026: a página abriu sem erro e lista os editais do PSG em PDF.'
   where id = v_editais;

  -- ---------------------------------------------------------------
  -- 2) Trabalhe Conosco — VALIDADA
  --    Os processos seletivos ficam numa página só (abas Aberto / Em andamento /
  --    Fechados), com comunicados em PDF. A inscrição é em outro site (TOTVS),
  --    que o robô não segue.
  -- ---------------------------------------------------------------
  insert into public.fontes (base_id, instituicao_id, nome, secao, uf, url, tipo, categoria_padrao, config)
  values (v_base, v_inst, 'SENAC Acre – Trabalhe Conosco', 'Trabalhe Conosco e processos seletivos', 'AC',
          'https://portal.ac.senac.br/trabalhe-conosco', 'auto', 'Vagas e seleções', '{}'::jsonb)
  on conflict (base_id, url) do update
     set instituicao_id = excluded.instituicao_id,
         secao = coalesce(public.fontes.secao, excluded.secao),
         categoria_padrao = coalesce(public.fontes.categoria_padrao, excluded.categoria_padrao);

  update public.fontes
     set config = '{"max_itens": 300}'::jsonb,
         observacoes = 'Endereço validado em 29/11/2026: a página abriu sem erro e lista os processos seletivos.'
   where base_id = v_base and url = 'https://portal.ac.senac.br/trabalhe-conosco';

  -- ---------------------------------------------------------------
  -- 3) Página inicial — NÃO VALIDADA → pendente
  --    Não troca nenhum endereço que já exista. Se ainda não houver a página
  --    inicial do portal, ela é cadastrada PAUSADA, para "Testar" antes de ativar.
  -- ---------------------------------------------------------------
  -- Se a versão anterior deste arquivo já a cadastrou (sem validação) e o robô
  -- nunca conseguiu lê-la, ela volta a ficar pendente. Se o robô já leu com
  -- sucesso (ultima_ok preenchida), está validada na prática e fica como está.
  update public.fontes
     set ativa = false,
         observacoes = 'Pendente de validação (29/11/2026): a leitura da página inicial falhou. Use "Testar" e ative só se funcionar.'
   where base_id = v_base and url = 'https://portal.ac.senac.br/'
     and ultima_ok is null and observacoes is null;

  if not exists (select 1 from public.fontes where base_id = v_base and url = 'https://portal.ac.senac.br/') then
    insert into public.fontes (base_id, instituicao_id, nome, secao, uf, url, tipo, categoria_padrao, config, ativa, observacoes)
    values (v_base, v_inst, 'SENAC Acre – Página inicial', 'Página inicial', 'AC',
            'https://portal.ac.senac.br/', 'auto', null, '{}'::jsonb, false,
            'Pendente de validação (29/11/2026): a leitura da página inicial falhou. Use "Testar" e ative só se funcionar.');
  end if;

  raise notice 'Piloto SENAC Acre pronto: editais do PSG e Trabalhe Conosco ativos; página inicial pendente.';
end $$;
