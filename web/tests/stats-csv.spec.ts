import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { goToTeamPage } from "./team-navigation";

for (const role of ["owner", "coach", "manager", "player"] as const) {
  test(`${role} CSV export uses current authoritative permission`, async ({ page }) => {
    const api = "http://127.0.0.1:59991", team = "csv-team", player = "csv-player";
    const account = { id: "test-csv-" + role, email: role + "@example.invalid", email_confirmed_at: "2037-01-01", role: "authenticated" };
    const game = { id: "csv-game", team_id: team, date: "2037-01-01", opponent: "TEST CSV opponent", home_away: "home", game_type: "regularSeason" };
    const season = { id: "csv-season", name: "TEST CSV season" };
    const roster = [{ id: player, name: "TEST CSV player", number: "1", version: 1 }];
    const results = { games: [game], charts: [], versions: [{ id: "saved-version", game_id: game.id, dataset_type: "box_scores",
      records: [{ playerID: player, values: { points: 0, assists: null } }] }] };
    let allowed = role === "owner" || role === "coach", exportRequests = 0, accessChecks = 0;
    let pending: Record<string, unknown> | null = null;
    await page.addInitScript(({ api, account }) => {
      localStorage.setItem("teamstats-web-public-config", JSON.stringify({ url: api, key: "sb_publishable_test_only_csv_fixture" }));
      localStorage.setItem("teamstats-web-auth:" + api, JSON.stringify({ access_token: "TEST_ONLY", refresh_token: "TEST_ONLY",
        expires_at: Date.now() / 1000 + 3600, user: account }));
    }, { api, account });
    await page.route(api + "/**", async route => {
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
      const name = new URL(route.request().url()).pathname.split("/").at(-1)!;
      if (name === "web_stats_export") {
        exportRequests++; pending = route.request().postDataJSON();
        if (!allowed) return route.fulfill({ headers, status: 403, json: { code: "42501" } });
        return route.fulfill({ headers, json: { results, roster, player_id: pending!.p_player_id } });
      }
      if (name === "web_stats_export_access") accessChecks++;
      const replies: Record<string, unknown> = {
        user: account, web_signup_status: { configured: true, has_access: true, request: null },
        teams: [{ id: team, name: "TEST CSV team" }],
        team_access: { team_id: team, user_id: account.id, is_owner: role === "owner", can_propose_stats: role !== "player",
          capabilities: role === "player" ? [] : ["stats.record", "stats.publish"], access_revision: 1 },
        web_announcements: { can_post: role !== "player", posts: [] },
        games: [game], roster_entries: [{ id: player, display_name: roster[0].name, jersey_number: "1", version: 1, archived_at: null }],
        roster_entry_revisions: [], web_sessions: [], team_player_accounts: [], web_team_work: [],
        web_seasons: [season], web_season_games: [{ game_id: game.id, season_id: season.id }],
        web_results: results, web_stats_export_access: { allowed },
      };
      expect(replies, name).toHaveProperty(name);
      return route.fulfill({ headers, json: replies[name] });
    });
    await page.goto("/"); await goToTeamPage(page, "Games");
    await expect(page.locator("#published-box-score")).toBeVisible();
    await expect.poll(() => accessChecks).toBeGreaterThan(0);
    const button = page.getByRole("button", { name: "Download stats (CSV)", exact: true });
    if (role === "manager" || role === "player") {
      await expect(button).toHaveCount(0); expect(exportRequests).toBe(0);
      await expect(page.getByRole("button", { name: "Download box score (CSV)" })).toHaveCount(0);
      return;
    }
    await expect(button).toBeVisible();
    async function download() {
      const event = page.waitForEvent("download"); await button.click(); const file = await event;
      const path = await file.path(); expect(path).not.toBeNull(); return readFile(path!, "utf8");
    }
    expect(await download()).toContain('"game_player"');
    expect(pending).toMatchObject({ p_game_id: game.id, p_season_id: null, p_player_id: null });
    await page.getByRole("button", { name: "Season", exact: true }).click();
    await expect(button).toBeVisible();
    expect(await download()).toContain('"player_total"');
    expect(pending).toMatchObject({ p_game_id: null, p_season_id: season.id });
    await page.getByRole("combobox", { name: "Export player", exact: true }).selectOption(player);
    expect(await download()).not.toContain('"team_total"');
    expect(pending).toMatchObject({ p_player_id: player });
    // Revocation after the visible permission probe must prevent the download.
    allowed = false;
    let downloads = 0; page.on("download", () => downloads++);
    await button.click();
    await expect(page.getByText("CSV export is available only", { exact: false })).toBeVisible();
    expect(downloads).toBe(0); await expect(button).toHaveCount(0);
  });
}
