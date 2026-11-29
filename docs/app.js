/* Radar Coletor — painel */
'use strict';

const CFG = window.RADAR || {};
// Sessão só nesta aba: fechou o navegador, precisa entrar de novo (bom para computador compartilhado).
const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseChavePublica, {
  auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

const UFS = ['BR','AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
const CATEGORIAS = ['Cursos gratuitos','Cursos','Vagas e seleções','Concursos','Editais e licitações','Eventos','Notícias','Política','Polícia e segurança','Saúde','Educação','Cultura e entretenimento','Esportes','Economia','Outros'];
const PACOTE_SENAC = [['BR','SENAC Nacional','https://www.senac.br/'],['AC','SENAC Acre','https://portal.ac.senac.br/'],['AL','SENAC Alagoas','https://www.al.senac.br/'],['AP','SENAC Amapá','https://www.ap.senac.br/'],['AM','SENAC Amazonas','https://am.senac.br/'],['BA','SENAC Bahia','https://www.ba.senac.br/'],['CE','SENAC Ceará','https://www.ce.senac.br/'],['DF','SENAC Distrito Federal','https://www.df.senac.br/'],['ES','SENAC Espírito Santo','https://es.senac.br/'],['GO','SENAC Goiás','https://www.go.senac.br/'],['MA','SENAC Maranhão','https://www.ma.senac.br/'],['MT','SENAC Mato Grosso','https://www.mt.senac.br/'],['MS','SENAC Mato Grosso do Sul','https://www.ms.senac.br/'],['MG','SENAC Minas Gerais','https://www.mg.senac.br/'],['PA','SENAC Pará','https://www.pa.senac.br/'],['PB','SENAC Paraíba','https://www.pb.senac.br/'],['PR','SENAC Paraná','https://www.pr.senac.br/'],['PE','SENAC Pernambuco','https://www.pe.senac.br/'],['PI','SENAC Piauí','https://www.pi.senac.br/'],['RJ','SENAC Rio de Janeiro','https://www.rj.senac.br/'],['RN','SENAC Rio Grande do Norte','https://www2.rn.senac.br/'],['RS','SENAC Rio Grande do Sul','https://www.senacrs.com.br/'],['RO','SENAC Rondônia','https://www.ro.senac.br/'],['RR','SENAC Roraima','https://www.rr.senac.br/'],['SC','SENAC Santa Catarina','https://portal.sc.senac.br/'],['SP','SENAC São Paulo','https://www.sp.senac.br/'],['SE','SENAC Sergipe','https://www.se.senac.br/'],['SE','SENAC Sergipe – Cursos gratuitos (PSG)','https://psg.se.senac.br/'],['TO','SENAC Tocantins','https://to.senac.br/']];

const E = {
  usuario: null, admin: false, gestorDe: new Set(), acessos: [],
  bases: [], fontes: [], usuarios: [], pagina: 0, porPagina: 50,
  v3: false, instituicoes: [], sugestoes: [],   // v3 = banco com instituições e seções (arquivo 03)
};

// ---------- utilidades ----------
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...filhos) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'on') Object.entries(v).forEach(([ev, fn]) => e.addEventListener(ev, fn)); else e[k] = v; } filhos.flat().forEach(f => f != null && f !== false && e.append(f)); return e; };
const fmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
const quando = s => s ? fmt.format(new Date(s)) : '—';
const dataBR = d => d ? d.split('-').reverse().join('/') : '';
const hojeBR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const somaDias = (iso, n) => { const d = new Date((iso || hojeBR()) + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const listaUfs = t => [...new Set((t || '').toUpperCase().split(/[\s,;]+/).filter(u => UFS.includes(u)))];
const nomeBase = id => (E.bases.find(b => b.id === id) || {}).nome || '—';
let tAviso;
function aviso(texto, erro = false) { const a = $('aviso'); a.textContent = texto; a.style.background = erro ? '#b42318' : '#1d2330'; a.hidden = false; clearTimeout(tAviso); tAviso = setTimeout(() => a.hidden = true, erro ? 7000 : 3500); }
function traduzErro(e) {
  const m = (e && (e.message || e.error_description || String(e))) || 'erro';
  if (/Invalid login/i.test(m)) return 'E-mail ou senha incorretos.';
  if (/Email not confirmed/i.test(m)) return 'E-mail ainda não confirmado. Peça ao administrador.';
  if (/row-level security|permission denied/i.test(m)) return 'Você não tem permissão para isso.';
  if (/duplicate key.*bases_nome/i.test(m)) return 'Já existe uma base com esse nome.';
  if (/duplicate key.*base_id_url/i.test(m)) return 'Essa base já tem uma fonte com esse endereço.';
  if (/duplicate key.*user_id_base_id/i.test(m)) return 'Essa pessoa já tem acesso a essa base. Edite o acesso existente.';
  if (/check constraint.*url/i.test(m)) return 'Endereço inválido. Use o endereço completo, começando com https://';
  if (/Could not find the function|PGRST202|relation .*coletas.* does not exist/i.test(m)) return 'O banco ainda não tem a atualização da pesquisa pelo painel. O administrador precisa rodar o arquivo supabase/02-pesquisa-pelo-painel.sql.';
  if (/rate limit/i.test(m)) return 'Muitas tentativas seguidas. Aguarde alguns minutos.';
  if (/Password should be/i.test(m)) return 'Senha fraca: use pelo menos 8 caracteres.';
  return m;
}
async function q(promessa) { const { data, error, count } = await promessa; if (error) throw error; return count != null && data == null ? { count } : (count != null ? Object.assign(data, { count }) : data); }
function opcoes(sel, itens, primeira) { const s = typeof sel === 'string' ? $(sel) : sel, atual = s.value; s.replaceChildren(); if (primeira != null) s.append(el('option', { value: '', textContent: primeira })); itens.forEach(([v, t]) => s.append(el('option', { value: v, textContent: t }))); if ([...s.options].some(o => o.value === atual)) s.value = atual; }
function situacaoAcesso(a) {
  if (a.bloqueado) return ['Bloqueado', 'erro'];
  if (!a.valido_ate) return ['Ativo, sem prazo', 'ok'];
  const dias = Math.round((new Date(a.valido_ate + 'T12:00:00') - new Date(hojeBR() + 'T12:00:00')) / 864e5);
  if (dias < 0) return [`Vencido em ${dataBR(a.valido_ate)}`, 'erro'];
  if (dias <= 7) return [`Vence em ${dias === 0 ? 'hoje' : dias + ' dia(s)'} (${dataBR(a.valido_ate)})`, 'aviso'];
  return [`Ativo até ${dataBR(a.valido_ate)}`, 'ok'];
}
function mostrarTela(id) { ['tela-login', 'tela-nova-senha', 'tela-sem-acesso', 'tela-app'].forEach(t => $(t).hidden = t !== id); }

// ---------- login ----------
document.querySelectorAll('.nome-sistema').forEach(e => e.textContent = CFG.nome || 'Radar Coletor');
document.title = CFG.nome || 'Radar Coletor';

$('form-login').addEventListener('submit', async ev => {
  ev.preventDefault();
  const msg = $('l-msg'); msg.hidden = true; msg.className = 'msg';
  const email = $('l-email').value.trim();
  try {
    if ($('bloco-senha').hidden) {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      if (error) throw error;
      msg.className = 'msg ok'; msg.textContent = 'Se esse e-mail tiver acesso, enviamos um link para criar nova senha.'; msg.hidden = false;
      return;
    }
    $('b-entrar').disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email, password: $('l-senha').value });
    if (error) throw error;
  } catch (e) { msg.textContent = traduzErro(e); msg.hidden = false; }
  finally { $('b-entrar').disabled = false; }
});
$('b-esqueci').onclick = () => {
  const modoRec = !$('bloco-senha').hidden;
  $('bloco-senha').hidden = modoRec; $('l-senha').required = !modoRec;
  $('b-entrar').textContent = modoRec ? 'Enviar link por e-mail' : 'Entrar';
  $('b-esqueci').textContent = modoRec ? 'Voltar para o login' : 'Esqueci minha senha';
  $('l-msg').hidden = true;
};
$('form-nova-senha').addEventListener('submit', async ev => {
  ev.preventDefault();
  const msg = $('ns-msg');
  const { error } = await sb.auth.updateUser({ password: $('ns-senha').value });
  if (error) { msg.className = 'msg'; msg.textContent = traduzErro(error); msg.hidden = false; return; }
  history.replaceState(null, '', location.pathname);
  recuperando = false; aviso('Senha alterada.'); iniciar();
});
async function sair() { await sb.auth.signOut(); location.reload(); }
window.sair = sair;

let recuperando = /type=recovery/.test(location.hash);
let iniciando = false;
sb.auth.onAuthStateChange((evento, sessao) => {
  if (evento === 'PASSWORD_RECOVERY') { recuperando = true; mostrarTela('tela-nova-senha'); return; }
  if (evento === 'SIGNED_IN' && !recuperando && (!E.usuario || E.usuario.id !== sessao.user.id)) iniciar();
});

