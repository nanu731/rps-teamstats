import assert from "node:assert/strict";
import { test } from "node:test";
import { rosterDuplicate } from "./roster-import.ts";

test("manual entry checks for duplicate names and distinguishes jersey zeroes", () => {
  assert.equal(rosterDuplicate({ first: "Sam", last: "Doe", number: "0" }, [{ display_name: "SAM DOE", number: "00" }]), true);
  assert.equal(rosterDuplicate({ first: "Ann", last: "Doe", number: "0" }, [{ display_name: "Sam Doe", number: "00" }]), false);
});
