import { createEdgeHandler } from "./index.ts";

Deno.test("pending mirror recovery completes after a partial mirror write failure", async () => {
  let snapshot = null;
  let failAccountsOnce = true;
  const mirrors = new Map<string, unknown[]>();

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop()!;
    const method = init?.method || "GET";
    const payload = init?.body ? JSON.parse(String(init.body)) : null;

    if (table === "game_state" && method === "GET") {
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
    }

    if (table === "game_state" && method === "POST") {
      snapshot = payload[0];
      return new Response(JSON.stringify([snapshot]), { status: 201 });
    }

    if (table === "game_state" && method === "PATCH") {
      if (!snapshot) return new Response("[]", { status: 200 });
      const query = url.search;
      const expectedVersion = Number(new URLSearchParams(query).get("state->>_version")?.replace("eq.", ""));
      const expectedTick = Number(new URLSearchParams(query).get("world_tick")?.replace("eq.", ""));
      const wantsPending = query.includes("state->>_mirror_pending=eq.true");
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
  if (first.status !== 500) throw new Error(`expected injected failure 500, got ${first.status}`);
  if (snapshot?.state?._mirror_pending !== true) throw new Error("snapshot must retain pending marker after mirror failure");

  const retry = await handler(request);
  if (retry.status !== 409) throw new Error(`expected duplicate registration 409 after recovery, got ${retry.status}`);
  if (snapshot?.state?._mirror_pending !== undefined) throw new Error("pending marker was not cleared after recovery");

  const accounts = mirrors.get("accounts") || [];
  if (accounts.length !== 1 || (accounts[0] as { username_key?: string }).username_key !== "mirror-recovery-test") {
    throw new Error("account mirror was not recovered exactly once");
  }
});
