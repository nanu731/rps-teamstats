import test from "node:test";
import assert from "node:assert/strict";
import { boxFigures } from "./box-score.ts";
import { defaultRanking, nextRanking, playerAverages, rankedRows, withPra } from "./stat-ranking.ts";

test("PRA totals and per-game averages can produce different leaders", () => {
  const line = (points: number) => ({ points, assists: 1, offensiveRebounds: 0, defensiveRebounds: 1 });
  const rows = [{ name: "A", id: "a", lines: [line(10), line(10)] },
    { name: "B", id: "b", lines: [line(16)] }];
  assert.equal(rankedRows(rows, defaultRanking, row => withPra(boxFigures(row.lines)).PRA)[0].id, "a");
  assert.equal(rankedRows(rows, defaultRanking, row => playerAverages(row.lines).PRA.value)[0].id, "b");
  assert.deepEqual(playerAverages([line(10), { points: 0 }]).PRA, {value: 12, count: 1});
});

test("tapping a stat sorts numerically, then reverses, with unknowns and DNPs last", () => {
  const rows = [["e", null], ["d","0.0%"], ["c","20.0%"], ["b","90.0%"], ["a","20.0%"]].map(([id, value]) =>
    ({ name: String(id), id: String(id), value, didNotPlay: false }));
  rows.push({ name: "Absent", id:"0", value:null, didNotPlay:true });
  const desc = nextRanking(defaultRanking, "FG%");
  const ids = (ascending: boolean) => rankedRows(rows, { ...desc, ascending }, row => row.value).map(row => row.id).join("");
  assert.equal(desc.ascending, false);
  assert.equal(ids(false), "bacde0");
  assert.equal(ids(nextRanking(desc, "FG%").ascending), "dacbe0");
});

test("makes and attempts have independent averages and shooting percentages weight attempts", () => {
  const lines = [{ twosMade: 1, twosAttempts: 2 }, { twosMade: 1, twosAttempts: 8 }];
  const averages = playerAverages(lines);
  assert.equal(averages["2PM"].value, 1);
  assert.equal(averages["2PA"].value, 5);
  assert.equal(averages["2P%"].value, 20);
  assert.equal(playerAverages([{twosAttempts: 3}])["2PM"].value, null);
});
