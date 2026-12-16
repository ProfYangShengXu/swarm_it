import { topologyActors } from "./topology.js";
import { check, compile } from "./graph.js";
import { registry } from "./providers.js";
const pair = (port, data) => ({ emit: [[port, data]] });
export const pure = (fn) => ({ reserve: 0, replaySafe: true, execute: fn });
// A single event receiver turns repeated messages into a versioned value.
export function collect({ message, state, config }) {
  const { member, revision, value } = message.data;
  const { members, version } = config;
  check(
    Array.isArray(members) &&
      members.length > 0 &&
      members.every((x) => typeof x === "string") &&
      new Set(members).size === members.length,
    "invalid membership",
  );
  const rows = state ?? [];
  if (revision !== version || !members.includes(member))
    return pair("audit", "stale or unauthorized member");
  const prior = rows.find((r) => r.member === member);
  if (prior) {
    check(
      JSON.stringify(prior.value) === JSON.stringify(value),
      "conflicting vote",
    );
    return pair("audit", "duplicate");
  }
  rows.push({ member, value });
  const complete = rows.length === members.length;
  return {
    state: rows,
    emit: complete
      ? [["ready", members.map((m) => rows.find((x) => x.member === m).value)]]
      : [],
  };
}
export function decide({ values }) {
  const approved = values.rows.every((x) => x === "pass");
  return pair("decision", approved ? "accepted" : "rejected");
}
export function capabilities(source, config) {
  const plan = compile(source);
  const bindings = {
    ...topologyActors,
    collect,
    decide,
    echo: (x) => pair("out", x.message?.data ?? x.values.input),
    sum: (x) =>
      pair(
        "out",
        Object.values(x.values).reduce((a, b) => a + b, 0),
      ),
  };
  if (!Object.values(plan.nodes).some((n) => n.use === "agent"))
    return bindings;
  const pool = registry(config);
  const candidates = (spec) =>
    pool.filter((a) => a.skills.includes(spec.skill) || a.skills.includes("*"));
  for (const n of Object.values(plan.nodes))
    if (n.use === "agent") {
      check(
        n.config?.skill &&
          typeof n.config.prompt === "string" &&
          n.outputs.result?.endsWith(":string"),
        "agent needs config.skill, config.prompt and result string port",
      );
      check(candidates(n.config).length, "no agent for " + n.config.skill);
    }
  const busy = new Map(),
    waiting = [];
  function schedule() {
    for (let i = 0; i < waiting.length;) {
      const q = waiting[i],
        skill = q.x.config.skill;
      if (q.signal.aborted) {
        waiting.splice(i, 1);
        q.reject(q.signal.reason);
        continue;
      }
      const score = (a) =>
        Number(a.skills.includes(skill)) * 100 -
        (busy.get(a) ?? 0) / (a.capacity ?? 1);
      const agent = candidates(q.x.config)
        .filter((a) => (busy.get(a) ?? 0) < (a.capacity ?? 1))
        .sort((a, b) => score(b) - score(a))[0];
      if (!agent) {
        i++;
        continue;
      }
      waiting.splice(i, 1);
      busy.set(agent, (busy.get(agent) ?? 0) + 1);
      const { config: n, values, run, name, attempt } = q.x;
      const ports = Object.keys(plan.nodes[name].inputs).filter((p) =>
        Object.hasOwn(values, p),
      );
      const inputs = ports.map((port, j) => {
        const id = n.deps?.[j] ?? port;
        return { id, from: q.x.origins[port] ?? null, output: values[port] };
      });
      if (q.x.message)
        inputs.push({
          id: q.x.message.port,
          from: q.x.message.from,
          output: q.x.message.data,
        });
      Promise.resolve()
        .then(() => {
          q.signal.throwIfAborted();
          return agent.execute(
            {
              run,
              task: name,
              role: n.skill,
              instruction: n.prompt,
              objective: n.objective ?? n.prompt,
              deliver: n.deliver ?? "Result",
              attempt: Number(attempt.split("/").at(-1)),
              inputs,
            },
            q.signal,
          );
        })
        .then((r) => {
          check(
            typeof r.output === "string" &&
              r.output.trim() &&
              Buffer.byteLength(r.output) <= 262144,
            "invalid provider output",
          );
          q.resolve({
            ...pair("result", r.output),
            cost: r.tokens ?? agent.reserve ?? 0,
            provider: agent.id,
          });
        })
        .catch(q.reject)
        .finally(() => {
          busy.set(agent, busy.get(agent) - 1);
          schedule();
        });
    }
  }
  bindings.agent = {
    id: config ? "external-pool" : "demo",
    replaySafe: !config || pool.every((a) => a.replaySafe === true),
    reserve: pool.every((a) => Number.isSafeInteger(a.reserve))
      ? Math.max(...pool.map((a) => a.reserve))
      : undefined,
    execute: (x, signal) =>
      new Promise((resolve, reject) => {
        waiting.push({ x, signal, resolve, reject });
        schedule();
      }),
  };
  return bindings;
}
