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
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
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
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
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
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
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

test("same childhood requestId replays a safe snapshot without repeating relationship changes", async () => {
  let snapshot = null;
  const mirrors = new Map();
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;
    if (table === "game_state" && method === "GET")
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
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
          (pending && snapshot.state._mirror_pending !== true))
        return new Response("[]", { status: 200 });
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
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
    fetchImpl, rateLimit: { generalPerMinute: 1000, authPerMinute: 1000 },
  });
  const call = async (method, pathname, body = {}, token = null) => handler({
    method, pathname,
    headers: { "x-forwarded-for": "127.0.0.1", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body,
  });
  const registered = await call("POST", "/register", { username: "childhood-idem-test", password: "test-password-123" });
  assert.equal(registered.status, 201);
  const login = await call("POST", "/login", { username: "childhood-idem-test", password: "test-password-123" });
  assert.equal(login.status, 200);
  const token = login.body.token;
  const createBody = { name: "童年幂等测试", origin: "origin_mountain_orphan", requestId: "same-character-create" };
  const created = await call("POST", "/character", createBody, token);
  assert.equal(created.status, 201);
  const characterId = created.body.character.id;
  const characterCountAfterCreate = Object.values(snapshot.state.characters).filter(c => c.account === "childhood-idem-test").length;
  const createReplay = await call("POST", "/character", createBody, token);
  assert.equal(createReplay.status, 200);
  assert.equal(createReplay.body.duplicate, true);
  assert.equal(createReplay.body.character.id, characterId);
  assert.equal(Object.values(snapshot.state.characters).filter(c => c.account === "childhood-idem-test").length,
    characterCountAfterCreate, "retrying character creation must not create a second character");

  const first = await call("POST", "/childhood", { characterId, option: 0, requestId: "same-childhood-choice" }, token);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const afterFirst = structuredClone(snapshot.state.characters[characterId]);
  const replay = await call("POST", "/childhood", { characterId, option: 0, requestId: "same-childhood-choice" }, token);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
  assert.deepEqual(snapshot.state.characters[characterId], afterFirst, "replay must not apply relationship or trait changes twice");

  for (let step = 1; step < 3; step++) {
    const next = await call("POST", "/childhood", { characterId, option: 0, requestId: `next-childhood-${step}` }, token);
    assert.equal(next.status, 200, JSON.stringify(next.body));
  }
  assert.equal(snapshot.state.characters[characterId].stage, "formal");

  // 统一 HTTP 幂等层：旅行重复提交必须回放首次结果，不得重复推进世界时间/角色时间。
  const travelBody = { characterId, to: "顾氏旧宅", requestId: "same-travel-request" };
  const travelFirst = await call("POST", "/travel", travelBody, token);
  assert.equal(travelFirst.status, 200, JSON.stringify(travelFirst.body));
  const afterTravel = structuredClone(snapshot.state.characters[characterId]);
  const tickAfterTravel = snapshot.world_tick;
  const travelReplay = await call("POST", "/travel", travelBody, token);
  assert.equal(travelReplay.status, 200);
  assert.equal(travelReplay.body.duplicate, true);
  assert.equal(snapshot.world_tick, tickAfterTravel, "replayed travel must not advance world time twice");
  assert.equal(snapshot.state.characters[characterId].location, afterTravel.location);
  assert.equal(snapshot.state.characters[characterId].personalTick, afterTravel.personalTick);

  // 跨账号不得借用他人的 characterId/requestId 命中幂等缓存。
  const otherRegistered = await call("POST", "/register", {
    username: "travel-other-account", password: "test-password-123"
  });
  assert.equal(otherRegistered.status, 201, JSON.stringify(otherRegistered.body));
  const otherLogin = await call("POST", "/login", {
    username: "travel-other-account", password: "test-password-123"
  });
  assert.equal(otherLogin.status, 200, JSON.stringify(otherLogin.body));
  const crossAccountReplay = await call("POST", "/travel", travelBody, otherLogin.body.token);
  assert.equal(crossAccountReplay.status, 403, "another account must not replay a character's cached operation");
  assert.notEqual(crossAccountReplay.body?.duplicate, true);
  assert.equal(snapshot.state.characters[characterId].location, afterTravel.location);
  assert.equal(snapshot.state.characters[characterId].personalTick, afterTravel.personalTick);

  // 账号级角色创建缓存必须隔离：另一个账号复用相同requestId不能拿到前一账号的角色。
  const otherCharacter = await call("POST", "/character", {
    name: "另一账号角色", origin: "origin_mountain_orphan", requestId: "same-character-create"
  }, otherLogin.body.token);
  assert.equal(otherCharacter.status, 201, JSON.stringify(otherCharacter.body));
  assert.notEqual(otherCharacter.body.character.id, characterId);

  // 宗门任务重复提交：贡献与个人时间只能结算一次。
  const cState = snapshot.state.characters[characterId];
  cState.sect.member = true;
  cState.sect.rank = "外门弟子";
  cState.location = "栖霞门外院";
  const sectBody = { characterId, op: "task", taskId: "sweep", requestId: "same-sect-task" };
  const sectFirst = await call("POST", "/sect", sectBody, token);
  assert.equal(sectFirst.status, 200, JSON.stringify(sectFirst.body));
  const sectContribution = snapshot.state.characters[characterId].sect.contribution;
  const sectTick = snapshot.state.characters[characterId].personalTick;
  const sectReplay = await call("POST", "/sect", sectBody, token);
  assert.equal(sectReplay.status, 200);
  assert.equal(sectReplay.body.duplicate, true);
  assert.equal(snapshot.state.characters[characterId].sect.contribution, sectContribution);
  assert.equal(snapshot.state.characters[characterId].personalTick, sectTick);

  // 寄售上架与NPC回收重复提交不能重复扣库存或发铜钱。
  snapshot.state.characters[characterId].inventory["青草"] = 5;
  snapshot.state.characters[characterId].copper = 50000;
  const consignBody = { characterId, op: "consign", item: "青草", qty: 2, price: 8, requestId: "same-consign" };
  const consignFirst = await call("POST", "/market", consignBody, token);
  assert.equal(consignFirst.status, 200, JSON.stringify(consignFirst.body));
  const consignmentId = consignFirst.body.consignment.id;
  const grassAfterConsign = snapshot.state.characters[characterId].inventory["青草"];
  const consignCount = snapshot.state.world.consignments.filter(x => x.characterId === characterId).length;
  const consignReplay = await call("POST", "/market", consignBody, token);
  assert.equal(consignReplay.status, 200);
  assert.equal(consignReplay.body.duplicate, true);
  assert.equal(snapshot.state.characters[characterId].inventory["青草"], grassAfterConsign);
  assert.equal(snapshot.state.world.consignments.filter(x => x.characterId === characterId).length, consignCount);

  const recycleBody = { characterId, op: "recycle", consignmentId, requestId: "same-recycle" };
  const recycleFirst = await call("POST", "/market", recycleBody, token);
  assert.equal(recycleFirst.status, 200, JSON.stringify(recycleFirst.body));
  const copperAfterRecycle = snapshot.state.characters[characterId].copper;
  const recycleReplay = await call("POST", "/market", recycleBody, token);
  assert.equal(recycleReplay.status, 200);
  assert.equal(recycleReplay.body.duplicate, true);
  assert.equal(snapshot.state.characters[characterId].copper, copperAfterRecycle);

  // 拍卖出价重复提交不能重复写竞价记录或改变最高价。
  const auctionList = await call("POST", "/auction", { characterId, op: "list" }, token);
  assert.equal(auctionList.status, 200, JSON.stringify(auctionList.body));
  const availableLot = auctionList.body.lots.find(x => !x.ended);
  assert.ok(availableLot, "test requires an active auction lot");
  const bidBody = { characterId, op: "bid", lotId: availableLot.lotId,
    amount: availableLot.currentPrice + 100, requestId: "same-auction-bid" };
  const bidFirst = await call("POST", "/auction", bidBody, token);
  assert.equal(bidFirst.status, 200, JSON.stringify(bidFirst.body));
  const bidState = structuredClone(snapshot.state.world.auction.lots[availableLot.lotId]);
  const bidReplay = await call("POST", "/auction", bidBody, token);
  assert.equal(bidReplay.status, 200);
  assert.equal(bidReplay.body.duplicate, true);
  assert.deepEqual(snapshot.state.world.auction.lots[availableLot.lotId], bidState,
    "auction replay must not append bids or rerun NPC counter-bid");

  // 存档与恢复也是有副作用的写操作：重复请求不得重复创建存档/恢复前备份。
  const saveBody = { characterId, name: "幂等测试存档", requestId: "same-save-request" };
  const saveFirst = await call("POST", "/save", saveBody, token);
  assert.equal(saveFirst.status, 201, JSON.stringify(saveFirst.body));
  const savesAfterFirst = snapshot.state.characters[characterId].saves.length;
  const saveReplay = await call("POST", "/save", saveBody, token);
  assert.equal(saveReplay.status, 200);
  assert.equal(saveReplay.body.duplicate, true);
  assert.equal(snapshot.state.characters[characterId].saves.length, savesAfterFirst);

  const restoreBody = { characterId, saveId: saveFirst.body.save.id, requestId: "same-restore-request" };
  const restoreFirst = await call("POST", "/restore", restoreBody, token);
  assert.equal(restoreFirst.status, 200, JSON.stringify(restoreFirst.body));
  const savesAfterRestore = snapshot.state.characters[characterId].saves.length;
  const restoreReplay = await call("POST", "/restore", restoreBody, token);
  assert.equal(restoreReplay.status, 200);
  assert.equal(restoreReplay.body.duplicate, true);
  assert.equal(snapshot.state.characters[characterId].saves.length, savesAfterRestore);
});


