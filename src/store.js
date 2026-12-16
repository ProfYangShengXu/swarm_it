import { createRequire } from "node:module";
import { check } from "./graph.js";
// One compare-and-swap per accepted transition, including new mailbox contents.
export class SQLiteStore {
  static inspect(file, key) {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db.prepare("SELECT snapshot FROM runs WHERE key=?").get(key);
      return row ? JSON.parse(row.snapshot) : null;
    } finally {
      db.close();
    }
  }
  constructor(file) {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    this.db = new DatabaseSync(file);
    this.db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS runs (key TEXT PRIMARY KEY, rev INTEGER NOT NULL, snapshot TEXT NOT NULL)",
    );
  }
  read(key) {
    const row = this.db
      .prepare("SELECT snapshot FROM runs WHERE key=?")
      .get(key);
    return row ? JSON.parse(row.snapshot) : null;
  }
  write(key, prev, next) {
    const result =
      prev === 0
        ? this.db
            .prepare("INSERT OR IGNORE INTO runs VALUES (?,?,?)")
            .run(key, next.rev, JSON.stringify(next))
        : this.db
            .prepare("UPDATE runs SET rev=?, snapshot=? WHERE key=? AND rev=?")
            .run(next.rev, JSON.stringify(next), key, prev);
    check(result.changes === 1, "stale owner or duplicate run");
  }
  close() {
    this.db.close();
  }
}
