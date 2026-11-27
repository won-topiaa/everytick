/**
 * The docs' text. One rule for writing here: say only what the product does today, in the words the screen uses.
 * A fee is never typed here as a number: it is read from features/fees/model.ts, so the docs and the code say the same.
 * A page is short: what the thing is, how to use it, what to know before money moves.
 */
import type { DocGroup } from "./model.ts";
import { PERP_FEE_BPS, SWAP_FEE_BPS, pctOf } from "../fees/model.ts";

/** code for the Trading API page, kept as written (String.raw keeps the shell's line breaks) */
const code_flow = String.raw`const API = "https://everytick.xyz/api/tx/v1";
const auth = { authorization: "Bearer " + process.env.EVERYTICK_KEY, "content-type": "application/json" };

// 1. quote: 0.05 SOL into USDC
const q = await fetch(API + "/swap/quote?in=So11111111111111111111111111111111111111112"
  + "&out=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=50000000&slippageBps=auto", { headers: auth }).then((r) => r.json());

// 2. build: an unsigned transaction for your wallet
const built = await fetch(API + "/swap/build", { method: "POST", headers: auth,
  body: JSON.stringify({ quote: q.quote }) }).then((r) => r.json());

// 3. sign with your own keypair
const tx = VersionedTransaction.deserialize(Buffer.from(built.tx, "base64"));
tx.sign([wallet]);

// 4. send, and wait up to 3 s for it to be confirmed
const sent = await fetch(API + "/send", { method: "POST", headers: auth,
  body: JSON.stringify({ tx: Buffer.from(tx.serialize()).toString("base64"), wait: 3000 }) }).then((r) => r.json());`;
const code_perp = String.raw`// a Phoenix market long: 0.5 SOL with a stop-loss, on the cross account
const built = await fetch(API + "/perps/order", { method: "POST", headers: auth, body: JSON.stringify({
  venue: "phoenix", type: "market", symbol: "SOL", side: "long", size: 0.5, stopLoss: 120 }) }).then((r) => r.json());

// Phoenix answers a legacy transaction; sign it and send it as with a swap
const tx = Transaction.from(Buffer.from(built.tx, "base64"));
tx.partialSign(wallet);
await fetch(API + "/send", { method: "POST", headers: auth,
  body: JSON.stringify({ tx: tx.serialize().toString("base64"), wait: 3000 }) });

// later: close all of it
await fetch(API + "/perps/close", { method: "POST", headers: auth, body: JSON.stringify({ venue: "phoenix", symbol: "SOL" }) });`;
const code_key = String.raw`# 1. the message to sign, with the time in it
curl "https://everytick.xyz/api/tx/v1/keys?wallet=<your wallet>"

# 2. sign that message with the wallet, then send the signature (base58 or base64)
curl -X POST https://everytick.xyz/api/tx/v1/keys -H "content-type: application/json" \
  -d '{"wallet":"<your wallet>","issuedAt":"<issuedAt from step 1>","signature":"<signature>"}'

# 3. check the key
curl https://everytick.xyz/api/tx/v1/me -H "Authorization: Bearer etk_..."`;