// ---------- início ----------
async function iniciar() {
  if (iniciando) return;
  iniciando = true;
  try { await iniciarDeVerdade(); } finally { iniciando = false; }
}
async function iniciarDeVerdade() {
  const { data: { session } } = await sb.auth.getSession();
  if (recuperando) { mostrarTela('tela-nova-senha'); return; }
  if (!session) { mostrarTela('tela-login'); return; }
  E.usuario = session.user;
  try {
    const [adm, acessos] = await Promise.all([
      q(sb.from('administradores').select('user_id').eq('user_id', E.usuario.id).maybeSingle()),
      q(sb.from('acessos').select('*').eq('user_id', E.usuario.id)),
    ]);
    E.admin = !!adm;
    E.acessos = acessos || [];
  } catch (e) { aviso(traduzErro(e), true); }
  await carregarBases();
  const validos = E.acessos.filter(a => situacaoAcesso(a)[1] !== 'erro' && E.bases.some(b => b.id === a.base_id));
  if (!E.admin && !validos.length) {
    const temAlgum = E.acessos.length;
    $('sa-texto').textContent = temAlgum ? 'Seu acesso expirou ou foi bloqueado. Fale com o administrador para renovar.' : 'Sua conta ainda não tem acesso a nenhuma base. Fale com o administrador.';
    mostrarTela('tela-sem-acesso'); return;
  }
  E.gestorDe = new Set(validos.filter(a => a.papel === 'gestor').map(a => a.base_id));
  const meu = validos[0];
  $('u-nome').textContent = (E.admin ? 'Administrador · ' : '') + (meu?.nome || E.usuario.email) + (!E.admin && meu?.valido_ate ? ` · acesso até ${dataBR(meu.valido_ate)}` : '');
  document.querySelectorAll('[data-admin]').forEach(x => x.hidden = !E.admin);
  document.querySelectorAll('[data-gestor]').forEach(x => x.hidden = !(E.admin || E.gestorDe.size));
  opcoes('n-uf', UFS.map(u => [u, u]), 'Todos os estados');
  opcoes('n-cat', CATEGORIAS.map(c => [c, c]), 'Todas as categorias');
  opcoes('df-uf', UFS.map(u => [u, u]));
  const lista = (id, valores) => $(id).replaceChildren(...valores.map(v => el('option', { value: v })));
  lista('lista-segmentos', SEGMENTOS); lista('lista-categorias', CATEGORIAS);
  E.v3 = !(await sb.from('instituicoes').select('id').limit(1)).error;
  document.querySelectorAll('[data-v3]').forEach(x => x.hidden = !E.v3);
  mostrarTela('tela-app');
  await carregarFontes();
  carregarNovidades(true);
  prepararPesquisa();
}

async function carregarBases() {
  try { E.bases = await q(sb.from('bases').select('*').order('nome')) || []; } catch (e) { E.bases = []; aviso(traduzErro(e), true); }
  const lista = E.bases.map(b => [b.id, b.nome + (b.ativa ? '' : ' (desativada)')]);
  opcoes('n-base', lista, 'Todas as bases'); opcoes('f-base', lista, 'Todas as bases'); opcoes('u-base', lista, 'Todas as bases'); opcoes('r-base', lista, 'Todas as bases');
  $('n-base').hidden = E.bases.length < 2; $('f-base').hidden = E.bases.length < 2; $('r-base').hidden = E.bases.length < 2;
  opcoes('p-base', E.bases.filter(b => b.ativa).map(b => [b.id, b.nome]));
}

// ---------- abas ----------
document.querySelectorAll('#abas button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#abas button').forEach(x => x.classList.toggle('ativa', x === b));
  ['novidades', 'fontes', 'relatorios', 'bases', 'usuarios', 'config'].forEach(a => $('aba-' + a).hidden = a !== b.dataset.aba);
  $('pesquisa').hidden = !PESQ.disponivel || !['novidades', 'fontes'].includes(b.dataset.aba);
  ({ novidades: () => carregarNovidades(true), fontes: carregarFontes, relatorios: carregarRelatorios, bases: carregarBasesAba, usuarios: carregarUsuarios, config: carregarConfig })[b.dataset.aba]();
});

// ---------- novidades ----------
let tBusca;
['n-base', 'n-inst', 'n-uf', 'n-cat', 'n-periodo', 'n-base-inicial'].forEach(id => $(id).addEventListener('change', () => carregarNovidades(true)));
$('n-busca').addEventListener('input', () => { clearTimeout(tBusca); tBusca = setTimeout(() => carregarNovidades(true), 350); });
$('n-mais').onclick = () => carregarNovidades(false);

