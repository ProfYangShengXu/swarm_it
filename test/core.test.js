import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  Run,
  SQLiteStore,
  compile,
  compatible,
  collect,
  decide,
  capabilities,
} from "../src/index.js";
import { Artifacts, independent } from "../src/resources.js";
const read = (p) => JSON.parse(readFileSync("examples/" + p + ".json"));
const path = () => join(mkdtempSync(join(tmpdir(), "swarm-test-")), "state.db");
const single = (extra = {}) => ({
  outputs: { r: "value:number" },
  actors: { a: { use: "f", outputs: { r: "value:number" }, ...extra } },
  channels: [["a.r", "out.r"]],
});
const result = (n) => ({ emit: [["r", n]] });
test("T02 revocation fences a late attempt even when provider ignores cancel", async () => {
  let late = false;
  const r = new Run(single(), {
    f: async (x) => {
      if (x.attempt.endsWith("/1")) {
        await wait(50);
        late = true;
        return result(1);
      }
      return result(2);
    },
  });
  const p = r.drain();
  await wait(5);
  r.replace("a");
  await p;
  await wait(60);
  assert.ok(late);
  assert.equal(r.snapshot().outputs.r, 2);
  assert.equal(
    r.snapshot().log.filter((x) => x.kind === "committed").length,
    1,
  );
});
test("T03 T17 versioned values, idempotent receipt, backpressure and atomic fanout", async () => {
  const graph = read("review"),
    votes = read("votes");
  graph.capacity = 1;
  const r = new Run(graph, { collect, decide });
  const first = r.send(...votes[0]);
  assert.deepEqual(r.send(...votes[1]), first);
  assert.throws(() => r.send("vote", {}, "m1"), /identity/);
  assert.throws(() => r.send(...votes[2]), /backpressure/);
  await r.drain();
  for (const v of votes.slice(2)) {
    r.send(...v);
    await r.drain();
  }
  r.closeInputs();
  const s = await r.drain();
  assert.equal(s.outputs.decision, "rejected");
  assert.equal(s.events.length, 2);
  assert.equal(
    s.log.filter((x) => x.kind === "committed" && x.name === "panel/judge")
      .length,
    1,
  );
  assert.equal(r.send(...votes[0]).seq, first.seq);
  assert.throws(() => r.send("vote", {}, "late"));
});
test("atomic publish rejects malformed second output and rolls back first", async () => {
  const r = new Run(single(), {
    f: () => ({
      emit: [
        ["r", 1],
        ["r", 2],
      ],
    }),
  });
  const s = await r.drain();
  assert.equal(s.status, "failed");
  assert.deepEqual(s.outputs, {});
});
test("T09 competing owners, stale control and stale provider cannot commit", async () => {
  const f = path(),
    a = new SQLiteStore(f),
    b = new SQLiteStore(f);
  try {
    const old = new Run(
      single(),
      {
        f: async () => {
          await wait(50);
          return result(1);
        },
      },
      { store: a, id: "D" },
    );
    const running = old.drain();
    const fresh = new Run(
      single(),
      { f: () => result(2) },
      { store: b, id: "D", takeover: true },
    );
    assert.throws(() => old.cancel(), /stale/);
    await fresh.drain();
    await assert.rejects(running, /stale/);
    assert.equal(a.read("D").outputs.r, 2);
    assert.equal(a.read("D").epoch, 2);
  } finally {
    a.close();
    b.close();
  }
});
test("T11 missing provider guarantees and uncertain usage refuse admission", () => {
  assert.throws(
    () => new Run(single({ needs: ["interrupt"] }), { f: () => result(1) }),
    /capability/,
  );
  assert.throws(
    () =>
      new Run({ ...single(), budget: 4 }, { f: { execute: () => result(1) } }),
    /unmetered/,
  );
  assert.throws(
    () => new Run(single({ effects: ["write"] }), { f: () => result(1) }),
    /not allowed/,
  );
  assert.throws(
    () => new Run(single({ retry: 1 }), { f: { execute: () => result(1) } }),
    /unsafe retry/,
  );
});
test("T12 three nested graphs share reservation ceiling", async () => {
  let calls = 0;
  const g = {
    budget: 5,
    actors: {
      a: { graph: single() },
      b: { graph: single() },
      c: { graph: single() },
    },
    channels: [],
  };
  const r = new Run(g, {
    f: {
      reserve: 2,
      replaySafe: true,
      execute: async () => {
        calls++;
        await wait(5);
        return { ...result(3), cost: 2 };
      },
    },
  });
  const p = r.drain();
  assert.equal(r.snapshot().reserved, 4);
  const s = await p;
  assert.equal(s.status, "failed");
  assert.equal(s.spent, 4);
  assert.equal(calls, 2);
});
test("T13 hard cycles rejected, event loop bounded and finite missing input visible", async () => {
  const loop = {
    inputs: { start: "event:number" },
    actors: {
      a: {
        use: "echo",
        inputs: { x: "event:number" },
        outputs: { y: "event:number" },
      },
    },
    channels: [
      ["in.start", "a.x"],
      ["a.y", "a.x"],
    ],
    maxSteps: 5,
  };
  const r = new Run(loop, {
    echo: ({ message }) => ({ emit: [["y", message.data]] }),
  });
  r.send("start", 1);
  const s = await r.drain();
  assert.equal(s.status, "failed");
  assert.equal(s.steps, 5);
  const hard = structuredClone(loop);
  hard.actors.a.inputs.x = hard.actors.a.outputs.y = "value:number";
  delete hard.inputs;
  hard.channels.shift();
  assert.throws(() => compile(hard), /cycle/);
  const g = read("add"),
    h = new Run(g, capabilities(g));
  h.send("a", 1);
  h.closeInputs();
  assert.equal((await h.drain()).status, "blocked");
});
test("T14 reviewer identity comes from sender, duplicate alias never fills two seats", async () => {
  const g = { actors: {}, channels: [], outputs: { vote: "value:boolean" } };
  for (const n of ["a", "b"]) {
    g.actors[n] = { use: "reviewer", outputs: { answer: "value:object" } };
    g.channels.push([n + ".answer", "panel.inbox"]);
  }
  g.actors.panel = {
    use: "panel",
    config: { version: "H2", count: 2 },
    inputs: { inbox: "event:object" },
    outputs: { result: "value:boolean" },
  };
  g.channels.push(["panel.result", "out.vote"]);
  for (const same of [true, false]) {
    const r = new Run(g, {
      reviewer: () => ({ emit: [["answer", { pass: true, version: "H2" }]] }),
      panel: independent(
        { "a.answer": "X", "b.answer": same ? "X" : "Y" },
        "author",
      ),
    });
    r.closeInputs();
    const s = await r.drain();
    assert.equal(s.status, same ? "blocked" : "done");
  }
});
test("T15 artifact handles isolate regions, revoke at actual read", () => {
  const a = new Artifacts(),
    key = a.put("A", "local", { data: 2 }),
    p = { tenant: "A", subject: "r", region: "local" };
  assert.throws(() => a.grant(key, { ...p, tenant: "B" }));
  assert.throws(() => a.grant(key, { ...p, region: "other" }));
  const h = a.grant(key, p);
  h.read().data = 9;
  assert.equal(h.read().data, 2);
  h.revoke();
  assert.throws(h.read, /revoked/);
});
test("T18 graph substitution checks effects, ports, budgets and namespaces", () => {
  const a = single();
  assert.throws(
    () => compatible(a, single({ effects: ["production"] })),
    /effect/,
  );
  assert.throws(() => compatible({ ...a, budget: 2 }, a), /budget/);
  const g = read("review");
  g.channels[0][1] = "panel/join.vote";
  assert.throws(() => compile(g), /private/);
});
test("two instances of same child are isolated; cancelled run cannot publish", async () => {
  const g = {
    outputs: { left: "value:number", right: "value:number" },
    actors: { left: { graph: single() }, right: { graph: single() } },
    channels: [
      ["left.r", "out.left"],
      ["right.r", "out.right"],
    ],
  };
  const r = new Run(g, { f: (x) => result(x.name === "left/a" ? 3 : 5) });
  assert.deepEqual((await r.drain()).outputs, { left: 3, right: 5 });
  const old = new Run(g, {
    f: async () => {
      await wait(20);
      return result(11);
    },
  });
  const p = old.drain();
  old.cancel();
  await p;
  assert.equal(old.snapshot().status, "cancelled");
  assert.deepEqual(old.snapshot().outputs, {});
});
test("unsafe stop remains open until verified transfer", async () => {
  const r = new Run(
    single({ effects: ["write"] }),
    {
      f: {
        effects: ["write"],
        execute: async () => {
          await wait(15);
          return result(1);
        },
      },
    },
    { allow: ["write"] },
  );
  const p = r.drain();
  r.cancel();
  const s = await p;
  assert.equal(s.status, "unresolved");
  const receipt = { reference: "42", owner: "ops" };
  assert.throws(() => r.handoff("a", receipt, () => false));
  r.handoff("a", receipt, () => true);
  assert.equal(r.snapshot().status, "transferred");
  assert.deepEqual(r.snapshot().outputs, {});
});
