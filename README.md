# VERYS Connect — Capture Agent (Menu Integrado)

Extensão de navegador (Chrome/Edge, Manifest V3) que observa o tráfego
que a própria aba do Menu Integrado já faz (nunca simula clique, nunca
altera nada na tela) e envia os pedidos capturados para o VERYS Connect,
para alimentar CRM/RFM/relatórios de recuperação.

## v1.11.0 — confiabilidade (versão consolidada)

Substitui a 1.8.3, 1.8.4, 1.10.x. Instalar nos DOIS computadores: o VERYS escolhe como consultor o computador mais antigo, e versões anteriores à 1.10 não varrem a lista completa.

**Envio**
- O pedido é guardado antes de ser enviado e só sai da fila quando o VERYS confirma aquela versão dele. Chrome ou computador encerrado no meio do envio não perde pedido.
- Pedido alterado durante um envio: a versão nova sai em seguida; um reenvio antigo nunca vence o valor novo.
- Um envio por vez por pedido, até 3 no reenvio da fila. Rede, chave ou limite param a rodada; pedido recusado sozinho espera 5, 10, 20, 40 e no máximo 60 min, sem travar os outros e sem ser descartado.
- A fila anda assim que o sinal (a cada 2 min) volta a ser aceito. Sem configuração, o pedido fica guardado.
- Envio sem resposta em 25 s e consulta ao MI sem resposta em 30 s são cancelados.

**Consulta e varredura**
- Controle de até 2.000 pedidos (era 400: acima disso os mais novos eram descartados).
- Pedido concluído que muda depois (ex.: cancelado após a entrega) é conferido de novo.
- Ver o mesmo pedido por telas diferentes não conta como mudança.
- Erro em uma loja não repete a varredura completa a cada 3 min.
- Etapas enviadas em ordem (o VERYS usa a última como situação).

**Limites conhecidos**
- 6 consultas por minuto ao MI, de propósito: 100 pedidos acumulados levam ~17 min, 300 ~50 min, 500 ~84 min, 1.000 ~167 min.
- Pedido achado só pela varredura e criado há mais de 12 h não é enviado (não entra em caixa fechado): vira alerta em Integrações.

**Atualizar:** trocar os arquivos na MESMA pasta e recarregar o card em chrome://extensions, depois recarregar a aba do MI. Chave, endereço, fila e identidade do computador são mantidos (não remover o card).
**Reverter:** voltar os arquivos da versão anterior na mesma pasta e recarregar. A fila guardada continua legível pela versão anterior.

**Testes:** `npm test` (Node puro) e `tests/navegador/chromium.cjs` (extensão real em Chromium, com MI e VERYS simulados).

## v1.10.0 — sincronização da lista completa

A captura não depende mais da tela aberta no Menu Integrado. O computador consultor varre sozinho a lista de pedidos de cada loja e da conta: a cada 3 min as 2 primeiras páginas e a cada 20 min a lista completa (até 40 páginas por lista, parando na primeira página só com pedidos de mais de 24 h, vazia ou repetida). Cada lista é lida de forma independente (v1.10.3). Cada pedido novo ou com situação diferente entra na fila de detalhes, no mesmo limite de 6 consultas por minuto, com pausa automática em 401/403 (sessão), 429 (limite) e 5xx.

- Endereço da lista: um por loja vista no painel (`/panel/restaurants/<loja>/orders?page=N`) e o da conta (`/panel/franchises/<conta>/orders?page=N`); uma lista real carregada pelo painel (inclusive a página aberta pelo operador) substitui o padrão. A varredura passa por todas as lojas e junta os pedidos sem repetir (v1.10.1).
- Pedido achado só pela varredura e criado há mais de 12 h não é enviado ao VERYS (nunca cria pedido em turno ou caixa fechado). Pedido visto na tela segue como sempre.
- O resultado da última varredura vai no sinal ao VERYS (rota `verys:varredura_lista`), sem dado de cliente. Pedido antigo achado só pela varredura e não enviado fica em alerta (rota `verys:antigos_nao_enviados`, só o id do MI) para conferência contra o VERYS.
- Configuração e chave da v1.8.x continuam valendo: atualize extraindo o pacote na MESMA pasta e recarregando.

## Por que uma extensão, e não uma integração oficial

O Menu Integrado não oferece uma API pública — este é o caminho
combinado com o usuário: uma extensão instalada no computador de quem já
usa o Menu Integrado no dia a dia, rodando em paralelo, sem interferir em
nada da operação real.

## O que ela NÃO faz

- Nunca clica em nada nem simula ação de usuário.
- Nunca altera nenhuma resposta real do Menu Integrado — só observa uma
  cópia, a chamada original segue intacta.
- Nunca envia nada de volta para o Menu Integrado.
- Nunca grava em `public.pedidos` do VERYS (isso aciona KDS/produção) —
  só em `public.mi_pedidos_capturados`, exclusivamente para CRM/relatório.

## Instalação (modo desenvolvedor — ainda não publicada na Chrome Web Store)

