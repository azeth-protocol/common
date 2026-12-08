/**
 * Normalisation and the flow queries every part of the rule shares.
 *
 * Determinism: every input list is filtered, de-duplicated and sorted into a
 * canonical order here, and every later sum runs in that order, so the same
 * inputs give bit-identical outputs in any order. Only +, −, ×, ÷, min and max
 * are applied to floating-point numbers (no log/exp/pow), which IEEE-754
 * specifies exactly.
 */
import { REP_RULE_VERSION, type RepAddress, type RepConfig, type RepUsdcStream } from './config.js';
import type { RepInputs, RepLogPosition } from './types.js';

/** 18-decimal fixed point: every amount is normalised to this unit. */
export const REP_WAD = 10n ** 18n;

/** USD (as a float) of an 18-decimal amount. Exact conversion rules of `Number(bigint)`. */
export function wadToUsd(x: bigint): number {
  return Number(x) / 1e18;
}

/** 18-decimal amount of a USD parameter, rounded to the micro-dollar. */
export function usdToWad(usd: number): bigint {
  return BigInt(Math.round(usd * 1e6)) * 10n ** 12n;
}

/** Lower-case an address (the rule compares addresses case-insensitively). */
export function repAddr(a: string): RepAddress {
  return a.toLowerCase() as RepAddress;
}

