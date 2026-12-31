import { DatabaseSync } from "node:sqlite";

/**
 * Stands in for a payment service, a warehouse and a mail service. It keeps its own database, because the real ones do:
 * that gap between "they did it" and "we wrote it down" is where double payments come from.
 * Like real payment services, it accepts a key and ignores a second request with the same one.
 */
export class Provider {
  readonly #db: DatabaseSync;
  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS done (key TEXT PRIMARY KEY, kind TEXT, body TEXT); CREATE TABLE IF NOT EXISTS requests (key TEXT)");
  }
  send(kind: "refund" | "replacement" | "email", key: string, body: { emailId: string } & Record<string, unknown>): { doneFor: string } {
    this.#db.prepare("INSERT INTO requests VALUES (?)").run(key);
    this.#db.prepare("INSERT OR IGNORE INTO done VALUES (?, ?, ?)").run(key, kind, JSON.stringify(body));
    const { body: kept } = this.#db.prepare("SELECT body FROM done WHERE key = ?").get(key) as { body: string };
    return { doneFor: JSON.parse(kept).emailId };
  }
  /** Everything that really happened, for the tests and the page. */
  list(kind?: string) {
    return (this.#db.prepare("SELECT key, kind, body FROM done").all() as { key: string; kind: string; body: string }[]).filter((d) => !kind || d.kind === kind).map((d) => ({ ...d, body: JSON.parse(d.body) }));
  }
  requests() {
    return (this.#db.prepare("SELECT key FROM requests").all() as { key: string }[]).map((r) => r.key);
  }
  close() { this.#db.close(); }
}
