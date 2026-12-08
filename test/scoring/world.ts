/** Test fixture builder for reader rule rep-v2.1: a tiny chain of public events. */
import {
  REP_V2_1_CONFIG,
  withRepConfig,
  type RepAddress,
  type RepConfig,
  type RepInputs,
  type RepRatingEvent,
  type RepTransfer,
} from '../../src/index.js';

export const CHAIN = 84532;
export const USDC: RepAddress = REP_V2_1_CONFIG.chains[CHAIN]!.usdcStream.emitter;
export const SOURCE: RepAddress = REP_V2_1_CONFIG.chains[CHAIN]!.ratingSource;
export const DAY = 86400;
export const AS_OF = 2_000_000_000;

/** Deterministic address from a label. */
export function A(label: string | number): RepAddress {
  const s = typeof label === 'number' ? label.toString(16) : Buffer.from(label).toString('hex');
  return ('0x' + s.padStart(40, '0').slice(-40)) as RepAddress;
}

/** Parse a decimal string (dollars) into an 18-decimal bigint exactly (truncating past 18 places). */
export function dollarsToWad(d: string): bigint {
  // Python repr uses scientific notation only for very small or very large values.
  if (/e/i.test(d)) return BigInt(Math.round(Number(d) * 1e12)) * 10n ** 6n;
  const neg = d.startsWith('-');
  const [i, f = ''] = (neg ? d.slice(1) : d).split('.');
  const wad = BigInt(i!) * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18));
  return neg ? -wad : wad;
}

export class World {
  transfers: RepTransfer[] = [];
  ratings: RepRatingEvent[] = [];
  responses: RepInputs['responses'] = [];
  agentWallets: RepInputs['agentWallets'] = [];
  agentOwners: RepInputs['agentOwners'] = [];
  accounts: RepInputs['accounts'] = [];
  lists: RepInputs['lists'] = { operatorServices: { addresses: [], agentIds: [] }, infrastructure: [] };
  private block = 1n;
  private tx = 0;
  constructor(readonly chainId = CHAIN, readonly emitter: RepAddress = USDC, readonly decimals = 6) {}

  private next(): { blockNumber: bigint; logIndex: number; txHash: `0x${string}` } {
    this.block += 1n;
    this.tx += 1;
    return { blockNumber: this.block, logIndex: 0, txHash: `0x${this.tx.toString(16).padStart(64, '0')}` };
  }

  /** A USDC transfer of `usd` dollars (or of raw `value`). */
  pay(from: RepAddress, to: RepAddress, usd: number | string, opts: { ts?: number; emitter?: RepAddress; decimals?: number } = {}): RepTransfer {
    const decimals = opts.decimals ?? this.decimals;
    const wad = typeof usd === 'string' ? dollarsToWad(usd) : BigInt(Math.round(usd * 1e6)) * 10n ** 12n;
    const value = decimals >= 18 ? wad * 10n ** BigInt(decimals - 18) : wad / 10n ** BigInt(18 - decimals);
    const t: RepTransfer = { chainId: this.chainId, emitter: opts.emitter ?? this.emitter, timestamp: opts.ts ?? AS_OF - 1000, from, to, value, ...this.next() };
    this.transfers.push(t);
    return t;
  }

  /** A transfer of an exact 18-decimal amount (the world must use an 18-decimal stream). */
  payWad(from: RepAddress, to: RepAddress, wad: bigint, opts: { ts?: number } = {}): void {
    if (this.decimals !== 18) throw new Error('payWad needs an 18-decimal stream');
    this.transfers.push({ chainId: this.chainId, emitter: this.emitter, timestamp: opts.ts ?? AS_OF - 1000, from, to, value: wad, ...this.next() });
  }

  /** A rating in [−100, 100] (sent with 18 decimals, or raw value via `raw`). */
  rate(rater: RepAddress, agentId: bigint, value: number | string, opts: { ts?: number } = {}): RepRatingEvent {
    const raw = typeof value === 'string' ? dollarsToWad(value) : BigInt(Math.round(value * 1e6)) * 10n ** 12n;
    const prev = this.ratings.filter((r) => r.kind === 'rated').length;
    const e: RepRatingEvent = {
      chainId: this.chainId, source: SOURCE, kind: 'rated', rater, agentId, value: raw, valueDecimals: 18,
      feedbackIndex: BigInt(prev + 1), timestamp: opts.ts ?? AS_OF - 500, ...this.next(),
    };
    this.ratings.push(e);
    return e;
  }