test("nine-realm progression enforces breakthrough gates and round-safe tribulation completion", async () => {
  let snapshot = null;
  const mirrors = new Map();
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;
    if (table === "game_state" && method === "GET")
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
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
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST") {
      mirrors.set(table, payload || []);
      return new Response("", { status: 201 });
    }
    return new Response("unexpected mock request", { status: 500 });
  };
  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl, rateLimit: { generalPerMinute: 1000, authPerMinute: 1000 },
  });
  const call = (method, pathname, body = {}, token = null) => handler({
    method, pathname,
    headers: { "x-forwarded-for": "127.0.0.1", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body,
  });
  const registered = await call("POST", "/register", { username: "realm-flow-test", password: "test-password-123" });
  assert.equal(registered.status, 201);
  const login = await call("POST", "/login", { username: "realm-flow-test", password: "test-password-123" });
  assert.equal(login.status, 200);
  const token = login.body.token;
  const created = await call("POST", "/character", {
    name: "九境验收角色", origin: "origin_mountain_orphan", requestId: "realm-character"
  }, token);
  assert.equal(created.status, 201);
  const id = created.body.character.id;
  for (let step = 0; step < 3; step++) {
    const choice = await call("POST", "/childhood", { characterId: id, option: 0, requestId: `realm-childhood-${step}` }, token);
    assert.equal(choice.status, 200, JSON.stringify(choice.body));
  }
  const c = snapshot.state.characters[id];

  // 引灵→聚元必须接近400修为；门槛不足不能消耗时间/灵石。
  c.unlockedRealm = 1;
  c.cultivation = 300;
  c.spiritStones = 10;
  const beforeTick = c.personalTick;
  const tooEarly = await call("POST", "/breakthrough", { characterId: id, spiritStones: 2 }, token);
  assert.equal(tooEarly.status, 400);
  assert.equal(c.spiritStones, 10);
  assert.equal(c.personalTick, beforeTick);

  // 开府为第三境，必须通过正式渡劫；预览应明示15道与风险参数。
  c.unlockedRealm = 2;
  c.cultivation = 1200;
  const preview = await call("POST", "/tribulation", { characterId: id, op: "preview" }, token);
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.risk.targetRealm, "开府");
  assert.equal(preview.body.risk.total, 15);
  assert.equal(preview.body.risk.fallRate, 0);
  const started = await call("POST", "/tribulation", { characterId: id, op: "start" }, token);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.ok(started.body.intensityPct >= 75 && started.body.intensityPct <= 125);

  const wrongRound = await call("POST", "/tribulation", {
    characterId: id, op: "respond", respond: "shoushi", round: 2
  }, token);
  assert.equal(wrongRound.status, 409, "out-of-order lightning response must be rejected");
  assert.equal(snapshot.state.characters[id].tribulation.round, 0);

  // 将验收角色置于最后一道前的安全测试状态，验证成功结算会解锁境界并清理劫状态。
  const active = snapshot.state.characters[id].tribulation;
  active.round = active.total - 1;
  active.hp = active.maxHp * 100;
  const finalStrike = await call("POST", "/tribulation", {
    characterId: id, op: "respond", respond: "shoushi", round: active.total
  }, token);
  assert.equal(finalStrike.status, 200, JSON.stringify(finalStrike.body));
  assert.equal(finalStrike.body.done, true);
  assert.equal(finalStrike.body.success, true);
  assert.equal(finalStrike.body.character.unlockedRealm, 3);
  assert.equal(snapshot.state.characters[id].tribulation, null);

  // 化相属于高危境界：未显式确认不得开始；风险预览与start校验一致。
  const highRiskCharacter = snapshot.state.characters[id];
  highRiskCharacter.unlockedRealm = 4;
  highRiskCharacter.cultivation = 7000;
  const highRiskPreview = await call("POST", "/tribulation", { characterId: id, op: "preview" }, token);
  assert.equal(highRiskPreview.status, 200);
  assert.equal(highRiskPreview.body.risk.targetRealm, "化相");
  assert.equal(highRiskPreview.body.risk.highRisk, true);
  assert.equal(highRiskPreview.body.risk.confirmRequired, true);
  const unconfirmed = await call("POST", "/tribulation", { characterId: id, op: "start" }, token);
  assert.equal(unconfirmed.status, 400);
  assert.equal(snapshot.state.characters[id].tribulation, null);
  const confirmed = await call("POST", "/tribulation", {
    characterId: id, op: "start", confirm: true
  }, token);
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.tribulation.targetRealm, "化相");
});


test("grid battle validates turn order, replays actions once, and isolates character ownership", async () => {
  let snapshot = null;
  const mirrors = new Map();
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;
    if (table === "game_state" && method === "GET")
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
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
      const pending = params.get("state->>mirror_pending") === "eq.true" ||
        params.get("state->>_mirror_pending") === "eq.true";
      if (snapshot.world_tick !== tick || snapshot.state._version !== version ||
          (pending && snapshot.state._mirror_pending !== true)) return new Response("[]", { status: 200 });
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST") {
      mirrors.set(table, payload || []);
      return new Response("", { status: 201 });
    }
    return new Response("unexpected mock request", { status: 500 });
  };
  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl, rateLimit: { generalPerMinute: 1000, authPerMinute: 1000 },
  });
  const call = (method, pathname, body = {}, token = null) => handler({
    method, pathname,
    headers: { "x-forwarded-for": "127.0.0.1", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body,
  });
  const reg = await call("POST", "/register", { username: "battle-flow-test", password: "test-password-123" });
  assert.equal(reg.status, 201);
  const login = await call("POST", "/login", { username: "battle-flow-test", password: "test-password-123" });
  assert.equal(login.status, 200);
  const token = login.body.token;
  const created = await call("POST", "/character", {
    name: "战斗验收角色", origin: "origin_mountain_orphan", requestId: "battle-character"
  }, token);
  assert.equal(created.status, 201);
  const id = created.body.character.id;
  for (let step = 0; step < 3; step++) {
    const choice = await call("POST", "/childhood", { characterId: id, option: 0, requestId: `battle-childhood-${step}` }, token);
    assert.equal(choice.status, 200, JSON.stringify(choice.body));
  }
  const c = snapshot.state.characters[id];
  c.location = "石溪村";
  c.unlockedRealm = 1;
  c.cultivation = 100;
  c.injuredUntil = 0;

  const startBody = { characterId: id, op: "start", tier: "normal", requestId: "battle-start-once" };
  const started = await call("POST", "/battle", startBody, token);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.ok(started.body.battle);
  const startedReplay = await call("POST", "/battle", startBody, token);
  assert.equal(startedReplay.status, 200);
  assert.equal(startedReplay.body.duplicate, true);
  assert.equal(snapshot.state.characters[id].battle.turn, 1, "replayed start must not create or advance a second battle");

  const battle = snapshot.state.characters[id].battle;
  const initialHp = battle.player.hp;
  const wrongTurn = await call("POST", "/battle", {
    characterId: id, op: "act", action: "defend", turn: 2, requestId: "battle-wrong-turn"
  }, token);
  assert.equal(wrongTurn.status, 409);
  assert.equal(snapshot.state.characters[id].battle.turn, 1, "wrong turn must not consume an exchange");

  const actionBody = {
    characterId: id, op: "act", action: "defend", turn: 1, requestId: "battle-defend-once"
  };
  const actionFirst = await call("POST", "/battle", actionBody, token);
  assert.equal(actionFirst.status, 200, JSON.stringify(actionFirst.body));
  const afterAction = structuredClone(snapshot.state.characters[id].battle);
  const afterTick = snapshot.state.characters[id].personalTick;
  const replay = await call("POST", "/battle", actionBody, token);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
  assert.deepEqual(snapshot.state.characters[id].battle, afterAction,
    "replayed battle action must not execute a second exchange");
  assert.equal(snapshot.state.characters[id].personalTick, afterTick,
    "replayed battle action must not advance personal time twice");
  assert.ok(afterAction.turn === 2 || afterAction.outcome, "one accepted action advances exactly one turn or ends battle");
  assert.ok(snapshot.state.characters[id].battle.player.hp <= initialHp);

  const otherReg = await call("POST", "/register", { username: "battle-other-test", password: "test-password-123" });
  assert.equal(otherReg.status, 201);
  const otherLogin = await call("POST", "/login", { username: "battle-other-test", password: "test-password-123" });
  assert.equal(otherLogin.status, 200);
  const crossAccount = await call("POST", "/battle", actionBody, otherLogin.body.token);
  assert.equal(crossAccount.status, 403, "another account must not inspect or replay a character battle");
  assert.notEqual(crossAccount.body?.duplicate, true);
});

test("monster ecology metadata rejects invalid drop tables and cumulative pity rules", async () => {
  let snapshot = null;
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
      snapshot = { ...snapshot, state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST")
      return new Response("", { status: 201 });
    return new Response("unexpected mock request", { status: 500 });
  };
  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl,
    rateLimit: { generalPerMinute: 100, authPerMinute: 100 },
  });
  const response = await handler({
    method: "GET", pathname: "/ecology/meta",
    headers: { "x-forwarded-for": "127.0.0.1" },
    query: new URLSearchParams(),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.defErrors, [], "all shipped monster drop tables must pass strict independent-roll validation");
  assert.ok(response.body.spawns.length >= 6, "metadata should expose the configured spawn set");
  assert.ok(response.body.spawns.every(spawn => typeof spawn.species_id === "string" && spawn.species_id.length > 0),
    "each spawn must expose its species identity so the 3D client can render the correct population-backed visual");
});

