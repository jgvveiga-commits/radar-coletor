"""Acesso às páginas: download comum e navegador de verdade (para JavaScript).

- baixar(): download direto. Se o site recusar a conexão segura (servidores
  antigos, como o do SENAC Acre) tenta de novo em modo compatível — o
  certificado continua sendo verificado. Se o site bloquear o robô (403),
  tenta de novo identificando-se como navegador.
- Navegador: abre a página num Chromium (Playwright) e espera o conteúdo
  carregar. Só é usado quando necessário e só se estiver instalado.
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
AGENTE_NAVEGADOR = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36 RadarColetor/2.0")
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


class SiteBloqueou(Exception):
    """O site recusou o robô mesmo se identificando como navegador."""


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
    agente = AGENTE_ROBO
    for tentativa in range(3):
        try:
            r = _abrir(url, agente, contexto, limite)
            r.observacoes = obs
            return r
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 406, 429) and agente == AGENTE_ROBO:
                agente = AGENTE_NAVEGADOR
                obs.append("site recusou o robô; tentou como navegador")
                continue
            if e.code in (401, 403, 406, 429):
                raise SiteBloqueou(f"o site bloqueou o acesso (erro {e.code})") from None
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
        ctx = self._browser.new_context(user_agent=AGENTE_NAVEGADOR, locale="pt-BR", ignore_https_errors=False)
        pagina = ctx.new_page()
        try:
            resp = pagina.goto(url, wait_until="domcontentloaded", timeout=40_000)
            if resp is not None and resp.status in (401, 403, 429):
                raise SiteBloqueou(f"o site bloqueou o acesso mesmo pelo navegador (erro {resp.status})")
            if resp is not None and resp.status >= 400:
                raise RuntimeError(f"o site respondeu com erro {resp.status}")
            try:
                pagina.wait_for_load_state("networkidle", timeout=15_000)
            except Exception:  # noqa: BLE001
                pass
            pagina.evaluate("window.scrollTo(0, document.body ? document.body.scrollHeight : 0)")
            pagina.wait_for_timeout(espera_ms)
            return pagina.content(), pagina.url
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
