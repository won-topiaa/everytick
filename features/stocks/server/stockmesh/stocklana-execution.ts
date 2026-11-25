import { ServiceExchangeError } from "./service-exchange/errors.ts";
import { loadQuoteManifest } from "./stock-directory-server.ts";
import { stockRelease, assertStockReleaseBinding } from "./stock-release.ts";
import { parseStrategyResponse } from "./stock-strategy.ts";
import { parseBasketPrepared,parseBasketReceipt,parseInvestmentStatus } from "./stock-basket.ts";
import { STOCKLANA_INPUTS, legacyStockMetadata, isStocklanaInput, isStocklanaInstrument, type StocklanaInputSymbol, type StocklanaInstrument } from "./stocklana-assets.ts";

const QUOTE_ID = /^stkq_[a-f0-9]{32}$/;
const PRODUCT_ID = /^stkprd_[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const OWNER = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;
const UINT = /^(?:0|[1-9][0-9]{0,19})$/;
const VENUES = new Set(["Internal Crossing", "Issuer Conversion", "Phoenix", "Raydium CPMM", "Raydium CLMM", "Raydium AMM v4", "Orca Whirlpool", "Meteora DLMM", "Meteora DAMM v2", "Byreal CLMM", "Riptide", "RFQ", "Primary"]);
const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);

export type StocklanaBuyQuoteRequest = {
  instrument: StocklanaInstrument;
  side: "BUY";
  notional: string;
  notionalAsset: StocklanaInputSymbol;
  maxSlippageBps: number;
};

export type StocklanaSellQuoteRequest = {
  instrument: StocklanaInstrument;
  side: "SELL";
  notional: string;
  notionalAsset: StocklanaInputSymbol;
  maxSlippageBps: number;
  productMint: string;
};

export type StocklanaQuoteRequest = StocklanaBuyQuoteRequest | StocklanaSellQuoteRequest;

export type StocklanaClearingIntent = {
  owner: string;
  nonce: string;
  sellAsset: string;
  buyAsset: string;
  amountAtoms: string;
  minOutAtoms: string;
  expiresAtSlot: string;
};

export type StocklanaClearingRequest = {
  instrument: StocklanaInstrument;
  intents: StocklanaClearingIntent[];
};

export type StocklanaPortfolioHolding = {
  instrument: StocklanaInstrument;
  productId: string;
  issuer: string;
  symbol: string;
  mint: string;
  tokenProgram: string;
  rawDecimals: number;
  atoms: string;
};

export async function stocklanaStatus() {
  const status = parseStocklanaStatus(await call("/v1/status", undefined, 3_000));
  // Older deployed engines omit products. Only an explicitly pinned copy of
  // that engine's production manifest may supply metadata; never the discovery
  // catalog or development manifest. Explicit [] remains an upstream denial.
  const pin = process.env.SKEW_STOCKLANA_LEGACY_MANIFEST_SHA256;
  if (status.products !== undefined || !pin || status.policyIntegrity !== "CANONICAL_DOCUMENT_BOUND") return status;
  const bindings = await loadQuoteManifest(pin);
  return { ...status, products: bindings.map(p => ({ instrument: p.instrument, mint: p.mint,
    decimals: p.decimals, productId: p.executionProductId, issuer: p.issuer, symbol: p.symbol })) };
}

export async function stocklanaPortfolio(value: unknown) {
  const input = record(value, "portfolio request");
  exactKeys(input, ["owner"]);
  const owner = string(input.owner, "Solana owner", OWNER);
  return parseStocklanaPortfolio(await call("/v1/portfolio", { owner }, 20_000), owner);
}

export async function stocklanaOrders(value: unknown, requester: string) {
  const input = record(value, "orders request");
  exactKeys(input, ["owner", "preparedId", "offset", "revision"]);
  const owner = string(input.owner, "Solana owner", OWNER);
  assertStocklanaRequester(requester, owner);
  const preparedId = input.preparedId === undefined ? undefined : string(input.preparedId, "prepared ID", /^stkp_[a-f0-9]{32}$/);
  const offset = input.offset === undefined ? 0 : integer(input.offset, 0, 1_000_000);
  const revision = input.revision === undefined ? undefined : string(input.revision, "history revision", HASH);
  if ((offset && !revision) || (preparedId && offset)) throw new ServiceExchangeError("STOCKLANA_ORDERS_INVALID", "Refresh history before requesting another page.", 422);
  return parseStocklanaOrders(await call("/v1/orders", { owner, ...(preparedId ? { preparedId } : {}), ...(offset || revision ? { offset, revision } : {}) }, 12_000), owner, preparedId, offset);
}

