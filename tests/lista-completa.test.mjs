// Sincronização automática (v1.8.0): page-hook.js, background.js e popup.js
// REAIS em vm.Context, com MI e dados sintéticos. Prova:
//   * o modelo do endereço de detalhe é aprendido de uma resposta REAL do
//     painel; token na consulta nunca sai da página;
//   * a consulta é só GET, só em *.menuintegrado.com.br, com os cabeçalhos do
//     painel (que ficam só na memória da página), espaçada, e para em 401/403;
//   * o pedido consultado sai igual ao do painel, marcado _origemCaptura;
//   * a lista sai só com id/código/marca/assinatura (nunca nome/telefone);
//   * o agendador escolhe: novo/mudou já, em andamento a cada 4 min, para
//     no entregue/cancelado, no máximo 6 por rodada, pausa em sessão inválida;
//   * o popup separa "painel conectado" de "pedidos sincronizados".
// Rodar: node tests/sincronizacao-automatica.test.mjs
import vm from 'node:vm';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const AQUI = dirname(fileURLToPath(import.meta.url));
const ler = (f) => fs.readFileSync(join(AQUI, '..', f), 'utf-8');
const PAGE_HOOK = ler('page-hook.js');
const BACKGROUND = ler('background.js');
const POPUP = ler('popup.js');

let falhou = false;
const verificar = (nome, cond, det) => { if (cond) console.log('OK:', nome); else { console.error('FALHA:', nome, det === undefined ? '' : JSON.stringify(det)); falhou = true; } };
const esperar = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

const UUID = '9e0c1d2a-1111-4222-8333-444455556666';
const UUID2 = '7a7a7a7a-2222-4333-8444-555566667777';
const SENSIVEIS = ['Fulano de Tal', '47999998888', 'Rua das Flores', 'segredo-do-painel', 'tok-123'];


function detalheHtml(uuid, extras = {}) {
  const order = { uuid, code: '537420', createdAt: '2026-11-20T22:00:00.000Z', channel: 'platform', rootResource: { slug: 'hiperchefpizza' },
    customer: { uuid: 'c1', name: 'Fulano de Tal' }, mobilePhone: '47999998888', street: 'Rua das Flores', number: '10', neighborhood: 'Centro',
    payments: [{ methodLabel: 'Pix', provider: { sku: 'platform' } }], couponCode: 'CUPOM10', cancelled: false,
    motoboy: { name: 'Motoboy Teste', mobilePhone: '47911112222', uuid: 'm1', cost: 7 }, items: [], subtotal: 50, total: 57, ...extras };
  const attr = JSON.stringify({ order }).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return JSON.stringify({ detailsHTML: `<div data-name="CompleteOrder" data-attributes="${attr}"></div><small>Recebido</small></td><td class="pl-2">19:00</td>${extras._entregue ? '<small>Entregue</small></td><td class="pl-2">19:40</td>' : ''}` });
}

// ------------------------------------------------------------------ page-hook

