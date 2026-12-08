/** Hand-computed cases for every rule of rep-v2.1. */
import { describe, it, expect } from 'vitest';
import {
  REP_RULE_VERSION,
  REP_V2_1_CONFIG,
  ARC_NATIVE_USDC_EMITTER,
  ARC_USDC_ERC20,
  DEFAULT_COMPLAINT_RULE,
  WINDOW_REFUND_SERIAL_COMPLAINT_RULE,
  computeOwnView,
  computePublicView,
  evaluateSeller,
  ownViewLiftCostUsd,
  prepareRepInputs,
  rankSellers,
  repInputsFromJson,
  repInputsToJson,
  repPrincipalFunder,
  repFundingClusters,
  type RepComplaintRule,
} from '../../src/index.js';
import { A, AS_OF, DAY, World, cfg } from './world.js';

const b = A('buyer');
const p1 = A('p1');
const p2 = A('p2');
const r1 = A('r1');
const r2 = A('r2');
const sellerWallet = A('seller');
const SELLER = 7n;

/** The worked example of docs/reputation.md. */
function example(w: World = new World()): World {
  w.agent(SELLER, sellerWallet);
  w.pay(b, p1, 10);
  w.pay(b, p2, 30);
  w.pay(r1, p1, 30);
  w.pay(r1, p2, 5);
  w.pay(r1, sellerWallet, 50);
  w.rate(r1, SELLER, 80);
  w.pay(r2, p2, 100);
  w.pay(r2, sellerWallet, 20);
  w.rate(r2, SELLER, -50);
  return w;
}

describe('rep-v2.1 configuration', () => {
  it('carries the version string and every parameter in one object', () => {
    expect(REP_RULE_VERSION).toBe('rep-v2.1');
    expect(REP_V2_1_CONFIG).toMatchObject({
      version: 'rep-v2.1', windowSeconds: 90 * DAY, ratingWindowSeconds: 90 * DAY, priorMean: 0, priorShareOfBuyerSpend: 0.25,
      minRatingWeightUsd: 0, clusterCapUsd: 2500, mergeOwnerAccountsForNewAgents: true,
      serialLimit: { lookbackSeconds: 180 * DAY, minEnded: 3, sellersPerEnded: 20, minPaidPerSellerUsd: 1 },
      newAgentFilter: { minClusters: 3, lookbackSeconds: 90 * DAY, minComplaintWeightUsd: 1 },
    });
    expect(REP_V2_1_CONFIG.chains[5042002]!.usdcStream).toEqual({ emitter: ARC_USDC_ERC20, decimals: 6 });
    expect(DEFAULT_COMPLAINT_RULE).toBe(WINDOW_REFUND_SERIAL_COMPLAINT_RULE);
  });

  it('refuses inputs or configuration of another rule version', () => {
    const i = example().inputs();
    expect(() => prepareRepInputs({ ...i, ruleVersion: 'rep-v2' as 'rep-v2.1' }, REP_V2_1_CONFIG)).toThrow(/version/);
  });
});

