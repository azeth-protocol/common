/** Property tests for the bounds DECISION.md §4.5 proves, on seeded random markets. */
import { describe, it, expect } from 'vitest';
import {
  ARC_NATIVE_USDC_EMITTER,
  computeOwnView,
  computePublicView,
  evaluateSeller,
  prepareRepInputs,
  rankSellers,
  REP_V2_1_CONFIG,
  type RepAddress,
} from '../../src/index.js';
import { A, DAY, AS_OF, World, rng, shuffled } from './world.js';

interface Market {
  w: World;
  buyers: RepAddress[];
  sellers: RepAddress[];
  /** window spend reader→seller, for the bound */
  spend: Map<string, number>;
}

/** Random market: Zipf-ish popularity, lognormal-ish spend, 60 % of customers rate. */
function market(seed: number, nSellers = 12, nBuyers = 40): Market {
  const r = rng(seed);
  const w = new World();
  const sellers = Array.from({ length: nSellers }, (_, i) => A(`seller${seed}-${i}`));
  sellers.forEach((s, i) => w.agent(BigInt(i + 1), s));
  const buyers = Array.from({ length: nBuyers }, (_, j) => A(`buyer${seed}-${j}`));
  const spend = new Map<string, number>();
  for (const b of buyers) {
    const k = 1 + Math.floor(r() * 5);
    for (let n = 0; n < k; n++) {
      const i = Math.min(nSellers - 1, Math.floor(nSellers * r() * r()));
      const x = Math.round((1 + 60 * r() * r()) * 100) / 100;
      const old = r() < 0.2;
      w.pay(b, sellers[i]!, x, { ts: old ? AS_OF - 150 * DAY : AS_OF - Math.floor(r() * 80 * DAY) });
      if (!old) spend.set(`${b}>${sellers[i]}`, (spend.get(`${b}>${sellers[i]}`) ?? 0) + x);
      if (r() < 0.6) w.rate(b, BigInt(i + 1), Math.round((r() * 200 - 100) * 10) / 10);
    }
  }
  return { w, buyers, sellers, spend };
}

describe('P4: in an own view, attacker accounts never weigh more than they paid the reader’s sellers', () => {
  it('holds on 300 random attacks (1–50 Sybils, random spend, half with an attacker-run seller among the reader’s)', () => {
    const r = rng(4242);
    let trials = 0;
    let reached = 0;
    let tight = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const base = market(seed);
      const readers = base.buyers.filter((b) => [...base.spend.keys()].filter((k) => k.startsWith(`${b}>`)).length >= 2).slice(0, 4);
      for (const b of readers) {
        for (let t = 0; t < 5; t++) {
          const w = market(seed).w; // fresh copy
          const target = 99n;
          const pstar = A(`pstar${seed}`);
          w.agent(target, pstar);
          const known = base.sellers.filter((s) => (base.spend.get(`${b}>${s}`) ?? 0) > 0);
          const hub = t % 2 === 1 ? known[Math.floor(r() * known.length)]! : null; // attacker-run seller the reader pays
          const k = [1, 3, 10, 50][Math.floor(r() * 4)]!;
          let paidIntoHonest = 0;
          for (let i = 0; i < k; i++) {
            const s = A(`sybil${seed}-${t}-${i}`);
            for (const q of known) {
              if (q === hub) continue;
              const x = Math.round(r() * 2 * (base.spend.get(`${b}>${q}`) ?? 0) * 100) / 100;
              if (x > 0) {
                w.pay(s, q, x);
                paidIntoHonest += x;
              }
            }
            if (hub) w.pay(s, hub, 1e6); // free: the attacker's own seller
            w.pay(s, pstar, 1e6); // free: the attacker's own target
            w.rate(s, target, 100);
          }
          const v = computeOwnView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), b, target);
          const attacker = v.raters.reduce((a, x) => a + x.weightUsd, 0); // only Sybils rate the target
          const bound = paidIntoHonest + (hub ? base.spend.get(`${b}>${hub}`)! : 0);
          expect(attacker).toBeLessThanOrEqual(bound + 1e-6);
          if (attacker > 0) reached++;
          if (bound > 0 && attacker > 0.99 * bound) tight++;
          // Excluding the attacker-run seller as an operator service removes the second term.
          if (hub) {
            const ex = w.inputs();
            ex.lists.operatorServices.addresses.push(hub);
            const vx = computeOwnView(prepareRepInputs(ex, REP_V2_1_CONFIG), b, target);
            const ax = vx.raters.reduce((a, x) => a + x.weightUsd, 0);
            expect(ax).toBeLessThanOrEqual(paidIntoHonest + 1e-6);
          }
          trials++;
        }
      }
    }
    expect(trials).toBeGreaterThanOrEqual(240);
    // Not vacuous: most attacks do reach the reader, and the bound is attained in some.
    expect(reached / trials).toBeGreaterThan(0.5);
    expect(tight).toBeGreaterThan(0);
  });
});

