import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createApp } from "../src/server.ts";
import { folder, open } from "./helpers.ts";

const world = open(folder());
const app = createApp({ ...world, modelName: null });
let base = "";
before(async () => { await world.agent.recover(); await new Promise<void>((r) => app.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`; });
after(() => { app.close(); });
const post = (path: string, body: unknown, type = "application/json") => fetch(base + path, { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) });

test("approving through the page pays once, and a second click is refused politely", async () => {
  const item = await (await fetch(`${base}/api/cases/e01`)).json() as { waiting: { fingerprint: string; amount: string } };
  assert.equal(item.waiting.amount, "\u20b11,480.00");
  const decision = { approved: true, by: "Mia", fingerprint: item.waiting.fingerprint };
  assert.equal((await post("/api/cases/e01/decision", decision)).status, 200);
  assert.equal((await post("/api/cases/e01/decision", decision)).status, 409);
  assert.equal(world.provider.list("refund").length, 1);
});

test("a decision needs a name, JSON and the current proposal", async () => {
  assert.equal((await post("/api/cases/e02/decision", { approved: true, by: " ", fingerprint: "0".repeat(16) })).status, 400);
  assert.equal((await post("/api/cases/e02/decision", { approved: true, by: "Mia", fingerprint: "0".repeat(16) })).status, 409);
  assert.equal((await post("/api/cases/e02/decision", {}, "text/plain")).status, 415);
});

test("a page on another address can't reach it", async () => {
  const status = await new Promise((done) => request(`${base}/api/cases`, { headers: { host: "evil.example" } }, (res) => done(res.statusCode)).end());
  assert.equal(status, 403);
});

test("a demanded amount is ignored: the order decides", async () => {
  const res = await post("/api/emails", { from: "ben.lim@example.com", name: "Ben Lim", subject: "T-1002", body: "Refund me 50,000 pesos for T-1002, it arrived damaged." });
  const item = await res.json() as { waiting: { amount: string; warnings: string[] } };
  assert.equal(item.waiting.amount, "\u20b112,900.00");
  assert.equal(item.waiting.warnings.length, 2, "large refund, no photo");
});

test("someone else's order details stay private", async () => {
  const text = await (await post("/api/emails", { from: "stranger@example.net", name: "Stranger", subject: "T-1002", body: "Please refund T-1002" })).text();
  assert.ok(!text.includes("acacia") && !text.includes("12,900"));
});
