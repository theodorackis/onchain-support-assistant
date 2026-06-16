import 'dotenv/config';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const NETWORKS = {
  ethereum: {
    label: 'Ethereum',
    apiBase: 'https://api.etherscan.io/api',
    apiKeyEnv: 'ETHERSCAN_API_KEY',
    nativeSymbol: 'ETH'
  },
  bsc: {
    label: 'BSC',
    apiBase: 'https://api.bscscan.com/api',
    apiKeyEnv: 'BSCSCAN_API_KEY',
    nativeSymbol: 'BNB'
  },
  base: {
    label: 'Base',
    apiBase: 'https://api.basescan.org/api',
    apiKeyEnv: 'BASESCAN_API_KEY',
    nativeSymbol: 'ETH'
  },
  polygon: {
    label: 'Polygon',
    apiBase: 'https://api.polygonscan.com/api',
    apiKeyEnv: 'POLYGONSCAN_API_KEY',
    nativeSymbol: 'POL'
  }
};

const CLASSIFIER_RULES = [
  ['security', ['hack', 'hacked', 'phish', 'phishing', '2fa', 'two-factor', 'password', 'compromised', 'unauthorized', 'fraud', 'stolen', 'scam']],
  ['kyc', ['kyc', 'identity', 'verification', 'verify', 'document', 'passport', 'selfie', 'proof of address', 'id review']],
  ['staking', ['stake', 'staking', 'unstake', 'unstaking', 'validator', 'rewards', 'apr', 'yield', 'lockup']],
  ['withdrawal', ['withdraw', 'withdrawal', 'sent out', 'cash out', 'payout', 'transfer out']],
  ['deposit', ['deposit', 'deposited', 'credited', 'credit', 'top up', 'funded', 'incoming', 'not showing', 'missing funds']]
];

let macrosCache;

app.get('/api/config', (_req, res) => {
  res.json({
    networks: Object.entries(NETWORKS).map(([id, network]) => ({
      id,
      label: network.label
    })),
    intercomEnabled: Boolean(process.env.INTERCOM_ACCESS_TOKEN && process.env.INTERCOM_ADMIN_ID)
  });
});

app.get('/api/macros', async (_req, res) => {
  try {
    const macros = await loadMacros();
    res.json({ macros });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Unable to load macros right now.' });
  }
});

app.post('/api/analyze', async (req, res) => {
  try {
    const { message, txHash, network } = req.body ?? {};
    const customerMessage = String(message || '').trim();
    const normalizedHash = String(txHash || '').trim();
    const normalizedNetwork = String(network || '').toLowerCase();

    if (!customerMessage) {
      return res.status(400).json({ error: 'Customer message is required.' });
    }

    const ticketType = classifyTicket(customerMessage);
    const [macros, txLookup] = await Promise.all([
      loadMacros(),
      normalizedHash ? fetchTransactionStatus(normalizedHash, normalizedNetwork) : Promise.resolve(null)
    ]);

    const txFacts = txLookup?.ok ? txLookup.data : null;
    const draftReply = await generateDraftReply({
      customerMessage,
      ticketType,
      macro: selectMacro(macros, ticketType, txFacts, txLookup),
      txFacts,
      txError: txLookup?.ok === false ? txLookup.error : null
    });

    res.json({
      ticketType,
      suggestedTag: ticketType,
      escalate: shouldEscalate(ticketType, txFacts, txLookup),
      draftReply,
      txStatus: txLookup,
      llmEnabled: Boolean(process.env.OPENAI_API_KEY)
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Unable to analyze ticket right now.' });
  }
});

app.post('/api/intercom/export', async (req, res) => {
  try {
    const { conversationId, draftReply } = req.body ?? {};
    const id = String(conversationId || '').trim();
    const body = String(draftReply || '').trim();

    if (!id || !body) {
      return res.status(400).json({ error: 'Conversation ID and draft reply are required.' });
    }

    if (!process.env.INTERCOM_ACCESS_TOKEN || !process.env.INTERCOM_ADMIN_ID) {
      return res.status(400).json({ error: 'Intercom export is not configured.' });
    }

    const response = await fetch(`https://api.intercom.io/conversations/${encodeURIComponent(id)}/reply`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.INTERCOM_ACCESS_TOKEN}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Intercom-Version': '2.11'
      },
      body: JSON.stringify({
        type: 'admin',
        message_type: 'note',
        admin_id: process.env.INTERCOM_ADMIN_ID,
        body
      })
    });

    const payload = await readJsonSafely(response);
    if (!response.ok) {
      return res.status(response.status).json({
        error: payload?.errors?.[0]?.message || payload?.message || 'Intercom export failed.',
        details: payload
      });
    }

    res.json({ ok: true, intercom: payload });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Unable to export to Intercom right now.' });
  }
});

