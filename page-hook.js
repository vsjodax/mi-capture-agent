// Roda no MAIN world da página do Menu Integrado (não no isolated world de
// extensão) — só assim consegue enxergar o MESMO window.fetch/XHR que o
// próprio Menu Integrado usa para conversar com o backend dele. NUNCA
// modifica o comportamento da chamada (sempre repassa a resposta original
// intacta para quem pediu) — só observa, em paralelo, o que já ia
// acontecer de qualquer forma. Nunca clica em nada, nunca altera pedido.
//
// Única exceção, v1.8.0 (autorizada em 20/11/2026): CONSULTA DE LEITURA do
// detalhe do pedido, a pedido do service worker (que controla a frequência),
// usando a sessão já aberta do painel. Só GET, só no MESMO endereço de
// detalhe que o próprio painel usa (aprendido de uma resposta real dele),
// com os cabeçalhos que o painel mandou — guardados só na memória desta
// página, nunca enviados à extensão nem ao VERYS. Motivo: sem alguém abrir o
// pedido, nenhuma mudança (status, motoboy, pagamento) chegava ao VERYS.
//
// Duas formas reais de pedido confirmadas contra tráfego real:
//
// 1) Objeto plano (ou array deles), calibrado em 2026-07-25:
//    { id, displayId, createdAt, salesChannel, merchant: {id, name},
//      customer: {id, name, phone: {number}}, items: [...], total: {...} }
//
// 2) Tela de detalhe do pedido (calibrado em 2026-07-27): a resposta é só
//    { detailsHTML: "<div>...</div>" } — um HTML pronto pra exibir, SEM
//    dado estruturado direto. Mas escondido dentro desse HTML existe um
//    componente React (data-name="CompleteOrder") cujo atributo
//    data-attributes carrega o pedido INTEIRO como JSON (cliente,
//    telefone, endereço completo, itens, pagamentos, motoboy, cupom) —
//    é de lá que os dados são extraídos abaixo, normalizados pro mesmo
//    formato do caso (1) antes de notificar.
(() => {
  const CHANNEL = 'verys-mi-capture';

  function pareceUmPedido(obj) {
    if (!obj || typeof obj !== 'object') return false;
    return typeof obj.id === 'string'
      && obj.customer && typeof obj.customer === 'object'
      && obj.merchant && typeof obj.merchant === 'object';
  }

  function notificar(pedido) {
    window.postMessage({ channel: CHANNEL, payload: pedido }, '*');
  }

  // Extrai o bloco de dados estruturados escondido dentro do detailsHTML.
  // O valor do atributo vem com entities HTML (&quot; no lugar de ") em
  // vez de aspas literais, por isso o decode manual antes do JSON.parse.
  function decodificarAtributo(valor) {
    return valor
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function extrairOrderDoDetailsHTML(html) {
    const match = html.match(/data-name="CompleteOrder"\s+data-attributes="([^"]*)"/);
    if (!match) return null;
    const decodificado = decodificarAtributo(match[1]);
    try {
      const parsed = JSON.parse(decodificado);
      return parsed && parsed.order ? parsed.order : null;
    } catch {
      return null;
    }
  }

  // merchant.name usa rootResource.slug (ex.: "hiperchefpizza") em vez de
  // um nome de exibição — é um identificador estável, sem variação de
  // digitação, e é o que fica configurado em mi_marcas_lojas no VERYS.
  //
  // `order.code` é o código INTERNO do Menu Integrado (o "#537420" que
  // aparece no canto do card) — usado como displayId/id_externo (dedup),
  // NUNCA como o código exibido ao operador. O "Código iFood" real (ex.:
  // "9389", o número que o operador confere contra o app do iFood) só
  // aparece na tela de detalhe, como TEXTO puro renderizado (não é campo
  // do JSON do pedido) — extraído à parte por extrairCodigoIfood, calibrado
  // em 2026-07-29 contra tráfego real.
  // Forma de pagamento — vem em order.payments[0] (calibrado contra
  // tráfego real em 2026-07-29): provider.sku "marketplace" = já pago no
  // app do iFood; "delivery" = a receber na entrega (dinheiro/maquininha).
  // Só a tela de detalhe traz isso (lista não tem `payments`).
  //
  // isPrepaid só funciona pro canal iFood (provider.sku é um conceito de
  // marketplace) — pedido de site/platform sempre volta isPrepaid=false,
  // mesmo pago online no checkout (achado real 2026-08-10, confirmado
  // contra ~25 pedidos reais de site: isPrepaid=false em 100% deles,
  // independente da forma). `order.missingPayment` (chave solta no
  // objeto raiz, achada via _debugMotoboy.todasAsChaves) é candidato a
  // sinal universal de pagamento pendente/feito, mas AINDA NÃO
  // CALIBRADO contra valor real — só captura por enquanto, não decide
  // nada ainda. Não remover até confirmar o valor real contra um
  // pedido de site conhecidamente pago (Pix) e um conhecidamente "na
  // entrega", e então usar pra status_pagamento do canal site também.
  function normalizarPagamento(order) {
    const pagamento = order.payments?.[0];
    if (!pagamento) return undefined;
    return {
      methodLabel: pagamento.methodLabel ?? null,
      isPrepaid: pagamento.provider?.sku === 'marketplace',
      needsChange: !!pagamento.needsChange,
      changeFor: pagamento.changeFor ?? null,
      missingPayment: typeof order.missingPayment === 'boolean' ? order.missingPayment : null,
    };
  }

  // Endereço de entrega — campos estruturados no objeto raiz do pedido
  // (street/number/complement/neighborhood/reference), confirmado contra
  // tráfego real em 2026-07-29. Só a tela de detalhe traz isso (lista não
  // tem esses campos) — pedidos capturados só pela lista ficam sem
  // endereço até serem abertos na tela de detalhe (mesma limitação já
  // conhecida do Código iFood/forma de pagamento).
  function normalizarEndereco(order) {
    const temAlgo = order.street || order.neighborhood || order.address;
    if (!temAlgo) return undefined;
    return {
      rua: order.street ?? null,
      numero: order.number ?? null,
      complemento: order.complement ?? null,
      bairro: order.neighborhood ?? null,
      referencia: order.reference ?? null,
      cidade: order.city ?? null,
    };
  }

  // Motoboy — order.motoboy identificado em 2026-08-10 contra um pedido
  // real (Poliana, #238097): {name, mobilePhone, uuid, cost, ...}, com
  // mobilePhone batendo exatamente com o telefone do mesmo entregador
  // (Valmir Silva) visto em outro pedido no mesmo dia. Nome do motoboy
  // no MI é o mesmo cadastrado no VERYS (entregadores.nome) — dá pra
  // gravar direto em pedidos.motoboy_nome sem mapeamento extra.
  // Ainda calibrado contra só 1 pedido real — mantém capturarDebugMotoboy
  // ativo mais uma rodada como rede de segurança até confirmar contra
  // mais alguns pedidos com motoboy atribuído.
  function normalizarMotoboy(order) {
    const m = order.motoboy;
    if (!m || typeof m !== 'object') return undefined;
    return {
      nome: m.name ?? null,
      telefone: m.mobilePhone ?? null,
      uuid: m.uuid ?? null,
      custo: typeof m.cost === 'number' ? m.cost : null,
    };
  }

  // Código do cupom aplicado no pedido — `order.couponCode`, chave
  // confirmada presente em 100% dos pedidos reais (2.713 em 30 dias, via
  // _debugMotoboy.todasAsChaves, levantamento 2026-11-19). O VALOR nunca foi
  // observado (payload_bruto só guarda os nomes das chaves), então só aceita
  // texto não vazio: qualquer outro formato (null, número, objeto) vira null,
  // nunca um valor inventado. Alimenta pedidos.cupom_codigo no VERYS
  // (ingest-mi-order) para a atribuição "cupom comprovado" da jornada do CRM.
  // `order.coupon` (objeto, só em alguns pedidos) e `couponDiscount` ficam de
  // fora até o formato real ser conferido.
  function normalizarCupom(order) {
    const codigo = typeof order.couponCode === 'string' ? order.couponCode.trim() : '';
    return codigo ? codigo : null;
  }

  // Valores que o MI informa SEPARADAMENTE no pedido (frete, taxa de serviço,
  // descontos). Até 18/10/2026 uma instalação na loja enviava
  // freightPrice/serviceFee/discount, mas nenhuma versão deste repositório
  // enviava -- desde a atualização de 19-20/10 o VERYS passou a gravar
  // taxa_entrega = 0 em todo pedido. Conferido em 2.856 pedidos reais
  // (set/2026 a 18/10): total = subtotal + freightPrice + serviceFee -
  // discount em 100% deles. `total`/`subtotal` continuam exatamente como
  // antes (o total original do pedido nunca muda aqui).
  //
  // Só envia valor que vier como NÚMERO finito: campo ausente (ex.: captura
  // pela LISTA, que não traz esses campos) continua AUSENTE no payload --
  // nunca vira 0. Zero só quando o próprio MI informa zero (frete grátis).
  const CAMPOS_DESCONTO_DETALHE = [
    'couponDiscount', 'externalDiscount', 'manualDiscount', 'marketplaceDiscount', 'nextOrderDiscount',
    'paymentDiscount', 'paymentMethodDiscount', 'promotionDiscount', 'sponsorDiscount', 'cashback',
  ];
  const CAMPOS_OUTRAS_TAXAS = ['tip', 'minOrderFee', 'couvert', 'donation'];

  function numeroInformado(valor) {
    return typeof valor === 'number' && Number.isFinite(valor) ? valor : undefined;
  }

  function camposNumericos(order, campos) {
    const resultado = {};
    campos.forEach((campo) => {
      const valor = numeroInformado(order[campo]);
      if (valor !== undefined) resultado[campo] = valor;
    });
    return Object.keys(resultado).length > 0 ? resultado : undefined;
  }

  function normalizarTotal(order) {
    const total = { subTotal: order.subtotal, orderAmount: order.total };
    const frete = numeroInformado(order.freightPrice);
    if (frete !== undefined) total.freightPrice = frete;
    const taxaServico = numeroInformado(order.serviceFee);
    if (taxaServico !== undefined) total.serviceFee = taxaServico;
    const desconto = numeroInformado(order.discount);
    if (desconto !== undefined) total.discount = desconto;
    // Detalhe dos descontos e outras taxas: só para conferência (fica no
    // payload_bruto do VERYS) -- nenhum destes entra no total aqui.
    const descontosDetalhe = camposNumericos(order, CAMPOS_DESCONTO_DETALHE);
    if (descontosDetalhe) total.descontosDetalhe = descontosDetalhe;
    const outrasTaxas = camposNumericos(order, CAMPOS_OUTRAS_TAXAS);
    if (outrasTaxas) total.outrasTaxas = outrasTaxas;
    return total;
  }

  // DIAGNÓSTICO TEMPORÁRIO — mantido como rede de segurança enquanto
  // normalizarMotoboy() é confirmado contra mais pedidos reais (captura
  // passa pelo ingest-mi-order sem mudança nenhuma, já que ele grava
  // mi_pedidos_capturados.payload_bruto inteiro — dá pra consultar
  // direto no banco). REMOVER quando normalizarMotoboy() estiver
  // confirmado contra tráfego real o suficiente.
  function capturarDebugMotoboy(order) {
    const candidatos = {};
    const padraoMotoboy = /moto|driver|courier|entreg|delivery.?(person|man)/i;
    Object.keys(order).forEach((chave) => {
      if (padraoMotoboy.test(chave)) candidatos[chave] = order[chave];
    });
    return { todasAsChaves: Object.keys(order), candidatos };
  }

  // DIAGNÓSTICO TEMPORÁRIO (investigação 2026-11-05) — mesmo padrão e
  // mesmo motivo de capturarDebugMotoboy: dá pra consultar o resultado
  // direto em mi_pedidos_capturados.payload_bruto, sem precisar publicar
  // nada. Objetivo: achar qual propriedade do pedido real do MI distingue
  // Balcão/Telefone/WhatsApp/Site/marketplace e Delivery/Retirar no local
  // -- salesChannel sozinho (testado contra tráfego real em 2026-11-05)
  // não distingue (Balcão e retirada-iFood usam o mesmo valor 'counter'),
  // e deliveryMethod/tableName vieram null mesmo num pedido de teste criado
  // explicitamente como Balcão + Retirar no local.
  //
  // `valoresReais`: só campos confirmadamente estruturados (enum curto de
  // catálogo interno do MI ou booleano) -- nunca texto digitado por
  // cliente/operador, nunca dado de pagamento. `channel` é o MESMO valor
  // que já vira `salesChannel` abaixo (duplicado aqui só pra manter os dois
  // nomes pedidos lado a lado no diagnóstico, sem mudar o que é enviado).
  //
  // `estruturaSomente`: campos candidatos que SÃO potencialmente texto
  // livre/dado sensível (observação do operador, referência de endereço,
  // dado de cartão, descrição livre) -- nunca grava o conteúdo, só se a
  // chave existe e qual o `typeof` do valor. Suficiente pra saber se vale
  // a pena investigar mais, sem guardar informação pessoal/financeira.
  //
  // REMOVER este bloco (e o campo _debugCanalModalidade abaixo) depois que
  // o mapeamento real de canal/modalidade estiver decidido e implementado.
  function capturarDebugCanalModalidade(order) {
    const valoresReais = {
      channel: order.channel ?? null,
      productChannel: order.productChannel ?? null,
      canUpdateSchedule: typeof order.canUpdateSchedule === 'boolean' ? order.canUpdateSchedule : null,
      needsCutlery: typeof order.needsCutlery === 'boolean' ? order.needsCutlery : null,
      onTrust: typeof order.onTrust === 'boolean' ? order.onTrust : null,
    };
    const estruturaSomente = {};
    ['observations', 'reference', 'card', 'description'].forEach((chave) => {
      const valor = order[chave];
      const ausente = valor === undefined || valor === null;
      estruturaSomente[chave] = { presente: !ausente, tipo: ausente ? null : typeof valor };
    });
    return { valoresReais, estruturaSomente };
  }

  function normalizarPedido(order) {
    return {
      id: order.uuid,
      displayId: order.code,
      createdAt: order.createdAt,
      salesChannel: order.channel,
      // Canal do produto ('internal' = manual/Balcão-Telefone, 'marketplace'
      // = iFood/99Food/etc.) -- mapeamento decidido em 2026-11-05, promovido
      // pra nível raiz (mesmo padrão de deliveryMethod/tableName acima) pra
      // ingest-mi-order poder ler payload.productChannel direto. Continua
      // também em _debugCanalModalidade.valoresReais.productChannel (não
      // duplicar lógica, só o valor).
      productChannel: order.productChannel ?? null,
      merchant: { id: order.rootResource?.slug ?? '', name: order.rootResource?.slug ?? '' },
      customer: {
        id: order.customer?.uuid ?? '',
        name: order.customer?.name ?? '',
        phone: { number: order.mobilePhone ?? '' },
      },
      items: order.items ?? [],
      total: normalizarTotal(order),
      payment: normalizarPagamento(order),
      address: normalizarEndereco(order),
      motoboy: normalizarMotoboy(order),
      couponCode: normalizarCupom(order),
      // Pedido cancelado nunca chega a "Entregue" no histórico — sinal
      // direto do campo booleano do próprio pedido (sempre presente),
      // pra nunca depender só da tabela de histórico pra saber disso.
      cancelled: !!order.cancelled,
      // Modalidade de entrega (Delivery/Retirar no local/Servir na mesa) e
      // nome/número da mesa — chaves confirmadas presentes no objeto real
      // via _debugMotoboy.todasAsChaves (achado 2026-11-05), nunca extraídas
      // até agora. AINDA NÃO CALIBRADO contra tráfego real (não sabemos o
      // formato exato dos valores de deliveryMethod) — só captura por
      // enquanto, mesmo padrão de order.missingPayment acima: nunca decide
      // nada no Verys ainda, só observa. `?? null` em vez de omitir a chave
      // porque a tela de lista (que não passa por normalizarPedido) nunca
      // teve esses campos mesmo — aqui é só a tela de detalhe, onde a
      // ausência é tão informativa quanto a presença.
      deliveryMethod: order.deliveryMethod ?? null,
      tableName: order.tableName ?? null,
      _debugMotoboy: capturarDebugMotoboy(order),
      _debugCanalModalidade: capturarDebugCanalModalidade(order),
    };
  }

  // Código de ramal/extensão da ligação mascarada do iFood (número 0800
  // temporário + código pra transferir até o cliente real) — NÃO
  // CALIBRADO CONTRA TRÁFEGO REAL AINDA (diferente de todo o resto deste
  // arquivo). Melhor esforço: mesma técnica de extrairCodigoIfood (rótulo
  // + valor em <td class="pl-2">), testando alguns rótulos plausíveis.
  // Se o formato real do Menu Integrado for diferente, isto não vai achar
  // nada (undefined, nunca inventa um código) — precisa validar contra
  // pedido iFood real e ajustar os rótulos/regex abaixo.
  const ROTULOS_RAMAL = ['Ramal', 'Extensão', 'Código de acesso', 'Código de transferência'];

  function extrairRamalIfood(html) {
    for (const rotulo of ROTULOS_RAMAL) {
      const idx = html.indexOf(rotulo);
      if (idx < 0) continue;
      const trecho = html.slice(idx, idx + 400);
      const match = trecho.match(/<td class="pl-2">\s*([^<]+?)\s*<\/td>/);
      if (match) return match[1].trim();
    }
    return undefined;
  }

  // "Código iFood" vem como texto puro dentro de uma linha de tabela tipo:
  // <small>Código iFood</small></td><td class="pl-2">9389</td> — nunca
  // como campo JSON. Só existe pra pedidos do canal iFood (undefined pros
  // demais, o que é esperado). Usado só para EXIBIÇÃO (pedidos.codigo_ifood)
  // — nunca para identificar/deduplicar o pedido (isso continua sendo
  // displayId/order.code, estável entre a tela de lista e a de detalhe).
  function extrairCodigoIfood(html) {
    const idx = html.indexOf('Código iFood');
    if (idx < 0) return undefined;
    const trecho = html.slice(idx, idx + 400);
    const match = trecho.match(/<td class="pl-2">\s*([^<]+?)\s*<\/td>/);
    return match ? match[1].trim() : undefined;
  }

  // Histórico de status — mesma estrutura de tabela do Código iFood, texto
  // puro na tela de detalhe: linhas <small>Rótulo</small>...<td class="pl-2">
  // valor</td>. "Entrega prevista" é uma previsão, não um evento real —
  // tratada à parte (previsaoEntrega), nunca misturada no histórico.
  //
  // Formato do valor MUDOU (achado real em 2026-08-02, via captura de
  // diagnóstico contra tráfego real — regressão que começou por volta de
  // 2026-07-30): calibração original (2026-07-29) esperava "DD/MM HH:mm";
  // o Menu Integrado passou a mandar só "HH:mm" (sem data nenhuma), o que
  // fazia construirDataHistorico devolver null pra TODA linha, esvaziando
  // o histórico inteiro silenciosamente. Mantém suporte aos dois formatos
  // (nunca se sabe se volta) — "HH:mm" reconstrói a data a partir do dia
  // de criação do pedido (dataAncora), avançando 1 dia toda vez que um
  // horário aparece "voltando no tempo" em relação ao evento anterior
  // (sinal de virada de meia-noite entre uma etapa e outra).
  const ROTULOS_HISTORICO = ['Recebido', 'Produzindo', 'Produzido', 'Despachado', 'Enviado', 'Entregue'];

  function parseHoraOuDataHora(str) {
    // Pedido de dia anterior ao atual vem com ano de 4 dígitos
    // ("30/11/2025 22:32") — achado real 2026-08-04, pedido #931065 vinha
    // com essa data e a extração inteira falhava silenciosamente (nenhum
    // dos dois formatos abaixo batia, historico.length ficava 0). Checar
    // este formato ANTES do "DD/MM HH:MM" sem ano, senão o regex sem ano
    // casaria só um pedaço errado da string.
    const comDataEAno = str.match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/);
    if (comDataEAno) {
      const [, dia, mes, ano, hora, minuto] = comDataEAno;
      return { temData: true, temAno: true, dia: Number(dia), mes: Number(mes) - 1, ano: Number(ano), hora: Number(hora), minuto: Number(minuto) };
    }
    const comData = str.match(/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})/);
    if (comData) {
      const [, dia, mes, hora, minuto] = comData;
      return { temData: true, temAno: false, dia: Number(dia), mes: Number(mes) - 1, hora: Number(hora), minuto: Number(minuto) };
    }
    const soHora = str.match(/^(\d{2}):(\d{2})$/);
    if (soHora) {
      const [, hora, minuto] = soHora;
      return { temData: false, hora: Number(hora), minuto: Number(minuto) };
    }
    return null;
  }

  // v1.8.2 — data de cada etapa "HH:mm" SEM inventar (achado real 21/11/2026,
  // pedido #644539 criado 20/11 23:58: o MI não lista as etapas em ordem
  // cronológica, e a regra antiga "voltou no tempo em relação à linha
  // anterior = virou o dia" deixou Pronto/Enviado/Entregue de 00:10–00:15 em
  // 20/11 — ganho e caixa um dia antes). Regra nova, independente da ordem:
  //   * "Entregue": horário completo do próprio pedido (order.deliveredAt),
  //     quando existe — é a fonte exata;
  //   * demais etapas: dias candidatos com aquele HH:mm dentro da janela
  //     [criação − 30 min, entrega] (ou [criação − 30 min, agora] se ainda não
  //     entregue). Um candidato só = essa data. Nenhum (etapa mais de 30 min
  //     antes da criação ou depois da entrega) ou mais de um
  //     (agendado / mais de um dia) = AMBÍGUO: a etapa fica de fora;
  //   * "Entrega prevista" (estimativa): janela [criação − 30 min, criação +
  //     23 h 30]; fora disso, fica de fora.
  // Datas completas no HTML ("DD/MM HH:mm", "DD/MM/AAAA HH:mm") valem direto.
  // v1.8.3: sem exceção além dos 30 min (a 1.8.2 aceitava uma data única nas
  // 24 h antes da criação — com o relógio da loja alguns minutos atrás do MI,
  // isso devolvia uma etapa de 00:10 para o dia anterior, o mesmo defeito).
  const TOLERANCIA_ANTES_MS = 30 * 60 * 1000;
  const FOLGA_RELOGIO_MS = 10 * 60 * 1000;
  const DIA_MS = 24 * 60 * 60 * 1000;

  function candidatosNaJanela(base, hora, minuto, de, ate) {
    const saida = [];
    for (let k = -2; k <= 7; k++) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + k, hora, minuto);
      if (d.getTime() >= de && d.getTime() <= ate) saida.push(d);
    }
    return saida;
  }

  function extrairHistoricoStatus(html, dataAncora, entregueEm = null, agora = new Date()) {
    const historico = [];
    let previsaoEntrega = null;
    let ambiguos = 0;
    const linhaRegex = /<small>([^<]+)<\/small>\s*<\/td>\s*<td class="pl-2">\s*([^<]+?)\s*<\/td>/g;
    let match;

    const diaCorrente = new Date(dataAncora.getFullYear(), dataAncora.getMonth(), dataAncora.getDate());
    const criacao = dataAncora.getTime();
    const fim = entregueEm ? entregueEm.getTime() : agora.getTime();
    // Folga no fim da janela: 1 min sobre a entrega (horário do próprio MI);
    // 10 min sobre "agora" (relógio do computador da loja pode estar atrás do
    // MI). Minutos, nunca um dia: não cria uma segunda data possível.
    const folgaFim = entregueEm ? 60 * 1000 : FOLGA_RELOGIO_MS;

    while ((match = linhaRegex.exec(html)) !== null) {
      const rotulo = match[1].trim();
      const valor = match[2].trim();
      const ehEventoSequencial = ROTULOS_HISTORICO.includes(rotulo);
      const ehPrevisao = rotulo === 'Entrega prevista';
      if (!ehEventoSequencial && !ehPrevisao) continue;

      const parsed = parseHoraOuDataHora(valor);
      if (!parsed) continue;

      let dataEvento;
      if (parsed.temData) {
        // Ano explícito no HTML (pedido de dia anterior) é sempre mais
        // confiável que o ano de dataAncora — usa direto, sem depender de
        // heurística de virada de ano/mês.
        const ano = parsed.temAno ? parsed.ano : dataAncora.getFullYear();
        dataEvento = new Date(ano, parsed.mes, parsed.dia, parsed.hora, parsed.minuto);
      } else if (rotulo === 'Entregue' && entregueEm) {
        dataEvento = entregueEm;
      } else if (rotulo === 'Recebido' && candidatosNaJanela(diaCorrente, parsed.hora, parsed.minuto, criacao - TOLERANCIA_ANTES_MS, criacao + TOLERANCIA_ANTES_MS).length === 1) {
        // Recebido = aceite, colado à criação: janela estreita (±30 min) tem
        // uma data só, mesmo em pedido agendado para outro dia.
        dataEvento = candidatosNaJanela(diaCorrente, parsed.hora, parsed.minuto, criacao - TOLERANCIA_ANTES_MS, criacao + TOLERANCIA_ANTES_MS)[0];
      } else if (ehEventoSequencial) {
        const naJanela = candidatosNaJanela(diaCorrente, parsed.hora, parsed.minuto, criacao - TOLERANCIA_ANTES_MS, fim + folgaFim);
        if (naJanela.length === 1) {
          dataEvento = naJanela[0];
        } else {
          // Nenhuma data na janela (etapa > 30 min antes da criação, ou depois
          // da entrega/agora) ou mais de uma (agendado, mais de um dia): fica
          // de fora — nunca inventa.
          ambiguos += 1;
          continue;
        }
      } else {
        const naJanela = candidatosNaJanela(diaCorrente, parsed.hora, parsed.minuto, criacao - TOLERANCIA_ANTES_MS, criacao + DIA_MS - TOLERANCIA_ANTES_MS - 1);
        if (naJanela.length !== 1) { ambiguos += 1; continue; }
        dataEvento = naJanela[0];
      }

      if (isNaN(dataEvento.getTime())) continue;
      const iso = dataEvento.toISOString();

      if (ehEventoSequencial) {
        historico.push({ status: rotulo, timestamp: iso });
      } else if (rotulo === 'Entrega prevista') {
        previsaoEntrega = iso;
      }
    }
    // Entregue sem linha no HTML, mas com o horário no próprio pedido: usa.
    if (entregueEm && !historico.some((h) => h.status === 'Entregue')) {
      historico.push({ status: 'Entregue', timestamp: entregueEm.toISOString() });
    }
    // Ordem das ETAPAS (v1.11.0): o MI não as lista em ordem, e o VERYS usa a
    // última como situação atual do pedido.
    historico.sort((a, b) => ROTULOS_HISTORICO.indexOf(a.status) - ROTULOS_HISTORICO.indexOf(b.status));
    return { historico, previsaoEntrega, ambiguos };
  }

  // order.deliveredAt (horário completo do MI) só vale se for data válida e não
  // anterior à criação (com a mesma tolerância).
  function horarioDeEntrega(order, dataAncora) {
    if (typeof order.deliveredAt !== 'string') return null;
    const d = new Date(order.deliveredAt);
    if (Number.isNaN(d.getTime()) || d.getTime() < dataAncora.getTime() - TOLERANCIA_ANTES_MS) return null;
    return d;
  }

  // Devolve true quando reconheceu e emitiu um pedido completo (detalhe).
  // `origem` ('painel' = resposta que o painel pediu; 'consulta' = consulta
  // automática da v1.8.0) vai no payload só para medir a cobertura.
  function tentarExtrairEEmitir(url, texto, origem = 'painel') {
    try {
      const json = JSON.parse(texto);
      if (Array.isArray(json)) {
        json.filter(pareceUmPedido).forEach(notificar);
        emitirResumosDaLista(json);
        return false;
      }
      if (pareceUmPedido(json)) {
        notificar(json);
        return false;
      }
      if (json && typeof json.detailsHTML === 'string') {
        const order = extrairOrderDoDetailsHTML(json.detailsHTML);
        if (order) {
          if (origem === 'painel') aprenderModeloDetalhe(url, order);
          const pedido = normalizarPedido(order);
          pedido._origemCaptura = origem;
          const codigoIfood = extrairCodigoIfood(json.detailsHTML);
          if (codigoIfood) pedido.ifoodCode = codigoIfood;
          const ramal = extrairRamalIfood(json.detailsHTML);
          if (ramal) pedido.customer.phone.extension = ramal;
          const dataAncora = order.createdAt ? new Date(order.createdAt) : new Date();
          const { historico, previsaoEntrega, ambiguos } = extrairHistoricoStatus(json.detailsHTML, dataAncora, horarioDeEntrega(order, dataAncora), new Date());
          if (historico.length > 0) pedido.statusHistory = historico;
          if (ambiguos > 0) pedido._historicoAmbiguo = ambiguos; // etapas sem data segura (não enviadas)
          if (previsaoEntrega) pedido.previsaoEntrega = previsaoEntrega;
          notificar(pedido);
          return true;
        }
        return false;
      }
      emitirResumosDaLista(json);
    } catch {
      // Resposta não é JSON. Se for fragmento HTML do próprio MI, procura ids
      // de pedido nos atributos (v1.8.0); qualquer outra coisa é ignorada.
      try {
        if (typeof texto === 'string' && ehDoMenuIntegrado(url) && pareceHtml(texto)) emitirResumosDoHtml(texto);
      } catch {
        // Idem.
      }
    }
    return false;
  }

  // --- Lista de pedidos (v1.8.0) ---
  // A lista que o painel atualiza sozinho não traz cliente/pagamento/endereço,
  // mas diz QUAIS pedidos existem e quando mudam. Daqui sai só, por pedido:
  // id, código, marca e uma ASSINATURA (hash) dos campos de andamento — nunca
  // nome, telefone ou endereço. O service worker usa isso para decidir qual
  // detalhe consultar. Reconhecimento genérico (objeto com `uuid` e `code` ou
  // algum campo de status), calibrado pelo diagnóstico da v1.7.1.
  const CHAVE_ANDAMENTO = /status|step|stage|deliveredAt|dispatch|ready|cancel|motoboy|updatedAt|finished|concluded/i;

  function hashTexto(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  // Restrito a objetos com cara de PEDIDO do MI: `uuid` + `code` (o "#537420")
  // + ao menos 2 marcas de pedido (as mesmas chaves do pedido real, ver
  // _debugMotoboy.todasAsChaves). Cliente, motoboy, item ou produto (que
  // também têm uuid) não passam — nunca viram consulta.
  // payments/items/restaurantSlug/dispatched: lista real do painel
  // (/panel/franchises/<conta>/orders/to_dispatch, diagnóstico de 21/11/2026).
  const MARCAS_DE_PEDIDO = ['rootResource', 'channel', 'createdAt', 'customer', 'subtotal', 'total', 'items', 'statusMessage', 'deliveryMethod', 'productChannel', 'cancelled', 'payments', 'restaurantSlug', 'dispatched'];

  function resumoDaLista(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    if (typeof item.uuid !== 'string' || !UUID_RE.test(item.uuid) || item.uuid.length !== 36) return null;
    if (!(typeof item.code === 'string' || typeof item.code === 'number') || !/^\d{3,12}$/.test(String(item.code))) return null;
    const chaves = Object.keys(item).filter((k) => CHAVE_ANDAMENTO.test(k)).sort();
    const marcas = MARCAS_DE_PEDIDO.filter((k) => item[k] !== undefined).length;
    const statusComDono = chaves.some((k) => /status/i.test(k)) && (typeof item.customer === 'object' || typeof item.rootResource === 'object');
    if (marcas < 2 && !statusComDono) return null;
    const assinatura = hashTexto(JSON.stringify(chaves.map((k) => [k, item[k]])));
    const codigo = typeof item.code === 'string' || typeof item.code === 'number' ? String(item.code).slice(0, 32) : null;
    const slug = typeof item.rootResource?.slug === 'string' ? item.rootResource.slug : (typeof item.restaurantSlug === 'string' ? item.restaurantSlug : null);
    const marca = slug ? slug.slice(0, 120) : null;
    return { id: item.uuid, codigo, marca, assinatura, origem: 'json', criadoEm: typeof item.createdAt === 'string' ? item.createdAt.slice(0, 40) : null };
  }

  function coletarResumos(v, prof, saida) {
    if (prof < 0 || saida.length >= 300 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const item of v) {
        const r = resumoDaLista(item);
        if (r) saida.push(r);
        else coletarResumos(item, prof - 1, saida);
        if (saida.length >= 300) return;
      }
      return;
    }
    const r = resumoDaLista(v);
    if (r) { saida.push(r); return; }
    for (const k of Object.keys(v)) coletarResumos(v[k], prof - 1, saida);
  }

  function emitirResumosDaLista(json) {
    try {
      const itens = [];
      coletarResumos(json, 3, itens);
      if (itens.length > 0) window.postMessage({ channel: CHANNEL, tipo: 'lista_pedidos', itens }, '*');
    } catch {
      // Nunca interfere no painel.
    }
  }

  // Achado de 21/11/2026 (loja, v1.7.1): as respostas que o painel recebe
  // sozinho não eram JSON nem HTML com componente — o diagnóstico ficou vazio.
  // O painel pode atualizar a lista por HTML simples (fragmento) ou por
  // WebSocket. Nesses casos, o pedido aparece como um UUID dentro de atributo
  // (href/data-*). Esses ids saem marcados `incerto`: o service worker consulta
  // UMA vez; se o detalhe não for de pedido, o id é descartado para sempre.
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const ATRIBUTO_COM_UUID = /\s([\w:-]{1,40})\s*=\s*["']([^"']{0,300})["']/g;

  // Só aceita UUID em atributo que diga que é PEDIDO: nome com order/pedido
  // (data-order-id, data-order-uuid…) cujo valor é só o UUID, ou link/rota
  // .../orders/<uuid> ou .../pedidos/<uuid>. UUID de cliente, produto, loja,
  // imagem ou qualquer outro atributo é ignorado — nunca vira consulta.
  const ROTA_DE_PEDIDO = /\/(orders?|pedidos?)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=$|[/?#.])/i;
  const NOME_DE_PEDIDO = /^data-(order|pedido)[\w-]*$/i;

  function idDePedidoNoAtributo(nome, valor) {
    const v = valor.trim();
    if (NOME_DE_PEDIDO.test(nome) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return v.toLowerCase();
    if (/^(href|data-[\w-]*(url|href|link|path)[\w-]*|action)$/i.test(nome)) {
      const r = v.match(ROTA_DE_PEDIDO);
      if (r) return r[2].toLowerCase();
    }
    return null;
  }

  function resumosDoHtml(html) {
    // Ocorrências (posição, id) em ordem; cada pedido fica com o trecho entre
    // o fim do pedido anterior e o começo do seguinte (o "card" dele).
    const ocorrencias = [];
    let m;
    ATRIBUTO_COM_UUID.lastIndex = 0;
    while ((m = ATRIBUTO_COM_UUID.exec(html)) && ocorrencias.length < 3000) {
      const id = idDePedidoNoAtributo(m[1], m[2]);
      if (id) ocorrencias.push({ ini: m.index, fim: m.index + m[0].length, id });
    }
    const blocos = [];
    for (const o of ocorrencias) {
      const ultimo = blocos[blocos.length - 1];
      if (ultimo && ultimo.id === o.id) ultimo.fim = o.fim;
      else blocos.push({ id: o.id, ini: o.ini, fim: o.fim });
    }
    const itens = new Map();
    blocos.forEach((b, i) => {
      if (itens.size >= 300) return;
      const de = Math.max(i === 0 ? 0 : blocos[i - 1].fim, b.ini - 1500);
      const ate = Math.min(i === blocos.length - 1 ? html.length : blocos[i + 1].ini, b.fim + 1500);
      // Sem horários (o relógio do card muda sozinho). Só o hash sai daqui.
      const bruto = html.slice(de, ate);
      // Data do card (v1.10.3): atributo datetime="…" ISO, quando o MI manda.
      const dt = bruto.match(/\sdatetime\s*=\s*["'](\d{4}-\d{2}-\d{2}T[^"']{4,30})["']/i);
      const trecho = bruto.replace(/\sdatetime\s*=\s*["'][^"']*["']/gi, '').replace(/\d{1,2}:\d{2}(:\d{2})?/g, '');
      const anterior = itens.get(b.id);
      itens.set(b.id, { id: b.id, codigo: null, marca: null, assinatura: hashTexto((anterior ? anterior.assinatura : '') + trecho), criadoEm: anterior?.criadoEm || (dt && !Number.isNaN(Date.parse(dt[1])) ? dt[1].slice(0, 40) : null), origem: 'html', incerto: true });
    });
    return [...itens.values()];
  }

  function emitirResumosDoHtml(texto) {
    try {
      const itens = resumosDoHtml(texto);
      if (itens.length > 0) window.postMessage({ channel: CHANNEL, tipo: 'lista_pedidos', itens }, '*');
    } catch {
      // Idem.
    }
  }

  // Esqueleto de HTML para o diagnóstico: nomes de tags e de atributos (e
  // quais atributos carregam UUID) — nunca texto nem valores.
  function esqueletoHtml(html) {
    const tags = new Set();
    const atributos = new Map();
    let uuids = 0;
    for (const t of html.matchAll(/<([a-zA-Z][\w-]{0,30})/g)) { if (tags.size < 30) tags.add(t[1].toLowerCase()); }
    ATRIBUTO_COM_UUID.lastIndex = 0;
    let m;
    while ((m = ATRIBUTO_COM_UUID.exec(html))) {
      const nome = m[1].toLowerCase();
      const comUuid = UUID_RE.test(m[2]);
      if (comUuid) uuids += 1;
      if (atributos.size < 40 || atributos.has(nome)) atributos.set(nome, atributos.get(nome) || comUuid);
    }
    const attrs = [...atributos].map(([n, u]) => (u ? `${n}(:uuid)` : n)).join(',');
    return `htmlsimples[tags:${[...tags].join(',')};attrs:${attrs};uuids:${uuids}]`;
  }

  function pareceHtml(texto) {
    return /^\s*</.test(texto) || /<(div|tr|li|a|span|turbo-stream|template)[\s>]/i.test(texto.slice(0, 2000));
  }

  // --- Consulta automática do detalhe (v1.8.0) ---
  // Modelo do endereço de detalhe: aprendido da URL de uma resposta REAL de
  // detalhe que o painel pediu (o id do pedido aparece nela). Fica na memória;
  // para a extensão sai só o modelo SEM parâmetros de consulta que não sejam o
  // próprio id (nunca token/sessão), para sobreviver a um recarregamento.
  const CABECALHO_SEGREDO = /^(cookie|content-length|content-type|host)$/i;
  const cabecalhosDoPainel = new Map(); // origem -> { nome: valor } — só memória desta página
  let modeloDetalhe = null; // { url: 'https://…/{id}…', campo: 'uuid'|'code' }

  function lembrarCabecalhos(url, metodo, cabecalhos) {
    try {
      if (!ehDoMenuIntegrado(url) || String(metodo || 'GET').toUpperCase() !== 'GET' || !cabecalhos) return;
      const copia = {};
      const pares = typeof cabecalhos.forEach === 'function' && !Array.isArray(cabecalhos)
        ? (() => { const p = []; cabecalhos.forEach((v, k) => p.push([k, v])); return p; })()
        : Array.isArray(cabecalhos) ? cabecalhos : Object.entries(cabecalhos);
      for (const [k, v] of pares) if (typeof k === 'string' && typeof v === 'string' && !CABECALHO_SEGREDO.test(k)) copia[k] = v;
      const base = typeof location !== 'undefined' ? location.href : 'https://painel.menuintegrado.com.br/';
      if (Object.keys(copia).length > 0) cabecalhosDoPainel.set(new URL(url, base).origin, copia);
    } catch {
      // Idem.
    }
  }

  function aprenderModeloDetalhe(url, order) {
    try {
      const base = typeof location !== 'undefined' ? location.href : 'https://painel.menuintegrado.com.br/';
      const u = new URL(url, base);
      if (!ehDoMenuIntegrado(u.href)) return;
      const candidatos = [['uuid', order.uuid], ['code', order.code]].filter(([, v]) => (typeof v === 'string' || typeof v === 'number') && String(v).length >= 4);
      for (const [campo, valor] of candidatos) {
        const v = String(valor);
        const segmentos = u.pathname.split('/');
        // O id pode ser o segmento inteiro ou parte dele — a rota real do MI
        // (21/11/2026) é /panel/franchises/<conta>/orders/<uuid>.json.
        const comId = (seg) => seg === v || (seg.startsWith(v) && /^[.][A-Za-z0-9]{1,8}$/.test(seg.slice(v.length)));
        const noCaminho = segmentos.some(comId);
        const paramsComId = [...u.searchParams.entries()].filter(([, pv]) => pv === v).map(([pk]) => pk);
        if (!noCaminho && paramsComId.length === 0) continue;
        const caminho = segmentos.map((s) => (comId(s) ? `{id}${s.slice(v.length)}` : s)).join('/');
        const params = [...u.searchParams.entries()].map(([pk, pv]) => [pk, pv === v ? '{id}' : pv]);
        const consulta = params.map(([pk, pv]) => `${encodeURIComponent(pk)}=${pv === '{id}' ? '{id}' : encodeURIComponent(pv)}`).join('&');
        modeloDetalhe = { url: `${u.origin}${caminho}${consulta ? `?${consulta}` : ''}`, campo };
        // Para guardar fora da página: só se todo parâmetro de consulta for o
        // próprio id (nada de token/sessão em chrome.storage).
        if (params.every(([, pv]) => pv === '{id}')) {
          window.postMessage({ channel: CHANNEL, tipo: 'modelo_detalhe', modelo: modeloDetalhe }, '*');
        }
        return;
      }
    } catch {
      // Idem.
    }
  }

  function urlDoDetalhe(modelo, pedido) {
    const valor = modelo.campo === 'code' ? pedido.codigo : pedido.id;
    if (typeof valor !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(valor)) return null;
    const url = modelo.url.split('{id}').join(encodeURIComponent(valor));
    return ehDoMenuIntegrado(url) ? url : null;
  }

  // Consulta sem resposta em 30 s é cancelada (v1.11.0): antes, uma resposta que
  // nunca chegava parava todas as consultas até alguém recarregar a aba.
  const CONSULTA_LIMITE_MS = 30 * 1000;
  async function consultarMi(url, accept) {
    const limite = typeof AbortController === 'function' ? new AbortController() : null;
    const relogio = limite ? setTimeout(() => limite.abort(), CONSULTA_LIMITE_MS) : null;
    try {
      const resposta = await fetchOriginal.call(window, url, {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: accept, ...(cabecalhosDoPainel.get(new URL(url).origin) || {}) },
        ...(limite ? { signal: limite.signal } : {}),
      });
      registrarRespostaPainel(url, resposta.status, resposta.redirected ? resposta.url : null);
      const texto = await resposta.text();
      registrarEstrutura(url, resposta.status, texto);
      return { status: resposta.status, texto };
    } finally {
      if (relogio !== null) clearTimeout(relogio);
    }
  }

  const ESPACO_ENTRE_CONSULTAS_MS = 2500;
  let consultando = false;

  async function consultarDetalhes(pedidos, modeloGuardado) {
    if (consultando) return;
    consultando = true;
    try {
      for (let i = 0; i < pedidos.length && i < 10; i++) {
        const pedido = pedidos[i];
        const modelo = modeloDetalhe || modeloGuardado;
        const url = modelo && typeof modelo.url === 'string' ? urlDoDetalhe(modelo, pedido) : null;
        if (!url) {
          window.postMessage({ channel: CHANNEL, tipo: 'detalhe_resultado', id: pedido.id, status: 0, reconhecido: false, motivo: 'sem_modelo' }, '*');
          continue;
        }
        if (i > 0) await new Promise((r) => setTimeout(r, ESPACO_ENTRE_CONSULTAS_MS));
        let status = 0;
        let reconhecido = false;
        let motivo = null;
        try {
          const resposta = await consultarMi(url, 'application/json, text/plain, */*');
          status = resposta.status;
          const texto = resposta.texto;
          if (status >= 200 && status <= 299) reconhecido = tentarExtrairEEmitir(url, texto, 'consulta');
          if (!reconhecido) motivo = status >= 200 && status <= 299 ? 'formato_desconhecido' : `http_${status}`;
        } catch {
          motivo = 'erro_rede';
        }
        window.postMessage({ channel: CHANNEL, tipo: 'detalhe_resultado', id: pedido.id, status, reconhecido, motivo }, '*');
        if (status === 401 || status === 403 || status === 429 || status >= 500 || motivo === 'erro_rede') break; // o service worker pausa
      }
    } finally {
      consultando = false;
    }
  }

  if (typeof window.addEventListener === 'function') window.addEventListener('message', (event) => {
    try {
      if (event.source !== window || !event.data || event.data.channel !== CHANNEL) return;
      if (event.data.tipo !== 'buscar_detalhes' || !Array.isArray(event.data.pedidos)) return;
      const pedidos = event.data.pedidos
        .filter((p) => p && typeof p.id === 'string')
        .map((p) => ({ id: p.id, codigo: typeof p.codigo === 'string' ? p.codigo : null }));
      consultarDetalhes(pedidos, event.data.modelo || null);
    } catch {
      // Idem.
    }
  });

  // --- Sinal do painel (v1.7.0) ---
  // Prova que o painel do MI está aberto e com sessão válida mesmo sem pedido
  // novo (antes da abertura da loja não há pedido, e isso não é falha). Usa só
  // as respostas que o próprio painel já recebe: nunca dispara requisição.
  //   * resposta 2xx de *.menuintegrado.com.br que não caiu em tela de login
  //     = sessão válida naquele instante;
  //   * 401/403, ou resposta que terminou numa URL de login = sessão inválida.
  // Nada do conteúdo da resposta é enviado, só horários e uma contagem.
  const PADRAO_URL_LOGIN = /\/(login|signin|sign-in|entrar|auth)(\/|$|\?)/i;
  const INTERVALO_MIN_SINAL_MS = 30000;
  const estadoPainel = { ultimaRespostaOkEm: null, ultimaFalhaSessaoEm: null, respostasOk: 0 };
  let ultimoEnvioSinalEm = 0;
  let sinalAgendado = false;

  function ehDoMenuIntegrado(url) {
    try {
      const base = typeof location !== 'undefined' ? location.href : 'https://painel.menuintegrado.com.br/';
      const host = new URL(url, base).hostname;
      return host === 'menuintegrado.com.br' || host.endsWith('.menuintegrado.com.br');
    } catch {
      return false;
    }
  }

  // --- Diagnóstico de estrutura (v1.7.1) ---
  // Achado de 20/11/2026: com o painel aberto e sem interação, nenhum pedido
  // novo nem mudança de status chegava ao VERYS — só o DETALHE do pedido
  // (detailsHTML) é reconhecido, e ele só é carregado quando alguém abre o
  // pedido. Para ler o que o painel recebe SOZINHO, primeiro é preciso saber o
  // formato dessas respostas. Aqui guardamos só a ESTRUTURA: rota (ids
  // mascarados, só nomes dos parâmetros) e nomes de campos/tipos. Nunca um
  // valor: textos viram "str", números "num"; chave que pareça dado (número
  // longo, e-mail, id) vira ":k". Componentes embutidos no HTML
  // (data-name/data-attributes) entram só com nome e estrutura.
  const MAX_ROTAS = 40;
  const MAX_FORMA = 4000;
  const SEGMENTO_ID = /^(\d+|[0-9a-f]{8}-[0-9a-f-]{20,}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$/i;
  const CHAVE_DADO = /^\d{3,}$|@|^[0-9a-f-]{16,}$|^\+?\d[\d\s().-]{6,}$/i;
  const estruturas = new Map(); // rota -> { rota, vezes, status, ultimaEm, forma }

  function mascararRota(url) {
    const base = typeof location !== 'undefined' ? location.href : 'https://painel.menuintegrado.com.br/';
    const u = new URL(url, base);
    const caminho = u.pathname.split('/').map((s) => (SEGMENTO_ID.test(s) ? ':id' : s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id'))).join('/');
    const params = [...new Set([...u.searchParams.keys()])].filter((k) => /^[\w.-]{1,40}$/.test(k)).sort().join('&');
    return (caminho + (params ? `?${params}` : '')).slice(0, 200);
  }

  // Modelo PADRÃO do detalhe (v1.8.1), sem precisar abrir pedido: toda
  // requisição do painel passa por /panel/franchises/<conta>/…, e o detalhe
  // real é <origem>/panel/franchises/<conta>/orders/<uuid>.json (confirmado
  // no diagnóstico de 21/11/2026). Vale até um detalhe real ensinar o modelo;
  // não tem token, então pode ser guardado pela extensão.
  let modeloPadraoEnviado = false;
  function aprenderContaDoPainel(url) {
    try {
      if (modeloDetalhe) return;
      const base = typeof location !== 'undefined' ? location.href : 'https://painel.menuintegrado.com.br/';
      const u = new URL(url, base);
      if (!ehDoMenuIntegrado(u.href)) return;
      const m = u.pathname.match(/^\/panel\/franchises\/([a-z0-9][a-z0-9_-]{1,60})\//i);
      if (!m) return;
      modeloDetalhe = { url: `${u.origin}/panel/franchises/${m[1]}/orders/{id}.json`, campo: 'uuid', padrao: true };
      if (!modeloPadraoEnviado) {
        modeloPadraoEnviado = true;
        window.postMessage({ channel: CHANNEL, tipo: 'modelo_detalhe', modelo: { url: modeloDetalhe.url, campo: 'uuid', padrao: true } }, '*');
      }
    } catch {
      // Idem.
    }
  }

  function formaDe(v, prof) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return `[${v.length ? formaDe(v[0], prof) : ''}]`; // array não consome nível
    const t = typeof v;
    if (t === 'object') {
      if (prof <= 0) return '{…}';
      const chaves = Object.keys(v);
      const partes = chaves.slice(0, 40).map((k) => `${CHAVE_DADO.test(k) ? ':k' : k}:${formaDe(v[k], prof - 1)}`);
      return `{${partes.join(',')}${chaves.length > 40 ? ',…' : ''}}`;
    }
    if (t === 'string') return v.includes('data-name="') ? `html${componentesDe(v)}` : 'str';
    if (t === 'number') return 'num';
    if (t === 'boolean') return 'bool';
    return t;
  }

  function componentesDe(html) {
    const re = /data-name="([\w-]{1,60})"\s+data-attributes="([^"]*)"/g;
    const vistos = new Map();
    let m;
    while ((m = re.exec(html)) && vistos.size < 20) {
      if (vistos.has(m[1])) continue;
      let f = '?';
      try { f = formaDe(JSON.parse(decodificarAtributo(m[2])), 4); } catch { /* atributo não-JSON */ }
      vistos.set(m[1], f);
    }
    return `[${[...vistos].map(([nome, f]) => nome + f).join(',')}]`;
  }

  function registrarEstrutura(url, status, texto) {
    try {
      if (!ehDoMenuIntegrado(url) || typeof texto !== 'string') return;
      let forma = null;
      try { forma = formaDe(JSON.parse(texto), 4); } catch {
        if (texto.includes('data-name="')) forma = `html${componentesDe(texto)}`;
        else if (pareceHtml(texto)) forma = esqueletoHtml(texto);
        else if (texto.length > 0) forma = `texto[${texto.length > 1000 ? '1000+' : texto.length}]`;
      }
      if (!forma) return;
      registrarForma(mascararRota(url), status, forma);
    } catch {
      // Nunca interfere na chamada real do Menu Integrado.
    }
  }

  function registrarForma(rota, status, forma) {
    try {
      const atual = estruturas.get(rota);
      if (!atual && estruturas.size >= MAX_ROTAS) return;
      estruturas.set(rota, { rota, vezes: (atual?.vezes ?? 0) + 1, status: Number(status) || 0, ultimaEm: new Date().toISOString(), forma: forma.slice(0, MAX_FORMA) });
      // Rota nova: garante que ela vá no próximo sinal do painel (o sinal da
      // mesma resposta pode ter saído antes desta estrutura ser lida).
      if (!atual && Number(status) >= 200 && Number(status) <= 299) agendarSinalPainel(false);
    } catch {
      // Nunca interfere na chamada real do Menu Integrado.
    }
  }

  function emitirSinalPainel() {
    sinalAgendado = false;
    ultimoEnvioSinalEm = Date.now();
    const estado = { ...estadoPainel, rotas: [...estruturas.values()] };
    estadoPainel.respostasOk = 0;
    window.postMessage({ channel: CHANNEL, tipo: 'sinal_painel', estado }, '*');
  }

  function agendarSinalPainel(imediato) {
    const espera = INTERVALO_MIN_SINAL_MS - (Date.now() - ultimoEnvioSinalEm);
    if (imediato || espera <= 0) {
      emitirSinalPainel();
      return;
    }
    if (!sinalAgendado && typeof setTimeout === 'function') {
      sinalAgendado = true;
      setTimeout(emitirSinalPainel, espera);
    }
  }

  // urlFinal só é passada quando a resposta veio de um redirecionamento (a
  // própria URL pedida nunca conta como "login": uma chamada a /auth/refresh
  // que responde 200 é sessão válida).
  function classificarResposta(url, status, urlFinal) {
    if (!ehDoMenuIntegrado(url)) return null;
    if (status === 401 || status === 403) return 'falha_sessao';
    if (urlFinal && ehDoMenuIntegrado(urlFinal) && PADRAO_URL_LOGIN.test(new URL(urlFinal, 'https://x/').pathname + '/')) return 'falha_sessao';
    if (status >= 200 && status <= 299) return 'ok';
    return null; // 5xx, 404 etc. não dizem nada sobre a sessão
  }

  function registrarRespostaPainel(url, status, urlFinal) {
    try {
      const tipo = classificarResposta(url, status, urlFinal);
      if (!tipo) return;
      if (tipo === 'ok') aprenderContaDoPainel(url);
      if (tipo === 'ok') aprenderModeloLista(url);
      const agora = new Date().toISOString();
      if (tipo === 'ok') {
        estadoPainel.ultimaRespostaOkEm = agora;
        estadoPainel.respostasOk += 1;
        agendarSinalPainel(false);
      } else {
        estadoPainel.ultimaFalhaSessaoEm = agora;
        agendarSinalPainel(true);
      }
    } catch {
      // Nunca deixa o sinal interferir na chamada real do Menu Integrado.
    }
  }

  // --- Lista completa de pedidos (v1.10.0) ---
  // A captura não depende mais da tela aberta pelo operador: o service worker
  // pede, no ritmo dele, a varredura da lista de pedidos do painel (todas as
  // lojas da conta), página por página. Cada pedido achado entra na fila de
  // detalhes (mesma consulta de leitura da v1.8.0). Endereço da lista:
  //   * aprendido de uma requisição real do painel a .../orders(.json)?…
  //     (lista da conta ou da loja), com o número da página trocado;
  //   * enquanto não aprende: padrão /panel/franchises/<conta>/orders?page=N
  //     (diagnóstico de 28/11/2026), com a conta das rotas operacionais.
  // Só leitura (GET, sessão do próprio painel); nada é enviado a terceiros.
  const ROTA_LISTA = /^\/panel\/(franchises|restaurants)\/([a-z0-9][a-z0-9_-]{1,60})\/orders(\.json)?$/i;
  // Um endereço por escopo (v1.10.1): cada LOJA vista no painel
  // (/panel/restaurants/<loja>/… ou /internal/pos/<loja>/…) e a CONTA
  // (/panel/franchises/<conta>/orders/…). Aprendido de lista real > padrão.
  const modelosLista = new Map(); // escopo -> { url: '...{pagina}...', padrao, escopo }

  function modeloListaDaUrl(href) {
    const u = new URL(href);
    const m = u.pathname.match(ROTA_LISTA);
    if (!m) return null;
    u.searchParams.set('page', '__PAGINA__');
    return { escopo: `${m[1].toLowerCase() === 'franchises' ? 'conta' : 'loja'}:${m[2].toLowerCase()}`, url: u.href.replace('__PAGINA__', '{pagina}') };
  }

  // Reavisa a extensão no máximo a cada 2 min (v1.10.2): o aviso feito na
  // abertura da página pode sair antes de a extensão estar escutando.
  const REAVISO_MODELO_MS = 2 * 60 * 1000;
  function guardarModeloLista(escopo, url, padrao) {
    const atual = modelosLista.get(escopo);
    if (atual && padrao && !atual.padrao) return;
    if (atual && atual.url === url && Date.now() - (atual.avisadoEm || 0) < REAVISO_MODELO_MS) return;
    const modelo = { escopo, url, padrao };
    modelosLista.set(escopo, { ...modelo, avisadoEm: Date.now() });
    window.postMessage({ channel: CHANNEL, tipo: 'modelo_lista', modelo }, '*');
  }

  function aprenderModeloLista(url) {
    try {
      const base = typeof location !== 'undefined' ? location.href : 'https://painel.menuintegrado.com.br/';
      const u = new URL(url, base);
      if (!ehDoMenuIntegrado(u.href)) return;
      const lista = modeloListaDaUrl(u.href);
      if (lista) { guardarModeloLista(lista.escopo, lista.url, false); return; }
      const loja = u.pathname.match(/^\/(?:panel\/restaurants|internal\/pos)\/([a-z0-9][a-z0-9_-]{1,60})(\/|$)/i);
      if (loja) { guardarModeloLista(`loja:${loja[1].toLowerCase()}`, `${u.origin}/panel/restaurants/${loja[1].toLowerCase()}/orders?page={pagina}`, true); return; }
      const conta = u.pathname.match(/^\/panel\/franchises\/([a-z0-9][a-z0-9_-]{1,60})\/orders\//i);
      if (conta) guardarModeloLista(`conta:${conta[1].toLowerCase()}`, `${u.origin}/panel/franchises/${conta[1].toLowerCase()}/orders?page={pagina}`, true);
    } catch {
      // Nunca interfere no painel.
    }
  }

  // Itens de uma página da lista: JSON (lista de pedidos) ou HTML (links
  // .../orders/<uuid>). Na lista de pedidos, o id É de pedido: sai confirmado.
  function itensDaPagina(texto, escopo) {
    let itens = [];
    try {
      const json = JSON.parse(texto);
      coletarResumos(json, 3, itens);
      if (itens.length === 0) {
        // Lista simples [{uuid, receivedAt, status, total}] (orders.json da conta).
        const arr = Array.isArray(json) ? json : [];
        for (const o of arr.slice(0, 300)) {
          if (!o || typeof o.uuid !== 'string' || !/^[0-9a-f-]{36}$/i.test(o.uuid)) continue;
          itens.push({ id: o.uuid.toLowerCase(), codigo: null, marca: null, criadoEm: typeof o.receivedAt === 'string' ? o.receivedAt.slice(0, 40) : null,
            assinatura: hashTexto(JSON.stringify([o.status ?? null, o.total ?? null, o.statusColor ?? null])) });
        }
      }
    } catch {
      if (pareceHtml(texto)) itens = resumosDoHtml(texto);
    }
    return itens.map((i) => ({ ...i, incerto: false, fonte: 'lista', origem: `lista:${escopo}` }));
  }

  const ESPACO_ENTRE_PAGINAS_MS = 2500;
  let varrendo = false;

  // Varre UM endereço até página vazia/repetida, erro ou limite.
  // Parada (v1.10.3), por lista e independente das outras: página vazia,
  // página igual a uma já lida NESTA lista (o MI ignorou o número), página só
  // com pedidos mais antigos que a janela (quando o MI informa a data) ou o
  // limite. Pedido já achado em outra lista não é reenviado, mas não para a
  // leitura desta.
  const JANELA_DATA_MS = 24 * 60 * 60 * 1000;
  async function varrerUm(modelo, maxPaginas, vistos, limiteDataMs) {
    let pagina = 1; let status = 0; let achados = 0;
    const desta = new Set();
    for (; pagina <= maxPaginas; pagina++) {
      const url = modelo.url.split('{pagina}').join(String(pagina));
      if (!ehDoMenuIntegrado(url)) return { pagina, status, motivo: 'endereco_invalido', achados };
      await new Promise((r) => setTimeout(r, ESPACO_ENTRE_PAGINAS_MS));
      let texto = '';
      try {
        const resposta = await consultarMi(url, 'application/json, text/html, */*');
        status = resposta.status;
        texto = resposta.texto;
      } catch {
        return { pagina, status, motivo: 'erro_rede', achados };
      }
      if (status < 200 || status > 299) return { pagina, status, motivo: `http_${status}`, achados };
      const itens = itensDaPagina(texto, modelo.escopo || 'geral');
      const novos = itens.filter((i) => !vistos.has(i.id));
      if (itens.length === 0) return { pagina, status, motivo: 'pagina_vazia', achados };
      if (itens.every((i) => desta.has(i.id))) return { pagina, status, motivo: 'pagina_repetida', achados };
      for (const i of itens) desta.add(i.id);
      if (novos.length > 0) {
        for (const i of novos) vistos.add(i.id);
        achados += novos.length;
        window.postMessage({ channel: CHANNEL, tipo: 'lista_pedidos', itens: novos }, '*');
      }
      const datas = itens.map((i) => Date.parse(i.criadoEm || '')).filter((t) => Number.isFinite(t));
      if (datas.length === itens.length && datas.every((t) => t < limiteDataMs)) return { pagina, status, motivo: 'so_antigos', achados };
    }
    return { pagina: maxPaginas, status, motivo: 'limite_paginas', achados };
  }

  // Varre todos os endereços conhecidos (lojas e conta), um de cada vez.
  async function varrerLista(maxPaginas, modelosGuardados) {
    if (varrendo) return;
    varrendo = true;
    const vistos = new Set();
    const escopos = [];
    let pior = null;
    try {
      const todos = new Map();
      for (const m of [].concat(modelosGuardados || [])) if (m && typeof m.url === 'string' && m.url.includes('{pagina}')) todos.set(m.escopo || m.url, m);
      for (const [k, m] of modelosLista) if (!todos.has(k) || (todos.get(k).padrao && !m.padrao)) todos.set(k, m);
      if (todos.size === 0) { pior = { status: 0, motivo: 'sem_modelo' }; return; }
      for (const m of todos.values()) {
        const r = await varrerUm(m, maxPaginas, vistos, Date.now() - JANELA_DATA_MS);
        escopos.push({ escopo: m.escopo || null, paginas: r.pagina, achados: r.achados, status: r.status, motivo: r.motivo, padrao: !!m.padrao });
        const geral = r.status === 401 || r.status === 403 || r.status === 429 || r.status >= 500 || r.motivo === 'erro_rede';
        if (geral) { pior = r; break; } // sessão, limite ou rede: para tudo
        if (!['pagina_vazia', 'pagina_repetida', 'limite_paginas', 'so_antigos', 'fim'].includes(r.motivo)) pior = r;
      }
    } finally {
      varrendo = false;
      window.postMessage({ channel: CHANNEL, tipo: 'lista_resultado', paginas: escopos.reduce((t, e) => t + e.paginas, 0), pedidos: vistos.size,
        status: pior ? pior.status : 0, motivo: pior ? pior.motivo : 'fim', padrao: escopos.some((e) => e.padrao), escopos }, '*');
    }
  }

  if (typeof window.addEventListener === 'function') window.addEventListener('message', (event) => {
    try {
      if (event.source !== window || !event.data || event.data.channel !== CHANNEL) return;
      if (event.data.tipo !== 'buscar_lista') return;
      const max = Math.max(1, Math.min(Number(event.data.paginas) || 1, 40));
      varrerLista(max, event.data.modelos || (event.data.modelo ? [event.data.modelo] : []));
    } catch {
      // Idem.
    }
  });
  // Tela de lista aberta pelo operador (inclusive troca de página com recarga): ensina o endereço.
  if (typeof location !== 'undefined' && location.href) aprenderModeloLista(location.href);

  // --- fetch ---
  const fetchOriginal = window.fetch;
  window.fetch = async function (...args) {
    const resposta = await fetchOriginal.apply(this, args);
    try {
      const url = (args[0] && args[0].url) || String(args[0] || '');
      const opcoes = args[1] || {};
      lembrarCabecalhos(url, opcoes.method || (args[0] && args[0].method), opcoes.headers || (args[0] && args[0].headers));
      registrarRespostaPainel(url, resposta.status, resposta.redirected ? resposta.url : null);
      resposta
        .clone()
        .text()
        .then((texto) => {
          registrarEstrutura(url, resposta.status, texto);
          tentarExtrairEEmitir(url, texto);
        })
        .catch(() => {});
    } catch {
      // Nunca deixa a observação quebrar a chamada real do Menu Integrado.
    }
    return resposta;
  };

  // --- XMLHttpRequest ---
  const xhrOpenOriginal = XMLHttpRequest.prototype.open;
  const xhrSendOriginal = XMLHttpRequest.prototype.send;

  const xhrSetHeaderOriginal = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (_method, url, ...resto) {
    this._verysUrl = url;
    this._verysMetodo = _method;
    this._verysCabecalhos = {};
    return xhrOpenOriginal.apply(this, [_method, url, ...resto]);
  };

  if (typeof xhrSetHeaderOriginal === 'function') {
    XMLHttpRequest.prototype.setRequestHeader = function (nome, valor) {
      try {
        if (this._verysCabecalhos && typeof nome === 'string') this._verysCabecalhos[nome] = String(valor);
      } catch {
        // Idem.
      }
      return xhrSetHeaderOriginal.apply(this, [nome, valor]);
    };
  }

  XMLHttpRequest.prototype.send = function (...args) {
    try {
      lembrarCabecalhos(this._verysUrl || '', this._verysMetodo, this._verysCabecalhos);
    } catch {
      // Idem.
    }
    this.addEventListener('load', () => {
      try {
        const pedida = this._verysUrl || '';
        let redirecionadaPara = null;
        if (this.responseURL) {
          const base = typeof location !== 'undefined' ? location.href : 'https://painel.menuintegrado.com.br/';
          if (new URL(pedida, base).href !== this.responseURL) redirecionadaPara = this.responseURL;
        }
        registrarRespostaPainel(pedida, this.status, redirecionadaPara);
      } catch {
        // Idem.
      }
      try {
        if (typeof this.responseText === 'string') {
          registrarEstrutura(this._verysUrl || '', this.status, this.responseText);
          tentarExtrairEEmitir(this._verysUrl || '', this.responseText);
        }
      } catch {
        // Idem — nunca interfere na requisição real.
      }
    });
    return xhrSendOriginal.apply(this, args);
  };

  // --- WebSocket (v1.8.0) ---
  // Só OUVE as mensagens que chegam na conexão que o próprio painel abriu
  // (nunca envia nada por ela). Serve ao diagnóstico (estrutura, sem valores)
  // e à descoberta de pedidos novos/alterados quando a lista chega por push.
  function textoDeMensagemJson(v, prof) {
    // Mensagens de push costumam trazer JSON dentro de string (ex.: data).
    if (typeof v === 'string' && prof > 0 && /^\s*[[{]/.test(v)) {
      try { return textoDeMensagemJson(JSON.parse(v), prof - 1); } catch { return v; }
    }
    if (v && typeof v === 'object') {
      const copia = Array.isArray(v) ? [] : {};
      for (const k of Object.keys(v).slice(0, 60)) copia[k] = textoDeMensagemJson(v[k], prof);
      return copia;
    }
    return v;
  }

  function coletarHtmlEmStrings(v, saida, prof) {
    if (prof < 0 || saida.length > 20) return;
    if (typeof v === 'string') { if (v.length > 20 && pareceHtml(v)) saida.push(v); return; }
    if (v && typeof v === 'object') for (const k of Object.keys(v).slice(0, 60)) coletarHtmlEmStrings(v[k], saida, prof - 1);
  }

  // Push do próprio MI que só avisa "pedido X mudou": aceita UUID apenas em
  // campo com nome de PEDIDO (order_uuid, orderUuid, order_id, orderId,
  // pedido_id…). Sai como candidato incerto (consultado 1 vez).
  const CHAVE_ID_PEDIDO = /^(order|pedido)_?(uuid|id)$/i;
  function emitirIdsDePedidoNoPush(json) {
    try {
      const itens = new Map();
      const andar = (v, prof) => {
        if (prof < 0 || !v || typeof v !== 'object' || itens.size >= 50) return;
        for (const k of Object.keys(v).slice(0, 60)) {
          const x = v[k];
          if (CHAVE_ID_PEDIDO.test(k) && typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)) {
            const id = x.toLowerCase();
            itens.set(id, { id, codigo: null, marca: null, assinatura: hashTexto(JSON.stringify(v).slice(0, 2000)), criadoEm: null, origem: 'aviso', incerto: true });
          } else andar(x, prof - 1);
        }
      };
      andar(json, 4);
      if (itens.size > 0) window.postMessage({ channel: CHANNEL, tipo: 'lista_pedidos', itens: [...itens.values()] }, '*');
    } catch {
      // Idem.
    }
  }

  function observarMensagemWs(urlWs, dado) {
    try {
      if (typeof dado !== 'string' || dado.length > 2_000_000) return;
      let rota = 'ws';
      try {
        // Caminho do WebSocket: só palavras simples ficam; o resto (chave do
        // app, canal, token) vira :id. Da consulta, só os nomes.
        const u = new URL(urlWs);
        const caminho = u.pathname.split('/').map((p) => (p === '' || /^[a-z]{1,12}$/i.test(p) ? p : ':id')).join('/');
        const params = [...new Set([...u.searchParams.keys()])].filter((k) => /^[\w.-]{1,40}$/.test(k)).sort().join('&');
        rota = `ws:${u.hostname}${caminho}${params ? `?${params}` : ''}`;
      } catch { /* idem */ }
      let json = null;
      try { json = textoDeMensagemJson(JSON.parse(dado), 3); } catch { /* não-JSON */ }
      if (json !== null) {
        // Nome do evento (Pusher: event) ou do canal (ActionCable do MI:
        // identifier.channel — o painel usa www.menuintegrado.com.br/cable).
        const nomeEvento = json && typeof json === 'object'
          ? (typeof json.event === 'string' ? json.event : (json.identifier && typeof json.identifier.channel === 'string' ? json.identifier.channel : (typeof json.type === 'string' ? json.type : '')))
          : '';
        const evento = nomeEvento ? `#${nomeEvento.replace(/[^\w.:-]/g, '').slice(0, 60)}` : '';
        registrarForma(`${rota}${evento}`.slice(0, 200), 200, formaDe(json, 4));
        emitirResumosDaLista(json);
        const htmls = [];
        coletarHtmlEmStrings(json, htmls, 4);
        for (const h of htmls) emitirResumosDoHtml(h);
        if (ehDoMenuIntegrado(String(urlWs).replace(/^ws/, 'http'))) emitirIdsDePedidoNoPush(json);
      } else if (pareceHtml(dado)) {
        registrarForma(rota, 200, esqueletoHtml(dado));
        emitirResumosDoHtml(dado);
      }
    } catch {
      // Nunca interfere no painel.
    }
  }

  const WsOriginal = window.WebSocket;
  if (typeof WsOriginal === 'function') {
    const WsObservado = function (...args) {
      const ws = new WsOriginal(...args);
      try {
        ws.addEventListener('message', (ev) => observarMensagemWs(String(args[0] || ''), ev.data));
      } catch {
        // Idem.
      }
      return ws;
    };
    WsObservado.prototype = WsOriginal.prototype;
    Object.setPrototypeOf(WsObservado, WsOriginal);
    window.WebSocket = WsObservado;
  }
})();
