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
  const postados = []; const ouvintes = []; const chamadas = []; const timers = [];
  const respostas = new Map(); // url -> { status, texto }
  const window_ = {
    fetch: (url, opcoes) => {
      const u = typeof url === 'string' ? url : url.url;
      chamadas.push({ url: u, opcoes });
      const r = respostas.get(u) ?? { status: 404, texto: '{}' };
      return Promise.resolve({ status: r.status, redirected: false, url: u, text: () => Promise.resolve(r.texto), clone: () => ({ text: () => Promise.resolve(r.texto) }) });
    },
    postMessage: (m) => { postados.push(m); for (const f of ouvintes) setImmediate(() => f({ source: window_, data: m })); },
    addEventListener: (tipo, f) => { if (tipo === 'message') ouvintes.push(f); },
  };
  const sockets = [];
  function FakeWS(url) { this.url = url; this.ouvintes = []; sockets.push(this); }
  FakeWS.prototype.addEventListener = function (t, fn) { if (t === 'message') this.ouvintes.push(fn); };
  window_.WebSocket = FakeWS;
  function XHR() {} XHR.prototype.open = function () {}; XHR.prototype.send = function () {}; XHR.prototype.addEventListener = function () {}; XHR.prototype.setRequestHeader = function () {};
  // Relógio do painel fixo em 20/11/2026 20h05 (Brasília), logo depois dos pedidos de teste: a regra de
  // datas das etapas (v1.8.2) depende de "agora" e o teste não pode mudar de resultado conforme o dia em que roda.
  class RelogioPainel extends Date { constructor(...a) { super(...(a.length ? a : [Date.parse('2026-11-20T23:05:00.000Z')])); } static now() { return Date.parse('2026-11-20T23:05:00.000Z'); } }
  const sandbox = { window: window_, XMLHttpRequest: XHR, location: { href: 'https://painel.menuintegrado.com.br/pedidos', pathname: '/pedidos' },
    setTimeout: (fn) => { timers.push(fn); return timers.length; }, console, JSON, Object, Array, String, RegExp, Date: RelogioPainel, Promise, Map, Set, URL, Number, encodeURIComponent };
  vm.createContext(sandbox); vm.runInContext(PAGE_HOOK, sandbox, { filename: 'page-hook.js' });
  return {
    postados, chamadas, respostas, sockets,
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

{
  const ph = criarPageHook();
  // 1) Antes de aprender o modelo: consulta não acontece.
  await ph.extensaoPede([{ id: UUID }]);
  const semModelo = ph.postados.filter((m) => m.tipo === 'detalhe_resultado');
  verificar('sem modelo aprendido: nenhuma requisição, resultado sem_modelo', ph.chamadas.length === 0 && semModelo[0]?.motivo === 'sem_modelo', semModelo);

  // 2) O painel abre um detalhe (com cabeçalho de sessão e token na URL).
  const urlPainel = `https://api.menuintegrado.com.br/orders/${UUID}/details?token=tok-123`;
  ph.respostas.set(urlPainel, { status: 200, texto: detalheHtml(UUID) });
  await ph.painelPede(urlPainel, { method: 'GET', headers: { Authorization: 'Bearer segredo-do-painel', 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' } });
  const doPainel = ph.postados.filter((m) => m.payload);
  verificar('detalhe aberto pelo painel continua capturado (origem painel)', doPainel.length === 1 && doPainel[0].payload._origemCaptura === 'painel');
  verificar('modelo com token na URL NÃO é enviado à extensão (fica só na página)', !ph.postados.some((m) => m.tipo === 'modelo_detalhe'));

  // 3) Consulta automática de outro pedido usa o modelo da página.
  const urlAuto = `https://api.menuintegrado.com.br/orders/${UUID2}/details?token=tok-123`;
  ph.respostas.set(urlAuto, { status: 200, texto: detalheHtml(UUID2, { _entregue: true }) });
  ph.chamadas.length = 0;
  await ph.extensaoPede([{ id: UUID2 }]);
  const c = ph.chamadas[0];
  verificar('consulta vai ao MESMO endereço de detalhe do painel, com o id trocado', ph.chamadas.length === 1 && c.url === urlAuto, ph.chamadas.map((x) => x.url));
  verificar('consulta é só GET, com a sessão do navegador (credentials include)', c?.opcoes?.method === 'GET' && c.opcoes.credentials === 'include');
  verificar('consulta reaproveita os cabeçalhos do painel, sem Content-Type', c?.opcoes?.headers?.Authorization === 'Bearer segredo-do-painel' && !('Content-Type' in (c?.opcoes?.headers ?? {})));
  const auto = ph.postados.filter((m) => m.payload && m.payload.id === UUID2);
  const p = auto[0]?.payload;
  verificar('pedido consultado sai completo: pagamento, endereço, cupom, motoboy, histórico', p && p.payment?.methodLabel === 'Pix' && p.address?.rua === 'Rua das Flores'
    && p.couponCode === 'CUPOM10' && p.motoboy?.nome === 'Motoboy Teste' && p.statusHistory?.some((h) => h.status === 'Entregue'), p);
  verificar('pedido consultado marcado _origemCaptura=consulta', p?._origemCaptura === 'consulta');
  const res = ph.postados.filter((m) => m.tipo === 'detalhe_resultado').at(-1);
  verificar('resultado da consulta informado (reconhecido, 200)', res?.id === UUID2 && res.reconhecido === true && res.status === 200, res);
  const paraExtensao = ph.postados.filter((m) => m.tipo === 'detalhe_resultado' || m.tipo === 'modelo_detalhe' || m.tipo === 'lista_pedidos');
  verificar('nada de cabeçalho/token/cliente nas mensagens de controle', !SENSIVEIS.some((v) => JSON.stringify(paraExtensao).includes(v)));

  // 4) Sessão recusada: para o lote no primeiro 401.
  ph.chamadas.length = 0;
  for (const id of ['aaaaaaaa-1', 'bbbbbbbb-2', 'cccccccc-3']) ph.respostas.set(`https://api.menuintegrado.com.br/orders/${id}/details?token=tok-123`, { status: 401, texto: '{}' });
  await ph.extensaoPede([{ id: 'aaaaaaaa-1' }, { id: 'bbbbbbbb-2' }, { id: 'cccccccc-3' }]);
  verificar('401 interrompe o lote (1 requisição só)', ph.chamadas.length === 1, ph.chamadas.length);

  // 5) Modelo vindo de fora apontando para outro domínio é recusado.
  const ph2 = criarPageHook();
  await ph2.extensaoPede([{ id: UUID }], { url: 'https://evil.example.com/orders/{id}', campo: 'uuid' });
  verificar('modelo fora de *.menuintegrado.com.br é recusado (nenhuma requisição)', ph2.chamadas.length === 0);
  // id com caractere estranho é recusado
  await ph2.extensaoPede([{ id: '../../x' }], { url: 'https://api.menuintegrado.com.br/orders/{id}', campo: 'uuid' });
  verificar('id inválido não vira URL', ph2.chamadas.length === 0);

  // 6) Modelo sem token na URL é guardado na extensão.
  const ph3 = criarPageHook();
  const urlLimpa = `https://api.menuintegrado.com.br/orders/${UUID}/details`;
  ph3.respostas.set(urlLimpa, { status: 200, texto: detalheHtml(UUID) });
  await ph3.painelPede(urlLimpa, { method: 'GET' });
  const modelo = ph3.postados.find((m) => m.tipo === 'modelo_detalhe')?.modelo;
  verificar('modelo sem token vai para a extensão (sobrevive a recarregar)', modelo?.url === 'https://api.menuintegrado.com.br/orders/{id}/details' && modelo.campo === 'uuid', modelo);

  // 7) Lista: só id/código/marca/assinatura.
  const lista = { data: { orders: [
    { uuid: UUID, code: '537420', status: 'PRODUCING', createdAt: '2026-11-20T22:00:00.000Z', rootResource: { slug: 'hiperchefpizza' }, customer: { name: 'Fulano de Tal', mobilePhone: '47999998888' }, street: 'Rua das Flores' },
    { uuid: UUID2, code: '537421', status: 'DISPATCHED', createdAt: '2026-11-20T22:05:00.000Z', total: 40, motoboy: { name: 'Motoboy Teste' } },
    // Não são pedido (também têm uuid): nunca viram candidato.
    { uuid: '11111111-1111-4111-8111-111111111111', name: 'Fulano de Tal', mobilePhone: '47999998888' },
    { uuid: '22222222-2222-4222-8222-222222222222', code: '77', name: 'Pizza Grande', price: 50, status: 'active' },
    { uuid: '33333333-3333-4333-8333-333333333333', name: 'Motoboy Teste', status: 'online' },
  ] } };
  ph3.respostas.set('https://api.menuintegrado.com.br/orders?status=open', { status: 200, texto: JSON.stringify(lista) });
  await ph3.painelPede('https://api.menuintegrado.com.br/orders?status=open', { method: 'GET' });
  const resumo = ph3.postados.find((m) => m.tipo === 'lista_pedidos');
  verificar('lista reconhecida: 2 pedidos com id, código e marca', resumo?.itens?.length === 2 && resumo.itens[0].id === UUID && resumo.itens[0].codigo === '537420' && resumo.itens[0].marca === 'hiperchefpizza', resumo);
  verificar('lista: cliente, produto e motoboy (com uuid) NÃO viram candidato', resumo.itens.length === 2 && !resumo.itens.some((i) => /^(1|2|3)+-/.test(i.id)), resumo.itens.map((i) => i.id));
  verificar('lista sem nenhum dado de cliente/motoboy', !SENSIVEIS.concat(['Motoboy Teste']).some((v) => JSON.stringify(resumo).includes(v)));
  lista.data.orders[0].status = 'DISPATCHED';
  ph3.respostas.set('https://api.menuintegrado.com.br/orders?status=open', { status: 200, texto: JSON.stringify(lista) });
  await ph3.painelPede('https://api.menuintegrado.com.br/orders?status=open', { method: 'GET' });
  const resumo2 = ph3.postados.filter((m) => m.tipo === 'lista_pedidos').at(-1);
  verificar('mudança de status muda a assinatura', resumo2.itens[0].assinatura !== resumo.itens[0].assinatura && resumo2.itens[1].assinatura === resumo.itens[1].assinatura);
}

// ---------------------------------------------- formato REAL do MI (diagnóstico 21/11/2026), conta fictícia
{
  const ph = criarPageHook();
  const BASE = 'https://painel.menuintegrado.com.br/panel/franchises/contaficticia';
  // Lista real: orders/to_dispatch (formato do diagnóstico, valores sintéticos)
  const toDispatch = [{ latitude: -26.9, longitude: -48.6, status: 'dispatched', uuid: UUID, code: '905032', position: 1, maxForecast: '20:10', userName: 'Fulano de Tal', userMobilePhone: '47999998888',
    address: 'Rua das Flores, 10', dispatched: true, restaurantName: 'Pizza', restaurantSlug: 'hiperchefpizza', deliveryClientName: null, phoneUrl: 'tel:47999998888',
    payments: [{ uuid: '88888888-8888-4888-8888-888888888888', provider: 'delivery', method: 'pix', total: '57.00' }], items: [{ uuid: '99999999-9999-4999-8999-999999999999', productName: 'Pizza', quantity: '1' }], points: [], url: '/panel/orders/x' }];
  ph.respostas.set(BASE + '/orders/to_dispatch', { status: 200, texto: JSON.stringify(toDispatch) });
  await ph.painelPede(BASE + '/orders/to_dispatch', { method: 'GET' });
  const lr = ph.postados.filter((m) => m.tipo === 'lista_pedidos').at(-1);
  verificar('lista real to_dispatch: pedido reconhecido com código e marca (restaurantSlug)', lr?.itens?.length === 1 && lr.itens[0].id === UUID && lr.itens[0].codigo === '905032' && lr.itens[0].marca === 'hiperchefpizza', lr);
  verificar('lista real: pagamento e item (que têm uuid) NÃO viram candidato; nada de cliente', !JSON.stringify(lr).includes('88888888') && !JSON.stringify(lr).includes('99999999') && !SENSIVEIS.some((v) => JSON.stringify(lr).includes(v)));
  const mp = ph.postados.find((m) => m.tipo === 'modelo_detalhe')?.modelo;
  verificar('modelo PADRÃO montado da conta do painel, sem abrir pedido', mp?.url === BASE + '/orders/{id}.json' && mp.padrao === true && mp.campo === 'uuid', mp);
  // Consulta sem nenhum detalhe aberto
  ph.respostas.set(BASE + '/orders/' + UUID2 + '.json', { status: 200, texto: detalheHtml(UUID2) });
  ph.chamadas.length = 0;
  await ph.extensaoPede([{ id: UUID2 }]);
  verificar('consulta sai no endereço real <uuid>.json sem ninguém abrir pedido', ph.chamadas.length === 1 && ph.chamadas[0].url === BASE + '/orders/' + UUID2 + '.json' && ph.chamadas[0].opcoes.method === 'GET');
  verificar('pedido consultado chega completo', ph.postados.some((m) => m.payload?.id === UUID2 && m.payload._origemCaptura === 'consulta'));

  // Detalhe real aberto: aprende o modelo com ".json"; diagnóstico mascarado
  const ph2 = criarPageHook();
  ph2.respostas.set(BASE + '/orders/' + UUID + '.json', { status: 200, texto: detalheHtml(UUID) });
  await ph2.painelPede(BASE + '/orders/' + UUID + '.json', { method: 'GET' });
  ph2.respostas.set(BASE + '/orders/' + UUID2 + '.json', { status: 200, texto: detalheHtml(UUID2) });
  ph2.chamadas.length = 0;
  await ph2.extensaoPede([{ id: UUID2 }]);
  verificar('detalhe real <uuid>.json ensina o modelo (id dentro do segmento)', ph2.chamadas[0]?.url === BASE + '/orders/' + UUID2 + '.json', ph2.chamadas.map((c) => c.url));
  ph2.rodarTimers();
  const rotas = ph2.postados.filter((m) => m.tipo === 'sinal_painel').at(-1)?.estado?.rotas ?? [];
  verificar('diagnóstico mascara o uuid dentro do segmento (orders/:id.json)', rotas.some((r) => r.rota === '/panel/franchises/contaficticia/orders/:id.json') && !JSON.stringify(rotas).includes(UUID) && !JSON.stringify(rotas).includes(UUID2), rotas.map((r) => r.rota));
}

// ---------------------------------------------- lista por HTML simples e WebSocket
{
  const ph = criarPageHook();
  const ruido = `<img src="/img/${'44444444-4444-4444-8444-444444444444'}.png"><div data-customer-id="55555555-5555-4555-8555-555555555555"></div><a href="/clientes/66666666-6666-4666-8666-666666666666">x</a><div data-id="77777777-7777-4777-8777-777777777777"></div>`;
  ph.respostas.set('https://painel.menuintegrado.com.br/outros', { status: 200, texto: ruido });
  const antesRuido = ph.postados.filter((m) => m.tipo === 'lista_pedidos').length;
  await ph.painelPede('https://painel.menuintegrado.com.br/outros', { method: 'GET' });
  verificar('HTML: UUID em imagem, cliente, link de cliente ou data-id genérico NÃO vira candidato', ph.postados.filter((m) => m.tipo === 'lista_pedidos').length === antesRuido);
  const frag = `<div class="card status-producing" data-order-uuid="${UUID}"><a href="/orders/${UUID}" data-id="${UUID}">#537420 Fulano de Tal 19:05</a><span>Rua das Flores</span></div><div class="card"><a href="/orders/${UUID2}">#537421</a></div>`;
  ph.respostas.set('https://painel.menuintegrado.com.br/orders/cards', { status: 200, texto: frag });
  await ph.painelPede('https://painel.menuintegrado.com.br/orders/cards', { method: 'GET' });
  const lh = ph.postados.filter((m) => m.tipo === 'lista_pedidos').at(-1);
  verificar('fragmento HTML: ids de pedido achados nos atributos, marcados incertos', lh?.itens?.length === 2 && lh.itens.every((i) => i.incerto === true) && lh.itens[0].id === UUID, lh);
  verificar('fragmento HTML: nenhum texto do card sai (nome, endereço)', !SENSIVEIS.some((v) => JSON.stringify(lh).includes(v)));
  ph.respostas.set('https://painel.menuintegrado.com.br/orders/cards', { status: 200, texto: frag.replace('status-producing', 'status-dispatched') });
  await ph.painelPede('https://painel.menuintegrado.com.br/orders/cards', { method: 'GET' });
  const lh2 = ph.postados.filter((m) => m.tipo === 'lista_pedidos').at(-1);
  verificar('fragmento HTML: card que muda de status muda a assinatura; o outro não', lh2.itens[0].assinatura !== lh.itens[0].assinatura && lh2.itens[1].assinatura === lh.itens[1].assinatura);
  const mesmaHora = frag.replace('19:05', '19:06');
  ph.respostas.set('https://painel.menuintegrado.com.br/orders/cards', { status: 200, texto: mesmaHora });
  await ph.painelPede('https://painel.menuintegrado.com.br/orders/cards', { method: 'GET' });
  const lh3 = ph.postados.filter((m) => m.tipo === 'lista_pedidos').at(-1);
  verificar('fragmento HTML: só o relógio mudando não muda a assinatura', lh3.itens[0].assinatura === lh.itens[0].assinatura);

  // Push (formato tipo Pusher: data é JSON dentro de string)
  const ws = ph.novoWs('wss://ws-sa1.pusher.com/app/chave123?protocol=7');
  await ph.wsRecebe(ws, JSON.stringify({ event: 'order.updated', channel: 'private-loja', data: JSON.stringify({ order: { uuid: UUID2, code: '537421', status: 'DISPATCHED', customer: { name: 'Fulano de Tal' } } }) }));
  const lw = ph.postados.filter((m) => m.tipo === 'lista_pedidos').at(-1);
  verificar('WebSocket: pedido em mensagem de push vira item da lista (id e código, sem cliente)', lw?.itens?.[0]?.id === UUID2 && lw.itens[0].codigo === '537421' && !JSON.stringify(lw).includes('Fulano'), lw);
  await ph.wsRecebe(ws, JSON.stringify({ event: 'order.html', data: JSON.stringify({ html: frag }) }));
  const lw2 = ph.postados.filter((m) => m.tipo === 'lista_pedidos').at(-1);
  verificar('WebSocket: HTML dentro da mensagem também é lido', lw2?.itens?.length === 2 && lw2.itens[0].incerto === true);
  // ActionCable do MI (www.menuintegrado.com.br/cable)
  const cable = ph.novoWs('wss://www.menuintegrado.com.br/cable');
  await ph.wsRecebe(cable, JSON.stringify({ type: 'ping', message: 1795230000 }));
  const antesCable = ph.postados.filter((m) => m.tipo === 'lista_pedidos').length;
  await ph.wsRecebe(cable, JSON.stringify({ identifier: JSON.stringify({ channel: 'OrdersChannel', franchise: 'contaficticia' }), message: { action: 'updated', order_uuid: UUID, customer_uuid: '11111111-1111-4111-8111-111111111111' } }));
  const lc = ph.postados.filter((m) => m.tipo === 'lista_pedidos').at(-1);
  verificar('ActionCable do MI: aviso com order_uuid vira candidato; customer_uuid não', ph.postados.filter((m) => m.tipo === 'lista_pedidos').length === antesCable + 1 && lc.itens.length === 1 && lc.itens[0].id === UUID && lc.itens[0].incerto === true, lc);
  const outroWs = ph.novoWs('wss://ws.outro.com/socket');
  const antesOutro = ph.postados.filter((m) => m.tipo === 'lista_pedidos').length;
  await ph.wsRecebe(outroWs, JSON.stringify({ message: { order_uuid: UUID2 } }));
  verificar('aviso só com order_uuid vindo de WebSocket de outro domínio é ignorado', ph.postados.filter((m) => m.tipo === 'lista_pedidos').length === antesOutro);
  ph.rodarTimers();
  const rotasWs = ph.postados.filter((m) => m.tipo === 'sinal_painel').at(-1)?.estado?.rotas ?? [];
  const rw = rotasWs.find((r) => r.rota.startsWith('ws:ws-sa1.pusher.com/app/:id'));
  verificar('ActionCable: diagnóstico leva o nome do canal, sem o restante do identifier', rotasWs.some((r) => r.rota === 'ws:www.menuintegrado.com.br/cable#OrdersChannel') && !JSON.stringify(rotasWs).includes('contaficticia'), rotasWs.map((r) => r.rota));
  verificar('WebSocket: estrutura entra no diagnóstico com o evento, sem chave/valores', rw && rw.rota.includes('#order.updated') && rw.forma.includes('order:{uuid:str,code:str,status:str,customer:{name:str}}')
    && !JSON.stringify(rotasWs).includes('chave123') && !SENSIVEIS.some((v) => JSON.stringify(rotasWs).includes(v)), rotasWs.map((r) => r.rota));
}

// ------------------------------------------------------------------ background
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

{
  const T0 = Date.parse('2026-11-20T22:10:00.000Z');
  const bg = criarBackground(T0);
  await esperar();
  verificar('alarme da consulta criado (1 min)', bg.alarmes.get('verys_mi_consulta')?.periodInMinutes === 1);
  await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7);
  bg.dados.verys_mi_config = { ingestUrl: 'https://exemplo.invalido/ingest', token: 't' };

  await bg.msg({ type: 'lista_pedidos', itens: [{ id: UUID, codigo: '537420', marca: 'hiperchefpizza', assinatura: 'a1', criadoEm: '2026-11-20T22:00:00.000Z' }] });
  await bg.rodada();
  verificar('sem modelo aprendido: consulta ainda é pedida (página pode ter o modelo em memória)', bg.abasMsgs.length === 1 && bg.abasMsgs[0].msg.pedidos[0].id === UUID);
  verificar('pedido vai para a aba logada', bg.abasMsgs[0]?.aba === 7);

  await bg.msg({ type: 'modelo_detalhe', modelo: { url: 'https://api.menuintegrado.com.br/orders/{id}/details', campo: 'uuid' } });
  await bg.msg({ type: 'modelo_detalhe', modelo: { url: 'https://evil.example.com/{id}', campo: 'uuid' } });
  verificar('modelo de outro domínio é ignorado', bg.dados.verys_mi_sync.modelo?.url === 'https://api.menuintegrado.com.br/orders/{id}/details');

  // Consulta voltou com o pedido completo.
  await bg.msg({ type: 'pedido_observado', payload: { id: UUID, displayId: '537420', createdAt: '2026-11-20T22:00:00.000Z', merchant: { name: 'hiperchefpizza' }, customer: {}, statusHistory: [{ status: 'Recebido' }], _origemCaptura: 'consulta' } });
  await bg.msg({ type: 'detalhe_resultado', id: UUID, status: 200, reconhecido: true });
  await esperar();
  verificar('pedido consultado enviado ao VERYS', bg.enviados.some((e) => e.id === UUID));
  bg.abasMsgs.length = 0;
  bg.avancar(1); await bg.rodada();
  verificar('pedido atualizado não é consultado de novo antes de 4 min', bg.abasMsgs.length === 0);
  bg.avancar(3); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  verificar('em andamento: nova consulta após 4 min (motoboy/pagamento)', bg.abasMsgs.length === 1);

  // Mudou na lista → consulta já (mesmo antes dos 4 min).
  await bg.msg({ type: 'pedido_observado', payload: { id: UUID, createdAt: '2026-11-20T22:00:00.000Z', merchant: { name: 'hiperchefpizza' }, customer: {}, statusHistory: [] } });
  bg.abasMsgs.length = 0;
  bg.avancar(1.5);
  await bg.msg({ type: 'lista_pedidos', itens: [{ id: UUID, assinatura: 'a2' }] });
  await bg.rodada();
  verificar('mudou na lista: consulta na rodada seguinte', bg.abasMsgs.length === 1);

  // Entregue → para.
  await bg.msg({ type: 'pedido_observado', payload: { id: UUID, createdAt: '2026-11-20T22:00:00.000Z', merchant: { name: 'hiperchefpizza' }, customer: {}, statusHistory: [{ status: 'Entregue' }] } });
  bg.abasMsgs.length = 0; bg.avancar(10); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  verificar('entregue: não consulta mais', bg.abasMsgs.length === 0);

  // Muitos pedidos novos → no máximo 6 por rodada.
  const muitos = Array.from({ length: 15 }, (_, i) => ({ id: `pedido-novo-${String(i).padStart(4, '0')}`, assinatura: 'x', criadoEm: new Date(bg.agora()).toISOString() }));
  await bg.msg({ type: 'lista_pedidos', itens: muitos });
  bg.abasMsgs.length = 0; await bg.rodada();
  verificar('no máximo 6 consultas por rodada', bg.abasMsgs.length === 1 && bg.abasMsgs[0].msg.pedidos.length === 6, bg.abasMsgs[0]?.msg.pedidos.length);

  // Limite global: rodadas extras no mesmo minuto não passam de 6 no total.
  await bg.rodada(); await bg.rodada(); await bg.rodada();
  const noMinuto = bg.abasMsgs.reduce((s, x) => s + x.msg.pedidos.length, 0);
  verificar('limite global: 4 rodadas no mesmo minuto = no máximo 6 consultas', noMinuto === 6, noMinuto);
  bg.avancar(1.01); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7);
  bg.abasMsgs.length = 0; await bg.rodada();
  verificar('limite global: no minuto seguinte libera de novo (até 6)', bg.abasMsgs.reduce((s, x) => s + x.msg.pedidos.length, 0) === 6);

  // Ritmo: alarme 3 s antes de o lote sair da janela → rodada reagendada (não perdida).
  bg.avancar(0.95); bg.timeouts = []; bg.abasMsgs.length = 0; await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  const reag = (bg.timeouts || []).find((ms) => ms > 3000 && ms <= 30500);
  verificar('lote anterior a 57 s: rodada reagendada para quando a vaga abre (~3,5 s), sem passar de 6/60 s', bg.abasMsgs.length === 0 && reag !== undefined && reag <= 5000, bg.timeouts);
  bg.avancar(0.06);

  // Sessão inválida → pausa 10 min.
  await bg.msg({ type: 'detalhe_resultado', id: 'pedido-novo-0000', status: 401, reconhecido: false, motivo: 'http_401' });
  bg.abasMsgs.length = 0; bg.avancar(2); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  verificar('401: consultas pausadas', bg.abasMsgs.length === 0 && bg.dados.verys_mi_sync.pausaMotivo === 'sessao_mi');
  bg.avancar(9); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  verificar('após a pausa de 10 min, volta a consultar', bg.abasMsgs.length === 1);

  // Aba na tela de login não recebe consulta.
  bg.abasMsgs.length = 0; bg.avancar(5);
  await bg.msg({ type: 'painel_presente', paginaLogin: true }, 7);
  await bg.rodada();
  verificar('aba no login: nenhuma consulta', bg.abasMsgs.length === 0);

  // Modelo padrão não substitui modelo aprendido de detalhe real.
  await bg.msg({ type: 'modelo_detalhe', modelo: { url: 'https://painel.menuintegrado.com.br/panel/franchises/x/orders/{id}.json', campo: 'uuid', padrao: true } });
  verificar('modelo padrão não substitui o aprendido de detalhe real', bg.dados.verys_mi_sync.modelo.url === 'https://api.menuintegrado.com.br/orders/{id}/details');
  // Id incerto (achado em HTML/push) que não é pedido: 1 consulta e descarta.
  for (const it of muitos) await bg.msg({ type: 'pedido_observado', payload: { id: it.id, createdAt: it.criadoEm, merchant: { name: 'x' }, customer: {}, statusHistory: [{ status: 'Entregue' }] } });
  bg.avancar(1);
  await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7);
  await bg.msg({ type: 'lista_pedidos', itens: [{ id: 'dddddddd-1111-4222-8333-444455556666', assinatura: 'h1', incerto: true }] });
  bg.abasMsgs.length = 0; bg.avancar(10); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  const pediuIncerto = bg.abasMsgs.some((x) => x.msg.pedidos.some((p) => p.id === 'dddddddd-1111-4222-8333-444455556666'));
  await bg.msg({ type: 'detalhe_resultado', id: 'dddddddd-1111-4222-8333-444455556666', status: 404, reconhecido: false, motivo: 'http_404' });
  await bg.msg({ type: 'lista_pedidos', itens: [{ id: 'dddddddd-1111-4222-8333-444455556666', assinatura: 'h2', incerto: true }] });
  bg.abasMsgs.length = 0; bg.avancar(30); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  const repetiu = bg.abasMsgs.some((x) => x.msg.pedidos.some((p) => p.id === 'dddddddd-1111-4222-8333-444455556666'));
  verificar('id incerto: consultado 1 vez; sem pedido (404) é descartado e não volta', pediuIncerto && !repetiu && bg.dados.verys_mi_sync.pedidos['dddddddd-1111-4222-8333-444455556666'].descartado === true);

  // Queda de conexão: pausa curta, sem penalizar o pedido.
  await bg.msg({ type: 'lista_pedidos', itens: [{ id: 'eeeeeeee-1111-4222-8333-444455556666', assinatura: 'q1', criadoEm: new Date(bg.agora()).toISOString() }] });
  await bg.msg({ type: 'detalhe_resultado', id: 'eeeeeeee-1111-4222-8333-444455556666', status: 0, reconhecido: false, motivo: 'erro_rede' });
  const pq = bg.dados.verys_mi_sync;
  verificar('sem conexão: pausa de 1 min e o pedido não acumula falha', pq.pausaMotivo === 'sem_conexao' && (pq.pedidos['eeeeeeee-1111-4222-8333-444455556666'].falhas || 0) === 0);
  bg.abasMsgs.length = 0; bg.avancar(1.1); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  verificar('conexão de volta: consulta o pedido na rodada seguinte', bg.abasMsgs.some((x) => x.msg.pedidos.some((p) => p.id === 'eeeeeeee-1111-4222-8333-444455556666')));

  // Recuperação pedida pelo VERYS: pedido antigo (fora das janelas), nunca visto.
  const VELHO = 'ffffffff-1111-4222-8333-444455556666';
  bg.dados.verys_mi_config = { ingestUrl: 'https://exemplo.invalido/ingest', token: 't' };
  await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7);
  bg.respostaSinal = { ok: true, situacao: { comprovada: false, lojas: [] }, paraConferir: [{ id: VELHO, marca: 'hiperchefpizza' }, { id: 'nao valido' }] };
  await bg.sinal();
  bg.abasMsgs.length = 0; await bg.rodada();
  verificar('VERYS pede conferir pedido antigo: consultado mesmo fora da janela de 12 h', bg.abasMsgs.some((x) => x.msg.pedidos.some((p) => p.id === VELHO)));
  verificar('id inválido na lista do VERYS é ignorado', !bg.dados.verys_mi_sync.pedidos['nao valido']);
  await bg.msg({ type: 'pedido_observado', payload: { id: VELHO, createdAt: '2026-11-18T22:00:00.000Z', merchant: { name: 'hiperchefpizza' }, customer: {}, statusHistory: [{ status: 'Entregue' }] } });
  await bg.sinal();
  bg.abasMsgs.length = 0; bg.avancar(5); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  verificar('depois de conferido (entregue), não repete mesmo se o VERYS ainda listar por alguns minutos', !bg.abasMsgs.some((x) => x.msg.pedidos.some((p) => p.id === VELHO)));

  // Lista completa do VERYS: o que saiu dela já foi sincronizado (por outro computador) — não re-consulta.
  const P1 = 'e1e1e1e1-1111-4222-8333-444455556666', P2 = 'e2e2e2e2-1111-4222-8333-444455556666';
  bg.respostaSinal = { ok: true, situacao: { comprovada: false, lojas: [] }, paraConferir: [{ id: P1 }, { id: P2 }] };
  await bg.sinal();
  bg.respostaSinal = { ok: true, situacao: { comprovada: false, lojas: [] }, paraConferir: [{ id: P2 }] };
  await bg.sinal();
  bg.abasMsgs.length = 0; bg.avancar(2); await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada();
  const pedidosRodada = bg.abasMsgs.flatMap((x) => x.msg.pedidos.map((p) => p.id));
  verificar('pedido que saiu da lista do VERYS não é re-consultado; o que continua, é', !pedidosRodada.includes(P1) && pedidosRodada.includes(P2), pedidosRodada);
  bg.respostaSinal = { ok: true, situacao: { comprovada: true, lojas: [] }, paraConferir: [] };
  await bg.sinal();
  verificar('lista vazia do VERYS limpa a conferência', !bg.dados.verys_mi_sync.pedidos[P2]?.conferirEm);

  // Consultor único (v1.8.3).
  const R = (extra) => ({ ok: true, situacao: { comprovada: false, lojas: [] }, ...extra });
  const novoPedido = async (id) => { await bg.msg({ type: 'lista_pedidos', itens: [{ id, assinatura: 'z' + bg.agora(), criadoEm: new Date(bg.agora()).toISOString() }] }); };
  const consultou = async () => { bg.abasMsgs.length = 0; await bg.msg({ type: 'painel_presente', paginaLogin: false }, 7); await bg.rodada(); return bg.abasMsgs.length > 0; };

  bg.autoAutorizar = false;
  bg.dados.verys_mi_sync = { ...bg.dados.verys_mi_sync, consultor: undefined, consultorAte: null, consultarApos: null };
  bg.avancar(1.1); await novoPedido('c0000000-1111-4222-8333-444455556666');
  verificar('nunca autorizado pelo VERYS: não consulta', !(await consultou()));
  verificar('popup: aguardando confirmação do VERYS (não "outro computador")', (await bg.msg({ type: 'obter_stats' })).consulta.situacaoConsultor === 'aguardando_confirmacao');

  bg.respostaSinal = R({ consultor: false, agentesAtivos: 2 }); await bg.sinal();
  bg.avancar(1.1); await novoPedido('c0000001-1111-4222-8333-444455556666');
  verificar('2 agentes, VERYS diz "não é você": não consulta', !(await consultou()));

  bg.respostaSinal = R({ consultor: true, agentesAtivos: 2 }); await bg.sinal();
  verificar('2 agentes, VERYS confirma "é você": consulta', await consultou());

  // Já consultor: aguardarMs (outro computador vivo) NÃO interrompe.
  bg.respostaSinal = R({ consultor: true, agentesAtivos: 2, aguardarMs: 150000 }); await bg.sinal();
  bg.avancar(1.1); await novoPedido('c0000009-1111-4222-8333-444455556666');
  verificar('já consultor: a espera informada não interrompe quem já consultava', await consultou());
  bg.respostaSinal = R({ consultor: true, agentesAtivos: 2 }); await bg.sinal();

  // Perde contato com o VERYS (respostas sem decisão): para ANTES dos 4 min do VERYS.
  bg.respostaSinal = R({}); await bg.sinal();
  bg.avancar(3); await novoPedido('c0000002-1111-4222-8333-444455556666');
  verificar('sem nova confirmação, aos 3 min ainda consulta', await consultou());
  bg.avancar(0.6); await novoPedido('c0000003-1111-4222-8333-444455556666');
  verificar('sem confirmação há 3,6 min (antes dos 4 min em que o VERYS passa a vez): para de consultar', !(await consultou()));

  // Volta a ser confirmado (retomada também funciona no sentido inverso).
  bg.respostaSinal = R({ consultor: true, agentesAtivos: 2 }); await bg.sinal();
  verificar('confirmado de novo: volta a consultar', await consultou());

  // PASSA a ser consultor com o outro ainda vivo: espera a confirmação do outro expirar.
  bg.respostaSinal = R({ consultor: false, agentesAtivos: 2 }); await bg.sinal();
  bg.respostaSinal = R({ consultor: true, agentesAtivos: 2, aguardarMs: 150000 }); await bg.sinal();
  bg.avancar(1.1); await novoPedido('c0000010-1111-4222-8333-444455556666');
  verificar('passou a consultor: não consulta durante a espera (troca sem sobreposição)', !(await consultou()));
  bg.respostaSinal = R({ consultor: true, agentesAtivos: 2, aguardarMs: 30000 }); await bg.sinal();
  bg.avancar(1.5); await novoPedido('c0000011-1111-4222-8333-444455556666');
  verificar('passada a espera (2,6 min), consulta', await consultou());

  // Sozinho também: autorização expirada = aguarda nova confirmação.
  bg.respostaSinal = R({ consultor: true, agentesAtivos: 1 }); await bg.sinal();
  bg.falharSinal = true; await bg.sinal(); await bg.sinal();
  bg.avancar(3.4); await novoPedido('c0000004-1111-4222-8333-444455556666');
  verificar('sozinho, VERYS fora do ar: consulta enquanto a autorização vale (3,4 min)', await consultou());
  bg.avancar(0.2); await novoPedido('c0000005-1111-4222-8333-444455556666');
  verificar('sozinho, VERYS fora do ar: autorização expirada (3,6 min) → para de consultar', !(await consultou()));
  bg.avancar(40); await novoPedido('c0000006-1111-4222-8333-444455556666');
  verificar('sozinho, VERYS fora do ar por 40 min: continua sem consultar', !(await consultou()));
  bg.falharSinal = false;
  bg.respostaSinal = R({ consultor: true, agentesAtivos: 1 }); await bg.sinal();
  verificar('VERYS de volta e confirma: volta a consultar', await consultou());

  // VERYS antigo (resposta sem `consultor`): não renova; expira e para.
  bg.respostaSinal = R({}); await bg.sinal();
  bg.avancar(3.6); await novoPedido('c0000007-1111-4222-8333-444455556666');
  verificar('VERYS sem decisão de consultor: não consulta depois que a autorização expira', !(await consultou()));

  // Autorização conta do ENVIO do sinal: resposta que demora 50 s encurta a validade.
  bg.atrasoRespostaMs = 50000;
  const envio = bg.agora();
  bg.respostaSinal = R({ consultor: true, agentesAtivos: 1 }); await bg.sinal();
  bg.atrasoRespostaMs = 0;
  verificar('autorização vale 3,5 min a partir do envio (não da chegada da resposta)', Date.parse(bg.dados.verys_mi_sync.consultorAte) === envio + 3.5 * 60000, bg.dados.verys_mi_sync.consultorAte);

  // Resumo para o popup.
  const stats = await bg.msg({ type: 'obter_stats' });
  verificar('popup recebe o resumo da consulta automática', stats.consulta && stats.consulta.modeloAprendido === true && typeof stats.consulta.consultasOk30min === 'number', stats.consulta);
  verificar('storage da consulta sem dado de cliente', !SENSIVEIS.some((v) => JSON.stringify(bg.dados.verys_mi_sync).includes(v)));
}

