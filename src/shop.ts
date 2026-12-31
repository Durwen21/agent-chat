import { DatabaseSync } from "node:sqlite";

export type Email = { id: string; from: string; name: string; subject: string; body: string; receivedOn: string; hasPhoto: boolean };
export type Order = { id: string; email: string; item: string; centavos: number; deliveredOn: string | null; dueOn: string; finalSale: boolean; settled: "refund" | "replacement" | null };
export type Decision = { approved: boolean; by: string; note: string; reply: string | null; fingerprint: string };
export type Status = "new" | "waiting" | "working" | "done" | "person" | "declined";
export type Note = { at: string; text: string };

/** The shop's own records: orders, emails, decisions and what happened to each case. */
export class Shop {
  readonly db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS emails (id TEXT PRIMARY KEY, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new');
      CREATE TABLE IF NOT EXISTS decisions (email_id TEXT, fingerprint TEXT, body TEXT NOT NULL, PRIMARY KEY (email_id, fingerprint));
      CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, email_id TEXT, at TEXT, text TEXT, UNIQUE (email_id, text));`);
  }

  addOrder(order: Order) { this.db.prepare("INSERT OR IGNORE INTO orders VALUES (?, ?)").run(order.id, JSON.stringify(order)); }
  order(id: string): Order | undefined { return this.#read("SELECT body FROM orders WHERE id = ?", id); }
  changeOrder(id: string, change: Partial<Order>) {
    this.db.prepare("UPDATE orders SET body = ? WHERE id = ?").run(JSON.stringify({ ...this.order(id)!, ...change }), id);
  }

  /** The same email delivered twice by a mail server is one case. */
  addEmail(email: Email) { return this.db.prepare("INSERT OR IGNORE INTO emails (id, body) VALUES (?, ?)").run(email.id, JSON.stringify(email)).changes === 1; }
  email(id: string): Email | undefined { return this.#read("SELECT body FROM emails WHERE id = ?", id); }
  emails() {
    return (this.db.prepare("SELECT id, body, status FROM emails ORDER BY id").all() as { id: string; body: string; status: Status }[]).map((r) => ({ email: JSON.parse(r.body) as Email, status: r.status }));
  }
  status(id: string) { return (this.db.prepare("SELECT status FROM emails WHERE id = ?").get(id) as { status: Status } | undefined)?.status; }
  setStatus(id: string, status: Status) { this.db.prepare("UPDATE emails SET status = ? WHERE id = ?").run(status, id); }

  /** The first decision on a proposal wins; a second click or a second person changes nothing. */
  decide(emailId: string, decision: Decision) {
    return this.db.prepare("INSERT OR IGNORE INTO decisions VALUES (?, ?, ?)").run(emailId, decision.fingerprint, JSON.stringify(decision)).changes === 1;
  }
  decision(emailId: string, fingerprint: string): Decision | undefined {
    return this.#read("SELECT body FROM decisions WHERE email_id = ? AND fingerprint = ?", emailId, fingerprint);
  }

  /** Repeating a step after a crash doesn't repeat its line in the history. */
  note(emailId: string, text: string) { this.db.prepare("INSERT OR IGNORE INTO history (email_id, at, text) VALUES (?, ?, ?)").run(emailId, new Date().toISOString(), text); }
  history(emailId: string) { return this.db.prepare("SELECT at, text FROM history WHERE email_id = ? ORDER BY id").all(emailId) as Note[]; }

  #read<T>(sql: string, ...values: string[]): T | undefined {
    const row = this.db.prepare(sql).get(...values) as { body: string } | undefined;
    return row && JSON.parse(row.body);
  }
}