function criarPageHook() {
  const postados = []; const postadosTodos = []; const ouvintes = []; const chamadas = []; const timers = [];
  const respostas = new Map(); // url -> { status, texto }
  const window_ = {
    fetch: (url, opcoes) => {
      const u = typeof url === 'string' ? url : url.url;
      chamadas.push({ url: u, opcoes });
      const r = respostas.get(u) ?? { status: 404, texto: '{}' };
      return Promise.resolve({ status: r.status, redirected: false, url: u, text: () => Promise.resolve(r.texto), clone: () => ({ text: () => Promise.resolve(r.texto) }) });
    },
    postMessage: (m) => { postados.push(m); postadosTodos.push(m); for (const f of ouvintes) setImmediate(() => f({ source: window_, data: m })); },
    addEventListener: (tipo, f) => { if (tipo === 'message') ouvintes.push(f); },
  };
  const sockets = [];
  function FakeWS(url) { this.url = url; this.ouvintes = []; sockets.push(this); }
  FakeWS.prototype.addEventListener = function (t, fn) { if (t === 'message') this.ouvintes.push(fn); };
  window_.WebSocket = FakeWS;
  function XHR() {} XHR.prototype.open = function () {}; XHR.prototype.send = function () {}; XHR.prototype.addEventListener = function () {}; XHR.prototype.setRequestHeader = function () {};
  const sandbox = { window: window_, XMLHttpRequest: XHR, location: { href: 'https://painel.menuintegrado.com.br/pedidos', pathname: '/pedidos' },
    setTimeout: (fn) => { timers.push(fn); return timers.length; }, console, JSON, Object, Array, String, RegExp, Date, Promise, Map, Set, URL, Number, encodeURIComponent };
  vm.createContext(sandbox); vm.runInContext(PAGE_HOOK, sandbox, { filename: 'page-hook.js' });
  return {
    postados, postadosTodos, chamadas, respostas, sockets, _post: (m) => window_.postMessage(m),
    novoWs(url) { return new window_.WebSocket(url); },
    async wsRecebe(ws, dado) { for (const fn of ws.ouvintes) fn({ data: dado }); await esperar(); },
    rodarTimers() { while (timers.length) timers.shift()(); },
    async painelPede(url, opcoes) { await sandbox.window.fetch(url, opcoes); await esperar(); },
    async extensaoPede(pedidos, modelo = null) {
      window_.postMessage({ channel: 'verys-mi-capture', tipo: 'buscar_detalhes', pedidos, modelo });
      for (let i = 0; i < 12; i++) { await esperar(); while (timers.length) timers.shift()(); }
      await esperar();
    },
  };
}

function criarBackground(agoraInicial) {
  const dados = {}; let onMessage = null; let onAlarm = null; const abasMsgs = []; const enviados = []; const alarmes = new Map();
  let agora = agoraInicial;
  const api = {};
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [agora])); } static now() { return agora; } }
  const chrome = {
    storage: { local: { get: (k) => { const r = {}; for (const x of [].concat(k)) if (x in dados) r[x] = structuredClone(dados[x]); return Promise.resolve(r); }, set: (p) => { Object.assign(dados, structuredClone(p)); return Promise.resolve(); } } },
    alarms: { get: (n) => Promise.resolve(alarmes.get(n)), create: (n, o) => alarmes.set(n, o), onAlarm: { addListener: (f) => { onAlarm = f; } } },
    runtime: { onMessage: { addListener: (f) => { onMessage = f; } }, getManifest: () => ({ version: '1.8.0' }) },
    tabs: { sendMessage: (aba, msg) => { abasMsgs.push({ aba, msg }); return Promise.resolve({ aceito: true }); } },
  };
  const sb = { chrome, console: { ...console, error: () => {}, warn: () => {} }, crypto: globalThis.crypto, setImmediate, Response, URL, Date: FakeDate, setTimeout: (fn, ms) => { api.timeouts = [...(api.timeouts || []), ms]; return 0; },
    fetch: (url, o) => { const b = JSON.parse(o.body); enviados.push(b);
      if (b.tipo === 'sinal_captura' && api.falharSinal) return Promise.reject(new TypeError('Failed to fetch'));
      if (b.tipo === 'sinal_captura' && api.atrasoRespostaMs) agora += api.atrasoRespostaMs;
      return Promise.resolve(new Response(JSON.stringify(b.tipo === 'sinal_captura' ? (api.respostaSinal ?? { ok: true }) : { ok: true }), { status: 200 })); } };
  vm.createContext(sb); vm.runInContext(BACKGROUND, sb, { filename: 'background.js' });
  const msg = (m, aba = 7) => new Promise((r) => onMessage(m, { tab: { id: aba } }, r));
  return Object.assign(api, {
    dados, abasMsgs, enviados, alarmes, msg,
    async sinal() { await onAlarm({ name: 'verys_mi_sinal' }); await esperar(); },
    async alarme(nome) { await onAlarm({ name: nome }); await esperar(); },
    avancar(min) { agora += min * 60000; },
    agora: () => agora,
    // v1.8.3: só consulta com autorização de consultor válida. Os cenários
    // que não tratam do consultor recebem a autorização direto no storage
    // (autoAutorizar); os de consultor desligam isso e usam o sinal real.
    autoAutorizar: true,
    async rodada() {
      if (api.autoAutorizar) {
        const s = dados.verys_mi_sync ?? { modelo: null, pausaAte: null, pausaMotivo: null, pedidos: {}, consultas: [] };
        dados.verys_mi_sync = { ...s, consultor: true, consultorAte: new Date(agora + 3.5 * 60000).toISOString(), consultarApos: null };
      }
      await onAlarm({ name: 'verys_mi_consulta' }); await esperar();
    },
  });
}
// ======================= v1.10.0: varredura automática da lista de pedidos =======================
const BASE = 'https://painel.menuintegrado.com.br/panel/franchises/contaficticia';
async function varrer(ph, paginas, modelo = null) {
  ph.postados.length = 0;
  globalThis.__w = ph;
  ph.mandar({ channel: 'verys-mi-capture', tipo: 'buscar_lista', paginas, ...(Array.isArray(modelo) ? { modelos: modelo } : { modelo }) });
  for (let i = 0; i < 200; i++) { await esperar(); ph.rodarTimers(); }
  await esperar();
  return { listas: ph.postados.filter((m) => m.tipo === 'lista_pedidos'), resultado: ph.postados.filter((m) => m.tipo === 'lista_resultado').at(-1) };
}
const card = (id, st, dt) => `<tr class="order status-${st}"><td><a href="/panel/franchises/contaficticia/orders/${id}">#${id.slice(0, 6)}</a></td><td>Fulano de Tal</td><td>${dt ? `<time datetime="${dt}">19:05</time>` : '19:05'}</td></tr>`;
const ids = (n, p) => Array.from({ length: n }, (_, i) => `${String(p).padStart(2, '0')}${String(i).padStart(6, '0')}-1111-4111-8111-111111111111`);

