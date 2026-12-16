import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { release, orders, refund, recovery } from "./scenarios.js";
const dir = mkdtempSync(join(tmpdir(), "swarm-evidence-"));
console.log(
  JSON.stringify(
    {
      dir,
      A: await release(),
      B: await orders(),
      C: refund(dir),
      D: await recovery(),
    },
    null,
    2,
  ),
);