test("3D ecology battle enforces spawn proximity, start replay, and dead-monster lockout", async () => {
  let snapshot = null;
  const mirrors = new Map();
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;
    if (table === "game_state" && method === "GET")
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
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
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST") {
      mirrors.set(table, payload || []);
      return new Response("", { status: 201 });
    }
    return new Response("unexpected mock request", { status: 500 });
  };
  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl, rateLimit: { generalPerMinute: 1000, authPerMinute: 1000 },
  });
  const call = (method, pathname, body = {}, token = null) => handler({
    method, pathname,
    headers: { "x-forwarded-for": "127.0.0.1", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body,
  });
  const reg = await call("POST", "/register", { username: "battle3d-flow-test", password: "test-password-123" });
  assert.equal(reg.status, 201);
  const login = await call("POST", "/login", { username: "battle3d-flow-test", password: "test-password-123" });
  assert.equal(login.status, 200);
  const token = login.body.token;
  const created = await call("POST", "/character", {
    name: "3D妖兽验收角色", origin: "origin_mountain_orphan", requestId: "battle3d-character"
  }, token);
  assert.equal(created.status, 201);
  const id = created.body.character.id;
  for (let step = 0; step < 3; step++) {
    const choice = await call("POST", "/childhood", {
      characterId: id, option: 0, requestId: `battle3d-childhood-${step}`
    }, token);
    assert.equal(choice.status, 200, JSON.stringify(choice.body));
  }
  const c = snapshot.state.characters[id];
  c.unlockedRealm = 1;
  c.cultivation = 100;
  c.injuredUntil = 0;
  const monsterId = "mon_xilin_creek_n";
  const spawn = { characterId: id, op: "start", monster_id: monsterId, place_id: "site_shixi",
    x: -43, z: -36, requestId: "battle3d-start-once" };
  const tooFar = await call("POST", "/battle3d", { ...spawn, x: 0, z: 0 }, token);
  assert.equal(tooFar.status, 400, "starting from far outside the monster detection range must be rejected");
  assert.equal(snapshot.state.characters[id].ecology?.battle3d || null, null);

  const started = await call("POST", "/battle3d", spawn, token);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.battle3d.state, "fighting");
  const replay = await call("POST", "/battle3d", spawn, token);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
  assert.equal(snapshot.state.characters[id].ecology.battle3d.exchange, 1,
    "replaying the same start request must not create another exchange");

  const character = snapshot.state.characters[id];
  const monster = character.ecology.monsters[monsterId];
  const battle = character.ecology.battle3d;
  // 将本测试中的战斗位置放到阿禾身边，验证目击事实只写入实际在场 NPC 的记忆。
  monster.x = -20; monster.z = 16;
  // 以服务端状态构造确定性击杀条件：伤害远高于剩余生命，防御足以承受一次未命中后的反击。
  monster.hp = 1;
  monster.maxHp = 1; // Keep HP ratio at 100% on a missed hit so the independent flee roll cannot end this victory fixture.
  battle.player_atk = 100000;
  battle.player_def = 100000;
  battle.player_hp = 100000;
  battle.player_max_hp = 100000;
  const beforeInventory = { ...character.inventory };
  let victory = null;
  for (let attempt = 0; attempt < 12 && !victory; attempt++) {
    snapshot.state.characters[id].ecology.battle3d.last_action_ms = 0;
    const acted = await call("POST", "/battle3d", {
      characterId: id, op: "act", action: "attack", place_id: "site_shixi",
      x: -20, z: 16, requestId: `battle3d-victory-${attempt}`
    }, token);
    assert.equal(acted.status, 200, JSON.stringify(acted.body));
    if (acted.body.done) victory = acted.body;
  }
  assert.ok(victory, "a high-damage attack must eventually resolve the battle within independent hit rolls");
  assert.equal(victory.outcome, "victory");
  const settledCharacter = snapshot.state.characters[id];
  const settledMonster = settledCharacter.ecology.monsters[monsterId];
  assert.equal(settledCharacter.ecology.battle3d, null, "victory must close the active battle");
  assert.equal(settledMonster.current_state, "dead");
  assert.equal(settledMonster.hp, 0);
  assert.equal(settledMonster.defeated_count, 1, "one victory increments defeated count exactly once");
  const sharedPopulation = snapshot.state.world.ecologyPopulation;
  assert.equal(sharedPopulation.species[settledMonster.species_id].hunted, 1,
    "a settled player kill must register hunting pressure in the shared wildlife population");
  assert.ok(sharedPopulation.events.some(event => event.type === "hunted" &&
    event.species_id === settledMonster.species_id), "hunting pressure must be recorded as a world ecology event");
  const spawnBinding = snapshot.state.world.ecologySpawnBindings?.[monsterId];
  const killedIndividual = (snapshot.state.world.ecologyIndividuals?.bySpecies?.[settledMonster.species_id]||[])
    .find(item=>item.id===sharedPopulation.events.find(event=>event.type==="hunted"&&event.species_id===settledMonster.species_id)?.individual_id);
  assert.ok(killedIndividual && killedIndividual.alive===false && killedIndividual.death_reason==="player_hunt",
    "victory must kill the exact globally shared wildlife individual, not just decrement an aggregate");
  assert.equal(spawnBinding, null, "a defeated spawn must release its shared individual binding");
  const carcasses = snapshot.state.world.ecologyCarcasses||[];
  assert.ok(carcasses.some(corpse=>corpse.individual_id===killedIndividual.id&&corpse.state==="fresh"),
    "a hunted individual must leave a persistent fresh carcass at its actual position");
  const populationAfterKill = sharedPopulation.species[settledMonster.species_id];
  assert.equal(Object.values(populationAfterKill.habitatCounts).reduce((sum,n)=>sum+n,0),populationAfterKill.count,
    "shared habitat counts must remain aligned with the species population after hunting");
  assert.ok(Number.isFinite(populationAfterKill.count) && populationAfterKill.count>=0);
  assert.ok(settledMonster.respawn_at_tick > snapshot.world_tick, "victory schedules a future respawn");
  assert.ok(Array.isArray(victory.drops) && victory.drops.length > 0);
  assert.equal(victory.drops.every(d => d.independent_roll === true), true);
  assert.equal(settledCharacter.ecology.dropLog.length, victory.drops.length);
  for (const drop of victory.drops) {
    const expected = (beforeInventory[drop.item_id] || 0) + (drop.got ? drop.qty : 0);
    assert.equal(settledCharacter.inventory[drop.item_id] || 0, expected,
      `inventory must match independent drop result for ${drop.item_id}`);
  }
  assert.ok(settledCharacter.story.eventLedger.some(e => e.event_id === "beast_battle" && e.outcome === "victory"));
  assert.ok(victory.witnesses.includes("person_a_he"), "NPC within 25m must be returned as a witness");
  const witnessFact = settledCharacter.story.facts.find(f => f.fact_id.includes("_victory_"));
  assert.ok(witnessFact, "the battle fact must be recorded");
  assert.ok(settledCharacter.story.npcKnowledge.person_a_he?.includes(witnessFact.fact_id),
    "only the witnessing NPC must gain knowledge of the battle fact");
  const topicsAfterWitness = await call("POST", "/dialogue", {
    characterId: id, npc: "person_a_he", op: "topics"
  }, token);
  assert.equal(topicsAfterWitness.status, 200, JSON.stringify(topicsAfterWitness.body));
  assert.equal(topicsAfterWitness.body.topics.find(topic => topic.id === "memory")?.available, true,
    "a witnessed battle must unlock the NPC memory topic for this character");
  const locked = await call("POST", "/battle3d", {
    characterId: id, op: "start", monster_id: monsterId, place_id: "site_shixi",
    x: -43, z: -36, requestId: "battle3d-dead-retry"
  }, token);
  assert.equal(locked.status, 400);
  assert.match(locked.body.error, /死亡|离开/);

  // 推进到服务端记录的刷新时刻，验证尸体不会提前消失，且到期后只在栖息地恢复。
  const respawnTick = settledMonster.respawn_at_tick;
  snapshot.world_tick = respawnTick;
  snapshot.state.world.tick = respawnTick;
  const ecology = await call("POST", "/ecology/tick", {
    characterId: id, place_id: "site_shixi", x: -20, z: 16, dt: 1
  }, token);
  assert.equal(ecology.status, 200, JSON.stringify(ecology.body));
  const respawned = snapshot.state.characters[id].ecology.monsters[monsterId];
  assert.ok(ecology.body.events.some(event => event.type === "respawn" && event.monster_id === monsterId),
    "the ecology tick must publish a respawn event");
  assert.equal(respawned.current_state, "roam");
  assert.equal(respawned.hp, respawned.maxHp);
  assert.equal(respawned.x, respawned.home_x);
  assert.equal(respawned.z, respawned.home_z);
  assert.equal(respawned.respawn_at_tick, null);
  assert.equal(respawned.defeated_count, 1, "respawn must not erase the defeat history");
  const reboundId=snapshot.state.world.ecologySpawnBindings?.[monsterId];
  assert.ok(reboundId && reboundId!==killedIndividual.id,
    "respawn must bind a different living shared individual instead of reviving the hunted record");
  assert.ok((snapshot.state.world.ecologyIndividuals.bySpecies[settledMonster.species_id]||[])
    .some(item=>item.id===reboundId&&item.alive!==false));

  // 白天巡游回归：各物种按行为档案生成不同半径的栖息地活动点。
  let patrolTick = Math.floor(snapshot.world_tick / 96) * 96 + 50;
  if (patrolTick <= snapshot.world_tick) patrolTick += 96;
  snapshot.world_tick = patrolTick;
  snapshot.state.world.tick = patrolTick;
  for (const m of Object.values(snapshot.state.characters[id].ecology.monsters)) {
    if (m.species_id === "species_yehu") continue; // 夜行物种白天休息，不参与白天巡游断言
    m.current_state = "forage";
    m.waypoint = { x:m.home_x, z:m.home_z }; // 到达觅食点时触发一次物种专属觅食记录
    m.forage_count = 0;
    m.last_forage_tick = null;
    m.last_forage_resource = null;
    m.aggro = false;
    m.x = m.home_x; m.z = m.home_z;
  }
  const foodBefore = structuredClone(snapshot.state.world.ecologyFood);
  assert.ok(foodBefore && foodBefore.food_creek && foodBefore.food_forest,
    "shared world food patches must be initialized before ecology consumes them");
  const patrol = await call("POST", "/ecology/tick", {
    characterId: id, place_id: "site_shixi", x: -20, z: 16, dt: 1
  }, token);
  assert.equal(patrol.status, 200, JSON.stringify(patrol.body));
  const ecologyMonsters = snapshot.state.characters[id].ecology.monsters;
  assert.ok(ecologyMonsters.mon_xilin_creek_n.current_state === "forage" &&
    ecologyMonsters.mon_huimao_forest_e.current_state === "forage" &&
    ecologyMonsters.mon_qingjiao_slope.current_state === "forage",
    "day-active wildlife must enter its species-specific feeding routine before completing a meal");
  assert.equal(ecologyMonsters.mon_yehu_hill.current_state, "rest",
    "nocturnal species must rest during the daytime");
  const forageStarts = patrol.body.events.filter(event => event.type === "forage_start");
  const expectedFood = {
    mon_xilin_creek_n:"溪虾与水草",
    mon_huimao_forest_e:"林下菌果",
    mon_qingjiao_slope:"嫩草与药草",
    mon_heimane_field:"野根茎与落果",
    mon_kuangshi_mine:"岩缝虫类"
  };
  for (const [id, resource] of Object.entries(expectedFood)) {
    const event = forageStarts.find(item => item.monster_id === id);
    assert.ok(event, id + " must start a species-specific feeding activity at its food patch");
    assert.equal(event.resource, resource, id + " must use its species-specific diet");
    assert.equal(event.duration, ({mon_xilin_creek_n:3,mon_huimao_forest_e:4,mon_qingjiao_slope:5,mon_heimane_field:3,mon_kuangshi_mine:6})[id]);
    assert.equal(ecologyMonsters[id].forage_count, 0, "starting a meal must not count as a completed feeding");
    assert.equal(ecologyMonsters[id].last_forage_resource, null);
    assert.ok(ecologyMonsters[id].forage_target_patch_id, "feeding activity must persist its reserved patch");
  }
  for (let step=0;step<6;step++) {
    snapshot.state.characters[id].ecology.lastTickMs = Date.now() - 1100;
    const feedingTick = await call("POST", "/ecology/tick", {
      characterId:id, place_id:"site_shixi", x:-20, z:16
    }, token);
    assert.equal(feedingTick.status, 200, JSON.stringify(feedingTick.body));
  }
  const completedFeedings = snapshot.state.characters[id].ecology.monsters;
  for (const [id, resource] of Object.entries(expectedFood)) {
    const monster = completedFeedings[id];
    assert.equal(monster.forage_count, 1, id + " must consume exactly one unit after its species-specific feeding duration");
    assert.equal(monster.last_forage_resource, resource);
    assert.equal(monster.forage_target_patch_id, null, "completed feeding must release the reserved food patch");
  }
  for (const [patchId, before] of Object.entries(foodBefore)) {
    const after = snapshot.state.world.ecologyFood[patchId];
    if (before.stock !== after.stock) {
      assert.equal(after.stock, before.stock - 1,
        "each completed feeding activity consumes exactly one shared food unit");
    }
  }

  // 玩家靠近会中断进食，未完成的这一餐不能提前消耗共享库存。
  const interruptedDeer = completedFeedings.mon_qingjiao_slope;
  interruptedDeer.current_state = "forage";
  interruptedDeer.x = -54; interruptedDeer.z = 38;
  interruptedDeer.forage_target_patch_id = "food_slope";
  interruptedDeer.target_food_patch_id = "food_slope";
  interruptedDeer.forage_progress = 2;
  interruptedDeer.waypoint = null;
  const slopeStockBeforeInterrupt = snapshot.state.world.ecologyFood.food_slope.stock;
  snapshot.state.characters[id].ecology.lastPlayerPos = { x:-53, z:38 };
  snapshot.state.characters[id].ecology.lastTickMs = Date.now() - 1100;
  const interrupted = await call("POST", "/ecology/tick", {
    characterId:id, place_id:"site_shixi", x:-53, z:38
  }, token);
  assert.equal(interrupted.status,200,JSON.stringify(interrupted.body));
  assert.ok(interrupted.body.events.some(event =>
    event.type === "forage_interrupted" && event.monster_id === "mon_qingjiao_slope"),
    "nearby player presence must interrupt an active feeding activity");
  const interruptedAfter = snapshot.state.characters[id].ecology.monsters.mon_qingjiao_slope;
  assert.equal(interruptedAfter.current_state,"flee");
  assert.equal(interruptedAfter.forage_target_patch_id,null);
  assert.equal(interruptedAfter.forage_progress,0);
  assert.equal(snapshot.state.world.ecologyFood.food_slope.stock,slopeStockBeforeInterrupt,
    "interrupted feeding must not consume the reserved food unit");

  const refreshedEcology = await handler({
    method:"GET", pathname:"/ecology",
    headers:{ "x-forwarded-for":"127.0.0.1", authorization:`Bearer ${token}` },
    query:new URLSearchParams({characterId:id})
  });
  assert.equal(refreshedEcology.status,200,JSON.stringify(refreshedEcology.body));
  for (const patch of refreshedEcology.body.ecology.foodPatches) {
    assert.ok(Number.isFinite(patch.x) && Number.isFinite(patch.z));
    assert.ok(patch.terrain && patch.habitat);
  }
  assert.ok(!forageStarts.some(event => event.monster_id === "mon_yehu_hill"),
    "nocturnal species must not start feeding during daytime rest");
  for (const patch of patrol.body.ecology.foodPatches) {
    assert.ok(Number.isFinite(patch.x) && Number.isFinite(patch.z),
      "every shared food patch must expose its real scene coordinates");
    assert.ok(patch.terrain && patch.habitat,
      "every food patch must describe its terrain and habitat for scene rendering");
  }

  // 两只同物种妖兽同时争夺同一食物点：库存只允许被第一只扣到零，第二只必须改选备用点。
  const creekNorth = snapshot.state.world.ecologyFood.food_creek;
  const creekSouth = snapshot.state.world.ecologyFood.food_creek_south;
  creekNorth.stock = 1;
  creekSouth.stock = 7;
  const competitionMonsters = snapshot.state.characters[id].ecology.monsters;
  const northBeast = competitionMonsters.mon_xilin_creek_n;
  const southBeast = competitionMonsters.mon_xilin_creek_s;
  for (const beast of [northBeast, southBeast]) {
    beast.current_state = "forage";
    beast.x = -43; beast.z = -36;
    beast.waypoint = { x:-43, z:-36 };
    beast.target_food_patch_id = null;
    beast.forage_target_patch_id = null;
    beast.forage_progress = 0;
    beast.food_retry_tick = 0;
    beast.territory_target_id = null;
    beast.territory_cooldown_tick = 10000; // 本用例只测资源竞争，排除同点领地对峙的干扰。
    beast.aggro = false;
  }
  snapshot.state.characters[id].ecology.lastPlayerPos = { x:-20, z:16 };
  for (let step=0;step<7;step++) {
    snapshot.state.characters[id].ecology.lastTickMs = Date.now() - 1100;
    const competition = await call("POST", "/ecology/tick", {
      characterId: id, place_id: "site_shixi", x: -20, z: 16, dt: 1
    }, token);
    assert.equal(competition.status, 200, JSON.stringify(competition.body));
  }
  assert.equal(snapshot.state.world.ecologyFood.food_creek.stock, 0,
    "only one beast may consume the final unit reserved at the contested shared patch");
  const afterCompetition = snapshot.state.characters[id].ecology.monsters;
  assert.equal(afterCompetition.mon_xilin_creek_n.target_food_patch_id, "food_creek_south",
    "the first beast must migrate when its selected patch is depleted");
  assert.equal(afterCompetition.mon_xilin_creek_s.target_food_patch_id, "food_creek_south",
    "the second beast must select the remaining compatible patch instead of over-consuming the depleted one");
  assert.ok(afterCompetition.mon_xilin_creek_n.waypoint &&
    Math.hypot(afterCompetition.mon_xilin_creek_n.waypoint.x + 45,
      afterCompetition.mon_xilin_creek_n.waypoint.z - 46) > 2.1,
    "migration must retain an intermediate grid waypoint rather than jumping directly to the distant south patch");
  assert.ok(Math.abs(afterCompetition.mon_xilin_creek_n.waypoint.x + 34) >= 3.8,
    "the first migration waypoint must remain outside the river's deep-water corridor");
  assert.ok(afterCompetition.mon_xilin_creek_n.food_path.length > 1,
    "migration must persist a multi-step route to the alternate patch");

  // 建筑阻挡验收：林獾从民居附近前往东侧菌果带，不能直线穿过房屋地基。
  const forestBeast = afterCompetition.mon_huimao_forest_e;
  forestBeast.current_state = "forage";
  forestBeast.x = 22; forestBeast.z = -30;
  forestBeast.waypoint = { x:22, z:-30 };
  forestBeast.target_food_patch_id = null;
  forestBeast.food_path = [];
  forestBeast.food_retry_tick = 0;
  forestBeast.aggro = false;
  const obstacleRoute = await call("POST", "/ecology/tick", {
    characterId: id, place_id: "site_shixi", x: -20, z: 16, dt: 1
  }, token);
  assert.equal(obstacleRoute.status, 200, JSON.stringify(obstacleRoute.body));
  const routedForestBeast = snapshot.state.characters[id].ecology.monsters.mon_huimao_forest_e;
  assert.equal(routedForestBeast.target_food_patch_id, "food_forest");
  assert.ok(routedForestBeast.food_path.length > 1,
    "the forest beast must receive a multi-step route around the nearby house");
  assert.ok(!(Math.abs(routedForestBeast.waypoint.x-30) < 5.15 &&
    Math.abs(routedForestBeast.waypoint.z+30) < 4.15),
    "the first route waypoint must not enter the house collider");
  assert.ok(obstacleRoute.body.ecology.monsters.find(m => m.monster_id === "mon_huimao_forest_e")
    .forage_route_remaining > 1, "ecology view must expose that the beast is following a multi-step route");

  // 饮水闭环：口渴后寻找可达岸边水源，抵达后停留饮水，再恢复正常活动。
  const thirstyBeast = routedForestBeast;
  thirstyBeast.current_state = "forage";
  thirstyBeast.x = -43; thirstyBeast.z = -36;
  thirstyBeast.waypoint = null;
  thirstyBeast.hydration = 25;
  thirstyBeast.target_water_id = null;
  thirstyBeast.water_path = [];
  thirstyBeast.drink_progress = 0;
  thirstyBeast.aggro = false;
  const waterSeek = await call("POST", "/ecology/tick", {
    characterId: id, place_id: "site_shixi", x: -20, z: 16, dt: 1
  }, token);
  assert.equal(waterSeek.status, 200, JSON.stringify(waterSeek.body));
  const thirstyAfterSeek = snapshot.state.characters[id].ecology.monsters.mon_huimao_forest_e;
  assert.equal(thirstyAfterSeek.current_state, "seek_water");
  assert.equal(thirstyAfterSeek.target_water_id, "water_creek_n");
  assert.ok(thirstyAfterSeek.water_path.length > 0, "thirsty wildlife must persist a route to water");
  assert.ok(waterSeek.body.ecology.monsters.find(m => m.monster_id === "mon_huimao_forest_e").hydration <= 25);

  // 将测试个体放到岸边，确认饮水过程有持续时间且不会在开始时瞬间回满。
  thirstyAfterSeek.x = -40; thirstyAfterSeek.z = -36;
  thirstyAfterSeek.waypoint = { x:-40, z:-36 };
  thirstyAfterSeek.water_path = [];
  const drinkStart = await call("POST", "/ecology/tick", {
    characterId: id, place_id: "site_shixi", x: -20, z: 16, dt: 1
  }, token);
  assert.equal(drinkStart.status, 200, JSON.stringify(drinkStart.body));
  assert.equal(snapshot.state.characters[id].ecology.monsters.mon_huimao_forest_e.current_state, "drink");
  assert.ok(drinkStart.body.events.some(event => event.type === "drink_start" && event.monster_id === "mon_huimao_forest_e"));
  assert.ok(snapshot.state.characters[id].ecology.monsters.mon_huimao_forest_e.hydration < 100,
    "hydration must not refill instantly at the water's edge");
  for (let i=0;i<3;i++) {
    // 生态dt由服务端时钟计算，不采信客户端dt；推进测试时钟模拟真实经过的1.1秒。
    snapshot.state.characters[id].ecology.lastTickMs = Date.now() - 1100;
    const sip = await call("POST", "/ecology/tick", {
      characterId: id, place_id: "site_shixi", x: -20, z: 16
    }, token);
    assert.equal(sip.status, 200, JSON.stringify(sip.body));
  }
  const drank = snapshot.state.characters[id].ecology.monsters.mon_huimao_forest_e;
  assert.equal(drank.hydration, 100);
  assert.equal(drank.current_state, "forage");
  assert.ok(drank.last_drink_tick !== null);
  assert.equal(drank.target_water_id, null);

  // 历史世界周期按当时天气恢复：雨润溪谷+1，旱风使草坡恢复-1，且库存不会超过上限。
  snapshot.state.world.tick = 552;
  snapshot.world_tick = 552;
  snapshot.state.world.ecologyFood.food_creek.stock = 0;
  snapshot.state.world.ecologyFood.food_creek.lastRegenTick = 528;
  snapshot.state.world.ecologyFood.food_slope.stock = 0;
  snapshot.state.world.ecologyFood.food_slope.lastRegenTick = 528;
  const weatherSystems = await call("GET", "/systems", {}, token);
  assert.equal(weatherSystems.status, 200, JSON.stringify(weatherSystems.body));
  assert.equal(snapshot.state.world.ecologyFood.food_creek.stock, 4,
    "rain at the historical regeneration tick must increase creek food recovery from 3 to 4");
  assert.equal(snapshot.state.world.ecologyFood.food_slope.stock, 4,
    "without dry wind, the slope patch keeps its base regeneration rate");
  const rainEcology = await handler({
    method:"GET", pathname:"/ecology",
    headers:{ "x-forwarded-for":"127.0.0.1", authorization:`Bearer ${token}` },
    query:new URLSearchParams({ characterId:id })
  });
  assert.equal(rainEcology.status, 200, JSON.stringify(rainEcology.body));
  assert.ok(rainEcology.body.ecology.foodWeather.some(event => event.id === "rain_shixi"));
  assert.match(rainEcology.body.ecology.monsters.find(m => m.monster_id === "mon_xilin_creek_n").weather_behavior,
    /溪滩觅食更活跃/, "rain must be reflected in creek-beast behavior and its public ecology view");
  const weatherBeast = snapshot.state.characters[id].ecology.monsters.mon_qingjiao_slope;
  weatherBeast.current_state = "roam"; weatherBeast.hydration = 50;
  weatherBeast.aggro = false; weatherBeast.waypoint = { x:weatherBeast.x, z:weatherBeast.z };
  snapshot.state.characters[id].ecology.lastTickMs = Date.now() - 1100;
  const rainyThirst = await call("POST", "/ecology/tick", {
    characterId:id, place_id:"site_shixi", x:-20, z:16
  }, token);
  assert.equal(rainyThirst.status, 200, JSON.stringify(rainyThirst.body));
  const rainHydrationLoss = 50 - snapshot.state.characters[id].ecology.monsters.mon_qingjiao_slope.hydration;
  assert.ok(rainHydrationLoss > 0 && rainHydrationLoss < 0.16,
    "rain should reduce hydration loss while allowing the server-authoritative dt to vary up to two seconds");

  snapshot.state.world.tick = 264;
  snapshot.world_tick = 264;
  snapshot.state.world.ecologyFood.food_slope.stock = 0;
  snapshot.state.world.ecologyFood.food_slope.lastRegenTick = 240;
  const drySystems = await call("GET", "/systems", {}, token);
  assert.equal(drySystems.status, 200, JSON.stringify(drySystems.body));
  assert.equal(snapshot.state.world.ecologyFood.food_slope.stock, 3,
    "dry wind at the historical regeneration tick must reduce slope recovery from 4 to 3");
  const dryEcology = await handler({
    method:"GET", pathname:"/ecology",
    headers:{ "x-forwarded-for":"127.0.0.1", authorization:`Bearer ${token}` },
    query:new URLSearchParams({ characterId:id })
  });
  assert.equal(dryEcology.status, 200, JSON.stringify(dryEcology.body));
  assert.ok(dryEcology.body.ecology.foodWeather.some(event => event.id === "dry_wind"));
  assert.match(dryEcology.body.ecology.monsters.find(m => m.monster_id === "mon_qingjiao_slope").weather_behavior,
    /草坡觅食减少/, "dry wind must be reflected in herbivore behavior and its public ecology view");
  const dryWeatherBeast = snapshot.state.characters[id].ecology.monsters.mon_qingjiao_slope;
  dryWeatherBeast.current_state = "roam"; dryWeatherBeast.hydration = 50;
  dryWeatherBeast.aggro = false; dryWeatherBeast.waypoint = { x:dryWeatherBeast.x, z:dryWeatherBeast.z };
  snapshot.state.characters[id].ecology.lastTickMs = Date.now() - 1100;
  const dryThirst = await call("POST", "/ecology/tick", {
    characterId:id, place_id:"site_shixi", x:-20, z:16
  }, token);
  assert.equal(dryThirst.status, 200, JSON.stringify(dryThirst.body));
  const dryHydrationLoss = 50 - snapshot.state.characters[id].ecology.monsters.mon_qingjiao_slope.hydration;
  assert.ok(dryHydrationLoss > rainHydrationLoss,
    "dry wind must increase thirst faster than rain");

  // 捕食闭环：夜林枭只捕食矩阵允许的受伤林獾；成功自然死亡不触发玩家掉落，失败则猎物逃生并留下伤势。
  const ecologyForHunt=snapshot.state.characters[id].ecology;
  const owl=ecologyForHunt.monsters.mon_yehu_hill;
  const badger=ecologyForHunt.monsters.mon_huimao_forest_e;
  let nightHuntTick=Math.floor(snapshot.world_tick/96)*96+90;
  if(nightHuntTick<=snapshot.world_tick) nightHuntTick+=96;
  snapshot.world_tick=nightHuntTick;
  snapshot.state.world.tick=nightHuntTick;
  snapshot.state.characters[id].ecology.lastPlayerPos={x:-20,z:16};
  owl.x=-39; owl.z=16; owl.current_state="alert"; owl.aggro=false;
  owl.waypoint={x:-39,z:16}; owl.hunt_target_id=null; owl.hunt_path=[];
  owl.hunt_cooldown_tick=0; owl.hunt_attempts=0; owl.predation_hunger=100; owl.stamina=100;
  badger.x=-38; badger.z=16; badger.current_state="forage"; badger.aggro=false;
  badger.waypoint={x:-38,z:16}; badger.forage_target_patch_id=null; badger.target_food_patch_id=null;
  badger.hp=1; badger.maxHp=42; badger.stamina=0; badger.flee_from_x=null; badger.flee_from_z=null;
  const hashForEcologyTest=value=>{
    let h=2166136261;
    for(const ch of value){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);}
    return ((h>>>0)%100000)/100000;
  };
  let successAttempt=1;
  while(successAttempt<100 && hashForEcologyTest(id+"|predation|"+owl.monster_id+"|"+badger.monster_id+"|"+nightHuntTick+"|"+successAttempt)>=0.9) successAttempt++;
  owl.hunt_attempts=successAttempt-1;
  const inventoryBeforePredation={...snapshot.state.characters[id].inventory};
  const dropsBeforePredation=snapshot.state.characters[id].ecology.dropLog.length;
  snapshot.state.characters[id].ecology.lastTickMs=Date.now()-1100;
  const hunted=await call("POST","/ecology/tick",{characterId:id,place_id:"site_shixi",x:-20,z:16,dt:1},token);
  assert.equal(hunted.status,200,JSON.stringify(hunted.body));
  assert.ok(hunted.body.events.some(event=>event.type==="hunt_spotted"&&event.prey_id==="mon_huimao_forest_e"),
    "the nocturnal predator must discover only a species allowed by its prey matrix");
  assert.ok(hunted.body.events.some(event=>event.type==="predation_kill"&&event.prey_id==="mon_huimao_forest_e"),
    "a successful pounce must resolve a server-authoritative predation kill");
  const huntedBadger=snapshot.state.characters[id].ecology.monsters.mon_huimao_forest_e;
  assert.equal(huntedBadger.current_state,"dead");
  assert.equal(huntedBadger.hp,0);
  assert.ok(huntedBadger.respawn_at_tick>snapshot.world_tick,"natural predation death must use the existing corpse and respawn lifecycle");
  assert.equal(snapshot.state.characters[id].ecology.dropLog.length,dropsBeforePredation,
    "wildlife predation must never create player loot records");
  for(const [item,count] of Object.entries(inventoryBeforePredation))
    assert.equal(snapshot.state.characters[id].inventory[item]||0,count||0,
      "wildlife predation must not alter player inventory");
  assert.ok(snapshot.state.characters[id].story.facts.some(fact=>fact.fact_id.includes("fact_ecology_predation_kill")),
    "a witnessed predation event must become a character-specific story fact");
  assert.equal(snapshot.state.characters[id].story.tasks.task_ecology_predation_report.state,"available",
    "a player who witnesses a predation outcome must unlock the follow-up reporting commission");
  const directPredationMemory=(snapshot.state.world.npcMemory.person_a_he||[]).find(memory=>
    memory.characterId===id&&memory.eventId?.includes("predation_kill"));
  assert.ok(directPredationMemory&&directPredationMemory.source==="witness"&&directPredationMemory.confidence===1,
    "the nearby NPC must retain this as a certain first-hand witness memory");
  const predationFact=snapshot.state.characters[id].story.facts.find(fact=>
    fact.fact_id.includes("fact_ecology_predation_kill"));
  assert.ok(predationFact);
  assert.ok(!(snapshot.state.characters[id].story.npcKnowledge.person_shen_yanshu||[]).includes(predationFact.fact_id),
    "an NPC outside direct witness range must not receive factual knowledge");

  // 经过传闻传播延迟后，邻近村民只会听闻；较远者只会根据痕迹推测。
  const rumorTick=snapshot.state.world.tick+12;
  snapshot.world_tick=rumorTick; snapshot.state.world.tick=rumorTick;
  snapshot.state.characters[id].ecology.lastTickMs=Date.now()-1100;
  const rumorStep=await call("POST","/ecology/tick",{characterId:id,place_id:"site_shixi",x:-20,z:16,dt:1},token);
  assert.equal(rumorStep.status,200,JSON.stringify(rumorStep.body));
  const shenRumors=(snapshot.state.world.npcMemory.person_shen_yanshu||[]).filter(memory=>
    memory.characterId===id&&memory.eventId?.includes("predation_kill"));
  assert.ok(shenRumors.some(memory=>memory.source==="hearsay"&&memory.confidence===0.58&&memory.heardFrom==="person_a_he"),
    "a nearby second NPC may hear a delayed rumor from the witness, with reduced confidence");
  assert.ok(shenRumors.some(memory=>memory.source==="inference"&&memory.confidence===0.28),
    "an NPC outside witness and rumor range may only form a low-confidence inference from traces");
  assert.ok(!(snapshot.state.characters[id].story.npcKnowledge.person_shen_yanshu||[]).includes(predationFact.fact_id),
    "hearsay and inference must never be promoted to direct factual knowledge");

  // 第二次独立判定构造逃脱结果：高体力猎物挣脱扑击，不产生死亡或玩家掉落。
  const owlForEscape=snapshot.state.characters[id].ecology.monsters.mon_yehu_hill;
  const badgerForEscape=snapshot.state.characters[id].ecology.monsters.mon_huimao_forest_e;
  owlForEscape.x=-39; owlForEscape.z=16; owlForEscape.current_state="alert"; owlForEscape.aggro=false;
  owlForEscape.waypoint={x:-39,z:16}; owlForEscape.hunt_target_id=null; owlForEscape.hunt_path=[];
  owlForEscape.hunt_cooldown_tick=0; owlForEscape.hunt_pounce_until_tick=0;
  owlForEscape.predation_hunger=100;
  badgerForEscape.x=-38; badgerForEscape.z=16; badgerForEscape.current_state="forage"; badgerForEscape.aggro=false;
  badgerForEscape.waypoint={x:-38,z:16}; badgerForEscape.hp=32; badgerForEscape.maxHp=42; badgerForEscape.stamina=100;
  badgerForEscape.respawn_at_tick=null; badgerForEscape.flee_from_x=null; badgerForEscape.flee_from_z=null;
  const escapeChance=Math.min(0.9,0.56+(5.6-3.8)*0.055+(1-32/42)*0.34);
  let failedAttempt=1;
  while(failedAttempt<100 && hashForEcologyTest(id+"|predation|"+owlForEscape.monster_id+"|"+badgerForEscape.monster_id+"|"+snapshot.state.world.tick+"|"+failedAttempt)<escapeChance) failedAttempt++;
  owlForEscape.hunt_attempts=failedAttempt-1;
  snapshot.state.characters[id].ecology.lastTickMs=Date.now()-1100;
  const escaped=await call("POST","/ecology/tick",{characterId:id,place_id:"site_shixi",x:-20,z:16,dt:1},token);
  assert.equal(escaped.status,200,JSON.stringify(escaped.body));
  assert.ok(escaped.body.events.some(event=>event.type==="predation_escape"&&event.prey_id==="mon_huimao_forest_e"),
    "an independent failed pounce roll must allow the prey to escape: "+JSON.stringify({
      events:escaped.body.events.filter(event=>event.monster_id==="mon_yehu_hill"||event.prey_id==="mon_huimao_forest_e"),
      roll:hashForEcologyTest(id+"|predation|"+owlForEscape.monster_id+"|"+badgerForEscape.monster_id+"|"+snapshot.state.world.tick+"|"+owlForEscape.hunt_attempts),
      tick:snapshot.state.world.tick,hunger:owlForEscape.predation_hunger,cooldown:owlForEscape.hunt_cooldown_tick,
      owlState:owlForEscape.current_state,preyState:badgerForEscape.current_state,preyHp:badgerForEscape.hp,preyStamina:badgerForEscape.stamina
    }));
  const escapedBadger=snapshot.state.characters[id].ecology.monsters.mon_huimao_forest_e;
  assert.equal(escapedBadger.current_state,"flee");
  assert.ok(escapedBadger.hp<32&&escapedBadger.hp>0,"failed predation may injure but must not kill the escaping prey");
  assert.equal(snapshot.state.characters[id].ecology.dropLog.length,dropsBeforePredation);

  // 领地冲突：野猪驱赶靠近的青角鹿，鹿沿威胁来源反方向逃离；附近阿禾只能记住现场目击的事件。
  const pig = snapshot.state.characters[id].ecology.monsters.mon_heimane_field;
  const deer = snapshot.state.characters[id].ecology.monsters.mon_qingjiao_slope;
  pig.current_state = "alert"; pig.x = -15; pig.z = 16; pig.aggro = false;
  pig.territory_cooldown_tick = 0; pig.territory_target_id = null;
  deer.current_state = "alert"; deer.x = -18; deer.z = 16; deer.aggro = false;
  deer.territory_cooldown_tick = 0; deer.flee_from_x = null; deer.flee_from_z = null;
  snapshot.state.characters[id].ecology.lastTickMs = Date.now() - 1100;
  const territorial = await call("POST", "/ecology/tick", {
    characterId:id, place_id:"site_shixi", x:-20, z:16
  }, token);
  assert.equal(territorial.status, 200, JSON.stringify(territorial.body));
  assert.ok(territorial.body.events.some(event =>
    event.type === "territory_encounter" && event.monster_id === "mon_heimane_field" &&
    event.rival_id === "mon_qingjiao_slope"),
    "aggressive wildlife must detect and drive away a nearby herbivore");
  assert.equal(snapshot.state.characters[id].ecology.monsters.mon_heimane_field.current_state, "territory_alert");
  assert.equal(snapshot.state.characters[id].ecology.monsters.mon_qingjiao_slope.current_state, "flee");
  assert.equal(snapshot.state.characters[id].ecology.monsters.mon_qingjiao_slope.flee_from_x, -15,
    "flee direction must be based on the rival beast, not the player position");
  const npcEcologyMemories = snapshot.state.world.npcMemory.person_a_he || [];
  assert.ok(npcEcologyMemories.some(memory => memory.characterId === id && /领地冲突/.test(memory.text)),
    "nearby NPC must retain a character-specific memory of the ecology event");
  assert.ok(snapshot.state.characters[id].story.facts.some(fact =>
    fact.fact_id.includes("fact_ecology_territory_encounter") &&
    fact.text.includes("妖兽领地冲突")),
    "the observing character's story must record the witnessed ecology fact");
});


