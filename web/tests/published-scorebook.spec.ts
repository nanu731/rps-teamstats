import { expect, test } from "@playwright/test";

import { goToTeamPage } from "./team-navigation";

test("the printed scorebook contains only the selected published game or season", async ({ page }) => {
  const api = "http://127.0.0.1:59995", team = "test-team", player = "test-player";
  const account = { id: "test-only-member", email: "player@example.invalid",
    email_confirmed_at: "2037-01-01", role: "authenticated" };
  const game = { id: "test-game", team_id: team, date: "2037-01-01", opponent: "TEST ONLY opponent",
    home_away: "home", game_type: "regularSeason", publication_generation: 1 };
  const season = { id: "test-season", name: "TEST ONLY season" };
  const earlier = { ...game, id: "test-earlier-game", date: "2036-12-10", opponent: "TEST ONLY earlier opponent" };
  await page.addInitScript(({ api, account }) => {
    localStorage.setItem("teamstats-web-public-config", JSON.stringify({ url: api, key: "sb_publishable_test_only_print_fixture" }));
    localStorage.setItem("teamstats-web-auth:" + api, JSON.stringify({ access_token: "TEST_ONLY",
      refresh_token: "TEST_ONLY", expires_at: Date.now() / 1000 + 3600, user: account }));
  }, { api, account });
  let seasons = [season];
  let linkedPlayer = "test-current-athlete";
  const shot = (id: string, note: string, made: string, extras = {}) => ({
    id, playerID: player.toUpperCase(), note, values: { made, attempts: "1" },
    template: { id: "92b0e320-f0e6-44c9-bd56-f9b5e27daa03" }, ...extras,
  });
  const longRun = "Drill 20000000-0000-0000-0000-000000000025 / 25";
  const practice = (id: string, date: string, observations: ReturnType<typeof shot>[]) => ({
    id, team_id: team, kind: "practice", accepted_snapshot_id: "saved-" + id,
    saved: { id: "saved-" + id, team_id: team, session_id: id, practice_id: id, kind: "practice", date, observations },
  });
  const savedPractices = [
    practice("practice-a", "2036-12-01", [
      shot("1", "Hoop 1 · 1 · Right elbow", "0"),
      shot("2", "Hoop 1 · 1 · Right elbow", "1", { supersedes: "1" }),
      shot("3", "Hoop 2 / Run 2 · 4 · Top of the key · estimated", "0"),
      shot("4", "Hoop 1 · 1 · Right elbow", "1", { playerID: "another-player" }),
      shot("5", "Hoop 1 · 1 · Right elbow", "1"),
      shot("6", "Hoop 1 · 1 · Right elbow", "1", { supersedes: "5", withdrawn: true }),
      shot("7", "Hoop 1 · 1 · Right elbow", "1"),
      shot("8", "Hoop 1 · 1 · Right elbow", "1", { supersedes: "7", playerID: "another-player" }),
    ]),
    practice("practice-b", "2037-01-01", [
      shot("1", "Hoop 1 / " + longRun + " · 5 · Top of key three", "1"),
    ]),
  ];
  let earlierPoints = 8;
  let slowResults: Promise<void> | undefined;
  let signalRequest = () => {};
  let mismatchedSnapshot = false;
  let failRosterLookup = false;
  await page.route(api + "/**", async (route) => {
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
    const name = new URL(route.request().url()).pathname.split("/").at(-1)!;
    if (name === "web_results" && slowResults) { signalRequest(); await slowResults; }
    if (name === "team_player_accounts" && failRosterLookup)
      return route.fulfill({ headers, status: 400, json: { code: "PGRST000" } });
    const replies: Record<string, unknown> = {
      user: account,
      web_signup_status: { has_access: true, configured: true, request: null },
      teams: [{ id: team, name: "TEST ONLY team" }],
      team_access: { team_id: team, user_id: account.id, can_propose_stats: false, capabilities: [],
        is_owner: false, access_revision: 1 },
      web_stats_export_access: { allowed: false },
      web_announcements: { can_post: false, posts: [] },
      games: [game, earlier],
      roster_entries: [
        { id: player, display_name: "TEST ONLY player", jersey_number: "02", version: 1, archived_at: null },
        { id: "test-current-athlete", display_name: "TEST ONLY athlete with no published row", jersey_number: "03", version: 1, archived_at: null },
      ],
      roster_entry_revisions: [], web_sessions: [], team_player_accounts: linkedPlayer ? [{ player_id: linkedPlayer }] : [], web_team_work: [],
      web_seasons: seasons, web_season_games: [{ game_id: game.id, season_id: season.id }],
      web_results: { games: [game], charts: [{ id: "test-chart", game_id: game.id, title: "TEST ONLY chart",
        snapshot_id: "test-published-chart", players: [], events: [
          { id: "court", kind: "shot", team: "ours", playerID: player, made: false, value: 2, x: .4, y: .6 },
          { id: "line", kind: "freeThrow", team: "ours", playerID: player, made: true, value: 1 },
          { id: "visitor", kind: "shot", team: "opponent", made: true, value: 2, x: .7, y: .6 },
        ] }], versions: [{ id: "test-published", game_id: game.id,
        dataset_type: "box_scores", records: [{ playerID: player.toUpperCase(), values: { points: 0, assists: null } }, { playerID: "test-former-player", values: {} }] }] },
    };
    if (name === "web_results" && route.request().postDataJSON().p_game_id === earlier.id) {
      replies.web_results = { games:[earlier], charts:[], versions:[{id:"first-box",game_id:earlier.id,dataset_type:"box_scores",
        records:[{playerID:player,values:{points:earlierPoints,assists:2}}]}] };
    }
    const query = new URL(route.request().url()).searchParams;
    if (name === "web_sessions" && query.get("kind") === "eq.practice") {
      expect(query.get("team_id")).toBe("eq." + team);
      expect(query.get("select")).toContain("web_sessions_team_id_id_accepted_snapshot_id_fkey!inner");
      replies.web_sessions = mismatchedSnapshot
        ? [{ ...savedPractices[0], accepted_snapshot_id: "different-version" }] : savedPractices;
    }
    expect(replies, name).toHaveProperty(name);
    return route.fulfill({ headers, json: replies[name] });
  });
  await page.goto("/");
  await goToTeamPage(page, "Games");
  await page.evaluate(() => {
    window.print = () => {
      const scorebook = document.querySelector("#teamstats-scorebook-print");
      document.body.dataset.testPrint = scorebook?.textContent ?? "";
    };
  });
  await expect(page.locator("#published-box-score tbody tr").filter({ hasText: "Former roster player" })).toContainText("Did not play (DNP)");
  const jump = page.getByRole("link", { name: "View shot chart", exact: true });
  await expect(page.locator(".published-court figcaption")).toContainText("0 of 1 field goals made");
  await page.getByRole("button", { name: "Opponent", exact: true }).click();
  await expect(page.locator(".published-court figcaption")).toContainText("1 of 1 field goals made");
  await page.getByRole("button", { name: "Our team", exact: true }).click();
  await jump.focus();
  await jump.press("Enter");
  await expect(page.getByRole("heading", { name: "Shot charts", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "My stats", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No personal stats published for this selection" })).toBeVisible();
  await expect(page.getByText("More actions", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Compare with an earlier game")).toBeVisible();
  await page.getByRole("button", { name: "Back to team results" }).click();
  const copy = page.getByRole("button", {name: "Copy game link", exact: true});
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const original = page.url();
  await copy.click();
  await expect(page.getByRole("status").filter({hasText: "Link copied"})).toBeVisible();
  const address = await page.evaluate(() => navigator.clipboard.readText());
  expect(address).toContain("#team/" + team + "/game/");
  expect(page.url()).toBe(original);
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", {configurable:true, value:undefined}); });
  await copy.click();
  await expect(page.getByLabel("Copy this address to share with a teammate")).toHaveValue(address);
  const print = page.getByRole("button", { name: "Print scorebook", exact: true });
  await print.click();
  await expect(page.locator("body")).toHaveAttribute("data-test-print", /^Published scorebook · 2037-01-01 · TEST ONLY opponent/);
  await page.getByRole("button", { name: "Season", exact: true }).click();
  await print.click();
  await expect(page.locator("body")).toHaveAttribute("data-test-print", /^Published scorebook · TEST ONLY season/);
  await expect(page.locator("body")).not.toHaveAttribute("data-test-print", /opponent|Account and team/);

  // The saved Season preference outlives the team's season list.
  seasons = [];
  linkedPlayer = player;
  await page.reload();
  await goToTeamPage(page, "Games");
  await expect(page.getByRole("link", { name: "View shot chart", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "My stats", exact: true }).click();
  await expect(page.locator("#published-box-score")).toContainText("TEST ONLY player");
  await expect(page.getByRole("heading", { name: "No personal stats published for this selection" })).toHaveCount(0);
  await goToTeamPage(page, "My profile");
  let release = () => {};
  slowResults = new Promise<void>(resolve => { release = resolve; });
  await page.getByRole("button", { name: "View my stats", exact: true }).click();
  await expect(page.locator(".team-stats .page-skeleton")).toBeVisible();
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect(page.locator(".team-stats .page-skeleton i").first()).toHaveCSS("animation-name","none");
  release(); slowResults = undefined;
  const stats = page.locator(".team-stats");
  const row = stats.getByRole("row", { name: /^TEST ONLY player/ });
  await expect(row.getByRole("cell").nth(0)).toHaveText("2");
  await expect(row.getByRole("cell").nth(1)).toHaveText("4.0");
  await expect(row.getByRole("cell").nth(3)).toHaveText("2.0 (1g)");
  // Hold both the return visit and the focus refresh until their previous rows are inspected.
  for (const action of ["return", "focus"]) {
    if (action === "return") await goToTeamPage(page, "Announcements");
    const requested = new Promise<void>(resolve => { signalRequest = resolve; });
    slowResults = new Promise<void>(resolve => { release = resolve; });
    if (action === "return") await goToTeamPage(page, "Stats");
    else await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await requested;
    await expect(row.getByRole("cell").nth(1)).toHaveText((earlierPoints / 2).toFixed(1));
    await expect(stats.locator(".page-skeleton")).toHaveCount(0);
    earlierPoints = action === "return" ? 10 : 8;
    release(); slowResults = undefined;
    await expect(row.getByRole("cell").nth(1)).toHaveText((earlierPoints / 2).toFixed(1));
  }
  const averagesTable = stats.getByRole("table");
  await expect(averagesTable.getByRole("columnheader", { name: "PRA" })).toHaveAttribute("aria-sort", "descending");
  await stats.getByRole("group", { name: "Per-game columns" }).getByRole("button", { name: "Shooting" }).click();
  const attemptsHeader = averagesTable.getByRole("columnheader", { name: "2PA", exact: true });
  await attemptsHeader.getByRole("button").click();
  await expect(attemptsHeader).toHaveAttribute("aria-sort", "descending");
  await attemptsHeader.getByRole("button").click();
  await expect(attemptsHeader).toHaveAttribute("aria-sort", "ascending");
  await stats.getByRole("group", { name: "Per-game columns" }).getByRole("button", { name: "Player stats" }).click();
  await expect(stats.getByRole("button",{name:"My stats",exact:true})).toHaveAttribute("aria-current","page");
  await expect(stats.locator(".stats-heading p").filter({hasText:"#02 TEST ONLY player"})).toBeVisible();
  await expect(stats.getByRole("row",{name:/athlete with no published row/})).toHaveCount(0);
  await expect(stats.getByLabel("Shooter",{exact:true})).toHaveCount(0);
  await expect(stats.locator("figcaption")).toContainText("0 of 1");
  await expect(stats.getByText(/Shot locations in words/)).toHaveCount(0);
  const trends = stats.getByRole("region", { name: "Game trends" });
  const trendStat = trends.getByRole("combobox", { name: "Stat", exact: true });
  await expect(trendStat.locator("option:checked")).toHaveText("Points");
  await trends.getByText("Game values", { exact: true }).click();
  await expect(trends.getByRole("listitem")).toHaveText([
    earlier.date+" · "+earlier.opponent+" · 8", game.date+" · "+game.opponent+" · 0",
  ]);
  await trends.getByRole("button", {name:"Next trend stat"}).click();
  await expect(trendStat.locator("option:checked")).toHaveText("Rebounds");
  await trendStat.selectOption({ label: "Charges drawn" });
  await expect(trends.getByRole("button", {name:"Next trend stat"})).toBeDisabled();
  await expect(trends.getByLabel("Trends for")).toHaveCount(0);
  const locations = stats.getByRole("list", {name: "Shot locations"});
  await expect(locations.getByRole("listitem")).toHaveText("Center, middle of the half court · 2-point miss");
  await stats.getByLabel("Shot type").selectOption("3");
  await expect(locations).toHaveCount(0);
  await expect(stats.locator("figcaption")).toContainText("No recorded shots");
  const recent = stats.getByRole("button",{name:game.date+" · "+game.opponent});
  await recent.click();
  await expect(stats.locator(".game-box:visible tfoot")).toContainText("Player total");
  await stats.getByRole("button",{name:"Back to My stats",exact:true}).click();
  await expect(recent).toBeFocused();
  await expect(stats.getByLabel("Shot type")).toHaveValue("3");
  await stats.getByRole("button",{name:"Totals",exact:true}).click();
  await expect(stats.locator("tfoot td").first()).toHaveText("8");
  const categories = stats.getByRole("navigation", { name: "Stats category" });
  const practices = categories.getByRole("button", { name: "Practice shot charts" });
  await practices.click();
  await expect(stats.getByText("2 made · 1 missed · 3 attempts")).toBeVisible();
  const topOfKey = stats.getByRole("row", { name: /Top of key three/ });
  await expect(topOfKey).toContainText("1 estimated");
  await expect(topOfKey.getByRole("cell", { name: "1/2", exact: true })).toBeVisible();
  await expect(topOfKey.getByRole("cell", { name: "50%", exact: true })).toBeVisible();
  await expect(stats.getByLabel("Games included")).toHaveCount(0);
  await stats.getByRole("combobox", { name: "Drill", exact: true }).selectOption("12");
  await expect(stats.getByText("1 made · 1 missed · 2 attempts")).toBeVisible();
  await stats.getByLabel("Practice date").selectOption("2037-01-01");
  await expect(stats.getByText("No practice shooting attempts for this selection.")).toBeVisible();
  await stats.getByRole("combobox", { name: "Drill", exact: true }).selectOption("25");
  await expect(stats.getByText("1 made · 0 missed · 1 attempt")).toBeVisible();
  await categories.getByRole("button", { name: "Game stats" }).click();
  await expect(stats.locator("tfoot td").first()).toHaveText("8");
  mismatchedSnapshot = true;
  await practices.click();
  await expect(stats.getByRole("button", { name: "Retry practice stats" })).toBeVisible();
  await expect(stats.getByRole("table")).toHaveCount(0);
  mismatchedSnapshot = false;
  await stats.getByRole("button", { name: "Retry practice stats" }).click();
  await expect(stats.getByText("1 made · 0 missed · 1 attempt")).toBeVisible();
  await stats.getByRole("combobox", { name: "Drill", exact: true }).selectOption("all");
  await stats.getByLabel("Practice date").selectOption("all");
  await expect(stats.getByText("2 made · 1 missed · 3 attempts")).toBeVisible();
  await stats.getByRole("button",{name:"Team stats",exact:true}).click();
  await expect(stats.getByText("4 made · 1 missed · 5 attempts")).toBeVisible();
  await stats.getByRole("combobox", { name: "Player", exact: true }).selectOption(player);
  await expect(stats.getByText("2 made · 1 missed · 3 attempts")).toBeVisible();
  await stats.getByRole("combobox", { name: "Drill", exact: true }).selectOption("25");
  await stats.getByLabel("Practice date").selectOption("2037-01-01");
  await expect(stats.getByText("1 made · 0 missed · 1 attempt")).toBeVisible();
  await stats.getByLabel("Practice date").selectOption("2036-12-01");
  await expect(stats.getByText("No practice shooting attempts for this selection.")).toBeVisible();
  await categories.getByRole("button", { name: "Game stats" }).click();
  await expect(stats.getByRole("row", { name: /athlete with no published row/ }).getByRole("cell").first()).toHaveText("0");
  await stats.getByRole("combobox", {name:"Shooter",exact:true}).selectOption("opponent");
  await expect(stats.locator("figcaption")).toContainText("1 of 1 field goals made");
  await stats.getByRole("combobox", {name:"Show",exact:true}).selectOption("misses");
  await expect(stats.locator("figcaption")).toContainText("0 shown");
  await stats.getByRole("button",{name:"Totals",exact:true}).click();
  await expect(stats.locator("tfoot td").first()).toHaveText("8");
  await stats.getByLabel("Games included").selectOption("game:"+game.id);
  await expect(stats.locator("tfoot td").first()).toHaveText("0");
  await expect(stats.locator("tbody tr").filter({ hasText: "Former roster player" })).toContainText("Did not play (DNP)");
  await stats.getByRole("button", { name: "Per game", exact: true }).click();
  await expect(stats.getByRole("row", { name: /athlete with no published row/ })).toHaveCount(0);
  await expect(stats.getByRole("row", { name: /Former roster player/ })).toContainText("DNP");

  seasons = [season];
  linkedPlayer = "test-current-athlete";
  await goToTeamPage(page, "My profile");
  await page.getByRole("button", { name: "View my stats" }).click();
  await expect(stats.getByRole("button", {name:"My stats", exact:true})).toHaveAttribute("aria-current", "page");
  await expect(stats.getByLabel("Games included")).toHaveValue("season:"+season.id);
  await expect(stats.locator(".stats-heading p").filter({hasText:/#03 TEST ONLY athlete/})).toBeVisible();
  await expect(stats.getByText("No game stats recorded yet.")).toBeVisible();
  await expect(stats.getByText(/Ask the team owner to connect/)).toHaveCount(0);
  await expect(stats.getByRole("heading",{name:"Recent games"})).toHaveCount(0);
  linkedPlayer = "";
  failRosterLookup = true;
  await goToTeamPage(page, "My profile");
  const guidance = page.getByText(/Ask the team owner to connect/);
  const retry = page.getByRole("button", {name:"Try again", exact:true});
  await expect(retry).toBeVisible();
  await expect(guidance).toHaveCount(0);
  failRosterLookup = false;
  await retry.click();
  await expect(guidance).toBeVisible();
  await expect(page.getByRole("button", { name: "View my stats" })).toHaveCount(0);
  await goToTeamPage(page, "Stats");
  await expect(stats.getByRole("button", { name: "Team stats", exact: true })).toHaveAttribute("aria-current", "page");
  await practices.click();
  await expect(stats.getByLabel("Practice date")).toHaveValue("2036-12-01");
  await stats.getByRole("combobox", {name:"Player", exact:true}).selectOption("");
  await stats.getByRole("combobox", {name:"Drill", exact:true}).selectOption("all");
  await stats.getByLabel("Practice date").selectOption("all");
  await expect(stats.getByText("4 made · 1 missed · 5 attempts")).toBeVisible();
  await stats.getByRole("button",{name:"My stats"}).click();
  await expect(stats.getByText(/Ask the team owner to connect/)).toBeVisible();
  await expect(categories).toHaveCount(0);
  await expect(stats.getByRole("table")).toHaveCount(0);
  await stats.getByRole("button",{name:"Team stats"}).click();
  await categories.getByRole("button", { name: "Game stats" }).click();
  await expect(row).toBeVisible();
});
