/** Adversarial scenarios named after DECISION.md §5.1 (reader-side attacks only). */
import { describe, it, expect } from 'vitest';
import { computeOwnView, computePublicView, prepareRepInputs, repFundingClusters, REP_V2_1_CONFIG } from '../../src/index.js';
import { A, AS_OF, World } from './world.js';

const S = 5n;
const seller = A('seller');
const reader = A('reader');
const hub = A('hub');

function base(): World {
  const w = new World();
  w.agent(S, seller);
  w.agent(50n, hub);
  w.pay(reader, hub, 40);
  w.pay(reader, A('shop'), 10);
  return w;
}

const view = (w: World, list?: (w: World) => void) => {
  if (list) list(w);
  return computeOwnView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), reader, S);
};

describe('§5.1 #1 / #15: a payment settled by a payment service is credited to the payer the log names', () => {
  it('the paying customer can complain; the service that submitted the transaction gets nothing', () => {
    const w = base();
    const customer = A('customer');
    // Reserved-slot settlement: the facilitator submits the tx, the USDC log says customer → seller.
    w.pay(customer, seller, 25);
    w.rate(customer, S, -100);
    const facilitator = A('facilitator');
    w.rate(facilitator, S, -100); // the submitter never paid
    const c = computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), S).complaints;
    expect(c.items.find((i) => i.rater === customer)).toMatchObject({ status: 'open', weightUsd: 25 });
    expect(c.items.find((i) => i.rater === facilitator)).toMatchObject({ status: 'unpaid', weightUsd: 0 });
  });
});

describe('§5.1 #11: a Sybil fleet against an own view', () => {
  it('50 fake accounts weigh at most what they paid the reader’s sellers', () => {
    const w = base();
    for (let i = 0; i < 50; i++) {
      const s = A(`sybil${i}`);
      w.pay(s, A('shop'), 0.5); // $25 into the reader's sellers in total
      w.pay(s, seller, 10_000); // free if the seller is the attacker's
      w.rate(s, S, 100);
    }
    const v = view(w);
    expect(v.ratingWeightUsd).toBeLessThanOrEqual(25 + 1e-9);
    expect(v.ratingWeightUsd).toBeCloseTo(10, 9); // capped by the reader's own $10 at the shop
  });
});

describe('§5.1 #12 / #13: an attacker-run (or operator-run) seller the reader pays', () => {
  const attack = (w: World) => {
    for (let i = 0; i < 50; i++) {
      const s = A(`hubsybil${i}`);
      w.pay(s, hub, 1e6); // recycled money: the hub is the attacker's
      w.pay(s, seller, 1e6);
      w.rate(s, S, 100);
    }
  };
  it('without the per-seller cap 50 Sybils would get 50× the reader’s spend at the hub; with it, at most that spend', () => {
    const v = view(base(), attack);
    expect(v.ratingWeightUsd).toBeCloseTo(40, 9); // = the reader's own $40 at the hub, not 50 × $40
    expect(v.bridges).toHaveLength(1);
    expect(v.bridges[0]).toMatchObject({ bridge: hub, lambda: 40 / (50 * 40) });
  });
  it('publishing the hub as an operator service removes it as a bridge entirely', () => {
    const w = base();
    attack(w);
    w.lists.operatorServices.agentIds.push(50n);
    const v = view(w);
    expect(v.ratingWeightUsd).toBe(0);
    expect(v.score).toBe(0);
  });
});

describe('§5.1 #14: dust front-running of funder clustering', () => {
  it('a $0.11 dust transfer before the real funding does not merge honest customers', () => {
    const w = base();
    const honest = [0, 1, 2, 3].map((i) => A(`honest${i}`));
    honest.forEach((h, i) => {
      w.pay(A('attacker'), h, 0.11);
      w.pay(A(`funder${i}`), h, 60);
      w.pay(h, seller, 20);
    });
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    expect(new Set(repFundingClusters(p, honest).values()).size).toBe(4);
    expect(computePublicView(p, S).publicFacts.customerClusters).toBe(4);
  });
});

describe('§5.1 #16: phantom self-transfer transferFrom(T, T, X)', () => {
  it('is ignored', () => {
    const w = base();
    w.pay(seller, seller, 1e6);
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    expect(p.diagnostics.selfTransfers).toBe(1);
    expect(computePublicView(p, S).publicFacts.volumeAllTimeUsd).toBe(0);
  });
});