test("3D ecology battle defeat settles once without monster drops and survives replay", async () => {
  let snapshot = null;
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;
    if (table === "game_state" && method === "GET")
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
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
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST")
      return new Response("", { status: 201 });
    return new Response("unexpected mock request", { status: 500 });
  };
  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl, rateLimit: { generalPerMinute: 1000, authPerMinute: 1000 },
  });
  const call = (method, pathname, body = {}, token = null) => handler({
    method, pathname,
    headers: { "x-forwarded-for": "127.0.0.1", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body,
  });
  const reg = await call("POST", "/register", { username: "battle3d-defeat-test", password: "test-password-123" });
  assert.equal(reg.status, 201);
  const login = await call("POST", "/login", { username: "battle3d-defeat-test", password: "test-password-123" });
  assert.equal(login.status, 200);
  const token = login.body.token;
  const created = await call("POST", "/character", {
    name: "3D妖兽失败验收角色", origin: "origin_mountain_orphan", requestId: "battle3d-defeat-character"
  }, token);
  assert.equal(created.status, 201);
  const id = created.body.character.id;
  for (let step = 0; step < 3; step++) {
    const choice = await call("POST", "/childhood", {
      characterId: id, option: 0, requestId: `battle3d-defeat-childhood-${step}`
    }, token);
    assert.equal(choice.status, 200, JSON.stringify(choice.body));
  }
  const c = snapshot.state.characters[id];
  c.unlockedRealm = 1;
  c.cultivation = 100;
  c.injuredUntil = 0;
  const monsterId = "mon_xilin_creek_n";
  const start = await call("POST", "/battle3d", {
    characterId: id, op: "start", monster_id: monsterId, place_id: "site_shixi",
    x: -43, z: -36, requestId: "battle3d-defeat-start"
  }, token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const character = snapshot.state.characters[id];
  const monster = character.ecology.monsters[monsterId];
  const battle = character.ecology.battle3d;
  assert.ok(battle, "battle must be persisted before the defeat exchange");
  battle.player_hp = 1;
  battle.player_def = 0;
  battle.last_action_ms = 0;
  const beforeDrops = character.ecology.dropLog.length;
  const beforeDefeated = monster.defeated_count;
  const action = {
    characterId: id, op: "act", action: "wait", place_id: "site_shixi",
    x: -43, z: -36, requestId: "battle3d-defeat-action-once"
  };
  const defeated = await call("POST", "/battle3d", action, token);
  assert.equal(defeated.status, 200, JSON.stringify(defeated.body));
  assert.equal(defeated.body.done, true, "the forced low-HP exchange must resolve");
  assert.equal(defeated.body.outcome, "defeat");
  const settled = snapshot.state.characters[id];
  const settledMonster = settled.ecology.monsters[monsterId];
  assert.equal(settled.ecology.battle3d, null, "defeat must close the active battle");
  assert.equal(settledMonster.last_outcome, "defeat");
  assert.equal(settledMonster.defeated_count, beforeDefeated, "player defeat must not count as a monster kill");
  assert.equal(settled.ecology.dropLog.length, beforeDrops, "player defeat must not create monster drop entries");
  assert.equal(defeated.body.drops.length, 0, "player defeat must never award monster drops");
  assert.equal(defeated.body.player_state.hp, 0);
  assert.ok(settled.injuredUntil > settled.personalTick, "defeat must apply the existing injury recovery gate");
  const settledSnapshot = structuredClone(snapshot);
  const replay = await call("POST", "/battle3d", action, token);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true, "replayed defeat action must return its cached result");
  assert.deepEqual(snapshot, settledSnapshot, "replay must not settle injury, ecology, or rewards a second time");
});


