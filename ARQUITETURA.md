# Arquitetura do Radar Coletor

Documento técnico: como as peças se encaixam e onde mexer para crescer.

## Visão geral

```
Painel (GitHub Pages, docs/)  ──login──►  Supabase (banco + regras de acesso)
        │  "Pesquisar / Testar / Descobrir"            │
        └──── rpc solicitar_pesquisa ─────────────────►│ confere acesso, registra o pedido
                                                       │ e avisa o GitHub (pg_net + token no Vault)
GitHub Actions (coletar.yml) ◄─────────────────────────┘
   robô Python (robo/)  ── lê os sites ──►  grava itens, situação e relatório no Supabase
   (de hora em hora: todas as bases ativas)
```

Nenhuma chave secreta fica no navegador. O painel usa só a chave pública; as regras do banco (RLS) decidem o que cada pessoa vê. A chave secreta do robô fica nos *Secrets* do GitHub, e o token do GitHub fica no cofre (Vault) do Supabase.

## Modelo de dados

| Tabela | O que guarda |
|---|---|
| `bases` | Clientes (SENAC, Fecomércio, CDL…). Uma base nunca vê a outra. |
| `instituicoes` | Instituições ou portais dentro de uma base: nome, segmento, UF e site. |
| `fontes` | **Seções**: cada página vigiada. Pertence a uma instituição e tem `secao`, `categoria_padrao`, `tipo` e `config` (regras de leitura). |
| `itens` | O que foi encontrado: título, descrição, data, categoria, link, `base_inicial` e `hash_url` (evita repetir o mesmo link entre seções). |
| `coletas` | Cada pesquisa (automática, pelo painel, teste de seção ou descoberta), com o andamento e o resumo. |
| `coletas_fontes` | **Relatório**: o resultado de cada página em cada pesquisa (situação, páginas lidas, encontrados, novidades, repetidos, erros). Guardado por 120 dias. |
| `sugestoes_secoes` | Seções encontradas pelo "Descobrir seções", esperando aprovação. |
| `acessos`, `administradores` | Quem vê qual base, até quando, quais estados e com qual papel. |

### Situação de uma seção

| Situação | Significado |
|---|---|
| `ok` | Encontrou conteúdo **e** gravou. |
| `vazia` | A página abriu, mas nenhum item foi reconhecido. Nunca conta como "funcionando". |
| `parcial` | Encontrou conteúdo, mas parte não pôde ser gravada. |
| `erro` | Não foi possível ler a página. A mensagem explica o motivo. |

### Regras de leitura de uma seção (`fontes.config`)

```json
{
  "incluir": "/cursos/, edital",      // só links que contenham (re:... = expressão regular);
                                      // com este filtro a página é lida inteira, até blocos que parecem menu
  "excluir": "/tag/, login",          // ignora links que contenham
  "area": "#conteudo",                // só dentro desta parte da página (#id, .classe ou tag)
  "max_paginas": 3,                   // segue a paginação (botão "Próxima") até N páginas
  "padrao_paginacao": "?page={n}",    // ou monta o endereço das próximas páginas
  "max_itens": 150,                   // limite por página
  "outros_sites": false,              // aceitar links para outros domínios
  "usar_feed": false                  // forçar o uso do RSS anunciado pela página
}
```

`tipo`: `auto` (recomendado), `rss`, `html` (só links), `js` (abre direto no navegador), `pdf` (documento; versão nova = novidade).

## O robô (`robo/`)

| Arquivo | Papel |
|---|---|
| `leitor.py` | Acesso à rede. Download com modo de conexão segura compatível (servidores antigos; o certificado continua sendo verificado). Também abre o **navegador Chromium** (Playwright) para páginas em JavaScript e respeita o robots.txt. **Não contorna bloqueios** (veja abaixo). |
| `extrator.py` | Entende o conteúdo sem acessar a rede: links com título, descrição e data (pelo bloco onde o link está), RSS/Atom, PDF, paginação, **descoberta de seções** e **classificação por categoria**. |
| `coletar.py` | Orquestra o trabalho. Na fase 1, lê as páginas em paralelo; na fase 2, abre num navegador as que precisam. Depois grava sem repetir e escreve o relatório por página. |

Fluxo de uma seção com `tipo=auto`:
1. Se já tem RSS conhecido, usa o RSS.
2. Se não, baixa a página. Se ela for um feed, lê como feed. Se não, lê os links, aplicando área, filtros e paginação.
3. Na página inicial sem filtros, usa o RSS anunciado quando existir.
4. Se não achou nada e a página quase não tem texto (página montada por JavaScript), ou se a conexão segura foi recusada, a seção vai para o navegador.

