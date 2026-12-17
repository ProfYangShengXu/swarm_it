import test from "node:test";
import { Run, capabilities } from "../src/index.js";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
const cli = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, ["src/cli.js", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10000,
    }),
  );
test("SwarmLang graph runs four actual child processes with attribution", () => {
  const s = cli(
    "run",
    "examples/report.swarm",
    "--agents",
    "examples/local.json",
  );
  assert.equal(s.outputs.check, "PASS 55");
  assert.equal(s.units.check.provider, "auditor");
  assert.equal(s.log.filter((e) => e.kind === "dispatch").length, 4);
});
test("T16 CLI process restart, resume replay, inspect does not reexecute", () => {
  const db = join(mkdtempSync(join(tmpdir(), "core-cli-")), "db");
  const common = ["--db", db, "--id", "R"];
  const a = cli(
    "run",
    "examples/review.json",
    "--input",
    "examples/first.json",
    "--open",
    ...common,
  );
  assert.equal(a.status, "waiting");
  const b = cli(
    "run",
    "examples/review.json",
    "--input",
    "examples/votes.json",
    "--resume",
    ...common,
  );
  assert.equal(b.epoch, 2);
  assert.equal(b.outputs.decision, "rejected");
  assert.equal(b.steps, 6);
  const c = cli("inspect", ...common);
  assert.deepEqual(c, b);
  assert.deepEqual(cli("inspect", ...common), c);
});
test("MCP stdio opens, receives, closes and reports graph through SDK", async () => {
  const client = new Client({ name: "cold-acceptance", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["src/cli.js", "mcp"],
  });
  await client.connect(transport);
  try {
    async function call(name, args) {
      const response = await client.callTool({
        name: "swarm_" + name,
        arguments: args,
      });
      assert.ok(!response.isError, response.content[0].text);
      return JSON.parse(response.content[0].text);
    }
    const source = readFileSync("examples/review.json", "utf8");
    assert.equal((await client.listTools()).tools.length, 7);
    const info = await client.callTool({
      name: "swarm_topologies",
      arguments: { name: "mesh", params: { size: 4 } },
    });
    assert.equal(JSON.parse(info.content[0].text).actors, 4);
    assert.match(
      (await call("topologies", { guide: true })).composition,
      /seq/,
    );
    const inherited = await call("plan", {
      source: 'with({"timeout":1500000},seq(chain(depth=3),chain(depth=4)))',
    });
    assert.equal(Object.keys(inherited.nodes).length, 7);
    assert.ok(
      Object.values(inherited.nodes).every((n) => n.timeout === 1500000),
    );
    const names = await call("topologies", {});
    assert.equal(names.length, 23);
    for (const { name } of names) {
      const item = await call("topologies", { name });
      const source = item.swarmlang;
      assert.equal(
        (await call("plan", { source, compareTo: JSON.stringify(item.source) }))
          .samePlan,
        true,
        name,
      );
      const { id } = await call("run", { source });
      for (const [port, value, delivery] of item.events)
        await call("send", { id, port, value, delivery });
      await call("control", { id, action: "close" });
      for (
        let i = 0;
        i < 50 && (await call("status", { id })).status !== "done";
        i++
      )
        await wait(10);
      const done = await call("result", { id });
      assert.equal(done.status, "done", name);
      const direct = new Run(item.source, capabilities(item.source));
      for (const event of item.events) direct.send(...event);
      direct.closeInputs();
      const reference = await direct.drain();
      assert.deepEqual(done.outputs, reference.outputs, name);
      const publicData = (s) =>
        s.events.map(({ port, data }) => JSON.stringify([port, data])).sort();
      assert.deepEqual(publicData(done), publicData(reference), name);
      if (name === "quorum") assert.equal(done.outputs.result.votes.length, 2);
      if (name === "ring")
        assert.deepEqual(done.events[0].data.path, [
          "n0",
          "n1",
          "n2",
          "n3",
          "n4",
        ]);
    }
    const plan = await call("plan", { source });
    const algebra = readFileSync("examples/algebra.json", "utf8");
    const explained = await call("plan", { source: algebra, explain: true });
    assert.equal(explained.after, 6);
    assert.equal(
      (
        await call("plan", {
          source: algebra,
          compareTo: JSON.stringify(explained.normalized),
        })
      ).samePlan,
      true,
    );
    const { id, hash } = await call("run", { source, id: "r" });
    assert.equal(hash, plan.hash);
    for (const [port, value, delivery] of JSON.parse(
      readFileSync("examples/votes.json"),
    ))
      await call("send", { id, port, value, delivery });
    await call("control", { id, action: "close" });
    for (let i = 0; i < 30; i++) {
      if ((await call("status", { id })).status === "done") break;
      await wait(10);
    }
    const s = await call("result", { id });
    assert.equal(s.status, "done");
    assert.equal(s.outputs.decision, "rejected");
    assert.equal(s.events.length, 2);
  } finally {
    await client.close();
  }
});