describe('own view (hand-computed)', () => {
  it('bridges ratings through the sellers the reader pays, with the per-seller cap', () => {
    const p = prepareRepInputs(example().inputs(), REP_V2_1_CONFIG);
    const v = computeOwnView(p, b, SELLER);
    // β = 40, W0b = 10. λ(p1) = 1, λ(p2) = 30/35. ω(r1) = 10 + 5·6/7 = 100/7; ω(r2) = min(30·6/7, 20) = 20.
    expect(v.status).toBe('scored');
    expect(v.readerSpendUsd).toBeCloseTo(40, 12);
    expect(v.priorWeightUsd).toBeCloseTo(10, 12);
    const w1 = v.raters.find((r) => r.rater === r1)!;
    const w2 = v.raters.find((r) => r.rater === r2)!;
    expect(w1.weightUsd).toBeCloseTo(100 / 7, 12);
    expect(w2.weightUsd).toBeCloseTo(20, 12);
    expect(w2.capUsd).toBeCloseTo(20, 12);
    // S = (100/7·80 − 20·50) / (100/7 + 20 + 10) = 1000/310
    expect(v.score).toBeCloseTo(1000 / 310, 12);
    // Explanation: which known sellers carried the flow.
    const byBridge = Object.fromEntries(v.bridges.map((x) => [x.bridge, x]));
    expect(byBridge[p1]!.carriedUsd).toBeCloseTo(10, 12);
    expect(byBridge[p2]!.carriedUsd).toBeCloseTo(30 / 7 + 20, 12);
    expect(byBridge[p2]!.lambda).toBeCloseTo(6 / 7, 12);
    expect(v.bridges[0]!.bridge).toBe(p2); // largest first
    expect(w2.via).toEqual([{ bridge: p2, weightUsd: expect.closeTo(20, 12) }]);
  });

  it("counts the reader's own rating at its own net payment", () => {
    const w = example();
    w.pay(b, sellerWallet, 12);
    w.rate(b, SELLER, 100);
    const v = computeOwnView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), b, SELLER);
    const own = v.raters.find((r) => r.kind === 'own')!;
    expect(own.weightUsd).toBeCloseTo(12, 12);
    // β now 52 (the target is part of β), W0b = 13.
    expect(v.priorWeightUsd).toBeCloseTo(13, 12);
    expect(v.score).toBeCloseTo((8000 / 7 - 1000 + 1200) / (100 / 7 + 20 + 12 + 13), 10);
  });

  it('is cold-start for a reader with no countable payments in the window', () => {
    const w = example();
    const stranger = A('stranger');
    w.pay(stranger, p1, 10, { ts: AS_OF - 100 * DAY }); // outside the 90-day window
    const v = computeOwnView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), stranger, SELLER);
    expect(v).toMatchObject({ status: 'cold-start', score: null, hasPath: false });
  });

  it('rule 6: a new agent reads with the merged history of its owner’s other accounts', () => {
    const w = new World();
    const owner = A('owner-eoa');
    const fresh = A('fresh-account');
    w.account(b, owner); // the experienced account of the same owner
    w.account(fresh, owner);
    example(w);
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    const v = computeOwnView(p, fresh, SELLER);
    expect(v.readers).toEqual([b, fresh].sort());
    expect(v.score).toBeCloseTo(1000 / 310, 12);
    const off = computeOwnView(prepareRepInputs(w.inputs(), cfg({ mergeOwnerAccountsForNewAgents: false })), fresh, SELLER);
    expect(off).toMatchObject({ status: 'cold-start', readers: [fresh] });
  });

  it('gives the prior mean when no rating reaches the reader', () => {
    const w = example();
    const loner = A('loner');
    w.pay(loner, A('p9'), 25);
    const v = computeOwnView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), loner, SELLER);
    expect(v).toMatchObject({ status: 'scored', score: 0, hasPath: false, ratingWeightUsd: 0 });
    expect(ownViewLiftCostUsd(v, 50)).toBeCloseTo((25 * 0.25 * 50) / 50, 12);
  });

  it('skips unpaid praise and drops linked praise but keeps linked complaints', () => {
    const w = example();
    const owner = A('owner');
    w.agentOwners.push({ chainId: w.chainId, agentId: SELLER, owner, blockNumber: 1_000_000n, logIndex: 0, timestamp: AS_OF - 200 });
    const sock = A('sock');
    w.account(sock, owner); // an account of the seller's owner
    w.pay(sock, p1, 10);
    w.pay(sock, sellerWallet, 40);
    w.rate(sock, SELLER, 100);
    const cheap = A('cheap');
    w.pay(cheap, p1, 10);
    w.rate(cheap, SELLER, 100); // never paid the seller
    w.pay(cheap, sellerWallet, 50); // paid only after rating: later purchases add nothing
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    const raters = computeOwnView(p, b, SELLER).raters.map((r) => r.rater);
    expect(raters).not.toContain(sock);
    expect(raters).not.toContain(cheap);
    w.rate(sock, SELLER, -100);
    const raters2 = computeOwnView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), b, SELLER).raters.map((r) => r.rater);
    expect(raters2).toContain(sock);
  });

  it('never uses operator services or infrastructure as bridges, nor counts them in β', () => {
    const w = example();
    w.lists.operatorServices.addresses.push(p1);
    w.lists.infrastructure.push(p2);
    const v = computeOwnView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), b, SELLER);
    expect(v.status).toBe('cold-start');
  });

  it('excludes operator services listed by agent id, through their wallet at payment time', () => {
    const w = new World();
    w.agent(99n, p1); // registered before the payments, so p1 is agent 99's wallet when paid
    example(w);
    w.lists.operatorServices.agentIds.push(99n);
    const v = computeOwnView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), b, SELLER);
    expect(v.readerSpendUsd).toBeCloseTo(30, 12);
    expect(v.bridges.map((x) => x.bridge)).toEqual([p2]);
  });
});

