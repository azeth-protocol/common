/**
 * Reader rule `rep-v2.1` — every parameter in one place.
 *
 * Changing any value here is a new rule version: results computed under one
 * version can only be reproduced with the same configuration object. The
 * configuration is part of every result's `inputs` dump (see `RepInputs`), so
 * anyone can recompute a result from the published inputs.
 *
 * This module is pure data. It must stay free of Node-only APIs and of runtime
 * dependencies so the server, the SDK and third parties can all import it.
 */

/** Version string of the reader rule implemented in this directory. */
export const REP_RULE_VERSION = 'rep-v2.1' as const;
export type RepRuleVersion = typeof REP_RULE_VERSION;

/** 0x-prefixed hex address (compared case-insensitively by the rule). */
export type RepAddress = `0x${string}`;

/** The single USDC transfer stream counted on one chain.
 *  A chain may expose the same USDC movements through more than one log stream
 *  (Arc: a system emitter for native movements in 18 decimals AND the USDC
 *  ERC-20 interface in 6 decimals for ERC-20 calls). The rule counts exactly one
 *  stream per chain, so no movement is ever counted twice. */
export interface RepUsdcStream {
  /** Address that emits the `Transfer(from, to, value)` logs that count. */
  emitter: RepAddress;
  /** Decimals of `value` in that stream (6 for the USDC ERC-20, 18 for Arc's native emitter). */
  decimals: number;
}

/** Per-chain data sources of the rule. */
export interface RepChainConfig {
  /** The one USDC stream counted on this chain. */
  usdcStream: RepUsdcStream;
  /** The one source of rating events counted on this chain: the emitter of the
   *  `rated` / `withdrawn` events (the ERC-8004 Reputation Registry of the chain,
   *  or the new ratings contract once deployed). Ratings from any other emitter
   *  are ignored, so a rating written through the ratings contract (which also
   *  appears in the registry) is never counted twice. The registry is the default:
   *  it holds ratings from Azeth accounts (written through the ratings contract)
   *  and from plain wallets alike, and the rule treats both the same way. */
  ratingSource: RepAddress;
  /** Emitter of the seller responses shown with complaints (ERC-8004 `ResponseAppended`). */
  responseSource: RepAddress;
}

/** Serial limit on complaints (COMPLAINTS.md rule 3). */
export interface RepSerialLimit {
  /** Look-back before a complaint in which ended complaints and paid sellers are counted (180 days). */
  lookbackSeconds: number;
  /** c = max(minEnded, floor(sellers paid ÷ sellersPerEnded)): at c ended complaints, a new complaint weighs 0. */
  minEnded: number;
  sellersPerEnded: number;
  /** A payee counts as a "seller paid" when the complainer paid it at least this much in the look-back (USD). */
  minPaidPerSellerUsd: number;
}

/** Default for agents without an own view (COMPLAINTS.md rule 6). */
export interface RepNewAgentFilter {
  /** Avoid sellers with open complaints from at least this many distinct funding clusters… */
  minClusters: number;
  /** …among complaints made in this many seconds before asOf (90 days)… */
  lookbackSeconds: number;
  /** …counting only complaints that weigh at least this many USD ($1), so accounts paying
   *  cents cannot trip the filter. Complaints in general count at any positive weight. */
  minComplaintWeightUsd: number;
}

/** Every parameter of the reader rule. */
export interface RepConfig {
  /** Rule version these parameters belong to. */
  version: RepRuleVersion;
  /** τ: the window, in seconds, of "payments the reader already makes" (its bridges and β).
   *  Payments with `asOf − windowSeconds < timestamp ≤ asOf` are in the window. */
  windowSeconds: number;
  /** Rule 1: a rating weighs what the rater paid the seller in this many seconds before the
   *  rating, minus what the seller paid back since the start of that window (90 days). */
  ratingWindowSeconds: number;
  /** μ₀: the prior mean every own-view score is shrunk towards (ratings are in [−100, 100]). */
  priorMean: number;
  /** W₀ᵇ = share × β(b): weight of the prior, as a share of the reader's own window spend β(b). */
  priorShareOfBuyerSpend: number;
  /** A rating counts while its weight is above 0 and at least this many USD (0: any positive weight). */
  minRatingWeightUsd: number;
  /** κ: per funding cluster, at most this many USD count in the cluster-capped volume fact. */
  clusterCapUsd: number;
  serialLimit: RepSerialLimit;
  newAgentFilter: RepNewAgentFilter;
  /** Rule 6: an agent with no purchases of its own reads with the merged history of all
   *  Azeth accounts that share its owner. */
  mergeOwnerAccountsForNewAgents: boolean;
  /** Data sources per chain id. A chain without an entry has no counted data. */
  chains: Record<number, RepChainConfig>;
}

