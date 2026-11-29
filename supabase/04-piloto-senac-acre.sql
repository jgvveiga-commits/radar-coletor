-- =====================================================================
-- RADAR COLETOR — Parte 4: piloto SENAC Acre
-- Rode DEPOIS do 03-instituicoes-e-secoes.sql. Pode rodar de novo.
--
-- - Corrige o endereço do SENAC Acre: o site certo é portal.ac.senac.br
--   (www.ac.senac.br dava erro de conexão segura).
-- - Cadastra as seções confirmadas. As demais (agenda de cursos, EAD,
--   Jovem Aprendiz, notícias...) aparecem com o botão "Descobrir seções".
-- Não apaga nada.
-- =====================================================================
do $$
declare
  v_base uuid;
  v_inst uuid;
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

  -- Página inicial: troca o endereço antigo pelo correto (se ainda não existir o novo)
  update public.fontes set url = 'https://portal.ac.senac.br/', feed_descoberto = null,
         instituicao_id = v_inst, secao = coalesce(secao, 'Página inicial')
   where base_id = v_base and url in ('https://www.ac.senac.br/', 'https://ac.senac.br/', 'http://www.ac.senac.br/')
     and not exists (select 1 from public.fontes where base_id = v_base and url = 'https://portal.ac.senac.br/');

  insert into public.fontes (base_id, instituicao_id, nome, secao, uf, url, tipo, categoria_padrao, config) values
    (v_base, v_inst, 'SENAC Acre – Página inicial', 'Página inicial', 'AC',
       'https://portal.ac.senac.br/', 'auto', null, '{}'::jsonb),
    (v_base, v_inst, 'SENAC Acre – Cursos gratuitos (PSG)', 'Cursos gratuitos (PSG) e editais', 'AC',
       'https://portal.ac.senac.br/psg', 'auto', 'Cursos gratuitos', '{"max_paginas": 3}'::jsonb),
    (v_base, v_inst, 'SENAC Acre – Trabalhe Conosco', 'Trabalhe Conosco e processos seletivos', 'AC',
       'https://portal.ac.senac.br/trabalhe-conosco', 'auto', 'Vagas e seleções', '{"max_paginas": 3}'::jsonb)
  on conflict (base_id, url) do update
     set instituicao_id = excluded.instituicao_id,
         secao = coalesce(public.fontes.secao, excluded.secao),
         categoria_padrao = coalesce(public.fontes.categoria_padrao, excluded.categoria_padrao);

  raise notice 'Piloto SENAC Acre pronto.';
end $$;
