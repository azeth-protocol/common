export const TOKENS = {
  base: {
    USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as `0x${string}`,
    WETH: '0x4200000000000000000000000000000000000006' as `0x${string}`,
  },
  baseSepolia: {
    USDC: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as `0x${string}`,
    WETH: '0x4200000000000000000000000000000000000006' as `0x${string}`,
  },
  ethereumSepolia: {
    USDC: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' as `0x${string}`,
    WETH: '0x7b79995e5f793A07Bc00c21412e50Ecae098E7f9' as `0x${string}`,
  },
  ethereum: {
    USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as `0x${string}`,
    WETH: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as `0x${string}`,
  },
  arcTestnet: {
    /** ERC-20 view (6 decimals) of the native USDC gas balance — the SAME asset, not a second one. */
    USDC: '0x3600000000000000000000000000000000000000' as `0x${string}`,
    /** Exists on Arc, but Azeth's oracle has no price for it there (not default-whitelisted). */
    WETH: '0x2c4047028a72803939b6fb674D01bC059B5C4961' as `0x${string}`,
  },
} as const;

/** EURC (Circle's euro stablecoin; 6 decimals, EIP-712 domain "EURC" / "2") on the chains where the tools
 *  know it. It is not in an account's default token list: allowing it needs the guardian, and the limits
 *  need a EUR/USD price in the oracle on that chain. */
export const EURC: Partial<Record<keyof typeof TOKENS, `0x${string}`>> = {
  arcTestnet: '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a',
};

/** Circle Paymaster for EntryPoint v0.7: an on-chain paymaster that takes the gas fee in USDC from the
 *  account (no API key). It exists for this EntryPoint version on Base and Arbitrum only. */
export const CIRCLE_PAYMASTER_V07: Partial<Record<keyof typeof TOKENS, `0x${string}`>> = {
  base: '0x6C973eBe80dCD8660841D4356bf15c32460271C9',
  baseSepolia: '0x31BE08D380A21fc740883c0BC434FcFc88740b58',
};

const NATIVE_TOKEN = '0x0000000000000000000000000000000000000000' as `0x${string}`;

/** Default token whitelist for a new Azeth account on a chain: native token (address(0)),
 *  USDC and WETH — except on Arc testnet, where WETH has no oracle price and is left out. */
export function getDefaultTokenWhitelist(chainName: keyof typeof TOKENS): `0x${string}`[] {
  const t = TOKENS[chainName];
  return chainName === 'arcTestnet' ? [NATIVE_TOKEN, t.USDC] : [NATIVE_TOKEN, t.USDC, t.WETH];
}
