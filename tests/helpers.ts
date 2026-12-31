import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgent } from "../src/agent.ts";
import { Provider } from "../src/provider.ts";
import { ruleReader, type Reader } from "../src/reader.ts";
import { addSamples } from "../src/sample.ts";
import { Shop } from "../src/shop.ts";

export const folder = () => mkdtempSync(path.join(tmpdir(), "approval-"));
export function open(dir: string, reader: Reader = ruleReader) {
  const shop = new Shop(path.join(dir, "shop.db"));
  const provider = new Provider(path.join(dir, "provider.db"));
  addSamples(shop);
  return { shop, provider, agent: createAgent({ shop, provider, reader }) };
}
export async function approve(agent: ReturnType<typeof createAgent>, id: string, extra: { reply?: string; approved?: boolean } = {}) {
  const pause = await agent.waiting(id);
  if (!pause) throw new Error(`${id} is not waiting`);
  return agent.decide(id, { approved: extra.approved ?? true, by: "Mia", note: "", reply: extra.reply ?? null, fingerprint: pause.proposal.fingerprint });
}
