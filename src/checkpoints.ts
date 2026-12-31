import type { DatabaseSync } from "node:sqlite";
import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver, WRITES_IDX_MAP, compareWritesSortKeys, copyCheckpoint, getCheckpointId, writesSortKey,
  type Checkpoint, type CheckpointListOptions, type CheckpointMetadata, type CheckpointTuple, type PendingWrite,
} from "@langchain/langgraph-checkpoint";

type Row = { thread_id: string; ns: string; id: string; parent: string | null; type: string; body: Uint8Array; meta_type: string; meta: Uint8Array };
type WriteRow = { task: string; idx: number; channel: string; type: string; value: Uint8Array; path: string };

/**
 * LangGraph's memory, kept in Node's own SQLite. The official SQLite saver needs a compiled add-on, which fails to
 * install where there is no prebuilt file and no C++ compiler. This one has nothing to compile.
 * shortcut: no upgrade path for checkpoints written before format 4, because a new database has none.
 */
export class SqliteCheckpoints extends BaseCheckpointSaver {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    super();
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS checkpoints (thread_id TEXT, ns TEXT, id TEXT, parent TEXT, type TEXT, body BLOB, meta_type TEXT, meta BLOB, PRIMARY KEY (thread_id, ns, id));
      CREATE TABLE IF NOT EXISTS checkpoint_writes (thread_id TEXT, ns TEXT, id TEXT, task TEXT, idx INTEGER, channel TEXT, type TEXT, value BLOB, path TEXT, PRIMARY KEY (thread_id, ns, id, task, idx));`);
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const { thread_id, checkpoint_ns = "" } = config.configurable ?? {};
    if (thread_id === undefined) return undefined;
    const id = getCheckpointId(config);
    const row = (id
      ? this.#db.prepare("SELECT * FROM checkpoints WHERE thread_id = ? AND ns = ? AND id = ?").get(thread_id, checkpoint_ns, id)
      : this.#db.prepare("SELECT * FROM checkpoints WHERE thread_id = ? AND ns = ? ORDER BY id DESC LIMIT 1").get(thread_id, checkpoint_ns)) as Row | undefined;
    return row && this.#tuple(row);
  }

  async *list(config: RunnableConfig, { before, limit, filter }: CheckpointListOptions = {}): AsyncGenerator<CheckpointTuple> {
    const { thread_id, checkpoint_ns, checkpoint_id } = config.configurable ?? {};
    const where: string[] = [], values: string[] = [];
    for (const [test, value] of [["thread_id = ?", thread_id], ["ns = ?", checkpoint_ns], ["id = ?", checkpoint_id], ["id < ?", before?.configurable?.checkpoint_id]]) {
      if (value !== undefined) { where.push(test); values.push(value); }
    }
    const rows = this.#db.prepare(`SELECT * FROM checkpoints ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC`).all(...values) as Row[];
    let left = limit ?? Infinity;
    for (const row of rows) {
      if (left <= 0) return;
      const tuple = await this.#tuple(row);
      if (filter && !Object.entries(filter).every(([k, v]) => (tuple.metadata as Record<string, unknown>)[k] === v)) continue;
      left--;
      yield tuple;
    }
  }

  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata): Promise<RunnableConfig> {
    const { thread_id, checkpoint_ns = "", checkpoint_id = null } = config.configurable ?? {};
    if (thread_id === undefined) throw new Error('A checkpoint needs a "thread_id" in its config.');
    const [[type, body], [metaType, meta]] = await Promise.all([this.serde.dumpsTyped(copyCheckpoint(checkpoint)), this.serde.dumpsTyped(metadata)]);
    this.#db.prepare("INSERT OR REPLACE INTO checkpoints VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(thread_id, checkpoint_ns, checkpoint.id, checkpoint_id, type, body, metaType, meta);
    return { configurable: { thread_id, checkpoint_ns, checkpoint_id: checkpoint.id } };
  }

  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string, taskPath = ""): Promise<void> {
    const { thread_id, checkpoint_ns = "", checkpoint_id } = config.configurable ?? {};
    if (thread_id === undefined || checkpoint_id === undefined) throw new Error('Writes need a "thread_id" and a "checkpoint_id" in their config.');
    const rows = await Promise.all(writes.map(async ([channel, value], i) => ({ channel, idx: WRITES_IDX_MAP[channel] ?? i, dumped: await this.serde.dumpsTyped(value) })));
    for (const { channel, idx, dumped: [type, value] } of rows) {
      // Special writes (errors, pauses, resumes) are replaced; ordinary results keep their first value, so a repeat changes nothing.
      this.#db.prepare(`INSERT OR ${idx < 0 ? "REPLACE" : "IGNORE"} INTO checkpoint_writes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(thread_id, checkpoint_ns, checkpoint_id, taskId, idx, channel, type, value, taskPath);
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    for (const table of ["checkpoints", "checkpoint_writes"]) this.#db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(threadId);
  }

  async #tuple(row: Row): Promise<CheckpointTuple> {
    const { thread_id, ns: checkpoint_ns, id: checkpoint_id, parent } = row;
    const writes = (this.#db.prepare("SELECT * FROM checkpoint_writes WHERE thread_id = ? AND ns = ? AND id = ?").all(thread_id, checkpoint_ns, checkpoint_id) as WriteRow[])
      .sort((a, b) => compareWritesSortKeys(writesSortKey(a.path, a.task, a.idx), writesSortKey(b.path, b.task, b.idx)));
    return {
      config: { configurable: { thread_id, checkpoint_ns, checkpoint_id } },
      checkpoint: await this.serde.loadsTyped(row.type, row.body),
      metadata: await this.serde.loadsTyped(row.meta_type, row.meta),
      pendingWrites: await Promise.all(writes.map(async (w): Promise<[string, string, unknown]> => [w.task, w.channel, await this.serde.loadsTyped(w.type, w.value)])),
      ...(parent && { parentConfig: { configurable: { thread_id, checkpoint_ns, checkpoint_id: parent } } }),
    };
  }
}
