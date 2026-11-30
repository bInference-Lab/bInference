import {
  type Address,
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  type Hex,
  parseAbiParameters,
  zeroAddress,
} from "viem";

// The arguments four.meme's API signs for TokenManager2's `createToken(args, signature)`, as the
// ten answers recorded on 2026-11-28 lay them out: one tuple of 16 head words, then the name and
// the symbol. The words every recorded answer left at 0 (`reserved*`) must stay 0, so a call that
// writes one is none this venue read. No word holds the description, the links, the picture or the
// label: four.meme keeps those off chain, with its create request.
const createArgLayout = parseAbiParameters(
  "(uint256 requestId, bytes32 salt, string name, string symbol, uint256 totalSupply, uint256 saleAmount, uint256 reserved6, uint256 reserved7, uint256 template, uint256 maxRaising, uint256 preSale, uint256 reserved11, uint256 reserved12, uint256 reserved13, uint256 signedAt, uint256 reserved15)",
);

/** A TaxToken9's tax as its template writes it, every rate and share in whole percent. */
export interface TemplateTax {
  readonly buyPercent: number;
  readonly sellPercent: number;
  readonly recipientPercent: number;
  readonly dividendPercent: number;
  readonly burnPercent: number;
  readonly liquidityPercent: number;
  readonly giggleCharityPercent: number;
  readonly binanceCharityPercent: number;
  /** Who receives the recipient share; absent with none. */
  readonly recipient?: Address;
  /** The least a holder keeps to share the dividend, in whole tokens; absent with no dividend. */
  readonly dividendMinimum?: bigint;
}

/** The token's kind and settings, packed in the template word. */
export interface Template {
  /** The raise token's place in TokenManager2's `_templates`: 0 is the coin. */
  readonly raiseIndex: number;
  readonly antiSniperFee: boolean;
  /** A TaxToken9's tax; absent for a plain token. */
  readonly tax?: TemplateTax;
}

/** What a `createArg` holds. */
export interface CreateArg {
  /** four.meme's id of the create request, which TokenManager2 takes once. */
  readonly requestId: bigint;
  readonly salt: Hex;
  readonly name: string;
  readonly symbol: string;
  readonly totalSupply: bigint;
  readonly saleAmount: bigint;
  readonly template: Template;
  /** What the curve raises before it moves to its pool, in base units of the pair. */
  readonly maxRaising: bigint;
  /** The creator's first buy, in base units of the pair; 0 for none. */
  readonly firstBuy: bigint;
  /** When four.meme signed it, in seconds: TokenManager2 takes it for 90 seconds after. */
  readonly signedAtS: bigint;
}

const creatorPlain = 0n;
const creatorTax9 = 9n;
const antiSniperBit = 86n;
// The bits no recorded answer set: X Mode (16), 17, 84, the agent creator (85), and 87 to 95.
const unknownBits = (1n << 16n) | (1n << 17n) | (1n << 84n) | (1n << 85n) | (0x1ffn << 87n);
// The bits of a tax, 18 to 83, which a plain token leaves at 0 with its recipient (96 to 255).
const taxBits = ((1n << 84n) - 1n) & ~((1n << 18n) - 1n);

const field = (word: bigint, start: bigint, width: bigint): number =>
  Number((word >> start) & ((1n << width) - 1n));

const taxRates: ReadonlySet<number> = new Set([1, 3, 5, 10]);

// The tax a TaxToken9's template writes: rates of 1, 3, 5 or 10% and shares adding up to 100, a
// recipient exactly with its share, and a minimum exactly with the dividend; undefined for any other.
function taxOf(word: bigint): TemplateTax | undefined {
  const shares = {
    recipientPercent: field(word, 48n, 7n),
    dividendPercent: field(word, 55n, 7n),
    burnPercent: field(word, 62n, 7n),
    liquidityPercent: field(word, 69n, 7n),
    giggleCharityPercent: field(word, 18n, 7n),
    binanceCharityPercent: field(word, 25n, 7n),
  };
  const rates = { buyPercent: field(word, 32n, 8n), sellPercent: field(word, 40n, 8n) };
  const sum = Object.values(shares).reduce((total, share) => total + share, 0);
  const recipient = getAddress(`0x${(word >> 96n).toString(16).padStart(40, "0")}`);
  const digit = BigInt(field(word, 80n, 4n));
  const zeros = BigInt(field(word, 76n, 4n));
  const hasRecipient = recipient !== zeroAddress;
  const isPaired =
    hasRecipient === shares.recipientPercent > 0 &&
    digit > 0n === shares.dividendPercent > 0 &&
    (digit > 0n || zeros === 0n);
  const isTaken = taxRates.has(rates.buyPercent) && taxRates.has(rates.sellPercent);
  return isTaken && sum === 100 && isPaired
    ? {
        ...rates,
        ...shares,
        ...(hasRecipient ? { recipient } : {}),
        ...(digit > 0n ? { dividendMinimum: digit * 10n ** zeros } : {}),
      }
    : undefined;
}

