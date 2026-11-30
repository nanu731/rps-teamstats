import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { chooseSignedTeam, goToTeamPage } from "./team-navigation";

test("signed managers create, claim, hand off, cross-check and reopen one game", async ({
  browser,
  baseURL,
}) => {
  const file = process.env.TEAMSTATS_SIGNED_GAME_FIXTURE;
  test.skip(
    !file,
    "Requires synthetic accounts in an isolated local Auth/PostgREST stack.",
  );
  const setup = JSON.parse(readFileSync(file!, "utf8"));
  if (
    !setup.syntheticOnly ||
    new URL(setup.apiRoot).hostname !== "127.0.0.1" ||
    new URL(baseURL!).hostname !== "127.0.0.1"
  )
    throw Error(
      "This rehearsal requires a loopback app and synthetic local accounts.",
    );
  test.setTimeout(100000);
  const opponent = "TEST ONLY manager game " + Date.now();
  const button = (page: Page, name: string) =>
    page.getByRole("button", { name, exact: true });
  async function as(role: "owner" | "recorder" | "clock" | "viewer") {
    const ctx = await browser.newContext({ baseURL });
    const page = await ctx.newPage();
    page.setDefaultTimeout(9000);
    await page.addInitScript(
      ({ api, key, session }) => {
        localStorage.setItem(
          "teamstats-web-public-config",
          JSON.stringify({ url: api, key }),
        );
        if (!localStorage.getItem("teamstats-web-auth:" + api))
          localStorage.setItem(
            "teamstats-web-auth:" + api,
            JSON.stringify(session),
          );
      },
      {
        api: setup.apiRoot,
        key: setup.publishableKey,
        session: setup.actors[role].session,
      },
    );
    await page.goto("/");
    await chooseSignedTeam(page, setup.team);
    return page;
  }
  async function recordHub(page: Page) {
    await goToTeamPage(page, "Games");
    await button(page, "Record stats").click();
  }
  async function openGame(page: Page) {
    await recordHub(page);
    await page.getByRole("button", { name: new RegExp(opponent) }).click();
  }
  const owner = await as("owner");
  await recordHub(owner);
  await owner.getByText("Add game", { exact: true }).click();
  await owner.getByLabel("Opponent", { exact: true }).fill(opponent);
  await button(owner, "Select all").click();
  await owner.getByText("Assign managers (optional)", {exact:true}).click();
  await owner
    .getByRole("combobox", { name: "Box score stats manager", exact: true })
    .selectOption(setup.actors.recorder.id);
  await button(owner, "Create team game").click();
  const assignments = owner.getByRole("region", {
    name: "Game recording assignments",
  });
  await expect(assignments).toBeVisible();
  const box = await as("recorder"),
    chart = await as("clock");
  await openGame(box);
  await openGame(chart);
  await button(chart, "Take this assignment: Shot chart").click();
  await expect(button(chart, "Open assigned shot chart")).toBeVisible();
  await expect(button(chart, "Open assigned box score stats")).toHaveCount(0);
  await expect(button(box, "Open assigned box score stats")).toBeVisible();
  await expect(button(box, "Take this assignment: Shot chart")).toHaveCount(0);

  // Exercise the owner handoff and restore before either recorder captures observations.
  await button(owner, "Refresh assignments").click();
  await assignments
    .getByText("Change shot chart manager", { exact: true })
    .click();
  const change = assignments.getByRole("group", {
    name: "Shot chart",
    exact: true,
  });
  await change
    .getByRole("combobox", { name: "Shot chart manager", exact: true })
    .selectOption(setup.actors.owner.id);
  await change.getByRole("button", { name: "Save assignment" }).click();
  await expect(button(owner, "Open assigned shot chart")).toBeVisible();
  await button(chart, "Refresh assignments").click();
  await expect(button(chart, "Open assigned shot chart")).toHaveCount(0);
  await change
    .getByRole("combobox", { name: "Shot chart manager", exact: true })
    .selectOption(setup.actors.clock.id);
  await change.getByRole("button", { name: "Save assignment" }).click();
  await expect(button(owner, "Open assigned shot chart")).toHaveCount(0);
  await button(chart, "Refresh assignments").click();
  await button(chart, "Open assigned shot chart").click();
  await button(chart, "Create team shot chart").click();

  await button(box, "Open assigned box score stats").click();
  await button(box, "Quick entry").click();
  const scorer = box
    .getByRole("group", { name: "Quick box-score player selection" })
    .getByRole("button")
    .first();
  await scorer.click();
  await button(box, "Record 2P make").click();
  await box.getByText("Opponent team shooting", { exact: true }).click();
  await button(box, "Record opponent 2P make").click();
  await button(box, "Save").click();
  const endBox = box.getByRole("region", { name: "End game and report" });
  await endBox.getByRole("button", { name: "End game", exact: true }).click();
  const boxDialog = box.getByRole("dialog", { name: "Confirm end game" });
  await expect(boxDialog.getByRole("radio")).toHaveCount(2);
  await boxDialog.getByRole("radio", { name: "Did not play (DNP)" }).check();
  await boxDialog.getByRole("button", { name: "Confirm end game" }).click();
  await box.getByRole("button", { name: "View report" }).click();
  await expect(
    endBox.getByRole("heading", { name: "Partial game report" }),
  ).toBeVisible();

  const quickPlayer = chart.getByRole("group", {
    name: "Quick player selection",
  });
  await quickPlayer.getByRole("button").first().click();
  await chart
    .locator("svg.court")
    .first()
    .click({ position: { x: 32, y: 48 } });
  await button(chart, "3 points").click();
  const capture = chart.locator(".capture-layout");
  async function saveShot(result: "Make" | "Miss") {
    const reply = chart.waitForResponse(
      (r) =>
        r.url().endsWith("/rpc/web_session_command") &&
        r.request().method() === "POST",
    );
    await capture.getByRole("button", { name: result, exact: true }).click();
    expect((await reply).ok()).toBe(true);
  }
  await saveShot("Make");
  await capture.getByRole("button", { name: "Opponent", exact: true }).click();
  await capture.locator("svg.court").click({ position: { x: 32, y: 48 } });
  await capture.getByRole("button", { name: "2 points", exact: true }).click();
  await saveShot("Miss");
  const endChart = chart.getByRole("region", { name: "End game and report" });
  await endChart.getByRole("button", { name: "End game", exact: true }).click();
  const chartDialog = chart.getByRole("dialog", { name: "Confirm end game" });
  await expect(chartDialog.getByRole("radio")).toHaveCount(0);
  const finished = chart.waitForResponse(
    (r) =>
      r.url().endsWith("/rpc/web_end_game") && r.request().method() === "POST",
  );
  await chartDialog.getByRole("button", { name: "Confirm end game" }).click();
  const scorebook = await (await finished).json();
  await expect(chart.getByRole("dialog")).toContainText(
    "Shooting differences found",
  );
  await expect(chart.getByRole("dialog")).toContainText(
    "Points · Box 2 · Chart 3",
  );
  await expect(chart.getByRole("dialog")).toContainText(
    "Opponent · Twos made · Box 1 · Chart 0",
  );
  await chart.getByRole("button", { name: "View report" }).click();
  await box.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(box.getByRole("dialog")).toContainText(
    "Shooting differences found",
  );
  await box.getByRole("button", { name: "View report" }).click();
  await expect(endBox).toContainText("Did not play (DNP)");
  await box.reload();
  await openGame(box);
  await expect(
    box.getByRole("heading", { name: "Finished game report" }),
  ).toBeVisible();
  // Link the synthetic viewer to the recorded shooter with the signed owner's real team authority.
  const shooter = scorebook.chart.events.find(
    (e: { team: string }) => e.team === "ours",
  ).playerID;
  const ownerRpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.request.post(
      setup.apiRoot + "/rest/v1/rpc/" + name,
      {
        headers: {
          apikey: setup.publishableKey,
          Authorization: "Bearer " + setup.actors.owner.session.access_token,
        },
        data: { p_team_id: setup.team, ...args },
      },
    );
    expect(result.status()).toBe(200);
    return result.json();
  };
  const access = await ownerRpc("team_access", {});
  await ownerRpc("team_link_player_account", {
    p_user_id: setup.actors.viewer.id,
    p_player_id: shooter,
    p_expected_access_revision: access.access_revision,
  });
  const viewer = await as("viewer");
  await goToTeamPage(viewer, "Stats");
  const filter = viewer.getByLabel("Games included");
  await filter.selectOption({
    label: await filter
      .locator("option")
      .filter({ hasText: opponent })
      .innerText(),
  });
  await button(viewer, "Totals").click();
  await expect(viewer.locator(".team-stats tfoot td").first()).toHaveText("3");
  await expect(button(viewer, "End game")).toHaveCount(0);
  await expect(
    viewer.locator(".team-stats .published-court figcaption").first(),
  ).toContainText("1 of 1");
  await button(viewer, "Team stats").click();
  await filter.selectOption({
    label: await filter
      .locator("option")
      .filter({ hasText: opponent })
      .innerText(),
  });
  await button(viewer, "Totals").click();
  await expect(viewer.locator(".team-stats tfoot td").first()).toHaveText("3");

  // A corrected box version must finish again; the other manager's finished chart still stands.
  await button(box, "Open assigned box score stats").click();
  await button(box, "Quick entry").click();
  await box
    .getByRole("group", { name: "Quick box-score player selection" })
    .getByRole("button")
    .first()
    .click();
  await box.getByRole("button", { name: /^Record Assists:/ }).click();
  await button(box, "Save").click();
  await box.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(endBox).toContainText(
    "Shot chart finished. Waiting for the box score.",
    { timeout: 22000 },
  );
  await expect(endBox).toContainText("Participation unconfirmed");
  await expect(
    endBox.getByText("Did not play (DNP)", { exact: true }),
  ).toHaveCount(0);
  await endBox.getByRole("button", { name: "End game", exact: true }).click();
  await boxDialog.getByRole("radio", { name: "Did not play (DNP)" }).check();
  await boxDialog.getByRole("button", { name: "Confirm end game" }).click();
  await expect(box.getByRole("dialog")).toContainText(
    "Shooting differences found",
  );
  await box.getByRole("button", { name: "View report" }).click();
  await Promise.all(
    [owner, box, chart, viewer].map((p) => p.context().close()),
  );
});
