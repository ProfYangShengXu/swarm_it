import { test } from "node:test";
import assert from "node:assert/strict";
import {
  catalog,
  describe,
  compile,
  topology,
  capabilities,
  Run,
  block,
  seq,
  program,
} from "../src/index.js";
async function execute(source, events, pool) {
  const r = new Run(source, capabilities(source, pool));
  for (const [i, [p, v]] of events.entries()) r.send(p, v, "t" + i);
  r.closeInputs();
  return await r.drain();
}
const examples = {
  block: [1],
  id: [1],
  par: [1, 2],
  wire: [1, 1],
  seq: [3],
  chain: [1],
  fanIn: [6],
  fanOut: [1, 1, 1],
  forkJoin: [3],
  tree: [1, 1, 1, 1],
  treeReduce: [6],
  mapReduce: [6],
  bipartite: [6, 6],
  layered: [9, 9, 9],
  feedback: [4],
};
for (const { name, effect, limit } of catalog())
  test("public example " + name, async () => {
    const { source, events, graph } = describe(name);
    assert.ok(effect && limit);
    if (graph)
      assert.deepEqual(compile(graph), compile(JSON.stringify(source)));
    const s = await execute(source, events);
    assert.equal(s.status, "done");
    if (examples[name])
      assert.deepEqual(Object.values(s.outputs), examples[name]);
    else if (name === "roundRobin")
      assert.deepEqual(
        s.events
          .map((e) => e.data)
          .sort((a, b) => a.data - b.data)
          .map((x) => x.lane),
        ["n0", "n1", "n2", "n0"],
      );
    else if (name === "race" || name === "quorum")
      assert.equal(s.outputs.result.votes.length, name === "race" ? 1 : 2);
    else assert.equal(s.events[0].port, "received");
  });
test("operator and template composition", async () => {
  const src = program(
    seq(
      block(topology("fanOut", { width: 4 })),
      block({ template: "fanIn", params: { width: 4 } }),
    ),
  );
  assert.deepEqual((await execute(src, [["x", 7]])).outputs, { x: 28 });
  assert.throws(
    () =>
      compile(
        program(
          seq(
            block(topology("fanOut")),
            block(topology("fanIn", { width: 4 })),
          ),
        ),
      ),
    /port/,
  );
});
test("odd reduction, omitted shard and layer cost", async () => {
  const { source, events, actors } = describe("mapReduce", { width: 5 });
  assert.equal(actors, 9);
  assert.equal((await execute(source, events)).outputs.x, 15);
  assert.equal((await execute(source, events.slice(1))).status, "blocked");
  assert.equal(describe("layered", { width: 4, depth: 3 }).channels, 40);
});
test("physical links, shortest paths and expiry", async () => {
  for (const [template, count, hops] of [
    ["star", 8, 2],
    ["ring", 5, 3],
    ["mesh", 20, 1],
    ["grid", 14, 1],
    ["cluster", 24, 3],
  ]) {
    const { graph } = describe(template);
    assert.equal(
      graph.channels.filter(
        ([u, v]) => !u.startsWith("in.") && v.endsWith(".hop"),
      ).length,
      count,
    );
    const send = async (ttl) =>
      (
        await execute(graph, [
          ["n1", { to: "n4", ttl, payload: null, path: ["bogus"] }],
        ])
      ).events[0];
    const ok = await send(hops);
    assert.equal(ok.port, "received");
    assert.equal(ok.data.path.length, hops + 1);
    assert.equal((await send(hops - 1)).port, "expired");
    assert.equal(
      (await execute(graph, [["n0", { to: "n99", ttl: 3, payload: 0 }]]))
        .status,
      "failed",
    );
  }
});
test("gate rejects duplicate votes, audits late proposals and waits for quorum", async () => {
  const votes = [
    ["n2", "A"],
    ["n2", "B"],
    ["n0", "C"],
    ["n1", "D"],
  ];
  const source = { template: "quorum" };
  assert.equal((await execute(source, votes.slice(0, 2))).status, "blocked");
  const s = await execute(source, votes);
  assert.deepEqual(
    s.outputs.result.votes.map((v) => v.data),
    ["A", "C"],
  );
  assert.deepEqual(
    s.events.map((v) => v.data.data),
    ["B", "D"],
  );
});
test("feedback trace and exhausted step budget", async () => {
  const source = { template: "feedback" };
  assert.deepEqual(
    (await execute(source, [["x", 0]])).events.map((e) => e.data.value),
    [1, 2, 3],
  );
  assert.notEqual(
    (await execute({ ...source, maxSteps: 2 }, [["x", 0]])).status,
    "done",
  );
});
test("invalid parameter rejected per template", () => {
  for (const { name, family } of catalog())
    if (family !== "algebra") {
      const key = Object.keys(describe(name).parameters)[0];
      assert.throws(
        () => compile({ template: name, params: { [key]: 0 } }),
        /integer/,
      );
    }
  for (const g of [
    { template: "constructor" },
    { template: "chain", params: { width: 1 } },
    { template: "quorum", params: { threshold: 4 } },
    { template: "chain", actors: {} },
    { template: "chain", params: { roles: {} } },
  ])
    assert.throws(() => compile(g), /topology/);
});
test("bind individual roles through real child processes", async () => {
  const src = {
    template: "forkJoin",
    params: {
      width: 2,
      roles: {
        worker: { skill: "sum", prompt: "1 2" },
        n1: { skill: "sum", prompt: "5 7" },
        combine: { skill: "merge", prompt: "total" },
      },
    },
  };
  const s = await execute(src, [["x", "request"]], "examples/local.json");
  assert.deepEqual(s.outputs, { x: "15" });
});