describe('bounds on every own view', () => {
  it('score in [−100, 100]; ω ≤ cap; each bridge carries at most what the reader paid it', () => {
    for (let seed = 100; seed < 110; seed++) {
      const m = market(seed);
      const p = prepareRepInputs(m.w.inputs(), REP_V2_1_CONFIG);
      for (const b of m.buyers.slice(0, 10)) {
        for (let id = 1; id <= m.sellers.length; id++) {
          const v = computeOwnView(p, b, BigInt(id));
          if (v.status === 'cold-start') continue;
          expect(v.score!).toBeGreaterThanOrEqual(-100);
          expect(v.score!).toBeLessThanOrEqual(100);
          for (const x of v.raters) expect(x.weightUsd).toBeLessThanOrEqual(x.capUsd + 1e-9);
          for (const q of v.bridges) expect(q.carriedUsd).toBeLessThanOrEqual(q.readerSpendUsd + 1e-9);
          const sumVia = v.raters.flatMap((x) => x.via).reduce((a, x) => a + x.weightUsd, 0);
          const bridged = v.raters.filter((x) => x.kind === 'bridged').reduce((a, x) => a + x.weightUsd, 0);
          expect(sumVia).toBeCloseTo(bridged, 9);
        }
      }
    }
  });
});

describe('complaints: a refund or a withdrawal removes exactly that complaint’s weight', () => {
  it('holds for every complaint of 10 random markets', () => {
    let checked = 0;
    for (let seed = 200; seed < 210; seed++) {
      const m = market(seed);
      for (let id = 1; id <= m.sellers.length; id++) {
        const before = computePublicView(prepareRepInputs(m.w.inputs(), REP_V2_1_CONFIG), BigInt(id)).complaints;
        const counting = before.items.filter((i) => i.status === 'open');
        if (counting.length === 0) continue;
        const target = counting[0]!;
        const others = (c: typeof before) => c.items.filter((i) => i.rater !== target.rater).map((i) => [i.rater, i.status, i.weightUsd]);
        // Full refund of what the complainer paid net.
        const w1 = market(seed).w;
        w1.pay(m.sellers[id - 1]!, target.rater, target.paidUsd - target.refundedUsd);
        const refunded = computePublicView(prepareRepInputs(w1.inputs(), REP_V2_1_CONFIG), BigInt(id)).complaints;
        expect(refunded.items.find((i) => i.rater === target.rater)).toMatchObject({ status: 'resolved-refund', weightUsd: 0 });
        expect(others(refunded)).toEqual(others(before));
        expect(refunded.open.weightUsd).toBeCloseTo(before.open.weightUsd - target.weightUsd, 9);
        // Withdrawal.
        const w2 = market(seed).w;
        w2.withdraw(target.rater, BigInt(id));
        const withdrawn = computePublicView(prepareRepInputs(w2.inputs(), REP_V2_1_CONFIG), BigInt(id)).complaints;
        expect(withdrawn.items.find((i) => i.rater === target.rater)).toMatchObject({ status: 'withdrawn', weightUsd: 0 });
        expect(others(withdrawn)).toEqual(others(before));
        expect(withdrawn.open.weightUsd).toBeCloseTo(before.open.weightUsd - target.weightUsd, 9);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('P3 (griefing): a complaint never weighs more than the complainer paid the seller and did not get back', () => {
    for (let seed = 300; seed < 305; seed++) {
      const m = market(seed);
      for (let id = 1; id <= m.sellers.length; id++) {
        for (const i of computePublicView(prepareRepInputs(m.w.inputs(), REP_V2_1_CONFIG), BigInt(id)).complaints.items) {
          expect(i.weightUsd).toBeLessThanOrEqual(Math.max(0, i.paidUsd - i.refundedUsd) + 1e-9);
        }
      }
    }
  });
});

describe('no transfer is counted twice; results are deterministic', () => {
  it('duplicated rows, a second stream and any input order give identical reports', () => {
    for (let seed = 400; seed < 405; seed++) {
      const m = market(seed);
      const clean = m.w.inputs();
      const r = rng(seed);
      const noisy = m.w.inputs();
      for (const t of clean.transfers) {
        if (r() < 0.3) noisy.transfers.push({ ...t }); // same log twice
        if (r() < 0.3) noisy.transfers.push({ ...t, emitter: ARC_NATIVE_USDC_EMITTER, logIndex: t.logIndex + 1, value: t.value * 10n ** 12n }); // other stream
      }
      noisy.transfers = shuffled(noisy.transfers, r);
      noisy.ratings = shuffled(noisy.ratings, r);
      noisy.agentWallets = shuffled(noisy.agentWallets, r);
      noisy.agentOwners = shuffled(noisy.agentOwners, r);
      const pc = prepareRepInputs(clean, REP_V2_1_CONFIG);
      const pn = prepareRepInputs(noisy, REP_V2_1_CONFIG);
      expect(pn.flows.map((f) => f.key)).toEqual(pc.flows.map((f) => f.key));
      const ids = m.sellers.map((_, i) => BigInt(i + 1));
      for (const b of [...m.buyers.slice(0, 5), null]) {
        expect(rankSellers(pn, { buyer: b, agentIds: ids })).toEqual(rankSellers(pc, { buyer: b, agentIds: ids }));
      }
      for (const id of ids) expect(evaluateSeller(pn, { buyer: m.buyers[0]!, agentId: id })).toEqual(evaluateSeller(pc, { buyer: m.buyers[0]!, agentId: id }));
    }
  });
});
