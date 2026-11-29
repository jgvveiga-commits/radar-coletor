/* Radar Coletor — painel */
'use strict';

const CFG = window.RADAR || {};
// Sessão só nesta aba: fechou o navegador, precisa entrar de novo (bom para computador compartilhado).
const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseChavePublica, {
  auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

const UFS = ['BR','AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
const CATEGORIAS = ['Cursos gratuitos','Cursos','Vagas e seleções','Editais e licitações','Eventos','Notícias','Outros'];
const PACOTE_SENAC = [['BR','SENAC Nacional','https://www.senac.br/'],['AC','SENAC Acre','https://www.ac.senac.br/'],['AL','SENAC Alagoas','https://www.al.senac.br/'],['AP','SENAC Amapá','https://www.ap.senac.br/'],['AM','SENAC Amazonas','https://am.senac.br/'],['BA','SENAC Bahia','https://www.ba.senac.br/'],['CE','SENAC Ceará','https://www.ce.senac.br/'],['DF','SENAC Distrito Federal','https://www.df.senac.br/'],['ES','SENAC Espírito Santo','https://es.senac.br/'],['GO','SENAC Goiás','https://www.go.senac.br/'],['MA','SENAC Maranhão','https://www.ma.senac.br/'],['MT','SENAC Mato Grosso','https://www.mt.senac.br/'],['MS','SENAC Mato Grosso do Sul','https://www.ms.senac.br/'],['MG','SENAC Minas Gerais','https://www.mg.senac.br/'],['PA','SENAC Pará','https://www.pa.senac.br/'],['PB','SENAC Paraíba','https://www.pb.senac.br/'],['PR','SENAC Paraná','https://www.pr.senac.br/'],['PE','SENAC Pernambuco','https://www.pe.senac.br/'],['PI','SENAC Piauí','https://www.pi.senac.br/'],['RJ','SENAC Rio de Janeiro','https://www.rj.senac.br/'],['RN','SENAC Rio Grande do Norte','https://www2.rn.senac.br/'],['RS','SENAC Rio Grande do Sul','https://www.senacrs.com.br/'],['RO','SENAC Rondônia','https://www.ro.senac.br/'],['RR','SENAC Roraima','https://www.rr.senac.br/'],['SC','SENAC Santa Catarina','https://portal.sc.senac.br/'],['SP','SENAC São Paulo','https://www.sp.senac.br/'],['SE','SENAC Sergipe','https://www.se.senac.br/'],['SE','SENAC Sergipe – Cursos gratuitos (PSG)','https://psg.se.senac.br/'],['TO','SENAC Tocantins','https://to.senac.br/']];

const E = {
  usuario: null, admin: false, gestorDe: new Set(), acessos: [],
  bases: [], fontes: [], usuarios: [], pagina: 0, porPagina: 50,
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
  mostrarTela('tela-app');
  await carregarFontes();
  carregarNovidades(true);
  prepararPesquisa();
}

async function carregarBases() {
  try { E.bases = await q(sb.from('bases').select('*').order('nome')) || []; } catch (e) { E.bases = []; aviso(traduzErro(e), true); }
  const lista = E.bases.map(b => [b.id, b.nome + (b.ativa ? '' : ' (desativada)')]);
  opcoes('n-base', lista, 'Todas as bases'); opcoes('f-base', lista, 'Todas as bases'); opcoes('u-base', lista, 'Todas as bases');
  $('n-base').hidden = E.bases.length < 2; $('f-base').hidden = E.bases.length < 2;
  opcoes('p-base', E.bases.filter(b => b.ativa).map(b => [b.id, b.nome]));
}

// ---------- abas ----------
document.querySelectorAll('#abas button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#abas button').forEach(x => x.classList.toggle('ativa', x === b));
  ['novidades', 'fontes', 'bases', 'usuarios', 'config'].forEach(a => $('aba-' + a).hidden = a !== b.dataset.aba);
  $('pesquisa').hidden = !PESQ.disponivel || !['novidades', 'fontes'].includes(b.dataset.aba);
  ({ novidades: () => carregarNovidades(true), fontes: carregarFontes, bases: carregarBasesAba, usuarios: carregarUsuarios, config: carregarConfig })[b.dataset.aba]();
});

