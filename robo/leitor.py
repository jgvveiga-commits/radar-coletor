"""Acesso às páginas: download comum e navegador de verdade (para JavaScript).

- baixar(): download direto. Se o site recusar a conexão segura (servidores
  antigos) tenta de novo em modo compatível — o certificado continua sendo
  verificado.
- Navegador: abre a página num Chromium (Playwright) e espera o conteúdo
  carregar. Usado só para páginas montadas por JavaScript, e só se instalado.

BLOQUEIO DE ACESSO: se o site responder 401/403/429 (ou parecido) ou mostrar
uma página de bloqueio (desafio anti-robô, captcha, "acesso negado"), o robô
NÃO tenta contornar: não muda a identificação, não usa o navegador e não tenta
outro caminho para a mesma página. Levanta SiteBloqueou, a seção fica com ERRO
e a coleta segue com as outras fontes.
"""
from __future__ import annotations

import gzip
import ssl
import threading
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
import zlib
from dataclasses import dataclass, field

AGENTE_ROBO = "RoboColetorUniversal/2.0 (+monitoramento de informacoes publicas)"
TEMPO_LIMITE = 25
TAMANHO_MAX = 6_000_000
TAMANHO_MAX_PDF = 15_000_000


@dataclass
class Resposta:
    bruto: bytes
    url_final: str
    tipo: str
    observacoes: list[str] = field(default_factory=list)

    @property
    def texto(self) -> str:
        return decodificar(self.bruto, self.tipo)


CODIGOS_BLOQUEIO = {401, 403, 406, 429, 451}
MSG_BLOQUEIO = "o site bloqueou o acesso{detalhe}. O robô não tenta contornar bloqueios."


class SiteBloqueou(Exception):
    """O site bloqueou o acesso. Não se insiste: a seção fica com ERRO."""

    def __init__(self, detalhe: str = ""):
        super().__init__(MSG_BLOQUEIO.format(detalhe=f" ({detalhe})" if detalhe else ""))


_SINAIS_BLOQUEIO = [
    "cf-browser-verification", "challenge-platform", "cf-chl-", "/cdn-cgi/challenge",
    "attention required! | cloudflare", "just a moment...", "g-recaptcha", "h-captcha", "hcaptcha.com",
    "<title>access denied", "<title>acesso negado", "<title>403 forbidden", "request unsuccessful. incapsula",
]


def parece_bloqueio(html: str) -> bool:
    """Página de bloqueio entregue com código 200 (desafio anti-robô, captcha...)."""
    inicio = (html or "")[:20000].lower()
    return any(s in inicio for s in _SINAIS_BLOQUEIO)


def _contexto_compativel() -> ssl.SSLContext:
    ctx = ssl.create_default_context()           # continua verificando o certificado
    try:
        ctx.set_ciphers("DEFAULT:@SECLEVEL=1")
    except ssl.SSLError:
        pass
    ctx.options |= getattr(ssl, "OP_LEGACY_SERVER_CONNECT", 0x4)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    return ctx


def _abrir(url: str, agente: str, contexto: ssl.SSLContext | None, limite: int) -> Resposta:
    req = urllib.request.Request(url, headers={
        "User-Agent": agente,
        "Accept": "text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9,application/pdf;q=0.8,*/*;q=0.5",
        "Accept-Encoding": "gzip, deflate",
        "Accept-Language": "pt-BR,pt;q=0.9",
    })
    with urllib.request.urlopen(req, timeout=TEMPO_LIMITE, context=contexto) as resp:
        bruto = resp.read(limite + 1)
        if len(bruto) > limite:
            raise ValueError("arquivo grande demais")
        cod = (resp.headers.get("Content-Encoding") or "").lower()
        if cod == "gzip":
            bruto = gzip.decompress(bruto)
        elif cod == "deflate":
            bruto = zlib.decompress(bruto)
        return Resposta(bruto, resp.geturl(), (resp.headers.get("Content-Type") or "").lower())


def _erro_de_ssl(e: Exception) -> bool:
    razao = getattr(e, "reason", e)
    return isinstance(razao, ssl.SSLError) and not isinstance(razao, ssl.SSLCertVerificationError)