export function parseStocklanaOrders(value: unknown, owner: string, preparedId?: string, expectedOffset = 0) {
  const input = record(value, "orders");
  if (input.schema !== "skew.stockmesh.orders/v1" || input.owner !== owner || input.observation !== "PROVIDER_OBSERVED"
    || typeof input.refreshSucceeded !== "boolean" || typeof input.truncated !== "boolean"
    || !iso(input.observedAt) || !Array.isArray(input.orders) || input.orders.length > 64) invalidResponse();
  const ids = new Set<string>();
  const signatures = new Set<string>();
  const orders = input.orders.map((value) => {
    const row = record(value, "order");
    const id = string(row.preparedId, "prepared ID", /^stkp_[a-f0-9]{32}$/);
    const signature = string(row.signature, "signature", /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
    const phase = string(row.phase, "phase", /^(PREPARED|SUBMITTED|UNKNOWN|FINALIZED|FAILED|EXPIRED_UNSENT|PREFLIGHT_REJECTED|EXPIRED_NO_FILL|RECONCILED)$/);
    if (phase === "EXPIRED_UNSENT" && row.attempts !== 0) invalidResponse();
    if (phase === "PREFLIGHT_REJECTED" && row.attempts !== 1) invalidResponse();
    if (ids.has(id) || signatures.has(signature) || (preparedId && id !== preparedId)
      || row.receiptVerified !== (phase === "RECONCILED") || !["BUY", "SELL"].includes(String(row.side))) invalidResponse();
    ids.add(id); signatures.add(signature);
    if(row.kind!==undefined&&!['STOCK','BASKET'].includes(String(row.kind)))invalidResponse();
    const trade = row.trade == null ? undefined : parseSecondaryTrade(row.trade);
    if (trade && trade.side !== row.side) invalidResponse();
    return { preparedId: id, signature, phase, side: String(row.side),kind:row.kind==='BASKET'?'BASKET' as const:'STOCK' as const, attempts: integer(row.attempts, 0, 3), receiptVerified: phase === "RECONCILED", ...(trade ? { trade } : {}) };
  });
  const page = input.page === undefined ? undefined : (() => {
    const p = record(input.page, "history page");
    const offset = integer(p.offset, 0, 1_000_000), totalOrders = integer(p.totalOrders, 0, 1_000_000);
    const nextOffset = p.nextOffset === null ? null : integer(p.nextOffset, 1, 1_000_000);
    if (offset !== expectedOffset || offset + orders.length > totalOrders || (nextOffset !== null && (nextOffset !== offset + orders.length || nextOffset >= totalOrders))
      || (nextOffset === null && offset + orders.length !== totalOrders) || input.truncated !== (nextOffset !== null)) invalidResponse();
    return { revision: string(p.revision, "history revision", HASH), offset, nextOffset, totalOrders, activeOrders: integer(p.activeOrders, 0, totalOrders) };
  })();
  if (expectedOffset && !page) invalidResponse();
  return { schema: "skew.stockmesh.orders/v1" as const, owner, observedAt: input.observedAt as string,
    refreshSucceeded: input.refreshSucceeded, truncated: input.truncated, orders, ...(page ? { page } : {}) };
}

export async function stocklanaQuote(value: unknown) {
  const request = parseQuoteRequest(value);
  // BUY cash precision is known. The backend owns catalog/route selection;
  // a cached/warm-bank status list is not the universe and must not filter it.
  // SELL sends the exact held mint and decimal amount. Its selected native
  // lane resolves precision; validate the returned atomic amount below. This
  // avoids a second, smaller status list becoming a sell-universe allowlist.
  if (request.side === "SELL") {
    return parseStocklanaQuote(await call("/v1/quote", request, 2_500), request);
  }
  const decimals = STOCKLANA_INPUTS[request.notionalAsset].decimals;
  const maximumAtoms = STOCKLANA_INPUTS[request.notionalAsset].maximumAtoms;
  const notionalAtoms = decimalAtoms(request.notional, decimals, maximumAtoms);
  return parseStocklanaQuote(await call("/v1/quote", { ...request, notionalAtoms }, 2_500), request, notionalAtoms);
}

export async function stocklanaPrepare(value: unknown, requester?: string) {
  const input = record(value, "prepare request");
  exactKeys(input, ["quoteId", "owner"]);
  const quoteId = string(input.quoteId, "quote ID", QUOTE_ID);
  const owner = string(input.owner, "Solana owner", OWNER);
  if (requester !== undefined) assertStocklanaRequester(requester, owner);
  const prepared = parseStocklanaPrepared(await call("/v1/prepare", { quoteId, owner }, 12_000));
  if (prepared.quoteId !== quoteId || prepared.owner !== owner) invalidResponse();
  return prepared;
}

export async function stocklanaSubmit(value: unknown, requester?: string) {
  const input = record(value, "submission request");
  exactKeys(input, ["quoteId", "preparedId", "owner", "signedTransactionBase64"]);
  const quoteId = string(input.quoteId, "quote ID", QUOTE_ID);
  const preparedId = string(input.preparedId, "prepared ID", /^stkp_[a-f0-9]{32}$/);
  const owner = string(input.owner, "Solana owner", OWNER);
  const signedTransactionBase64 = string(input.signedTransactionBase64, "signed transaction", /^[A-Za-z0-9+/]+={0,2}$/);
  const wire = Buffer.from(signedTransactionBase64, "base64");
  if (wire.length < 65 || wire.length > 1232 || wire.toString("base64") !== signedTransactionBase64) {
    throw new ServiceExchangeError("STOCKLANA_SUBMIT_INVALID", "The signed transaction is not a bounded Solana wire.", 422);
  }
  if (requester !== undefined) assertStocklanaRequester(requester, owner);
  return parseStocklanaSubmission(
    await call("/v1/submit", { quoteId, preparedId, owner, signedTransactionBase64 }, 12_000),
    { quoteId, preparedId },
  );
}

export async function stocklanaFreeze(value: unknown, requester?: string) {
  const input = record(value, "frozen intent request");
  exactKeys(input, ["quoteId", "owner", "ownerNonce", "deadlineSlot"]);
  const quoteId = string(input.quoteId, "quote ID", QUOTE_ID);
  const owner = string(input.owner, "Solana owner", OWNER);
  const ownerNonce = uint(input.ownerNonce);
  const deadlineSlot = uint(input.deadlineSlot);
  if (BigInt(ownerNonce) >= 18_446_744_073_709_551_615n || BigInt(deadlineSlot) === 0n) {
    throw new ServiceExchangeError("STOCKMESH_FREEZE_INVALID", "Owner nonce or deadline is invalid.", 422);
  }
  if (requester !== undefined) assertStocklanaRequester(requester, owner);
  const payload = record(await call("/v1/executor/freeze", { quoteId, owner, ownerNonce, deadlineSlot }, 2_500), "frozen intent");
  if (payload.schema !== "skew.stockmesh.frozen-intent/v1" || payload.quoteId !== quoteId) invalidResponse();
  const intentCommitment = string(payload.intentCommitment, "intent commitment", HASH);
  const intent = record(payload.intent, "frozen intent body");
  const productIds = Array.isArray(intent.admittedProductIds)
    ? intent.admittedProductIds.map((id) => string(id, "committed product ID", HASH))
    : [];
  if (intent.owner !== owner || intent.ownerNonce !== ownerNonce || productIds.length < 1 || productIds.length > 8
    || new Set(productIds).size !== productIds.length || !isStocklanaInstrument(intent.instrument)
    || typeof intent.inputMint !== "string" || !OWNER.test(intent.inputMint)
    || BigInt(uint(intent.inputAtoms)) === 0n || BigInt(uint(intent.minimumExposureQ32)) === 0n
    || string(intent.productPolicyHash, "product policy hash", HASH).length !== 64
    || string(intent.worldGenerationHash, "world generation hash", HASH).length !== 64
    || uint(intent.deadlineSlot) !== deadlineSlot || string(intent.intentId, "intent ID", HASH).length !== 64) invalidResponse();
  const authorization = record(payload.authorization, "frozen intent authorization");
  if (authorization.ownerSignatureRequired !== true || authorization.serverSigned !== false
    || !Array.isArray(authorization.executorBidMustBind)
    || authorization.executorBidMustBind.join(",") !== "intentCommitment,worldGenerationHash,transactionMessageHash") invalidResponse();
  return { schema: "skew.stockmesh.frozen-intent/v1" as const, quoteId, intentCommitment, intent, authorization };
}

export async function stocklanaClearingPreview(value: unknown) {
  const request = parseClearingRequest(value);
  return parseStocklanaClearingPreview(
    await call("/v1/clear/preview", request as unknown as Record<string, unknown>, 5_000),
    request,
  );
}

export function assertStocklanaRequester(requester: string, owner: string): void {
  if (requester !== `solana:${owner}`) {
    throw new ServiceExchangeError("STOCKLANA_OWNER_MISMATCH", "The signed-in Solana wallet must own this prepared transaction.", 403);
  }
}

export async function stocklanaAgentQuote(value: unknown) {
  return stocklanaQuote(value);
}

export async function stocklanaBody(request: Request, maximumBytes = 8 * 1024): Promise<unknown> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 32 * 1024) {
    throw new ServiceExchangeError("BODY_BOUND", "Request body bound is invalid.", 500);
  }
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    throw new ServiceExchangeError("CONTENT_TYPE", "Use application/json.", 415);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ServiceExchangeError("INVALID_BODY", "A JSON object is required.", 400);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximumBytes) throw new ServiceExchangeError("BODY_TOO_LARGE", "Request exceeds its bounded size.", 413);
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    return record(value, "request");
  } catch (error) {
    if (error instanceof ServiceExchangeError) throw error;
    throw new ServiceExchangeError("INVALID_JSON", "Use a JSON object.", 400);
  }
}

export async function stocklanaStrategies(value: unknown) {
  const body = record(value, "ETF request");
  if (!["LIST", "GET", "CHALLENGE", "PUBLISH", "PREVIEW"].includes(String(body.operation))) throw new ServiceExchangeError("STOCKLANA_STRATEGY_REQUEST", "Choose an ETF action.", 400);
  const response = parseStrategyResponse(await call("/v1/strategies", body, body.operation === "PREVIEW" ? 12_000 : 5_000));
  const schema = body.operation === "LIST" ? "xtxc.strategies/v1" : body.operation === "CHALLENGE" ? "xtxc.strategy-challenge/v1" : body.operation === "PREVIEW" ? "xtxc.strategy-preview/v1" : "xtxc.strategy/v1";
  if (response.schema !== schema) invalidResponse();
  // Signed fee proposals do not activate collection. Keep the public API as
  // explicit as the review UI; old signed documents remain byte-for-byte intact.
  if (response.schema !== "xtxc.strategy-preview/v1") return { ...response,
    creatorSettlement: { status: "NOT_ACTIVATED", collectionEnabled: false,
      activeFeeBps: 0, requiresSeparateInvestorApproval: true } };
  if (response.strategyId !== body.strategyId || response.versionHash !== body.versionHash || response.inputAtoms !== body.inputAtoms) invalidResponse();
  return { ...response, legs: response.legs.map((leg) => {
    if (leg.status !== 200) return leg;
    const amount = BigInt(leg.inputAtoms);
    // Reuse the stock ticket's full issuer/rights/route/exposure validation.
    // A basket must not introduce a weaker way to display a stock quote.
    const quote = parseStocklanaQuote(leg.quote, { instrument: leg.instrument, side: "BUY", notionalAsset: "USDC",
      notional: `${amount / 1000000n}.${(amount % 1000000n).toString().padStart(6, "0")}`, maxSlippageBps: integer(body.maxSlippageBps, 1, 100) }, leg.inputAtoms);
    return { ...leg, quote };
  }) };
}

export async function stocklanaStrategyPrepare(value:unknown,requester:string){
  const v=record(value,'investment');exactKeys(v,['operation','strategyId','versionHash','owner','inputAtoms','catalogRevision','maxSlippageBps']);
  if(v.operation!=='PREPARE')invalidResponse();
  const owner=string(v.owner,'owner',OWNER);assertStocklanaRequester(requester,owner);
  const strategyId=string(v.strategyId,'strategy',/^stks_[a-f0-9]{64}$/),versionHash=string(v.versionHash,'version',HASH),catalogRevision=string(v.catalogRevision,'catalog',HASH),inputAtoms=uint(v.inputAtoms);
  if(BigInt(inputAtoms)===0n||BigInt(inputAtoms)>500_000_000_000n)invalidResponse();
  const prepared=parseBasketPrepared(await call('/v1/strategies',{operation:'PREPARE',strategyId,versionHash,owner,inputAtoms,catalogRevision,maxSlippageBps:integer(v.maxSlippageBps,1,100)},15000));
  if(prepared.owner!==owner||prepared.strategyId!==strategyId||prepared.versionHash!==versionHash||prepared.inputAtoms!==inputAtoms||prepared.execution.catalogRevision!==catalogRevision)invalidResponse();
  return prepared;
}

