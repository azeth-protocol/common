import { describe, it, expect } from 'vitest';
import {
  BUNDLER_ENV_KEYS,
  PAYMASTER_ENV_KEYS,
  RPC_ENV_KEYS,
  SUPPORTED_CHAINS,
  defaultChainFromEnv,
  resolveBundlerUrlFromEnv,
  resolvePaymasterUrlFromEnv,
  type SupportedChainName,
} from '../src/index.js';

const CHAINS = Object.keys(SUPPORTED_CHAINS) as SupportedChainName[];
const BASE_SEPOLIA_BUNDLER = 'https://bundler.example/v2/84532/rpc?apikey=secret';

describe('per-chain bundler/paymaster environment variables', () => {
  it('use the same suffixes as the per-chain RPC variables, for every chain', () => {
    for (const chain of CHAINS) {
      const suffix = RPC_ENV_KEYS[chain].replace('AZETH_RPC_URL_', '');
      expect(BUNDLER_ENV_KEYS[chain]).toBe(`AZETH_BUNDLER_URL_${suffix}`);
      expect(PAYMASTER_ENV_KEYS[chain]).toBe(`AZETH_PAYMASTER_URL_${suffix}`);
    }
    expect(BUNDLER_ENV_KEYS.ethereumSepolia).toBe('AZETH_BUNDLER_URL_ETH_SEPOLIA');
    expect(PAYMASTER_ENV_KEYS.arcTestnet).toBe('AZETH_PAYMASTER_URL_ARC_TESTNET');
  });

  it('default chain: AZETH_CHAIN (aliases accepted), baseSepolia when unset, undefined when unknown', () => {
    expect(defaultChainFromEnv({})).toBe('baseSepolia');
    expect(defaultChainFromEnv({ AZETH_CHAIN: '' })).toBe('baseSepolia');
    expect(defaultChainFromEnv({ AZETH_CHAIN: 'arc' })).toBe('arcTestnet');
    expect(defaultChainFromEnv({ AZETH_CHAIN: 'eth-sepolia' })).toBe('ethereumSepolia');
    expect(defaultChainFromEnv({ AZETH_CHAIN: 'no-such-chain' })).toBeUndefined();
  });

  it('the generic AZETH_BUNDLER_URL applies ONLY to the default chain', () => {
    const env = { AZETH_BUNDLER_URL: BASE_SEPOLIA_BUNDLER };
    expect(resolveBundlerUrlFromEnv('baseSepolia', env)).toEqual({ url: BASE_SEPOLIA_BUNDLER, envKey: 'AZETH_BUNDLER_URL' });
    for (const chain of CHAINS.filter((c) => c !== 'baseSepolia')) {
      expect(resolveBundlerUrlFromEnv(chain, env)).toBeUndefined();
    }
  });

  it('the generic variable follows AZETH_CHAIN', () => {
    const env = { AZETH_CHAIN: 'arcTestnet', AZETH_BUNDLER_URL: 'https://arc-bundler.example/rpc' };
    expect(resolveBundlerUrlFromEnv('arcTestnet', env)?.envKey).toBe('AZETH_BUNDLER_URL');
    expect(resolveBundlerUrlFromEnv('baseSepolia', env)).toBeUndefined();
  });

  it('an unknown AZETH_CHAIN makes the generic variable apply to no chain', () => {
    const env = { AZETH_CHAIN: 'no-such-chain', AZETH_BUNDLER_URL: BASE_SEPOLIA_BUNDLER };
    for (const chain of CHAINS) expect(resolveBundlerUrlFromEnv(chain, env)).toBeUndefined();
  });

  it('a per-chain variable wins over the generic one and works on any chain', () => {
    const env = {
      AZETH_BUNDLER_URL: BASE_SEPOLIA_BUNDLER,
      AZETH_BUNDLER_URL_BASE_SEPOLIA: 'https://other.example/base-sepolia',
      AZETH_BUNDLER_URL_ARC_TESTNET: 'https://other.example/arc',
    };
    expect(resolveBundlerUrlFromEnv('baseSepolia', env)).toEqual({
      url: 'https://other.example/base-sepolia', envKey: 'AZETH_BUNDLER_URL_BASE_SEPOLIA',
    });
    expect(resolveBundlerUrlFromEnv('arcTestnet', env)).toEqual({
      url: 'https://other.example/arc', envKey: 'AZETH_BUNDLER_URL_ARC_TESTNET',
    });
    expect(resolveBundlerUrlFromEnv('ethereumSepolia', env)).toBeUndefined();
  });

  it('blank values count as unset', () => {
    expect(resolveBundlerUrlFromEnv('baseSepolia', { AZETH_BUNDLER_URL: '  ' })).toBeUndefined();
    expect(resolveBundlerUrlFromEnv('arcTestnet', { AZETH_BUNDLER_URL_ARC_TESTNET: '' })).toBeUndefined();
  });

  it('the paymaster variables follow the same rule', () => {
    const env = {
      AZETH_PAYMASTER_URL: 'https://pm.example/base-sepolia',
      AZETH_PAYMASTER_URL_ETH_SEPOLIA: 'https://pm.example/eth-sepolia',
    };
    expect(resolvePaymasterUrlFromEnv('baseSepolia', env)).toEqual({
      url: 'https://pm.example/base-sepolia', envKey: 'AZETH_PAYMASTER_URL',
    });
    expect(resolvePaymasterUrlFromEnv('ethereumSepolia', env)).toEqual({
      url: 'https://pm.example/eth-sepolia', envKey: 'AZETH_PAYMASTER_URL_ETH_SEPOLIA',
    });
    expect(resolvePaymasterUrlFromEnv('arcTestnet', env)).toBeUndefined();
  });
});
