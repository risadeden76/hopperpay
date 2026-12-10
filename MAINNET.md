# HopperPay — mainnet readiness

## What changes for production

| Item | Devnet now | Mainnet |
|---|---|---|
| API base | `https://devnet.multihopper.com` | `https://multihopper.com` |
| API key | `mh_test_…` (devnet dashboard) | `mh_live_…` (production dashboard at `multihopper.com/developer/dashboard`) |
| Tokens | SOL + devnet USDC | SOL + USDC + USDT (real mints; USDT enabled in UI) |
| Money | Test SOL/USDC, no value | Real funds — payers fund their own payments; HopperPay never custodies |

**No code changes are expected beyond environment variables:**

```bash
export MULTIHOPPER_BASE=https://multihopper.com
export MULTIHOPPER_ENV=mainnet
export MULTIHOPPER_API_KEY=mh_live_...
```

Set `USDT` as available in `server/index.mjs` (`TOKENS.USDT.unavailable = false`, real USDT mint `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb`) and add the mainnet USDC mint (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`). The v2 API, request/response shapes, fee (0.5%) and polling logic are identical across environments.

## Checklist before mainnet

1. **Live key**: create `mh_live_` via the production dashboard (wallet-connect; a production wallet the owner controls). Store as an env var on the host — never in the repo.
2. **Attribution**: contact the MultiHopper builder chat (Telegram) to confirm how the production integration is identified/attributed to the challenge entry — required by the campaign FAQ *before* generating campaign volume.
3. **Measurement window**: confirm in the builder chat whether post-30-Nov-2026 volume counts. As written in the campaign FAQ, the window was 21 Oct–30 Nov 2026.
4. **Real-money warnings**: the UI already states fees and refund behavior; add a mainnet banner when `MULTIHOPPER_ENV=mainnet`.
5. **Screening**: mainnet has TRM compliance screening (~$0.04/screen, kept if screening refuses; principal refunded). The v2 `screening.feeLamports` is already surfaced in the payment instructions via `solAmount`.
6. **Persistence**: the JSON file store is fine for a demo; move links to a real database before real usage, and add webhook handling (`solana_transfer.delivered`) instead of browser polling.
7. **Fees/revenue**: integrator share is 0.25% of volume, paid atomically on-chain to the registered fee wallet — set `rewardsWallet` in the MultiHopper dashboard settings.
