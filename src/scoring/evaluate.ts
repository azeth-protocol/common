/**
 * Reader rule `rep-v2.1`: the reader's own view, complaints and public facts.
 *
 * Own view (COMPLAINTS.md rule 4; DECISION.md §4.5 "personal score", after Anduin,
 * Circle Research, arXiv 2611.05586, with a per-seller cap): a rating of seller a
 * reaches reader b only through the sellers b already pays (its bridges), and each
 * bridge carries at most what b paid it in the window. Services run by the operator
 * and infrastructure are never bridges.
 */
import { REP_RULE_VERSION, type RepAddress, type RepConfig } from './config.js';
import { DEFAULT_COMPLAINT_RULE, type RepComplaintRule } from './complaints.js';
import {
  agentRegisteredAt,
  controllerOf,
  fundingClusters,
  isAgentWalletAt,
  isLinkedRater,
  isOperatorPayee,
  linkedSet,
  netPaidWad,
  pairFlows,
  prepareRepInputs,
  ratingFlows,
  repAddr,
  usdToWad,
  wadToUsd,
  walletsEver,
  windowPayments,
  type RepFlow,
  type RepPrepared,
} from './prepare.js';
import type {
  RepBridge,
  RepComplaint,
  RepComplaints,
  RepInputs,
  RepOwnView,
  RepOwnViewRater,
  RepPublicFacts,
  RepRanking,
  RepSellerReport,
} from './types.js';

/** Label printed with public facts. */
export const REP_PUBLIC_FACTS_LABEL = "Unverified activity: may include the seller's own wallets. This is not a score.";
/** Label printed with complaints. */
export const REP_COMPLAINTS_LABEL =
  'Complaints from paying customers. A complaint counts for what the customer paid the seller in the 90 days before complaining, and stops counting only if the seller refunds that money or the customer withdraws it; it then stays visible as resolved.';

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Weight cap of a current rating (0 = does not count): rule 1 for praise, the complaint rule for complaints. */
function ratingCap(p: RepPrepared, rater: RepAddress, agentId: bigint, rule: RepComplaintRule): bigint {
  const s = p.ratings.get(agentId.toString())?.get(rater);
  if (!s || !s.active) return 0n;
  if (s.value < 0) {
    const v = rule.assess(p, rater, agentId);
    return v && v.status === 'open' ? v.weightWad : 0n;
  }
  const w = ratingFlows(p, rater, agentId, s.ratedAt, s.ratedPos).weightWad;
  return w > 0n && w >= usdToWad(p.config.minRatingWeightUsd) ? w : 0n;
}

/** The readers' window payments at countable payees (not infrastructure, not operator services, not themselves). */
function readerSpend(p: RepPrepared, readers: Set<RepAddress>): Array<{ to: RepAddress; usd: number; flow: RepFlow }> {
  const out: Array<{ to: RepAddress; usd: number; flow: RepFlow }> = [];
  for (const b of [...readers].sort(cmpStr)) {
    for (const f of windowPayments(p, b)) {
      if (readers.has(f.to) || p.infrastructure.has(f.to) || isOperatorPayee(p, f.to, f)) continue;
      out.push({ to: f.to, usd: wadToUsd(f.wad), flow: f });
    }
  }
  return out;
}

