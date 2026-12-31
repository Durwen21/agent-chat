import { Annotation, Command, END, START, StateGraph, interrupt, isInterrupted } from "@langchain/langgraph";
import { SqliteCheckpoints } from "./checkpoints.ts";
import { fingerprint, propose, replyProblem, writeReply, type Proposal, type Reading } from "./policy.ts";
import type { Provider } from "./provider.ts";
import type { Reader } from "./reader.ts";
import type { Decision, Shop } from "./shop.ts";

const State = Annotation.Root({
  emailId: Annotation<string>,
  reading: Annotation<Reading | null>,
  proposal: Annotation<Proposal>,
  reply: Annotation<string>,
  decision: Annotation<Decision | null>,
});

/** Test hook: the crash test uses it to kill the process at an exact point. */
export type Crash = (point: string) => void;

export function createAgent({ shop, provider, reader, crash = () => {} }: { shop: Shop; provider: Provider; reader: Reader; crash?: Crash }) {
  const graph = new StateGraph(State)
    .addNode("read", async ({ emailId }) => {
      const email = shop.email(emailId)!;
      try {
        const reading = await reader(email);
        shop.note(emailId, `Read the email: ${reading.summary}`);
        return { reading };
      } catch (error) {
        console.error(`reading ${emailId}:`, error instanceof Error ? error.message : error);
        return { reading: null };
      }
    })
    .addNode("check", ({ emailId, reading }) => {
      const email = shop.email(emailId)!;
      if (!reading) return { proposal: { route: "person", why: "The email couldn't be read automatically.", checks: [] } as Proposal };
      const order = reading.orderId ? shop.order(reading.orderId) : undefined;
      const proposal = propose(email, reading, order);
      crash("after-check");
      return { proposal, decision: null, reply: proposal.route === "person" ? "" : writeReply(email, proposal.action, order!) };
    })
    .addNode("ask", ({ emailId, proposal, reply }) => {
      // Everything above an interrupt runs again when the case resumes, so this step does nothing else.
      return { decision: interrupt<unknown, Decision>({ emailId, proposal, reply }) };
    })
    .addNode("act", ({ emailId, proposal, decision, reading }) => {
      if (proposal.route === "person") return {};
      const { action } = proposal;
      if (action.type === "reply_only") return {};
      // Belt and braces: the graph only leads here after a decision, and this refuses to pay without one.
      if (!decision?.approved) throw new Error("No approval on record.");
      crash("before-pay");
      // One key per order, not per email or per click. That is what makes a retry harmless.
      const key = `settle:${action.orderId}`;
      const { doneFor } = provider.send(action.type, key, { ...action, emailId });
      crash("after-pay");
      // Another email about the same order got there first: don't tell this customer something was done for them.
      if (doneFor !== emailId) return { proposal: { route: "person", why: `Order ${action.orderId} was already settled for another email.`, checks: proposal.checks } as Proposal };
      shop.changeOrder(reading!.orderId!, { settled: action.type });
      shop.note(emailId, action.type === "refund" ? `Refund sent for ${action.orderId}` : `Replacement booked for ${action.orderId}`);
      return {};
    })
    .addNode("answer", ({ emailId, reply, decision }) => {
      crash("before-email");
      provider.send("email", `reply:${emailId}`, { emailId, to: shop.email(emailId)!.from, text: decision?.reply ?? reply });
      crash("after-email");
      shop.note(emailId, "Reply sent to the customer");
      shop.setStatus(emailId, "done");
      return {};
    })
    .addNode("hand_over", ({ emailId, proposal, decision }) => {
      if (decision && !decision.approved) {
        shop.note(emailId, `Declined by ${decision.by}${decision.note ? `: ${decision.note}` : ""}. A person will reply.`);
        shop.setStatus(emailId, "declined");
      } else if (proposal.route === "person") {
        shop.note(emailId, `Passed to a person. ${proposal.why}`);
        shop.setStatus(emailId, "person");
      }
      return {};
    })
    .addEdge(START, "read")
    .addEdge("read", "check")
    .addConditionalEdges("check", ({ proposal }) => ({ approve: "ask", auto: "answer", person: "hand_over" })[proposal.route], ["ask", "answer", "hand_over"])
    .addConditionalEdges("ask", ({ emailId, proposal, decision }) => {
      if (!decision!.approved) return "hand_over";
      if (proposal.route === "person") return "hand_over";
      const { action } = proposal;
      if (action.type === "reply_only") return "answer";
      // The world may have moved while this waited: another email settled the order, or its price was corrected.
      const order = shop.order(action.orderId)!;
      if (fingerprint(action, order) === proposal.fingerprint) return "act";
      shop.note(emailId, "The order changed after this was prepared, so it was checked again");
      return "check";
    }, ["act", "answer", "check", "hand_over"])
    .addConditionalEdges("act", ({ proposal }) => (proposal.route === "person" ? "hand_over" : "answer"), ["answer", "hand_over"])
    .addEdge("answer", END)
    .addEdge("hand_over", END)
    .compile({ checkpointer: new SqliteCheckpoints(shop.db) });

  const configFor = (emailId: string) => ({ configurable: { thread_id: emailId }, durability: "sync" as const });
  const running = new Map<string, Promise<void>>();

  /** One case is never worked on twice at once in this process. */
  function run(emailId: string, input: { emailId: string } | Command | null): Promise<void> {
    const turn = (running.get(emailId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (["done", "person", "declined"].includes(shop.status(emailId)!)) return;
      shop.setStatus(emailId, "working");
      const result = await graph.invoke(input as never, configFor(emailId));
      if (isInterrupted(result)) shop.setStatus(emailId, "waiting");
    });
    running.set(emailId, turn);
    return turn.finally(() => running.get(emailId) === turn && running.delete(emailId));
  }

  /** What is waiting for a person right now, exactly as they should see it. */
  async function waiting(emailId: string) {
    const state = await graph.getState(configFor(emailId));
    const pause = state.tasks.flatMap((t) => t.interrupts)[0]?.value as { proposal: Extract<Proposal, { route: "approve" | "auto" }>; reply: string } | undefined;
    return pause && state.next.includes("ask") ? pause : undefined;
  }

  return {
    start: (emailId: string) => run(emailId, { emailId }),
    waiting,
    values: async (emailId: string) => (await graph.getState(configFor(emailId))).values as Partial<typeof State.State>,

    /** Saves the decision first, then acts on it. If the program dies in between, `recover` picks it up. */
    async decide(emailId: string, decision: Decision): Promise<{ ok: true } | { ok: false; why: string }> {
      const pause = await waiting(emailId);
      if (!pause) return { ok: false, why: "This case isn't waiting for a decision any more." };
      if (pause.proposal.fingerprint !== decision.fingerprint) return { ok: false, why: "The proposal changed since you opened it. Read it again." };
      const problem = decision.approved && decision.reply !== null ? replyProblem(decision.reply, pause.proposal.action) : null;
      if (problem) return { ok: false, why: problem };
      if (!shop.decide(emailId, decision)) return { ok: false, why: "Someone has already decided this one." };
      shop.note(emailId, `${decision.approved ? "Approved" : "Declined"} by ${decision.by}`);
      crash("after-decision");
      await run(emailId, new Command({ resume: decision }));
      return { ok: true };
    },

    /** Call at startup: finishes whatever was interrupted by a crash or a restart. */
    async recover() {
      for (const { email: { id }, status } of shop.emails()) {
        if (["done", "person", "declined"].includes(status)) continue;
        const pause = await waiting(id);
        const decision = pause && shop.decision(id, pause.proposal.fingerprint);
        if (pause && !decision) shop.setStatus(id, "waiting");
        else if (decision) await run(id, new Command({ resume: decision }));
        else {
          const state = await graph.getState(configFor(id));
          await run(id, state.next.length ? null : { emailId: id });
        }
      }
    },
  };
}
export type Agent = ReturnType<typeof createAgent>;
