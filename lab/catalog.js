import { catalog, describe, Run, capabilities } from "../src/index.js";
import assert from "node:assert/strict";
const report = [];
for (const { name } of catalog()) {
  const { source, events, swarmlang } = describe(name);
  const run = new Run(swarmlang, capabilities(swarmlang));
  for (const args of events) run.send(...args);
  run.closeInputs();
  const s = await run.drain();
  assert.equal(s.status, "done", name);
  report.push({
    name,
    swarmlang,
    source,
    events,
    outputs: s.outputs,
    publicEvents: s.events.map(({ port, data }) => ({ port, data })),
  });
}
console.log(JSON.stringify(report, null, 2));
