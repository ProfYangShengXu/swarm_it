import { expand } from "./topology.js";
import { createHash } from "node:crypto";
import { compile as legacy } from "./legacy.js";
import { algebraPass } from "./algebra.js";
import { DEFAULT_TIMEOUT, MAX_TIMEOUT } from "./limits.js";
export function check(ok, why) {
  if (!ok) throw Error(why);
}
export function json(v) {
  const s = JSON.stringify(v, (k, x) => {
    check(
      x !== undefined &&
        typeof x !== "function" &&
        typeof x !== "symbol" &&
        (typeof x !== "number" || Number.isFinite(x)),
      "expected JSON data",
    );
    return x;
  });
  return JSON.parse(s);
}
export const digest = (x) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
export const own = (obj, k) => Object.hasOwn(obj, k);
const id = (s) =>
  typeof s === "string" &&
  /^[a-zA-Z][\w-]{0,63}$/.test(s) &&
  !Object.hasOwn(Object.prototype, s);
function ports(p) {
  check(p && typeof p === "object" && !Array.isArray(p), "invalid port map");
  for (const [k, t] of Object.entries(p))
    check(
      id(k) &&
        typeof t === "string" &&
        /^(value|event):(json|number|string|boolean|object)$/.test(t),
      "bad port " + k,
    );
}
export const fixed = (t) => t.startsWith("value:");
export function validate(t, v) {
  const kind = t.split(":")[1];
  check(
    kind === "json" ||
      (kind === "object"
        ? v !== null && typeof v === "object" && !Array.isArray(v)
        : typeof v === kind),
    "expected " + t,
  );
}
function list(l) {
  check(Array.isArray(l) && l.every(id), "invalid capabilities");
  return l;
}
export function lower(source) {
  const p = legacy(source),
    actors = {},
    channels = [],
    outputs = {};
  for (const n of p.nodes) {
    const inputs = Object.fromEntries(
      n.deps.map((d, i) => ["d" + i, "value:string"]),
    );
    actors[n.id] = {
      use: "agent",
      inputs,
      outputs: { result: "value:string" },
      config: { ...n, objective: p.objective, deliver: p.deliver },
      timeout: p.timeout,
      retry: p.retry,
    };
    n.deps.forEach((d, i) => channels.push([d + ".result", n.id + ".d" + i]));
    if (p.outputs.includes(n.id)) {
      outputs[n.id] = "value:string";
      channels.push([n.id + ".result", "out." + n.id]);
    }
  }
  return {
    name: p.name,
    actors,
    channels,
    outputs,
    parallel: p.parallel ?? 8,
    budget: p.tokens,
    topology: p.shape,
  };
}
function decode(input) {
  return expand(
    typeof input === "string"
      ? input.trimStart().startsWith("{")
        ? JSON.parse(input.trimStart())
        : lower(input)
      : json(input),
  );
}
export function compile(input) {
  const g = decode(input);
  return own(g, "algebra") ? verified(g).plan : compileGraph(g);
}
function verified(doc) {
  const { lowered, original, normalized, trace, before, after } = algebraPass(
    doc,
    ports,
  );
  const raw = compileGraph(original),
    plan = compileGraph(lowered);
  check(raw.hash === plan.hash, "algebra rewrite changed executable plan");
  return { plan, normalized, trace, before, after, originalHash: raw.hash };
}
export function explain(input) {
  const graph = decode(input);
  if (!own(graph, "algebra")) return { plan: compileGraph(graph), trace: [] };
  return verified(graph);
}
export function compare(left, right) {
  const a = compile(left),
    b = compile(right);
  const differences = Object.keys(a).filter(
    (k) => k !== "hash" && digest(a[k]) !== digest(b[k]),
  );
  return {
    samePlan: a.hash === b.hash,
    left: a.hash,
    right: b.hash,
    differences,
  };
}
function compileGraph(graph) {
  const nodes = {},
    routes = {},
    wire = {},
    targets = {},
    roots = {},
    sources = {},
    effects = new Set();
  let size = 0;
  // Graph-level default timeout: every actor without its own timeout uses it.
  const defaultTimeout = graph.timeout ?? DEFAULT_TIMEOUT;
  check(
    Number.isSafeInteger(defaultTimeout) &&
      defaultTimeout > 0 &&
      defaultTimeout <= MAX_TIMEOUT,
    "bad timeout",
  );
  function add(from, to) {
    (wire[from] ??= []).push(to);
  }
  function walk(g, path, depth) {
    check(depth <= 16 && ++size <= 1024, "graph expansion limit");
    if (depth)
      check(
        ["parallel", "budget", "capacity", "maxSteps", "timeout"].every(
          (k) => !own(g, k),
        ),
        "resource limits belong to root graph",
      );
    check(
      g &&
        g.actors &&
        typeof g.actors === "object" &&
        !Array.isArray(g.actors) &&
        Array.isArray(g.channels),
      "expected graph actors and channels",
    );
    for (const k of Object.keys(g))
      check(
        [
          "name",
          "actors",
          "channels",
          "inputs",
          "outputs",
          "parallel",
          "capacity",
          "budget",
          "maxSteps",
          "topology",
          "timeout",
        ].includes(k),
        "unknown graph field " + k,
      );
    const ins = g.inputs ?? {},
      outs = g.outputs ?? {};
    ports(ins);
    ports(outs);
    const src = new Map(),
      dst = new Map();
    function attach(m, key, type, address) {
      m.set(key, { type, address });
    }
    for (const [p, t] of Object.entries(ins)) {
      const addr = path + "@in." + p;
      attach(src, "in." + p, t, addr);
      if (!depth) roots[addr] = t;
    }
    for (const [p, t] of Object.entries(outs)) {
      const addr = path + "@out." + p;
      attach(dst, "out." + p, t, addr);
      if (!depth) targets[addr] = t;
    }
    for (const [name, a] of Object.entries(g.actors)) {
      check(
        id(name) && !["in", "out"].includes(name),
        "bad actor name " + name,
      );
      const child = a.graph ?? a,
        unit = path + name;
      const pi = child.inputs ?? {},
        po = child.outputs ?? {};
      ports(pi);
      ports(po);
      if (a.graph) {
        check(Object.keys(a).length === 1, "graph instance only accepts graph");
        walk(child, unit + "/", depth + 1);
      } else {
        for (const k of Object.keys(a))
          check(
            [
              "use",
              "config",
              "inputs",
              "outputs",
              "effects",
              "needs",
              "timeout",
              "retry",
            ].includes(k),
            "unknown actor field " + k,
          );
        check(id(a.use) && ++size <= 1024, "invalid actor or expansion limit");
        check(
          Object.keys(pi).length || Object.values(po).some(fixed),
          "source needs a fixed output",
        );
        list(a.effects ?? []).forEach((x) => effects.add(x));
        list(a.needs ?? []);
        const t = a.timeout ?? defaultTimeout;
        check(
          Number.isSafeInteger(t) && t > 0 && t <= MAX_TIMEOUT,
          "bad timeout",
        );
        check(
          Number.isInteger(a.retry ?? 0) &&
            (a.retry ?? 0) >= 0 &&
            (a.retry ?? 0) <= 3,
          "bad retry",
        );
        nodes[unit] = { ...a, timeout: t, inputs: pi, outputs: po };
      }
      for (const [p, t] of Object.entries(pi)) {
        const addr = unit + (a.graph ? "/@in." : ".") + p;
        attach(dst, name + "." + p, t, addr);
        if (!a.graph) targets[addr] = t;
      }
      for (const [p, t] of Object.entries(po)) {
        const addr = unit + (a.graph ? "/@out." : ".") + p;
        attach(src, name + "." + p, t, addr);
        if (!a.graph) sources[addr] = t;
      }
    }
    const used = new Set(),
      edges = new Set();
    for (const edge of g.channels) {
      check(Array.isArray(edge) && edge.length === 2, "expected [from,to]");
      const [a, b] = edge,
        u = src.get(a),
        v = dst.get(b);
      check(u && v, "unknown or private port " + a + " -> " + b);
      check(!edges.has(a + ">" + b), "duplicate channel");
      edges.add(a + ">" + b);
      const kind = v.type.split(":")[1];
      check(
        (!fixed(v.type) || fixed(u.type)) &&
          (kind === "json" || kind === u.type.split(":")[1]),
        "incompatible " + a + " -> " + b,
      );
      check(!fixed(v.type) || !used.has(b), "multiple writers " + b);
      used.add(b);
      add(u.address, v.address);
    }
    for (const [p, v] of dst)
      check(
        used.has(p) || !fixed(v.type),
        "unwired required input " + path + p,
      );
    for (const [k, v] of src)
      if (k.startsWith("in."))
        check(wire[v.address]?.length, "unused input " + k);
  }
  walk(graph, "", 0);
  let wires = 0;
  for (const key of Object.keys({ ...roots, ...sources })) {
    const result = (routes[key] = []);
    function follow(k, seen) {
      check(!seen.has(k), "channel alias cycle");
      if (own(targets, k)) {
        check(++wires <= 65536, "channel limit");
        result.push(k);
        return;
      }
      seen.add(k);
      for (const v of wire[k] ?? []) follow(v, seen);
      seen.delete(k);
    }
    follow(key, new Set());
    check(new Set(result).size === result.length, "duplicate route " + key);
  }
  const deps = Object.fromEntries(Object.keys(nodes).map((k) => [k, []]));
  for (const [src, ends] of Object.entries(routes))
    for (const dst of ends)
      if (fixed(targets[dst]) && !src.startsWith("@") && !dst.startsWith("@"))
        deps[dst.split(".")[0]].push(src.split(".")[0]);
  const visited = new Set(),
    stack = new Set();
  function visit(k) {
    if (visited.has(k)) return;
    check(!stack.has(k), "hard dependency cycle " + k);
    stack.add(k);
    deps[k].forEach(visit);
    stack.delete(k);
    visited.add(k);
  }
  Object.keys(nodes).forEach(visit);
  const plan = {
    name: graph.name ?? "Graph",
    inputs: graph.inputs ?? {},
    outputs: graph.outputs ?? {},
    nodes,
    routes,
    effects: [...effects].sort(),
    parallel: graph.parallel ?? 8,
    budget: graph.budget ?? null,
    capacity: graph.capacity ?? 128,
    maxSteps: graph.maxSteps ?? 4096,
    topology: graph.topology ?? "custom",
  };
  for (const field of ["parallel", "capacity", "maxSteps"])
    check(
      Number.isSafeInteger(plan[field]) && plan[field] > 0,
      "invalid " + field,
    );
  check(
    plan.budget === null ||
      (Number.isSafeInteger(plan.budget) && plan.budget >= 0),
    "bad budget",
  );
  return { ...plan, hash: digest(plan) };
}
export function compatible(before, after) {
  const a = compile(before),
    b = compile(after);
  for (const k of ["inputs", "outputs"])
    check(
      Object.keys({ ...a[k], ...b[k] }).every((p) => a[k][p] === b[k][p]),
      "port changed",
    );
  check(
    b.effects.every((x) => a.effects.includes(x)),
    "new external effect",
  );
  check(
    a.budget === null || (b.budget !== null && b.budget <= a.budget),
    "budget widened",
  );
  return true;
}
