import { type AccountRef, accountRefParts, BinferenceError } from "@binference/plugin-sdk";
import { parseEvmAddress } from "@binference/plugin-sdk/evm";
import type { Address } from "viem";

/** four.meme's TokenManager2: it trades every token of its curve, against the coin or a token. */
export const managerName = "token-manager-2";

/** four.meme's TokenManagerHelper3: it tells a token's place and estimates its trades. */
export const helperName = "token-manager-helper-3";

/** The address of an EVM account, in checksum form; any other account is a fault. */
export function addressOf(account: AccountRef): Address {
  const address = parseEvmAddress(accountRefParts(account).address);
  if (!address.ok) {
    throw new BinferenceError({
      code: "fourmeme.not_evm",
      message: "four.meme trades only from and with EVM accounts.",
    });
  }
  return address.value;
}

/** A contract among those the host gave with a request; none is a fault. */
export function contractOf(
  contracts: Readonly<Record<string, AccountRef>>,
  name: typeof managerName | typeof helperName,
): AccountRef {
  const contract = contracts[name];
  if (contract === undefined) {
    throw new BinferenceError({
      code: "fourmeme.no_contract",
      message: `The request carries no ${name}; the venue declares it on every chain.`,
      details: { name },
    });
  }
  return contract;
}
