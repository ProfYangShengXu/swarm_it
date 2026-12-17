import { decision } from "./guide.js";
import { formatSwarm } from "./language.js";
// All constructors lower to ordinary graphs. No scheduler hooks.
const defs = new Map();
function define(family, name, params, effect, limit) {
  defs.set(name, { name, family, params, effect, limit });
}
const width = { width: [3, 2, 32] },
  size = { size: [5, 3, 32] };
const data = (...args) => define("dataflow", ...args);
data(
  "chain",
  { depth: [3, 1, 32] },
  "逐级加工，同一份结果依次交给下一位。",
  "关键路径为 depth 次调用，无法并行。",
);
data(
  "fanOut",
  width,
  "同一输入复制给 width 个独立执行者，分别返回 p0…",
  "每支都收到完整输入，敏感内容也会复制。",
);
data(
  "fanIn",
  width,
  "等待 p0… 全部到齐，交给一次合并。",
  "少一个输入就无法完成，合并者要容纳全部上下文。",
);
data(
  "forkJoin",
  width,
  "同一任务分发给多位专家，等所有结果再统一汇总。",
  "最慢分支决定汇总的开始时间。",
);
data(
  "mapReduce",
  width,
  "分别处理独立分片 p0…，相邻两两归并，奇数尾项直通。",
  "共 2×width−1 次调用，合并不满足结合律时分组影响结果。",
);
data(
  "treeReduce",
  width,
  "将已有分片 p0… 两两汇总为单个结果，奇数尾项直通。",
  "width−1 次合并，层数为 ceil(log₂ width)。",
);
data(
  "tree",
  { branch: [2, 2, 4], depth: [2, 1, 4] },
  "从一个输入开始，每层每份结果交给 branch 个子节点，返回所有叶子。",
  "叶子数为 branch 的 depth 次方，逐层复制。",
);
data(
  "bipartite",
  { left: [3, 1, 16], right: [2, 1, 16] },
  "左侧各处理一份 p 输入，每个右侧评审读取全部左侧结果，分别输出。",
  "跨层连接 left×right，右侧评审互不交流。",
);
data(
  "layered",
  { ...width, depth: [3, 2, 8] },
  "单输入分发到第一层，每一后继层全读上一层，末层分别返回。",
  "每对相邻层有 width² 条连接，重复证据可能被放大。",
);
const net = (name, params, effect, limit) =>
  define("network", name, params, effect, limit);