// ---------- novidades ----------
let tBusca;
['n-base', 'n-uf', 'n-cat', 'n-periodo', 'n-base-inicial'].forEach(id => $(id).addEventListener('change', () => carregarNovidades(true)));
$('n-busca').addEventListener('input', () => { clearTimeout(tBusca); tBusca = setTimeout(() => carregarNovidades(true), 350); });
$('n-mais').onclick = () => carregarNovidades(false);

async function carregarNovidades(doZero) {
  if (doZero) { E.pagina = 0; $('n-lista').replaceChildren(el('p', { className: 'vazio', textContent: 'Carregando…' })); }
  let consulta = sb.from('itens').select('id,titulo,url,resumo,categoria,uf,publicado_em,visto_em,base_inicial,base_id,fontes(nome)', { count: 'exact' })
    .order('visto_em', { ascending: false }).order('id', { ascending: false })
    .range(E.pagina * E.porPagina, E.pagina * E.porPagina + E.porPagina - 1);
  const base = $('n-base').value, uf = $('n-uf').value, cat = $('n-cat').value, dias = +$('n-periodo').value, busca = $('n-busca').value.trim();
  if (base) consulta = consulta.eq('base_id', base);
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
    $('n-resumo').replaceChildren(
      el('div', {}, el('b', { textContent: total }), el('span', { textContent: 'itens neste filtro' })),
      el('div', {}, el('b', { textContent: novos24 }), el('span', { textContent: 'novidades nas últimas 24h' })),
      el('div', {}, el('b', { textContent: ativas ? `${ok}/${ativas}` : '—' }), el('span', { textContent: 'fontes funcionando' })));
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
      el('span', { textContent: i.fontes?.nome || '' }),
      el('span', { textContent: '· encontrado em ' + quando(i.visto_em) }),
      i.publicado_em ? el('span', { textContent: '· publicado em ' + quando(i.publicado_em) }) : null))));
  E.pagina++;
  $('n-mais').hidden = E.pagina * E.porPagina >= total;
}

