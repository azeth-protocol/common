import type { Chain } from 'viem';
import { estimateFeesPerGas } from 'viem/actions';
import { base, baseSepolia, sepolia, mainnet } from 'viem/chains';
import { SUPPORTED_CHAINS, type SupportedChainName } from '../constants/chains.js';
import { resolveChainAlias } from './validation.js';

/** Fee values as returned by viem's estimateFeesPerGas (EIP-1559 or legacy). */
export type FeeEstimate = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | { gasPrice: bigint };

/** Raise a fee estimate to the chain minimum: maxFeePerGas (EIP-1559) or gasPrice (legacy)
 *  never below `minFee`; the priority fee is kept (it stays below the raised maxFeePerGas). */
export function applyMinFeePerGas<T extends FeeEstimate>(fees: T, minFee: bigint): T {
  if ('gasPrice' in fees) return fees.gasPrice >= minFee ? fees : { ...fees, gasPrice: minFee };
  if (fees.maxFeePerGas >= minFee) return fees;
  return { ...fees, maxFeePerGas: minFee };
}

/** Wrap a viem chain so every fee estimate made through it (direct transactions via
 *  prepareTransactionRequest, and UserOperations via prepareUserOperation, which estimate
 *  on the public client's chain) is floored at `minFee`. */
export function withMinFeePerGas(chain: Chain, minFee: bigint): Chain {
  const bare: Chain = { ...chain, fees: undefined };
  // Plain object (not viem's defineChain) so no viem runtime call happens at module load.
  return {
    ...chain,
    fees: {
      ...chain.fees,
      estimateFeesPerGas: async ({ client, block, request, type }) => {
        const est = await estimateFeesPerGas(client, { chain: bare, block, request, type } as Parameters<typeof estimateFeesPerGas>[1]);
        return applyMinFeePerGas(est as FeeEstimate, minFee) as Awaited<ReturnType<typeof estimateFeesPerGas>>;
      },
    },
  };
}

/** Arc testnet viem chain: native USDC (18 decimals), Azeth's RPC/explorer defaults,
 *  and the 20 gwei maxFeePerGas floor (lower transactions are silently dropped by Arc).
 *  `custom.nativeErc20Alias` carries the ERC-20 view of the native balance to chain consumers. */
export const arcTestnetChain: Chain = withMinFeePerGas(
  {
    id: SUPPORTED_CHAINS.arcTestnet.id,
    name: SUPPORTED_CHAINS.arcTestnet.name,
    nativeCurrency: { name: 'USDC', symbol: SUPPORTED_CHAINS.arcTestnet.nativeSymbol, decimals: 18 },
    rpcUrls: { default: { http: [SUPPORTED_CHAINS.arcTestnet.rpcDefault] } },
    blockExplorers: { default: { name: 'Arc Testnet Explorer', url: SUPPORTED_CHAINS.arcTestnet.explorerUrl } },
    contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11', blockCreated: 0 } },
    custom: { nativeErc20Alias: SUPPORTED_CHAINS.arcTestnet.nativeErc20Alias },
    testnet: true,
  },
  SUPPORTED_CHAINS.arcTestnet.minMaxFeePerGas,
);

/** Map a SupportedChainName to the corresponding viem Chain object.
 *
 *  Centralises the chain resolution logic so every package
 *  uses the same mapping and new chains only need to be added here.
 */
export function resolveViemChain(chainName: SupportedChainName): Chain {
  switch (chainName) {
    case 'base':
      return base;
    case 'baseSepolia':
      return baseSepolia;
    case 'ethereumSepolia':
      return sepolia;
    case 'ethereum':
      return mainnet;
    case 'arcTestnet':
      return arcTestnetChain;
  }
}

/** Per-chain RPC environment variable names.
 *  Used by server, MCP server, CLI, and provider to resolve custom RPC endpoints.
 *  New chains only need to be added here.
 *
 *  Resolution order (implemented by each package's runtime layer):
 *    1. Per-chain env var (AZETH_RPC_URL_BASE_SEPOLIA, AZETH_RPC_URL_ETH_SEPOLIA, etc.)
 *    2. Chain default from SUPPORTED_CHAINS[chain].rpcDefault (always available)
 */
export const RPC_ENV_KEYS: Record<SupportedChainName, string> = {
  base: 'AZETH_RPC_URL_BASE',
  baseSepolia: 'AZETH_RPC_URL_BASE_SEPOLIA',
  ethereumSepolia: 'AZETH_RPC_URL_ETH_SEPOLIA',
  ethereum: 'AZETH_RPC_URL_ETHEREUM',
  arcTestnet: 'AZETH_RPC_URL_ARC_TESTNET',
};

