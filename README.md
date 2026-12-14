# TailScout 🦎 — due-diligence agent for long-tail Solana tokens

Paste a Solana mint address. TailScout cross-checks **CoinGecko** market data
with **Solana RPC** authority checks and writes a sourced risk memo with a
0–100 score. Every number names its source; nothing is fabricated.

Built for the Long Tail AI Agents bounty (Superteam Earn × CoinGecko),
14 Dec 2026. Zero dependencies, Node ≥ 18.

## Run
```bash
node src/tailscout.mjs scout DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263   # BONK
node src/tailscout.mjs json  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v   # USDC, JSON memo
node src/tailscout.mjs watch add <mint>     # watchlist
node src/tailscout.mjs serve 8787           # web UI at http://localhost:8787
```

## How CoinGecko is used
- `GET /api/v3/coins/solana/contract/{mint}` — price, market cap, 24h volume,
  liquidity score, sentiment, categories. Works keyless (rate-limited);
  with `COINGECKO_API_KEY` set it sends `x-cg-demo-api-key`.
- `GET /api/v3/onchain/networks/solana/tokens/{mint}/pools` (CoinGecko
  Onchain / GeckoTerminal) — DEX pools and reserve liquidity. This endpoint
  returns HTTP 401 without a key, so TailScout skips it and says so in the
  memo instead of inventing pool data. Set a free demo key to enable it.

## How Solana is used
- `getAccountInfo` (jsonParsed) on the mint: decimals, supply, and the two
  checks that matter most for long-tail tokens — **mint authority** (can
  supply be inflated?) and **freeze authority** (can holders be frozen?).
- `getTokenLargestAccounts` for holder concentration (top-1 / top-10 %).
  Some public RPCs block or rate-limit this method; TailScout reports that
  honestly and still scores the rest. Point `SOLANA_RPC_URL` at your own
  endpoint for full concentration data.

## Scoring
Starts at 100. Active mint authority −25, freeze authority −20, largest
holder >20% −20, top-10 >60% −10, not on CoinGecko −15, thin volume −10,
DEX reserve <$50k −15 (with key). ≥80 low-risk signals, ≥55 caution, else
high-risk signals. Automated signals only — not financial advice.

## Config
Copy `.env.example`: `COINGECKO_API_KEY` (optional, free demo tier),
`SOLANA_RPC_URL` (default publicnode).

## Verified live run (14 Dec 2026)
See `docs/live-run-output.txt`: BONK 100/100 (authorities revoked),
USDC 55/100 CAUTION (Circle keeps mint + freeze authority — correctly
flagged), WIF via the web API. Screenshots in `screenshots/`.
