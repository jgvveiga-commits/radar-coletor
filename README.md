# Radar Coletor

Plataforma online, com o seu domínio, que vigia sites de instituições e portais (SENAC, Fecomércio, CDLs, prefeituras, câmaras, portais de notícias…) e mostra as novidades de cada um.

**Organização:** `Base (cliente) → Instituição → Seções`. Cada seção é uma página vigiada do site, como Agenda de cursos, Cursos gratuitos, Editais, EAD, Jovem Aprendiz, Trabalhe Conosco ou Notícias. Detalhes técnicos em [ARQUITETURA.md](ARQUITETURA.md).

- **Bases separadas:** cada cliente vê só a própria base. A separação é feita dentro do banco de dados, então não dá para burlar pela página.
- **Instituições e seções editáveis pelo painel:** você cadastra, edita, pausa, exclui e **testa** cada seção, sem mexer em código. O botão **Descobrir seções** faz o robô visitar o site e sugerir as seções que encontrar.
- **Robô que lê qualquer tipo de página:** sites comuns, RSS, páginas montadas por JavaScript (com navegador de verdade), paginação e PDFs. Ele pega título, descrição, data, categoria e link, e não repete o mesmo link entre seções.
- **Resumo de cada novidade:** o robô abre a matéria nova e guarda um resumo (a descrição do próprio site ou os primeiros parágrafos; nos editais em PDF, o começo do documento), para você decidir se vale abrir.
- **Relatórios por página:** cada pesquisa mostra o resultado de cada seção:
  - **OK:** encontrou e gravou;
  - **Vazia:** abriu, mas não achou nada;
  - **Erro:** não abriu.
- **Controle total dos acessos:** para cada pessoa você define senha, validade, base, estados liberados e papel. Você pode bloquear, renovar (+30 dias), trocar a senha ou remover quando quiser. Bloqueio e vencimento valem na hora.
- **Robô automático** de hora em hora, e botão **Pesquisar agora** no painel, para pesquisar uma base na hora sem entrar no GitHub.

## Custos

| Peça | Serviço | Custo |
|---|---|---|
| Banco de dados e login | Supabase (plano Free) | R$ 0 |
| Robô de hora em hora | GitHub Actions (repositório público) | R$ 0 |
| Hospedagem do painel | GitHub Pages | R$ 0 |
| Domínio | Um subdomínio do domínio que você já tem, como `radar.brasilempautas.com` | R$ 0 |

Se preferir um domínio próprio novo (por exemplo `radarcoletor.com.br`), basta registrá-lo e seguir o mesmo passo 5.

**O repositório pode ser público?** Pode. O código não guarda senha nem dado de cliente: os dados ficam no Supabase, protegidos pelas regras do banco. A chave secreta fica escondida nos *Secrets* do GitHub.

---

## Passo a passo (uma vez só, cerca de 30 minutos)

### 1. Supabase: criar o banco
1. Crie uma conta em **supabase.com** e clique em **New project**. Use o nome `radar-coletor`, crie uma senha forte para o banco (guarde-a) e escolha a região **South America (São Paulo)**.
2. Abra **SQL Editor → New query**, cole todo o conteúdo do arquivo `supabase/banco.sql` e clique em **Run**. Deve aparecer "Success". Depois faça o mesmo, nesta ordem, com `supabase/02-pesquisa-pelo-painel.sql`, `supabase/03-instituicoes-e-secoes.sql` e (opcional, piloto) `supabase/04-piloto-senac-acre.sql`.
3. Em **Authentication → Sign In / Providers → Email**, **desligue "Confirm email"** e salve. Assim, as contas que você cria no painel já funcionam na hora.
4. Em **Project Settings → API Keys**, anote:
   - o **Project URL** (`https://xxxx.supabase.co`), que fica em Project Settings → Data API;
   - a chave **publishable** (ou **anon**), que é a chave pública e vai no site;
   - a chave **secret** (ou **service_role**), que é a chave secreta e vai **só** no GitHub. Nunca coloque essa no site.

### 2. GitHub: enviar os arquivos
1. Crie um repositório **público** chamado `radar-coletor`.
2. Envie todos os arquivos desta pasta, incluindo a pasta `.github`.
   - Se a pasta `.github` sumir: clique em **Add file → Create new file**, escreva o nome `.github/workflows/coletar.yml` e cole o conteúdo desse arquivo.
3. Edite `docs/config.js` (clicando no lápis) e preencha o **Project URL** e a **chave pública**. Clique em **Commit**.

### 3. GitHub: guardar a chave secreta do robô
Vá em **Settings → Secrets and variables → Actions → New repository secret** e crie dois secrets:
- `SUPABASE_URL` = o Project URL
- `SUPABASE_SERVICE_KEY` = a chave **secret / service_role**

