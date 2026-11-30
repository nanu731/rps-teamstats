import { expect, test } from "@playwright/test";

test("planned drills and recorded activities remain separate when the practice is reopened", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My drafts", exact: true }).click();
  await page
    .getByRole("button", { name: "Try sample demo", exact: true })
    .click();
  const openPractice = () =>
    page.getByRole("button", { name: /TEST ONLY shooting practice/ }).click();
  await openPractice();
  const timeline = page.getByRole("region", { name: "Practice timeline" });
  await expect(timeline.getByRole("listitem")).toHaveCount(0);
  await expect(page.getByText("Name the nine shooting spots")).toHaveCount(0);
  const name = page.getByRole("combobox", {name: "Activity name", exact: true});
  const add = page.getByRole("button", {name: "Add activity", exact: true});
  await expect(add).toBeDisabled();
  await expect(page.getByLabel("Activity 1", { exact: true })).toHaveValue("12 minute shooting");
  await name.fill("12 Minute Shooting");
  await add.click();
  await expect(page.getByLabel("Activity 2", { exact: true })).toHaveValue("12 minute shooting");
  await name.fill("25 minute shooting");
  await name.press("Enter");
  await expect(page.getByLabel("Activity 3", {exact: true})).toHaveValue("25 minute shooting");
  await expect(name).toBeFocused();
  await name.fill("  Walkthrough  ");
  await name.press("Enter");
  await expect(page.getByLabel("Activity 4", {exact: true})).toHaveValue("Walkthrough");
  await expect(timeline.getByRole("listitem")).toHaveCount(0);
  await timeline.getByText("Log a completed activity", {exact: true}).click();
  await page.clock.setFixedTime(new Date("2030-11-20T14:00:00Z"));
  await timeline.getByLabel("Completed activity").fill("  Stretches  ");
  await timeline
    .getByRole("button", { name: "Log completed activity", exact: true })
    .click();
  await expect(timeline.getByRole("listitem")).toHaveText("Stretches");
  await expect(timeline.getByLabel("Completed activity")).toHaveValue("");
  await page.clock.setFixedTime(new Date("2030-11-20T14:30:00Z"));
  await timeline.getByLabel("Completed activity").fill("Scrimmage");
  await timeline.getByLabel("Completed activity").press("Enter");
  await expect(timeline.getByRole("listitem")).toHaveText([
    "Stretches",
    "Scrimmage",
  ]);
  // The group's earlier shots arrive after the manager has logged scrimmage.
  await page.clock.setFixedTime(new Date("2030-11-20T14:10:00Z"));
  await page.getByRole("button", { name: "Shooting", exact: true }).click();
  await page.getByRole("button", { name: "Record 12 minute shooting", exact: true }).first().click();
  await page.getByRole("checkbox", { name: /TEST ONLY Player A/ }).check();
  await page.getByRole("button", { name: "Start rotation 1" }).click();
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await page
    .getByRole("button", { name: "Save in this browser", exact: true })
    .click();
  await expect(
    page.getByText("Sample data saved in this browser only."),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "My drafts", exact: true }).click();
  await page
    .getByRole("button", { name: "Try sample demo", exact: true })
    .click();
  await openPractice();
  await expect(page.getByLabel("Activity 4", {exact: true})).toHaveValue("Walkthrough");
  await expect(page.getByRole("button", {name: "Record 25 minute shooting", exact: true})).toBeVisible();
  await expect(timeline.getByRole("listitem")).toContainText([
    "Stretches",
    "12 minute shooting · Activity 1",
    "Scrimmage",
  ]);
});
