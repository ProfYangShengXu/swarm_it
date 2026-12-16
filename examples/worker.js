import { setTimeout as wait } from "node:timers/promises";
let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const { role, instruction, inputs } = JSON.parse(raw);
await wait(180);
const sum = (items) => items.map(Number).reduce((a, b) => a + b, 0);
let output;
if (role === "sum") output = sum(instruction.split(/\s+/));
else if (role === "merge") output = sum(inputs.map((i) => i.output));
else if (role === "verify" && inputs[0].output === instruction)
  output = "PASS " + instruction;
else process.exit(2);
console.log(JSON.stringify({ output: String(output), tokens: 0 }));
