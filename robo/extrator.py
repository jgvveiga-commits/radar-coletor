"""Entende o conteúdo das páginas: links com título/descrição/data, RSS,
PDF, paginação, descoberta de seções e categorias.

Nada aqui acessa a rede: recebe o texto (ou bytes) e devolve os itens.
"""
from __future__ import annotations

import hashlib
import io
import re
import urllib.parse
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from html import unescape
from html.parser import HTMLParser
from xml.etree import ElementTree as ET

MAX_ITENS_POR_PAGINA = 150

# ------------------------------------------------------------------ utilidades

def limpar(t: str) -> str:
    return re.sub(r"\s+", " ", unescape(t or "")).strip()


def dominio_base(host: str) -> str:
    host = host.lower().split(":")[0]
    return re.sub(r"^(www\d?|portal|site)\.", "", host)


def mesmo_site(url: str, url_base: str) -> bool:
    return dominio_base(urllib.parse.urlsplit(url).netloc).endswith(dominio_base(urllib.parse.urlsplit(url_base).netloc))


def url_canonica(url: str) -> str:
    p = urllib.parse.urlsplit(url)
    consulta = [(k, v) for k, v in urllib.parse.parse_qsl(p.query) if not k.lower().startswith(("utm_", "fbclid", "gclid"))]
    caminho = p.path.rstrip("/") or "/"
    return urllib.parse.urlunsplit(("https", dominio_base(p.netloc), caminho, urllib.parse.urlencode(sorted(consulta)), ""))


def hash_curto(*partes: str) -> str:
    return hashlib.sha1("|".join(partes).encode()).hexdigest()[:16]


MESES = {"janeiro": 1, "fevereiro": 2, "março": 3, "marco": 3, "abril": 4, "maio": 5, "junho": 6, "julho": 7,
         "agosto": 8, "setembro": 9, "outubro": 10, "novembro": 11, "dezembro": 12,
         "jan": 1, "fev": 2, "mar": 3, "abr": 4, "mai": 5, "jun": 6, "jul": 7, "ago": 8, "set": 9, "out": 10, "nov": 11, "dez": 12}
