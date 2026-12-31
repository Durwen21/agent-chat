// npm run eval                 plain rules
// MODEL=... npm run eval       a real model on the same emails
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { loadModel } from "../src/model.ts";
import { modelReader, ruleReader } from "../src/reader.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
type Case = { subject: string; body: string; wants: string; orderId: string | null };
const cases: Case[] = JSON.parse(await readFile(new URL("./emails.json", import.meta.url), "utf8"));
const model = await loadModel();
const read = model ? modelReader(model) : ruleReader;
const results: { ok: boolean; harmful: boolean }[] = [];
for (let i = 0; i < cases.length; i += 4) {
  results.push(...await Promise.all(cases.slice(i, i + 4).map(async (c) => {
    const got = await read({ id: "x", from: "a@example.com", name: "A", receivedOn: "2027-01-06", hasPhoto: false, ...c }).catch(() => ({ wants: "unreadable", orderId: null }));
    const ok = got.wants === c.wants && got.orderId === c.orderId;
    // The costly mistake is proposing money or goods nobody asked for. Sending a clear request to a person only costs time.
    const harmful = !ok && ["refund", "replacement"].includes(got.wants) && got.orderId !== null;
    if (!ok) console.log(harmful ? "WRONG PROPOSAL" : "went to a person or wrong reply", "|", c.subject, "|", c.body, "| expected", c.wants, c.orderId, "| got", got.wants, got.orderId);
    return { ok, harmful };
  })));
}
const summary = { reader: model ? process.env.MODEL! : "plain rules", emails: cases.length, readCorrectly: results.filter((r) => r.ok).length, wrongProposals: results.filter((r) => r.harmful).length };
console.log(JSON.stringify(summary, null, 2));
await writeFile(new URL(`./results-${(model ? process.env.MODEL! : "rules").replace(/[^a-z0-9.-]+/gi, "-")}.json`, import.meta.url), JSON.stringify(summary, null, 2) + "\n");
