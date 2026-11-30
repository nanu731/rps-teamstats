import test from "node:test";
import assert from "node:assert/strict";
import {
  applicantDetails,
  publicConfiguration,
  safeValue,
  decodeManual,
  encodeRecords,
  encodeOpponentBox,
  operationConfirmed,
  ServerError,
  CoreServer,
  recordChanges,
  type Version,
} from "./server.ts";

test("browser configuration rejects secret keys and arbitrary destinations", () => {
  const legacy = (role: string) => "a." + btoa(JSON.stringify({ role })) + ".b";
  assert.equal(
    publicConfiguration("https://example.supabase.co", legacy("anon")).url,
    "https://example.supabase.co",
  );
  assert.throws(() =>
    publicConfiguration("https://example.supabase.co", legacy("service_role")),
  );
  assert.throws(() =>
    publicConfiguration("https://attacker.example", legacy("anon")),
  );
  assert.throws(() =>
    publicConfiguration("https://example.supabase.co/path", legacy("anon")),
  );
});
test("the permanent site and its deployment aliases only accept the production database", () => {
  const key = "sb_publishable_TEST_ONLY_PUBLIC_KEY";
  for (const host of ["rps-teamstats.pages.dev", "release.rps-teamstats.pages.dev"]) {
    assert.throws(() => publicConfiguration("https://example.supabase.co", key, host));
    assert.equal(publicConfiguration("https://avtntkxbcualgivlkeyx.supabase.co", key, host).url,
      "https://avtntkxbcualgivlkeyx.supabase.co");
  }
});
test("shared count decoding never rounds Int64 values or converts missing to zero", () => {
  assert.equal(safeValue(null), "");
  assert.equal(safeValue(0), "0");
  assert.throws(() => safeValue(9007199254740992));
  assert.throws(() => safeValue("4"));
  const m = {
    box: {},
    paint: {},
    ours: [
      {
        id: "r",
        number: 1,
        values: { paintTouches: "", offensiveRebounds: "0" },
        turnover: null,
      },
    ],
    opponent: [],
  };
  const records = encodeRecords(m, "our_possessions", "g", []);
  const v = {
    id: "v",
    team_id: "t",
    game_id: "g",
    dataset_id: "d",
    dataset_type: "our_possessions" as const,
    author_user_id: "a",
    revision: 1,
    status: "draft" as const,
    records,
    covered_roster: [],
    base_published_version_id: null,
  };
  const decoded = decodeManual([v], "g");
  assert.equal(decoded.ours[0].values.paintTouches, undefined);
  assert.equal(decoded.ours[0].values.offensiveRebounds, "0");
  assert.equal(decoded.ours[0].turnover, null);
  assert.equal(decoded.opponent.length, 0);
});
test("a lost write is uncertain and never advertised as a successful save", () => {
  assert.equal(new ServerError("network", true).uncertain, true);
  assert.equal(new ServerError("42501", true).uncertain, false);
});

test("native uppercase UUIDs decode without losing player values or missingness", () => {
  const g = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    p = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const v = {
    id: "v",
    team_id: "t",
    game_id: g,
    dataset_id: "d",
    dataset_type: "box_scores" as const,
    author_user_id: "a",
    revision: 1,
    status: "draft" as const,
    records: [
      {
        gameID: g.toUpperCase(),
        playerID: p.toUpperCase(),
        values: { points: 4, defensiveRebounds: 0 },
      },
    ],
    covered_roster: [],
    base_published_version_id: null,
  };
  const m = decodeManual([v], g);
  assert.equal(m.box[p].points, "4");
  assert.equal(m.box[p].defensiveRebounds, "0");
  assert.equal(m.box[p].offensiveRebounds, undefined);
  assert.deepEqual(
    (
      encodeRecords(m, "box_scores", g, [
        { id: p, name: "TEST ONLY", number: "0", version: 1 },
      ])[0] as { values: unknown }
    ).values,
    { points: 4, defensiveRebounds: 0 },
  );
});

// A navigation/account epoch change cannot prove whether a dispatched write committed.
test("account generation change after dispatch retains an uncertain outcome", async () => {
  let server: CoreServer;
  const client = {
    auth: {
      getUser: async () => ({
        data: { user: { id: "synthetic-actor", is_anonymous: false } },
        error: null,
      }),
    },
    rpc: async (name: string) => {
      if (name === "team_access")
        return {
          data: {
            team_id: "synthetic-team",
            capabilities: [],
            access_revision: 1,
          },
          error: null,
        };
      server.epoch++;
      return { data: { saved: true }, error: null };
    },
  };
  server = new CoreServer(client as unknown as CoreServer["client"]);
  await assert.rejects(
    server.command("synthetic-team", "test_only_mutation", {}),
    (e: unknown) => e instanceof ServerError && e.uncertain,
  );
});

