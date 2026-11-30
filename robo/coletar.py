#!/usr/bin/env python3
"""Robô Coletor Universal — orquestra a coleta e grava no Supabase.

Para cada seção (fonte) ativa:
  1. lê a página (RSS, links da página, PDF; segue a paginação se configurado);
  2. se a página só funciona com JavaScript, abre num navegador;
     se o site BLOQUEIA o acesso (403 etc.), registra ERRO e não insiste;
  3. reconhece os itens (título, descrição, data, link) e a categoria;
  4. grava só o que é novo e não repete o mesmo link entre seções da mesma base;
  5. registra o resultado de CADA página no relatório da pesquisa.

Situação de cada seção:
  ok      encontrou conteúdo e gravou
  vazia   a página abriu, mas nenhum item foi reconhecido
  parcial encontrou conteúdo, mas parte não pôde ser gravada
  erro    não foi possível ler a página

Variáveis de ambiente (no GitHub ficam em Settings → Secrets):
  SUPABASE_URL           endereço do projeto (https://xxxx.supabase.co)
  SUPABASE_SERVICE_KEY   chave secreta (service_role / secret) — nunca no site
Opcionais (vêm dos botões do painel):
  BASE_ID, INSTITUICAO_ID, FONTE_ID   limitam a pesquisa
  PEDIDO_ID                           registro da pesquisa (tabela coletas)
  MODO                                'coleta' (padrão) ou 'descoberta'
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # módulos do robô (python -I não inclui a pasta)
import extrator as X  # noqa: E402
import leitor as L    # noqa: E402

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_CHAVE = os.environ.get("SUPABASE_SERVICE_KEY", "")
DIAS_GUARDADOS = int(os.environ.get("DIAS_GUARDADOS", "365"))
DIAS_RELATORIOS = int(os.environ.get("DIAS_RELATORIOS", "120"))
TRABALHOS_SIMULTANEOS = 8
MAX_RESUMOS_POR_EXECUCAO = int(os.environ.get("MAX_RESUMOS", "80"))   # matérias novas abertas para resumir
RESUMO_BOM = 80                                                       # resumo com isto ou mais já serve
LIMITE_PAGINAS = 10
UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

MSG_VAZIA = ("a página abriu, mas nenhum item foi reconhecido. Confira o endereço da seção "
             "ou ajuste o filtro/área nas opções avançadas.")


def agora() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")

# ============================================================== banco

def banco(metodo: str, caminho: str, corpo=None, prefer: str | None = None):
    cab = {"apikey": SUPABASE_CHAVE, "Content-Type": "application/json", "Accept": "application/json"}
    if SUPABASE_CHAVE.startswith("eyJ"):          # chave antiga (JWT) também vai no Authorization
        cab["Authorization"] = f"Bearer {SUPABASE_CHAVE}"
    if prefer:
        cab["Prefer"] = prefer
    dados = json.dumps(corpo, ensure_ascii=False).encode() if corpo is not None else None
    req = urllib.request.Request(f"{SUPABASE_URL}/rest/v1/{caminho}", data=dados, method=metodo, headers=cab)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            texto = r.read().decode() or "null"
            return json.loads(texto)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"banco respondeu {e.code} em {metodo} {caminho.split('?')[0]}: {e.read().decode()[:300]}") from None


def esquema_novo() -> bool:
    """Parte 3 do banco instalada? Se não, o robô trabalha como antes."""
    try:
        banco("GET", "fontes?select=instituicao_id,secao,categoria_padrao,config,paginas_lidas&limit=1")
        banco("GET", "coletas_fontes?select=id&limit=1")
        return True
    except Exception:  # noqa: BLE001
        return False


class Registro:
    """Anota no banco (tabela coletas) o andamento e o resultado da pesquisa."""

    def __init__(self, pedido_id: str | None, manual: bool):
        self.id = pedido_id
        self.manual = manual
        self.ativo = True
        self.inicio = agora()
        run = os.environ.get("GITHUB_RUN_ID")
        self.url = (f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/"
                    f"{os.environ.get('GITHUB_REPOSITORY')}/actions/runs/{run}") if run else None

    def _salvar(self, campos: dict):
        if not self.ativo or not self.id:
            return
        try:
            banco("PATCH", f"coletas?id=eq.{self.id}", campos, prefer="return=minimal")
        except Exception as e:  # noqa: BLE001
            print("Aviso: não consegui registrar o andamento:", e)

    def comecar(self, total: int):
        campos = {"status": "executando", "iniciado_em": self.inicio, "fontes_total": total, "execucao_url": self.url}
        if self.id:
            self._salvar(campos)
            return
        try:   # coleta automática: cria o próprio registro
            r = banco("POST", "coletas?select=id", {"origem": "automatica", "base_id": None, **campos},
                      prefer="return=representation")
            self.id = r[0]["id"] if r else None
        except Exception as e:  # noqa: BLE001
            self.ativo = False
            print("Aviso: tabela de pesquisas indisponível (rode supabase/02-pesquisa-pelo-painel.sql). Coleta segue normal.", str(e)[:150])

    def terminar(self, ok: int, erro: int, novos: int, mensagem: str | None = None, status: str = "concluida"):
        self._salvar({"status": status, "concluido_em": agora(), "fontes_ok": ok, "fontes_erro": erro,
                      "novos": novos, "mensagem": mensagem})

    def atender_pendentes(self, por_base: dict):
        """Na coleta automática, pedidos manuais parados (ex.: GitHub demorou)
        são dados como atendidos com o resultado da base."""
        if not self.ativo or self.manual:
            return
        try:
            pend = banco("GET", "coletas?select=id,base_id,instituicao_id,fonte_id,modo&status=eq.pendente&origem=eq.manual"
                                f"&criado_em=lt.{urllib.parse.quote(self.inicio)}")
        except Exception:  # noqa: BLE001
            try:   # banco sem a parte 3
                pend = banco("GET", f"coletas?select=id,base_id&status=eq.pendente&origem=eq.manual&criado_em=lt.{urllib.parse.quote(self.inicio)}")
            except Exception as e:  # noqa: BLE001
                print("Aviso: não consegui atualizar pedidos pendentes:", e)
                return
        for p in pend or []:
            r = por_base.get(p.get("base_id"))
            if not r or p.get("modo", "coleta") != "coleta":
                continue
            try:
                banco("PATCH", f"coletas?id=eq.{p['id']}", {
                    "status": "concluida", "iniciado_em": self.inicio, "concluido_em": agora(),
                    "fontes_total": r["ok"] + r["erro"], "fontes_ok": r["ok"], "fontes_erro": r["erro"], "novos": r["novos"],
                    "mensagem": "Atendida pela coleta automática.", "execucao_url": self.url}, prefer="return=minimal")
            except Exception as e:  # noqa: BLE001
                print("Aviso:", e)


def resumo_github(linhas: list[str]):
    caminho = os.environ.get("GITHUB_STEP_SUMMARY")
    if caminho:
        with open(caminho, "a", encoding="utf-8") as f:
            f.write("\n".join(linhas) + "\n")

# ============================================================== leitura de uma seção

def _novo_resultado(fonte: dict) -> dict:
    return {"situacao": "ok", "metodo": "", "paginas": 0, "itens": [], "mensagem": "", "obs": [],
            "feed": fonte.get("feed_descoberto"), "precisa_js": False, "motivo_js": "", "inicio": time.time()}


def ler_paginas(html: str, url: str, cfg: dict, obter) -> tuple[list[dict], X.LeitorHTML, int, list[str]]:
    """Lê a página e, se configurado, as seguintes (paginação)."""
    max_pag = max(1, min(int(cfg.get("max_paginas") or 1), LIMITE_PAGINAS))
    # Com "Só links que contenham", o próprio filtro já separa o que interessa:
    # a página é lida inteira (inclusive blocos que parecem menu).
    inteira = bool(cfg.get("incluir"))
    leitor = X.ler_html(html, cfg.get("area"), incluir_menus=inteira)
    primeira, obs = leitor, []
    itens, vistos = [], set()
    visitadas = {X.url_canonica(url)}

    def juntar(novos):
        n = 0
        for i in novos:
            c = X.url_canonica(i["url"])
            if c not in vistos:
                vistos.add(c)
                itens.append(i)
                n += 1
        return n

    juntar(X.itens_dos_links(leitor, url, cfg))
    pag, atual = 1, url
    while pag < max_pag:
        prox = X.proxima_pagina(leitor, atual, pag + 1, cfg, visitadas)
        if not prox:
            break
        visitadas.add(X.url_canonica(prox))
        try:
            html, atual = obter(prox)
        except L.SiteBloqueou:
            obs.append(f"página {pag + 1}: o site bloqueou o acesso; paginação interrompida")
            break
        except Exception as e:  # noqa: BLE001
            obs.append(f"página {pag + 1} não abriu ({str(e)[:80]})")
            break
        leitor = X.ler_html(html, cfg.get("area"), incluir_menus=inteira)
        pag += 1
        if juntar(X.itens_dos_links(leitor, atual, cfg)) == 0:
            break
    return itens, primeira, pag, obs


def _obter_direto(url: str) -> tuple[str, str]:
    r = L.baixar(url)
    return r.texto, r.url_final


def coletar_secao(fonte: dict) -> dict:
    """Fase 1 (em paralelo, sem navegador)."""
    r = _novo_resultado(fonte)
    cfg = fonte.get("config") or {}
    tipo = fonte.get("tipo") or "auto"
    url = fonte["url"]
    try:
        if not L.permitido_por_robots(url):
            raise PermissionError("o site pede para robôs não lerem esta página (robots.txt)")
        if tipo == "js":
            r.update(precisa_js=True, motivo_js="seção marcada como página em JavaScript")
            return r

        if tipo == "pdf" or urllib.parse.urlsplit(url).path.lower().endswith(".pdf"):
            resp = L.baixar(url, limite=L.TAMANHO_MAX_PDF)
            r["obs"] += resp.observacoes
            if not resp.bruto[:5].startswith(b"%PDF"):
                raise RuntimeError("o endereço não devolveu um arquivo PDF")
            r.update(itens=X.itens_do_pdf(resp.bruto, resp.url_final), metodo="pdf", paginas=1)
            return r

        if tipo in ("auto", "rss") and r["feed"]:
            try:
                resp = L.baixar(r["feed"])
                itens = X.itens_do_feed(resp.texto, resp.url_final)
                if itens:
                    r.update(itens=itens, metodo="rss", paginas=1)
                    return r
            except Exception:  # noqa: BLE001
                pass
            r["feed"] = None

        resp = L.baixar(url)
        r["obs"] += resp.observacoes
        texto = resp.texto
        if X.parece_feed(texto, resp.tipo):
            r.update(itens=X.itens_do_feed(texto, resp.url_final), metodo="rss", feed=resp.url_final, paginas=1)
            return r
        if tipo == "rss":
            raise RuntimeError("o endereço não é um RSS válido")

        itens, leitor, pag, obs = ler_paginas(texto, resp.url_final, cfg, _obter_direto)
        r["obs"] += obs
        r.update(itens=itens, metodo="links", paginas=pag)
        if cfg.get("area") and not leitor.area_encontrada:
            r["obs"].append(f'área "{cfg["area"]}" não encontrada na página')

        # Página inicial sem filtros: se o site oferece RSS, ele é mais preciso (traz datas).
        caminho = urllib.parse.urlsplit(url).path
        usar_feed = tipo == "auto" and (cfg.get("usar_feed") or (caminho in ("", "/") and not cfg.get("incluir") and not cfg.get("area")))
        if usar_feed:
            for f in leitor.feeds[:2]:
                f_url = urllib.parse.urljoin(resp.url_final, f)
                if "comments" in f_url:
                    continue
                try:
                    r2 = L.baixar(f_url)
                    do_feed = X.itens_do_feed(r2.texto, r2.url_final)
                    if do_feed:
                        r.update(itens=do_feed, metodo="rss", feed=r2.url_final)
                        break
                except Exception:  # noqa: BLE001
                    continue

        if not r["itens"] and tipo == "auto" and (leitor.qtd_texto < 400 or (not leitor.links and leitor.qtd_texto < 1500)):
            r.update(precisa_js=True, motivo_js="a página quase não tem conteúdo sem JavaScript")
    except L.SiteBloqueou as e:
        # Bloqueio de acesso: ERRO, sem tentar outro caminho para a mesma página.
        r.update(situacao="erro", mensagem=str(e), precisa_js=False)
    except urllib.error.HTTPError as e:
        r.update(situacao="erro", mensagem=f"o site respondeu com erro {e.code}" + (" (endereço não existe mais?)" if e.code == 404 else ""))
    except urllib.error.URLError as e:
        razao = str(getattr(e, "reason", e))
        if "SSL" in razao and tipo != "html":
            r.update(precisa_js=True, motivo_js="conexão segura recusada pelo leitor simples")
        else:
            r.update(situacao="erro", mensagem=f"não foi possível acessar o site ({razao[:120]})")
    except Exception as e:  # noqa: BLE001
        r.update(situacao="erro", mensagem=str(e)[:300] or e.__class__.__name__)
    return r


def fase_navegador(pendentes: list[tuple[dict, dict]]):
    """Fase 2 (sequencial): páginas que precisam de navegador."""
    if not pendentes:
        return
    nav = L.Navegador()
    try:
        for fonte, r in pendentes:
            cfg = fonte.get("config") or {}
            if not nav.disponivel():
                r.update(situacao="erro", mensagem=f"precisa de navegador ({r['motivo_js']}), mas {nav.motivo_indisponivel}")
                continue
            try:
                html, final = nav.abrir(fonte["url"])
                itens, leitor, pag, obs = ler_paginas(html, final, cfg, nav.abrir)
                r.update(itens=itens, metodo="js", paginas=pag, precisa_js=False)
                r["obs"] += obs + [f"lida com navegador ({r['motivo_js']})"]
                if cfg.get("area") and not leitor.area_encontrada:
                    r["obs"].append(f'área "{cfg["area"]}" não encontrada na página')
            except L.SiteBloqueou as e:
                r.update(situacao="erro", mensagem=str(e))
            except Exception as e:  # noqa: BLE001
                r.update(situacao="erro", mensagem=f"o navegador não conseguiu abrir a página ({str(e)[:150]})")
    finally:
        nav.fechar()


def finalizar(fonte: dict, r: dict):
    palavras = [p.lower() for p in fonte.get("palavras_chave") or []]
    if palavras and r["itens"]:
        r["itens"] = [i for i in r["itens"] if any(p in f"{i['titulo']} {i.get('resumo', '')} {i['url']}".lower() for p in palavras)]
        if not r["itens"]:
            r["obs"].append("itens encontrados, mas nenhum com as palavras-chave da seção")
    if r["situacao"] != "erro":
        r["situacao"] = "ok" if r["itens"] else "vazia"
        if r["situacao"] == "vazia" and not r["mensagem"]:
            r["mensagem"] = MSG_VAZIA
    r["duracao_s"] = round(time.time() - r["inicio"], 1)

# ============================================================== gravação

def gravar_secao(fonte: dict, r: dict, momento: str, novo: bool, vistos_base: dict) -> tuple[int, int, int, list]:
    """Grava os itens novos. Retorna (gravados, repetidos_em_outras_secoes, novos_que_contam,
    novidades_gravadas) — as novidades vão depois para a fase de resumos."""
    primeira = fonte.get("primeira_coleta") is None
    categoria_padrao = fonte.get("categoria_padrao")
    linhas, chaves = [], set()
    for item in r["itens"]:
        canon = X.url_canonica(item["url"])
        extra = (item["versao"],) if item.get("versao") else ()
        chave = X.hash_curto(fonte["id"], canon, *extra)
        if chave in chaves:
            continue
        chaves.add(chave)
        linha = {
            "fonte_id": fonte["id"], "base_id": fonte["base_id"], "uf": fonte["uf"], "chave": chave,
            "titulo": item["titulo"], "url": item["url"], "resumo": item.get("resumo") or None,
            "categoria": X.classificar(item["titulo"], item["url"], categoria_padrao),
            "publicado_em": item.get("publicado"), "visto_em": momento,
            "base_inicial": primeira,      # 1ª leitura: o que já existia vira "base inicial", não novidade
        }
        if novo:
            linha["hash_url"] = X.hash_curto(fonte["base_id"], canon, *extra)
        linhas.append(linha)

    repetidos = 0
    if novo and linhas:
        # Mesmo link já guardado por OUTRA seção da mesma base? Não repete.
        ja = vistos_base.setdefault(fonte["base_id"], set())
        hashes = [l["hash_url"] for l in linhas]
        for i in range(0, len(hashes), 100):
            lote = ",".join(hashes[i:i + 100])
            existentes = banco("GET", f"itens?select=hash_url&base_id=eq.{fonte['base_id']}&fonte_id=neq.{fonte['id']}&hash_url=in.({lote})")
            ja.update(e["hash_url"] for e in existentes or [])
        antes = len(linhas)
        linhas = [l for l in linhas if l["hash_url"] not in ja]
        repetidos = antes - len(linhas)

    gravados, novidades = 0, []
    por_chave = {l["chave"]: l for l in linhas}
    for i in range(0, len(linhas), 200):
        inseridos = banco("POST", "itens?on_conflict=fonte_id,chave&select=id,chave", linhas[i:i + 200],
                          prefer="resolution=ignore-duplicates,return=representation") or []
        gravados += len(inseridos)
        for ins in inseridos:          # junta o id gravado com os dados da linha
            linha = por_chave.get(ins.get("chave"))
            if linha and ins.get("id") is not None:
                novidades.append({"id": ins["id"], "url": linha["url"], "titulo": linha["titulo"],
                                  "resumo": linha.get("resumo"), "publicado_em": linha.get("publicado_em")})
    if novo:
        vistos_base.setdefault(fonte["base_id"], set()).update(l["hash_url"] for l in linhas)
    return gravados, repetidos, (0 if primeira else gravados), ([] if primeira else novidades)

# ============================================================== resumos das novidades

def resumir_item(item: dict) -> dict | None:
    """Abre a página da novidade e tira um resumo. Respeita robots.txt e NÃO
    insiste se o site bloquear: o item fica só com o título."""
    url = item.get("url")
    if not url:
        return None
    try:
        if not L.permitido_por_robots(url):
            return None
        if urllib.parse.urlsplit(url).path.lower().endswith(".pdf"):
            resp = L.baixar(url, limite=L.TAMANHO_MAX_PDF)
            if not resp.bruto[:5].startswith(b"%PDF"):
                return None
            pdf = X.itens_do_pdf(resp.bruto, resp.url_final)[0]
            texto = pdf.get("resumo") or ""
            return {"resumo": (texto[:417].rsplit(" ", 1)[0] + "…") if len(texto) > 420 else texto, "publicado": pdf.get("publicado")}
        resp = L.baixar(url)
        if "html" not in resp.tipo and resp.tipo:
            return None
        return X.resumo_da_pagina(resp.texto, item.get("titulo", ""))
    except Exception:  # noqa: BLE001  (bloqueio, erro, página fora do ar: fica sem resumo)
        return None


def fase_resumos(novidades: list[dict]) -> tuple[int, int]:
    """Só as novidades (nunca a base inicial), com limite por execução."""
    alvo = [n for n in novidades if len(n.get("resumo") or "") < RESUMO_BOM][:MAX_RESUMOS_POR_EXECUCAO]
    if not alvo:
        return 0, 0
    with ThreadPoolExecutor(6) as pool:
        resultados = list(pool.map(resumir_item, alvo))
    feitos = 0
    for item, res in zip(alvo, resultados):
        if not res or len(res.get("resumo") or "") < 40:
            continue
        campos = {"resumo": res["resumo"]}
        if res.get("publicado") and not item.get("publicado_em"):
            campos["publicado_em"] = res["publicado"]
        try:
            banco("PATCH", f"itens?id=eq.{item['id']}", campos, prefer="return=minimal")
            feitos += 1
        except Exception as e:  # noqa: BLE001
            print("Aviso: não consegui gravar o resumo:", e)
    return feitos, len(alvo)

# ============================================================== descoberta de seções

def descobrir(instituicao_id: str, reg: Registro) -> int:
    inst = (banco("GET", f"instituicoes?id=eq.{instituicao_id}&select=*") or [None])[0]
    if not inst:
        reg.terminar(0, 1, 0, "Instituição não encontrada.", status="erro")
        return 1
    reg.comecar(1)
    cadastradas = banco("GET", f"fontes?instituicao_id=eq.{instituicao_id}&select=url") or []
    sugeridas = banco("GET", f"sugestoes_secoes?instituicao_id=eq.{instituicao_id}&select=url") or []
    ja = {X.url_canonica(x["url"]) for x in cadastradas + sugeridas}
    site = inst.get("site") or (cadastradas[0]["url"] if cadastradas else None)
    if not site:
        reg.terminar(0, 1, 0, "Cadastre o endereço do site da instituição para descobrir seções.", status="erro")
        return 1
    print(f"Descobrindo seções de {inst['nome']} em {site}")
    sugestoes, obs = [], []
    try:
        resp = L.baixar(site)
        sugestoes = X.descobrir_secoes(resp.texto, resp.url_final, ja)
        obs += resp.observacoes
    except L.SiteBloqueou as e:
        reg.terminar(0, 1, 0, f"{inst['nome']}: {e}", status="erro")
        print(f"{inst['nome']}: {e}")
        return 0
    except Exception as e:  # noqa: BLE001
        obs.append(f"leitura simples falhou ({str(e)[:80]})")
    if len(sugestoes) < 3:                 # menu montado por JavaScript? tenta com navegador
        nav = L.Navegador()
        try:
            if nav.disponivel():
                html, final = nav.abrir(site)
                ja2 = ja | {X.url_canonica(s["url"]) for s in sugestoes}
                sugestoes += X.descobrir_secoes(html, final, ja2)
                obs.append("menu lido com navegador")
            else:
                obs.append(nav.motivo_indisponivel or "")
        except L.SiteBloqueou as e:
            obs.append(str(e))
        except Exception as e:  # noqa: BLE001
            obs.append(f"navegador falhou ({str(e)[:80]})")
        finally:
            nav.fechar()
    criadas = 0
    if sugestoes:
        linhas = [{"instituicao_id": instituicao_id, "base_id": inst["base_id"], **s} for s in sugestoes]
        r = banco("POST", "sugestoes_secoes?on_conflict=instituicao_id,url&select=id", linhas,
                  prefer="resolution=ignore-duplicates,return=representation")
        criadas = len(r or [])
    for s in sugestoes:
        print(f"  sugestão: {s['nome']:<35} {s['url']}  [{s['categoria']}]")
    msg = (f"{criadas} seção(ões) sugerida(s) para {inst['nome']}. Revise em Fontes." if criadas
           else f"Nenhuma seção nova encontrada em {inst['nome']}." + (f" ({'; '.join(o for o in obs if o)})" if obs else ""))
    reg.terminar(1, 0, criadas, msg)
    resumo_github([f"## Descoberta de seções — {inst['nome']}", "", msg, "",
                   "| Seção sugerida | Endereço | Categoria |", "|---|---|---|",
                   *[f"| {s['nome']} | {s['url']} | {s['categoria']} |" for s in sugestoes]])
    print(msg)
    return 0

# ============================================================== principal

def main() -> int:
    if not SUPABASE_URL or not SUPABASE_CHAVE:
        print("Faltam SUPABASE_URL e SUPABASE_SERVICE_KEY (no GitHub: Settings → Secrets and variables → Actions).")
        return 1
    env = {k: (os.environ.get(k) or "").strip() or None for k in ("BASE_ID", "INSTITUICAO_ID", "FONTE_ID", "PEDIDO_ID")}
    modo = (os.environ.get("MODO") or "coleta").strip() or "coleta"
    if any(v and not UUID.match(v) for v in env.values()) or modo not in ("coleta", "descoberta"):
        print("Pedido inválido (identificadores fora do formato).")
        return 1
    base_id, inst_id, fonte_id, pedido_id = env["BASE_ID"], env["INSTITUICAO_ID"], env["FONTE_ID"], env["PEDIDO_ID"]
    manual = bool(base_id or inst_id or fonte_id or pedido_id)
    reg = Registro(pedido_id, manual)

    try:
        novo = esquema_novo()
    except Exception:  # noqa: BLE001
        novo = False
    if modo == "descoberta":
        if not (novo and inst_id):
            reg.terminar(0, 1, 0, "Descobrir seções precisa da parte 3 do banco e de uma instituição.", status="erro")
            return 1
        return descobrir(inst_id, reg)

    escopo = ("uma seção" if fonte_id else "uma instituição" if inst_id else "uma base" if base_id else "todas as bases ativas")
    print(f"{'Pesquisa pelo painel' if manual else 'Coleta automática'} — {escopo}." + ("" if novo else " (banco sem a parte 3: modo compatível)"))

    sel = "*,bases!inner(ativa,nome)" + (",instituicoes(nome,ativa,segmento)" if novo else "")
    filtro = "&bases.ativa=eq.true"
    filtro += f"&id=eq.{fonte_id}" if fonte_id else "&ativa=eq.true"   # testar seção funciona mesmo pausada
    if base_id:
        filtro += f"&base_id=eq.{base_id}"
    if inst_id and novo:
        filtro += f"&instituicao_id=eq.{inst_id}"
    try:
        fontes = banco("GET", f"fontes?select={sel}{filtro}&order=nome")
    except Exception as e:  # noqa: BLE001
        print(f"Não consegui ler o banco. Confira SUPABASE_URL e SUPABASE_SERVICE_KEY nos Secrets do GitHub.\nDetalhe: {e}")
        reg.terminar(0, 0, 0, "O robô não conseguiu ler o banco de dados.", status="erro")
        return 1
    if novo and not fonte_id:   # instituição pausada: suas seções ficam de fora
        fontes = [f for f in fontes if not f.get("instituicoes") or f["instituicoes"].get("ativa", True)]

    reg.comecar(len(fontes))
    if not fontes:
        print("Nenhuma seção ativa para pesquisar.")
        reg.terminar(0, 0, 0, "Nenhuma seção ativa para pesquisar.")
        return 0

    with ThreadPoolExecutor(TRABALHOS_SIMULTANEOS) as pool:
        resultados = list(pool.map(coletar_secao, fontes))
    fase_navegador([(f, r) for f, r in zip(fontes, resultados) if r["precisa_js"] and r["situacao"] != "erro"])

    momento = agora()
    totais = {"ok": 0, "vazia": 0, "parcial": 0, "erro": 0}
    total_novos = 0
    por_base: dict = {}
    vistos_base: dict = {}
    relatorio = []
    para_resumir: list[dict] = []
    tabela = ["| Instituição | Seção | Situação | Páginas | Encontrados | Novidades | Repetidos | Observação |",
              "|---|---|---|---|---|---|---|---|"]
    rotulo = {"ok": "✅ OK", "vazia": "⚠️ Vazia", "parcial": "🟠 Parcial", "erro": "❌ Erro"}

    for fonte, r in zip(fontes, resultados):
        finalizar(fonte, r)
        primeira = fonte.get("primeira_coleta") is None
        gravados = repetidos = novos = 0
        if r["situacao"] == "ok":
            try:
                gravados, repetidos, novos, novidades = gravar_secao(fonte, r, momento, novo, vistos_base)
                para_resumir += novidades
            except Exception as e:  # noqa: BLE001
                r["situacao"] = "parcial" if gravados else "erro"
                r["mensagem"] = f"falha ao gravar: {e}"
        if primeira and r["situacao"] == "ok":
            r["obs"].append("1ª leitura: itens guardados como base inicial (novidades a partir da próxima)")
        mensagem = "; ".join(x for x in [r["mensagem"], *r["obs"]] if x)[:900] or None
        status = {
            "ultima_verificacao": momento, "situacao": r["situacao"], "metodo": r["metodo"] or None,
            "encontrados": len(r["itens"]), "novos": novos, "mensagem": mensagem, "feed_descoberto": r.get("feed"),
        }
        if novo:
            status.update(paginas_lidas=r["paginas"], gravados=gravados)
        if r["situacao"] == "ok":
            status["ultima_ok"] = momento
            if primeira:
                status["primeira_coleta"] = momento
        try:
            banco("PATCH", f"fontes?id=eq.{fonte['id']}", status, prefer="return=minimal")
        except Exception as e:  # noqa: BLE001
            print("Aviso: não consegui atualizar a seção:", e)

        totais[r["situacao"]] += 1
        total_novos += novos
        b = por_base.setdefault(fonte["base_id"], {"ok": 0, "erro": 0, "novos": 0})
        b["ok" if r["situacao"] in ("ok", "vazia") else "erro"] += 1
        b["novos"] += novos
        inst_nome = (fonte.get("instituicoes") or {}).get("nome") or fonte["nome"]
        secao = fonte.get("secao") or fonte["nome"]
        relatorio.append({
            "coleta_id": reg.id, "fonte_id": fonte["id"], "base_id": fonte["base_id"], "instituicao": inst_nome,
            "secao": secao, "url": fonte["url"], "uf": fonte.get("uf"), "situacao": r["situacao"], "metodo": r["metodo"] or None,
            "paginas_lidas": r["paginas"], "encontrados": len(r["itens"]), "novos": novos, "gravados": gravados,
            "repetidos": repetidos, "mensagem": mensagem, "duracao_s": r["duracao_s"],
        })
        print(f"[{r['situacao'].upper():<7}] {inst_nome[:28]:<28} {secao[:28]:<28} {r['metodo'] or '-':<5} "
              f"pág={r['paginas']:<2} encontrados={len(r['itens']):<4} novos={novos:<4} repetidos={repetidos:<3} {mensagem or ''}")
        tabela.append(f"| {inst_nome} | {secao} | {rotulo[r['situacao']]} | {r['paginas']} | {len(r['itens'])} | {novos} | {repetidos} | {(mensagem or '').replace('|', '/')[:200]} |")

    try:   # resumos são um extra: nunca podem atrapalhar a coleta nem o relatório
        resumos, tentados = fase_resumos(para_resumir)
    except Exception as e:  # noqa: BLE001
        resumos, tentados = 0, 0
        print("Aviso: a fase de resumos falhou e foi pulada:", e)
    if tentados:
        print(f"Resumos: {resumos} de {tentados} novidade(s) abertas para resumir.")

    if novo and reg.id and reg.ativo and relatorio:
        try:
            for i in range(0, len(relatorio), 200):
                banco("POST", "coletas_fontes", relatorio[i:i + 200], prefer="return=minimal")
        except Exception as e:  # noqa: BLE001
            print("Aviso: não consegui gravar o relatório por página:", e)

    if not manual:   # limpeza só na coleta automática
        def antes_de(dias):
            return urllib.parse.quote(datetime.fromtimestamp(time.time() - dias * 86400, timezone.utc).isoformat(timespec="seconds"))
        for caminho in [f"itens?visto_em=lt.{antes_de(DIAS_GUARDADOS)}"] + (
                [f"coletas_fontes?criado_em=lt.{antes_de(DIAS_RELATORIOS)}"] if novo else []):
            try:
                banco("DELETE", caminho, prefer="return=minimal")
            except Exception as e:  # noqa: BLE001
                print("Aviso: limpeza falhou:", e)

    lidas = totais["ok"] + totais["vazia"]
    falhas = totais["erro"] + totais["parcial"]
    nada_funcionou = totais["ok"] == 0 and totais["vazia"] == 0
    partes = [f"{total_novos} novidade(s)", f"{totais['ok']} seção(ões) com conteúdo"]
    if totais["vazia"]:
        partes.append(f"{totais['vazia']} vazia(s)")
    if falhas:
        partes.append(f"{falhas} com erro")
    if resumos:
        partes.append(f"{resumos} resumo(s) feito(s)")
    msg = "Nenhuma página pôde ser lida. Veja as mensagens na aba Fontes." if nada_funcionou else ", ".join(partes) + ". Detalhes no relatório."
    reg.terminar(lidas, falhas, total_novos, msg, status="erro" if nada_funcionou else "concluida")
    reg.atender_pendentes(por_base)

    titulo = "Pesquisa pelo painel" if manual else "Coleta automática"
    resumo_github([f"## {titulo} — {escopo}", "",
                   f"**Seções:** {len(fontes)} · ✅ **OK:** {totais['ok']} · ⚠️ **Vazias:** {totais['vazia']} · "
                   f"❌ **Erro/parcial:** {falhas} · **Novidades:** {total_novos}", "", *tabela])
    print(f"\nSeções: {len(fontes)} | ok: {totais['ok']} | vazias: {totais['vazia']} | erro/parcial: {falhas} | novidades: {total_novos}")
    return 1 if nada_funcionou else 0


if __name__ == "__main__":
    sys.exit(main())
