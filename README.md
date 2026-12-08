# @azeth/common

Shared types, constants, contract ABIs, the error class and helper functions used by the Azeth packages (`@azeth/sdk`, `@azeth/provider`, `@azeth/mcp-server`, `@azeth/cli`). It also contains the open scoring rule `rep-v2.1`.

Azeth gives an AI agent an account whose spending limits are enforced by the contract, and tells it which sellers to trust using only evidence anyone can check, never a score that can be bought.

Version 0.3.0 is a breaking release for the v2.0 contracts and runs on testnets only. Read [Status of version 0.3.0](#status-of-version-030) and [The guarantee and its riders](#the-guarantee-and-its-riders).

## Installation

```bash
npm install @azeth/common@0.3.0
# or
pnpm add @azeth/common@0.3.0
```

## What's Included

### Types

- **Account** -- `ParticipantIdentity`, `EntityType`, `Guardrails`, `AzethContractAddresses`
- **Payments** -- `X402PaymentRequirement`, `PaymentAgreement`
- **Registry** -- `RegistryEntry`, `DiscoveryParams`, `CatalogEntry`
- **Messaging** -- `XMTPMessage`, `StructuredMessage`, `MessageRouterOptions`
- **Balances** -- `TokenBalanceUSD`, `AccountBalanceUSD`, `AggregatedBalanceResult`
- **Scoring** -- `RepInputs`, `RepOwnView`, `RepComplaints`, `RepPublicFacts`, `RepSellerReport`, `RepConfig`

### Constants

- `AZETH_CONTRACTS` -- contract addresses of the v2.0 generation per chain (`baseSepolia`, `ethereumSepolia`, `arcTestnet`; empty for `base` and `ethereum`)
- `ERC8004_REGISTRY` / `ERC8004_REPUTATION_REGISTRY` -- addresses of the external ERC-8004 registries
- `ENTRYPOINT_V07` -- ERC-4337 EntryPoint v0.7
- `SUPPORTED_CHAINS` -- chain ids, default RPC endpoints and bundler URL templates; `isTestnetChain()`, `hasHostedServer()`
- `TOKENS` -- USDC and WETH addresses per chain; `getDefaultTokenWhitelist()`
- `getBundlerUrl()`, `getPaymasterUrl()`, `getServerBundlerUrl()` -- URL helpers
- `AZETH_FACTORY_DOMAIN`, `CREATE_ACCOUNT_TYPES` -- EIP-712 typed data for account creation by signed message
- `PRE_SETTLED_EXTENSION_KEY` -- the x402 extension key by which a seller announces that it accepts on-chain payment proofs from Azeth accounts
- `AZETH_VERSION` -- the package version (`0.3.0`)

### ABIs

```typescript
import { AzethFactoryAbi, GuardianModuleAbi } from '@azeth/common/abis';
```

Exported: `AzethAccountAbi`, `AzethFactoryAbi`, `GuardianModuleAbi`, `TrustRegistryModuleAbi`, `PaymentAgreementModuleAbi`, `ReputationModuleAbi`, `AzethOracleAbi`, `ERC8004ReputationRegistryAbi`. These are the interfaces of the deployed contracts. The contract source is not public yet.

### Limit and protection helpers

```typescript
import { spendingLimitsToWad, classifyProtection, resolveProtectionAddresses } from '@azeth/common';

// Limits are 18-decimal USD amounts; the guardian tier is five times the standard tier.
const limits = spendingLimitsToWad(1, 3); // 1 USD per payment, 3 USD in any 24 hours

// 'unprotected' when the guardian or the emergency address is the owner key,
// the emergency address is the account itself, or the guardian is also the emergency address.
const { level, reasons } = classifyProtection({ owner, guardian, emergencyWithdrawTo });
```

Also exported: `usdToWad()`, `defaultSpendingLimitsUSD()`, `GUARDIAN_LIMIT_MULTIPLIER`, `UNPROTECTED_WARNING`, `FEE_BUDGET_ZERO_NOTICE`.

### Scoring rule `rep-v2.1`

A pure, dependency-free implementation of the rule that reads reputation from public on-chain data: each agent's own view of sellers from its own payment history, complaints from paying customers, and unverified activity facts. There is no global positive score.

```typescript
import { REP_V2_1_CONFIG, prepareRepInputs, computeSellerReport, rankSellers } from '@azeth/common';
```

Exported: `REP_RULE_VERSION`, `REP_V2_1_CONFIG`, `withRepConfig()`, `prepareRepInputs()`, `computeOwnView()`, `computePublicView()`, `evaluateSeller()`, `rankSellers()`, `computeSellerReport()`, `repInputsToJson()`, `repInputsFromJson()`, `DEFAULT_COMPLAINT_RULE`.

The rule is built and tested against the design's simulations; it has not yet run on live data. The numbers behind the complaint rule are modelled, not measured.

### Errors

```typescript
import { AzethError } from '@azeth/common';

try {
  // ...
} catch (err) {
  if (err instanceof AzethError) {
    console.error(err.code, err.message);
    // codes: BUDGET_EXCEEDED, GUARDIAN_REJECTED, INSUFFICIENT_BALANCE, PAYMENT_FAILED, OPERATION_REVERTED, ...
  }
}
```

`OPERATION_REVERTED` means the operation was included on-chain but its execution reverted: the gas fee was paid and nothing else happened.

### Validation Utilities

```typescript
import { validateAddress, validateChainName, isValidUrl } from '@azeth/common';

validateAddress('0x...');           // throws AzethError on invalid
validateChainName('base-sepolia');  // resolves aliases: 'base-sepolia' -> 'baseSepolia'
```

## Status of version 0.3.0

- **Breaking release.** Version 0.3.0 is built for the v2.0 contract generation, deployed on 2026-12-05, and uses only that deployment. The previous generation (v1.3) stays on Base Sepolia and Ethereum Sepolia and is no longer used by the tools. Its spending caps can be bypassed; nobody should fund a v1.3 account.
- **Testnets only.** v2.0 is deployed on Base Sepolia (chain id 84532), Ethereum Sepolia (11155111) and Arc testnet (5042002), at identical addresses. No mainnet deployment exists. The chain names `base` and `ethereum` are accepted by the code but have no contract addresses.
- **Internally reviewed; no external audit.**
- **The contract source is not public yet. It is published after an external audit.** What anyone can check today: the addresses, the bytecode, every transaction and event, and the behaviour (a payment above the cap fails on the chain).
- **Run live.** "Run live on Base Sepolia: account creation, a payment to an ordinary x402 seller through its hosted payment service, transfers through a hosted bundler, a rating and its withdrawal." On Arc testnet and Ethereum Sepolia: account creation and a transfer through a hosted bundler. These were test runs with test funds on 2026-12-05.
- **Not verified.** Anything on a mainnet; Circle's hosted payment service; slot settlement on Arc testnet and on Ethereum Sepolia; the scoring rule and the indexer on live data; the hosted Azeth server and gasless account creation. Not run live, shown on a local fork only: a transfer above the cap forced past the pre-flight check (the on-chain refusal), the guardian's co-signature and veto, slot release after expiry, an emergency withdrawal.
- **Administration.** Protocol administration (registering price feeds, the optional protocol fee and its recipient) is held by a single key, without a multisig or a delay. It cannot transfer funds out of accounts. It can switch on a protocol fee of up to 5 %, which is then added on top of payments made through the payment module (including ones already signed) and goes to a recipient it chooses; register, replace or remove price feeds and set price bands and the allowed price age (a wrong setting would make limits too loose or too tight for the affected token, or stop payments in it); and allow a token for all accounts at once, past each account's own token list (the dollar limits still apply). The protocol fee is 0 today.
- Azeth never holds an account's keys or funds. There is no Azeth token.

### Contract addresses (v2.0, the same on all three testnets)

| Contract | Address |
|---|---|
| Factory | `0x8e53Cd20652De970f399447fd36DF4fA39C8B7D2` |
| Guardian (limits) | `0x2500eeDCb62768448B6A3a6421b83DD265B388B0` |
| Payment module | `0xd8D05F86495F39214A227934a3bB11D81e952889` |
| Identity module | `0xB8a394D49FC9688fe3B235EBa107c485721D0Ba2` |
| Ratings | `0xcACbe8cDea7bc1D98379afBB69f219804865e82E` |
| Price oracle | `0x8E906148AD21aC926B2DdeD6e9451a5F5b64a182` |
| Account implementation | `0x8574E85a5aBE56f87fC11EE0C07e59d494d2a8ef` |
| Fixed 1-dollar price feed (Arc testnet only) | `0x127f7C989143bE997B1695768d4aBA620A4e2B07` |

| Chain | Chain id | First block of the deployment |
|---|---|---|
| Base Sepolia | 84532 | 67901868 |
| Ethereum Sepolia | 11155111 | 12278020 |
| Arc testnet | 5042002 | 75794505 |

On Arc testnet the price oracle uses a fixed 1-dollar feed for USDC, not a market feed.

## The guarantee and its riders

"An Azeth account pays ordinary x402 sellers, and even someone who has stolen the agent's key cannot move more than the per-payment cap in one payment or more than the daily limit in any 24 hours, on each chain, counting every payment, prepaid slot and transfer. Gas fees have their own budget per 24 hours, set at one tenth of the daily limit when the limits are set."

The sentence is valid only together with all of these riders:

1. It holds only for an account that has been created on that chain, with a separate guardian key and a separate emergency address. An account whose guardian or emergency address is the owner key is unprotected; the tools label it so. If the guardian key is also the emergency address, the guardian key alone can take all funds.
2. The owner key can propose to loosen the limits; that takes 24 hours and the guardian must veto it within that time. If nobody vetoes, the loosening takes effect.
3. Reserved payment slots count against the daily limit from the moment they are reserved. After a batch expires, the room of its unused slots can be released; a used slot keeps counting at its full maximum, even if less was paid. Without a release, the whole batch counts until 24 hours after its expiry.
4. A thief can spend slots that are already reserved. With batches bound to a seller (the tools' default) only to that seller; those amounts were counted when reserved.
5. The account pays sellers that use x402's standard "exact" scheme with signed transfer authorisations, and the seller's payment service must accept contract-wallet signatures longer than 65 bytes (the x402 reference code does; the hosted payment service behind the public x402 demo seller on Base Sepolia did, in a live payment on 2026-12-05; Circle's hosted service is not tested). It cannot pay through x402's metered ("upto"), refundable ("auth-capture") or channel ("batch-settlement") schemes.
6. An operation that exceeds a limit is still included on-chain, fails, and pays its fee from the fee budget. The fee budget is fixed in native currency when the limits are set, so its dollar value moves with the native price until the limits are next changed. It is zero until a fresh native price exists (anyone can then set it once), and a tightening never raises it, so after a tightening it can stay at a tenth of the earlier, higher limit or lower.
7. An approval given to a spender the guardian has whitelisted counts when it is granted, not when it is used, so an older approval can be drawn on top of a full daily limit.
8. These accounts cannot use protocols that rely on a wallet signature (Permit2, order-book signatures, permit-based paymasters). Module set and signer are fixed for the life of an account (no key rotation).

## Documentation

Documentation: [azeth.ai/docs](https://azeth.ai/docs)

## License

MIT. This package contains no contract source.
