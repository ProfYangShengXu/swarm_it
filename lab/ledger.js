import { DatabaseSync } from "node:sqlite";
import { check } from "../src/index.js";
// Two independent local databases stand in for merchant and channel.
// A crash after the second database commits leaves no merchant receipt.
export class Ledger {
  constructor(dir) {
    this.m = new DatabaseSync(dir + "/merchant.db");
    this.p = new DatabaseSync(dir + "/channel.db");
    this.m
      .exec(`CREATE TABLE IF NOT EXISTS orders(k TEXT PRIMARY KEY,amount INTEGER,state TEXT,owner TEXT);
 CREATE TABLE IF NOT EXISTS notifications(k TEXT PRIMARY KEY, attempts INTEGER, sent INTEGER)`);
    this.p.exec(
      "CREATE TABLE IF NOT EXISTS refunds(k TEXT PRIMARY KEY,amount INTEGER,receipt TEXT)",
    );
  }
  reserve(k, amount) {
    check(Number.isSafeInteger(amount) && amount > 0, "bad amount");
    this.m.exec("BEGIN IMMEDIATE");
    try {
      const prior = this.lookup(k);
      if (prior) check(prior.amount === amount, "intent conflict");
      else {
        check(this.balance().available >= amount, "insufficient balance");
        this.m
          .prepare("INSERT INTO orders VALUES(?,?,'reserved','merchant')")
          .run(k, amount);
      }
      this.m.exec("COMMIT");
    } catch (e) {
      this.m.exec("ROLLBACK");
      throw e;
    }
    return this.lookup(k);
  }
  lookup(k) {
    return this.m.prepare("SELECT * FROM orders WHERE k=?").get(k);
  }
  balance() {
    const { paid, held } = this.m
      .prepare(
        "SELECT COALESCE(SUM(CASE WHEN state='paid' THEN amount ELSE 0 END),0)+200 paid,COALESCE(SUM(CASE WHEN state!='paid' THEN amount ELSE 0 END),0) held FROM orders",
      )
      .get();
    return { paid, held, available: 1000 - paid - held };
  }
  submit(k, approval, stop = () => {}) {
    const row = this.lookup(k);
    check(
      approval.key === k &&
        approval.amount === row.amount &&
        approval.signed === true,
      "invalid approval",
    );
    check(
      this.m
        .prepare(
          "UPDATE orders SET state='unknown',owner='reconciliation' WHERE k=? AND state='reserved'",
        )
        .run(k).changes === 1,
      "already claimed",
    );
    stop("claimed");
    this.p
      .prepare("INSERT INTO refunds VALUES(?,?,?)")
      .run(k, row.amount, "receipt-" + k);
    stop("channel");
    return this.reconcile(k);
  }
  reconcile(k) {
    const receipt = this.p.prepare("SELECT * FROM refunds WHERE k=?").get(k);
    if (!receipt) return this.lookup(k);
    const row = this.lookup(k);
    check(
      row.amount === receipt.amount && ["unknown", "paid"].includes(row.state),
      "conflicting receipt",
    );
    this.m.exec("BEGIN IMMEDIATE");
    try {
      this.m
        .prepare(
          "UPDATE orders SET state='paid',owner='notifications' WHERE k=? AND state='unknown'",
        )
        .run(k);
      this.m
        .prepare("INSERT OR IGNORE INTO notifications VALUES(?,0,0)")
        .run(k);
      this.m.exec("COMMIT");
    } catch (e) {
      this.m.exec("ROLLBACK");
      throw e;
    }
    return this.lookup(k);
  }
  notify(k, success) {
    this.m
      .prepare(
        "UPDATE notifications SET attempts=attempts+1,sent=? WHERE k=? AND sent=0",
      )
      .run(Number(success), k);
  }
  snapshot() {
    return {
      balance: this.balance(),
      orders: this.m.prepare("SELECT * FROM orders").all(),
      channel: this.p.prepare("SELECT * FROM refunds").all(),
      notifications: this.m.prepare("SELECT * FROM notifications").all(),
    };
  }
  close() {
    this.m.close();
    this.p.close();
  }
}