/** S_b(a): the reader's own view of seller `agentId`. */
export function computeOwnView(p: RepPrepared, buyer: RepAddress, agentId: bigint, rule: RepComplaintRule = DEFAULT_COMPLAINT_RULE): RepOwnView {
  const b = repAddr(buyer);
  const cfg = p.config;
  let readers = new Set<RepAddress>([b]);
  let spend = readerSpend(p, readers);
  if (spend.length === 0 && cfg.mergeOwnerAccountsForNewAgents && p.accountOwner.has(b)) {
    // Rule 6: a new agent reads with the merged history of its owner's other accounts.
    readers = new Set<RepAddress>([b, ...(p.ownerAccounts.get(controllerOf(p, b)) ?? [])]);
    spend = readerSpend(p, readers);
  }
  const readerList = [...readers].sort(cmpStr);
  let beta = 0;
  for (const s of spend) beta += s.usd;
  if (beta <= 0) {
    return { status: 'cold-start', readers: readerList, score: null, hasPath: false, readerSpendUsd: 0, priorWeightUsd: 0, ratingWeightUsd: 0, raters: [], bridges: [] };
  }

  // K(b) for this seller: the readers' window payees, minus payments to the seller itself.
  const known = new Map<RepAddress, number>();
  for (const s of spend) {
    if (isAgentWalletAt(p, agentId, s.to, s.flow)) continue;
    known.set(s.to, (known.get(s.to) ?? 0) + s.usd);
  }
  const bridges = [...known.keys()].sort(cmpStr);

  // Counted, non-excluded raters r outside the readers.
  const link = linkedSet(p, agentId);
  const states = [...(p.ratings.get(agentId.toString())?.values() ?? [])].filter((s) => s.active).sort((x, y) => cmpStr(x.rater, y.rater));
  type Row = { rater: RepAddress; value: number; cap: number; overlap: Map<RepAddress, number> };
  const rows: Row[] = [];
  const own: RepOwnViewRater[] = [];
  for (const s of states) {
    const capWad = ratingCap(p, s.rater, agentId, rule);
    if (capWad === 0n) continue;
    if (readers.has(s.rater)) {
      const w = wadToUsd(capWad);
      own.push({ rater: s.rater, value: s.value, kind: 'own', weightUsd: w, capUsd: w, via: [] });
      continue;
    }
    if (s.value >= cfg.priorMean && isLinkedRater(p, s.rater, agentId, link)) continue;
    const paidByPayee = new Map<RepAddress, number>();
    for (const f of windowPayments(p, s.rater)) {
      if (known.has(f.to)) paidByPayee.set(f.to, (paidByPayee.get(f.to) ?? 0) + wadToUsd(f.wad));
    }
    const overlap = new Map<RepAddress, number>();
    for (const q of bridges) {
      const c = Math.min(known.get(q)!, paidByPayee.get(q) ?? 0);
      if (c > 0) overlap.set(q, c);
    }
    rows.push({ rater: s.rater, value: s.value, cap: wadToUsd(capWad), overlap });
  }

  // Per-seller cap: λ_q = min(1, pay(b→q) / Σ_r c_{r,q}).
  const lambda = new Map<RepAddress, number>();
  for (const q of bridges) {
    let tot = 0;
    for (const r of rows) tot += r.overlap.get(q) ?? 0;
    lambda.set(q, tot > 0 ? Math.min(1, known.get(q)! / tot) : 1);
  }

  const carried = new Map<RepAddress, number>();
  const raters: RepOwnViewRater[] = [];
  let sumW = 0;
  let sumWV = 0;
  for (const r of rows) {
    let raw = 0;
    for (const q of bridges) raw += lambda.get(q)! * (r.overlap.get(q) ?? 0);
    const w = Math.min(raw, r.cap);
    if (w <= 0) continue;
    const scale = w / raw;
    const via: Array<{ bridge: RepAddress; weightUsd: number }> = [];
    for (const q of bridges) {
      const part = lambda.get(q)! * (r.overlap.get(q) ?? 0) * scale;
      if (part > 0) {
        via.push({ bridge: q, weightUsd: part });
        carried.set(q, (carried.get(q) ?? 0) + part);
      }
    }
    raters.push({ rater: r.rater, value: r.value, kind: 'bridged', weightUsd: w, capUsd: r.cap, via });
    sumW += w;
    sumWV += w * r.value;
  }
  for (const o of own) {
    raters.push(o);
    sumW += o.weightUsd;
    sumWV += o.weightUsd * o.value;
  }
  const w0 = cfg.priorShareOfBuyerSpend * beta;
  const denom = sumW + w0;
  const score = denom > 0 ? (sumWV + w0 * cfg.priorMean) / denom : cfg.priorMean;
  const bridgeList: RepBridge[] = bridges
    .filter((q) => (carried.get(q) ?? 0) > 0)
    .map((q) => ({ bridge: q, readerSpendUsd: known.get(q)!, lambda: lambda.get(q)!, carriedUsd: carried.get(q)! }))
    .sort((x, y) => y.carriedUsd - x.carriedUsd || cmpStr(x.bridge, y.bridge));
  return {
    status: 'scored',
    readers: readerList,
    score,
    hasPath: sumW > 0,
    readerSpendUsd: beta,
    priorWeightUsd: w0,
    ratingWeightUsd: sumW,
    raters,
    bridges: bridgeList,
  };
}

