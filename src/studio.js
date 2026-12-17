import http from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  Run,
  compile,
  capabilities,
  check,
  catalog,
  describe,
} from "./index.js";
export function studio(runs, pool, slots, port) {
  const key = randomUUID();
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const html = read("studio.html").replace("__KEY__", key);
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const host = "127.0.0.1:" + server.address().port;
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    ) {
      res.writeHead(403);
      return res.end();
    }
    if (req.method === "GET" && req.url === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(html);
    }
    if (req.method !== "POST" || req.headers["x-swarm"] !== key) {
      res.writeHead(403);
      return res.end();
    }
    res.setHeader("Content-Type", "application/json");
    try {
      let text = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        text += chunk;
        check(text.length < 150000, "body too large");
      }
      const { id, source, events, op } = JSON.parse(text);
      if (op === "info")
        return res.end(
          JSON.stringify({
            pool: pool ? "外部执行池" : "内置程序 / 模拟模型",
            slots,
            examples: catalog().map(({ name }) => {
              const {
                effect,
                limit,
                behavior,
                swarmlang,
                events,
                family,
                title,
                when,
                flow,
                alternative,
                defaultExample,
              } = describe(name);
              return {
                name,
                effect,
                limit,
                behavior,
                swarmlang,
                events,
                family,
                title,
                when,
                flow,
                alternative,
                defaultExample,
              };
            }),
            review: read("../examples/review.json"),
            votes: read("../examples/votes.json"),
          }),
        );
      if (op === "plan")
        return res.end(
          JSON.stringify({ plan: compile(source), status: "preview" }),
        );
      let r = runs.get(id);
      if (op === "run") {
        r = new Run(source, capabilities(source, pool), { slots });
        for (const [p, v, k] of events) r.send(p, v, k);
        r.closeInputs();
        runs.set(r.id, r);
        r.drain().catch((e) => console.error(e.message));
      }
      check(r, "unknown run");
      if (op === "pause") r.pause();
      if (op === "resume") r.resume().catch((e) => console.error(e.message));
      if (op === "cancel") r.cancel();
      res.end(JSON.stringify({ ...r.snapshot(), plan: r.plan }));
    } catch (e) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: e.message }));
    }
  });
  return server.listen(port, "127.0.0.1", () =>
    console.error("http://127.0.0.1:" + server.address().port),
  );
}
