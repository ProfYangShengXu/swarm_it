import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  Run,
  languageGuide,
  catalog,
  describe,
  compile,
  explain,
  compare,
  capabilities,
  check,
} from "./index.js";
import { studio } from "./studio.js";
import { once } from "node:events";
export async function serve(pool, slots) {
  const server = new McpServer({ name: "swarm-core", version: "0.5.0" });
  const runs = new Map(),
    id = z.string().min(1).max(128),
    source = z.string().max(64000);
  const ui = studio(runs, pool, slots, 0);
  await once(ui, "listening");
  ui.unref();
  const get = (k) => {
    check(runs.has(k), "unknown run");
    return runs.get(k);
  };
  const pump = (r) => r.drain().catch((e) => console.error(e.message));
  function tool(name, description, inputSchema, fn) {
    server.registerTool(
      "swarm_" + name,
      { description, inputSchema },
      async (args) => {
        try {
          return {
            content: [{ type: "text", text: JSON.stringify(await fn(args)) }],
          };
        } catch (e) {
          return {
            isError: true,
            content: [{ type: "text", text: e.message }],
          };
        }
      },
    );
  }
  tool(
    "topologies",
    "Choose a topology by task, data flow and alternatives. Use guide=true for SwarmLang syntax, or name for runnable swarmlang, example events and wiring. Pass swarmlang unchanged to swarm_plan and swarm_run.",
    {
      name: id.optional(),
      params: z.record(z.string(), z.json()).optional(),
      guide: z.boolean().optional(),
    },
    ({ name, params, guide }) => {
      if (guide) {
        check(!name && !params, "guide cannot take name or params");
        return languageGuide;
      }
      check(name || !params, "params require name");
      return name ? describe(name, params) : catalog();
    },
  );
  tool(
    "plan",
    "Compile graph/algebra JSON or SwarmLang. Set explain for normalization or compareTo for plan comparison.",
    { source, explain: z.boolean().optional(), compareTo: source.optional() },
    (a) =>
      a.compareTo !== undefined
        ? compare(a.source, a.compareTo)
        : a.explain
          ? explain(a.source)
          : compile(a.source),
  );
  tool(
    "run",
    "Run SwarmLang or JSON in memory. Use send for ingress, close to end input. Agent roles default to demo without a pool.",
    { source, id: id.optional() },
    (a) => {
      const plan = compile(a.source);
      const existing = runs.get(a.id);
      if (existing) check(existing.plan.hash === plan.hash, "key conflict");
      const r =
        existing ??
        new Run(a.source, capabilities(a.source, pool), { slots, id: a.id });
      if (!existing) {
        runs.set(r.id, r);
        pump(r);
      }
      return {
        id: r.id,
        hash: plan.hash,
        status: r.snapshot().status,
        studio:
          "http://127.0.0.1:" +
          ui.address().port +
          "/#" +
          encodeURIComponent(r.id),
        demo: !pool && Object.values(plan.nodes).some((n) => n.use === "agent"),
      };
    },
  );
  tool(
    "send",
    "Submit JSON to an input port. Reuse delivery on retry.",
    { id, port: z.string(), value: z.json(), delivery: id },
    (a) => {
      const r = get(a.id),
        receipt = r.send(a.port, a.value, a.delivery);
      pump(r);
      return receipt;
    },
  );
  tool(
    "control",
    "Pause dispatch, resume, close ingress or cancel execution.",
    { id, action: z.enum(["pause", "resume", "close", "cancel"]) },
    (a) => {
      const r = get(a.id);
      if (a.action === "close") {
        r.closeInputs();
        pump(r);
      } else if (a.action === "pause") r.pause();
      else if (a.action === "resume")
        r.resume().catch((e) => console.error(e.message));
      else r.cancel();
      return { status: r.snapshot().status };
    },
  );
  tool(
    "status",
    "Read status and a page of events.",
    { id, after: z.number().int().nonnegative().optional() },
    (a) => {
      const s = get(a.id).snapshot();
      return {
        id: a.id,
        status: s.status,
        paused: !!s.paused,
        spent: s.spent,
        reserved: s.reserved,
        pending: s.pending,
        events: s.log.slice(a.after ?? 0, (a.after ?? 0) + 100),
      };
    },
  );
  tool("result", "Read public outputs and events.", { id }, (a) => {
    const { outputs, status, pending, events } = get(a.id).snapshot();
    return { outputs, status, pending, events };
  });
  server.registerPrompt(
    "swarm",
    { argsSchema: { goal: z.string() } },
    ({ goal }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              "Goal " +
              JSON.stringify(goal) +
              ". Query swarm_topologies and inspect the chosen name. Check when, alternative and limit. Explain why the input shape and completion condition fit. Use guide=true for syntax. Adapt roles and inputs to the goal. Numeric defaults and relays cannot perform model work. Pass identical SwarmLang to swarm_plan and swarm_run. Send real inputs with swarm_send, close with swarm_control, check swarm_status and swarm_result. Identify demo results.",
          },
        },
      ],
    }),
  );
  await server.connect(new StdioServerTransport());
}
