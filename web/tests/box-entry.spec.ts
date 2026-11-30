import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { demoLedger } from "../src/domain.ts";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function openBox(page: Page) {
  await page.goto("/");
  await button(page, "My drafts").click();
  await button(page, "Try sample demo").click();
  await page.getByRole("button", { name: /TEST ONLY opponent/ }).click();
  await button(page, "Record box score").click();
}

test("new games default to one-tap tracking with a persistent shooter and reversible counts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBox(page);
  const modes = page.getByRole("navigation", { name: "Box-score entry mode" });
  await expect(modes.getByRole("button")).toHaveText([
    "Quick entry", "Shot chart", "Roster table", "Single player",
  ]);
  await expect(button(page, "Quick entry")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(button(page, "Possessions")).toHaveCount(0);
  await expect(button(page, "Paint touches")).toHaveCount(0);
  const roster = page.getByRole("group", {
    name: "Quick box-score player selection",
  });
  const playerB = roster.getByRole("button", { name: /TEST ONLY Player B/ });
  await playerB.click();
  await button(page, "Record 2P make").click();
  await button(page, "Record 3P make").click();
  await button(page, "Record FT miss").click();
  await expect(playerB).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Points", { exact: true })).toHaveText("5");
  await button(page, "Record Offensive rebounds: Not entered").click();
  await expect(button(page, "Record Offensive rebounds: 1")).toBeVisible();
  await button(page, "Undo last action").click();
  await expect(
    button(page, "Record Offensive rebounds: Not entered"),
  ).toBeVisible();
  await expect(
    page.getByText("Undid offensive rebounds for TEST ONLY Player B."),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  if (process.env.TEAMSTATS_EVIDENCE) {
    mkdirSync(process.env.TEAMSTATS_EVIDENCE, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: process.env.TEAMSTATS_EVIDENCE + "/box-quick-phone.png",
      fullPage: true,
    });
  }
  await modes.getByRole("button", { name: "Shot chart" }).click();
  await expect(button(page, "Free throw made")).toBeVisible();
  await button(page, "Record box score").click();
  await expect(playerB).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Points", { exact: true })).toHaveText("5");
  await button(page, "Single player").click();
  await expect(
    page
      .getByRole("combobox", { name: "Player", exact: true })
      .locator("option:checked"),
  ).toHaveText(/TEST ONLY Player B/);
  await expect(
    page.getByLabel("Free throws attempted", { exact: true }),
  ).toHaveValue("1");
  await expect(
    page.getByLabel("Free throws made", { exact: true }),
  ).toHaveValue("0");
  await expect(
    page.getByLabel("Offensive rebounds", { exact: true }),
  ).toHaveValue("");
});

test("manual attempts use lossless legacy pairs and a rejected save leaves the last valid draft intact", async ({
  page,
}) => {
  await openBox(page);
  await button(page, "Single player").click();
  const twoA = page.getByLabel("Twos attempted", { exact: true });
  const twoM = page.getByLabel("Twos made", { exact: true });
  const threeA = page.getByLabel("Threes attempted", { exact: true });
  await twoA.fill("5");
  await twoM.fill("2");
  await threeA.fill("0");
  const save = button(page, "Save in this browser");
  await save.click();
  await expect(
    page.getByText("Sample data saved in this browser only."),
  ).toBeVisible();
  await twoA.fill("1");
  await expect(page.getByText("Makes cannot exceed attempts.")).toBeVisible();
  await save.click();
  await expect(
    page.getByText("Makes cannot exceed attempts.").last(),
  ).toBeVisible();
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("teamstats.web.demo.v1")!).sessions.find(
      (s: { kind: string }) => s.kind === "game",
    ),
  );
  expect(stored.manual.box[stored.players[0].id]).toMatchObject({
    twosMade: "2",
    twosMissed: "3",
    threesAttempts: "0",
    points: "4",
  });
  expect(stored.manual.box[stored.players[0].id]).not.toHaveProperty(
    "twosAttempts",
  );
  page.once("dialog", (dialog) => void dialog.accept());
  await openBox(page);
  await expect(twoA).toHaveValue("5");
  await expect(threeA).toHaveValue("0");
  await expect(page.getByLabel("Threes made", { exact: true })).toHaveValue("");
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.addStyleTag({ content: ":root {font-size:23px}" });
  await button(page, "Roster table").click();
  const charges = page.getByLabel("TEST ONLY Player B Charges drawn", {
    exact: true,
  });
  await charges.focus();
  await expect(charges).toBeInViewport();
  if (process.env.TEAMSTATS_EVIDENCE)
    await page.screenshot({
      path: process.env.TEAMSTATS_EVIDENCE + "/box-table-tablet.png",
      fullPage: true,
    });
});

test("historical entry tabs and scoring disagreements remain visible", async ({
  page,
}) => {
  const fixture = demoLedger();
  const game = fixture.sessions.find((s) => s.kind === "game")!;
  game.manual.box[game.players[0].id] = { points: "4", threesMade: "7" };
  game.manual.paint[game.players[0].id] = "0";
  game.manual.ours.push({
    id: "synthetic-possession",
    number: 1,
    values: {},
    turnover: null,
  });
  await page.addInitScript(
    (db) => localStorage.setItem("teamstats.web.demo.v1", JSON.stringify(db)),
    fixture,
  );
  await openBox(page);
  await expect(page.getByText("Check scoring", { exact: true })).toBeVisible();
  await expect(
    page.getByText(/Entered 4; made baskets imply at least 21/),
  ).toBeVisible();
  await expect(page.getByLabel("Points", { exact: true })).toHaveText("21");
  await expect(page.getByText(/Previously entered points: 4/)).toBeVisible();
  await button(page, "Paint touches").click();
  await expect(
    page.getByLabel("TEST ONLY Player A paint touches", { exact: true }),
  ).toHaveValue("0");
  await button(page, "Possessions").click();
  await expect(page.getByRole("group", { name: "Possession 1" })).toBeVisible();
  await button(page, "Box scores").click();
  await page.getByLabel("Threes made", { exact: true }).fill("6");
  await expect(page.getByText("Check scoring", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Points", { exact: true })).toHaveText("18");
});
