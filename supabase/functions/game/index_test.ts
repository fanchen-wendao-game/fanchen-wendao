import test from "node:test";
import assert from "node:assert/strict";
import { createEdgeHandler } from "./index.ts";

test("pending mirror recovery completes after a partial mirror write failure", async () => {
  let snapshot = null;
  let failAccountsOnce = true;
  const mirrors = new Map();

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;

    if (table === "game_state" && method === "GET") {
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
    }

    if (table === "game_state" && method === "POST") {
      snapshot = payload[0];
      return new Response(JSON.stringify([snapshot]), { status: 201 });
    }

    if (table === "game_state" && method === "PATCH") {
      if (!snapshot) return new Response("[]", { status: 200 });
      const params = new URLSearchParams(url.search);
      const expectedVersion = Number(params.get("state->>_version")?.replace("eq.", ""));
      const expectedTick = Number(params.get("world_tick")?.replace("eq.", ""));
      const wantsPending = params.get("state->>_mirror_pending") === "eq.true";
      if (snapshot.world_tick !== expectedTick || snapshot.state._version !== expectedVersion ||
          (wantsPending && snapshot.state._mirror_pending !== true)) {
        return new Response("[]", { status: 200 });
      }
      snapshot = { ...snapshot, state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }

    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST") {
      if (table === "accounts" && failAccountsOnce) {
        failAccountsOnce = false;
        return new Response("injected mirror failure", { status: 503 });
      }
      mirrors.set(table, payload || []);
      return new Response("", { status: 201 });
    }

    return new Response(JSON.stringify({ error: `unexpected mock request: ${method} ${url.pathname}` }), { status: 500 });
  };

  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl,
    rateLimit: { generalPerMinute: 100, authPerMinute: 100 },
  });

  const request = {
    method: "POST",
    pathname: "/register",
    headers: { "x-forwarded-for": "127.0.0.1" },
    body: { username: "mirror-recovery-test", password: "test-password-123" },
  };

  const first = await handler(request);
  assert.equal(first.status, 500, "first request should surface injected mirror failure");
  assert.equal(snapshot?.state?._mirror_pending, true, "snapshot must retain pending marker");

  const retry = await handler(request);
  assert.equal(retry.status, 409, "retry should recover mirrors then reject duplicate registration");
  assert.equal(snapshot?.state?._mirror_pending, undefined, "pending marker should be cleared");

  const accounts = mirrors.get("accounts") || [];
  assert.equal(accounts.length, 1, "account mirror should be written once");
  assert.equal(accounts[0].username_key, "mirror-recovery-test");
});

test("concurrent first writes serialize through snapshot CAS without losing either account", async () => {
  let snapshot = null;
  let initialReads = 0;
  let releaseInitialReads;
  const initialReadGate = new Promise(resolve => { releaseInitialReads = resolve; });
  const mirrors = new Map();

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;

    if (table === "game_state" && method === "GET") {
      if (!snapshot && initialReads < 2) {
        initialReads += 1;
        if (initialReads === 2) releaseInitialReads();
        await initialReadGate;
      }
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
    }
    if (table === "game_state" && method === "POST") {
      if (snapshot) return new Response("duplicate key", { status: 409 });
      snapshot = payload[0];
      return new Response(JSON.stringify([snapshot]), { status: 201 });
    }
    if (table === "game_state" && method === "PATCH") {
      if (!snapshot) return new Response("[]", { status: 200 });
      const params = new URLSearchParams(url.search);
      const version = Number(params.get("state->>_version")?.replace("eq.", ""));
      const tick = Number(params.get("world_tick")?.replace("eq.", ""));
      const pending = params.get("state->>_mirror_pending") === "eq.true";
      if (snapshot.world_tick !== tick || snapshot.state._version !== version ||
          (pending && snapshot.state._mirror_pending !== true)) return new Response("[]", { status: 200 });
      snapshot = { ...snapshot, state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST") {
      const rows = mirrors.get(table) || [];
      const key = table === "accounts" ? "username_key" : table === "characters" ? "id" : table === "world_state" ? "id" : "item_name";
      for (const row of payload || []) {
        const idx = rows.findIndex(existing => existing[key] === row[key]);
        if (idx >= 0) rows[idx] = row; else rows.push(row);
      }
      mirrors.set(table, rows);
      return new Response("", { status: 201 });
    }
    return new Response("unexpected mock request", { status: 500 });
  };

  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl,
    rateLimit: { generalPerMinute: 100, authPerMinute: 100 },
  });

  const register = username => handler({
    method: "POST", pathname: "/register", headers: { "x-forwarded-for": "127.0.0.1" },
    body: { username, password: "test-password-123" },
  });
  const results = await Promise.all([register("parallel-alpha"), register("parallel-beta")]);
  assert.deepEqual(results.map(x => x.status).sort(), [201, 201], "both concurrent registrations should succeed");
  const accounts = mirrors.get("accounts") || [];
  assert.deepEqual(accounts.map(x => x.username_key).sort(), ["parallel-alpha", "parallel-beta"]);
  assert.equal(snapshot?.state?._mirror_pending, undefined, "all mirror writes must be finalized");
});

test("unrecovered pending mirrors block subsequent game mutations", async () => {
  let snapshot = null;
  let accountMirrorAttempts = 0;
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;

    if (table === "game_state" && method === "GET")
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
    if (table === "game_state" && method === "POST") {
      snapshot = payload[0];
      return new Response(JSON.stringify([snapshot]), { status: 201 });
    }
    if (table === "game_state" && method === "PATCH") {
      if (!snapshot) return new Response("[]", { status: 200 });
      const params = new URLSearchParams(url.search);
      const version = Number(params.get("state->>_version")?.replace("eq.", ""));
      const tick = Number(params.get("world_tick")?.replace("eq.", ""));
      const pending = params.get("state->>_mirror_pending") === "eq.true";
      if (snapshot.world_tick !== tick || snapshot.state._version !== version ||
          (pending && snapshot.state._mirror_pending !== true))
        return new Response("[]", { status: 200 });
      snapshot = { ...snapshot, state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST") {
      if (table === "accounts") {
        accountMirrorAttempts += 1;
        return new Response("persistent injected account mirror failure", { status: 503 });
      }
      return new Response("", { status: 201 });
    }
    return new Response("unexpected mock request", { status: 500 });
  };

  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl,
    rateLimit: { generalPerMinute: 100, authPerMinute: 100 },
  });
  const request = username => handler({
    method: "POST", pathname: "/register", headers: { "x-forwarded-for": "127.0.0.1" },
    body: { username, password: "test-password-123" },
  });

  const first = await request("pending-owner");
  assert.equal(first.status, 500);
  assert.equal(snapshot?.state?._mirror_pending, true);
  assert.ok(snapshot?.state?.accounts?.["pending-owner"], "first account must exist in committed snapshot");

  const blocked = await request("must-not-be-created");
  assert.equal(blocked.status, 500, "failed recovery must stop the next mutation");
  assert.equal(snapshot?.state?._mirror_pending, true, "pending marker must remain until mirrors recover");
  assert.ok(!snapshot?.state?.accounts?.["must-not-be-created"], "blocked request must not mutate game state");
  assert.equal(accountMirrorAttempts, 2, "each request should attempt recovery before game logic");
});