net(
  "ring",
  size,
  "单向环，沿编号递增逐跳传递，末端回到 n0。",
  "最远 size−1 跳。",
);
net(
  "star",
  size,
  "双向星形，叶子之间经中心 n0 转发。",
  "中心是单点瓶颈，最远两跳。",
);
net(
  "mesh",
  size,
  "全互联，任意不同节点一跳直达。",
  "需要 size×(size−1) 条有向内部连接。",
);
net(
  "grid",
  { rows: [2, 2, 8], cols: [3, 2, 8] },
  "按行编号，仅上下左右双向相邻，适合局部传递。",
  "最远 rows+cols−2 跳，无对角线。",
);
net(
  "cluster",
  { groups: [3, 2, 8], members: [3, 2, 8] },
  "组内全互联，各组首节点负责跨组互联，members 含首节点。",
  "跨组最多三跳，组首承担跨组流量。",
);
const events = (...args) => define("events", ...args);
events(
  "race",
  width,
  "取最先交给裁决者的一个提案，固定发布一次。",
  "后续提案进入 ignored，未取消其他工作。",
);
events(
  "quorum",
  { ...width, threshold: [2, 1, 32] },
  "收齐 threshold 个不同入口的首次提案即按接收顺序发布。",
  "按端口计数，不验证身份或意见一致性。重复和迟到提案进入 ignored，缺票会阻塞。",
);
events(
  "roundRobin",
  width,
  "逐条轮转分发，从 n0 开始，每条仅到一个工作节点，返回带编号的事件。",
  "按到达顺序分配，不感知负载，返回顺序可能变化。",
);
events(
  "feedback",
  { rounds: [3, 1, 64] },
  "单个固定种子启动闭环，每轮加一并发 trace，第 rounds 轮发布最终值。",
  "严格串行，含启动共 rounds+1 步，受 maxSteps 限制。",
);
const ops = {
  block: [
    "将原生图或模板封装为一个可组合项。",
    "实例拥有独立状态，嵌套图不能声明运行限额。",
    { graph: { template: "chain" } },
  ],
  seq: [
    "从左到右逐端口连线，保留首输入和末输出。",
    "要求名称、类型和顺序完全一致，事件可以流水执行，无全局屏障。",
    {
      parts: [
        { op: "block", graph: { template: "fanOut" } },
        { op: "block", graph: { template: "fanIn" } },
      ],
    },
  ],
  par: [
    "并置独立子图，合并公开接口。",
    "同侧重名报错，实际并发受 slots 与 parallel 限制。",
    {
      parts: [
        { op: "id", ports: { x: "value:number" } },
        { op: "id", ports: { y: "value:number" } },
      ],
    },
  ],
  id: [
    "保持端口原样透传，SDK 名为 identity。",
    "不创建 Actor、队列或重试边界。",
    { ports: { x: "value:number" } },
  ],
  wire: [
    "按 输出名 → 输入名 显式改名、重排或复制。",
    "每个输入至少引用一次，无类型转换或合并。",
    { inputs: { x: "value:number" }, map: { a: "x", b: "x" } },
  ],
};
function ensure(ok, msg) {
  if (!ok) throw Error("topology: " + msg);
}
const dict = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
const list = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const ports = (names, t) => Object.fromEntries(names.map((k) => [k, t]));
const numbered = (n, p = "p") => list(n, (i) => p + i);
export function catalog() {
  return [
    ...Object.entries(ops).map(([name, [effect, limit]]) => ({
      name,
      family: "algebra",
      effect,
      limit,
    })),
    ...Array.from(defs.values(), ({ name, family, effect, limit }) => ({
      name,
      family,
      ...decision(name),
      effect,
      limit,
    })),
  ];
}
function options(d, params) {
  ensure(dict(params), "expected params object");
  const p = {};
  for (const k of Object.keys(params))
    ensure(
      Object.hasOwn(d.params, k) || (d.family === "dataflow" && k === "roles"),
      "unknown parameter " + k,
    );
  for (const [k, [fallback, min, max]] of Object.entries(d.params)) {
    const v = Object.hasOwn(params, k) ? params[k] : fallback;
    ensure(
      Number.isInteger(v) && v >= min && v <= max,
      k + " must be integer " + min + ".." + max,
    );
    p[k] = v;
  }
  if (d.name === "quorum")
    ensure(p.threshold <= p.width, "threshold exceeds width");
  if (Object.hasOwn(params, "roles")) {
    ensure(dict(params.roles), "roles must be an object");
    p.roles = params.roles;
  }
  return p;
}
function flow(g, { width, depth, left, right, branch, roles }) {
  const t = roles ? "value:string" : "value:number";
  let serial = 0;
  function add(src, kind = "worker") {
    const name = "n" + serial++,
      keys = numbered(src.length);
    const a = {
      inputs: ports(keys, t),
      outputs: { result: t },
      use: "topoSum",
      config: { kind },
    };
    if (roles) {
      const r = roles[name] ?? roles[kind] ?? roles.default;
      ensure(
        dict(r) &&
          ["skill", "prompt"].every(
            (k) => typeof r[k] === "string" && r[k].trim(),
          ) &&
          Object.keys(r).length === 2,
        "missing or invalid role for " + name + " (" + kind + ")",
      );
      a.use = "agent";
      a.config = { kind, ...r };
    }
    g.actors[name] = a;
    src.forEach((s, i) => g.channels.push([s, name + "." + keys[i]]));
    return name + ".result";
  }
  const n = g.topology;
  const count =
    { fanIn: width, mapReduce: width, treeReduce: width, bipartite: left }[n] ??
    1;
  const inputs = ["fanIn", "mapReduce", "treeReduce", "bipartite"].includes(n)
    ? numbered(count)
    : ["x"];
  g.inputs = ports(inputs, t);
  let row = inputs.map((k) => "in." + k);
  if (n === "chain") for (let i = 0; i < depth; i++) row = [add(row)];
  if (n === "fanOut" || n === "forkJoin") row = list(width, () => add(row));
  if (n === "fanIn" || n === "forkJoin") row = [add(row, "combine")];
  if (n === "tree")
    for (let i = 0; i < depth; i++)
      row = row.flatMap((x) => list(branch, () => add([x])));
  if (n === "layered")
    for (let i = 0; i < depth; i++)
      row = list(width, () => add(row, i ? "combine" : "worker"));
  if (n === "bipartite" || n === "mapReduce") row = row.map((x) => add([x]));
  if (n === "bipartite") row = list(right, () => add(row, "combine"));
  if (n === "treeReduce" || n === "mapReduce")
    while (row.length > 1)
      row = list(Math.ceil(row.length / 2), (i) =>
        2 * i + 1 === row.length
          ? row[2 * i]
          : add(row.slice(2 * i, 2 * i + 2), "combine"),
      );
  const outs = ["fanOut", "tree", "layered", "bipartite"].includes(n)
    ? numbered(row.length)
    : ["x"];
  g.outputs = ports(outs, t);
  row.forEach((s, i) => g.channels.push([s, "out." + outs[i]]));
  if (roles)
    for (const [key, v] of Object.entries(roles))
      ensure(
        (["default", "combine", "worker"].includes(key) ||
          Object.hasOwn(g.actors, key)) &&
          dict(v) &&
          Object.keys(v).length === 2 &&
          ["skill", "prompt"].every(
            (k) => typeof v[k] === "string" && v[k].trim(),
          ),
        "invalid role " + key,
      );
}
const obj = "event:object",
  any = "event:json";
