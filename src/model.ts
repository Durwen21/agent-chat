import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { SimpleChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";

/** MODEL is "provider:model". Unset means no model: plain rules read the email and fill in the reply. */
export async function loadModel(name = process.env.MODEL): Promise<BaseChatModel | undefined> {
  if (!name) return undefined;
  if (name.startsWith("claude-cli:")) return new ClaudeCli(name.slice("claude-cli:".length));
  const { initChatModel } = await import("langchain/chat_models/universal");
  // Room to think: current models count their thinking against this limit, and a small one can swallow the whole answer.
  return (await initChatModel(name, { maxTokens: 4096, maxRetries: 2 })) as unknown as BaseChatModel;
}

/** For your own evals when you have Claude Code signed in and no API key. Not for serving other people. */
class ClaudeCli extends SimpleChatModel {
  readonly model: string;
  constructor(model: string) {
    super({});
    this.model = model;
  }
  _llmType() {
    return "claude-cli";
  }
  _call(messages: BaseMessage[]): Promise<string> {
    const system = messages.filter((m) => m.type === "system").map((m) => m.text).join("\n");
    const rest = messages.filter((m) => m.type !== "system").map((m) => m.text).join("\n\n");
    return new Promise((done, fail) => {
      const run = spawn("claude", ["-p", "--model", this.model, "--tools", "", "--setting-sources", "", "--no-session-persistence", "--system-prompt", system], { cwd: tmpdir(), timeout: 90_000 });
      let out = "", err = "";
      run.stdout.on("data", (d) => (out += d));
      run.stderr.on("data", (d) => (err += d));
      run.on("error", fail);
      run.on("close", (code) => (code === 0 ? done(out) : fail(new Error(`claude exited with ${code}: ${(err || out).slice(0, 200)}`))));
      run.stdin.end(rest);
    });
  }
}
