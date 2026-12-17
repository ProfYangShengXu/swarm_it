#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import {
  Run,
  languageGuide,
  catalog,
  describe,
  compile,
  explain,
  compare,
  SQLiteStore,
  capabilities,
  check,
} from "./index.js";
const read = (p) => readFileSync(p, "utf8");
const [command, ...args] = process.argv.slice(2);
function opt(name) {
  const idx = args.indexOf("--" + name);
  if (idx < 0) return;
  const value = args.splice(idx, 2)[1];
  check(value && !value.startsWith("--"), "missing " + name);
  return value;
}
function flag(k) {
  const i = args.indexOf("--" + k);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}
let store;
try {
  const db = opt("db"),
    id = opt("id"),
    pool = opt("agents"),
    out = opt("out"),
    file = opt("input"),
    slots = Number(opt("slots") ?? 8),
    resume = flag("resume"),
    open = flag("open");
  if (!command || command === "help" || command === "--help") {
    console.log(
      "node src/cli.js language\nnode src/cli.js topologies [NAME [params.json]]\nnode src/cli.js compile|explain|run FILE [--input events.json] [--db state.db --id key] [--resume] [--open] [--out result.json] [--agents pool.json] [--slots N]\nnode src/cli.js compare LEFT RIGHT\nnode src/cli.js inspect --db state.db --id key\nnode src/cli.js mcp [--agents pool.json]\nnode src/cli.js studio [--port 7788]",
    );
  } else if (command === "mcp")
    await (await import("./mcp.js")).serve(pool, slots);
  else if (command === "studio")
    (await import("./studio.js")).studio(
      new Map(),
      pool,
      slots,
      Number(opt("port") ?? 7788),
    );
  else {
    check(!args.some((x) => x.startsWith("--")), "unknown option");
    if (db) check(id, "--db requires --id");
    check(!resume || db, "--resume requires --db");
    let result;
    if (command === "language") result = languageGuide;
    else if (command === "topologies")
      result = args.length
        ? describe(args[0], args[1] ? JSON.parse(read(args[1])) : {})
        : catalog();
    else if (command === "explain") result = explain(read(args[0]));
    else if (command === "compare")
      result = compare(read(args[0]), read(args[1]));
    else if (command === "inspect") {
      check(db, "missing --db");
      result = SQLiteStore.inspect(db, id);
      check(result, "missing run");
    } else {
      check(["run", "compile"].includes(command), "unknown command");
      const src = read(args[0]);
      const plan = compile(src);
      if (command === "compile") result = plan;
      else {
        const events = file ? JSON.parse(read(file)) : [];
        if (db) store = new SQLiteStore(db);
        if (resume) check(store.read(id), "missing run");
        const run = new Run(src, capabilities(src, pool), {
          id,
          store,
          slots,
          takeover: resume,
        });
        if (!pool && Object.values(plan.nodes).some((a) => a.use === "agent"))
          console.error("[DEMO] no model connected");
        const signal = () => run.cancel();
        process.once("SIGINT", signal);
        for (const [p, v, k] of events) {
          check(typeof k === "string", "input needs stable id");
          run.send(p, v, k);
        }
        if (!open && !run.snapshot().closed) run.closeInputs();
        result = await run.drain();
        process.off("SIGINT", signal);
        if (!["done", "waiting"].includes(result.status)) process.exitCode = 1;
      }
    }
    const content = JSON.stringify(result, null, 2);
    if (out) writeFileSync(out, content + "\n");
    else console.log(content);
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  store?.close();
}