export async function stocklanaStrategyContinue(value:unknown,requester:string){
 const v=record(value,'investment');exactKeys(v,['operation','strategyId','versionHash','owner','inputAtoms','catalogRevision','maxSlippageBps','nonce','prepareNext']);
 if(v.operation!=='CONTINUE'||typeof v.prepareNext!=='boolean')invalidResponse();
 const owner=string(v.owner,'owner',OWNER);assertStocklanaRequester(requester,owner);
 const strategyId=string(v.strategyId,'strategy',/^stks_[a-f0-9]{64}$/),versionHash=string(v.versionHash,'version',HASH),catalogRevision=string(v.catalogRevision,'catalog',HASH),inputAtoms=uint(v.inputAtoms),nonce=string(v.nonce,'investment nonce',/^[a-f0-9]{32}$/),maxSlippageBps=integer(v.maxSlippageBps,1,100);
 if(BigInt(inputAtoms)===0n||BigInt(inputAtoms)>500000000000n)invalidResponse();
 const response=await call('/v1/strategies',{operation:'CONTINUE',strategyId,versionHash,owner,inputAtoms,catalogRevision,maxSlippageBps,nonce,prepareNext:v.prepareNext},15000);
 const isPrepared=record(response,'investment').schema==='xtxc.strategy-prepared/v1';
 const result=isPrepared?parseBasketPrepared(response):parseInvestmentStatus(response);
 const plan=result.schema==='xtxc.strategy-prepared/v1'?result.investment?.plan:result.plan;
 if(!plan||plan.owner!==owner||plan.strategyId!==strategyId||plan.versionHash!==versionHash||plan.totalInputAtoms!==inputAtoms||plan.nonce!==nonce||plan.maxSlippageBps!==maxSlippageBps
  ||(result.schema==='xtxc.strategy-prepared/v1'&&(!v.prepareNext||result.execution.catalogRevision!==catalogRevision)))invalidResponse();
 return result;
}

type StocklanaPath = "/v1/status" | "/v1/quote" | "/v1/portfolio" | "/v1/orders" | "/v1/prepare" | "/v1/submit" | "/v1/clear/preview" | "/v1/executor/freeze" | "/v1/strategies";

// Server-side only. Opt-in cutover binds the complete stock lifecycle to one
// quote cache and journal; basket/executor paths never silently change meaning.
export function stocklanaTransport(path: StocklanaPath, env: Record<string, string | undefined> = process.env) {
  const publicHotPath = path === "/v1/status" || path === "/v1/quote" || path === "/v1/portfolio";
  const trade = ["/v1/status", "/v1/quote", "/v1/prepare", "/v1/submit", "/v1/orders", "/v1/portfolio"].includes(path)
    && (env.SKEW_STOCKLANA_TRADE_URL !== undefined || env.SKEW_STOCKLANA_TRADE_TOKEN !== undefined);
  const walletReader = path === "/v1/portfolio" && !!env.SKEW_STOCKLANA_WALLET_URL;
  const origin = (trade ? env.SKEW_STOCKLANA_TRADE_URL : walletReader ? env.SKEW_STOCKLANA_WALLET_URL : publicHotPath
    ? env.SKEW_STOCKLANA_ENGINE_URL
    : env.SKEW_STOCKLANA_CONTROL_URL ?? env.SKEW_STOCKLANA_ENGINE_URL)?.trim();
  const token = (trade ? env.SKEW_STOCKLANA_TRADE_TOKEN : walletReader ? env.SKEW_STOCKLANA_WALLET_TOKEN : publicHotPath
    ? env.SKEW_STOCKLANA_ENGINE_TOKEN
    : env.SKEW_STOCKLANA_CONTROL_TOKEN ?? env.SKEW_STOCKLANA_ENGINE_TOKEN)?.trim();
  if (!origin || !token || token.length < 32) throw new ServiceExchangeError("STOCKLANA_NOT_READY", "Live Stocklana execution is not configured.", 503);
  let base: URL;
  try { base = new URL(origin); } catch { throw new ServiceExchangeError("STOCKLANA_CONFIG", "Stocklana transport is invalid.", 503); }
  if (base.username || base.password || base.search || base.hash || (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)))) {
    throw new ServiceExchangeError("STOCKLANA_CONFIG", "Stocklana transport must be private loopback or HTTPS.", 503);
  }
  return { base, token };
}

async function call(path: StocklanaPath, body: Record<string, unknown> | undefined, timeoutMs: number): Promise<unknown> {
  const lifecycle = ["/v1/status", "/v1/quote", "/v1/prepare", "/v1/submit", "/v1/orders", "/v1/portfolio"].includes(path);
  const release = lifecycle ? stockRelease() : undefined;
  if (release && (!process.env.SKEW_STOCKLANA_TRADE_URL || !process.env.SKEW_STOCKLANA_TRADE_TOKEN)) {
    throw new ServiceExchangeError("STOCKLANA_RELEASE_CONFIG", "The trading service is not bound to this release.", 503);
  }
  const { base, token } = stocklanaTransport(path);
  // Do not send a mutation to a legacy server that ignores the release header.
  // Both this preflight and every response must match; the new engine also
  // rejects mismatches BEFORE quote/prepare/submit dispatch.
  if (release && (path === "/v1/prepare" || path === "/v1/submit")) {
    assertStockReleaseBinding(await call("/v1/status", undefined, 3_000), release);
  }
  let reply: Response;
  try {
    const endpoint = new URL(path.slice(1), base.href.endsWith("/") ? base.href : `${base.href}/`);
    reply = await fetch(endpoint, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Skew-Product": "stocklana", ...(release ? { "X-XTXC-Release": release.id } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new ServiceExchangeError("STOCKLANA_UNAVAILABLE", "Live Stocklana execution is unavailable.", 503);
  }
  const payload = await boundedResponse(reply);
  if (!reply.ok) {
    const value = recordOrNull(payload);
    const error = recordOrNull(value?.error);
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "STOCKLANA_UNAVAILABLE";
    const message = typeof error?.message === "string" && error.message.length <= 240 ? error.message : "Live Stocklana execution is unavailable.";
    throw new ServiceExchangeError(code, message, [400, 404, 409, 410, 422, 429, 503].includes(reply.status) ? reply.status : 503);
  }
  if (release) assertStockReleaseBinding(payload, release);
  return payload;
}

async function boundedResponse(reply: Response): Promise<unknown> {
  const reader = reply.body?.getReader();
  if (!reader) throw new ServiceExchangeError("STOCKLANA_RESPONSE", "Stocklana response is unavailable.", 503);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1024 * 1024) throw new ServiceExchangeError("STOCKLANA_RESPONSE", "Stocklana response exceeds 1 MiB.", 503);
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw new ServiceExchangeError("STOCKLANA_RESPONSE", "Stocklana returned invalid JSON.", 503); }
}

export function parseQuoteRequest(value: unknown): StocklanaQuoteRequest {
  const input = record(value, "quote request");
  exactKeys(input, ["instrument", "side", "notional", "notionalAsset", "maxSlippageBps", "productMint"]);
  if (!isStocklanaInstrument(input.instrument) || !["BUY", "SELL"].includes(String(input.side)) || !isStocklanaInput(input.notionalAsset)) {
    throw new ServiceExchangeError("STOCKLANA_INTENT_INVALID", "Choose an admitted stock and USDC or SOL asset.", 422);
  }
  if (input.side === "BUY" && input.productMint !== undefined) {
    throw new ServiceExchangeError("STOCKLANA_INTENT_INVALID", "A buy intent selects issuer products through StockMesh.", 422);
  }
  if (input.side === "SELL" && (typeof input.productMint !== "string" || !OWNER.test(input.productMint))) {
    throw new ServiceExchangeError("STOCKLANA_INTENT_INVALID", "A sell intent must name the exact issuer product held by the wallet.", 422);
  }
  const decimals = input.side === "BUY" ? STOCKLANA_INPUTS[input.notionalAsset].decimals : 12;
  const maximumAtoms = input.side === "BUY" ? STOCKLANA_INPUTS[input.notionalAsset].maximumAtoms : 500_000_000_000n;
  if (typeof input.notional !== "string" || !/^(?:0|[1-9][0-9]{0,10})(?:\.[0-9]{1,12})?$/.test(input.notional)) {
    throw new ServiceExchangeError("STOCKLANA_AMOUNT_INVALID", "Input amount must be a positive decimal string.", 422);
  }
  decimalAtoms(input.notional, decimals, input.side === "SELL" ? 5_000_000_000_000_000n : maximumAtoms);
  if (!Number.isSafeInteger(input.maxSlippageBps) || Number(input.maxSlippageBps) < 1 || Number(input.maxSlippageBps) > 100) {
    throw new ServiceExchangeError("STOCKLANA_SLIPPAGE_INVALID", "Maximum slippage must be between 1 and 100 bps.", 422);
  }
  return input as StocklanaQuoteRequest;
}

