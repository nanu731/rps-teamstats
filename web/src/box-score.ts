export type StatLine = Record<string, string | number | null>;
export function boxFigures(lines: StatLine[]) {
  const sum = (...values: (number | null)[]) => {
    if (!values.length || values.some((v) => v === null)) return null;
    const n = values.reduce<number>((a, b) => a + (b ?? 0), 0);
    return Number.isSafeInteger(n) ? n : null;
  };
  const value = (line: StatLine, key: string) => {
    const raw = line[key];
    if (raw == null || !/^\d+$/.test(String(raw))) return null;
    return Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
  };
  const total = (field: string) =>
    sum(...lines.map((line) => value(line, field)));
  const attempts = (type: string) =>
    sum(
      ...lines.map((line) => {
        const made = value(line, type + "Made");
        if (line[type + "Attempts"] != null && line[type + "Attempts"] !== "") {
          const n = value(line, type + "Attempts");
          return n != null && n >= (made ?? 0) ? n : null;
        }
        return sum(made, value(line, type + "Missed"));
      }),
    );
  const two = total("twosMade"),
    three = total("threesMade"),
    ft = total("freeThrowsMade");
  const twoA = attempts("twos"),
    threeA = attempts("threes"),
    ftA = attempts("freeThrows"),
    fg = sum(two, three),
    fga = sum(twoA, threeA);
  const points = sum(...lines.map((line) => {
    const twos = value(line, "twosMade");
    const threes = value(line, "threesMade");
    const freeThrows = value(line, "freeThrowsMade");
    if (twos === null || threes === null || freeThrows === null) return value(line, "points");
    return sum(2 * twos, 3 * threes, freeThrows);
  }));
  const pct = (n: number | null, d: number | null) =>
    n == null || !d ? null : ((100 * n) / d).toFixed(1) + "%";
  const pair = (n: number | null, d: number | null) =>
    n == null && d == null ? null : (n ?? "–") + "/" + (d ?? "–");
  const oreb = total("offensiveRebounds"),
    dreb = total("defensiveRebounds");
  return {
    PTS: points,
    REB: sum(oreb, dreb),
    AST: total("assists"),
    STL: total("steals"),
    BLK: total("blocks"),
    TOV: total("turnovers"),
    OREB: oreb,
    DREB: dreb,
    PF: total("fouls"),
    CHG: total("chargesDrawn"),
    FG: pair(fg, fga),
    "FG%": pct(fg, fga),
    "2PT": pair(two, twoA),
    "2P%": pct(two, twoA),
    "3PT": pair(three, threeA),
    "3P%": pct(three, threeA),
    FT: pair(ft, ftA),
    "FT%": pct(ft, ftA),
    "eFG%": pct(fg == null || three == null ? null : fg + 0.5 * three, fga),
    "TS%": pct(
      points,
      fga == null || ftA == null ? null : 2 * (fga + 0.44 * ftA),
    ),
  };
}
