// v1.9.0 — troca de chave: testa antes de salvar, guarda a anterior, volta sozinha em 401.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const BACKGROUND = readFileSync(fileURLToPath(new URL('../background.js', import.meta.url)), 'utf8');
const URL_OK = `https://${'a'.repeat(20)}.supabase.co/functions/v1/ingest-mi-order`;
const ANTIGA = `mi_${'1'.repeat(44)}aaaa`;
const NOVA = `mi_${'2'.repeat(44)}bbbb`;
const DIA = 24 * 3600_000;
let falhas = 0;
const verificar = (nome, v) => { if (!v) falhas++; console.log(`${v ? 'OK' : 'FALHOU'}: ${nome}`); };
const esperar = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

// validas: chaves que o VERYS aceita agora (mutável); registra cada envio e tudo que foi para o console.
async function montar(config, validas) {
  const dados = config ? { verys_mi_config: config } : {};
  const envios = []; const log = []; let onMessage; let onAlarm; let acesso = null; const alarmes = new Map();
  const rede = { fora: false };
  const chrome = {
    storage: { local: {
      get: (k) => Promise.resolve(Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in dados).map((x) => [x, structuredClone(dados[x])]))),
      set: (p) => { Object.assign(dados, structuredClone(p)); return Promise.resolve(); },
      setAccessLevel: (a) => { acesso = a.accessLevel; return Promise.resolve(); },
    } },
    alarms: { get: (n) => Promise.resolve(alarmes.get(n)), create: (n, o) => { alarmes.set(n, o); }, onAlarm: { addListener: (fn) => { onAlarm = fn; } } },
    runtime: { onMessage: { addListener: (fn) => { onMessage = fn; } }, getManifest: () => ({ version: '1.9.0' }), getURL: (p) => `chrome-extension://id/${p}` },
  };
  const anota = (...a) => log.push(a.map(String).join(' '));
  const sb = { chrome, console: { log: anota, warn: anota, error: anota }, crypto: globalThis.crypto, setImmediate, Response, URL,
    fetch: (url, o) => {
      const chave = o.headers.Authorization.replace('Bearer ', ''); envios.push({ url, chave, corpo: JSON.parse(o.body) });
      if (rede.fora) return Promise.reject(new Error('sem rede'));
      const valida = validas.has(chave);
      return Promise.resolve(new Response(JSON.stringify(valida ? { ok: true } : { error: 'token_invalido' }), { status: valida ? 200 : 401 }));
    } };
  vm.createContext(sb); vm.runInContext(BACKGROUND, sb, { filename: 'background.js' }); await esperar();
  const enviar = (msg, url = 'chrome-extension://id/options.html') => new Promise((r) => { if (onMessage(msg, { url }, r) === false) r('ignorada'); });
  return { dados, envios, log, rede, enviar, alarme: async (n) => { await onAlarm({ name: n }); await esperar(); }, acesso: () => acesso, cfg: () => dados.verys_mi_config };
}
const salva = (extra = {}) => ({ ingestUrl: URL_OK, token: ANTIGA, ...extra });
const salvar = (b, token, ingestUrl = URL_OK) => b.enviar({ type: 'testar_salvar_config', ingestUrl, token });

