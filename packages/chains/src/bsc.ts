import type {
  CeilingCapsDefinition,
  ChainDefinition,
  PoolHookDefinition,
  PriceFeedDefinition,
  RatePriceDefinition,
} from "@binference/chain";
import type { SignInTemplate } from "@binference/chain/sign-in";
import { registryEntryMakers } from "./entries/registry-entry-makers.js";
import { bscLaunchpadContracts } from "./launchpads/bsc-launchpads.js";

// Every address here was read on chain on this day: its code, proxy slots and owner, and a call
// that ties it to its siblings. KyberSwap's contracts were read a day later and OKX's three days
// later; each says so.
const checkedOn = "2026-10-06";

const { createTokens, createContracts } = registryEntryMakers(checkedOn);

// Stablecoins on BSC have 18 decimals, not the 6 they have elsewhere.
const tokens = createTokens({
  "https://www.binance.com/bapi/capital/v1/public/capital/getNetworkCoinAll": [
    ["WBNB", "Wrapped BNB", 18, "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"],
    ["USDT", "Tether USD", 18, "0x55d398326f99059fF775485246999027B3197955"],
    ["USDC", "USD Coin", 18, "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d"],
    ["FDUSD", "First Digital USD", 18, "0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409"],
    ["BTCB", "BTCB Token", 18, "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c"],
    ["ETH", "Ethereum Token", 18, "0x2170Ed0880ac9A755fd29B2688956BD959F933F8"],
    ["Cake", "PancakeSwap Token", 18, "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82"],
  ],
  "https://docs.bsc.lista.org/for-developer/liquid-staking-slisbnb/smart-contract": [
    ["slisBNB", "Staked Lista BNB", 18, "0xB0b84D294e0C75A6abe60171b70edEb2EFd14A1B"],
  ],
});

// USD1, read a few days later, is a proxy under a ProxyAdmin with an owner key. Flap's Portal lists
// it, as it lists USDT, among the quote tokens of its curves (`getQuoteTokenConfiguration`).
const laterTokens = createTokens(
  {
    "https://www.binance.com/bapi/capital/v1/public/capital/getNetworkCoinAll": [
      ["USD1", "World Liberty Financial USD", 18, "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d"],
    ],
  },
  "2026-10-12",
);

// PancakeSwap's Universal Routers take approvals through PancakeSwap's own Permit2, not Uniswap's.
const pancakeswap = createContracts("pancakeswap", {
  "https://developer.pancakeswap.finance/contracts/v2/addresses": {
    "v2-factory": "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73",
    "v2-router": "0x10ED43C718714eb63d5aA57B78B54704E256024E",
  },
  "https://developer.pancakeswap.finance/contracts/v3/addresses": {
    "v3-factory": "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865",
    "v3-pool-deployer": "0x41ff9AA7e16B8B1a8a8dc4f0eFacd93D02d071c9",
    "v3-swap-router": "0x1b81D678ffb9C0263b24A97847620C99d213eB14",
    "v3-quoter-v2": "0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997",
    "v3-position-manager": "0x46A15B0b27311cedF172AB29E4f4766fbE7F4364",
    "mixed-route-quoter-v1": "0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86",
    "smart-router": "0x13f4EA83D0bd40E75C8222255bc855a974568Dd4",
  },
  "https://developer.pancakeswap.finance/contracts/universal-router/addresses": {
    "infinity-universal-router": "0xd9C500DfF816a1Da21A48A732d3498Bf09dc9AEB",
    "v3-universal-router": "0x1A0A18AC4BECDDbd6389559687d1A73d8927E416",
  },
  "https://developer.pancakeswap.finance/contracts/permit2/addresses": {
    permit2: "0x31c2F6fcFf4F8759b3Bd5Bf0e1084A055615c768",
  },
  "https://developer.pancakeswap.finance/contracts/infinity/resources/addresses": {
    "infinity-vault": "0x238a358808379702088667322f80aC48bAd5e6c4",
    "infinity-cl-pool-manager": "0xa0FfB9c1CE1Fe56963B0321B32E7A0302114058b",
    "infinity-bin-pool-manager": "0xC697d2898e0D09264376196696c51D7aBbbAA4a9",
    "infinity-cl-quoter": "0xd0737C9762912dD34c3271197E362Aa736Df0926",
    "infinity-bin-quoter": "0xC631f4B0Fc2Dd68AD45f74B2942628db117dD359",
    "infinity-mixed-quoter": "0x2dCbF7B985c8C5C931818e4E107bAe8aaC8dAB7C",
  },
});

