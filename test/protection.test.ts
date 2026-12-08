import { describe, it, expect } from 'vitest';
import { classifyProtection, PROTECTION_REASONS as R, UNPROTECTED_WARNING } from '../src/index.js';

const [OWNER, ACCOUNT, GUARDIAN, RECOVERY] = ['0xAbCdEf0000000000000000000000000000000001', '0x' + '11'.repeat(20), '0x' + '22'.repeat(20), '0x' + '33'.repeat(20)] as `0x${string}`[];
const lower = OWNER!.toLowerCase() as `0x${string}`;

describe('classifyProtection', () => {
  it.each([
    ['separate guardian + emergency address', { guardian: GUARDIAN, emergencyWithdrawTo: RECOVERY }, []],
    ['guardian = owner', { guardian: lower, emergencyWithdrawTo: RECOVERY }, [R.guardianIsOwner]],
    ['emergency = owner', { guardian: GUARDIAN, emergencyWithdrawTo: lower }, [R.emergencyIsOwner]],
    ['emergency = account', { guardian: GUARDIAN, emergencyWithdrawTo: ACCOUNT }, [R.emergencyIsAccount]],
    // Deliberately updated: guardian == emergency address now adds its own reason (A3 label rule)
    ['both default to owner', { guardian: OWNER, emergencyWithdrawTo: OWNER }, [R.guardianIsOwner, R.emergencyIsOwner, R.guardianIsEmergency]],
    ['guardian = emergency address (not the owner)', { guardian: GUARDIAN, emergencyWithdrawTo: GUARDIAN!.toUpperCase().replace('0X', '0x') }, [R.guardianIsEmergency]],
  ] as const)('%s (case-insensitive)', (_, addrs, reasons) => {
    const level = reasons.length ? 'unprotected' : 'protected';
    expect(classifyProtection({ owner: OWNER!, account: ACCOUNT, ...addrs } as never)).toEqual({ level, reasons });
  });

  it('skips the account check without an account; exposes the warning', () => {
    expect(classifyProtection({ owner: OWNER!, guardian: GUARDIAN!, emergencyWithdrawTo: ACCOUNT! }).level).toBe('protected');
    expect(UNPROTECTED_WARNING).toMatch(/^UNPROTECTED: .*spending limits protect nothing\. Set a separate guardian/);
    expect(R.guardianIsEmergency).toContain('the guardian key alone can take all funds');
  });
});