describe('§5.1 #17: the seller refunds a critic to silence it', () => {
  it('the complaint stops counting and the seller pays for it with the refund', () => {
    const w = base();
    const critic = A('critic');
    w.pay(critic, seller, 30);
    w.rate(critic, S, -80);
    const before = computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), S);
    w.pay(seller, critic, 30);
    const after = computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), S);
    expect(before.complaints.open.weightUsd).toBe(30);
    expect(after.complaints.open.weightUsd).toBe(0);
    expect(after.complaints.items[0]!.status).toBe('resolved-refund');
    expect(after.publicFacts.refundRate).toBe(1);
  });
});

describe('§5.1 #18: re-pointing agentWallet to reset ratings', () => {
  it('does not reset: payments to the old wallet still count, the complaint survives', () => {
    const w = base();
    const critic = A('critic');
    w.pay(critic, seller, 30);
    w.rate(critic, S, -80);
    w.setWallet(S, A('fresh-wallet'));
    w.pay(A('later'), seller, 99); // sent to the OLD wallet after the switch: not the agent's any more
    const c = computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), S);
    expect(c.complaints.open.weightUsd).toBe(30);
    expect(c.publicFacts.volumeAllTimeUsd).toBe(30);
    // A refund from the NEW wallet still cancels it: both wallets are the agent's at their time.
    w.pay(A('fresh-wallet'), critic, 30);
    expect(computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), S).complaints.open.weightUsd).toBe(0);
  });
});

describe('§5.1 #19 / §5.3 hub buying: spending at a popular honest seller', () => {
  it('reaches the reader’s view only up to the reader’s own spend at that seller', () => {
    const w = base();
    const buyerOfHub = A('hubshopper');
    w.pay(buyerOfHub, hub, 5_000); // real purchases at the popular seller
    w.pay(buyerOfHub, seller, 5_000);
    w.rate(buyerOfHub, S, 100);
    const v = view(w);
    expect(v.ratingWeightUsd).toBeCloseTo(40, 9);
  });
});

describe('§5.3: self-promotion through the seller’s own accounts', () => {
  it('the seller paying itself is not a customer, and its praise is excluded as linked', () => {
    const w = new World();
    const owner = A('seller-owner');
    const account = A('seller-account');
    w.account(account, owner, S);
    w.agent(S, account, account);
    w.pay(reader, A('shop'), 10);
    const sock = A('sock');
    w.account(sock, owner);
    w.pay(sock, A('shop'), 10);
    w.pay(sock, account, 500);
    w.rate(sock, S, 100);
    const p = prepareRepInputs(w.inputs(), REP_V2_1_CONFIG);
    expect(computeOwnView(p, reader, S).ratingWeightUsd).toBe(0);
    expect(computePublicView(p, S).publicFacts.payingCustomers).toBe(0);
  });
});

describe('griefing (P3): a complaint costs the complainer what it paid, and the seller keeps it', () => {
  it('a competitor must pay the victim to complain, and the weight never exceeds that payment', () => {
    const w = base();
    const rival = A('rival');
    w.pay(rival, seller, 15, { ts: AS_OF - 10 });
    w.rate(rival, S, -100);
    const c = computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), S);
    expect(c.complaints.open.weightUsd).toBe(15);
    expect(c.publicFacts.volumeAllTimeUsd).toBe(15);
  });
});

describe('new-agent filter: three cheap complainers cannot trip it', () => {
  const trio = (usd: number) => {
    const w = base();
    for (let i = 0; i < 3; i++) {
      const acct = A(`cheap${i}`);
      w.pay(A(`exchange${i}`), acct, 5); // separately funded: three funding clusters
      w.pay(acct, seller, usd);
      w.rate(acct, S, -100);
    }
    return computePublicView(prepareRepInputs(w.inputs(), REP_V2_1_CONFIG), S).complaints;
  };
  it('three separately funded accounts paying cents: the complaints are open but the filter is not tripped', () => {
    const c = trio(0.05);
    expect(c.open.count).toBe(3); // complaints still count at any positive weight
    expect(c.open.clusters).toBe(3);
    expect(c.avoidForNewAgents).toBe(false);
  });
  it('three paying at least a dollar each do trip it', () => {
    const c = trio(1);
    expect(c.open.clusters).toBe(3);
    expect(c.avoidForNewAgents).toBe(true);
  });
});
