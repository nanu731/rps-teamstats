import test from "node:test";
import assert from "node:assert/strict";
import { mergeGameFinish, type GameFinishInput } from "./game-finish.ts";
import type { Capture } from "./domain.ts";

const attempt = (id: string, value: 1 | 2 | 3, made: boolean): Capture => ({
  id,
  value,
  made,
  kind: value === 1 ? "freeThrow" : "shot",
  team: "ours",
  playerID: "A",
  at: "",
  period: "",
  clock: 0,
  x: 0.4,
  y: 0.5,
  label: "",
  note: "",
});
function fixture(): GameFinishInput {
  return {
    players: ["a", "b", "c"].map((id) => ({
      id,
      name: id,
      number: "",
      version: 1,
    })),
    boxRecords: [
      {
        playerID: "A",
        values: {
          points: 6,
          twosMade: 3,
          twosMissed: 1,
          threesMade: 0,
          threesAttempts: 3,
          freeThrowsMade: 0,
          freeThrowsMissed: 0,
          assists: 2,
        },
      },
    ],
    events: [
      attempt("1", 3, true),
      attempt("2", 3, true),
      attempt("3", 1, false),
      { ...attempt("4", 2, true), team: "opponent", playerID: null },
    ],
    boxFinished: true,
    chartFinished: true,
    participation: { b: "dnp" },
  };
}
test("finished chart wins each shooting field even with matching points; independent evidence survives", () => {
  const input = fixture(),
    before = JSON.stringify(input);
  const report = mergeGameFinish(input);
  const [a, b, c] = report.rows;
  assert.equal(report.totals.PTS, 6);
  assert.equal(report.totals.FG, "2/2");
  assert.equal(report.opponent?.points, 2);
  assert.deepEqual(
    report.discrepancies.filter(d => d.id === "a").map((d) => [d.field, d.box, d.chart]),
    [
      ["twosMade", 3, 0],
      ["twosAttempts", 4, 0],
      ["threesMade", 0, 2],
      ["threesAttempts", 3, 2],
      ["freeThrowsAttempts", 0, 1],
    ],
  );
  assert.equal(a.lines[0].assists, 2);
  assert.equal(a.lines[0].threesAttempts, 2);
  assert.equal(b.didNotPlay, true);
  assert.equal(c.participation, "unknown");
  assert.deepEqual(c.lines, []);
  assert.equal(JSON.stringify(input), before);
  assert.ok(report.discrepancies.some(d => d.id === "opponent" && d.box === null && d.chart === 2));
  input.opponentBox = { points: 3 };
  assert.deepEqual(
    mergeGameFinish(input).discrepancies.find(
      (d) => d.id === "opponent" && d.field === "points",
    ),
    {
      id: "opponent",
      name: "Opponent",
      field: "points",
      label: "Points",
      box: 3,
      chart: 2,
    },
  );
});
test("reports expose only the finished source, and chart evidence confirms participation without inventing other stats", () => {
  const input = fixture();
  input.chartFinished = false;
  let report = mergeGameFinish(input);
  assert.equal(report.totals.FG, "3/7");
  assert.equal(report.opponent, null);
  assert.deepEqual(report.discrepancies, []);
  input.boxFinished = false;
  assert.deepEqual(mergeGameFinish(input).rows, []);
  input.chartFinished = true;
  input.opponentBox = { points: 400 };
  input.participation = { a: "dnp", b: "played" };
  report = mergeGameFinish(input);
  assert.deepEqual(report.discrepancies, []);
  assert.equal(report.totals.AST, null);
  assert.equal(report.rows[0].participation, "played");
  assert.equal(report.rows[1].lines[0].points, 0);
  assert.equal(report.rows[2].gamesPlayed, 0);
  assert.equal(report.opponent?.points, 2);
  input.events = [];
  assert.equal(mergeGameFinish(input).totals.PTS, 0);
});
test("unknown counts remain unavailable and every finished-chart shot is counted once", () => {
  const input = fixture();
  input.boxRecords = [
    { playerID: "a", values: { assists: 0 } },
    { playerID: "c", values: { points: 0 } },
  ];
  const report = mergeGameFinish(input);
  assert.equal(
    report.discrepancies.find((d) => d.field === "points")?.box,
    null,
  );
  assert.equal(report.rows[0].lines[0].assists, 0);
  assert.equal(report.rows[2].participation, "unknown");
  assert.deepEqual(report.rows[2].lines, []);
  input.events.push(input.events[0]);
  assert.throws(() => mergeGameFinish(input), /twice/);
});


test("a finished game has the same shooting and appearances in the coach report and season read", async () => {
  const { finishedStatResults, publishedBoxRows, summarizeResults } = await import("./results.ts");
  const input = fixture();
  const receipt = {actor_id:"staff", actor_name:"Staff", confirmed_at:"2037-01-01"};
  const chart = { ...receipt, id:"chart", title:"Game chart", snapshot_id:"snap", players:input.players, events:input.events };
  const game = {
    id:"g", opponent:"TEST ONLY opponent", date:"2037-01-01", game_roster:input.players,
    finish_report: {
      started:true, status:"final" as const,
      game_roster: input.players.map(p => ({...p, available:p.id !== "c"})),
      zero_decisions:{b:"played" as const}, participation:{a:"played" as const,b:"played" as const},
      box:{...receipt,version_id:"v",records:input.boxRecords}, chart,
    },
  };
  const results = finishedStatResults({games:[game],versions:[],charts:[{...chart,game_id:game.id}]});
  const rows = publishedBoxRows(results, input.players).rows;
  assert.deepEqual(rows.map(r => [r.id,r.gamesPlayed,r.didNotPlay]),[["a",1,false],["b",1,false],["c",0,true]]);
  assert.equal(rows[0].lines[0].threesMade,2);
  assert.equal(rows[0].lines[0].assists,2);
  assert.equal(rows[1].lines[0].assists,0);
  assert.equal(summarizeResults(results).shooting.threes.attempts,2);
});