{
  const ph = criarPageHook();
  ph.mandar = (m) => ph._post(m);
  // 1. Sem endereço: não varre, informa sem_modelo
  let r = await varrer(ph, 3);
  verificar('sem endereço da lista: nenhuma requisição, resultado sem_modelo', ph.chamadas.length === 0 && r.resultado?.motivo === 'sem_modelo', r.resultado);

  // 2. Rota operacional ensina o endereço PADRÃO da lista (conta operacional)
  ph.respostas.set(BASE + '/orders/to_dispatch', { status: 200, texto: '[]' });
  await ph.painelPede(BASE + '/orders/to_dispatch', { method: 'GET' });
  const mPadrao = ph.postadosTodos.find((m) => m.tipo === 'modelo_lista')?.modelo;
  verificar('endereço padrão montado da conta das rotas de pedidos', mPadrao?.url === BASE + '/orders?page={pagina}' && mPadrao.padrao === true, mPadrao);

  // 3. Varredura percorre as páginas até a vazia; ids confirmados; nada de cliente
  const p1 = ids(25, 1), p2 = ids(25, 2), p3 = ids(7, 3);
  ph.respostas.set(BASE + '/orders?page=1', { status: 200, texto: '<table>' + p1.map((i) => card(i, 'producing')).join('') + '</table>' });
  ph.respostas.set(BASE + '/orders?page=2', { status: 200, texto: '<table>' + p2.map((i) => card(i, 'dispatched')).join('') + '</table>' });
  ph.respostas.set(BASE + '/orders?page=3', { status: 200, texto: '<table>' + p3.map((i) => card(i, 'delivered')).join('') + '</table>' });
  ph.respostas.set(BASE + '/orders?page=4', { status: 200, texto: '<table></table>' });
  ph.chamadas.length = 0;
  r = await varrer(ph, 12);
  const todos = r.listas.flatMap((l) => l.itens);
  verificar('varredura: 3 páginas com pedidos + 1 vazia, depois para', ph.chamadas.length === 4 && r.resultado?.escopos?.[0]?.motivo === 'pagina_vazia' && r.resultado.pedidos === 57, { n: ph.chamadas.length, r: r.resultado });
  verificar('varredura: todos os 57 pedidos, confirmados (não incertos), fonte lista', todos.length === 57 && todos.every((i) => i.incerto === false && i.fonte === 'lista'));
  verificar('varredura: só GET com a sessão do navegador', ph.chamadas.every((c) => c.opcoes.method === 'GET' && c.opcoes.credentials === 'include'));
  verificar('varredura: nenhum dado de cliente nas mensagens', !JSON.stringify(r.listas).includes('Fulano de Tal'));

  // 4. MI ignora o número da página (repete): para na segunda
  const ph2 = criarPageHook(); ph2.mandar = (m) => ph2._post(m);
  for (let i = 1; i <= 12; i++) ph2.respostas.set(BASE + `/orders?page=${i}`, { status: 200, texto: p1.map((x) => card(x, 'producing')).join('') });
  r = await varrer(ph2, 12, { url: BASE + '/orders?page={pagina}', padrao: true });
  verificar('página repetida (MI ignorou a paginação): para na 2ª, sem repetir pedidos', ph2.chamadas.length === 2 && r.resultado?.escopos?.[0]?.motivo === 'pagina_repetida' && r.listas.flatMap((l) => l.itens).length === 25, { n: ph2.chamadas.length, r: r.resultado });

  // 5. Limite do MI (429) e sessão (401): para na hora e informa
  const ph3 = criarPageHook(); ph3.mandar = (m) => ph3._post(m);
  ph3.respostas.set(BASE + '/orders?page=1', { status: 429, texto: '' });
  r = await varrer(ph3, 12, { url: BASE + '/orders?page={pagina}', padrao: true });
  verificar('429: uma requisição só, resultado http_429', ph3.chamadas.length === 1 && r.resultado?.motivo === 'http_429' && r.resultado.status === 429);
  // 6. Limite de páginas
  const ph4 = criarPageHook(); ph4.mandar = (m) => ph4._post(m);
  for (let i = 1; i <= 5; i++) ph4.respostas.set(BASE + `/orders?page=${i}`, { status: 200, texto: ids(3, 10 + i).map((x) => card(x, 'producing')).join('') });
  r = await varrer(ph4, 2, { url: BASE + '/orders?page={pagina}', padrao: true });
  verificar('respeita o limite de páginas pedido', ph4.chamadas.length === 2 && r.resultado?.escopos?.[0]?.motivo === 'limite_paginas', { n: ph4.chamadas.length, r: r.resultado });
  // 7. Endereço fora do MI é recusado
  const ph5 = criarPageHook(); ph5.mandar = (m) => ph5._post(m);
  r = await varrer(ph5, 3, { url: 'https://evil.example.com/orders?page={pagina}' });
  verificar('endereço fora de *.menuintegrado.com.br: nenhuma requisição', ph5.chamadas.length === 0 && r.resultado?.motivo === 'endereco_invalido');
  // 8. Lista real aprendida (JSON da conta) prevalece sobre o padrão e é lida
  const ph6 = criarPageHook(); ph6.mandar = (m) => ph6._post(m);
  const J = 'https://painel.menuintegrado.com.br/panel/franchises/contaficticia/orders.json?search=&visible=true';
  ph6.respostas.set(J, { status: 200, texto: JSON.stringify([{ uuid: p1[0], userName: 'Fulano de Tal', receivedAt: '2026-12-24T22:00:00.000Z', status: 'Produzindo', total: 'R$ 50,00', self: 'x' }]) });
  await ph6.painelPede(J, { method: 'GET' });
  const mJ = ph6.postadosTodos.filter((m) => m.tipo === 'modelo_lista').at(-1)?.modelo;
  verificar('lista JSON real ensina o endereço (página trocada, demais parâmetros mantidos)', mJ?.padrao === false && mJ.url.includes('page={pagina}') && mJ.url.includes('visible=true'), mJ);
  ph6.respostas.set(mJ.url.replace('{pagina}', '1'), { status: 200, texto: JSON.stringify([{ uuid: p1[0], receivedAt: '2026-12-24T22:00:00.000Z', status: 'Produzindo', total: '50' }, { uuid: p1[1], receivedAt: '2026-12-24T22:01:00.000Z', status: 'Despachado', total: '60' }]) });
  ph6.respostas.set(mJ.url.replace('{pagina}', '2'), { status: 200, texto: '[]' });
  r = await varrer(ph6, 12);
  const itJ = r.listas.flatMap((l) => l.itens);
  verificar('lista JSON: pedidos com data de recebimento, sem nome do cliente', itJ.length === 2 && itJ[0].criadoEm === '2026-12-24T22:00:00.000Z' && !JSON.stringify(itJ).includes('Fulano'), itJ);
}

