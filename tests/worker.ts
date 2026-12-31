// Runs in its own process so the crash test can kill it for real. Arguments: folder, crash point.
import path from "node:path";
import { createAgent } from "../src/agent.ts";
import { Provider } from "../src/provider.ts";
import { ruleReader } from "../src/reader.ts";
import { addSamples } from "../src/sample.ts";
import { Shop } from "../src/shop.ts";

const [dir, point] = process.argv.slice(2);
const shop = new Shop(path.join(dir, "shop.db"));
const provider = new Provider(path.join(dir, "provider.db"));
addSamples(shop);
const agent = createAgent({ shop, provider, reader: ruleReader, crash: (at) => { if (at === point) process.kill(process.pid, "SIGKILL"); } });
await agent.start("e01");
const pause = await agent.waiting("e01");
await agent.decide("e01", { approved: true, by: "Mia", note: "", reply: null, fingerprint: pause!.proposal.fingerprint });
