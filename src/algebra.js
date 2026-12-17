import { expand } from "./topology.js";
// The algebra builds graph terms, never runs user handlers. Instances are numbered
// by left-to-right leaf occurrence, independently of parenthesization and wires.
export const block = (graph) => ({ op: "block", graph });
export const seq = (...parts) => ({ op: "seq", parts });
export const par = (...parts) => ({ op: "par", parts });
export const identity = (ports) => ({ op: "id", ports });
export const wire = (inputs, map) => ({ op: "wire", inputs, map });
export const program = (term, options = {}) => ({ ...options, algebra: term });

const keys = Object.keys;
const has = (x, k) => Object.hasOwn(x, k);
const dict = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const entries = Object.entries;
function requireThat(ok, msg) {
  if (!ok) throw Error("algebra: " + msg);
}
function fields(x, allowed) {
  requireThat(dict(x), "expected object");
  for (const k of keys(x))
    requireThat(allowed.includes(k), "unexpected field " + k);
}
function merge(terms, side) {
  const result = {};
  for (const t of terms)
    for (const [k, v] of entries(t[side])) {
      requireThat(
        !has(result, k),
        "parallel " + side + " collision: " + k + " (rename ports explicitly)",
      );
      result[k] = v;
    }
  return result;
}
function sameBoundary(a, b) {
  for (const key of new Set([...keys(a), ...keys(b)]))
    requireThat(
      a[key] === b[key],
      "sequence port " +
        key +
        " (" +
        (a[key] ?? "missing") +
        " -> " +
        (b[key] ?? "missing") +
        ")",
    );
  const order = keys(b);
  requireThat(
    keys(a).every((k, i) => k === order[i]),
    "sequence port order mismatch (use explicit wire)",
  );
}
function wiring(inputs, map, validate) {
  validate(inputs);
  requireThat(dict(map), "wire map must be output -> input");
  const used = new Set();
  const outputs = Object.fromEntries(
    entries(map).map(([out, key]) => {
      requireThat(
        typeof key === "string" && has(inputs, key),
        "unknown wire input " + key,
      );
      used.add(key);
      return [out, inputs[key]];
    }),
  );
  validate(outputs);
  requireThat(
    used.size === keys(inputs).length,
    "wire cannot discard an input",
  );
  return { op: "wire", inputs, outputs, map };
}
function links(ports) {
  return Object.fromEntries(keys(ports).map((k) => [k, k]));
}
function isIdentity(t) {
  if (t.op !== "wire") return false;
  const order = keys(t.inputs);
  return entries(t.map).every(([k, v], i) => k === v && order[i] === k);
}
function count(term) {
  return 1 + (term.parts ?? []).reduce((n, t) => n + count(t), 0);
}
// Check all interfaces before applying laws. A malformed identity must not
// disappear during simplification. Blocks keep their own encapsulation.
function analyze(term, validate, bounds, depth = 0) {
  requireThat(++bounds.terms <= 2048 && depth <= 64, "expression limit");
  requireThat(dict(term), "expected a term");
  const op = term.op;
  if (op === "block") {
    fields(term, ["op", "graph"]);
    const g = expand(term.graph);
    requireThat(dict(g), "expected a graph in block");
    const inputs = g.inputs ?? {},
      outputs = g.outputs ?? {};
    validate(inputs);
    validate(outputs);
    return { op, inputs, outputs, graph: g };
  }
  if (op === "id") {
    fields(term, ["op", "ports"]);
    validate(term.ports);
    return wiring(term.ports, links(term.ports), validate);
  }
  if (op === "wire") {
    fields(term, ["op", "inputs", "map"]);
    return wiring(term.inputs, term.map, validate);
  }
  requireThat(op === "seq" || op === "par", "unknown operator " + String(op));
  fields(term, ["op", "parts"]);
  requireThat(
    Array.isArray(term.parts) && term.parts.length,
    "empty " + op + " (use id with an explicit interface)",
  );
  const parts = term.parts.map((t) => analyze(t, validate, bounds, depth + 1));
  if (op === "par")
    return {
      op,
      parts,
      inputs: merge(parts, "inputs"),
      outputs: merge(parts, "outputs"),
    };
  for (let i = 1; i < parts.length; i++)
    sameBoundary(parts[i - 1].outputs, parts[i].inputs);
  return { op, parts, inputs: parts[0].inputs, outputs: parts.at(-1).outputs };
}
function normalize(term, trace, validate) {
  if (!term.parts) return term;
  const flat = [];
  for (const child of term.parts) {
    const n = normalize(child, trace, validate);
    if (n.op === term.op) {
      flat.push(...n.parts);
      trace.push(term.op + ".associate");
    } else flat.push(n);
  }
  const parts = [];
  for (const p of flat) {
    if (term.op === "seq" && isIdentity(p)) {
      trace.push("seq.identity");
      continue;
    }
    if (term.op === "par" && isIdentity(p) && !keys(p.inputs).length) {
      trace.push("par.unit");
      continue;
    }
    if (term.op === "par" && p.op === "wire" && parts.at(-1)?.op === "wire") {
      const prev = parts.pop();
      parts.push(
        wiring(
          { ...prev.inputs, ...p.inputs },
          { ...prev.map, ...p.map },
          validate,
        ),
      );
      trace.push("wire.parallel");
    } else if (
      term.op === "seq" &&
      p.op === "wire" &&
      parts.at(-1)?.op === "wire"
    ) {
      const prev = parts.pop();
      const map = Object.fromEntries(
        entries(p.map).map(([k, v]) => [k, prev.map[v]]),
      );
      const fused = wiring(prev.inputs, map, validate);
      trace.push("wire.compose");
      if (!isIdentity(fused)) parts.push(fused);
      else trace.push("seq.identity");
    } else parts.push(p);
  }
  if (!parts.length) return wiring(term.inputs, links(term.inputs), validate);
  if (parts.length === 1) return parts[0];
  return { ...term, parts };
}
function expose(t) {
  if (t.parts) return { op: t.op, parts: t.parts.map(expose) };
  if (t.op === "block") return block(t.graph);
  return isIdentity(t) ? identity(t.inputs) : wire(t.inputs, t.map);
}
// Connect ports directly. A structural wire has no queue, timeout or identity.
function materialize(term, options) {
  const actors = {},
    channels = [];
  let serial = 0;
  const refs = (ports, tag) =>
    Object.fromEntries(keys(ports).map((k) => [k, tag + "." + k]));
  function route(t, input) {
    if (t.op === "seq")
      return t.parts.reduce((current, p) => route(p, current), input);
    if (t.op === "par") {
      const outputs = {};
      for (const p of t.parts) Object.assign(outputs, route(p, input));
      return outputs;
    }
    if (t.op === "wire")
      return Object.fromEntries(entries(t.map).map(([k, v]) => [k, input[v]]));
    const name = "g" + serial++;
    actors[name] = { graph: t.graph };
    for (const k of keys(t.inputs)) channels.push([input[k], name + "." + k]);
    return refs(t.outputs, name);
  }
  const last = route(term, refs(term.inputs, "in"));
  for (const k of keys(term.outputs)) channels.push([last[k], "out." + k]);
  return {
    ...options,
    inputs: term.inputs,
    outputs: term.outputs,
    actors,
    channels,
  };
}
export function algebraPass(doc, validate) {
  fields(doc, [
    "name",
    "algebra",
    "parallel",
    "budget",
    "capacity",
    "maxSteps",
    "timeout",
  ]);
  const { algebra, ...options } = doc;
  const t = analyze(algebra, validate, { terms: 0 });
  const trace = [];
  const n = normalize(t, trace, validate);
  // Root interface order is public (including event fanout).
  const lowered = materialize(
    { ...n, inputs: t.inputs, outputs: t.outputs },
    options,
  );
  return {
    lowered,
    original: materialize(t, options),
    normalized: program(expose(n), options),
    trace,
    before: count(t),
    after: count(n),
  };
}
