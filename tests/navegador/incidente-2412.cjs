// Reprodução do incidente de 24/12/2026 (extensão REAL em Chromium REAL; MI e VERYS simulados em 127.0.0.1).
// Naquela noite: (1) o VERYS recusava (422) todo pedido novo; (2) às 20h06 a internet da loja trocou de IP e a tela do
// painel parou de mostrar pedidos novos, embora sinal, reenvio e consulta continuassem funcionando. Por 2h35 nenhum
// pedido novo foi descoberto. Aqui a tela fica parada (só o que já tinha) e os pedidos novos existem só na lista do MI.
// Uso: igual ao chromium.cjs. ESPERA_FALHA=1 documenta uma versão antiga (não descobre os novos).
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
for(let i=1;i<=3;i++) novo(i);
const srvMi=http.createServer((q,r)=>{const u=new URL(q.url,'http://x');mi.metodos.add(q.method);
  if(u.pathname.startsWith('/panel/')&&!mi.sessao){r.writeHead(401);return r.end('{}');}
  let m;
  if((m=u.pathname.match(/\/orders\/([0-9a-f-]{36})\.json$/))){mi.consultas.push({id:m[1],em:Date.now()});const o=mi.pedidos.get(m[1]);if(!o){r.writeHead(404);return r.end('{}');}
    const attr=JSON.stringify({order:o}).replace(/&/g,'&amp;').replace(/"/g,'&quot;');r.setHeader('content-type','application/json');return r.end(JSON.stringify({detailsHTML:`<div data-name="CompleteOrder" data-attributes="${attr}"></div>`}));}
  if(/\/orders\/to_dispatch$/.test(u.pathname)){r.setHeader('content-type','application/json');return r.end(JSON.stringify([1,2,3].map(n=>mi.pedidos.get(uuid(n))).map(o=>({uuid:o.uuid,code:o.code,createdAt:o.createdAt,restaurantSlug:'loja-ficticia',status:o.status,items:[],payments:[]}))));}
  if(/\/orders$/.test(u.pathname)){const p=Number(u.searchParams.get('page')||1);const l=[...mi.pedidos.values()].reverse().slice((p-1)*12,p*12);r.setHeader('content-type','text/html');return r.end('<table>'+l.map(o=>`<tr class="${o.status}"><td><a href="/panel/franchises/contaficticia/orders/${o.uuid}">#${o.code}</a></td></tr>`).join('')+'</table>');}
  r.setHeader('content-type','text/html');r.end('<html><body>painel<script>fetch("/panel/franchises/contaficticia/orders/to_dispatch")</script></body></html>');});
// ---- VERYS fictício
const vy={recusa:false,recusados:new Set(),fora:false,pend:false,pedidos:new Map(),criados:0,sinais:[],tokens:new Set(),consultor:true};
const srvVy=http.createServer((q,r)=>{let b='';q.on('data',c=>b+=c);q.on('end',()=>{r.setHeader('access-control-allow-origin','*');r.setHeader('access-control-allow-headers','*');if(q.method==='OPTIONS')return r.end();
  if(vy.fora)return q.socket.destroy(); if(vy.pend)return; vy.tokens.add(q.headers.authorization);const j=JSON.parse(b);
  if(j.tipo==='sinal_captura'){vy.sinais.push(j);return r.end(JSON.stringify({ok:true,consultor:vy.consultor,aguardarMs:0,agentesAtivos:1,paraConferir:[]}));}
  if(!vy.pedidos.has(j.id)&&vy.recusa){vy.recusados.add(j.id);r.writeHead(422);return r.end('{"ok":false}');}if(!vy.pedidos.has(j.id))vy.criados++;vy.pedidos.set(j.id,j);r.end('{"ok":true}');});});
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
  ver('antes da queda: os 3 pedidos da tela chegam',await ate(()=>vy.pedidos.size===3,45000),vy.pedidos.size);
  // Queda: tela parada + VERYS recusando pedido novo. Entram 20 pedidos no MI.
  vy.recusa=true; for(let n=101;n<=120;n++) novo(n,{createdAt:new Date().toISOString()});
  const ids=Array.from({length:20},(_,k)=>uuid(101+k)); const conhece=async()=>{const d=await (await sw()).evaluate(()=>chrome.storage.local.get('verys_mi_pendentes'));const p=d.verys_mi_pendentes||{};return ids.filter(x=>p[x]).length;};
  const antes=vy.sinais.length; const girar=async()=>{await (await sw()).evaluate(async()=>{await enviarSinal();if(typeof rodadaDeLista==='function')await rodadaDeLista();await rodadaDeConsulta();});};
  // Seis consultas de detalhe por minuto é o limite da extensão: 20 pedidos levam ~4 min; o relógio do limite é adiantado aqui.
  const adiantar=()=>sw().then(w=>w.evaluate(async()=>{const d=(await chrome.storage.local.get('verys_mi_sync')).verys_mi_sync;if(!d)return;for(const k of ['pedidasEm','consultasEm','recentes'])if(Array.isArray(d[k]))d[k]=[];await chrome.storage.local.set({verys_mi_sync:d});}));
  const t0=Date.now(); let n=0; while(Date.now()-t0<Number(process.env.LIMITE_MS||200000)){await girar();await adiantar();n=await conhece();if(n===20)break;await dorme(4000);}
  console.log('   descobertos com a tela parada:',n,'de 20 em',Math.round((Date.now()-t0)/1000)+' s');
  if(process.env.ESPERA_FALHA){ver('versão antiga: nenhum pedido novo é descoberto (incidente reproduzido)',n===0&&vy.recusados.size===0,{n,r:vy.recusados.size});}
  else{ver('tela parada: os 20 pedidos novos são descobertos pela lista e guardados',n===20,n);
    ver('o VERYS recusou todos e nenhum se perdeu',vy.recusados.size===20&&vy.pedidos.size===3,{r:vy.recusados.size,p:vy.pedidos.size});}
  ver('a extensão seguia viva (sinal chegando)',vy.sinais.length>antes);
  vy.recusa=false; await (await sw()).evaluate(()=>chrome.storage.local.get('verys_mi_pendentes').then(async d=>{const p=d.verys_mi_pendentes||{};for(const x of Object.values(p))x.proximaEm=null;await chrome.storage.local.set({verys_mi_pendentes:p});await reprocessarPendentes();}));
  if(!process.env.ESPERA_FALHA) ver('VERYS corrigido: os 20 entram sozinhos, sem ninguém abrir pedido',await ate(()=>vy.pedidos.size===23,60000),vy.pedidos.size);
  ver('nenhum pedido em duplicidade',vy.criados===vy.pedidos.size,{c:vy.criados,p:vy.pedidos.size}); ver('só leitura no MI',[...mi.metodos].join()==='GET');
  await ctx.close(); console.log(`=== INCIDENTE 24/12: ${ok} ok, ${fa} falha(s) ===`);
})().catch(e=>{console.log('ERRO',e.message.slice(0,900));fa++;}).finally(()=>{srvMi.closeAllConnections();srvVy.closeAllConnections();srvMi.close();srvVy.close();try{fs.rmSync(TMP,{recursive:true,force:true});}catch{}process.exit(fa?1:0);});
