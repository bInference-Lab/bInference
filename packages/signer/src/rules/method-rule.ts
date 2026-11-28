import type { PrivyRequest, SignerWallet } from "@binference/chain";
import type { SignerSettings } from "../process/signer-settings.schema.js";
import type { RuleView } from "./hard-rule.js";

// EIP-7702 delegation: a transaction of this type sets code on the wallet.
const delegationType = 4;
// Custody asks Privy to drop a request it has not handled within 5 minutes; no signature lasts
// longer.
const maxExpiryMs = 5 * 60_000;

/**
 * Whether a request goes as rule 4 holds every request to: `POST` to
 * `<privyApi>/v1/wallets/<id>/rpc` of the wallet, with a `privy-request-expiry` at most 5 minutes
 * from now.
 */
export function isWalletRpc(
  request: PrivyRequest,
  asked: {
    readonly wallet: SignerWallet;
    readonly settings: SignerSettings;
    readonly nowMs: number;
  },
): boolean {
  const expiry = request.headers["privy-request-expiry"];
  return (
    request.method === "POST" &&
    request.url === `${asked.settings.privyApi}/v1/wallets/${asked.wallet.custodyId}/rpc` &&
    expiry !== undefined &&
    BigInt(expiry) <= BigInt(asked.nowMs + maxExpiryMs)
  );
}

/**
 * Rule 4: the request is Privy's `eth_signTransaction` for this wallet, `POST` to
 * `<privyApi>/v1/wallets/<id>/rpc`, with a `privy-request-expiry` at most 5 minutes from now, and
 * the transaction carries no EIP-7702 authorization. No
 * `personal_sign` and no typed data reach this rule: the body is read as `eth_signTransaction`
 * only, and any other method breaks the rule before it. Its one exception, a launchpad's sign-in,
 * comes as a request of its own kind, which `sign-in-rule.ts` checks (decision 0477).
 */
export function methodHolds(view: RuleView): boolean {
  const { request, wallet } = view.input;
  const { transaction, settings, nowMs } = view;
  return (
    isWalletRpc(request, { wallet, settings, nowMs }) &&
    !transaction.delegates &&
    transaction.type !== delegationType
  );
}
