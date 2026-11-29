#!/usr/bin/env python3
"""Robô Coletor Universal (versão com banco Supabase).

Lê do banco as fontes ativas de todas as bases, visita cada página, descobre
publicações (RSS quando o site oferece, senão os links da página) e grava no
banco só o que é novo. Usa apenas a biblioteca padrão do Python.

Variáveis de ambiente (no GitHub ficam em Settings → Secrets):
  SUPABASE_URL           endereço do projeto (https://xxxx.supabase.co)
  SUPABASE_SERVICE_KEY   chave secreta (service_role / secret) — nunca no site
Opcionais (vêm do botão "Pesquisar agora" do painel):
  BASE_ID                pesquisa só esta base
  PEDIDO_ID              registro da pesquisa na tabela coletas
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
import zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from html import unescape
from html.parser import HTMLParser
from xml.etree import ElementTree as ET

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_CHAVE = os.environ.get("SUPABASE_SERVICE_KEY", "")
DIAS_GUARDADOS = int(os.environ.get("DIAS_GUARDADOS", "365"))

AGENTE = "RoboColetorUniversal/1.0 (+monitoramento de informacoes publicas)"
TEMPO_LIMITE = 25
TAMANHO_MAX = 4_000_000
MAX_ITENS_POR_FONTE = 150
TRABALHOS_SIMULTANEOS = 8

# --------------------------------------------------------------------------
# Rede
# --------------------------------------------------------------------------

def baixar(url: str) -> tuple[str, str, str]:
    """Retorna (texto, url_final, tipo_conteudo)."""
    req = urllib.request.Request(url, headers={
        "User-Agent": AGENTE,
        "Accept": "text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9,*/*;q=0.5",
        "Accept-Encoding": "gzip, deflate",
        "Accept-Language": "pt-BR,pt;q=0.9",
    })
    with urllib.request.urlopen(req, timeout=TEMPO_LIMITE) as resp:
        bruto = resp.read(TAMANHO_MAX + 1)
        if len(bruto) > TAMANHO_MAX:
            raise ValueError("página grande demais")
        codificacao = (resp.headers.get("Content-Encoding") or "").lower()
        if codificacao == "gzip":
            bruto = gzip.decompress(bruto)
        elif codificacao == "deflate":
            bruto = zlib.decompress(bruto)
        tipo = resp.headers.get("Content-Type") or ""
        return decodificar(bruto, tipo), resp.geturl(), tipo.lower()


def decodificar(bruto: bytes, tipo: str) -> str:
    candidatos = []
    m = re.search(r"charset=([\w-]+)", tipo, re.I)
    if m:
        candidatos.append(m.group(1))
    m = re.search(rb"<meta[^>]+charset=[\"']?([\w-]+)", bruto[:4000], re.I)
    if m:
        candidatos.append(m.group(1).decode("ascii", "ignore"))
    m = re.search(rb"<\?xml[^>]+encoding=[\"']([\w-]+)", bruto[:200], re.I)
    if m:
        candidatos.append(m.group(1).decode("ascii", "ignore"))
    # UTF-8 primeiro: se o texto decodifica sem erro, é UTF-8 (muitos sites
    # declaram a codificação errada). Senão, segue o que a página declara.
    for cod in ["utf-8"] + candidatos + ["cp1252"]:
        try:
            return bruto.decode(cod)
        except (LookupError, UnicodeDecodeError):
            continue
    return bruto.decode("latin-1", "replace")


_robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}

def permitido_por_robots(url: str) -> bool:
    p = urllib.parse.urlsplit(url)
    base = f"{p.scheme}://{p.netloc}"
    if base not in _robots:
        rp = urllib.robotparser.RobotFileParser()
        try:
            texto, _, _ = baixar(base + "/robots.txt")
            rp.parse(texto.splitlines())
            _robots[base] = rp
        except Exception:
            _robots[base] = None  # sem robots.txt: liberado
    rp = _robots[base]
    return True if rp is None else rp.can_fetch(AGENTE, url)

# --------------------------------------------------------------------------
# Leitura de HTML
# --------------------------------------------------------------------------

AREAS_IGNORADAS = {"nav", "header", "footer", "aside", "script", "style", "noscript", "form", "select"}
CLASSES_MENU = re.compile(r"(^|[\s_-])(menu|navbar|nav|rodape|footer|header|cabecalho|breadcrumb|social|redes|cookie|lgpd|skip)([\s_-]|$)", re.I)
TAGS_VAZIAS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}


class LeitorHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.pilha: list[bool] = []          # True = dentro de área ignorada
        self.links: list[dict] = []
        self.feeds: list[str] = []
        self.titulo_pagina = ""
        self._no_title = False
        self._link_atual: dict | None = None
        self._data_atual: str | None = None
        self.qtd_texto = 0

    @property
    def ignorando(self) -> bool:
        return any(self.pilha)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "link" and "alternate" in (a.get("rel") or "").lower():
            if re.search(r"rss|atom", a.get("type") or "", re.I) and a.get("href"):
                self.feeds.append(a["href"])
        if tag == "title":
            self._no_title = True
        if tag == "time" and a.get("datetime"):
            self._data_atual = a["datetime"]
        if tag in TAGS_VAZIAS:
            return
        classes = f"{a.get('class') or ''} {a.get('id') or ''} {a.get('role') or ''}"
        self.pilha.append(tag in AREAS_IGNORADAS or bool(CLASSES_MENU.search(classes)) or a.get("role") == "navigation")
        if tag == "a" and not self.ignorando and a.get("href"):
            self._link_atual = {"href": a["href"], "texto": "", "title": a.get("title") or "", "data": self._data_atual}

    def handle_endtag(self, tag):
        if tag == "title":
            self._no_title = False
        if tag in TAGS_VAZIAS:
            return
        if tag == "a" and self._link_atual is not None:
            self.links.append(self._link_atual)
            self._link_atual = None
        if tag in ("article", "li"):
            self._data_atual = None
        # fecha até a tag correspondente (HTML mal formado é comum)
        if self.pilha:
            self.pilha.pop()

    def handle_data(self, data):
        if self._no_title:
            self.titulo_pagina += data
        if self._link_atual is not None:
            self._link_atual["texto"] += data
        if not self.ignorando:
            self.qtd_texto += len(data.strip())


def limpar(t: str) -> str:
    return re.sub(r"\s+", " ", unescape(t or "")).strip()


def dominio_base(host: str) -> str:
    host = host.lower().split(":")[0]
    return re.sub(r"^(www\d?|portal|site)\.", "", host)


TEXTOS_GENERICOS = re.compile(r"^(saiba mais|leia mais|ver mais|veja mais|clique aqui|acesse|mais|ver todos?|ver todas|voltar|início|inicio|home|entrar|login|buscar|pesquisar|fechar|próxim[oa]|anterior|\d+|»|«|>|<)$", re.I)
EXTENSOES_IGNORADAS = re.compile(r"\.(jpe?g|png|gif|webp|svg|ico|css|js|zip|rar|mp4|mp3|woff2?|ttf)(\?|$)", re.I)
REDES = re.compile(r"(facebook|instagram|twitter|x\.com|youtube|linkedin|tiktok|whatsapp|wa\.me|t\.me|flickr|spotify)\.", re.I)


def links_da_pagina(html: str, url_base: str) -> tuple[list[dict], LeitorHTML]:
    leitor = LeitorHTML()
    try:
        leitor.feed(html)
        leitor.close()
    except Exception:
        pass
    base = dominio_base(urllib.parse.urlsplit(url_base).netloc)
    vistos, itens = set(), []
    for l in leitor.links:
        href = l["href"].strip()
        if href.startswith(("#", "mailto:", "tel:", "javascript:", "whatsapp:")):
            continue
        url = urllib.parse.urljoin(url_base, href)
        partes = urllib.parse.urlsplit(url)
        if partes.scheme not in ("http", "https"):
            continue
        host = partes.netloc.lower()
        if not dominio_base(host).endswith(base) or REDES.search(host) or EXTENSOES_IGNORADAS.search(partes.path):
            continue
        texto = limpar(l["texto"]) or limpar(l["title"])
        if len(texto) < 12 or TEXTOS_GENERICOS.match(texto):
            continue
        if partes.path in ("", "/") and not partes.query:
            continue
        chave = url_canonica(url)
        if chave in vistos or chave == url_canonica(url_base):
            continue
        vistos.add(chave)
        itens.append({"titulo": texto[:300], "url": url, "publicado": normalizar_data(l.get("data"))})
        if len(itens) >= MAX_ITENS_POR_FONTE:
            break
    return itens, leitor

# --------------------------------------------------------------------------
# Leitura de RSS / Atom
# --------------------------------------------------------------------------

def sem_ns(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def itens_do_feed(xml: str, url_base: str) -> list[dict]:
    if re.search(r"<!ENTITY", xml[:5000], re.I):
        raise ValueError("feed com declarações não permitidas")
    raiz = ET.fromstring(xml.encode("utf-8") if isinstance(xml, str) else xml)
    itens = []
    for el in raiz.iter():
        if sem_ns(el.tag) not in ("item", "entry"):
            continue
        dados = {}
        for filho in el:
            nome = sem_ns(filho.tag)
            if nome == "link":
                href = filho.get("href") or (filho.text or "")
                rel = filho.get("rel", "alternate")
                if href and rel == "alternate" and "link" not in dados:
                    dados["link"] = href.strip()
            elif nome in ("title", "pubdate", "published", "updated", "date", "guid", "id", "description", "summary"):
                dados.setdefault(nome, "".join(filho.itertext()))
        titulo = limpar(re.sub(r"<[^>]+>", " ", dados.get("title", "")))
        link = dados.get("link") or (dados.get("guid") if str(dados.get("guid", "")).startswith("http") else "")
        if not titulo or not link:
            continue
        resumo = limpar(re.sub(r"<[^>]+>", " ", dados.get("description") or dados.get("summary") or ""))[:400]
        data = dados.get("pubdate") or dados.get("published") or dados.get("updated") or dados.get("date")
        itens.append({"titulo": titulo[:300], "url": urllib.parse.urljoin(url_base, link), "publicado": normalizar_data(data), "resumo": resumo})
        if len(itens) >= MAX_ITENS_POR_FONTE:
            break
    return itens


def parece_feed(texto: str, tipo: str) -> bool:
    return "xml" in tipo or "rss" in tipo or bool(re.match(r"\s*(<\?xml[^>]*>\s*)?<(rss|feed|rdf:RDF)\b", texto[:500], re.I))

# --------------------------------------------------------------------------
# Utilidades
# --------------------------------------------------------------------------

def url_canonica(url: str) -> str:
    p = urllib.parse.urlsplit(url)
    consulta = [(k, v) for k, v in urllib.parse.parse_qsl(p.query) if not k.lower().startswith(("utm_", "fbclid", "gclid"))]
    caminho = p.path.rstrip("/") or "/"
    return urllib.parse.urlunsplit(("https", dominio_base(p.netloc), caminho, urllib.parse.urlencode(sorted(consulta)), ""))


def normalizar_data(valor) -> str | None:
    if not valor:
        return None
    valor = str(valor).strip()
    try:
        d = parsedate_to_datetime(valor)
    except (TypeError, ValueError, IndexError):
        try:
            d = datetime.fromisoformat(valor.replace("Z", "+00:00"))
        except ValueError:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc).isoformat(timespec="seconds")


CATEGORIAS = [
    ("Vagas e seleções", r"vaga|emprego|trabalhe|carreira|processo[ -]?seletivo|sele[cç][aã]o|est[aá]gio|jovem aprendiz|banco de talentos|contrata"),
    ("Cursos gratuitos", r"gratuit|psg|programa senac de gratuidade|bolsa|sem custo|de gra[cç]a"),
    ("Editais e licitações", r"edital|editais|licita|preg[aã]o|chamamento|cota[cç][aã]o|concorr[eê]ncia|compras"),
    ("Cursos", r"curso|capacita|qualifica|t[eé]cnico|gradua|p[oó]s-gradua|matr[ií]cula|inscri[cç]|turma|oficina|workshop|palestra"),
    ("Eventos", r"evento|semana|feira|festival|encontro|congresso|semin[aá]rio|agenda"),
    ("Notícias", r"not[ií]cia|imprensa|blog|artigo|release|/20\d\d/"),
]

def classificar(titulo: str, url: str) -> str:
    texto = f"{titulo} {urllib.parse.unquote(url)}".lower()
    for nome, padrao in CATEGORIAS:
        if re.search(padrao, texto):
            return nome
    return "Outros"


def identificador(fonte_id: str, url: str) -> str:
    return hashlib.sha1(f"{fonte_id}|{url_canonica(url)}".encode()).hexdigest()[:16]


def agora() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ler_json(caminho, padrao):
    try:
        with open(caminho, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return padrao


def gravar_json(caminho, dados):
    tmp = caminho + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(dados, f, ensure_ascii=False, indent=1)
    os.replace(tmp, caminho)

# --------------------------------------------------------------------------
# Coleta de uma fonte
# --------------------------------------------------------------------------

def coletar_fonte(fonte: dict, feed_conhecido: str | None) -> dict:
    inicio = time.time()
    resultado = {"fonte_id": fonte["id"], "situacao": "ok", "metodo": "", "itens": [], "mensagem": "", "feed": feed_conhecido}
    try:
        url = fonte["url"]
        if not permitido_por_robots(url):
            raise PermissionError("o site pede para robôs não lerem esta página (robots.txt)")
        tipo_fonte = fonte.get("tipo", "auto")
        itens: list[dict] = []

        # 1) Feed já descoberto em coleta anterior
        if tipo_fonte != "html" and feed_conhecido:
            try:
                texto, final, tipo = baixar(feed_conhecido)
                itens = itens_do_feed(texto, final)
                resultado["metodo"] = "rss"
            except Exception:
                resultado["feed"] = None
                itens = []

        if not itens:
            texto, final, tipo = baixar(url)
            if parece_feed(texto, tipo):
                itens = itens_do_feed(texto, final)
                resultado.update(metodo="rss", feed=final)
            else:
                links, leitor = links_da_pagina(texto, final)
                # 2) Página anuncia um feed? Usa ele (mais preciso, traz datas)
                if tipo_fonte != "html":
                    for f in leitor.feeds[:2]:
                        f_url = urllib.parse.urljoin(final, f)
                        if re.search(r"comments", f_url):
                            continue
                        try:
                            t2, fin2, _ = baixar(f_url)
                            do_feed = itens_do_feed(t2, fin2)
                            if do_feed:
                                itens = do_feed
                                resultado.update(metodo="rss", feed=fin2)
                                break
                        except Exception:
                            continue
                # 3) Senão, links da página
                if not itens:
                    itens = links
                    resultado["metodo"] = "links"
                    if not itens and leitor.qtd_texto < 300:
                        raise RuntimeError("a página quase não tem conteúdo; o site deve montar a tela por JavaScript. Cadastre o endereço da página de notícias/cursos ou do RSS.")

        palavras = [p.lower() for p in fonte.get("palavras_chave") or []]
        if palavras:
            itens = [i for i in itens if any(p in f"{i['titulo']} {i.get('resumo','')} {i['url']}".lower() for p in palavras)]
        resultado["itens"] = itens
    except urllib.error.HTTPError as e:
        resultado.update(situacao="erro", mensagem=f"o site respondeu com erro {e.code}")
    except urllib.error.URLError as e:
        resultado.update(situacao="erro", mensagem=f"não foi possível acessar o site ({getattr(e, 'reason', e)})")
    except Exception as e:  # noqa: BLE001
        resultado.update(situacao="erro", mensagem=str(e)[:300] or e.__class__.__name__)
    resultado["duracao_s"] = round(time.time() - inicio, 1)
    return resultado

# --------------------------------------------------------------------------
# Execução geral
# --------------------------------------------------------------------------


# --------------------------------------------------------------------------
# Banco (API REST do Supabase)
# --------------------------------------------------------------------------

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


UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


class Registro:
    """Anota no banco (tabela coletas) o andamento e o resultado da pesquisa.
    Se a tabela ainda não existir (parte 2 do banco não instalada), só avisa
    e a coleta segue normalmente."""

    def __init__(self, pedido_id: str | None, base_id: str | None):
        self.id = pedido_id
        self.base_id = base_id
        self.ativo = True
        self.inicio = agora()
        run = os.environ.get("GITHUB_RUN_ID")
        self.url = f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/{os.environ.get('GITHUB_REPOSITORY')}/actions/runs/{run}" if run else None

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
        try:  # coleta automática: cria o próprio registro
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
        """Na coleta automática, pedidos manuais que ficaram parados (ex.: GitHub
        demorou) são dados como atendidos com o resultado da base."""
        if not self.ativo or self.base_id:
            return
        try:
            pend = banco("GET", f"coletas?select=id,base_id&status=eq.pendente&origem=eq.manual&criado_em=lt.{urllib.parse.quote(self.inicio)}")
            for p in pend or []:
                r = por_base.get(p["base_id"])
                if not r:
                    continue
                banco("PATCH", f"coletas?id=eq.{p['id']}", {
                    "status": "concluida", "iniciado_em": self.inicio, "concluido_em": agora(),
                    "fontes_total": r["ok"] + r["erro"], "fontes_ok": r["ok"], "fontes_erro": r["erro"], "novos": r["novos"],
                    "mensagem": "Atendida pela coleta automática.", "execucao_url": self.url}, prefer="return=minimal")
        except Exception as e:  # noqa: BLE001
            print("Aviso: não consegui atualizar pedidos pendentes:", e)


def resumo_github(linhas: list[str]):
    caminho = os.environ.get("GITHUB_STEP_SUMMARY")
    if caminho:
        with open(caminho, "a", encoding="utf-8") as f:
            f.write("\n".join(linhas) + "\n")


def main() -> int:
    if not SUPABASE_URL or not SUPABASE_CHAVE:
        print("Faltam SUPABASE_URL e SUPABASE_SERVICE_KEY (no GitHub: Settings → Secrets and variables → Actions).")
        return 1

    base_id = (os.environ.get("BASE_ID") or "").strip() or None
    pedido_id = (os.environ.get("PEDIDO_ID") or "").strip() or None
    if (base_id and not UUID.match(base_id)) or (pedido_id and not UUID.match(pedido_id)):
        print("Pedido inválido (base_id/pedido_id fora do formato).")
        return 1
    reg = Registro(pedido_id, base_id)
    print("Pesquisa pelo painel — só uma base." if base_id else "Coleta automática — todas as bases ativas.")

    filtro = f"&base_id=eq.{base_id}" if base_id else ""
    try:
        fontes = banco("GET", f"fontes?select=*,bases!inner(ativa,nome)&ativa=eq.true&bases.ativa=eq.true{filtro}&order=nome")
    except Exception as e:  # noqa: BLE001
        print(f"Não consegui ler o banco. Confira SUPABASE_URL e SUPABASE_SERVICE_KEY nos Secrets do GitHub.\nDetalhe: {e}")
        reg.terminar(0, 0, 0, "O robô não conseguiu ler o banco de dados.", status="erro")
        return 1
    reg.comecar(len(fontes))
    if not fontes:
        print("Nenhuma fonte ativa para pesquisar.")
        reg.terminar(0, 0, 0, "Nenhuma fonte ativa para pesquisar.")
        return 0

    with ThreadPoolExecutor(TRABALHOS_SIMULTANEOS) as pool:
        resultados = list(pool.map(lambda f: coletar_fonte(f, f.get("feed_descoberto")), fontes))

    momento = agora()
    total_novos = falhas = 0
    por_base: dict = {}
    tabela = ["| Fonte | Base | Situação | Encontrados | Novos | Observação |", "|---|---|---|---|---|---|"]
    for fonte, r in zip(fontes, resultados):
        primeira = fonte.get("primeira_coleta") is None
        novos = 0
        try:
            linhas, chaves = [], set()
            for item in r["itens"]:
                chave = identificador(fonte["id"], item["url"])
                if chave in chaves:
                    continue
                chaves.add(chave)
                linhas.append({
                    "fonte_id": fonte["id"], "base_id": fonte["base_id"], "uf": fonte["uf"], "chave": chave,
                    "titulo": item["titulo"], "url": item["url"], "resumo": item.get("resumo") or None,
                    "categoria": classificar(item["titulo"], item["url"]),
                    "publicado_em": item.get("publicado"), "visto_em": momento,
                    # 1ª leitura: o que já existia vira "base inicial", não novidade.
                    "base_inicial": primeira,
                })
            for i in range(0, len(linhas), 200):
                inseridos = banco("POST", "itens?on_conflict=fonte_id,chave&select=id", linhas[i:i + 200],
                                  prefer="resolution=ignore-duplicates,return=representation")
                novos += len(inseridos or [])
            status = {
                "ultima_verificacao": momento, "situacao": r["situacao"], "metodo": r["metodo"] or None,
                "encontrados": len(r["itens"]), "novos": 0 if primeira else novos,
                "mensagem": r["mensagem"] or None, "feed_descoberto": r.get("feed"),
            }
            if r["situacao"] == "ok":
                status["ultima_ok"] = momento
                if primeira:
                    status["primeira_coleta"] = momento
            banco("PATCH", f"fontes?id=eq.{fonte['id']}", status, prefer="return=minimal")
        except Exception as e:  # noqa: BLE001
            r["situacao"], r["mensagem"] = "erro", f"falha ao gravar: {e}"
        ok = r["situacao"] == "ok"
        if not ok:
            falhas += 1
        novos_contados = 0 if primeira else novos
        total_novos += novos_contados
        b = por_base.setdefault(fonte["base_id"], {"ok": 0, "erro": 0, "novos": 0})
        b["ok" if ok else "erro"] += 1
        b["novos"] += novos_contados
        sinal = "OK " if ok else "ERRO"
        obs = (r["mensagem"] or ("1ª leitura (vira base inicial)" if primeira and ok else "")).replace("|", "/")
        print(f"[{sinal}] {fonte['nome'][:45]:<45} {r['metodo'] or '-':<6} encontrados={len(r['itens']):<4} novos={novos:<4}{' (1ª leitura)' if primeira and ok else ''} {r['mensagem']}")
        tabela.append(f"| {fonte['nome']} | {(fonte.get('bases') or {}).get('nome', '')} | {'✅ OK' if ok else '❌ Erro'} | {len(r['itens'])} | {novos_contados} | {obs[:160]} |")

    if not base_id:
        limite = datetime.fromtimestamp(time.time() - DIAS_GUARDADOS * 86400, timezone.utc).isoformat(timespec="seconds")
        try:
            banco("DELETE", f"itens?visto_em=lt.{urllib.parse.quote(limite)}", prefer="return=minimal")
        except Exception as e:  # noqa: BLE001
            print("Aviso: limpeza de itens antigos falhou:", e)

    ok_total = len(fontes) - falhas
    todas_falharam = ok_total == 0
    msg = (f"{total_novos} novidade(s) em {ok_total} fonte(s) lida(s)" + (f"; {falhas} fonte(s) com erro (veja a aba Fontes)." if falhas else "."))
    if todas_falharam:
        msg = "Nenhuma fonte pôde ser lida. Veja as mensagens na aba Fontes."
    reg.terminar(ok_total, falhas, total_novos, msg, status="erro" if todas_falharam else "concluida")
    reg.atender_pendentes(por_base)

    titulo = "Pesquisa pelo painel" if base_id else "Coleta automática"
    resumo_github([f"## {titulo}", "", f"**Fontes:** {len(fontes)} · **OK:** {ok_total} · **Com erro:** {falhas} · **Novidades:** {total_novos}", "", *tabela])
    print(f"\nFontes: {len(fontes)} | com erro: {falhas} | novidades nesta passagem: {total_novos}")
    # Fica vermelho no GitHub só se NENHUMA fonte funcionou (sinal de problema geral).
    return 1 if todas_falharam else 0


if __name__ == "__main__":
    sys.exit(main())
