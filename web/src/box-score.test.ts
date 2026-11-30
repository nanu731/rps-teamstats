import test from "node:test";
import assert from "node:assert/strict";
import { boxFigures } from "./box-score.ts";
test("shooting totals use combined attempts, including threes and free throws", () => {
  const base = {
    twosMade: 2,
    twosMissed: 1,
    threesMade: 1,
    threesMissed: 2,
    freeThrowsMade: 2,
    freeThrowsMissed: 0,
    offensiveRebounds: 1,
    defensiveRebounds: 3,
  };
  const s = boxFigures([base, { ...base, twosMissed: 5 }]);
  assert.deepEqual(
    [s.PTS, s.REB, s.FG, s["FG%"], s["eFG%"], s["TS%"]],
    [18, 8, "6/16", "37.5%", "43.8%", "50.7%"],
  );
  assert.equal(boxFigures([{ twosMade: 0, twosMissed: 0 }])["2P%"], null);
  assert.equal(boxFigures([{ twosAttempts: "4" }])["2PT"], "–/4");
  assert.equal(boxFigures([base, {}])["FG%"], null);
  assert.equal(
    boxFigures([{ twosMade: Number.MAX_SAFE_INTEGER, twosMissed: 1 }])["2P%"],
    null,
  );
});

test("points use the best available source for each line before aggregation", () => {
  const attempts = { twosAttempts: 4, threesAttempts: 0, freeThrowsAttempts: 0 };
  const derived = { ...attempts, twosMade: 2, threesMade: 0, freeThrowsMade: 0 };
  const entered = { ...attempts, points: 6 };
  assert.equal(boxFigures([derived, entered]).PTS, 10);
  assert.equal(boxFigures([{ ...derived, points: 99 }, entered])["TS%"], "62.5%");
  assert.equal(boxFigures([derived, { points: 0 }]).PTS, 4);
  assert.equal(boxFigures([derived, {}]).PTS, null);
  assert.equal(boxFigures([{ ...derived, twosMade: Number.MAX_SAFE_INTEGER, points: 0 }]).PTS, null);
});