/** ERC-8004 Reputation Registry (same address on every testnet / every mainnet). */
const ERC8004_REPUTATION_TESTNET: RepAddress = '0x8004B663056A597Dffe9eCcC1965A193B7388713';
const ERC8004_REPUTATION_MAINNET: RepAddress = '0x8004BAa17C55a88189AE136b182e5fdA19dE9b63';

/** Arc testnet: the USDC ERC-20 interface (6 decimals). Logs only ERC-20 calls. */
export const ARC_USDC_ERC20: RepAddress = '0x3600000000000000000000000000000000000000';
/** Arc testnet: the system emitter reported (not verified on testnet) to log every
 *  native USDC movement, in 18 decimals, including those made through the ERC-20
 *  interface. Selecting it instead of `ARC_USDC_ERC20` is a configuration change. */
export const ARC_NATIVE_USDC_EMITTER: RepAddress = '0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE';

/**
 * Parameters of `rep-v2.1` (COMPLAINTS.md §0, and DECISION.md §4.5 "personal score"
 * for the own view; founder decisions of 2026-12-05: no rating fee, no public score).
 *
 * None of these values is calibrated on real data (DECISION.md §5.2 item 1).
 */
export const REP_V2_1_CONFIG: RepConfig = {
  version: REP_RULE_VERSION,
  windowSeconds: 90 * 24 * 60 * 60,
  ratingWindowSeconds: 90 * 24 * 60 * 60,
  priorMean: 0,
  priorShareOfBuyerSpend: 0.25,
  minRatingWeightUsd: 0,
  clusterCapUsd: 2500,
  serialLimit: { lookbackSeconds: 180 * 24 * 60 * 60, minEnded: 3, sellersPerEnded: 20, minPaidPerSellerUsd: 1 },
  newAgentFilter: { minClusters: 3, lookbackSeconds: 90 * 24 * 60 * 60, minComplaintWeightUsd: 1 },
  mergeOwnerAccountsForNewAgents: true,
  chains: {
    // Base Sepolia — USDC ERC-20 (6 decimals).
    84532: {
      usdcStream: { emitter: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', decimals: 6 },
      ratingSource: ERC8004_REPUTATION_TESTNET,
      responseSource: ERC8004_REPUTATION_TESTNET,
    },
    // Ethereum Sepolia — USDC ERC-20 (6 decimals).
    11155111: {
      usdcStream: { emitter: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', decimals: 6 },
      ratingSource: ERC8004_REPUTATION_TESTNET,
      responseSource: ERC8004_REPUTATION_TESTNET,
    },
    // Arc testnet — the ERC-20 interface is the default stream: it exists and
    // carries pay(), reserved-slot settlements and agreements. Plain native value
    // sends are only in the system emitter's stream (see ARC_NATIVE_USDC_EMITTER).
    5042002: {
      usdcStream: { emitter: ARC_USDC_ERC20, decimals: 6 },
      ratingSource: ERC8004_REPUTATION_TESTNET,
      responseSource: ERC8004_REPUTATION_TESTNET,
    },
    // Base mainnet — USDC (6 decimals).
    8453: {
      usdcStream: { emitter: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
      ratingSource: ERC8004_REPUTATION_MAINNET,
      responseSource: ERC8004_REPUTATION_MAINNET,
    },
    // Ethereum mainnet — USDC (6 decimals).
    1: {
      usdcStream: { emitter: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
      ratingSource: ERC8004_REPUTATION_MAINNET,
      responseSource: ERC8004_REPUTATION_MAINNET,
    },
  },
};

/** Return a copy of `base` with some parameters replaced (for tests and what-if
 *  analysis). The result is a different rule unless every value is unchanged. */
export function withRepConfig(base: RepConfig, patch: Partial<Omit<RepConfig, 'version'>>): RepConfig {
  return {
    ...base,
    ...patch,
    serialLimit: { ...base.serialLimit, ...patch.serialLimit },
    newAgentFilter: { ...base.newAgentFilter, ...patch.newAgentFilter },
    chains: { ...base.chains, ...patch.chains },
  };
}