// ----------------------- v1.10.1: um endereço por loja, varredura de todas -----------------------
{
  const ph = criarPageHook(); ph.mandar = (m) => ph._post(m);
  const R = 'https://painel.menuintegrado.com.br/panel/restaurants';
  for (const [rota, st] of [['/hiperchefburger/orders/' + UUID + '.json', 200], ['/hiperchefpizza/stories', 200]]) { ph.respostas.set(R + rota, { status: st, texto: '[]' }); await ph.painelPede(R + rota, { method: 'GET' }); }
  ph.respostas.set('https://painel.menuintegrado.com.br/internal/pos/hiperchefchicken/payment_methods', { status: 200, texto: '{}' });
  await ph.painelPede('https://painel.menuintegrado.com.br/internal/pos/hiperchefchicken/payment_methods', { method: 'GET' });
  const modelos = ph.postadosTodos.filter((m) => m.tipo === 'modelo_lista').map((m) => m.modelo);
  verificar('rotas de cada loja ensinam um endereço por loja (Burger, Pizza, Frango)', ['hiperchefburger', 'hiperchefpizza', 'hiperchefchicken'].every((l) => modelos.some((m) => m.escopo === 'loja:' + l && m.url === R + '/' + l + '/orders?page={pagina}' && m.padrao)), modelos);
  const b = ids(4, 21), pz = ids(3, 22), comum = b[0];
  ph.respostas.set(R + '/hiperchefburger/orders?page=1', { status: 200, texto: b.map((i) => card(i, 'producing')).join('') });
  ph.respostas.set(R + '/hiperchefburger/orders?page=2', { status: 200, texto: '' });
  ph.respostas.set(R + '/hiperchefpizza/orders?page=1', { status: 200, texto: [...pz, comum].map((i) => card(i, 'producing')).join('') });
  ph.respostas.set(R + '/hiperchefpizza/orders?page=2', { status: 200, texto: '' });
  ph.respostas.set(R + '/hiperchefchicken/orders?page=1', { status: 200, texto: '' });
  ph.chamadas.length = 0;
  const r = await varrer(ph, 12);
  const it = r.listas.flatMap((l) => l.itens);
  verificar('varredura passa pelas 3 lojas e junta tudo sem repetir pedido', it.length === 7 && new Set(it.map((i) => i.id)).size === 7 && r.resultado?.pedidos === 7 && r.resultado.escopos?.length === 3, { it: it.length, r: r.resultado });
  verificar('resultado por loja (achados e motivo de parada)', r.resultado.escopos.find((e) => e.escopo === 'loja:hiperchefburger')?.achados === 4 && r.resultado.escopos.find((e) => e.escopo === 'loja:hiperchefchicken')?.motivo === 'pagina_vazia', r.resultado.escopos);
  // 401 numa loja para a varredura inteira
  ph.respostas.set(R + '/hiperchefburger/orders?page=1', { status: 401, texto: '' });
  ph.chamadas.length = 0;
  const r2 = await varrer(ph, 12);
  verificar('sessão recusada (401) na primeira loja: para tudo, 1 requisição', ph.chamadas.length === 1 && r2.resultado?.status === 401, { n: ph.chamadas.length, r: r2.resultado });
}