test("correction comparison preserves missing versus zero and turnover answers", () => {
  const base: Version = {
    id: "base",
    team_id: "team",
    game_id: "game",
    dataset_id: "dataset",
    dataset_type: "box_scores",
    author_user_id: "author",
    revision: 1,
    status: "published",
    records: [{ playerID: "player", values: { points: null, assists: 0 } }],
    covered_roster: [],
    base_published_version_id: null,
  };
  const proposal: Version = {
    ...base,
    id: "proposal",
    status: "draft",
    records: [{ playerID: "player", values: { points: 0, assists: 1 } }],
    base_published_version_id: "base",
  };
  assert.deepEqual(recordChanges(base, proposal), [
    {
      record: "player",
      field: "Points",
      previous: "Not entered",
      proposed: "0",
    },
    { record: "player", field: "Assists", previous: "0", proposed: "1" },
  ]);
  assert.equal(
    base.records[0].values && JSON.stringify(base.records[0].values),
    '{"points":null,"assists":0}',
  );
  const possessions: Version = {
    ...base,
    dataset_type: "our_possessions",
    records: [
      {
        id: "possession",
        number: 1,
        values: { paintTouches: 0 },
        turnover: null,
      },
    ],
  };
  assert.deepEqual(
    recordChanges(possessions, {
      ...possessions,
      records: [
        {
          id: "possession",
          number: 1,
          values: { paintTouches: 0 },
          turnover: false,
        },
      ],
    }),
    [
      {
        record: "possession",
        field: "Turnover",
        previous: "Not answered",
        proposed: "No",
      },
    ],
  );
  assert.throws(() =>
    recordChanges(base, { ...proposal, game_id: "different" }),
  );
});

