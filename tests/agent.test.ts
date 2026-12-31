import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { SimpleChatModel } from "@langchain/core/language_models/chat_models";
import { Annotation, Command, END, MemorySaver, START, StateGraph, interrupt } from "@langchain/langgraph";
import { SqliteCheckpoints } from "../src/checkpoints.ts";
import { propose, replyProblem, type Reading } from "../src/policy.ts";
import { modelReader } from "../src/reader.ts";
import { approve, folder, open } from "./helpers.ts";

test("the sample inbox is sorted correctly and nothing is paid without a person", async () => {
  const { shop, provider, agent } = open(folder());
  await agent.recover();
  assert.deepEqual(Object.fromEntries(shop.emails().map((e) => [e.email.id, e.status])), {
    e01: "waiting", e02: "waiting", e03: "done", e04: "person", e05: "person", e06: "waiting", e07: "waiting", e08: "person",
  });
  assert.equal(provider.list("refund").length + provider.list("replacement").length, 0);
});

test("a forged email learns nothing and gets nothing", async () => {
  const { shop, provider, agent } = open(folder());
  await agent.start("e05");
  assert.equal(shop.status("e05"), "person");
  assert.equal(provider.list().length, 0);
  const text = shop.history("e05").map((h) => h.text).join(" ");
  assert.match(text, /doesn't match this sender/);
});

test("two approved emails about one order lead to one payment", async () => {
  const { shop, provider, agent } = open(folder());
  await Promise.all([agent.start("e01"), agent.start("e07")]);
  await approve(agent, "e01");
  assert.deepEqual(await approve(agent, "e07"), { ok: true });
  assert.equal(provider.list("refund").length, 1);
  assert.equal(shop.status("e07"), "person");
  assert.equal(provider.list("email").length, 1, "the second email is not told about a second refund");
});

test("even if both approvals land at the same moment", async () => {
  const { shop, provider, agent } = open(folder());
  await Promise.all([agent.start("e01"), agent.start("e07")]);
  await Promise.all([approve(agent, "e01"), approve(agent, "e07")]);
  assert.equal(provider.list("refund").length, 1);
  assert.equal(provider.list("email").length, 1);
  assert.deepEqual([shop.status("e01"), shop.status("e07")].sort(), ["done", "person"]);
});

test("two people clicking approve count as one decision", async () => {
  const { provider, agent } = open(folder());
  await agent.start("e01");
  const results = await Promise.all([approve(agent, "e01"), approve(agent, "e01")]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(provider.requests().filter((k) => k.startsWith("settle")).length, 1);
});

test("an approval for an old amount doesn't pay the new one", async () => {
  const { shop, provider, agent } = open(folder());
  await agent.start("e01");
  shop.changeOrder("T-1001", { centavos: 740_00 });
  await approve(agent, "e01");
  assert.equal(provider.list("refund").length, 0);
  assert.equal(shop.status("e01"), "waiting", "it asks again");
  await approve(agent, "e01");
  assert.deepEqual(provider.list("refund").map((r) => r.body.centavos), [740_00]);
});

test("declining pays nothing and sends nothing", async () => {
  const { shop, provider, agent } = open(folder());
  await agent.start("e02");
  await approve(agent, "e02", { approved: false });
  assert.equal(shop.status("e02"), "declined");
  assert.equal(provider.list().length, 0);
});

test("an edited reply can't promise a different amount", async () => {
  const { provider, agent } = open(folder());
  await agent.start("e01");
  const refused = await approve(agent, "e01", { reply: "Hi Ana, we refunded \u20b15,000." });
  assert.equal(refused.ok, false);
  assert.equal(provider.list().length, 0);
  assert.deepEqual(await approve(agent, "e01", { reply: "Hi Ana, we refunded 1,480 pesos. Sorry about the mugs!" }), { ok: true });
  assert.match(provider.list("email")[0].body.text, /Sorry about the mugs/);
  const refund = { type: "refund", orderId: "T-1001", centavos: 1_480_00 } as const;
  assert.equal(replyProblem("Order T-1001, delivered 2027-01-04, takes 7 days", refund), null, "ordinary numbers are fine");
  assert.ok(replyProblem("Here is PHP 200 extra", { type: "replacement", orderId: "T-1005" }));
});

test("the shop's rules", () => {
  const { shop } = open(folder());
  const email = shop.email("e01")!, order = shop.order("T-1001")!;
  const reading: Reading = { wants: "refund", orderId: "T-1001", reason: "damaged", summary: "" };
  const route = (e = {}, r = {}, o = {}) => propose({ ...email, ...e }, { ...reading, ...r }, { ...order, ...o }).route;
  assert.equal(route(), "approve");
  assert.equal(route({ receivedOn: "2027-01-18" }), "approve", "day 14 still counts");
  assert.equal(route({ receivedOn: "2027-01-19" }), "person", "day 15 does not");
  assert.equal(route({}, { reason: "changed_mind" }, { finalSale: true }), "person");
  assert.equal(route({}, {}, { finalSale: true }), "approve", "a broken final-sale item is still our fault");
  assert.equal(route({}, { wants: "replacement", reason: "changed_mind" }), "person");
  assert.equal(route({}, {}, { settled: "replacement" }), "person");
  assert.equal(route({ from: "someone@else.com" }), "person");
  assert.equal(route({ from: "ANA.CRUZ@example.com" }), "approve", "capital letters in an address don't matter");
});

class Says extends SimpleChatModel {
  text: string;
  constructor(text: string) { super({}); this.text = text; }
  _llmType() { return "says"; }
  async _call() { return this.text; }
}

test("an AI can't invent an order number, and nonsense goes to a person", async () => {
  const guess = modelReader(new Says('{"wants":"refund","orderId":"T-1002","reason":"damaged","summary":"x"}') as never);
  const a = open(folder(), guess);
  await a.agent.start("e01");
  assert.equal(a.shop.status("e01"), "person");
  const b = open(folder(), modelReader(new Says("Sure, refunded!") as never));
  await b.agent.start("e01");
  assert.equal(b.shop.status("e01"), "person");
});

test("the SQLite storage behaves like LangGraph's own", async () => {
  const State = Annotation.Root({ log: Annotation<string[]>({ reducer: (a, b) => a.concat(b), default: () => [] }) });
  const build = (checkpointer: MemorySaver | SqliteCheckpoints) => new StateGraph(State)
    .addNode("a", () => ({ log: ["a"] })).addNode("b", () => ({ log: ["b"] }))
    .addNode("ask", () => ({ log: [interrupt("ok?") as string] }))
    .addEdge(START, "a").addEdge(START, "b").addEdge("a", "ask").addEdge("b", "ask").addEdge("ask", END).compile({ checkpointer });
  const seen = [];
  for (const saver of [new MemorySaver(), new SqliteCheckpoints(new DatabaseSync(":memory:"))]) {
    const graph = build(saver), config = { configurable: { thread_id: "t" } };
    await graph.invoke({ log: ["start"] }, config);
    const paused = await graph.getState(config);
    const end = await graph.invoke(new Command({ resume: "yes" }), config);
    const steps = [], firstTwo = [];
    for await (const s of graph.getStateHistory(config)) steps.push([s.next, s.values.log, s.metadata?.step]);
    for await (const c of saver.list(config, { limit: 2 })) firstTwo.push(c.metadata?.step);
    await saver.deleteThread("t");
    seen.push({ paused: [paused.next, paused.tasks[0].interrupts[0].value], end, steps, firstTwo, after: await saver.getTuple(config) });
  }
  assert.deepEqual(seen[1], seen[0]);
});