async function carregarNovidades(doZero) {
  if (doZero) { E.pagina = 0; $('n-lista').replaceChildren(el('p', { className: 'vazio', textContent: 'Carregando…' })); }
  const campos = 'id,titulo,url,resumo,categoria,uf,publicado_em,visto_em,base_inicial,base_id,fonte_id,' + (E.v3 ? 'fontes(nome,secao,instituicao_id)' : 'fontes(nome)');
  let consulta = sb.from('itens').select(campos, { count: 'exact' })
    .order('visto_em', { ascending: false }).order('id', { ascending: false })
    .range(E.pagina * E.porPagina, E.pagina * E.porPagina + E.porPagina - 1);
  const base = $('n-base').value, uf = $('n-uf').value, cat = $('n-cat').value, dias = +$('n-periodo').value, busca = $('n-busca').value.trim();
  if (base) consulta = consulta.eq('base_id', base);
  const inst = E.v3 ? $('n-inst').value : '';
  if (inst) {
    const ids = E.fontes.filter(f => f.instituicao_id === inst).map(f => f.id);
    consulta = consulta.in('fonte_id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
  }
  if (uf) consulta = consulta.eq('uf', uf);
  if (cat) consulta = consulta.eq('categoria', cat);
  if (dias) consulta = consulta.gte('visto_em', new Date(Date.now() - dias * 864e5).toISOString());
  if (!$('n-base-inicial').checked) consulta = consulta.eq('base_inicial', false);
  if (busca) consulta = consulta.ilike('titulo', '%' + busca.replace(/[%_,()]/g, ' ') + '%');
  let itens;
  try { itens = await q(consulta); } catch (e) { $('n-lista').replaceChildren(el('p', { className: 'vazio', textContent: traduzErro(e) })); return; }
  if (doZero) $('n-lista').replaceChildren();
  const total = itens.count || 0;
  if (doZero) {
    let novos24 = 0;
    try { novos24 = (await q(sb.from('itens').select('id', { count: 'exact', head: true }).eq('base_inicial', false).gte('visto_em', new Date(Date.now() - 864e5).toISOString()))).count || 0; } catch { /* sem contagem */ }
    const ok = E.fontes.filter(f => f.ativa && f.situacao === 'ok').length, ativas = E.fontes.filter(f => f.ativa).length;
    const vazias = E.fontes.filter(f => f.ativa && f.situacao === 'vazia').length;
    $('n-resumo').replaceChildren(
      el('div', {}, el('b', { textContent: total }), el('span', { textContent: 'itens neste filtro' })),
      el('div', {}, el('b', { textContent: novos24 }), el('span', { textContent: 'novidades nas últimas 24h' })),
      el('div', {}, el('b', { textContent: ativas ? `${ok}/${ativas}` : '—' }), el('span', { textContent: (E.v3 ? 'seções com conteúdo' : 'fontes funcionando') + (vazias ? ` · ${vazias} vazia(s)` : '') })));
    if (!itens.length) $('n-lista').append(el('p', { className: 'vazio', textContent: E.fontes.length ? 'Nada encontrado com esses filtros. Tente "Tudo" no período ou marque "Incluir itens da 1ª leitura".' : 'Ainda não há fontes cadastradas.' }));
  }
  itens.forEach(i => $('n-lista').append(el('div', { className: 'item' },
    el('a', { className: 'titulo', href: i.url, target: '_blank', rel: 'noopener noreferrer', textContent: i.titulo }),
    i.resumo ? el('p', { textContent: i.resumo.slice(0, 240) }) : null,
    el('div', { className: 'meta' },
      el('span', { className: 'etq cinza', textContent: i.uf }),
      el('span', { className: 'etq', textContent: i.categoria }),
      i.base_inicial ? null : el('span', { className: 'etq novo', textContent: 'novo' }),
      E.bases.length > 1 ? el('span', { textContent: nomeBase(i.base_id) + ' ·' }) : null,
      el('span', { textContent: i.fontes?.instituicao_id ? `${nomeInstituicao(i.fontes.instituicao_id)} · ${i.fontes.secao || i.fontes.nome}` : (i.fontes?.nome || '') }),
      el('span', { textContent: '· encontrado em ' + quando(i.visto_em) }),
      i.publicado_em ? el('span', { textContent: '· publicado em ' + quando(i.publicado_em) }) : null))));
  E.pagina++;
  $('n-mais').hidden = E.pagina * E.porPagina >= total;
}

// ---------- instituições e seções (aba Fontes) ----------
// Base → Instituição → Seções. Cada seção é uma "fonte": uma página do site.
const SEGMENTOS = ['Educação', 'Notícias', 'Política', 'Polícia e segurança', 'Cursos e concursos', 'Cultura e entretenimento',
  'Prefeituras e órgãos públicos', 'Câmaras municipais', 'Comércio e serviços', 'Saúde', 'Outros'];
const ROTULO_SIT = { ok: ['OK', 'ok'], vazia: ['Vazia', 'aviso'], parcial: ['Parcial', 'aviso'], erro: ['Erro', 'erro'] };
const ROTULO_LEITURA = { rss: 'via RSS', links: 'via links da página', js: 'via navegador (JavaScript)', pdf: 'documento PDF' };
const DICA_SIT = {
  ok: 'Encontrou conteúdo e gravou.',
  vazia: 'A página abriu, mas nenhum item foi reconhecido.',
  parcial: 'Encontrou conteúdo, mas parte não pôde ser gravada.',
  erro: 'Não foi possível ler a página.',
};
['f-busca', 'f-base', 'f-sit'].forEach(id => $(id).addEventListener('input', desenharFontes));
const podeEditar = baseId => E.admin || E.gestorDe.has(baseId);
function basesEditaveis() { return E.bases.filter(b => podeEditar(b.id)); }
const nomeInstituicao = id => (E.instituicoes.find(i => i.id === id) || {}).nome || '';
const nomeSecao = f => f.secao || f.nome;

async function carregarFontes() {
  try { E.fontes = await q(sb.from('fontes').select('*').order('nome')) || []; } catch (e) { aviso(traduzErro(e), true); }
  if (E.v3) {
    try {
      const [insts, sugs] = await Promise.all([
        q(sb.from('instituicoes').select('*').order('nome')),
        q(sb.from('sugestoes_secoes').select('*').eq('status', 'pendente').order('criado_em')),
      ]);
      E.instituicoes = insts || []; E.sugestoes = sugs || [];
    } catch (e) { aviso(traduzErro(e), true); }
  }
  desenharFontes();
  atualizarInstituicoesPesquisa();
  atualizarFiltroInstituicao();
}

function situacaoFonte(f) {
  if (!f.ativa) return ['Pausada', 'cinza'];
  if (!f.ultima_verificacao) return ['Aguardando 1ª leitura', 'aviso'];
  return ROTULO_SIT[f.situacao] || ['Erro', 'erro'];
}
function passaFiltro(f, busca, sit) {
  const bateSit = !sit || (sit === 'pausada' ? !f.ativa : sit === 'nunca' ? f.ativa && !f.ultima_verificacao : f.ativa && f.situacao === sit);
  const bateBusca = !busca || `${f.nome} ${f.secao || ''} ${f.url}`.toLowerCase().includes(busca);
  return bateSit && bateBusca;
}

function desenharFontes() {
  $('f-legado').hidden = E.v3; $('f-grupos').hidden = !E.v3;
  $('f-nova-inst').hidden = !E.v3;
  if (!E.v3) { desenharFontesLegado(); return; }
  const busca = $('f-busca').value.toLowerCase().trim(), base = $('f-base').value, sit = $('f-sit').value;
  const alvo = $('f-grupos'); alvo.replaceChildren();
  const grupos = E.instituicoes.filter(i => !base || i.base_id === base).map(i => ({ inst: i, secoes: E.fontes.filter(f => f.instituicao_id === i.id) }));
  const soltas = E.fontes.filter(f => !f.instituicao_id && (!base || f.base_id === base));
  if (soltas.length) grupos.push({ inst: { id: null, nome: 'Sem instituição', base_id: soltas[0].base_id, ativa: true, segmento: '' }, secoes: soltas });
  let mostrados = 0;
  for (const { inst, secoes } of grupos) {
    const instBate = busca && inst.nome.toLowerCase().includes(busca);
    const visiveis = instBate && !sit ? secoes : secoes.filter(f => passaFiltro(f, instBate ? '' : busca, sit));
    if (!visiveis.length && !(instBate && !sit) && (busca || sit)) continue;
    mostrados++;
    alvo.append(cartaoInstituicao(inst, visiveis, secoes));
  }
  if (!mostrados) alvo.append(el('p', { className: 'vazio', textContent: E.instituicoes.length ? 'Nada com esse filtro.' : 'Nenhuma instituição cadastrada. Comece com "+ Instituição" ou "+ Pacote SENAC".' }));
}

function cartaoInstituicao(inst, secoes, todas) {
  const edita = podeEditar(inst.base_id);
  const conta = s => todas.filter(f => f.ativa && f.ultima_verificacao && f.situacao === s).length;
  const ativas = todas.filter(f => f.ativa).length;
  const resumo = [`${todas.length} seção(ões)`, `${conta('ok')} OK`];
  if (conta('vazia')) resumo.push(`${conta('vazia')} vazia(s)`);
  if (conta('erro') + conta('parcial')) resumo.push(`${conta('erro') + conta('parcial')} com erro`);
  if (todas.length - ativas) resumo.push(`${todas.length - ativas} pausada(s)`);
  const sugs = inst.id ? E.sugestoes.filter(s => s.instituicao_id === inst.id) : [];
  return el('section', { className: 'inst' + (inst.ativa ? '' : ' pausada') },
    el('div', { className: 'inst-topo' },
      el('div', {},
        el('h3', { textContent: inst.nome }),
        el('div', { className: 'meta' },
          inst.segmento ? el('span', { className: 'etq', textContent: inst.segmento }) : null,
          inst.uf ? el('span', { className: 'etq cinza', textContent: inst.uf }) : null,
          E.bases.length > 1 ? el('span', { className: 'etq cinza', textContent: nomeBase(inst.base_id) }) : null,
          inst.ativa ? null : el('span', { className: 'etq aviso', textContent: 'Instituição pausada' }),
          inst.site ? el('a', { href: inst.site, target: '_blank', rel: 'noopener noreferrer', className: 'sub', textContent: inst.site }) : null),
        el('div', { className: 'sub', textContent: resumo.join(' · ') })),
      inst.id ? el('div', { className: 'acoes' },
        el('button', { className: 'btn peq prim', textContent: 'Pesquisar', disabled: !inst.ativa || !ativas, title: 'Pesquisar agora todas as seções desta instituição', on: { click: () => pedirPesquisa({ base: inst.base_id, instituicao: inst.id }) } }),
        edita ? el('button', { className: 'btn peq', textContent: '+ Seção', on: { click: () => abrirFonte(null, inst) } }) : null,
        edita ? el('button', { className: 'btn peq', textContent: 'Descobrir seções', title: 'O robô visita o site e sugere seções', on: { click: () => pedirPesquisa({ base: inst.base_id, instituicao: inst.id, modo: 'descoberta' }) } }) : null,
        edita ? el('button', { className: 'btn peq', textContent: 'Editar', on: { click: () => abrirInstituicao(inst) } }) : null,
        edita ? el('button', { className: 'btn peq', textContent: inst.ativa ? 'Pausar' : 'Ativar', on: { click: () => salvarInstituicao(inst, { ativa: !inst.ativa }) } }) : null,
        edita ? el('button', { className: 'btn peq perigo', textContent: 'Excluir', on: { click: () => excluirInstituicao(inst, todas) } }) : null) : null),
    edita && sugs.length ? caixaSugestoes(inst, sugs) : null,
    secoes.length ? el('div', { className: 'tabela' }, el('table', {},
      el('thead', {}, el('tr', {}, ...['Seção', 'Categoria', 'Situação', 'Itens', 'Última leitura', ''].map((t, i) => el('th', { textContent: t, className: [3, 4].includes(i) ? 'cel-esconde' : '' })))),
      el('tbody', {}, secoes.map(linhaSecao)))) : el('p', { className: 'sub', style: 'margin:8px 0 0', textContent: todas.length ? 'Nenhuma seção com esse filtro.' : 'Nenhuma seção ainda. Use "+ Seção" ou "Descobrir seções".' }));
}

function linhaSecao(f) {
  const [txt, cls] = situacaoFonte(f);
  const edita = podeEditar(f.base_id);
  const avancado = [];
  const cfg = f.config || {};
  if (cfg.max_paginas > 1) avancado.push(`até ${cfg.max_paginas} páginas`);
  if (cfg.incluir) avancado.push(`filtro: ${cfg.incluir}`);
  if (cfg.area) avancado.push(`área: ${cfg.area}`);
  if (f.tipo && f.tipo !== 'auto') avancado.push({ rss: 'RSS', html: 'só links', js: 'JavaScript', pdf: 'PDF' }[f.tipo]);
  return el('tr', {},
    el('td', {}, el('div', { textContent: nomeSecao(f) }),
      el('a', { href: f.url, target: '_blank', rel: 'noopener noreferrer', className: 'sub', textContent: f.url }),
      avancado.length ? el('div', { className: 'sub', textContent: avancado.join(' · ') }) : null),
    el('td', { textContent: f.categoria_padrao || 'automática' }),
    el('td', {}, el('span', { className: 'etq ' + cls, textContent: txt, title: DICA_SIT[f.situacao] || '' }),
      f.mensagem && f.ativa ? el('div', { className: 'sub', textContent: f.mensagem }) : null,
      f.metodo ? el('div', { className: 'sub', textContent: ROTULO_LEITURA[f.metodo] || f.metodo }) : null),
    el('td', { className: 'cel-esconde', textContent: f.encontrados != null ? `${f.encontrados} encontrados` + (f.novos ? ` · ${f.novos} novos` : '') + (f.paginas_lidas > 1 ? ` · ${f.paginas_lidas} págs.` : '') : '—' }),
    el('td', { className: 'cel-esconde', textContent: quando(f.ultima_verificacao) }),
    el('td', {}, edita ? el('div', { className: 'acoes' },
      el('button', { className: 'btn peq', textContent: 'Testar', title: 'Ler só esta seção agora', on: { click: () => pedirPesquisa({ base: f.base_id, instituicao: f.instituicao_id, fonte: f.id }) } }),
      el('button', { className: 'btn peq', textContent: 'Editar', on: { click: () => abrirFonte(f) } }),
      el('button', { className: 'btn peq', textContent: f.ativa ? 'Pausar' : 'Ativar', on: { click: () => salvarCampoFonte(f, { ativa: !f.ativa }) } }),
      el('button', { className: 'btn peq perigo', textContent: 'Excluir', on: { click: () => excluirFonte(f) } })) : null));
}

function caixaSugestoes(inst, sugs) {
  return el('div', { className: 'sugestoes' },
    el('div', { className: 'sug-topo' },
      el('b', { textContent: `O robô encontrou ${sugs.length} possível(is) seção(ões) neste site:` }),
      el('button', { className: 'btn peq prim', textContent: 'Adicionar todas', on: { click: () => aceitarSugestoes(inst, sugs) } })),
    sugs.map(s => el('div', { className: 'sug' },
      el('div', {}, el('div', { textContent: s.nome }), el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', className: 'sub', textContent: s.url })),
      el('span', { className: 'etq', textContent: s.categoria || 'automática' }),
      el('div', { className: 'acoes' },
        el('button', { className: 'btn peq', textContent: 'Adicionar', on: { click: () => aceitarSugestoes(inst, [s]) } }),
        el('button', { className: 'btn peq', textContent: 'Ignorar', on: { click: () => ignorarSugestao(s) } })))));
}
async function aceitarSugestoes(inst, sugs) {
  const existentes = new Set(E.fontes.filter(f => f.base_id === inst.base_id).map(f => f.url));
  const novas = sugs.filter(s => !existentes.has(s.url)).map(s => ({
    base_id: inst.base_id, instituicao_id: inst.id, nome: `${inst.nome} – ${s.nome}`, secao: s.nome,
    uf: inst.uf || 'BR', url: s.url, tipo: 'auto', categoria_padrao: s.categoria || null, config: {},
  }));
  try {
    if (novas.length) await q(sb.from('fontes').insert(novas));
    await q(sb.from('sugestoes_secoes').update({ status: 'aceita' }).in('id', sugs.map(s => s.id)));
    aviso(`${novas.length} seção(ões) adicionada(s). Use "Testar" para conferir cada uma.`);
    carregarFontes();
  } catch (e) { aviso(traduzErro(e), true); }
}
async function ignorarSugestao(s) {
  try { await q(sb.from('sugestoes_secoes').update({ status: 'ignorada' }).eq('id', s.id)); carregarFontes(); } catch (e) { aviso(traduzErro(e), true); }
}

// ----- instituição: criar / editar / pausar / excluir
let instEditando = null;
function abrirInstituicao(inst) {
  instEditando = inst || null;
  opcoes('di-base', basesEditaveis().map(b => [b.id, b.nome]));
  if (!$('di-base').options.length) { aviso('Crie uma base primeiro (aba Bases).', true); return; }
  opcoes('di-uf', UFS.map(u => [u, u]));
  $('di-titulo').textContent = inst ? 'Editar instituição' : 'Nova instituição';
  $('di-base').value = inst?.base_id || $('f-base').value || $('di-base').options[0].value; $('di-base').disabled = !!inst;
  $('di-nome').value = inst?.nome || ''; $('di-segmento').value = inst?.segmento || 'Educação';
  $('di-uf').value = inst?.uf || 'SE'; $('di-site').value = inst?.site || ''; $('di-obs').value = inst?.observacoes || '';
  $('di-ativa').checked = inst ? inst.ativa : true;
  $('d-inst').showModal();
}
$('f-nova-inst').onclick = () => abrirInstituicao(null);
$('form-inst').addEventListener('submit', async ev => {
  if (ev.submitter?.value !== 'salvar') return;
  ev.preventDefault();
  const dados = { nome: $('di-nome').value.trim(), segmento: $('di-segmento').value.trim() || 'Outros', uf: $('di-uf').value,
    site: $('di-site').value.trim() || null, observacoes: $('di-obs').value.trim() || null, ativa: $('di-ativa').checked };
  try {
    if (instEditando) await q(sb.from('instituicoes').update(dados).eq('id', instEditando.id));
    else await q(sb.from('instituicoes').insert({ ...dados, base_id: $('di-base').value }));
    $('d-inst').close(); aviso(instEditando ? 'Instituição salva.' : 'Instituição criada. Agora cadastre as seções ou use "Descobrir seções".'); carregarFontes();
  } catch (e) { aviso(traduzErro(e), true); }
});
async function salvarInstituicao(inst, campos) { try { await q(sb.from('instituicoes').update(campos).eq('id', inst.id)); carregarFontes(); } catch (e) { aviso(traduzErro(e), true); } }
async function excluirInstituicao(inst, secoes) {
  const t = prompt(`ATENÇÃO: excluir "${inst.nome}" apaga também as ${secoes.length} seção(ões) e todos os itens coletados delas.\nPara só parar de pesquisar, use "Pausar".\n\nPara confirmar, digite o nome da instituição:`);
  if (t == null) return;
  if (t.trim() !== inst.nome) { aviso('Nome diferente. Nada foi excluído.', true); return; }
  try { await q(sb.from('instituicoes').delete().eq('id', inst.id)); aviso('Instituição excluída.'); carregarFontes(); } catch (e) { aviso(traduzErro(e), true); }
}

// ----- seção: criar / editar / pausar / excluir
let fonteEditando = null;
function instituicoesDaBase(baseId) { return E.instituicoes.filter(i => i.base_id === baseId); }
function preencherInstituicoesDialogo() {
  const lista = instituicoesDaBase($('df-base').value).map(i => [i.id, i.nome]);
  opcoes('df-inst', lista);
  $('df-bloco-inst').hidden = !E.v3;
}
$('df-base').addEventListener('change', preencherInstituicoesDialogo);
$('df-inst').addEventListener('change', () => { const i = E.instituicoes.find(x => x.id === $('df-inst').value); if (i && !fonteEditando) $('df-uf').value = i.uf || $('df-uf').value; });
function abrirFonte(f, inst = null) {
  fonteEditando = f || null;
  opcoes('df-base', basesEditaveis().map(b => [b.id, b.nome]));
  if (!$('df-base').options.length) { aviso('Crie uma base primeiro (aba Bases).', true); return; }
  $('df-titulo').textContent = f ? 'Editar seção' : 'Nova seção';
  $('df-base').value = f?.base_id || inst?.base_id || $('f-base').value || $('df-base').options[0].value;
  $('df-base').disabled = !!(f || inst);
  preencherInstituicoesDialogo();
  if (E.v3 && !$('df-inst').options.length) { aviso('Cadastre primeiro a instituição ("+ Instituição").', true); return; }
  if (E.v3) $('df-inst').value = f?.instituicao_id || inst?.id || $('df-inst').options[0].value;
  const cfg = f?.config || {};
  $('df-nome').value = E.v3 ? (f?.secao || f?.nome || '') : (f?.nome || '');
  $('df-url').value = f?.url || inst?.site || ''; $('df-uf').value = f?.uf || inst?.uf || 'SE';
  $('df-tipo').value = f?.tipo || 'auto'; $('df-cat').value = f?.categoria_padrao || '';
  $('df-palavras').value = (f?.palavras_chave || []).join(', ');
  $('df-incluir').value = cfg.incluir || ''; $('df-excluir').value = cfg.excluir || ''; $('df-area').value = cfg.area || '';
  $('df-paginas').value = cfg.max_paginas || 1; $('df-padrao').value = cfg.padrao_paginacao || '';
  $('df-obs').value = f?.observacoes || ''; $('df-ativa').checked = f ? f.ativa : true;
  $('df-avancado').open = !!(cfg.incluir || cfg.excluir || cfg.area || cfg.max_paginas > 1 || cfg.padrao_paginacao || (f?.palavras_chave || []).length);
  document.querySelectorAll('#form-fonte [data-v3]').forEach(x => x.hidden = !E.v3);
  $('d-fonte').showModal();
}
$('f-nova').onclick = () => abrirFonte(null);
$('form-fonte').addEventListener('submit', async ev => {
  if (ev.submitter?.value !== 'salvar') return;
  ev.preventDefault();
  const secao = $('df-nome').value.trim();
  const dados = {
    base_id: $('df-base').value, url: $('df-url').value.trim(), uf: $('df-uf').value,
    tipo: $('df-tipo').value, palavras_chave: $('df-palavras').value.split(',').map(s => s.trim()).filter(Boolean),
    observacoes: $('df-obs').value.trim() || null, ativa: $('df-ativa').checked, nome: secao,
  };
  if (E.v3) {
    const inst = E.instituicoes.find(i => i.id === $('df-inst').value);
    const config = {};
    if ($('df-incluir').value.trim()) config.incluir = $('df-incluir').value.trim();
    if ($('df-excluir').value.trim()) config.excluir = $('df-excluir').value.trim();
    if ($('df-area').value.trim()) config.area = $('df-area').value.trim();
    const pags = Math.max(1, Math.min(10, parseInt($('df-paginas').value, 10) || 1));
    if (pags > 1) config.max_paginas = pags;
    if ($('df-padrao').value.trim()) config.padrao_paginacao = $('df-padrao').value.trim();
    Object.assign(dados, { instituicao_id: inst?.id || null, secao, nome: inst ? `${inst.nome} – ${secao}` : secao,
      categoria_padrao: $('df-cat').value.trim() || null, config });
  } else if (!['auto', 'rss', 'html'].includes(dados.tipo)) {
    aviso('Este tipo de leitura precisa da atualização do banco (arquivo 03).', true); return;
  }
  try {
    if (fonteEditando) {
      if (fonteEditando.url !== dados.url) Object.assign(dados, { feed_descoberto: null });
      await q(sb.from('fontes').update(dados).eq('id', fonteEditando.id));
    } else await q(sb.from('fontes').insert(dados));
    $('d-fonte').close(); aviso('Seção salva. Use "Testar" para conferir agora, ou ela será lida na próxima passagem.'); carregarFontes();
  } catch (e) { aviso(traduzErro(e), true); }
});
async function salvarCampoFonte(f, campos) { try { await q(sb.from('fontes').update(campos).eq('id', f.id)); carregarFontes(); } catch (e) { aviso(traduzErro(e), true); } }
async function excluirFonte(f) {
  if (!confirm(`Excluir a seção "${nomeSecao(f)}"?\n\nTodos os itens já coletados dela também serão apagados. Para só parar de ler, use "Pausar".`)) return;
  try { await q(sb.from('fontes').delete().eq('id', f.id)); aviso('Seção excluída.'); carregarFontes(); } catch (e) { aviso(traduzErro(e), true); }
}

// ----- lista antiga (banco ainda sem a parte 3)
function desenharFontesLegado() {
  const busca = $('f-busca').value.toLowerCase(), base = $('f-base').value, sit = $('f-sit').value;
  const lista = E.fontes.filter(f => (!base || f.base_id === base) && passaFiltro(f, busca, sit));
  const corpo = $('f-tabela'); corpo.replaceChildren();
  if (!lista.length) corpo.append(el('tr', {}, el('td', { colSpan: 7, className: 'vazio', textContent: E.fontes.length ? 'Nenhuma fonte com esse filtro.' : 'Nenhuma fonte cadastrada ainda.' })));
  lista.forEach(f => {
    const [txt, cls] = situacaoFonte(f);
    corpo.append(el('tr', {},
      el('td', {}, el('div', { textContent: f.nome }), el('a', { href: f.url, target: '_blank', rel: 'noopener noreferrer', className: 'sub', textContent: f.url })),
      el('td', { textContent: nomeBase(f.base_id) }),
      el('td', { textContent: f.uf }),
      el('td', {}, el('span', { className: 'etq ' + cls, textContent: txt }), f.mensagem && f.ativa ? el('div', { className: 'sub', textContent: f.mensagem }) : null,
        f.metodo ? el('div', { className: 'sub', textContent: ROTULO_LEITURA[f.metodo] || f.metodo }) : null),
      el('td', { className: 'cel-esconde', textContent: f.encontrados != null ? f.encontrados + (f.novos ? ` (${f.novos} novos)` : '') : '—' }),
      el('td', { className: 'cel-esconde', textContent: quando(f.ultima_verificacao) }),
      el('td', { hidden: !(E.admin || E.gestorDe.size) }, podeEditar(f.base_id) ? el('div', { className: 'acoes' },
        el('button', { className: 'btn peq', textContent: 'Editar', on: { click: () => abrirFonte(f) } }),
        el('button', { className: 'btn peq', textContent: f.ativa ? 'Pausar' : 'Ativar', on: { click: () => salvarCampoFonte(f, { ativa: !f.ativa }) } }),
        el('button', { className: 'btn peq perigo', textContent: 'Excluir', on: { click: () => excluirFonte(f) } })) : null)));
  });
}

// ----- pacote SENAC (Nacional + 27 estados), já no formato instituição → seção
$('f-pacote').onclick = async () => {
  if (!E.bases.length) { aviso('Crie a base do SENAC primeiro (aba Bases).', true); return; }
  const escolhida = $('f-base').value ? E.bases.find(b => b.id === $('f-base').value) : (E.bases.find(b => /senac/i.test(b.nome)) || null);
  if (!escolhida) { aviso('Escolha a base no filtro "Bases" acima e clique de novo.', true); return; }
  if (!confirm(`Adicionar as ${PACOTE_SENAC.length} fontes do SENAC (Nacional + estados) na base "${escolhida.nome}"?\nAs que já existirem serão ignoradas.`)) return;
  const existentes = new Set(E.fontes.filter(f => f.base_id === escolhida.id).map(f => f.url));
  try {
    if (!E.v3) {
      const novas = PACOTE_SENAC.filter(p => !existentes.has(p[2])).map(([uf, nome, url]) => ({ base_id: escolhida.id, uf, nome, url }));
      if (novas.length) await q(sb.from('fontes').insert(novas));
      aviso(novas.length ? `${novas.length} fontes adicionadas.` : 'Todas já estavam cadastradas.'); carregarFontes(); return;
    }
    const nomeInst = n => n.split(' – ')[0];
    const jaInst = new Map(instituicoesDaBase(escolhida.id).map(i => [i.nome, i]));
    const criar = [...new Map(PACOTE_SENAC.filter(p => !jaInst.has(nomeInst(p[1]))).map(([uf, nome, url]) => [nomeInst(nome),
      { base_id: escolhida.id, nome: nomeInst(nome), segmento: 'Educação', uf, site: url.replace(/^(https?:\/\/[^/]+).*$/, '$1/') }])).values()];
    if (criar.length) await q(sb.from('instituicoes').insert(criar));
    const insts = await q(sb.from('instituicoes').select('*').eq('base_id', escolhida.id));
    const porNome = new Map(insts.map(i => [i.nome, i]));
    const novas = PACOTE_SENAC.filter(p => !existentes.has(p[2])).map(([uf, nome, url]) => {
      const inst = porNome.get(nomeInst(nome));
      const secao = nome.includes(' – ') ? nome.split(' – ').slice(1).join(' – ') : 'Página inicial';
      return { base_id: escolhida.id, instituicao_id: inst?.id || null, uf, nome, secao, url,
        categoria_padrao: /PSG|gratuit/i.test(secao) ? 'Cursos gratuitos' : null, config: {} };
    });
    if (novas.length) await q(sb.from('fontes').insert(novas));
    aviso(`${criar.length} instituição(ões) e ${novas.length} seção(ões) adicionadas.`); carregarFontes();
  } catch (e) { aviso(traduzErro(e), true); }
};

// ---------- relatórios ----------
['r-base', 'r-tipo'].forEach(id => $(id).addEventListener('change', carregarRelatorios));
const ROTULO_COLETA = c => c.modo === 'descoberta' ? 'Descobrir seções' : c.origem === 'automatica' ? 'Automática' : c.fonte_id ? 'Teste de seção' : 'Pelo painel';
function escopoColeta(c) {
  if (c.fonte_id) { const f = E.fontes.find(x => x.id === c.fonte_id); return f ? `${nomeInstituicao(f.instituicao_id) || nomeBase(f.base_id)} · ${nomeSecao(f)}` : 'seção excluída'; }
  if (c.instituicao_id) return nomeInstituicao(c.instituicao_id) || 'instituição excluída';
  return c.base_id ? nomeBase(c.base_id) : 'Todas as bases';
}
async function carregarRelatorios() {
  const alvo = $('r-lista');
  if (!E.v3) { alvo.replaceChildren(el('p', { className: 'vazio', textContent: 'Os relatórios por página aparecem depois que o administrador rodar o arquivo supabase/03-instituicoes-e-secoes.sql.' })); return; }
  alvo.replaceChildren(el('p', { className: 'vazio', textContent: 'Carregando…' }));
  let c = sb.from('coletas').select('*').order('criado_em', { ascending: false }).limit(40);
  const base = $('r-base').value, tipo = $('r-tipo').value;
  if (base) c = c.or(`base_id.eq.${base},base_id.is.null`);
  if (tipo === 'automatica') c = c.eq('origem', 'automatica');
  if (tipo === 'manual') c = c.eq('origem', 'manual').eq('modo', 'coleta');
  if (tipo === 'descoberta') c = c.eq('modo', 'descoberta');
  let lista;
  try { lista = await q(c) || []; } catch (e) { alvo.replaceChildren(el('p', { className: 'vazio', textContent: traduzErro(e) })); return; }
  if (!lista.length) { alvo.replaceChildren(el('p', { className: 'vazio', textContent: 'Nenhuma pesquisa registrada ainda.' })); return; }
  const corpo = el('tbody');
  lista.forEach(c => {
    const dur = c.iniciado_em && c.concluido_em ? Math.max(1, Math.round((new Date(c.concluido_em) - new Date(c.iniciado_em)) / 1000)) : null;
    const [st, cls] = { concluida: ['Concluída', 'ok'], erro: ['Erro', 'erro'], executando: ['Trabalhando', 'aviso'], pendente: ['Aguardando', 'aviso'] }[c.status] || [c.status, 'cinza'];
    const detalhe = el('tr', { hidden: true }, el('td', { colSpan: 6 }, el('div', { className: 'sub', textContent: 'Carregando…' })));
    const botao = c.modo === 'descoberta' ? null : el('button', { className: 'btn peq', textContent: 'Ver páginas', on: { click: () => alternarDetalhe(c, detalhe, botao) } });
    corpo.append(el('tr', {},
      el('td', { textContent: quando(c.criado_em) }),
      el('td', {}, el('div', { textContent: ROTULO_COLETA(c) }), el('div', { className: 'sub', textContent: escopoColeta(c) })),
      el('td', {}, el('span', { className: 'etq ' + cls, textContent: st })),
      el('td', {}, el('div', { textContent: c.modo === 'descoberta' ? `${c.novos ?? 0} sugestão(ões)` : `${c.novos ?? 0} novidade(s)` }),
        el('div', { className: 'sub', textContent: c.mensagem || '' })),
      el('td', { className: 'cel-esconde', textContent: dur ? (dur >= 60 ? `${Math.floor(dur / 60)} min ${dur % 60} s` : `${dur} s`) : '—' }),
      el('td', {}, botao, E.admin && c.execucao_url ? el('a', { href: c.execucao_url, target: '_blank', rel: 'noopener noreferrer', className: 'sub', style: 'display:block;margin-top:4px', textContent: 'GitHub' }) : null)));
    corpo.append(detalhe);
  });
  alvo.replaceChildren(el('div', { className: 'tabela' }, el('table', {},
    el('thead', {}, el('tr', {}, ...['Quando', 'Pesquisa', 'Situação', 'Resultado', 'Duração', ''].map((t, i) => el('th', { textContent: t, className: i === 4 ? 'cel-esconde' : '' })))), corpo)));
}
async function alternarDetalhe(c, linha, botao) {
  linha.hidden = !linha.hidden;
  botao.textContent = linha.hidden ? 'Ver páginas' : 'Fechar';
  if (linha.hidden || linha.dataset.carregado) return;
  try {
    const rows = await q(sb.from('coletas_fontes').select('*').eq('coleta_id', c.id).order('instituicao').order('secao')) || [];
    linha.dataset.carregado = '1';
    linha.firstChild.replaceChildren(rows.length ? el('table', { className: 'relatorio' },
      el('thead', {}, el('tr', {}, ...['Instituição', 'Seção', 'Situação', 'Páginas', 'Encontrados', 'Novidades', 'Repetidos', 'Observação'].map(t => el('th', { textContent: t })))),
      el('tbody', {}, rows.map(r => el('tr', {},
        el('td', { textContent: r.instituicao || '' }),
        el('td', {}, el('div', { textContent: r.secao || '' }), r.url ? el('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer', className: 'sub', textContent: r.url }) : null),
        el('td', {}, el('span', { className: 'etq ' + (ROTULO_SIT[r.situacao] || ['', 'cinza'])[1], textContent: (ROTULO_SIT[r.situacao] || [r.situacao])[0] }),
          r.metodo ? el('div', { className: 'sub', textContent: ROTULO_LEITURA[r.metodo] || r.metodo }) : null),
        el('td', { textContent: r.paginas_lidas }), el('td', { textContent: r.encontrados }), el('td', { textContent: r.novos }),
        el('td', { textContent: r.repetidos }), el('td', { className: 'sub', textContent: r.mensagem || '' })))))
      : el('div', { className: 'sub', textContent: 'Sem detalhes por página para esta pesquisa (feita antes da atualização, ou sem acesso às seções dela).' }));
  } catch (e) { linha.firstChild.replaceChildren(el('div', { className: 'sub', textContent: traduzErro(e) })); }
}

// ---------- bases ----------
async function carregarBasesAba() {
  await carregarBases();
  let fontes = [], acessos = [];
  try { [fontes, acessos] = await Promise.all([q(sb.from('fontes').select('base_id')), q(sb.from('acessos').select('base_id'))]); } catch { /* contagens opcionais */ }
  const conta = (lista, id) => lista.filter(x => x.base_id === id).length;
  const corpo = $('b-tabela'); corpo.replaceChildren();
  if (!E.bases.length) corpo.append(el('tr', {}, el('td', { colSpan: 5, className: 'vazio', textContent: 'Nenhuma base ainda. Comece criando, por exemplo, "SENAC".' })));
  E.bases.forEach(b => corpo.append(el('tr', {},
    el('td', {}, el('div', { textContent: b.nome }), b.descricao ? el('div', { className: 'sub', textContent: b.descricao }) : null),
    el('td', {}, el('span', { className: 'etq ' + (b.ativa ? 'ok' : 'cinza'), textContent: b.ativa ? 'Ativa' : 'Desativada' })),
    el('td', { textContent: conta(fontes, b.id) }), el('td', { textContent: conta(acessos, b.id) }),
    el('td', {}, el('div', { className: 'acoes' },
      el('button', { className: 'btn peq', textContent: 'Editar', on: { click: () => abrirBase(b) } }),
      el('button', { className: 'btn peq perigo', textContent: 'Excluir', on: { click: () => excluirBase(b) } }))))));
}
let baseEditando = null;
function abrirBase(b) {
  baseEditando = b || null;
  $('db-titulo').textContent = b ? 'Editar base' : 'Nova base';
  $('db-nome').value = b?.nome || ''; $('db-desc').value = b?.descricao || ''; $('db-ativa').checked = b ? b.ativa : true;
  $('d-base').showModal();
}
$('b-nova').onclick = () => abrirBase(null);
$('form-base').addEventListener('submit', async ev => {
  if (ev.submitter?.value !== 'salvar') return;
  ev.preventDefault();
  const dados = { nome: $('db-nome').value.trim(), descricao: $('db-desc').value.trim() || null, ativa: $('db-ativa').checked };
  try {
    if (baseEditando) await q(sb.from('bases').update(dados).eq('id', baseEditando.id)); else await q(sb.from('bases').insert(dados));
    $('d-base').close(); aviso('Base salva.'); carregarBasesAba();
  } catch (e) { aviso(traduzErro(e), true); }
});
async function excluirBase(b) {
  const t = prompt(`ATENÇÃO: excluir a base "${b.nome}" apaga TODAS as fontes, itens e acessos dela.\nPara só suspender, use Editar → desmarcar "Base ativa".\n\nPara confirmar, digite o nome da base:`);
  if (t == null) return;
  if (t.trim() !== b.nome) { aviso('Nome diferente. Nada foi excluído.', true); return; }
  try { await q(sb.from('bases').delete().eq('id', b.id)); aviso('Base excluída.'); carregarBasesAba(); } catch (e) { aviso(traduzErro(e), true); }
}

// ---------- usuários ----------
['u-busca', 'u-base'].forEach(id => $(id).addEventListener('input', desenharUsuarios));
async function carregarUsuarios() {
  try { E.usuarios = await q(sb.from('acessos').select('*').order('criado_em', { ascending: false })) || []; } catch (e) { aviso(traduzErro(e), true); }
  desenharUsuarios();
}
function desenharUsuarios() {
  const busca = $('u-busca').value.toLowerCase(), base = $('u-base').value;
  const lista = E.usuarios.filter(a => (!base || a.base_id === base) && (!busca || `${a.nome} ${a.email}`.toLowerCase().includes(busca)));
  const corpo = $('u-tabela'); corpo.replaceChildren();
  if (!lista.length) corpo.append(el('tr', {}, el('td', { colSpan: 6, className: 'vazio', textContent: E.usuarios.length ? 'Ninguém com esse filtro.' : 'Nenhum acesso cadastrado ainda.' })));
  lista.forEach(a => {
    const [txt, cls] = situacaoAcesso(a);
    corpo.append(el('tr', {},
      el('td', {}, el('div', { textContent: a.nome || '—' }), el('div', { className: 'sub', textContent: a.email || '' })),
      el('td', { textContent: nomeBase(a.base_id) }),
      el('td', {}, el('span', { className: 'etq ' + cls, textContent: txt })),
      el('td', { className: 'cel-esconde', textContent: a.ufs?.length ? a.ufs.join(', ') : 'Todos' }),
      el('td', { className: 'cel-esconde', textContent: a.papel === 'gestor' ? 'Gestor' : 'Leitor' }),
      el('td', {}, el('div', { className: 'acoes' },
        el('button', { className: 'btn peq', textContent: 'Editar', on: { click: () => abrirUsuario(a) } }),
        el('button', { className: 'btn peq', textContent: '+30 dias', title: 'Renovar por mais 30 dias', on: { click: () => salvarAcesso(a, { valido_ate: somaDias(a.valido_ate && a.valido_ate > hojeBR() ? a.valido_ate : hojeBR(), 30), bloqueado: false }, 'Renovado por 30 dias.') } }),
        el('button', { className: 'btn peq' + (a.bloqueado ? '' : ' perigo'), textContent: a.bloqueado ? 'Desbloquear' : 'Bloquear', on: { click: () => salvarAcesso(a, { bloqueado: !a.bloqueado }, a.bloqueado ? 'Desbloqueado.' : 'Bloqueado. O acesso foi cortado.') } }),
        el('button', { className: 'btn peq', textContent: 'Trocar senha', on: { click: () => trocarSenha(a) } }),
        el('button', { className: 'btn peq perigo', textContent: 'Remover', on: { click: () => removerAcesso(a) } })))));
  });
}
async function salvarAcesso(a, campos, msg) { try { await q(sb.from('acessos').update(campos).eq('id', a.id)); aviso(msg || 'Salvo.'); carregarUsuarios(); } catch (e) { aviso(traduzErro(e), true); } }
async function trocarSenha(a) {
  const s = prompt(`Nova senha para ${a.email} (mínimo 8 caracteres):`);
  if (s == null) return;
  try { await q(sb.rpc('admin_definir_senha', { usuario: a.user_id, nova_senha: s })); aviso('Senha alterada. Informe a nova senha à pessoa.'); } catch (e) { aviso(traduzErro(e), true); }
}
async function removerAcesso(a) {
  if (!confirm(`Remover o acesso de ${a.email} à base "${nomeBase(a.base_id)}"?\n(A conta continua existindo; pode receber acesso de novo depois.)`)) return;
  try { await q(sb.from('acessos').delete().eq('id', a.id)); aviso('Acesso removido.'); carregarUsuarios(); } catch (e) { aviso(traduzErro(e), true); }
}
let acessoEditando = null;
async function abrirUsuario(a) {
  acessoEditando = a || null;
  if (!E.bases.length) await carregarBases();
  if (!E.bases.length) { aviso('Crie uma base primeiro (aba Bases).', true); return; }
  opcoes('du-base', E.bases.map(b => [b.id, b.nome]));
  document.querySelectorAll('#form-usuario [data-novo]').forEach(x => x.hidden = !!a);
  $('du-titulo').textContent = a ? `Editar acesso — ${a.email}` : 'Novo acesso';
  $('du-nome').value = ''; $('du-email').value = ''; $('du-senha').value = '';
  $('du-email').required = !a; $('du-senha').required = false;
  $('du-base').value = a?.base_id || $('u-base').value || E.bases[0].id; $('du-base').disabled = !!a;
  $('du-validade').value = a ? (a.valido_ate || '') : somaDias(hojeBR(), 30);
  $('du-papel').value = a?.papel || 'leitor'; $('du-ufs').value = (a?.ufs || []).join(', '); $('du-bloq').checked = !!a?.bloqueado;
  $('d-usuario').showModal();
}
$('u-novo').onclick = () => abrirUsuario(null);

// Cliente temporário só para criar a conta da pessoa sem trocar a sessão do administrador.
const memoria = () => { const m = {}; return { getItem: k => m[k] ?? null, setItem: (k, v) => { m[k] = v; }, removeItem: k => { delete m[k]; } }; };
async function obterOuCriarConta(email, senha) {
  const existente = await q(sb.rpc('admin_buscar_usuario', { email_busca: email }));
  if (existente) return { id: existente, nova: false };
  if (!senha || senha.length < 8) throw new Error('Informe uma senha inicial com pelo menos 8 caracteres.');
  const temp = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseChavePublica, { auth: { storage: memoria(), persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await temp.auth.signUp({ email, password: senha });
  if (error) throw error;
  if (!data.user || (data.user.identities && !data.user.identities.length)) {
    const id = await q(sb.rpc('admin_buscar_usuario', { email_busca: email }));
    if (id) return { id, nova: false };
    throw new Error('Não foi possível criar a conta.');
  }
  return { id: data.user.id, nova: true, confirmar: !data.session };
}
$('form-usuario').addEventListener('submit', async ev => {
  if (ev.submitter?.value !== 'salvar') return;
  ev.preventDefault();
  const campos = { valido_ate: $('du-validade').value || null, papel: $('du-papel').value, ufs: listaUfs($('du-ufs').value), bloqueado: $('du-bloq').checked };
  const botao = ev.submitter; botao.disabled = true;
  try {
    if (acessoEditando) {
      await q(sb.from('acessos').update(campos).eq('id', acessoEditando.id));
      aviso('Acesso atualizado.');
    } else {
      const email = $('du-email').value.trim().toLowerCase();
      const conta = await obterOuCriarConta(email, $('du-senha').value);
      await q(sb.from('acessos').insert({ ...campos, user_id: conta.id, base_id: $('du-base').value, email, nome: $('du-nome').value.trim() || null }));
      aviso(conta.nova ? (conta.confirmar ? 'Acesso criado. ATENÇÃO: a confirmação de e-mail está ligada no Supabase; a pessoa precisa confirmar pelo e-mail (veja o README).' : 'Acesso criado. Envie à pessoa o endereço do painel, o e-mail e a senha.') : 'Essa pessoa já tinha conta: acesso a esta base adicionado (senha dela mantida).');
    }
    $('d-usuario').close(); carregarUsuarios();
  } catch (e) { aviso(traduzErro(e), true); }
  finally { botao.disabled = false; }
});

// ---------- pesquisar agora ----------
// O painel só pede ao banco; o banco confere o acesso e avisa o GitHub.
// Nenhuma chave secreta passa pelo navegador.
const PESQ = { disponivel: false, pedido: null, timer: null, inicio: 0 };
const CHAVE_PEDIDO = 'radar-pedido-ativo';

async function prepararPesquisa() {
  PESQ.disponivel = $('p-base').options.length > 0;
  $('pesquisa').hidden = !PESQ.disponivel || $('aba-novidades').hidden && $('aba-fontes').hidden;
  if (!PESQ.disponivel) return;
  $('p-base').hidden = $('p-base').options.length < 2;
  if ($('n-base').value && [...$('p-base').options].some(o => o.value === $('n-base').value)) $('p-base').value = $('n-base').value;
  await mostrarUltima();
  const guardado = sessionStorage.getItem(CHAVE_PEDIDO);
  if (guardado) acompanhar(guardado);
}
$('p-base').addEventListener('change', () => { atualizarInstituicoesPesquisa(); if (!PESQ.pedido) mostrarUltima(); });
// lista de instituições da base escolhida (barra de pesquisa e filtro de Novidades)
function atualizarInstituicoesPesquisa() {
  $('p-inst').hidden = !E.v3;
  if (!E.v3) return;
  opcoes('p-inst', E.instituicoes.filter(i => i.base_id === $('p-base').value && i.ativa).map(i => [i.id, i.nome]), 'Todas as instituições');
  $('p-inst').hidden = $('p-inst').options.length < 3;
}
function atualizarFiltroInstituicao() {
  $('n-inst').hidden = !E.v3 || E.instituicoes.length < 2;
  if (!E.v3) return;
  const base = $('n-base').value;
  opcoes('n-inst', E.instituicoes.filter(i => !base || i.base_id === base).map(i => [i.id, i.nome]), 'Todas as instituições');
}
$('n-base').addEventListener('change', atualizarFiltroInstituicao);
// A instituição escolhida para pesquisar e a do filtro de Novidades andam juntas.
const temOpcao = (id, v) => [...$(id).options].some(o => o.value === v);
$('p-inst').addEventListener('change', () => {
  const v = $('p-inst').value;
  if (temOpcao('n-inst', v) && $('n-inst').value !== v) { $('n-inst').value = v; carregarNovidades(true); }
});
$('n-inst').addEventListener('change', () => {
  const v = $('n-inst').value;
  if (temOpcao('p-inst', v)) $('p-inst').value = v;
});
// Mostra nas Novidades a instituição de uma pesquisa (e, se pedido, também os itens já conhecidos).
function focarNovidades(instId, baseId, incluirConhecidos = false) {
  if (baseId && temOpcao('n-base', baseId) && !$('n-base').hidden && $('n-base').value && $('n-base').value !== baseId) { $('n-base').value = baseId; }
  atualizarFiltroInstituicao();
  if (instId && temOpcao('n-inst', instId)) $('n-inst').value = instId;
  if (instId && temOpcao('p-inst', instId)) $('p-inst').value = instId;
  if (incluirConhecidos) { $('n-base-inicial').checked = true; $('n-periodo').value = '0'; }
  if (incluirConhecidos && $('aba-novidades').hidden) document.querySelector('#abas button[data-aba="novidades"]').click();
  else carregarNovidades(true);
}
$('n-base').addEventListener('change', () => {
  if (!PESQ.pedido && $('n-base').value && [...$('p-base').options].some(o => o.value === $('n-base').value)) { $('p-base').value = $('n-base').value; mostrarUltima(); }
});

async function mostrarUltima() {
  const base = $('p-base').value;
  if (!base) return;
  const { data, error } = await sb.from('coletas').select('origem,status,criado_em,concluido_em,novos,fontes_ok,fontes_erro')
    .or(`base_id.eq.${base},base_id.is.null`).in('status', ['concluida', 'erro']).order('criado_em', { ascending: false }).limit(1);
  if (error) {
    if (/does not exist|PGRST205|schema cache/i.test(error.message || '')) {
      PESQ.disponivel = E.admin;          // banco sem a atualização: só o admin vê o aviso
      $('pesquisa').hidden = !E.admin;
      $('p-ultima').textContent = 'Para ativar este botão, rode o arquivo supabase/02-pesquisa-pelo-painel.sql no Supabase (veja o README).';
      $('p-botao').disabled = true;
    }
    return;
  }
  $('p-botao').disabled = !!PESQ.pedido;
  const u = data && data[0];
  $('p-ultima').textContent = u
    ? `Última pesquisa: ${quando(u.concluido_em || u.criado_em)} (${u.origem === 'automatica' ? 'automática' : 'pelo painel'})` +
      (u.status === 'concluida' && u.novos != null ? ` · ${u.novos} novidade(s)` : u.status === 'erro' ? ' · terminou com erro' : '') +
      ' · A coleta automática roda de hora em hora.'
    : 'Ainda não houve pesquisa nesta base. A coleta automática roda de hora em hora.';
}

$('p-botao').onclick = () => {
  const base = $('p-base').value;
  if (base) pedirPesquisa({ base, instituicao: (E.v3 && $('p-inst').value) || null });
};

// Pedido de pesquisa: base inteira, uma instituição, uma seção (Testar) ou Descobrir seções.
async function pedirPesquisa({ base, instituicao = null, fonte = null, modo = 'coleta' }) {
  if (PESQ.pedido) { aviso('Espere a pesquisa em andamento terminar.', true); return; }
  $('p-botao').disabled = true;
  $('pesquisa').hidden = false;
  if (!$('aba-fontes').hidden) $('pesquisa').scrollIntoView({ behavior: 'smooth', block: 'start' });
  const rascunho = { status: 'pendente', criado_em: new Date().toISOString(), base_id: base, instituicao_id: instituicao, fonte_id: fonte, modo };
  try {
    const id = E.v3
      ? await q(sb.rpc('solicitar_pesquisa', { p_base: base, p_instituicao: instituicao, p_fonte: fonte, p_modo: modo }))
      : await q(sb.rpc('solicitar_coleta', { base }));
    sessionStorage.setItem(CHAVE_PEDIDO, id);
    desenharAndamento(rascunho);
    acompanhar(id);
  } catch (e) {
    $('p-botao').disabled = false;
    desenharAndamento({ ...rascunho, status: 'erro', mensagem: traduzErro(e) }, true);
  }
}

function acompanhar(id, novo = false) {
  clearTimeout(PESQ.timer);
  PESQ.pedido = id; PESQ.inicio = Date.now();
  $('p-botao').disabled = true;
  if (novo) desenharAndamento({ status: 'pendente', criado_em: new Date().toISOString() });
  const passo = async () => {
    let c;
    try { c = await q(sb.rpc('acompanhar_coleta', { pedido: id })); }
    catch (e) {
      if (/não encontrada/i.test(e.message || '')) { encerrarAcompanhamento(); $('p-andamento').hidden = true; return; }
      PESQ.timer = setTimeout(passo, 8000); return;   // falha de rede passageira: tenta de novo
    }
    if (c.base_id && $('p-base').value !== c.base_id && [...$('p-base').options].some(o => o.value === c.base_id)) { $('p-base').value = c.base_id; atualizarInstituicoesPesquisa(); }
    desenharAndamento(c);
    if (c.status === 'concluida' || c.status === 'erro') {
      encerrarAcompanhamento();
      if (c.status === 'concluida') {
        await carregarFontes();
        const instId = c.instituicao_id || (c.fonte_id ? (E.fontes.find(f => f.id === c.fonte_id) || {}).instituicao_id : null);
        if (c.modo !== 'descoberta' && instId) focarNovidades(instId, c.base_id); else carregarNovidades(true);
        if (!$('aba-relatorios').hidden) carregarRelatorios();
      }
      mostrarUltima();
      return;
    }
    const minutos = (Date.now() - new Date(c.criado_em).getTime()) / 6e4;
    if (minutos > 75) { encerrarAcompanhamento(); return; }   // a coleta automática atende o pedido
    PESQ.timer = setTimeout(passo, c.status === 'executando' ? 4000 : 5000);
  };
  passo();
}
function encerrarAcompanhamento() {
  clearTimeout(PESQ.timer); PESQ.pedido = null;
  sessionStorage.removeItem(CHAVE_PEDIDO);
  $('p-botao').disabled = false;
}

function desenharAndamento(c, soMensagem = false) {
  const caixa = $('p-andamento'); caixa.hidden = false;
  const desde = c.criado_em ? new Date(c.criado_em) : new Date();
  const min = Math.max(0, Math.round((Date.now() - desde.getTime()) / 6e4));
  const fonte = c.fonte_id ? E.fontes.find(f => f.id === c.fonte_id) : null;
  const alvo = fonte ? `"${nomeSecao(fonte)}"` : c.instituicao_id ? nomeInstituicao(c.instituicao_id) || 'instituição' : nomeBase(c.base_id || $('p-base').value);
  const descoberta = c.modo === 'descoberta';
  const acao = descoberta ? `Descoberta de seções de ${alvo}` : fonte ? `Teste da seção ${alvo}` : `Pesquisa de ${alvo}`;
  let classe = '', titulo = '', detalhe = '', girando = false;
  if (c.status === 'pendente') {
    girando = true;
    titulo = `${acao} solicitada às ${fmt.format(desde).split(' ')[1] || ''}. Aguardando o robô começar…`;
    detalhe = min >= 10
      ? 'O GitHub está demorando para iniciar (isso às vezes acontece). Se não começar, a coleta automática da próxima hora atende este pedido.'
      : 'Costuma começar em menos de 1 minuto.';
    if (min >= 10) classe = 'espera';
  } else if (c.status === 'executando') {
    girando = true;
    titulo = descoberta ? `Robô visitando o site de ${alvo} para encontrar seções…` : `Robô trabalhando: lendo ${c.fontes_total ?? ''} página(s) de ${alvo}…`;
    detalhe = 'Leva de 1 a 4 minutos. Pode continuar usando o painel.';
  } else if (c.status === 'concluida') {
    classe = 'ok';
    titulo = descoberta ? `Descoberta concluída: ${c.novos ?? 0} seção(ões) sugerida(s) para ${alvo}.`
      : `${fonte ? 'Teste concluído' : 'Pesquisa concluída'}: ${c.novos ?? 0} novidade(s) em ${alvo}.`;
    detalhe = (c.mensagem || '') + (descoberta && c.novos ? ' As sugestões aparecem na aba Fontes, dentro da instituição.' : fonte || E.v3 ? ' Resultado de cada página na aba Relatórios.' : '')
      + (!descoberta && !c.novos ? ' Nada novo desde a última leitura: a lista de Novidades mostra só o que é novo.' : '');
  } else {
    classe = 'erro';
    titulo = soMensagem ? `Não foi possível pedir: ${acao.toLowerCase()}.` : `${acao} não foi concluída.`;
    detalhe = c.mensagem || '';
  }
  const passos = soMensagem ? null : el('div', { className: 'passos' },
    ['Solicitada', 'Robô trabalhando', c.status === 'erro' ? 'Erro' : 'Concluída'].map((t, i) => {
      const nivel = { pendente: 0, executando: 1, concluida: 2, erro: 2 }[c.status] ?? 0;
      return el('span', { className: i <= nivel ? 'feito' : '', textContent: (i <= nivel ? '✓ ' : '') + t });
    }));
  const instAlvo = c.instituicao_id || (fonte ? fonte.instituicao_id : null);
  const verConhecidos = c.status === 'concluida' && !descoberta && !c.novos
    ? el('button', { className: 'btn peq', style: 'margin-top:6px', textContent: `Ver os itens já conhecidos${instAlvo ? ' de ' + nomeInstituicao(instAlvo) : ''}`,
        on: { click: () => focarNovidades(instAlvo, c.base_id, true) } })
    : null;
  caixa.className = 'andamento' + (classe ? ' ' + classe : '');
  caixa.replaceChildren(
    girando ? el('div', { className: 'girando' }) : el('div', { textContent: c.status === 'concluida' ? '✅' : '⚠️' }),
    el('div', {}, el('div', { textContent: titulo }), detalhe ? el('small', { textContent: detalhe }) : null, passos, verConhecidos,
      E.admin && c.execucao_url ? el('small', {}, el('a', { href: c.execucao_url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Ver execução no GitHub' })) : null));
}

// ---------- configurações (administrador) ----------
async function carregarConfig() {
  $('c-situacao').textContent = 'Carregando…';
  try {
    const st = await q(sb.rpc('admin_status_github'));
    $('c-repo').value = st.repositorio || ''; $('c-ramo').value = st.ramo || 'main'; $('c-token').value = '';
    $('c-situacao').textContent = st.configurado
      ? `✅ Ligado ao repositório ${st.repositorio} (ramo ${st.ramo}). Atualizado em ${quando(st.atualizado_em)}.`
      : '⚠️ Ainda não configurado: o botão "Pesquisar agora" não funciona até você salvar o token abaixo.';
  } catch (e) { $('c-situacao').textContent = traduzErro(e); }
}
$('form-config').addEventListener('submit', async ev => {
  ev.preventDefault();
  const botao = ev.submitter; if (botao) botao.disabled = true;
  try {
    await q(sb.rpc('admin_configurar_github', { token: $('c-token').value, repositorio: $('c-repo').value, ramo: $('c-ramo').value }));
    aviso('Configuração salva. Faça um teste com "Pesquisar agora" na aba Novidades.');
    carregarConfig();
  } catch (e) { aviso(traduzErro(e), true); }
  finally { if (botao) botao.disabled = false; $('c-token').value = ''; }
});

// ---------- arranque ----------
if (!CFG.supabaseUrl || /SEU-PROJETO/.test(CFG.supabaseUrl)) {
  document.body.replaceChildren(el('div', { className: 'caixa', style: 'margin:60px auto' }, el('h1', { textContent: 'Falta configurar' }), el('p', { textContent: 'Abra o arquivo site/config.js e preencha o endereço e a chave pública do Supabase (veja o README).' })));
} else {
  iniciar();
  setInterval(() => { if (!$('tela-app').hidden && !$('aba-novidades').hidden && E.pagina <= 1) carregarNovidades(true); }, 5 * 60 * 1000);
}