describe('complaints (rule rep-v2.1: 90-day window, refunds, serial limit; no fee)', () => {
  const view = (w: World, rule = DEFAULT_COMPLAINT_RULE) => computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), SELLER, rule).complaints;

  it('weighs a complaint by what the complainer paid in the 90 days before it, minus refunds since', () => {
    const w = new World();
    w.agent(SELLER, sellerWallet);
    w.pay(r2, sellerWallet, 100, { ts: AS_OF - 200 * DAY }); // before the window: does not count
    w.pay(r2, sellerWallet, 20);
    w.pay(sellerWallet, r2, 5); // partial refund
    w.rate(r2, SELLER, -50);
    w.pay(r2, sellerWallet, 70); // after the complaint: adds nothing
    const c = view(w);
    expect(c.ruleId).toBe('complaint-window-refund-serial-v1');
    expect(c.items).toHaveLength(1);
    expect(c.items[0]).toMatchObject({ rater: r2, value: -50, status: 'open', paidUsd: 20, refundedUsd: 5, endedAt: null });
    expect(c.items[0]!.weightUsd).toBeCloseTo(15, 12);
    expect(c.open).toEqual({ count: 1, clusters: 1, weightUsd: 15 });
  });

  it('rating again moves the window', () => {
    const w = new World();
    w.agent(SELLER, sellerWallet);
    w.pay(r2, sellerWallet, 20, { ts: AS_OF - 150 * DAY });
    w.rate(r2, SELLER, -50, { ts: AS_OF - 140 * DAY }); // counts $20
    expect(view(w).open.weightUsd).toBe(20);
    w.pay(r2, sellerWallet, 7);
    w.rate(r2, SELLER, -60); // the update: the window is now the 90 days before this rating
    expect(view(w).items[0]).toMatchObject({ status: 'open', weightUsd: 7, value: -60 });
  });

  it('a full refund resolves it: zero weight, still visible with its text and the seller’s response', () => {
    const w = example();
    w.ratings[w.ratings.length - 1]!.feedbackURI = 'ipfs://complaint';
    w.respond(sellerWallet, r2, SELLER, w.ratings[w.ratings.length - 1]!.feedbackIndex, 'ipfs://answer');
    w.pay(sellerWallet, r2, 20, { ts: AS_OF - 200 });
    const c = view(w);
    expect(c.items[0]).toMatchObject({ status: 'resolved-refund', weightUsd: 0, endedAt: AS_OF - 200, feedbackURI: 'ipfs://complaint' });
    expect(c.items[0]!.responses).toEqual([{ responder: sellerWallet, responseURI: 'ipfs://answer', responseHash: expect.any(String), at: AS_OF - 300 }]);
    expect(c.open.count).toBe(0);
    expect(c.resolved).toEqual({ count: 1, byRefund: 1, byWithdrawal: 0, byChangedRating: 0 });
  });

  it('stops counting when the customer withdraws it or changes it to a rating ≥ 0', () => {
    const w = example();
    w.withdraw(r2, SELLER);
    expect(view(w).items[0]).toMatchObject({ status: 'withdrawn', weightUsd: 0, value: -50, endedAt: AS_OF - 400 });
    const v = example();
    v.rate(r2, SELLER, 10, { ts: AS_OF - 100 });
    expect(view(v).items[0]).toMatchObject({ status: 'turned-non-negative', weightUsd: 0, endedAt: AS_OF - 100 });
    expect(view(v).resolved.byChangedRating).toBe(1);
  });

  it('an update through the ratings contract (revoke + new feedback in one transaction) is not a withdrawal', () => {
    const w = example();
    w.rateViaContract(r2, SELLER, -60);
    const c = view(w);
    expect(c.items[0]).toMatchObject({ status: 'open', value: -60, endedAt: null });
    expect(c.resolved.count).toBe(0);
    // Three such updates elsewhere do not count as ended complaints for the serial limit.
    const v = new World();
    const upd = A('updater');
    for (let i = 0; i < 3; i++) {
      v.agent(BigInt(100 + i), A(`s${i}`));
      v.pay(upd, A(`s${i}`), 10);
      v.rate(upd, BigInt(100 + i), -10);
      v.rateViaContract(upd, BigInt(100 + i), -20);
    }
    v.agent(SELLER, sellerWallet);
    v.pay(upd, sellerWallet, 25);
    v.rate(upd, SELLER, -100);
    expect(view(v).items[0]).toMatchObject({ status: 'open', weightUsd: 25 });
    // A plain withdrawal (no new feedback in its transaction) still ends a complaint.
    w.withdraw(r2, SELLER);
    expect(view(w).items[0]).toMatchObject({ status: 'withdrawn' });
  });

  it('gives an unpaid complaint no weight', () => {
    const w = example();
    const troll = A('troll');
    w.rate(troll, SELLER, -100);
    const c = view(w);
    expect(c.items.find((i) => i.rater === troll)).toMatchObject({ status: 'unpaid', weightUsd: 0 });
    expect(c.notCounted.unpaid).toBe(1);
  });

  it('serial limit: after c = 3 ended complaints in 180 days, the next complaint weighs 0 (and clears after 180 days)', () => {
    const w = new World();
    const serial = A('serial');
    for (let i = 0; i < 3; i++) {
      const s = A(`victim${i}`);
      w.agent(BigInt(100 + i), s);
      w.pay(serial, s, 10, { ts: AS_OF - 100 * DAY });
      w.rate(serial, BigInt(100 + i), -100, { ts: AS_OF - 99 * DAY });
      w.pay(s, serial, 10, { ts: AS_OF - 98 * DAY }); // refunded: an ended complaint
    }
    w.agent(SELLER, sellerWallet);
    w.pay(serial, sellerWallet, 25);
    w.rate(serial, SELLER, -100);
    const c = view(w);
    expect(c.items[0]).toMatchObject({ status: 'serial-limit', weightUsd: 0, paidUsd: 25 });
    expect(c.notCounted.serialLimit).toBe(1);
    // Rated again 198 days after those complaints ended: the limit has cleared.
    w.pay(serial, sellerWallet, 30, { ts: AS_OF + 100 * DAY });
    w.rate(serial, SELLER, -90, { ts: AS_OF + 100 * DAY });
    const later = computePublicView(prepareRepInputs(w.inputs(AS_OF + 200 * DAY), REP_V2_1_CONFIG), SELLER).complaints;
    expect(later.items[0]).toMatchObject({ status: 'open', weightUsd: 30 });
  });

  it('serial limit grows with the number of sellers paid: c = max(3, ⌊sellers ÷ 20⌋)', () => {
    const w = new World();
    const heavy = A('heavy');
    for (let i = 0; i < 80; i++) w.pay(heavy, A(`shop${i}`), 1, { ts: AS_OF - 50 * DAY }); // 80 sellers paid ≥ $1 → c = 4
    for (let i = 0; i < 3; i++) {
      const s = A(`v${i}`);
      w.agent(BigInt(100 + i), s);
      w.pay(heavy, s, 10, { ts: AS_OF - 40 * DAY });
      w.rate(heavy, BigInt(100 + i), -100, { ts: AS_OF - 39 * DAY });
      w.withdraw(heavy, BigInt(100 + i), { ts: AS_OF - 38 * DAY });
    }
    w.agent(SELLER, sellerWallet);
    w.pay(heavy, sellerWallet, 25);
    w.rate(heavy, SELLER, -100);
    expect(view(w).items[0]).toMatchObject({ status: 'open', weightUsd: 25 });
  });

  it('new-agent filter: avoid sellers with open complaints from ≥ 3 distinct clusters in 90 days', () => {
    const w = example(); // one open complaint (r2)
    expect(view(w).avoidForNewAgents).toBe(false);
    for (const n of ['c1', 'c2']) {
      w.pay(A(n), sellerWallet, 3);
      w.rate(A(n), SELLER, -20);
    }
    expect(view(w).avoidForNewAgents).toBe(true);
    // Complainers funded by one funder are one cluster.
    const v = example();
    for (const n of ['d1', 'd2']) {
      v.pay(A('one-funder'), A(n), 50);
      v.pay(A(n), sellerWallet, 3);
      v.rate(A(n), SELLER, -20);
    }
    expect(view(v).open.count).toBe(3);
    expect(view(v).open.clusters).toBe(2);
    expect(view(v).avoidForNewAgents).toBe(false);
  });

  it('can be replaced in one place: a custom rule changes complaints and the own view together', () => {
    const halve: RepComplaintRule = {
      id: 'test-halve',
      description: 'half weight',
      assess: (p, rater, agentId) => {
        const v = WINDOW_REFUND_SERIAL_COMPLAINT_RULE.assess(p, rater, agentId);
        return v && { ...v, weightWad: v.weightWad / 2n };
      },
    };
    const p = prepareRepInputs(example().inputs(), REP_V2_1_CONFIG);
    expect(computePublicView(p, SELLER, halve).complaints.open.weightUsd).toBeCloseTo(10, 12);
    expect(computeOwnView(p, b, SELLER, halve).raters.find((r) => r.rater === r2)!.weightUsd).toBeCloseTo(10, 12);
  });
});

