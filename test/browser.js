import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const b = await chromium.launch({
  channel: process.env.SWARM_BROWSER || "msedge",
  headless: true,
});
const client = new Client({ name: "acceptance", version: "1" });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["src/cli.js", "mcp"],
    }),
  );
  const page = await b.newPage({ viewport: { width: 1250, height: 880 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  const source = readFileSync("examples/review.json", "utf8");
  const call = async (name, args) => {
    const r = await client.callTool({ name: "swarm_" + name, arguments: args });
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const { id, studio } = await call("run", { source });
  const state = (s) =>
    page.waitForFunction(
      (s) => document.querySelector("#state").textContent.startsWith(s),
      s,
    );
  await page.goto(studio);
  await state("waiting");
  for (const [port, value, delivery] of JSON.parse(
    readFileSync("examples/votes.json"),
  ))
    await call("send", { id, port, value, delivery });
  await call("control", { id, action: "close" });
  await state("done");
  assert.match(await page.locator("#result").textContent(), /rejected/);
  const dl = page.waitForEvent("download");
  await page.click("#save");
  const out = JSON.parse(readFileSync(await (await dl).path(), "utf8"));
  assert.equal(out.id, id);
  assert.equal(out.outputs.decision, "rejected");
  await page.click("#demo");
  await state("preview");
  await page.click("#run");
  await state("running");
  await page.click("#pause");
  await state("paused");
  await page.click("#resume");
  await state("running");
  await page.click("#cancel");
  await state("cancelled");
  await page.reload();
  await state("cancelled");
  await page.click("#review");
  await state("preview");
  await page.click("#run");
  await state("done");
  if (process.env.SWARM_SCREENSHOT)
    await page.screenshot({ path: process.env.SWARM_SCREENSHOT });
  assert.deepEqual(errors, []);
  await page.selectOption("#topologies", "ring");
  await state("preview");
  assert.match(await page.locator("#guide").textContent(), /TTL/);
  assert.match(await page.locator("#guide").textContent(), /chain/);
  assert.equal(await page.inputValue("#src"), "ring(size=5)");
  await page.click("#run");
  await state("done");
  assert.match(await page.locator("#result").textContent(), /received/);
  assert.deepEqual(errors, []);
  console.log("PASS topology guide and ring routing");
  console.log(
    "PASS MCP → Studio, decision, download, pause/resume, cancel, reload, local example",
  );
} finally {
  await b.close();
  await client.close();
}
