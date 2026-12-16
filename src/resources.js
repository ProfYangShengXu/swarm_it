import { check, digest, json } from "./graph.js";
// Trusted host owns these handles. Never export the authority to an Actor.
export class Artifacts {
  #contents = new Map();
  #grants = new Map();
  put(tenant, region, data) {
    const body = json(data),
      key = digest([tenant, region, body]);
    this.#contents.set(key, { tenant, region, body });
    return key;
  }
  grant(key, { tenant, region, subject }) {
    const x = this.#contents.get(key);
    check(
      x && x.tenant === tenant && x.region === region && subject,
      "access denied",
    );
    const token = Symbol();
    this.#grants.set(token, key);
    return {
      read: () => {
        check(this.#grants.has(token), "revoked");
        return structuredClone(x.body);
      },
      revoke: () => this.#grants.delete(token),
    };
  }
}
// Identity supplied by trusted bindings, never by the vote body.
export function independent(principals, author) {
  return ({ message, state, config }) => {
    const signer = Object.hasOwn(principals, message.from)
      ? principals[message.from]
      : null;
    check(
      typeof signer === "string" && signer.length > 0 && signer !== author,
      "invalid reviewer",
    );
    const votes = state ?? [];
    if (
      votes.some((v) => v.signer === signer) ||
      message.data.version !== config.version
    )
      return { state: votes };
    votes.push({ signer, pass: message.data.pass === true });
    return {
      state: votes,
      emit:
        votes.length === config.count
          ? [["result", votes.every((v) => v.pass)]]
          : [],
    };
  };
}
