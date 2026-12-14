#!/usr/bin/env node
// TailScout — due-diligence agent for long-tail Solana tokens.
// CoinGecko (market + onchain when a key is set) x Solana RPC (authority checks).
// Zero dependencies, Node >= 18.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";

const CG = "https://api.coingecko.com/api/v3";
const RPC = process.env.SOLANA_RPC_URL || "https://solana-rpc.publicnode.com";
const KEY = process.env.COINGECKO_API_KEY || "";
const WATCH = new URL("../watchlist.json", import.meta.url).pathname;

async function jget(url, headers = {}) {
  const r = await fetch(url, { headers: { accept: "application/json", ...headers } });
  const t = await r.text();
  let body; try { body = JSON.parse(t); } catch { body = { raw: t.slice(0, 200) }; }
  return { status: r.status, body };
}
async function rpc(method, params) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return (await r.json()).result;
}

export async function scout(mint) {
  const memo = { mint, at: new Date().toISOString(), sources: [], flags: [], score: 100 };
  const flag = (sev, msg, pts) => { memo.flags.push({ sev, msg }); memo.score -= pts; };

  // 1) Solana RPC: mint account, authorities, supply, largest holders
  const acct = await rpc("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
  memo.sources.push(`Solana RPC ${RPC} getAccountInfo`);
  if (!acct?.value) { flag("critical", "Mint account not found on Solana mainnet", 60); return finish(memo); }
  const info = acct.value.data?.parsed?.info || {};
  memo.solana = {
    ownerProgram: acct.value.owner,
    decimals: info.decimals,
    supplyRaw: info.supply,
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
  };
  if (info.mintAuthority) flag("high", `Mint authority still active (${info.mintAuthority}) — supply can be inflated`, 25);
  else memo.flags.push({ sev: "ok", msg: "Mint authority revoked" });
  if (info.freezeAuthority) flag("high", `Freeze authority still active (${info.freezeAuthority}) — holders can be frozen`, 20);
  else memo.flags.push({ sev: "ok", msg: "Freeze authority revoked" });

  const largest = await rpc("getTokenLargestAccounts", [mint]);
  memo.sources.push("Solana RPC getTokenLargestAccounts");
  if (!largest?.value?.length) memo.flags.push({ sev: "info", msg: "Holder concentration unavailable from this RPC (method blocked/rate-limited) — set SOLANA_RPC_URL to your own endpoint" });
  const supply = Number(info.supply || 0);
  if (largest?.value?.length && supply > 0) {
    const top = largest.value.slice(0, 10).map(a => ({ address: a.address, pct: +(100 * Number(a.amount) / supply).toFixed(2) }));
    memo.topHolders = top;
    const top1 = top[0]?.pct || 0, top10 = top.reduce((s, a) => s + a.pct, 0);
    memo.concentration = { top1Pct: top1, top10Pct: +top10.toFixed(2) };
    if (top1 > 20) flag("high", `Largest account holds ${top1}% of supply`, 20);
    else if (top1 > 10) flag("medium", `Largest account holds ${top1}% of supply`, 10);
    if (top10 > 60) flag("medium", `Top 10 accounts hold ${top10.toFixed(1)}% of supply`, 10);
  }

  // 2) CoinGecko: coin by Solana contract (works keyless, rate-limited)
  const cg = await jget(`${CG}/coins/solana/contract/${mint}`, KEY ? { "x-cg-demo-api-key": KEY } : {});
  memo.sources.push(`CoinGecko GET /coins/solana/contract/${mint} -> HTTP ${cg.status}`);
  if (cg.status === 200 && cg.body.id) {
    const d = cg.body, m = d.market_data || {};
    memo.coingecko = {
      id: d.id, name: d.name, symbol: (d.symbol || "").toUpperCase(),
      priceUsd: m.current_price?.usd ?? null,
      marketCapUsd: m.market_cap?.usd ?? null,
      volume24hUsd: m.total_volume?.usd ?? null,
      liquidityScore: d.liquidity_score ?? null,
      sentimentUpPct: d.sentiment_votes_up_percentage ?? null,
      categories: d.categories || [],
    };
    if ((m.total_volume?.usd ?? 0) < 10000) flag("medium", "24h volume under $10k on CoinGecko — thin exit liquidity", 10);
    if ((m.market_cap?.usd ?? 0) > 0 && (m.total_volume?.usd ?? 0) / m.market_cap.usd < 0.01)
      flag("low", "Volume/market-cap ratio under 1%", 5);
  } else if (cg.status === 404) {
    flag("medium", "Not listed on CoinGecko — no market data, verify manually", 15);
  } else {
    flag("low", `CoinGecko lookup unavailable (HTTP ${cg.status}) — score excludes market data`, 0);
  }

  // 3) CoinGecko Onchain (GeckoTerminal) pools — needs API key
  if (KEY) {
    const oc = await jget(`${CG}/onchain/networks/solana/tokens/${mint}/pools`, { "x-cg-demo-api-key": KEY });
    memo.sources.push(`CoinGecko Onchain GET /onchain/networks/solana/tokens/${mint}/pools -> HTTP ${oc.status}`);
    const pools = oc.body?.data || [];
    memo.pools = pools.slice(0, 5).map(p => ({
      dex: p.relationships?.dex?.data?.id, reserveUsd: p.attributes?.reserve_in_usd,
      volume24hUsd: p.attributes?.volume_usd?.h24 }));
    const liq = pools.reduce((s, p) => s + Number(p.attributes?.reserve_in_usd || 0), 0);
    if (pools.length && liq < 50000) flag("high", `Total DEX reserve only $${Math.round(liq).toLocaleString()}`, 15);
  } else {
    memo.sources.push("CoinGecko Onchain pools skipped: no COINGECKO_API_KEY set (endpoint returns 401 keyless)");
  }
  return finish(memo);
}
function finish(memo) {
  memo.score = Math.max(0, memo.score);
  memo.verdict = memo.score >= 80 ? "LOW RISK signals" : memo.score >= 55 ? "CAUTION" : "HIGH RISK signals";
  memo.note = "Automated signals only, not financial advice. Every number above names its source.";
  return memo;
}

export function render(m) {
  const L = [`TailScout memo — ${m.mint}`, `score ${m.score}/100 · ${m.verdict} · ${m.at}`];
  if (m.coingecko) L.push(`CoinGecko: ${m.coingecko.name} (${m.coingecko.symbol}) $${m.coingecko.priceUsd} mcap $${m.coingecko.marketCapUsd?.toLocaleString()} vol24h $${m.coingecko.volume24hUsd?.toLocaleString()}`);
  if (m.solana) L.push(`Solana: decimals ${m.solana.decimals} mintAuth ${m.solana.mintAuthority ?? "revoked"} freezeAuth ${m.solana.freezeAuthority ?? "revoked"}`);
  if (m.concentration) L.push(`Holders: top1 ${m.concentration.top1Pct}% top10 ${m.concentration.top10Pct}%`);
  for (const f of m.flags) L.push(`  [${f.sev}] ${f.msg}`);
  L.push("Sources: " + m.sources.join(" | "));
  return L.join("\n");
}

function watch(cmd, mint) {
  const list = existsSync(WATCH) ? JSON.parse(readFileSync(WATCH, "utf8")) : [];
  if (cmd === "add" && mint && !list.includes(mint)) list.push(mint);
  if (cmd === "remove") { const i = list.indexOf(mint); if (i >= 0) list.splice(i, 1); }
  writeFileSync(WATCH, JSON.stringify(list, null, 2));
  return list;
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "scout" && arg) console.log(render(await scout(arg)));
else if (cmd === "json" && arg) console.log(JSON.stringify(await scout(arg), null, 2));
else if (cmd === "watch") console.log(watch(arg, process.argv[4]).join("\n") || "(empty)");
else if (cmd === "serve") {
  const port = Number(arg || 8787);
  createServer(async (req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/api/scout") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(await scout(u.searchParams.get("mint") || ""), null, 2));
    }
    res.setHeader("content-type", "text/html");
    res.end(readFileSync(new URL("../public/index.html", import.meta.url), "utf8"));
  }).listen(port, () => console.log(`TailScout web http://localhost:${port}`));
} else console.log("usage: tailscout scout|json <mint> | watch add|remove|list [mint] | serve [port]");