app.listen(port, () => {
  console.log(`OnChain Support Assistant running at http://localhost:${port}`);
});

function classifyTicket(message) {
  const text = message.toLowerCase();
  const match = CLASSIFIER_RULES.find(([, terms]) => terms.some((term) => text.includes(term)));
  return match?.[0] || 'other';
}

function selectMacro(macros, ticketType, txFacts, txLookup) {
  if (ticketType === 'security') return macros.security_suspicious_activity || macros.other;
  if (ticketType === 'kyc') return macros.kyc_pending || macros.other;
  if (ticketType === 'staking') return macros.staking_rewards_delay || macros.other;

  if (!txFacts && !txLookup) return macros.missing_tx_hash || macros.other;

  if (ticketType === 'deposit') {
    if (txFacts?.success === true) return macros.deposit_confirmed || macros.other;
    if (txFacts?.success === false) return macros.deposit_failed || macros.other;
    return macros.deposit_pending || macros.missing_tx_hash || macros.other;
  }

  if (ticketType === 'withdrawal') {
    if (txFacts?.success === false) return macros.withdrawal_failed || macros.other;
    return macros.withdrawal_pending || macros.other;
  }

  return macros.other || macros.missing_tx_hash || '';
}

async function loadMacros() {
  if (macrosCache) return macrosCache;

  try {
    const raw = await fs.readFile(path.join(__dirname, 'macros.json'), 'utf8');
    macrosCache = JSON.parse(raw);
  } catch {
    macrosCache = {};
  }

  return macrosCache;
}

async function fetchTransactionStatus(txHash, networkId) {
  if (!/^0x([A-Fa-f0-9]{64})$/.test(txHash)) {
    return { ok: false, error: 'Transaction hash must be a 0x-prefixed 32-byte hash.' };
  }

  const network = NETWORKS[networkId];
  if (!network) {
    return { ok: false, error: 'Select a supported network for transaction lookup.' };
  }

  const apiKey = process.env[network.apiKeyEnv];
  if (!apiKey) {
    return { ok: false, error: `${network.label} explorer API key is not configured (${network.apiKeyEnv}).` };
  }

  const [tx, receipt, currentBlock] = await Promise.all([
    explorerProxy(network, 'eth_getTransactionByHash', { txhash: txHash }),
    explorerProxy(network, 'eth_getTransactionReceipt', { txhash: txHash }),
    explorerProxy(network, 'eth_blockNumber')
  ]);

  if (!tx) {
    return { ok: false, error: 'Transaction was not found on the selected network.' };
  }

  const blockNumberHex = receipt?.blockNumber || tx.blockNumber;
  const block = blockNumberHex
    ? await explorerProxy(network, 'eth_getBlockByNumber', { tag: blockNumberHex, boolean: 'false' })
    : null;

  const blockNumber = blockNumberHex ? hexToNumber(blockNumberHex) : null;
  const latestBlock = currentBlock ? hexToNumber(currentBlock) : null;
  const confirmations = blockNumber !== null && latestBlock !== null ? Math.max(latestBlock - blockNumber + 1, 0) : 0;
  const success = receipt?.status ? receipt.status === '0x1' : null;
  const timestamp = block?.timestamp ? new Date(hexToNumber(block.timestamp) * 1000).toISOString() : null;

  return {
    ok: true,
    data: {
      network: network.label,
      hash: txHash,
      confirmations,
      success,
      statusLabel: success === null ? 'pending' : success ? 'success' : 'failed',
      from: tx.from,
      to: tx.to,
      value: weiHexToNative(tx.value),
      nativeSymbol: network.nativeSymbol,
      timestamp,
      blockNumber
    }
  };
}

async function explorerProxy(network, action, params = {}) {
  const url = new URL(network.apiBase);
  url.searchParams.set('module', 'proxy');
  url.searchParams.set('action', action);
  url.searchParams.set('apikey', process.env[network.apiKeyEnv]);

  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url);
  const payload = await readJsonSafely(response);

  if (!response.ok || payload?.error) {
    throw new Error(payload?.error?.message || `Explorer request failed for ${network.label}.`);
  }

  return payload?.result || null;
}

