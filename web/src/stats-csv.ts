import { boxFigures, type StatLine } from "./box-score.ts";
import { withPra } from "./stat-ranking.ts";
import type { Player } from "./domain.ts";
import { finishedStatResults, publishedBoxRows, summarizeResults, type Results } from "./results.ts";
import { csvReport } from "./team-tools.ts";

export type StatsExport = { results: Results; roster: Player[]; player_id: string | null };
const metrics = Object.keys(boxFigures([])) as (keyof ReturnType<typeof boxFigures>)[];
// A rectangular CSV distinguishes game rows from totals and keeps unavailable values blank.
// The same source-selection/finish logic drives the displayed scorebook and this export.
export function statsCsv(payload: StatsExport, scope: string) {
  if (!payload || !Array.isArray(payload.roster) || !payload.results ||
      !(payload.player_id === null || typeof payload.player_id === "string"))
    throw Error("The export could not be verified. Reload and try again.");
  const results = finishedStatResults(payload.results);
  summarizeResults(results); // Reject duplicate/unrelated accepted datasets before adding totals.
  const selectedPlayer = payload.player_id ?? undefined;
  const rows: (string | number | null | undefined)[][] = [[
    "Row type", "Scope", "Game ID", "Date", "Opponent", "Player ID", "Player", "Jersey",
    "Participation", "Games played", "Result state", "Shooting source", "Box version IDs", "Chart snapshot IDs",
    "2PT made", "2PT attempted", "3PT made", "3PT attempted", "FT made", "FT attempted", "PRA", ...metrics,
  ]];
  const append = (prefix: (string | number | null | undefined)[], lines: StatLine[]) => {
    const figures = withPra(boxFigures(lines));
    rows.push([...prefix, figures["2PM"], figures["2PA"], figures["3PM"], figures["3PA"], figures.FTM, figures.FTA, figures.PRA, ...metrics.map(k => figures[k])]);
  };
  for (const game of results.games) {
    const single = { games: [game], versions: results.versions.filter(v => v.game_id === game.id),
      charts: results.charts.filter(c => c.game_id === game.id) };
    const box = publishedBoxRows(single, payload.roster, selectedPlayer);
    const versions = game.finish_report?.started ? game.finish_report.box?.version_id ?? ""
      : single.versions.filter(v => v.dataset_type === "box_scores").map(v => v.id).join(" | ");
    const snapshots = single.charts.map(c => c.snapshot_id).join(" | ");
    const source = game.finish_report?.started ? game.finish_report.chart ? "Finished chart" : "Finished box score"
      : box.chartGames.length ? "Linked chart; coverage unverified" : "Published box score; coverage unverified";
    for (const player of box.rows) append([
      "game_player", scope, game.id, game.date, game.opponent, player.id, player.name, player.number,
      player.didNotPlay ? "DNP" : player.gamesPlayed ? "Played" : "Unknown", player.gamesPlayed,
      game.finish_report ? game.finish_report.status + "; attempt coverage unverified" : "Published; coverage unverified", source, versions, snapshots,
    ], player.lines);
    if (!box.rows.length) rows.push(["game_no_stats", scope, game.id, game.date, game.opponent,
      selectedPlayer, "", "", "Unknown", "", "No published player stats", "", versions, snapshots,
      ...Array(7 + metrics.length).fill(null)]);
  }
  const totals = publishedBoxRows(results, payload.roster, selectedPlayer).rows;
  for (const player of totals) append([
    "player_total", scope, "", "", "", player.id, player.name, player.number, "", player.gamesPlayed,
    "Totals; blanks unavailable", "See game rows", "", "",
  ], player.lines);
  if (!selectedPlayer && totals.length) append([
    "team_total", scope, "", "", "", "", "Team", "", "", "",
    "Totals; blanks unavailable", "See game rows", "", "",
  ], totals.flatMap(player => player.lines));
  return csvReport(rows);
}