  /** An update through the ratings contract: in ONE transaction the registry revokes the live
   *  rating (FeedbackRevoked) and records the new one (NewFeedback). */
  rateViaContract(rater: RepAddress, agentId: bigint, value: number, opts: { ts?: number } = {}): void {
    const last = [...this.ratings].reverse().find((r) => r.rater === rater && r.agentId === agentId && r.kind === 'rated');
    const tx = this.next();
    const ts = opts.ts ?? AS_OF - 450;
    if (last) this.ratings.push({ ...last, kind: 'withdrawn', value: 0n, valueDecimals: 0, timestamp: ts, ...tx, logIndex: 0 });
    const prev = this.ratings.filter((r) => r.kind === 'rated').length;
    this.ratings.push({
      chainId: this.chainId, source: SOURCE, kind: 'rated', rater, agentId, value: BigInt(Math.round(value * 1e6)) * 10n ** 12n,
      valueDecimals: 18, feedbackIndex: BigInt(prev + 1), timestamp: ts, ...tx, logIndex: 1,
    });
  }

  /** A seller's response to a rating (ERC-8004 ResponseAppended). */
  respond(responder: RepAddress, client: RepAddress, agentId: bigint, feedbackIndex: bigint, uri: string): void {
    this.responses.push({ chainId: this.chainId, source: SOURCE, agentId, client, feedbackIndex, responder, responseURI: uri, responseHash: `0x${'ab'.repeat(32)}`, timestamp: AS_OF - 300, ...this.next() });
  }

  withdraw(rater: RepAddress, agentId: bigint, opts: { ts?: number } = {}): void {
    const last = [...this.ratings].reverse().find((r) => r.rater === rater && r.agentId === agentId && r.kind === 'rated');
    if (!last) throw new Error('nothing to withdraw');
    this.ratings.push({ ...last, kind: 'withdrawn', value: 0n, valueDecimals: 0, timestamp: opts.ts ?? AS_OF - 400, ...this.next() });
  }

  /** Register agent `agentId` owned by `owner` with `wallet` as agentWallet. */
  agent(agentId: bigint, wallet: RepAddress, owner: RepAddress = wallet, opts: { ts?: number } = {}): void {
    const ts = opts.ts ?? AS_OF - 100 * DAY;
    this.agentOwners.push({ chainId: this.chainId, agentId, owner, timestamp: ts, ...this.next() });
    this.agentWallets.push({ chainId: this.chainId, agentId, wallet, timestamp: ts, ...this.next() });
  }

  setWallet(agentId: bigint, wallet: RepAddress | null, opts: { ts?: number } = {}): void {
    this.agentWallets.push({ chainId: this.chainId, agentId, wallet, timestamp: opts.ts ?? AS_OF - 300, ...this.next() });
  }

  account(account: RepAddress, owner: RepAddress, agentId: bigint | null = null): void {
    this.accounts.push({ chainId: this.chainId, account, owner, agentId });
  }

  inputs(asOf = AS_OF): RepInputs {
    return {
      ruleVersion: 'rep-v2.1', chainId: this.chainId, asOf,
      transfers: [...this.transfers], ratings: [...this.ratings], responses: [...this.responses], agentWallets: [...this.agentWallets],
      agentOwners: [...this.agentOwners], accounts: [...this.accounts],
      lists: { operatorServices: { ...this.lists.operatorServices }, infrastructure: [...this.lists.infrastructure] },
    };
  }
}

/** The shipped configuration with selected parameters replaced. */
export function cfg(patch: Partial<Omit<RepConfig, 'version'>> = {}): RepConfig {
  return withRepConfig(REP_V2_1_CONFIG, patch);
}

/** Seeded PRNG (mulberry32) for property tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic Fisher–Yates shuffle (copy). */
export function shuffled<T>(xs: readonly T[], r: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}
