"""Dump deterministic cases from sim2.py / sim4_complaints.py for the TypeScript port (read-only use of the sims)."""
import json, os, random, sys
# Usage (from this directory): python3 -I make_rep_sim_cases.py rep-sim-cases.json
SIM = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', '..', 'temp', 'reputation-design', 'sim')
sys.path.insert(0, SIM)
import sim2, sim4_complaints as sim4

def exact(x):  # shortest round-trip decimal string of the float (parsed to 18-decimal fixed point in TS)
    return repr(float(x))

out = {}
# ---- sim2 market personal scores ----
s2 = []
for seed in (900, 901):
    mk = sim2.Market(seed=seed)
    readers = [b for b in mk.buyers if len(mk.K(b)) >= 3][:4]
    cases = []
    for b in readers:
        beta = sum(mk.K(b).values()); w0 = 0.25 * beta
        for p in mk.providers:
            sc, sw = sim2.personal_score(mk.w, mk.rating, b, p, w0)
            scx, swx = sim2.personal_score(mk.w, mk.rating, b, p, w0, excluded=frozenset({'p0'}))
            cases.append({'reader': b, 'target': p, 'score': sc, 'weight': sw, 'scoreExclP0': scx, 'weightExclP0': swx})
    s2.append({'seed': seed, 'edges': [[b, p, exact(x)] for (b, p), x in mk.w.items()],
               'ratings': [[r, p, exact(v)] for (r, p), v in mk.rating.items()], 'cases': cases})
out['sim2Markets'] = s2

# ---- sim2 S4 attack instances (same generator as s4_flow, market 900, first 3 readers) ----
rng = random.Random(4242)
mk = sim2.Market(seed=900)
hub = 'p0'
atk = []
readers = [b for b in mk.buyers if len(mk.K(b)) >= 3]
for b in readers[:2]:
    Kb = mk.K(b); beta = sum(Kb.values())
    for trial in range(20):
        adversarial_hub = (trial % 2 == 1) and hub in Kb
        k = rng.choice([1, 3, 10, 50]); m = rng.uniform(0, 1.5 * beta)
        w = dict(mk.w); ratings = dict(mk.rating)
        honest_K = [p for p in Kb if not (adversarial_hub and p == hub)]
        spend_honest = 0.0; extra = []
        for i in range(k):
            s = f's{i}'; budget = m / k
            for p in rng.sample(honest_K, len(honest_K)):
                x = min(budget, rng.uniform(0, 2 * Kb[p]))
                if x > 0:
                    w[(s, p)] = w.get((s, p), 0) + x; budget -= x; spend_honest += x
                    extra.append([s, p, exact(x)])
            if adversarial_hub:
                w[(s, hub)] = 1e6; extra.append([s, hub, exact(1e6)])
            w[(s, 'pstar')] = 1e6; extra.append([s, 'pstar', exact(1e6)])
            ratings[(s, 'pstar')] = 100.0
        om = sim2.personal_weights(w, ratings, b, 'pstar')
        unc = sum(sim2.personal_weights(w, ratings, b, 'pstar', cap=False).values())
        atk.append({'reader': b, 'sybils': k, 'adversarialHub': adversarial_hub, 'extraEdges': extra,
                    'attackerWeight': sum(om.values()), 'bound': spend_honest + (Kb[hub] if adversarial_hub else 0.0),
                    'uncappedWeight': unc, 'readerSpendAtHub': Kb.get(hub, 0.0)})
out['sim2Attacks'] = {'seed': 900, 'cases': atk}

# ---- sim2 S5 clustering inputs (seed 55) ----
r5 = random.Random(55); n = 40
funding = [r5.lognormvariate(sim2.math.log(60), 1.0) for _ in range(n)]
weights = [min(f, r5.uniform(5, 3 * f)) for f in funding]
out['sim2S5'] = {'funding': [exact(f) for f in funding], 'weights': weights, 'dust': exact(0.11),
                 'expected': {k: sim2.s5_cluster(kappa=k) for k in (250.0, 1000.0, 2500.0)}}

# ---- sim4 market personal scores, WINDOW weight rule = rep-v2.1 rule 1 (market 101, 10 readers) ----
mk4 = sim4.Market(101)
wf = lambda r, t: mk4.w.get((r, t), 0.0)
readers = [b for b in mk4.buyers if len(mk4.K.get(b, {})) >= 2][:10]
cases = []
for b in readers:
    for p in mk4.sellers:
        cases.append({'reader': b, 'target': p, 'readerRatedTarget': (b, p) in mk4.rating,
                      'scoreWindow': sim4.personal_score(mk4, b, p, mk4.rating, wf, None)})
# extortion cases, drawn exactly as run_market's WINDOW pass: customer e of a normal seller p complains -100
rng4 = random.Random(101 + 1)
ext = []
for p in [p for p in mk4.sellers if mk4.q[p] >= 60 and len(mk4.raters.get(p, [])) >= 1][:6]:
    customers = sorted(b for (b, s2) in mk4.w if s2 == p)
    for e in rng4.sample(customers, min(4, len(customers))):
        rating = dict(mk4.rating); rating[(e, p)] = -100.0
        added = e not in mk4.raters.get(p, [])
        if added: mk4.raters.setdefault(p, []).append(e)
        ext.append({'extortioner': e, 'target': p, 'refund': exact(mk4.w[(e, p)]),
                    'scores': {b: sim4.personal_score(mk4, b, p, rating, wf, None) for b in readers if b != e}})
        if added: mk4.raters[p].remove(e)
out['sim4Market'] = {'seed': 101, 'edges': [[b, p, exact(x), exact(mk4.hist[(b, p)])] for (b, p), x in mk4.w.items()],
                     'ratings': [[r, p, exact(v)] for (r, p), v in mk4.rating.items()], 'cases': cases, 'extortion': ext}

# ---- algebra round trips (sim2 self_checks / sim3 fake_praise_to_reach) ----
out['algebra'] = {'liftCases': [[W, R, s, sim2.w_raise(W, R, s)] for (W, R, s) in [(0, 0, 90), (1000, 60, 80), (5e4, 84.5, 90)]]}
json.dump(out, open(sys.argv[1], 'w'))
print('ok', len(out['sim2Markets'][0]['edges']), len(out['sim4Market']['edges']), len(atk), len(ext))
