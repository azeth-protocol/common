import { parseUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { AzethError } from '../errors.js';
import { isTestnetChain, type SupportedChainName } from '../constants/chains.js';
import type { Guardrails } from '../types/participant.js';

/** Largest USD amount `usdToWad` accepts. Above this a JS number no longer has
 *  micro-dollar precision, and no spending limit needs to be that large. */
const MAX_USD_INPUT = 1e15;

/** Guardian-tier limits are this multiple of the standard limits. */
export const GUARDIAN_LIMIT_MULTIPLIER = 5n;

/** Convert a USD amount given as a JS number into the 18-decimal fixed-point bigint the
 *  contracts use for guardrails. Precision is 6 decimal places (one micro-dollar); finer
 *  fractions are rounded at the sixth place, which also absorbs binary-float artifacts such
 *  as 0.1 + 0.2. Fractions of a dollar are preserved: 0.05 becomes 5 * 10^16, never 0.
 *  @param usd - A positive, finite USD amount (e.g. 0.05, 1, 100)
 *  @param label - Name of the input, used in the error message (default "USD amount")
 *  @returns The amount as an 18-decimal bigint
 *  @throws AzethError INVALID_INPUT if the value is not finite, not positive, too large,
 *    or so small that it would round to zero */
export function usdToWad(usd: number, label = 'USD amount'): bigint {
  if (!Number.isFinite(usd) || usd <= 0) {
    throw new AzethError(`${label} must be a positive, finite number (got ${String(usd)}).`, 'INVALID_INPUT', { usd: String(usd) });
  }
  if (usd >= MAX_USD_INPUT) {
    throw new AzethError(`${label} is too large (got ${String(usd)}).`, 'INVALID_INPUT', { usd: String(usd) });
  }
  const wad = parseUnits(usd.toFixed(6), 18);
  if (wad === 0n) {
    throw new AzethError(`${label} is below the minimum of $0.000001 (got ${String(usd)}).`, 'INVALID_INPUT', { usd: String(usd) });
  }
  return wad;
}

/** Default spending caps in USD: $100/tx and $1000/day on every testnet, $50/$500 elsewhere.
 *  @param chain - Target chain (testnets per `isTestnetChain`) */
export function defaultSpendingLimitsUSD(chain: SupportedChainName): { maxTxUSD: number; dailyUSD: number } {
  return isTestnetChain(chain) ? { maxTxUSD: 100, dailyUSD: 1000 } : { maxTxUSD: 50, dailyUSD: 500 };
}

/** Build the four USD limit fields of `Guardrails` from USD numbers. The guardian tier is
 *  `GUARDIAN_LIMIT_MULTIPLIER` times the standard tier, computed on the 18-decimal bigint.
 *  @param maxTxUSD - Per-transaction cap in USD
 *  @param dailyUSD - Daily cap in USD
 *  @throws AzethError INVALID_INPUT for any value `usdToWad` rejects */
export function spendingLimitsToWad(maxTxUSD: number, dailyUSD: number): Pick<Guardrails,
  'maxTxAmountUSD' | 'dailySpendLimitUSD' | 'guardianMaxTxAmountUSD' | 'guardianDailySpendLimitUSD'> {
  const maxTx = usdToWad(maxTxUSD, 'maxTxAmountUSD');
  const daily = usdToWad(dailyUSD, 'dailySpendLimitUSD');
  return {
    maxTxAmountUSD: maxTx,
    dailySpendLimitUSD: daily,
    guardianMaxTxAmountUSD: maxTx * GUARDIAN_LIMIT_MULTIPLIER,
    guardianDailySpendLimitUSD: daily * GUARDIAN_LIMIT_MULTIPLIER,
  };
}

/** Where a resolved guardian or emergency address came from. */
export type ProtectionAddressSource = 'input' | 'env' | 'owner';

/** Resolved guardian and emergency address, with their sources. */
export interface ResolvedProtectionAddresses {
  guardian: `0x${string}`; guardianSource: ProtectionAddressSource;
  emergencyWithdrawTo: `0x${string}`; emergencySource: ProtectionAddressSource;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const KEY_RE = /^0x[0-9a-fA-F]{64}$/;
const supplied = (v: string | undefined): v is string => v !== undefined && v.trim() !== '';

/** Resolve guardian and emergency address: explicit input > environment value > owner.
 *  A value that is supplied (non-empty) but invalid is an error, never a silent fallback;
 *  the owner is used only when nothing was supplied. Pure: the caller passes env values.
 *  @param input.owner - Owner EOA (the fallback)
 *  @param input.guardian - Explicit guardian address (flag or tool argument)
 *  @param input.emergencyWithdrawTo - Explicit emergency address
 *  @param input.guardianKey - Value of AZETH_GUARDIAN_KEY (the guardian address is derived from it)
 *  @param input.emergencyAddress - Value of AZETH_EMERGENCY_ADDRESS
 *  @throws AzethError INVALID_INPUT naming the bad input (a key is never echoed) */
export function resolveProtectionAddresses(input: {
  owner: `0x${string}`; guardian?: string; emergencyWithdrawTo?: string; guardianKey?: string; emergencyAddress?: string;
}): ResolvedProtectionAddresses {
  const address = (v: string, what: string): `0x${string}` => {
    if (!ADDRESS_RE.test(v.trim())) {
      throw new AzethError(`Invalid ${what}: "${v}". Must be 0x followed by 40 hex characters.`, 'INVALID_INPUT', { field: what });
    }
    return v.trim() as `0x${string}`;
  };
  let guardian = input.owner;
  let guardianSource: ProtectionAddressSource = 'owner';
  if (supplied(input.guardian)) {
    guardian = address(input.guardian, 'guardian address');
    guardianSource = 'input';
  } else if (supplied(input.guardianKey)) {
    const key = input.guardianKey.trim();
    const derived = KEY_RE.test(key) ? (() => { try { return privateKeyToAccount(key as `0x${string}`).address; } catch { return undefined; } })() : undefined;
    if (!derived) {
      throw new AzethError('AZETH_GUARDIAN_KEY is set but is not a valid private key (0x followed by 64 hex characters).', 'INVALID_INPUT', { field: 'AZETH_GUARDIAN_KEY' });
    }
    guardian = derived;
    guardianSource = 'env';
  }
  let emergencyWithdrawTo = input.owner;
  let emergencySource: ProtectionAddressSource = 'owner';
  if (supplied(input.emergencyWithdrawTo)) {
    emergencyWithdrawTo = address(input.emergencyWithdrawTo, 'emergency address');
    emergencySource = 'input';
  } else if (supplied(input.emergencyAddress)) {
    emergencyWithdrawTo = address(input.emergencyAddress, 'AZETH_EMERGENCY_ADDRESS');
    emergencySource = 'env';
  }
  return { guardian, guardianSource, emergencyWithdrawTo, emergencySource };
}
