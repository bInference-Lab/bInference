import { accountRefParts, chainRefParts } from "@binference/chain";
import { fitsSignInTemplate, type SignInAuthorizeInput } from "@binference/chain/sign-in";
import { z } from "zod";
import type { HardRuleContext, HardRuleRefusal } from "./check-hard-rules.js";
import { isWalletRpc } from "./method-rule.js";

// Privy's personal_sign signs an EIP-191 message, which only EVM chains read.
const evmNamespace = "eip155";

// Exactly the body Privy's Node SDK sends for a message in UTF-8: nothing else, so no other
// encoding or field can change what Privy signs.
const signInBodySchema = z.strictObject({
  method: z.literal("personal_sign"),
  chain_type: z.literal("ethereum").exactOptional(),
  params: z.strictObject({ message: z.string(), encoding: z.literal("utf-8") }),
});

// The template of the request's launchpad on the wallet's chain, and the message fits it.
function fitsItsTemplate(input: SignInAuthorizeInput, context: HardRuleContext): boolean {
  const chain = accountRefParts(input.wallet.account).chain;
  const body = signInBodySchema.safeParse(input.request.body);
  const template = context.settings.signIns?.find(
    (item) => item.chain === chain && item.venue === input.launchpad,
  );
  return (
    body.success && template !== undefined && fitsSignInTemplate(template, body.data.params.message)
  );
}

/**
 * Rule 4's one exception (keys spec, section 5.2; decision 0477): a `personal_sign` of a
 * launchpad's sign-in. Rule 1 holds when the wallet's account is on an enabled EVM chain; rule 4
 * when the wallet is a launch wallet, the request is `POST` to its `<privyApi>/v1/wallets/<id>/rpc`
 * with a `privy-request-expiry` at most 5 minutes from now, its body is exactly Privy's
 * `personal_sign` of a UTF-8 message, and the settings hold the launchpad's template on that chain,
 * which the message fits byte for byte. Returns the first rule it breaks, or `undefined`.
 */
export function checkSignIn(
  input: SignInAuthorizeInput,
  context: HardRuleContext,
): HardRuleRefusal | undefined {
  const { wallet, request } = input;
  const chain = accountRefParts(wallet.account).chain;
  if (!context.settings.chains.includes(chain) || chainRefParts(chain).namespace !== evmNamespace) {
    return "rule_1";
  }
  const holds =
    wallet.role === "launch" &&
    isWalletRpc(request, { wallet, ...context }) &&
    fitsItsTemplate(input, context);
  return holds ? undefined : "rule_4";
}
