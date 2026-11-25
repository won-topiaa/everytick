import { sessionState, type JupSession } from "./model/limit";

const storageKey = "et-jup-session";
const cached = new Map<string, JupSession>();
const refreshing = new Map<string, Promise<JupSession | null>>();
const signingIn = new Map<string, Promise<JupSession>>();

function read(owner: string) {
  try {
    const stored = sessionStorage.getItem(storageKey + ":" + owner) || sessionStorage.getItem(storageKey);
    const session = stored ? JSON.parse(stored) as JupSession : null;
    if (session?.wallet === owner) return session;
  } catch { /* memory is enough for this visit */ }
  return cached.get(owner) || null;
}

function save(owner: string, value: JupSession | null) {
  if (value && value.wallet !== owner) throw Error("The sign-in belongs to another account.");
  if (value) cached.set(owner, value); else cached.delete(owner);
  try {
    if (value) sessionStorage.setItem(storageKey + ":" + owner, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey + ":" + owner);
    const legacy = sessionStorage.getItem(storageKey);
    if (legacy && JSON.parse(legacy)?.wallet === owner) sessionStorage.removeItem(storageKey);
  } catch { /* keep using the in-memory session */ }
  return value;
}

function share<T>(jobs: Map<string, Promise<T>>, owner: string, start: () => Promise<T>) {
  const pending = jobs.get(owner);
  if (pending) return pending;
  const request = start().finally(() => jobs.delete(owner));
  jobs.set(owner, request);
  return request;
}

/** Background readers may renew a token. Only an explicit action can open a sign-in prompt. */
export async function limitSession(owner: string, refresh: (old: JupSession) => Promise<JupSession>, signIn?: () => Promise<JupSession>) {
  const saved = read(owner);
  const state = sessionState(saved, owner, Date.now());
  if (saved && state === "use") return saved;
  if (saved && state === "refresh") {
    const renewed = await share(refreshing, owner, async () => {
      try { return save(owner, await refresh(saved)); }
      catch (error) {
        if ((error as { status?: number })?.status !== 401) throw error;
        return save(owner, null);
      }
    });
    if (renewed) return renewed;
  }
  if (!signIn) return null;
  return share(signingIn, owner, async () => {
    const next = await signIn();
    save(owner, next);
    return next;
  });
}
