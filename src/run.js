import { DEFAULT_TIMEOUT } from "./limits.js";
import { randomUUID } from "node:crypto";
import { check, compile, digest, fixed, json, own, validate } from "./graph.js";
const values = Object.values,
  entries = Object.entries;
function freeze(obj) {
  if (obj && typeof obj === "object") {
    for (const v of values(obj)) freeze(v);
    Object.freeze(obj);
  }
  return obj;
}
function record(s, kind, info = {}) {
  s.log.push({ seq: s.log.length + 1, time: Date.now(), kind, ...info });
}
function finish(s, id, state) {
  s.status = state;
  record(s, "status", { id, state });
}
function unit(plan) {
  return Object.fromEntries(
    Object.keys(plan.nodes).map((n) => [
      n,
      {
        values: {},
        origins: {},
        queue: [],
        state: null,
        done: false,
        tries: 0,
        generation: 0,
        busy: null,
      },
    ]),
  );
}
function binding(s, plan, from, data, key) {
  const hash = digest([from, data]);
  const receipt = s.accepted[key];
  if (receipt) {
    check(receipt.hash === hash, "delivery identity conflict");
    return receipt;
  }
  const recipients = plan.routes[from];
  check(recipients, "unknown source");
  for (const dst of recipients) {
    const [name, p] = dst.split("."),
      u = s.units[name],
      out = name === "@out";
    const t = (out ? plan.outputs : plan.nodes[name].inputs)[p];
    validate(t, data);
    if (fixed(t)) {
      const slots = out ? s.outputs : u.values;
      if (own(slots, p)) {
        check(digest(slots[p]) === digest(data), "fixed value conflict " + dst);
        continue;
      }
      slots[p] = data;
      if (!out) u.origins[p] = from;
    } else {
      const msg = { port: p, from, id: key, data };
      if (out) s.events.push(msg);
      else {
        check(u.queue.length < plan.capacity, "backpressure " + name);
        u.queue.push(msg);
      }
    }
  }
  record(s, "accepted", { key, from, recipients });
  return (s.accepted[key] = { hash, seq: s.log.length });
}
function eventful(a) {
  return values(a.inputs).some((t) => !fixed(t));
}
function ready(s, a, name) {
  const u = s.units[name];
  return (
    !u.done &&
    !u.busy &&
    (!eventful(a) || u.queue.length > 0) &&
    entries(a.inputs).every(([k, t]) => !fixed(t) || own(u.values, k))
  );
}
function declared(a, d, allow) {
  for (const x of a.needs ?? [])
    check(d.features?.includes(x), "missing capability " + x);
  for (const x of d.effects ?? [])
    check(a.effects?.includes(x), "undeclared effect " + x);
  for (const x of a.effects ?? [])
    check(allow.includes(x), "effect not allowed " + x);
  check(
    !a.retry || (d.replaySafe === true && !a.effects?.length),
    "unsafe retry",
  );
}
export class Run {
  #s;
  #providers;
  #store;
  #jobs = new Map();
  #drain;
  constructor(
    source,
    providers,
    { id = randomUUID(), store, allow = [], takeover = false, slots = 8 } = {},
  ) {
    check(
      typeof id === "string" && id.length > 0 && id.length <= 128,
      "invalid run id",
    );
    Object.defineProperty(this, "id", { value: id, enumerable: true });
    this.#store = store;
    Object.defineProperty(this, "plan", {
      value: freeze(compile(source)),
      enumerable: true,
    });
    check(Number.isSafeInteger(slots) && slots > 0, "bad slots");
    Object.defineProperty(this, "parallel", {
      value: Math.min(slots, this.plan.parallel),
    });
    this.#providers = {};
    for (const [name, a] of entries(this.plan.nodes)) {
      check(own(providers, a.use), "no provider " + a.use);
      const p = providers[a.use],
        d =
          typeof p === "function"
            ? { execute: p, replaySafe: true, reserve: 0 }
            : p;
      check(typeof d.execute === "function", "missing execute");
      declared(a, d, allow);
      check(
        Number.isSafeInteger(d.reserve ?? 0) && (d.reserve ?? 0) >= 0,
        "invalid reservation",
      );
      check(
        this.plan.budget === null || d.reserve !== undefined,
        "unmetered " + name,
      );
      check(
        Number.isSafeInteger(d.capacity ?? 1) && (d.capacity ?? 1) > 0,
        "invalid provider capacity",
      );
      this.#providers[name] = d;
    }
    const old = store?.read(id);
    if (old) {
      check(old.hash === this.plan.hash, "run plan conflict");
      check(takeover, "existing run requires explicit takeover");
      this.#s = old;
      this.#tx((s) => {
        s.epoch++;
        for (const [n, u] of entries(s.units))
          if (u.busy) {
            const d = this.#providers[n];
            this.#detach(s, n, "lost");
            if (
              !d.replaySafe ||
              !u.lastSafe ||
              this.plan.nodes[n].effects?.length
            )
              s.pending[n] = "outcome unknown";
          }
        if (Object.keys(s.pending).length) s.status = "unresolved";
        record(s, "takeover", { epoch: s.epoch });
      });
    } else {
      this.#s = {
        id,
        rev: 0,
        epoch: 1,
        hash: this.plan.hash,
        status: "open",
        units: unit(this.plan),
        accepted: {},
        outputs: {},
        events: [],
        pending: {},
        spent: 0,
        reserved: 0,
        steps: 0,
        log: [],
        closed: false,
      };
      this.#tx((s) => record(s, "created", { id, hash: s.hash }));
    }
  }
  #tx(fn) {
    const base = this.#s,
      s = structuredClone(base);
    const result = fn(s);
    s.rev++;
    this.#store?.write(this.id, base.rev, s);
    this.#s = s;
    return structuredClone(result);
  }
  snapshot() {
    return structuredClone(this.#s);
  }
  pause() {
    this.#tx((s) => {
      this.#active(s);
      s.paused = true;
      record(s, "paused");
    });
  }
  resume() {
    this.#tx((s) => {
      this.#active(s);
      s.paused = false;
      record(s, "resumed");
    });
    return this.drain();
  }
  // The embedding host verifies the authority and stores its receipt externally.
  // This closes tracking responsibility only, never asserts external success.
  handoff(name, receipt, verify) {
    check(
      this.#s.status === "unresolved" && own(this.#s.pending, name),
      "no pending responsibility",
    );
    const scope = {
      id: this.id,
      epoch: this.#s.epoch,
      name,
      plan: this.plan.hash,
    };
    const evidence = json(receipt);
    check(
      evidence.owner &&
        evidence.reference &&
        verify(structuredClone(scope), structuredClone(evidence)) === true,
      "unverified handoff",
    );
    this.#tx((s) => {
      delete s.pending[name];
      record(s, "handoff", { ...scope, evidence });
      if (!Object.keys(s.pending).length) finish(s, this.id, "transferred");
    });
  }
  #active(s) {
    check(["open", "waiting", "running"].includes(s.status), "run " + s.status);
  }
  send(port, value, id = randomUUID()) {
    check(own(this.plan.inputs, port), "unknown input " + port);
    check(
      typeof id === "string" && id.length > 0 && id.length <= 200,
      "bad delivery id",
    );
    const data = json(value);
    validate(this.plan.inputs[port], data);
    const k = "input/" + id;
    if (own(this.#s.accepted, k)) {
      check(
        this.#s.accepted[k].hash === digest(["@in." + port, data]),
        "delivery identity conflict",
      );
      return structuredClone(this.#s.accepted[k]);
    }
    return this.#tx((s) => {
      this.#active(s);
      check(!s.closed, "ingress closed");
      return binding(s, this.plan, "@in." + port, data, k);
    });
  }
  closeInputs() {
    // Fixed-input graphs can finish between the last send and the close RPC.
    if (this.#s.closed || this.#s.status === "done") return;
    this.#tx((s) => {
      this.#active(s);
      s.closed = true;
      record(s, "closed");
    });
  }
  #detach(s, n, reason) {
    const u = s.units[n],
      b = u.busy;
    if (!b) return;
    s.reserved -= b.held;
    s.spent += b.held;
    u.busy = null;
    record(s, reason, { name: n, attempt: b.key, chargedUpperBound: b.held });
  }
  replace(name) {
    const u = this.#s.units[name];
    check(u?.busy, "no active attempt");
    const key = u.busy.key;
    check(
      this.#providers[name].replaySafe &&
        !this.plan.nodes[name].effects?.length,
      "requires reconciliation",
    );
    this.#tx((s) => this.#detach(s, name, "replaced"));
    this.#jobs.get(key)?.abort(Error("replaced"));
  }
  cancel() {
    if (this.#s.status === "cancelled") return;
    this.#tx((s) => {
      this.#active(s);
      for (const [n, u] of entries(s.units))
        if (u.busy) {
          if (
            this.plan.nodes[n].effects?.length ||
            !this.#providers[n].replaySafe
          )
            s.pending[n] = "termination unconfirmed";
          this.#detach(s, n, "revoked");
        }
      finish(
        s,
        this.id,
        Object.keys(s.pending).length ? "unresolved" : "cancelled",
      );
    });
    for (const c of this.#jobs.values()) c.abort(Error("cancelled"));
  }
  #claim(name) {
    const d = this.#providers[name];
    const held = d.reserve ?? 0;
    return this.#tx((s) => {
      const u = s.units[name],
        key = [s.epoch, name, ++u.generation].join("/");
      u.tries++;
      s.steps++;
      s.reserved += held;
      u.busy = { key, held };
      u.lastSafe =
        d.replaySafe === true && !this.plan.nodes[name].effects?.length;
      s.status = "running";
      record(s, "dispatch", {
        name,
        attempt: key,
        provider: d.id ?? this.plan.nodes[name].use,
        held,
      });
      return key;
    });
  }
  async #execute(name, key) {
    const a = this.plan.nodes[name],
      u = this.#s.units[name],
      d = this.#providers[name];
    const input = structuredClone({
      run: this.id,
      name,
      attempt: key,
      values: u.values,
      origins: u.origins,
      message: u.queue[0] ?? null,
      state: u.state,
      config: a.config ?? {},
    });
    const c = new AbortController();
    this.#jobs.set(key, c);
    const timer = setTimeout(
      () => c.abort(Error("timeout")),
      a.timeout ?? DEFAULT_TIMEOUT,
    );
    const interrupted = new Promise((_, reject) =>
      c.signal.addEventListener("abort", () => reject(c.signal.reason), {
        once: true,
      }),
    );
    try {
      const result = json(
        await Promise.race([
          interrupted,
          Promise.resolve().then(() => {
            c.signal.throwIfAborted();
            return d.execute(input, c.signal);
          }),
        ]),
      );
      if (this.#s.units[name].busy?.key !== key) return;
      this.#tx((s) => {
        const current = s.units[name],
          held = current.busy.held;
        const used = result.cost ?? held;
        check(
          Number.isSafeInteger(used) &&
            used >= 0 &&
            (this.plan.budget === null || used <= held),
          "invalid charge",
        );
        check(Array.isArray(result.emit ?? []), "invalid emit");
        const emitted = new Set();
        if (input.message) current.queue.shift();
        for (const [i, e] of (result.emit ?? []).entries()) {
          check(
            Array.isArray(e) && e.length === 2 && own(a.outputs, e[0]),
            "invalid output " + name,
          );
          const [p, v] = e,
            t = a.outputs[p];
          validate(t, v);
          if (fixed(t)) {
            check(!emitted.has(p), "multiple fixed outputs");
            emitted.add(p);
            const slot = name + "." + p;
            s.published ??= {};
            if (own(s.published, slot)) {
              check(
                s.published[slot] === digest(v),
                "fixed value conflict " + slot,
              );
              continue;
            }
            s.published[slot] = digest(v);
          }
          binding(s, this.plan, name + "." + p, v, key + "/" + i);
        }
        if (!eventful(a))
          for (const [p, t] of entries(a.outputs))
            if (fixed(t)) check(emitted.has(p), "missing output " + p);
        if (own(result, "state")) current.state = result.state;
        current.done = !eventful(a);
        current.busy = null;
        current.tries = 0;
        s.reserved -= held;
        s.spent += used;
        current.provider = result.provider ?? d.id ?? a.use;
        record(s, "committed", {
          name,
          provider: current.provider,
          attempt: key,
          used,
          consumed: input.message?.id ?? null,
        });
      });
    } catch (err) {
      if (this.#s.units[name].busy?.key !== key) return;
      this.#tx((s) => {
        this.#detach(s, name, "attempt-ended");
        const retry = s.units[name].tries <= (a.retry ?? 0);
        record(s, retry ? "retry" : "error", {
          name,
          error: String(err.message ?? err).slice(0, 500),
        });
        if (!retry) {
          if (a.effects?.length || !d.replaySafe)
            s.pending[name] = "check external outcome";
          for (const [k, other] of entries(s.units))
            if (other.busy) {
              if (!other.lastSafe) s.pending[k] = "termination unconfirmed";
              this.#detach(s, k, "revoked");
            }
          finish(
            s,
            this.id,
            Object.keys(s.pending).length ? "unresolved" : "failed",
          );
        }
      });
      if (["failed", "unresolved"].includes(this.#s.status))
        for (const c of this.#jobs.values()) c.abort(Error("run stopped"));
    } finally {
      clearTimeout(timer);
      this.#jobs.delete(key);
    }
  }
  async #loop() {
    const running = new Set();
    try {
      while (true) {
        const s = this.#s;
        if (!["open", "waiting", "running"].includes(s.status)) break;
        if (s.paused) {
          if (running.size) {
            await Promise.race(running);
            continue;
          }
          break;
        }
        let denied = false;
        for (const [n, a] of entries(this.plan.nodes)) {
          if (running.size >= this.parallel) break;
          if (!ready(this.#s, a, n)) continue;
          const d = this.#providers[n];
          const busy = entries(this.#s.units).filter(
            ([k, u]) => u.busy && this.#providers[k] === d,
          ).length;
          if (busy >= (d.capacity ?? this.parallel)) continue;
          if (
            this.#s.steps >= this.plan.maxSteps ||
            (this.plan.budget !== null &&
              this.#s.spent + this.#s.reserved + (d.reserve ?? 0) >
                this.plan.budget)
          ) {
            denied = true;
            continue;
          }
          const key = this.#claim(n);
          const job = this.#execute(n, key);
          running.add(job);
          job.then(
            () => running.delete(job),
            () => {},
          );
        }
        if (running.size) {
          await Promise.race(running);
          continue;
        }
        this.#tx((next) => {
          const pending = entries(this.plan.nodes).some(
            ([k, a]) =>
              (!eventful(a) && !next.units[k].done) ||
              next.units[k].queue.length,
          );
          next.missing = entries(this.plan.outputs)
            .filter(([p, t]) => fixed(t) && !own(next.outputs, p))
            .map(([p]) => p);
          for (const [name, a] of entries(this.plan.nodes)) {
            if (eventful(a))
              for (const [p, t] of entries(a.outputs)) {
                const k = name + "." + p;
                if (fixed(t) && !own(next.published ?? {}, k))
                  next.missing.push(k);
              }
          }
          const streams = values(this.plan.inputs).some((t) => !fixed(t));
          const state = denied
            ? "failed"
            : pending || next.missing.length
              ? next.closed
                ? "blocked"
                : "waiting"
              : streams && !next.closed
                ? "waiting"
                : "done";
          if (denied) record(next, "error", { error: "step or budget limit" });
          finish(next, this.id, state);
        });
        break;
      }
    } finally {
      await Promise.allSettled([...running]);
    }
    return this.snapshot();
  }
  drain() {
    if (!this.#drain)
      this.#drain = this.#loop().finally(() => {
        this.#drain = null;
      });
    return this.#drain;
  }
}
