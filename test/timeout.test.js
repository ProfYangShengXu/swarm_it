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
  for (const bad of [0, -1, 1.5, "60000", MAX_TIMEOUT + 1])
    assert.throws(() => compile(graph({ timeout: bad })), /bad timeout/);
  assert.throws(() => compile(graph({ timeout: MAX_TIMEOUT + 1 })), /bad timeout/);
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

test("legacy SwarmLang programs use the same default timeout", () => {
  const src = 'swarm X {\n objective "x"\n task a sum "1 2"\n deliver "d"\n}';
  assert.equal(compile(src).nodes.a.timeout, DEFAULT_TIMEOUT);
  const explicit = src.replace(" task", " timeout 12345\n task");
  assert.equal(compile(explicit).nodes.a.timeout, 12345);
});