def baixar(url: str, limite: int = TAMANHO_MAX) -> Resposta:
    obs: list[str] = []
    contexto = None
    for _tentativa in range(2):
        try:
            r = _abrir(url, AGENTE_ROBO, contexto, limite)
            r.observacoes = obs
            if not r.bruto[:5].startswith(b"%PDF") and parece_bloqueio(decodificar(r.bruto[:20000], r.tipo)):
                raise SiteBloqueou("página de verificação anti-robô")
            return r
        except urllib.error.HTTPError as e:
            if e.code in CODIGOS_BLOQUEIO:
                raise SiteBloqueou(f"erro {e.code}") from None
            raise
        except (urllib.error.URLError, ssl.SSLError) as e:
            if contexto is None and _erro_de_ssl(e):
                contexto = _contexto_compativel()
                obs.append("conexão segura em modo compatível")
                continue
            raise
    raise RuntimeError("não foi possível acessar o site")


def decodificar(bruto: bytes, tipo: str) -> str:
    import re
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
    for cod in ["utf-8"] + candidatos + ["cp1252"]:
        try:
            return bruto.decode(cod)
        except (LookupError, UnicodeDecodeError):
            continue
    return bruto.decode("latin-1", "replace")


# ---------------------------------------------------------------- robots.txt
_robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}
_robots_trava = threading.Lock()


def permitido_por_robots(url: str) -> bool:
    p = urllib.parse.urlsplit(url)
    base = f"{p.scheme}://{p.netloc}"
    with _robots_trava:
        if base not in _robots:
            rp = urllib.robotparser.RobotFileParser()
            try:
                rp.parse(baixar(base + "/robots.txt", limite=500_000).texto.splitlines())
                _robots[base] = rp
            except Exception:
                _robots[base] = None          # sem robots.txt: liberado
        rp = _robots[base]
    return True if rp is None else rp.can_fetch(AGENTE_ROBO, url)


# ---------------------------------------------------------------- navegador
class Navegador:
    """Um Chromium para a execução inteira. Use sempre na mesma thread."""

    def __init__(self):
        self._pw = None
        self._browser = None
        self.motivo_indisponivel: str | None = None

    def disponivel(self) -> bool:
        if self._browser:
            return True
        if self.motivo_indisponivel:
            return False
        try:
            from playwright.sync_api import sync_playwright
        except ImportError:
            self.motivo_indisponivel = "navegador não instalado nesta execução"
            return False
        try:
            self._pw = sync_playwright().start()
            self._browser = self._pw.chromium.launch(args=["--disable-dev-shm-usage"])
            return True
        except Exception as e:  # noqa: BLE001
            self.motivo_indisponivel = f"navegador não abriu ({str(e)[:120]})"
            return False

    def abrir(self, url: str, espera_ms: int = 2500) -> tuple[str, str]:
        """Retorna (html, url_final) depois que a página carregou."""
        if not self.disponivel():
            raise RuntimeError(self.motivo_indisponivel)
        # identificação padrão do navegador automatizado (sem se passar por pessoa)
        ctx = self._browser.new_context(locale="pt-BR", ignore_https_errors=False)
        pagina = ctx.new_page()
        try:
            resp = pagina.goto(url, wait_until="domcontentloaded", timeout=40_000)
            if resp is not None and resp.status in CODIGOS_BLOQUEIO:
                raise SiteBloqueou(f"erro {resp.status}")
            if resp is not None and resp.status >= 400:
                raise RuntimeError(f"o site respondeu com erro {resp.status}")
            try:
                pagina.wait_for_load_state("networkidle", timeout=15_000)
            except Exception:  # noqa: BLE001
                pass
            pagina.evaluate("window.scrollTo(0, document.body ? document.body.scrollHeight : 0)")
            pagina.wait_for_timeout(espera_ms)
            html = pagina.content()
            if parece_bloqueio(html):
                raise SiteBloqueou("página de verificação anti-robô")
            return html, pagina.url
        finally:
            ctx.close()

    def fechar(self):
        try:
            if self._browser:
                self._browser.close()
            if self._pw:
                self._pw.stop()
        except Exception:  # noqa: BLE001
            pass