// ------------------------------------------------------------------ popup
{
  const ctx = { Date, JSON, Array, Object, String, Set };
  vm.createContext(ctx);
  vm.runInContext(POPUP + '\nthis.dp = descreverConexaoPainel; this.ds = descreverSincronizacao;', ctx, { filename: 'popup.js' });
  const agora = Date.parse('2026-11-20T23:00:00.000Z');
  const em = (min) => new Date(agora - min * 60000).toISOString();
  const painelOk = { abasAbertas: 2, paginaLogin: false, ultimaRespostaOkEm: em(1), ultimaFalhaSessaoEm: null };
  const sinal = (lojas, comprovada) => ({ em: em(1), ok: true, situacao: { comprovada, lojas } });

  const caso1 = sinal([{ loja: 'Pizza', motivo: 'pedidos_sem_atualizacao' }], false);
  const p1 = ctx.dp(painelOk, caso1, agora); const s1 = ctx.ds(caso1, agora, null);
  verificar('popup: painel conectado E pedidos NÃO sincronizados (caso real de 20/11)', p1.conectado === true && s1.comprovada === false
    && s1.detalhes.some((d) => d.includes('sem atualização há mais de 20 min')), { p1, s1 });

  const caso2 = sinal([{ loja: 'Pizza', motivo: 'sessao_mi_invalida' }], false);
  const p2 = ctx.dp({ ...painelOk }, caso2, agora); const s2 = ctx.ds(caso2, agora, null);
  verificar('popup: sessão inválida = painel NÃO conectado e pedidos não comprováveis', p2.conectado === false && s2.comprovada === false
    && s2.detalhes[0].includes('não dá para comprovar'), { p2, s2 });

  const caso3 = sinal([{ loja: 'Pizza', motivo: null }], true);
  const s3 = ctx.ds(caso3, agora, { modeloAprendido: true, consultasOk30min: 12, consultasFalha30min: 0, ultimaConsultaOkEm: em(1), pedidosAguardandoDetalhe: 0 });
  verificar('popup: tudo certo = os dois verdes, com a consulta automática descrita', ctx.dp(painelOk, caso3, agora).conectado && s3.comprovada && s3.detalhes[0].includes('12 ok'), s3);

  const s4 = ctx.ds(caso1, agora, { pausadaAte: em(-5), pausaMotivo: 'sessao_mi' });
  verificar('popup: pausa da consulta aparece', s4.detalhes.some((d) => d.includes('pausada')), s4);
  verificar('popup: sem aba = painel NÃO conectado', ctx.dp({ abasAbertas: 0 }, caso3, agora).conectado === false);
}

if (falhou) { console.log('\n=== TESTE FALHOU ==='); process.exitCode = 1; } else console.log('\n=== SINCRONIZAÇÃO AUTOMÁTICA: TODOS OS CASOS CONFIRMADOS ===');