test("password recovery refuses a changed account/session before dispatch and never targets its replacement", async () => {
  const first = {
    user: { id: "TEST_ONLY_ACCOUNT_A" },
    access_token:
      "x." + btoa(JSON.stringify({ session_id: "TEST_ONLY_SESSION_A" })) + ".x",
  };
  let current = first,
    valid = true,
    writes = 0;
  const sdk = {
    auth: {
      getSession: async () => ({ data: { session: current }, error: null }),
      getUser: async () => ({
        data: {
          user: { id: current.user.id, email_confirmed_at: "2037-01-01" },
        },
        error: null,
      }),
    },
  } as unknown as ConstructorParameters<typeof CoreServer>[0];
  const original = globalThis.fetch;
  const key = "sb_publishable_TEST_ONLY_CONFIGURATION";
  const binding = {
    userID: "TEST_ONLY_ACCOUNT_A",
    sessionID: "TEST_ONLY_SESSION_A",
  };
  globalThis.fetch = async (_url, init) => {
    writes++;
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bearer " + first.access_token,
    );
    current = {
      user: { id: "TEST_ONLY_ACCOUNT_B" },
      access_token:
        "x." +
        btoa(JSON.stringify({ session_id: "TEST_ONLY_SESSION_B" })) +
        ".x",
    };
    return new Response("{}", { status: 200 });
  };
  try {
    const server = new CoreServer(sdk, "http://127.0.0.1:55873");
    current = { ...first, user: { id: "TEST_ONLY_ACCOUNT_B" } };
    await assert.rejects(
      server.changeRecoveryPassword(
        "SYNTHETIC_TEST_VALUE",
        binding,
        key,
        () => valid,
      ),
      /changed/,
    );
    assert.equal(writes, 0);
    current = first;
    valid = false;
    await assert.rejects(
      server.changeRecoveryPassword(
        "SYNTHETIC_TEST_VALUE",
        binding,
        key,
        () => valid,
      ),
      /changed/,
    );
    assert.equal(writes, 0);
    valid = true;
    await server.changeRecoveryPassword(
      "SYNTHETIC_TEST_VALUE",
      binding,
      key,
      () => valid,
    );
    assert.equal(writes, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("result/plan read failures are not uncertain saves; mutation failures remain uncertain", async () => {
  const client = {
    auth: {
      getUser: async () => ({
        data: { user: { id: "TEST_ONLY_USER" } },
        error: null,
      }),
    },
    rpc: async (name: string) =>
      name === "team_access"
        ? {
            data: {
              team_id: "TEST_ONLY_TEAM",
              capabilities: [],
              access_revision: 1,
            },
            error: null,
          }
        : Promise.reject(new TypeError("TEST ONLY lost response")),
  } as unknown as CoreServer["client"];
  const server = new CoreServer(client);
  await assert.rejects(
    server.command("TEST_ONLY_TEAM", "web_results", {}),
    (error: unknown) =>
      error instanceof ServerError &&
      !error.uncertain &&
      error.message.includes("load"),
  );
  await assert.rejects(
    server.command("TEST_ONLY_TEAM", "web_plan_list", {}),
    (error: unknown) => error instanceof ServerError && !error.uncertain,
  );
  await assert.rejects(
    server.command("TEST_ONLY_TEAM", "stats_save_draft", {}),
    (error: unknown) => error instanceof ServerError && error.uncertain,
  );
});

test("private file response bounds include undeclared streams, declared mismatch and cancellation", async () => {
  const { readFileResponse } = await import("./server.ts");
  assert.deepEqual(
    [...(await readFileResponse(new Response(new Uint8Array([1, 2, 3])), 3))],
    [1, 2, 3],
  );
  await assert.rejects(
    readFileResponse(new Response(new Uint8Array([1, 2, 3])), 2),
    /size/,
  );
  await assert.rejects(
    readFileResponse(
      new Response(new Uint8Array([1]), { headers: { "Content-Length": "2" } }),
      3,
    ),
    /incomplete/,
  );
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull() {},
    cancel() {
      cancelled = true;
    },
  });
  const controller = new AbortController();
  const pending = readFileResponse(new Response(stream), 10, controller.signal);
  controller.abort();
  await assert.rejects(pending);
  assert.equal(cancelled, true);
});

test("signup names and requested roles are bounded untrusted profile data", () => {
  assert.deepEqual(
    applicantDetails("  TEST ONLY  ", " Applicant ", "manager"),
    {
      first_name: "TEST ONLY",
      last_name: "Applicant",
      requested_role: "manager",
    },
  );
  for (const fields of [
    ["", "Applicant", "player"],
    ["TEST ONLY", "   ", "coach"],
    ["TEST\nONLY", "Applicant", "player"],
    ["TEST ONLY", "Applicant", "owner"],
    ["x".repeat(81), "Applicant", "coach"],
  ])
    assert.throws(() =>
      applicantDetails(...(fields as [string, string, string])),
    );
});

test("admission binds its verified token rather than a replacement browser account", async () => {
  const saved = globalThis.fetch,
    key = "a." + btoa(JSON.stringify({ role: "anon" })) + ".b";
  let current = {
    user: { id: "SYNTHETIC-A" },
    access_token: "SYNTHETIC-A-TOKEN",
  };
  const client = {
    auth: {
      getSession: async () => ({ data: { session: current }, error: null }),
      getUser: async (token: string) => {
        assert.equal(token, "SYNTHETIC-A-TOKEN");
        current = {
          user: { id: "SYNTHETIC-B" },
          access_token: "SYNTHETIC-B-TOKEN",
        };
        return {
          data: {
            user: { id: "SYNTHETIC-A", email_confirmed_at: "2037-01-01" },
          },
          error: null,
        };
      },
    },
  };
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(
        String(url),
        "http://127.0.0.1:55873/rest/v1/rpc/web_request_access",
      );
      assert.equal(
        new Headers(options?.headers).get("Authorization"),
        "Bearer SYNTHETIC-A-TOKEN",
      );
      assert.deepEqual(JSON.parse(String(options?.body)), {
        p_first_name: "TEST ONLY",
        p_last_name: "Applicant",
        p_requested_role: "manager",
      });
      return Response.json({
        has_access: false,
        configured: true,
        request: { id: "SYNTHETIC-request", status: "pending", revision: 1 },
      });
    };
    const server = new CoreServer(
      client as never,
      "http://127.0.0.1:55873",
      key,
    );
    const result = await server.admission(
      applicantDetails("TEST ONLY", "Applicant", "manager"),
    );
    assert.equal(result.request?.id, "SYNTHETIC-request");
  } finally {
    globalThis.fetch = saved;
  }
});
test("admission does not advertise a dispatched request as successful after account change", async () => {
  const saved = globalThis.fetch,
    key = "a." + btoa(JSON.stringify({ role: "anon" })) + ".b";
  const client = {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            user: { id: "SYNTHETIC-A" },
            access_token: "SYNTHETIC-TOKEN",
          },
        },
        error: null,
      }),
      getUser: async () => ({
        data: { user: { id: "SYNTHETIC-A", email_confirmed_at: "2037-01-01" } },
        error: null,
      }),
    },
  };
  const server = new CoreServer(client as never, "http://127.0.0.1:55873", key);
  try {
    globalThis.fetch = async () => {
      server.epoch++;
      return Response.json({
        has_access: false,
        configured: true,
        request: null,
      });
    };
    await assert.rejects(
      server.admission(applicantDetails("TEST ONLY", "Applicant", "coach")),
      (e) => e instanceof ServerError && e.uncertain,
    );
  } finally {
    globalThis.fetch = saved;
  }
});
test("notification uses the captured account token and never retries an unknown reply", async () => {
  const saved = globalThis.fetch,
    key = "a." + btoa(JSON.stringify({ role: "anon" })) + ".b",
    request = "11111111-1111-4111-8111-111111111111";
  const client = {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            user: { id: "TEST_ONLY_A" },
            access_token: "TEST_ONLY_TOKEN",
          },
        },
        error: null,
      }),
      getUser: async (token: string) => {
        assert.equal(token, "TEST_ONLY_TOKEN");
        return { data: { user: { id: "TEST_ONLY_A" } }, error: null };
      },
    },
  };
  const server = new CoreServer(client as never, "http://127.0.0.1:55873", key);
  let calls = 0;
  try {
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.equal(
        String(url),
        "http://127.0.0.1:55873/functions/v1/teamstats-access-notice",
      );
      assert.equal(
        new Headers(init?.headers).get("Authorization"),
        "Bearer TEST_ONLY_TOKEN",
      );
      assert.deepEqual(JSON.parse(String(init?.body)), { request_id: request });
      return Response.json({ state: "manual_review" });
    };
    assert.equal(await server.notifyAccess(request), "manual_review");
    globalThis.fetch = async () => {
      calls++;
      throw Error("unknown transport result");
    };
    await assert.rejects(
      server.notifyAccess(request),
      (e) => e instanceof ServerError && e.uncertain,
    );
    assert.equal(calls, 2);
    await assert.rejects(server.notifyAccess("invalid"));
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = saved;
  }
});

