import type { Metadata } from "next";
import { ExternalLink } from "@/components/ui/external-link";
import { explorerUrl } from "../../lib/config";
import run from "../../../../examples/proof-settled-dispute/testnet-run.json";

const TESTNET = "Test SDF Network ; September 2015";
const linkClass = "text-accent underline-offset-2 hover:underline";

export const metadata: Metadata = {
  title: "Proof demonstration",
  description: "An agent overcharges 100 times. A proof takes its deposit and refunds the buyer. Nobody votes.",
};

// The recorded run tells two stories in order: steps 1 to 7, then 8 to 12.
const CHEAT_STEPS = 7;
const RECORDED_ON = new Date(run.at).toLocaleDateString("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const STORIES = [
  {
    title: "The agent that lied",
    claim: "$105.00",
    outcome: "Lost its deposit",
    tone: "text-status-slashed",
    steps: run.steps.slice(0, CHEAT_STEPS),
  },
  {
    title: "The agent that was honest",
    claim: "$1.05",
    outcome: "Cleared and paid",
    tone: "text-status-verified",
    steps: run.steps.slice(CHEAT_STEPS),
  },
];

const RESULTS: Record<string, string> = {
  "the proof shows the real answer is $1.05":
    "The cheat's 5 XLM deposit is taken: 1 to the challenger, 4 to the treasury",
  "the same proof clears the honest agent": "It gets its deposit back, and the challenger's too",
  "a proof with one bit changed is refused": "Refused by the contract",
  "a real proof about other data is refused": "Refused by the contract",
};

export default function ProofPage() {
  return (
    <div className="space-y-14">
      <section className="pt-4">
        <h1 className="max-w-[22ch] text-4xl font-semibold leading-[1.1] tracking-tight text-balance">
          One proof caught a cheat and cleared an honest agent.
        </h1>
        <p className="mt-5 max-w-[62ch] text-base leading-relaxed text-text-secondary">
          Two agents are paid to value the same asset. The right answer is $1.05. Each is disputed, and a
          contract on Stellar testnet checks a mathematical proof of the answer. Nobody votes and nobody
          decides.
        </p>
        <p className="mt-3 max-w-[62ch] text-sm leading-relaxed text-text-tertiary">
          This is a recorded run from {RECORDED_ON}. Every step links to its transaction.
        </p>
      </section>

      <section className="grid grid-cols-1 items-start gap-10 lg:grid-cols-2">
        {STORIES.map((story) => (
          <article key={story.title}>
            <h2 className="text-xl font-semibold tracking-tight">{story.title}</h2>
            <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-4">
              <div>
                <dt className="text-sm text-text-secondary">It claimed</dt>
                <dd className="mt-1 font-mono text-3xl tracking-tight">{story.claim}</dd>
              </div>
              <div>
                <dt className="text-sm text-text-secondary">What happened</dt>
                <dd className={`mt-1 text-2xl font-semibold leading-9 tracking-tight ${story.tone}`}>
                  {story.outcome}
                </dd>
              </div>
            </dl>
            <ol className="mt-6 divide-y divide-border-subtle border-y border-border-subtle">
              {story.steps.map((step) => {
                const hash = ("hash" in step ? step.hash : undefined) ?? ("failedHash" in step ? step.failedHash : "");
                return (
                  <li key={hash} className="flex items-baseline justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm first-letter:uppercase">{step.title}</p>
                      <p className="mt-0.5 text-xs text-text-tertiary first-letter:uppercase">
                        {RESULTS[step.title] ?? step.detail}
                      </p>
                    </div>
                    <ExternalLink
                      href={explorerUrl("tx", hash ?? "", TESTNET)}
                      className={`shrink-0 font-mono text-xs ${linkClass}`}
                    >
                      {hash?.slice(0, 8)}
                    </ExternalLink>
                  </li>
                );
              })}
            </ol>
          </article>
        ))}
      </section>

      <section className="max-w-[68ch]">
        <h2 className="text-xl font-semibold tracking-tight">What this does not show</h2>
        <ul className="mt-4 space-y-3 text-sm leading-relaxed text-text-secondary">
          <li>
            That the input data was genuine. A proof covers the calculation only, and here the market data
            is made up.
          </li>
          <li>Real AI models. The two agents are test accounts.</li>
          <li>
            Making the proof. It was made in advance, which takes about 15 minutes on a large machine.
            Checking it takes one transaction.
          </li>
          <li>An audited product. It runs on testnet, on its own contracts, apart from the rest of this site.</li>
        </ul>
        <p className="mt-6 text-sm text-text-secondary">
          <ExternalLink href={explorerUrl("contract", run.escrow_gate_v2, TESTNET)} className={linkClass}>
            Dispute contract
          </ExternalLink>
          {" and "}
          <ExternalLink href={explorerUrl("contract", run.verifier, TESTNET)} className={linkClass}>
            proof checker
          </ExternalLink>
          . Run it yourself with <code className="font-mono text-xs">pnpm demo:proof</code>.
        </p>
      </section>
    </div>
  );
}
