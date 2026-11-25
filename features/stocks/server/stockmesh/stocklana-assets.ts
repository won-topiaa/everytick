export const STOCKLANA_INPUTS = {
  USDC: {
    symbol: "USDC",
    name: "USD Coin",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    decimals: 6,
    maximumAtoms: 10_000_000_000n * 1_000_000n,
    logo: "/stocklana/usdc.svg",
  },
  SOL: {
    symbol: "SOL",
    name: "Solana",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
    maximumAtoms: 1_000_000n * 1_000_000_000n,
    logo: "/chain-marks/solana.svg",
  },
} as const;

export const STOCKLANA_INSTRUMENTS = {
  NVDA: { instrument: "NVDA", symbol: "NVDAx", name: "NVIDIA", mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", decimals: 8, color: "#76b900", logo: "/stocklana/NVDAx.png" },
  TSLA: { instrument: "TSLA", symbol: "TSLAx", name: "Tesla", mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", decimals: 8, color: "#e82127", logo: "/stocklana/TSLAx.png" },
  SPY: { instrument: "SPY", symbol: "SPYx", name: "S&P 500", mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", decimals: 8, color: "#5d91ff", logo: "/stocklana/SPYx.png" },
  QQQ: { instrument: "QQQ", symbol: "QQQx", name: "Nasdaq 100", mint: "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ", decimals: 8, color: "#a879ff", logo: "/stocklana/QQQx.png" },
  COIN: { instrument: "COIN", symbol: "COINx", name: "Coinbase", mint: "Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu", decimals: 8, color: "#4f7cff", logo: "/stocklana/COINx.png" },
  AAPL: { instrument: "AAPL", symbol: "AAPLx", name: "Apple", mint: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", decimals: 8, color: "#b8b8b3", logo: "https://xstocks-metadata.backed.fi/logos/tokens/AAPLx.png" },
  MSFT: { instrument: "MSFT", symbol: "MSFTx", name: "Microsoft", mint: "XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX", decimals: 8, color: "#00a4ef", logo: "https://xstocks-metadata.backed.fi/logos/tokens/MSFTx.png" },
  GOOGL: { instrument: "GOOGL", symbol: "GOOGLx", name: "Alphabet", mint: "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN", decimals: 8, color: "#4285f4", logo: "https://xstocks-metadata.backed.fi/logos/tokens/GOOGLx.png" },
  AMZN: { instrument: "AMZN", symbol: "AMZNx", name: "Amazon", mint: "Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg", decimals: 8, color: "#ff9900", logo: "https://xstocks-metadata.backed.fi/logos/tokens/AMZNx.png" },
  META: { instrument: "META", symbol: "METAx", name: "Meta", mint: "Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu", decimals: 8, color: "#0668e1", logo: "https://xstocks-metadata.backed.fi/logos/tokens/METAx.png" },
  MSTR: { instrument: "MSTR", symbol: "MSTRx", name: "Strategy", mint: "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ", decimals: 8, color: "#f04b32", logo: "https://xstocks-metadata.backed.fi/logos/tokens/MSTRx.png" },
  NFLX: { instrument: "NFLX", symbol: "NFLXx", name: "Netflix", mint: "XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL", decimals: 8, color: "#e50914", logo: "https://xstocks-metadata.backed.fi/logos/tokens/NFLXx.png" },
  MU: { instrument: "MU", symbol: "MUx", name: "Micron", mint: "XsQLZycSZ7QnBBdBXQaTbQdiUcbRqjNJgyBGAMzhHav", decimals: 8, color: "#3155a5", logo: "https://xstocks-metadata.backed.fi/logos/tokens/MUx.png" },
  HOOD: { instrument: "HOOD", symbol: "HOODx", name: "Robinhood", mint: "XsvNBAYkrDRNhA7wPHQfX3ZUXZyZLdnCQDfHZ56bzpg", decimals: 8, color: "#00c805", logo: "https://xstocks-metadata.backed.fi/logos/tokens/HOODx.png" },
  SPACEX: { instrument: "SPACEX", symbol: "SPACEX", name: "SpaceX", mint: "PreANxuXjsy2pvisWWMNB6YaJNzr7681wJJr2rHsfTh", decimals: 9, color: "#d5d5d0", logo: "https://www.prestocks.com/logos/spacex.png" },
  OPENAI: { instrument: "OPENAI", symbol: "OPENAI", name: "OpenAI", mint: "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF", decimals: 9, color: "#d6d6d1", logo: "https://www.prestocks.com/logos/openai.png" },
  ANTHROPIC: { instrument: "ANTHROPIC", symbol: "ANTHROPIC", name: "Anthropic", mint: "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw", decimals: 9, color: "#d6d6d1", logo: "https://www.prestocks.com/logos/anthropic.png" },
} as const;

export type StocklanaInputSymbol = keyof typeof STOCKLANA_INPUTS;
export type StocklanaInstrument = string;

export function legacyStockMetadata(instrument: string) {
  return Object.hasOwn(STOCKLANA_INSTRUMENTS, instrument)
    ? STOCKLANA_INSTRUMENTS[instrument as keyof typeof STOCKLANA_INSTRUMENTS] : undefined;
}

export function isStocklanaInput(value: unknown): value is StocklanaInputSymbol {
  return typeof value === "string" && Object.hasOwn(STOCKLANA_INPUTS, value);
}

export function isStocklanaInstrument(value: unknown): value is StocklanaInstrument {
  // Syntax only. Current engine capabilities and ProductPolicy admit execution;
  // a browser's historical presentation list must never be the routing registry.
  return typeof value === "string" && /^[A-Z][A-Z0-9.]{0,31}$/.test(value);
}