export function parseClearingRequest(value: unknown): StocklanaClearingRequest {
  const input = record(value, "clearing request");
  exactKeys(input, ["instrument", "intents"]);
  if (!isStocklanaInstrument(input.instrument) || !Array.isArray(input.intents) || input.intents.length < 2 || input.intents.length > 32) {
    throw new ServiceExchangeError("STOCKLANA_CLEARING_INVALID", "Choose one admitted stock and provide 2 to 32 intents.", 422);
  }
  const stock = legacyStockMetadata(input.instrument)?.symbol;
  if (!stock) throw new ServiceExchangeError("STOCKLANA_CLEARING_INVALID", "This coordinated clearing product is not configured.", 409);
  const assets = new Set(["USDC", "SOL", stock]);
  const identities = new Set<string>();
  const intents = input.intents.map((value) => {
    const intent = record(value, "clearing intent");
    exactKeys(intent, ["owner", "nonce", "sellAsset", "buyAsset", "amountAtoms", "minOutAtoms", "expiresAtSlot"]);
    if (typeof intent.owner !== "string" || !OWNER.test(intent.owner)
      || typeof intent.nonce !== "string" || !UINT.test(intent.nonce) || BigInt(intent.nonce) === 0n
      || typeof intent.sellAsset !== "string" || !assets.has(intent.sellAsset)
      || typeof intent.buyAsset !== "string" || !assets.has(intent.buyAsset) || intent.sellAsset === intent.buyAsset
      || typeof intent.amountAtoms !== "string" || !UINT.test(intent.amountAtoms) || BigInt(intent.amountAtoms) === 0n || BigInt(intent.amountAtoms) > 100_000_000_000_000n
      || typeof intent.minOutAtoms !== "string" || !UINT.test(intent.minOutAtoms) || BigInt(intent.minOutAtoms) > 100_000_000_000_000n
      || typeof intent.expiresAtSlot !== "string" || !UINT.test(intent.expiresAtSlot) || BigInt(intent.expiresAtSlot) === 0n) {
      throw new ServiceExchangeError("STOCKLANA_CLEARING_INTENT_INVALID", "A clearing intent has an invalid owner, asset, amount, limit, nonce, or expiry.", 422);
    }
    const identity = `${intent.owner}:${intent.nonce}`;
    if (identities.has(identity)) throw new ServiceExchangeError("STOCKLANA_CLEARING_INTENT_INVALID", "Owner and nonce must be unique inside a clearing cell.", 422);
    identities.add(identity);
    return intent as StocklanaClearingIntent;
  });
  return { instrument: input.instrument, intents };
}

export function parseStocklanaStatus(value: unknown) {
  const input = record(value, "status");
  if (!(["ready", "degraded", "unavailable"] as unknown[]).includes(input.status) || input.network !== "mainnet-beta"
    || !["PREPARE_ONLY", "SUBMISSION_ARMED", "PROVIDER_READ_ONLY"].includes(String(input.mode))
    || !["CANONICAL_DOCUMENT_BOUND", "LEGACY_MANIFEST"].includes(String(input.policyIntegrity))) invalidResponse();
  const products = input.products === undefined ? undefined : (() => {
    if (!Array.isArray(input.products) || input.products.length > 4096) invalidResponse();
    const seen = new Set<string>();
    return input.products.map((value) => {
      const p = record(value, "product capability");
      const mint = string(p.mint, "product mint", OWNER);
      if (!isStocklanaInstrument(p.instrument) || seen.has(mint)) invalidResponse();
      seen.add(mint);
      return { instrument: p.instrument, mint, decimals: integer(p.decimals, 0, 12),
        ...(p.productId !== undefined ? { productId: string(p.productId, "product ID", /^stkprd_[a-f0-9]{32}$/) } : {}),
        ...(p.issuer !== undefined ? { issuer: string(p.issuer, "issuer", /^.{1,128}$/) } : {}),
        ...(p.symbol !== undefined ? { symbol: string(p.symbol, "symbol", /^.{1,32}$/) } : {}) };
    });
  })();
  return {
    ...(products ? { products } : {}),
    status: input.status,
    network: input.network,
    mode: input.mode,
    policyIntegrity: input.policyIntegrity,
    ...(safeInteger(input.stateSlot) ? { stateSlot: input.stateSlot } : {}),
    ...(iso(input.observedAt) ? { observedAt: input.observedAt } : {}),
    ...(typeof input.reason === "string" && input.reason.length <= 240 ? { reason: input.reason } : {}),
    ...(safeInteger(input.quoteLanesReady) ? { quoteLanesReady: input.quoteLanesReady } : {}),
    ...(safeInteger(input.quoteLanesRequired) ? { quoteLanesRequired: input.quoteLanesRequired } : {}),
    ...(safeInteger(input.productLanesReady) ? { productLanesReady: input.productLanesReady } : {}),
    ...(safeInteger(input.productLanesRequired) ? { productLanesRequired: input.productLanesRequired } : {}),
    ...(safeInteger(input.dependencyRotations) ? { dependencyRotations: input.dependencyRotations } : {}),
    ...(safeInteger(input.dependencyRotationFailures) ? { dependencyRotationFailures: input.dependencyRotationFailures } : {}),
  };
}

export function parseStocklanaPortfolio(value: unknown, expectedOwner: string) {
  const input = record(value, "portfolio");
  if (input.schema !== "skew.stockmesh.portfolio/v1" || input.network !== "mainnet-beta"
    || input.owner !== expectedOwner || !safeInteger(input.stateSlot) || Number(input.stateSlot) < 1
    || !iso(input.observedAt) || !Array.isArray(input.holdings) || input.holdings.length > 4096) invalidResponse();
  const mints = new Set<string>();
  const cash = input.cash === undefined ? undefined : (() => {
    if (!Array.isArray(input.cash) || input.cash.length !== 2) invalidResponse();
    const seen = new Set<string>();
    return input.cash.map((value) => {
      const balance = record(value, "wallet cash");
      const symbol = string(balance.symbol, "cash symbol", /^(SOL|USDC)$/);
      if (seen.has(symbol) || balance.decimals !== (symbol === "SOL" ? 9 : 6)) invalidResponse();
      seen.add(symbol);
      return { symbol, atoms: tokenAtoms(balance.atoms), decimals: Number(balance.decimals), stateSlot: integer(balance.stateSlot, 1, Number.MAX_SAFE_INTEGER) };
    });
  })();
  const coverage = cash ? "ADMITTED_STOCK_PRODUCTS_AND_SOL_USDC" as const : "ADMITTED_STOCK_PRODUCTS" as const;
  if (input.coverage !== undefined && input.coverage !== coverage) invalidResponse();
  const holdings = input.holdings.map((value) => {
    const holding = record(value, "portfolio holding");
    const instrument = holding.instrument;
    const productId = string(holding.productId, "product ID", PRODUCT_ID);
    const issuer = string(holding.issuer, "issuer", /^[^\u0000-\u001f]{1,64}$/);
    const symbol = string(holding.symbol, "product symbol", /^[A-Za-z0-9._-]{1,20}$/);
    const mint = string(holding.mint, "product mint", OWNER);
    const tokenProgram = string(holding.tokenProgram, "token program", OWNER);
    const atoms = tokenAtoms(holding.atoms);
    if (!isStocklanaInstrument(instrument) || !TOKEN_PROGRAMS.has(tokenProgram)
      || mints.has(mint) || BigInt(atoms) === 0n) invalidResponse();
    mints.add(mint);
    return {
      instrument,
      productId,
      issuer,
      symbol,
      mint,
      tokenProgram,
      rawDecimals: integer(holding.rawDecimals, 0, 12),
      atoms,
    } satisfies StocklanaPortfolioHolding;
  });
  const otherStockHoldings = input.otherStockHoldings === undefined ? undefined : (() => {
    if (!Array.isArray(input.otherStockHoldings) || input.otherStockHoldings.length > 512
      || input.discoveryCoverage !== "CATALOG_SOLANA_TOKENS" || typeof input.otherStockHoldingsTruncated !== "boolean"
      || !HASH.test(String(input.catalogRevision))) invalidResponse();
    return input.otherStockHoldings.map((value) => {
      const h = record(value, "catalog wallet holding");
      const mint = string(h.mint, "catalog mint", OWNER);
      const tokenProgram = string(h.tokenProgram, "catalog token program", OWNER);
      const atoms = tokenAtoms(h.atoms);
      if (mints.has(mint) || !TOKEN_PROGRAMS.has(tokenProgram) || h.tradeAllowed !== false || BigInt(atoms) === 0n) invalidResponse();
      mints.add(mint);
      return { instrument: string(h.instrument, "catalog instrument", /^[A-Z0-9.]{1,32}$/),
        name: string(h.name, "catalog stock name", /^[^\u0000-\u001f]{1,256}$/),
        productId: string(h.productId, "catalog product ID", /^[a-zA-Z0-9_.:-]{1,128}$/),
        issuer: string(h.issuer, "catalog issuer", /^[^\u0000-\u001f]{1,128}$/),
        mint, tokenProgram, atoms, rawDecimals: integer(h.rawDecimals, 0, 12),
        stateSlot: integer(h.stateSlot, 1, Number.MAX_SAFE_INTEGER), tradeAllowed: false as const };
    });
  })();
  return {
    schema: "skew.stockmesh.portfolio/v1" as const,
    ...(cash ? { cash } : {}),
    coverage,
    costBasis: "UNKNOWN" as const,
    owner: expectedOwner,
    network: "mainnet-beta" as const,
    stateSlot: Number(input.stateSlot),
    observedAt: new Date(String(input.observedAt)).toISOString(),
    holdings,
    ...(otherStockHoldings ? { otherStockHoldings, otherStockHoldingsTruncated: input.otherStockHoldingsTruncated as boolean,
      discoveryCoverage: "CATALOG_SOLANA_TOKENS" as const, catalogRevision: input.catalogRevision as string } : {}),
  };
}

