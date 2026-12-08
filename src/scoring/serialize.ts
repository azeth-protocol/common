/**
 * JSON form of `RepInputs` (bigints as decimal strings), so a result published
 * by a server can be recomputed by anyone with this library.
 */
import type { RepAddress } from './config.js';
import type { RepInputs } from './types.js';

/** JSON-safe form of `RepInputs`. */
export type RepInputsJson = ReturnType<typeof repInputsToJson>;

/** Convert inputs to a JSON-safe object (bigint → decimal string). */
export function repInputsToJson(i: RepInputs) {
  return {
    ruleVersion: i.ruleVersion,
    chainId: i.chainId,
    asOf: i.asOf,
    transfers: i.transfers.map((t) => ({ ...t, blockNumber: t.blockNumber.toString(), value: t.value.toString() })),
    ratings: i.ratings.map((r) => ({
      ...r,
      blockNumber: r.blockNumber.toString(),
      agentId: r.agentId.toString(),
      value: r.value.toString(),
      feedbackIndex: r.feedbackIndex.toString(),
    })),
    responses: i.responses.map((r) => ({
      ...r,
      blockNumber: r.blockNumber.toString(),
      agentId: r.agentId.toString(),
      feedbackIndex: r.feedbackIndex.toString(),
    })),
    agentWallets: i.agentWallets.map((w) => ({ ...w, blockNumber: w.blockNumber.toString(), agentId: w.agentId.toString() })),
    agentOwners: i.agentOwners.map((o) => ({ ...o, blockNumber: o.blockNumber.toString(), agentId: o.agentId.toString() })),
    accounts: i.accounts.map((a) => ({ ...a, agentId: a.agentId === null ? null : a.agentId.toString() })),
    lists: {
      operatorServices: {
        addresses: i.lists.operatorServices.addresses,
        agentIds: i.lists.operatorServices.agentIds.map((x) => x.toString()),
      },
      infrastructure: i.lists.infrastructure,
    },
  };
}

type Obj = Record<string, unknown>;

function obj(v: unknown, what: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`${what}: expected an object`);
  return v as Obj;
}
function arr(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`${what}: expected an array`);
  return v;
}
function addr(v: unknown, what: string): RepAddress {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`${what}: expected an address`);
  return v as RepAddress;
}
function hex(v: unknown, what: string): `0x${string}` {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]*$/.test(v)) throw new Error(`${what}: expected hex`);
  return v as `0x${string}`;
}
function optStr(v: unknown, what: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new Error(`${what}: expected a string`);
  return v;
}
function int(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new Error(`${what}: expected an integer`);
  return v;
}
function big(v: unknown, what: string): bigint {
  if (typeof v !== 'string' || !/^-?\d+$/.test(v)) throw new Error(`${what}: expected a decimal integer string`);
  return BigInt(v);
}

