// SwarmLang is a surface syntax for the public JSON documents.
// No evaluation, custom scheduler or second set of template defaults.
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = Object.hasOwn;
const limits = [
  "name",
  "parallel",
  "capacity",
  "budget",
  "maxSteps",
  "timeout",
];
export const languageGuide = {
  templates:
    "name(key=JSON, ...) 例如 forkJoin(width=3)。参数可省略，详见各模板 parameters。",
  composition:
    "seq(fanOut(width=3), fanIn(width=3))。子项自动装入 block。par 并置，id(端口对象) 透传，wire(端口对象,输出到输入的映射) 重接。",
  graph:
    'graph(原生图 JSON) 可嵌入任意组合。with(运行参数 JSON, 表达式) 只用于根。timeout 为每个 Actor 每次尝试的默认毫秒数，范围 1..3600000，默认 30000。例如 with({"parallel":2}, chain(depth=3))。',
  execution:
    "把 swarmlang 字符串原样传给 swarm_plan 和 swarm_run。按 events 中的 [port,value,delivery] 逐条调用 swarm_send，然后 swarm_control close，再读 swarm_status 和 swarm_result。",
  agents:
    "数据流默认只做数值求和。接入模型需配置 roles 和执行池。网络和协调模板使用内置消息处理器。",
};
export function parseSwarm(text) {
  if (typeof text !== "string" || text.length > 64000)
    throw Error("SwarmLang expects at most 64000 characters");
  let i = 0;
  function fail(reason) {
    const prefix = text.slice(0, i);
    throw Error(
      "SwarmLang " +
        prefix.split("\n").length +
        ":" +
        (i - prefix.lastIndexOf("\n")) +
        " " +
        reason,
    );
  }
  function skip() {
    while (i < text.length) {
      if (/\s/.test(text[i])) i++;
      else if (text[i] === "#") {
        while (i < text.length && text[i] !== "\n") i++;
      } else break;
    }
  }
  function take(c) {
    skip();
    if (text[i] !== c) return false;
    i++;
    return true;
  }
  function need(c) {
    if (!take(c)) fail("expected " + c);
  }
  function word() {
    skip();
    const m = /[A-Za-z][\w-]*/y;
    m.lastIndex = i;
    const v = m.exec(text)?.[0];
    if (!v) fail("expected name");
    i += v.length;
    return v;
  }
  function value() {
    skip();
    const start = i;
    let quote = false,
      depth = 0;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === '"') quote = false;
        continue;
      }
      if (c === '"') quote = true;
      else if (c === "{" || c === "[") {
        if (++depth > 64) fail("JSON nesting limit");
      } else if (c === "}" || c === "]") depth--;
      else if (!depth && (c === "," || c === ")" || c === "#")) break;
    }
    try {
      return JSON.parse(text.slice(start, i));
    } catch {
      fail("invalid JSON value");
    }
  }
  function record() {
    const v = value();
    if (!object(v)) fail("expected JSON object");
    return v;
  }
  function asTerm(doc) {
    return doc.algebra ?? { op: "block", graph: doc };
  }
  function expr(depth) {
    if (depth > 64) fail("expression nesting limit");
    const op = word();
    need("(");
    let doc;
    if (op === "with") {
      if (depth) fail("with is root-only");
      const options = record();
      for (const k of Object.keys(options))
        if (!limits.includes(k)) fail("unknown option " + k);
      need(",");
      doc = { ...expr(depth + 1), ...options };
    } else if (op === "graph") {
      doc = record();
      if (own(doc, "template") || own(doc, "algebra") || !own(doc, "actors"))
        fail("expected native graph with actors");
    } else if (op === "seq" || op === "par") {
      const parts = [];
      do {
        parts.push(asTerm(expr(depth + 1)));
      } while (take(","));
      doc = { algebra: { op, parts } };
    } else if (op === "block") {
      const graph = expr(depth + 1);
      if (graph.algebra) fail("block expects graph or template");
      doc = { algebra: { op, graph } };
    } else if (op === "wire") {
      const inputs = record();
      need(",");
      doc = { algebra: { op, inputs, map: record() } };
    } else if (op === "id") doc = { algebra: { op, ports: record() } };
    else {
      const params = Object.create(null);
      if (!take(")")) {
        do {
          const k = word();
          if (own(params, k)) fail("duplicate parameter " + k);
          need("=");
          params[k] = value();
        } while (take(","));
        need(")");
      }
      return { template: op, params: { ...params } };
    }
    need(")");
    return doc;
  }
  skip();
  if (text[i] === "/" || /^swarm\s/.test(text.slice(i)))
    fail("retired syntax, see SWARMLANG.md. Try forkJoin(width=3)");
  const doc = expr(0);
  skip();
  if (i !== text.length) fail("unexpected trailing text");
  return doc;
}
export function formatSwarm(doc) {
  const encode = JSON.stringify;
  function leaf(g) {
    if (!own(g, "template")) return "graph(" + encode(g) + ")";
    return (
      g.template +
      "(" +
      Object.entries(g.params ?? {})
        .map(([k, v]) => k + "=" + encode(v))
        .join(", ") +
      ")"
    );
  }
  function term(t, nested = false) {
    switch (t.op) {
      case "seq":
      case "par":
        return t.op + "(" + t.parts.map((p) => term(p, true)).join(", ") + ")";
      case "block":
        return nested ? leaf(t.graph) : "block(" + leaf(t.graph) + ")";
      case "wire":
        return "wire(" + encode(t.inputs) + ", " + encode(t.map) + ")";
      case "id":
        return "id(" + encode(t.ports) + ")";
      default:
        throw Error("unknown operator " + t.op);
    }
  }
  if (!own(doc, "template") && !own(doc, "algebra")) return leaf(doc);
  const opts = Object.fromEntries(
    Object.entries(doc).filter(([k]) => limits.includes(k)),
  );
  const body = doc.algebra ? term(doc.algebra) : leaf(doc);
  return Object.keys(opts).length
    ? "with(" + encode(opts) + ", " + body + ")"
    : body;
}
