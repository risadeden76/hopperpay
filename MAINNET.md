# HopperPay — mainnet readiness

## What changes for production

| Item | Devnet now | Mainnet |
|---|---|---|
| API base | `https://devnet.multihopper.com` | `https://multihopper.com` |
| API key | `mh_test_…` (devnet dashboard) | `mh_live_…` (production dashboard at `multihopper.com/developer/dashboard`) |
| Tokens | SOL + devnet USDC | SOL + USDC + USDT (real mints; USDT enabled in UI) |
| Money | Test SOL/USDC, no value | Real funds — payers fund their own payments; HopperPay never custodies |

**Code changes for the cutover (the old "no code changes beyond env vars" claim was false — the token table was static and the devnet USDC mint would have been used on mainnet):**

```bash
export MULTIHOPPER_BASE=https://multihopper.com
export MULTIHOPPER_ENV=mainnet
export MULTIHOPPER_API_KEY=mh_live_...
```

The server now branches the token table on `MULTIHOPPER_ENV` (`server/index.mjs`): mainnet uses the real USDC mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` and real USDT mint `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb` (both enabled in the UI); the Explorer URL is derived from the environment (devnet links carry `?cluster=devnet`, mainnet links do not). The v2 API, request/response shapes, fee (0.5%) and polling logic are identical across environments. The mainnet banner in the UI is still to be implemented (checklist item 4).

## Checklist before mainnet

1. **Live key**: create `mh_live_` via the production dashboard (wallet-connect; a production wallet the owner controls). Store as an env var on the host — never in the repo.
2. **Attribution**: contact the MultiHopper builder chat (Telegram) to confirm how the production integration is identified/attributed to the challenge entry — required by the campaign FAQ *before* generating campaign volume.
3. **Measurement window**: confirm in the builder chat whether post-30-Nov-2026 volume counts. As written in the campaign FAQ, the window was 21 Oct–30 Nov 2026.
4. **Real-money warnings**: the UI already states fees and refund behavior; add a mainnet banner when `MULTIHOPPER_ENV=mainnet` (not yet implemented in code).
5. **Screening**: mainnet has TRM compliance screening (~$0.04/screen, kept if screening refuses; principal refunded). On v2 the screening fee is included in the single `payment.amount` total shown to the payer — there is no separate SOL leg and no `solAmount` field in v2 responses.
6. **Persistence**: the JSON file store is fine for a demo; move links to a real database before real usage, and add webhook handling (`solana_transfer.delivered`) instead of browser polling. **Free-tier hosts have ephemeral disks** — on Render/Railway free tiers `data/links.json` is wiped on every redeploy/restart, so even the demo loses all links; point `HOPPERPAY_DATA` at persistent storage or a database before relying on link history.
7. **Fees/revenue**: integrator share is 0.25% of volume, paid atomically on-chain to the registered fee wallet — set `rewardsWallet` in the MultiHopper dashboard settings. **The provider must be registered on the *mainnet* dashboard** (a devnet provider registration does not carry over).
8. **Rate limiting / auth**: the demo rate-limits link creation (10/min/IP) and strips payer wallets from the public link list, but there is no auth or ownership — a mainnet deployment needs real auth before it can be trusted with public traffic.
9. **Key rotation / revocation**: plan how the `mh_live_` key is rotated if leaked (dashboard revocation + host env update + redeploy) and how a compromise is detected; never log the key anywhere.
10. **Logging / alerting**: the server only logs to stdout; add structured logging and an alert (e.g. on repeated MultiHopper 5xx or on `refunded` spikes) before real volume.
11. **Mainnet v2 confirmation**: before any volume, run one small real mainnet transfer and confirm the v2 response shape, screening-fee behaviour, and USDT mint handling match devnet observations — do not assume parity.
