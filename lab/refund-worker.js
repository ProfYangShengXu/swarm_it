import { Run, SQLiteStore } from "../src/index.js";
import { Ledger } from "./ledger.js";
const [dir, phase] = process.argv.slice(2);
const db = new SQLiteStore(dir + "/run.db"),
  ledger = new Ledger(dir);
const graph = {
  outputs: { result: "value:string" },
  actors: {
    payment: {
      use: "pay",
      effects: ["refund"],
      outputs: { reply: "value:string" },
    },
  },
  channels: [["payment.reply", "out.result"]],
};
const agent = {
  pay: {
    effects: ["refund"],
    execute() {
      ledger.reserve("E42", 300);
      const row = ledger.submit(
        "E42",
        { signed: true, key: "E42", amount: 300 },
        (point) => {
          if (point === phase) process.exit(73);
        },
      );
      return { emit: [["reply", row.state]] };
    },
  },
};
const r = new Run(graph, agent, {
  id: "C42",
  store: db,
  allow: ["refund"],
  takeover: phase === "recover",
});
const s = await r.drain();
if (phase === "recover")
  r.handoff(
    "payment",
    { reference: "E42", owner: "reconciliation" },
    (scope, proof) => {
      const row = ledger.lookup(proof.reference);
      return (
        scope.id === "C42" &&
        row.owner === proof.owner &&
        row.state === "unknown"
      );
    },
  );
console.log(
  JSON.stringify({
    status: s.status,
    pending: s.pending,
    epoch: s.epoch,
    afterHandoff: r.snapshot().status,
  }),
);
db.close();
ledger.close();
