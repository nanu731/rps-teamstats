import { test, expect, type Page } from "@playwright/test";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { goToTeamPage, openTeamMenu, teamSections } from "./team-navigation";
const path = process.env.TEAMSTATS_FINISHED_FIXTURE ?? "";
const fixture =
  path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
const load = (name: string) =>
  JSON.parse(readFileSync(join(dirname(path), name), "utf8"));
test.use({ actionTimeout: 10000 });
test.skip(!fixture, "Requires private signed local synthetic team fixture.");
async function signed(
  page: Page,
  role: string,
  filesGateway = process.env.TEAMSTATS_LOCAL_FILES_GATEWAY ?? "http://127.0.0.1:55878",
) {
  if (
    !fixture?.syntheticOnly ||
    new URL(fixture.apiRoot).hostname !== "127.0.0.1"
  )
    throw Error("Synthetic loopback fixture required");
  await page.addInitScript(
    ({ f, role, filesGateway }) => {
      localStorage.setItem(
        "teamstats-web-public-config",
        JSON.stringify({
          url: f.apiRoot,
          key: f.publishableKey,
          filesGateway,
        }),
      );
      localStorage.setItem(
        "teamstats-web-auth:" + f.apiRoot,
        JSON.stringify(f.actors[role].session),
      );
    },
    { f: fixture, role, filesGateway },
  );
  await page.goto("/");
  const nav = await openTeamMenu(page);
  await expect(nav.getByRole("button")).toHaveText([...teamSections]);
  await expect(nav.getByRole("button", { name: "Announcements", exact: true })).toHaveAttribute("aria-current", "page");

}
async function plans() {
  const reply = await fetch(fixture.apiRoot + "/rest/v1/rpc/web_plan_list", {
    method: "POST",
    headers: {
      apikey: fixture.publishableKey,
      Authorization: "Bearer " + fixture.actors.player.session.access_token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_team_id: fixture.team,
      p_practice_id: load("plan-journey.local.json").practice,
    }),
  });
  if (!reply.ok) throw Error("Synthetic plan fixture read failed");
  return (await reply.json()) as { revision: number }[];
}
async function screenshot(page: Page, name: string) {
  const root = process.env.TEAMSTATS_EVIDENCE;
  if (root) {
    mkdirSync(root, { recursive: true });
    await page.screenshot({ path: join(root, name + ".png"), fullPage: true });
  }
}
test("player opens independently shared PDF and retained history without editing controls", async ({
  page,
}) => {
  const plan = load("plan-journey.local.json");
  const current = (await plans())[0].revision;
  await signed(page, "player");
  await goToTeamPage(page, "Practices");
  await page.getByRole("button").filter({ hasText: plan.title }).click();
  const section = page.locator(".shared-practice-plan");
  await expect(
    section.getByRole("heading", { name: "Shared practice plan", exact: true }),
  ).toBeVisible();
  await expect(
    section.getByText("Current shared plan", { exact: false }),
  ).toBeVisible();
  await expect(
    section.getByText("Upload a practice plan PDF", { exact: true }),
  ).toHaveCount(0);
  await section
    .getByRole("button", { name: "Open PDF version " + current, exact: true })
    .click();
  await expect(
    section.locator("iframe[title='Shared practice plan PDF']"),
  ).toHaveAttribute("src", /^blob:/);
  await section
    .locator("summary")
    .filter({ hasText: "Earlier shared plans" })
    .click();
  await section
    .getByRole("button", { name: "Open PDF version 2", exact: true })
    .click();
  await expect(
    section.getByText("TEST ONLY synthetic instructions", { exact: true }),
  ).toBeVisible();
  await screenshot(page, "player-retained-plan");
});
for (const mode of ["in one click", "after recovering a lost upload reply", "after explicitly sharing an older private upload"]) test(`manager saves PDF to team ${mode} and a player can open it`, async ({ page, browser }) => {
  const loseReply = mode !== "in one click";
  test.setTimeout(90000);
  const plan = load("plan-journey.local.json");
  const current = (await plans())[0].revision;
  await signed(page, "manager");
  await goToTeamPage(page, "Practices");
  await page.getByRole("button").filter({ hasText: plan.title }).click();
  let section = page.locator(".shared-practice-plan");
  await section
    .locator("summary")
    .filter({ hasText: "Upload a practice plan PDF" })
    .click();
  const uploadTitle = "TEST ONLY recovered PDF " + randomUUID().slice(0, 8);
  await section.getByLabel("PDF plan title", { exact: true }).fill(uploadTitle);
  await section
    .getByLabel("Practice plan PDF · maximum 5 MB", { exact: true })
    .setInputFiles(join(dirname(path), "../pdf-spike/fixtures/valid.pdf"));
  let intercepted = false;
  if (loseReply) await page.route("**/uploads/*", async (route) => {
    if (!intercepted && !route.request().url().endsWith("/reconcile")) {
      intercepted = true;
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await section
    .getByRole("button", { name: "Save PDF to team", exact: true }).first()
    .click();
  if (loseReply) {
    await expect(section.getByText(/could not finish/)).toBeVisible({ timeout: 30000 });
    if (mode.includes("private")) await page.evaluate(() => {
      const key = Object.keys(sessionStorage).find((k) => k.endsWith(":upload"))!;
      const ticket = JSON.parse(sessionStorage.getItem(key)!);
      delete ticket.teamSave;
      sessionStorage.setItem(key, JSON.stringify(ticket));
    });
    await page.reload();
    await signed(page, "manager");
    await goToTeamPage(page, "Practices");
    await page.getByRole("button").filter({ hasText: plan.title }).click();
    section = page.locator(".shared-practice-plan");
    await section
      .locator("summary")
      .filter({ hasText: "Upload a practice plan PDF" })
      .click();
    await section
      .getByRole("button", { name: "Check PDF upload status", exact: true })
      .click();
  }
  if (mode.includes("private")) {
    const recovered = section.getByRole("region", { name: "Validated PDF draft" }).filter({ hasText: uploadTitle });
    const save = recovered.getByRole("button", { name: "Save PDF to team", exact: true });
    await expect(save).toBeEnabled();
    expect((await plans())[0].revision).toBe(current);
    await save.click();
  }
  await expect(section.getByRole("status").filter({ hasText: "Plan saved to team." })).toBeVisible({ timeout: 30000 });
  await expect(
    section.getByRole("button", {
      name: "Open PDF version " + (current + 1),
      exact: true,
    }),
  ).toBeVisible();
  await section
    .locator("summary")
    .filter({ hasText: "Earlier shared plans" })
    .click();
  await expect(
    section.getByRole("button", {
      name: "Open PDF version " + current,
      exact: true,
    }),
  ).toBeVisible();
  expect((await plans())[0].revision).toBe(current + 1);
  const viewer = await browser.newPage();
  await signed(viewer, "player");
  await goToTeamPage(viewer, "Practices");
  await viewer.getByRole("button").filter({ hasText: plan.title }).click();
  await viewer.getByRole("button", { name: "Open PDF version " + (current + 1), exact: true }).click();
  await expect(viewer.locator("iframe[title='Shared practice plan PDF']")).toHaveAttribute("src", /^blob:/);
  await viewer.close();
  if (loseReply) await screenshot(page, "manager-pdf-recovery");
});
for (const width of [390, 1024, 1440])
  test(`published season results preserve missingness and weighted ratios at ${width}px`, async ({
    page,
  }) => {
    const season = load("results-journey.local.json");
    await page.setViewportSize({ width, height: 950 });
    await page.emulateMedia({
      colorScheme: width === 1024 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    await signed(page, "player");
    await goToTeamPage(page, "Games");
    await page.getByRole("button", { name: "Season", exact: true }).click();
    await page
      .getByRole("combobox", { name: "Season", exact: true })
      .selectOption(season.season);
    await page.getByText("Which stats are included?", { exact: true }).click();
    await expect(
      page
        .getByRole("region", { name: "Published shooting percentages" })
        .getByText("30.0%", { exact: true }),
    ).toBeVisible();
    const row = page.getByRole("row").filter({
      has: page.getByRole("rowheader", { name: "Assists", exact: true }),
    });
    await expect(row).toContainText("Entered-data subtotal");
    await expect(row).toContainText("1 of 2 games");
    await page
      .getByRole("combobox", { name: "Player", exact: true })
      .selectOption(season.player);
    await expect(
      page
        .getByRole("region", { name: "Published shooting percentages" })
        .getByText("30.0%", { exact: true }),
    ).toBeVisible();
    if (width === 390)
      await page.addStyleTag({ content: "html {font-size:24px !important}" });
    await page
      .getByRole("heading", { name: "Shot charts", exact: true })
      .scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    if (width === 390) {
      const ledger = page.getByRole("region", {
        name: "Player box score",
        exact: true,
      });
      await page
        .getByRole("button", {
          name: "Scroll Player box score right",
          exact: true,
        })
        .click();
      await expect
        .poll(() => ledger.evaluate((el) => el.scrollLeft))
        .toBeGreaterThan(0);
      expect(
        await ledger.evaluate((el) => getComputedStyle(el).scrollbarWidth),
      ).toBe("none");
    }
    await screenshot(page, "season-results-" + width);
    if (width === 390) {
      await goToTeamPage(page, "Roster");
      await expect(
        page.getByRole("heading", { name: "Roster", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Add player", exact: true }),
      ).toHaveCount(0);
      await goToTeamPage(page, "Games");
      await expect(page.locator(".published-results")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Review & history", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Enter stats", exact: true }),
      ).toHaveCount(0);
    }
  });

test("actual local Edge relay supports browser preflight and verified PDF viewing", async ({
  page,
}) => {
  const plan = load("plan-journey.local.json");
  const current = (await plans())[0].revision;
  await signed(
    page,
    "player",
    "http://127.0.0.1:55880/functions/v1/teamstats-files",
  );
  await goToTeamPage(page, "Practices");
  await page.getByRole("button").filter({ hasText: plan.title }).click();
  await page
    .getByRole("button", { name: "Open PDF version " + current, exact: true })
    .click();
  await expect(
    page.locator("iframe[title='Shared practice plan PDF']"),
  ).toHaveAttribute("src", /^blob:/);
});
test("a refused PDF reservation releases pending controls without blind writes", async ({
  page,
}) => {
  const plan = load("plan-journey.local.json");
  await signed(page, "manager");
  await goToTeamPage(page, "Practices");
  await page.getByRole("button").filter({ hasText: plan.title }).click();
  const section = page.locator(".shared-practice-plan");
  await expect(section.getByRole("button", { name: "Share saved builder plan" })).toHaveCount(0);
  await page.route("**/rpc/file_reserve", (r) =>
    r.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ code: "PT409" }),
    }),
  );
  await section
    .getByText("Upload a practice plan PDF", { exact: true })
    .click();
  await section
    .getByLabel("PDF plan title", { exact: true })
    .fill("TEST ONLY rejected reservation");
  await section
    .getByLabel("Practice plan PDF · maximum 5 MB", { exact: true })
    .setInputFiles(join(dirname(path), "../pdf-spike/fixtures/valid.pdf"));
  await section
    .getByRole("button", { name: "Save PDF to team", exact: true }).first()
    .click();
  await expect(
    section.getByLabel("PDF plan title", { exact: true }),
  ).toBeEnabled();
  await expect(
    section.getByRole("button", { name: "Save PDF to team", exact: true }).first(),
  ).toBeEnabled();
  await expect(
    section.getByRole("button", {
      name: "Check PDF upload status",
      exact: true,
    }),
  ).toHaveCount(0);
});
test("responsive sign-in has one rendered root and reachable primary action", async ({
  page,
}) => {
  await page.addInitScript(
    (f) =>
      localStorage.setItem(
        "teamstats-web-public-config",
        JSON.stringify({ url: f.apiRoot, key: f.publishableKey }),
      ),
    fixture,
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Team", exact: true }).click();
  for (const width of [390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({
      colorScheme: width === 1024 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    await expect(page.locator(".sign-in-page")).toHaveCount(1);
    await expect(page.locator(".brand-header")).toHaveCount(1);
    const action = page
      .getByRole("button", { name: "Sign in", exact: true })
      .last();
    await action.scrollIntoViewIfNeeded();
    await expect(action).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    if (width === 390)
      expect(
        (await action.boundingBox())!.y + (await action.boundingBox())!.height,
      ).toBeLessThanOrEqual(844);
    expect(
      await page
        .locator(".skip")
        .evaluate((el) => el.getBoundingClientRect().bottom),
    ).toBeLessThanOrEqual(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await screenshot(page, "final-signin-" + width);
    if (process.env.TEAMSTATS_EVIDENCE)
      await page.screenshot({
        path: join(
          process.env.TEAMSTATS_EVIDENCE,
          `signin-viewport-${width}.png`,
        ),
        fullPage: false,
      });
  }
});

test("confirmed absent pre-storage upload releases controls and starts a fresh operation without deleting history", async ({
  page,
}) => {
  const plan = load("plan-journey.local.json");
  await signed(page, "manager");
  await goToTeamPage(page, "Practices");
  await page.getByRole("button").filter({ hasText: plan.title }).click();
  const section = page.locator(".shared-practice-plan");
  await section
    .locator("summary")
    .filter({ hasText: "Upload a practice plan PDF" })
    .click();
  await section
    .getByLabel("PDF plan title", { exact: true })
    .fill("TEST ONLY interrupted before Storage " + randomUUID().slice(0, 8));
  await section
    .getByLabel("Practice plan PDF · maximum 5 MB", { exact: true })
    .setInputFiles(join(dirname(path), "../pdf-spike/fixtures/valid.pdf"));
  let interrupted = true;
  const operations: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/rpc/file_reserve"))
      operations.push(request.postDataJSON().p_operation_id);
  });
  await page.route("http://127.0.0.1:55878/uploads/*", async (route) => {
    if (interrupted && !route.request().url().endsWith("/reconcile")) {
      interrupted = false;
      await route.abort("failed");
    } else await route.continue();
  });
  await section
    .getByRole("button", { name: "Save PDF to team", exact: true }).first()
    .click();
  await expect(
    section.getByRole("button", {
      name: "Check PDF upload status",
      exact: true,
    }),
  ).toBeVisible();
  await section
    .getByRole("button", { name: "Check PDF upload status", exact: true })
    .click();
  await expect(section.getByText(/confirmed absent/)).toBeVisible();
  await expect(
    section.getByRole("button", { name: "Save PDF to team", exact: true }).first(),
  ).toBeEnabled();
  await section
    .getByRole("button", { name: "Save PDF to team", exact: true }).first()
    .click();
  await expect(
    section
      .getByRole("region", { name: "Validated PDF draft", exact: true })
      .filter({ hasText: /TEST ONLY interrupted before Storage/ })
      .getByRole("button", { name: "Share validated PDF", exact: true }),
  ).toBeVisible();
  expect(operations.length).toBe(2);
  expect(operations[0]).not.toBe(operations[1]);
  const query =
    fixture.apiRoot +
    "/rest/v1/file_resource_versions?select=operation_id,status&operation_id=in.(" +
    operations.join(",") +
    ")";
  const response = await fetch(query, {
    headers: {
      apikey: fixture.publishableKey,
      Authorization: "Bearer " + fixture.actors.manager.session.access_token,
    },
  });
  expect(response.ok).toBe(true);
  const rows = await response.json();
  expect(rows.length).toBe(2);
  expect(
    rows.find((r: { operation_id: string }) => r.operation_id === operations[0])
      .status,
  ).toBe("uploading");
  expect(
    rows.find((r: { operation_id: string }) => r.operation_id === operations[1])
      .status,
  ).toBe("ready");
});

test("unconfirmed season creation retains its identity across navigation until authoritative readback", async ({
  page,
}) => {
  await signed(page, "owner");
  await goToTeamPage(page, "Settings");
  await expect(page.getByRole("button", { name: "Signup requests", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Game seasons", exact: true }).click();
  await expect(page.getByLabel("Season name")).toBeAttached();
  const newSeason = page.locator("summary").filter({hasText: /^New season$/});
  if (await newSeason.count()) await newSeason.click();
  const name = "TEST ONLY season recovery " + randomUUID().slice(0, 8);
  await page.getByLabel("Season name", { exact: true }).fill(name);
  let seasonID = "";
  let writes = 0;
  await page.route("**/rpc/team_save_season", async (route) => {
    writes++;
    seasonID = route.request().postDataJSON().p_season_id;
    if (writes === 1) {
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await page
    .getByRole("button", { name: "Create season", exact: true })
    .click();
  await expect(
    page.getByText(/This setup change is unconfirmed/),
  ).toBeVisible();
  await page.route("**/web_seasons?*", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ code: "SYNTHETIC_OFFLINE" }),
    }),
  );
  await goToTeamPage(page, "Practices");
  await goToTeamPage(page, "Settings");
  await page.getByRole("button", { name: "Game seasons", exact: true }).click();
  await page.getByLabel("Season name", { exact: true }).fill(name);
  await expect(
    page.getByRole("button", { name: "Create season", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Retry same setup request", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry same setup request", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Create season", exact: true }),
  ).toBeDisabled();
  await page.unroute("**/web_seasons?*");
  await page
    .getByRole("button", { name: "Check whether the season change was saved", exact: true })
    .click();
  await expect(page.getByLabel("Season name", { exact: true })).toHaveValue("");
  expect(writes).toBe(2);
  const query =
    fixture.apiRoot +
    "/rest/v1/web_seasons?select=id&team_id=eq." +
    fixture.team +
    "&name=eq." +
    encodeURIComponent(name);
  const read = await fetch(query, {
    headers: {
      apikey: fixture.publishableKey,
      Authorization: "Bearer " + fixture.actors.owner.session.access_token,
    },
  });
  expect(read.ok).toBe(true);
  expect(await read.json()).toEqual([{ id: seasonID }]);
});

test("an owner can create an away playoff game and safely group it by season on iPad", async ({browser}) => {
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  try {
    await signed(page, "owner");
    await goToTeamPage(page, "Games");
    await page.getByRole("button", {name: "Record stats", exact: true}).tap();
    await page.getByText("Add game", {exact: true}).tap();
    const opponent = "TEST ONLY menu " + randomUUID().slice(0, 8);
    await page.getByLabel("Opponent", {exact: true}).fill(opponent);
    const date = await page.getByLabel("Date", {exact: true}).inputValue();
    await page.getByRole("radio", {name: "Away", exact: true}).check();
    await page.getByRole("radio", {name: "Playoff", exact: true}).check();
    const players = page.getByRole("group", { name: "Players available for this game" }).getByRole("checkbox");
    expect(await players.count()).toBeGreaterThan(0);
    for (const player of await players.all()) {
      await expect(player).toBeChecked();
      await player.uncheck();
    }
    await expect(page.getByRole("button", {name: "Create team game"})).toBeDisabled();
    await page.getByRole("button", {name:"Select all",exact:true}).tap();
    const create = page.waitForRequest(r => r.url().endsWith("/rpc/web_create_assigned_game"));
    await page.getByRole("button", {name: "Create team game"}).tap();
    expect((await create).postDataJSON()).toMatchObject({p_home_away:"away",p_game_type:"playoff"});
    await expect(page.getByRole("heading", {name: opponent})).toBeVisible();
    await expect(page.getByRole("navigation", {name: "Game workspace"})).toHaveCount(0);
    await page.getByRole("button", {name:"Back to team games"}).tap();
    await page.getByText("Add game", {exact:true}).tap();
    await page.getByLabel("Opponent", {exact:true}).fill(opponent);
    await page.getByRole("button", {name:"Open existing game"}).tap();
    await expect(page.getByRole("heading", {name: opponent})).toBeVisible();

    await goToTeamPage(page, "Settings");
    await page.getByRole("button", {name: "Game seasons", exact:true}).tap();
    const seasons = page.getByRole("region", {name: "Game seasons"});
    const names = ["A", "B"].map(suffix => opponent + " " + suffix);
    for (const name of names) {
      await expect(seasons.getByLabel("Season name")).toBeAttached();
      if (!await seasons.getByLabel("Season name").isVisible()) await seasons.getByText("New season", {exact:true}).tap();
      await seasons.getByLabel("Season name").fill(name);
      await seasons.getByRole("button", {name:"Create season"}).tap();
      await expect(seasons.getByRole("heading", {name: "Choose games for " + name})).toBeVisible();
      if (name === names[0]) {
        await seasons.getByRole("button", {name: `Add ${opponent} on ${date} to ${name}`,exact:true}).tap();
        await expect(seasons.getByRole("listitem").filter({hasText:opponent})).toContainText("In this season");
      }
    }
    const move = seasons.getByRole("button", {name: `Move ${opponent} on ${date} to ${names[1]}`,exact:true});
    const dialog = page.getByRole("dialog", { name: "Move game to another season?" });
    await move.tap();
    await expect(dialog).toContainText(`from ${names[0]} to ${names[1]}`);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
    await expect(move).toBeEnabled();
    await move.tap();
    await dialog.getByRole("button", { name: "Move game", exact: true }).tap();
    await expect(seasons.getByRole("listitem").filter({hasText:opponent})).toContainText("In this season");
  } finally { await page.close(); }
});
