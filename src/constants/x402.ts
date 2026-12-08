/** x402 402-response extension key that marks a seller as accepting pre-settled smart-account
 *  payments (the `X-Payment-Tx` / `X-Payment-From` proof headers). The Azeth provider toolkit's
 *  `preSettledPaymentMiddleware` adds it; the SDK pays from a smart account only when it is present,
 *  because that payment settles on-chain before the seller sees the proof. */
export const PRE_SETTLED_EXTENSION_KEY = 'azeth-pre-settled';
