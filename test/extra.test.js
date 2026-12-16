import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Run } from "../src/index.js";
const call = (...args) =>
  execFileSync(process.execPath, args, { encoding: "utf8", timeout: 10000 });
test("one actor receives event before fixed input; deduplicates and resumes", () => {
  assert.match(call("examples/sdk.js"), /waiting\s+done \[30,60\]/);
});
test("JSON graph directly delivers events to process provider", () => {
  const s = JSON.parse(
    call(
      "src/cli.js",
      "run",
      "examples/provider.json",
      "--input",
      "examples/payment-input.json",
      "--agents",
      "examples/local.json",
    ),
  );
  assert.deepEqual(
    s.events.map((e) => e.data),
    ["PASS 55", "PASS 55"],
  );
  assert.equal(s.units.checker.provider, "auditor");
});
test("event fanout backpressure does not leave a partial copy", async () => {
  const actor = { use: "f", inputs: { event: "event:number" }, outputs: {} };
  const g = {
    capacity: 1,
    inputs: { one: "event:number", both: "event:number" },
    actors: { a: actor, b: actor },
    channels: [
      ["in.one", "b.event"],
      ["in.both", "a.event"],
      ["in.both", "b.event"],
    ],
  };
  const r = new Run(g, { f: () => ({}) });
  r.send("one", 1, "id1");
  assert.throws(() => r.send("both", 2, "id2"), /backpressure/);
  assert.equal(r.snapshot().units.a.queue.length, 0);
  await r.drain();
  r.send("both", 2, "id2");
  r.closeInputs();
  assert.equal((await r.drain()).steps, 3);
});
test("paused run keeps pending work, bounded retries and timeout progress", async () => {
  const g = {
    actors: {
      a: {
        use: "f",
        outputs: { result: "value:number" },
        timeout: 10,
        retry: 1,
      },
    },
    channels: [],
  };
  const r = new Run(g, { f: () => new Promise(() => {}) });
  r.pause();
  assert.equal((await r.drain()).steps, 0);
  const s = await r.resume();
  assert.equal(s.steps, 2);
  assert.equal(s.status, "failed");
  assert.equal(s.log.at(-2).error, "timeout");
});