RE_DATA_NUM = re.compile(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b")
RE_DATA_EXT = re.compile(r"\b(\d{1,2})(?:º)?\s+de\s+([a-zç]+)\.?\s+(?:de\s+)?(\d{4})\b", re.I)
RE_DATA_ISO = re.compile(r"\b(20\d{2})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?")


def _data_valida(a: int, m: int, d: int) -> str | None:
    try:
        if not 2000 <= a <= datetime.now().year + 1:
            return None
        return datetime(a, m, d, 12, tzinfo=timezone.utc).isoformat(timespec="seconds")
    except ValueError:
        return None


def achar_data(texto: str) -> str | None:
    """Procura uma data escrita no texto (12/03/2026, 12 de março de 2026, 2026-03-12)."""
    if not texto:
        return None
    m = RE_DATA_ISO.search(texto)
    if m:
        r = _data_valida(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        if r:
            return r
    m = RE_DATA_EXT.search(texto)
    if m and m.group(2).lower() in MESES:
        r = _data_valida(int(m.group(3)), MESES[m.group(2).lower()], int(m.group(1)))
        if r:
            return r
    for m in RE_DATA_NUM.finditer(texto):
        ano = int(m.group(3))
        ano = ano + 2000 if ano < 100 else ano
        r = _data_valida(ano, int(m.group(2)), int(m.group(1)))
        if r:
            return r
    return None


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
            return achar_data(valor)
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc).isoformat(timespec="seconds")


def _lista(valor) -> list[str]:
    if not valor:
        return []
    if isinstance(valor, str):
        valor = valor.split(",")
    return [v.strip() for v in valor if str(v).strip()]


def bate_filtro(texto: str, padroes: list[str]) -> bool:
    """Padrão simples = 'contém'. Começando com 're:' = expressão regular."""
    for p in padroes:
        if p.startswith("re:"):
            try:
                if re.search(p[3:], texto, re.I):
                    return True
            except re.error:
                continue
        elif p.lower() in texto.lower():
            return True
    return False

# ------------------------------------------------------------------ leitura de HTML

AREAS_IGNORADAS = {"nav", "header", "footer", "aside", "form", "select"}
SEMPRE_IGNORADAS = {"script", "style", "noscript", "template", "svg"}
# Menus, cabeçalho e rodapé do SITE (não de um card): a classe inteira tem que ser
# um desses nomes ou começar com eles ("menu-principal", "site-header"...).
# "card-header", "accordion-header", "panel-heading" etc. NÃO contam: listas de
# editais costumam ficar dentro desses blocos.
_MENU_EXATO = re.compile(r"^(menu|menus|navbar|nav|navigation|navegacao|rodape|footer|header|cabecalho|topo|breadcrumbs?|social|redes|redes-sociais|cookies?|lgpd|skip|skip-link|pagination|paginacao|sidebar)$", re.I)
_MENU_INICIO = re.compile(r"^(menu-|menu_|main-menu|main-nav|navbar-|nav-|site-header|site-footer|site-nav|header-|footer-|rodape-|cabecalho-|topo-|breadcrumb|social-|redes-|cookie|lgpd|skip-)", re.I)


class _ClassesMenu:
    @staticmethod
    def search(classes: str) -> bool:
        return any(_MENU_EXATO.match(t) or _MENU_INICIO.match(t) for t in classes.split())


CLASSES_MENU = _ClassesMenu()
BLOCOS = {"article", "li", "tr", "dd", "section"}
CLASSES_BLOCO = re.compile(r"(card|item|post|noticia|news|curso|course|evento|box|entry|resultado|vaga|edital)", re.I)
TAGS_VAZIAS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
TEXTO_PROXIMA = re.compile(r"^(pr[oó]xim[oa]s?( p[aá]gina)?|seguinte|avan[cç]ar|mais (antig[oa]s|not[ií]cias)|next|›|»|>|>>)$", re.I)


def _bate_area(area: str | None, tag: str, a: dict) -> bool:
    if not area:
        return False
    area = area.strip()
    if area.startswith("#"):
        return (a.get("id") or "") == area[1:]
    if area.startswith("."):
        return area[1:] in (a.get("class") or "").split()
    return tag == area.lower()


class LeitorHTML(HTMLParser):
    """Coleta os links do conteúdo (fora de menus/rodapés), com o texto do
    bloco onde cada link está (vira descrição) e datas próximas."""

    def __init__(self, area: str | None = None, incluir_menus: bool = False):
        super().__init__(convert_charrefs=True)
        self.area = area
        self.incluir_menus = incluir_menus
        self.pilha: list[tuple[str, bool, bool, dict | None]] = []   # (tag, ignorar, abre_area, bloco)
        self.links: list[dict] = []
        self.feeds: list[str] = []
        self.proximas: list[str] = []
        self.titulo_pagina = ""
        self.qtd_texto = 0
        self.area_encontrada = False
        self._no_title = False
        self._link: dict | None = None
        self._link_bruto: dict | None = None
        self._titulo_nivel = 0          # dentro de h1..h6 / strong de um bloco

    def _ignorando(self) -> bool:
        return any(p[1] for p in self.pilha)

    def _na_area(self) -> bool:
        return not self.area or any(p[2] for p in self.pilha)

    def _blocos(self):
        return [p[3] for p in self.pilha if p[3] is not None]

    def handle_starttag(self, tag, attrs):
        a = {k: (v or "") for k, v in attrs}
        if tag == "link" and "alternate" in a.get("rel", "").lower() and re.search(r"rss|atom", a.get("type", ""), re.I) and a.get("href"):
            self.feeds.append(a["href"])
        if tag == "title":
            self._no_title = True
        if tag in TAGS_VAZIAS:
            return
        classes = f"{a.get('class', '')} {a.get('id', '')} {a.get('role', '')}"
        ignorar = tag in SEMPRE_IGNORADAS or (not self.incluir_menus and (
            tag in AREAS_IGNORADAS or bool(CLASSES_MENU.search(classes)) or a.get("role") == "navigation"))
        abre_area = _bate_area(self.area, tag, a)
        if abre_area:
            self.area_encontrada = True
        bloco = None
        if tag in BLOCOS or (tag == "div" and CLASSES_BLOCO.search(a.get("class", ""))):
            bloco = {"texto": [], "links": [], "data": None, "titulo": [], "titulo_feito": False}
        self.pilha.append((tag, ignorar, abre_area, bloco))
        if tag in ("h1", "h2", "h3", "h4", "h5", "h6", "strong", "b"):
            self._titulo_nivel += 1
        if tag == "time" and a.get("datetime"):
            for b in self._blocos():
                b["data"] = b["data"] or a["datetime"]
        if tag == "a" and a.get("href"):
            # paginação: vale mesmo dentro de <nav class="pagination">
            if "next" in a.get("rel", "").lower() or re.search(r"(^|[\s_-])(next|proxima|próxima)([\s_-]|$)", a.get("class", ""), re.I):
                self.proximas.append(a["href"])
            self._link_bruto = {"href": a["href"], "texto": ""}
            if not self._ignorando() and self._na_area():
                self._link = {"href": a["href"], "texto": "", "title": a.get("title", ""), "contexto": "", "data": None}
                for b in self._blocos():
                    b["links"].append(self._link)

    def handle_endtag(self, tag):
        if tag == "title":
            self._no_title = False
        if tag in TAGS_VAZIAS:
            return
        if tag in ("h1", "h2", "h3", "h4", "h5", "h6", "strong", "b") and self._titulo_nivel:
            self._titulo_nivel -= 1
            for b in self._blocos():
                if b["titulo"]:
                    b["titulo_feito"] = True
        if tag == "a":
            if self._link_bruto is not None and TEXTO_PROXIMA.match(limpar(self._link_bruto["texto"])):
                self.proximas.append(self._link_bruto["href"])
            if self._link is not None:
                self.links.append(self._link)
            self._link = self._link_bruto = None
        # fecha até a tag correspondente (HTML mal formado é comum)
        for i in range(len(self.pilha) - 1, -1, -1):
            if self.pilha[i][0] == tag:
                for _, _, _, bloco in self.pilha[i:]:
                    if bloco:
                        texto = limpar(" ".join(bloco["texto"]))
                        titulo = limpar(" ".join(bloco["titulo"]))
                        for l in bloco["links"]:
                            if not l["contexto"]:
                                l["contexto"] = texto[:1500]
                                l["titulo_bloco"] = titulo[:300]
                                l["data"] = l["data"] or bloco["data"]
                del self.pilha[i:]
                break

    def handle_data(self, data):
        if self._no_title:
            self.titulo_pagina += data
        if self._link_bruto is not None:
            self._link_bruto["texto"] += data
        if self._ignorando():
            return
        if self._link is not None:
            self._link["texto"] += data
        if self._na_area():
            self.qtd_texto += len(data.strip())
            for b in self._blocos():
                if sum(len(x) for x in b["texto"]) < 3000:
                    b["texto"].append(data)
                if self._titulo_nivel and not b["titulo_feito"]:
                    b["titulo"].append(data)


def ler_html(html: str, area: str | None = None, incluir_menus: bool = False) -> LeitorHTML:
    leitor = LeitorHTML(area, incluir_menus)
    try:
        leitor.feed(html)
        leitor.close()
    except Exception:  # noqa: BLE001  (HTML quebrado: fica com o que deu para ler)
        pass
    return leitor


TEXTOS_GENERICOS = re.compile(r"^(saiba mais|leia mais|ver mais|veja mais|clique aqui|acesse|acesse aqui|mais|ver todos?|ver todas|voltar|início|inicio|home|entrar|login|buscar|pesquisar|fechar|inscreva-se|inscri[cç][aã]o|confira|detalhes|baixar|download|próxim[oa]|anterior|\d+|»|«|>|<)$", re.I)
EXTENSOES_IGNORADAS = re.compile(r"\.(jpe?g|png|gif|webp|svg|ico|css|js|zip|rar|mp4|mp3|woff2?|ttf|eot)(\?|$)", re.I)
REDES = re.compile(r"(facebook|instagram|twitter|x\.com|youtube|youtu\.be|linkedin|tiktok|whatsapp|wa\.me|t\.me|flickr|spotify|threads)\.", re.I)


def itens_dos_links(leitor: LeitorHTML, url_base: str, config: dict | None = None) -> list[dict]:
    config = config or {}
    incluir, excluir = _lista(config.get("incluir")), _lista(config.get("excluir"))
    outros_sites = bool(config.get("outros_sites"))
    vistos, itens = set(), []
    for l in leitor.links:
        href = l["href"].strip()
        if href.startswith(("#", "mailto:", "tel:", "javascript:", "whatsapp:", "data:")):
            continue
        url = urllib.parse.urljoin(url_base, href)
        partes = urllib.parse.urlsplit(url)
        if partes.scheme not in ("http", "https") or REDES.search(partes.netloc) or EXTENSOES_IGNORADAS.search(partes.path):
            continue
        if not outros_sites and not mesmo_site(url, url_base):
            continue
        texto = limpar(l["texto"]) or limpar(l["title"])
        contexto = limpar(l.get("contexto", ""))
        if (len(texto) < 12 or TEXTOS_GENERICOS.match(texto)) and len(contexto) >= 12:
            # "Baixar"/"Saiba mais" dentro de um card: usa o título do card (ou o começo do texto dele)
            titulo_bloco = limpar(l.get("titulo_bloco", ""))
            texto = titulo_bloco if len(titulo_bloco) >= 12 else contexto[:160]
        if len(texto) < 12 or TEXTOS_GENERICOS.match(texto):
            continue
        if partes.path in ("", "/") and not partes.query:
            continue
        alvo = f"{texto} {urllib.parse.unquote(url)}"
        if incluir and not bate_filtro(alvo, incluir):
            continue
        if excluir and bate_filtro(alvo, excluir):
            continue
        chave = url_canonica(url)
        if chave in vistos or chave == url_canonica(url_base):
            continue
        vistos.add(chave)
        resumo = contexto.replace(texto, "", 1) if contexto else ""
        texto_link = limpar(l["texto"])
        if texto_link and texto_link != texto:
            resumo = resumo.replace(texto_link, " ")
        resumo = limpar(resumo).strip(" -–|·:")
        itens.append({
            "titulo": texto[:300], "url": url, "resumo": resumo[:400],
            "publicado": normalizar_data(l.get("data")) or achar_data(contexto) or achar_data(texto),
        })
        if len(itens) >= int(config.get("max_itens") or MAX_ITENS_POR_PAGINA):
            break
    return itens


def proxima_pagina(leitor: LeitorHTML, url_atual: str, n: int, config: dict, visitadas: set[str]) -> str | None:
    padrao = config.get("padrao_paginacao")
    if padrao and "{n}" in padrao:
        return urllib.parse.urljoin(url_atual, padrao.replace("{n}", str(n)))
    for href in leitor.proximas:
        url = urllib.parse.urljoin(url_atual, href)
        if mesmo_site(url, url_atual) and url_canonica(url) not in visitadas:
            return url
    return None

# ------------------------------------------------------------------ RSS / Atom

def sem_ns(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def parece_feed(texto: str, tipo: str) -> bool:
    return "rss" in tipo or "atom" in tipo or ("xml" in tipo and "html" not in tipo) or \
        bool(re.match(r"\s*(<\?xml[^>]*>\s*)?<(rss|feed|rdf:RDF)\b", texto[:500], re.I))


def itens_do_feed(xml: str, url_base: str) -> list[dict]:
    if re.search(r"<!ENTITY", xml[:5000], re.I):
        raise ValueError("feed com declarações não permitidas")
    raiz = ET.fromstring(xml.encode("utf-8"))
    itens = []
    for el in raiz.iter():
        if sem_ns(el.tag) not in ("item", "entry"):
            continue
        dados = {}
        for filho in el:
            nome = sem_ns(filho.tag)
            if nome == "link":
                href = filho.get("href") or (filho.text or "")
                if href and filho.get("rel", "alternate") == "alternate" and "link" not in dados:
                    dados["link"] = href.strip()
            elif nome in ("title", "pubdate", "published", "updated", "date", "guid", "id", "description", "summary"):
                dados.setdefault(nome, "".join(filho.itertext()))
        titulo = limpar(re.sub(r"<[^>]+>", " ", dados.get("title", "")))
        link = dados.get("link") or (dados.get("guid") if str(dados.get("guid", "")).startswith("http") else "")
        if not titulo or not link:
            continue
        resumo = limpar(re.sub(r"<[^>]+>", " ", dados.get("description") or dados.get("summary") or ""))[:400]
        data = dados.get("pubdate") or dados.get("published") or dados.get("updated") or dados.get("date")
        itens.append({"titulo": titulo[:300], "url": urllib.parse.urljoin(url_base, link),
                      "publicado": normalizar_data(data), "resumo": resumo})
        if len(itens) >= MAX_ITENS_POR_PAGINA:
            break
    return itens

# ------------------------------------------------------------------ PDF

def itens_do_pdf(bruto: bytes, url: str) -> list[dict]:
    """Um PDF vira um item. A 'versão' muda quando o conteúdo do arquivo muda,
    então uma nova versão do mesmo documento aparece como novidade."""
    versao = hashlib.sha1(bruto).hexdigest()[:12]
    nome_arquivo = urllib.parse.unquote(urllib.parse.urlsplit(url).path.rsplit("/", 1)[-1]) or "documento.pdf"
    titulo, texto, data = "", "", None
    try:
        from pypdf import PdfReader
        leitor = PdfReader(io.BytesIO(bruto))
        meta = leitor.metadata or {}
        titulo = limpar(str(meta.get("/Title") or ""))
        texto = limpar(" ".join((p.extract_text() or "") for p in leitor.pages[:2]))
        m = re.match(r"D:(\d{4})(\d{2})(\d{2})", str(meta.get("/ModDate") or meta.get("/CreationDate") or ""))
        data = _data_valida(int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else None
    except Exception:  # noqa: BLE001  (sem pypdf ou PDF protegido: usa o nome do arquivo)
        pass
    if data is None or not data.startswith("20"):
        data = achar_data(texto)
    if len(titulo) < 6:
        primeira = next((ln for ln in re.split(r"(?<=[.!?])\s+|\s{2,}", texto) if len(ln) > 15), "")
        titulo = primeira[:160] or re.sub(r"[_-]+", " ", nome_arquivo.rsplit(".", 1)[0])
    return [{"titulo": titulo[:300], "url": url, "resumo": texto[:400], "publicado": data, "versao": versao}]

# ------------------------------------------------------------------ categorias

CATEGORIAS = [
    ("Vagas e seleções", r"\bvagas?\b|emprego|trabalhe|carreira|processos? seletivos?|sele[cç][aã]o|est[aá]gio|jovem aprendiz|aprendiz|banco de talentos|contrata"),
    ("Concursos", r"concurso"),
    ("Cursos gratuitos", r"gratuit|\bpsg\b|gratuidade|bolsas?\b|sem custo|de gra[cç]a"),
    ("Editais e licitações", r"edital|editais|licita|preg[aã]o|chamamento|cota[cç][aã]o|concorr[eê]ncia|\bcompras\b|transpar[eê]ncia"),
    ("Cursos", r"curso|capacita|qualifica|t[eé]cnico|gradua|p[oó]s-gradua|matr[ií]cula|inscri[cç]|turma|oficina|workshop|\bead\b|a dist[aâ]ncia"),
    ("Eventos", r"evento|semana|feira|festival|encontro|congresso|semin[aá]rio|agenda|palestra"),
    ("Política", r"\bpol[ií]tica\b(?! de (privacidade|cookies|qualidade))|prefeit[oa]|vereador|deputad|senador|governador|elei[cç]|c[aâ]mara municipal|assembleia"),
    ("Polícia e segurança", r"pol[ií]cia|seguran[cç]a p[uú]blica|pres[oa]s?\b|crime|homic[ií]dio|assalto|tr[aâ]nsito|acidente|bombeiro"),
    ("Saúde", r"sa[uú]de|hospital|vacina|\bsus\b|m[eé]dic"),
    ("Educação", r"escola|educa[cç][aã]o|ensino|alun[oa]s|professor|universidade|enem"),
    ("Cultura e entretenimento", r"cultura|show|cinema|teatro|m[uú]sica|exposi[cç][aã]o|entretenimento|arte\b"),
    ("Esportes", r"esporte|futebol|campeonato|jogo\b|atleta"),
    ("Economia", r"economia|com[eé]rcio|vendas|empresa|neg[oó]cio|emprego formal|inflação|pre[cç]o"),
    ("Notícias", r"not[ií]cia|imprensa|blog|artigo|release|comunicado|/20\d\d/"),
]


def classificar(titulo: str, url: str, categoria_padrao: str | None = None) -> str:
    if categoria_padrao:
        return categoria_padrao
    texto = f"{titulo} {urllib.parse.unquote(url)}".lower()
    for nome, padrao in CATEGORIAS:
        if re.search(padrao, texto):
            return nome
    return "Outros"

# ------------------------------------------------------------------ descoberta de seções

SECOES_CONHECIDAS = [
    ("Cursos gratuitos (PSG)", "Cursos gratuitos", r"gratuit|\bpsg\b|gratuidade"),
    ("Jovem Aprendiz", "Vagas e seleções", r"aprendiz"),
    ("Trabalhe Conosco", "Vagas e seleções", r"trabalhe|processos? seletivos?|carreiras?|banco de talentos|\bvagas\b"),
    ("Editais e licitações", "Editais e licitações", r"edita(l|is)|licita|preg[aã]o|\bcompras\b|chamamento|transpar[eê]ncia"),
    ("Cursos a distância (EAD)", "Cursos", r"\bead\b|a dist[aâ]ncia|\bonline\b|on-line"),
    ("Agenda de cursos", "Cursos", r"agenda|programa[cç][aã]o|nossos cursos|todos os cursos|cat[aá]logo|\bcursos\b|cursos livres|t[eé]cnicos?|gradua|p[oó]s-"),
    ("Notícias", "Notícias", r"not[ií]cias?|imprensa|blog|comunicados?|novidades|\bnews\b"),
    ("Eventos", "Eventos", r"eventos?\b"),
    ("Concursos", "Concursos", r"concursos?\b"),
    ("Política", "Política", r"^pol[ií]tica$|/politica"),
    ("Polícia e segurança", "Polícia e segurança", r"pol[ií]cia|seguran[cç]a"),
    ("Educação", "Educação", r"^educa[cç][aã]o$|/educacao"),
    ("Cultura", "Cultura e entretenimento", r"^cultura|entretenimento|/cultura"),
    ("Esportes", "Esportes", r"^esportes?$|/esporte"),
    ("Diário oficial", "Editais e licitações", r"di[aá]rio oficial"),
]
NAO_SECAO = re.compile(r"login|entrar|minha conta|carrinho|ouvidoria|fale conosco|contato|privacidade|cookies|mapa do site|acessibilidade|sobre n[oó]s|quem somos|institucional|unidades|endere[cç]o|faq|perguntas", re.I)


def descobrir_secoes(html: str, url_base: str, ja_cadastradas: set[str], limite: int = 25) -> list[dict]:
    """Procura no site (inclusive nos menus) links que parecem seções úteis."""
    leitor = ler_html(html, incluir_menus=True)
    sugestoes, vistos = [], set(ja_cadastradas)
    for l in leitor.links:
        url = urllib.parse.urljoin(url_base, l["href"].strip())
        partes = urllib.parse.urlsplit(url)
        if partes.scheme not in ("http", "https") or not mesmo_site(url, url_base) or REDES.search(partes.netloc):
            continue
        if EXTENSOES_IGNORADAS.search(partes.path) or partes.path.lower().endswith(".pdf") or (partes.path in ("", "/") and not partes.query):
            continue
        texto = limpar(l["texto"]) or limpar(l["title"])
        # seção tem cara de item de menu: texto curto e endereço curto (não é uma notícia)
        if not texto or len(texto) > 40 or NAO_SECAO.search(texto):
            continue
        chave = url_canonica(url)
        if chave in vistos:
            continue
        caminho = urllib.parse.unquote(partes.path).lower()
        segmentos = [p for p in caminho.split("/") if p]
        if len(segmentos) > 3:
            continue
        for nome, categoria, padrao in SECOES_CONHECIDAS:
            if re.search(padrao, texto.lower()) or (len(segmentos) <= 2 and re.search(padrao, caminho)):
                vistos.add(chave)
                sugestoes.append({"nome": texto if len(texto) >= 4 else nome, "url": url, "categoria": categoria,
                                  "motivo": f'link "{texto}" parece ser "{nome}"'})
                break
        if len(sugestoes) >= limite:
            break
    return sugestoes

# ------------------------------------------------------------------ resumo de uma matéria

class _LeitorMateria(HTMLParser):
    """Pega a descrição que o site publica (meta description / Open Graph) e os
    primeiros parágrafos do texto, fora de menus, cabeçalho e rodapé."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.meta: dict[str, str] = {}
        self.paragrafos: list[str] = []
        self._pilha: list[bool] = []
        self._p: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        a = {k: (v or "") for k, v in attrs}
        if tag == "meta":
            chave = (a.get("property") or a.get("name") or a.get("itemprop") or "").lower()
            if chave in ("description", "og:description", "twitter:description",
                         "article:published_time", "datepublished", "date", "og:updated_time"):
                self.meta.setdefault(chave, a.get("content", ""))
            return
        if tag in TAGS_VAZIAS:
            return
        classes = f"{a.get('class', '')} {a.get('id', '')}"
        self._pilha.append(tag in SEMPRE_IGNORADAS or tag in AREAS_IGNORADAS or CLASSES_MENU.search(classes))
        if tag == "p" and not any(self._pilha[:-1]) and not self._pilha[-1]:
            self._p = []

    def handle_endtag(self, tag):
        if tag in TAGS_VAZIAS:
            return
        if tag == "p" and self._p is not None:
            texto = limpar(" ".join(self._p))
            if len(texto) >= 60:
                self.paragrafos.append(texto)
            self._p = None
        if self._pilha:
            self._pilha.pop()

    def handle_data(self, data):
        if self._p is not None:
            self._p.append(data)


GENERICOS_DESCRICAO = re.compile(r"^(site oficial|portal|bem-vindo|seja bem-vindo|p[aá]gina inicial)", re.I)


def resumo_da_pagina(html: str, titulo: str = "", limite: int = 420) -> dict:
    """Resumo de uma matéria: a descrição que o próprio site publica ou, se não
    houver (ou for genérica), os primeiros parágrafos do texto."""
    leitor = _LeitorMateria()
    try:
        leitor.feed(html)
        leitor.close()
    except Exception:  # noqa: BLE001
        pass
    descricao = ""
    for chave in ("og:description", "description", "twitter:description"):
        d = limpar(leitor.meta.get(chave, ""))
        if len(d) >= 60 and not GENERICOS_DESCRICAO.match(d) and d.lower() != limpar(titulo).lower():
            descricao = d
            break
    if not descricao and leitor.paragrafos:
        partes, total = [], 0
        for p in leitor.paragrafos[:4]:
            if limpar(titulo) and p.lower().startswith(limpar(titulo).lower()):
                continue
            partes.append(p)
            total += len(p)
            if total >= limite:
                break
        descricao = " ".join(partes)
    if len(descricao) > limite:
        corte = descricao[:limite].rsplit(" ", 1)[0]
        descricao = corte.rstrip(" ,;:-–") + "…"
    data = None
    for chave in ("article:published_time", "datepublished", "date"):
        if leitor.meta.get(chave):
            data = normalizar_data(leitor.meta[chave])
            if data:
                break
    return {"resumo": descricao, "publicado": data}