describe('public facts (unverified activity, never a score)', () => {
  it('reports volume, paying customers, clusters, age and refund rate', () => {
    const w = example();
    w.pay(sellerWallet, r2, 5);
    w.pay(A('old'), sellerWallet, 30, { ts: AS_OF - 120 * DAY });
    const f = computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), SELLER).publicFacts;
    expect(f.label).toMatch(/not a score/);
    expect(f.volumeAllTimeUsd).toBeCloseTo(100, 12);
    expect(f.volumeWindowUsd).toBeCloseTo(70, 12);
    expect(f.payingCustomers).toBe(3);
    expect(f.customerClusters).toBe(3);
    expect(f.volumeClusterCappedUsd).toBeCloseTo(95, 12);
    expect(f.refundRate).toBeCloseTo(5 / 100, 12);
    expect(f.firstSeenAt).toBe(AS_OF - 120 * DAY);
    expect(f.ageDays).toBeCloseTo(120, 12);
  });

  it('caps each funding cluster at κ and merges accounts of one owner', () => {
    const w = new World();
    w.agent(SELLER, sellerWallet);
    const owner = A('whale');
    for (let i = 0; i < 3; i++) {
      w.account(A(`whale-acc${i}`), owner);
      w.pay(A(`whale-acc${i}`), sellerWallet, 2000);
    }
    w.pay(A('small'), sellerWallet, 10);
    const f = computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), SELLER).publicFacts;
    expect(f.payingCustomers).toBe(4);
    expect(f.customerClusters).toBe(2);
    expect(f.volumeClusterCappedUsd).toBeCloseTo(2510, 9);
  });
});