### 4. Publicar o painel
Vá em **Settings → Pages**. Em **Source**, escolha **Deploy from a branch**. Em **Branch**, escolha `main` e a pasta `/docs`, e salve. Em 1 ou 2 minutos, o painel abre em `https://SEU-USUARIO.github.io/radar-coletor/`.

### 5. Seu domínio
Exemplo com `radar.brasilempautas.com`:
1. No painel de DNS do seu domínio (onde ele está registrado ou hospedado), crie um registro **CNAME**: nome `radar`, valor `SEU-USUARIO.github.io`.
2. No GitHub, em **Settings → Pages → Custom domain**, digite `radar.brasilempautas.com` e salve. Quando aparecer a opção, marque **Enforce HTTPS** (o cadeado é grátis).
3. No Supabase, em **Authentication → URL Configuration**:
   - em **Site URL**, coloque `https://radar.brasilempautas.com`;
   - em **Redirect URLs**, adicione esse mesmo endereço.

   Isso faz o link de "esqueci minha senha" voltar para o seu domínio.

### 6. Virar o dono da plataforma
1. Crie a sua conta: no Supabase, vá em **Authentication → Users → Add user → Create new user**, informe seu e-mail e senha e marque **Auto Confirm User**.
2. No **SQL Editor**, rode o comando abaixo trocando o e-mail:
   ```sql
   insert into public.administradores (user_id)
   select id from auth.users where email = 'SEU-EMAIL@exemplo.com';
   ```
3. Entre no painel. Você vai ver as abas **Bases** e **Usuários**.

### 7. Começar a usar
1. Na aba **Bases**, crie "SENAC".
2. Na aba **Fontes**, escolha a base SENAC no filtro e clique em **+ Pacote SENAC**. Isso cadastra as 29 fontes de uma vez: o Nacional, os 27 estados e o site de cursos gratuitos de Sergipe.
3. No GitHub, vá em **Actions → Coletar novidades → Run workflow** para rodar a primeira coleta agora. Depois disso, ela roda sozinha de hora em hora.
4. Na aba **Fontes**, veja quais sites deram erro. A mensagem explica o motivo (veja a tabela abaixo).
5. Na aba **Usuários**, clique em **+ Novo acesso** e preencha nome, e-mail, senha inicial, base, validade e, se quiser, os estados liberados. Depois mande para a pessoa o endereço do painel, o e-mail e a senha.

Na **primeira leitura** de cada fonte, o que já existia no site vira "base inicial" e não aparece como novidade. As novidades de verdade começam na passagem seguinte.

---

## Botão "Pesquisar agora"

Qualquer pessoa com acesso válido a uma base pode pedir uma pesquisa daquela base pelo painel, sem entrar no GitHub. O painel mostra o andamento ("solicitada", "robô trabalhando", "concluída") e as novidades aparecem sozinhas no fim.

**Como funciona, com segurança:**
- O painel só faz o pedido ao banco.
- O banco confere se a pessoa tem acesso válido àquela base. Quem não tem, ou está vencido ou bloqueado, é recusado.
- Depois disso, o próprio banco avisa o GitHub para rodar o robô **só daquela base**.
- O token do GitHub fica no **cofre do Supabase (Vault)**. Ele não aparece no site, e nenhum usuário consegue lê-lo, nem você pelo painel.
- Dois cliques seguidos viram um pedido só.
- Entre um pedido e outro da mesma base há um intervalo de 5 minutos (para o administrador não há limite).
- Se o GitHub demorar a começar, a coleta automática da hora seguinte dá o pedido como atendido.

**Configurar (uma vez):**
1. Rode `supabase/02-pesquisa-pelo-painel.sql` no SQL Editor do Supabase.
2. Crie um token no GitHub: foto do perfil → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
   - **Repository access:** *Only select repositories*, marcando só o repositório do Radar.
   - **Permissions → Repository permissions:** **Actions: Read and write**. O resto fica sem acesso.
   - **Validade:** por exemplo, 1 ano. Anote a data, porque, quando o token vencer, o painel avisa que ele foi recusado e basta gerar outro.
3. No painel, vá na aba **Configurações**, preencha o repositório (`usuario/radar-coletor`), o ramo (`main`) e o token, e clique em **Salvar**.
4. Teste: na aba **Novidades**, clique em **Pesquisar agora**.

A coleta automática de hora em hora continua igual, para todas as bases ativas. O robô também mantém o GitHub sem desligar a tarefa automática por inatividade.

## Instituições e seções

Na aba **Fontes**, cada instituição aparece num cartão com as suas seções.