// ---------- fontes ----------
['f-busca', 'f-base', 'f-sit'].forEach(id => $(id).addEventListener('input', desenharFontes));
async function carregarFontes() {
  try { E.fontes = await q(sb.from('fontes').select('*').order('nome')) || []; } catch (e) { aviso(traduzErro(e), true); }
  desenharFontes();
}
const podeEditar = baseId => E.admin || E.gestorDe.has(baseId);
function desenharFontes() {
  const busca = $('f-busca').value.toLowerCase(), base = $('f-base').value, sit = $('f-sit').value;
  const lista = E.fontes.filter(f => (!base || f.base_id === base) && (!busca || (f.nome + ' ' + f.url).toLowerCase().includes(busca))
    && (!sit || (sit === 'pausada' ? !f.ativa : sit === 'nunca' ? f.ativa && !f.ultima_verificacao : f.ativa && f.situacao === sit)));
  const corpo = $('f-tabela'); corpo.replaceChildren();
  if (!lista.length) corpo.append(el('tr', {}, el('td', { colSpan: 7, className: 'vazio', textContent: E.fontes.length ? 'Nenhuma fonte com esse filtro.' : 'Nenhuma fonte cadastrada ainda.' })));
  lista.forEach(f => {
    const [txt, cls] = !f.ativa ? ['Pausada', 'cinza'] : !f.ultima_verificacao ? ['Aguardando 1ª leitura', 'aviso'] : f.situacao === 'ok' ? ['OK', 'ok'] : ['Erro', 'erro'];
    corpo.append(el('tr', {},
      el('td', {}, el('div', { textContent: f.nome }), el('a', { href: f.url, target: '_blank', rel: 'noopener noreferrer', className: 'sub', textContent: f.url })),
      el('td', { textContent: nomeBase(f.base_id) }),
      el('td', { textContent: f.uf }),
      el('td', {}, el('span', { className: 'etq ' + cls, textContent: txt }), f.mensagem && f.ativa ? el('div', { className: 'sub', textContent: f.mensagem }) : null,
        f.metodo ? el('div', { className: 'sub', textContent: f.metodo === 'rss' ? 'via RSS' : 'via links da página' }) : null),
      el('td', { className: 'cel-esconde', textContent: f.encontrados != null ? f.encontrados + (f.novos ? ` (${f.novos} novos)` : '') : '—' }),
      el('td', { className: 'cel-esconde', textContent: quando(f.ultima_verificacao) }),
      el('td', { hidden: !(E.admin || E.gestorDe.size) }, podeEditar(f.base_id) ? el('div', { className: 'acoes' },
        el('button', { className: 'btn peq', textContent: 'Editar', on: { click: () => abrirFonte(f) } }),
        el('button', { className: 'btn peq', textContent: f.ativa ? 'Pausar' : 'Ativar', on: { click: () => salvarCampoFonte(f, { ativa: !f.ativa }) } }),
        el('button', { className: 'btn peq perigo', textContent: 'Excluir', on: { click: () => excluirFonte(f) } })) : null)));
  });
}
function basesEditaveis() { return E.bases.filter(b => podeEditar(b.id)); }
let fonteEditando = null;
function abrirFonte(f) {
  fonteEditando = f || null;
  opcoes('df-base', basesEditaveis().map(b => [b.id, b.nome]));
  if (!$('df-base').options.length) { aviso('Crie uma base primeiro (aba Bases).', true); return; }
  $('df-titulo').textContent = f ? 'Editar fonte' : 'Nova fonte';
  $('df-base').value = f?.base_id || $('f-base').value || $('df-base').options[0].value;
  $('df-nome').value = f?.nome || ''; $('df-url').value = f?.url || ''; $('df-uf').value = f?.uf || 'SE';
  $('df-tipo').value = f?.tipo || 'auto'; $('df-palavras').value = (f?.palavras_chave || []).join(', ');
  $('df-obs').value = f?.observacoes || ''; $('df-ativa').checked = f ? f.ativa : true;
  $('d-fonte').showModal();
}
$('f-nova').onclick = () => abrirFonte(null);
$('form-fonte').addEventListener('submit', async ev => {
  if (ev.submitter?.value !== 'salvar') return;
  ev.preventDefault();
  const dados = {
    base_id: $('df-base').value, nome: $('df-nome').value.trim(), url: $('df-url').value.trim(), uf: $('df-uf').value,
    tipo: $('df-tipo').value, palavras_chave: $('df-palavras').value.split(',').map(s => s.trim()).filter(Boolean),
    observacoes: $('df-obs').value.trim() || null, ativa: $('df-ativa').checked,
  };
  try {
    if (fonteEditando) {
      if (fonteEditando.url !== dados.url) Object.assign(dados, { feed_descoberto: null });
      await q(sb.from('fontes').update(dados).eq('id', fonteEditando.id));
    } else await q(sb.from('fontes').insert(dados));
    $('d-fonte').close(); aviso('Fonte salva. Será lida na próxima passagem do robô.'); carregarFontes();
  } catch (e) { aviso(traduzErro(e), true); }
});
async function salvarCampoFonte(f, campos) { try { await q(sb.from('fontes').update(campos).eq('id', f.id)); carregarFontes(); } catch (e) { aviso(traduzErro(e), true); } }
async function excluirFonte(f) {
  if (!confirm(`Excluir a fonte "${f.nome}"?\n\nTodos os itens já coletados dela também serão apagados. Para só parar de ler, use "Pausar".`)) return;
  try { await q(sb.from('fontes').delete().eq('id', f.id)); aviso('Fonte excluída.'); carregarFontes(); } catch (e) { aviso(traduzErro(e), true); }
}
$('f-pacote').onclick = async () => {
  if (!E.bases.length) { aviso('Crie a base do SENAC primeiro (aba Bases).', true); return; }
  const escolhida = $('f-base').value ? E.bases.find(b => b.id === $('f-base').value) : (E.bases.find(b => /senac/i.test(b.nome)) || null);
  if (!escolhida) { aviso('Escolha a base no filtro "Bases" acima e clique de novo.', true); return; }
  if (!confirm(`Adicionar as ${PACOTE_SENAC.length} fontes do SENAC (Nacional + estados) na base "${escolhida.nome}"?\nAs que já existirem serão ignoradas.`)) return;
  const existentes = new Set(E.fontes.filter(f => f.base_id === escolhida.id).map(f => f.url));
  const novas = PACOTE_SENAC.filter(p => !existentes.has(p[2])).map(([uf, nome, url]) => ({ base_id: escolhida.id, uf, nome, url }));
  if (!novas.length) { aviso('Todas já estavam cadastradas.'); return; }
  try { await q(sb.from('fontes').insert(novas)); aviso(`${novas.length} fontes adicionadas.`); carregarFontes(); } catch (e) { aviso(traduzErro(e), true); }
};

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
$('p-base').addEventListener('change', () => { if (!PESQ.pedido) mostrarUltima(); });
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