describe('principal funder and clusters', () => {
  it('takes the largest inflow before the first outbound transfer, ignoring infrastructure', () => {
    const w = new World();
    const x = A('x');
    w.pay(A('dust'), x, 0.11);
    w.pay(A('relay'), x, 500);
    w.pay(A('real'), x, 60);
    w.pay(x, A('shop'), 1);
    w.pay(A('late'), x, 1000); // after the first outbound: ignored
    w.lists.infrastructure.push(A('relay'));
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    expect(repPrincipalFunder(p, x)).toBe(A('real'));
    const y = A('y');
    expect(repPrincipalFunder(p, y)).toBeNull();
    const c = repFundingClusters(p, [x, y]);
    expect(c.get(x)).not.toBe(c.get(y));
  });
});

describe('ranking', () => {
  it('ranks by the own view when the reader has history', () => {
    const w = example();
    const OTHER = 8n;
    const otherWallet = A('other');
    w.agent(OTHER, otherWallet);
    w.pay(r1, otherWallet, 50);
    w.rate(r1, OTHER, 90);
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    const ranked = rankSellers(p, { buyer: b, agentIds: [SELLER, OTHER] });
    expect(ranked.mode).toBe('own-view');
    expect(ranked.reports.map((r) => r.agentId)).toEqual([OTHER, SELLER]);
  });

  it('regression H1: no mean-only ranking — an unconnected +100 does not lift a seller in anyone’s view', () => {
    const w = example();
    const NEW = 9n;
    w.agent(NEW, A('new'));
    const fan = A('fan');
    w.pay(fan, A('new'), 1000);
    w.rate(fan, NEW, 100); // a perfect mean, but the fan shares no seller with the reader
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    const ranked = rankSellers(p, { buyer: b, agentIds: [NEW, SELLER] });
    expect(ranked.reports[0]!.agentId).toBe(SELLER); // 3.2 > 0
    expect(ranked.reports[1]!.ownView!.score).toBe(0);
    for (const n of ['c1', 'c2']) {
      w.pay(A(n), sellerWallet, 3);
      w.rate(A(n), SELLER, -20);
    }
    const anon = rankSellers(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), { buyer: null, agentIds: [SELLER, NEW] });
    expect(anon.mode).toBe('complaints-only');
    // no score; the seller to avoid for new agents (3 complaint clusters) moves after the other one
    expect(anon.reports.map((r) => r.agentId)).toEqual([NEW, SELLER]);
    expect(anon.reports.every((r) => r.ownView === null)).toBe(true);
  });
});