function network(g, { size, rows, cols, groups, members }) {
  const n = size ?? (rows ? rows * cols : groups * members),
    ids = numbered(n, "n");
  const adj = list(n, (i) =>
    list(n, (j) => j).filter((j) => {
      if (i === j) return false;
      switch (g.topology) {
        case "ring":
          return j === (i + 1) % n;
        case "star":
          return i === 0 || j === 0;
        case "mesh":
          return true;
        case "grid":
          return (
            Math.abs(i - j) === cols ||
            (Math.floor(i / cols) === Math.floor(j / cols) &&
              Math.abs(i - j) === 1)
          );
        case "cluster":
          return (
            Math.floor(i / members) === Math.floor(j / members) ||
            (!(i % members) && !(j % members))
          );
      }
    }),
  );
  g.inputs = ports(ids, obj);
  g.outputs = { received: obj, expired: obj };
  ids.forEach((id, i) => {
    const next = { [id]: id },
      queue = [i];
    for (const u of queue)
      for (const v of adj[u])
        if (!next[ids[v]]) {
          next[ids[v]] = u === i ? ids[v] : next[ids[u]];
          queue.push(v);
        }
    g.actors[id] = {
      use: "topoRelay",
      config: { id, next },
      inputs: { start: obj, hop: obj },
      outputs: {
        ...g.outputs,
        ...ports(
          adj[i].map((j) => ids[j]),
          obj,
        ),
      },
    };
    g.channels.push(
      ["in." + id, id + ".start"],
      [id + ".received", "out.received"],
      [id + ".expired", "out.expired"],
    );
    for (const j of adj[i])
      g.channels.push([id + "." + ids[j], ids[j] + ".hop"]);
  });
}
function stream(g, { width, threshold = 1, rounds }) {
  const a = g.actors,
    c = g.channels;
  if (rounds) {
    g.inputs = g.outputs = { x: "value:number" };
    a.seed = { use: "topoSeed", inputs: g.inputs, outputs: { next: obj } };
    g.outputs = { x: "value:number", trace: obj };
    a.step = {
      use: "topoStep",
      config: { rounds },
      inputs: { tick: obj },
      outputs: { next: obj, ...g.outputs },
    };
    c.push(
      ["in.x", "seed.x"],
      ["seed.next", "step.tick"],
      ["step.next", "step.tick"],
      ["step.x", "out.x"],
      ["step.trace", "out.trace"],
    );
    return;
  }
  const ids = numbered(width, "n");
  if (g.topology === "roundRobin") {
    g.inputs = { x: any };
    g.outputs = { result: obj };
    a.router = {
      use: "topoRoute",
      config: { width },
      inputs: g.inputs,
      outputs: ports(ids, any),
    };
    c.push(["in.x", "router.x"]);
    for (const id of ids) {
      a[id] = {
        use: "topoLane",
        config: { id },
        inputs: g.inputs,
        outputs: g.outputs,
      };
      c.push(["router." + id, id + ".x"], [id + ".result", "out.result"]);
    }
  } else {
    g.inputs = ports(ids, any);
    g.outputs = { result: "value:object", ignored: obj };
    a.gate = {
      use: "topoGate",
      config: { threshold },
      inputs: g.inputs,
      outputs: g.outputs,
    };
    for (const id of ids) c.push(["in." + id, "gate." + id]);
    c.push(["gate.result", "out.result"], ["gate.ignored", "out.ignored"]);
  }
}
export function topology(name, params = {}) {
  const d = defs.get(name);
  ensure(d, "unknown template " + name);
  const g = { topology: name, actors: {}, channels: [] };
  ({ dataflow: flow, network, events: stream })[d.family](
    g,
    options(d, params),
  );
  return g;
}
export function expand(doc) {
  if (!dict(doc) || !Object.hasOwn(doc, "template")) return doc;
  const { template, params, ...rest } = doc;
  for (const k of Object.keys(rest))
    ensure(
      [
        "name",
        "parallel",
        "capacity",
        "maxSteps",
        "budget",
        "timeout",
      ].includes(k),
      "invalid template field " + k,
    );
  return { ...topology(template, params), ...rest };
}
export function describe(name, params = {}) {
  const item = details(name, params);
  const card = decision(name);
  if (Object.keys(params).length) delete card.defaultExample;
  return { ...card, swarmlang: formatSwarm(item.source), ...item };
}
function details(name, params) {
  if (Object.hasOwn(ops, name)) {
    ensure(
      dict(params) && !Object.keys(params).length,
      "algebra examples do not accept params",
    );
    const [effect, limit, spec] = ops[name];
    const events = [["x", 1, "sample-0"]];
    if (name === "par") events.push(["y", 2, "sample-1"]);
    return {
      name,
      family: "algebra",
      effect,
      limit,
      events,
      source: structuredClone({ algebra: { op: name, ...spec } }),
    };
  }
  const graph = topology(name, params),
    d = defs.get(name),
    effective = options(d, params);
  const keys = Object.keys(graph.inputs);
  const values =
    d.family === "network"
      ? [[keys[0], { to: keys.at(-1), ttl: keys.length, payload: "hello" }]]
      : name === "roundRobin"
        ? list(effective.width + 1, (i) => ["x", i])
        : keys.map((k, i) => [k, effective.roles ? "task " + (i + 1) : i + 1]);
  const behavior =
    d.family === "dataflow"
      ? effective.roles
        ? "每个节点调用一次 Agent，返回字符串。未配置执行池时仅模拟。"
        : "每个节点对全部数值输入求和，单输入原样传递。"
      : d.family === "network"
        ? "每个入口接收 {to,ttl,payload}，沿最短路径单播，每跳消耗 1 TTL。到达发 received，跳数不足发 expired，path 给出实际路径。"
        : "按事件逐次处理，固定值端口只发布一次。";
  return {
    name,
    family: d.family,
    effect: d.effect,
    limit: d.limit,
    behavior,
    parameters: Object.fromEntries(
      Object.entries(d.params).map(([k, [fallback, min, max]]) => [
        k,
        { default: fallback, min, max },
      ]),
    ),
    ...(d.family === "dataflow"
      ? {
          roles:
            "可选，切换全部节点为字符串 Agent。按 n编号、worker 或 combine、default 的优先级指定 {skill,prompt}。",
        }
      : {}),
    source: { template: name, params: structuredClone(effective) },
    events: values.map(([port, v], i) => [port, v, "sample-" + i]),
    inputs: graph.inputs,
    outputs: graph.outputs,
    actors: Object.keys(graph.actors).length,
    channels: graph.channels.length,
    graph,
  };
}
const emit = (port, data) => ({ emit: [[port, data]] });
export const topologyActors = {
  topoSum: (x) =>
    emit(
      "result",
      list(Object.keys(x.values).length, (i) => x.values["p" + i]).reduce(
        (a, b) => a + b,
        0,
      ),
    ),
  topoRelay({ message: { data, port }, config: { id, next } }) {
    const { to, ttl, payload } = data;
    ensure(
      Object.hasOwn(data, "payload") &&
        typeof to === "string" &&
        Object.hasOwn(next, to) &&
        Number.isSafeInteger(ttl) &&
        ttl >= 0,
      "expected {to,ttl,payload}",
    );
    const path = port === "start" ? [id] : [...data.path, id];
    const forward = id !== to && ttl > 0;
    return emit(forward ? next[to] : id === to ? "received" : "expired", {
      to,
      payload,
      path,
      ttl: forward ? ttl - 1 : ttl,
    });
  },
  topoGate({ message: { port, data }, state, config: { threshold } }) {
    const votes = state ?? [],
      vote = { port, data };
    if (votes.length >= threshold || votes.some((v) => v.port === port))
      return { ...emit("ignored", vote), state: votes };
    const updated = [...votes, vote];
    return {
      state: updated,
      emit:
        updated.length === threshold ? [["result", { votes: updated }]] : [],
    };
  },
  topoRoute: ({ message, state, config }) => ({
    ...emit("n" + (state ?? 0), message.data),
    state: ((state ?? 0) + 1) % config.width,
  }),
  topoLane: ({ config, message }) =>
    emit("result", { lane: config.id, data: message.data }),
  topoSeed: ({ values }) => emit("next", { round: 0, value: values.x }),
  topoStep({ message, config }) {
    const tick = {
      round: message.data.round + 1,
      value: message.data.value + 1,
    };
    return {
      emit: [
        ["trace", tick],
        tick.round === config.rounds ? ["x", tick.value] : ["next", tick],
      ],
    };
  },
};
