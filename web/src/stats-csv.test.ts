import test from "node:test";
import assert from "node:assert/strict";
import { statsCsv, type StatsExport } from "./stats-csv.ts";

const fixture = (): StatsExport => ({
  player_id: null,
  roster: [{ id: "p1", name: '=TEST "Player",\nOne', number: "1", version: 1 }, { id: "p2", name: "TEST DNP", number: "2", version: 1 }],
  results: {
    games: [{ id: "g1", date: "2037-01-01", opponent: "=TEST opponent" }, { id: "g2", date: "2037-01-02", opponent: "TEST B" }],
    versions: [
      { id: "v1", game_id: "g1", dataset_type: "box_scores", records: [
        { playerID: "p1", values: { twosMade: 1, twosMissed: 1, threesMade: 0, threesMissed: 0, freeThrowsMade: 0, freeThrowsMissed: 0, assists: 0, steals: null } },
        { playerID: "p2", values: {} },
      ] },
      { id: "v2", game_id: "g2", dataset_type: "box_scores", records: [
        { playerID: "p1", values: { twosMade: 1, twosMissed: 7, threesMade: 0, threesMissed: 0, freeThrowsMade: 0, freeThrowsMissed: 0, assists: 2 } },
      ] },
    ], charts: [],
  },
});
// Parse CSV records including quoted newlines, so the tests inspect spreadsheet cells.
function table(csv: string) {
  const rows: string[][] = []; let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (c === '"') { if (quoted && csv[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && c === ",") { row.push(cell); cell = ""; }
    else if (!quoted && c === "\r" && csv[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else cell += c;
  }
  const headers = rows.shift()!;
  assert.ok(rows.every(r => r.length === headers.length), "CSV is rectangular");
  return rows.map(r => Object.fromEntries(headers.map((h, i) => [h, r[i]])));
}
test("season CSV keeps game rows, DNP, zero, missing, weighted totals and source IDs", () => {
  const rows = table(statsCsv(fixture(), "season:s1"));
  const game = rows.find(r => r["Row type"] === "game_player" && r["Player ID"] === "p1")!;
  assert.equal(game.AST, "0"); assert.equal(game.STL, "");
  assert.equal(game["Box version IDs"], "v1");
  assert.match(game["Result state"], /coverage unverified/);
  const dnp = rows.find(r => r.Participation === "DNP")!;
  assert.equal(dnp["Games played"], "0"); assert.equal(dnp.PTS, "");
  const total = rows.find(r => r["Row type"] === "player_total" && r["Player ID"] === "p1")!;
  assert.equal(total["2P%"], "20.0%"); assert.equal(total["2PT made"], "2"); assert.equal(total["2PT attempted"], "10");
  assert.equal(total["Games played"], "2"); assert.equal(total.PTS, "4");
  assert.equal(rows.filter(r => r["Row type"] === "team_total").length, 1);
});
test("player CSV excludes other players and team totals; escapes formulas and quoted content", () => {
  const data = fixture(); data.player_id = "p1";
  const rows = table(statsCsv(data, "all"));
  assert.ok(rows.every(r => r["Player ID"] === "p1"));
  assert.equal(rows[0].Player, '\'=TEST "Player",\nOne');
  assert.equal(rows[0].Opponent, "'=TEST opponent");
});
test("game CSV selects chart shooting only once and retains partial status", () => {
  const data = fixture(); data.results.games = [data.results.games[0]];
  data.results.versions = [data.results.versions[0]];
  data.results.versions[0].records[0].values = { assists: 2 };
  data.results.charts = [{ id: "chart", snapshot_id: "snap", game_id: "g1", title: "TEST chart", box_shooting: true,
    players: data.roster, events: [{ id: "shot", kind: "shot", team: "ours", playerID: "p1", made: true, value: 3, x: .5, y: .5,
      label: "", note: "", period: "Quarter 1", clock: null, at: "2037-01-01T12:00:00Z" }] }];
  const rows = table(statsCsv(data, "game:g1"));
  const player = rows.find(r => r["Row type"] === "game_player" && r["Player ID"] === "p1")!;
  assert.equal(player.PTS, "3"); assert.equal(player.AST, "2");
  assert.equal(player["Chart snapshot IDs"], "snap"); assert.match(player["Shooting source"], /Linked chart/);
  data.results.games[0].finish_report = { started: true, status: "partial", game_roster: data.roster,
    participation: { p1: "played" }, box: null, chart: { ...data.results.charts[0], actor_name: "TEST recorder",
      actor_id: "test-actor", confirmed_at: "2037-01-01T12:00:00Z" } };
  const finished = table(statsCsv(data, "game:g1")).find(r => r["Row type"] === "game_player" && r["Player ID"] === "p1")!;
  assert.equal(finished.PTS, "3"); assert.equal(finished.AST, "");
  assert.equal(finished["Box version IDs"], ""); assert.match(finished["Result state"], /partial.*coverage unverified/);
  assert.equal(data.results.versions[0].records[0].values.assists, 2, "independent original remains unchanged");
});
test("missing games stay visible and duplicate accepted datasets fail closed", () => {
  const data = fixture(); data.results.versions = [];
  assert.equal(table(statsCsv(data, "all")).filter(r => r["Row type"] === "game_no_stats").length, 2);
  const duplicate = fixture(); duplicate.results.versions.push(duplicate.results.versions[0]);
  assert.throws(() => statsCsv(duplicate, "all"), /duplicate/);
});
