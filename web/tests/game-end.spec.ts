import { expect, test } from "@playwright/test";
import { goToTeamPage } from "./team-navigation";

test("game managers review zero-stat players, see the partial receipt and reconcile the other finished source on return", async ({
  page,
}) => {
  const api = "http://127.0.0.1:59995",
    team = "test-team";
  const account = {
    id: "test-manager",
    email: "manager@example.invalid",
    email_confirmed_at: "2037-01-01",
    role: "authenticated",
  };
  const player = {
    id: "test-player",
    name: "TEST ONLY player",
    number: "7",
    version: 1,
    available: true,
  };
  const bench = {
    ...player,
    id: "test-bench",
    name: "TEST ONLY bench",
    number: "9",
  };
  const roster = [player, bench];
  const game = {
    id: "test-game",
    team_id: team,
    date: "2037-01-01",
    opponent: "TEST ONLY opponent",
    home_away: "home",
    game_type: "regularSeason",
    publication_generation: 0,
    game_roster: roster,
  };
  const box = {
    version_id: "box1",
    actor_name: "TEST ONLY box manager",
    actor_id: account.id,
    confirmed_at: "2037-01-01T14:00:00Z",
    records: [
      {
        playerID: player.id,
        values: {
          points: 2,
          twosMade: 1,
          twosMissed: 0,
          threesMade: 0,
          threesMissed: 0,
          freeThrowsMade: 0,
          freeThrowsMissed: 0,
        },
      },
      { playerID: bench.id, values: {} },
    ],
  };
  const chart = {
    id: "chart",
    title: "Test",
    snapshot_id: "chart1",
    actor_name: "TEST ONLY chart manager",
    actor_id: "other",
    confirmed_at: "2037-01-01T14:03:00Z",
    players: roster,
    events: [
      {
        id: "shot",
        kind: "shot",
        value: 3,
        made: true,
        playerID: player.id,
        team: "ours",
        x: 0.2,
        y: 0.3,
      },
    ],
  };
  let boxAssigned = false;
  let ended = false,
    otherEnded = false,
    stale = true,
    reviewReads = 0;
  const report = () => ({
    started: true,
    game_roster: roster,
    participation: ended ? { [bench.id]: "dnp" } : {},
    status: otherEnded ? "final" : ended ? "partial" : "open",
    box: ended ? box : null,
    chart: otherEnded ? chart : null,
  });
  await page.addInitScript(
    ({ api, account }) => {
      localStorage.setItem(
        "teamstats-web-public-config",
        JSON.stringify({ url: api, key: "sb_publishable_test_only_game_end" }),
      );
      localStorage.setItem(
        "teamstats-web-auth:" + api,
        JSON.stringify({
          access_token: "TEST_ONLY",
          refresh_token: "TEST_ONLY",
          expires_at: Date.now() / 1000 + 3600,
          user: account,
        }),
      );
    },
    { api, account },
  );
  await page.route(api + "/**", async (route) => {
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
    };
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ headers, status: 204 });
    const name = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const data: Record<string, unknown> = {
      user: account,
      web_signup_status: { has_access: true, configured: true, request: null },
      teams: [{ id: team, name: "TEST ONLY team" }],
      team_access: {
        team_id: team,
        user_id: account.id,
        can_propose_stats: true,
        capabilities: ["stats.record", "stats.publish"],
        is_owner: false,
        access_revision: 1,
      },
      web_stats_export_access: { allowed: false },
      web_announcements: { can_post: false, posts: [] },
      games: [game],
      web_results: { games: [game], versions: [], charts: [] },
      web_game_seats: {
        owner: false,
        candidates: [],
        box: { user_id: boxAssigned ? account.id : null, eligible: true, revision: boxAssigned ? 1 : 0 },
        chart: { user_id: "other", eligible: true, revision: 1 },
      },
      web_game_report: report(),
      roster_entries: roster.map((p) => ({
        id: p.id,
        display_name: p.name + " renamed",
        jersey_number: p.number,
        version: 1,
        archived_at: null,
      })),
    };
    if (name === "web_assign_game_seat") {
      expect(route.request().postDataJSON()).toMatchObject({p_game_id: game.id, p_seat: "box", p_user_id: account.id, p_expected_revision: 0});
      boxAssigned = true;
      data[name] = { ...data.web_game_seats as object, box: { user_id: account.id, eligible: true, revision: 1 } };
    }
    if (name === "web_game_end_review")
      data[name] = {
        source_id: box.version_id,
        seat_revision: 1,
        review_token: "review-" + ++reviewReads,
        zero_player_ids: [bench.id],
        game_roster: roster,
      };
    if (name === "web_end_game") {
      const args = route.request().postDataJSON();
      expect(args).toMatchObject({
        p_team_id: team,
        p_game_id: game.id,
        p_role: "box",
        p_expected_source: box.version_id,
        p_expected_seat_revision: 1,
        p_expected_review_token: "review-" + reviewReads,
        p_participation: { [bench.id]: "dnp" },
      });
      if (stale) {
        stale = false;
        return route.fulfill({
          headers,
          status: 409,
          json: { code: "PT409", message: "stale" },
        });
      }
      ended = true;
      data[name] = report();
    }
    return route.fulfill({ headers, json: data[name] ?? [] });
  });
  await page.goto("/");
  await goToTeamPage(page, "Games");
  await page.getByRole("button", { name: "Record stats", exact: true }).click();
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  const take = page.getByRole("button", { name: "Take this assignment: Box score stats", exact: true });
  await expect(take).toHaveText("Take this assignment");
  await take.click();
  await expect(page.getByRole("button", {name: "Open assigned box score stats"})).toBeVisible();
  const region = page.getByRole("region", { name: "End game and report" });
  const end = region.getByRole("button", { name: "End game", exact: true });
  await end.click();
  const dialog = page.getByRole("dialog", { name: "Confirm end game" });
  await dialog.getByRole("button",{name:"Keep recording"}).click();
  await expect(dialog).toBeHidden();
  expect(ended).toBe(false);
  await end.click();
  const confirm = dialog.getByRole("button", { name: "Confirm end game" });
  await expect(confirm).toBeDisabled();
  const participation = dialog.getByRole("group", { name: bench.name + " renamed", exact:true });
  const played = participation.getByRole("radio", { name: "Played", exact: true });
  const dnp = participation.getByRole("radio", { name: "Did not play (DNP)" });
  await expect(played).not.toBeChecked();
  await expect(dnp).not.toBeChecked();
  await played.check();
  await expect(confirm).toBeEnabled();
  await played.press("ArrowRight");
  await expect(dnp).toBeChecked();
  await confirm.click();
  await expect(region.getByRole("alert")).toContainText("changed elsewhere");
  await end.click();
  await expect(confirm).toBeDisabled();
  await expect(dnp).not.toBeChecked();
  await dnp.check();
  await confirm.click();
  await expect(page.getByRole("dialog")).toContainText(
    "Your stats are finished",
  );
  await page.getByRole("button", { name: "View report" }).click();
  await expect(
    region.getByText("Partial game report", { exact: true }),
  ).toBeVisible();
  await expect(region.getByText("Shot chart", { exact: true })).toHaveCount(0);
  otherEnded = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("dialog")).toContainText(
    "Shooting differences found",
  );
  await expect(page.getByRole("dialog")).toContainText(
    "Points · Box 2 · Chart 3",
  );
  await page.getByRole("button", { name: "View report" }).click();
  await expect(region).toContainText("Report as of");
  await expect(
    region.getByRole("heading", { name: "Finished game report" }),
  ).toBeVisible();
  await expect(region.getByLabel("Team on court")).toBeVisible();
  await expect(end).toHaveCount(0);
});