/**
 * Dollars that raters at +100 would need to carry into the reader's view to lift
 * the seller from its current own-view score to `target`:
 * (Σω + W₀ᵇ)(s* − S)/(100 − s*). Reaching the reader needs at least that much paid
 * into the sellers the reader already uses (DECISION.md §4.5 step 8).
 */
export function ownViewLiftCostUsd(view: RepOwnView, target: number): number | null {
  if (view.score === null || target >= 100) return null;
  if (target <= view.score) return 0;
  return ((view.ratingWeightUsd + view.priorWeightUsd) * (target - view.score)) / (100 - target);
}

interface CustomerFacts {
  publicFacts: RepPublicFacts;
  clusters: Map<RepAddress, string>;
}

function customerFacts(p: RepPrepared, agentId: bigint, extra: RepAddress[]): CustomerFacts {
  const own = new Set<RepAddress>(walletsEver(p, agentId));
  const link = linkedSet(p, agentId);
  for (const o of link.owners) {
    own.add(o);
    for (const acc of p.ownerAccounts.get(o) ?? []) own.add(acc);
  }
  // Customers: every payer of the seller's wallets that is not the seller's own wallet/owner/account.
  const payers = new Set<RepAddress>();
  let firstPaid: number | null = null;
  for (const w of walletsEver(p, agentId)) {
    for (const f of p.inBy.get(w) ?? []) {
      if (own.has(f.from) || !isAgentWalletAt(p, agentId, w, f)) continue;
      payers.add(f.from);
      if (firstPaid === null || f.timestamp < firstPaid) firstPaid = f.timestamp;
    }
  }
  let volume = 0n;
  let volumeWindow = 0n;
  let refundedCapped = 0n;
  const paying: Array<{ addr: RepAddress; net: bigint }> = [];
  for (const r of [...payers].sort(cmpStr)) {
    const flows = pairFlows(p, r, agentId);
    volume += flows.paidWad;
    for (const t of flows.transfers) if (t.direction === 'paid' && t.timestamp > p.windowStart) volumeWindow += t.wad;
    refundedCapped += flows.refundedWad < flows.paidWad ? flows.refundedWad : flows.paidWad;
    const net = netPaidWad(flows);
    if (net > 0n) paying.push({ addr: r, net });
  }
  const clusters = fundingClusters(p, [...paying.map((x) => x.addr), ...extra]);
  const byCluster = new Map<string, bigint>();
  for (const x of paying) {
    const c = clusters.get(x.addr)!;
    byCluster.set(c, (byCluster.get(c) ?? 0n) + x.net);
  }
  const kappa = usdToWad(p.config.clusterCapUsd);
  let capped = 0n;
  for (const k of [...byCluster.keys()].sort(cmpStr)) {
    const v = byCluster.get(k)!;
    capped += v < kappa ? v : kappa;
  }
  const registered = agentRegisteredAt(p, agentId);
  const firstSeenAt = registered === null ? firstPaid : firstPaid === null ? registered : Math.min(registered, firstPaid);
  return {
    clusters,
    publicFacts: {
      label: REP_PUBLIC_FACTS_LABEL,
      registeredAt: registered,
      firstSeenAt,
      ageDays: firstSeenAt === null ? null : Math.max(0, p.asOf - firstSeenAt) / 86400,
      volumeAllTimeUsd: wadToUsd(volume),
      volumeWindowUsd: wadToUsd(volumeWindow),
      payingCustomers: paying.length,
      customerClusters: byCluster.size,
      volumeClusterCappedUsd: wadToUsd(capped),
      refundRate: volume > 0n ? wadToUsd(refundedCapped) / wadToUsd(volume) : null,
    },
  };
}