test("3D active battle restores from persisted snapshot and rejects cross-account replay", async () => {
  let snapshot = null;
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;
    if (table === "game_state" && method === "GET")
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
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
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST")
      return new Response("", { status: 201 });
    return new Response("unexpected mock request", { status: 500 });
  };
  const makeHandler = () => createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl, rateLimit: { generalPerMinute: 1000, authPerMinute: 1000 },
  });
  const callWith = (handler, method, pathname, body = {}, token = null) => handler({
    method, pathname,
    headers: { "x-forwarded-for": "127.0.0.1", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body,
  });
  let handler = makeHandler();
  const reg = await callWith(handler, "POST", "/register", { username: "battle3d-resume-test", password: "test-password-123" });
  assert.equal(reg.status, 201);
  const login = await callWith(handler, "POST", "/login", { username: "battle3d-resume-test", password: "test-password-123" });
  assert.equal(login.status, 200);
  const token = login.body.token;
  const created = await callWith(handler, "POST", "/character", {
    name: "3D战斗恢复验收角色", origin: "origin_mountain_orphan", requestId: "battle3d-resume-character"
  }, token);
  assert.equal(created.status, 201);
  const id = created.body.character.id;
  for (let step = 0; step < 3; step++) {
    const choice = await callWith(handler, "POST", "/childhood", {
      characterId: id, option: 0, requestId: `battle3d-resume-childhood-${step}`
    }, token);
    assert.equal(choice.status, 200, JSON.stringify(choice.body));
  }
  const start = await callWith(handler, "POST", "/battle3d", {
    characterId: id, op: "start", monster_id: "mon_xilin_creek_n", place_id: "site_shixi",
    x: -43, z: -36, requestId: "battle3d-resume-start"
  }, token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const action = {
    characterId: id, op: "act", action: "defend", place_id: "site_shixi",
    x: -43, z: -36, requestId: "battle3d-resume-defend-once"
  };
  const first = await callWith(handler, "POST", "/battle3d", action, token);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.done, false);
  const afterFirst = structuredClone(snapshot);
  const savedBattle = afterFirst.state.characters[id].ecology.battle3d;
  assert.ok(savedBattle && savedBattle.exchange >= 2, "accepted exchange must be present in the persisted snapshot");

  // Simulate an Edge Function instance restart: the new handler must hydrate the same durable snapshot.
  handler = makeHandler();
  const restored = await callWith(handler, "POST", "/battle3d", {
    characterId: id, op: "state", place_id: "site_shixi", x: -43, z: -36
  }, token);
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.battle3d.battle_id, savedBattle.battle_id);
  assert.equal(restored.body.battle3d.exchange, savedBattle.exchange);
  assert.deepEqual(restored.body.battle3d.log, savedBattle.log);
  assert.ok(Array.isArray(restored.body.battle3d.skills), "battle view must expose the character's learned combat skills");
  assert.ok(restored.body.battle3d.skills.every(skill =>
    typeof skill.technique_id === "string" && typeof skill.technique_name === "string" &&
    typeof skill.skill_name === "string" && typeof skill.ready === "boolean"),
    "every exposed learned skill must include its identity, display name, and readiness state");
  assert.deepEqual(
    restored.body.battle3d.skills.map(skill => skill.technique_id),
    (snapshot.state.characters[id].techniques || []).filter(skillId =>
      restored.body.battle3d.skills.some(skill => skill.technique_id === skillId)),
    "battle view must expose only techniques actually learned by this character"
  );
  assert.equal(typeof restored.body.battle3d.pill.remaining, "number");
  assert.equal(typeof restored.body.battle3d.artifact.obtained, "boolean");

  const replay = await callWith(handler, "POST", "/battle3d", action, token);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true, "request replay after handler restart must return the original response");
  assert.deepEqual(snapshot, afterFirst, "restart replay must not execute another exchange or mutate the snapshot");

  const ownerAfterReplay = structuredClone(snapshot.state.characters[id]);
  const otherReg = await callWith(handler, "POST", "/register", {
    username: "battle3d-resume-other", password: "test-password-123"
  });
  assert.equal(otherReg.status, 201);
  const otherLogin = await callWith(handler, "POST", "/login", {
    username: "battle3d-resume-other", password: "test-password-123"
  });
  assert.equal(otherLogin.status, 200);
  const crossAccount = await callWith(handler, "POST", "/battle3d", {
    characterId: id, op: "state", place_id: "site_shixi", x: -43, z: -36
  }, otherLogin.body.token);
  assert.equal(crossAccount.status, 403, "another account must not inspect an active 3D battle");
  assert.deepEqual(snapshot.state.characters[id], ownerAfterReplay, "cross-account inspection must not mutate the owner's character or battle snapshot");

  const crossEcology = await callWith(handler, "POST", "/ecology/tick", {
    characterId: id, place_id: "site_shixi", x: -43, z: -36, dt: 1
  }, otherLogin.body.token);
  assert.equal(crossEcology.status, 403, "another account must not advance or inspect the owner's ecology state");
  assert.deepEqual(snapshot.state.characters[id], ownerAfterReplay,
    "cross-account ecology attempts must not alter monster positions, feeding records, or battle state");
});


