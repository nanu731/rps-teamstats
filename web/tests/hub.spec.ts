import { expect, test } from "@playwright/test";

import { goToTeamPage, openTeamMenu, teamSections } from "./team-navigation";

for (const view of ["player", "coach", "manager", "reviewer", "owner", "delayed list", "lost reply", "lost reply after reload", "stalled first load"] as const) {
  const role = view === "delayed list" || view.startsWith("lost reply") || view === "stalled first load" ? "owner" : view;
  test(view === role ? `${role} opens the single team and sees role-appropriate actions` : `Owner approval recovers from a ${view}`, async ({
    page,
  }) => {
    const api = "http://127.0.0.1:59999";
    const team = "test-team";
    const user = {
      id: "test-" + role,
      email: role + "@example.invalid",
      email_confirmed_at: "2037-01-01",
      aud: "authenticated",
      role: "authenticated",
    };
    const canEditRoster = role === "coach" || role === "owner";
    const staff = role === "coach" || role === "manager";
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
            expires_at: Date.now() / 1000 + 3600,
            user,
          }),
        );
      },
      { api, user },
    );
    const players: {id:string; first_name:string; last_name:string; display_name:string; number:string; version:number}[] = [];
    if (role === "player" || role === "owner") players.push({ id: "sample-player", first_name: "Sample", last_name: "Player", display_name: "Sample Player", number: "12", version: 1 });
    let hasRosterLink = role === "player";
    let approved = false, decisions = 0, holdList = view === "delayed list" || view === "stalled first load";
    let releaseList!: () => void;
    const delayed = new Promise<void>(resolve => { releaseList = resolve; });
    let listStarted!: () => void;
    const waiting = new Promise<void>(resolve => { listStarted = resolve; });
    if (holdList) await page.clock.install();
    let accountLinked = false;
    const posts = [
      {
        id: "test-post",
        title: "Test announcement",
        message: "Synthetic team message.",
        posted_at: "2037-01-01T12:00:00Z",
        revision: 1,
        author_name: "Sample Coach",
        can_edit: staff,
        pinned: false,
      },
    ];
    await page.route(api + "/**", async (route) => {
      const request = route.request();
      const name = new URL(request.url()).pathname.split("/").at(-1)!;
      const headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
      };
      if (request.method() === "OPTIONS")
        return route.fulfill({ status: 204, headers });
      const capabilities = staff
        ? ["stats.record", "sessions.manage", "sessions.record", "plans.manage"]
        : role === "reviewer"
          ? ["stats.review"]
          : [];
      if (name === "web_review_join_request") {
        decisions++;
        approved = true;
        if (view.startsWith("lost reply")) return route.abort("failed");
        return route.fulfill({json: {id:"request", status:"approved", confirmed_role:"manager"}, headers});
      }
      if ((approved || view === "stalled first load") && name === "web_list_join_requests" && holdList) {
        listStarted();
        await delayed;
      }
      if (name === "team_link_player_account") {
        expect(role).toBe("owner");
        expect(request.postDataJSON()).toMatchObject({p_user_id:"eligible", p_player_id:"sample-player", p_expected_access_revision:2});
        accountLinked = true;
        return route.fulfill({json:{},headers});
      }
      if (name === "web_post_announcement") {
        expect(staff).toBe(true);
        const args = request.postDataJSON();
        expect(args).toMatchObject({
          p_team_id: team,
          p_title: "New test announcement",
          p_message: "Synthetic post body.",
        });
        expect(args.p_id).toBeTruthy();
        posts.unshift({
          id: args.p_id,
          title: args.p_title,
          message: args.p_message,
          posted_at: "2037-01-02T12:00:00Z",
          revision: 1,
          author_name: "Sample Staff",
          can_edit: staff,
        pinned: false,
        });
        return route.fulfill({ json: args.p_id, headers });
      }
      if (name === "web_change_announcement") {
        const { p_post_id, p_action, p_expected_revision, p_title } = request.postDataJSON();
        expect(staff).toBe(true);
        const row = posts.find((post) => post.id === p_post_id)!;
        expect(p_expected_revision).toBe(row.revision);
        row.revision++;
        if (p_action === "edit") row.title = p_title;
        if (p_action === "pin") row.pinned = true;
        if (p_action === "withdraw") posts.splice(posts.indexOf(row), 1);
        return route.fulfill({ json: row.revision, headers });
      }
      if (name === "team_player_accounts") expect(new URL(request.url()).searchParams.get("order")).toMatch(/^user_id/);
      const replies: Record<string, unknown> = {
        user,
        teams: [{ id: team, name: "TEST ONLY team" }],
        web_signup_status: {
          has_access: true,
          configured: true,
          request: null,
        },
        team_access: {
          team_id: team,
          user_id: user.id,
          capabilities,
          can_propose_stats: staff,
          is_owner: role === "owner",
          access_revision: accountLinked ? 3 : approved ? 2 : 1,
        },
        web_roster: { can_edit: canEditRoster, players:players.map(p=>({...p,account_linked:accountLinked})) },
        web_roster_link_candidates:{revision:2,accounts:[{id:"eligible", name:"Sample Player",email:"sample@example.invalid"}]},
        web_stats_export_access: { allowed: role === "owner" || role === "coach" },
        web_announcements: { can_post: staff, posts },
        games: [],
        roster_entries: [],
        roster_entry_revisions: [],
        team_administrator_identities: [], team_memberships: ["member-a", "member-b"].map(user_id => ({user_id, status: "active"})), web_list_join_requests: [{ id:"request", user_id:"applicant", revision:approved?2:1, first_name:"Test", last_name:"Manager", requested_role:"manager", verified_email:"manager@example.invalid", current_verified_email:"manager@example.invalid", status:approved?"approved":"pending", confirmed_role:approved?"manager":null }],
        web_seasons: [],
        web_season_games: [],
        team_player_accounts: hasRosterLink ? [{player_id:"sample-player"}] : [],
        web_sessions: [],
        web_team_work: [],
      };
      if (name === "web_sessions" && new URL(request.url()).searchParams.get("kind") === "eq.practice" && role !== "reviewer") {
        replies.web_sessions = [{ id: "practice", team_id: team, kind: "practice", accepted_snapshot_id: "saved",
          saved: { id: "saved", team_id: team, session_id: "practice", practice_id: "practice", kind: "practice", date: "2037-01-02",
            observations: [{ id: "shot", playerID: "sample-player", note: "Hoop 1 · 1 · Right elbow",
              values: { made: "1", attempts: "1" }, template: { id: "92b0e320-f0e6-44c9-bd56-f9b5e27daa03" } }] } }];
      }
      expect(replies, name).toHaveProperty(name);
      return route.fulfill({ json: replies[name], headers });
    });
    if (role === "coach" || role === "owner") await page.setViewportSize({ width: 1024, height: 768 });
    if (role === "manager") await page.setViewportSize({ width: 1194, height: 834 });
    if (role === "player") await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Test announcement" })).toBeVisible();
    await page.getByRole("button", {name:"Refresh announcements"}).click();
    await expect(page.getByText("Announcements are up to date.", {exact:true})).toBeVisible();
    await goToTeamPage(page, "Stats");
    const stats = page.locator(".team-stats");
    if (role === "player") await stats.getByRole("button", { name: "Team stats", exact: true }).click();
    await stats.getByRole("button", { name: "Practice shot charts", exact: true }).click();
    if (role === "reviewer") {
      await expect(stats.getByText("No practice shooting attempts have been saved for this team yet.")).toBeVisible();
    } else {
      await expect(stats.getByRole("region", { name: "Team shot chart", exact: true })).toBeVisible();
      await expect(stats.getByText("1 made · 0 missed · 1 attempt")).toBeVisible();
    }
    await expect(stats.getByLabel("Games included")).toHaveCount(0);
    await goToTeamPage(page, "Announcements");
    if (role === "owner") {
      await goToTeamPage(page, "Games");
      const grouping = page.getByRole("button", {name: "Game seasons"});
      await expect(grouping).toHaveCount(0);
      await goToTeamPage(page, "Settings");
      await expect(grouping).toBeVisible();
      await page.getByRole("button", {name: "Signup requests", exact: true}).click();
      const row = page.locator("#access-requests article").filter({hasText:"Test Manager"});
      if (view === "stalled first load") {
        await waiting;
        await expect(page.locator("#access-requests .page-skeleton")).toBeVisible();
        await page.clock.fastForward(13000);
        const retry = page.getByRole("button", {name:"Retry loading signup requests"});
        await expect(retry).toBeEnabled();
        await expect(page.locator("#access-requests .page-skeleton")).toHaveCount(0);
        holdList = false;
        releaseList();
        await retry.click();
        await expect(row.getByRole("checkbox")).toBeEnabled();
        expect(decisions).toBe(0);
        return;
      }
      const decline = row.getByRole("button", {name:"Decline request"});
      await decline.click();
      const declineDialog = page.getByRole("dialog", {name:"Decline Test Manager?"});
      await expect(declineDialog).toContainText("Requested manager access");
      await page.keyboard.press("Escape");
      await expect(decline).toBeFocused();
      expect(decisions).toBe(0);
      await row.getByRole("checkbox").check();
      await row.getByRole("button", {name:"Approve selected role"}).click();
      const decision = page.getByRole("dialog", {name:"Approve Test Manager?"});
      await expect(decision).toContainText("Grant manager access");
      expect(decisions).toBe(0);
      await decision.getByRole("button", {name:"Confirm approval"}).click();
      const receipt = page.getByText("Test Manager approved as manager.", {exact:true});
      if (view.startsWith("lost reply")) {
        const recovery = page.getByRole("dialog", {name:"Decision not yet confirmed"});
        await expect(recovery).toContainText("Test Manager");
        if (view === "lost reply after reload") {
          await recovery.getByRole("button", {name:"Check later"}).click();
          await expect(page.getByText(/Decision not yet confirmed for Test Manager/)).toBeVisible();
          await page.reload();
          await expect(page.getByRole("heading", {name:"Verified signup requests"})).toBeVisible();
          await page.getByRole("button", {name:"Check approval status",exact:true}).click();
        } else {
          await recovery.getByRole("button", {name:"Check approval status",exact:true}).click();
        }
        await expect(receipt).toBeVisible();
        await expect(row).toContainText("Confirmed role: manager");
        expect(decisions).toBe(1);
        return;
      }
      await expect(receipt).toBeVisible();
      if (view === "delayed list") {
        await waiting;
        await expect(row).toContainText("Confirmed role: manager");
        await expect(page.locator("#access-requests .page-skeleton")).toHaveCount(0);
        await page.clock.fastForward(13000);
        await expect(page.getByRole("button",{name:"Retry loading signup requests"})).toBeEnabled();
        await expect(receipt).toBeVisible();
        holdList = false;
        releaseList();
        await page.getByRole("button",{name:"Retry loading signup requests"}).click();
        await expect(page.getByRole("button",{name:"Refresh signup requests"})).toBeEnabled();
        await page.reload();
        await expect(row).toContainText("Confirmed role: manager");
        expect(decisions).toBe(1);
        return;
      }
      await expect(row).toContainText("Confirmed role: manager");
      await expect(page.locator("#access-requests .page-skeleton")).toHaveCount(0);
      await page.getByRole("button", {name: "Team members", exact: true}).click();
      const member = page.getByLabel("Existing active member");
      const roleChoice = page.getByLabel("Permission preset");
      await member.selectOption("member-a");
      await roleChoice.selectOption("manager");
      await page.getByText("Advanced permissions", {exact:true}).click();
      const capability = page.getByLabel("Access to give or remove");
      await capability.selectOption("stats.record");
      await page.getByRole("button", {name:"Apply role permissions"}).click();
      const permissionDialog = page.getByRole("dialog", { name: "Apply manager permissions to Account member-a?" });
      await permissionDialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await member.selectOption("member-b");
      await expect(roleChoice).toHaveValue("");
      await expect(capability).toHaveValue("");
      await expect(page.getByRole("button", {name:"Apply role permissions"})).toBeDisabled();
      await expect(page.getByRole("button", {name:"Allow selected access"})).toBeDisabled();
      await grouping.click();
      await expect(page.getByLabel("Season name")).toBeVisible();
      await goToTeamPage(page,"Roster");
      await page.getByRole("button",{name:"Open profile for Sample Player"}).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button",{name:"Link account"}).click();
      await dialog.getByLabel("Choose an approved player account").selectOption("eligible");
      await expect(dialog.getByText("Link sample@example.invalid to #12 Sample Player?")).toBeVisible();
      await dialog.getByRole("button",{name:"Link account"}).click();
      await expect(dialog.getByText("Account linked · sample@example.invalid")).toBeVisible();
      await expect(dialog.getByRole("button",{name:"Link account"})).toHaveCount(0);
      return;
    }
    if (staff) {
      const heading = await page.getByRole("heading", { name: "Announcements", exact: true }).boundingBox();
      const post = await page.getByRole("button", { name: "Post announcement", exact: true }).boundingBox();
      expect(heading).not.toBeNull();
      expect(post).not.toBeNull();
      expect(post!.x).toBeGreaterThanOrEqual(heading!.x + heading!.width);
      expect(Math.abs(post!.y + post!.height / 2 - heading!.y - heading!.height / 2)).toBeLessThan(3);
    }
    const nav = await openTeamMenu(page);
    await expect(nav.getByRole("button")).toHaveText([...teamSections]);
    await expect(nav.getByRole("button", { name: "Announcements" })).toHaveAttribute("aria-current", "page");
    if (role === "player") {
      const menu = page.getByRole("button", { name: "Menu", exact: true });
      await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
      await expect(menu).toHaveAttribute("aria-expanded", "false");
    }
    if (staff) {
      await goToTeamPage(page, "Stats");
      await expect(page.getByRole("heading", { name: "Team stats", exact:true })).toBeVisible();
      await expect(page.getByRole("button", { name: "My stats", exact:true })).toHaveCount(0);
    }
    await goToTeamPage(page, "Settings");
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Signup requests", exact: true })).toHaveCount(0);
    await goToTeamPage(page, "My profile");
    await expect(page.getByRole("heading", { name: "My profile", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "View my stats", exact: true })).toHaveCount(role === "player" ? 1 : 0);
    await expect(page.getByText("Account verified", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out of this browser" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Team", exact: true })).toHaveCount(0);
    await goToTeamPage(page, "Games");
    const results = page.locator(".published-results");
    await expect(results.getByRole("heading", { name: "Game results", exact: true })).toBeVisible();
    await expect(
      results.getByText("No published results yet", { exact: true }),
    ).toBeVisible();
    await expect(results.getByRole("combobox")).toHaveCount(0);
    await expect(results.getByRole("navigation")).toHaveCount(0);
    const mine = results.getByRole("button", {name:"My stats",exact:true});
    if (role === "player") {
      await mine.click();
      await expect(results.getByRole("heading",{name:"My stats",exact:true})).toBeVisible();
      await expect(results.getByText("No personal stats published yet")).toBeVisible();
      await results.getByRole("button",{name:"Back to team results"}).click();
    } else {
      await expect(mine).toHaveCount(0);
    }
    if (staff) {
      await page.getByRole("button",{name:"Add game",exact:true}).click();
      await expect(page.getByLabel("Opponent", {exact: true})).toBeVisible();
      await page.getByRole("button",{name:"Back to games",exact:true}).click();
    }
    await expect(page.getByText("Add game", { exact: true })).toHaveCount(
      staff ? 1 : 0,
    );
    await goToTeamPage(page, "Practices");
    await expect(
      page.getByText("No practices yet.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Add practice", { exact: true })).toHaveCount(
      staff ? 1 : 0,
    );
    await goToTeamPage(page, "Roster");
    if (role === "player") {
      await page.getByRole("button",{name:"Open profile for Sample Player"}).click();
      await expect(page.getByRole("dialog").getByRole("button",{name:"Link account"})).toHaveCount(0);
      await page.getByRole("button",{name:"Done",exact:true}).click();
      await page.getByRole("button", { name: "My stats", exact: true }).click();
      const personal = page.locator(".team-stats");
      await expect(personal.getByRole("button", {name: "My stats", exact: true})).toHaveAttribute("aria-current", "page");
      await expect(personal.getByRole("navigation", {name: "Stats category"}).getByRole("button", {name: "Practice shot charts"})).toBeVisible();
      await goToTeamPage(page, "Roster");
    } else {
      await expect(page.getByRole("heading", { name: "No players yet" })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "Add player" })).toHaveCount(
      canEditRoster ? 1 : 0,
    );
    await expect(page.getByText("Add players from a CSV file", { exact: true })).toHaveCount(0);
    if (canEditRoster) {
      await page.getByRole("button", { name: "Add player", exact: true }).click();
      await expect(page.getByLabel("First name")).toBeVisible();
      await expect(page.getByLabel("Last name")).toBeVisible();
      await expect(page.getByLabel("Jersey number")).toBeVisible();
      const cancel = page.getByRole("button", { name: "Cancel", exact: true });
      await page.getByLabel("First name").fill("Sample");
      await cancel.click();
      const discard = page.getByRole("dialog", { name: "Discard unsaved roster edits?" });
      await expect(discard).toContainText("Sample");
      await page.keyboard.press("Escape");
      await expect(cancel).toBeFocused();
      await expect(page.getByLabel("First name")).toHaveValue("Sample");
      await cancel.click();
      await discard.getByRole("button", { name: "Discard changes" }).click();
      await expect(page.getByLabel("First name")).toHaveCount(0);
    }
    await goToTeamPage(page, "Announcements");
    const feed = page.getByRole("region", {
      name: "Announcements",
      exact: true,
    });
    await expect(
      feed.getByRole("heading", { name: "Test announcement", exact: true }),
    ).toBeVisible();
    await expect(feed.getByText("Sample Coach ·")).toBeVisible();
    const compose = feed.getByRole("button", {
      name: "Post announcement",
      exact: true,
    });
    await expect(feed.getByText("1 unread")).toBeVisible();
    await feed.getByRole("button", { name: "Mark as read" }).click();
    await expect(feed.getByText("1 unread")).toHaveCount(0);
    if (!staff) {
      await expect(compose).toHaveCount(0);
      await expect(feed.getByText("Manage announcement", { exact: true })).toHaveCount(0);
      await expect(feed.getByRole("button", { name: "Edit announcement" })).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Signup requests" }),
      ).toHaveCount(0);
      return;
    }
    await compose.click();
    await feed.getByLabel("Title", { exact: true }).fill("Discard this draft");
    await goToTeamPage(page, "Roster");
    const leave = page.getByRole("dialog", {name:"Leave without saving?"});
    await leave.getByRole("button", {name:"Keep editing"}).click();
    await expect(feed.getByLabel("Title", {exact:true})).toHaveValue("Discard this draft");
    await goToTeamPage(page, "Roster");
    await leave.getByRole("button", {name:"Leave without saving"}).click();
    await goToTeamPage(page, "Announcements");
    await compose.click();
    await feed
      .getByLabel("Title", { exact: true })
      .fill("New test announcement");
    await feed
      .getByLabel("Message", { exact: true })
      .fill("Synthetic post body.");
    await feed.getByRole("button", { name: "Post to team" }).click();
    await expect(
      feed.getByRole("heading", { name: "New test announcement" }),
    ).toBeVisible();
    await expect(
      feed.getByText("Synthetic post body.", { exact: true }),
    ).toBeVisible();
    expect(posts).toHaveLength(2);
    await feed.locator("article").filter({ hasText: "Synthetic post body." }).getByText("Manage announcement", { exact: true }).click();
    await feed.getByRole("button", { name: "Edit announcement" }).click();
    await feed.getByLabel("Title", { exact: true }).fill("Corrected synthetic announcement");
    await feed.getByRole("button", { name: "Save announcement" }).click();
    await expect(feed.getByRole("heading", { name: "Corrected synthetic announcement" })).toBeVisible();
    await feed.locator("article").filter({ hasText: "Synthetic post body." }).getByText("Manage announcement", { exact: true }).click();
    await feed.getByRole("button", { name: "Pin", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm pin" }).click();
    await expect(feed.getByText("Announcement pinned.")).toBeVisible();
    if (role === "manager") {
      posts.push({ id: "test-latest", title: "Newest synthetic announcement", message: "Test-only update.",
        posted_at: "2037-01-03T12:00:00Z", revision: 1, author_name: "Sample Staff", can_edit: false, pinned: false });
      await feed.getByRole("button", { name: "Refresh announcements" }).click();
      await expect(feed.getByRole("heading", { name: "Newest synthetic announcement" })).toBeVisible();
      await expect(feed.getByRole("heading", { name: "Corrected synthetic announcement" })).toBeVisible();
    }
    await feed.locator("article").filter({ hasText: "Synthetic post body." }).getByText("Manage announcement", { exact: true }).click();
    await feed.getByRole("button", { name: "Remove from team feed", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm removal" }).click();
    await expect(feed.getByRole("heading", { name: "Corrected synthetic announcement" })).toHaveCount(0);
    expect(posts).toHaveLength(role === "manager" ? 2 : 1);
    // A coach or manager may retain a roster link from a previous role.
    hasRosterLink = true;
    const lookup = page.waitForResponse(response => response.url().includes("/team_player_accounts?"));
    await goToTeamPage(page, "My profile");
    await lookup;
    await expect(page.getByRole("button", { name: "View my stats" })).toHaveCount(0);
  });
}
