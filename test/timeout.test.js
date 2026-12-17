import test from "node:test";
import assert from "node:assert/strict";
import { Run, compile, DEFAULT_TIMEOUT, MAX_TIMEOUT } from "../src/index.js";

const graph = (extra = {}) => ({
  outputs: { r: "value:number" },
  actors: { a: { use: "f", outputs: { r: "value:number" } } },
  channels: [["a.r", "out.r"]],
  ...extra,
});

test("actor without timeout inherits the built-in default", () => {
  assert.equal(DEFAULT_TIMEOUT, 30000);
  assert.equal(compile(graph()).nodes.a.timeout, DEFAULT_TIMEOUT);
});

test("graph-level timeout becomes the default; an explicit actor timeout still wins", () => {
  assert.equal(compile(graph({ timeout: 600000 })).nodes.a.timeout, 600000);
  const explicit = graph({
    timeout: 600000,
    actors: {
      a: { use: "f", timeout: 5, outputs: { r: "value:number" } },
    },
  });
  assert.equal(compile(explicit).nodes.a.timeout, 5);
});

test("graph-level timeout is validated", () => {
  for (const bad of [null, 0, -1, 1.5, "60000", MAX_TIMEOUT + 1])
    assert.throws(() => compile(graph({ timeout: bad })), /bad timeout/);
  assert.throws(
    () => compile(graph({ timeout: MAX_TIMEOUT + 1 })),
    /bad timeout/,
  );
});

test("nested graphs may not set their own timeout default", () => {
  const sub = graph({ timeout: 1000 });
  const outer = {
    outputs: { r: "value:number" },
    actors: { s: { graph: sub } },
    channels: [["s.r", "out.r"]],
  };
  assert.throws(() => compile(outer), /resource limits belong to root graph/);
});

test("graph-level timeout aborts a slow actor at runtime", async () => {
  const r = new Run(graph({ timeout: 20 }), {
    f: () => new Promise(() => {}),
  });
  const s = await r.drain();
  assert.equal(s.status, "failed");
  assert.ok(s.log.some((x) => x.error === "timeout"));
});

test("SwarmLang and JSON templates share defaults and overrides", () => {
  assert.equal(compile("chain()").nodes.n0.timeout, DEFAULT_TIMEOUT);
  assert.equal(
    compile('with({"timeout":12345},chain())').nodes.n0.timeout,
    12345,
  );
  assert.equal(
    compile({ template: "chain", timeout: MAX_TIMEOUT }).nodes.n0.timeout,
    MAX_TIMEOUT,
  );
});
test("root timeout reaches seven actors through algebra and cannot be reset by a block", () => {
  const p = compile(
    'with({"timeout":1500000}, seq(chain(depth=3),chain(depth=4)))',
  );
  assert.equal(Object.keys(p.nodes).length, 7);
  assert.ok(Object.values(p.nodes).every((a) => a.timeout === 1500000));
  assert.throws(
    () =>
      compile({
        algebra: { op: "block", graph: { template: "chain", timeout: 1 } },
      }),
    /resource limits belong to root graph/,
  );
});