test("wildlife hunger causes food-seeking and deterministic natural injury/death with delayed respawn", async () => {
  let snapshot = null;
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    const method = init.method || "GET";
    const payload = init.body ? JSON.parse(String(init.body)) : null;
    if (table === "game_state" && method === "GET")
      return new Response(JSON.stringify(snapshot ? [snapshot] : []), { status: 200 });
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
      snapshot = { ...snapshot, ...(payload.world_tick !== undefined ? { world_tick: payload.world_tick } : {}), state: payload.state };
      return new Response(JSON.stringify([snapshot]), { status: 200 });
    }
    if (["world_state", "market_items", "accounts", "characters"].includes(table) && method === "POST")
      return new Response("", { status: 201 });
    return new Response("unexpected mock request", { status: 500 });
  };
  const handler = createEdgeHandler({
    env: { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service_role_test" },
    fetchImpl, rateLimit: { generalPerMinute: 1000, authPerMinute: 1000 },
  });
  const call = (method, pathname, body = {}, token = null) => handler({
    method, pathname,
    headers: { "x-forwarded-for": "127.0.0.1", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body,
  });
  const reg = await call("POST", "/register", { username: "wildlife-survival-test", password: "test-password-123" });
  assert.equal(reg.status, 201);
  const login = await call("POST", "/login", { username: "wildlife-survival-test", password: "test-password-123" });
  assert.equal(login.status, 200);
  const created = await call("POST", "/character", {
    name: "生态生存验收角色", origin: "origin_mountain_orphan", requestId: "wildlife-survival-character"
  }, login.body.token);
  assert.equal(created.status, 201);
  const id = created.body.character.id;
  for (let i = 0; i < 3; i++) {
    const child = await call("POST", "/childhood", {
      characterId: id, option: 0, requestId: `wildlife-survival-childhood-${i}`
    }, login.body.token);
    assert.equal(child.status, 200, JSON.stringify(child.body));
  }
  const character = snapshot.state.characters[id];
  const daytimeTick = Math.floor(snapshot.world_tick / 96) * 96 + 50;
  snapshot.world_tick = daytimeTick;
  snapshot.state.world.tick = daytimeTick;
  character.place_id = "site_shixi";
  character.location = "石溪村";
  character.pos = { place_id: "site_shixi", x: -20, z: 16, heading: 0 };
  const initial = await handler({ method:"GET", pathname:"/ecology", headers:{ "x-forwarded-for":"127.0.0.1", authorization:`Bearer ${login.body.token}` }, query:new URLSearchParams({ characterId:id }) });
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  const populationBefore = initial.body.ecology.population;
  assert.ok(Array.isArray(populationBefore.individuals), "shared ecology must expose stable individual wildlife records");
  assert.equal(populationBefore.individuals.length, populationBefore.populations.reduce((sum, species) => sum + species.count, 0),
    "one persistent individual record must exist for every living population member");
  assert.equal(new Set(populationBefore.individuals.map(item => item.id)).size, populationBefore.individuals.length,
    "wildlife individual IDs must be unique");
  assert.ok(populationBefore.individuals.every(item => ["juvenile", "adult", "elder"].includes(item.life_stage)),
    "every individual must have a valid lifecycle stage");
  const trackedWildlifeId = populationBefore.individuals[0]?.id;
  const trackedWildlifeAge = populationBefore.individuals[0]?.age_days;
  assert.equal(populationBefore.season, "spring");
  assert.ok(populationBefore.populations.length >= 6, "shared ecology must expose all configured species populations");
  const xilinBefore = populationBefore.populations.find(p => p.species_id === "species_xilin");
  assert.ok(xilinBefore && xilinBefore.count > 0 && xilinBefore.count <= xilinBefore.capacity);
  // 将一只夜林枭与一只灰毛林獾设置为可复现的捕食验收样本。
  const registry=snapshot.state.world.ecologyIndividuals;
  const hunter=(registry.bySpecies.species_yehu||[]).find(item=>item.alive!==false);
  const preyRecords=registry.bySpecies.species_huimao||[];
  const prey=preyRecords.find(item=>item.alive!==false);
  assert.ok(hunter&&prey,"predator and prey individual records must exist");
  hunter.id="test_owl_predator";hunter.habitat_id="food_hill";hunter.satiety=0;hunter.last_predation_day=-999;
  for(const item of preyRecords) if(item.alive!==false) { item.alive=false;item.death_reason="test_fixture"; }
  const nextPredationDay=Math.floor(snapshot.world_tick/96)+1;
  let preyId="test_badger_prey",suffix=0;
  const stableRoll=key=>{let h=2166136261;for(let i=0;i<key.length;i++){h^=key.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0)/4294967296;};
  while(stableRoll(`predation:${hunter.id}:${preyId}:${nextPredationDay}`)>=0.2688 ||
        stableRoll(`scavenge:corpse_${preyId}:${nextPredationDay+1}`)>=0.38) preyId=`test_badger_prey_${++suffix}`;
  prey.id=preyId;prey.alive=true;prey.species_id="species_huimao";prey.habitat_id="food_forest";
  prey.life_stage="juvenile";prey.age_days=24;prey.parent_ids=[];prey.mate_id=null;
  const scavenger=preyRecords.find(item=>item!==prey);
  scavenger.id="test_badger_scavenger";scavenger.alive=true;scavenger.species_id="species_huimao";
  scavenger.habitat_id="food_forest";scavenger.life_stage="adult";scavenger.age_days=260;
  scavenger.parent_ids=[];scavenger.mate_id=null;
  const preyPopulation=snapshot.state.world.ecologyPopulation.species.species_huimao;
  preyPopulation.count=2;preyPopulation.habitatCounts.food_forest=2;preyPopulation.habitatCounts.food_forest_west=0;
  snapshot.state.world.ecologyFood.food_creek.stock = 0;
  const rest = await call("POST", "/action", {
    characterId: id, action: "rest", ticks: 288, requestId: "wildlife-population-three-days"
  }, login.body.token);
  assert.equal(rest.status, 200, JSON.stringify(rest.body));
  const sharedPredation=snapshot.state.world.ecologyPopulation.events.find(event=>event.type==="predation"&&event.prey_id===preyId);
  assert.ok(sharedPredation,"shared predation event must exist before NPC witness processing");
  sharedPredation.x=-14;sharedPredation.z=1.5; // 沈砚叔的固定目击位置
  const afterRest = await handler({ method:"GET", pathname:"/ecology",
    headers:{ "x-forwarded-for":"127.0.0.1", authorization:`Bearer ${login.body.token}` },
    query:new URLSearchParams({ characterId:id }) });
  assert.equal(afterRest.status, 200, JSON.stringify(afterRest.body));
  const populationAfter = afterRest.body.ecology.population;
  assert.ok(snapshot.state.characters[id].story.facts.some(fact=>fact.fact_id===`fact_${sharedPredation.id}`),
    "a shared wildlife event witnessed by an NPC must enter this character's fact ledger");
  assert.ok(snapshot.state.world.npcMemory.person_shen_yanshu.some(memory=>
    memory.characterId===id&&memory.eventId===sharedPredation.id&&memory.source==="witness"),
    "the nearby NPC must remember the shared predation as a direct witness, scoped to this character");
  await call("POST","/action",{characterId:id,action:"rest",ticks:12,requestId:"wildlife-rumor-spread"},login.body.token);
  await handler({method:"GET",pathname:"/ecology",
    headers:{"x-forwarded-for":"127.0.0.1",authorization:`Bearer ${login.body.token}`},
    query:new URLSearchParams({characterId:id})});
  assert.ok(snapshot.state.world.npcMemory.person_a_he.some(memory=>
    memory.characterId===id&&memory.eventId===sharedPredation.id&&memory.source==="hearsay"&&memory.heardFrom==="person_shen_yanshu"),
    "after the delay, a nearby NPC must receive the event as hearsay without upgrading it to direct witness knowledge");
  const commissionList=await handler({method:"GET",pathname:"/ecology/commissions",
    headers:{"x-forwarded-for":"127.0.0.1",authorization:`Bearer ${login.body.token}`},
    query:new URLSearchParams({characterId:id})});
  assert.equal(commissionList.status,200,JSON.stringify(commissionList.body));
  const commission=commissionList.body.commissions.find(item=>item.event_id===sharedPredation.id);
  assert.ok(commission&&commission.state==="available"&&commission.source==="witness",
    "a real NPC witness memory must generate an available wildlife investigation commission");
  const accepted=await handler({method:"POST",pathname:"/ecology/commission",
    headers:{"x-forwarded-for":"127.0.0.1",authorization:`Bearer ${login.body.token}`},
    body:{characterId:id,event_id:sharedPredation.id,op:"accept"}});
  assert.equal(accepted.status,200,JSON.stringify(accepted.body));
  assert.equal(accepted.body.commission.state,"active","commission must enter active state after acceptance");
  const beforeCommissionReward=snapshot.state.characters[id].copper;
  snapshot.state.characters[id].pos={place_id:"site_shixi",x:-14,z:1.5};
  const completed=await handler({method:"POST",pathname:"/ecology/commission",
    headers:{"x-forwarded-for":"127.0.0.1",authorization:`Bearer ${login.body.token}`},
    body:{characterId:id,event_id:sharedPredation.id,op:"complete"}});
  assert.equal(completed.status,200,JSON.stringify(completed.body));
  assert.equal(completed.body.commission.state,"completed","commission must complete only after reaching the recorded event site");
  assert.equal(snapshot.state.characters[id].copper,beforeCommissionReward+commission.reward_copper,
    "commission reward must be settled exactly once after server-side location verification");
  const duplicateComplete=await handler({method:"POST",pathname:"/ecology/commission",
    headers:{"x-forwarded-for":"127.0.0.1",authorization:`Bearer ${login.body.token}`},
    body:{characterId:id,event_id:sharedPredation.id,op:"complete"}});
  assert.equal(duplicateComplete.status,400,"a completed commission cannot be claimed twice");
  assert.ok(populationAfter.day >= populationBefore.day + 3, "world-time advancement must process every elapsed ecology day");
  const agedWildlife = populationAfter.individuals.find(item => item.id === trackedWildlifeId);
  assert.ok(agedWildlife && agedWildlife.age_days >= trackedWildlifeAge + 3,
    "the same shared individual must age as world days pass");
  assert.equal(populationAfter.individuals.length, populationAfter.populations.reduce((sum, species) => sum + species.count, 0),
    "individual records must remain aligned with aggregate population counts");
  const predationEvent=populationAfter.recentEvents.find(event=>event.type==="predation"&&event.prey_id===preyId);
  assert.ok(predationEvent,"a hungry predator must successfully hunt a nearby prey under a deterministic test seed");
  assert.equal(snapshot.state.world.ecologyIndividuals.bySpecies.species_huimao.find(item=>item.id===preyId)?.alive,false,
    "predation must kill the exact shared prey individual in the persisted world snapshot");
  assert.ok((snapshot.state.world.ecologyCarcasses||[]).some(corpse=>corpse.individual_id===preyId&&corpse.death_cause==="predation"),
    "predation must create a persistent carcass linked to the prey and predator");
  assert.ok(populationAfter.populations.find(item=>item.species_id==="species_huimao").count<=1,
    "predation must decrement the shared prey population exactly once");
  assert.ok(snapshot.state.world.ecologyCarcasses.some(corpse=>corpse.individual_id===preyId&&corpse.scavenged===true),
    "a nearby living badger must scavenge the predator's carcass on a later world day");
  assert.ok(populationAfter.recentEvents.some(event=>event.type==="scavenging"&&event.corpse_id===`corpse_${preyId}`),
    "scavenging must be recorded in the shared ecology event history");
  assert.ok(snapshot.state.world.ecologyFood.food_creek.stock > 0, "depleted food patches must regenerate over elapsed days");
  for (const species of populationAfter.populations) {
    assert.ok(species.count >= 0 && species.count <= species.capacity, "population must stay within carrying capacity");
    assert.equal(species.habitats.reduce((sum, habitat) => sum + habitat.count, 0), species.count,
      "habitat distribution must equal the species population total");
  }
  // 第二轮验证：亲代在同一栖息地时，幼兽获得保护加成并可成功逃脱。
  const currentRegistry=snapshot.state.world.ecologyIndividuals;
  const currentPredators=currentRegistry.bySpecies.species_yehu||[];
  const currentHunter=currentPredators.find(item=>item.id==="test_owl_predator");
  assert.ok(currentHunter,"the shared predator must persist across world snapshots");
  const guardDay=Math.floor(snapshot.world_tick/96)+1;
  for(const other of currentPredators) if(other!==currentHunter) {
    other.satiety=100;other.last_predation_day=guardDay+10;
  }
  currentHunter.habitat_id="food_hill";currentHunter.satiety=0;currentHunter.last_predation_day=guardDay-999;
  const guardPreyRecords=currentRegistry.bySpecies.species_huimao;
  for(const item of guardPreyRecords) if(item.alive!==false) {item.alive=false;item.death_reason="test_fixture_reset";}
  const [mother,father,guardedChild]=guardPreyRecords.slice(0,3);
  mother.id="test_guard_mother";mother.alive=true;mother.habitat_id="food_forest";
  mother.life_stage="adult";mother.age_days=260;mother.parent_ids=[];mother.mate_id=null;
  father.id="test_guard_father";father.alive=true;father.habitat_id="food_forest";
  father.life_stage="adult";father.age_days=280;father.parent_ids=[];father.mate_id=null;
  let guardedId="test_guarded_juvenile",guardSuffix=0;
  while(stableRoll(`predation:${currentHunter.id}:${guardedId}:${guardDay}`)<0.075264)
    guardedId=`test_guarded_juvenile_${++guardSuffix}`;
  guardedChild.id=guardedId;guardedChild.alive=true;guardedChild.habitat_id="food_forest";
  guardedChild.life_stage="juvenile";guardedChild.age_days=20;guardedChild.parent_ids=[mother.id,father.id];
  guardedChild.mate_id=null;guardedChild.pregnant_until_day=null;
  const guardPreyPopulation=snapshot.state.world.ecologyPopulation.species.species_huimao;
  guardPreyPopulation.count=3;guardPreyPopulation.habitatCounts.food_forest=3;
  guardPreyPopulation.habitatCounts.food_forest_west=0;
  const guardRest=await call("POST","/action",{
    characterId:id,action:"rest",ticks:96,requestId:"wildlife-parental-defense-day"
  },login.body.token);
  assert.equal(guardRest.status,200,JSON.stringify(guardRest.body));
  const guardView=await handler({method:"GET",pathname:"/ecology",
    headers:{"x-forwarded-for":"127.0.0.1",authorization:`Bearer ${login.body.token}`},
    query:new URLSearchParams({characterId:id})});
  assert.equal(guardView.status,200,JSON.stringify(guardView.body));
  assert.equal(snapshot.state.world.ecologyIndividuals.bySpecies.species_huimao.find(item=>item.id===guardedId)?.alive,true,
    "a juvenile protected by living parents must survive the deterministic predation attempt");
  assert.ok(guardView.body.ecology.population.recentEvents.some(event=>
    event.type==="predation_escape"&&event.prey_id===guardedId&&event.guarded===true),
    "parental protection must be recorded as a guarded escape event");
  assert.equal(guardView.body.ecology.population.individuals.find(item=>item.id===guardedId)?.behavior_state,"guarded",
    "the protected juvenile must expose its guarded behavior state to the 3D client");
  const monsterId = "mon_huimao_forest_e";
  const monster = snapshot.state.characters[id].ecology.monsters[monsterId];
  assert.equal(monster.satiety, 100, "new wildlife must start with full satiety");
  monster.current_state = "forage";
  monster.satiety = 0;
  monster.hydration = 0;
  monster.hp = 0.1;
  monster.survival_stage = 0;
  monster.aggro = false;
  snapshot.state.characters[id].ecology.lastTickMs = Date.now() - 2000;
  const tick = await call("POST", "/ecology/tick", {
    characterId: id, place_id: "site_shixi", x: -20, z: 16, dt: 1
  }, login.body.token);
  assert.equal(tick.status, 200, JSON.stringify(tick.body));
  const settled = snapshot.state.characters[id].ecology.monsters[monsterId];
  assert.equal(settled.current_state, "dead", "critical starvation/dehydration must cause natural death");
  assert.equal(settled.hp, 0);
  assert.ok(settled.respawn_at_tick > snapshot.world_tick, "natural death must use the species respawn rule");
  assert.ok(tick.body.events.some(event => event.type === "natural_death" && event.monster_id === monsterId));
  assert.ok(tick.body.events.some(event => event.type === "natural_injury" && event.monster_id === monsterId));
  const threatDay=Math.floor(snapshot.state.world.tick/96)+1;
  snapshot.state.world.ecologyPopulation.events.push({id:"npc_threat_behavior_test",type:"predation",
    day:threatDay,tick:threatDay*96,x:-14,z:1.5});
  snapshot.world_tick=threatDay*96+1;
  snapshot.state.world.tick=threatDay*96+1;
  snapshot.state.world.lastNpcDay=threatDay-1;
  const registerThreatWitness=await handler({method:"GET",pathname:"/ecology",
    headers:{"x-forwarded-for":"127.0.0.1",authorization:`Bearer ${login.body.token}`},
    query:new URLSearchParams({characterId:id})});
  assert.equal(registerThreatWitness.status,200,JSON.stringify(registerThreatWitness.body));
  const worldAfterNpcDay=await call("GET","/world",{},login.body.token);
  assert.equal(worldAfterNpcDay.status,200,JSON.stringify(worldAfterNpcDay.body));
  const hunterNpc=worldAfterNpcDay.body.npcs.find(npc=>npc.person_id==="person_shen_yanshu");
  assert.ok(hunterNpc,"world view must expose the NPC daily behavior state");
  assert.equal(hunterNpc.behavior,"cautious","a nearby village hunter must react cautiously to a witnessed predator attack");
  assert.ok(hunterNpc.fear>=25&&hunterNpc.currentAction.includes("警戒"),
    "wildlife threat must raise NPC fear and change the hunter's actual daily action");
  assert.ok(Array.isArray(hunterNpc.behaviorLog)&&hunterNpc.behaviorLog.length>0,
    "autonomous NPC behavior changes must be recorded in a bounded behavior log");
});
