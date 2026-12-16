import { createHash } from "node:crypto";
import { DEFAULT_TIMEOUT } from "./limits.js";
// Bound template expansion before allocating node arrays.
const MAX_NODES = 512;
export const shapes =
  "pipeline parallel hierarchy debate tournament blackboard critic federation".split(
    " ",
  );
const assert = (ok, msg) => {
  if (!ok) throw Error(msg);
};
const ident = /^[a-zA-Z][\w-]*$/;
export function parse(source) {
  assert(
    typeof source === "string" && source.length < 64000,
    "Expected a SwarmLang program under 64k",
  );
  const shortcut = source.trim().match(/^\/swarm\s+([\s\S]+)$/);
  if (shortcut)
    source = "swarm Quick {\nobjective " + JSON.stringify(shortcut[1]) + "\n}";
  else if (source.trim().startsWith("/"))
    throw Error("expected /swarm <objective>");
  let p = {
      topology: "auto",
      requires: [],
      tasks: [],
      retry: 0,
      timeout: DEFAULT_TIMEOUT,
      optimize: "quality",
    },
    open = false,
    closed = false,
    seen = new Set();
  for (let [i, line] of source.split(/\r?\n/).entries()) {
    const check = (ok, msg) => assert(ok, "L" + (i + 1) + " " + msg);
    let rest = line.trim(),
      words = [];
    while (rest && !rest.startsWith("#")) {
      const m = rest.match(/^(?:"(?:\\.|[^"\\])*"|[^\s"]+)/u);
      check(m, "bad quoting");
      try {
        words.push(m[0][0] === '"' ? JSON.parse(m[0]) : m[0]);
      } catch {
        check(false, "invalid JSON string");
      }
      rest = rest.slice(m[0].length).trim();
    }
    if (!words.length) continue;
    const [k, v, ...args] = words;
    check(!closed, "content after }");
    if (!open) {
      check(
        k === "swarm" && ident.test(v) && args.join() === "{",
        "expected swarm Name {",
      );
      open = true;
      p.name = v;
      continue;
    }
    if (k === "}" && words.length === 1) {
      closed = true;
      continue;
    }
    check(words.length >= 2 && v.trim(), "missing value");
    if (k !== "task") {
      check(!seen.has(k), "duplicate " + k);
      seen.add(k);
    }
    if (k === "requires") {
      p.requires = words.slice(1);
      check(
        p.requires.every((x) => ident.test(x)),
        "invalid capability",
      );
    } else if (k === "task") {
      const [skill, prompt, after, ...deps] = args;
      check(
        ident.test(v) &&
          skill &&
          ident.test(skill) &&
          prompt?.trim() &&
          ((!after && args.length === 2) ||
            (after === "after" &&
              deps.length &&
              deps.every((x) => ident.test(x)))),
        'task id skill "instructions" [after ids...]',
      );
      p.tasks.push({ id: v, skill, prompt, deps });
    } else if (
      ["parallel", "retry", "timeout", "tokens", "width"].includes(k)
    ) {
      check(
        !args.length &&
          /^\d+$/.test(v) &&
          Number.isSafeInteger(+v) &&
          +v >= (k === "retry" ? 0 : 1),
        "bad limit",
      );
      p[k] = +v;
    } else if (["objective", "topology", "optimize", "deliver"].includes(k)) {
      check(!args.length, "quote multi-word strings");
      p[k] = v;
    } else check(false, "unknown directive " + k);
  }
  assert(closed && p.objective, "objective and closing } required");
  assert(
    ["quality", "speed", "cost"].includes(p.optimize),
    "invalid optimization",
  );
  assert(
    p.retry <= 3 && p.timeout <= 3600000,
    "retry max 3, timeout max 3600000",
  );
  return p;
}
function size(kind, n) {
  const groups = Math.ceil(n / 3);
  return {
    pipeline: n,
    parallel: n + 1,
    hierarchy: n + groups + 2,
    debate: 2 * n + 1,
    tournament: 2 * n - 1,
    blackboard: 2 * n + 2,
    critic: n + 2,
    federation: n + groups * 2 + 2,
  }[kind];
}
function choose(p) {
  const s = p.objective + " " + p.requires.join(" ");
  const rules = {
    pipeline: /依次|顺序|流水|sequential|translate/i,
    parallel: /批量|并行|batch|parallel/i,
    hierarchy: /软件|工程|开发|build|implement/i,
    debate: /辩论|比较|决策|compare|debate/i,
    tournament: /竞赛|候选|选优|best|design/i,
    blackboard: /研究|调研|证据|research|evidence/i,
    critic: /审查|修订|润色|review|revise/i,
    federation: /跨团队|多系统|联邦|federat/i,
  };
  return shapes
    .map((shape) => {
      const minWidth = Math.max(
        p.requires.length,
        ["debate", "tournament"].includes(shape) ? 2 : 1,
      );
      const width = p.width ?? minWidth;
      const needed = size(shape, width);
      const eligible = width >= minWidth && needed <= MAX_NODES;
      const matched = rules[shape].test(s);
      const preferred =
        shape ===
        { cost: "pipeline", quality: "critic", speed: "parallel" }[p.optimize];
      return {
        shape,
        eligible,
        needed,
        matched,
        score:
          10 * Number(matched) +
          Number(shape === "parallel") +
          2 * Number(preferred) +
          Number(p.requires.length >= 4 && shape === "hierarchy"),
      };
    })
    .sort(
      (a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score,
    );
}
export function compile(source) {
  const p = parse(source),
    rank = choose(p);
  let shape =
    p.topology === "auto"
      ? p.tasks.length
        ? "custom"
        : rank[0].shape
      : p.topology;
  assert(
    shape.split("|>").every((x) => shapes.includes(x)) || shape === "custom",
    "unknown topology",
  );
  assert(
    Boolean(p.tasks.length) === (shape === "custom"),
    "custom requires task declarations only",
  );
  assert(
    !p.tasks.length || (!p.requires.length && !p.width),
    "custom uses task skills",
  );
  const nodes = [],
    cap = MAX_NODES;
  let skills = p.requires.length ? p.requires : ["worker"];
  const add = (skill, prompt, parents = []) => {
    let id = "n" + (nodes.length + 1);
    nodes.push({ id, skill, prompt, deps: parents });
    return id;
  };
  const build = (kind, n, parents = []) => {
    const many = (count, fn) => Array.from({ length: count }, (_, i) => fn(i));
    const work = (i, prev = parents) =>
      add(
        skills[i % skills.length],
        "Handle independent part " +
          (i + 1) +
          " of " +
          n +
          " using your specialty. Give concrete findings.",
        prev,
      );
    const merge = (ids, role = "integrator") =>
      add(
        role,
        "Combine inputs into a complete deliverable. Resolve disagreements and flag gaps.",
        ids,
      );
    if (kind === "pipeline") {
      for (let i = 0; i < n; i++)
        parents = [
          add(
            skills[i % skills.length],
            "Perform stage " +
              (i + 1) +
              "/" +
              n +
              ", advancing the previous result.",
            parents,
          ),
        ];
      return parents;
    }
    if (kind === "critic") {
      let drafts = many(n, (i) => work(i)),
        review = add(
          "reviewer",
          "Identify errors, omissions and actionable fixes.",
          drafts,
        );
      return [
        add(
          "editor",
          "Revise drafts using the critique and return final work.",
          [...drafts, review],
        ),
      ];
    }
    if (kind === "debate") {
      let opinions = many(n, (i) =>
        add(
          skills[i % skills.length],
          (i % 2 ? "Challenge" : "Defend") +
            " the proposal from angle " +
            (i + 1),
          parents,
        ),
      );
      return [
        merge(
          opinions.map((id, i) =>
            add(
              "reviewer",
              "Check argument " + id + " against the other positions.",
              opinions,
            ),
          ),
          "judge",
        ),
      ];
    }
    if (kind === "tournament") {
      let ids = many(n, (i) =>
        add(
          skills[i % skills.length],
          "Produce distinct candidate " + (i + 1),
          parents,
        ),
      );
      while (ids.length > 1) {
        let next = [];
        for (let i = 0; i < ids.length; i += 2)
          next.push(
            ids[i + 1]
              ? add(
                  "judge",
                  "Select the strongest candidate and reproduce it with justification.",
                  ids.slice(i, i + 2),
                )
              : ids[i],
          );
        ids = next;
      }
      return ids;
    }
    if (kind === "hierarchy" || kind === "federation") {
      const head = add(
        "planner",
        "Divide the objective into " +
          n +
          " numbered work packages. Skills: " +
          skills.join(", "),
        parents,
      );
      const groups = many(Math.ceil(n / 3), (g) => {
        let lead = add(
          "lead",
          "Plan packages " + (g * 3 + 1) + " through " + Math.min(g * 3 + 3, n),
          [head],
        );
        let outputs = many(Math.min(3, n - g * 3), (j) =>
          work(g * 3 + j, [lead]),
        );
        if (kind === "federation") return merge(outputs, "lead");
        return outputs;
      });
      return [merge(groups.flat())];
    }
    if (kind === "blackboard") {
      let posts = many(n, (i) => work(i));
      let board = add(
        "curator",
        "Publish a common evidence ledger with sources, conflicts and uncertainties.",
        posts,
      );
      return [
        merge(
          posts.map((id, i) =>
            add(
              skills[i % skills.length],
              "Reconcile your entry against the board.",
              [id, board],
            ),
          ),
        ),
      ];
    }
    return [merge(many(n, (i) => work(i)))];
  };
  if (shape === "custom") nodes.push(...p.tasks);
  else {
    const stages = shape.split("|>");
    assert(stages.length <= cap, "too many stages");
    let min = Math.max(
      skills.length,
      stages.some((x) => ["debate", "tournament"].includes(x)) ? 2 : 1,
    );
    const n = p.width ?? min;
    assert(
      n >= min && n <= cap,
      "width must cover skills and respect node limit",
    );
    const total = () => stages.reduce((sum, stage) => sum + size(stage, n), 0);
    assert(
      total() <= cap,
      "node limit exceeded, reduce width or split the plan",
    );
    let parents = [];
    for (let stage of stages) parents = build(stage, n, parents);
    p.width = n;
  }
  assert(
    nodes.length <= cap,
    "node limit exceeded, reduce width or split the plan",
  );
  const byId = new Map(nodes.map((n) => [n.id, n]));
  assert(byId.size === nodes.length, "duplicate task");
  const done = new Set(),
    used = new Set();
  function visit(id, path = new Set()) {
    if (done.has(id)) return;
    assert(!path.has(id), "cycle at " + id);
    path.add(id);
    let node = byId.get(id);
    assert(node, "missing dependency " + id);
    assert(new Set(node.deps).size === node.deps.length, "duplicate edge");
    for (let d of node.deps) {
      used.add(d);
      visit(d, path);
    }
    path.delete(id);
    done.add(id);
  }
  nodes.forEach((n) => visit(n.id));
  const plan = {
    version: 2,
    name: p.name,
    objective: p.objective,
    deliver: p.deliver || "Complete result",
    shape,
    rank,
    width: p.width ?? null,
    parallel: p.parallel ?? null,
    timeout: p.timeout,
    retry: p.retry,
    tokens: p.tokens ?? null,
    nodes,
    outputs: nodes.filter((n) => !used.has(n.id)).map((n) => n.id),
  };
  return {
    ...plan,
    hash: createHash("sha256").update(JSON.stringify(plan)).digest("hex"),
  };
}
