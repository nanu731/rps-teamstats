import { boxFigures } from "./box-score.ts";
import type { Player } from "./domain.ts";
import { publishedBoxRows, type Results } from "./results.ts";

export const trendStats = [
  ["Points", "PTS"], ["Rebounds", "REB"], ["Assists", "AST"],
  ["Steals", "STL"], ["Blocks", "BLK"], ["Turnovers", "TOV"],
  ["Field goals made", "FG", 0], ["Field goals attempted", "FG", 1], ["Field goal %", "FG%"],
  ["Two-pointers made", "2PT", 0], ["Two-pointers attempted", "2PT", 1], ["Two-point %", "2P%"],
  ["Three-pointers made", "3PT", 0], ["Three-pointers attempted", "3PT", 1], ["Three-point %", "3P%"],
  ["Free throws made", "FT", 0], ["Free throws attempted", "FT", 1], ["Free throw %", "FT%"],
  ["Effective field goal %", "eFG%"], ["True shooting %", "TS%"],
  ["Offensive rebounds", "OREB"], ["Defensive rebounds", "DREB"],
  ["Fouls", "PF"], ["Charges drawn", "CHG"],
] as const;

export function trendGames(data: Results, roster: Player[], player?: string) {
  return [...data.games].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).map(game => {
    const rows = publishedBoxRows({
      games: [game],
      versions: data.versions.filter(v => v.game_id === game.id),
      charts: data.charts.filter(c => c.game_id === game.id),
    }, roster, player).rows;
    return { ...game, figures: boxFigures(rows.flatMap(r => r.lines)), dnp: !!player && rows.some(r => r.didNotPlay) };
  });
}

export function trendValue(figures: ReturnType<typeof boxFigures>, stat: typeof trendStats[number]) {
  const raw = figures[stat[1]];
  if (raw === null || typeof raw === "number") return raw;
  const value = Number(stat.length === 3 ? raw.split("/")[stat[2]] : raw.replace("%", ""));
  return Number.isFinite(value) ? value : null;
}
