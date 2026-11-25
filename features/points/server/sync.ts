import { syncWallet as run } from "./db";

export async function syncWallet(pubkey: string) {
  return run(pubkey);
}
