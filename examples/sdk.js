import { Run } from "../src/index.js";
const graph = {
  inputs: { rate: "value:number", order: "event:number" },
  outputs: { total: "event:number" },
  actors: {
    quote: {
      use: "quote",
      inputs: { rate: "value:number", order: "event:number" },
      outputs: { result: "event:number" },
    },
  },
  channels: [
    ["in.rate", "quote.rate"],
    ["in.order", "quote.order"],
    ["quote.result", "out.total"],
  ],
};
const run = new Run(graph, {
  quote: ({ values, message, state }) => ({
    state: (state ?? 0) + 1,
    emit: [["result", values.rate * message.data]],
  }),
});
run.send("order", 10, "A");
console.log((await run.drain()).status);
run.send("rate", 3, "r1");
run.send("order", 10, "A");
run.send("order", 20, "B");
run.closeInputs();
const result = await run.drain();
console.log(result.status, JSON.stringify(result.events.map((x) => x.data)));