/** Complaints and public facts of one seller (the same for every reader). */
export function computePublicView(
  p: RepPrepared,
  agentId: bigint,
  rule: RepComplaintRule = DEFAULT_COMPLAINT_RULE,
): { complaints: RepComplaints; publicFacts: RepPublicFacts } {
  const raters = [...(p.ratingHistory.get(agentId.toString())?.keys() ?? [])].sort(cmpStr);
  const verdicts = raters.map((r) => rule.assess(p, r, agentId)).filter((v) => v !== null);
  const facts = customerFacts(p, agentId, verdicts.map((v) => v.rater));
  const items: RepComplaint[] = verdicts.map((v) => ({
    rater: v.rater,
    value: v.value,
    status: v.status,
    weightUsd: v.status === 'open' ? wadToUsd(v.weightWad) : 0,
    paidUsd: wadToUsd(v.paidWad),
    refundedUsd: wadToUsd(v.refundedWad),
    cluster: facts.clusters.get(v.rater) ?? v.rater,
    ratedAt: v.ratedAt,
    endedAt: v.endedAt,
    feedbackIndex: v.feedbackIndex,
    feedbackURI: v.step.feedbackURI,
    tag1: v.step.tag1,
    tag2: v.step.tag2,
    responses: [...(p.responses.get(`${agentId}:${v.rater}:${v.feedbackIndex}`) ?? [])],
  }));
  const open = items.filter((i) => i.status === 'open');
  let openWad = 0n;
  for (const v of verdicts) if (v.status === 'open') openWad += v.weightWad;
  const nf = p.config.newAgentFilter;
  const recentFrom = p.asOf - nf.lookbackSeconds;
  const minFilterWad = usdToWad(nf.minComplaintWeightUsd);
  const recentClusters = new Set(
    verdicts
      .filter((v) => v.status === 'open' && v.ratedAt > recentFrom && v.weightWad >= minFilterWad)
      .map((v) => facts.clusters.get(v.rater) ?? v.rater),
  );
  const count = (s: string) => items.filter((i) => i.status === s).length;
  return {
    publicFacts: facts.publicFacts,
    complaints: {
      ruleId: rule.id,
      label: REP_COMPLAINTS_LABEL,
      open: { count: open.length, clusters: new Set(open.map((i) => i.cluster)).size, weightUsd: wadToUsd(openWad) },
      resolved: {
        count: count('resolved-refund') + count('withdrawn') + count('turned-non-negative'),
        byRefund: count('resolved-refund'),
        byWithdrawal: count('withdrawn'),
        byChangedRating: count('turned-non-negative'),
      },
      notCounted: { serialLimit: count('serial-limit'), unpaid: count('unpaid') },
      avoidForNewAgents: recentClusters.size >= nf.minClusters,
      items,
    },
  };
}

/** Everything the rule says about one seller for one reader (`buyer` null = anonymous). */
export function evaluateSeller(
  p: RepPrepared,
  request: { buyer: RepAddress | null; agentId: bigint },
  rule: RepComplaintRule = DEFAULT_COMPLAINT_RULE,
): RepSellerReport {
  const pub = computePublicView(p, request.agentId, rule);
  return {
    ruleVersion: REP_RULE_VERSION,
    chainId: p.chainId,
    asOf: p.asOf,
    agentId: request.agentId,
    buyer: request.buyer ? repAddr(request.buyer) : null,
    ownView: request.buyer ? computeOwnView(p, request.buyer, request.agentId, rule) : null,
    complaints: pub.complaints,
    publicFacts: pub.publicFacts,
  };
}

/**
 * Rank sellers for a reader. With an own view: by S_b (highest first); at an equal
 * score, sellers to avoid for new agents come after the others; then the given order.
 * Without one (anonymous or cold start): the given order, except that sellers to
 * avoid for new agents move to the end. There is no global positive ranking.
 */
export function rankSellers(
  p: RepPrepared,
  request: { buyer: RepAddress | null; agentIds: bigint[] },
  rule: RepComplaintRule = DEFAULT_COMPLAINT_RULE,
): RepRanking {
  const reports = request.agentIds.map((agentId, i) => ({ i, r: evaluateSeller(p, { buyer: request.buyer, agentId }, rule) }));
  const ownView = reports.length > 0 && reports.every((x) => x.r.ownView?.status === 'scored');
  reports.sort((x, y) => {
    if (ownView) {
      const d = y.r.ownView!.score! - x.r.ownView!.score!;
      if (d !== 0) return d;
    }
    const f = Number(x.r.complaints.avoidForNewAgents) - Number(y.r.complaints.avoidForNewAgents);
    return f !== 0 ? f : x.i - y.i;
  });
  return { ruleVersion: REP_RULE_VERSION, mode: ownView ? 'own-view' : 'complaints-only', reports: reports.map((x) => x.r) };
}

/** One call: prepare the inputs and evaluate one seller. */
export function computeSellerReport(
  inputs: RepInputs,
  request: { buyer: RepAddress | null; agentId: bigint },
  config: RepConfig,
  rule: RepComplaintRule = DEFAULT_COMPLAINT_RULE,
): RepSellerReport {
  return evaluateSeller(prepareRepInputs(inputs, config), request, rule);
}
