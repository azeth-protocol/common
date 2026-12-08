/**
 * Inputs and outputs of reader rule `rep-v2.1`. Everything here is public chain
 * data plus two published lists; nothing is private to Azeth.
 */
import type { RepAddress, RepConfig, RepRuleVersion } from './config.js';

/** Position of a log on its chain: (blockNumber, logIndex). Total order. */
export interface RepLogPosition {
  blockNumber: bigint;
  logIndex: number;
}

/** One `Transfer(from, to, value)` log of a USDC stream. */
export interface RepTransfer extends RepLogPosition {
  chainId: number;
  /** Address that emitted the log. Only the chain's configured stream counts. */
  emitter: RepAddress;
  txHash: `0x${string}`;
  /** Unix seconds of the block. */
  timestamp: number;
  from: RepAddress;
  to: RepAddress;
  /** Raw value in the emitter's decimals. */
  value: bigint;
}

/** A rating event: a rating given (`rated`) or withdrawn (`withdrawn`).
 *  From the ERC-8004 Reputation Registry (`NewFeedback` / `FeedbackRevoked`) or
 *  from the ratings contract (`Rated` / `Withdrawn`), whichever the chain's
 *  configuration names as its rating source. */
export interface RepRatingEvent extends RepLogPosition {
  chainId: number;
  /** Address that emitted the event. Only the chain's configured rating source counts. */
  source: RepAddress;
  kind: 'rated' | 'withdrawn';
  rater: RepAddress;
  agentId: bigint;
  /** Signed raw value (int128); 0 for `withdrawn`. */
  value: bigint;
  /** Decimals of `value` (0–18); 0 for `withdrawn`. */
  valueDecimals: number;
  /** The registry feedback index this event created or withdrew. */
  feedbackIndex: bigint;
  timestamp: number;
  txHash: `0x${string}`;
  /** Display only (registry `NewFeedback`): the complaint's text lives at `feedbackURI`. */
  tag1?: string;
  tag2?: string;
  endpoint?: string;
  feedbackURI?: string;
  feedbackHash?: `0x${string}`;
}

/** A response appended to a rating — ERC-8004 `ResponseAppended` (display only). */
export interface RepResponseEvent extends RepLogPosition {
  chainId: number;
  source: RepAddress;
  agentId: bigint;
  /** The rater whose rating is answered. */
  client: RepAddress;
  feedbackIndex: bigint;
  responder: RepAddress;
  responseURI: string;
  responseHash: `0x${string}`;
  timestamp: number;
  txHash: `0x${string}`;
}

/** The agent's `agentWallet` was set (`wallet`) or cleared (`null`) — ERC-8004 `MetadataSet("agentWallet")`. */
export interface RepAgentWalletEvent extends RepLogPosition {
  chainId: number;
  agentId: bigint;
  wallet: RepAddress | null;
  timestamp: number;
}

/** The agent's identity token was minted or transferred to `owner` — ERC-721 `Transfer` of the Identity Registry. */
export interface RepAgentOwnerEvent extends RepLogPosition {
  chainId: number;
  agentId: bigint;
  owner: RepAddress;
  timestamp: number;
}

/** An Azeth smart account and its owner EOA — `AzethFactory.AccountCreated`. */
export interface RepAccount {
  chainId: number;
  account: RepAddress;
  owner: RepAddress;
  /** The ERC-8004 agent id the factory registered for the account, if any. */
  agentId: bigint | null;
}

/** Published lists the rule takes as data. Both must be public for a result to be recomputable. */
export interface RepLists {
  /** Services run by the operator (Azeth and the founder's entities). Never used as
   *  bridges in anyone's own view. Matched by payee address or by agent id. */
  operatorServices: { addresses: RepAddress[]; agentIds: bigint[] };
  /** Infrastructure (EntryPoint, paymasters, relays, bridges, exchange hot wallets):
   *  ignored as funders and never used as bridges. */
  infrastructure: RepAddress[];
}

/** Everything a result is computed from. Publishing this object (and the rule
 *  version + configuration) lets anyone recompute the result. */
export interface RepInputs {
  ruleVersion: RepRuleVersion;
  chainId: number;
  /** Evaluation time (unix seconds). Data after `asOf` is ignored; the window ends here. */
  asOf: number;
  transfers: RepTransfer[];
  ratings: RepRatingEvent[];
  responses: RepResponseEvent[];
  agentWallets: RepAgentWalletEvent[];
  agentOwners: RepAgentOwnerEvent[];
  accounts: RepAccount[];
  lists: RepLists;
}

/** One bridge (a seller the reader already pays) and the flow it carried. */
export interface RepBridge {
  /** Payee address the reader paid in the window. */
  bridge: RepAddress;
  /** What the reader paid it in the window (USD). */
  readerSpendUsd: number;
  /** λ_p: share of the raters' overlap at this bridge that counts (≤ 1, the per-seller cap). */
  lambda: number;
  /** Weight this bridge carried into the score, after every cap (USD). */
  carriedUsd: number;
}

/** One rater's contribution to a reader's own view. */
export interface RepOwnViewRater {
  rater: RepAddress;
  /** Rating in [−100, 100]. */
  value: number;
  /** 'own' is the reader's own rating; 'bridged' came through the reader's sellers. */
  kind: 'own' | 'bridged';
  /** ω_r (USD). */
  weightUsd: number;
  /** Cap on ω_r: the rating's weight (rule 1) for praise, the complaint rule's weight for complaints (USD). */
  capUsd: number;
  /** Weight per bridge, after every cap (USD); empty for 'own'. */
  via: Array<{ bridge: RepAddress; weightUsd: number }>;
}

