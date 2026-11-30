import { isTxHash, type TxHash } from "@binference/chain";
import { bpsSchema, BinferenceError, type Id, idSchema } from "@binference/core";
import {
  type CardAction,
  type CardFacts,
  type CardLine,
  type CardValue,
  drawCard,
} from "@binference/engine";
import { type AssetInfo, type AssetInfos, assetInfosSchema } from "@binference/protocol";

type AssetRef = Extract<CardValue, { readonly type: "asset" }>["asset"];
type AccountRef = Extract<CardValue, { readonly type: "account" }>["account"];

function isAssetRef(text: string): text is AssetRef {
  return /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}\/[-a-z0-9]{3,8}:[-.%a-zA-Z0-9]{1,128}$/.test(text);
}

function isAccountRef(text: string): text is AccountRef {
  return /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}:[-.%a-zA-Z0-9]{1,128}$/.test(text);
}

/** An asset ref for a card fixture; throws for a text that is not one. */
export function assetRef(text: string): AssetRef {
  if (!isAssetRef(text)) {
    throw new BinferenceError({ code: "test.bad_fixture", message: `${text} is no asset ref.` });
  }
  return text;
}

/** An account ref for a card fixture; throws for a text that is not one. */
export function accountRef(text: string): AccountRef {
  if (!isAccountRef(text)) {
    throw new BinferenceError({ code: "test.bad_fixture", message: `${text} is no account ref.` });
  }
  return text;
}

/** The fake chain's coin, a verified stablecoin and an unverified token at a real-looking address. */
export const refs: {
  readonly bnb: AssetRef;
  readonly usdt: AssetRef;
  readonly pepe: AssetRef;
  readonly slisBnb: AssetRef;
} = {
  bnb: assetRef("fake:1/slip44:1"),
  usdt: assetRef("fake:1/erc20:0x55d398326f99059fF775485246999027B3197955"),
  pepe: assetRef("fake:1/erc20:0x6982508145454Ce325dDbE47a25d4ec3d2311933"),
  slisBnb: assetRef("fake:1/erc20:0xB0b84D294e0C75A6abe60171b70edEb2EFd14A1B"),
};

const known: Readonly<Record<string, AssetInfo>> = {
  [refs.bnb]: { symbol: "BNB", name: "BNB", decimals: 18, verified: true },
  [refs.usdt]: { symbol: "USDT", name: "Tether USD", decimals: 18, verified: true },
  [refs.pepe]: { symbol: "PEPE", name: "Pepe", decimals: 18, verified: false },
  [refs.slisBnb]: { symbol: "slisBNB", name: "Staked Lista BNB", decimals: 18, verified: true },
};

/** The infos of the fixture assets; `pepe` may take another symbol and name. */
export function assetsWith(pepe?: Partial<AssetInfo>): AssetInfos {
  return assetInfosSchema.parse({ ...known, [refs.pepe]: { ...known[refs.pepe], ...pepe } });
}

/** The intent the fixture cards confirm. */
export const cardIntent: Id<"int"> = idSchema("int").parse(
  "int_0190f1c2-3a4b-7c5d-8e6f-000000000001",
);

/** 14:32:05 UTC on the day of the spec's example card. */
export const cardExpiresAtMs: number = Date.UTC(2026, 9, 6, 14, 32, 5);

/** The swap card of spec 4, section 3.2. */
export const swapFacts: CardFacts = {
  agentName: "main",
  isPaper: false,
  hasOutsideContent: false,
  card: { version: 1, openedAtMs: cardExpiresAtMs - 60_000, expiresAtMs: cardExpiresAtMs },
  action: {
    kind: "swap",
    amountIn: { asset: refs.bnb, base: 5n * 10n ** 17n },
    minOut: { asset: refs.usdt, base: 31_240n * 10n ** 16n },
  },
  route: {
    venue: "KyberSwap",
    legs: [
      { venue: "PancakeSwap v3", shareBps: bpsSchema.parse(9_200) },
      { venue: "Infinity", shareBps: bpsSchema.parse(800) },
    ],
    priceImpactBps: bpsSchema.parse(8),
    maxSlippageBps: bpsSchema.parse(50),
  },
  fees: { networkFeeUsdMicros: 4_000n, isPrivateSend: true },
  check: {
    received: { asset: refs.usdt, base: 31_395n * 10n ** 16n },
    token: refs.usdt,
    isTokenVerified: true,
  },
  warnings: { hasUnusualName: false, isNewAddress: false },
  reason: "Taking profit as you asked at $625",
};

/** A buy of the unverified fixture token with BNB, whatever that token calls itself. */
export const pepeBuyFacts: CardFacts = {
  ...swapFacts,
  action: {
    kind: "swap",
    amountIn: { asset: refs.bnb, base: 10n ** 17n },
    minOut: { asset: refs.pepe, base: 10n ** 24n },
  },
  check: {
    received: { asset: refs.pepe, base: 10n ** 24n },
    token: refs.pepe,
    isTokenVerified: false,
  },
};

/** A take-profit that sells all the unverified token at $3.10, active until a day after the card. */
export const takeProfitAction: CardAction<"autoOrder"> = {
  kind: "autoOrder",
  request: {
    kind: "takeProfit",
    agent: idSchema("agt").parse("agt_0190f1c2-3a4b-7c5d-8e6f-000000000001"),
    token: refs.pepe,
    side: "sell",
    size: { percentBps: bpsSchema.parse(10_000) },
    trigger: { price: 3_100_000n },
    reason: "Take profit as you asked",
  },
  maxFills: 1,
  expiresAtMs: cardExpiresAtMs + 86_400_000,
};

/** A transaction hash for a receipt, on a chain the fixture registry may list no explorer for. */
export const receiptTxHash: TxHash = txHashOf(`0x${"cd".repeat(32)}`);

function txHashOf(text: string): TxHash {
  if (!isTxHash(text)) {
    throw new BinferenceError({ code: "test.bad_fixture", message: `${text} is no tx hash.` });
  }
  return text;
}

/**
 * What a receipt keeps of the card drawn from `facts`, as the engine's summary gives it: its
 * header as `card.header.done` writes it, and its action line.
 */
export function receiptSummaryOf(facts: CardFacts): readonly CardLine[] {
  const [header, action] = drawCard(facts).lines;
  if (header === undefined || action === undefined) {
    throw new BinferenceError({
      code: "test.bad_fixture",
      message: "The card has no action line.",
    });
  }
  return [{ key: "card.header.done", values: header.values }, action];
}
