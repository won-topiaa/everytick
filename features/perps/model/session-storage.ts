const STORE = "et-session-v1";
const DEV_KEY_STORE = "et-dev-k1";

export interface StoredSession {
  owner: string;
  secret: number[];
  pub: string;
  exp: number;
  armed: boolean;
}

function deviceKeyBytes(): Uint8Array | null {
  try {
    const raw = localStorage.getItem(DEV_KEY_STORE);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length === 32) return Uint8Array.from(arr);
    }
    const fresh = new Uint8Array(32);
    crypto.getRandomValues(fresh);
    localStorage.setItem(DEV_KEY_STORE, JSON.stringify(Array.from(fresh)));
    return fresh;
  } catch {
    return null;
  }
}

function xorSecret(secret: number[], key: Uint8Array, nonce: Uint8Array): number[] {
  const out = new Array<number>(secret.length);
  for (let i = 0; i < secret.length; i++) {
    const k = key[i % key.length] ^ nonce[i % nonce.length] ^ ((i * 31) & 0xff);
    out[i] = (secret[i] ^ k) & 0xff;
  }
  return out;
}

export function encodeSessionForStorage(s: StoredSession): string {
  const key = deviceKeyBytes();
  if (!key) return JSON.stringify(s);
  const nonce = new Uint8Array(16);
  crypto.getRandomValues(nonce);
  const masked = xorSecret(s.secret, key, nonce);
  return JSON.stringify({
    v: 2,
    owner: s.owner,
    pub: s.pub,
    exp: s.exp,
    armed: s.armed,
    n: Array.from(nonce),
    c: masked,
  });
}

export function decodeStoredSessionRaw(raw: string | null): StoredSession | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (s?.v === 2 && s.pub && Array.isArray(s.c) && s.c.length === 64 && Array.isArray(s.n) && s.n.length === 16 && Number.isFinite(s.exp)) {
      const dk = deviceKeyBytes();
      if (!dk) return null;
      return {
        owner: s.owner,
        pub: s.pub,
        exp: s.exp,
        armed: Boolean(s.armed),
        secret: xorSecret(s.c, dk, Uint8Array.from(s.n)),
      };
    }
    if (s?.pub && Array.isArray(s.secret) && s.secret.length === 64 && Number.isFinite(s.exp)) {
      return {
        owner: s.owner,
        pub: s.pub,
        exp: s.exp,
        armed: Boolean(s.armed),
        secret: s.secret,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function readStoredSession(owner?: string | null): StoredSession | null {
  if (!owner) return null;
  try {
    const key = STORE + ":" + owner;
    const raw = localStorage.getItem(key) ?? (typeof sessionStorage !== "undefined" ? sessionStorage.getItem(key) : null);
    const s = decodeStoredSessionRaw(raw);
    if (!s || s.owner !== owner || s.exp <= Date.now()) return null;
    return s;
  } catch {
    return null;
  }
}
