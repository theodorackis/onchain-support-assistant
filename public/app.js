const form = document.querySelector('#ticketForm');
const message = document.querySelector('#message');
const txHash = document.querySelector('#txHash');
const network = document.querySelector('#network');
const draftReply = document.querySelector('#draftReply');
const tagValue = document.querySelector('#tagValue');
const escalateValue = document.querySelector('#escalateValue');
const typeValue = document.querySelector('#typeValue');
const txFacts = document.querySelector('#txFacts');
const llmStatus = document.querySelector('#llmStatus');
const exportBtn = document.querySelector('#exportBtn');
const conversationId = document.querySelector('#conversationId');
const exportStatus = document.querySelector('#exportStatus');
const macroSelect = document.querySelector('#macroSelect');

let intercomConfigured = false;
let isExporting = false;
let macros = {};

updateExportButtonState();
init();

async function init() {
  await Promise.allSettled([
    loadConfig(),
    loadMacrosFromApi()
  ]);
  updateExportButtonState();
}

async function loadConfig() {
  const response = await fetch('/api/config');
  if (!response.ok) throw new Error('Config request failed.');

  const config = await response.json();
  intercomConfigured = Boolean(config.intercomEnabled);
  exportBtn.title = intercomConfigured ? 'Post draft as an Intercom note' : 'Intercom export depends on server env vars';
}

async function loadMacrosFromApi() {
  const response = await fetch('/api/macros');
  if (!response.ok) throw new Error('Macros request failed.');

  const payload = await response.json();
  macros = normalizeMacros(payload.macros);
  renderMacroOptions(macros);
}

conversationId.addEventListener('input', updateExportButtonState);
draftReply.addEventListener('input', updateExportButtonState);
macroSelect.addEventListener('change', () => {
  const selectedMacro = macros[macroSelect.value];
  if (!selectedMacro) return;

  draftReply.value = selectedMacro;
  updateExportButtonState();
  draftReply.focus();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLoading(true);
  clearExportStatus();

  try {
    const response = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: message.value,
        txHash: txHash.value,
        network: network.value
      })
    });

    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Analysis failed.');

    tagValue.textContent = payload.suggestedTag;
    escalateValue.textContent = payload.escalate ? 'Yes' : 'No';
    typeValue.textContent = payload.ticketType;
    draftReply.value = payload.draftReply;
    macroSelect.value = '';
    llmStatus.textContent = payload.llmEnabled ? 'LLM draft' : 'Fallback draft';
    renderTransactionFacts(payload.txStatus);
    updateExportButtonState();
  } catch (error) {
    txFacts.className = 'tx-facts error';
    txFacts.textContent = error.message;
  } finally {
    setLoading(false);
  }
});

exportBtn.addEventListener('click', async () => {
  clearExportStatus();
  isExporting = true;
  updateExportButtonState();

  try {
    const response = await fetch('/api/intercom/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: conversationId.value,
        draftReply: draftReply.value
      })
    });

    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Export failed.');

    exportStatus.className = 'helper ok';
    exportStatus.textContent = 'Draft posted to Intercom as an internal note.';
  } catch (error) {
    exportStatus.className = 'helper error';
    exportStatus.textContent = error.message;
  } finally {
    isExporting = false;
    updateExportButtonState();
  }
});

function updateExportButtonState() {
  const hasDraft = Boolean(draftReply.value.trim());
  const hasConversationId = Boolean(conversationId.value.trim());
  exportBtn.disabled = isExporting || !hasDraft || !hasConversationId;
}

function renderMacroOptions(availableMacros) {
  const entries = Object.entries(availableMacros);
  macroSelect.innerHTML = '<option value="">Select a macro...</option>';

  for (const [key] of entries) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = formatMacroName(key);
    macroSelect.appendChild(option);
  }
}

function normalizeMacros(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object') return {};

  return Object.fromEntries(
    Object.entries(value).filter(([, macroText]) => typeof macroText === 'string' && macroText.trim())
  );
}

function formatMacroName(key) {
  const acronyms = new Map([
    ['kyc', 'KYC'],
    ['tx', 'TX']
  ]);
  const words = key.split('_').map((part) => acronyms.get(part) || part);
  const label = words.join(' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function renderTransactionFacts(txStatus) {
  if (!txStatus) {
    txFacts.className = 'tx-facts empty';
    txFacts.textContent = 'Transaction facts will appear here when a hash is provided.';
    return;
  }

  if (!txStatus.ok) {
    txFacts.className = 'tx-facts error';
    txFacts.textContent = txStatus.error;
    return;
  }

  const tx = txStatus.data;
  txFacts.className = 'tx-facts';
  txFacts.innerHTML = `
    <strong>${escapeHtml(tx.network)} transaction:</strong>
    ${escapeHtml(tx.statusLabel)} - ${tx.confirmations} confirmation${tx.confirmations === 1 ? '' : 's'} -
    ${escapeHtml(tx.value)} ${escapeHtml(tx.nativeSymbol)}<br>
    <strong>From:</strong> ${escapeHtml(tx.from || 'not available')}<br>
    <strong>To:</strong> ${escapeHtml(tx.to || 'not available')}<br>
    <strong>Timestamp:</strong> ${escapeHtml(tx.timestamp || 'not available')}
  `;
}

function setLoading(isLoading) {
  form.querySelector('button').disabled = isLoading;
  llmStatus.textContent = isLoading ? 'Working...' : 'Ready';
}

function clearExportStatus() {
  exportStatus.className = 'helper';
  exportStatus.textContent = '';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}
