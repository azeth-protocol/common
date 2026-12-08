/**
 * The complaint rule — the ONE place that decides whether a negative rating
 * counts, how much it weighs, and how it ended. Replace `DEFAULT_COMPLAINT_RULE`
 * (or pass another `RepComplaintRule` to the evaluators) to change the rule;
 * nothing else in the library inspects complaint histories.
 */
import type { RepAddress } from './config.js';
import type { RepComplaintStatus, RepLogPosition } from './types.js';
import { comparePos, ratingFlows, usdToWad, type RepPrepared, type RepRatingStep } from './prepare.js';

/** The rule's verdict on the latest complaint of one customer about one seller. */
export interface RepComplaintVerdict {
  rater: RepAddress;
  agentId: bigint;
  status: RepComplaintStatus;
  /** Weight (18-decimal USD); 0 unless status is 'open'. */
  weightWad: bigint;
  /** The complaint's value in [−100, 0). */
  value: number;
  ratedAt: number;
  ratedPos: RepLogPosition;
  endedAt: number | null;
  feedbackIndex: bigint;
  paidWad: bigint;
  refundedWad: bigint;
  /** The rating event that made (or last updated) the complaint, for display. */
  step: RepRatingStep;
}

/** A complaint rule. Must be pure and deterministic. */
export interface RepComplaintRule {
  /** Stable identifier, published with every result. */
  readonly id: string;
  /** One plain sentence. */
  readonly description: string;
  /** Verdict on the latest complaint `rater` made about `agentId`; null if it never complained. */
  assess(p: RepPrepared, rater: RepAddress, agentId: bigint): RepComplaintVerdict | null;
}

/** One complaint from start to end. */
interface Episode {
  /** Latest negative rating of the episode (updates move the window). */
  step: RepRatingStep;
  endedAt: number | null;
  endPos: RepLogPosition | null;
  endKind: 'refund' | 'withdrawn' | 'turned-non-negative' | null;
  paidWad: bigint;
  refundedWad: bigint;
  weightWad: bigint;
}

const AFTER_EVERYTHING: RepLogPosition = { blockNumber: 2n ** 255n, logIndex: 0 };

/**
 * Every complaint episode of `rater` about `agentId`, in order. An episode opens
 * with a negative rating; a later negative rating updates it (and moves its
 * window); it ends at a withdrawal, at a rating ≥ 0, or when refunds since the
 * window started reach what the window counted ("resolved by refund").
 */
function episodes(p: RepPrepared, rater: RepAddress, agentId: bigint): Episode[] {
  const steps = p.ratingHistory.get(agentId.toString())?.get(rater) ?? [];
  const out: Episode[] = [];
  let open: Episode | null = null;
  const settle = (ep: Episode, until: RepLogPosition): boolean => {
    // Weight of the episode's latest rating; ends by refund if refunds before `until` reach what it paid.
    const fl = ratingFlows(p, rater, agentId, ep.step.timestamp, ep.step);
    ep.paidWad = fl.paidWad;
    ep.refundedWad = fl.refundedWad;
    ep.weightWad = fl.weightWad;
    if (fl.paidWad === 0n) return false;
    let back = 0n;
    for (const r of fl.refunds) {
      back += r.wad;
      if (back >= fl.paidWad) {
        if (comparePos(r, until) >= 0) return false;
        // Refunded already before the rating: it ends at the rating itself.
        const atRating = comparePos(r, ep.step) < 0;
        ep.endedAt = atRating ? ep.step.timestamp : r.timestamp;
        ep.endPos = atRating ? ep.step : r;
        ep.endKind = 'refund';
        return true;
      }
    }
    return false;
  };
  for (const s of steps) {
    if (open && settle(open, s)) open = null;
    if (s.kind === 'rated' && s.value < 0) {
      if (open) open.step = s;
      else {
        open = { step: s, endedAt: null, endPos: null, endKind: null, paidWad: 0n, refundedWad: 0n, weightWad: 0n };
        out.push(open);
      }
    } else if (open && (s.kind === 'withdrawn' || s.value >= 0)) {
      open.endedAt = s.timestamp;
      open.endPos = s;
      open.endKind = s.kind === 'withdrawn' ? 'withdrawn' : 'turned-non-negative';
      open = null;
    }
  }
  if (open) settle(open, AFTER_EVERYTHING);
  return out;
}

