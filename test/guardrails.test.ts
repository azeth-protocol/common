import { describe, it, expect } from 'vitest';
import { AzethError, defaultSpendingLimitsUSD, resolveProtectionAddresses, spendingLimitsToWad, usdToWad } from '../src/index.js';

const WAD = 10n ** 18n;
const OWNER = '0x' + 'aa'.repeat(20) as `0x${string}`;
const [G, E] = ['0x' + '11'.repeat(20), '0x' + '22'.repeat(20)];
// Well-known Anvil test key #1 and its address (public test data, not a secret).
const KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const KEY_ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

describe('usdToWad / spendingLimitsToWad', () => {
  it('keeps fractions of a dollar and computes the 5x guardian tier in wad', () => {
    expect(usdToWad(0.05)).toBe(5n * 10n ** 16n);
    expect(usdToWad(1.5)).toBe(15n * 10n ** 17n);
    expect(spendingLimitsToWad(0.05, 1.5)).toEqual({
      maxTxAmountUSD: 5n * 10n ** 16n, dailySpendLimitUSD: 15n * 10n ** 17n,
      guardianMaxTxAmountUSD: 25n * 10n ** 16n, guardianDailySpendLimitUSD: 75n * 10n ** 17n,
    });
    expect(spendingLimitsToWad(100, 1000).guardianDailySpendLimitUSD).toBe(5000n * WAD);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e15, 0.0000001])('rejects %s with INVALID_INPUT naming the field', (v) => {
    expect(() => spendingLimitsToWad(v, 1)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT', message: expect.stringContaining('maxTxAmountUSD') }));
  });
});

describe('defaultSpendingLimitsUSD', () => {
  it('gives every testnet the same defaults', () => {
    for (const c of ['baseSepolia', 'ethereumSepolia', 'arcTestnet'] as const) expect(defaultSpendingLimitsUSD(c)).toEqual({ maxTxUSD: 100, dailyUSD: 1000 });
    for (const c of ['base', 'ethereum'] as const) expect(defaultSpendingLimitsUSD(c)).toEqual({ maxTxUSD: 50, dailyUSD: 500 });
  });
});

describe('resolveProtectionAddresses', () => {
  it('falls back to the owner only when nothing (or only blanks) was supplied', () => {
    expect(resolveProtectionAddresses({ owner: OWNER, guardianKey: ' ', emergencyAddress: '' }))
      .toEqual({ guardian: OWNER, guardianSource: 'owner', emergencyWithdrawTo: OWNER, emergencySource: 'owner' });
  });

  it('prefers explicit input over env, and derives the guardian from AZETH_GUARDIAN_KEY', () => {
    expect(resolveProtectionAddresses({ owner: OWNER, guardian: G, emergencyWithdrawTo: E, guardianKey: KEY, emergencyAddress: OWNER }))
      .toMatchObject({ guardian: G, guardianSource: 'input', emergencyWithdrawTo: E, emergencySource: 'input' });
    expect(resolveProtectionAddresses({ owner: OWNER, guardianKey: KEY, emergencyAddress: ` ${E} ` }))
      .toEqual({ guardian: KEY_ADDR, guardianSource: 'env', emergencyWithdrawTo: E, emergencySource: 'env' });
  });

  it.each([
    [{ guardian: '0x123' }, 'guardian address'],
    [{ emergencyWithdrawTo: 'nope' }, 'emergency address'],
    [{ emergencyAddress: '0xZZ' }, 'AZETH_EMERGENCY_ADDRESS'],
    [{ guardianKey: '0x' + '0'.repeat(64) }, 'AZETH_GUARDIAN_KEY'],
    [{ guardianKey: 'abc' }, 'AZETH_GUARDIAN_KEY'],
  ])('supplied but invalid %o fails instead of falling back', (bad, field) => {
    let err: unknown;
    try { resolveProtectionAddresses({ owner: OWNER, ...bad }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(AzethError);
    expect(err).toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining(field) });
    expect((err as Error).message).not.toContain('0'.repeat(64)); // a key is never echoed
  });
});