/** Parse and validate the JSON form back into `RepInputs`. Throws on malformed input. */
export function repInputsFromJson(json: unknown): RepInputs {
  const o = obj(json, 'inputs');
  if (o['ruleVersion'] !== 'rep-v2.1') throw new Error('inputs.ruleVersion: expected rep-v2.1');
  const lists = obj(o['lists'], 'lists');
  const ops = obj(lists['operatorServices'], 'lists.operatorServices');
  return {
    ruleVersion: 'rep-v2.1',
    chainId: int(o['chainId'], 'chainId'),
    asOf: int(o['asOf'], 'asOf'),
    transfers: arr(o['transfers'], 'transfers').map((x, k) => {
      const t = obj(x, `transfers[${k}]`);
      return {
        chainId: int(t['chainId'], 'transfer.chainId'),
        emitter: addr(t['emitter'], 'transfer.emitter'),
        txHash: hex(t['txHash'], 'transfer.txHash'),
        logIndex: int(t['logIndex'], 'transfer.logIndex'),
        blockNumber: big(t['blockNumber'], 'transfer.blockNumber'),
        timestamp: int(t['timestamp'], 'transfer.timestamp'),
        from: addr(t['from'], 'transfer.from'),
        to: addr(t['to'], 'transfer.to'),
        value: big(t['value'], 'transfer.value'),
      };
    }),
    ratings: arr(o['ratings'], 'ratings').map((x, k) => {
      const r = obj(x, `ratings[${k}]`);
      if (r['kind'] !== 'rated' && r['kind'] !== 'withdrawn') throw new Error('rating.kind: expected rated|withdrawn');
      return {
        chainId: int(r['chainId'], 'rating.chainId'),
        source: addr(r['source'], 'rating.source'),
        kind: r['kind'],
        rater: addr(r['rater'], 'rating.rater'),
        agentId: big(r['agentId'], 'rating.agentId'),
        value: big(r['value'], 'rating.value'),
        valueDecimals: int(r['valueDecimals'], 'rating.valueDecimals'),
        feedbackIndex: big(r['feedbackIndex'], 'rating.feedbackIndex'),
        blockNumber: big(r['blockNumber'], 'rating.blockNumber'),
        logIndex: int(r['logIndex'], 'rating.logIndex'),
        timestamp: int(r['timestamp'], 'rating.timestamp'),
        txHash: hex(r['txHash'], 'rating.txHash'),
        ...(optStr(r['tag1'], 'rating.tag1') !== undefined ? { tag1: optStr(r['tag1'], 'rating.tag1') } : {}),
        ...(optStr(r['tag2'], 'rating.tag2') !== undefined ? { tag2: optStr(r['tag2'], 'rating.tag2') } : {}),
        ...(optStr(r['endpoint'], 'rating.endpoint') !== undefined ? { endpoint: optStr(r['endpoint'], 'rating.endpoint') } : {}),
        ...(optStr(r['feedbackURI'], 'rating.feedbackURI') !== undefined ? { feedbackURI: optStr(r['feedbackURI'], 'rating.feedbackURI') } : {}),
        ...(r['feedbackHash'] !== undefined && r['feedbackHash'] !== null ? { feedbackHash: hex(r['feedbackHash'], 'rating.feedbackHash') } : {}),
      };
    }),
    responses: arr(o['responses'] ?? [], 'responses').map((x, k) => {
      const r = obj(x, `responses[${k}]`);
      return {
        chainId: int(r['chainId'], 'response.chainId'),
        source: addr(r['source'], 'response.source'),
        agentId: big(r['agentId'], 'response.agentId'),
        client: addr(r['client'], 'response.client'),
        feedbackIndex: big(r['feedbackIndex'], 'response.feedbackIndex'),
        responder: addr(r['responder'], 'response.responder'),
        responseURI: optStr(r['responseURI'], 'response.responseURI') ?? '',
        responseHash: hex(r['responseHash'], 'response.responseHash'),
        blockNumber: big(r['blockNumber'], 'response.blockNumber'),
        logIndex: int(r['logIndex'], 'response.logIndex'),
        timestamp: int(r['timestamp'], 'response.timestamp'),
        txHash: hex(r['txHash'], 'response.txHash'),
      };
    }),
    agentWallets: arr(o['agentWallets'], 'agentWallets').map((x, k) => {
      const w = obj(x, `agentWallets[${k}]`);
      return {
        chainId: int(w['chainId'], 'wallet.chainId'),
        agentId: big(w['agentId'], 'wallet.agentId'),
        wallet: w['wallet'] === null ? null : addr(w['wallet'], 'wallet.wallet'),
        blockNumber: big(w['blockNumber'], 'wallet.blockNumber'),
        logIndex: int(w['logIndex'], 'wallet.logIndex'),
        timestamp: int(w['timestamp'], 'wallet.timestamp'),
      };
    }),
    agentOwners: arr(o['agentOwners'], 'agentOwners').map((x, k) => {
      const w = obj(x, `agentOwners[${k}]`);
      return {
        chainId: int(w['chainId'], 'owner.chainId'),
        agentId: big(w['agentId'], 'owner.agentId'),
        owner: addr(w['owner'], 'owner.owner'),
        blockNumber: big(w['blockNumber'], 'owner.blockNumber'),
        logIndex: int(w['logIndex'], 'owner.logIndex'),
        timestamp: int(w['timestamp'], 'owner.timestamp'),
      };
    }),
    accounts: arr(o['accounts'], 'accounts').map((x, k) => {
      const a = obj(x, `accounts[${k}]`);
      return {
        chainId: int(a['chainId'], 'account.chainId'),
        account: addr(a['account'], 'account.account'),
        owner: addr(a['owner'], 'account.owner'),
        agentId: a['agentId'] === null ? null : big(a['agentId'], 'account.agentId'),
      };
    }),
    lists: {
      operatorServices: {
        addresses: arr(ops['addresses'], 'operatorServices.addresses').map((x) => addr(x, 'operatorServices.address')),
        agentIds: arr(ops['agentIds'], 'operatorServices.agentIds').map((x) => big(x, 'operatorServices.agentId')),
      },
      infrastructure: arr(lists['infrastructure'], 'lists.infrastructure').map((x) => addr(x, 'infrastructure')),
    },
  };
}
