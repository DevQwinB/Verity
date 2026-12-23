/** Creates a funded testnet seller and buyer and writes their keys to .env. */
import { existsSync, writeFileSync } from "node:fs";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const usdc = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");

if (existsSync(".env")) throw new Error(".env already exists; delete it to make new accounts");

async function account(buy?: string): Promise<Keypair> {
  const kp = Keypair.random();
  const funded = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!funded.ok) throw new Error(`friendbot: ${funded.status}`);
  const tx = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.changeTrust({ asset: usdc }));
  if (buy) {
    // Test USDC from the testnet exchange. https://faucet.circle.com also works.
    tx.addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: "1000",
        destination: kp.publicKey(),
        destAsset: usdc,
        destAmount: buy,
      })
    );
  }
  const built = tx.setTimeout(60).build();
  built.sign(kp);
  await horizon.submitTransaction(built);
  return kp;
}

const seller = await account();
const buyer = await account("2");
writeFileSync(".env", `SELLER_SECRET_KEY=${seller.secret()}\nBUYER_SECRET_KEY=${buyer.secret()}\n`, { mode: 0o600 });
console.log(`seller ${seller.publicKey()}\nbuyer  ${buyer.publicKey()} (2 test USDC)\nkeys written to .env`);
