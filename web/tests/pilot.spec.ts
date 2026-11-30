import { goToTeamPage, openTeamMenu, teamSections } from "./team-navigation";
import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
const evidence =
  process.env.TEAMSTATS_EVIDENCE ?? "../.scratch/teamstats-web/rendered-round2";
mkdirSync(evidence, { recursive: true });
async function demo(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "My drafts", exact: true }).click();
  await page
    .getByRole("button", { name: "Try sample demo", exact: true })
    .click();
  await expect(
    page.getByText("SAMPLE DEMO · TEST ONLY", { exact: true }),
  ).toBeVisible();
}

test("repair three attempts with unknown makes inline before recording the next shot", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await demo(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await button("Record box score").click();
  await button("Single player").click();
  await page.getByLabel("Twos attempted", { exact: true }).fill("3");
  await button("Quick entry").click();
  const makes = page.getByLabel("Twos: How many were made?");
  await expect(makes).toHaveValue("");
  await makes.fill("4");
  await expect(button("Set makes")).toBeDisabled();
  await makes.fill("0");
  await button("Set makes").click();
  await expect(page.getByText("0 made · 3 attempted")).toBeVisible();
  await button("Record 2P make").click();
  await expect(page.getByText("1 made · 4 attempted")).toBeVisible();
  await button("Record 2P miss").click();
  await expect(page.getByText("1 made · 5 attempted")).toBeVisible();
  await button("Undo last action").click();
  await button("Save in this browser").click();
  await expect(page.getByText("Sample data saved in this browser only.")).toBeVisible();
  await page.reload();
  await button("My drafts").click();
  await button("Try sample demo").click();
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await button("Record box score").click();
  await button("Quick entry").click();
  await expect(page.getByText("1 made · 4 attempted")).toBeVisible();
});

test("practice timeline entry, save/reopen and plan PDF", async ({ page }) => {
  await demo(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/desktop-workspace-light.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: /TEST ONLY shooting practice/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "Practice plan", exact: true }),
  ).toBeVisible();
  await page.pdf({
    path: evidence + "/synthetic-practice-plan.pdf",
    format: "A4",
    printBackground: true,
  });
  await page.getByText("Log a completed activity", {exact: true}).click();
  await page.getByLabel("Completed activity", { exact: true }).fill("Stretches");
  await page.getByRole("button", { name: "Log completed activity", exact: true }).click();
  await page
    .getByRole("button", { name: "Save in this browser", exact: true })
    .click();
  await expect(
    page.getByText("Sample data saved in this browser only."),
  ).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/desktop-practice-shooting.png",
    fullPage: true,
  });
  await page.reload();
  await page.getByRole("button", { name: "My drafts", exact: true }).click();
  await page
    .getByRole("button", { name: "Try sample demo", exact: true })
    .click();
  await page
    .getByRole("button", { name: /TEST ONLY shooting practice/ })
    .click();
  await expect(page.getByText("Stretches", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Shooting", exact: true }).click();
  await page.getByRole("button", { name: "Record 12 minute shooting", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Start rotation 1", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Spot 1 makes", { exact: true })).toHaveCount(0);
});

test("court locations automatically select shot value, with manual override and explicit recording", async ({
  page,
}) => {
  await demo(page);
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  const court = page.getByRole("img", { name: /Schematic court/ });
  const two = page.getByRole("button", { name: "2 points", exact: true });
  const three = page.getByRole("button", { name: "3 points", exact: true });
  const observations = page.locator(".observation");
  const before = await observations.count();
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    const bounds = (await court.boundingBox())!;
    for (const [x, y, value] of [
      [250, 250, 2],
      [250, 350, 3],
      [20, 50, 3],
      [50, 50, 2],
      [480, 50, 3],
    ]) {
      await court.click({
        position: { x: (bounds.width * x) / 500, y: (bounds.height * y) / 420 },
      });
      await expect(value === 2 ? two : three).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(observations).toHaveCount(before);
    }
  }
  await two.click();
  await expect(two).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Make", exact: true }).click();
  await expect(
    page.getByText("TEST ONLY Player A · 2PT make", { exact: true }),
  ).toBeVisible();
  await expect(observations).toHaveCount(before + 1);
  await page
    .getByText("Choose location without tapping the court", { exact: true })
    .click();
  await page
    .getByRole("button", { name: "Select center location", exact: true })
    .click();
  await expect(two).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Horizontal location (%)", { exact: true }).fill("0");
  await expect(three).toHaveAttribute("aria-pressed", "true");
  await expect(observations).toHaveCount(before + 1);
});

