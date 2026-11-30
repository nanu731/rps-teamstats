import assert from "node:assert/strict";
import test from "node:test";
import {
  currentEvents,
  demoLedger,
  recordChange,
  undoChange,
  type Capture,
} from "./domain.ts";
import {
  canStartChartBox,
  chartShooting,
  withCourtShooting,
} from "./chart-box.ts";

test("one effective attempt supplies both views through correction, Undo and reload", () => {
  const s = demoLedger().sessions[1];
  const [a, b] = s.players.map((p) => p.id);
  s.manual.box[a] = { assists: "2" };
  assert.equal(canStartChartBox(s), true);
  const shot: Capture = {
    id: "shot",
    playerID: a,
    team: "ours",
    kind: "shot",
    value: 3,
    made: true,
    x: 0.5,
    y: 0.9,
    label: "",
    note: "",
    at: s.savedAt,
    period: "Quarter 1",
    clock: 180,
  };
  s.changes = recordChange([], shot);
  const projected = () =>
    withCourtShooting(
      s.manual,
      chartShooting(currentEvents(JSON.parse(JSON.stringify(s.changes)))),
    ).box;
  assert.deepEqual(
    [projected()[a].threesMade, projected()[a].points, projected()[a].assists],
    ["1", "3", "2"],
  );
  s.changes = recordChange(s.changes, {
    ...shot,
    playerID: b,
    value: 2,
    made: false,
  });
  assert.deepEqual(projected()[a], { assists: "2" });
  assert.equal(projected()[b].twosMissed, "1");
  s.changes = recordChange(s.changes, {
    ...shot,
    id: "ft",
    kind: "freeThrow",
    value: 1,
    x: null,
    y: null,
  });
  s.changes = recordChange(s.changes, {
    ...shot,
    id: "opp",
    team: "opponent",
    playerID: null,
  });
  assert.equal(projected()[a].points, "1");
  s.changes = undoChange(undoChange(undoChange(s.changes)));
  assert.equal(projected()[a].points, "3");
  s.changes = undoChange(s.changes);
  assert.deepEqual(projected(), { [a]: { assists: "2" } });
  assert.equal(canStartChartBox(s), false);
  s.changes = [];
  s.manual.box[a].points = "0";
  assert.equal(canStartChartBox(s), false);
});
