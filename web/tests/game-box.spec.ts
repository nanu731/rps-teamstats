import { test, expect } from "@playwright/test";
import { demoLedger } from "../src/domain.ts";

test("the game box score shows shooting, player totals and older optional stats", async ({
  page,
}) => {
  const ledger = demoLedger();
  const game = ledger.sessions.find((s) => s.kind === "game")!;
  for (const p of game.players)
    game.manual.box[p.id] = {
      twosMade: "2",
      twosMissed: "1",
      threesMade: "1",
      threesMissed: "2",
      freeThrowsMade: "2",
      freeThrowsMissed: "0",
      offensiveRebounds: "1",
      defensiveRebounds: "3",
      assists: "2",
    };
  game.manual.paint[game.players[0].id] = "0";
  await page.addInitScript(
    (data) =>
      localStorage.setItem("teamstats.web.demo.v1", JSON.stringify(data)),
    ledger,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("My drafts").click();
  await button("Try sample demo").click();
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await button("Game results").click();
  const box = page.getByRole("region", { name: "Basketball box score" });
  const team = box.getByRole("row", { name: /^Team / });
  await expect(team.getByRole("cell").nth(0)).toHaveText("18");
  await expect(team.getByRole("cell").nth(1)).toHaveText("8");
  await box.getByRole("button", { name: "Shooting", exact: true }).click();
  await expect(team.getByRole("cell").nth(8)).toHaveText("58.3%");
  await expect(team.getByRole("cell").nth(9)).toHaveText("65.4%");
  await expect(
    page.getByRole("heading", { name: "Recorded paint touches" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /possession records entered/ }),
  ).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("a manager can record consecutive outcomes and undo at one hoop-sized iPad viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("My drafts").click();
  await button("Try sample demo").click();
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await button("Record box score").click();
  await button("Quick entry").click();
  const panel = page.getByRole("region", { name: "Quick box-score entry" });
  const make = panel.getByRole("button", { name: "Record 2P make" });
  const miss = panel.getByRole("button", { name: "Record 2P miss" });
  await make.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await make.click();
  const offset = await page.evaluate(() => window.scrollY);
  const target = await miss.boundingBox();
  expect(target).not.toBeNull();
  await page.mouse.click(
    target!.x + target!.width / 2,
    target!.y + target!.height / 2,
  );
  expect(await page.evaluate(() => window.scrollY)).toBe(offset);
  await expect(panel.getByText(/1 made · 2 attempted/)).toBeVisible();
  await panel.getByRole("button", { name: "Undo last action" }).click();
  await expect(panel.getByText(/1 made · 1 attempted/)).toBeVisible();
  await button("Save in this browser").click();
  await button("Game results").click();
  const box = page.getByRole("region", { name: "Basketball box score" });
  await box.getByRole("button", { name: "Shooting", exact: true }).click();
  await expect(
    box.getByRole("row", { name: /TEST ONLY Player A/ }),
  ).toContainText("1/1");
});

test("court entry updates the same player's box score once and Undo reverses it", async ({
  page,
}) => {
  const b = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await b("My drafts").click();
  await b("Try sample demo").click();
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await page
    .getByRole("img", { name: /Schematic court/ })
    .click({ position: { x: 110, y: 140 } });
  await b("3 points").click();
  await b("Make").click();
  await b("Free throw missed").click();
  await b("Record box score").click();
  await expect(page.getByLabel("Points", { exact: true })).toHaveText("3");
  await expect(b("Record 3P make")).toHaveCount(0);
  await page.getByRole("button", { name: /Record Assists:/ }).click();
  await b("Save in this browser").click();
  await b("Game results").click();
  const box = page.getByRole("region", { name: "Basketball box score" });
  await box.getByRole("button", { name: "Shooting", exact: true }).click();
  const row = box.getByRole("row", { name: /TEST ONLY Player A/ });
  await expect(row.getByRole("cell").nth(4)).toHaveAccessibleName("1/1");
  await expect(row.getByRole("cell").nth(6)).toHaveAccessibleName("0/1");
  await b("Court").click();
  await b("Undo last change").click();
  await b("Undo last change").click();
  await b("Game results").click();
  await expect(row.getByRole("cell").nth(2)).toHaveAccessibleName("1");
  await expect(row.getByRole("cell").first()).toHaveAccessibleName("–");
});