/** Generic bundler URL variable. A bundler URL serves ONE chain: this variable applies only to the
 *  default chain (`AZETH_CHAIN`, or `baseSepolia` when unset). Other chains use {@link BUNDLER_ENV_KEYS}
 *  or the chain table (`SUPPORTED_CHAINS[chain].bundlerBaseUrl` + `PIMLICO_API_KEY`). */
export const BUNDLER_ENV_KEY = 'AZETH_BUNDLER_URL';

/** Generic paymaster URL variable; same default-chain-only rule as {@link BUNDLER_ENV_KEY}. */
export const PAYMASTER_ENV_KEY = 'AZETH_PAYMASTER_URL';

/** Per-chain bundler URL environment variable names (same suffixes as {@link RPC_ENV_KEYS}). */
export const BUNDLER_ENV_KEYS: Record<SupportedChainName, string> = {
  base: 'AZETH_BUNDLER_URL_BASE',
  baseSepolia: 'AZETH_BUNDLER_URL_BASE_SEPOLIA',
  ethereumSepolia: 'AZETH_BUNDLER_URL_ETH_SEPOLIA',
  ethereum: 'AZETH_BUNDLER_URL_ETHEREUM',
  arcTestnet: 'AZETH_BUNDLER_URL_ARC_TESTNET',
};

/** Per-chain paymaster URL environment variable names (same suffixes as {@link RPC_ENV_KEYS}). */
export const PAYMASTER_ENV_KEYS: Record<SupportedChainName, string> = {
  base: 'AZETH_PAYMASTER_URL_BASE',
  baseSepolia: 'AZETH_PAYMASTER_URL_BASE_SEPOLIA',
  ethereumSepolia: 'AZETH_PAYMASTER_URL_ETH_SEPOLIA',
  ethereum: 'AZETH_PAYMASTER_URL_ETHEREUM',
  arcTestnet: 'AZETH_PAYMASTER_URL_ARC_TESTNET',
};

/** An environment as read by {@link resolveBundlerUrlFromEnv} (e.g. `process.env`). */
export type EnvRecord = Readonly<Record<string, string | undefined>>;

/** A URL taken from the environment, with the name of the variable it came from. */
export interface EnvEndpoint {
  url: string;
  /** Name of the environment variable that supplied the URL. */
  envKey: string;
}

/** The default chain of an environment: `AZETH_CHAIN` (aliases accepted), or `baseSepolia` when unset.
 *  Returns undefined when `AZETH_CHAIN` is set to an unknown chain: then no chain is known to be the
 *  one the generic bundler/paymaster variables were written for. */
export function defaultChainFromEnv(env: EnvRecord): SupportedChainName | undefined {
  const raw = env['AZETH_CHAIN']?.trim();
  if (!raw) return 'baseSepolia';
  return resolveChainAlias(raw);
}

function endpointFromEnv(
  chain: SupportedChainName,
  env: EnvRecord,
  perChainKey: string,
  genericKey: string,
  defaultChain: SupportedChainName | undefined,
): EnvEndpoint | undefined {
  const perChain = env[perChainKey]?.trim();
  if (perChain) return { url: perChain, envKey: perChainKey };
  if (chain !== defaultChain) return undefined;
  const generic = env[genericKey]?.trim();
  return generic ? { url: generic, envKey: genericKey } : undefined;
}

/** Resolve the bundler URL the environment configures for ONE chain.
 *
 *  1. Per-chain variable (`AZETH_BUNDLER_URL_BASE_SEPOLIA`, … — see {@link BUNDLER_ENV_KEYS})
 *  2. Generic `AZETH_BUNDLER_URL`, only when `chain` is the default chain ({@link defaultChainFromEnv})
 *  3. undefined: the caller falls back to the chain table (`getBundlerUrl`)
 *
 *  @param chain - Chain the operation is for
 *  @param env - Environment to read (e.g. `process.env`)
 */
export function resolveBundlerUrlFromEnv(
  chain: SupportedChainName,
  env: EnvRecord,
): EnvEndpoint | undefined {
  return endpointFromEnv(chain, env, BUNDLER_ENV_KEYS[chain], BUNDLER_ENV_KEY, defaultChainFromEnv(env));
}

/** Resolve the paymaster URL the environment configures for ONE chain; same rule as
 *  {@link resolveBundlerUrlFromEnv} with `AZETH_PAYMASTER_URL[_<SUFFIX>]` ({@link PAYMASTER_ENV_KEYS}).
 *
 *  @param chain - Chain the operation is for
 *  @param env - Environment to read (e.g. `process.env`)
 */
export function resolvePaymasterUrlFromEnv(
  chain: SupportedChainName,
  env: EnvRecord,
): EnvEndpoint | undefined {
  return endpointFromEnv(chain, env, PAYMASTER_ENV_KEYS[chain], PAYMASTER_ENV_KEY, defaultChainFromEnv(env));
}