export function parseStocklanaQuote(value: unknown, expected?: StocklanaQuoteRequest, expectedInputAtoms?: string) {
  const input = record(value, "quote");
  if (input.schema === "skew.stockmesh.liquidation-quote/v1") {
    if (expected?.side === "BUY") invalidResponse();
    return parseStocklanaSellQuote(input, expected?.side === "SELL" ? expected : undefined, expectedInputAtoms);
  }
  if (input.schema !== "skew.stockmesh.exposure-quote/v2" || !QUOTE_ID.test(String(input.quoteId)) || !isStocklanaInstrument(input.instrument) || !isStocklanaInput(input.inputSymbol)) invalidResponse();
  if (expected?.side === "SELL") invalidResponse();
  if (expected && (input.instrument !== expected.instrument || input.inputSymbol !== expected.notionalAsset)) invalidResponse();
  const exposureValue = record(input.exposure, "economic exposure");
  if (exposureValue.unit !== "UNDERLYING_SHARE_Q32" || exposureValue.rounding !== "FLOOR") invalidResponse();
  const estimatedQ32 = uint(exposureValue.estimatedQ32);
  const minimumQ32 = uint(exposureValue.minimumQ32);
  const productPolicySetHash = string(exposureValue.productPolicySetHash, "product policy set hash", HASH);
  if (BigInt(estimatedQ32) === 0n || BigInt(minimumQ32) === 0n || BigInt(minimumQ32) > BigInt(estimatedQ32)) invalidResponse();
  if (!Array.isArray(exposureValue.products) || exposureValue.products.length < 1 || exposureValue.products.length > 8) invalidResponse();
  const productIds = new Set<string>();
  const productMints = new Set<string>();
  const products = exposureValue.products.map((entry) => {
    const product = record(entry, "issuer product");
    const productId = string(product.productId, "product ID", PRODUCT_ID);
    const issuer = string(product.issuer, "issuer", /^[^\u0000-\u001f]{1,64}$/);
    const symbol = string(product.symbol, "product symbol", /^[A-Za-z0-9._-]{1,20}$/);
    const mint = string(product.mint, "product mint", OWNER);
    const tokenProgram = string(product.tokenProgram, "token program", OWNER);
    if (!TOKEN_PROGRAMS.has(tokenProgram) || productIds.has(productId) || productMints.has(mint)) invalidResponse();
    productIds.add(productId); productMints.add(mint);
    const rawDecimals = integer(product.rawDecimals, 0, 12);
    const rawOutputAtoms = uint(product.rawOutputAtoms);
    const exposureQ32 = uint(product.exposureQ32);
    const multiplierQ32 = uint(product.multiplierQ32);
    const conservativeBps = integer(product.conservativeBps, 1, 10_000);
    if ((BigInt(rawOutputAtoms) === 0n) !== (BigInt(exposureQ32) === 0n) || BigInt(multiplierQ32) === 0n
      || product.policyStatus !== "SOURCE_HASH_PINNED"
      || !["ONE_TO_ONE_UNDERLYING", "CASH_VALUE_TRACKER"].includes(String(product.backingModel))
      || !["KYC_PRIMARY_OR_SECONDARY", "SECONDARY_ONLY"].includes(String(product.redemptionModel))
      || !["PERMISSIONLESS_JURISDICTION_RESTRICTED", "POLICY_GATED"].includes(String(product.transferModel))
      || !["TOKEN_2022_SCALED_UI", "FIXED_RATIONAL"].includes(String(product.exposureModel))
      || (product.exposureModel === "TOKEN_2022_SCALED_UI" && tokenProgram !== "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")) invalidResponse();
    return {
      productId, issuer, symbol, mint, tokenProgram, rawDecimals, rawOutputAtoms, exposureQ32,
      multiplierQ32, conservativeBps,
      rightsHash: string(product.rightsHash, "rights hash", HASH),
      productPolicyHash: string(product.productPolicyHash, "product policy hash", HASH),
      policyStatus: "SOURCE_HASH_PINNED" as const,
      backingModel: String(product.backingModel), redemptionModel: String(product.redemptionModel),
      transferModel: String(product.transferModel), exposureModel: String(product.exposureModel),
    };
  });
  if (products.reduce((sum, product) => sum + BigInt(product.exposureQ32), 0n) !== BigInt(estimatedQ32)) invalidResponse();
  const routeValue = Array.isArray(input.route) ? input.route : [];
  if (routeValue.length < 1 || routeValue.length > 4) invalidResponse();
  const parsedRoute = routeValue.map((entry) => {
    const leg = record(entry, "route leg");
    const venue = string(leg.venue, "venue", /^[A-Za-z0-9._ -]{1,48}$/);
    if (!VENUES.has(venue)) invalidResponse();
    const market = string(leg.market, "market", OWNER);
    const inputAtoms = uint(leg.inputAtoms);
    const expectedOutputAtoms = uint(leg.expectedOutputAtoms);
    if (BigInt(inputAtoms) === 0n || BigInt(expectedOutputAtoms) === 0n) invalidResponse();
    return {
      venue, market, shareBps: integer(leg.shareBps, 1, 10_000), stage: integer(leg.stage, 1, 3),
      ...(leg.path === undefined ? {} : { path: integer(leg.path, 0, 7) }),
      inputAtoms, expectedOutputAtoms,
      ...(leg.productId === undefined ? {} : { productId: string(leg.productId, "route product ID", PRODUCT_ID) }),
      ...(leg.issuer === undefined ? {} : { issuer: string(leg.issuer, "route issuer", /^[^\u0000-\u001f]{1,64}$/) }),
      ...(leg.outputMint === undefined ? {} : { outputMint: string(leg.outputMint, "route product mint", OWNER) }),
      ...(leg.outputSymbol === undefined ? {} : { outputSymbol: string(leg.outputSymbol, "route product symbol", /^[A-Za-z0-9._-]{1,20}$/) }),
      ...(leg.terminalProductId === undefined ? {} : { terminalProductId: string(leg.terminalProductId, "terminal product ID", PRODUCT_ID) }),
    };
  });
  const explicitPathShape = parsedRoute.some((leg) => leg.path !== undefined || leg.terminalProductId !== undefined);
  let inferredPath = 0;
  const route = explicitPathShape ? parsedRoute : parsedRoute.map((leg) => leg.productId === undefined ? leg : {
    ...leg,
    path: inferredPath++,
    terminalProductId: leg.productId,
  });
  const stages = new Set(route.map((leg) => leg.stage));
  if (new Set(route.map((leg) => `${leg.path ?? "funding"}:${leg.stage}:${leg.market}`)).size !== route.length) invalidResponse();
  const execution = record(input.execution, "execution");
  const stateSlot = integer(input.stateSlot, 1, Number.MAX_SAFE_INTEGER);
  const expiresAt = iso(input.expiresAt);
  if (!expiresAt || Date.parse(expiresAt) <= Date.now() - 1_000 || Date.parse(expiresAt) > Date.now() + 120_000) invalidResponse();
  const inAmountAtoms = uint(input.inAmountAtoms);
  const fees = parseExecutionFees(input.fees, input.inputSymbol, BigInt(inAmountAtoms), false);
  const routedInput = BigInt(inAmountAtoms) - BigInt(fees?.platformAtoms ?? 0);
  if (expectedInputAtoms !== undefined && inAmountAtoms !== expectedInputAtoms) invalidResponse();
  const quotedLegs = integer(execution.quotedLegs, 1, 4);
  const candidateEdges = integer(execution.candidateEdges, 1, 8);
  const stageCount = integer(execution.stages, 1, 3);
  const candidatePathDepth = execution.candidatePathDepth === undefined
    ? stageCount
    : integer(execution.candidatePathDepth, 1, 3);
  const maximumReflows = integer(execution.maximumReflows, 0, 4);
  const guarantee = execution.guarantee === undefined ? undefined
    : string(execution.guarantee, "execution guarantee", /^(EXACT_TOKEN_MINIMUM|ECONOMIC_EXPOSURE_MINIMUM)$/);
  if (guarantee === "EXACT_TOKEN_MINIMUM" && (maximumReflows !== 0 || products.length !== 1)) invalidResponse();
  const selectedPhysicalEdges = new Set(route.map((leg) => `${leg.venue}:${leg.market}`)).size;
  if (execution.exactSimulation !== "REQUIRED_BEFORE_PREPARE" || quotedLegs !== route.length || candidateEdges < selectedPhysicalEdges
    || stageCount !== Math.max(...stages) || candidatePathDepth < stageCount
    || stages.size !== stageCount || [...stages].some((stage) => stage < 1 || !stages.has(stage - 1) && stage !== 1)) invalidResponse();
  const productsById = new Map(products.map((product) => [product.productId, product]));
  const funding = route.filter((leg) => leg.path === undefined);
  if (funding.length > 0 && (funding.some((leg) => leg.stage !== 1
    || [leg.productId, leg.issuer, leg.outputMint, leg.outputSymbol, leg.terminalProductId].some((field) => field !== undefined))
    || funding.reduce((sum, leg) => sum + leg.shareBps, 0) !== 10_000)) invalidResponse();
  const productLegs = route.filter((leg) => leg.path !== undefined);
  if (productLegs.length === 0) invalidResponse();
  const paths = new Map<number, typeof route>();
  for (const leg of productLegs) {
    if ([leg.productId, leg.issuer, leg.outputMint, leg.outputSymbol, leg.terminalProductId].some((field) => field === undefined)) invalidResponse();
    const product = productsById.get(leg.productId!);
    if (!product || leg.issuer !== product.issuer || leg.outputMint !== product.mint || leg.outputSymbol !== product.symbol
      || !productsById.has(leg.terminalProductId!)) invalidResponse();
    const path = paths.get(leg.path!) ?? [];
    path.push(leg);
    paths.set(leg.path!, path);
  }
  const firstProductStage = funding.length > 0 ? 2 : 1;
  let rootShares = 0;
  let rootInput = 0n;
  const terminalRaw = new Map<string, bigint>();
  for (const path of paths.values()) {
    path.sort((left, right) => left.stage - right.stage);
    const terminal = path[0].terminalProductId;
    if (path[0].stage !== firstProductStage || path.some((leg, index) => leg.stage !== firstProductStage + index
      || leg.shareBps !== path[0].shareBps || leg.terminalProductId !== terminal)
      || path.at(-1)!.productId !== terminal
      || path.some((leg, index) => index > 0 && leg.inputAtoms !== path[index - 1].expectedOutputAtoms)) invalidResponse();
    rootShares += path[0].shareBps;
    rootInput += BigInt(path[0].inputAtoms);
    terminalRaw.set(terminal!, (terminalRaw.get(terminal!) ?? 0n) + BigInt(path.at(-1)!.expectedOutputAtoms));
  }
  const fundingInput = funding.reduce((sum, leg) => sum + BigInt(leg.inputAtoms), 0n);
  const fundingOutput = funding.reduce((sum, leg) => sum + BigInt(leg.expectedOutputAtoms), 0n);
  if (rootShares !== 10_000 || (funding.length === 0 ? rootInput !== routedInput : fundingInput !== routedInput || fundingOutput !== rootInput)
    || products.some((product) => (terminalRaw.get(product.productId) ?? 0n) !== BigInt(product.rawOutputAtoms))) invalidResponse();
  return {
    schema: "skew.stockmesh.exposure-quote/v2" as const,
    quoteId: String(input.quoteId), instrument: input.instrument, inputSymbol: input.inputSymbol,
    inAmountAtoms,
    exposure: { unit: "UNDERLYING_SHARE_Q32" as const, estimatedQ32, minimumQ32, rounding: "FLOOR" as const, productPolicySetHash, products },
    stateSlot, expiresAt, route, fees,
    execution: { quotedLegs, candidateEdges, stages: stageCount, candidatePathDepth, maximumReflows, ...(guarantee ? { guarantee } : {}), maximumCu: integer(execution.maximumCu, 1, 1_400_000), exactSimulation: "REQUIRED_BEFORE_PREPARE" as const },
  };
}

