import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  program,
  block,
  identity,
  wire,
  seq,
  par,
  compile,
  compare,
  explain,
  Run,
  capabilities,
  SQLiteStore,
} from "../src/index.js";
const n = "value:number",
  e = "event:number",
  x = { x: n };
const unit = (name = "x", type = n, extra = {}) =>
  block({
    inputs: { [name]: type },
    outputs: { [name]: type },
    actors: {
      worker: {
        use: "echo",
        inputs: { input: type },
        outputs: { out: type },
        ...extra,
      },
    },
    channels: [
      ["in." + name, "worker.input"],
      ["worker.out", "out." + name],
    ],
  });
const same = (l, r) =>
  assert.deepEqual(compile(program(l)), compile(program(r)));
test("seq associativity + left/right identity keep names and plan hash", () => {
  const a = unit(),
    b = unit(),
    c = unit();
  same(seq(seq(a, b), c), seq(a, seq(b, c)));
  same(seq(identity(x), a, identity(x)), a);
  assert.deepEqual(Object.keys(compile(program(seq(a, b, c))).nodes), [
    "g0/worker",
    "g1/worker",
    "g2/worker",
  ]);
});
test("ordered parallel associativity and empty interface unit, no implicit exchange", () => {
  const a = unit("a"),
    b = unit("b"),
    c = unit("c");
  same(par(par(a, b), c), par(a, par(b, c)));
  same(par(identity({}), a, identity({})), a);
  const swapped = compare(program(par(a, b)), program(par(b, a)));
  assert.equal(swapped.samePlan, false);
  assert.ok(swapped.differences.includes("routes"));
});
test("exchange needs explicit wires; inverse pair cancels; fork preserves multiplicity", async () => {
  const lanes = par(identity({ l: e }), identity({ r: e }));
  same(lanes, identity({ l: e, r: e }));
  assert.ok(explain(program(lanes)).trace.includes("wire.parallel"));
  const a = wire({ l: e, r: e }, { l: "r", r: "l" });
  same(seq(a, a), identity({ l: e, r: e }));
  const fork = program(
    seq(
      wire({ start: e }, { mid: "start" }),
      wire({ mid: e }, { a: "mid", b: "mid" }),
    ),
  );
  const r = new Run(fork, {});
  r.send("start", 11, "m1");
  r.send("start", 11, "m1");
  r.send("start", 12, "m2");
  r.closeInputs();
  const s = await r.drain();
  assert.deepEqual(
    s.events.map((x) => [x.port, x.data]),
    [
      ["a", 11],
      ["b", 11],
      ["a", 12],
      ["b", 12],
    ],
  );
  assert.equal(s.steps, 0);
});
test("interchanging two pipelines can change actor addresses and effect order", async () => {
  const a = unit("a", n, { effects: ["record"] }),
    b = unit("b", n, { effects: ["record"] });
  const left = program(seq(par(a, b), par(a, b)), { parallel: 1 });
  const right = program(par(seq(a, a), seq(b, b)), { parallel: 1 });
  assert.equal(compare(left, right).samePlan, false);
  async function observe(g) {
    const effects = [];
    const r = new Run(
      g,
      {
        echo: {
          effects: ["record"],
          execute: (x) => {
            effects.push(x.values.input);
            return { emit: [["out", x.values.input]] };
          },
        },
      },
      { allow: ["record"] },
    );
    r.send("a", 1);
    r.send("b", 2);
    assert.deepEqual((await r.drain()).outputs, { a: 1, b: 2 });
    return effects;
  }
  assert.deepEqual(await observe(left), [1, 2, 1, 2]);
  assert.deepEqual(await observe(right), [1, 1, 2, 2]);
});
test("no rewrite of effectful actors or event processing", async () => {
  const a = unit("x", e, { effects: ["record"] }),
    log = [];
  const g = program(seq(a, identity({ x: e }), a));
  assert.throws(() => new Run(g, capabilities(g)), /not allowed/);
  const r = new Run(
    g,
    {
      echo: {
        effects: ["record"],
        execute: ({ message, name }) => {
          log.push([name, message.data]);
          return { emit: [["out", message.data]] };
        },
      },
    },
    { allow: ["record"] },
  );
  r.send("x", 1, "a");
  r.send("x", 2, "b");
  r.closeInputs();
  const s = await r.drain();
  assert.deepEqual(
    s.events.map((m) => m.data),
    [1, 2],
  );
  for (const k of ["g0/worker", "g1/worker"])
    assert.deepEqual(
      log.filter(([n]) => n === k).map((x) => x[1]),
      [1, 2],
    );
  assert.equal(s.steps, 4);
});
test("reject bad interfaces, discarded inputs and illegal budgets before simplification", () => {
  const a = unit();
  for (const term of [
    seq(),
    par(),
    par(a, a),
    seq(a, identity({ x: e })),
    seq(a, unit("y")),
    wire(x, { lost: "z" }),
    wire(x, {}),
    identity({ x: "bad" }),
    { op: "id", ports: x, effects: ["write"] },
    block({ ...a.graph, budget: 3 }),
    seq(identity({ a: n, b: n }), identity({ b: n, a: n })),
  ])
    assert.throws(() => compile(program(term)));
  assert.equal(compare(program(a), program(a, { budget: 0 })).samePlan, false);
});
test("different groupings resume the same durable run without changing leaf addresses", async () => {
  const a = unit("x", e),
    l = program(seq(seq(a, a), a)),
    r = program(seq(a, seq(a, a)));
  const store = new SQLiteStore(
    join(mkdtempSync(join(tmpdir(), "algebra-")), "run.db"),
  );
  try {
    const u = new Run(l, capabilities(l), { store, id: "group" });
    u.send("x", 4, "a");
    await u.drain();
    const v = new Run(r, capabilities(r), {
      store,
      id: "group",
      takeover: true,
    });
    v.send("x", 4, "a");
    v.send("x", 5, "b");
    v.closeInputs();
    assert.deepEqual(
      (await v.drain()).events.map((m) => m.data),
      [4, 5],
    );
  } finally {
    store.close();
  }
});
test("published example lowers into the same plan and computes 42", async () => {
  const source = readFileSync("examples/algebra.json", "utf8"),
    normal = readFileSync("examples/normal.json", "utf8");
  const exp = explain(source);
  assert.equal(exp.before, 9);
  assert.equal(exp.after, 6);
  assert.equal(exp.plan.hash, exp.originalHash);
  assert.equal(compare(source, normal).samePlan, true);
  const r = new Run(source, capabilities(source));
  r.send("x", 21);
  assert.deepEqual((await r.drain()).outputs, { result: 42 });
});
test("seeded expressions maintain idempotent normal forms and executable plans", () => {
  let seed = 741;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 7;
  function tree(depth) {
    const k = rand();
    if (!depth || k < 2) return k === 0 ? identity(x) : unit();
    if (k === 2) return par(identity({}), tree(depth - 1));
    if (k === 3)
      return seq(
        wire(x, { y: "x" }),
        wire({ y: n }, { x: "y" }),
        tree(depth - 1),
      );
    return seq(tree(depth - 1), tree(depth - 1));
  }
  for (let i = 0; i < 128; i++) {
    const r = explain(program(tree(4))),
      next = explain(r.normalized);
    assert.equal(r.plan.hash, next.plan.hash);
    assert.deepEqual(r.normalized, next.normalized);
  }
});
