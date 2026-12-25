// Confiabilidade do envio e do controle (v1.11.0): background.js e page-hook.js
// REAIS em vm.Context, com MI/VERYS e dados sintéticos. Cobre fila de envio
// (concorrência, ordem, queda de rede, encerramento do service worker, chave),
// controle de 100/300/500/1.000 pedidos, dois computadores e consulta travada.
// Rodar: node tests/confiabilidade.test.mjs   (PASTA=<extensão> testa outra versão)
import vm from 'node:vm';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const PASTA = process.env.PASTA || join(dirname(fileURLToPath(import.meta.url)), '..');
const BACKGROUND = fs.readFileSync(join(PASTA, 'background.js'), 'utf-8');
const PAGE_HOOK = fs.readFileSync(join(PASTA, 'page-hook.js'), 'utf-8');

let ok = 0; let falhas = 0;
const verificar = (nome, cond, det) => { if (cond) { ok += 1; console.log('OK:', nome); } else { falhas += 1; console.error('FALHA:', nome, det === undefined ? '' : JSON.stringify(det)); } };
const tique = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const uuid = (n, p = 'aaaaaaaa') => `${p}-1111-4111-8111-${String(n).padStart(12, '0')}`;
const T0 = Date.parse('2026-12-26T00:00:00.000Z');

// Um computador: storage próprio, que sobrevive a "matar" o service worker.
function computador({ relogio, servidor, dados = {} }) {
  const pc = { dados, abasMsgs: [], geracao: 0, timeouts: [] };
  pc.iniciar = () => {
    const g = ++pc.geracao; // código de gerações antigas não grava nem recebe mais nada
    const vivo = () => g === pc.geracao;
    class D extends Date { constructor(...a) { super(...(a.length ? a : [relogio.t])); } static now() { return relogio.t; } }
    const alarmes = new Map();
    const chrome = {
      storage: { local: {
        // leitura/gravação assíncronas de verdade: expõem corridas
        get: async (k) => { await new Promise((r) => setImmediate(r)); if (!vivo()) return new Promise(() => {}); const r = {}; for (const x of [].concat(k)) if (x in dados) r[x] = structuredClone(dados[x]); return r; },
        set: async (p) => { const c = structuredClone(p); await new Promise((r) => setImmediate(r)); if (!vivo()) return new Promise(() => {}); Object.assign(dados, c); },
      } },
      alarms: { get: async (n) => alarmes.get(n), create: (n, o) => alarmes.set(n, o), onAlarm: { addListener: (f) => { pc.onAlarm = f; } } },
      runtime: { onMessage: { addListener: (f) => { pc.onMessage = f; } }, getManifest: () => ({ version: 'teste' }) },
      tabs: { sendMessage: async (aba, msg) => { pc.abasMsgs.push(msg); return { aceito: true }; } },
    };
    const sb = { chrome, console: { log() {}, warn() {}, error() {} }, crypto: globalThis.crypto, setImmediate, Response, URL, Date: D, clearTimeout: () => {},
      setTimeout: (fn, ms) => { pc.timeouts.push({ fn, ms }); return pc.timeouts.length; }, AbortController,
      fetch: (url, o) => { if (!vivo()) return new Promise(() => {}); return servidor(JSON.parse(o.body), pc, o).then((r) => (vivo() ? r : new Promise(() => {}))); } };
    vm.createContext(sb); vm.runInContext(BACKGROUND, sb, { filename: 'background.js' });
  };
  pc.matar = () => { pc.geracao += 1; };
  pc.msg = (m, aba = 7) => new Promise((r) => pc.onMessage(m, { tab: { id: aba } }, r));
  pc.alarme = async (n) => { pc.onAlarm({ name: n }); await tique(); };
  pc.pendentes = () => Object.keys(dados.verys_mi_pendentes || {}).length;
  dados.verys_mi_config ??= { ingestUrl: 'https://exemplo.invalido/ingest-mi-order', token: 'tok-secreto' };
  pc.iniciar();
  return pc;
}
const resposta = (status, corpo) => new Response(JSON.stringify(corpo), { status });
const pedido = (id, extra = {}) => ({ id, displayId: String(100000 + Number(id.slice(-6))), createdAt: new Date(T0 - 600000).toISOString(), merchant: { name: 'loja-ficticia' }, customer: { name: 'X' }, total: { orderAmount: 50, discount: 0 }, ...extra });
const observar = (pc, p) => pc.msg({ type: 'pedido_observado', payload: p });