function parseStocklanaSellQuote(input: Record<string, unknown>, expected?: StocklanaSellQuoteRequest, expectedInputAtoms?: string) {
  if (!QUOTE_ID.test(String(input.quoteId)) || input.side !== "SELL" || !isStocklanaInstrument(input.instrument)) invalidResponse();
  const productValue = record(input.inputProduct, "issuer product");
  const inputProduct = {
    productId: string(productValue.productId, "product ID", PRODUCT_ID),
    issuer: string(productValue.issuer, "issuer", /^[^\u0000-\u001f]{1,64}$/),
    symbol: string(productValue.symbol, "product symbol", /^[A-Za-z0-9._-]{1,20}$/),
    mint: string(productValue.mint, "product mint", OWNER),
    tokenProgram: string(productValue.tokenProgram, "token program", OWNER),
    rawDecimals: integer(productValue.rawDecimals, 0, 12),
    inputAtoms: uint(productValue.inputAtoms),
    rightsHash: string(productValue.rightsHash, "rights hash", HASH),
    productPolicyHash: string(productValue.productPolicyHash, "product policy hash", HASH),
    policyStatus: productValue.policyStatus,
  };
  if (!TOKEN_PROGRAMS.has(inputProduct.tokenProgram) || inputProduct.policyStatus !== "SOURCE_HASH_PINNED" || BigInt(inputProduct.inputAtoms) === 0n) invalidResponse();
  const outputValue = record(input.output, "cash output");
  if (!isStocklanaInput(outputValue.symbol)) invalidResponse();
  const output = {
    symbol: outputValue.symbol,
    decimals: integer(outputValue.decimals, 0, 12),
    estimatedAtoms: uint(outputValue.estimatedAtoms),
    minimumAtoms: uint(outputValue.minimumAtoms),
  };
  if (output.decimals !== STOCKLANA_INPUTS[output.symbol].decimals || BigInt(output.minimumAtoms) === 0n
    || BigInt(output.estimatedAtoms) < BigInt(output.minimumAtoms)) invalidResponse();
  if (expected && (input.instrument !== expected.instrument || inputProduct.mint !== expected.productMint || output.symbol !== expected.notionalAsset)) invalidResponse();
  if (expected && inputProduct.inputAtoms !== decimalAtoms(expected.notional, inputProduct.rawDecimals, 500_000_000_000n)) invalidResponse();
  if (expectedInputAtoms !== undefined && inputProduct.inputAtoms !== expectedInputAtoms) invalidResponse();
  const routeValue = Array.isArray(input.route) ? input.route : [];
  if (routeValue.length < 1 || routeValue.length > 4) invalidResponse();
  const route = routeValue.map((entry) => {
    const leg = record(entry, "route leg");
    const venue = string(leg.venue, "venue", /^[A-Za-z0-9._ -]{1,48}$/);
    if (!VENUES.has(venue)) invalidResponse();
    return {
      venue,
      market: string(leg.market, "market", OWNER),
      shareBps: integer(leg.shareBps, 1, 10_000),
      stage: integer(leg.stage, 1, 3),
      path: undefined as number | undefined,
      inputAtoms: uint(leg.inputAtoms),
      expectedOutputAtoms: uint(leg.expectedOutputAtoms),
      productId: string(leg.productId, "route product ID", PRODUCT_ID),
      issuer: string(leg.issuer, "route issuer", /^[^\u0000-\u001f]{1,64}$/),
      outputMint: string(leg.outputMint, "route output mint", OWNER),
      outputSymbol: undefined as string | undefined,
      terminalProductId: undefined as string | undefined,
    };
  });
  if (route.some((leg) => BigInt(leg.inputAtoms) === 0n || BigInt(leg.expectedOutputAtoms) === 0n
    || leg.productId !== inputProduct.productId || leg.issuer !== inputProduct.issuer)
    || new Set(route.map((leg) => `${leg.stage}:${leg.market}`)).size !== route.length) invalidResponse();
  const stages = Math.max(...route.map((leg) => leg.stage));
  let stageInput = BigInt(inputProduct.inputAtoms);
  for (let stage = 1; stage <= stages; stage += 1) {
    const legs = route.filter((leg) => leg.stage === stage);
    if (legs.length === 0 || legs.reduce((sum, leg) => sum + leg.shareBps, 0) !== 10_000
      || legs.reduce((sum, leg) => sum + BigInt(leg.inputAtoms), 0n) !== stageInput) invalidResponse();
    stageInput = legs.reduce((sum, leg) => sum + BigInt(leg.expectedOutputAtoms), 0n);
  }
  const fees = parseExecutionFees(input.fees, output.symbol, BigInt(output.estimatedAtoms), true);
  if (stageInput !== BigInt(output.estimatedAtoms) + BigInt(fees?.platformAtoms ?? 0)) invalidResponse();
  const executionValue = record(input.execution, "execution");
  const execution = {
    quotedLegs: integer(executionValue.quotedLegs, 1, 4),
    candidateEdges: integer(executionValue.candidateEdges, 1, 8),
    stages: integer(executionValue.stages, 1, 3),
    candidatePathDepth: integer(executionValue.candidatePathDepth, 1, 3),
    maximumReflows: integer(executionValue.maximumReflows, 0, 4),
    maximumCu: integer(executionValue.maximumCu, 1, 1_400_000),
    exactSimulation: executionValue.exactSimulation,
  };
  if (execution.quotedLegs !== route.length || execution.candidateEdges < route.length || execution.stages !== stages
    || execution.candidatePathDepth < stages || execution.exactSimulation !== "REQUIRED_BEFORE_PREPARE") invalidResponse();
  const expiresAt = iso(input.expiresAt);
  if (!expiresAt || Date.parse(expiresAt) <= Date.now() - 1_000 || Date.parse(expiresAt) > Date.now() + 120_000) invalidResponse();
  return {
    schema: "skew.stockmesh.liquidation-quote/v1" as const,
    quoteId: String(input.quoteId), side: "SELL" as const, instrument: input.instrument,
    inputProduct, output, stateSlot: integer(input.stateSlot, 1, Number.MAX_SAFE_INTEGER), expiresAt,
    route, fees, execution: { ...execution, exactSimulation: "REQUIRED_BEFORE_PREPARE" as const },
  };
}

