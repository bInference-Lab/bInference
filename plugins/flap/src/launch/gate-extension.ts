import {
  type Address,
  decodeAbiParameters,
  encodeAbiParameters,
  type Hex,
  keccak256,
  pad,
  toHex,
} from "viem";

// Flap's extension encoding ("Build an Indexer", "Extension encoding", read 2026-11-28): a launch
// carries its extensions as an array under `flap.extensions.v1`, each with its own id; the Agent ID
// gate's id is `flap.extension.nft_gated.v1` and its payload the collection's address. Flap's own
// site launches gated tokens in this form (read on BNB Smart Chain on 2026-11-30).
const arrayId: Hex = keccak256(toHex("flap.extensions.v1"));
const gateId: Hex = keccak256(toHex("flap.extension.nft_gated.v1"));
const noId: Hex = pad("0x", { size: 32 });

const arrayParameters = [
  {
    type: "tuple[]",
    components: [
      { name: "extensionId", type: "bytes32" },
      { name: "extensionData", type: "bytes" },
    ],
  },
] as const;
const addressParameters = [{ type: "address" }] as const;

/** A create call's extension fields. */
export interface LaunchExtension {
  readonly extensionID: Hex;
  readonly extensionData: Hex;
}

/** The extension fields of a launch gated by `collection`, or of one with no extension. */
export function gateExtensionOf(collection: Address | undefined): LaunchExtension {
  if (collection === undefined) {
    return { extensionID: noId, extensionData: "0x" };
  }
  const payload = encodeAbiParameters(addressParameters, [collection]);
  const entries = [{ extensionId: gateId, extensionData: payload }];
  return { extensionID: arrayId, extensionData: encodeAbiParameters(arrayParameters, [entries]) };
}

/**
 * The collection a create call's extension fields gate it by: undefined for no extension, `other`
 * for any extension {@link gateExtensionOf} does not write. Only the bytes it writes for that
 * collection read back as it.
 */
export function gateOfExtension(extension: LaunchExtension): Address | undefined | "other" {
  const { extensionID, extensionData } = extension;
  if (extensionID === noId && extensionData === "0x") {
    return undefined;
  }
  try {
    const [entries] = decodeAbiParameters(arrayParameters, extensionData);
    const [entry, ...rest] = entries;
    if (entry === undefined || rest.length > 0 || entry.extensionId !== gateId) {
      return "other";
    }
    const [collection] = decodeAbiParameters(addressParameters, entry.extensionData);
    const written = gateExtensionOf(collection);
    const isOurs =
      written.extensionID === extensionID && written.extensionData === extensionData.toLowerCase();
    return isOurs ? collection : "other";
  } catch {
    return "other";
  }
}