/** The reader's own view of one seller. */
export interface RepOwnView {
  /** 'cold-start': the reader (and, for a new agent, its owner's other accounts) paid nobody
   *  countable in the window; there is no own view. */
  status: 'scored' | 'cold-start';
  /** The accounts whose history the view uses: the reader alone, or — for a new agent with no
   *  purchases of its own — every Azeth account of the same owner (COMPLAINTS.md rule 6). */
  readers: RepAddress[];
  /** S_b(a) in [−100, 100]; null at cold start. */
  score: number | null;
  /** True when at least one rating reached the reader (own or bridged). */
  hasPath: boolean;
  /** β(b): the reader's window spend at countable payees (USD). */
  readerSpendUsd: number;
  /** W₀ᵇ (USD). */
  priorWeightUsd: number;
  /** Σω (USD). */
  ratingWeightUsd: number;
  raters: RepOwnViewRater[];
  /** The reader's sellers that carried flow (carriedUsd > 0), largest first. */
  bridges: RepBridge[];
}

/** State of one complaint under the complaint rule.
 *  - 'open': counts, with weight > 0.
 *  - 'resolved-refund': the seller paid back everything the window counted (weight 0, stays visible).
 *  - 'withdrawn': the customer withdrew it.
 *  - 'turned-non-negative': the customer replaced it with a rating ≥ 0.
 *  - 'serial-limit': the account already had too many ended complaints (weight 0, stays visible).
 *  - 'unpaid': nothing (or less than the minimum) was paid in the window before it; it never counted. */
export type RepComplaintStatus = 'open' | 'resolved-refund' | 'withdrawn' | 'turned-non-negative' | 'serial-limit' | 'unpaid';

/** A seller's response to a rating (display only). */
export interface RepResponse {
  responder: RepAddress;
  responseURI: string;
  responseHash: `0x${string}`;
  at: number;
}

/** One complaint (a negative rating) about a seller: the latest complaint of one customer. */
export interface RepComplaint {
  rater: RepAddress;
  /** The complaint's value in [−100, 0). */
  value: number;
  status: RepComplaintStatus;
  /** Weight in USD; 0 unless `status === 'open'`. */
  weightUsd: number;
  /** Paid to the seller in the window before the complaint (USD). */
  paidUsd: number;
  /** Paid back by the seller since the start of that window (USD). */
  refundedUsd: number;
  /** Funding cluster of the complainer. */
  cluster: string;
  ratedAt: number;
  /** When it stopped counting (refund, withdrawal, change of rating), if it did. */
  endedAt: number | null;
  feedbackIndex: bigint;
  /** Where the complaint's text lives (registry `feedbackURI`), and its tags. */
  feedbackURI: string | null;
  tag1: string | null;
  tag2: string | null;
  responses: RepResponse[];
}

/** Complaints about a seller: public, shown separately, never folded into a score. */
export interface RepComplaints {
  /** Identifier of the complaint rule that produced this list. */
  ruleId: string;
  label: string;
  open: { count: number; clusters: number; weightUsd: number };
  resolved: { count: number; byRefund: number; byWithdrawal: number; byChangedRating: number };
  /** Complaints that never counted: serial limit, or nothing paid in the window. */
  notCounted: { serialLimit: number; unpaid: number };
  /** True when open complaints of at least `newAgentFilter.minComplaintWeightUsd`, made in the
   *  new-agent look-back, come from at least `newAgentFilter.minClusters` distinct funding
   *  clusters: the default for agents with no own view is to avoid this seller. */
  avoidForNewAgents: boolean;
  items: RepComplaint[];
}

/** Raw activity of a seller. Unverified: may include the seller's own wallets. Never a score. */
export interface RepPublicFacts {
  label: string;
  /** ERC-8004 registration of the agent (first identity-token event; unix seconds). A fact. */
  registeredAt: number | null;
  /** Earliest of identity registration and first payment received (unix seconds). */
  firstSeenAt: number | null;
  ageDays: number | null;
  /** Gross USDC received from customers, all time and in the window (USD). */
  volumeAllTimeUsd: number;
  volumeWindowUsd: number;
  /** Customers whose net payment is at least the counted threshold. */
  payingCustomers: number;
  /** The same customers grouped by funding cluster (same owner EOA or same principal funder). */
  customerClusters: number;
  /** Σ over clusters of min(cluster's net paid, κ) (USD). */
  volumeClusterCappedUsd: number;
  /** Refunds to customers ÷ what customers paid (each customer's refund capped at what it paid); null without volume. */
  refundRate: number | null;
}

/** Everything the rule says about one seller for one reader. */
export interface RepSellerReport {
  ruleVersion: RepRuleVersion;
  chainId: number;
  asOf: number;
  agentId: bigint;
  /** The reader (null for an anonymous query). */
  buyer: RepAddress | null;
  /** The reader's own view (null for an anonymous query). */
  ownView: RepOwnView | null;
  complaints: RepComplaints;
  publicFacts: RepPublicFacts;
}

/** A ranked list of sellers for one reader. */
export interface RepRanking {
  ruleVersion: RepRuleVersion;
  /** 'own-view': ranked by S_b. 'complaints-only': the reader has no own view, so sellers keep
   *  their given order except that sellers to avoid for new agents move to the end. */
  mode: 'own-view' | 'complaints-only';
  reports: RepSellerReport[];
}

/** Configuration and inputs that reproduce a result. */
export interface RepRecomputeBundle {
  config: RepConfig;
  complaintRuleId: string;
  inputs: RepInputs;
}
