import assert from "node:assert/strict";
import { test } from "node:test";
import { spotShootingDrill, longShootingDrill } from "./domain.ts";
import { isShootingFinished, parseShootingHoop, shootingFormats, shootingHoop, shootingOccurrence, shootingPlanName } from "./practice-shooting.ts";

test("planned shooting identity is the drill row and never replaces legacy keys", () => {
  const id = "70e67501-71e7-4499-a383-299e66f8b0cd";
  const drill = shootingOccurrence({ id, template: longShootingDrill });
  const repeated = { ...drill!, id: "c62dbb7e-d4e4-46ba-8ccd-af8a27a10c71" };
  const first = shootingHoop("Hoop 1", 1, drill);
  assert.equal(parseShootingHoop(first + " · 7 · Left corner three")?.scope, id);
  assert.equal(parseShootingHoop(shootingHoop("Hoop 2", 1, drill))?.scope, id);
  assert.notEqual(parseShootingHoop(shootingHoop("Hoop 1", 1, repeated))?.scope, id);
  assert.equal(parseShootingHoop("Hoop 1 / Run 2 · 1 · Right elbow")?.scope, "run-2");
  assert.equal(isShootingFinished("Hoop 1 / Run 2", "5"), true);
  assert.equal(isShootingFinished(first, "5"), false);
  assert.equal(isShootingFinished(first, "8"), true);
  assert.equal(shootingPlanName({ id, template: spotShootingDrill, name: "Spot shooting" }), "12 minute shooting");
  assert.equal(shootingPlanName({ id, template: spotShootingDrill, name: "Team drill" }), "Team drill");
});

test("the long drill shares the original midrange rotations and starts each three-point pair on the right", () => {
  assert.deepEqual(shootingFormats[25].rotations.slice(0, 3), shootingFormats[12].rotations.slice(0, 3));
  assert.deepEqual(shootingFormats[12].rotations[3], ["Top of the key"]);
  assert.deepEqual(shootingFormats[25].rotations.slice(3), [
    ["Right corner three", "Right elbow three"],
    ["Right elbow three", "Top of key three"],
    ["Top of key three", "Left elbow three"],
    ["Left elbow three", "Left corner three"],
  ]);
  assert.deepEqual(shootingFormats[25].starts.slice(3), shootingFormats[25].rotations.slice(3).map((rotation) => rotation[0]));
});
