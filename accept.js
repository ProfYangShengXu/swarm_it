import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const dest = mkdtempSync(resolve("evidence-"));
const report = {
  runtime: process.version,
  platform: process.platform,
  started: new Date().toISOString(),
  browser: "NOT RUN",
  checks: [],
  status: "FAIL",
};
const save = (file, v) =>
  writeFileSync(
    join(dest, file),
    typeof v === "string" ? v : JSON.stringify(v, null, 2),
  );
function run(label, args, expected = 0) {
  const p = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, SWARM_SCREENSHOT: join(dest, "studio.png") },
  });
  save(label + ".out", p.stdout ?? "");
  save(label + ".err", p.stderr ?? "");
  report.checks.push({
    label,
    exit: p.status,
    expected,
    digest: createHash("sha256")
      .update(p.stdout ?? "")
      .digest("hex"),
  });
  assert.equal(
    p.status,
    expected,
    label +
      ": " +
      (p.error ?? p.stderr ?? "") +
      " " +
      (p.stdout ?? "").slice(-1000),
  );
  console.log("PASS", label, "exit", expected);
  return p.stdout;
}
const cli = (label, args, exit = 0) =>
  JSON.parse(run(label, ["src/cli.js", ...args], exit));
console.log("Evidence:", dest);
try {
  run("tests", ["--test", "test/*.test.js"]);
  const syntax = cli("language", ["language"]);
  assert.ok(syntax.composition.includes("seq"));
  assert.equal(
    Object.keys(cli("panel", ["compile", "examples/panel.swarm"]).nodes).length,
    4,
  );
  assert.equal(JSON.parse(run("samples", ["lab/catalog.js"])).length, 23);
  assert.equal(cli("operators", ["topologies"]).length, 23);
  const detail = cli("mapReduce", ["topologies", "mapReduce"]);
  save("map.json", detail.source);
  save("input-map.json", detail.events);
  assert.equal(
    cli("map-run", [
      "run",
      join(dest, "map.json"),
      "--input",
      join(dest, "input-map.json"),
    ]).outputs.x,
    6,
  );
  const exp = cli("normalization", ["explain", "examples/algebra.json"]);
  assert.equal(exp.before, 9);
  assert.equal(exp.after, 6);
  assert.equal(exp.originalHash, exp.plan.hash);
  assert.equal(
    cli("comparison", [
      "compare",
      "examples/algebra.json",
      "examples/normal.json",
    ]).samePlan,
    true,
  );
  const double = cli("algebra", [
    "run",
    "examples/algebra.json",
    "--input",
    "examples/algebra-input.json",
  ]);
  assert.equal(double.outputs.result, 42);
  assert.equal(double.steps, 3);
  const original = JSON.parse(readFileSync("examples/votes.json", "utf8"));
  const judge = (name, list, exit = 0) => {
    save(name + ".json", list);
    return cli(
      name,
      ["run", "examples/review.json", "--input", join(dest, name + ".json")],
      exit,
    );
  };
  const rejected = judge("negative", original);
  assert.equal(rejected.status, "done");
  assert.equal(rejected.outputs.decision, "rejected");
  const ok = structuredClone(original);
  ok.find((x) => x[1].member === "performance")[1].value = "pass";
  assert.equal(judge("positive", ok).outputs.decision, "accepted");
  const partial = judge("incomplete", ok.slice(0, -1), 1);
  assert.equal(partial.status, "blocked");
  assert.ok(partial.missing.includes("decision"));
  const conflict = structuredClone(original);
  conflict[1][1].value = "fail";
  save("conflict.json", conflict);
  run(
    "conflict",
    [
      "src/cli.js",
      "run",
      "examples/review.json",
      "--input",
      join(dest, "conflict.json"),
    ],
    1,
  );
  assert.match(
    readFileSync(join(dest, "conflict.err"), "utf8"),
    /identity conflict/,
  );
  const input = readFileSync("examples/report.swarm", "utf8")
    .replace("16 9", "16 10")
    .replace("55", "56");
  save("changed.swarm", input);
  const changed = cli("process", [
    "run",
    join(dest, "changed.swarm"),
    "--agents",
    "examples/local.json",
  ]);
  assert.equal(changed.outputs.check, "PASS 56");
  const lab = JSON.parse(run("scenarios", ["lab/run.js"]));
  assert.equal(lab.C.recovered.status, "unresolved");
  assert.equal(lab.C.recovered.afterHandoff, "transferred");
  const sql = {};
  for (const [file, table] of [
    ["channel", "refunds"],
    ["merchant", "orders"],
    ["merchant", "notifications"],
  ]) {
    const db = new DatabaseSync(join(lab.dir, file + ".db"), {
      readOnly: true,
    });
    sql[table] = db.prepare("SELECT * FROM " + table).all();
    db.close();
  }
  save("external-audit.json", sql);
  assert.equal(sql.refunds.length, 1);
  assert.equal(sql.orders.length, 1);
  assert.equal(sql.refunds[0].amount, 300);
  assert.equal(sql.orders[0].state, "paid");
  assert.equal(sql.orders[0].k, sql.refunds[0].k);
  assert.equal(sql.notifications[0].attempts, 2);
  const bench = run("bench", ["lab/bench.js"])
    .trim()
    .split(/\r?\n/)
    .map((x) => JSON.parse(x));
  assert.deepEqual(
    bench.map((x) => x.mode),
    ["direct", "memory", "sqlite"],
  );
  assert.equal(bench[1].snapshotWrites, 0);
  assert.ok(bench[2].snapshotWrites > 0);
  if (process.argv.includes("--browser")) {
    report.browser = "FAIL";
    run("browser", ["test/browser.js"]);
    report.browser = "PASS";
  }
  report.status = "PASS";
} finally {
  report.ended = new Date().toISOString();
  save("summary.json", report);
  console.log("Core acceptance:", report.status, "Browser:", report.browser);
}
