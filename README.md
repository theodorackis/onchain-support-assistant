# OnChain Support Assistant

Small MVP web app for crypto support agents. It classifies a ticket, optionally checks an on-chain transaction through an Etherscan-family API, drafts a friendly support reply with an LLM, suggests a tag, and flags whether the case should be escalated.

## Features

- Single-page UI with customer message, optional transaction hash, and network selector.
- Ticket classification into `deposit`, `withdrawal`, `staking`, `kyc`, `security`, or `other`.
- Explorer lookup for Ethereum, BSC, Base, and Polygon.
- Transaction facts: confirmations, success/failure/pending, from/to, native value, timestamp, and block number.
- Draft support reply generated through the OpenAI Responses API when `OPENAI_API_KEY` is configured.
- Local fallback draft when no LLM key is present.
- Canned reply macros loaded from `macros.json` and available in the UI.
- Optional Intercom export that posts the draft as an internal note on a conversation.

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy the environment template:

   ```bash
   cp .env.example .env
   ```

3. Add the keys you want to use:

   ```env
   OPENAI_API_KEY=...
   ETHERSCAN_API_KEY=...
   BSCSCAN_API_KEY=...
   BASESCAN_API_KEY=...
   POLYGONSCAN_API_KEY=...
   ```

   Intercom export is optional:

   ```env
   INTERCOM_ACCESS_TOKEN=...
   INTERCOM_ADMIN_ID=...
   ```

4. Start the app:

   ```bash
   npm run dev
   ```

5. Open `http://localhost:3000`.

## How It Works

The browser posts the ticket text, transaction hash, and selected network to `POST /api/analyze`.

The server:

1. Classifies the ticket with simple keyword rules.
2. Loads the matching canned macro from `macros.json`.
3. If a transaction hash is supplied, calls the selected explorer API using proxy actions:
   - `eth_getTransactionByHash`
   - `eth_getTransactionReceipt`
   - `eth_blockNumber`
   - `eth_getBlockByNumber`
4. Builds a concise prompt with the ticket type, macro, customer text, and verified on-chain facts.
5. Calls the OpenAI Responses API and returns the draft reply. If no LLM key is configured or the LLM call fails, it returns a deterministic fallback draft.
6. Suggests a tag that matches the ticket type and computes a simple escalation flag.

## Support Macros

`macros.json` imitates a lightweight support knowledge base or canned reply library. It contains common Web3 support responses such as pending deposits, failed withdrawals, delayed staking rewards, KYC review delays, suspicious account activity, wrong network/token cases, and missing transaction hashes.

The UI loads these macros into the **Canned reply macro** dropdown. Selecting a macro inserts it into the editable draft reply, where the agent can adjust the wording before exporting it to Intercom.

## Intercom Export

When `INTERCOM_ACCESS_TOKEN` and `INTERCOM_ADMIN_ID` are set, the UI enables the export button. Enter an Intercom conversation ID and click **Export note** to call:

```http
POST /api/intercom/export
```

The server posts the editable draft as an internal note through the Intercom Conversations API.

## Test Intercom Messenger

The public Messenger snippet is loaded in `public/index.html` with app ID `n4vfi1z6`. To create a test conversation, run the app, open `http://localhost:3000`, click the Intercom bubble in the bottom-right corner, write a short test message, and send it. The conversation should appear in your Intercom workspace inbox.

## Notes

- API keys are read only from environment variables and are never sent to the browser.
- The classifier is intentionally simple for the MVP. It can later be replaced with an LLM or a trained classifier.
- Explorer APIs only report native-token value from the transaction object. ERC-20 token transfer decoding would be a good next iteration.