// Neither is a proxy, and each is owned by a single key. The router's WETH() is WBNB, and it calls
// the executor proxy on every route KyberSwap's API builds; the proxy runs only executors it holds
// a role for.
const kyberswap = createContracts(
  "kyberswap",
  {
    "https://docs.kyberswap.com/developer-guide/aggregator-api/contracts": {
      "meta-aggregation-router-v2": "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5",
      "aggregation-executor-proxy": "0x8F10B468b06c6FD214B65F87778827F7D113f996",
    },
  },
  "2026-10-07",
);

// OKX's DEX router and its TokenApprove share an owner key; neither is a proxy. TokenApprove
// obeys only OKX's TokenApproveProxy, which lists this router among the callers it serves.
const okx = createContracts(
  "okx",
  {
    "https://web3.okx.com/onchainos/dev-docs/trade/dex-smart-contract": {
      "dex-router": "0x5994814f2C4040b863A0125A45DE152a8c2A4DEc",
      "token-approve": "0x2c34A2Fb1d0b4f55de51E1d0bDEfaDDce6b7cDD6",
    },
  },
  "2026-10-09",
);

const lista = createContracts("lista", {
  "https://docs.bsc.lista.org/for-developer/liquid-staking-slisbnb/smart-contract": {
    "stake-manager": "0x1adB950d8bB3dA4bE104211D5AB038628e477fE6",
  },
});

const stakehub = createContracts("stakehub", {
  "https://github.com/bnb-chain/bsc-genesis-contract/blob/master/contracts/System.sol": {
    "stake-hub": "0x0000000000000000000000000000000000002002",
    "gov-token": "0x0000000000000000000000000000000000002005",
  },
});

// Across's periphery takes approvals through Uniswap's Permit2, not PancakeSwap's.
const across = createContracts("across", {
  "https://github.com/across-protocol/contracts/blob/master/broadcast/deployed-addresses.json": {
    "spoke-pool": "0x4e8E101924eDE233C13e2D8622DC8aED2872d505",
    "spoke-pool-periphery": "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4",
    "multicall-handler": "0x0F7Ae28dE1C8532170AD4ee566B5801485c13a0E",
  },
  "https://docs.uniswap.org/contracts/v4/deployments": {
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  },
});

const relay = createContracts("relay", {
  "https://api.relay.link/chains": {
    receiver: "0xa5F565650890fBA1824Ee0F21EbBbF660a179934",
    "erc20-router": "0xb92fe925DC43a0ECdE6c8b1a2709c170Ec4fFf4f",
    "approval-proxy": "0xCcC88a9d1B4ED6b0EABA998850414b24f1c315bE",
  },
  "https://docs.relay.link/references/protocol/addresses": {
    depository: "0x4cD00E387622C35bDDB9b4c962C136462338BC31",
  },
});

// Feed proxies only: the aggregator behind a proxy can change without a new address.
const chainlink = createContracts("chainlink", {
  "https://docs.chain.link/data-feeds/price-feeds/addresses?network=bnb-chain": {
    "bnb-usd": "0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE",
    "usdt-usd": "0xB97Ad0E74fa7d920791E90258A6E2085088b4320",
    "usdc-usd": "0x51597f405303C4377E36123cBc172b13269EA163",
    "fdusd-usd": "0x390180e80058A8499930F0c13963AD3E0d86Bfc9",
    "btc-usd": "0x264990fbd0A4796A3E3d8E37C4d5F87a3aCa5Ebf",
    "eth-usd": "0x9ef1B8c0E4F7dc8bF5719Ea496883DC6401d5b2e",
  },
});

// A `custom` feed of slisBNB's rate in BNB, 18 decimals, which reads Lista's stake manager once a
// day: it answered 1.039342452779596239 at block 131,234,982, as the manager did.
const chainlinkRates = createContracts(
  "chainlink",
  {
    "https://docs.chain.link/data-feeds/price-feeds/addresses?network=bnb-chain": {
      "slisbnb-bnb-exchange-rate": "0xea93C82fa07773ed645d8A79eE27041eb867f221",
    },
  },
  "2026-11-02",
);

