/** Result of {@link classifyProtection}; `reasons` is empty when protected. */
export interface ProtectionClassification { level: 'protected' | 'unprotected'; reasons: string[] }

/** Why an account is unprotected. */
export const PROTECTION_REASONS = {
  guardianIsOwner: 'guardian is the owner key (the owner co-signs its own over-limit operations)',
  emergencyIsOwner: 'emergency address is the owner key (the owner can withdraw everything to itself after 1 hour)',
  emergencyIsAccount: 'emergency address is the smart account itself (an emergency withdrawal cannot move funds to safety)',
  guardianIsEmergency: 'guardian is also the emergency address (the guardian key alone can take all funds)',
} as const;

/** Warning shown wherever an account is, or is about to be, unprotected. */
export const UNPROTECTED_WARNING = 'UNPROTECTED: the guardian and/or the emergency address is the owner key itself, '
  + 'or the guardian is also the emergency address. A single key can then move all funds, so the spending limits protect nothing. '
  + 'Set a separate guardian and a separate emergency address.';

/** Classify an account as unprotected when the guardian equals the owner, the emergency address
 *  equals the owner, the emergency address equals the account itself, or the guardian equals the
 *  emergency address (the guardian key alone can take all funds) — case-insensitive. Pure.
 *  @param input - Owner, optional smart account, guardian and emergency address
 *  @returns Level plus every reason that applies */
export function classifyProtection(input: {
  owner: `0x${string}`; account?: `0x${string}`; guardian: `0x${string}`; emergencyWithdrawTo: `0x${string}`;
}): ProtectionClassification {
  const eq = (a: string, b?: string) => b !== undefined && a.toLowerCase() === b.toLowerCase();
  const reasons: string[] = [];
  if (eq(input.guardian, input.owner)) reasons.push(PROTECTION_REASONS.guardianIsOwner);
  if (eq(input.emergencyWithdrawTo, input.owner)) reasons.push(PROTECTION_REASONS.emergencyIsOwner);
  if (eq(input.emergencyWithdrawTo, input.account)) reasons.push(PROTECTION_REASONS.emergencyIsAccount);
  if (eq(input.guardian, input.emergencyWithdrawTo)) reasons.push(PROTECTION_REASONS.guardianIsEmergency);
  return { level: reasons.length > 0 ? 'unprotected' : 'protected', reasons };
}

/** Shown wherever an account's native gas-fee budget reads 0 (it could not be derived when the limits were set:
 *  no fresh native price). Names the call that fixes it. */
export const FEE_BUDGET_ZERO_NOTICE = 'fee budget is 0: no operation that pays its own fee will validate; '
  + 'it can be set once the native price is fresh — GuardianModule.refreshFeeBudget(account), a direct call anyone can make '
  + '(SDK: kit.refreshFeeBudget(account)).';
