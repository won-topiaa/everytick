// A wallet to look through, for the scripts. The screens behind a wallet (positions, orders, history, funding,
// balances, the portfolio) were never opened by the feel scripts, because no wallet was connected: the owner found
// four faults there in one sitting (18 Nov 2026). This registers a wallet-standard wallet in the page that answers
// "connect" with a public address and refuses every signature, so those screens show a real account's real data
// and nothing can be signed. The address is any account that is active now (a public trader from /api/whales).
// Works where the app runs on the wallet standard (a local build without a Privy app id).
export async function viewAs(ctx, address, name = "Viewer (test)") {
  await ctx.addInitScript(({ address, name }) => {
    const no = async () => { throw new Error("A test wallet: it looks, it does not sign."); };
    const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const bytes = (() => { let n = 0n; for (const c of address) n = n * 58n + BigInt(A.indexOf(c)); const out = new Uint8Array(32); for (let i = 31; i >= 0; i--) { out[i] = Number(n & 255n); n >>= 8n; } return out; })();
    const account = { address, publicKey: bytes, chains: ["solana:mainnet"], features: ["solana:signTransaction", "solana:signMessage"] };
    const wallet = {
      version: "1.0.0", name, icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E", chains: ["solana:mainnet"], accounts: [account],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
        "standard:events": { version: "1.0.0", on: () => () => undefined },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: no },
        "solana:signMessage": { version: "1.0.0", signMessage: no },
      },
    };
    const register = (api) => api.register(wallet);
    try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register })); } catch {}
    window.addEventListener("wallet-standard:app-ready", (e) => { try { (e.detail || { register: () => undefined }).register?.(wallet); } catch {} window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register })); });
  }, { address, name });
}
/** press Connect and pick the viewer; true when the bar shows the address */
export async function connect(p, address) {
  const go = p.locator(".os-go, .w-connect").first();
  if (await go.count()) { await go.click().catch(() => undefined); await p.waitForTimeout(500); }
  const pick = p.locator("button", { hasText: "Viewer (test)" }).first();
  if (await pick.count()) { await pick.click(); await p.waitForTimeout(1500); }
  return (await p.locator(".os-wallet").innerText().catch(() => "")).includes(address.slice(0, 4));
}
/** an account that is trading now: the largest position on a market, from the public whales feed */
export async function activeTrader(base, symbol = "SOL") {
  const j = await fetch(base + "/api/whales?symbol=" + symbol).then((r) => r.json());
  const p = (j.positions || []).find((x) => Number(x.lastTrade) > 0) || (j.positions || [])[0];
  return p ? p.trader : null;
}
/**
 * A local build reads wallets through a public RPC that refuses most of it (holdings answer 502). For the pages a
 * script looks at, the wallet's read-only answers are taken from the live site instead: public data, GET only.
 */
export async function walletFromLive(ctx, live = "https://everytick.xyz") {
  await ctx.route(/\/api\/wallet\/(holdings|sol)\?/, async (route) => {
    const u = new URL(route.request().url());
    if (route.request().method() !== "GET") return route.continue();
    const r = await route.fetch({ url: live + u.pathname + u.search }).catch(() => null);
    return r ? route.fulfill({ response: r }) : route.continue();
  });
}
