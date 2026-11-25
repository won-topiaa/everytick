import { addressOf, signInMessage } from "./auth";
import { issueNonce as storeNonce } from "./db";

export function issueNonce(address: string) {
  const wallet = addressOf(address);
  if (!wallet) return { nonce: "", message: "" };
  const { nonce, issuedAt } = storeNonce(wallet.address);
  return { nonce, message: signInMessage(wallet.address, nonce, issuedAt) };
}

export { signInMessage };
