import { useMemo } from "react";
import { usePageValue } from "./PageMemory.tsx";
import type { Player } from "./domain.ts";
import type { Results } from "./results.ts";
import { trendGames, trendStats, trendValue } from "./stat-trends.ts";

export function StatTrends({ data, roster, player }: { data: Results; roster: Player[]; player?: string }) {
  const [index, setIndex] = usePageValue("trend-stat", 0, player ?? "team");
  const [selected, select] = usePageValue("trend-player", "", player ?? "team");
  const subject = player ?? selected;
  const games = useMemo(() => trendGames(data, roster, subject || undefined), [data, roster, subject]);
  if (!games.length) return null;
  const stat = trendStats[index];
  const values = games.map(game => trendValue(game.figures, stat));
  const known = values.filter((v): v is number => v !== null);
  const maximum = Math.max(1, ...known);
  const percentage = stat[1].endsWith("%");
  const points = values.map((value, i) => value === null ? null : {
    x: games.length === 1 ? 320 : 44 + (576 * i) / (games.length - 1),
    y: 128 - (108 * value) / maximum,
  });
  const path = points.map((point, i) => point ? (points[i - 1] ? "L" : "M") + point.x + "," + point.y : "").join(" ");
  return <section aria-label="Game trends">
    <h2>Game trends</h2>
    {!player && <label>Trends for<select value={selected} onChange={e => select(e.target.value)}>
      <option value="">Team</option>
      {roster.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>}
    <div className="actions">
      <button type="button" aria-label="Previous trend stat" disabled={index === 0} onClick={() => setIndex(index - 1)}>←</button>
      <label>Stat<select value={index} onChange={e => setIndex(Number(e.target.value))}>
        {trendStats.map(([name], i) => <option key={name} value={i}>{name}</option>)}
      </select></label>
      <button type="button" aria-label="Next trend stat" disabled={index === trendStats.length - 1} onClick={() => setIndex(index + 1)}>→</button>
    </div>
    {known.length ? <svg viewBox="0 0 640 164" width="100%" style={{maxWidth: 800}} role="img" aria-label={stat[0] + " by game. Exact values follow in Game values."}>
      <g fill="currentColor" fontSize="13">
        <text x="2" y="25">{maximum}{percentage ? "%" : ""}</text>
        <text x="2" y="132">0</text>
        <text x="44" y="157">{games[0].date}</text>
        {games.length > 1 && <text textAnchor="end" x="620" y="157">{games.at(-1)?.date}</text>}
      </g>
      <line x1="44" x2="620" y1="128" y2="128" stroke="currentColor" opacity=".35" />
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2" />
      {points.map((p, i) => p && <circle key={games[i].id} cx={p.x} cy={p.y} r="4" fill="currentColor"><title>{games[i].date} · {games[i].opponent} · {values[i]}{percentage ? "%" : ""}</title></circle>)}
    </svg> : <p>No recorded values for {stat[0].toLowerCase()} in these games.</p>}
    <details><summary>Game values</summary><ul>{games.map((g, i) => <li key={g.id}>
      {g.date} · {g.opponent} · {values[i] !== null ? String(values[i]) + (percentage ? "%" : "") : g.dnp ? "DNP" : "No entry"}
    </li>)}</ul></details>
  </section>;
}
