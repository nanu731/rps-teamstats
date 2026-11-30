import { chooseSignedTeam, goToTeamPage } from "./team-navigation";
import { test, expect, type Page } from "@playwright/test";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { newSession } from "../src/domain.ts";
const path =
  process.env.TEAMSTATS_LOCAL_FIXTURE ??
  "../.scratch/teamstats-web/actual-fixture.local.json";
const fixture = existsSync(path)
  ? JSON.parse(readFileSync(path, "utf8"))
  : null;
test.use({ actionTimeout: 10000 });
test.skip(
  !fixture,
  "Requires private synthetic isolated Auth/PostgREST fixture.",
);

const evidence = process.env.TEAMSTATS_EVIDENCE;
async function shot(page: Page, name: string) {
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: evidence + "/" + name + ".png",
      fullPage: true,
    });
  }
}
function safeFixture() {
  if (
    !fixture?.syntheticOnly ||
    new URL(fixture.apiRoot).hostname !== "127.0.0.1"
  )
    throw Error("Isolated synthetic fixture required");
}
async function signed(page: Page, role = "owner", pending?: unknown) {
  safeFixture();
  const account = fixture.actors[role];
  if (account.session.expires_at < Date.now() / 1000 + 60)
    throw Error("Local synthetic session needs private refresh");
  await page.addInitScript(
    ({ f, account, pending }) => {
      localStorage.setItem(
        "teamstats-web-public-config",
        JSON.stringify({ url: f.apiRoot, key: f.publishableKey }),
      );
      if (window.name !== "teamstats-test-account-switched") {
        localStorage.setItem(
          "teamstats-web-auth:" + f.apiRoot,
          JSON.stringify(account.session),
        );
      }
      if (pending)
        sessionStorage.setItem(
          `teamstats-web-session-buffer:${encodeURIComponent(f.apiRoot)}:${f.team}:${account.id}:pending`,
          JSON.stringify({
            actor: account.id,
            team: f.team,
            operation: pending,
          }),
        );
    },
    { f: fixture, account, pending },
  );
  await page.goto("/");
  await chooseSignedTeam(page, fixture.team);
  await goToTeamPage(page, "Practices");
  await expect(page.locator(".web-sessions")).toBeVisible();
}
async function rpc(role: string, name: string, args: Record<string, unknown>) {
  safeFixture();
  const r = await fetch(fixture.apiRoot + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {
      apikey: fixture.publishableKey,
      Authorization: "Bearer " + fixture.actors[role].session.access_token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  if (!r.ok)
    throw Error("Isolated signed RPC failed: " + r.status + " " + name);
  const body = await r.text();
  return body ? JSON.parse(body) : null;
}
test("uncommitted create survives remount and retries the identical retained command once", async ({
  page,
}) => {
  const s = newSession(
    "practice",
    "TEST ONLY interrupted create " + randomUUID().slice(0, 8),
    "2037-01-01",
    [],
  );
  const { manual, clock, ...snapshot } = s;
  void manual;
  void clock;
  const pending = {
    id: randomUUID(),
    action: "create",
    session: s.id,
    revision: 0,
    document: { schema: 1, session: snapshot },
    argument: {},
  };
  await signed(page, "owner", pending);
  await page
    .getByRole("button", {
      name: "Check change status",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry this same change" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Retry this same change" }).click();
  await expect(
    page.getByText(/Practice created|Shot chart created/),
  ).toBeVisible();
  const state = await rpc("owner", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: s.id,
  });
  expect(state.session.revision).toBe(1);
  expect(state.document.session.title).toBe(s.title);
  expect(
    await page.evaluate(() =>
      Object.keys(sessionStorage).filter((k) => k.endsWith(":pending")),
    ),
  ).toEqual([]);
});

test("lost administration reply reconciles the actual target before enabling another command", async ({
  page,
}) => {
  await signed(page);
  await goToTeamPage(page, "Settings");
  await page.getByRole("button", { name: "Team members", exact: true }).click();
  await page.getByText("Advanced permissions", {exact:true}).click();
  await shot(page, "desktop-shared-owner-administration");
  await page
    .getByRole("combobox", { name: "Existing active member", exact: true })
    .selectOption(fixture.actors.viewer.id);
  await page
    .getByRole("combobox", { name: "Access to give or remove", exact: true })
    .selectOption("sessions.clock");
  let applied = 0;
  await page.route(
    "**/rpc/team_set_capability",
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      applied++;
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page
    .getByRole("button", { name: "Allow selected access", exact: true })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Allow access", exact: true }).click();
  await expect(
    page.getByText("This access change could not be confirmed.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Allow selected access",
      exact: true,
    }),
  ).toBeDisabled();
  // Simulate an expired readback without changing the actual synthetic grant.
  await page.route("**/rest/v1/capability_grants?**", async (route) => {
    const response = await route.fetch();
    const rows = await response.json();
    await route.fulfill({
      response,
      json: rows.map((row: object) => ({
        ...row,
        expires_at: "2000-01-01T00:00:00Z",
      })),
    });
  });
  await page
    .getByRole("button", {
      name: "Check current access",
      exact: true,
    })
    .click();
  await expect(
    page.getByText(
      /This permission was granted with an end date and may have expired/,
    ),
  ).toBeVisible();
  expect(applied).toBe(1);
  await page
    .getByRole("button", {
      name: "I checked access; allow another change",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("button", {
      name: "Remove selected access",
      exact: true,
    }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Remove selected access", exact: true })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove access", exact: true }).click();
  await expect(page.getByText(/Team access updated/)).toBeVisible();
  expect(
    await page.evaluate(() =>
      Object.keys(sessionStorage).filter((k) =>
        k.startsWith("teamstats-web-admin-pending:"),
      ),
    ),
  ).toEqual([]);
});

async function recovery(page: Page) {
  const summary = page.getByText("Saved and unsaved entries", { exact: true });
  if (await summary.evaluate((e) => !e.parentElement?.hasAttribute("open")))
    await summary.click();
}
async function openGameCharts(page: Page) {
  await goToTeamPage(page, "Games");
  const gameRow = page
    .getByRole("button")
    .filter({ has: page.getByText(fixture.gameRow.opponent, { exact: true }) });
  const publishedGame = page.getByRole("combobox", {
    name: "Game",
    exact: true,
  });
  await expect(gameRow.or(publishedGame)).toBeVisible();
  if (await publishedGame.isVisible()) {
    await publishedGame.selectOption(fixture.game);
    await page
      .getByRole("button", { name: "Browse game chart history", exact: true })
      .click();
    return;
  }
  await gameRow.click();
  await page
    .getByRole("button", { name: "Game shot recording", exact: true })
    .click();
}
const practiceDates = new Map<string,string>();
const dateHeading = (date:string) => new Date(date+"T12:00:00").toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric",year:"numeric"});
async function openShared(
  page: Page,
  title: string,
  kind: "practice" | "game" = "practice",
) {
  const date = practiceDates.get(title);
  if (kind === "practice" && date) {
    await page.locator(".practice-date-row").filter({has:page.locator(`time[datetime="${date}"]`)}).click();
    await expect(page.getByRole("heading",{name:dateHeading(date),exact:true})).toBeVisible();
    return;
  }
  if (kind === "game") await openGameCharts(page);
  await page
    .getByRole("button", { name: new RegExp("^" + title + " ") })
    .click();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
}
async function createShared(
  page: Page,
  kind: "practice" | "game",
  title: string,
) {
  if (kind === "game") {
    await openGameCharts(page);
    const form = page.getByRole("region", { name: "Set up shot recording" });
    await expect(form.or(page.getByRole("button", { name: "Add another shot chart" }))).toBeVisible();
    if (!(await form.isVisible())) await page.getByRole("button", { name: "Add another shot chart" }).click();
    await page
      .getByRole("textbox", { name: "Chart name", exact: true })
      .fill(title);
  } else {
    await page.getByRole("button", { name: "Add practice", exact: true }).click();
    const date = new Date(Date.UTC(2050,0,1) + Math.floor(Math.random()*36500)*86400000).toISOString().slice(0,10);
    practiceDates.set(title,date);
    await page.getByLabel("Date",{exact:true}).fill(date);
  }
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/rpc/web_session_command") &&
      r.request().postDataJSON()?.p_action === "create_shared",
  );
  await page
    .getByRole("button", {
      name:
        kind === "practice" ? "Create practice" : "Create team shot chart",
      exact: true,
    })
    .click();
  const r = await response;
  expect(r.ok()).toBe(true);
  const result = await r.json();
  await expect(
    page.getByText(/Practice created|Shot chart created/),
  ).toBeVisible();
  return result.session.id as string;
}
async function assign(page: Page, recorder = "recorder") {
  const settings = page.getByText("Assign recording staff", {
    exact: true,
  });
  if (await settings.evaluate((e) => !e.parentElement?.hasAttribute("open")))
    await settings.click();
  await page
    .getByRole("combobox", { name: "Recorder", exact: true })
    .selectOption(fixture.actors[recorder].id);
  const clockOperator = page.getByRole("combobox", { name: "Clock operator", exact: true });
  await expect(clockOperator).toHaveCount(0);
  await page
    .getByRole("button", { name: "Assign recorder", exact: true })
    .click();
  await expect(
    page.getByText(/Recorder assigned/),
  ).toBeVisible();
}
test("one staff save shares the plan and results, and a second save corrects the player view", async ({
  page,
  browser,
}) => {
  await signed(page, "coach");
  const title = "TEST ONLY practice journey " + randomUUID().slice(0, 8);
  const session = await createShared(page, "practice", title);
  await page.getByText("Practice notes", {exact: true}).click();
  await page
    .getByRole("textbox", {
      name: "Practice instructions (optional)",
      exact: true,
    })
    .fill(
      "TEST ONLY protocol: observed station totals; synthetic fixture only.",
    );
  await page.getByLabel("Activity name").fill("TEST ONLY station work");
  await page.getByRole("button", { name: "Add activity", exact: true }).click();
  await page.locator(".plan-item-options > summary").last().click();
  await page.getByLabel("Minutes", { exact: true }).fill("12");
  await page
    .getByLabel("Coach’s instructions", { exact: true })
    .fill("TEST ONLY synthetic observations, no coach protocol implied.");
  await page
    .getByRole("button", { name: "Save to team", exact: true })
    .click();
  await expect(page.getByText(/Saved to team/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Share saved builder plan" })).toHaveCount(0);
  const sharedPlan = await rpc("viewer", "web_plan_list", { p_team_id: fixture.team, p_practice_id: session });
  expect(sharedPlan.find((item: { is_current: boolean }) => item.is_current)?.builder.plan[0].name).toBe("TEST ONLY station work");
  await shot(page, "desktop-shared-practice-plan");
  await assign(page);
  // Start from historical station data to exercise existing schools' saved practices.
  const previous = await rpc("recorder", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  const legacyPlayer = previous.document.session.players[0].id;
  previous.document.session.shooting[legacyPlayer] = {
    "0": { made: "", attempts: "" },
  };
  previous.document.session.ft[legacyPlayer] = { made: "", attempts: "" };
  await sessionCommand("recorder", "save", session, previous.document, {
    assignment_revision: previous.session.assignment_revision,
  });
  const recorder = await browser.newPage();
  await signed(recorder, "recorder");
  await openShared(recorder, title);
  await recorder.getByRole("button", { name: "Shooting", exact: true }).click();
  await recorder
    .getByRole("button", { name: "Nine-spot shooting", exact: true })
    .click();
  await recorder.getByLabel("Spot 1 makes", { exact: true }).fill("0");
  await recorder.getByLabel("Spot 1 attempts", { exact: true }).fill("0");
  await recorder
    .getByRole("button", { name: "Free throws", exact: true })
    .click();
  await recorder.getByLabel("Free-throw makes", { exact: true }).fill("1");
  await recorder.getByLabel("Free-throw attempts", { exact: true }).fill("2");
  await recorder
    .getByRole("button", { name: "Save to team", exact: true })
    .click();
  await expect(recorder.getByText(/Saved to team/)).toBeVisible();
  const saved = await rpc("recorder", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  const player = saved.document.session.players[0].id;
  expect(saved.document.session.shooting[player]["0"]).toEqual({
    made: "0",
    attempts: "0",
  });
  expect(saved.document.session.shooting[player]["1"]).toBeUndefined();
  expect(saved.document.session.ft[player]).toEqual({
    made: "1",
    attempts: "2",
  });
  await recorder.setViewportSize({ width: 390, height: 844 });
  await shot(recorder, "phone-shared-practice-entry");
  await recovery(recorder);
  await recorder
    .getByRole("button", { name: "Reload saved entries", exact: true })
    .click();
  await recorder.getByRole("button", { name: "Shooting", exact: true }).click();
  await recorder
    .getByRole("button", { name: "Nine-spot shooting", exact: true })
    .click();
  await expect(
    recorder.getByLabel("Spot 1 makes", { exact: true }),
  ).toHaveValue("0");
  await expect(recorder.getByRole("button", { name: /Send for review|Request a correction/ })).toHaveCount(0);
  const viewer = await browser.newPage();
  await signed(viewer, "viewer");
  await openShared(viewer, title);
  await expect(
    viewer
      .locator(".session-banner")
      .getByText("Shared with team", { exact: true }),
  ).toBeVisible();
  await expect(
    viewer.getByRole("button", {
      name: "Save to team",
      exact: true,
    }),
  ).toHaveCount(0);
  await viewer.waitForResponse(
    (r) => r.url().endsWith("/rpc/web_session_state"),
    { timeout: 8000 },
  );
  await expect(
    viewer.getByRole("heading", { name: "Practice observations", exact: true }),
  ).toBeVisible();
  const accepted = await rpc("viewer", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  expect(accepted.document_scope).toBe("accepted");
  await expect(viewer.locator(".clock-strip")).toHaveCount(0);
  await viewer
    .getByRole("combobox", { name: "Player", exact: true })
    .selectOption(fixture.roster[1]);
  await expect(
    viewer
      .getByRole("region", { name: "Practice shooting results", exact: true })
      .locator("tbody tr"),
  ).toHaveCount(1);
  await expect(
    viewer
      .getByRole("region", { name: "Practice shooting results", exact: true })
      .locator("tbody tr"),
  ).toContainText("TEST ONLY Web Player B");
  await viewer
    .getByRole("combobox", { name: "Player", exact: true })
    .selectOption("all");
  await viewer.setViewportSize({ width: 1024, height: 768 });
  await viewer.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await shot(viewer, "tablet-shared-practice-accepted-dark");
  await recovery(recorder);
  await recorder
    .getByRole("button", { name: "Reload saved entries", exact: true })
    .click();
  await recorder.getByRole("button", { name: "Free throws", exact: true }).click();
  await recorder.getByLabel("Free-throw makes", { exact: true }).fill("2");
  await recorder.getByRole("button", { name: "Save to team", exact: true }).click();
  await expect(recorder.getByRole("status").filter({ hasText: "Saved to team." })).toBeVisible();
  const corrected = await rpc("viewer", "web_session_state", { p_team_id: fixture.team, p_session_id: session });
  expect(corrected.document.session.ft[player]).toEqual({ made: "2", attempts: "2" });
  expect(corrected.session.accepted_snapshot_id).not.toBe(accepted.session.accepted_snapshot_id);
  await Promise.all([recorder.close(), viewer.close()]);
});

test("assigned recorder advances the quarter and saves a shared shot without a clock", async ({
  page,
  browser,
}) => {
  await signed(page);
  const title = "TEST ONLY game capture " + randomUUID().slice(0, 8);
  const session = await createShared(page, "game", title);
  await assign(page);
  const recorder = await browser.newPage({ viewport: { width: 1024, height: 590 }, hasTouch: true });
  await signed(recorder, "recorder");
  await openShared(recorder, title, "game");
  await recorder.getByRole("button", { name: "Next quarter" }).click();
  await expect(recorder.getByText("Quarter 2", { exact: true })).toBeVisible();
  await recorder.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await recorder.getByRole("img", { name: /Schematic court/ }).tap({ position: { x: 150, y: 170 } });
  await recorder.getByRole("button", { name: "3 points", exact: true }).tap();
  const make = recorder.getByRole("button", { name: "Make", exact: true });
  const miss = recorder.getByRole("button", { name: "Miss", exact: true });
  const status = recorder.locator(".capture-save");
  await make.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(make).toBeInViewport();
  await expect(miss).toBeInViewport();
  await expect(status).toBeInViewport();
  let release!: () => void;
  const delay = new Promise<void>((resolve) => { release = resolve; });
  let writes = 0;
  await recorder.route("**/rpc/web_session_command", async (route) => {
    expect(route.request().postDataJSON().p_action).toBe("save_shared");
    expect((await route.fetch()).ok()).toBe(true);
    writes++;
    await delay;
    await route.abort("failed");
  }, { times: 1 });
  try {
    await make.focus();
    await make.press("Enter");
    await expect(status.getByRole("status")).toContainText("Saving");
    await expect(make).toBeFocused();
    await expect(status.getByRole("button", { name: "Check change status" })).toBeDisabled();
    if (evidence) await recorder.screenshot({ path: evidence + "/short-recorder-pending.png" });
    expect((await make.boundingBox())!.y + (await make.boundingBox())!.height).toBeLessThan((await status.boundingBox())!.y);
  } finally { release(); }
  await expect(status.getByRole("status")).toContainText("Save unconfirmed");
  const check = status.getByRole("button", { name: "Check change status" });
  await expect(check).toBeInViewport({ ratio: 1 });
  if (evidence) await recorder.screenshot({ path: evidence + "/short-recorder-unconfirmed.png" });
  const recoveryJump = recorder.getByRole("link", { name: "Go to save status" });
  await recoveryJump.focus();
  await recoveryJump.press("Enter");
  await expect(status).toBeFocused();
  await check.focus();
  await check.press("Enter");
  await expect(status.getByRole("status")).toContainText("Saved to team.");
  await expect(status).toBeFocused();
  await expect(make).toBeDisabled();
  expect(writes).toBe(1);
  await recorder.evaluate(() => { document.documentElement.style.fontSize = ""; });
  const saved = await rpc("recorder", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  expect(saved.document.session.changes).toHaveLength(1);
  expect(saved.document.session.changes[0].after.value).toBe(3);
  expect(saved.document.session.quarter).toBe("Quarter 2");
  expect(saved.document.session.changes[0].after).toMatchObject({period: "Quarter 2", clock: null});
  await recorder
    .getByRole("button", { name: "Free throw missed", exact: true })
    .click();
  await expect(
    recorder.getByText(/Player A · FT miss/, { exact: false }),
  ).toBeVisible();
  await recorder
    .getByRole("button", { name: "Undo last change", exact: true })
    .click();
  await expect(recorder.getByText(/Saved to team/)).toBeVisible();
  const after = await rpc("recorder", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  expect(after.document.session.changes.length).toBe(3);
  expect(after.document.session.changes[2].undoOf).toBe(
    after.document.session.changes[1].id,
  );
  await recorder.setViewportSize({ width: 390, height: 844 });
  await shot(recorder, "phone-shared-game-capture");
  await expect(recorder.getByRole("button", { name: "Send for review" })).toHaveCount(0);
  const viewer = await browser.newPage();
  await signed(viewer, "viewer");
  await openShared(viewer, title, "game");
  await expect(
    viewer.getByRole("heading", { name: "Shot-chart results", exact: true }),
  ).toBeVisible();
  await expect(
    viewer.getByText("Shared with team · recorded attempts only", {
      exact: true,
    }),
  ).toBeVisible();
  await viewer.setViewportSize({ width: 1024, height: 768 });
  expect(
    await viewer.evaluate(() => document.documentElement.scrollWidth),
  ).toBe(1024);
  const ledger = viewer.getByRole("region", { name: "Recorded-shot totals" });
  const scrollRight = viewer.getByRole("button", {
    name: "Scroll Recorded-shot totals right",
    exact: true,
  });
  if (await ledger.evaluate((el) => el.scrollWidth > el.clientWidth))
    await scrollRight.click();
  else await expect(scrollRight).toHaveCount(0);
  await expect(
    viewer.getByRole("columnheader", { name: "Observed %", exact: true }),
  ).toBeInViewport();
  await expect(viewer.locator(".clock-strip")).toHaveCount(0);
  await shot(viewer, "tablet-shared-game-accepted");
  const accepted = await rpc("viewer", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  expect(accepted.document_scope).toBe("accepted");
  expect(accepted.document.session.changes).toHaveLength(3);
  await Promise.all([
    recorder.close(),
    viewer.close(),
  ]);
});

async function sessionCommand(
  role: string,
  action: string,
  session: string,
  document: unknown = null,
  argument: Record<string, unknown> = {},
) {
  const state = await rpc(role, "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  const access = await rpc(role, "team_access", { p_team_id: fixture.team });
  return rpc(role, "web_session_command", {
    p_team_id: fixture.team,
    p_operation_id: randomUUID(),
    p_action: action,
    p_session_id: session,
    p_expected_revision: state.session.revision,
    p_expected_access_revision: access.access_revision,
    p_document: document,
    p_argument: argument,
  });
}
test("dirty working buffer is never relabeled accepted when server visibility falls back", async ({
  page,
  browser,
}) => {
  await signed(page);
  const title = "TEST ONLY visibility fallback " + randomUUID().slice(0, 8);
  const session = await createShared(page, "practice", title);
  await assign(page);
  const original = await rpc("recorder", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  const player = original.document.session.players[0].id;
  original.document.session.ft[player] = { made: "0", attempts: "0" };
  await sessionCommand("recorder", "save", session, original.document, {
    assignment_revision: original.session.assignment_revision,
  });
  await sessionCommand("recorder", "submit", session);
  await sessionCommand("reviewer", "review", session, null, { approve: true });
  await sessionCommand("recorder", "request_edit", session);
  await sessionCommand("reviewer", "reopen", session);
  const recorder = await browser.newPage();
  await signed(recorder, "recorder");
  await openShared(recorder, title);
  await recorder
    .getByRole("button", { name: "Free throws", exact: true })
    .click();
  await recorder.getByLabel("Free-throw makes", { exact: true }).fill("9");
  await sessionCommand("recorder", "submit", session);
  await sessionCommand("reviewer", "review", session, null, { approve: false });
  await sessionCommand("owner", "request_edit", session);
  await sessionCommand("reviewer", "reopen", session);
  await expect(
    recorder
      .locator(".session-banner")
      .getByText("Shared with team", { exact: true }),
  ).toBeVisible({
    timeout: 8000,
  });
  await expect(
    recorder.getByRole("cell", { name: "0 / 0", exact: true }),
  ).toBeVisible();
  await expect(
    recorder.getByRole("button", {
      name: "Save to team",
      exact: true,
    }),
  ).toHaveCount(0);
  const retained = await recorder.evaluate(
    ({ url, team, actor }) =>
      JSON.parse(
        sessionStorage.getItem(
          `teamstats-web-session-buffer:${encodeURIComponent(url)}:${team}:${actor}`,
        ) ?? "null",
      )?.session.ft,
    {
      url: fixture.apiRoot,
      team: fixture.team,
      actor: fixture.actors.recorder.id,
    },
  );
  expect(retained[player].made).toBe("9");
  await recorder.close();
});

test("committed save with a lost reply reconciles after remount without duplicate mutation", async ({
  page,
}) => {
  await signed(page);
  const title = "TEST ONLY lost reply " + randomUUID().slice(0, 8);
  const session = await createShared(page, "practice", title);
  await page.getByText("Practice notes", {exact: true}).click();
  await page
    .getByRole("textbox", {
      name: "Practice instructions (optional)",
      exact: true,
    })
    .fill("TEST ONLY retained protocol");
  let writes = 0;
  await page.route(
    "**/rpc/web_session_command",
    async (route) => {
      expect(route.request().postDataJSON().p_action).toBe("save_shared");
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      writes++;
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page
    .getByRole("button", { name: "Save to team", exact: true })
    .click();
  await expect.poll(() => writes).toBe(1);
  await expect(
    page.getByText(/We could not confirm whether this saved/),
  ).toBeVisible();
  await goToTeamPage(page, "Settings");
  await page.getByRole("dialog", {name: "Leave without saving?"}).getByRole("button", {name:"Leave without saving"}).click();
  await page.getByRole("button", { name: "Drafts on this device", exact: true }).click();
  await page.getByRole("button", { name: "Team", exact: true }).click();
  await chooseSignedTeam(page, fixture.team);
  await goToTeamPage(page, "Practices");
  await page
    .getByRole("button", {
      name: "Check change status",
      exact: true,
    })
    .click();
  await expect(page.getByText(/Saved to team/)).toBeVisible();
  const saved = await rpc("owner", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  expect(saved.session.revision).toBe(2);
  expect(saved.document.session.protocol).toBe("TEST ONLY retained protocol");
  expect(writes).toBe(1);
  expect(
    await page.evaluate(() =>
      Object.keys(sessionStorage).filter((k) => k.endsWith(":pending")),
    ),
  ).toEqual([]);
});

async function testGame() {
  const game = randomUUID();
  await rpc("manager", "stats_create_game", { p_team_id: fixture.team, p_game_id: game,
    p_date: "2037-01-01", p_opponent: "TEST ONLY manual " + game.slice(0,8), p_home_away: "home", p_game_type: "regularSeason" });
  return game;
}
async function enterGameStats(page: Page, game: string, role = "manager") {
  safeFixture();
  await page.addInitScript(({ api, key, session }) => {
    localStorage.setItem("teamstats-web-public-config", JSON.stringify({url: api, key}));
    localStorage.setItem("teamstats-web-auth:" + api, JSON.stringify(session));
  }, {api:fixture.apiRoot, key:fixture.publishableKey, session:fixture.actors[role].session});
  await page.goto("/#team/" + fixture.team + "/review/" + game);
  await page.getByRole("button", {name:"Enter stats",exact:true}).click();
  await page.getByRole("button", {name:"Open stat sheet",exact:true}).click();
}
test("manual game saves independently share box scores, paired possessions and paint", async ({page}) => {
  const game = await testGame();
  const query = {p_team_id:fixture.team,p_game_id:game};
  for (const p_dataset_type of ["our_possessions","opponent_possessions","player_paint_touches"])
    await rpc("manager","stats_open_draft",{...query,p_dataset_type});
  await enterGameStats(page, game);
  await page.getByRole("button",{name:"Single player",exact:true}).click();
  await page.getByLabel("Assists",{exact:true}).fill("4");
  const save = page.getByRole("button",{name:"Save",exact:true});
  const saved = page.getByText("Saved. The team can see these stats.",{exact:true});
  await save.click();
  await expect(saved).toBeVisible();
  const box = (await rpc("player","web_results",query)).versions;
  expect(box.map((v:{dataset_type:string})=>v.dataset_type)).toEqual(["box_scores"]);
  expect(box[0].records.some((r:{values:{assists?:number}})=>r.values.assists===4)).toBe(true);
  const sheet = page.getByRole("combobox",{name:"Stat sheet",exact:true});
  await sheet.selectOption("our_possessions");
  await page.getByRole("button",{name:"Open stat sheet",exact:true}).click();
  await page.getByRole("button",{name:"Add next our-team possession",exact:true}).click();
  await page.getByRole("button",{name:"Add next opponent possession",exact:true}).click();
  await page.getByRole("button",{name:"Add next opponent possession",exact:true}).click();
  await save.click();
  await expect(saved).toBeVisible();
  const paired = (await rpc("player","web_results",query)).versions;
  expect(paired.find((v:{dataset_type:string})=>v.dataset_type==="our_possessions").records).toHaveLength(1);
  expect(paired.find((v:{dataset_type:string})=>v.dataset_type==="opponent_possessions").records).toHaveLength(2);
  await sheet.selectOption("player_paint_touches");
  await page.getByRole("button",{name:"Open stat sheet",exact:true}).click();
  await page.getByRole("textbox",{name:/ paint touches$/i}).first().fill("0");
  await save.click();
  await expect(saved).toBeVisible();
  const result=(await rpc("player","web_results",query)).versions;
  expect(result).toHaveLength(4);
  const paint = result.find((v:{dataset_type:string})=>v.dataset_type==="player_paint_touches");
  expect(paint.records.some((r:{total:number|null})=>r.total===0)).toBe(true);
  expect(paint.records.some((r:{total:number|null})=>r.total===null)).toBe(true);
  expect(result.find((v:{dataset_type:string})=>v.dataset_type==="box_scores").id).toBe(box[0].id);
});

test("manual game save with a lost reply recovers after remount without another write", async ({page}) => {
  const game = await testGame();
  await enterGameStats(page,game);
  await page.getByRole("button",{name:"Single player",exact:true}).click();
  await page.getByLabel("Assists",{exact:true}).fill("4");
  let writes=0;
  await page.route("**/rpc/web_save_game_stats", async route => {
    writes++;
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort("failed");
  });
  await page.getByRole("button",{name:"Save",exact:true}).click();
  await expect(page.getByRole("button",{name:"Check save status",exact:true})).toBeVisible();
  await page.reload();
  await page.getByRole("button",{name:"Recover saved entries",exact:true}).click();
  await page.getByRole("button",{name:"Check save status",exact:true}).click();
  await expect(page.getByText(/The expected change was saved/)).toBeVisible();
  await page.getByRole("button",{name:"Single player",exact:true}).click();
  await expect(page.getByLabel("Assists",{exact:true})).toHaveValue("4");
  expect(writes).toBe(1);
  expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith("teamstats-manual-pending:")))).toEqual([]);
});

test("dirty shared navigation keeps editing when recovery storage is unavailable", async ({
  page,
}) => {
  await signed(page);
  const title = "TEST ONLY navigation " + randomUUID().slice(0, 8);
  await createShared(page, "practice", title);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (
        k.startsWith("teamstats-web-session-buffer:") &&
        !k.endsWith(":pending")
      )
        throw new DOMException("TEST ONLY storage unavailable");
      return original.call(this, k, v);
    };
  });
  await page.getByText("Practice notes", {exact: true}).click();
  await page
    .getByRole("textbox", {
      name: "Practice instructions (optional)",
      exact: true,
    })
    .fill("TEST ONLY only-in-memory input");
  await expect(
    page.getByText(/This browser could not back up your unsaved entries/),
  ).toBeVisible();
  await expect(
    page.getByText("Unsaved changes", { exact: true }),
  ).toBeVisible();
  const leave = page.getByRole("dialog", {name: "Leave without saving?"});
  await goToTeamPage(page, "My profile");
  await leave.getByRole("button", {name: "Keep editing"}).click();
  await expect(
    page.getByRole("textbox", {
      name: "Practice instructions (optional)",
      exact: true,
    }),
  ).toHaveValue("TEST ONLY only-in-memory input");
  await goToTeamPage(page, "Games");
  await leave.getByRole("button", {name: "Keep editing"}).click();
  await expect(
    page.getByRole("textbox", {
      name: "Practice instructions (optional)",
      exact: true,
    }),
  ).toHaveValue("TEST ONLY only-in-memory input");
});

test("actual SDK account switch and browser sign-out conceal the previous account workspace", async ({
  page,
}) => {
  test.skip(
    !fixture?.actors.switchviewer,
    "Requires a separate actual session for the existing synthetic viewer.",
  );
  await signed(page);
  const title = "TEST ONLY account boundary " + randomUUID().slice(0, 8);
  await createShared(page, "practice", title);
  const switched = await page.evaluate(
    async ({ url, key, session }) => {
      const { clientFor } = await import("/src/server.ts");
      const client = clientFor(url, key);
      const { error } = await client.auth.setSession({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
      });
      return !error;
    },
    {
      url: fixture.apiRoot,
      key: fixture.publishableKey,
      session: fixture.actors.switchviewer.session,
    },
  );
  expect(switched).toBe(true);
  await expect(page.locator(".shared-team")).not.toContainText(
    "Team owner · access verified",
  );
  await chooseSignedTeam(page, fixture.team);
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toHaveCount(0);
  await goToTeamPage(page, "Settings");
  await expect(
    page.getByRole("button", {
      name: "Team members",
      exact: true,
      includeHidden: true,
    }),
  ).toHaveCount(0);
  await goToTeamPage(page, "Practices");
  await openShared(page, title);
  await expect(
    page.getByRole("heading", {
      name: "Practice observations",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Save to team",
      exact: true,
    }),
  ).toHaveCount(0);
  await goToTeamPage(page, "My profile");
  await page
    .getByRole("button", { name: "Sign out of this browser", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Sign in or request team access",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

for (const kind of ["practice", "game"] as const)
  test(
    "actual signed " +
      kind +
      " collection accepts all four frozen template kinds and type switching",
    async ({ page, browser }) => {
      await signed(page);
      const title =
        "TEST ONLY " + kind + " templates " + randomUUID().slice(0, 8);
      if (kind === "game") {
        // Seed an older chart with rules before opening it in the current recorder.
        await page.route("**/rpc/web_session_command", async route => {
          const args = route.request().postDataJSON();
          if (args.p_action !== "create_shared") return route.continue();
          args.p_document.session.plan = ["count", "makes", "timed", "note"].map(kind => {
            const name = "TEST ONLY " + kind;
            return { id: randomUUID(), name, minutes: "", instructions: name,
              template: { id: randomUUID(), name, kind, definition: name, version: 1 } };
          });
          return route.continue({ postData: JSON.stringify(args) });
        });
      }
      const session = await createShared(page, kind, title);
      if (kind === "practice") {
        await page.getByRole("button", { name: "Activity stats", exact: true }).click();
        await page.getByText("Create a stat to track", { exact: true }).click();
        for (const type of ["count", "makes", "timed", "note"]) {
          await page
            .getByRole("textbox", { name: "Name", exact: true })
            .fill("TEST ONLY " + type);
          await page
            .getByRole("combobox", { name: "Type", exact: true })
            .selectOption(type);
          await page
            .getByRole("textbox", { name: "What counts?", exact: true })
            .fill(
              "TEST ONLY " + type + " observation rule, not a coaching protocol",
            );
          await page
            .getByRole("button", {
              name: "Add tracking rule",
              exact: true,
            })
            .click();
        }
        await page
          .getByRole("button", { name: "Save to team", exact: true })
          .click();
        await expect(page.getByText(/Saved to team/)).toBeVisible();
      } else {
        await expect(page.getByText("Add a game tracking rule", { exact: true })).toHaveCount(0);
      }
      await assign(page);
      const recorder = await browser.newPage();
      await signed(recorder, "recorder");
      await openShared(recorder, title, kind);
      if (kind === "practice")
        await recorder
          .getByRole("button", { name: "Activity stats", exact: true })
          .click();
      const chooser = recorder.getByRole("combobox", {
        name: kind === "practice" ? "Template" : "What to track",
        exact: true,
      });
      const select = async (type: string) =>
        chooser.selectOption({
          label: "TEST ONLY " + type + (kind === "game" ? " · rule 1" : ""),
        });
      const add = async () => {
        await recorder
          .getByRole("button", {
            name:
              kind === "practice" ? "Add observation" : "Record event",
            exact: true,
          })
          .click();
        if (kind === "game")
          await expect(recorder.getByText(/Saved to team/)).toBeVisible();
      };
      await select("count");
      await recorder
        .getByLabel(kind === "practice" ? "Count" : "Observed count", {
          exact: true,
        })
        .fill("5");
      await select("makes");
      await recorder
        .getByLabel(kind === "practice" ? "Makes" : "Event makes", {
          exact: true,
        })
        .fill("1");
      await recorder
        .getByLabel(kind === "practice" ? "Attempts" : "Event attempts", {
          exact: true,
        })
        .fill("2");
      await add();
      await select("note");
      await recorder
        .getByRole(kind === "practice" ? "textbox" : "textbox", {
          name:
            kind === "practice" ? "Observation note" : "What counts? / note",
          exact: true,
        })
        .fill("TEST ONLY note");
      await add();
      await select("timed");
      await recorder
        .getByLabel("Event time (seconds)", { exact: true })
        .fill("90");
      await add();
      await select("count");
      await recorder
        .getByLabel(kind === "practice" ? "Count" : "Observed count", {
          exact: true,
        })
        .fill("0");
      await add();
      if (kind === "practice") {
        await recorder
          .getByRole("button", {
            name: "Save to team",
            exact: true,
          })
          .click();
        await expect(recorder.getByText(/Saved to team/)).toBeVisible();
      }
      const saved = await rpc("recorder", "web_session_state", {
        p_team_id: fixture.team,
        p_session_id: session,
      });
      const observations =
        kind === "practice"
          ? saved.document.session.observations
          : saved.document.session.changes.map(
              (c: { after: unknown }) => c.after,
            );
      expect(
        observations.map(
          (o: { template: { kind: string } }) => o.template.kind,
        ),
      ).toEqual(["makes", "note", "timed", "count"]);
      expect(observations.map((o: { values: unknown }) => o.values)).toEqual([
        { made: "1", attempts: "2" },
        {},
        { count: "90" },
        { count: "0" },
      ]);
      await shot(recorder, kind + "-shared-typed-collection");
      await recorder.close();
    },
  );

test("manual game correction preserves historical published stats and distinguishes zero from missing", async ({page}) => {
  const game=await testGame();
  const query={p_team_id:fixture.team,p_game_id:game};
  // A box score published before the new Save workflow can be corrected by another staff member.
  let v=await rpc("manager","stats_open_draft",{...query,p_dataset_type:"box_scores"});
  const records=fixture.roster.map((playerID:string)=>({gameID:game,playerID,values:{assists:0,blocks:0}}));
  const coverage=fixture.roster.map((id:string)=>({id,version:1}));
  v=await rpc("manager","stats_save_draft",{p_team_id:fixture.team,p_version_id:v.id,p_expected_revision:v.revision,p_records:records,p_covered_roster:coverage});
  v=await rpc("manager","stats_complete",{p_team_id:fixture.team,p_version_id:v.id,p_expected_revision:v.revision,p_confirm_roster:true});
  v=await rpc("manager","stats_submit",{p_team_id:fixture.team,p_version_id:v.id,p_expected_revision:v.revision});
  await rpc("manager","stats_publish",{p_team_id:fixture.team,p_version_id:v.id,p_expected_revision:v.revision});
  await enterGameStats(page,game,"coach");
  await page.getByRole("button",{name:"Single player",exact:true}).click();
  await page.getByLabel("Blocks",{exact:true}).fill("");
  await page.getByLabel("Assists",{exact:true}).fill("1");
  await page.getByRole("button",{name:"Save",exact:true}).click();
  await expect(page.getByText("Saved. The team can see these stats.",{exact:true})).toBeVisible();
  const current=(await rpc("player","web_results",query)).versions[0];
  expect(current.id).not.toBe(v.id);
  expect(current.records.find((r:{values:{assists:number}})=>r.values.assists===1).values).not.toHaveProperty("blocks");
  await page.getByRole("button",{name:"History",exact:true}).click();
  await expect(page.getByRole("button",{name:"Request a correction",exact:true})).toHaveCount(0);
  const changed=page.locator(".version-list section").filter({hasText:"Correction · earlier results kept"});
  await changed.getByText("View saved stats and changes",{exact:true}).click();
  const changes=changed.getByRole("region",{name:"Correction changes",exact:true});
  await expect(changes.getByRole("row").filter({has:page.getByRole("cell",{name:"Blocks",exact:true})})).toContainText("0Not entered");
  await expect(changes.getByRole("row").filter({has:page.getByRole("cell",{name:"Assists",exact:true})})).toContainText("01");
});

test("shared Save stays in flow without covering the banner and works in a short viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 540 });
  await signed(page);
  const title = "TEST ONLY unobstructed Save " + randomUUID().slice(0, 8);
  const session = await createShared(page, "practice", title);
  const geometry = await page.evaluate(() => {
    const a = document
        .querySelector(".session-banner")!
        .getBoundingClientRect(),
      b = document.querySelector(".shared-save")!.getBoundingClientRect();
    return { bannerBottom: a.bottom, saveTop: b.top };
  });
  expect(geometry.saveTop).toBeGreaterThanOrEqual(geometry.bannerBottom);
  await page.getByText("Practice notes", {exact: true}).click();
  await page
    .getByRole("textbox", {
      name: "Practice instructions (optional)",
      exact: true,
    })
    .fill("TEST ONLY short viewport saved protocol");
  const save = page.getByRole("button", {
    name: "Save to team",
    exact: true,
  });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  await save.click();
  await expect(page.getByText(/Saved to team/)).toBeVisible();
  const state = await rpc("owner", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: session,
  });
  expect(state.document.session.protocol).toBe(
    "TEST ONLY short viewport saved protocol",
  );
  expect(state.session.revision).toBe(2);
  await page
    .getByRole("button", { name: "Back to practices", exact: true })
    .click();
  await openShared(page, title);
  await page.getByText("Practice notes", {exact: true}).click();
  await expect(
    page.getByRole("textbox", {
      name: "Practice instructions (optional)",
      exact: true,
    }),
  ).toHaveValue("TEST ONLY short viewport saved protocol");
  await shot(page, "phone-shared-short-viewport-save");
});

test("practice list opens a practice and game charts open from their game", async ({
  page,
}) => {
  await signed(page);
  const section = page.getByRole("region", {
    name: "Team practices",
    exact: true,
  });
  const practice = section
    .getByRole("button", { name: /Open practice/ })
    .first();
  const title = await practice.locator("strong").innerText();
  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, "shared-list-practice");
  await expect(
    page.getByRole("region", { name: "Game shot charts" }),
  ).toHaveCount(0);
  await practice.click();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Back to practices", exact: true })
    .click();
  await page.setViewportSize({ width: 1024, height: 900 });
  await openGameCharts(page);
  await expect(
    page.getByRole("region", { name: "Game shot charts" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Team practices" }),
  ).toHaveCount(0);
  await shot(page, "shared-list-game");
});

test("existing outsider and already signed-out synthetic session cannot read protected team data", async ({
  browser,
}) => {
  safeFixture();
  // The SDK sign-out journey invalidated switchviewer; no memberships or grants are changed here.
  for (const role of ["outsider", fixture.actors.switchviewer ? "switchviewer" : "signed-out"]) {
    const page = await browser.newPage();
    await page.addInitScript(
      ({ f, role }) => {
        localStorage.setItem(
          "teamstats-web-public-config",
          JSON.stringify({ url: f.apiRoot, key: f.publishableKey }),
        );
        if (role !== "signed-out") localStorage.setItem(
          "teamstats-web-auth:" + f.apiRoot,
          JSON.stringify(f.actors[role].session),
        );
      },
      { f: fixture, role },
    );
    await page.goto("/");
    if (role === "outsider")
      await expect(
        page.getByRole("heading", { name: "Preview — no team data", exact: true }),
      ).toBeVisible();
    else if (role === "signed-out")
      await expect(page.getByRole("heading", { name: "Sign in to TeamStats" })).toBeVisible();
    else
      await expect(page.getByRole("alert")).toContainText(
        "Your current sign-in or team access does not allow this action",
      );
    await expect(page.locator(".shared-team")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^(Save team draft|Save to team|Save)$/ }),
    ).toHaveCount(0);
    const response = await fetch(fixture.apiRoot + "/rest/v1/rpc/team_access", {
      method: "POST",
      headers: {
        apikey: fixture.publishableKey,
        ...(role === "signed-out" ? {} : { Authorization: "Bearer " + fixture.actors[role].session.access_token }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_team_id: fixture.team }),
    });
    expect([401, 403]).toContain(response.status);
    await page.close();
  }
});

test("synthetic capability and membership revocation conceal team data and restore original access", async ({
  page,
}) => {
  safeFixture();
  const headers = (role: string) => ({
    apikey: fixture.publishableKey,
    Authorization: "Bearer " + fixture.actors[role].session.access_token,
    "Content-Type": "application/json",
  });
  const read = async (path: string) => {
    const response = await fetch(fixture.apiRoot + "/rest/v1/" + path, {
      headers: headers("owner"),
    });
    expect(response.ok).toBe(true);
    return response.json();
  };
  // Removal revokes grants; only an ordinary synthetic member with no grants is safe to restore exactly.
  const team = await read(
    "teams?select=name,owner_auth_uuid&id=eq." + fixture.team,
  );
  expect(team[0].name).toMatch(/^TEST ONLY/);
  expect(team[0].owner_auth_uuid).toBe(fixture.actors.owner.id);
  const user = await fetch(fixture.apiRoot + "/auth/v1/user", {
    headers: headers("viewer"),
  });
  expect(user.ok).toBe(true);
  const identity = await user.json();
  expect(identity.id).toBe(fixture.actors.viewer.id);
  expect(identity.email).toMatch(/^test-only-web-.*@example\.invalid$/);
  const original = await rpc("viewer", "team_access", {
    p_team_id: fixture.team,
  });
  expect(original.is_owner).toBe(false);
  expect(original.capabilities).toEqual([]);
  const membership = await read(
    "team_memberships?select=status&team_id=eq." +
      fixture.team +
      "&user_id=eq." +
      identity.id,
  );
  expect(membership).toEqual([{ status: "active" }]);
  const grants = await read(
    "capability_grants?select=id&team_id=eq." +
      fixture.team +
      "&user_id=eq." +
      identity.id +
      "&revoked_at=is.null",
  );
  const envelopes = await read(
    "delegation_envelopes?select=id&team_id=eq." +
      fixture.team +
      "&delegate_user_id=eq." +
      identity.id +
      "&revoked_at=is.null",
  );
  expect(grants).toEqual([]);
  expect(envelopes).toEqual([]);
  const published = await read(
    "web_sessions?select=id&team_id=eq." +
      fixture.team +
      "&accepted_snapshot_id=not.is.null&limit=1",
  );
  expect(published).toHaveLength(1);
  const before = await rpc("viewer", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: published[0].id,
  });
  expect(before.document_scope).toBe("accepted");
  await signed(page, "viewer");
  const command = async (name: string, args: Record<string, unknown>) => {
    const access = await rpc("owner", "team_access", {
      p_team_id: fixture.team,
    });
    await rpc("owner", name, {
      p_team_id: fixture.team,
      p_user_id: identity.id,
      p_expected_access_revision: access.access_revision,
      ...args,
    });
  };
  let granted = false;
  let removed = false;
  try {
    granted = true;
    await command("team_set_capability", {
      p_capability: "sessions.clock",
      p_enabled: true,
    });
    expect(
      (await rpc("viewer", "team_access", { p_team_id: fixture.team }))
        .capabilities,
    ).toContain("sessions.clock");
    await command("team_set_capability", {
      p_capability: "sessions.clock",
      p_enabled: false,
    });
    granted = false;
    expect(
      (await rpc("viewer", "team_access", { p_team_id: fixture.team }))
        .capabilities,
    ).toEqual([]);
    removed = true;
    await command("team_set_membership", { p_status: "removed" });
    for (const [name, args] of [
      ["team_access", { p_team_id: fixture.team }],
      [
        "web_session_state",
        { p_team_id: fixture.team, p_session_id: published[0].id },
      ],
    ] as const) {
      const response = await fetch(fixture.apiRoot + "/rest/v1/rpc/" + name, {
        method: "POST",
        headers: headers("viewer"),
        body: JSON.stringify(args),
      });
      expect(response.status).toBe(403);
    }
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "No accessible teams", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".shared-team")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Save team draft", exact: true }),
    ).toHaveCount(0);
  } finally {
    if (granted)
      await command("team_set_capability", {
        p_capability: "sessions.clock",
        p_enabled: false,
      });
    if (removed) await command("team_set_membership", { p_status: "active" });
  }
  expect(
    (await rpc("viewer", "team_access", { p_team_id: fixture.team }))
      .capabilities,
  ).toEqual(original.capabilities);
  const after = await rpc("viewer", "web_session_state", {
    p_team_id: fixture.team,
    p_session_id: published[0].id,
  });
  expect(after.session.accepted_snapshot_id).toBe(
    before.session.accepted_snapshot_id,
  );
  expect(after.document).toEqual(before.document);
  await page.reload();
  await chooseSignedTeam(page, fixture.team);
  await goToTeamPage(page, "My profile");
  await expect(page.getByText("Account verified", { exact: true })).toBeVisible();
});

test("manual game Save waits for the server and prevents duplicate staff writes", async ({page}) => {
  const game=await testGame();
  await enterGameStats(page,game,"coach");
  await page.getByRole("button",{name:"Single player",exact:true}).click();
  const assists=page.getByLabel("Assists",{exact:true});
  await assists.fill("0");
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  let writes=0;
  await page.route("**/rpc/web_save_game_stats",async route=>{
    const response=await route.fetch();
    expect(response.ok()).toBe(true);
    writes++;
    await held;
    await route.fulfill({response});
  });
  const save=page.getByRole("button",{name:"Save",exact:true});
  await save.click();
  try {
    await expect.poll(()=>writes).toBe(1);
    await expect(save).toBeDisabled();
    await expect(assists).toBeDisabled();
    await expect(page.getByText("Saved. The team can see these stats.",{exact:true})).toHaveCount(0);
  } finally { release(); }
  await expect(page.getByText("Saved. The team can see these stats.",{exact:true})).toBeVisible();
  await expect(assists).toBeEnabled();
  await expect(save).toBeDisabled();
  await expect(page.getByRole("button",{name:"Send for review",exact:true})).toHaveCount(0);
  const result=await rpc("player","web_results",{p_team_id:fixture.team,p_game_id:game});
  expect(result.versions).toHaveLength(1);
  expect(writes).toBe(1);
});

test("coach opens the preassigned box and shot stations from Home after visiting a different game", async ({ page }) => {
  const coach = fixture.actors.coach.id;
  const suffix = randomUUID().slice(0, 8);
  const titles = { box: "TEST ONLY box " + suffix, chart: "TEST ONLY chart " + suffix, other: "TEST ONLY other " + suffix };
  const ids = { box: randomUUID(), chart: randomUUID(), other: randomUUID() };
  for (const seat of ["box", "chart", "other"] as const) {
    await rpc("owner", "web_create_assigned_game", {
      p_team_id: fixture.team, p_game_id: ids[seat], p_opponent: titles[seat],
      p_date: new Date().toISOString().slice(0, 10), p_home_away: "home", p_game_type: "regularSeason",
      p_player_ids: fixture.roster, p_box_user_id: seat === "box" ? coach : null, p_chart_user_id: seat === "chart" ? coach : null,
    });
  }
  await signed(page, "coach");
  await goToTeamPage(page, "Settings");
  await page.getByLabel("Show my assignments shortcut on Announcements").check();
  for (const station of ["box", "new chart", "existing chart"] as const) {
    const seat = station === "box" ? "box" : "chart";
    await goToTeamPage(page, "Announcements");
    await goToTeamPage(page, "Games");
    await page.getByRole("button", { name: "Record stats", exact: true }).click();
    const back = page.getByRole("button", { name: "Back to team games", exact: true });
    if (await back.isVisible()) await back.click();
    await page.getByRole("button", { name: new RegExp(titles.other) }).click();
    await expect(page.getByRole("heading", { name: titles.other, exact: true })).toBeVisible();
    await goToTeamPage(page, "Announcements");
    await page.getByRole("button", { name: "View my assignments" }).click();
    const row = page.getByRole("region", { name: "Team work" }).getByRole("listitem").filter({ hasText: titles[seat] });
    await row.getByRole("button", { name: seat === "box" ? "Box score" : "Shot chart" }).press("Enter");
    if (seat === "box") {
      await expect(page.getByRole("heading", { name: titles.box, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Quick entry", exact: true })).toBeVisible();
    } else {
      if (station === "new chart") {
        await expect(page.getByRole("heading", { name: "Shot recording · " + titles.chart })).toBeVisible();
        await page.getByRole("button", { name: "Create team shot chart" }).click();
      }
      await expect(page.getByRole("heading", { name: titles.chart, exact: true })).toBeVisible();
      await expect(page.getByRole("group", { name: "Quick player selection" })).toBeVisible();
    }
  }
  const feedRead = () => page.waitForResponse(response =>
    response.request().method() === "POST" && response.url().endsWith("/rpc/web_team_work"));
  await Promise.all([feedRead(), goToTeamPage(page, "Announcements")]);
  await Promise.all([feedRead(), page.getByRole("button", { name: "View my assignments" }).click()]);
  const previousBox = page.getByRole("region", { name: "Team work" }).getByRole("listitem").filter({ hasText: titles.box });
  await expect(previousBox).toBeVisible();
  // Finish the handoff after activation, before the server rechecks the visible item.
  await page.route("**/rpc/web_team_work", async route => {
    await rpc("owner", "web_assign_game_seat", {
      p_team_id: fixture.team, p_game_id: ids.box, p_seat: "box", p_user_id: null, p_expected_revision: 1,
    });
    await route.continue();
  }, { times: 1 });
  await previousBox.getByRole("button", { name: "Box score" }).press("Enter");
  await expect(page.getByRole("alert")).toContainText("This assignment or review is no longer available");
  await expect(previousBox).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Quick entry", exact: true })).toHaveCount(0);
});

test("recorder holds a bounded chart draft offline and reconciles before sending once", async ({ page, browser }) => {
  await signed(page);
  const title = "TEST ONLY offline chart " + randomUUID().slice(0, 8);
  const session = await createShared(page, "game", title);
  await assign(page);
  const recorder = await browser.newPage({ viewport: { width: 820, height: 670 } });
  await signed(recorder, "recorder");
  await goToTeamPage(recorder, "Games");
  const work = recorder.getByRole("region", { name: "Team work" });
  await expect(work).toBeVisible();
  const expand = work.getByRole("button", { name: "All assignments and reviews" });
  if (await expand.isVisible()) await expand.click();
  const assignment = work.getByRole("listitem").filter({ hasText: title });
  await assignment.getByRole("button", { name: "Shot chart" }).click();
  await expect(recorder.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await recorder.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await recorder.getByText("Private scratch notes", { exact: true }).click();
  await recorder.getByRole("textbox", { name: "Scratch note" }).fill("TEST ONLY held note");
  await recorder.getByRole("button", { name: "Hold note" }).click();
  await expect(recorder.getByRole("list", { name: "Held scratch notes" })).toContainText("TEST ONLY held note");
  await recorder.getByText("Private scratch notes", { exact: true }).click();
  await recorder.context().setOffline(true);
  for (const result of ["Make", "Miss"]) {
    await recorder.getByRole("img", { name: /Schematic court/ }).click({ position: { x: 130, y: 150 } });
    await recorder.getByRole("button", { name: result, exact: true }).click();
  }
  await expect(recorder.getByText(/Entries held on this tab for your account/)).toBeVisible();
  const before = await rpc("owner", "web_session_state", { p_team_id: fixture.team, p_session_id: session });
  expect(before.document.session.changes).toHaveLength(0);
  await recorder.context().setOffline(false);
  const writes: string[] = [];
  recorder.on("request", (request) => {
    if (request.url().endsWith("/rpc/web_session_command")) writes.push(request.postDataJSON()?.p_operation_id);
  });
  await expect(recorder.getByRole("button", { name: "Check change status" })).toBeEnabled();
  await recorder.getByRole("button", { name: "Check change status" }).click();
  await expect(recorder.getByRole("button", { name: "Send held entries" })).toBeVisible();
  expect(writes).toHaveLength(0);
  await recorder.getByRole("button", { name: "Send held entries" }).click();
  await expect(recorder.getByText(/Saved to team/)).toBeVisible();
  const after = await rpc("owner", "web_session_state", { p_team_id: fixture.team, p_session_id: session });
  expect(after.document.session.changes).toHaveLength(2);
  expect(writes).toHaveLength(1);

  await recorder.context().setOffline(true);
  await recorder.getByRole("img", { name: /Schematic court/ }).click({ position: { x: 130, y: 150 } });
  await recorder.getByRole("button", { name: "Make", exact: true }).click();
  await recovery(page);
  const refreshed = page.waitForResponse((r) => r.url().endsWith("/rpc/web_session_state"));
  await page.getByRole("button", { name: "Reload saved entries", exact: true }).click();
  expect((await refreshed).ok()).toBe(true);
  await assign(page, "owner");
  await recorder.context().setOffline(false);
  await recorder.getByRole("button", { name: "Check change status" }).click();
  await recorder.getByRole("button", { name: "Send held entries" }).click();
  await expect(recorder.getByText(/chart or its assignment changed/)).toBeVisible();
  expect(writes).toHaveLength(1);
  const retained = await rpc("owner", "web_session_state", { p_team_id: fixture.team, p_session_id: session });
  expect(retained.document.session.changes).toHaveLength(2);

  await recorder.evaluate(({ url, next }) => {
    window.name = "teamstats-test-account-switched";
    localStorage.setItem("teamstats-web-auth:" + url, JSON.stringify(next));
  }, { url: fixture.apiRoot, next: fixture.actors.viewer.session });
  await recorder.reload();
  await chooseSignedTeam(recorder, fixture.team);
  await goToTeamPage(recorder, "Games");
  await expect(recorder.getByText("Check an unconfirmed save")).toHaveCount(0);
  await expect(recorder.getByText("TEST ONLY held note")).toHaveCount(0);
  await expect(recorder.getByText(/chart or its assignment changed/)).toHaveCount(0);
  await recorder.close();
});

test("a signed recorder reopens their assigned practice hoop and sees one held change", async ({ page, browser }) => {
  await signed(page);
  const title = "TEST ONLY hoop shortcut " + randomUUID().slice(0, 8);
  const practice = await createShared(page, "practice", title);
  await assign(page);
  const recorder = await browser.newPage({ viewport: { width: 1024, height: 650 }, hasTouch: true });
  // Isolate this new practice in the list; keep claims, authority and state on the signed service.
  await recorder.route((url) => url.pathname === "/rest/v1/web_sessions" && url.searchParams.get("select") === "*", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const rows = (await response.json()) as { id: string }[];
    await route.fulfill({ response, json: rows.filter((row) => row.id === practice) });
  });
  await signed(recorder, "recorder");
  await openShared(recorder, title);
  await recorder.getByRole("button", { name: "Record at a hoop" }).tap();
  await recorder.getByRole("checkbox", { name: /Player A/ }).check();
  await recorder.getByRole("button", { name: "Start rotation 1" }).tap();
  await expect(recorder.getByText(/Hoop 1 is ready/)).toBeVisible();
  await recorder.getByRole("button", { name: "Back to practice", exact: true }).tap();
  await recorder.getByRole("dialog").getByRole("button", { name: "Leave practice recorder", exact: true }).tap();
  await recorder.getByRole("button", { name: "Back to practices", exact: true }).tap();
  await recorder.getByRole("button", { name: new RegExp("Open assigned hoop 1.*" + title) }).tap();
  await expect(recorder.getByText("Recording station · Hoop 1", { exact: true })).toBeVisible();
  const make = recorder.getByRole("button", { name: /Make for .*Player A/ });
  await make.tap();
  await expect(recorder.getByText("Hoop 1 · 1 change held on this tab.")).toBeVisible();
  const before = await make.boundingBox();
  await recorder.getByRole("button", { name: /Miss for .*Player A/ }).tap();
  await expect(recorder.getByText("1 made · 1 missed")).toBeVisible();
  expect(before).not.toBeNull();
  await recorder.touchscreen.tap(before!.x + before!.width / 2, before!.y + before!.height / 2);
  await expect(recorder.getByText("2 made · 1 missed")).toBeVisible();
  await recorder.getByRole("button", { name: "Undo", exact: true }).tap();
  await expect(recorder.getByText("1 made · 1 missed")).toBeVisible();
  await recorder.getByRole("button", { name: "Save hoop to practice" }).tap();
  await expect(recorder.getByText(/^Hoop 1 saved to practice/)).toBeVisible();
  await recorder.getByRole("button", { name: "Back to practice", exact: true }).tap();
  await recorder.getByRole("button", { name: "Back to practices", exact: true }).tap();
  const next = recorder.getByRole("region", { name: "Next practice" });
  await expect(next).toContainText(title);
  await next.getByRole("button", { name: "Open next practice" }).tap();
  await expect(recorder.getByRole("button", { name: "Record at a hoop" })).toBeVisible();
  await expect(recorder.getByText("Recording station · Hoop 1", { exact: true })).toHaveCount(0);
  await recorder.getByRole("button", { name: "Back to practices", exact: true }).tap();
  await recorder.getByRole("button", { name: new RegExp("Open assigned hoop 1.*" + title) }).tap();
  await expect(recorder.getByText("Recording station · Hoop 1", { exact: true })).toBeVisible();
  await recorder.close();
});

test("recovering a confirmed free-throw correction leaves the next attempt a new shot", async ({ page }) => {
  await signed(page);
  const session = await createShared(page, "game", "TEST ONLY recovered correction " + randomUUID().slice(0, 8));
  const capture = page.getByRole("heading", { name: "Record a field goal" });
  const status = page.locator(".capture-save");
  const missed = page.getByRole("button", { name: "Free throw missed", exact: true });
  const made = page.getByRole("button", { name: "Free throw made", exact: true });
  const shooter = page.getByRole("group", { name: "Quick player selection" })
    .getByRole("button", { name: /Player B/ });
  await shooter.click();
  await missed.click();
  await expect(status.getByRole("status")).toContainText("Saved to team");
  const original = await rpc("owner", "web_session_state", { p_team_id: fixture.team, p_session_id: session });
  const first = original.document.session.changes[0].after;
  await page.locator(".observation").filter({ hasText: "FT miss" }).getByRole("button", { name: "Correct", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Correct recorded event" })).toBeVisible();

  let writes = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/rpc/web_session_command") && request.postDataJSON()?.p_action === "save_shared") writes++;
  });
  await page.route("**/rpc/web_session_command", async (route) => {
    expect(route.request().postDataJSON().p_action).toBe("save_shared");
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort("failed");
  }, { times: 1 });
  await made.click();
  await expect(status.getByRole("status")).toContainText("Save unconfirmed");
  await expect(page.getByRole("heading", { name: "Correct recorded event" })).toBeVisible();
  await status.getByRole("button", { name: "Check change status" }).click();
  await expect(status.getByRole("status")).toContainText("Saved to team");
  expect(writes).toBe(1);
  await expect(capture).toBeVisible();
  await expect(shooter).toHaveAttribute("aria-pressed", "true");

  await missed.click();
  await expect(status.getByRole("status")).toContainText("Saved to team");
  const saved = await rpc("owner", "web_session_state", { p_team_id: fixture.team, p_session_id: session });
  const changes = saved.document.session.changes;
  expect(changes).toHaveLength(3);
  expect(writes).toBe(2);
  expect(changes[1].after).toMatchObject({ id: first.id, playerID: first.playerID, clock: first.clock, made: true });
  expect(changes[2].after).toMatchObject({ playerID: first.playerID, made: false });
  expect(changes[2].after.id).not.toBe(first.id);
  expect(saved.session.clock_revision).toBe(original.session.clock_revision);
});

for (const exit of ["cancel", "recover"] as const) {
  test(`copied practice ${exit} does not seed the next blank practice`, async ({ page }) => {
    await signed(page);
    const sourceTitle = "TEST ONLY source plan " + randomUUID().slice(0, 8);
    await createShared(page, "practice", sourceTitle);
    await page.getByText("Practice notes", {exact: true}).click();
    await page.getByLabel("Practice instructions (optional)", { exact: true }).fill("TEST ONLY copied protocol");
    await page.getByLabel("Activity name").fill("TEST ONLY copied drill");
    await page.getByRole("button", { name: "Add activity", exact: true }).click();
    await page.getByRole("button", { name: "Save to team", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved to team." })).toBeVisible();

    const requests: { p_session_id: string; p_document: { session: ReturnType<typeof newSession> } }[] = [];
    const isCreate = (request: import("@playwright/test").Request) =>
      request.url().endsWith("/rpc/web_session_command") && request.postDataJSON()?.p_action === "create_shared";
    page.on("request", (request) => { if (isCreate(request)) requests.push(request.postDataJSON()); });
    await page.getByRole("button", { name: "Copy plan to a new practice", exact: true }).click();
    const name = page.getByRole("textbox", { name: "Practice name (optional)", exact: true });
    const addPractice = page.getByRole("button", { name: "Add practice", exact: true });
    const cancelCopy = page.getByRole("button", { name: "Cancel copy", exact: true });
    await expect(name).toHaveValue("Copy of " + sourceTitle);

    if (exit === "cancel") {
      await cancelCopy.click();
      await expect(addPractice).toBeFocused();
      expect(requests).toHaveLength(0);
    } else {
      await page.route("**/rpc/web_session_command", async (route) => {
        expect(isCreate(route.request())).toBe(true);
        expect((await route.fetch()).ok()).toBe(true);
        await route.abort("failed");
      }, { times: 1 });
      await page.getByRole("button", { name: "Create practice", exact: true }).click();
      await expect(page.getByText("Save unconfirmed.", { exact: true })).toBeVisible();
      await expect(cancelCopy).toBeDisabled();
      await page.getByRole("button", { name: "Check change status", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Copy of " + sourceTitle, exact: true })).toBeVisible();
      expect(requests).toHaveLength(1);
      const copied = await rpc("owner", "web_session_state", {
        p_team_id: fixture.team, p_session_id: requests[0].p_session_id,
      });
      expect(copied.document.session.plan).toMatchObject([{ name: "TEST ONLY copied drill" }]);
      expect(copied.document.session.protocol).toBe("TEST ONLY copied protocol");
      await page.getByRole("button", { name: "Back to practices", exact: true }).click();
    }

    if (!(await name.isVisible())) await addPractice.press("Enter");
    await expect(name).toHaveValue("");
    await expect(page.getByText(/Choose a date for this copy/)).toHaveCount(0);
    if (exit === "cancel") {
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await openShared(page, sourceTitle);
      await page.getByRole("button", { name: "Copy plan to a new practice", exact: true }).click();
      await name.fill("TEST ONLY manually edited title");
      await cancelCopy.click();
      if (!(await name.isVisible())) await addPractice.press("Enter");
      await expect(name).toHaveValue("TEST ONLY manually edited title");
      expect(requests).toHaveLength(0);
    }
    const plainTitle = "TEST ONLY blank practice " + randomUUID().slice(0, 8);
    await name.fill(plainTitle);
    await page.getByRole("button", { name: "Create practice", exact: true }).click();
    await expect(page.getByRole("heading", { name: plainTitle, exact: true })).toBeVisible();
    expect(requests).toHaveLength(exit === "cancel" ? 1 : 2);
    expect(requests.at(-1)?.p_document.session).toMatchObject({ title: plainTitle, plan: [], protocol: "" });
  });
}

test("signed planned shooting keeps held work on its occurrence and publishes 12 and 25 minute charts", async ({ page, browser }) => {
  test.setTimeout(120000);
  await signed(page, "coach");
  const title = "TEST ONLY timed shooting " + randomUUID().slice(0, 8);
  const practiceID = await createShared(page, "practice", title);
  for (const format of [12, 25, 25]) {
    await page.getByRole("button", {name: "Add " + format + " minute shooting", exact: true}).click();
    await expect(page.getByText(format + " minute shooting added to the plan.", {exact: true})).toBeVisible();
  }
  await expect(page.getByRole("button", {name:"Record at a hoop"})).toHaveCount(3);

  const args = { p_team_id: fixture.team, p_session_id: practiceID };
  const planned = await rpc("owner", "web_session_state", args);
  const [short, long, repeat] = planned.document.session.plan;
  expect([short, long, repeat]).toMatchObject([
    { name: "12 minute shooting", minutes: "12" },
    { name: "25 minute shooting", minutes: "25" },
    { name: "25 minute shooting", minutes: "25" },
  ]);
  const player = planned.document.session.players[0];
  const agenda = page.getByRole("region", {name:"Practice activities",exact:true});
  const recordAtHoop = (name: string, position: number) =>
    agenda.locator("ol").first().locator(":scope > li").nth(position - 1).filter({hasText:name}).getByRole("button", { name: /(?:Record|Resume) at a hoop/ });
  const start = async (name: string, position: number) => {
    await recordAtHoop(name, position).click();
    await page.getByRole("checkbox", { name: new RegExp(player.name) }).check();
    await page.getByRole("button", { name: "Start rotation 1", exact: true }).click();
    await expect(page.getByRole("button", { name: "Make for " + player.name, exact: true })).toBeEnabled();
  };
  const make = page.getByRole("button", { name: "Make for " + player.name, exact: true });
  const miss = page.getByRole("button", { name: "Miss for " + player.name, exact: true });
  const save = page.getByRole("button", { name: "Save hoop to practice", exact: true });
  const back = page.getByRole("button", { name: "Back to practice", exact: true });
  const spots = page.getByRole("group", { name: "Shooting location" });
  const finishTurn = async (last: boolean) => {
    await page.getByRole("button", { name: "Next shooter", exact: true }).click();
    await page.getByRole("button", { name: last ? "Finish this hoop" : "Next rotation", exact: true }).click();
  };
  const perimeterRounds = [
    ["Right corner three", "Right elbow three"],
    ["Right elbow three", "Top of key three"],
    ["Top of key three", "Left elbow three"],
    ["Left elbow three", "Left corner three"],
  ];
  await expect(recordAtHoop("25 minute shooting", 2)).toHaveText("Record at a hoop");
  const repeatControl = recordAtHoop("25 minute shooting", 3);
  await repeatControl.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("25 minute shooting · Activity 3", { exact: true })).toBeVisible();
  await back.click();

  // The perimeter sequence starts at the right spot even though the left button comes first.
  await start("25 minute shooting", 2);
  await make.click();
  await miss.click();
  await back.click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave practice recorder", exact: true }).click();
  await recordAtHoop("12 minute shooting", 1).click();
  await expect(page.getByText("25 minute shooting · Activity 2", { exact: true })).toBeVisible();
  await expect(page.getByText(/2 changes held on this tab/)).toBeVisible();
  await expect(page.getByText("Check Hoop 1 · 25 minute shooting before opening Hoop 1 · 12 minute shooting.", { exact: false })).toBeVisible();
  await save.click();
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByText("12 minute shooting · Activity 1", { exact: true })).toBeVisible();
  const held = await rpc("owner", "web_session_state", args);
  const attempted = (row: { values: { attempts?: string } }) => row.values.attempts === "1";
  expect(held.document.session.observations.filter(attempted).map((row: { note: string }) => row.note)).toEqual([
    `Hoop 1 / Drill ${long.id} / 25 · 1 · Right elbow`,
    `Hoop 1 / Drill ${long.id} / 25 · 1 · Right short corner`,
  ]);
  await back.click();
  await recordAtHoop("25 minute shooting", 2).click();
  const nextRotation = page.getByRole("button", { name: "Next rotation", exact: true });
  await expect(page.getByRole("button", { name: "Next shooter", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Next shooter", exact: true }).press("Enter");
  await expect(nextRotation).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(make).toBeFocused();
  for (let index = 1; index < 7; index++) {
    const pair = perimeterRounds[index - 3];
    if (pair) {
      const [right, left] = pair;
      await expect(spots.getByRole("button")).toHaveText([left, right]);
      const buttons = await spots.getByRole("button").all();
      const [leftBounds, rightBounds] = await Promise.all(buttons.map((button) => button.boundingBox()));
      expect(leftBounds!.x + leftBounds!.width).toBeLessThanOrEqual(rightBounds!.x);
      await expect(spots.getByRole("button", { name: right, exact: true })).toHaveAttribute("aria-pressed", "true");
    }
    await make.click();
    if (pair) await expect(spots.getByRole("button", { name: pair[1], exact: true })).toHaveAttribute("aria-pressed", "true");
    await miss.click();
    await finishTurn(index === 6);
  }
  await expect(page.getByText("This hoop’s shots are confirmed for the practice report.", { exact: true })).toBeVisible();
  await back.click();

  await recordAtHoop("25 minute shooting", 2).click();
  await page.getByText("Recording station · Hoop 1 · 25 minute shooting", { exact: true }).click();
  await page.getByRole("combobox", { name: "Hoop", exact: true }).selectOption("Hoop 2");
  const secondPlayer = planned.document.session.players[1];
  await page.getByRole("checkbox", { name: new RegExp(secondPlayer.name) }).check();
  await page.getByRole("button", { name: "Start rotation 1", exact: true }).click();
  await page.getByRole("button", { name: "Make for " + secondPlayer.name, exact: true }).click();
  for (let index = 0; index < 7; index++) await finishTurn(index === 6);
  await expect(page.getByText("This hoop’s shots are confirmed for the practice report.", { exact: true })).toBeVisible();
  await back.click();

  await start("12 minute shooting", 1);
  for (let index = 0; index < 4; index++) {
    if (index === 3) await expect(spots).toHaveText("Top of the key · 3PT");
    await make.click();
    await finishTurn(index === 3);
  }
  await expect(page.getByText("This hoop’s shots are confirmed for the practice report.", { exact: true })).toBeVisible();
  await back.click();

  const saved = await rpc("owner", "web_session_state", args);
  const shots = saved.document.session.observations.filter(attempted);
  expect(shots.filter((row: {note: string}) => row.note.startsWith("Hoop 1 / Drill " + long.id + " / 25 · "))).toHaveLength(14);
  expect(shots.filter((row: {note: string}) => row.note.startsWith("Hoop 2 / Drill " + long.id + " / 25 · "))).toHaveLength(1);
  expect(shots.filter((row: {note: string}) => row.note.startsWith("Hoop 1 / Drill " + short.id + " / 12 · "))).toHaveLength(4);

  await expect(page.getByRole("button", {name:"Copy plan to a new practice"})).toHaveCount(0);
  expect((await rpc("viewer", "web_session_state", args)).document_scope).toBe("accepted");

  const viewer = await browser.newPage();
  await signed(viewer, "viewer");
  await openShared(viewer, title);
  for (const [name, teamTotal, playerTotal, chartLocation] of [
    ["25 minute shooting", "8/15 made · 53.3%", "7/14 made · 50%", "Left corner three"],
    ["12 minute shooting", "4/4 made · 100%", "4/4 made · 100%", "Top of the key"],
  ]) {
    await viewer.locator(".practice-day li").filter({ has: viewer.getByText(name, {exact:true}) }).getByRole("button", { name: "View shooting results" }).first().click();
    await expect(viewer.locator(".section-heading p").getByText(teamTotal, { exact: true })).toBeVisible();
    await expect(viewer.locator(".spot-drill .ledger-rows .section-heading").filter({hasText: player.name}).getByText(playerTotal, { exact: true })).toBeVisible();
    await viewer.getByRole("button", { name: "View shot chart for " + player.name, exact: true }).click();
    const chart = viewer.getByRole("table", { name: "All attempts by shooting spot" });
    await expect(chart.getByRole("rowheader", { name: chartLocation, exact: true })).toBeVisible();
    await viewer.getByRole("button", { name: "Back to totals", exact: true }).click();
  }
});

test("one staff Save shares manual game stats with a separate player and keeps corrections editable", async ({ page, browser }) => {
  safeFixture();
  const game = randomUUID();
  const title = "TEST ONLY one-save game " + game.slice(0, 8);
  await rpc("manager", "stats_create_game", { p_team_id: fixture.team, p_game_id: game,
    p_date: "2037-01-01", p_opponent: title, p_home_away: "home", p_game_type: "regularSeason" });
  async function openGame(target: Page, role: "manager" | "viewer") {
    await target.addInitScript(({ api, key, session }) => {
      localStorage.setItem("teamstats-web-public-config", JSON.stringify({url: api, key}));
      localStorage.setItem("teamstats-web-auth:" + api, JSON.stringify(session));
    }, {api: fixture.apiRoot, key: fixture.publishableKey, session: fixture.actors[role].session});
    await target.goto("/#team/" + fixture.team + "/" + (role === "manager" ? "review/" : "game/") + game);
  }
  await openGame(page, "manager");
  await page.getByRole("button", {name:"Enter stats",exact:true}).click();
  await page.getByRole("button", {name:"Open stat sheet",exact:true}).click();
  await page.getByRole("button", {name:"Single player",exact:true}).click();
  const assists = page.getByLabel("Assists", {exact:true});
  await assists.fill("4");
  await page.getByRole("button",{name:"Save",exact:true}).click();
  await expect(page.getByText("Saved. The team can see these stats.", {exact:true})).toBeVisible();
  const player = await browser.newPage();
  await openGame(player, "viewer");
  await expect(player.getByLabel("Game")).toHaveValue(game);
  const coverage = player.getByText("Which stats are included?", {exact:true});
  await coverage.click();
  const total = player.getByRole("row", {name:/^Assists /}).getByRole("cell").first();
  await expect(total).toHaveText("4");
  await expect(player.getByRole("button", {name:"Enter stats",exact:true})).toHaveCount(0);
  await assists.fill("7");
  let writes = 0;
  await page.route("**/rpc/web_save_game_stats", async route => {
    expect((await route.fetch()).ok()).toBe(true); writes++;
    await route.abort("failed");
  }, {times:1});
  await page.getByRole("button", {name:"Save",exact:true}).click();
  await page.getByRole("button", {name:"Check save status",exact:true}).click();
  await expect(page.getByText(/The expected change was saved/)).toBeVisible();
  expect(writes).toBe(1);
  await player.reload();
  await coverage.click();
  await expect(total).toHaveText("7");
  await player.close();
});

test("a date is enough to create a practice and the same date offers the saved practice", async ({page}) => {
  await signed(page, "coach");
  const date = new Date(Date.UTC(2040, 0, 1) + Math.floor(Math.random() * 3650) * 86400000).toISOString().slice(0, 10);
  const addPractice = page.getByRole("button", { name: "Add practice", exact: true });
  await addPractice.click();
  await page.getByLabel("Date", {exact: true}).fill(date);
  const create = page.waitForResponse(response => response.url().endsWith("/rpc/web_session_command") &&
    response.request().postDataJSON()?.p_action === "create_shared");
  await page.getByRole("button", {name: "Create practice"}).click();
  const response = await create;
  expect(response.ok()).toBe(true);
  expect((await response.json()).session).toMatchObject({title:dateHeading(date), session_date:date});
  await expect(page.getByRole("heading", {name:dateHeading(date),exact:true})).toBeVisible();
  await page.getByRole("button", {name:"Back to practices"}).click();
  await addPractice.click();
  await page.getByLabel("Date", {exact: true}).fill(date);
  await page.getByRole("button", {name:"Open practice",exact:true}).click();
  await expect(page.getByRole("heading", {name:dateHeading(date),exact:true})).toBeVisible();
});

test("signed manager keeps rejected corrections and restores a backed-up corrupt hoop", async ({ page, browser }) => {
  await signed(page, "manager");
  const title = "TEST ONLY correction and recovery " + randomUUID().slice(0, 8);
  const practice = await createShared(page, "practice", title);
  const args = { p_team_id: fixture.team, p_session_id: practice };
  await page.getByLabel("Activity name", {exact: true}).fill("12 minute shooting");
  await page.getByRole("button", {name: "Add activity", exact: true}).click();
  await page.getByRole("button", { name: "Save to team", exact: true }).click();
  await expect(page.getByText(/Saved to team/)).toBeVisible();

  const setup = await rpc("manager", "web_session_state", args);
  const player = setup.document.session.players[0];
  const record = page.getByRole("button", { name: "Record at this hoop: 12 minute shooting, agenda item 1", exact: true });
  await record.click();
  await page.getByRole("checkbox", { name: new RegExp(player.name) }).check();
  await page.getByRole("button", { name: "Start rotation 1" }).click();
  const make = page.getByRole("button", { name: "Make for " + player.name, exact: true });
  await expect(make).toBeEnabled();
  const save = page.getByRole("button", { name: "Save hoop to practice" });
  const correction = page.getByText("Correct attempts or totals", { exact: true });
  await correction.press("Enter");
  const makes = page.getByLabel("Makes", { exact: true });
  const apply = page.getByRole("button", { name: "Apply totals", exact: true });
  await makes.fill("500");
  await apply.click();
  await expect(makes).toHaveValue("500");
  await expect(page.locator(".spot-correction").getByRole("status")).toContainText("100 held entries");
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await makes.fill("2");
  await apply.click();
  await expect(page.getByText("Correction held on this tab.", { exact: false })).toBeVisible();
  await save.click();
  await expect(save).toHaveAttribute("aria-disabled", "true");

  const viewer = await browser.newPage();
  await signed(viewer, "viewer");
  const readCount = async () => {
    const accepted = await rpc("viewer", "web_session_state", args);
    expect(accepted.document_scope).toBe("accepted");
    return accepted.document.session.observations.filter((o: { playerID: string; values: { attempts?: string; made?: string } }) =>
      o.playerID === player.id && o.values.attempts === "1" && o.values.made === "1").length;
  };
  expect(await readCount()).toBe(2);

  await page.getByRole("button", { name: "Back to practice", exact: true }).click();
  const key = `teamstats-web-session-buffer:${encodeURIComponent(fixture.apiRoot)}:${fixture.team}:${fixture.actors.manager.id}:${practice}:hoop`;
  const corrupt = "{ unreadable TEST ONLY hoop copy";
  await page.evaluate(({ key, corrupt }) => sessionStorage.setItem(key, corrupt), { key, corrupt });
  await record.click();
  await expect(page.getByRole("heading", { name: "Hoop draft needs recovery" })).toBeVisible();
  const useSaved = page.getByRole("button", { name: "Use team’s saved hoop" });
  await expect(useSaved).toHaveCount(0);
  const started = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download saved copy" }).click();
  const downloaded = await started;
  expect(readFileSync((await downloaded.path())!, "utf8")).toBe(corrupt);

  const stateRPC = "**/rpc/web_session_state";
  await page.route(stateRPC, (route) => route.fulfill({ status: 503, json: { code: "503" } }), { times: 1 });
  const failedRead = page.waitForResponse((r) => r.url().endsWith("/rpc/web_session_state") && r.status() === 503);
  await useSaved.click();
  await page.getByRole("dialog").getByRole("button", { name: "Use saved hoop", exact: true }).click();
  await failedRead;
  await expect(useSaved).toBeEnabled();
  expect(await page.evaluate((name) => sessionStorage.getItem(name), key)).toBe(corrupt);
  await useSaved.click();
  await page.getByRole("dialog").getByRole("button", { name: "Use saved hoop", exact: true }).click();
  await expect(make).toBeEnabled();
  await expect(page.getByText("Team’s saved hoop loaded.", { exact: true })).toBeVisible();
  expect(await page.evaluate((name) => sessionStorage.getItem(name), key)).toBeNull();
  await make.click();
  await save.click();
  await expect(save).toHaveAttribute("aria-disabled", "true");
  expect(await readCount()).toBe(3);

  await openShared(viewer, title);
  await viewer.getByRole("button", { name: "View shooting results", exact: true }).click();
  await expect(viewer.locator(".section-heading p").getByText("3/3 made · 100%", { exact: true })).toBeVisible();
});

test("ended practice reports account for a second iPad with offline shots", async ({ page, browser }) => {
  test.setTimeout(120000);
  const tablet = { viewport: { width: 1180, height: 820 }, hasTouch: true };
  const manager = await browser.newPage(tablet);
  const second = await browser.newPage(tablet);
  const player = await browser.newPage(tablet);
  await page.setViewportSize(tablet.viewport);
  await signed(page, "coach");
  const title = "TEST ONLY finished practice " + randomUUID().slice(0, 8);
  await createShared(page, "practice", title);
  const activity = page.getByRole("textbox", { name: "Activity name", exact: true });
  await activity.fill("Stretches");
  await page.getByRole("button", { name: "Add to plan" }).click();
  await page.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByText("Stretches marked done.")).toBeVisible();
  await activity.fill("Planned only");
  await page.getByRole("button", { name: "Add to plan" }).click();
  await activity.fill("Scrimmage");
  await page.getByRole("button", { name: "Log as done" }).click();
  await page.getByRole("button", { name: "Add 12 minute shooting" }).click();
  await expect(page.getByRole("button", { name: "Record at a hoop" })).toBeVisible();
  await page.getByRole("button", { name: "Add 25 minute shooting" }).click();
  await expect(page.getByRole("button", { name: "Record at a hoop" })).toHaveCount(2);

  async function station(p: Page, role: string, number: number) {
    await signed(p, role);
    await openShared(p, title);
    const row = p.locator(".practice-day li").filter({has: p.getByText("12 minute shooting", {exact:true})});
    await row.getByRole("button", {name: /(?:Resume|Record) at a hoop/}).click();
    await p.locator(".station-setup select").first().selectOption("Hoop " + number);
    await p.getByRole("checkbox").nth(number - 1).check();
    await p.getByRole("button", {name:"Start rotation 1"}).click();
    await expect(p.getByRole("button", {name:/^Make for /})).toBeEnabled();
  }
  await station(manager, "manager", 1);
  await manager.getByRole("button", {name:/^Make for /}).click();
  await manager.getByText("Finished before the last rotation?", {exact:true}).click();
  await manager.getByRole("button", {name:"Save and finish this hoop"}).click();
  await expect(manager.getByText("This hoop’s shots are confirmed for the practice report.")).toBeVisible();
  await station(second, "owner", 2);
  await second.context().setOffline(true);
  await second.getByRole("button", {name:/^Miss for /}).click();
  await expect(second.getByText(/1 change held on this tab/)).toBeVisible();
  await page.getByRole("button", {name:"End practice",exact:true}).click();
  await expect(page.getByRole("dialog", {name:/End practice for/})).toContainText("Hoop 2");
  await page.getByRole("button", {name:"End with saved shots"}).click();
  await expect(page.getByRole("heading", {name:"Practice report", exact:true})).toBeVisible();
  await signed(player, "viewer");
  await openShared(player, title);
  const report = player.getByRole("region", {name:"Practice report",exact:true});
  await expect(report).toContainText("Stretches");
  await expect(report).toContainText("Scrimmage");
  await expect(report).not.toContainText("Planned only");
  await expect(report).not.toContainText("25 minute shooting");
  await expect(report).toContainText("1/1 made · 100%");
  await expect(player.getByRole("region", {name:"Hoop saves"})).toContainText("Hoop 2");
  await expect(player.getByRole("button", {name:"Open hoop"})).toHaveCount(0);
  // A separate iPad signed into the same account cannot sign off the offline recorder’s queue.
  const otherDevice = await browser.newPage(tablet);
  await signed(otherDevice, "owner");
  await openShared(otherDevice, title);
  await otherDevice.getByRole("button", {name:"Open hoop"}).click();
  await expect(otherDevice.getByText(/Another iPad is recording this hoop/)).toBeVisible();
  await expect(otherDevice.getByRole("button", {name:"Save and finish this hoop"})).toBeDisabled();
  await otherDevice.close();
  await expect(player.getByRole("region", {name:"Hoop saves"})).toContainText("Hoop 2");
  await second.context().setOffline(false);
  const finish = second.getByRole("button", {name:"Save and finish this hoop"});
  await expect(finish).toBeVisible({timeout:15000});
  await finish.click();
  await expect(report).toContainText("1/2 made · 50%", {timeout:15000});
  await expect(player.getByText("Waiting for hoop saves")).toHaveCount(0);
  await report.getByRole("button", {name:"View team shot chart"}).click();
  await expect(report.getByRole("table", {name:"All attempts by shooting spot"})).toContainText("50%");
  await report.getByRole("button", {name:"Back to totals"}).click();
  await report.getByRole("button", {name:/View shot chart for /}).first().click();
  await expect(report.getByRole("table", {name:"All attempts by shooting spot"})).toBeVisible();
  await expect(player.getByRole("button", {name:"End practice",exact:true})).toHaveCount(0);
  await Promise.all([manager.close(), second.close(), player.close()]);
});

test("two staff marking the same activity can keep logging and correct the activities-only report", async ({page, browser}) => {
  await signed(page, "coach");
  const title = "TEST ONLY activities " + randomUUID().slice(0, 8);
  await createShared(page, "practice", title);
  await page.getByLabel("Activity name", {exact:true}).fill("Warm-up");
  await page.getByRole("button", {name:"Add to plan",exact:true}).click();
  const first = page.getByRole("button", {name:"Mark done",exact:true});
  await expect(first).toBeVisible();
  const manager = await browser.newPage();
  await signed(manager, "manager");
  await openShared(manager, title);
  // Hold the manager's click until the coach's completion is visible. Both saw the original row.
  let dispatch!: () => void;
  const afterCoach = new Promise<void>(resolve => { dispatch = resolve; });
  await manager.route("**/rpc/web_append_shared_practice_activity", async route => {
    await afterCoach;
    await route.continue();
  }, {times:1});
  const duplicate = manager.waitForRequest("**/rpc/web_append_shared_practice_activity");
  await manager.getByRole("button", {name:"Mark done",exact:true}).click();
  await duplicate;
  await first.click();
  await expect(page.getByText("Warm-up marked done.")).toBeVisible();
  dispatch();
  await expect(manager.getByText("Activity was already logged.", {exact:true})).toBeVisible();
  await manager.getByLabel("Activity name", {exact:true}).fill("Stretching");
  await manager.getByRole("button", {name:"Log as done",exact:true}).click();
  const actualRow = manager.locator(".practice-day li").filter({has:manager.getByText("Stretching",{exact:true})});
  await expect(actualRow).toBeVisible();
  await actualRow.getByText("Edit completed activity").click();
  await actualRow.getByRole("button", {name:"Rename",exact:true}).click();
  await actualRow.getByLabel("Activity name").fill("Cooldown");
  await actualRow.getByRole("button", {name:"Save change"}).click();
  await expect(manager.locator(".practice-day").getByText("Cooldown", {exact:true})).toBeVisible();
  await manager.getByRole("button", {name:"End practice",exact:true}).click();
  await manager.getByRole("button",{name:"Keep practice open"}).click();
  await manager.getByRole("button", {name:"End practice",exact:true}).click();
  await manager.getByRole("button",{name:"Confirm end practice"}).click();
  const report = page.getByRole("region", {name:"Practice report",exact:true});
  await expect(report).toBeVisible({timeout:15000});
  await expect(report.getByRole("listitem")).toHaveCount(2);
  await expect(report).toContainText("Cooldown");
  await expect(report.getByRole("button", {name:/shot chart/})).toHaveCount(0);
  await manager.close();
});