Publicar na Chrome Web Store exige conta de desenvolvedor Google e um
processo de revisão de alguns dias — fora do escopo desta entrega.
Instalação hoje é via "modo desenvolvedor", igual a qualquer extensão
interna de empresa:

1. Baixe e extraia o pacote (`mi-capture-agent.zip`) em uma pasta fixa do
   computador (não delete depois — o Chrome carrega os arquivos direto
   dessa pasta).
2. No Chrome/Edge, acesse `chrome://extensions` (ou `edge://extensions`).
3. Ative "Modo do desenvolvedor" (canto superior direito).
4. Clique em "Carregar sem compactação" e selecione a pasta extraída.
5. Clique no ícone da extensão → "Configurar" (ou clique com o botão
   direito no ícone → Opções).
6. Preencha:
   - **Endpoint de ingestão**: `https://flpbrylskyqaduwodkpf.supabase.co/functions/v1/ingest-mi-order`
   - **Token da loja**: gerado em Configurações → Integrações do VERYS ERP.
7. Clique em "Salvar".
8. Recarregue a aba do Menu Integrado.

A extensão já observa automaticamente qualquer painel em
`menuintegrado.com.br` (declarado direto no `manifest.json`) — não precisa
informar URL nem autorizar domínio manualmente. Essa decisão foi revista
em 2026-07-27: a versão anterior registrava os scripts dinamicamente para
um domínio configurável pelo usuário (`chrome.scripting.registerContentScripts`),
mas esse registro se perdia silenciosamente a cada reload da extensão em
modo desenvolvedor, exigindo reconfiguração manual toda vez — trocado por
uma declaração estática no manifest (mais simples e confiável), já que o
domínio do Menu Integrado nunca varia de fato entre instalações, só o
caminho da franquia.

## Atualizando uma instalação existente (preserva endpoint e token salvos)

1. Baixe o novo pacote e extraia **por cima da mesma pasta** onde a
   versão anterior já estava instalada (não crie uma pasta nova nem
   aponte o Chrome para outro lugar).
2. Em `chrome://extensions`, localize a extensão e clique no ícone de
   recarregar (↻) do card dela — ou em "Detalhes" → "Recarregar".
3. Confirme a versão nova no próprio card da extensão.

**Por quê "mesma pasta" importa**: no modo desenvolvedor, o Chrome
identifica a extensão pela pasta registrada — extrair numa pasta nova cria
uma instalação à parte, com `chrome.storage.local` vazio, perdendo o
endpoint e o token da loja já configurados (exigindo reconfigurar do
zero). Sobrescrevendo os arquivos na mesma pasta e só recarregando, a
configuração salva continua exatamente como estava — nenhuma ação nas
Opções é necessária após atualizar.

## Uma URL, várias marcas — mapeamento no VERYS, não na extensão

A URL do painel do Menu Integrado usada no dia a dia é **compartilhada
por várias marcas/lojas** (o "grupo/franquia" do Menu Integrado). A
extensão captura pedidos de TODAS elas sem filtrar nada — quem decide
quais marcas viram Cliente Mestre no CRM é o backend (VERYS Connect),
através da tabela `mi_marcas_lojas` (nome da marca → loja VERYS, ou
`NULL` para "capturar mas não vincular a cliente ainda"). Pedidos de uma
marca sem mapeamento continuam sendo armazenados (úteis para análise —
ex.: entender se o mesmo cliente pula entre marcas do grupo no iFood
atrás de cupom de primeira compra), só não geram Cliente Mestre.

**Calibração concluída (v1.0.1, 2026-07-25)**: o formato real do pedido
foi confirmado contra tráfego real (Response completa de pedidos do
iFood capturados pelo painel). O pedido é um objeto plano, sem wrapper
`{event, order}`:
```
{ id, displayId, createdAt, salesChannel, merchant: {id, name},
  customer: {id, name, phone: {number}}, items: [...], total: {...} }
```
`merchant.name` é a marca (ex.: "Hiperchef Burger Premium"). Pedidos do
iFood trazem em `customer.phone.number` um número mascarado/temporário do
próprio iFood (ex.: "0800 700 3021", expira em poucas horas) — nunca o
WhatsApp real do cliente. Isso já é tratado automaticamente:
`normalizarWhatsappBR` rejeita esse formato (DDD "08" não é válido), então
nenhum Cliente Mestre é criado a partir dele. Um Cliente Mestre só é
criado quando esse campo tiver um celular brasileiro válido de verdade —
o que acontece, por exemplo, quando o atendente edita o pedido no próprio
Menu Integrado com o telefone que o cliente mandou pelo chat.

Ainda não confirmado: o valor de `salesChannel` para pedidos do canal
direto (site/WhatsApp) — só foi visto `"IFOOD"` até agora. Não deveria
importar para a lógica (a validação do telefone já filtra o que interessa
independente do canal), mas fica registrado aqui caso surja algo
inesperado.

