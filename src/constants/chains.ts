/** Per-chain infrastructure URLs and metadata.
 *
 *  Resolution order for RPC:
 *    1. Explicit `AzethKitConfig.rpcUrl` value
 *    2. Per-chain env var (AZETH_RPC_URL_BASE_SEPOLIA, etc. — see RPC_ENV_KEYS in utils/chains.ts)
 *    3. Chain default from this table (`rpcDefault`)
 *
 *  Resolution order for bundler/paymaster (a bundler URL serves ONE chain):
 *    1. Explicit config value
 *    2. Per-chain env var (`AZETH_BUNDLER_URL_BASE_SEPOLIA`, `AZETH_PAYMASTER_URL_ETH_SEPOLIA`, etc. —
 *       see BUNDLER_ENV_KEYS / PAYMASTER_ENV_KEYS in utils/chains.ts)
 *    3. Generic env var (`AZETH_BUNDLER_URL`, `AZETH_PAYMASTER_URL`) — ONLY for the default chain
 *       (`AZETH_CHAIN`, or baseSepolia when unset)
 *    4. Chain default from this table (bundlerBaseUrl + PIMLICO_API_KEY from env)
 *    5. Error with actionable setup instructions
 */
export interface ChainConfig {
  readonly id: number;
  readonly name: string;
  /** Default public RPC endpoint (always available) */
  readonly rpcDefault: string;
  /** Bundler base URL template — append `?apikey=<KEY>` at runtime.
   *  Undefined = no default template (must provide full URL via env/config). */
  readonly bundlerBaseUrl?: string;
  /** Paymaster base URL template — same pattern as bundlerBaseUrl. */
  readonly paymasterBaseUrl?: string;
  /** Block explorer base URL (only set where no viem default is relied on). */
  readonly explorerUrl?: string;
  /** Native gas token symbol. Undefined = 'ETH'. */
  readonly nativeSymbol?: string;
  /** ERC-20 contract that exposes the SAME native balance (e.g. Arc's USDC at 0x3600…).
   *  Native and alias are one asset: never sum their USD values. */
  readonly nativeErc20Alias?: `0x${string}`;
  /** Minimum maxFeePerGas (wei) the chain accepts; lower transactions are dropped. */
  readonly minMaxFeePerGas?: bigint;
  /** True when the hosted Azeth server (gasless relay + bundler proxy) does not serve this chain. */
  readonly noHostedServer?: boolean;
}

export const SUPPORTED_CHAINS = {
  base: {
    id: 8453,
    name: 'Base',
    rpcDefault: 'https://mainnet.base.org',
    bundlerBaseUrl: 'https://api.pimlico.io/v2/8453/rpc',
  },
  baseSepolia: {
    id: 84532,
    name: 'Base Sepolia',
    rpcDefault: 'https://sepolia.base.org',
    bundlerBaseUrl: 'https://api.pimlico.io/v2/84532/rpc',
  },
  ethereumSepolia: {
    id: 11155111,
    name: 'Ethereum Sepolia',
    rpcDefault: 'https://ethereum-sepolia-rpc.publicnode.com',
    bundlerBaseUrl: 'https://api.pimlico.io/v2/11155111/rpc',
  },
  ethereum: {
    id: 1,
    name: 'Ethereum',
    rpcDefault: 'https://eth.merkle.io',
    bundlerBaseUrl: 'https://api.pimlico.io/v2/1/rpc',
  },
  /** Circle Arc testnet — native gas token is USDC (18 decimals), mirrored by an ERC-20 view
   *  (6 decimals) at 0x3600…0000. Minimum base fee 20 gwei. Not served by api.azeth.ai. */
  arcTestnet: {
    id: 5042002,
    name: 'Arc Testnet',
    rpcDefault: 'https://rpc.testnet.arc.io',
    bundlerBaseUrl: 'https://api.pimlico.io/v2/5042002/rpc',
    explorerUrl: 'https://explorer.testnet.arc.io',
    nativeSymbol: 'USDC',
    nativeErc20Alias: '0x3600000000000000000000000000000000000000',
    minMaxFeePerGas: 20_000_000_000n,
    noHostedServer: true,
  },
} as const satisfies Record<string, ChainConfig>;

