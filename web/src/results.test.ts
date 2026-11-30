import test from "node:test";
import assert from "node:assert/strict";
import {
  summarizeResults,
  publishedBoxRows,
  selectedCharts,
  summarizeEvents,
  type Results,
} from "./results.ts";
const fixture = (): Results => ({
  games: [
    { id: "g1", opponent: "TEST ONLY A", date: "2037-01-01" },
    { id: "g2", opponent: "TEST ONLY B", date: "2037-01-02" },
  ],
  versions: [
    {
      id: "accepted-correction",
      game_id: "g1",
      dataset_type: "box_scores",
      records: [
        {
          playerID: "p1",
          values: {
            points: 0,
            assists: null,
            offensiveRebounds: 2,
            defensiveRebounds: 3,
            twosMade: 1,
            twosMissed: 1,
          },
        },
      ],
    },
    {
      id: "accepted-second-game",
      game_id: "g2",
      dataset_type: "box_scores",
      records: [
        {
          playerID: "p1",
          values: {
            points: 4,
            assists: 0,
            offensiveRebounds: 1,
            defensiveRebounds: null,
            twosMade: 1,
            twosMissed: 7,
          },
        },
      ],
    },
  ],
  charts: [],
});
test("accepted game totals keep explicit zero, missing inputs, derived pairs and weighted percentages separate", () => {
  const result = summarizeResults(fixture(), "p1");
  assert.deepEqual(result.fields.points, {
    value: 4,
    known: 2,
    missing: 0,
    missingGames: 0,
  });
  assert.deepEqual(result.fields.assists, {
    value: 0,
    known: 1,
    missing: 1,
    missingGames: 1,
  });
  assert.deepEqual(result.fields.rebounds, {
    value: 5,
    known: 1,
    missing: 1,
    missingGames: 1,
  });
  assert.equal(result.shooting.twos.makes, 2);
  assert.equal(result.shooting.twos.attempts, 10);
  assert.equal(result.shooting.twos.percentage, 20);
  assert.equal(result.fields.paintTouches.value, null);
  assert.equal(result.fields.paintTouches.missingGames, 2);
});
test("unpublished games and absent players remain missing, duplicate datasets and overflow are unavailable", () => {
  const f = fixture();
  f.games.push({
    id: "unpublished",
    opponent: "TEST ONLY C",
    date: "2037-01-03",
  });
  assert.equal(summarizeResults(f).fields.points.missingGames, 1);
  assert.equal(summarizeResults(f, "other-player").fields.points.value, null);
  f.versions.push(f.versions[0]);
  assert.throws(() => summarizeResults(f), /duplicate/i);
  const big = fixture();
  big.versions[0].records[0].values!.points = Number.MAX_SAFE_INTEGER;
  assert.throws(() => summarizeResults(big), /large/i);
});
test("a paired zero remains entered even if another game has no box score", () => {
  const f = fixture();
  f.versions = [
    {
      ...f.versions[0],
      records: [{ playerID: "zero", values: { twosMade: 0, twosMissed: 0 } }],
    },
  ];
  const shooting = summarizeResults(f, "zero").shooting;
  assert.equal(shooting.twos.hasEntries, true);
  assert.equal(shooting.twos.attempts, 0);
  assert.equal(shooting.twos.percentage, null);
  assert.ok(shooting.twos.missing > 0);
  assert.equal(shooting.threes.hasEntries, false);
});
test("multiple accepted charts for a game require an explicit choice; they are never summed or silently picked", () => {
  const f = fixture();
  f.charts = [
    {
      id: "a",
      game_id: "g1",
      title: "TEST ONLY A",
      snapshot_id: "s1",
      players: [],
      events: [],
    },
    {
      id: "b",
      game_id: "g1",
      title: "TEST ONLY B",
      snapshot_id: "s2",
      players: [],
      events: [],
    },
  ];
  assert.equal(selectedCharts(f, {}).charts.length, 0);
  assert.deepEqual(selectedCharts(f, {}).ambiguous, ["g1"]);
  assert.equal(selectedCharts(f, { g1: "b" }).charts[0].id, "b");
  assert.equal(selectedCharts(f, { g1: "denied-or-stale" }).charts.length, 0);
});

test("possession totals preserve historical unanswered turnovers and missing team sheets", () => {
  const f = fixture();
  f.versions.push({
    id: "possession-current",
    game_id: "g1",
    dataset_type: "our_possessions",
    records: [
      { values: { paintTouches: 0, offensiveRebounds: null }, turnover: null },
    ],
  });
  const p = summarizeResults(f).possessions.ours;
  assert.equal(p.records, 1);
  assert.equal(p.missingGames, 1);
  assert.equal(p.fields.paintTouches.value, 0);
  assert.equal(p.fields.offensiveRebounds.value, null);
  assert.deepEqual(p.turnovers, { yes: 0, no: 0, unanswered: 1 });
});

test("Real Possessions uses only sheets with known offensive rebounds and answered turnovers", () => {
  const f = fixture();
  f.versions.push({
    id: "pos",
    game_id: "g1",
    dataset_type: "our_possessions",
    records: [{ values: { offensiveRebounds: 0 }, turnover: null }],
  });
  assert.equal(
    summarizeResults(f).possessions.ours.realPossessions.value,
    null,
  );
  f.versions[2].records[0].turnover = false;
  assert.equal(summarizeResults(f).possessions.ours.realPossessions.value, 1);
  assert.equal(
    summarizeResults(f).possessions.ours.realPossessions.missingGames,
    1,
  );
  f.versions[2].records[0].turnover = true;
  assert.equal(summarizeResults(f).possessions.ours.realPossessions.value, 0);
});