export const DOCS: DocGroup[] = [
  { title: "Start here", pages: [
    { slug: "", title: "everytick", lead: "One screen where a Solana trader sees, decides and acts on everything tradable: perps, tokens and stocks. You arrange it, and your wallet signs every action.", sections: [
      { id: "what", title: "What it is", body: [
        "everytick is a trading terminal for Solana. It is one screen made of **boards**, and a board is made of **blocks**: a chart, an order ticket, a list of new tokens, your positions. You put the blocks you use where you want them, and the screen stays that way.",
        "Three kinds of markets live on the same screen: **perps** (crypto, stocks, commodities and FX with leverage), **tokens** (any Solana token, from a launch a minute old to the most traded) and **stocks** (as perps around the clock and as tokenized shares you hold).",
      ] },
      { id: "rules", title: "Three things that do not change", body: [
        { list: [
          "**Your wallet signs every action.** We never hold your keys, and nothing moves without your approval in the wallet. See [Custody](/docs/custody).",
          "**A button that moves money says what it will do** before you press it: the side, the size, the amount.",
          "**The screen is yours.** Blocks move, resize and leave; a suggestion is only applied when you press Apply.",
        ] },
      ] },
      { id: "next", title: "Where to go next", body: [
        { list: [
          "[Your first five minutes](/docs/first-steps): connect, find a market, place an order.",
          "[Boards](/docs/boards) and [Blocks](/docs/blocks): how the screen is built.",
        ] },
      ] },
    ] },
    { slug: "first-steps", title: "Your first five minutes", lead: "Open the terminal, connect a wallet, pick a market and place an order. Nothing here needs an account with us: your wallet is the account.", sections: [
      { id: "open", title: "Open the terminal", body: [
        "Go to **everytick.xyz** and press **Open terminal**. You land on the Trade board: a chart, the order book, the order ticket, your positions and the large accounts in that market.",
        "You can look at everything without connecting. A wallet is needed only to trade.",
      ] },
      { id: "connect", title: "Connect a wallet", body: [
        { steps: [
          "Press **Connect** at the top right.",
          "Pick your wallet and approve the connection in it.",
          "Your address replaces the Connect button. Blocks that are about you (Positions, Account) fill in.",
        ] },
        { note: "Connecting does not give us permission to spend. Each order, swap or deposit is a separate approval in your wallet." },
      ] },
      { id: "market", title: "Pick a market", body: [
        "Type a ticker in the bar at the top (`NVDA`, `SOL`) and press Enter, or press a market's name in any block and choose another. A token's mint address in the bar opens that token.",
      ] },
      { id: "order", title: "Place an order", body: [
        "On the order ticket choose Long or Short, a size and a leverage. The ticket shows the margin required, the liquidation price and the fees before you confirm. Press **Confirm long** or **Confirm short** and approve in your wallet. More in [Trading perps](/docs/perps).",
      ] },
    ] },
  ] },
  { title: "The terminal", pages: [
    { slug: "boards", title: "Boards", lead: "A board is one arrangement of blocks for one purpose. The tabs at the top left are your boards.", sections: [
      { id: "places", title: "The boards that come with it", body: [
        "The **E** at the top left opens the menu. Each entry opens a board in place; the first time it is made for you, after that it is the one you changed.",
        { table: { head: ["Board", "What is on it"], rows: [
          ["Home", "Movers, new tokens, a chart, signals, whales, economic releases, news"],
          ["Spot", "Top traded, new and migrated tokens, a swap, movers"],
          ["Stocks", "Two charts, every listed company, news, your positions"],
          ["Portfolio", "Your account in figures, positions, your record, alerts, funding"],
          ["Earn", "Lending and borrowing, your account"],
          ["Points", "Your points and rank, your referral link"],
        ] } },
      ] },
      { id: "own", title: "Make your own", body: [
        { list: [
          "**+** beside the tabs makes a new board, empty or from a template.",
          "Press a board's name to rename it. The **•••** on its tab duplicates or deletes it.",
          "**Share** gives a link. Whoever opens it gets a copy; your board is not changed by them.",
        ] },
        "Boards are kept on this device. To have them on every device, open the **E** menu and choose **Keep boards on my account**: you sign a free message with your wallet (not a transaction), and from then on each change is saved under it.",
      ] },
    ] },
    { slug: "blocks", title: "Blocks", lead: "A block shows one thing or does one thing. Add block lists them all; this page says what each is for.", sections: [
      { id: "use", title: "Adding, moving, removing", body: [
        { list: [
          "**Add block** opens the list. Search by what you would call it (\"liquidations\", \"whales\") or pick a group.",
          "Drag a block by its title to move it, by its corner to resize it. The **×** removes it from this board.",
          "Or ask in the bar: \"add news for NVDA\", \"remove the order book\".",
        ] },
      ] },
      { id: "perps", title: "Perps", body: [
        { table: { head: ["Block", "What it shows"], rows: [
          ["Chart", "Candles with drawing tools, liquidation levels and your orders"],
          ["Order book", "Bids, asks and recent trades"],
          ["Order", "The ticket: long or short, size, leverage, stops"],
          ["Positions", "Your open perps, resting orders, history and funding"],
          ["Funding board", "Funding rates across markets, per interval and per year"],
          ["Movers", "The biggest moves today, crypto and stocks"],
          ["All markets", "Every perp market in one table, with the venues that list it"],
          ["Alerts", "Be told when a market reaches a price"],
          ["Maker", "Quote both sides of a market from your own vault"],
        ] } },
      ] },
      { id: "flow", title: "Flow", body: [
        { table: { head: ["Block", "What it shows"], rows: [
          ["Signals", "What changed: large accounts flipping, liquidation clusters nearby"],
          ["Whales", "Large accounts' positions, long against short"],
          ["Liquidation map", "Where tracked positions get liquidated"],
          ["Options levels, Options board", "Walls and the gamma flip, for one market or all of them"],
          ["News", "Headlines for the market"],
          ["Wallet", "Any wallet's holdings and history, by address"],
        ] } },
      ] },
      { id: "tokens", title: "Tokens", body: [
        { table: { head: ["Block", "What it shows"], rows: [
          ["Tokens", "Top traded, trending, verified, and launches by stage, with risk"],
          ["Token, Swap", "One token with its price and risk; buy or sell at market or at a limit"],
          ["Token risk", "The audit: score, launch wallets, insiders"],
          ["Token activity, Large trades", "Who is buying and selling, and the biggest prints"],
          ["About a token, Top holders, Liquidity", "The issuer and what they can still do, who holds it, its pools"],
        ] } },
      ] },
      { id: "research", title: "Research and yours", body: [
        { table: { head: ["Block", "What it shows"], rows: [
          ["Stocks", "Every listed company by sector: perp, tokenized share, earnings date"],
          ["Compare", "Up to four perps, stocks or tokens side by side"],
          ["Tokenomics, Company, Releases", "A token's supply and insiders; a company's figures; CPI, jobs, the Fed"],
          ["Your record", "How your own trades went, and ideas tested on them"],
          ["Account, Earn, Points, Referral", "Your figures, lending, points, your link"],
          ["Note", "Levels, a plan, reminders"],
        ] } },
      ] },
    ] },
    { slug: "markets", title: "Markets and favourites", lead: "A board shows one market at a time. Your favourites sit above it: press one and the whole board moves to it.", sections: [
      { id: "groups", title: "Favourites", body: [
        "Under the board's name is a row of your starred markets, each with its move today. Press one and every block on the board shows it: the chart, the book, the ticket, the whales, the news.",
        "**＋** at the end of the row stars another market, a perp or a token, and puts the board on it. On a computer, point at a favourite and press its **×** to remove it; on a phone, hold it.",
        "A block can keep a market of its own: press its market and choose **Its own**. It then stays put while the rest of the board moves. Blocks that list things (Movers, Tokens, Stocks) move the board when you press a row in them.",
      ] },
      { id: "token", title: "A token is a market", body: [
        "A board can be on a perp or a token. On a token the same blocks show the token's side of things: the chart is the token's chart, the order block is a swap, the book is its pools. Blocks that only read perps (Whales, Options levels) say so.",
        "Opening a token from a list makes a **token board** for it, named by its ticker.",
      ] },
      { id: "find", title: "Finding one", body: [
        { list: [
          "The bar: a ticker, a token's mint address, `wallet <address>`, or the name you gave a wallet.",
          "A market's name in a block: press it and search perps and tokens together.",
          "All markets, Tokens and Stocks blocks: press a row.",
        ] },
      ] },
    ] },
    { slug: "phone", title: "On a phone", lead: "The same boards and blocks, one block at a time.", sections: [
      { id: "dock", title: "The dock", body: [
        "At the bottom is the dock: one tab per block of the board. The block you pick fills the screen. Two blocks of the same kind are told apart by what they show (\"Top traded\", \"New\"; \"Chart NVDA\", \"Chart TSLA\").",
        "The **Trade** button beside the dock opens the order ticket (or the swap, on a token) over whatever you are looking at.",
        "A block you ask for, from the bar or a link, is shown as soon as it is on the board.",
      ] },
    ] },
  ] },
  { title: "Trading", pages: [
    { slug: "perps", title: "Trading perps", lead: "Long or short with leverage on crypto, stocks, commodities and FX. Orders go to the venue's own program on Solana, signed by your wallet.", sections: [
      { id: "account", title: "Before the first order", body: [
        "Perps are traded from a margin account on the venue, in your wallet's name. When you have none the ticket says **Open an account**; the first deposit opens it, and your wallet signs it.",
      ] },
      { id: "ticket", title: "The ticket", body: [
        { list: [
          "**Long / Short**, then the size and the **leverage**.",
          "**Market** fills now within your max slippage. **Limit** rests at your price. **Stop** waits for a trigger price.",
          "**Algo** works a larger order: in slices over a duration, as a ladder between two prices, or chasing the best bid or ask.",
          "**Cross** shares your free collateral across positions; **Isolated** gives the position its own margin.",
          "**Size from stop**: set the stop first and let the ticket work out the size.",
        ] },
        "Before you confirm, the ticket shows the margin required, the liquidation price, the price impact and the fee, each on its own line. See [Fees](/docs/fees).",
      ] },
      { id: "manage", title: "Managing a position", body: [
        "In the **Positions** block press a position's row. It opens into its actions:",
        { list: [
          "**Close** 25%, 50% or all of it. The button says exactly what it will send (a reduce-only market order).",
          "**Exits**: set, change or remove a take profit and a stop. A stop on the wrong side of the price is refused before it reaches your wallet.",
          "**Chart** shows the position on the chart.",
        ] },
        "The other tabs are your resting **Orders** (cancel there), **History** and **Funding** paid and received.",
      ] },
      { id: "liq", title: "Liquidation", body: [
        "With leverage a position is closed by the venue when its margin no longer covers it. The ticket shows that price before you open, the position row shows it after, and the chart marks where large clusters of other traders' liquidations sit.",
        { note: "Leverage multiplies losses as well as gains. A stop is an order, not a guarantee: in a fast market it can fill worse than its price." },
      ] },
    ] },
    { slug: "venues", title: "Venues", lead: "The same market can trade in more than one place on Solana. The terminal shows them side by side and you choose where an order goes.", sections: [
      { id: "which", title: "Which venues", body: [
        { table: { head: ["Venue", "How it trades"], rows: [
          ["Phoenix", "An order book. The book, the tape and resting orders in the terminal are Phoenix's"],
          ["Jupiter Perps", "Against a pool, at the oracle price"],
          ["GMX-Solana", "Against a pool, at the oracle price"],
        ] } },
      ] },
      { id: "choose", title: "Choosing", body: [
        "**Venues** in the bar opens the comparison: price, funding and open interest for the market on each venue. Turn a venue on or off, or put one first; the order block follows your choice. You can also say it in the bar: \"use Jupiter first\".",
        "Whichever venue an order goes to, it is that venue's own program and your wallet signs it.",
      ] },
    ] },
    { slug: "tokens", title: "Trading tokens", lead: "Any Solana token: find it, check its risk, buy or sell from the same row.", sections: [
      { id: "lists", title: "The lists", body: [
        "The **Tokens** block has six lists: **Top traded**, **Trending**, **Verified**, and launches by stage: **New**, **Final stretch** (about to leave its launchpad) and **Migrated** (on a DEX now). Narrow a list by risk and, for launches, by launchpad. The line above launches counts the last hour.",
      ] },
      { id: "buy", title: "Buying and selling", body: [
        "**Buy** on a row opens the sheet: the amount in SOL, what you get, the price impact, slippage and speed. Swaps are routed across Solana's DEXs. The sheet also sells, and takes a **limit** order that waits for your price.",
        "On a token board the order block is the same swap, beside the token's chart, pools and holders.",
      ] },
      { id: "onetap", title: "One tap", body: [
        "Turn on **One tap** in a Tokens block and choose an amount. A row's button now reads **Buy 0.25 SOL** and does exactly that when pressed: it gets a price, builds the swap and asks your wallet, and says each step on the button.",
        { list: [
          "Your wallet still approves every buy. One tap removes the sheet, not the signature.",
          "A token scored high risk asks for a second tap within three seconds.",
          "The setting is one for the whole terminal: every Tokens block shows the same amount.",
        ] },
      ] },
      { id: "risk", title: "Read the risk first", body: [
        "The ring on every row is the token's risk score. What it means and how far to trust it: [Token risk](/docs/token-risk).",
      ] },
    ] },
    { slug: "stocks", title: "Stocks", lead: "Companies trade here two ways: as a perp with leverage, around the clock, and for many of them as a tokenized share you hold in your wallet.", sections: [
      { id: "ways", title: "Two ways to trade a company", body: [
        { table: { head: ["", "Perp", "Spot"], rows: [
          ["What you hold", "A leveraged position on the price", "A token that tracks the share, in your wallet"],
          ["Hours", "Around the clock, every day", "Whenever its pools have liquidity"],
          ["Short", "Yes", "No"],
          ["Cost of holding", "Funding, paid or received", "None"],
        ] } },
        "The **Stocks** block lists every company by sector with a button for each way that exists. Private companies have their own section; they trade as tokens, and a few as perps.",
      ] },
      { id: "session", title: "When the US market is closed", body: [
        "The block says whether the US session is open and when it next opens or closes. Outside it a stock perp still trades, usually with less depth and wider spreads: check the book before a large order.",
        "**Earnings soon** lists who reports in the next two weeks. The Releases block has the macro calendar.",
      ] },
    ] },
    { slug: "charts", title: "Charts", lead: "Candles from one second to one day, with your drawings, your orders and other traders' liquidation levels on them.", sections: [
      { id: "use", title: "Using the chart", body: [
        { list: [
          "Timeframes: 1s, 15s, 1m, 5m, 15m, 1H, 4H, 1D.",
          "Drawing tools down the left side: trend line, ray, extended line, horizontal and vertical lines, rectangle, ellipse, arrow, Path, text, Fibonacci retracement and measure. They stay with the market.",
          "Indicators (SMA, EMA, WMA, Bollinger Bands, VWAP, RSI, MACD, ATR, Stochastic, OBV, CCI, ROC) are behind **fx**; a log scale beside it.",
          "Drag empty price space with the mouse or one finger to move time and price together. The crosshair stays over the chart and drawings; selected drawings remain editable. Moving vertically keeps the price scale fixed; double-click the price axis to auto-fit it again.",
          "With separate indicator panes on, double-click or double-tap empty price space to maximize the price pane with its overlays. Repeat to restore volume, indicator and comparison panes. Your timeframe, indicators and drawings stay unchanged.",
          "**Path**, beside Arrow in Shapes, joins up to 100 points, with an arrow at the end. Click or tap each corner; press the last corner again, Enter or **Finish** to end. Escape cancels. Select the path to move it, edit its corners, color or width, copy or delete it. Path alerts are not supported because a path can cross the same time more than once.",
          "**Magnet** snaps a drawing to the candles, **Stay** keeps the tool after a drawing, and drawings can be locked, hidden, undone and saved as an image.",
          "Liquidation clusters above and below the price are marked with their size.",
        ] },
      ] },
      { id: "order", title: "Placing an order from the chart", body: [
        { steps: [
          "Press the **order** tool on the left of the chart (or Alt+O).",
          "**Click** a price for a limit order there: a buy under the market, a sell over it. Or **press and drag** from the entry to the stop: the entry is where you pressed, the stop where you let go, and the side is the one that stop protects.",
          "The lines are drawn on the chart and the ticket fills in. Drag the entry line and the stop moves with it; drag the stop alone to move it. Type a price in the ticket and the line follows.",
          "Check the ticket and confirm. Your wallet signs it. On a phone the ticket opens over the chart.",
        ] },
        "A buy drawn over the market (or a sell under it) fills at once, and its line says **fills now**. The **+** that appears at the price scale under the pointer does the same as a click.",
      ] },
      { id: "data", title: "Where the candles come from", body: [
        "Crypto charts are built from a reference price feed; stocks, commodities and private companies from the venue's own candles. We keep our own record of every chart, so a chart is drawn at once from the record and brought up to date behind it. A stretch with no trades is a real flat stretch, not a missing one.",
      ] },
    ] },
    { slug: "alerts", title: "Alerts", lead: "Be told when a market reaches a price.", sections: [
      { id: "set", title: "Setting one", body: [
        { steps: [
          "Add the **Alerts** block (it is on the Portfolio board) and put its group on the market.",
          "Type the price. The button says what it will do: **Alert when SOL rises to 90** or **falls to 60**, by where the price is now.",
          "Press it. The alert joins the list under the field, with how far away it is.",
        ] },
        "Pause an alert to keep it without being told; remove it when you are done.",
      ] },
      { id: "limits", title: "What to know", body: [
        { note: "An alert is watched while the terminal is open in this browser, said once as a notice on the screen, and then removed. It is not sent to your phone or email, and it does not place an order. To act at a price when you are away, use a limit or stop order." },
      ] },
    ] },
  ] },
  { title: "Telegram", pages: [
    { slug: "telegram", title: "The Telegram bot", lead: "Prices, alerts and trades from a chat. Your wallet signs every trade; the bot never holds a key.", sections: [
      { id: "link", title: "Link your wallet", body: [
        { steps: [
          "Open the everytick bot in Telegram and send /start.",
          "Press **Link my wallet**. everytick opens; connect the wallet you trade with.",
          "Your wallet signs one message that names the chat's one-time code. Nothing is sent from it, and the code works once, for 15 minutes.",
        ] },
        "/wallet shows which wallet is linked; /disconnect unlinks it.",
      ] },
      { id: "trade", title: "Trade from a chat", body: [
        { table: { head: ["Send", "What happens"], rows: [
          ["`/price SOL`", "The perp's price now, or a token's when there is no perp by that name."],
          ["`/buy WIF 0.5`", "A swap of 0.5 SOL into the token, ready to sign. The bot names the exact token and says whether it is verified, because many tokens share a name."],
          ["`/sell WIF 50%`", "Half of what the wallet holds, into SOL."],
          ["`/long SOL 100`", "A $100 long on Phoenix, cross margin, at the price when you sign. `/short` the same way."],
          ["`/close SOL`", "Your SOL perp closed in full."],
          ["`/positions`", "Your perps on every venue."],
        ] } },
        "Each trade comes back as a button. It opens everytick, where your wallet shows the transaction and signs it. A trade waits 10 minutes; after that, ask again. When it lands, the bot sends the transaction.",
      ] },
      { id: "rules", title: "Alerts and rules", body: [
        { table: { head: ["Send", "What happens"], rows: [
          ["`/alert SOL > 80`", "A message when SOL's mark crosses 80."],
          ["`/when SOL < 65 long 100`", "When SOL crosses 65, a $100 long is ready to sign: the bot sends the button, your wallet signs."],
          ["`/rules`", "Your alerts and rules, numbered. `/delete 2` removes the second."],
        ] } },
        "A rule fires once and is removed. Up to 20 at a time. Rules watch Phoenix's markets.",
        { note: "Nothing trades by itself. A rule prepares an order; it is only sent when you sign it, at the price then." },
      ] },
    ] },
  ] },
  { title: "Your account", pages: [
    { slug: "portfolio", title: "Portfolio", lead: "Your perps account and your wallet in one place.", sections: [
      { id: "blocks", title: "What is on the board", body: [
        { list: [
          "**Account**: free collateral, unrealized PnL, notional, margin used, exposure and PnL by market, and what your wallet holds, priced live.",
          "**Positions**: every open perp with its actions. See [Trading perps](/docs/perps).",
          "**Funding board**, **Alerts** and a **Note**.",
        ] },
      ] },
      { id: "wallets", title: "Other wallets", body: [
        "The **Wallet** block shows any address: holdings and history. Give a wallet a name and you can open it from the bar by that name. Names are kept in this browser.",
      ] },
    ] },
    { slug: "earn", title: "Earn", lead: "Lend what is idle or borrow against it.", sections: [
      { id: "how", title: "How it works", body: [
        "Earn has five tabs. **Kamino lending**: supply an asset and earn its rate, or borrow against what you supplied. **Kamino vaults**: put one token in a vault that manages it for you. **Jupiter Earn**: deposit a token in Jupiter Lend and earn its interest plus any rewards, shown apart. **Jupiter vaults**: the strategies outside curators run on jup.ag/earn; a new vault shows its curator's target rate until it has the history for a measured one, and a withdrawal waits (a cooldown or a queue) before it is claimed on jup.ag/earn. **Stake**: stake SOL with a liquid stake pool (Jito, Jupiter, Marinade, Sanctum Infinity and others) and hold its token, which grows in SOL every epoch.",
        "Each row shows its rate and how much is in it. Your positions across all five are listed together at the top.",
        "Staking buys the pool's token with SOL through Jupiter's router, which reaches the pool at its exchange rate, so the token is yours at once. Unstaking sells it back for SOL at the market price, also at once.",
        "Your wallet signs every move, and we add no fee to it.",
        { note: "Lending rates move with demand, block by block; a stake pool's rate follows its validators' rewards, epoch by epoch. Borrowing against collateral can be liquidated if the collateral falls or the debt grows past its limit." },
      ] },
    ] },
    { slug: "points", title: "Points and referrals", lead: "Points measure what your trading has added. They are counted by week.", sections: [
      { id: "earn", title: "What earns points", body: [
        { list: [
          "**Quoting**: resting orders near the price on both sides earn every minute. Tighter quotes earn more, and maker fills count more than taker fills.",
          "**Trading**: each day's volume earns at the full rate first, then at lower rates. Wash trades and quick round-trips that took liquidity do not count.",
          "**Holding**: open positions add a small amount per hour.",
          "**Referrals**: part of what the traders you invited earn.",
        ] },
        "Totals are kept by week and become final two days after the week ends.",
      ] },
      { id: "see", title: "Seeing yours", body: [
        "On the Points board press **Connect and sign in**. You sign a message, not a transaction: nothing is sent on-chain. Your total, this week, your rank and the leaderboard fill in.",
      ] },
      { id: "refer", title: "Your referral link", body: [
        "The **Referral** block gives you a link. Choose a name for it and share it. You receive part of the points the traders you invite earn, and they receive a boost for their first weeks.",
      ] },
    ] },
  ] },
  { title: "For builders", pages: [
    { slug: "trading-api", title: "Trading API", lead: "Your own program trades through everytick: tokens and perps. It asks for an order, gets a transaction built for its wallet, signs it with its own key and sends it. We never hold the key.", sections: [
      { id: "what", title: "What it does", body: [
        `A bot swaps any Solana token with the same routing, the same fee (${pctOf(SWAP_FEE_BPS)} on a swap) and the same delivery as the terminal. Its trades count on [the house page](/house) and earn points like any other.`,
        "Perps too: Phoenix's order book, Jupiter Perps and GMX-Solana, with the same fee as in the terminal.",
        { note: "The key opens the door; it cannot move funds. Every transaction we build still needs your wallet's signature, and your program makes that signature itself, with a keypair that never leaves your machine." },
      ] },
      { id: "key", title: "Get a key", body: [
        { steps: [
          "Connect the wallet your bot will trade from, and open it from the wallet button at the top right.",
          "Under **For bots**, open **API key** and press **Make a key**. Your wallet asks you to sign a message; it is not a transaction.",
          "Copy the key. It is shown once; make another whenever you need one. A key ends after 90 days.",
        ] },
        "A key belongs to one wallet. To trade from a bot's own keypair, import that keypair into a wallet first, or make the key from the program itself once the alpha is open:",
        { code: code_key, label: "Making a key from a program (shell)" },
      ] },
      { id: "swap", title: "A swap in four calls", body: [
        "Every call carries the key as `Authorization: Bearer etk_…`. The base address is `https://everytick.xyz/api/tx/v1`.",
        { table: { head: ["Call", "What it does"], rows: [
          ["`GET /swap/quote`", "A price, with our fee in it. Asks `in` and `out` (token mints), `amount` of `in` in its smallest units (lamports for SOL) and `slippageBps`: `auto` or 10 to 5000."],
          ["`POST /swap/build`", "Send `{quote}` exactly as the quote call gave it. Answers `{tx}`: a transaction for your wallet, in base64, not signed."],
          ["`POST /send`", "Send `{tx}` signed. We rebroadcast it until it is confirmed or 20 seconds pass. `wait` (up to 3000 ms) holds the answer until then."],
          ["`GET /status/<signature>`", "Pending, confirmed or failed."],
          ["`GET /me`", "Your key's wallet, when it ends, and your limits."],
        ] } },
        { code: code_flow, label: "The four calls in JavaScript (Node 18, @solana/web3.js)" },
        "A complete script that does this from the command line: [swap-bot.mjs](/examples/swap-bot.mjs).",
      ] },
      { id: "perps", title: "Perps", body: [
        "The same pattern: ask for an order, sign the transaction, send it. Every call is under `/perps/`.",
        { table: { head: ["Call", "What it does"], rows: [
          ["`GET /perps/markets`", "Every market on every venue, with its price and maximum leverage. Phoenix markets add `sizeStep` and `tick`. `?venue=` narrows it to one."],
          ["`GET /perps/positions`", "Your positions on all three venues, your Phoenix collateral and your resting Phoenix orders. Positions and collateral are read from the chain. Resting Phoenix orders come from Phoenix and are named `phoenix-orders` in `unread` when it did not answer; a venue that did not answer is named there too: nothing is missing, only not read this time."],
          ["`POST /perps/order`", "Phoenix: `{venue: \"phoenix\", type, symbol, side, size, price?, timeInForce?, reduceOnly?, takeProfit?, stopLoss?, subaccount?}`. `type` is `market`, `limit` or `stop`; `size` is in the asset (0.5 SOL). Jupiter or GMX: `{venue, market, side, collateral, leverage, pay?, slippageBps?}`."],
          ["`POST /perps/close`", "Phoenix: `{symbol, fraction?, subaccount?}` closes the position, all of it or a part. Jupiter or GMX: `{venue, position}`."],
          ["`POST /perps/cancel`", "Phoenix: `{symbol}` cancels every resting order in the market; add `sequence`, `price` and `side` from your positions to cancel one."],
          ["`POST /perps/collateral`", "Phoenix: `{action: \"deposit\" | \"withdraw\", amount}` in USDC."],
          ["`POST /perps/account`", "Phoenix: opens your trading account. Sign the answer and send it to `/perps/account-submit` as `{tx}`; Phoenix adds its own signature."],
        ] } },
        "Each order answers `{tx, submit}`. When `submit` is `send`, sign it and post it to `/send`. When it is `venue` (some Jupiter orders), sign it and post `{venue: \"jupiter\", action, tx}` to `/perps/execute`: Jupiter's keeper adds its signature and sends it.",
        { code: code_perp, label: "A Phoenix order, signed and sent (JavaScript)" },
        { note: "A perp order can lose more than a swap. Start with small sizes, and check `GET /perps/positions` after every order: a market order can fill in part, and a stop fills at the best price it can find." },
      ] },
      { id: "rules", title: "Rules the API keeps", body: [
        { list: [
          "**A quote is sealed.** Change anything in it and the build refuses it. This is what keeps the fee in the swap. Pass `quote` back as it came; the order of its keys does not matter.",
          "**A quote lasts two minutes.** After that, ask for a new one.",
          "**Only your wallet's transactions are sent.** A transaction paid for by another wallet is refused.",
          "**Limits are per wallet**, not per address: 5 quotes, 2 builds and 2 sends a second, with short bursts allowed.",
        ] },
      ] },
      { id: "errors", title: "Errors", body: [
        "An error answers `{error: {code, message}}`. The code stays the same; the message is for your logs.",
        { table: { head: ["Code", "What to do"], rows: [
          ["`no_key`, `bad_key`", "Send the key as `Authorization: Bearer etk_…`, or make a new one."],
          ["`expired_key`", "The key is older than 90 days. Make a new one."],
          ["`rate_limited`", "Wait a second and try again."],
          ["`changed_quote`, `unsealed_quote`", "Send the quote back exactly as it came."],
          ["`stale_quote`", "Ask for a new quote."],
          ["`no_route`", "No route for this pair and size. Try another size."],
          ["`not_your_wallet`", "The transaction or signature is not this key's wallet's."],
          ["`rejected`", "The venue would refuse the order as it is (not enough collateral, a price on the wrong side). The message says why."],
          ["`upstream`", "The router or the chain did not answer. Try again in a moment."],
        ] } },
      ] },
    ] },
  ] },
  { title: "Safety and costs", pages: [
    { slug: "custody", title: "Custody", lead: "Your funds stay in your wallet and in the venues' own programs. We cannot move them.", sections: [
      { id: "signs", title: "Your wallet signs every action", body: [
        "An order, a swap, a deposit, a close: each is a transaction built for you and shown to your wallet, and it happens only if you approve it there. The terminal never asks for a seed phrase or a private key, and no one from everytick will.",
        "We only connect to venues and protocols where that is true: every action is one your wallet signs.",
      ] },
      { id: "maker", title: "The one exception you can choose", body: [
        "**Maker** quotes both sides of a market for you, which cannot wait for a signature on every quote. If you turn it on, it trades from a separate, isolated subaccount through a delegate key the server holds. You sign the transactions that set it up and the ones that take it down; your main account is not touched by it.",
      ] },
      { id: "habits", title: "Good habits", body: [
        { list: [
          "Read what your wallet shows before approving. The button you pressed said what it would do; the wallet should show the same.",
          "Check the address bar: **everytick.xyz**.",
          "A token's risk score is a reading, not a promise. See [Token risk](/docs/token-risk).",
        ] },
      ] },
    ] },
    { slug: "fees", title: "Fees", lead: `One fee. ${pctOf(SWAP_FEE_BPS)} on a token swap, ${pctOf(PERP_FEE_BPS)} on a perp order, the same on every venue, and shown as one line before you sign.`, sections: [
      { id: "ours", title: "What everytick charges", body: [
        { table: { head: ["Trade", "Fee", "How it is taken"], rows: [
          ["A token swap", `**${pctOf(SWAP_FEE_BPS)}**`, "In SOL, inside the same transaction as the swap"],
          ["A perp order", `**${pctOf(PERP_FEE_BPS)}** of the order's size`, "On fills that take liquidity, on every venue. A resting order that is filled as a maker pays us nothing"],
          ["Earn, charts, alerts", "Nothing", ""],
        ] } },
        "There are no tiers and nothing to unlock: the rate is the same for the first trade and the thousandth.",
      ] },
      { id: "line", title: "One line on the ticket", body: [
        "The ticket has one **Fee** line. It is the whole cost of placing that order: our fee and the venue's own trading fee added together, as an amount and as a rate. Hold the pointer on it to see how it adds up.",
        "A swap's sheet shows its fee the same way, in SOL. If a line is not on the ticket, it is not charged.",
      ] },
      { id: "others", title: "What is not a fee to us", body: [
        { table: { head: ["Cost", "What it is", "Who receives it"], rows: [
          ["Venue fee", "The venue's own trading fee. It is inside the Fee line", "The venue"],
          ["Network fee", "Solana's fee for the transaction, plus a priority fee at the speed you chose", "Validators"],
          ["Price impact, slippage", "The difference between the price shown and the price filled", "The market"],
          ["Funding", "Paid between longs and shorts while a perp is open", "The other side"],
        ] } },
      ] },
      { id: "referral", title: "Referrals", body: [
        "If you came through someone's link, part of the swap fee you pay goes to them. It does not change what you pay.",
      ] },
    ] },
    { slug: "token-risk", title: "Token risk", lead: "Every token carries a score from 0 to 100. Low is better. It is there to be read before the buy, not after.", sections: [
      { id: "score", title: "The score", body: [
        { table: { head: ["Score", "Reads as", "In the terminal"], rows: [
          ["Under 30", "Clean", "Passes the \"Clean only\" filter"],
          ["30 to 59", "Caution", "Passes \"No high risk\""],
          ["60 and over", "High risk", "One tap asks for a second tap"],
        ] } },
      ] },
      { id: "from", title: "What it looks at", body: [
        "The **Token risk** block shows what is behind the number: who launched the token and what those wallets did, how much insiders and the largest holders have, whether launch buys were bundled, and what the issuer can still do to it. **About a token**, **Top holders** and **Liquidity** show the same things in full.",
      ] },
      { id: "limits", title: "What it cannot tell you", body: [
        { note: "A clean score means none of the things we check were found. It does not mean the price will hold, that the team is honest, or that liquidity will be there when you sell. A token minutes old has little history to score: treat a new launch as high risk whatever the ring says." },
      ] },
    ] },
    { slug: "faq", title: "Questions", lead: "Short answers to what people ask first.", sections: [
      { id: "account", title: "Do I need an account?", body: ["No. Your wallet is the account. Points ask you to sign a message so they can be shown to you; that is all."] },
      { id: "keys", title: "Can everytick move my funds?", body: ["No. See [Custody](/docs/custody)."] },
      { id: "devices", title: "Why is my board not on my other device?", body: ["Boards are kept on the device until you choose **Keep boards on my account** in the **E** menu. See [Boards](/docs/boards)."] },
      { id: "wrong", title: "A chart or a price looks wrong.", body: ["Reload once: charts are redrawn from our record and the sources. A flat stretch is usually a stretch with no trades, most often on a stock outside US hours."] },
    ] },
  ] },
];
