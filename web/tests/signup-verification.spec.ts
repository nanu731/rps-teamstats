import { expect, test } from "@playwright/test";

test("verification resend is cooled down and email correction starts a separate signup", async ({ page }) => {
  const api = "http://127.0.0.1:59997";
  const attempted: { name: string; email: string; type?: string }[] = [];
  await page.addInitScript((url) => localStorage.setItem("teamstats-web-public-config",
    JSON.stringify({ url, key: "sb_publishable_test_only_signup_fixture" })), api);
  await page.route(api + "/**", async (route) => {
    const request = route.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const name = new URL(request.url()).pathname.split("/").at(-1)!;
    expect(["signup", "resend"]).toContain(name);
    const { email, type } = request.postDataJSON();
    attempted.push({ name, email, type });
    if (name === "resend" && attempted.filter(a => a.name === name).length === 1)
      return route.fulfill({ headers, status: 429, json: { code: "over_email_send_rate_limit" } });
    return route.fulfill({ headers, json: name === "signup" ?
      { id: "synthetic-applicant", email, aud: "authenticated", ...(attempted.length === 1 ? {confirmation_sent_at: "2037-01-01T12:00:00Z", identities: [{}]} : {identities: []}) } : {} });
  });
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "Team", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in to TeamStats" })).toBeVisible();
  test.skip(!(await page.getByRole("button", { name: "Create account", exact: true }).count()),
    "Requires a local build with the email entry point enabled.");
  await page.getByRole("button", { name: "Create account", exact: true }).first().click();
  const form = page.locator("form");
  await form.getByLabel("First name").fill("Test");
  await form.getByLabel("Last name").fill("Only");
  await form.getByLabel("Requested role").selectOption("player");
  const firstAddress = "synthetic-typo@example.invalid", intended = "synthetic-correct@example.invalid";
  await form.getByLabel("Email", { exact: true }).fill(firstAddress);
  const fillPasswords = async () => {
    await form.getByLabel("Password", { exact: true }).fill("SyntheticTestOnly!2037");
    await form.getByLabel("Confirm password", { exact: true }).fill("SyntheticTestOnly!2037");
  };
  await fillPasswords();
  await expect(page.getByText(/After you tap Create account, check your inbox or spam folder/)).toBeVisible();
  const submit = form.getByRole("button", { name: "Create account", exact: true });
  await submit.click();
  await expect(page.getByRole("dialog")).toContainText("spam folder");
  await page.getByRole("button", {name:"Got it"}).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(firstAddress, { exact: true })).toBeVisible();
  const receipt = "Verification email requested. Check your inbox or spam folder for the link. Keep using this email address.";
  await expect(page.getByRole("status")).toContainText(receipt);
  const savedReceipt = () => page.evaluate(url => JSON.parse(sessionStorage.getItem("teamstats-signup-receipt:" + url) ?? "null"), api);
  expect(await savedReceipt()).toEqual({ email: firstAddress, retryAt: expect.any(Number) });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText(receipt);
  await expect(page.getByText(firstAddress, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend available in a minute" })).toBeDisabled();
  await page.clock.fastForward(61_000);
  await page.getByRole("button", { name: "Resend verification email" }).click();
  await expect(page.getByRole("alert")).toContainText("Wait a minute");
  await expect(page.getByText(/If this address still needs verification/)).toHaveCount(0);
  await page.clock.fastForward(61_000);
  await page.getByRole("button", { name: "Resend verification email" }).click();
  await expect(page.getByText(/If this address still needs verification/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend available in a minute" })).toBeDisabled();
  await page.getByRole("button", { name: "Correct email address" }).click();
  expect(await savedReceipt()).toBeNull();
  await form.getByLabel("First name").fill("Test");
  await form.getByLabel("Last name").fill("Only");
  await form.getByLabel("Requested role").selectOption("player");
  await expect(form.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(form.getByLabel("Confirm password", { exact: true })).toHaveValue("");
  await form.getByLabel("Email", { exact: true }).fill(intended);
  await fillPasswords();
  await submit.click();
  await expect(page.getByRole("dialog")).toContainText("spam folder");
  await page.getByRole("button", {name:"Got it"}).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(intended, { exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toContainText(receipt);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  expect(await savedReceipt()).toBeNull();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in to TeamStats" })).toBeVisible();
  expect(attempted).toEqual([
    { name: "signup", email: firstAddress, type: undefined },
    { name: "resend", email: firstAddress, type: "signup" },
    { name: "resend", email: firstAddress, type: "signup" },
    { name: "signup", email: intended, type: undefined },
  ]);
});

test("a returning signed applicant sees server-confirmed approval without returning to sign-in", async ({ page }) => {
  const api = "http://127.0.0.1:59996";
  const user = { id: "test-only-pending", email: "pending@example.invalid",
    email_confirmed_at: "2037-01-01T12:00:00Z", aud: "authenticated", role: "authenticated", user_metadata: {} };
  await page.addInitScript(({ api, user }) => {
    localStorage.setItem("teamstats-web-public-config", JSON.stringify({ url: api, key: "sb_publishable_test_only_pending_fixture" }));
    sessionStorage.setItem("teamstats-signup-receipt:" + api, JSON.stringify({email: "previous@example.invalid", retryAt: Date.now()}));
    localStorage.setItem("teamstats-web-auth:" + api, JSON.stringify({ access_token: "TEST_ONLY",
      refresh_token: "TEST_ONLY", expires_at: Date.now() / 1000 + 3600, user }));
  }, { api, user });
  let approved = false, failStatus = false;
  await page.route(api + "/**", async (route) => {
    const request = route.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const path = new URL(request.url()).pathname.split("/").at(-1)!;
    if (failStatus && path === "web_signup_status")
      return route.fulfill({ headers, status: 403, json: { message: "Synthetic denial" } });
    const team = "test-team";
    const replies: Record<string, unknown> = {
      user,
      web_signup_status: { has_access: approved, configured: true, request: {
        id: "test-request", first_name: "Test", last_name: "Only", requested_role: "player",
        status: approved ? "approved" : "pending", revision: approved ? 2 : 1, notification: "disabled",
      }},
      teams: approved ? [{ id: team, name: "TEST ONLY team" }] : [],
      team_access: { team_id: team, user_id: user.id, capabilities: [], can_propose_stats: false,
        is_owner: false, access_revision: 2 },
      web_stats_export_access: { allowed: false },
      web_announcements: { can_post: false, posts: [] },
      games: [], roster_entries: [], roster_entry_revisions: [], web_seasons: [],
      web_season_games: [], team_player_accounts: [], web_team_work: [],
    };
    expect(replies, path).toHaveProperty(path);
    return route.fulfill({ json: replies[path], headers });
  });
  await page.goto("/");
  await page.getByRole("dialog").getByRole("button",{name:"Got it"}).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Team access request received" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry owner notification" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /Show my approval notice/ })).toHaveCount(0);
  await expect(page.getByText(/You’re awaiting owner approval/)).toBeVisible();
  expect(await page.evaluate(url => sessionStorage.getItem("teamstats-signup-receipt:" + url), api)).toBeNull();
  const check = page.getByRole("button", { name: "Check approval status" });
  await check.click();
  await expect(page.getByRole("status")).toContainText("Status checked. Your request is still awaiting owner approval.");
  failStatus = true;
  await check.click();
  await expect(page.getByRole("alert")).toContainText("We couldn’t check your approval status.");
  await expect(page.getByText(/Status checked/)).toHaveCount(0);
  failStatus = false;
  approved = true;
  await page.evaluate(() => {
    document.body.dataset.signInFlash = "no";
    new MutationObserver((records) => {
      if (records.some((record) => Array.from(record.addedNodes).some((node) =>
        node instanceof Element && (node.matches(".sign-in-page") || node.querySelector(".sign-in-page")))))
        document.body.dataset.signInFlash = "yes";
    }).observe(document.body, { childList: true, subtree: true });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByText("The team server confirmed your access request was approved.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Team section" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign in to TeamStats" })).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute("data-sign-in-flash", "no");
});

test("fresh password sign-in replaces the expired-link notice with the current error", async ({ page }) => {
  const api = "http://127.0.0.1:59994";
  await page.addInitScript((url) => localStorage.setItem("teamstats-web-public-config",
    JSON.stringify({ url, key: "sb_publishable_test_only_expiry_fixture" })), api);
  await page.addInitScript(url => sessionStorage.setItem("teamstats-signup-receipt:" + url,
    JSON.stringify({email: "previous@example.invalid", retryAt: Date.now()})), api);
  let resent = 0;
  await page.route(api + "/**", async (route) => {
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
    const endpoint = new URL(route.request().url()).pathname.split("/").at(-1);
    if (endpoint === "resend") {
      expect(route.request().postDataJSON()).toMatchObject({ email: "synthetic@example.invalid", type: "signup" });
      resent++;
      return route.fulfill({ headers, json: {} });
    }
    expect(endpoint).toBe("token");
    return route.fulfill({ headers, status: 400, json: { error_code: "invalid_credentials", message: "Synthetic denial" } });
  });
  await page.goto("/?error_code=otp_expired");
  await expect(page.getByRole("heading", { name: "Sign in to TeamStats" })).toBeVisible();
  test.skip(!(await page.getByRole("button", { name: "Create account", exact: true }).count()),
    "Requires a local build with the email entry point enabled.");
  await expect(page.getByText("This email link has expired or was already used.")).toBeVisible();
  expect(await page.evaluate(url => sessionStorage.getItem("teamstats-signup-receipt:" + url), api)).toBeNull();
  await page.getByLabel("Email", { exact: true }).fill("synthetic@example.invalid");
  await page.getByRole("button", { name: "Resend verification email" }).click();
  await expect(page.getByText(/If this address still needs verification/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend available in a minute" })).toBeDisabled();
  expect(resent).toBe(1);
  await page.getByLabel("Password", { exact: true }).fill("SyntheticTestOnly!2037");
  await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(/Sign-in failed/)).toBeVisible();
  await expect(page.getByText("This email link has expired or was already used.")).toHaveCount(0);
});

test("a throttled password reset gives a next step and survives refresh", async ({ page }) => {
  let requests = 0;
  await page.addInitScript(() => localStorage.setItem("teamstats-web-public-config",
    JSON.stringify({ url: "http://127.0.0.1:59997", key: "sb_publishable_test_only_reset" })));
  await page.route("**/auth/v1/recover**", route => {
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    requests++;
    return route.fulfill(requests === 1
      ? { status: 429, headers, json: { code: "over_email_send_rate_limit", message: "email rate limit exceeded" } }
      : { status: 200, headers, json: {} });
  });
  await page.clock.install();
  const openReset = async () => {
    await page.goto("/");
    await page.getByRole("button", { name: "Team", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sign in to TeamStats" })).toBeVisible();
    const forgot = page.getByRole("button", { name: "Forgot password?", exact: true });
    test.skip(!(await forgot.count()), "Requires the email-enabled build.");
    await forgot.click();
  };
  await openReset();
  const email = page.getByLabel("Email", { exact: true });
  const send = page.getByRole("button", { name: "Send reset link", exact: true });
  await email.fill("reset-test@example.invalid");
  await send.click();
  await expect(page.getByRole("alert")).toContainText("Wait at least a minute");
  const wait = page.getByRole("button", { name: "Try again in a minute", exact: true });
  await expect(wait).toBeDisabled();
  await openReset();
  await expect(wait).toBeDisabled();
  await email.fill("reset-test@example.invalid");
  await email.press("Enter");
  expect(requests).toBe(1);
  await page.clock.fastForward(61_000);
  await send.click();
  await page.getByRole("dialog").getByRole("button",{name:"Got it"}).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("If this email has an account");
  expect(requests).toBe(2);
});
