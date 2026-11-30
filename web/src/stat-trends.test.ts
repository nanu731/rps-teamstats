import assert from "node:assert/strict";
import test from "node:test";
import { trendGames, trendStats, trendValue } from "./stat-trends.ts";
import type { Results } from "./results.ts";

test("trends preserve chronological DNP, played zero, unknown and team shooting denominators", () => {
  const data: Results = {
    games: ["c","a","b"].map((id) => ({id, opponent:id, date:id})),
    versions: [
      {id:"v1",game_id:"a",dataset_type:"box_scores",records:[{playerID:"p",values:{}}]},
      {id:"v2",game_id:"b",dataset_type:"box_scores",records:[{playerID:"p",values:{points:0,twosMade:0,twosAttempts:1}}, {playerID:"q",values:{points:2,twosMade:1,twosAttempts:1}}]},
    ], charts:[],
  };
  const player = trendGames(data, [], "p");
  assert.deepEqual(player.map(g => [g.id, g.dnp, trendValue(g.figures, trendStats[0])]), [["a",true,null],["b",false,0],["c",false,null]]);
  const team = trendGames(data, [])[1].figures;
  assert.equal(trendValue(team, trendStats.find(x => x[1] === "2P%")!), 50);
  assert.equal(trendValue(team, trendStats.find(x => x[0] === "Two-pointers attempted")!), 2);
  assert.equal(trendStats.at(-1)?.[0], "Charges drawn");
});
