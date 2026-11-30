import { boxFigures, type StatLine } from "./box-score.ts";

export const averageMetrics = ["PTS", "REB", "AST", "PRA", "STL", "BLK", "TOV", "OREB", "DREB", "PF", "CHG"] as const;

export const shotCounts = {
  FG: ["FGM", "FGA"], "2PT": ["2PM", "2PA"], "3PT": ["3PM", "3PA"], FT: ["FTM", "FTA"],
} as const;
export const shootingColumns = ["FG", "FG%", "2PT", "2P%", "3PT", "3P%", "FT", "FT%", "eFG%", "TS%"] as const;
export const shootingAverages = ["FGM", "FGA", "FG%", "2PM", "2PA", "2P%", "3PM", "3PA", "3P%", "FTM", "FTA", "FT%", "eFG%", "TS%"] as const;
type ShotCount = typeof shotCounts[keyof typeof shotCounts][number];

export function withPra(figures: ReturnType<typeof boxFigures>) {
  const { PTS, REB, AST } = figures;
  const pra = PTS == null || REB == null || AST == null ? null : PTS + REB + AST;
  const counts = {} as Record<ShotCount, number | null>;
  for (const [pair, [made, attempted]] of Object.entries(shotCounts)) {
    const parts = figures[pair as keyof typeof shotCounts]?.split("/") ?? [];
    counts[made] = Number.isFinite(Number(parts[0])) ? Number(parts[0]) : null;
    counts[attempted] = Number.isFinite(Number(parts[1])) ? Number(parts[1]) : null;
  }
  return { ...figures, ...counts, PRA: Number.isSafeInteger(pra) ? pra : null };
}

export function playerAverages(lines: StatLine[]) {
  const figures = lines.map(line => withPra(boxFigures([line])));
  const totals = boxFigures(lines);
  const metrics = [...averageMetrics, ...shootingAverages];
  return Object.fromEntries(metrics.map(metric => {
    // A shooting percentage is weighted over attempts, including for the per-game view.
    if (metric.endsWith("%")) {
      const percentage = totals[metric as "FG%"];
      return [metric, { value: percentage == null ? null : parseFloat(percentage), count: lines.length }];
    }
    const values = figures.flatMap(line => typeof line[metric] === "number" ? [line[metric]] : []);
    return [metric, {
      value: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      count: values.length,
    }];
  })) as Record<typeof metrics[number], { value: number | null; count: number }>;
}

export type Sort = { key: string; ascending: boolean };
export const defaultRanking: Sort = { key: "PRA", ascending: false };

export function nextRanking(sort: Sort, key: string): Sort {
  return { key, ascending: sort.key === key ? !sort.ascending : key === "Player" };
}

export function rankedRows<R extends { id: string; name: string; didNotPlay?: boolean }>(
  rows: R[], sort: Sort, metric: (row: R) => string | number | null,
) {
  const value = (row: R) => Number.parseFloat(String(metric(row)));
  return [...rows].sort((a, b) => {
    const byName = a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    if (!!a.didNotPlay !== !!b.didNotPlay) return a.didNotPlay ? 1 : -1;
    if (sort.key === "Player") return sort.ascending ? byName : -byName;
    const left = value(a), right = value(b);
    if (Number.isNaN(left) !== Number.isNaN(right)) return Number.isNaN(left) ? 1 : -1;
    return (sort.ascending ? left - right : right - left) || byName;
  });
}