**Bloqueio de acesso:** se o site responde 401, 403, 406, 429 ou 451, ou entrega uma página de bloqueio (desafio anti-robô, captcha ou "acesso negado"), o robô **não insiste**:
- não muda a identificação;
- não usa o navegador;
- não tenta outro caminho para a mesma página.

A seção fica com **ERRO** e a mensagem "o site bloqueou o acesso", e a coleta segue com as outras fontes. Se o bloqueio acontecer numa página seguinte da paginação, a paginação para ali e o que já foi lido é mantido.
5. Aplica as palavras-chave e decide a situação: `ok`, `vazia` ou `erro`.

**Não repetir:** dentro da mesma seção, vale a chave única `(fonte_id, chave)`. Entre seções da mesma base, vale o `hash_url`: um link já guardado por outra seção é contado como "repetido" e não é gravado de novo.

**Resumos das novidades (grátis, sem IA):** depois de gravar, o robô abre a página de cada **novidade** e guarda um resumo:
- nas páginas, a descrição que o próprio site publica (meta description ou Open Graph) ou, se ela não existir ou for genérica, os primeiros parágrafos do texto, fora de menus e rodapé;
- nos PDFs, o começo do texto do documento.

Ele aproveita também a data de publicação da matéria, se faltar. Regras:
- só novidades, nunca a base inicial;
- só quando o resumo que veio da lista é curto (menos de 80 letras);
- no máximo 80 por execução (variável `MAX_RESUMOS`);
- uma única tentativa por página, respeitando o robots.txt e a regra de bloqueio: se a página bloquear, o item fica só com o título.

Se a fase de resumos falhar, ela é pulada e a coleta e o relatório seguem normalmente.

**Primeira leitura:** quando uma seção é lida pela primeira vez, o que já existia vira `base_inicial`, para não inundar as novidades. As novidades de verdade começam na leitura seguinte.

**Compatibilidade:** se o banco ainda não tiver a parte 3, o robô detecta isso e trabalha no modo antigo.

## Novo segmento sem robô novo

O robô é o mesmo para qualquer portal. Para um segmento novo, como uma prefeitura, uma câmara ou um portal de notícias:
1. Crie a instituição com o segmento (texto livre).
2. Use **Descobrir seções**, que reconhece menus de notícias, política, polícia, educação, cultura, esportes, concursos, editais e diário oficial, ou cadastre as seções à mão.
3. Se uma seção trouxer lixo, ajuste `incluir`, `excluir` ou `area`. Se a página for em JavaScript, ela é aberta no navegador automaticamente.

Para ensinar categorias ou seções novas ao robô, edite as listas `CATEGORIAS` e `SECOES_CONHECIDAS` em `robo/extrator.py`.

## Migrações SQL (`supabase/`)

| Arquivo | Conteúdo |
|---|---|
| `banco.sql` | Estrutura inicial: bases, fontes, itens, acessos e regras. |
| `02-pesquisa-pelo-painel.sql` | Pesquisas, disparo seguro do GitHub e permissões do robô. |
| `03-instituicoes-e-secoes.sql` | Instituições, seções, relatório por página, sugestões e pedidos com escopo. **Só acrescenta.** As fontes existentes viram a seção "Página inicial" da sua instituição. |
| `04-piloto-senac-acre.sql` | Piloto: corrige o site do Acre (portal.ac.senac.br) e cadastra PSG e Trabalhe Conosco. |

Todas podem ser rodadas de novo sem efeito colateral.

## Testes feitos nesta versão

- **Migrações:** rodadas duas vezes num Postgres local com dados simulando o banco atual. Itens, pesquisas e acessos ficaram intactos e todas as fontes ganharam uma instituição.
- **Permissões:**
  - leitor não testa seção nem descobre seções;
  - gestor não mistura bases;
  - quem tem só alguns estados liberados não vê instituições, relatórios nem sugestões de outros;
  - o botão antigo continua funcionando.
- **Robô:** testado com sites montados para cada caso:
  - menu com seções;
  - cartões com "Baixar";
  - datas em vários formatos;
  - paginação;
  - página em JavaScript (navegador real);
  - PDF com versão nova;
  - site que bloqueia robôs (vira ERRO, sem nova tentativa);
  - página sem itens ("vazia");
  - 404;
  - repetição entre seções;
  - teste de seção pausada;
  - banco antigo.
- **Painel:** testado no navegador com banco simulado:
  - cartões por instituição, sugestões e aceitar/ignorar;
  - nova instituição e nova seção com opções avançadas;
  - Testar, Descobrir e pesquisar por instituição;
  - relatórios com detalhe por página;
  - pacote SENAC;
  - visão do leitor;
  - modo antigo.
