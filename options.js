// A página de opções nunca lê a chave salva: conversa com background.js, que só
// devolve os 4 últimos caracteres. A chave nova é testada no VERYS antes de salvar.
const MOTIVOS = {
  http_401: 'O VERYS não reconheceu esta chave. A chave em uso foi mantida.',
  erro_rede: 'Sem conexão com o VERYS. A chave em uso foi mantida; tente de novo.',
  endereco_invalido: 'Endereço inválido. Copie o endpoint em Configurações → Integrações do VERYS.',
  chave_ausente: 'Cole a chave criada em Configurações → Integrações do VERYS.',
};
const el = (id) => document.getElementById(id);

function mostrarStatus(mensagem, tipo) {
  el('status').textContent = mensagem;
  el('status').className = tipo;
}

function mostrarConfig(config) {
  if (config.ingestUrl) el('ingestUrl').value = config.ingestUrl;
  el('token').value = '';
  el('emUso').textContent = config.final ? `Em uso: ••••${config.final}. Deixe em branco para manter.` : 'Nenhuma chave salva.';
  el('voltar').hidden = !config.finalAnterior;
  el('voltar').textContent = `Voltar para a chave anterior (••••${config.finalAnterior})`;
}

async function pedir(mensagem, botao) {
  botao.disabled = true;
  try {
    return (await chrome.runtime.sendMessage(mensagem)) ?? { ok: false };
  } catch {
    return { ok: false };
  } finally {
    botao.disabled = false;
  }
}

el('salvar').addEventListener('click', async () => {
  mostrarStatus('Testando a chave no VERYS…', '');
  const r = await pedir({ type: 'testar_salvar_config', ingestUrl: el('ingestUrl').value, token: el('token').value }, el('salvar'));
  if (!r.ok) {
    mostrarStatus(MOTIVOS[r.motivo] ?? `O VERYS não confirmou (${r.motivo ?? 'sem resposta'}). A chave em uso foi mantida; tente de novo.`, 'erro');
    return;
  }
  mostrarConfig(r);
  mostrarStatus(`Chave ••••${r.final} aceita pelo VERYS e salva.`, 'ok');
});

el('voltar').addEventListener('click', async () => {
  const r = await pedir({ type: 'voltar_chave' }, el('voltar'));
  if (!r.ok) {
    mostrarStatus('Não foi possível voltar agora.', 'erro');
    return;
  }
  mostrarConfig(r);
  mostrarStatus(`Voltou para a chave ••••${r.final}.`, 'ok');
});

chrome.runtime.sendMessage({ type: 'obter_config' }).then(mostrarConfig).catch(() => mostrarStatus('Não foi possível ler a configuração.', 'erro'));