/** Ended complaints of `rater` (about any seller) that ended in (from, before). */
function endedComplaintsBetween(p: RepPrepared, rater: RepAddress, fromTs: number, before: RepLogPosition): number {
  let n = 0;
  for (const agentKey of p.ratedAgents.get(rater) ?? []) {
    for (const ep of episodes(p, rater, BigInt(agentKey))) {
      if (ep.endedAt !== null && ep.endPos && ep.endedAt > fromTs && comparePos(ep.endPos, before) < 0) n++;
    }
  }
  return n;
}

/** Distinct payees `rater` paid at least `minUsd` in (fromTs, before) (infrastructure excluded). */
function sellersPaidBetween(p: RepPrepared, rater: RepAddress, fromTs: number, before: RepLogPosition, minUsd: number): number {
  const by = new Map<RepAddress, bigint>();
  for (const f of p.outBy.get(rater) ?? []) {
    if (f.timestamp <= fromTs || comparePos(f, before) >= 0 || p.infrastructure.has(f.to)) continue;
    by.set(f.to, (by.get(f.to) ?? 0n) + f.wad);
  }
  const min = usdToWad(minUsd);
  let n = 0;
  for (const v of by.values()) if (v >= min) n++;
  return n;
}

/**
 * `rep-v2.1` complaint rule (COMPLAINTS.md rules 1–3):
 * 1. A complaint weighs what the customer paid the seller's wallets in the 90 days
 *    before it, minus what the seller paid back since that window started.
 * 2. It counts while that weight is positive and it is not withdrawn; a full refund
 *    resolves it (weight 0, still visible).
 * 3. It weighs 0 if the customer already had c ended complaints (any seller) in the
 *    180 days before it, c = max(3, ⌊sellers paid ≥ $1 in those 180 days ÷ 20⌋).
 */
export const WINDOW_REFUND_SERIAL_COMPLAINT_RULE: RepComplaintRule = {
  id: 'complaint-window-refund-serial-v1',
  description:
    'A complaint weighs what the customer paid the seller in the 90 days before complaining, minus refunds since; a full refund or a withdrawal ends it; an account with c ended complaints in 180 days (c = max(3, sellers paid ÷ 20)) is not counted again.',
  assess(p, rater, agentId) {
    const eps = episodes(p, rater, agentId);
    const ep = eps[eps.length - 1];
    if (!ep) return null;
    const base = {
      rater,
      agentId,
      value: ep.step.value,
      ratedAt: ep.step.timestamp,
      ratedPos: ep.step as RepLogPosition,
      endedAt: ep.endedAt,
      feedbackIndex: ep.step.feedbackIndex,
      paidWad: ep.paidWad,
      refundedWad: ep.refundedWad,
      step: ep.step,
    };
    if (ep.endKind === 'refund') return { ...base, status: 'resolved-refund', weightWad: 0n };
    if (ep.endKind === 'withdrawn') return { ...base, status: 'withdrawn', weightWad: 0n };
    if (ep.endKind === 'turned-non-negative') return { ...base, status: 'turned-non-negative', weightWad: 0n };
    const min = usdToWad(p.config.minRatingWeightUsd);
    if (ep.weightWad === 0n || ep.weightWad < min) return { ...base, status: 'unpaid', weightWad: 0n };
    const sl = p.config.serialLimit;
    const from = ep.step.timestamp - sl.lookbackSeconds;
    const ended = endedComplaintsBetween(p, rater, from, ep.step);
    const c = Math.max(sl.minEnded, Math.floor(sellersPaidBetween(p, rater, from, ep.step, sl.minPaidPerSellerUsd) / sl.sellersPerEnded));
    if (ended >= c) return { ...base, status: 'serial-limit', weightWad: 0n };
    return { ...base, status: 'open', weightWad: ep.weightWad };
  },
};

/** The complaint rule the server and SDK use unless told otherwise. */
export const DEFAULT_COMPLAINT_RULE: RepComplaintRule = WINDOW_REFUND_SERIAL_COMPLAINT_RULE;