| Botão | O que faz | Quem pode |
|---|---|---|
| **+ Instituição** | Cadastra um órgão ou portal: nome, segmento, estado e site. | Gestor e administrador |
| **+ Seção** | Cadastra uma página do site, com categoria fixa opcional e opções avançadas: filtro de links, área da página, paginação e palavras-chave. | Gestor e administrador |
| **Descobrir seções** | O robô visita o site e sugere as seções. Você clica em **Adicionar** ou **Ignorar**. | Gestor e administrador |
| **Testar** | Lê só aquela seção na hora e mostra o resultado (funciona até com a seção pausada). | Gestor e administrador |
| **Pesquisar** | Pesquisa agora todas as seções da instituição. | Todos com acesso |
| **Pausar / Ativar / Excluir** | Vale para a seção ou para a instituição inteira. | Gestor e administrador |

**Situações de uma seção:**

| Situação | Significado |
|---|---|
| **OK** | Encontrou conteúdo e gravou. |
| **Vazia** | A página abriu, mas nenhum item foi reconhecido. Confira o endereço ou ajuste as opções avançadas. |
| **Parcial** | Parte não pôde ser gravada. |
| **Erro** | Não abriu. A mensagem diz o motivo. |

**Aplicar o modelo a outras instituições (exemplo: os 28 SENACs):**
1. Abra o cartão da instituição e clique em **Descobrir seções**.
2. Revise as sugestões e clique em **Adicionar todas**, ou adicione uma por uma.
3. Clique em **Testar** em cada seção nova e veja a situação.
4. Se uma seção vier **Vazia** ou trouxer itens que não interessam, use **Editar → Opções avançadas** e preencha "Só links que contenham" ou "Área da página".

**Primeira leitura:** quando uma seção é lida pela primeira vez, o que já existia vira "base inicial". As novidades aparecem a partir da leitura seguinte. Para ver tudo, marque **Incluir itens da 1ª leitura** na aba Novidades.

## Relatórios

A aba **Relatórios** lista as pesquisas (automáticas, pelo painel, testes e descobertas). Clique em **Ver páginas** para ver, seção por seção, a situação, as páginas lidas, os itens encontrados, as novidades, os repetidos e os erros. Cada pessoa vê só o que pertence às bases e aos estados que ela pode ver. O histórico fica guardado por 120 dias.

## Papéis

| Quem | O que pode |
|---|---|
| **Você (administrador)** | Tudo: todas as bases, fontes, usuários, validade, bloqueio e senhas |
| **Gestor** | Vê a própria base e cadastra, edita, testa e descobre instituições e seções dela |
| **Leitor** | Vê as novidades, as seções e os relatórios da própria base (só dos estados liberados, se você limitar) e pode clicar em **Pesquisar** |

Uma mesma pessoa pode ter acesso a mais de uma base. Basta criar outro acesso com o mesmo e-mail: a senha dela continua a mesma.

## Conferir se o robô está coletando
No GitHub, vá em **Actions** e clique numa execução de **Coletar novidades**. O **resumo** mostra uma tabela com cada fonte: situação, itens encontrados, novidades e o motivo de cada erro. A execução só fica vermelha se **nenhuma** fonte funcionou, o que indica um problema geral, como uma chave errada. No painel, a mesma informação fica na aba **Fontes**.

## Fonte com erro? O que fazer

| Mensagem | Solução |
|---|---|
| "não foi possível acessar" ou "erro 404" | O endereço mudou. Abra o site no navegador, copie o endereço certo e clique em **Editar** na fonte. |
| "o site deve montar a tela por JavaScript" | Cadastre a página de **notícias** ou de **cursos** do site, ou o RSS (geralmente termina em `/feed`). |
| "robots.txt" | O site pede para robôs não lerem aquela página. Use outra página do mesmo site. |

Uma dica: cadastrar a página de cursos e a de notícias como fontes separadas costuma dar resultados melhores do que vigiar só a página inicial.

## Bom saber
- **Sessão:** ao fechar o navegador, a pessoa precisa entrar de novo. Isso é bom para computador compartilhado.
- **"Esqueci minha senha":** o envio de e-mail grátis do Supabase tem um limite baixo, de poucos e-mails por hora. No dia a dia, é mais prático você usar **Trocar senha** na aba Usuários e informar a nova senha à pessoa.
- **Itens antigos:** o robô apaga itens com mais de 365 dias, para o banco grátis não encher. Para mudar o prazo, crie a variável `DIAS_GUARDADOS` no arquivo do workflow.
- **Frequência:** para mudar, edite a linha `cron` em `.github/workflows/coletar.yml`. Por exemplo, `"17 */3 * * *"` roda a cada 3 horas.
- **Contas sem acesso:** quem criar uma conta por fora não vê nada. Só enxerga dados quem recebeu acesso de você.