test("custom event totals retain rule versions, paired ratios and individual clock readings", () => {
  const template = {
    id: "test",
    version: 1,
    kind: "makes" as const,
    name: "TEST ONLY chances",
    definition: "Synthetic rule",
  };
  const event = {
    kind: "event",
    template,
    values: { made: "1", attempts: "2" },
    clock: 17,
  } as unknown as import("./domain.ts").Capture;
  const groups = summarizeEvents([
    event,
    { ...event, values: { made: "2", attempts: "8" }, clock: 3 },
    { ...event, values: { made: "", attempts: "4" } },
    { ...event, template: { ...template, version: 2 } },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].total, { made: 3, attempts: 10, missing: 1 });
  assert.deepEqual(
    groups[0].events.map((e) => e.clock),
    [17, 3, 17],
  );
  const timed = summarizeEvents([
    {
      ...event,
      template: { ...template, kind: "timed" },
      values: { count: "45" },
    },
  ]);
  assert.equal(timed[0].total, null);
});

test("linked chart shooting survives nonshooting publication and an official zero takes precedence", () => {
  const data = fixture();
  data.versions = [
    {
      ...data.versions[0],
      records: [
        { playerID: "p1", values: { assists: 2, offensiveRebounds: 0 } },
      ],
    },
  ];
  const player = {
    id: "p1",
    name: "TEST ONLY shooter",
    number: "0",
    version: 1,
  };
  const shot = {
    id: "shot",
    kind: "shot" as const,
    team: "ours" as const,
    playerID: "p1",
    x: 0.3,
    y: 0.4,
    value: 3 as const,
    made: true,
    label: "",
    note: "",
    at: "2037-01-01T00:00:00Z",
    period: "Q1",
    clock: 20,
  };
  data.charts = [
    {
      id: "old",
      game_id: "g1",
      title: "TEST ONLY historical",
      snapshot_id: "old-snapshot",
      players: [player],
      events: [shot],
    },
    {
      id: "live-linked",
      game_id: "g1",
      title: "TEST ONLY linked",
      snapshot_id: "accepted-snapshot",
      players: [player],
      box_shooting: true,
      events: [
        shot,
        { ...shot, id: "opponent", team: "opponent", playerID: null },
      ],
    },
  ];
  const combined = publishedBoxRows(data, [player]);
  assert.deepEqual(combined.chartGames, ["g1"]);
  assert.equal(combined.rows.length, 1);
  const [line] = combined.rows[0].lines;
  assert.equal(line.points, "3");
  assert.equal(line.assists, 2);
  assert.equal(line.offensiveRebounds, 0);
  assert.equal(line.defensiveRebounds, undefined);
  data.versions[0].records[0].values!.points = 0;
  const official = publishedBoxRows(data, [player]);
  assert.deepEqual(official.chartGames, []);
  assert.deepEqual(official.rows[0].lines, [
    { points: 0, assists: 2, offensiveRebounds: 0 },
  ]);
  data.versions = [];
  assert.equal(publishedBoxRows(data, []).rows[0].name, player.name);
  const renamed = publishedBoxRows(data, [{ ...player, name: "Current name", number: "24" }]).rows[0];
  assert.equal(renamed.name, "Current name");
  assert.equal(renamed.number, "24");
  assert.deepEqual(renamed.lines, publishedBoxRows(data, []).rows[0].lines);
  delete data.charts[1].box_shooting;
  assert.deepEqual(publishedBoxRows(data, []).rows, []);
});

test("historical DNPs come from saved blank lines and keep appearances and unknown stats distinct", () => {
  const data = fixture();
  data.games = data.games.slice(0, 1);
  data.versions = data.versions.slice(0, 1);
  data.versions[0].records = [
    { playerID: "bench", values: { assists: null } },
    { playerID: "played", values: { points: 0 } },
    { playerID: "charted", values: {} },
  ];
  const player = { id: "today", name: "TEST ONLY current player", version: 1, number: "" };
  data.charts = [{
    id: "chart", game_id: "g1", title: "TEST ONLY", snapshot_id: "accepted", players: [player],
    events: [{ id: "event", kind: "event", team: "ours", playerID: "CHARTED" } as import("./domain.ts").Capture],
  }];
  const report = publishedBoxRows(data, [player]);
  assert.deepEqual(report.rows.map(row => row.id), ["bench", "played", "charted"]);
  assert.equal(report.rows[0].didNotPlay, true);
  assert.deepEqual(report.rows[0].lines, []);
  assert.deepEqual(report.rows[1].lines, [{ points: 0 }]);
  assert.equal(report.rows[1].gamesPlayed, 1);
  assert.equal(report.rows[2].gamesPlayed, 1);
  assert.deepEqual(report.rows[2].lines, [{}]);
  assert.equal(summarizeResults(data, "bench").fields.assists.missingGames, 0);
  assert.equal(summarizeResults(data, "charted").fields.assists.missingGames, 1);
  assert.equal(summarizeResults(data, "today").fields.assists.missingGames, 1);
  assert.equal(summarizeResults(data).fields.points.missing, 1);
  assert.equal(summarizeResults(data, "bench").shooting.twos.missing, 0);
  const season = fixture();
  season.versions[1].records[0].values = {};
  const historical = publishedBoxRows(season, []).rows[0];
  assert.equal(historical.gamesPlayed, 1);
  assert.equal(historical.lines.length, 1);
  assert.equal(summarizeResults(season, "p1").fields.points.missingGames, 0);
  data.games[0].game_roster = [];
  const pending = publishedBoxRows(data, []).rows[0];
  assert.equal(pending.didNotPlay, false);
  assert.equal(pending.gamesPlayed, 0);
  assert.equal(summarizeResults(data, "bench").fields.assists.missingGames, 1);
});
