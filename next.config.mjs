/** @type {import('next').NextConfig} */
const csp = [
  "default-src 'self'",
  // Next needs inline scripts for hydration; wallet adapters inject none. No eval.
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https: wss:",
  "frame-ancestors 'none'",
  // token charts come from DexScreener until our node streams candles for every mint
  "frame-src https://auth.privy.io https://*.privy.io https://verify.walletconnect.com https://verify.walletconnect.org",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig = {
  output: "standalone",
  // Web and worker serve different routes. Each process warms its own live data in instrumentation.ts.
  // Loading every route bundle in both processes contends with the first chart requests after a restart.
  experimental: { preloadEntriesOnStart: false },
  reactStrictMode: false,
  serverExternalPackages: ["ws", "@triton-one/yellowstone-grpc", "sharp", "@gmsol-labs/gmsol-sdk"],
  // the GMX SDK is WebAssembly loaded by path at run time: the tracer cannot see it, so it is named here
  outputFileTracingIncludes: { "/api/worker/venues/**": ["./node_modules/@gmsol-labs/gmsol-sdk/**"], "/api/worker/venues": ["./node_modules/@gmsol-labs/gmsol-sdk/**"], "/api/swap/txv/**": ["./node_modules/@gmsol-labs/gmsol-sdk/**"] },
  poweredByHeader: false,
  // nginx and the CDN compress; doing it again in Node cost more CPU than rendering. ETags were a JS hash over
  // the whole HTML on every response — the edge revalidates by time instead.
  compress: false,
  generateEtags: false,
  // Every asset name carries this salt. Bump it to force every browser onto fresh files (used once, after an
  // error page was stored under an asset URL for a year).
  webpack(config) { config.output.hashSalt = "et-2026-11-10"; return config; },
  // Pass the original query through unchanged. The terminal reads mint links and explains retired
  // destinations; dropping a venue or guessing a mint from a ticker would change the instrument.
  async redirects() {
    return [
      { source: "/os", has: [{ type: "host", value: "docs.everytick.xyz" }], destination: "https://everytick.xyz/os", permanent: false },
      { source: "/trade", destination: "/os", permanent: false },
    ];
  },
  // The docs have an address of their own, docs.everytick.xyz: there a page is /perps, here it is /docs/perps.
  // The same pages either way; "Open terminal" on that host leads back to the terminal's own.
  async rewrites() {
    const docs = [{ type: "host", value: "docs.everytick.xyz" }];
    return { beforeFiles: [
      // Conversational Scout chat and personal agents stay archived (zero external LLM credits).
      // Deterministic CPU engines (/api/agent/decision, /api/agent/outlook, /api/tx/v1/scout) remain live on worker.
      { source: "/api/agent", destination: "/api/archived" },
      { source: "/api/agent/me", destination: "/api/archived" },
      { source: "/api/agent/read", destination: "/api/archived" },
      { source: "/api/agent/record", destination: "/api/archived" },
      { source: "/api/agent/review", destination: "/api/archived" },
      { source: "/api/tokens/:mint/take", destination: "/api/archived" },
      { source: "/", has: docs, destination: "/docs" },
      { source: "/:page((?!docs|_next|api|logos|fonts|favicon|os$)[a-z0-9-]+)", has: docs, destination: "/docs/:page" },
    ] };
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: csp },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
      ],
    }];
  },
};
export default nextConfig;