test("game court provisional selection, explicit value, FT, correction Undo and optional quarters", async ({
  page,
}) => {
  await demo(page);
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await expect(
    page.getByRole("button", { name: "Make", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("img", { name: /Schematic court/ })
    .click({ position: { x: 120, y: 150 } });
  await page.getByRole("button", { name: "3 points", exact: true }).click();
  await page.getByRole("button", { name: "Make", exact: true }).click();
  await expect(
    page.getByText("TEST ONLY Player A · 3PT make", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Free throw missed", exact: true })
    .click();
  await expect(
    page.getByText("TEST ONLY Player A · FT miss", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Free throw missed · saved.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Undo last change", exact: true })
    .click();
  await expect(
    page.getByText("TEST ONLY Player A · FT miss", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Last change undone.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Quarter 1", { exact: true })).toBeVisible();
  for (const next of ["Quarter 2", "Quarter 3", "Quarter 4"]) {
    await page.getByRole("button", { name: "Next quarter" }).click();
    await expect(page.getByText(next, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Start overtime" }).click();
  await expect(page.getByText("Overtime", { exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/desktop-game-court-light.png",
    fullPage: true,
  });
  await page.reload();
  await page.getByRole("button", { name: "My drafts", exact: true }).click();
  await page
    .getByRole("button", { name: "Try sample demo", exact: true })
    .click();
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await expect(page.getByText("Overtime", { exact: true })).toBeVisible();
  await expect(
    page.getByText("TEST ONLY Player A · 3PT make", { exact: true }),
  ).toBeVisible();
});

test("manual modes share a box score and exclude unselected sheets", async ({
  page,
}) => {
  await demo(page);
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await page
    .getByRole("button", { name: "Record box score", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Single player", exact: true })
    .click();
  await page.getByLabel("Threes attempted", { exact: true }).fill("8");
  await page.getByLabel("Threes made", { exact: true }).fill("7");
  await expect(page.getByLabel("Points", { exact: true })).toContainText("21");
  await page.getByRole("button", { name: "Roster table", exact: true }).click();
  await expect(
    page.getByLabel("TEST ONLY Player A Threes attempted", { exact: true }),
  ).toHaveValue("8");
  await page
    .getByRole("button", { name: "Save in this browser", exact: true })
    .click();
  await expect(
    page.getByText("Sample data saved in this browser only."),
  ).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/desktop-manual-table.png",
    fullPage: true,
  });
  await expect(
    page.getByRole("button", { name: "Possessions", exact: true }),
  ).toHaveCount(0);
});

test("responsive phone/tablet, dark, reduced motion and accessible scrolling render evidence", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await demo(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/phone-workspace-light.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/phone-game-court-light.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Record box score", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Single player", exact: true })
    .click();
  await page.getByLabel("Threes attempted", { exact: true }).fill("8");
  await page.getByLabel("Threes made", { exact: true }).fill("7");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/phone-manual-warning.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Roster table", exact: true }).click();
  await page
    .getByRole("button", { name: "Scroll Box-score roster right" })
    .click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/phone-manual-far-right.png",
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/tablet-manual-dark-reduced-motion.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Save in this browser", exact: true })
    .click();
  await page.getByRole("button", { name: "Court", exact: true }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: evidence + "/tablet-game-dark.png",
    fullPage: true,
  });
});

test("quarter persists despite unrelated invalid manual input; capture selection survives tabs", async ({
  page,
}) => {
  await demo(page);
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await page
    .getByRole("group", { name: "Quick player selection" })
    .getByRole("button", { name: /#1/ })
    .click();
  await page.getByRole("button", { name: "3 points", exact: true }).click();
  await page.getByRole("button", { name: "Next quarter" }).click();
  await page
    .getByRole("button", { name: "Record box score", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Single player", exact: true })
    .click();
  await page.getByLabel("Assists", { exact: true }).fill("-1");
  await page.getByRole("button", { name: "Court", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "3 points", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .getByRole("group", { name: "Quick player selection" })
      .getByRole("button", { name: /#1/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Next quarter" }).click();
  await expect(
    page.getByText("Quarter 3", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Record box score", exact: true })
    .click();
  await expect(page.getByLabel("Assists", { exact: true })).toHaveValue("-1");
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("teamstats.web.demo.v1")!),
  );
  expect(
    stored.sessions.find((s: { kind: string }) => s.kind === "game").quarter,
  ).toBe("Quarter 3");
  expect(
    stored.sessions.find((s: { kind: string }) => s.kind === "game").manual.box,
  ).toEqual({});
});

test("same browser tabs cannot both overwrite one base revision", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const second = await context.newPage();
  await second.goto("/");
  for (const p of [page, second]) {
    await p.getByRole("button", { name: "My drafts", exact: true }).click();
    await p.getByRole("button", { name: "Add game", exact: true }).click();
    await p
      .getByLabel("Opponent", { exact: true })
      .fill(p === page ? "TEST ONLY first tab" : "TEST ONLY second tab");
  }
  await Promise.all([
    page
      .getByRole("button", { name: "Create game draft", exact: true })
      .click(),
    second
      .getByRole("button", { name: "Create game draft", exact: true })
      .click(),
  ]);
  await expect
    .poll(async () => {
      const rejected = await Promise.all(
        [page, second].map((p) => p.getByRole("alert").count()),
      );
      return rejected.some((n) => n > 0);
    })
    .toBe(true);
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("teamstats.web.local.v1")!),
  );
  expect(saved.sessions).toHaveLength(1);
  expect(saved.revision).toBe(1);
});

test("task wording separates device drafts, team sign-in and draft settings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByText("TEAM WORKSPACE", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("heading", {
      name: "Team sign-in is not ready",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Project URL", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(
    /Supabase|authoritative|RPC|JWT|UUID/,
  );
  await demo(page);
  await page
    .getByRole("button", { name: /TEST ONLY shooting practice/ })
    .click();
  await expect(page.locator(".print-heading")).not.toContainText(
    /[0-9a-f]{8}-[0-9a-f-]{27}/i,
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .locator("summary")
    .filter({ hasText: /^Players$/ })
    .click();
  await page
    .getByRole("textbox", { name: "Player name", exact: true })
    .fill("TEST ONLY Copy player");
  await page
    .getByRole("textbox", { name: "Jersey number", exact: true })
    .fill("0");
  await page.getByRole("button", { name: "Add player", exact: true }).click();
  await page
    .getByRole("button", { name: "Save in this browser", exact: true })
    .click();
  await expect(
    page.getByText("Sample data saved in this browser only.", { exact: true }),
  ).toBeVisible();
  await page
    .locator("summary")
    .filter({ hasText: /^Tracking templates$/ })
    .click();
  await page
    .getByRole("textbox", { name: "Template name", exact: true })
    .fill("TEST ONLY Copy drill");
  await page
    .getByRole("textbox", { name: "What counts?", exact: true })
    .fill("TEST ONLY synthetic rule");
  await page.getByRole("button", { name: "Add template", exact: true }).click();
  await expect(
    page.getByText("Sample data saved in this browser only.", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Unsaved changes — keep this tab open until saved.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: evidence + "/phone-draft-settings.png",
    fullPage: true,
  });
});

test("unreadable browser drafts show a recovery action without echoing private contents or an empty state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const broken = '{"private fixture contents"';
  await page.addInitScript(
    (raw) => localStorage.setItem("teamstats.web.local.v1", raw),
    broken,
  );
  await page.goto("/");
  await page.getByRole("button", { name: "My drafts", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Your saved drafts could not be opened. Nothing was overwritten.",
  );
  await expect(page.getByRole("alert")).not.toContainText("private fixture");
  await expect(
    page.getByRole("button", {
      name: "Download unreadable backup",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Practices", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Retry load", exact: true }).click();
  expect(
    await page.evaluate(() => localStorage.getItem("teamstats.web.local.v1")),
  ).toBe(broken);
  await page.screenshot({
    path: evidence + "/phone-unreadable-draft-recovery.png",
    fullPage: true,
  });
});

test("practice and game draft sections and type-specific actions open the correct records", async ({
  page,
}) => {
  await demo(page);
  const practices = page.getByRole("region", {
    name: "Practices",
    exact: true,
  });
  const games = page.getByRole("region", { name: "Games", exact: true });
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      practices.getByRole("heading", { name: "Practices", exact: true }),
    ).toBeVisible();
    await expect(
      games.getByRole("heading", { name: "Games", exact: true }),
    ).toBeVisible();
    await expect(
      practices.getByRole("button", { name: /Open practice/ }),
    ).toHaveCount(1);
    await expect(games.getByRole("button", { name: /Open game/ })).toHaveCount(
      1,
    );
    await page.screenshot({
      path: evidence + `/session-groups-${width}.png`,
      fullPage: true,
    });
  }
  await practices.getByRole("button", { name: /Open practice/ }).click();
  await expect(
    page.getByRole("heading", {
      name: "TEST ONLY shooting practice",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "All practices & games", exact: true })
    .click();
  await expect(
    practices.getByRole("button", { name: "Add practice" }),
  ).toBeVisible();
  await games.getByRole("button", { name: /Open game/ }).click();
  await expect(
    page.getByRole("heading", { name: "TEST ONLY opponent", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "All practices & games", exact: true })
    .click();
  await expect(games.getByRole("button", { name: "Add game" })).toBeVisible();
  await expect(
    practices.getByRole("button", { name: /Open practice/ }),
  ).toHaveCount(1);
  // Only this test context's synthetic demo is changed to exercise an empty filter.
  await page.evaluate(() => {
    const key = "teamstats.web.demo.v1";
    const db = JSON.parse(localStorage.getItem(key)!);
    db.sessions = db.sessions.filter(
      (s: { kind: string }) => s.kind === "practice",
    );
    localStorage.setItem(key, JSON.stringify(db));
  });
  await page.reload();
  await page.getByRole("button", { name: "My drafts", exact: true }).click();
  await page
    .getByRole("button", { name: "Try sample demo", exact: true })
    .click();
  await expect(games.getByText("No games yet", { exact: true })).toBeVisible();
  await expect(
    practices.getByRole("button", { name: /Open practice/ }),
  ).toHaveCount(1);
});

test("login-first landing keeps legacy browser tools separate and never asks normal users for server keys", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Sign in to TeamStats", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Plan the work. Record what happened. Review it together."),
  ).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Project URL", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Publishable key", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Try sample demo", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "My drafts", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "My drafts", exact: true }),
  ).toBeVisible();
});

test("simulated public pilot origin cannot display legacy browser drafts or accept user-supplied connection overrides", async ({
  page,
  baseURL,
}) => {
  // Simulated host rendering only; this does not establish public hosting or delivery.
  await page.route("http://teamstats-pilot.example/**", async (route) => {
    const response = await route.fetch({
      url: route
        .request()
        .url()
        .replace("http://teamstats-pilot.example", baseURL!),
    });
    await route.fulfill({ response });
  });
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "teamstats.web.local.v1") document.documentElement.dataset.readLocalDraft = "yes";
      return read.call(this, key);
    };
    localStorage.setItem(
      "teamstats.web.local.v1",
      "{broken TEST ONLY previous draft}",
    );
    localStorage.setItem(
      "teamstats-web-public-config",
      JSON.stringify({
        url: "http://127.0.0.1:55823",
        key: "invalid TEST ONLY override",
      }),
    );
  });
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("http://teamstats-pilot.example/");
  const form = page.locator(".sign-in-form");
  const formBox = (await form.boundingBox())!;
  expect(Math.abs(formBox.x + formBox.width / 2 - 512)).toBeLessThan(3);
  expect(formBox.width).toBeGreaterThanOrEqual(280);
  expect(await page.locator("html").getAttribute("data-read-local-draft")).toBeNull();
  await expect(
    page.getByRole("navigation", { name: "Workspace navigation", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Sign in to TeamStats", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Team sign-in is not ready",
      exact: true,
    }),
  ).toBeVisible();
  for (const name of [
    "My drafts",
    "Settings",
    "Try sample demo",
    "Download backup",
  ])
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
      0,
    );
  await page
    .getByRole("link", { name: "Rutgers Prep Basketball home" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Sign in to TeamStats", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/previous draft|Your saved drafts could not be opened/),
  ).toHaveCount(0);
});

test("team results, recording, roster and saved plan sharing", async ({
  page,
}) => {
  page.setDefaultTimeout(7000);
  const team = "test-team";
  const actor = "test-manager";
  const api = "http://127.0.0.1:59999";
  const game = {
    id: "test-game",
    team_id: team,
    date: "2037-01-03",
    opponent: "TEST ONLY A",
    home_away: "home",
    game_type: "regularSeason",
    publication_generation: 0,
  };
  const otherGame = { ...game, id: "other-game", opponent: "TEST ONLY B" };
  const practice = {
    id: "test-practice",
    current_snapshot_id: "initial-snapshot",
    accepted_snapshot_id: "initial-snapshot",
    team_id: team,
    kind: "practice",
    title: "TEST ONLY plan",
    session_date: game.date,
    revision: 1,
    status: "draft",
    author_user_id: "other-manager",
    recorder_user_id: "other-manager",
    clock_user_id: actor,
    assignment_revision: 1,
    clock_revision: 0,
    clock_seconds: 0,
    clock_period: "Quarter 1",
  };
  const chart = {
    ...practice,
    id: "test-chart",
    recorder_user_id: actor,
    kind: "game",
    game_id: game.id,
    title: "TEST ONLY A chart",
  };
  const user = {
    id: actor,
    email: "test@example.invalid",
    email_confirmed_at: "2037-01-01",
    aud: "authenticated",
    role: "authenticated",
  };
  const capabilities = ["stats.record", "stats.publish", "sessions.record", "sessions.manage", "sessions.publish", "plans.manage"];
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.addInitScript(
    ({ api, user }) => {
      localStorage.setItem(
        "teamstats-web-public-config",
        JSON.stringify({
          url: api,
          key: "sb_publishable_test_only_browser_fixture",
        }),
      );
      localStorage.setItem(
        "teamstats-web-auth:" + api,
        JSON.stringify({
          access_token: "TEST_ONLY",
          refresh_token: "TEST_ONLY",
          user,
          expires_at: Date.now() / 1000 + 3600,
        }),
      );
    },
    { api, user },
  );
  let chartPublished = false;
  let chartLinked = false;
  let boxPublished = false;
  let officialShooting = false;
  let sharedPlan: object[] = [];
  let resultFails = false;
  let shareRequests = 0;
  let canEditRoster = true;
  const rosterRows: {
    id: string;
    display_name: string;
    number: string;
    version: number;
    first_name: string;
    last_name: string;
    photo: string | null;
  }[] = [];
  let rosterWrites = 0;
  const entry = {
    id: practice.id,
    kind: "practice",
    title: practice.title,
    date: game.date,
    venue: "home",
    season: "regularSeason",
    protocol: "",
    players: [
      {
        id: "42cbd8f2-3832-48c1-a9d7-1f14b19f1e81",
        name: "Original practice name",
        number: "00",
        version: 1,
      },
    ],
    spots: Array.from({ length: 9 }, (_, index) => "Spot " + (index + 1)),
    plan: [
      {
        id: "test-drill",
        name: "Test drill",
        minutes: "5",
        instructions: "Test only",
      },
    ],
    shooting: {},
    ft: {},
    observations: [] as import("../src/domain").Observation[],
    changes: [],
    savedAt: "2037-01-03T00:00:00Z",
  };
  const player = entry.players[0];
  const rosterRow = {
    id: player.id,
    roster_id: player.id,
    display_name: "Test Player",
    jersey_number: "24",
    version: player.version,
  };
  let draftBox = {
    id: "test-draft-box",
    dataset_id: "test-dataset",
    team_id: team,
    game_id: game.id,
    author_user_id: actor,
    dataset_type: "box_scores",
    revision: 1,
    status: "draft",
    covered_roster: [{ id: player.id, version: player.version }],
    records: [],
    base_published_version_id: null,
  };
  let gameEntry = {
    ...entry,
    id: chart.id,
    kind: "game",
    title: chart.title,
    courtBox: true,
  };
  const chartReply = (operationID?: string) => ({
    session: { ...chart, box_shooting: true },
    document: { schema: 1, session: gameEntry },
    document_scope: "working",
    server_time: entry.savedAt,
    operation_id: operationID,
  });
  let hoopOperation: string | undefined;
  let hoopRequests = 0;
  let hoopReceiptChecks = 0;
  let handoffRequests = 0;
  let hoopKey = "";
  const hoopLabel = "Hoop 1 · 12 minute shooting";
  let recordedByThisUser: boolean | undefined;
  let releaseClaim!: () => void;
  const claimHeld = new Promise<void>((resolve) => {
    releaseClaim = resolve;
  });
  let activityRequests = 0;
  await page.route(api + "/**", async (route) => {
    const request = route.request();
    const name = new URL(request.url()).pathname.split("/").at(-1)!;
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
    };
    if (request.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    if (name === "web_results" && resultFails)
      return route.fulfill({ status: 500, json: { code: "500" }, headers });
    const args = request.postDataJSON?.();
    if (name === "web_save_game_stats") {
      const [item] = args.p_items;
      expect(item.records).toEqual([
        { gameID: game.id, playerID: player.id, values: { assists: 1 } },
      ]);
      draftBox = { ...draftBox, id: item.result_id, revision: 2, status: "published", records: item.records };
      return route.fulfill({ json: [draftBox], headers });
    }
    if (name === "web_session_state" && args?.p_session_id === chart.id)
      return route.fulfill({ json: chartReply(), headers });
    if (name === "web_session_command" && args?.p_session_id === chart.id) {
      expect(args.p_action).toBe("save_shared");
      expect(args.p_expected_revision).toBe(chart.revision);
      expect(args.p_document.session.courtBox).toBe(true);
      chart.revision++;
      gameEntry = args.p_document.session;
      return route.fulfill({ json: chartReply(args.p_operation_id), headers });
    }
    if (name === "web_take_over_spot_hoop") {
      handoffRequests++;
      expect(args).toMatchObject({
        p_team_id: team,
        p_session_id: practice.id,
        p_hoop: hoopKey,
        p_expected_revision: practice.revision,
      });
      if (handoffRequests === 1) {
        practice.revision++;
        return route.fulfill({ status: 409, json: { code: "PT409" }, headers });
      }
      recordedByThisUser = true;
      return route.fulfill({
        json: {
          session_id: practice.id,
          hoop: hoopKey,
          recorder_user_id: actor,
        },
        headers,
      });
    }
    if (name === "web_session_receipt" && hoopOperation && args.p_operation_id === hoopOperation) {
      hoopReceiptChecks++;
      return route.fulfill({ headers, json: {
        operation_id: hoopOperation, session: { id: practice.id }, count: entry.observations.filter(row => row.note?.startsWith(hoopKey)).length,
      } });
    }
    if (name === "web_save_practice_station") {
      expect(args.p_device_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(args.p_share).toBe(true);
      hoopRequests++;
      expect(args).toMatchObject({
        p_team_id: team,
        p_session_id: practice.id,
        p_hoop: hoopKey,
      });
      const rows: typeof entry.observations = args.p_observations;
      const receipt = () => ({
        operation_id: args.p_command_id,
        session: { id: practice.id },
        count: entry.observations.filter(row => row.note?.startsWith(hoopKey)).length,
      });
      if (!args.p_expected_count) {
        expect(rows.map((row) => row.template.name)).toEqual([
          "Spot shooting group",
          "Spot shooting rotation",
          "Spot shooting turn",
        ]);
        expect(entry.observations).toHaveLength(0);
        await claimHeld;
        recordedByThisUser = true;
        entry.observations.push(...rows);
        practice.revision++;
        return route.fulfill({ json: receipt(), headers });
      }
      expect(args.p_expected_count).toBe(3);
      expect(rows).toHaveLength(1);
      expect(rows[0].values).toMatchObject({ made: "1", attempts: "1" });
      if (!hoopOperation) {
        hoopOperation = args.p_command_id;
        entry.observations.push(...rows);
        practice.revision++;
        return route.fulfill({ status: 503, json: { code: "503" }, headers });
      }
      expect(args.p_command_id).toBe(hoopOperation);
      expect(rows[0]).toEqual(entry.observations.at(-1));
      return route.fulfill({ json: receipt(), headers });
    }
    if (name === "web_append_shared_practice_activity") {
      activityRequests++;
      expect(args).toMatchObject({
        p_team_id: team,
        p_session_id: practice.id,
        p_name: "Scrimmage",
      });
      entry.observations.push({
        id: args.p_command_id,
        playerID: null,
        at: new Date().toISOString(),
        note: args.p_name,
        values: {},
        template: {
          id: "92b0e320-f0e6-44c9-bd56-f9b5e27daa05",
          version: 1,
          name: "Practice activity",
          kind: "note",
          definition: "Activity completed during this practice.",
        },
      });
      practice.revision++;
      return route.fulfill({
        json: {
          session_id: practice.id,
          operation_id: args.p_command_id,
          revision: practice.revision,
        },
        headers,
      });
    }
    if (name === "web_session_command" && args?.p_session_id === practice.id) {
      expect(args.p_action).toBe("save_shared");
      expect(args.p_expected_revision).toBe(practice.revision);
      shareRequests++;
      entry.plan = args.p_document.session.plan;
      const drill = entry.plan.find(p => p.name === "12 minute shooting");
      if (drill) hoopKey = "Hoop 1 / Drill " + drill.id + " / 12";
      practice.revision++;
      practice.current_snapshot_id = practice.accepted_snapshot_id = args.p_operation_id;
      sharedPlan = [
        {
          id: "test-shared-plan",
          kind: "builder",
          revision: 1,
          is_current: true,
          operation_id: args.p_operation_id,
          builder: structuredClone(entry),
          shared_at: entry.savedAt,
        },
      ];
      return route.fulfill({ json: { session: practice, operation_id: args.p_operation_id, document: args.p_document,
        document_scope: "working", server_time: entry.savedAt }, headers });
    }
    if (name === "web_save_roster_player") {
      rosterWrites++;
      const row = {
        id: args.p_roster_id,
        display_name: args.p_first_name + " " + args.p_last_name,
        number: args.p_jersey_number,
        version: (args.p_expected_version ?? 0) + 1,
        first_name: args.p_first_name,
        last_name: args.p_last_name,
        photo: args.p_photo,
      };
      const at = rosterRows.findIndex((p) => p.id === row.id);
      if (at < 0) rosterRows.push(row);
      else rosterRows[at] = row;
      return route.fulfill({ json: row.id, headers });
    }
    const replies: Record<string, unknown> = {
      roster_entries: [rosterRow],
      roster_entry_revisions: [rosterRow],
      stats_open_draft: draftBox,
      web_stats_export_access: { allowed: false },
      web_announcements: { can_post: false, posts: [] },
      web_roster: { can_edit: canEditRoster, players: rosterRows },
      user,
      web_signup_status: { has_access: true, configured: true, request: null },
      team_access: {
        team_id: team,
        user_id: actor,
        capabilities,
        access_revision: 1,
        is_owner: false,
        can_propose_stats: true,
      },
      teams: [{ id: team, name: "TEST ONLY team" }],
      games: [game, otherGame],
      web_results: {
        games: [args?.p_game_id === otherGame.id ? otherGame : game],
        versions: boxPublished
          ? [
              {
                id: "test-sheet",
                game_id: game.id,
                dataset_type: "box_scores",
                records: [
                  {
                    playerID: entry.players[0].id,
                    values: officialShooting
                      ? { points: 0, twosMade: 0, twosMissed: 0, assists: 2 }
                      : { assists: 2 },
                  },
                ],
              },
            ]
          : [],
        charts: chartPublished
          ? [
              {
                id: chart.id,
                game_id: game.id,
                title: chart.title,
                snapshot_id: "test-snapshot",
                box_shooting: chartLinked,
                players: entry.players,
                events: [
                  {
                    id: "test-ft",
                    kind: "freeThrow",
                    team: "ours",
                    playerID: entry.players[0].id,
                    value: 1,
                    made: true,
                  },
                ],
              },
            ]
          : [],
      },
      web_sessions: [
        practice,
        chart,
        {
          ...chart,
          id: "other-chart",
          game_id: otherGame.id,
          title: "TEST ONLY B chart",
        },
      ],
      web_claim_practice_device: { pending_hoops: [hoopKey], hoop_versions: { [hoopKey]: "test-version" } },
      web_session_state: {
        practice_finish: {
          ended_at: null, revision: practice.revision,
          pending_hoops: recordedByThisUser === undefined ? [] : [hoopKey], confirmed_hoops: [],
          hoop_versions: recordedByThisUser === undefined ? {} : { [hoopKey]: "test-version" },
        },
        spot_hoops:
          recordedByThisUser === undefined
            ? {}
            : { [hoopKey]: recordedByThisUser },
        session: practice,
        document: { schema: 1, session: entry },
        document_scope: "working",
        server_time: entry.savedAt,
      },
      web_plan_list: sharedPlan,
    };
    return route.fulfill({ json: replies[name] ?? [], headers });
  });
  await page.goto("/");
  await goToTeamPage(page, "Games");
  const resultsGame = page.getByRole("combobox", {
    name: "Game",
    exact: true,
  });
  await resultsGame.selectOption(game.id);
  await expect(
    page.getByText("No results published yet", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".published-results table")).toHaveCount(0);
  chartPublished = true;
  await page
    .getByRole("button", { name: "Refresh results", exact: true })
    .click();
  await expect(
    page.getByText("No box-score data for this selection.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Free throws: 1 of 1 made.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("No court shots recorded for this selection.", {
      exact: true,
    }),
  ).toBeVisible();
  chartLinked = true;
  boxPublished = true;
  await page
    .getByRole("button", { name: "Refresh results", exact: true })
    .click();
  const teamBox = page.getByRole("region", { name: "Basketball box score" });
  const score = teamBox.getByRole("row", { name: /^Team / }).getByRole("cell");
  await expect(score.nth(0)).toHaveText("1");
  await expect(score.nth(2)).toHaveText("2");
  await expect(
    page.getByText(/Recorded shooting from published shot charts/),
  ).toBeVisible();
  officialShooting = true;
  await page
    .getByRole("button", { name: "Refresh results", exact: true })
    .click();
  await expect(score.nth(0)).toHaveText("0");
  await expect(
    page.getByText(/Recorded shooting from published shot charts/),
  ).toHaveCount(0);
  await page.getByText("Which stats are included?", { exact: true }).click();
  const totals = page.getByRole("region", {
    name: "Published game and season totals",
    exact: true,
  });
  const more = page.getByRole("button", {
    name: "Scroll Published game and season totals right",
    exact: true,
  });
  await expect(totals.getByRole("row", { name: /^Points 0 / })).toBeVisible();
  await page.setViewportSize({ width: 1360, height: 1000 });
  await expect(more).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(more).toBeVisible();
  await more.click();
  await expect
    .poll(() => totals.evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);
  expect(
    await totals.evaluate((el) => getComputedStyle(el).scrollbarWidth),
  ).toBe("none");
  await page.setViewportSize({ width: 820, height: 1180 });
  resultFails = true;
  await page
    .getByRole("button", { name: "Refresh results", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry results", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("No results published yet", { exact: true }),
  ).toHaveCount(0);

  await goToTeamPage(page, "Games");
  const nav = page.getByRole("navigation", {name: "Team section"});
  await expect(nav.getByRole("button")).toHaveText([...teamSections]);
  await page.getByRole("button",{name:"Record stats",exact:true}).click();
  resultFails = false;
  officialShooting = false;
  await page.getByRole("button", { name: /^TEST ONLY A / }).click();
  await expect(
    page.getByText(/Recorded shooting from the linked published chart/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Enter stats", exact: true }).click();
  await page
    .getByRole("button", { name: "Open stat sheet", exact: true })
    .click();
  const manualShooting = page.getByRole("checkbox", {
    name: "Enter official shooting manually",
  });
  const recordMake = page.getByRole("button", {
    name: "Record 2P make",
    exact: true,
  });
  await expect(recordMake).toHaveCount(0);
  await manualShooting.check();
  await expect(recordMake).toBeVisible();
  await manualShooting.uncheck();
  await page
    .getByRole("button", { name: "Record Assists: Not entered", exact: true })
    .click();
  const chartMode = page.getByRole("navigation", { name: "Box-score entry mode" })
    .getByRole("button", { name: "Shot chart", exact: true });
  await chartMode.click();
  await page.getByRole("dialog", { name: "Leave without saving?" }).getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByRole("button", { name: "Record Assists: 1", exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect(
    page.getByText("Saved. The team can see these stats.", { exact: true }),
  ).toBeVisible();
  await chartMode.click();
  await expect(
    page.getByRole("button", { name: /TEST ONLY A chart.*Record shots/ }),
  ).toBeVisible();
  await expect(
    page.getByText("TEST ONLY B chart", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Create team shot chart", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Add another shot chart", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /TEST ONLY A chart.*Record shots/ })
    .click();
  await expect(page.getByText("Add a game tracking rule", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "What to track" })).toHaveCount(0);
  await expect(page.getByText("Assign clock operator", { exact: true })).toHaveCount(0);
  await page.getByText("Assign recording staff", { exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Recorder", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Clock operator" })).toHaveCount(0);
  await page.getByText("Assign recording staff", { exact: true }).click();
  await page.getByRole("button", { name: "Next quarter" }).click();
  await expect(page.getByText("Quarter 2", { exact: true })).toBeVisible();
  await page.getByText("Box score from this chart", { exact: true }).click();
  await expect(
    page.getByText("No shots recorded for our players yet."),
  ).toBeVisible();
  await page
    .getByRole("group", { name: "Quick player selection" })
    .getByRole("button", { name: /Test Player/ })
    .click();
  await page
    .getByRole("button", { name: "Free throw made", exact: true })
    .click();
  await expect(
    page.getByText("Saved to team.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Box score from this chart · 1 recorded point", {
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Undo last change", exact: true })
    .click();
  await expect(
    page.getByText("No shots recorded for our players yet."),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Back to game shot charts", exact: true })
    .click();
  await page.getByRole("button", { name: "Back to game", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await openTeamMenu(page);
  await expect(
    page.getByRole("button", { name: "Roster", exact: true }),
  ).toBeInViewport();
  await goToTeamPage(page, "Roster");
  await expect(
    page.getByRole("heading", { name: "No players yet", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add player", exact: true }).click();
  const form = page.locator(".roster-form");
  await form.getByRole("button", { name: "Save player", exact: true }).click();
  expect(rosterWrites).toBe(0);
  const first = form.getByLabel("First name", { exact: true });
  const last = form.getByLabel("Last name", { exact: true });
  const number = form.getByLabel("Jersey number", { exact: true });
  await expect(first).toBeFocused();
  await first.fill("Test");
  await last.fill("Player");
  await number.fill("00");
  await form.getByRole("button", { name: "Save player", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Test Player saved." }),
  ).toBeVisible();
  await expect(page.locator(".roster-row")).toContainText("#00");
  expect(rosterRows[0].photo).toBeNull();

  await page
    .getByRole("button", { name: "Edit Test Player", exact: true })
    .click();
  await expect(page.locator(".roster-row").filter({hasText:"Test Player"}).locator(".roster-form")).toBeVisible();
  await expect(last).toHaveValue("Player");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 12;
    canvas.height = 16;
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await form.getByLabel("Profile photo (optional)").setInputFiles({
    name: "test-profile.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  const preview = form.getByRole("img", { name: "Selected profile photo" });
  await expect
    .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(192);
  await form.getByRole("button", { name: "Save player", exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator(".roster-row img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBe(192);

  canEditRoster = false;
  await goToTeamPage(page, "Games");
  await goToTeamPage(page, "Roster");
  await expect(page.locator(".roster-row")).toContainText("Test Player");
  await expect(
    page.getByRole("button", { name: "Add player", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Edit Test Player", exact: true }),
  ).toHaveCount(0);
  expect(rosterWrites).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.screenshot({
    path: evidence + "/phone-roster.local.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 820, height: 1180 });
  await goToTeamPage(page, "Practices");
  await page.getByRole("button", { name: "Add practice", exact:true }).click();
  await expect(page.getByRole("textbox", {name:/practice name/i})).toHaveCount(0);
  await page.getByLabel("Date",{exact:true}).fill(practice.session_date);
  await page.getByRole("button", {name:"Open practice",exact:true}).click();
  await expect(page.getByRole("heading", {name:"Saturday, January 3, 2037"})).toBeVisible();
  await expect(page.getByRole("button", { name: /Share saved builder plan|Request a correction|Send for review/ })).toHaveCount(0);
  const timeline = page.getByRole("region", {name:"Practice activities",exact:true});
  await timeline.getByRole("button",{name:"Add activity",exact:true}).click();
  await timeline.getByRole("button",{name:"Add 12 minute shooting"}).click();
  await expect(timeline.getByText("12 minute shooting added to the plan.")).toBeVisible();
  expect(shareRequests).toBe(1);
  await expect(page.getByRole("button", {name:"Activity stats",exact:true})).toHaveCount(0);
  await timeline.getByRole("button",{name:"Add activity",exact:true}).click();
  await timeline.getByRole("button",{name:"Add 25 minute shooting"}).click();
  const station = (minutes: number) => timeline.getByRole("listitem").filter({has:page.locator("strong").filter({hasText:minutes+" minute shooting"})}).getByRole("button",{name:/(?:Record|Resume) at a hoop/});
  await station(25).click();
  await expect(page.getByRole("heading",{name:"25 minute shooting",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Back to practice",exact:true}).click();
  const recordHoop = station(12);
  await recordHoop.click();
  await expect(page.getByRole("heading",{name:"12 minute shooting",exact:true})).toBeVisible();
  const saveHoop = page.getByRole("button", {
    name: "Save hoop to practice",
    exact: true,
  });
  await page.getByRole("checkbox", { name: /Test Player/ }).check();
  await page
    .getByRole("button", { name: "Start rotation 1", exact: true })
    .click();
  const make = page.getByRole("button", {
    name: "Make for Test Player",
    exact: true,
  });
  await expect(make).toBeDisabled();
  releaseClaim();
  await expect(
    page.getByText(hoopLabel + " is ready. Record shots on the coach’s call.", {
      exact: true,
    }),
  ).toBeVisible();
  await make.click();
  await expect(page.getByText(hoopLabel + " · 1 change held on this tab.")).toBeVisible();
  expect(hoopRequests).toBe(1);
  await page
    .getByRole("button", { name: "Back to practice", exact: true })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave practice recorder", exact: true }).click();
  await recordHoop.click();
  await expect(
    page.getByText("Last: Test Player · Make · Right elbow", { exact: true }),
  ).toBeVisible();
  await saveHoop.click();
  await expect(
    page.getByText("Recover hoop entries", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Check hoop save", exact: true }).click();
  await expect(
    page.getByText(hoopLabel + " saved to practice.", { exact: true }),
  ).toBeVisible();
  await expect(saveHoop).toBeDisabled();
  expect(hoopRequests).toBe(2);
  expect(hoopReceiptChecks).toBe(1);
  await page
    .getByRole("button", { name: "Back to practice", exact: true })
    .click();
  await timeline.getByRole("button",{name:"Add activity",exact:true}).click();
  await timeline.getByLabel("Activity name", {exact:true}).fill("Scrimmage");
  await timeline.getByRole("button", {name:"Log as done",exact:true}).click();
  await expect(timeline.getByText("Scrimmage", {exact:true})).toBeVisible();
  expect(activityRequests).toBe(1);
  const nextActivity = timeline.getByLabel("Activity name", {exact:true});
  await expect(nextActivity).toBeFocused();
  await nextActivity.fill("Walk-through");
  await nextActivity.press("Enter");
  await expect(timeline.getByText("Walk-through added to the plan.")).toBeVisible();
  await expect(nextActivity).toBeFocused();
  expect(activityRequests).toBe(1);
  recordedByThisUser = false; // A different manager claimed the station before it reopened.
  await page
    .getByRole("button", { name: "Back to practices", exact: true })
    .click();
  await page.getByRole("button", { name: /Open practice/ }).click();
  await expect(timeline.getByText("Scrimmage", { exact: true })).toBeVisible();
  await recordHoop.click();
  await expect(
    page.getByText("Last: Test Player · Make · Right elbow", { exact: true }),
  ).toBeVisible();
  await expect(saveHoop).toBeDisabled();
  await expect(make).toBeDisabled();
  await expect(
    page.getByText(/Another manager is recording at this hoop/),
  ).toBeVisible();
  await page.getByText("Change hoop recorder", { exact: true }).click();
  const takeover = page.getByRole("button", {
    name: "Take over this hoop",
    exact: true,
  });
  await takeover.click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  expect(handoffRequests).toBe(0);
  await takeover.click();
  await page.getByRole("dialog").getByRole("button", { name: "Take over hoop", exact: true }).click();
  await expect(
    page.getByText(/This practice changed. Check the latest entries/),
  ).toBeVisible();
  await takeover.click();
  await page.getByRole("dialog").getByRole("button", { name: "Take over hoop", exact: true }).click();
  await expect(
    page.getByText("You’re recording at " + hoopLabel + ".", { exact: true }),
  ).toBeVisible();
  expect(handoffRequests).toBe(2);
  await page
    .getByRole("button", { name: "Miss for Test Player", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Back to practice", exact: true })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave practice recorder", exact: true }).click();
  // A held batch from an earlier release was a staff draft, even if today's recorder can share.
  await page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((k) => k.endsWith(":hoop"))!;
    const batch = JSON.parse(sessionStorage.getItem(key)!);
    delete batch.shareOnSave;
    sessionStorage.setItem(key, JSON.stringify(batch));
  });
  let draftSaves = 0;
  await page.route("**/rpc/web_save_practice_station", (route) => {
    const batch = route.request().postDataJSON();
    expect(batch.p_share).toBe(false);
    draftSaves++;
    entry.observations.push(...batch.p_observations);
    return route.fulfill({ json: { session: { id: practice.id }, operation_id: batch.p_command_id,
      count: batch.p_expected_count + batch.p_observations.length } });
  });
  await recordHoop.click();
  await saveHoop.click();
  await expect(page.getByText(hoopLabel + " saved to staff draft.", { exact: true })).toBeVisible();
  expect(draftSaves).toBe(1);
  await page.getByRole("button", { name: "Miss for Test Player", exact: true }).click();
  await page.getByRole("button", { name: "Back to practice", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave practice recorder", exact: true }).click();
  await page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((k) => k.endsWith(":hoop"));
    if (!key) throw Error("Expected a buffered hoop");
    const draft = JSON.parse(sessionStorage.getItem(key)!);
    draft.rows = [null];
    sessionStorage.setItem(key, JSON.stringify(draft));
  });
  await recordHoop.click();
  await expect(
    page.getByRole("heading", { name: "Hoop draft needs recovery" }),
  ).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download saved copy" }).click();
  expect((await downloaded).suggestedFilename()).toBe("hoop-draft.json");
  expect(hoopRequests).toBe(2);
  expect(hoopReceiptChecks).toBe(1);
});

test("spot shooting saves player-specific shot charts and physical rotation ordering", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const tabletPreview = process.env.TEAMSTATS_TABLET_PREVIEW_URL;
  if (tabletPreview) await page.goto(tabletPreview);
  else await demo(page);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const openPractice = async () =>
    page.getByRole("button", { name: /TEST ONLY shooting practice/ }).click();
  if (tabletPreview) {
    await button("Post announcement").click();
    await page.getByLabel("Title", { exact: true }).fill("Gym change");
    await page
      .getByLabel("Message", { exact: true })
      .fill("Start at hoop two.");
    await button("Post in preview").click();
    await expect(
      page.getByRole("heading", { name: "Gym change" }),
    ).toBeVisible();
    await button("Record 12 minute shooting").click();
  } else {
    await openPractice();
    await button("Shooting").click();
  }
  await button("Record 12 minute shooting").click();
  await page.getByRole("checkbox", { name: /TEST ONLY Player A/ }).check();
  await page.getByRole("checkbox", { name: /TEST ONLY Player B/ }).check();
  await button("Set shooting order").click();
  await button("TEST ONLY Player A").click();
  await button("Start rotation 1").click();
  for (let i = 0; i < 40; i++)
    await button("Make for TEST ONLY Player A").click();
  await button("Next shooter").click();
  await button("Miss for TEST ONLY Player B").click();
  await button("Next shooter").click();
  await button("Next rotation").click();
  const left = await button("Left elbow").boundingBox(),
    right = await button("Right elbow").boundingBox();
  expect(left!.x).toBeLessThan(right!.x);
  expect(left!.y).toBe(right!.y);
  await button("Left elbow").click();
  await button("Miss for TEST ONLY Player A").click();
  for (const action of ["Next rotation", "Next rotation", "Finish this hoop"]) {
    await button("Next shooter").click();
    await button("Next shooter").click();
    await button(action).click();
  }
  await button("Save in this browser").click();
  await page.reload();
  if (!tabletPreview) {
    await button("My drafts").click();
    await button("Try sample demo").click();
  }
  if (tabletPreview) {
    await expect(
      page.getByRole("heading", { name: "Gym change" }),
    ).toBeVisible();
    await button("Open practice").click();
  } else await openPractice();
  await button("Results").click();
  await button("View shot chart for TEST ONLY Player A").click();
  const chart = page.getByRole("region", {
    name: "TEST ONLY Player A shot chart",
    exact: true,
  });
  const row = (name: string) =>
    chart
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name, exact: true }) });
  await expect(row("Right elbow").getByRole("cell")).toHaveText([
    "20/20",
    "100%",
  ]);
  await expect(row("Left elbow").getByRole("cell")).toHaveText(["0/1", "0%"]);
  await expect(row("Left short corner").getByRole("cell")).toHaveText(["0/0", "—"]);
  await chart.getByRole("button", { name: "More marks" }).click();
  await expect(chart.getByText("Sheet 2 of 2")).toBeVisible();
  await button("Back to totals").click();
  await button("View team shot chart").click();
  const teamCourt = page.getByRole("region", { name: "Team shot chart", exact: true });
  await expect(teamCourt.getByRole("row", { name: /Right elbow/ }).getByRole("cell")).toHaveText(["20/21", "95.2%"]);
  await button("Back to totals").click();
  await button("View shot chart for TEST ONLY Player B").click();
  const second = page.getByRole("region", {
    name: "TEST ONLY Player B shot chart",
    exact: true,
  });
  await expect(
    second
      .getByRole("row")
      .filter({
        has: page.getByRole("rowheader", { name: "Right elbow", exact: true }),
      })
      .getByRole("cell"),
  ).toHaveText(["0/1", "0%"]);
});
