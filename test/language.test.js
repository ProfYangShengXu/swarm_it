import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  catalog,
  describe,
  compile,
  compare,
  formatSwarm,
  parseSwarm,
  explain,
} from "../src/index.js";
test("catalogue is a runnable language reference for every operator", () => {
  for (const { name, family } of catalog()) {
    const d = describe(name);
    if (family !== "algebra")
      for (const field of [
        "title",
        "when",
        "flow",
        "alternative",
        "defaultExample",
      ])
        assert.ok(d[field], name + " " + field);
    assert.equal(compare(d.swarmlang, d.source).samePlan, true, name);
    assert.equal(
      compare(formatSwarm(parseSwarm(d.swarmlang)), d.source).samePlan,
      true,
      name,
    );
  }
  const d = describe("quorum", { width: 6, threshold: 5 });
  assert.equal(d.defaultExample, undefined);
  assert.equal(compile(d.swarmlang).nodes.gate.config.threshold, 5);
});
test("SwarmLang nested wiring, role binding and root options", () => {
  const s = readFileSync("examples/panel.swarm", "utf8");
  const p = explain(s).plan;
  assert.equal(p.parallel, 2);
  assert.equal(Object.values(p.nodes).length, 4);
  assert.equal(p.nodes["g0/n1"].config.prompt, "检查维护成本");
  assert.equal(p.nodes["g1/n0"].config.skill, "merge");
  const a =
    'seq(wire({"x":"value:number"},{"a":"x","b":"x"}),par(id({"a":"value:number"}),id({"b":"value:number"})))';
  assert.deepEqual(compile(a).outputs, {
    a: "value:number",
    b: "value:number",
  });
  for (const name of ["review", "provider", "algebra", "normal", "experts"]) {
    const doc = JSON.parse(readFileSync("examples/" + name + ".json"));
    assert.ok(compare(doc, formatSwarm(doc)).samePlan, name);
  }
});
test("CLI and SDK have the same plan for the full catalog", () => {
  for (const { name } of catalog()) {
    const d = JSON.parse(
      execFileSync(process.execPath, ["src/cli.js", "topologies", name]),
    );
    assert.deepEqual(d, describe(name));
  }
  const plan = JSON.parse(
    execFileSync(process.execPath, [
      "src/cli.js",
      "compile",
      "examples/panel.swarm",
    ]),
  );
  assert.deepEqual(plan, compile(readFileSync("examples/panel.swarm", "utf8")));
});
test("diagnostics for retired syntax, malformed parameters and invalid compositions", () => {
  for (const input of ["swarm Old {", "/swarm build"])
    assert.throws(() => compile(input), /retired syntax/);
  for (const input of [
    "foo()",
    "chain(depth=0)",
    "chain(depth=2,depth=3)",
    "chain(depth=NaN)",
    "chain(width=3)",
    "chain();",
    "id([])",
    "graph({})",
    "seq()",
    "seq(with({},chain()))",
    'with({"actors":[]},chain())',
    "seq(fanOut(),chain())",
    "block(seq(chain()))",
    "block(".repeat(80),
  ])
    assert.throws(() => compile(input), undefined, input);
  assert.throws(() => compile("seq(\nchain(),\n@)"), /3:1/);
  const roles = { default: { skill: "s", prompt: 'hello #,]) " \\ 世界' } };
  assert.equal(
    compile(describe("chain", { roles }).swarmlang).nodes.n0.config.prompt,
    roles.default.prompt,
  );
});
