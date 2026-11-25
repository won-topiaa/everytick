StockMesh connection code, reused unchanged from xtxc (stocklana-skew-engine/frontend/xtxc-mobile-social-20261009/web/lib,
copied 17 Nov 2026): stocklana-execution.ts and the modules it imports. Only stock-directory-server.ts is a stand-in.
The engine runs on the primary host at 127.0.0.1:19193 (stockmesh-api.service); the server reads
SKEW_STOCKLANA_ENGINE_URL and SKEW_STOCKLANA_ENGINE_TOKEN. The bearer token never reaches a browser.