$('p-botao').onclick = async () => {
  const base = $('p-base').value;
  if (!base) return;
  $('p-botao').disabled = true;
  try {
    const id = await q(sb.rpc('solicitar_coleta', { base }));
    sessionStorage.setItem(CHAVE_PEDIDO, id);
    acompanhar(id, true);
  } catch (e) {
    $('p-botao').disabled = false;
    desenharAndamento({ status: 'erro', mensagem: traduzErro(e) }, true);
  }
};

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
    if (c.base_id && [...$('p-base').options].some(o => o.value === c.base_id)) $('p-base').value = c.base_id;
    desenharAndamento(c);
    if (c.status === 'concluida' || c.status === 'erro') {
      encerrarAcompanhamento();
      if (c.status === 'concluida') { await carregarFontes(); carregarNovidades(true); }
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
  const base = nomeBase(c.base_id || $('p-base').value);
  let classe = '', titulo = '', detalhe = '', girando = false;
  if (c.status === 'pendente') {
    girando = true;
    titulo = `Pesquisa de ${base} solicitada às ${fmt.format(desde).split(' ')[1] || ''}. Aguardando o robô começar…`;
    detalhe = min >= 10
      ? 'O GitHub está demorando para iniciar (isso às vezes acontece). Se não começar, a coleta automática da próxima hora atende este pedido.'
      : 'Costuma começar em menos de 1 minuto.';
    if (min >= 10) classe = 'espera';
  } else if (c.status === 'executando') {
    girando = true;
    titulo = `Robô trabalhando: lendo ${c.fontes_total ?? ''} fonte(s) de ${base}…`;
    detalhe = 'Leva de 1 a 3 minutos. Pode continuar usando o painel.';
  } else if (c.status === 'concluida') {
    classe = 'ok';
    titulo = `Pesquisa concluída: ${c.novos ?? 0} novidade(s) encontrada(s) em ${base}.`;
    detalhe = c.mensagem || '';
  } else {
    classe = 'erro';
    titulo = soMensagem ? 'Não foi possível pedir a pesquisa.' : 'A pesquisa não foi concluída.';
    detalhe = c.mensagem || '';
  }
  const passos = soMensagem ? null : el('div', { className: 'passos' },
    ['Solicitada', 'Robô trabalhando', c.status === 'erro' ? 'Erro' : 'Concluída'].map((t, i) => {
      const nivel = { pendente: 0, executando: 1, concluida: 2, erro: 2 }[c.status] ?? 0;
      return el('span', { className: i <= nivel ? 'feito' : '', textContent: (i <= nivel ? '✓ ' : '') + t });
    }));
  caixa.className = 'andamento' + (classe ? ' ' + classe : '');
  caixa.replaceChildren(
    girando ? el('div', { className: 'girando' }) : el('div', { textContent: c.status === 'concluida' ? '✅' : '⚠️' }),
    el('div', {}, el('div', { textContent: titulo }), detalhe ? el('small', { textContent: detalhe }) : null, passos,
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