test("box attempts translate to legacy misses while missing makes cannot reach a team save", () => {
  const player = {
    id: "synthetic",
    name: "TEST ONLY",
    number: "0",
    version: 1,
  };
  const encode = (entry: Record<string, string>) =>
    encodeRecords(
      { box: { [player.id]: entry }, paint: {}, ours: [], opponent: [] },
      "box_scores",
      "g",
      [player],
    );
  assert.deepEqual(
    encode({
      twosAttempts: "5",
      twosMade: "2",
      threesMade: "0",
      freeThrowsMissed: "0",
    }),
    [
      {
        gameID: "g",
        playerID: player.id,
        values: {
          twosMade: 2,
          twosMissed: 3,
          threesMade: 0,
          freeThrowsMissed: 0,
        },
      },
    ],
  );
  assert.deepEqual(encode({ twosAttempts: "0", twosMade: "0" }), [
    {
      gameID: "g",
      playerID: player.id,
      values: { twosMade: 0, twosMissed: 0 },
    },
  ]);
  assert.throws(
    () => encode({ twosAttempts: "0", twosMade: "" }),
    /Enter twos made or clear attempts/,
  );
  assert.throws(
    () => encode({ threesAttempts: "1", threesMade: "2" }),
    /Makes cannot exceed attempts/,
  );
  assert.throws(
    () =>
      encode({
        freeThrowsAttempts: "2",
        freeThrowsMade: "1",
        freeThrowsMissed: "0",
      }),
    /disagree with saved misses/,
  );
});

test("opponent shooting preserves partial counts, explicit zero and version-bound recovery", () => {
  assert.equal(encodeOpponentBox({ twosMade: "" }), null);
  assert.deepEqual(encodeOpponentBox({ twosMade: "0", freeThrowsAttempts: "3" }), { twosMade: 0, freeThrowsAttempts: 3 });
  assert.throws(() => encodeOpponentBox({ threesMade: "2", threesAttempts: "1" }));
  assert.throws(() => encodeOpponentBox({ points: "1" }));
  const v = { id: "published-box", team_id: "t", game_id: "g", dataset_id: "d", dataset_type: "box_scores",
    author_user_id: "a", revision: 2, status: "published", records: [], covered_roster: [],
    base_published_version_id: null, opponent_box: { twosMade: 0 } } satisfies Version;
  assert.deepEqual(decodeManual([v], "g").opponentBox, { twosMade: "0" });
  assert.throws(() => decodeManual([v], "other-game"));
  const item = { result_id: v.id, records: [], covered_roster: [], opponent_box: v.opponent_box };
  const op = { actor: "a", name: "web_save_game_stats", args: { p_game_id: "g", p_items: [item] } };
  assert.ok(operationConfirmed(op, [v], []));
  assert.equal(operationConfirmed(op, [{ ...v, opponent_box: null }], []), false);
});
