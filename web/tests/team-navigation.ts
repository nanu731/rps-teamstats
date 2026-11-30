import { expect, type Page } from "@playwright/test";

export const teamSections = ["Announcements", "Games", "Practices", "Stats", "Roster"] as const;
type TeamDestination = (typeof teamSections)[number] | "Settings" | "My profile";

export async function openTeamMenu(page: Page) {
  const nav = page.getByRole("navigation", { name: "Team section" });
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await expect(nav.or(menu).first()).toBeVisible();
  if (await menu.isVisible() && await menu.getAttribute("aria-expanded") === "false") {
    await menu.click();
  }
  await expect(nav).toBeVisible();
  return nav;
}

export async function goToTeamPage(page: Page, name: TeamDestination) {
  const nav = await openTeamMenu(page);
  const scope = teamSections.some((section) => section === name) ? nav : page.locator(".shared-team");
  await scope.getByRole("button", { name, exact: true }).click();
}

export async function chooseSignedTeam(page: Page, id: string) {
  const selector = page.getByRole("combobox", { name: "Team", exact: true, includeHidden: true });
  const summary = page.locator(".account-details > summary").filter({ hasText: "verified" });
  const nav = page.getByRole("navigation", { name: "Team section" });
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await expect(nav.or(menu).or(summary).first()).toBeVisible();
  if (await selector.count() && await summary.isVisible()) {
    if (!(await selector.isVisible())) await summary.click();
    await selector.selectOption(id);
  }
}