**Calibração da tela de detalhe (v1.0.9, 2026-07-27)**: a resposta da
tela de detalhe do pedido (`orders/<uuid>.json`) NÃO é o objeto plano
acima — é só `{ detailsHTML: "<div>...</div>" }`, um HTML pronto pra
exibir. Só que esse HTML esconde um componente React
(`data-name="CompleteOrder"`) cujo atributo `data-attributes` carrega o
pedido inteiro como JSON (com entities HTML — `&quot;` no lugar de `"`).
`page-hook.js` extrai e decodifica esse atributo, e normaliza os campos
pro mesmo formato do caso acima antes de notificar — inclusive
`merchant.name`, que aqui usa o "slug" da marca (`rootResource.slug`,
ex.: `"hiperchefpizza"`) em vez de um nome de exibição, por ser mais
estável (sem variação de digitação/acentuação) — é esse valor que deve
ser cadastrado em `mi_marcas_lojas` no VERYS.

## Verificando que está funcionando

Clique no ícone da extensão a qualquer momento — mostra pedidos
capturados hoje, falhas de envio e o horário do último envio. Se
"Pedidos hoje" ficar sempre em zero com o Menu Integrado em uso normal,
o formato real das respostas da API interna deles pode ser diferente do
que foi mapeado (ver `page-hook.js` — heurística de reconhecimento) —
nesse caso, abra o Console do DevTools na aba do Menu Integrado, procure
por respostas de rede que contenham `uuid`/`customer_phone`, e ajuste a
função `pareceUmPedido` conforme o formato real observado.

## Sinal de funcionamento (v1.7.0)

A cada 2 minutos a extensão envia ao mesmo endpoint um corpo
`{ "tipo": "sinal_captura", ... }`, **sem nenhum dado de cliente**:

- se há aba do painel do MI aberta (presença informada a cada 1 min) e se
  ela está na tela de login;
- horário da última resposta do painel com sessão válida (2xx de
  `*.menuintegrado.com.br`) e da última falha de sessão (401/403 ou
  redirecionamento para o login), com a contagem de respostas em 30 min;
- a fila de reenvio (quantos pedidos ainda sem confirmação, desde quando,
  e o id e a marca de cada um);
- os ids e a marca dos pedidos vistos nas últimas 24 h, com o horário em
  que o painel os viu, para o VERYS conferir, por loja, que cada um foi
  registrado e que a última atualização vista foi sincronizada.

O VERYS responde com a situação que ELE conferiu, por loja. O popup só
mostra "Sincronização comprovada" quando essa resposta, de um sinal dos
últimos 5 minutos, confirma todas as lojas; em qualquer outro caso mostra
"Sincronização NÃO comprovada" e o motivo.

Tudo vem do tráfego que o painel já faz: a extensão continua sem disparar
nenhuma requisição ao MI. No VERYS, a jornada do CRM só envia mensagens
quando esse sinal mostra a captura confiável; sem pedido novo (antes da
abertura, por exemplo) **não** é falha. O popup mostra o estado do painel
e o resultado do último sinal.

## Estrutura

- `manifest.json` — permissões mínimas; domínio fixo em
  `*.menuintegrado.com.br` (ver nota acima sobre por que deixou de ser
  configurável pelo usuário).
- `page-hook.js` — roda no MAIN world da página (só assim enxerga o mesmo
  `fetch`/`XMLHttpRequest` que o Menu Integrado usa); observa respostas,
  nunca modifica.
- `content-script.js` — ponte entre a página e a extensão (isolated
  world, o único que fala com `chrome.runtime`).
- `background.js` — service worker; envia o pedido capturado para o
  VERYS Connect e mantém as estatísticas do popup.
- `popup.html`/`popup.js` — status em tempo real.
- `options.html`/`options.js` — configuração (URL do Menu Integrado,
  endpoint, token).

## v1.8.0 — sincronização sem abrir o pedido

Até a v1.7.x o pedido só chegava ao VERYS quando alguém abria o detalhe no
painel. A v1.8.0 faz **consulta de leitura** do detalhe, usando a sessão já
aberta do painel:

- **Só GET**, no mesmo endereço de detalhe que o próprio painel usa (aprendido
  da primeira vez que um detalhe é aberto; guardado só se não tiver token).
  Os cabeçalhos de sessão ficam apenas na memória da página do MI.
- **O que é consultado:** pedido novo ou alterado na lista do painel (JSON,
  fragmento HTML ou WebSocket — só objetos com cara de pedido ou atributos
  `data-order-*` / links `/orders/<uuid>`), pedidos em andamento a cada 4 min,
  e os pedidos que o **VERYS** pede para conferir na resposta do sinal
  (`paraConferir`: em andamento lá e sem sincronização há mais de 20 min, até
  72 h — recuperação depois de queda).
- **Frequência:** até 6 consultas por minuto (no máximo 2 de ids incertos),
  2,5 s entre elas; pausa 10 min em 401/403, 5 min em 429, 2 min em 5xx e
  1 min sem conexão. Entregue/cancelado para de ser consultado.
- **Popup:** "Painel conectado" separado de "Pedidos sincronizados".

Retorno à versão anterior: extrair o pacote da v1.7.1 por cima da mesma pasta
e recarregar a extensão (as configurações ficam).
