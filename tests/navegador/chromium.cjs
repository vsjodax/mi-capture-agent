// Extensão REAL em Chromium REAL (perfil descartável). Painel do MI e VERYS simulados em 127.0.0.1;
// menuintegrado.com.br é resolvido para o servidor local e todo o resto da internet é bloqueado.
// Uso: PLAYWRIGHT=<pasta do playwright-core> node tests/navegador/chromium.cjs <pasta da extensão> <pasta temporária> <chrome.exe do Chromium do Playwright>
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core');
const http=require('http'),fs=require('fs'),path=require('path'),os=require('os');
const EXT=process.argv[2]; const TMP=fs.mkdtempSync(path.join(process.argv[3],'perfil-'));
let ok=0,fa=0; const ver=(n,c,d)=>{ if(c){ok++;console.log('OK:',n);}else{fa++;console.log('FALHA:',n,d===undefined?'':JSON.stringify(d).slice(0,300));} };
const dorme=(ms)=>new Promise(r=>setTimeout(r,ms));
const ate=async(f,ms=25000)=>{const t=Date.now();while(Date.now()-t<ms){if(await f())return true;await dorme(200);}return false;};
const uuid=(n)=>`bbbbbbbb-1111-4111-8111-${String(n).padStart(12,'0')}`; const agora=Date.now();
// ---- painel MI fictício
const mi={pedidos:new Map(),sessao:true,consultas:[],metodos:new Set()};
const novo=(n,ex={})=>mi.pedidos.set(uuid(n),{uuid:uuid(n),code:String(500000+n),createdAt:new Date(agora-n*60000).toISOString(),channel:'ifood',productChannel:'marketplace',rootResource:{slug:'loja-ficticia'},customer:{uuid:'c'+n,name:'Cliente Ficticio'},mobilePhone:'000',payments:[{methodLabel:'Pix',provider:{sku:'marketplace'}}],items:[{name:'X',quantity:1}],subtotal:50,freightPrice:7,serviceFee:1,discount:0,total:58,cancelled:false,deliveryMethod:'delivery',status:'produzindo',...ex});
for(let i=1;i<=30;i++) novo(i);
const srvMi=http.createServer((q,r)=>{const u=new URL(q.url,'http://x');mi.metodos.add(q.method);
  if(u.pathname.startsWith('/panel/')&&!mi.sessao){r.writeHead(401);return r.end('{}');}
  let m;
  if((m=u.pathname.match(/\/orders\/([0-9a-f-]{36})\.json$/))){mi.consultas.push({id:m[1],em:Date.now()});const o=mi.pedidos.get(m[1]);if(!o){r.writeHead(404);return r.end('{}');}
    const attr=JSON.stringify({order:o}).replace(/&/g,'&amp;').replace(/"/g,'&quot;');r.setHeader('content-type','application/json');return r.end(JSON.stringify({detailsHTML:`<div data-name="CompleteOrder" data-attributes="${attr}"></div>`}));}
  if(/\/orders\/to_dispatch$/.test(u.pathname)){r.setHeader('content-type','application/json');return r.end(JSON.stringify([...mi.pedidos.values()].slice(0,3).map(o=>({uuid:o.uuid,code:o.code,createdAt:o.createdAt,restaurantSlug:'loja-ficticia',status:o.status,items:[],payments:[]}))));}
  if(/\/orders$/.test(u.pathname)){const p=Number(u.searchParams.get('page')||1);const l=[...mi.pedidos.values()].slice((p-1)*12,p*12);r.setHeader('content-type','text/html');return r.end('<table>'+l.map(o=>`<tr class="${o.status}"><td><a href="/panel/franchises/contaficticia/orders/${o.uuid}">#${o.code}</a></td></tr>`).join('')+'</table>');}
  r.setHeader('content-type','text/html');r.end('<html><body>painel<script>fetch("/panel/franchises/contaficticia/orders/to_dispatch")</script></body></html>');});
// ---- VERYS fictício
const vy={fora:false,pend:false,pedidos:new Map(),criados:0,sinais:[],tokens:new Set(),consultor:true};
const srvVy=http.createServer((q,r)=>{let b='';q.on('data',c=>b+=c);q.on('end',()=>{r.setHeader('access-control-allow-origin','*');r.setHeader('access-control-allow-headers','*');if(q.method==='OPTIONS')return r.end();
  if(vy.fora)return q.socket.destroy(); if(vy.pend)return; vy.tokens.add(q.headers.authorization);const j=JSON.parse(b);
  if(j.tipo==='sinal_captura'){vy.sinais.push(j);return r.end(JSON.stringify({ok:true,consultor:vy.consultor,aguardarMs:0,agentesAtivos:1,paraConferir:[]}));}
  if(!vy.pedidos.has(j.id))vy.criados++;vy.pedidos.set(j.id,j);r.end('{"ok":true}');});});
(async()=>{
  await new Promise(r=>srvMi.listen(0,'127.0.0.1',r)); await new Promise(r=>srvVy.listen(0,'127.0.0.1',r));
  const pm=srvMi.address().port,pv=srvVy.address().port;
  const abrir=()=>chromium.launchPersistentContext(TMP,{channel:undefined,headless:true,executablePath:process.argv[4],args:['--headless=new',`--disable-extensions-except=${EXT}`,`--load-extension=${EXT}`,`--host-resolver-rules=MAP *.menuintegrado.com.br 127.0.0.1:${pm}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,'--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable'],ignoreDefaultArgs:['--headless','--disable-extensions']});
  let ctx=await abrir(); const sw=async()=>ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:15000});
  let w=await sw(); const man=await w.evaluate(()=>chrome.runtime.getManifest().version); console.log('versão carregada no Chromium:',man, '| navegador', ctx.browser()?.version?.()??'');
  const cfg={ingestUrl:`http://127.0.0.1:${pv}/ingest`,token:'chave-ficticia'};
  await w.evaluate(c=>chrome.storage.local.set({verys_mi_config:c}),cfg);
  await w.evaluate(()=>enviarSinal());
  ver('sinal chega ao VERYS com a chave e recebe a vez de consultar',vy.sinais.length>=1&&vy.tokens.has('Bearer chave-ficticia'));
  let pg=ctx.pages()[0]||await ctx.newPage(); const URLP='http://www.menuintegrado.com.br/painel'; await pg.goto(URLP);
  ver('painel aberto sem abrir nenhum pedido: pedidos chegam sozinhos',await ate(()=>vy.pedidos.size>=3,40000),vy.pedidos.size);
  const p1=[...vy.pedidos.values()][0];
  ver('valores conferem com o MI (produtos 50, frete 7, taxa 1, desconto 0, total 58)',p1&&p1.total.subTotal===50&&p1.total.freightPrice===7&&p1.total.serviceFee===1&&p1.total.discount===0&&p1.total.orderAmount===58,p1?.total);
  ver('varredura acha os 30 pedidos (a tela aberta só mostra 3)',await ate(async()=>Object.keys((await (await sw()).evaluate(()=>chrome.storage.local.get('verys_mi_sync'))).verys_mi_sync.pedidos).length===30,45000));
  // VERYS fora + alteração no MI
  const id=uuid(1); vy.fora=true; Object.assign(mi.pedidos.get(id),{discount:10,total:48});
  const abrirPedido=(i)=>pg.evaluate(u=>fetch(u).then(r=>r.text()).then(()=>1),`/panel/franchises/contaficticia/orders/${i}.json`);
  for(let i=1;i<=8;i++) await abrirPedido(uuid(i));
  const fila=async()=>Object.keys((await (await sw()).evaluate(()=>chrome.storage.local.get('verys_mi_pendentes'))).verys_mi_pendentes||{}).length;
  ver('VERYS fora do ar: os 8 pedidos vistos ficam na fila',await ate(async()=>(await fila())>=8),await fila());
  vy.fora=false; w=await sw(); await w.evaluate(()=>enviarSinal());
  ver('VERYS voltou: fila zera no sinal seguinte',await ate(async()=>(await fila())===0),await fila());
  ver('desconto alterado no MI chega certo (48 com 10 de desconto)',vy.pedidos.get(id)?.total.orderAmount===48&&vy.pedidos.get(id)?.total.discount===10,vy.pedidos.get(id)?.total);
  // Navegador morto no meio do envio
  novo(31); novo(32); vy.pend=true; await pg.evaluate(us=>Promise.all(us.map(u=>fetch(u).then(r=>r.text()))).then(()=>1),[31,32].map(n=>`/panel/franchises/contaficticia/orders/${uuid(n)}.json`));
  ver('pedido em envio já está guardado no disco',await ate(async()=>(await fila())>=2),await fila());
  await dorme(1500); await ctx.close(); vy.pend=false; ver('navegador fechado no meio do envio: VERYS ainda sem os 2',!vy.pedidos.has(uuid(31))&&!vy.pedidos.has(uuid(32)));
  ctx=await abrir(); w=await sw();
  ver('navegador reaberto (sem abrir o MI): os 2 pedidos chegam',await ate(()=>vy.pedidos.has(uuid(31))&&vy.pedidos.has(uuid(32))));
  const c2=(await w.evaluate(()=>chrome.storage.local.get(['verys_mi_config','verys_mi_agente_id']))); ver('configuração, chave e identidade do computador preservadas',c2.verys_mi_config.token==='chave-ficticia'&&c2.verys_mi_agente_id===vy.sinais[0].agenteId);
  await w.evaluate(()=>enviarSinal()); 
  // sessão do MI caída
  pg=await ctx.newPage(); await pg.goto(URLP); await dorme(1000); mi.sessao=false; await pg.reload(); await dorme(1500);
  await (await sw()).evaluate(()=>enviarSinal()); const s=vy.sinais.at(-1);
  ver('sessão do MI caída: aparece no sinal',!!s.painel.ultimaFalhaSessaoEm&&s.painel.abasAbertas>=1,s.painel);
  ver('só leitura no MI (apenas GET)',[...mi.metodos].join()==='GET',[...mi.metodos]);
  ver('nenhum pedido criado em duplicidade',vy.criados===vy.pedidos.size,{c:vy.criados,p:vy.pedidos.size});
  let max=0;for(const a of mi.consultas)max=Math.max(max,mi.consultas.filter(b=>b.em>=a.em&&b.em<a.em+60000).length); console.log('   medido: até',max,'leituras de detalhe em 60 s (inclui as 10 abertas pelo teste)');
  ver('sinal sem nome de cliente nem chave',!JSON.stringify(vy.sinais).match(/Cliente Ficticio|chave-ficticia/));
  await ctx.close(); console.log(`=== CHROMIUM REAL: ${ok} ok, ${fa} falha(s) ===`);
})().catch(e=>{console.log('ERRO',e.message.slice(0,900));fa++;}).finally(()=>{srvMi.closeAllConnections();srvVy.closeAllConnections();srvMi.close();srvVy.close();try{fs.rmSync(TMP,{recursive:true,force:true});}catch{}process.exit(fa?1:0);});
