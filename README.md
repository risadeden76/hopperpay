# HopperPay 🛵

**Stablecoin payment links, routed multi-hop on Solana via [MultiHopper](https://dev-docs.multihopper.com/).**

A seller creates a payment link (amount, token, their Solana wallet, hop count, timing). A payer opens the link, sends **one plain payment**, and MultiHopper routes it multi-hop to the seller. The app tracks status and shows a receipt. Payers need no account; sellers need only a Solana wallet address. HopperPay never holds anyone's funds.

Built for the [MultiHopper Build & Route Challenge](https://business.multihopper.com/build-and-route/) (Superteam Earn).

## How it uses MultiHopper

- **v2 flow (preferred):** `POST /api/v2/solana/transfers` → payer sends one plain transfer to `payment.address` for exactly `payment.amount` → poll `GET /api/v2/solana/transfers/{transferId}` until `delivered`. Nothing to sign, no program calls from the app.
- The MultiHopper transfer is created **lazily at pay time**, because v2 needs the payer's wallet up front (`payer` + `refundAddress`): if anything fails, funds return automatically to the payer.
- Fee: **0.5%** of the delivered amount, charged on top, split 50/50 integrator/platform — plus a screening fee (~$0.04/screen, 4 screens observed on devnet) and network fees. The payer sends one exact total (`payment.amount`) that already includes all of it; the UI shows the itemised breakdown.
- Single-recipient links (v2). Multi-Send batch payouts (`destinations`, up to 255 on v2) are a documented future feature, not built yet.

## Tokens

| Token | Devnet | Mainnet |
|---|---|---|
| SOL | ✅ | ✅ |
| USDC | ✅ (Circle devnet mint `4zMMC9…JDnc`) | ✅ |
| USDT | — (no reliable devnet mint) | ✅ |

## Run locally

```bash
npm install
# Get a devnet API key (mh_test_): see scripts/get-test-key.mjs — it performs the
# dashboard's own Sign-In-With-Solana flow with a fresh throwaway devnet wallet,
# then saves the key to build/.secrets/ (mode 600, never printed).
# Or set the key directly:
export MULTIHOPPER_API_KEY=mh_test_...
export MULTIHOPPER_BASE=https://devnet.multihopper.com   # default
npm start   # http://localhost:3000
```

Without a key the server still runs: link creation works, but payment creation returns a clear 503 explaining the key is missing. The key is **server-side only** — it is never sent to the browser.

## E2E test (devnet, test money only)

```bash
npm run e2e   # uses a pre-funded throwaway devnet wallet (the public RPC faucet
              # is closed — HTTP 410 — so the script tolerates an existing
              # funded wallet instead of airdropping), creates a link, pays it,
              # polls to `delivered`, writes build/test-evidence.md
```

## Deploy

- **Live demo (full app):** https://hopperpay-production.up.railway.app/ — Railway Trial (free $5 credit, no card), deployed 11 Dec 2026. The server serves the frontend and the API from one process. Trial credit is usage-based — the service stops when it runs out.
- **Live frontend (static mirror):** https://risadeden76.github.io/hopperpay/ — GitHub Pages serves the UI and points at the Railway backend via `public/config.js` (`window.HOPPERPAY_API_BASE`); the server allows cross-origin API calls (CORS).
- **Full app:** the server serves the frontend and the API from one process, so any Node host works. A `cloudflared` tunnel and `localtunnel` were both tried from this VM and both failed (egress proxy blocks tunnel handshakes: cloudflared TLS error, localtunnel silent hang, SSH-based tunnels blocked at the proxy). Render was abandoned — its free tier demanded a card ($1 auth) at deploy time. A stable host needs only `MULTIHOPPER_API_KEY` + `PORT` env vars. See [MAINNET.md](MAINNET.md).

## Project layout

- `server/` — Node.js HTTP server (no framework), MultiHopper client, JSON link store
- `public/` — vanilla-JS frontend (create link, pay view, live status, receipt)
- `scripts/get-test-key.mjs` — devnet `mh_test_` key acquisition via the dashboard's SIWS flow
- `scripts/e2e-test.mjs` — devnet end-to-end test

## Honest notes

- Devnet only for now. No mainnet volume, no real users yet — the $100k qualifying-volume bar needs real sellers routing real invoices, which is a distribution problem, not a build problem.
- The campaign measurement window (21 Oct–30 Nov 2026 per the campaign FAQ) may already be closed; the Jan 2027 Earn deadline may govern evidence submission only. Do not treat any prize as certain.