const erc8004 = createContracts("erc8004", {
  "https://github.com/erc-8004/erc-8004-contracts": {
    "identity-registry": "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  },
});

// The contract the registry's proxy ran when the plugin was tested on a fork, read from the
// proxy's EIP-1967 implementation slot at block 131447490: another one stops new registrations
// (decision 0335). No call goes to it.
const erc8004Implementation = createContracts(
  "erc8004",
  {
    "https://bscscan.com/address/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432#code": {
      "identity-registry-implementation": "0x7274e874CA62410a93Bd8bf61c69d8045E399c02",
    },
  },
  "2026-11-03",
);

// Only the registry and the `.bnb` base registrar are fixed: each name's resolver is read from the
// registry at the time of use, and the registrar answers when a name's registration ends.
const spaceid = createContracts("spaceid", {
  "https://www.npmjs.com/package/@web3-name-sdk/core": {
    registry: "0x08CEd32a7f3eeC915Ba84415e9C07a7286977956",
    "base-registrar": "0xE3b1D32e43Ce8d658368e2CBFF95D57Ef39Be8a6",
  },
});

// Read only: one call through it reads an account's coin and token balances. Read on chain a few
// days after the others.
const multicall3 = createContracts(
  "multicall3",
  {
    "https://www.multicall3.com/deployments": {
      multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
    },
  },
  "2026-10-10",
);

const rpcDocs = "https://docs.bnbchain.org/bnb-smart-chain/developers/json_rpc/json-rpc-endpoint/";
const explorerDocs = "https://docs.bnbchain.org/bnb-smart-chain/developers/quick-guide/";

/** BNB Smart Chain mainnet: its tokens, venue contracts, public RPCs, private relays and explorers. */
export const bsc: ChainDefinition = {
  id: "eip155:56",
  key: "bsc",
  name: "BNB Smart Chain",
  family: "evm",
  nativeAsset: {
    assetNamespace: "slip44",
    assetReference: "714",
    symbol: "BNB",
    name: "BNB",
    decimals: 18,
  },
  blockTimeMs: 450,
  finality: { kind: "finalized_tag" },
  // BNB Chain disables eth_getLogs on these endpoints and allows 10,000 requests in 5 minutes.
  rpcs: [
    { name: "bnbchain-dataseed", url: "https://bsc-dataseed.bnbchain.org", source: rpcDocs },
    {
      name: "bnbchain-dataseed-public",
      url: "https://bsc-dataseed-public.bnbchain.org",
      source: rpcDocs,
    },
  ],
  // BNB Chain's docs send log readers to the third-party endpoints Chainlist lists. 48 Club's
  // public node answers `eth_getLogs` under 80 requests in 5 s and 720 a minute (its
  // X-Ratelimit headers, read 2026-10-19); a 429 is its documented answer past them.
  logRpcs: [
    {
      name: "club48-public",
      url: "https://rpc-bsc.48.club",
      source: "https://chainlist.org/chain/56",
    },
  ],
  // Keyless relays only: bloXroute's private send needs an account.
  relays: [
    { name: "club48", url: "https://rpc.48.club", source: "https://docs.48.club/privacy-rpc" },
    {
      name: "blockrazor",
      url: "https://bsc.blockrazor.xyz/fullprivacy",
      source: "https://docs.blockrazor.io/transaction-submission/rpc/bsc/eth_sendrawtransaction",
    },
    {
      name: "pancakeswap-mev-guard",
      url: "https://bscrpc.pancakeswap.finance",
      source: "https://docs.pancakeswap.finance/trading-tools/pancakeswap-mev-guard",
    },
  ],
  explorers: [
    {
      name: "bscscan",
      url: "https://bscscan.com",
      txUrl: "https://bscscan.com/tx/{hash}",
      addressUrl: "https://bscscan.com/address/{address}",
      source: explorerDocs,
    },
    {
      name: "bsctrace",
      url: "https://bsctrace.com",
      txUrl: "https://bsctrace.com/tx/{hash}",
      addressUrl: "https://bsctrace.com/address/{address}",
      source: explorerDocs,
    },
  ],
  tokens: [...tokens, ...laterTokens],
  contracts: [
    ...pancakeswap,
    ...kyberswap,
    ...okx,
    ...bscLaunchpadContracts,
    ...lista,
    ...stakehub,
    ...across,
    ...relay,
    ...chainlink,
    ...chainlinkRates,
    ...erc8004,
    ...erc8004Implementation,
    ...spaceid,
    ...multicall3,
  ],
};

/**
 * What a wallet's ceiling caps on BSC per rolling 24 hours (decision 0149): the BNB its
 * transactions send, and its approvals of WBNB, the two main stablecoins and ETH, which a bridge
 * deposit takes (decision 0305). BNB and WBNB count at a floor of $100, well below BNB's price in
 * every year since 2021; each stablecoin at $1; ETH at $1,000, below its price in every year since
 * 2021. ETH comes last, so the caps of a ceiling made before it keep their places.
 */
export const bscCeilingCaps: CeilingCapsDefinition = {
  nativeFloorUsd: 100_000_000n,
  tokens: [
    { symbol: "WBNB", floorUsd: 100_000_000n },
    { symbol: "USDT", floorUsd: 1_000_000n },
    { symbol: "USDC", floorUsd: 1_000_000n },
    { symbol: "ETH", floorUsd: 1_000_000_000n },
  ],
};

/**
 * The pool hooks a route on BSC may pass through: the PancakeSwap Infinity hooks of Genius.fun's
 * graduated pools, one per stack. Each keeps 2% of the unspecified side of every swap
 * (`hookFeeBps()`, read on 2026-10-14), a share each pool fixes when it is made. A route through a
 * hooked pool whose hook is not here is dropped.
 */
export const bscPoolHooks: readonly PoolHookDefinition[] = [
  { venue: "geniusfun", contract: "hook-m4-2", feeBps: 200, maker: "Genius.fun" },
  { venue: "geniusfun", contract: "hook-m4-1", feeBps: 200, maker: "Genius.fun" },
];

/**
 * The launchpads on BSC whose create call runs a launch's first buy inside it, before any other
 * trade can reach the new curve, with no minimum (decision 0270): Flap's Portal `newTokenV6`, read
 * on 2026-10-20, and four.meme's TokenManager2 `createToken`, run on a fork on 2026-11-28. Only
 * these may launch with a first buy that carries no minimum.
 */
export const bscUnboundFirstBuys: readonly string[] = ["flap", "fourmeme"];

/**
 * The sign-ins of the launchpads on BSC whose API needs the launch wallet to log in before it
 * uploads (decision 0477): four.meme's `You are sign in Meme {nonce}`, from its create guide, read
 * on 2026-11-28. Its API gave a nonce of six decimal digits to each of 15 fresh addresses that
 * day, the same one again for the same address.
 */
export const bscLaunchSignIns: readonly SignInTemplate[] = [
  {
    venue: "fourmeme",
    prefix: "You are sign in Meme ",
    nonceCharacters: "0123456789",
    nonceMostBytes: 6,
  },
];

/**
 * BSC's standard Chainlink USD feeds, 8 decimals each, with the heartbeat Chainlink publishes.
 * Each names its proxy among the `chainlink` contracts of {@link bsc}. WBNB's `deposit` and
 * `withdraw` swap BNB for it one for one, so the BNB feed prices it too.
 */
export const bscPriceFeeds: readonly PriceFeedDefinition[] = [
  {
    contract: "bnb-usd",
    symbol: "BNB",
    decimals: 8,
    heartbeatSeconds: 27,
    isStablecoin: false,
    wrappers: ["WBNB"],
  },
  { contract: "usdt-usd", symbol: "USDT", decimals: 8, heartbeatSeconds: 900, isStablecoin: true },
  { contract: "usdc-usd", symbol: "USDC", decimals: 8, heartbeatSeconds: 900, isStablecoin: true },
  {
    contract: "fdusd-usd",
    symbol: "FDUSD",
    decimals: 8,
    heartbeatSeconds: 86_400,
    isStablecoin: true,
  },
  { contract: "btc-usd", symbol: "BTC", decimals: 8, heartbeatSeconds: 60, isStablecoin: false },
  { contract: "eth-usd", symbol: "ETH", decimals: 8, heartbeatSeconds: 60, isStablecoin: false },
];

/**
 * BSC's tokens priced at BNB's price times their own contract's rate (decision 0328). slisBNB
 * redeems through Lista's stake manager, whose `convertSnBnbToBnb` answers the BNB a slisBNB
 * amount is worth, both in 18 decimals: 1.0393 BNB for one slisBNB at block 131,229,177
 * (2026-11-02). The rate starts at 1 and grows only with staking rewards, so a rate under 1 or
 * over 1.2 is no price. Chainlink's slisBNB / BNB exchange rate feed, updated at least daily,
 * guards it: the two may differ by at most 1%.
 */
export const bscRatePrices: readonly RatePriceDefinition[] = [
  {
    symbol: "slisBNB",
    venue: "lista",
    contract: "stake-manager",
    convertFunction: "convertSnBnbToBnb",
    minRateBps: 10_000,
    maxRateBps: 12_000,
    checkFeed: {
      contract: "slisbnb-bnb-exchange-rate",
      decimals: 18,
      heartbeatSeconds: 86_400,
      maxGapBps: 100,
    },
  },
];
