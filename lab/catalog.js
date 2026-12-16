import { catalog, describe, Run, capabilities } from "../src/index.js";
import assert from "node:assert/strict";
const report = [];
for (const { name } of catalog()) {
  const { source, events } = describe(name);
  const run = new Run(source, capabilities(source));
  for (const args of events) run.send(...args);
  run.closeInputs();
  const s = await run.drain();
  assert.equal(s.status, "done", name);
  report.push({
    name,
    source,
    events,
    outputs: s.outputs,
    publicEvents: s.events.map(({ port, data }) => ({ port, data })),
  });
}
console.log(JSON.stringify(report, null, 2));