describe('streams, dedupe and recomputation', () => {
  it('counts one stream per chain on Arc and never the same log twice', () => {
    const ARC = 5042002;
    const w = new World(ARC, ARC_USDC_ERC20, 6);
    w.agent(SELLER, sellerWallet);
    const t = w.pay(r2, sellerWallet, 20);
    // The same movement reported by the system emitter in 18 decimals: a second stream.
    w.transfers.push({ ...t, emitter: ARC_NATIVE_USDC_EMITTER, logIndex: 1, value: t.value * 10n ** 12n });
    w.transfers.push({ ...t }); // an exact duplicate row
    w.rate(r2, SELLER, -10);
    const ratingSource = REP_V2_1_CONFIG.chains[ARC]!.ratingSource;
    w.ratings.forEach((r) => (r.source = ratingSource));
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    expect(p.flows).toHaveLength(1);
    expect(p.diagnostics).toMatchObject({ duplicateTransfers: 1, transfersOutsideStream: 1 });
    expect(computePublicView(p, SELLER).complaints.open.weightUsd).toBeCloseTo(20, 12);
    // Switching the chain to the 18-decimal emitter counts that stream instead — still once.
    const native = cfg({ chains: { [ARC]: { ...REP_V2_1_CONFIG.chains[ARC]!, usdcStream: { emitter: ARC_NATIVE_USDC_EMITTER, decimals: 18 } } } });
    const q = prepareRepInputs(w.inputs(), native);
    expect(q.flows).toHaveLength(1);
    expect(computePublicView(q, SELLER).complaints.open.weightUsd).toBeCloseTo(20, 12);
  });

  it('ignores ratings from any other source and data after asOf', () => {
    const w = example();
    w.ratings.push({ ...w.ratings[0]!, source: A('elsewhere'), rater: A('x'), blockNumber: 10_000n });
    w.pay(r2, sellerWallet, 1000, { ts: AS_OF + 1 });
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    expect(p.diagnostics.ratingsOutsideSource).toBe(1);
    expect(computePublicView(p, SELLER).complaints.open.weightUsd).toBeCloseTo(20, 12);
  });

  it('round-trips the inputs through JSON and recomputes the same report', () => {
    const inputs = example().inputs();
    const json = JSON.parse(JSON.stringify(repInputsToJson(inputs)));
    const again = repInputsFromJson(json);
    const a = evaluateSeller(prepareRepInputs(inputs, REP_V2_1_CONFIG), { buyer: b, agentId: SELLER });
    const c = evaluateSeller(prepareRepInputs(again, REP_V2_1_CONFIG), { buyer: b, agentId: SELLER });
    expect(c).toEqual(a);
    expect(() => repInputsFromJson({ ...json, transfers: [{ ...json.transfers[0], value: 1 }] })).toThrow(/decimal integer/);
  });
});