// VERYS fictício: idempotente por uuid; "última captura vence" nos valores.
function verys({ atraso = async () => {} } = {}) {
  const s = { fora: false, status: null, pedidos: new Map(), recebidos: 0, criacoes: 0, emVoo: 0, maxEmVoo: 0, recusar: new Set() };
  s.servidor = async (b, pc) => {
    if (b.tipo === 'sinal_captura') { if (s.fora) throw new TypeError('Failed to fetch'); return resposta(200, s.respostaSinal ? s.respostaSinal(b, pc) : { ok: true }); }
    s.emVoo += 1; s.maxEmVoo = Math.max(s.maxEmVoo, s.emVoo);
    try {
      s.recebidos += 1;
      await atraso(b);
      if (s.fora) throw new TypeError('Failed to fetch');
      if (s.status) return resposta(s.status, { error: 'x' });
      if (s.recusar.has(b.id)) return resposta(422, { ok: false, avisos: ['x'] });
      if (!s.pedidos.has(b.id)) s.criacoes += 1;
      s.pedidos.set(b.id, structuredClone(b));
      return resposta(200, { ok: true });
    } finally { s.emVoo -= 1; }
  };
  return s;
}

{ // 1. Muitos pedidos falhando AO MESMO TEMPO
  const relogio = { t: T0 }; const v = verys(); v.fora = true;
  const pc = computador({ relogio, servidor: v.servidor }); await tique();
  await Promise.all(Array.from({ length: 50 }, (_, i) => observar(pc, pedido(uuid(i)))));
  verificar('VERYS fora: 50 pedidos simultâneos ficam TODOS na fila', pc.pendentes() === 50, pc.pendentes());
  verificar('contador de falhas não perde contagem', pc.dados.verys_mi_stats?.falhas === 50, pc.dados.verys_mi_stats);
  v.fora = false; relogio.t += 5 * 60000;
  await pc.alarme('verys_mi_retry_pendentes'); await tique(800);
  verificar('VERYS voltou: os 50 chegam, cada um criado uma vez, fila zerada', v.pedidos.size === 50 && v.criacoes === 50 && pc.pendentes() === 0, { p: v.pedidos.size, c: v.criacoes, f: pc.pendentes() });
}
{ // 2. Reenvio antigo não pode vencer o pedido alterado
  const relogio = { t: T0 }; const v = verys(); v.fora = true;
  const pc = computador({ relogio, servidor: v.servidor }); await tique();
  const id = uuid(1);
  await observar(pc, pedido(id, { total: { orderAmount: 50, discount: 0 } }));
  v.fora = false; let soltar; const trava = new Promise((r) => { soltar = r; }); let primeira = true;
  const original = v.servidor; // a retentativa (valor antigo) demora; no meio chega o pedido alterado
  const lento = async (b, p, o) => { if (b.id === id && primeira) { primeira = false; await trava; } return original(b, p, o); };
  const pc2 = computador({ relogio, servidor: lento, dados: pc.dados }); await tique(); // iniciar já reenvia a pendência
  const nova = observar(pc2, pedido(id, { total: { orderAmount: 40, discount: 10 } }));
  await tique(); soltar(); await nova; await tique(200);
  verificar('pedido alterado durante o reenvio: o VERYS termina com o valor NOVO', v.pedidos.get(id)?.total.orderAmount === 40, v.pedidos.get(id)?.total);
  verificar('e a fila fica vazia', pc2.pendentes() === 0, pc2.pendentes());
}
{ // 3. Falha da versão nova + sucesso da antiga não some com a nova
  const relogio = { t: T0 }; const v = verys(); const id = uuid(2);
  let soltar; const trava = new Promise((r) => { soltar = r; });
  const s = async (b, p, o) => { if (b.tipo !== 'sinal_captura' && b.total.orderAmount === 50) await trava; if (b.tipo !== 'sinal_captura' && b.total.orderAmount === 40 && !s.liberado) throw new TypeError('Failed to fetch'); return v.servidor(b, p, o); };
  const pc = computador({ relogio, servidor: s }); await tique();
  const a = observar(pc, pedido(id)); await tique();
  const b = observar(pc, pedido(id, { total: { orderAmount: 40, discount: 10 } })); await tique();
  soltar(); await Promise.all([a, b]); await tique();
  verificar('sucesso da versão antiga NÃO remove a nova da fila', pc.dados.verys_mi_pendentes?.[id]?.payload.total.orderAmount === 40, pc.dados.verys_mi_pendentes);
  s.liberado = true; relogio.t += 5 * 60000; await pc.alarme('verys_mi_retry_pendentes'); await tique(100);
  verificar('na volta da rede o valor novo chega', v.pedidos.get(id)?.total.orderAmount === 40 && pc.pendentes() === 0);
}
{ // 4. Computador/Chrome encerrado no meio do envio
  const relogio = { t: T0 }; const v = verys(); let presa = true;
  const s = async (b, p, o) => { if (b.tipo !== 'sinal_captura' && presa) return new Promise(() => {}); return v.servidor(b, p, o); };
  const pc = computador({ relogio, servidor: s }); await tique();
  observar(pc, pedido(uuid(3))); observar(pc, pedido(uuid(4))); await tique();
  pc.matar(); presa = false; relogio.t += 60000; pc.iniciar(); await tique(200);
  verificar('encerrado durante o envio: ao religar os 2 pedidos chegam', v.pedidos.size === 2 && pc.pendentes() === 0, { p: v.pedidos.size, f: pc.pendentes() });
}
{ // 5. Sem configuração/chave inválida
  const relogio = { t: T0 }; const v = verys(); const dados = { verys_mi_config: {} };
  const pc = computador({ relogio, servidor: v.servidor, dados }); await tique();
  await observar(pc, pedido(uuid(5)));
  verificar('sem configuração: pedido guardado, nunca descartado', pc.pendentes() === 1, pc.pendentes());
  dados.verys_mi_config = { ingestUrl: 'https://exemplo.invalido/x', token: 'tok-secreto' }; v.status = 401;
  for (let i = 6; i < 26; i++) await observar(pc, pedido(uuid(i)));
  const antes = v.recebidos; relogio.t += 5 * 60000; await pc.alarme('verys_mi_retry_pendentes'); await tique(400);
  verificar('chave recusada: a rodada de reenvio para logo (não insiste em 21 pedidos)', v.recebidos - antes <= 3 && pc.pendentes() === 21, { t: v.recebidos - antes, f: pc.pendentes() });
  v.status = null; relogio.t += 5 * 60000; await pc.alarme('verys_mi_retry_pendentes'); await tique(600);
  verificar('chave corrigida: os 21 chegam', v.pedidos.size === 21 && pc.pendentes() === 0, { p: v.pedidos.size, f: pc.pendentes() });
}
{ // 6. Um pedido recusado sempre (422) não trava nem sobrecarrega os outros
  const relogio = { t: T0 }; const v = verys(); const ruim = uuid(30); v.recusar.add(ruim);
  const pc = computador({ relogio, servidor: v.servidor }); await tique();
  await observar(pc, pedido(ruim)); v.fora = true; await observar(pc, pedido(uuid(31))); v.fora = false;
  relogio.t += 5 * 60000; await pc.alarme('verys_mi_retry_pendentes'); await tique(100);
  verificar('recusado não impede os demais', v.pedidos.has(uuid(31)) && pc.pendentes() === 1);
  const antes = v.recebidos;
  for (let i = 0; i < 24; i++) { relogio.t += 5 * 60000; await pc.alarme('verys_mi_retry_pendentes'); }
  verificar('recusado repetidamente: tentativas espaçadas (≤ 6 em 2 h) e continua guardado', v.recebidos - antes <= 6 && v.recebidos > antes && pc.pendentes() === 1, v.recebidos - antes);
}
{ // 7. Sinal voltou → fila anda sem esperar o alarme; segredo fora do log/sinal
  const relogio = { t: T0 }; const v = verys(); v.fora = true;
  const pc = computador({ relogio, servidor: v.servidor }); await tique();
  await observar(pc, pedido(uuid(40))); v.fora = false; relogio.t += 2 * 60000;
  await pc.alarme('verys_mi_sinal'); await tique(200);
  verificar('internet voltou: o próximo sinal (2 min) já esvazia a fila', pc.pendentes() === 0, pc.pendentes());
}
{ // 8. Volume: 100/300/500/1.000 pedidos na varredura
  for (const n of [100, 300, 500, 1000]) {
    const relogio = { t: T0 }; const v = verys();
    const pc = computador({ relogio, servidor: v.servidor }); await tique();
    // página 1 = mais novos; todos do turno (últimas 10 h)
    const lista = Array.from({ length: n }, (_, i) => ({ id: uuid(i), codigo: null, marca: null, criadoEm: new Date(T0 - Math.floor((i * 10 * 3600000) / n)).toISOString(), assinatura: 'a', fonte: 'lista', origem: 'lista:conta', incerto: false }));
    const varrer = async () => { for (let i = 0; i < n; i += 25) { relogio.t += 1; await pc.msg({ type: 'lista_pedidos', itens: lista.slice(i, i + 25) }); } };
    await varrer();
    const controle = pc.dados.verys_mi_sync.pedidos;
    verificar(`${n} pedidos: todos no controle, inclusive os da 1ª página`, Object.keys(controle).length === n && !!controle[uuid(0)], Object.keys(controle).length);
    // consulta até o fim, medindo o limite global de 6/min
    let maxMin = 0; let minutos = 0; const consultados = new Map();
    const limite = Math.ceil(n / 6) + 15;
    while (minutos < limite && consultados.size < n) {
      minutos += 1; relogio.t += 60000; const de = pc.abasMsgs.length;
      pc.dados.verys_mi_sync = { ...pc.dados.verys_mi_sync, consultor: true, consultorAte: new Date(relogio.t + 200000).toISOString(), consultarApos: null };
      await pc.msg({ type: 'painel_presente', paginaLogin: false });
      if (minutos % 20 === 0) await varrer();
      await pc.alarme('verys_mi_consulta');
      const ids = pc.abasMsgs.slice(de).filter((m) => m.type === 'buscar_detalhes').flatMap((m) => m.pedidos.map((p) => p.id));
      maxMin = Math.max(maxMin, ids.length);
      for (const id of ids) { consultados.set(id, (consultados.get(id) || 0) + 1); await observar(pc, pedido(id, { createdAt: lista[Number(id.slice(-12))].criadoEm, statusHistory: [{ status: 'Entregue', timestamp: new Date(T0).toISOString() }] })); await pc.msg({ type: 'detalhe_resultado', id, status: 200, reconhecido: true }); }
    }
    const repetidas = [...consultados.values()].filter((x) => x > 1).length;
    const dentro = lista.filter((p) => v.pedidos.has(p.id)).length;
    console.log(`   medido: ${n} pedidos -> ${dentro} recuperados em ${minutos} min simulados, máx ${maxMin}/min, ${repetidas} consultados de novo`);
    // acima de ~720 a janela de 12 h (nunca criar pedido velho) limita o que dá para recuperar a 6/min
    verificar(`${n} pedidos: sem repetição nem duplicidade, no máximo 6/min`, repetidas === 0 && v.criacoes === dentro && maxMin <= 6, { repetidas, maxMin, c: v.criacoes });
    if (n <= 500) verificar(`${n} pedidos: todos recuperados`, dentro === n, dentro);
  }
}
{ // 9. Mudança depois de "Entregue" (cancelamento/pagamento) e telas alternadas
  const relogio = { t: T0 }; const v = verys(); const pc = computador({ relogio, servidor: v.servidor }); await tique(); const id = uuid(50);
  const item = (assinatura, origem) => ({ id, codigo: '1', marca: null, assinatura, criadoEm: new Date(T0).toISOString(), origem, ...(origem.startsWith('lista') ? { fonte: 'lista' } : {}) });
  await pc.msg({ type: 'lista_pedidos', itens: [item('entregue', 'lista:conta')] });
  relogio.t += 1000; await observar(pc, pedido(id, { statusHistory: [{ status: 'Entregue', timestamp: new Date(T0).toISOString() }] }));
  relogio.t += 1000; await pc.msg({ type: 'lista_pedidos', itens: [item('entregue', 'lista:conta')] });
  verificar('entregue sem mudança: não consulta de novo', pc.dados.verys_mi_sync.pedidos[id].final === true);
  relogio.t += 1000; await pc.msg({ type: 'lista_pedidos', itens: [item('cancelado', 'lista:conta')] });
  verificar('entregue que MUDOU na lista (ex.: cancelado depois): volta a ser consultado', pc.dados.verys_mi_sync.pedidos[id].final === false);
  const id2 = uuid(51); const it2 = (a, o) => ({ ...item(a, o), id: id2 });
  await pc.msg({ type: 'lista_pedidos', itens: [it2('A', 'json')] }); await pc.msg({ type: 'lista_pedidos', itens: [it2('B', 'lista:conta')] });
  relogio.t += 1000; await observar(pc, pedido(id2)); relogio.t += 1000;
  const m0 = pc.dados.verys_mi_sync.pedidos[id2].mudouEm;
  await pc.msg({ type: 'lista_pedidos', itens: [it2('A', 'json')] }); await pc.msg({ type: 'lista_pedidos', itens: [it2('B', 'lista:conta')] });
  verificar('mesmo pedido visto por telas diferentes: não conta como mudança', pc.dados.verys_mi_sync.pedidos[id2].mudouEm === m0);
}
{ // 10. Uma loja com erro na lista não força varredura completa a cada 3 min
  const relogio = { t: T0 }; const v = verys(); const pc = computador({ relogio, servidor: v.servidor }); await tique();
  pc.dados.verys_mi_sync = { modelo: null, pausaAte: null, pausaMotivo: null, pedidos: {}, consultas: [], varredura: { em: new Date(T0).toISOString(), completa: true } };
  await pc.msg({ type: 'lista_resultado', paginas: 4, pedidos: 30, status: 404, motivo: 'http_404', escopos: [{ escopo: 'conta:x', paginas: 3, achados: 30, status: 200, motivo: 'pagina_vazia' }, { escopo: 'loja:y', paginas: 1, achados: 0, status: 404, motivo: 'http_404' }] });
  const s = pc.dados.verys_mi_sync;
  verificar('varredura completa registrada; o erro da loja continua no diagnóstico', !!s.listaCompletaEm && s.listaUltima.motivo === 'http_404' && !s.pausaAte, s.listaUltima);
}
{ // 11. Dois computadores: só um consulta; ambos podem enviar; um pedido só no VERYS
  const relogio = { t: T0 }; const v = verys();
  v.respostaSinal = (b, p) => ({ ok: true, consultor: p.nome === 'A' ? !p.caiu : v.assume === true, aguardarMs: 0, agentesAtivos: 2, paraConferir: [] });
  const A = computador({ relogio, servidor: v.servidor }); A.nome = 'A'; const B = computador({ relogio, servidor: v.servidor }); B.nome = 'B'; await tique();
  const it = [{ id: uuid(60), codigo: '1', marca: null, assinatura: 'a', criadoEm: new Date(T0).toISOString(), origem: 'json' }];
  for (const p of [A, B]) { await p.msg({ type: 'painel_presente', paginaLogin: false }); await p.msg({ type: 'lista_pedidos', itens: it }); await p.alarme('verys_mi_sinal'); await p.alarme('verys_mi_consulta'); }
  const n = (p) => p.abasMsgs.filter((m) => m.type === 'buscar_detalhes').length;
  verificar('dois ligados: só o consultor consulta', n(A) === 1 && n(B) === 0, { a: n(A), b: n(B) });
  await Promise.all([observar(A, pedido(uuid(60))), observar(B, pedido(uuid(60)))]);
  verificar('os dois mandam o mesmo pedido: um só no VERYS', v.criacoes === 1);
  A.matar(); v.assume = true; relogio.t += 5 * 60000;
  await B.msg({ type: 'painel_presente', paginaLogin: false }); await B.alarme('verys_mi_sinal'); await B.alarme('verys_mi_consulta');
  verificar('consultor desligado: o outro assume', n(B) >= 1, n(B));
}
{ // 12. page-hook: consulta que nunca responde não trava as próximas
  const postados = []; const ouvintes = []; let chamadas = 0; const reais = [];
  const w = { fetch: (u, o) => { chamadas += 1; if (chamadas === 1) return new Promise((_, rej) => { o?.signal?.addEventListener('abort', () => rej(new Error('abort'))); }); return Promise.resolve({ status: 404, redirected: false, url: u, text: async () => '{}' }); },
    postMessage: (m) => { postados.push(m); }, addEventListener: (t, f) => { if (t === 'message') ouvintes.push(f); } };
  function XHR() {} Object.assign(XHR.prototype, { open() {}, send() {}, addEventListener() {}, setRequestHeader() {} });
  const sb = { window: w, XMLHttpRequest: XHR, location: { href: 'https://painel.menuintegrado.com.br/pedidos' }, AbortController, clearTimeout,
    setTimeout: (fn, ms) => { reais.push(ms); return setTimeout(fn, 5); }, console, URL };
  vm.createContext(sb); vm.runInContext(PAGE_HOOK, sb);
  const pedir = (id) => { for (const f of ouvintes) f({ source: w, data: { channel: 'verys-mi-capture', tipo: 'buscar_detalhes', pedidos: [{ id, codigo: null }], modelo: { url: 'https://painel.menuintegrado.com.br/panel/franchises/x/orders/{id}.json', campo: 'uuid' } } }); };
  pedir(uuid(70)); await new Promise((r) => setTimeout(r, 60)); pedir(uuid(71)); await new Promise((r) => setTimeout(r, 60));
  const res = postados.filter((m) => m.tipo === 'detalhe_resultado');
  verificar('consulta travada é cancelada (erro de rede) e a seguinte acontece', res.length === 2 && res[0].motivo === 'erro_rede' && chamadas === 2, { chamadas, res });
}
{ // 13. Atualização a partir de versão anterior: fila e controle no formato antigo
  const relogio = { t: T0 }; const v = verys(); const id = uuid(80);
  const dados = { verys_mi_agente_id: 'agente-antigo-123',
    verys_mi_pendentes: { [id]: { payload: pedido(id), tentativas: 7, primeiraFalhaEm: new Date(T0 - 3600000).toISOString(), ultimaTentativaEm: new Date(T0 - 300000).toISOString(), ultimoMotivo: 'http_422' } },
    verys_mi_sync: { modelo: null, pausaAte: null, pausaMotivo: null, consultas: [], pedidos: { [uuid(81)]: { falhas: 0, listaEm: new Date(T0).toISOString(), detalheEm: new Date(T0).toISOString(), assinatura: 'velha', mudouEm: new Date(T0 - 1000).toISOString(), criadoEm: new Date(T0).toISOString(), final: true } } } };
  const pc = computador({ relogio, servidor: v.servidor, dados }); await tique(200);
  verificar('atualização: pedido que estava na fila antiga é entregue ao iniciar', v.pedidos.has(id) && pc.pendentes() === 0, dados.verys_mi_pendentes);
  relogio.t += 1000; await pc.msg({ type: 'lista_pedidos', itens: [{ id: uuid(81), codigo: '1', assinatura: 'nova', origem: 'json', criadoEm: new Date(T0).toISOString() }] });
  verificar('atualização: pedido concluído não é reconsultado só pela troca de versão', dados.verys_mi_sync.pedidos[uuid(81)].final === true);
  verificar('atualização: chave e identidade do computador preservadas', dados.verys_mi_config.token === 'tok-secreto' && dados.verys_mi_agente_id === 'agente-antigo-123');
}
console.log(`\n${falhas === 0 ? '=== CONFIABILIDADE: TODOS OS CASOS OK' : '=== CONFIABILIDADE: HÁ FALHAS'} (${ok} ok, ${falhas} falha(s)) ===`);
process.exit(falhas === 0 ? 0 : 1);