export type SupportedChainName = keyof typeof SUPPORTED_CHAINS;

/** Chain config widened to ChainConfig so optional fields can be read on any chain. */
function chainConfig(chainName: SupportedChainName): ChainConfig {
  return SUPPORTED_CHAINS[chainName];
}

/** Native gas token symbol for a chain ('ETH' unless the chain overrides it, e.g. 'USDC' on Arc). */
export function getNativeSymbol(chainName: SupportedChainName): string {
  return chainConfig(chainName).nativeSymbol ?? 'ETH';
}

/** ERC-20 address that mirrors the native balance on this chain, if any (Arc: USDC at 0x3600…). */
export function getNativeErc20Alias(chainName: SupportedChainName): `0x${string}` | undefined {
  return chainConfig(chainName).nativeErc20Alias;
}

/** Minimum maxFeePerGas (wei) enforced by the chain, if any (Arc: 20 gwei). */
export function getMinMaxFeePerGas(chainName: SupportedChainName): bigint | undefined {
  return chainConfig(chainName).minMaxFeePerGas;
}

const TESTNET_CHAINS: ReadonlySet<SupportedChainName> = new Set(['baseSepolia', 'ethereumSepolia', 'arcTestnet']);

/** True for testnets: baseSepolia, ethereumSepolia, arcTestnet. */
export function isTestnetChain(chainName: SupportedChainName): boolean {
  return TESTNET_CHAINS.has(chainName);
}

/** Whether the hosted Azeth server (gasless relay + bundler proxy) serves this chain. */
export function hasHostedServer(chainName: SupportedChainName): boolean {
  return chainConfig(chainName).noHostedServer !== true;
}

/** Build a full bundler URL from the chain's base URL and an API key.
 *  Returns undefined if either is missing.
 *
 *  @param chainName - Chain to look up (e.g. 'baseSepolia')
 *  @param apiKey - Pimlico API key (from PIMLICO_API_KEY env var)
 */
export function getBundlerUrl(chainName: SupportedChainName, apiKey?: string): string | undefined {
  const chain = SUPPORTED_CHAINS[chainName];
  if (!chain?.bundlerBaseUrl || !apiKey) return undefined;
  return `${chain.bundlerBaseUrl}?apikey=${apiKey}`;
}

/** Build a full paymaster URL from the chain's base URL and an API key.
 *  Returns undefined if either is missing.
 *
 *  Pimlico uses the same endpoint for both bundler and paymaster RPCs —
 *  the differentiation is at the RPC method level (`pm_sponsorUserOperation`
 *  vs `eth_sendUserOperation`), not the URL level.
 *
 *  @param chainName - Chain to look up (e.g. 'baseSepolia')
 *  @param apiKey - Pimlico API key (from PIMLICO_API_KEY env var)
 */
/** Build the Azeth server bundler proxy URL from a server URL.
 *
 *  Used as a fallback when no PIMLICO_API_KEY is available — the Azeth server
 *  proxies bundler requests using its own API key (testnet only).
 *
 *  @param serverUrl - Azeth server URL (e.g. 'https://api.azeth.ai')
 *  @param chainId - Optional chain ID to route to the correct bundler (e.g. 11155111 for Eth Sepolia)
 */
export function getServerBundlerUrl(serverUrl: string, chainId?: number): string {
  const base = `${serverUrl.replace(/\/$/, '')}/api/v1/bundler/rpc`;
  return chainId ? `${base}?chainId=${chainId}` : base;
}

export function getPaymasterUrl(chainName: SupportedChainName, apiKey?: string): string | undefined {
  const chain = SUPPORTED_CHAINS[chainName];
  if (!chain?.bundlerBaseUrl || !apiKey) return undefined;
  // Pimlico shares the same v2 endpoint for both bundler and paymaster
  return `${chain.bundlerBaseUrl}?apikey=${apiKey}`;
}
