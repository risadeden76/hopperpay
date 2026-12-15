# HopperPay 🛵

**Stablecoin payment links, routed multi-hop on Solana via [MultiHopper](https://dev-docs.multihopper.com/).**

A seller creates a payment link (amount, token, their Solana wallet, hop count, timing). A payer opens the link, sends **one plain payment**, and MultiHopper routes it multi-hop to the seller. The app tracks status and shows a receipt. Payers need no account; sellers need only a Solana wallet address. HopperPay never holds anyone's funds.

Built for the [MultiHopper Build & Route Challenge](https://business.multihopper.com/build-and-route/) (Superteam Earn).

**Pivot (14 Dec 2026): price in rupiah, get paid in crypto.** Merchants price a payment link in their own currency — IDR, USD, MYR, SGD, PHP, THB or EUR; the customer pays the converted amount in SOL/USDC. The conversion rate is live CoinGecko data, quoted server-side with a 2-minute expiry, so a seller in Jakarta can invoice "Rp150.000" without doing crypto math and the payer sees exactly what token amount that is. Pricing directly in token still works. The home page shows a live CoinGecko price ticker (SOL/USDC in IDR with 24h change), the quote box shows the token's 24h change and a 24h price sparkline, every payment link has a scan-to-pay QR code, and the pay view offers a Solana Pay QR / "Open in wallet app" deep link with the exact total prefilled.

## Screenshots

Captured from the live devnet app. The seller address shown is a throwaway demo address.

**Home — live CoinGecko ticker and payment-link form**

![HopperPay home with live SOL and USDC prices in IDR and the create-payment-link form](screenshots/01-home-live-ticker.png)

**IDR pricing — live quote, 24h change, sparkline and expiry countdown**

![HopperPay quote converting Rp150.000 to SOL with live CoinGecko rate, 24h change, sparkline, expiry countdown and attribution](screenshots/02-idr-live-quote.png)

**Payment link — priced in IDR with scan-to-pay QR code**

![HopperPay payment-link card priced at Rp150.000 with converted SOL amount and scan-to-pay QR code](screenshots/03-payment-link-qr.png)

**Pay view — exact converted amount and pricing snapshot**

![HopperPay pay view showing the converted SOL amount, IDR pricing snapshot, seller address and Solana devnet route](screenshots/04-pay-view.png)

## How CoinGecko API is used

CoinGecko data is core to the product, not decoration: it is what lets a merchant price in rupiah while being paid in crypto.

- **Endpoints:** `GET /api/quote?amount=150000&currency=idr&token=SOL` on this server calls CoinGecko `GET https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=idr&include_24hr_change=true&include_last_updated_at=true` (coin ids: `solana`, `usd-coin`, `tether`; currencies: `idr`, `usd`, `myr`, `sgd`, `php`, `thb`, `eur`). `GET /api/prices?currency=idr` feeds the home price ticker (rates + 24h change for SOL/USDC/USDT). `GET /api/market?token=SOL&currency=idr` calls CoinGecko `GET /coins/solana/market_chart?vs_currency=idr&days=1` for the 24h sparkline in the quote box (downsampled to ≤48 points, cached ~5 min, hidden on any error — never fabricated points). All three are on the free Demo plan.
- **Server-side only:** the key is read from `COINGECKO_API_KEY` and sent as the `x-cg-demo-api-key` header. It never reaches the browser.
- **Caching & expiry:** each coin/currency rate is cached ~60s server-side; every quote carries `quotedAt` and a 2-minute `expiresAt`. The UI shows the converted amount, the rate (`1 SOL = … IDR`), and a live expiry countdown before the seller creates the link.
- **Conversion:** token amount = fiat amount / rate, rounded **up** at 6 decimal places so the seller is never underpaid by rounding.
- **No fabricated rates:** if the key is missing or CoinGecko fails, `/api/quote` returns a clear error and the UI shows no rate. `COINGECKO_MOCK=1` exists for local tests only, uses obviously round fake rates, and every response/UI surface is labelled MOCK.
- **Link creation re-quotes server-side:** the client's displayed quote is never trusted. `POST /api/links` with `priceAmount` + `priceCurrency` fetches a fresh CoinGecko quote, uses its converted amount, stores the pricing snapshot (fiat amount, rate, quote time) on the link, and rejects with 409 if the rate moved >0.5% from what the seller saw.
- **Attribution:** "Data by CoinGecko" (linked to coingecko.com) is shown wherever a rate appears — price ticker, quote box, payment-link cards, pay view, and footer.
- **Local amount formats:** merchant input like `150.000` or `150.000,50` is parsed as Indonesian thousand separators, not decimals — `Number("150.000")` would silently misprice a link 1000x.

## How Solana is used

- Sellers and payers use Solana wallet addresses; the seller's address is the payment destination and the payer's is both payer and refund address.
- Payments settle on Solana (devnet in this build; mainnet token mints are already branched in `server/index.mjs` — see [MAINNET.md](MAINNET.md)): SOL is native, USDC/USDT are SPL tokens (Circle devnet USDC mint on devnet).
- Routing is via MultiHopper's v2 Solana transfer API: the payer sends **one plain Solana transfer** to the transfer's payment address for the exact total (amount + fees), MultiHopper routes it multi-hop to the seller, and the app polls transfer status to `delivered` and shows a receipt with a Solana Explorer link. No program calls or signing from the app; HopperPay never holds funds.
- Address validation uses `@solana/web3.js` `PublicKey`; amounts are converted to base units (lamports / SPL base units) with integer math.

## Built from 1 Dec onwards

- HopperPay was built **10–11 Dec 2026** (payment links, MultiHopper v2 routing, devnet E2E delivery proof, live demo deploy).
- The CoinGecko IDR/USD-pricing feature described above was added **14 Dec 2026** for the Superteam Earn "Long Tail: Consumer Apps with Coingecko Data" hackathon.
- Everything in this repo was built from 1 Dec 2026 onwards.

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
export COINGECKO_API_KEY=CG-...   # free Demo key, for IDR/USD pricing (see .env.example)
# Local UI test without a key: COINGECKO_MOCK=1 npm start  (rates labelled MOCK)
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
- **Live frontend (static mirror):** https://risadeden76.github.io/hopperpay/ — GitHub Pages serves the UI from `docs/` and points at the Railway backend via `docs/config.js` (`window.HOPPERPAY_API_BASE`); the server allows cross-origin API calls (CORS).
- **Full app:** the server serves the frontend and the API from one process, so any Node host works. A `cloudflared` tunnel and `localtunnel` were both tried from this VM and both failed (egress proxy blocks tunnel handshakes: cloudflared TLS error, localtunnel silent hang, SSH-based tunnels blocked at the proxy). Render was abandoned — its free tier demanded a card ($1 auth) at deploy time. A stable host needs only `MULTIHOPPER_API_KEY` + `PORT` env vars. See [MAINNET.md](MAINNET.md).

## Project layout

- `server/` — Node.js HTTP server (no framework), MultiHopper client, CoinGecko quote client (`coingecko.mjs`), JSON link store
- `tests/` — quote conversion / error-path unit tests (`npm test`)
- `public/` — vanilla-JS frontend (create link, pay view, live status, receipt)
- `scripts/get-test-key.mjs` — devnet `mh_test_` key acquisition via the dashboard's SIWS flow
- `scripts/e2e-test.mjs` — devnet end-to-end test

## Honest notes

- Devnet only for now. No mainnet volume, no real users yet — the $100k qualifying-volume bar needs real sellers routing real invoices, which is a distribution problem, not a build problem.
- The campaign measurement window (21 Oct–30 Nov 2026 per the campaign FAQ) may already be closed; the Jan 2027 Earn deadline may govern evidence submission only. Do not treat any prize as certain.
