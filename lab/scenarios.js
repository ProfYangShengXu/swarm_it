import { Run, check, collect, decide } from "../src/index.js";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Ledger } from "./ledger.js";
const review = JSON.parse(
  readFileSync(new URL("../examples/review.json", import.meta.url)),
);
export async function release() {
  const calls = [];
  const q = {
    inputs: { reply: "event:object" },
    outputs: { contract: "value:string" },
    actors: {
      arbiter: {
        use: "policy",
        inputs: { reply: "event:object" },
        outputs: { contract: "value:string" },
      },
    },
    channels: [
      ["in.reply", "arbiter.reply"],
      ["arbiter.contract", "out.contract"],
    ],
  };
  const run = new Run(q, {
    policy: ({ message, state }) => {
      const x = message.data;
      if (state || x.question !== "Q7" || x.actor !== "owner") return {};
      return { state: "closed", emit: [["contract", "C2"]] };
    },
  });
  run.send("reply", { question: "Q7", actor: "author" }, "q1");
  const before = await run.drain();
  for (let i = 0; i < 2; i++)
    run.send("reply", { question: "Q7", actor: "owner" }, "d7");
  run.closeInputs();
  const contract = (await run.drain()).outputs.contract;
  check(contract === "C2", "missing decision");
  async function candidate(version, samples) {
    const graph = structuredClone(review);
    graph.actors.panel.graph.actors.join.config.version = version;
    const r = new Run(graph, { collect, decide });
    const median = [...samples].sort((a, b) => a - b)[1];
    const vote = (who, value, v = version) =>
      r.send("vote", { revision: v, member: who, value });
    vote("functional", "pass");
    vote("review", "pass", "old");
    vote("performance", median <= 110 ? "pass" : "fail");
    vote("review", "pass");
    r.closeInputs();
    const s = await r.drain();
    return {
      version,
      median,
      status: s.status,
      decision: s.outputs.decision,
      ignored: s.events.length,
    };
  }
  const results = [
    await candidate("H1", [129, 131, 135]),
    await candidate("H2", [104, 106, 108]),
  ];
  const publish = (x, pct, auth) => {
    check(
      x.decision === "accepted" &&
        auth.version === x.version &&
        pct <= auth.max,
      "publication denied",
    );
    calls.push([x.version, pct]);
  };
  const auth = { version: "H2", max: 5, rollback: "H0" };
  publish(results[1], 5, auth);
  const mismatches = 1;
  if (mismatches > 0 && auth.rollback) calls.push([auth.rollback, 100]);
  return { before: before.outputs, contract, results, calls, publish, auth };
}
export class Warehouse {
  stock = 1;
  actual = new Map();
  seen = new Set();
  orders = new Map();
  slips = new Map();
  questions = new Set();
  set(order, revision, cancelled = false, ambiguous = false) {
    this.actual.set(order, { revision, cancelled, ambiguous });
  }
  deliver(order, id, beforeCommit = () => {}) {
    if (this.seen.has(id)) return;
    const s = this.actual.get(order);
    if (s.cancelled) {
      this.orders.set(order, "cancelled");
      this.questions.delete(order);
    } else if (s.ambiguous) this.questions.add(order);
    else {
      beforeCommit();
      if (this.actual.get(order) !== s) return this.deliver(order, id);
      if (!this.slips.has(order) && this.stock > 0) {
        this.slips.set(order, "F" + order);
        this.stock--;
      }
      this.orders.set(order, this.slips.has(order) ? "released" : "no stock");
    }
    this.seen.add(id);
  }
}
export async function orders() {
  const w = new Warehouse();
  w.set("O7", 2, false, true);
  w.deliver("O7", "U2");
  w.deliver("O7", "U2");
  w.deliver("O7", "U1");
  const count = w.questions.size;
  w.set("O8", 1);
  w.deliver("O8", "ok");
  w.set("O7", 3, true);
  const graph = {
    inputs: { advice: "event:string" },
    outputs: { outcome: "event:string" },
    actors: {
      release: {
        use: "check",
        inputs: { advice: "event:string" },
        outputs: { result: "event:string" },
      },
    },
    channels: [
      ["in.advice", "release.advice"],
      ["release.result", "out.outcome"],
    ],
  };
  const run = new Run(graph, {
    check: ({ message }) => {
      w.deliver(message.data, message.id);
      return { emit: [["result", w.orders.get(message.data)]] };
    },
  });
  run.send("advice", "O7", "late-advice");
  run.closeInputs();
  const res = await run.drain();
  w.set("O9", 1);
  for (const order of w.actual.keys()) w.deliver(order, "scan-" + order);
  return {
    count,
    orders: Object.fromEntries(w.orders),
    stock: w.stock,
    slips: w.slips.size,
    advice: res.events[0].data,
  };
}
export function refund(dir, point = "channel") {
  function worker(phase) {
    const r = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("./refund-worker.js", import.meta.url)),
        dir,
        phase,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    check(
      r.status === (phase === "recover" ? 0 : 73),
      r.stderr || "worker failed",
    );
    return r.stdout;
  }
  worker(point);
  const recovered = JSON.parse(worker("recover"));
  const l = new Ledger(dir);
  try {
    l.reserve("E42", 300);
    const before = l.snapshot();
    let refused = false;
    try {
      l.reserve("E43", 600);
    } catch (e) {
      refused = e.message === "insufficient balance";
    }
    l.reconcile("E42");
    l.reconcile("E42");
    l.notify("E42", false);
    l.notify("E42", true);
    return { recovered, before, refused, after: l.snapshot() };
  } finally {
    l.close();
  }
}
export function assess({ readable, continuous, target, approved, elapsed }) {
  if (!readable) return "unusable";
  if (60 - continuous > 15 || elapsed > 60) return "hold";
  if (target !== approved) return "reauthorize";
  return "eligible";
}
export async function recovery() {
  const graph = {
    inputs: { proof: "event:object" },
    outputs: { verdict: "event:string" },
    actors: {
      gate: {
        use: "assess",
        inputs: { proof: "event:object" },
        outputs: { result: "event:string" },
      },
    },
    channels: [
      ["in.proof", "gate.proof"],
      ["gate.result", "out.verdict"],
    ],
  };
  const r = new Run(graph, {
    assess: ({ message }) => ({ emit: [["result", assess(message.data)]] }),
  });
  const base = {
    readable: true,
    continuous: 48,
    target: "new",
    approved: "new",
    elapsed: 58,
  };
  for (const patch of [
    { readable: false, continuous: 56 },
    { continuous: 42, latest: 58 },
    { approved: "old" },
    {},
  ])
    r.send("proof", { ...base, ...patch });
  r.closeInputs();
  const s = await r.drain();
  return s.events.map((e) => e.data);
}