// ----------------------- v1.10.3: listas independentes e parada pela data -----------------------
{
  const R = 'https://painel.menuintegrado.com.br/panel/restaurants';
  const ph = criarPageHook(); ph.mandar = (m) => ph._post(m);
  const a = ids(5, 31), b = ids(5, 32), c = ids(4, 33);
  ph.respostas.set(BASE + '/orders?page=1', { status: 200, texto: [...a, ...b].map((i) => card(i, 'producing')).join('') });
  ph.respostas.set(BASE + '/orders?page=2', { status: 200, texto: '' });
  // Lista da loja: 1ª página só com pedidos já achados na lista da conta; 2ª com pedidos novos
  ph.respostas.set(R + '/hiperchefburger/orders?page=1', { status: 200, texto: a.map((i) => card(i, 'producing')).join('') });
  ph.respostas.set(R + '/hiperchefburger/orders?page=2', { status: 200, texto: c.map((i) => card(i, 'producing')).join('') });
  ph.respostas.set(R + '/hiperchefburger/orders?page=3', { status: 200, texto: '' });
  const r = await varrer(ph, 40, [{ escopo: 'conta:contaficticia', url: BASE + '/orders?page={pagina}', padrao: true }, { escopo: 'loja:hiperchefburger', url: R + '/hiperchefburger/orders?page={pagina}', padrao: true }]);
  const it = r.listas.flatMap((l) => l.itens);
  verificar('lista da loja continua mesmo com a 1ª página já achada na conta, e acha os novos', it.length === 14 && c.every((i) => it.some((x) => x.id === i)) && r.resultado.escopos.find((e) => e.escopo === 'loja:hiperchefburger')?.paginas === 3, { n: it.length, e: r.resultado.escopos });
  verificar('pedido achado nas duas listas sai uma vez só', new Set(it.map((i) => i.id)).size === it.length);
  // Parada pela data: páginas com pedidos de hoje continuam; página só com pedidos de mais de 24 h para
  const ph2 = criarPageHook(); ph2.mandar = (m) => ph2._post(m);
  const hoje = new Date(Date.now() - 3600000).toISOString(), velho = new Date(Date.now() - 30 * 3600000).toISOString();
  for (let pg = 1; pg <= 3; pg++) ph2.respostas.set(R + '/hiperchefpizza/orders?page=' + pg, { status: 200, texto: ids(25, 40 + pg).map((i) => card(i, 'producing', hoje)).join('') });
  ph2.respostas.set(R + '/hiperchefpizza/orders?page=4', { status: 200, texto: ids(25, 44).map((i) => card(i, 'delivered', velho)).join('') });
  for (let pg = 5; pg <= 40; pg++) ph2.respostas.set(R + '/hiperchefpizza/orders?page=' + pg, { status: 200, texto: ids(25, 40 + pg).map((i) => card(i, 'delivered', velho)).join('') });
  const r2 = await varrer(ph2, 40, [{ escopo: 'loja:hiperchefpizza', url: R + '/hiperchefpizza/orders?page={pagina}', padrao: true }]);
  const e2 = r2.resultado.escopos[0];
  verificar('dia cheio: lê todas as páginas de hoje e para na primeira só com pedidos antigos (sem limite fixo de 12)', e2.paginas === 4 && e2.motivo === 'so_antigos' && ph2.chamadas.length === 4, e2);
  const it2 = r2.listas.flatMap((l) => l.itens);
  verificar('data do pedido lida do HTML (datetime), sem entrar na assinatura', it2[0]?.criadoEm === hoje && it2.length === 100, it2[0]);
  // Sem data: vai até página vazia/repetida ou o limite pedido
  const ph3 = criarPageHook(); ph3.mandar = (m) => ph3._post(m);
  for (let pg = 1; pg <= 15; pg++) ph3.respostas.set(R + '/hiperchefpizza/orders?page=' + pg, { status: 200, texto: ids(25, 60 + pg).map((i) => card(i, 'producing')).join('') });
  const r3 = await varrer(ph3, 15, [{ escopo: 'loja:hiperchefpizza', url: R + '/hiperchefpizza/orders?page={pagina}', padrao: true }]);
  verificar('sem data no HTML: segue até o limite pedido (15), sem parar em 12', r3.resultado.escopos[0].paginas === 15 && r3.resultado.escopos[0].motivo === 'limite_paginas', r3.resultado.escopos[0]);
}

