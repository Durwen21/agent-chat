import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import * as z from "zod";
import type { Agent } from "./agent.ts";
import { pesos } from "./policy.ts";
import type { Shop } from "./shop.ts";

const FILES: Record<string, [string, string]> = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"], "/style.css": ["style.css", "text/css"], "/inter.woff2": ["inter.woff2", "font/woff2"], "/inter-ext.woff2": ["inter-ext.woff2", "font/woff2"] };
const Decide = z.object({ approved: z.boolean(), by: z.string().trim().min(1).max(60), note: z.string().max(300).default(""), reply: z.string().max(3000).nullable().default(null), fingerprint: z.string().length(16) });
const NewEmail = z.object({ from: z.email().max(120), name: z.string().trim().min(1).max(60), subject: z.string().trim().max(150), body: z.string().trim().min(3).max(6000), hasPhoto: z.boolean().default(false) });

export function createApp({ shop, agent, modelName }: { shop: Shop; agent: Agent; modelName: string | null }): Server {
  async function view(id: string) {
    const email = shop.email(id);
    if (!email) return undefined;
    const pause = await agent.waiting(id);
    const { reading, proposal } = await agent.values(id);
    const order = reading?.orderId ? shop.order(reading.orderId) : undefined;
    const mine = order && order.email.toLowerCase() === email.from.toLowerCase();
    return {
      email, status: shop.status(id), summary: reading?.summary ?? null, history: shop.history(id),
      order: mine ? { id: order.id, item: order.item, price: pesos(order.centavos), deliveredOn: order.deliveredOn, dueOn: order.dueOn } : null,
      why: proposal?.route === "person" ? proposal.why : null,
      waiting: pause ? { ...pause.proposal, amount: pause.proposal.action.type === "refund" ? pesos(pause.proposal.action.centavos) : null, reply: pause.reply } : null,
    };
  }

  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    try {
      // There is no sign-in, so only pages opened from this computer may talk to it, whatever name they used to get here.
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "")) return send(403, { error: "Open this from the computer it runs on." });
      const { pathname } = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && FILES[pathname]) {
        const [file, type] = FILES[pathname];
        res.writeHead(200, { "content-type": `${type}; charset=utf-8`, "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'", "x-content-type-options": "nosniff" });
        return res.end(await readFile(path.join(import.meta.dirname, "../public", file)));
      }
      if (req.method === "GET" && pathname === "/api/cases") {
        return send(200, { model: modelName, cases: shop.emails().map(({ email, status }) => ({ id: email.id, name: email.name, subject: email.subject, status })) });
      }
      const [, id, decision] = pathname.match(/^\/api\/cases\/([\w-]{1,60})(\/decision)?$/) ?? [];
      if (req.method === "GET" && id && !decision) {
        const found = await view(id);
        return found ? send(200, found) : send(404, { error: "There is no such email." });
      }
      if (req.method === "POST") {
        if (!req.headers["content-type"]?.startsWith("application/json")) return send(415, { error: "Send JSON." });
        const body = await readJson(req);
        if (id && decision) {
          const input = Decide.safeParse(body);
          if (!input.success) return send(400, { error: "Add your name before you decide." });
          const result = await agent.decide(id, input.data);
          return result.ok ? send(200, await view(id)) : send(409, { error: result.why });
        }
        if (pathname === "/api/emails") {
          const input = NewEmail.safeParse(body);
          if (!input.success) return send(400, { error: "An email needs a valid address, a name and a message." });
          const email = { ...input.data, id: randomUUID(), receivedOn: SAMPLE_TODAY };
          shop.addEmail(email);
          await agent.start(email.id);
          return send(201, await view(email.id));
        }
      }
      send(404, { error: "Not found." });
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return send(400, { error: "That request couldn't be read." });
      console.error(error);
      send(500, { error: "Something went wrong. Nothing was lost: restart the server and it carries on." });
    }
  });
}

/** The made-up orders have fixed dates, so new demo emails arrive on a matching day. */
const SAMPLE_TODAY = "2027-01-06";

async function readJson(req: IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of req) if ((raw += chunk).length > 50_000) throw new RangeError("too long");
  return JSON.parse(raw);
}

if (process.argv[1] === import.meta.filename) {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const [{ createAgent }, { loadModel }, { Provider }, { modelReader, ruleReader }, { addSamples }, { Shop }] = await Promise.all([
    import("./agent.ts"), import("./model.ts"), import("./provider.ts"), import("./reader.ts"), import("./sample.ts"), import("./shop.ts"),
  ]);
  const dir = process.argv.includes("--fresh") ? mkdtempSync(path.join(tmpdir(), "approval-inbox-")) : "data";
  mkdirSync(dir, { recursive: true });
  const shop = new Shop(path.join(dir, "shop.db"));
  addSamples(shop);
  const model = await loadModel();
  const agent = createAgent({ shop, provider: new Provider(path.join(dir, "provider.db")), reader: model ? modelReader(model) : ruleReader });
  await agent.recover();
  const port = Number(process.env.PORT ?? 4320);
  createApp({ shop, agent, modelName: model ? process.env.MODEL! : null }).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
}
