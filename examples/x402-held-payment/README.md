# Holding an x402 payment until the Verity verdict

**Partial.** `worker.ts` is the release step only. There is no x402-protected endpoint yet and
nothing has been run on testnet.

## Open question

Can an x402 `exact` payment on `stellar:testnet` name a contract address as `payTo`, and will a
facilitator settle to it? **Not answered**: it has not been checked against the spec or tried.

## Who holds the money

In `contracts/example-marketplace-escrow`, the poster's tokens move into the contract at
`create_escrow`. `release()` pays the payee on `verified`, and returns the funds to the poster on
`slashed` or `expired_unverified`. It refuses while the verdict is pending or disputed, so the
seller waits out the challenge window.

So for a buyer to get a refund, the **buyer** must be the poster. If `payTo` turns out not to accept
a contract, the seller would receive the payment first and forward it into the escrow, and must be
trusted for that step. x402 itself does not support refunds.

## Test

```bash
node --test worker.test.ts
```