// ----------------------- service worker -----------------------
{
  const T0 = Date.parse('2026-12-25T15:00:00.000Z');
  const bg = criarBackground(T0);
  bg.dados.verys_mi_config = { ingestUrl: 'https://exemplo.invalido/ingest', token: 't' };
  await esperar();
  verificar('alarme da lista criado (3 min)', bg.alarmes.get('verys_mi_lista')?.periodInMinutes === 3);
  const autorizar = () => { const s = bg.dados.verys_mi_sync ?? { modelo: null, pedidos: {}, consultas: [] }; bg.dados.verys_mi_sync = { ...s, consultor: true, consultorAte: new Date(bg.agora() + 3.5 * 60000).toISOString(), consultarApos: null }; };
  await bg.msg({ type: 'painel_presente', paginaLogin: false });
  // v1.10.2: sem endereço guardado, ainda pede a varredura (a página usa os que aprendeu)
  autorizar(); bg.abasMsgs.length = 0;
  await bg.alarme('verys_mi_lista');
  const semEnd = bg.abasMsgs.filter((m) => m.msg.type === 'buscar_lista').at(-1)?.msg;
  verificar('sem endereço guardado: pede a varredura mesmo assim (modelos vazios)', semEnd && Array.isArray(semEnd.modelos) && semEnd.modelos.length === 0, semEnd);
  await bg.msg({ type: 'lista_resultado', paginas: 0, pedidos: 0, status: 0, motivo: 'sem_modelo', padrao: false, escopos: [] });
  bg.dados.verys_mi_sync.listaCompletaEm = null; bg.dados.verys_mi_sync.consultor = false; bg.dados.verys_mi_sync.consultorAte = null; bg.abasMsgs.length = 0;
  await bg.msg({ type: 'modelo_lista', modelo: { url: BASE + '/orders?page={pagina}', padrao: true } });
  // sem autorização de consultor: não varre
  bg.abasMsgs.length = 0;
  await bg.alarme('verys_mi_lista');
  verificar('sem autorização de consultor: não varre', !bg.abasMsgs.some((m) => m.msg.type === 'buscar_lista'));
  autorizar(); await bg.msg({ type: 'painel_presente', paginaLogin: false });
  await bg.alarme('verys_mi_lista');
  const pedido1 = bg.abasMsgs.filter((m) => m.msg.type === 'buscar_lista').at(-1)?.msg;
  verificar('primeira varredura é completa (40 páginas, parada pela data) com o endereço guardado', pedido1?.paginas === 40 && pedido1.modelos?.[0]?.url === BASE + '/orders?page={pagina}', pedido1);
  await bg.alarme('verys_mi_lista');
  verificar('uma varredura por vez (a anterior ainda sem resultado)', bg.abasMsgs.filter((m) => m.msg.type === 'buscar_lista').length === 1);
  await bg.msg({ type: 'lista_resultado', paginas: 4, pedidos: 57, status: 200, motivo: 'pagina_vazia', padrao: true });
  bg.avancar(3); autorizar(); await bg.msg({ type: 'painel_presente', paginaLogin: false });
  await bg.alarme('verys_mi_lista');
  verificar('depois da completa: varredura rápida (2 páginas)', bg.abasMsgs.filter((m) => m.msg.type === 'buscar_lista').at(-1)?.msg.paginas === 2);
  await bg.msg({ type: 'lista_resultado', paginas: 2, pedidos: 50, status: 200, motivo: 'limite_paginas', padrao: true });
  bg.avancar(20); autorizar(); await bg.msg({ type: 'painel_presente', paginaLogin: false });
  await bg.alarme('verys_mi_lista');
  verificar('a cada 20 min volta a completa', bg.abasMsgs.filter((m) => m.msg.type === 'buscar_lista').at(-1)?.msg.paginas === 40);
  await bg.msg({ type: 'lista_resultado', paginas: 1, pedidos: 0, status: 429, motivo: 'http_429', padrao: true });
  verificar('429 na lista pausa a consulta (limite do MI)', bg.dados.verys_mi_sync.pausaMotivo === 'mi_http_429');
  bg.avancar(1); autorizar(); bg.abasMsgs.length = 0; await bg.msg({ type: 'painel_presente', paginaLogin: false });
  await bg.alarme('verys_mi_lista');
  verificar('durante a pausa: não varre', !bg.abasMsgs.some((m) => m.msg.type === 'buscar_lista'));
  // Itens da lista entram confirmados e vão para a fila de detalhes
  const id = '0f0f0f0f-1111-4111-8111-111111111111';
  await bg.msg({ type: 'lista_pedidos', itens: [{ id, codigo: null, marca: null, assinatura: 'a', criadoEm: null, incerto: false, fonte: 'lista' }] });
  const p = bg.dados.verys_mi_sync.pedidos[id];
  verificar('pedido da lista: confirmado e marcado como fonte lista', p && p.incerto === false && p.fonte === 'lista' && !p.naTela, p);
  // Antigo achado só pela lista: detalhado, mas NÃO enviado ao VERYS
  const antes = bg.enviados.filter((e) => e.id).length;
  await bg.msg({ type: 'pedido_observado', payload: { id, displayId: '1', createdAt: new Date(bg.agora() - 30 * 3600000).toISOString(), merchant: { name: 'x' }, total: { orderAmount: 10 } } });
  await esperar();
  verificar('pedido criado há 30 h achado só pela lista: não vai ao VERYS', bg.enviados.filter((e) => e.id).length === antes);
  verificar('pedido antigo não enviado fica no alerta (id do MI, sem cliente)', bg.dados.verys_mi_sync.antigosNaoEnviados?.length === 1 && bg.dados.verys_mi_sync.antigosNaoEnviados[0].id === id, bg.dados.verys_mi_sync.antigosNaoEnviados);
  // Recente achado pela lista: vai
  const id2 = '0e0e0e0e-1111-4111-8111-111111111111';
  await bg.msg({ type: 'lista_pedidos', itens: [{ id: id2, assinatura: 'b', incerto: false, fonte: 'lista' }] });
  await bg.msg({ type: 'pedido_observado', payload: { id: id2, displayId: '2', createdAt: new Date(bg.agora() - 3600000).toISOString(), merchant: { name: 'x' }, total: { orderAmount: 10 } } });
  await esperar();
  verificar('pedido recente achado pela lista: vai ao VERYS', bg.enviados.some((e) => e.id === id2));
  // Antigo visto na TELA: continua indo (comportamento de sempre)
  const id3 = '0d0d0d0d-1111-4111-8111-111111111111';
  await bg.msg({ type: 'lista_pedidos', itens: [{ id: id3, assinatura: 'c', incerto: false }] });
  await bg.msg({ type: 'pedido_observado', payload: { id: id3, displayId: '3', createdAt: new Date(bg.agora() - 30 * 3600000).toISOString(), merchant: { name: 'x' }, total: { orderAmount: 10 } } });
  await esperar();
  verificar('pedido antigo visto na tela: vai ao VERYS como sempre', bg.enviados.some((e) => e.id === id3));
  // Diagnóstico no sinal
  await bg.sinal();
  const sinal = bg.enviados.filter((e) => e.tipo === 'sinal_captura').at(-1);
  const d = sinal?.diagnostico?.rotas?.find((r) => r.rota === 'verys:varredura_lista');
  verificar('sinal leva o resultado da última varredura (sem dado de cliente)', d && /motivo=http_429/.test(d.forma) && d.status === 429, d);
  const al = sinal?.diagnostico?.rotas?.find((r) => r.rota === 'verys:antigos_nao_enviados');
  verificar('sinal leva o alerta de antigos não enviados com o id do MI', al && al.forma.includes('qtd=1') && al.forma.includes(id), al);
}

if (falhou) { console.error('\n=== TESTE FALHOU ==='); process.exit(1); }
console.log('\n=== LISTA COMPLETA (v1.10.3): TODOS OS PASSOS OK ===');