export function parseStocklanaClearingPreview(value: unknown, expected: StocklanaClearingRequest) {
  const input = record(value, "clearing preview");
  if (input.schema !== "skew.stockmesh.clearing-preview/v1"
    || !/^stkc_[a-f0-9]{32}$/.test(String(input.clearingId))
    || input.instrument !== expected.instrument
    || input.product !== legacyStockMetadata(expected.instrument)?.symbol) invalidResponse();
  const product = String(input.product);
  const assets = ["USDC", "SOL", product];
  const stateSlot = integer(input.stateSlot, 1, Number.MAX_SAFE_INTEGER);
  const anchor = record(input.anchor, "clearing anchor");
  const lotValue = record(anchor.lotSizes, "clearing lot sizes");
  if (anchor.numeraire !== "USDC" || anchor.targetAtoms !== "1000000"
    || !["captured_coherent_executable_bank", "live_coherent_executable_bank"].includes(String(anchor.source))) invalidResponse();
  const lots = new Map<string, bigint>();
  for (const asset of assets) {
    const lot = BigInt(uint(lotValue[asset]));
    if (lot < 1n || lot > 100_000_000_000_000n) invalidResponse();
    lots.set(asset, lot);
  }
  if (Object.keys(lotValue).length !== assets.length || lots.get("USDC") !== 1_000_000n) invalidResponse();
  const maximumObservedErrorBps = integer(anchor.maximumObservedErrorBps, 0, 5);
  const solLotStockOutputAtoms = uint(anchor.solLotStockOutputAtoms);

  const flow = record(input.flowFolding, "flow folding");
  if (!Array.isArray(flow.intents) || flow.intents.length !== expected.intents.length || flow.optimalAtFixedLots !== true) invalidResponse();
  const debit = new Map(assets.map((asset) => [asset, 0n]));
  const credit = new Map(assets.map((asset) => [asset, 0n]));
  const grouped = new Map<string, { amount: bigint; minimum: bigint; members: number[] }>();
  let clearedLots = 0n;
  let requestedLots = 0n;
  const intents = flow.intents.map((value, index) => {
    const fill = record(value, "clearing fill");
    const request = expected.intents[index];
    if (fill.owner !== request.owner || fill.nonce !== request.nonce
      || fill.sellAsset !== request.sellAsset || fill.buyAsset !== request.buyAsset
      || fill.requestedInputAtoms !== request.amountAtoms || fill.minimumOutputAtoms !== request.minOutAtoms) invalidResponse();
    const requested = BigInt(uint(fill.requestedInputAtoms));
    const minimum = BigInt(uint(fill.minimumOutputAtoms));
    const internalInput = BigInt(uint(fill.internalInputAtoms));
    const internalOutput = BigInt(uint(fill.internalOutputAtoms));
    const residualInput = BigInt(uint(fill.residualInputAtoms));
    const residualMinimum = BigInt(uint(fill.residualMinimumOutputAtoms));
    const sellLot = lots.get(request.sellAsset);
    const buyLot = lots.get(request.buyAsset);
    if (sellLot === undefined || buyLot === undefined || internalInput > requested
      || internalInput + residualInput !== requested
      || residualMinimum !== (minimum > internalOutput ? minimum - internalOutput : 0n)
      || internalInput % sellLot !== 0n || internalOutput % buyLot !== 0n
      || internalInput / sellLot !== internalOutput / buyLot) invalidResponse();
    const count = internalInput / sellLot;
    clearedLots += count;
    requestedLots += requested / sellLot;
    debit.set(request.sellAsset, (debit.get(request.sellAsset) ?? 0n) + internalInput);
    credit.set(request.buyAsset, (credit.get(request.buyAsset) ?? 0n) + internalOutput);
    if (residualInput > 0n) {
      const key = `${request.sellAsset}:${request.buyAsset}`;
      const group = grouped.get(key) ?? { amount: 0n, minimum: 0n, members: [] };
      group.amount += residualInput;
      group.minimum += residualMinimum;
      group.members.push(index);
      grouped.set(key, group);
    }
    return { ...request, internalInputAtoms: internalInput.toString(), internalOutputAtoms: internalOutput.toString(), residualInputAtoms: residualInput.toString(), residualMinimumOutputAtoms: residualMinimum.toString() };
  });
  if (assets.some((asset) => debit.get(asset) !== credit.get(asset))) invalidResponse();
  if (BigInt(uint(flow.requestedLots)) !== requestedLots
    || BigInt(uint(flow.internallyClearedLots)) !== clearedLots
    || BigInt(uint(flow.grossInternalNotionalUsdcAtoms)) !== clearedLots * 1_000_000n) invalidResponse();
  const pivots = integer(flow.pivots, 0, 256);
  const reverseEdgePivots = integer(flow.reverseEdgePivots, 0, pivots);

  const residual = record(input.residualExecution, "residual execution");
  if (!Array.isArray(residual.groups) || residual.groups.length > 8
    || integer(residual.groupCount, 0, 8) !== residual.groups.length
    || residual.boundedAtomicReflowRequired !== (residual.groups.length > 0)) invalidResponse();
  const residualGroups = residual.groups.map((value) => {
    const group = record(value, "residual group");
    const key = `${group.sellAsset}:${group.buyAsset}`;
    const expectedGroup = grouped.get(key);
    if (!expectedGroup || group.amountInAtoms !== expectedGroup.amount.toString()
      || group.minimumOutAtoms !== expectedGroup.minimum.toString()
      || !Array.isArray(group.intentIndexes)
      || group.intentIndexes.length !== expectedGroup.members.length
      || group.intentIndexes.some((member, index) => member !== expectedGroup.members[index])) invalidResponse();
    grouped.delete(key);
    return { sellAsset: String(group.sellAsset), buyAsset: String(group.buyAsset), amountInAtoms: String(group.amountInAtoms), minimumOutAtoms: String(group.minimumOutAtoms), intentIndexes: expectedGroup.members };
  });
  if (grouped.size !== 0) invalidResponse();
  const execution = record(input.execution, "clearing execution");
  if (execution.ownerSignaturesVerified !== false || execution.executionAdmitted !== false
    || execution.exactSimulation !== "REQUIRED_BEFORE_PREPARE"
    || execution.flowCellIntentBound !== 4
    || execution.flowCapsulesRequired !== (expected.intents.length > 4)) invalidResponse();
  return {
    schema: "skew.stockmesh.clearing-preview/v1" as const,
    clearingId: String(input.clearingId), instrument: expected.instrument, product, stateSlot,
    anchor: { lotSizes: Object.fromEntries([...lots].map(([asset, lot]) => [asset, lot.toString()])), maximumObservedErrorBps, solLotStockOutputAtoms, source: String(anchor.source) },
    flowFolding: { intents, requestedLots: requestedLots.toString(), internallyClearedLots: clearedLots.toString(), grossInternalNotionalUsdcAtoms: (clearedLots * 1_000_000n).toString(), pivots, reverseEdgePivots, optimalAtFixedLots: true as const },
    residualExecution: { groups: residualGroups, groupCount: residualGroups.length, boundedAtomicReflowRequired: residualGroups.length > 0 },
    execution: { ownerSignaturesVerified: false as const, executionAdmitted: false as const, exactSimulation: "REQUIRED_BEFORE_PREPARE" as const, flowCellIntentBound: 4, flowCapsulesRequired: expected.intents.length > 4 },
  };
}

const everytickStockTreasury = "14s1CkKj8VUZGjW3jeRAA1KLLHuzbULDczRUmHjQEko";
const stockCashMints = ["So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"];

function parseExecutionFees(value: unknown, cash: unknown, cashAtoms: bigint, net: boolean) {
  if (value == null) return undefined;
  const fee = record(value, "execution fees");
  if (fee.network !== "WALLET_REVIEW") invalidResponse();
  if (fee.collection === "NONE" && fee.platformAtoms === "0")
    return { platformAtoms: "0", collection: "NONE" as const, network: "WALLET_REVIEW" as const };
  const platformAtoms = uint(fee.platformAtoms);
  const amount = BigInt(platformAtoms);
  const gross = net ? cashAtoms + amount : cashAtoms;
  if ((cash !== "SOL" && cash !== "USDC") || fee.cash !== cash || fee.collection !== "IN_TRANSACTION"
      || fee.recipient !== everytickStockTreasury || fee.bps !== 70 || amount <= 0n
      || amount !== gross * 70n / 10_000n) invalidResponse();
  return { platformAtoms, cash, bps: 70, recipient: everytickStockTreasury,
    collection: "IN_TRANSACTION" as const, network: "WALLET_REVIEW" as const };
}

function parseSecondaryTrade(value: unknown) {
  const trade = record(value, "secondary trade");
  if (!["BUY", "SELL"].includes(String(trade.side)) || !isStocklanaInstrument(trade.instrument)
    || trade.execution !== "DEPLOYED_EXACT_TOKEN_GRAPH_V1" || !Number.isSafeInteger(trade.platform_fee_atoms) || Number(trade.platform_fee_atoms) < 0
    || !stockCashMints.includes(String(trade.platform_fee_mint))) invalidResponse();
  return { side: String(trade.side) as "BUY" | "SELL", instrument: trade.instrument,
    productId: string(trade.product_id, "product ID", PRODUCT_ID), execution: "DEPLOYED_EXACT_TOKEN_GRAPH_V1" as const,
    platformFeeAtoms: String(trade.platform_fee_atoms), platformFeeMint: trade.platform_fee_mint as string };
}

