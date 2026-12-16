import test from "node:test";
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
test("legacy adapter runs four actual child processes with attribution", () => {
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
