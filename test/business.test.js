import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  release,
  Warehouse,
  orders,
  refund,
  recovery,
  assess,
} from "../lab/scenarios.js";
import { Ledger } from "../lab/ledger.js";
test("T01 T03 T04 T19 policy, versioned gates, denial and simulation rollback", async () => {
  const a = await release();
  assert.deepEqual(a.before, {});
  assert.equal(a.contract, "C2");
  assert.deepEqual(
    a.results.map((x) => [x.status, x.decision, x.median, x.ignored]),
    [
      ["done", "rejected", 131, 1],
      ["done", "accepted", 106, 1],
    ],
  );
  assert.throws(() => a.publish(a.results[1], 100, a.auth));
  assert.throws(() => a.publish(a.results[1], 5, { ...a.auth, version: "H1" }));
  assert.deepEqual(a.calls, [
    ["H2", 5],
    ["H0", 100],
  ]);
});
test("T05 T06 cancel race, late advisory, dedup and missing notification", async () => {
  const b = await orders();
  assert.deepEqual(b, {
    count: 1,
    orders: { O7: "cancelled", O8: "released", O9: "no stock" },
    stock: 0,
    slips: 1,
    advice: "cancelled",
  });
  const w = new Warehouse();
  w.set("x", 1);
  w.deliver("x", "m1", () => w.set("x", 2, true));
  assert.equal(w.stock, 1);
  assert.equal(w.slips.size, 0);
});
for (const phase of ["claimed", "channel"])
  test(
    "T07 T08 T20 crash at " + phase + " before receipt, stable identity",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "core-fault-"));
      const r = refund(dir, phase),
        paid = phase === "channel";
      assert.equal(r.recovered.status, "unresolved");
      assert.equal(r.recovered.afterHandoff, "transferred");
      assert.equal(r.recovered.epoch, 2);
      assert.equal(r.refused, true);
      assert.deepEqual(r.before.balance, {
        paid: 200,
        held: 300,
        available: 500,
      });
      assert.equal(r.after.channel.length, paid ? 1 : 0);
      assert.deepEqual(
        r.after.balance,
        paid ? { paid: 500, held: 0, available: 500 } : r.before.balance,
      );
      assert.equal(r.after.notifications.length, paid ? 1 : 0);
      if (paid) assert.equal(r.after.notifications[0].attempts, 2);
      const l = new Ledger(dir);
      try {
        assert.throws(() => l.reserve("E42", 350), /conflict/);
        assert.throws(
          () => l.submit("E42", { key: "E42", amount: 300, signed: true }),
          /claimed/,
        );
        assert.deepEqual(l.snapshot(), r.after);
      } finally {
        l.close();
      }
    },
  );
test("T10 continuous evidence, target replacement and deadline", async () => {
  assert.deepEqual(await recovery(), [
    "unusable",
    "hold",
    "reauthorize",
    "eligible",
  ]);
  assert.equal(assess({ readable: true, continuous: 48, elapsed: 61 }), "hold");
});