/**
 * Reads a template word: the raise token's place, the anti-sniper fee, and a TaxToken9's tax. A
 * creator type other than plain or TaxToken9, a bit no recorded answer set, or a tax that does not
 * add up is undefined.
 */
function templateOf(word: bigint): Template | undefined {
  const creator = (word >> 10n) & 0x3fn;
  const head = {
    raiseIndex: field(word, 0n, 10n),
    antiSniperFee: ((word >> antiSniperBit) & 1n) === 1n,
  };
  if ((word & unknownBits) !== 0n) {
    return undefined;
  }
  if (creator === creatorPlain) {
    return (word & taxBits) === 0n && word >> 96n === 0n ? head : undefined;
  }
  const tax = creator === creatorTax9 ? taxOf(word) : undefined;
  return tax === undefined ? undefined : { ...head, tax };
}

// A dividend minimum as the template packs it: one digit and a count of zeros.
function minimumBits(minimum: bigint | undefined): bigint {
  let digit = minimum ?? 0n;
  let zeros = 0n;
  while (digit >= 10n && digit % 10n === 0n) {
    digit /= 10n;
    zeros += 1n;
  }
  return (digit << 80n) | (zeros << 76n);
}

function taxWordOf(tax: TemplateTax): bigint {
  const parts: readonly (readonly [number, bigint])[] = [
    [tax.giggleCharityPercent, 18n],
    [tax.binanceCharityPercent, 25n],
    [tax.buyPercent, 32n],
    [tax.sellPercent, 40n],
    [tax.recipientPercent, 48n],
    [tax.dividendPercent, 55n],
    [tax.burnPercent, 62n],
    [tax.liquidityPercent, 69n],
  ];
  const packed = parts.reduce(
    (word, [value, at]) => word | (BigInt(value) << at),
    creatorTax9 << 10n,
  );
  return packed | minimumBits(tax.dividendMinimum) | (BigInt(tax.recipient ?? zeroAddress) << 96n);
}

/** The template word of a template, as four.meme's API writes it. */
function templateWordOf(template: Template): bigint {
  const tax = template.tax === undefined ? 0n : taxWordOf(template.tax);
  const sniper = template.antiSniperFee ? 1n << antiSniperBit : 0n;
  return tax | sniper | BigInt(template.raiseIndex);
}

const decodeArgs = (data: Hex) => decodeAbiParameters(createArgLayout, data)[0];

type Decoded = ReturnType<typeof decodeArgs>;

function isReservedEmpty(args: Decoded): boolean {
  const { reserved6, reserved7, reserved11, reserved12, reserved13, reserved15 } = args;
  return [reserved6, reserved7, reserved11, reserved12, reserved13, reserved15].every(
    (word) => word === 0n,
  );
}

function decodedOf(data: Hex): Decoded | undefined {
  try {
    return decodeArgs(data);
  } catch {
    return undefined;
  }
}

/**
 * Reads a `createArg` as four.meme's API signs it, from its bytes alone: undefined for bytes that
 * do not decode, that encode back to other bytes (trailing bytes, odd offsets), that set a word the
 * recorded answers left at 0, or whose template is not one {@link templateOf} reads.
 */
export function createArgOf(data: Hex): CreateArg | undefined {
  const decoded = decodedOf(data);
  const template = decoded === undefined ? undefined : templateOf(decoded.template);
  const isCanonical =
    decoded !== undefined &&
    encodeAbiParameters(createArgLayout, [decoded]).toLowerCase() === data.toLowerCase();
  if (!isCanonical || template === undefined || !isReservedEmpty(decoded)) {
    return undefined;
  }
  return {
    requestId: decoded.requestId,
    salt: decoded.salt,
    name: decoded.name,
    symbol: decoded.symbol,
    totalSupply: decoded.totalSupply,
    saleAmount: decoded.saleAmount,
    template,
    maxRaising: decoded.maxRaising,
    firstBuy: decoded.preSale,
    signedAtS: decoded.signedAt,
  };
}

/** Writes a `createArg` as four.meme's API does, for answers a test constructs. */
export function createArgBytesOf(arg: CreateArg): Hex {
  return encodeAbiParameters(createArgLayout, [
    {
      requestId: arg.requestId,
      salt: arg.salt,
      name: arg.name,
      symbol: arg.symbol,
      totalSupply: arg.totalSupply,
      saleAmount: arg.saleAmount,
      reserved6: 0n,
      reserved7: 0n,
      template: templateWordOf(arg.template),
      maxRaising: arg.maxRaising,
      preSale: arg.firstBuy,
      reserved11: 0n,
      reserved12: 0n,
      reserved13: 0n,
      signedAt: arg.signedAtS,
      reserved15: 0n,
    },
  ]);
}