export function parseStocklanaPrepared(value: unknown) {
  const input = record(value, "prepared transaction");
  if (input.schema !== "skew.stocklana.prepared/v1" || !/^stkp_[a-f0-9]{32}$/.test(String(input.preparedId)) || !QUOTE_ID.test(String(input.quoteId)) || typeof input.submitAllowed !== "boolean") invalidResponse();
  const transactionBase64 = string(input.transactionBase64, "transaction", /^[A-Za-z0-9+/]+={0,2}$/);
  if (transactionBase64.length > 2_000 || Buffer.from(transactionBase64, "base64").length < 32) invalidResponse();
  const expiresAt = iso(input.expiresAt);
  if (!expiresAt || Date.parse(expiresAt) <= Date.now() || Date.parse(expiresAt) > Date.now() + 120_000) invalidResponse();
  const economic = input.economicExecution == null ? undefined : record(input.economicExecution, "economic execution");
  const trade = economic?.schema === "skew.stockmesh.prepared-secondary/v1" ? parseSecondaryTrade(economic.trade) : undefined;
  const walletBudget = input.walletBudget == null ? undefined : parseWalletBudget(input.walletBudget);
  return { schema: "skew.stocklana.prepared/v1" as const, preparedId: String(input.preparedId), quoteId: String(input.quoteId), owner: string(input.owner, "owner", OWNER), expiresAt, estimatedCu: integer(input.estimatedCu, 1, 1_400_000), transactionBase64, submitAllowed: input.submitAllowed, ...(trade ? { trade } : {}), ...(walletBudget ? { walletBudget } : {}) };
}

function parseWalletBudget(value: unknown) {
  const b = record(value, "wallet budget");
  if (b.schema !== "skew.stockmesh.wallet-budget/v1" || b.asset !== "SOL"
    || b.basis !== "EXACT_WIRE_SIMULATION_AND_SETUP_PROJECTION") invalidResponse();
  const fields = ["availableLamports", "nativeInputLamports", "persistentRentLamports", "refundableRentLamports", "networkFeeLamports", "requiredBeforeLamports", "shortfallLamports"] as const;
  const amounts = Object.fromEntries(fields.map((key) => [key, uint(b[key])])) as Record<typeof fields[number], string>;
  const required = BigInt(amounts.nativeInputLamports) + BigInt(amounts.persistentRentLamports)
    + BigInt(amounts.refundableRentLamports) + BigInt(amounts.networkFeeLamports);
  const shortfall = required > BigInt(amounts.availableLamports) ? required - BigInt(amounts.availableLamports) : 0n;
  if (required !== BigInt(amounts.requiredBeforeLamports) || shortfall !== BigInt(amounts.shortfallLamports)
    || shortfall !== 0n) invalidResponse();
  return { ...amounts, asset: "SOL" as const };
}

export function parseStocklanaSubmission(value: unknown, expected?: { quoteId: string; preparedId: string }) {
  const input = record(value, "submission");
  if (input.schema !== "skew.stocklana.submission/v1" || !QUOTE_ID.test(String(input.quoteId))
    || !/^stkp_[a-f0-9]{32}$/.test(String(input.preparedId)) || !SIGNATURE.test(String(input.signature))
    || !["PREPARED", "SUBMITTED", "UNKNOWN", "FINALIZED", "FAILED", "EXPIRED_UNSENT", "PREFLIGHT_REJECTED", "EXPIRED_NO_FILL", "RECONCILED"].includes(String(input.phase))
    || input.sameSignedWire !== true) invalidResponse();
  if (expected && (input.quoteId !== expected.quoteId || input.preparedId !== expected.preparedId)) invalidResponse();
  if (input.recovered !== undefined && (input.recovered !== true || typeof input.refreshSucceeded !== "boolean")) invalidResponse();
  const attempts = integer(input.attempts, 0, 3);
  if (input.phase === "EXPIRED_UNSENT" && attempts !== 0) invalidResponse();
  if (input.phase === "PREFLIGHT_REJECTED" && attempts !== 1) invalidResponse();
  let verifiedExposure: null | Record<string, unknown> = null;
  let verifiedSwap: null | Record<string, unknown> = null;
  if (input.verifiedExposure !== null && input.verifiedExposure !== undefined) {
    const verified = record(input.verifiedExposure, "verified exposure");
    if (input.phase !== "RECONCILED" || verified.signature !== input.signature
      || !isStocklanaInstrument(verified.instrument) || BigInt(uint(verified.inputAtoms)) === 0n
      || BigInt(uint(verified.actualExposureQ32)) === 0n || integer(verified.computeUnits, 1, 1_400_000) < 1
      || !safeInteger(verified.feeLamports) || !safeInteger(verified.slot)
      || verified.verification !== "finalized_exact_wire_balances_and_sbf_exposure"
      || !Array.isArray(verified.products) || verified.products.length < 1 || verified.products.length > 8) invalidResponse();
    verifiedExposure = verified;
  }
  if (input.verifiedSwap !== null && input.verifiedSwap !== undefined) {
    const verified = record(input.verifiedSwap, "verified swap");
    if (input.phase !== "RECONCILED" || verified.signature !== input.signature
      || BigInt(uint(verified.input)) === 0n || BigInt(uint(verified.output)) === 0n
      || integer(verified.computeUnits, 1, 1_400_000) < 1 || !safeInteger(verified.feeLamports) || !safeInteger(verified.slot)
      || !["finalized_exact_wire_and_token_balances", "finalized_exact_wire_and_native_payout", "finalized_exact_wire_and_native_funding"].includes(String(verified.verification))) invalidResponse();
    verifiedSwap = { ...verified, ...(verified.trade != null ? { trade: parseSecondaryTrade(verified.trade) } : {}) };
  }
  const verifiedBasket=input.verifiedBasket==null?null:parseBasketReceipt(input.verifiedBasket);
  if(verifiedBasket&&(input.phase!=="RECONCILED"||verifiedBasket.signature!==input.signature))invalidResponse();
  const receipts=[verifiedExposure,verifiedSwap,verifiedBasket].filter(v=>v!==null).length;
  if(receipts>1||(input.phase==="RECONCILED"&&receipts!==1))invalidResponse();
  return {
    schema: "skew.stocklana.submission/v1" as const,
    quoteId: String(input.quoteId), preparedId: String(input.preparedId), signature: String(input.signature),
    phase: String(input.phase) as "PREPARED" | "SUBMITTED" | "UNKNOWN" | "FINALIZED" | "FAILED" | "EXPIRED_UNSENT" | "PREFLIGHT_REJECTED" | "EXPIRED_NO_FILL" | "RECONCILED",
    attempts, sameSignedWire: true as const, verifiedExposure, verifiedSwap,verifiedBasket,
    ...(input.recovered === true ? { recovered: true as const, refreshSucceeded: input.refreshSucceeded as boolean } : {}),
  };
}

function decimalAtoms(value: string, decimals: number, maximum: bigint): string {
  const [whole, fraction = ""] = value.split(".");
  // Never silently sell/pay a different quantity than the user's review.
  // Trailing zeroes are equivalent; nonzero sub-atom precision is not.
  if (/[1-9]/.test(fraction.slice(decimals))) {
    throw new ServiceExchangeError("STOCKLANA_AMOUNT_INVALID", `This asset supports at most ${decimals} decimal places.`, 422);
  }
  const atoms = BigInt(whole) * 10n ** BigInt(decimals) + BigInt((fraction + "0".repeat(decimals)).slice(0, decimals));
  if (atoms < 1n || atoms > maximum) throw new ServiceExchangeError("STOCKLANA_AMOUNT_INVALID", "Notional is outside the supported bound.", 422);
  return atoms.toString();
}
function record(value: unknown, label: string): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) throw new ServiceExchangeError("STOCKLANA_REQUEST_INVALID", `${label} must be an object.`, 422); return value as Record<string, unknown>; }
function recordOrNull(value: unknown): Record<string, unknown> | null { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function exactKeys(value: Record<string, unknown>, allowed: readonly string[]) { if (Object.keys(value).some((key) => !allowed.includes(key))) throw new ServiceExchangeError("STOCKLANA_REQUEST_INVALID", "Request contains unsupported fields.", 422); }
function string(value: unknown, label: string, pattern: RegExp): string { if (typeof value !== "string" || !pattern.test(value)) throw new ServiceExchangeError("STOCKLANA_RESPONSE", `${label} is invalid.`, 503); return value; }
function uint(value: unknown): string { if (typeof value !== "string" || !UINT.test(value)) invalidResponse(); return value; }
function tokenAtoms(value: unknown): string { const atoms = uint(value); if (BigInt(atoms) > 18_446_744_073_709_551_615n) invalidResponse(); return atoms; }
function integer(value: unknown, minimum: number, maximum: number): number { if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum) invalidResponse(); return Number(value); }
function safeInteger(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }
function iso(value: unknown): string | null { if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(Date.parse(value))) return null; return new Date(value).toISOString(); }
function invalidResponse(): never { throw new ServiceExchangeError("STOCKLANA_RESPONSE", "Stocklana returned an invalid execution response.", 503); }
