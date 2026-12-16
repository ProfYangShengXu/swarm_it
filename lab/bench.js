import { mkdtempSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Run, SQLiteStore } from "../src/index.js";
import assert from "node:assert/strict";
const graph = {
  inputs: { x: "value:number" },
  outputs: { y: "value:number" },
  actors: {
    f: {
      use: "double",
      inputs: { x: "value:number" },
      outputs: { y: "value:number" },
    },
  },
  channels: [
    ["in.x", "f.x"],
    ["f.y", "out.y"],
  ],
};
const double = (x) => x * 2;
const n = 100;
for (const mode of ["direct", "memory", "sqlite"]) {
  const times = [],
    start = performance.now();
  let store,
    file,
    writes = 0;
  if (mode === "sqlite") {
    file = join(mkdtempSync(join(tmpdir(), "core-bench-")), "state.db");
    store = new SQLiteStore(file);
    const write = store.write.bind(store);
    store.write = (...args) => {
      writes++;
      return write(...args);
    };
  }
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    let output;
    if (mode === "direct") output = double(i);
    else {
      const r = new Run(
        graph,
        { double: (x) => ({ emit: [["y", double(x.values.x)]] }) },
        { id: String(i), store },
      );
      r.send("x", i);
      output = (await r.drain()).outputs.y;
    }
    assert.equal(output, 2 * i);
    times.push(performance.now() - t);
  }
  const elapsedMs = performance.now() - start;
  const firstMs = times[0];
  times.sort((a, b) => a - b);
  const bytes = file
    ? [file, file + "-wal", file + "-shm"]
        .filter(existsSync)
        .reduce((s, p) => s + statSync(p).size, 0)
    : 0;
  store?.close();
  console.log(
    JSON.stringify({
      mode,
      n,
      firstMs,
      p50Ms: times[49],
      p95Ms: times[94],
      elapsedMs,
      perSecond: (n * 1000) / elapsedMs,
      snapshotWrites: writes,
      filesBytes: bytes,
    }),
  );
}