{ // configuração criada pela versão atual (sem salvoEm) continua funcionando sem tocar em nada
  const b = await montar(salva(), new Set([ANTIGA]));
  verificar('configuração da v1.8.3 continua enviando com a mesma chave', b.envios.length > 0 && b.envios.every((e) => e.chave === ANTIGA));
  verificar('armazenamento fechado para scripts de página', b.acesso() === 'TRUSTED_CONTEXTS');
  const r = await b.enviar({ type: 'obter_config' });
  verificar('opções recebem só os 4 últimos caracteres', r.final === 'aaaa' && !JSON.stringify(r).includes(ANTIGA));
  verificar('aba do painel não lê nem troca a configuração', await b.enviar({ type: 'obter_config' }, 'https://painel.menuintegrado.com.br/') === 'ignorada' && await b.enviar({ type: 'testar_salvar_config', ingestUrl: URL_OK, token: NOVA }, 'https://painel.menuintegrado.com.br/') === 'ignorada');
  let x = await salvar(b, NOVA);
  verificar('chave recusada pelo VERYS não é salva', x.ok === false && x.motivo === 'http_401' && b.cfg().token === ANTIGA);
  b.rede.fora = true; x = await salvar(b, NOVA);
  verificar('sem rede não troca', x.motivo === 'erro_rede' && b.cfg().token === ANTIGA); b.rede.fora = false;
  const antes = b.envios.length;
  for (const u of ['http://x.supabase.co/functions/v1/ingest-mi-order', 'https://mal.example/ingest-mi-order', `${URL_OK}.mal.example`]) verificar(`endereço recusado sem enviar a chave: ${u.slice(0, 24)}`, (await salvar(b, NOVA, u)).motivo === 'endereco_invalido');
  verificar('chave salva nunca vai para outro projeto', (await salvar(b, '', URL_OK.replace('aaaa', 'bbbb'))).motivo === 'chave_ausente' && b.envios.length === antes);
}
{ // troca com as duas válidas
  const validas = new Set([ANTIGA, NOVA]); const b = await montar(salva(), validas);
  const r = await salvar(b, NOVA);
  verificar('chave nova aceita é salva e a anterior fica guardada', r.ok && r.final === 'bbbb' && r.finalAnterior === 'aaaa' && b.cfg().token === NOVA && b.cfg().anterior.token === ANTIGA);
  const n = b.envios.length; await b.enviar({ type: 'pedido_observado', payload: { id: 'p1' } }); await esperar();
  verificar('pedido sai com a chave nova', b.envios.slice(n).some((e) => e.corpo.id === 'p1' && e.chave === NOVA) && !b.dados.verys_mi_pendentes?.p1);
  verificar('salvar de novo em branco mantém a nova e a anterior', (await salvar(b, '')).ok && b.cfg().token === NOVA && b.cfg().anterior.token === ANTIGA);
  const v = await b.enviar({ type: 'voltar_chave' });
  verificar('botão volta para a anterior', v.ok && b.cfg().token === ANTIGA && b.cfg().anterior.token === NOVA);
  await b.enviar({ type: 'voltar_chave' });
  validas.delete(NOVA); await Promise.all(['p2', 'p3'].map((id) => b.enviar({ type: 'pedido_observado', payload: { id } }))); await esperar();
  verificar('chave nova recusada: volta sozinha para a anterior e nenhum pedido fica na fila', b.cfg().token === ANTIGA && Object.keys(b.dados.verys_mi_pendentes ?? {}).length === 0);
  validas.clear(); await b.enviar({ type: 'pedido_observado', payload: { id: 'p4' } }); await esperar();
  verificar('as duas recusadas: pedido fica na fila e a chave não muda', Boolean(b.dados.verys_mi_pendentes?.p4) && b.cfg().token === ANTIGA);
  validas.add(NOVA); await salvar(b, NOVA); await esperar();
  verificar('chave boa salva: fila é enviada na hora', !b.dados.verys_mi_pendentes?.p4 && b.cfg().token === NOVA);
  verificar('nenhuma chave em log', !b.log.join('\n').includes(ANTIGA) && !b.log.join('\n').includes(NOVA));
}
{ // anterior descartada depois de 7 dias de uso confirmado da nova
  const cfg = (d) => ({ ingestUrl: URL_OK, token: NOVA, salvoEm: new Date(Date.now() - d * DIA).toISOString(), anterior: { ingestUrl: URL_OK, token: ANTIGA } });
  const a = await montar(cfg(6), new Set([NOVA])); verificar('6 dias: anterior guardada', a.cfg().anterior?.token === ANTIGA);
  const b = await montar(cfg(8), new Set([NOVA])); verificar('8 dias: anterior descartada', !b.cfg().anterior && b.cfg().token === NOVA);
  const d = await montar(cfg(8), new Set()); verificar('8 dias mas a nova não responde: anterior guardada', d.cfg().anterior?.token === ANTIGA);
}
console.log(falhas ? `\n=== ${falhas} FALHA(S) ===` : '\n=== TROCA DE CHAVE: TODOS OS TESTES PASSARAM ==='); process.exitCode = falhas ? 1 : 0;
