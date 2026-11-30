import assert from "node:assert/strict";
import test from "node:test";
import { completedActivity, spotShootingDrill, type Observation } from "./domain.ts";
import { practiceActivities } from "./practice-report.ts";

const firstDrill = "10000000-0000-4000-8000-000000000001";
const secondDrill = "10000000-0000-4000-8000-000000000002";
const plan = [firstDrill, secondDrill].map(id => ({
  id, name: spotShootingDrill.name, minutes: "", instructions: "", template: spotShootingDrill,
}));
function activity(id: string, note: string, minute: number): Observation {
  return { id, note, template: completedActivity, at: new Date(minute * 60000).toISOString(),
    playerID: null, values: {} };
}
function phase(id: string, drill: string, minute: number, count: string, supersedes?: string): Observation {
  return { ...activity(id, "Hoop 1 / Drill " + drill + " / 12", minute),
    template: { ...completedActivity, id: "92b0e320-f0e6-44c9-bd56-f9b5e27daa02" },
    values: { count }, supersedes };
}

test("a lineup alone cannot appear as a performed drill; each recorded occurrence keeps its place", () => {
  const setup = phase("setup", firstDrill, 1, "1");
  const warmup = activity("warmup", "Warm-up", 5);
  const observed = { ...phase("shot", secondDrill, 10, "1"), template: spotShootingDrill };
  const zeroAttemptFinish = phase("finish", firstDrill, 15, "5", setup.id);
  const scrimmage = activity("scrimmage", "Scrimmage", 20);
  const observations = [setup, warmup, scrimmage, observed, zeroAttemptFinish];
  assert.deepEqual(practiceActivities({ plan, observations: [setup] }, [setup], new Set()).actual, []);
  const { actual } = practiceActivities({ plan, observations }, [observed, zeroAttemptFinish], new Set([observed.id]));
  assert.deepEqual(actual.map(item => item.key), ["warmup", secondDrill, firstDrill, "scrimmage"]);
});

test("a shooting activity logged as done and later saved by a hoop stays one activity", () => {
  const done = activity(firstDrill, spotShootingDrill.name, 10);
  const shot = { ...phase("shot", firstDrill, 8, "1"), template: spotShootingDrill };
  const observations = [done, shot];
  const { actual } = practiceActivities({ plan, observations }, [shot], new Set([shot.id]));
  assert.equal(actual.length, 1);
  assert.equal(actual[0].at, shot.at);
  assert.equal(actual[0].done?.id, firstDrill);
  assert.equal(actual[0].run?.scope, firstDrill);
});

test("activity corrections keep order and undo can be restored for the same planned row", () => {
  const done = activity("a", "Stretch", 1);
  const renamed = { ...activity("b", "Stretching", 2), supersedes: "a" };
  const secondary = activity("c", "Stretch", 3);
  const undo = { ...renamed, id: "d", withdrawn: true, supersedes: "b" };
  const observed = [done, renamed, secondary, undo];
  const summary = (observations: Observation[]) => practiceActivities({ plan, observations }, [], new Set());
  assert.deepEqual(summary(observed).actual.map(row => row.key), ["c"]);
  assert.equal(summary(observed).lastLog.get("a")?.id, "d");
  const restored = { ...renamed, id: "e", supersedes: "d" };
  const after = summary([...observed, restored]);
  assert.deepEqual(after.actual.map(row => [row.key, row.name]), [["a", "Stretching"], ["c", "Stretch"]]);
  assert.equal(after.actual[0].at, done.at);
});