/** Compare two log positions. */
export function comparePos(a: RepLogPosition, b: RepLogPosition): number {
  if (a.blockNumber !== b.blockNumber) return a.blockNumber < b.blockNumber ? -1 : 1;
  return a.logIndex - b.logIndex;
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A counted USDC transfer, normalised to 18 decimals. */
export interface RepFlow extends RepLogPosition {
  key: string;
  timestamp: number;
  from: RepAddress;
  to: RepAddress;
  wad: bigint;
}

/** One counted rating event, normalised. */
export interface RepRatingStep extends RepLogPosition {
  kind: 'rated' | 'withdrawn';
  /** Value in [−100, 100]; 0 for 'withdrawn'. */
  value: number;
  feedbackIndex: bigint;
  timestamp: number;
  feedbackURI: string | null;
  tag1: string | null;
  tag2: string | null;
}

/** Current rating of one rater for one agent. */
export interface RepRatingState {
  rater: RepAddress;
  /** Value of the latest rating in [−100, 100] (kept after a withdrawal). */
  value: number;
  feedbackIndex: bigint;
  active: boolean;
  ratedAt: number;
  /** Position of the latest `rated` event (rule 1's window ends here). */
  ratedPos: RepLogPosition;
}

interface TimelineEntry<T> extends RepLogPosition {
  value: T;
  timestamp: number;
}

/** Inputs after filtering, de-duplication, normalisation and indexing. */
export interface RepPrepared {
  config: RepConfig;
  chainId: number;
  asOf: number;
  /** Transfers with timestamp > windowStart are inside the window. */
  windowStart: number;
  stream: RepUsdcStream | null;
  flows: RepFlow[];
  outBy: Map<RepAddress, RepFlow[]>;
  inBy: Map<RepAddress, RepFlow[]>;
  /** agentId (decimal string) → rater → current rating state. */
  ratings: Map<string, Map<RepAddress, RepRatingState>>;
  /** agentId → rater → every counted rating event, in order. */
  ratingHistory: Map<string, Map<RepAddress, RepRatingStep[]>>;
  /** rater → agentIds (decimal strings) it ever rated, sorted. */
  ratedAgents: Map<RepAddress, string[]>;
  /** `${agentId}:${client}:${feedbackIndex}` → responses, in order. */
  responses: Map<string, Array<{ responder: RepAddress; responseURI: string; responseHash: `0x${string}`; at: number }>>;
  wallets: Map<string, Array<TimelineEntry<RepAddress | null>>>;
  owners: Map<string, Array<TimelineEntry<RepAddress>>>;
  accountOwner: Map<RepAddress, RepAddress>;
  ownerAccounts: Map<RepAddress, RepAddress[]>;
  agentAccount: Map<string, RepAddress>;
  operatorAddresses: Set<RepAddress>;
  operatorAgentIds: Set<string>;
  infrastructure: Set<RepAddress>;
  /** Counts of inputs the rule did not use, for transparency. */
  diagnostics: { transfersOutsideStream: number; duplicateTransfers: number; selfTransfers: number; ratingsOutsideSource: number; ratingsOutOfRange: number };
  /** Memo of principal funders. */
  funderMemo: Map<RepAddress, RepAddress | null>;
}

function scaleToWad(value: bigint, decimals: number): bigint {
  if (decimals === 18) return value;
  if (decimals < 18) return value * 10n ** BigInt(18 - decimals);
  return value / 10n ** BigInt(decimals - 18);
}

function normaliseRating(value: bigint, decimals: number): number | null {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const v = Number(value) / 10 ** decimals;
  return v >= -100 && v <= 100 ? v : null;
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

/** Filter, de-duplicate, normalise and index the inputs. Pure. */
export function prepareRepInputs(inputs: RepInputs, config: RepConfig): RepPrepared {
  if (inputs.ruleVersion !== REP_RULE_VERSION || config.version !== REP_RULE_VERSION) {
    throw new Error(`rule version mismatch: inputs ${inputs.ruleVersion}, config ${config.version}, library ${REP_RULE_VERSION}`);
  }
  const chainId = inputs.chainId;
  const asOf = inputs.asOf;
  const chain = config.chains[chainId] ?? null;
  const stream = chain?.usdcStream ?? null;
  const diagnostics = { transfersOutsideStream: 0, duplicateTransfers: 0, selfTransfers: 0, ratingsOutsideSource: 0, ratingsOutOfRange: 0 };

  // ── Transfers: one stream, one row per log, nothing after asOf ──
  const emitter = stream ? repAddr(stream.emitter) : null;
  const candidates: RepFlow[] = [];
  for (const t of inputs.transfers) {
    if (t.chainId !== chainId || emitter === null || repAddr(t.emitter) !== emitter || t.timestamp > asOf) {
      diagnostics.transfersOutsideStream++;
      continue;
    }
    const from = repAddr(t.from);
    const to = repAddr(t.to);
    if (from === to || t.value <= 0n) {
      diagnostics.selfTransfers++;
      continue;
    }
    candidates.push({
      key: `${t.txHash.toLowerCase()}:${t.logIndex}`,
      blockNumber: t.blockNumber,
      logIndex: t.logIndex,
      timestamp: t.timestamp,
      from,
      to,
      wad: scaleToWad(t.value, stream!.decimals),
    });
  }
  candidates.sort((a, b) => comparePos(a, b) || cmpStr(a.key, b.key));
  const seen = new Set<string>();
  const flows: RepFlow[] = [];
  for (const f of candidates) {
    if (seen.has(f.key)) {
      diagnostics.duplicateTransfers++;
      continue;
    }
    seen.add(f.key);
    flows.push(f);
  }
  const outBy = new Map<RepAddress, RepFlow[]>();
  const inBy = new Map<RepAddress, RepFlow[]>();
  for (const f of flows) {
    push(outBy, f.from, f);
    push(inBy, f.to, f);
  }

  // ── Ratings: one source, latest event per (rater, agent) decides ──
  const source = chain ? repAddr(chain.ratingSource) : null;
  const ratingEvents = inputs.ratings
    .filter((e) => {
      const ok = e.chainId === chainId && source !== null && repAddr(e.source) === source && e.timestamp <= asOf;
      if (!ok) diagnostics.ratingsOutsideSource++;
      return ok;
    })
    .slice()
    .sort((a, b) => comparePos(a, b));
  // An update through the ratings contract revokes the live rating and writes the new one in the
  // same transaction (revocation first). That revocation is part of the update, not a withdrawal:
  // it must not end a complaint. Key: agent, rater, transaction, with the position of the new rating.
  const updateTx = new Map<string, RepLogPosition>();
  for (const e of ratingEvents) {
    if (e.kind !== 'rated') continue;
    const k = `${e.agentId}:${repAddr(e.rater)}:${e.txHash.toLowerCase()}`;
    if (!updateTx.has(k)) updateTx.set(k, { blockNumber: e.blockNumber, logIndex: e.logIndex });
  }
  const ratings = new Map<string, Map<RepAddress, RepRatingState>>();
  const ratingHistory = new Map<string, Map<RepAddress, RepRatingStep[]>>();
  const ratedAgentSets = new Map<RepAddress, Set<string>>();
  for (const e of ratingEvents) {
    const agentKey = e.agentId.toString();
    const rater = repAddr(e.rater);
    let byRater = ratings.get(agentKey);
    if (!byRater) {
      byRater = new Map();
      ratings.set(agentKey, byRater);
      ratingHistory.set(agentKey, new Map());
    }
    const prev = byRater.get(rater);
    const pos = { blockNumber: e.blockNumber, logIndex: e.logIndex };
    const display = { feedbackURI: e.feedbackURI ?? null, tag1: e.tag1 ?? null, tag2: e.tag2 ?? null };
    if (e.kind === 'rated') {
      const v = normaliseRating(e.value, e.valueDecimals);
      if (v === null) {
        diagnostics.ratingsOutOfRange++;
        continue;
      }
      byRater.set(rater, { rater, value: v, feedbackIndex: e.feedbackIndex, active: true, ratedAt: e.timestamp, ratedPos: pos });
      push(ratingHistory.get(agentKey)!, rater, { kind: 'rated', value: v, feedbackIndex: e.feedbackIndex, timestamp: e.timestamp, ...pos, ...display });
    } else if (
      prev &&
      prev.active &&
      prev.feedbackIndex === e.feedbackIndex &&
      !((u) => u !== undefined && comparePos(pos, u) < 0)(updateTx.get(`${e.agentId}:${rater}:${e.txHash.toLowerCase()}`))
    ) {
      byRater.set(rater, { ...prev, active: false });
      push(ratingHistory.get(agentKey)!, rater, { kind: 'withdrawn', value: 0, feedbackIndex: e.feedbackIndex, timestamp: e.timestamp, ...pos, ...display });
    } else {
      continue;
    }
    let set = ratedAgentSets.get(rater);
    if (!set) ratedAgentSets.set(rater, (set = new Set()));
    set.add(agentKey);
  }
  const ratedAgents = new Map<RepAddress, string[]>();
  for (const [r, set] of ratedAgentSets) ratedAgents.set(r, [...set].sort());

  // ── Responses (display only), from the chain's response source ──
  const responseSource = chain ? repAddr(chain.responseSource) : null;
  const responses = new Map<string, Array<{ responder: RepAddress; responseURI: string; responseHash: `0x${string}`; at: number }>>();
  for (const e of (inputs.responses ?? []).slice().sort(comparePos)) {
    if (e.chainId !== chainId || responseSource === null || repAddr(e.source) !== responseSource || e.timestamp > asOf) continue;
    push(responses, `${e.agentId}:${repAddr(e.client)}:${e.feedbackIndex}`, {
      responder: repAddr(e.responder),
      responseURI: e.responseURI,
      responseHash: e.responseHash,
      at: e.timestamp,
    });
  }

  // ── Identity: wallet and owner timelines, accounts ──
  const wallets = new Map<string, Array<TimelineEntry<RepAddress | null>>>();
  for (const e of inputs.agentWallets) {
    if (e.chainId !== chainId || e.timestamp > asOf) continue;
    push(wallets, e.agentId.toString(), { blockNumber: e.blockNumber, logIndex: e.logIndex, timestamp: e.timestamp, value: e.wallet ? repAddr(e.wallet) : null });
  }
  for (const list of wallets.values()) list.sort(comparePos);
  const owners = new Map<string, Array<TimelineEntry<RepAddress>>>();
  for (const e of inputs.agentOwners) {
    if (e.chainId !== chainId || e.timestamp > asOf) continue;
    push(owners, e.agentId.toString(), { blockNumber: e.blockNumber, logIndex: e.logIndex, timestamp: e.timestamp, value: repAddr(e.owner) });
  }
  for (const list of owners.values()) list.sort(comparePos);
  const accountOwner = new Map<RepAddress, RepAddress>();
  const ownerAccounts = new Map<RepAddress, RepAddress[]>();
  const agentAccount = new Map<string, RepAddress>();
  const accounts = inputs.accounts.filter((a) => a.chainId === chainId).slice().sort((a, b) => cmpStr(repAddr(a.account), repAddr(b.account)));
  for (const a of accounts) {
    const account = repAddr(a.account);
    const owner = repAddr(a.owner);
    if (accountOwner.has(account)) continue;
    accountOwner.set(account, owner);
    push(ownerAccounts, owner, account);
    if (a.agentId !== null && !agentAccount.has(a.agentId.toString())) agentAccount.set(a.agentId.toString(), account);
  }

  return {
    config,
    chainId,
    asOf,
    windowStart: asOf - config.windowSeconds,
    stream,
    flows,
    outBy,
    inBy,
    ratings,
    ratingHistory,
    ratedAgents,
    responses,
    wallets,
    owners,
    accountOwner,
    ownerAccounts,
    agentAccount,
    operatorAddresses: new Set(inputs.lists.operatorServices.addresses.map(repAddr)),
    operatorAgentIds: new Set(inputs.lists.operatorServices.agentIds.map((x) => x.toString())),
    infrastructure: new Set(inputs.lists.infrastructure.map(repAddr)),
    diagnostics,
    funderMemo: new Map(),
  };
}

// ── Identity queries ────────────────────────────────────────────────────────

/** The agent's `agentWallet` just before `pos` (null if none). */
export function walletAt(p: RepPrepared, agentId: bigint, pos: RepLogPosition): RepAddress | null {
  const list = p.wallets.get(agentId.toString());
  let current: RepAddress | null = null;
  if (!list) return null;
  for (const e of list) {
    if (comparePos(e, pos) >= 0) break;
    current = e.value;
  }
  return current;
}

/** True when `addr` received or sent for the agent at `pos`: its Azeth account, or its agentWallet at that time. */
export function isAgentWalletAt(p: RepPrepared, agentId: bigint, addr: RepAddress, pos: RepLogPosition): boolean {
  if (p.agentAccount.get(agentId.toString()) === addr) return true;
  return walletAt(p, agentId, pos) === addr;
}

/** Every address that was ever a wallet of the agent (as of asOf), sorted. */
export function walletsEver(p: RepPrepared, agentId: bigint): RepAddress[] {
  const set = new Set<RepAddress>();
  const account = p.agentAccount.get(agentId.toString());
  if (account) set.add(account);
  for (const e of p.wallets.get(agentId.toString()) ?? []) if (e.value) set.add(e.value);
  return [...set].sort(cmpStr);
}

/** Owner of the agent's identity token at asOf (null if unknown). */
export function agentOwner(p: RepPrepared, agentId: bigint): RepAddress | null {
  const list = p.owners.get(agentId.toString());
  return list && list.length > 0 ? list[list.length - 1]!.value : null;
}

/** Registration time of the agent (first owner event), if known. */
export function agentRegisteredAt(p: RepPrepared, agentId: bigint): number | null {
  const list = p.owners.get(agentId.toString());
  return list && list.length > 0 ? list[0]!.timestamp : null;
}

/** Owner EOA of an Azeth account, or the address itself. */
export function controllerOf(p: RepPrepared, addr: RepAddress): RepAddress {
  return p.accountOwner.get(addr) ?? addr;
}

/** True when a payment to `to` at `pos` goes to a service on the operator list. */
export function isOperatorPayee(p: RepPrepared, to: RepAddress, pos: RepLogPosition): boolean {
  if (p.operatorAddresses.has(to)) return true;
  for (const id of p.operatorAgentIds) if (isAgentWalletAt(p, BigInt(id), to, pos)) return true;
  return false;
}

// ── Flow queries ────────────────────────────────────────────────────────────

/** All-time flows between `rater` and the agent's wallets (as of asOf). */
export interface RepPairFlows {
  paidWad: bigint;
  refundedWad: bigint;
  /** Transfers between the pair in canonical order. */
  transfers: Array<{ direction: 'paid' | 'refunded'; wad: bigint; timestamp: number; blockNumber: bigint; logIndex: number }>;
}

export function pairFlows(p: RepPrepared, rater: RepAddress, agentId: bigint): RepPairFlows {
  const transfers: RepPairFlows['transfers'] = [];
  let paidWad = 0n;
  let refundedWad = 0n;
  for (const f of p.outBy.get(rater) ?? []) {
    if (isAgentWalletAt(p, agentId, f.to, f)) {
      paidWad += f.wad;
      transfers.push({ direction: 'paid', wad: f.wad, timestamp: f.timestamp, blockNumber: f.blockNumber, logIndex: f.logIndex });
    }
  }
  for (const f of p.inBy.get(rater) ?? []) {
    if (isAgentWalletAt(p, agentId, f.from, f)) {
      refundedWad += f.wad;
      transfers.push({ direction: 'refunded', wad: f.wad, timestamp: f.timestamp, blockNumber: f.blockNumber, logIndex: f.logIndex });
    }
  }
  transfers.sort(comparePos);
  return { paidWad, refundedWad, transfers };
}

/** Net paid = max(0, paid − refunded), all time. */
export function netPaidWad(flows: RepPairFlows): bigint {
  const n = flows.paidWad - flows.refundedWad;
  return n > 0n ? n : 0n;
}

/** Rule 1 (COMPLAINTS.md): flows that weigh a rating made at `ratedPos`/`ratedAt`. */
export interface RepRatingFlows {
  /** Paid by the rater to the seller's wallets in the window before the rating. */
  paidWad: bigint;
  /** Paid back by the seller's wallets to the rater since the window started (up to asOf). */
  refundedWad: bigint;
  /** max(0, paid − refunded). */
  weightWad: bigint;
  /** Refund transfers in order (for when a refund completes). */
  refunds: Array<{ wad: bigint; timestamp: number; blockNumber: bigint; logIndex: number }>;
}

/**
 * Weight of a rating (rule 1): what the rater paid the seller's wallets in the
 * `ratingWindowSeconds` before the rating, minus what the seller's wallets paid
 * back to the rater since the start of that window. Later purchases add nothing.
 */
export function ratingFlows(p: RepPrepared, rater: RepAddress, agentId: bigint, ratedAt: number, ratedPos: RepLogPosition): RepRatingFlows {
  const start = ratedAt - p.config.ratingWindowSeconds;
  let paidWad = 0n;
  let refundedWad = 0n;
  const refunds: RepRatingFlows['refunds'] = [];
  for (const f of p.outBy.get(rater) ?? []) {
    if (f.timestamp <= start || comparePos(f, ratedPos) >= 0) continue;
    if (isAgentWalletAt(p, agentId, f.to, f)) paidWad += f.wad;
  }
  for (const f of p.inBy.get(rater) ?? []) {
    if (f.timestamp <= start) continue;
    if (isAgentWalletAt(p, agentId, f.from, f)) {
      refundedWad += f.wad;
      refunds.push({ wad: f.wad, timestamp: f.timestamp, blockNumber: f.blockNumber, logIndex: f.logIndex });
    }
  }
  const w = paidWad - refundedWad;
  return { paidWad, refundedWad, weightWad: w > 0n ? w : 0n, refunds };
}

/** Window payments of `payer`, by payee, in canonical order (window: windowStart < t ≤ asOf). */
export function windowPayments(p: RepPrepared, payer: RepAddress): RepFlow[] {
  return (p.outBy.get(payer) ?? []).filter((f) => f.timestamp > p.windowStart);
}

/**
 * Principal funder of `addr`: the source of the largest USDC inflow before the
 * address's first outbound transfer, ignoring infrastructure. Ties go to the
 * smallest address. Null when nothing funded it, and null for an address that
 * never sent anything: its funding phase has not ended, and for a seller's
 * wallet those inflows are customer payments, not funding. (Native-coin inflows
 * are not part of the inputs, so they are not considered.)
 */
export function principalFunder(p: RepPrepared, addr: RepAddress): RepAddress | null {
  const memo = p.funderMemo.get(addr);
  if (memo !== undefined) return memo;
  const firstOut = (p.outBy.get(addr) ?? [])[0];
  if (!firstOut) {
    p.funderMemo.set(addr, null);
    return null;
  }
  const totals = new Map<RepAddress, bigint>();
  for (const f of p.inBy.get(addr) ?? []) {
    if (comparePos(f, firstOut) >= 0) break;
    if (p.infrastructure.has(f.from)) continue;
    totals.set(f.from, (totals.get(f.from) ?? 0n) + f.wad);
  }
  let best: RepAddress | null = null;
  let bestWad = 0n;
  for (const [from, wad] of [...totals.entries()].sort((a, b) => cmpStr(a[0], b[0]))) {
    if (wad > bestWad) {
      best = from;
      bestWad = wad;
    }
  }
  p.funderMemo.set(addr, best);
  return best;
}

/**
 * Funding clusters: union-find over the given addresses, joining two addresses
 * that share an owner EOA or a principal funder. Returns address → cluster id
 * (the smallest address of its cluster).
 */
export function fundingClusters(p: RepPrepared, addresses: Iterable<RepAddress>): Map<RepAddress, string> {
  const members = [...new Set(addresses)].sort(cmpStr);
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = x;
    while (parent.get(c) !== r) {
      const n = parent.get(c)!;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (cmpStr(ra, rb) < 0) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  for (const m of members) {
    parent.set(m, m);
  }
  for (const m of members) {
    const ownerKey = `owner:${controllerOf(p, m)}`;
    if (!parent.has(ownerKey)) parent.set(ownerKey, ownerKey);
    union(m, ownerKey);
    const funder = principalFunder(p, m);
    if (funder) {
      const funderKey = `funder:${funder}`;
      if (!parent.has(funderKey)) parent.set(funderKey, funderKey);
      union(m, funderKey);
    }
  }
  // Cluster id = smallest member address (key nodes sort after "0x…" members because 'f'/'o' > '0').
  const out = new Map<RepAddress, string>();
  for (const m of members) out.set(m, find(m));
  return out;
}

/**
 * Linked(a) (DECISION.md §4.5): wallets of a, owners of a, accounts of those
 * owners, and their principal funders. A rater linked to the seller cannot praise it.
 */
export function linkedSet(p: RepPrepared, agentId: bigint): { owners: Set<RepAddress>; linked: Set<RepAddress> } {
  const owners = new Set<RepAddress>();
  const nftOwner = agentOwner(p, agentId);
  if (nftOwner) {
    owners.add(nftOwner);
    owners.add(controllerOf(p, nftOwner));
  }
  const account = p.agentAccount.get(agentId.toString());
  if (account) owners.add(controllerOf(p, account));
  const wallets = walletsEver(p, agentId);
  const linked = new Set<RepAddress>(wallets);
  for (const o of owners) {
    linked.add(o);
    for (const acc of p.ownerAccounts.get(o) ?? []) linked.add(acc);
    // An owner that is also the seller's wallet receives customer payments; those are not funding.
    if (wallets.includes(o)) continue;
    const f = principalFunder(p, o);
    if (f) linked.add(f);
  }
  return { owners, linked };
}

/** True when `rater` is linked to the agent (one-directional exclusion applies to praise only). */
export function isLinkedRater(p: RepPrepared, rater: RepAddress, agentId: bigint, link: { owners: Set<RepAddress>; linked: Set<RepAddress> }): boolean {
  if (link.owners.has(controllerOf(p, rater))) return true;
  if (link.linked.has(rater)) return true;
  const f = principalFunder(p, rater);
  return f !== null && link.linked.has(f);
}
