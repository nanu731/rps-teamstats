import { expect, test } from "@playwright/test";

for (const minutes of [12, 25])
  for (const size of [2, 3]) {
    test(`${minutes} minute shooting preserves the shots and order for ${size} players`, async ({
      page,
      baseURL,
    }) => {
      test.skip(
        !baseURL?.startsWith("http://127.0.0.1"),
        "Local synthetic recorder fixture",
      );
      await page.route("**/order-fixture?**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `
      <main></main><script type="module">
      import Refresh from "/@react-refresh";
      Refresh.injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
      window.__vite_plugin_react_preamble_installed__=true;
      await import("/tests/shooting-order-fixture.tsx");
      </script>`,
        }),
      );
      await page.goto(`/order-fixture?size=${size}&minutes=${minutes}`);
      const b = (name: string) =>
        page.getByRole("button", { name, exact: true });
      for (const name of ["Player A", "Player B", "Player C"].slice(0, size))
        await page.getByRole("checkbox", { name: new RegExp(name) }).check();
      await b("Set shooting order").click();
      await b("Player B").click();
      if (size === 3) await b("Player A").click();
      await b("Start rotation 1").click();
      await b("Make for Player B").click();
      if (size === 3)
        await page.getByLabel("Up next").selectOption({ label: "Player C" });
      await page.reload();
      await expect(b("Make for Player B")).toBeVisible();
      await b("Next shooter").click();
      await b("Miss for " + (size === 3 ? "Player C" : "Player A")).click();
      await b("Next shooter").click();
      if (size === 3) {
        await expect(b("Make for Player A")).toBeVisible();
        await b("Next shooter").click();
      }
      await b("Next rotation").click();
      await expect(b("Make for Player B")).toBeVisible();
      const shots = await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem("fixture")!)
          .observations.filter(
            (o: { template: { kind: string } }) => o.template.kind === "makes",
          )
          .map((o: { playerID: string; values: { made: string } }) => [
            o.playerID,
            o.values.made,
          ]),
      );
      expect(shots).toEqual([
        ["1", "1"],
        [size === 3 ? "2" : "0", "0"],
      ]);
    });
  }
