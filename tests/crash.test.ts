import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { describe, test } from "node:test";
import { approve, folder, open } from "./helpers.ts";

const runAndDie = (dir: string, point: string) => new Promise<number | null>((done) => {
  spawn(process.execPath, [path.join(import.meta.dirname, "worker.ts"), dir, point], { stdio: "ignore" }).on("close", (code) => done(code));
});

describe("killed at any step, the customer is paid once and emailed once", { concurrency: 3 }, () => {
  for (const point of ["after-check", "after-decision", "before-pay", "after-pay", "before-email", "after-email"]) {
    test(point, async () => {
      const dir = folder();
      assert.notEqual(await runAndDie(dir, point), 0, "the process must really have died");
      const { shop, provider, agent } = open(dir);
      assert.notEqual(shop.status("e01"), "done", "it died before finishing");
      await agent.recover();
      if (point === "after-check") {
        assert.equal(provider.list("refund").length, 0, "nobody has approved yet, so nothing may be paid");
        await approve(agent, "e01");
      }
      assert.equal(shop.status("e01"), "done");
      assert.deepEqual(provider.list("refund").map((r) => r.body.centavos), [1_480_00]);
      assert.equal(provider.list("email").filter((e) => e.key === "reply:e01").length, 1);
      assert.equal(shop.order("T-1001")!.settled, "refund");
      if (point === "after-pay") assert.equal(provider.requests().filter((k) => k === "settle:T-1001").length, 2, "the refund really was asked for twice, and paid once");
    });
  }
});
