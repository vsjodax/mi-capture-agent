// Roda no isolated world (padrão de extensão) — única ponte entre o
// page-hook.js (MAIN world, sem acesso a chrome.runtime) e o service
// worker da extensão. Só repassa mensagens, nunca decide nada sozinho.
(() => {
  const CHANNEL = 'verys-mi-capture';
  const INTERVALO_PRESENCA_MS = 60000;

  function repassar(mensagem) {
    try {
      chrome.runtime.sendMessage(mensagem).catch(() => {
        // Service worker pode estar reiniciando (normal em MV3) — o próximo
        // evento observado tenta de novo; nunca acumula fila aqui.
      });
    } catch {
      // Extensão recarregada com a aba aberta: o contexto antigo fica
      // inválido até a aba ser recarregada. Nada a fazer aqui.
    }
  }

  // Pedido (v1.11.0): se o service worker não recebeu (estava reiniciando),
  // tenta de novo em 1, 4 e 15 s. Só a captura mais recente de cada pedido.
  const ESPERAS_PEDIDO_MS = [1000, 4000, 15000];
  const ultimaCaptura = new Map(); // id -> número da captura
  let numeroCaptura = 0;
  function entregarPedido(payload) {
    const id = payload.id;
    const numero = ++numeroCaptura;
    ultimaCaptura.set(id, numero);
    const tentar = (n) => {
      if (ultimaCaptura.get(id) !== numero) return;
      try {
        chrome.runtime.sendMessage({ type: 'pedido_observado', payload }).then(
          () => { if (ultimaCaptura.get(id) === numero) ultimaCaptura.delete(id); },
          () => { if (n < ESPERAS_PEDIDO_MS.length) setTimeout(() => tentar(n + 1), ESPERAS_PEDIDO_MS[n]); else if (ultimaCaptura.get(id) === numero) ultimaCaptura.delete(id); },
        );
      } catch {
        // Extensão recarregada com a aba aberta: só recarregando a aba.
        ultimaCaptura.delete(id);
      }
    };
    tentar(0);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.channel !== CHANNEL) return;

    // v1.7.0: sinal do painel (horários de respostas, nunca conteúdo).
    if (event.data.tipo === 'sinal_painel') {
      repassar({ type: 'sinal_painel', estado: event.data.estado });
      return;
    }

    // v1.8.0: lista (só id/código/marca/assinatura), modelo do endereço de
    // detalhe (sem token) e resultado de cada consulta automática.
    if (event.data.tipo === 'lista_pedidos') {
      repassar({ type: 'lista_pedidos', itens: event.data.itens });
      return;
    }
    if (event.data.tipo === 'modelo_detalhe') {
      repassar({ type: 'modelo_detalhe', modelo: event.data.modelo });
      return;
    }
    if (event.data.tipo === 'detalhe_resultado') {
      const { id, status, reconhecido, motivo } = event.data;
      repassar({ type: 'detalhe_resultado', id, status, reconhecido, motivo });
      return;
    }
    // v1.10.0: endereço da lista de pedidos (sem token) e resultado de cada varredura.
    if (event.data.tipo === 'modelo_lista') {
      repassar({ type: 'modelo_lista', modelo: event.data.modelo });
      return;
    }
    if (event.data.tipo === 'lista_resultado') {
      const { paginas, pedidos, status, motivo, padrao, escopos } = event.data;
      repassar({ type: 'lista_resultado', paginas, pedidos, status, motivo, padrao, escopos });
      return;
    }
    // Mensagens que este próprio script manda ao page-hook — não são pedido.
    if (event.data.tipo === 'buscar_detalhes' || event.data.tipo === 'buscar_lista') return;

    if (!event.data.payload) return;
    entregarPedido(event.data.payload);
  });

  // v1.8.0: o service worker escolhe quais detalhes consultar (e quando);
  // aqui só repassa ao page-hook, que faz a consulta de leitura no painel.
  try {
    chrome.runtime.onMessage.addListener((mensagem, _remetente, responder) => {
      if (mensagem?.type === 'buscar_lista') {
        window.postMessage({ channel: CHANNEL, tipo: 'buscar_lista', paginas: mensagem.paginas, modelos: mensagem.modelos ?? [] }, '*');
        responder({ aceito: true });
        return false;
      }
      if (mensagem?.type !== 'buscar_detalhes' || !Array.isArray(mensagem.pedidos)) return false;
      window.postMessage({ channel: CHANNEL, tipo: 'buscar_detalhes', pedidos: mensagem.pedidos, modelo: mensagem.modelo ?? null }, '*');
      responder({ aceito: true });
      return false;
    });
  } catch {
    // Contexto da extensão invalidado (extensão recarregada): nada a fazer.
  }

  // v1.7.0: presença da aba do painel (a cada minuto). Diz só se a aba está
  // aberta e se está na tela de login do MI (sessão caída), lendo a própria
  // página — nunca faz requisição nem toca em nada da tela.
  function estaNaTelaDeLogin() {
    if (/\/(login|signin|sign-in|entrar)(\/|$)/i.test(location.pathname)) return true;
    const senha = document.querySelector('input[type="password"]');
    return !!(senha && senha.offsetParent !== null);
  }

  function informarPresenca() {
    repassar({ type: 'painel_presente', paginaLogin: estaNaTelaDeLogin() });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', informarPresenca, { once: true });
  } else {
    informarPresenca();
  }
  setInterval(informarPresenca, INTERVALO_PRESENCA_MS);
})();