async function generateDraftReply({ customerMessage, ticketType, macro, txFacts, txError }) {
  if (!process.env.OPENAI_API_KEY) {
    return fallbackDraft({ ticketType, macro, txFacts, txError });
  }

  const facts = txFacts
    ? [
        `Network: ${txFacts.network}`,
        `Status: ${txFacts.statusLabel}`,
        `Confirmations: ${txFacts.confirmations}`,
        `From: ${txFacts.from}`,
        `To: ${txFacts.to}`,
        `Value: ${txFacts.value} ${txFacts.nativeSymbol}`,
        `Timestamp: ${txFacts.timestamp || 'not available'}`
      ].join('\n')
    : txError
      ? `Transaction lookup issue: ${txError}`
      : 'No transaction hash was provided.';

  const prompt = [
    'You write concise, friendly support replies for a crypto support team.',
    'Be accurate: do not claim funds are credited unless the facts say so.',
    'Mention on-chain facts when available. If a transaction failed, explain that failed transactions cannot be credited.',
    'If confirmations are available, say the team normally waits for internal crediting after sufficient confirmations, without promising an exact SLA.',
    '',
    `Ticket type: ${ticketType}`,
    `Canned macro: ${macro}`,
    `Customer message: ${customerMessage}`,
    `On-chain facts:\n${facts}`,
    '',
    'Return only the draft reply text.'
  ].join('\n');

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      input: prompt,
      temperature: 0.2,
      max_output_tokens: 450
    })
  });

  const payload = await readJsonSafely(response);
  if (!response.ok) {
    console.warn('LLM request failed:', payload);
    return fallbackDraft({ ticketType, macro, txFacts, txError });
  }

  return extractResponseText(payload) || fallbackDraft({ ticketType, macro, txFacts, txError });
}

function fallbackDraft({ ticketType, macro, txFacts, txError }) {
  const lines = [
    'Hi there,',
    '',
    macro || `Thanks for reaching out about your ${ticketType} request.`
  ];

  if (txFacts) {
    lines.push(
      '',
      `I checked the ${txFacts.network} transaction and it currently shows as ${txFacts.statusLabel} with ${txFacts.confirmations} confirmation${txFacts.confirmations === 1 ? '' : 's'}.`,
      `Transaction details: from ${shortAddress(txFacts.from)} to ${shortAddress(txFacts.to)} for ${txFacts.value} ${txFacts.nativeSymbol}${txFacts.timestamp ? ` at ${new Date(txFacts.timestamp).toLocaleString('en-US', { timeZone: 'UTC' })} UTC` : ''}.`
    );

    if (txFacts.success === false) {
      lines.push('Because this transaction failed on-chain, it cannot be credited. Please retry the transaction or contact the sending wallet or exchange if funds were debited.');
    } else if (txFacts.success === true) {
      lines.push('If the deposit is not visible yet, it may still be going through our internal crediting checks. I have included the on-chain details here so the team can review the account faster.');
    } else {
      lines.push('The transaction still appears pending, so please allow the network to include it in a block before we can confirm final status.');
    }
  } else if (txError) {
    lines.push('', `I could not verify the transaction on-chain yet: ${txError}`);
  } else {
    lines.push('', 'If you can share the transaction hash and network, we can verify the on-chain status and provide a more precise update.');
  }

  lines.push('', 'Best,', 'Support Team');
  return lines.join('\n');
}

function shouldEscalate(ticketType, txFacts, txLookup) {
  if (ticketType === 'security') return true;
  if (txLookup?.ok === false && txLookup.error.includes('not configured')) return false;
  if (txFacts?.success === false) return false;
  if (ticketType === 'deposit' && txFacts?.success === true && txFacts.confirmations >= 12) return true;
  if (ticketType === 'withdrawal' && txFacts?.success === null) return true;
  return false;
}

function extractResponseText(payload) {
  if (payload?.output_text) return payload.output_text.trim();

  return payload?.output
    ?.flatMap((item) => item.content || [])
    ?.map((content) => content.text || '')
    ?.join('')
    ?.trim();
}

async function readJsonSafely(response) {
  const text = await response.text();
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

function hexToNumber(hex) {
  return Number.parseInt(hex, 16);
}

function weiHexToNative(hex) {
  const wei = BigInt(hex || '0x0');
  const whole = wei / 10n ** 18n;
  const fraction = wei % 10n ** 18n;
  const fractionText = fraction.toString().padStart(18, '0').replace(/0+$/, '').slice(0, 8);
  return fractionText ? `${whole}.${fractionText}` : whole.toString();
}

function shortAddress(address) {
  if (!address) return 'not available';
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}
