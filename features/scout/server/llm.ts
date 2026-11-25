import { shared } from "@/lib/server/shared";
// The messages protocol is served by llama.cpp in the same network namespace.
const root = "http://127.0.0.1:3187";
export function modelConfig() {
  if (process.env.ET_SCOUT_ENABLED !== "1") return null;
  return { provider: "anthropic" as const, root, model: "scout-local", key: "local" };
}

const availability = shared("scoutProviderStatus", () => ({ retryAt: 0 }));
export function modelCoolingDown() { return Date.now() < availability.retryAt; }

/** Across Scout routes in this process, back off on provider-wide failures. A later request probes recovery. */
export async function modelRequest(url: string, init: RequestInit) {
  if (modelCoolingDown()) throw Error("Scout conversation service is temporarily unavailable.");
  if (url !== root + "/v1/messages") throw Error("Invalid local inference endpoint.");
  const r = await fetch(url, { ...init, redirect: "error" });
  if (!r.ok) {
    const message = r.status === 400 ? await r.clone().text() : "";
    const billing = r.status === 402 || (r.status === 400 && /credit balance|insufficient credits|billing/i.test(message));
    if (billing || r.status === 401 || r.status === 403 || r.status === 429) {
      const seconds = Number(r.headers.get("retry-after")) || 60;
      availability.retryAt = Date.now() + Math.min(300, Math.max(5, seconds)) * 1000;
    }
    console.warn("[scout-provider]", r.status, billing ? "billing" : "request rejected");
  }
  return r;
}

export async function complete(system: string, user: string, maxTokens = 900, timeoutMs = 20_000): Promise<string | null> {
  const cfg = modelConfig();
  if (!cfg || modelCoolingDown()) return null;
  try {
      const r = await modelRequest(cfg.root + "/v1/messages", {
        method: "POST", signal: AbortSignal.timeout(timeoutMs),
        headers: { "x-api-key": cfg.key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: cfg.model, temperature: 0, max_tokens: maxTokens, thinking: { type: "disabled" }, system, messages: [{ role: "user", content: user }] }),
      });
      if (!r.ok) return null;
      const j = await r.json() as { content?: { type: string; text?: string }[]; stop_reason?: string };
      const text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text || "").join(" ").trim();
      if (!text) console.error("[llm] empty text; stop_reason=" + j.stop_reason + " blocks=" + (j.content || []).map((b) => b.type).join(","));
      return text || null;
  } catch (e) { console.error("[llm] " + String((e as Error).message)); return null; }
}
