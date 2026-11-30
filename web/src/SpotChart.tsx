import { useState } from "react";
import { Scroller } from "./ui.tsx";

export function shootingPercent(made: number, attempts: number) {
  return attempts ? Math.round(1000 * made / attempts) / 10 + "%" : "—";
}

const zones = [
  { spot: "Left short corner", x: 172, y: 72 },
  { spot: "Left elbow", x: 227, y: 202 },
  { spot: "Top of the key", x: 320, y: 362 },
  { spot: "Right elbow", x: 413, y: 202 },
  { spot: "Right short corner", x: 468, y: 72 },
  { spot: "Left corner three", x: 53, y: 72 },
  { spot: "Left elbow three", x: 102, y: 293 },
  { spot: "Top of key three", x: 320, y: 372 },
  { spot: "Right elbow three", x: 538, y: 293 },
  { spot: "Right corner three", x: 587, y: 72 },
];
export function orderedShootingLocations(spots: readonly string[]) {
  return zones.filter((zone) => spots.includes(zone.spot)).sort((a, b) => a.x - b.x).map((zone) => zone.spot);
}

// Nineteen equal-size slots fit within each ring. Additional attempts get another sheet.
const slots = [{ x: 0, y: 0 }];
for (const radius of [18, 36]) {
  const count = radius === 18 ? 6 : 12;
  for (let i = 0; i < count; i++) {
    const angle = (2 * Math.PI * i) / count;
    slots.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
  }
}

function CourtLines() {
  return (
    <g fill="none" stroke="var(--court-line)" strokeWidth="2.5">
      <rect x="7" y="7" width="626" height="414" rx="2" />
      <path d="M227 7v195h186V7 M227 202a93 93 0 0 0 186 0 M102 7v107a218 218 0 0 0 436 0V7 M297 30h46" />
      <circle cx="320" cy="43" r="12" />
    </g>
  );
}

export function SpotLocationCourt({
  spot,
  spots,
}: {
  spot: string;
  spots: readonly string[];
}) {
  return (
    <svg
      viewBox="0 0 640 428"
      className="spot-location-court"
      aria-hidden="true"
    >
      <CourtLines />
      {zones
        .filter((z) => spots.includes(z.spot))
        .map((z) => (
          <circle
            key={z.spot}
            cx={z.x}
            cy={z.y}
            r={z.spot === spot ? 18 : 14}
            stroke="currentColor"
            strokeWidth="5"
            strokeDasharray={z.spot === spot ? undefined : "6 4"}
            fill={z.spot === spot ? "currentColor" : "none"}
          />
        ))}
    </svg>
  );
}

export function SpotChart({
  name,
  shots,
  locations,
}: {
  name: string;
  locations: string[];
  shots: { spot: string; make: boolean; estimated?: boolean }[];
}) {
  const [sheet, setSheet] = useState(0);
  const compact = locations.length > 5;
  const results = zones.filter((zone) => locations.includes(zone.spot)).map((zone) => ({
    ...zone,
    attempts: shots.filter((s) => s.spot === zone.spot),
  }));
  const sheets = Math.max(
    1,
    ...results.map((z) => Math.ceil(z.attempts.length / slots.length)),
  );
  const current = Math.min(sheet, sheets - 1);
  return (
    <section className="spot-chart" aria-label={name + " shot chart"}>
      <h3>{name} · Shot chart</h3>
      <p>
        <strong>O</strong> Make　<strong>X</strong> Miss
      </p>
      <p className="muted">
        Each mark is one attempt at the named spot. Positions inside a circle
        are spaced for readability.
      </p>
      <Scroller label={name + " shot chart court"}>
        <svg
          viewBox="0 0 640 428"
          role="img"
          aria-label={
            name +
            "’s attempts by shooting spot. Totals by location follow the court."
          }
          style={{
            display: "block",
            width: "100%",
            minWidth: 540,
            maxWidth: 950,
            background: "var(--court)",
            borderRadius: 6,
          }}
        >
          <CourtLines />
          {results.map(({ spot, x, y, attempts }) => (
            <g key={spot} transform={`translate(${x} ${y})`}>
              <circle
                r={compact ? 34 : 48}
                fill="var(--surface)"
                stroke="var(--muted)"
                strokeWidth="1.8"
              />
              {attempts
                .slice(current * slots.length, (current + 1) * slots.length)
                .map((s, i) => (
                  <g
                    key={i}
                    transform={`scale(${compact ? 0.7 : 1}) translate(${slots[i].x} ${slots[i].y})`}
                    stroke={s.make ? "var(--accent)" : "var(--text)"}
                    strokeWidth="2.8"
                    fill="none"
                  >
                    {s.make ? (
                      <circle r="5.3" />
                    ) : (
                      <path d="m-5 -5 10 10 m0 -10 -10 10" />
                    )}
                  </g>
                ))}
              <text
                y={spot === "Top of the key" || spot === "Top of key three" ? (compact ? -42 : -56) : (compact ? 51 : 69)}
                textAnchor="middle"
                fill="var(--text)"
                fontSize={compact ? 14 : 16}
                fontWeight="650"
              >
                {spot.includes("corner") ? (spot.includes("short") ? "Short corner" : "Corner three") : spot}
                {spot.includes("corner") && <tspan x="0" dy="1.15em" fontSize="12">{spot.includes("short") ? "2 PT" : "3 PT"}</tspan>}
              </text>
            </g>
          ))}
        </svg>
      </Scroller>
      {sheets > 1 && (
        <div className="actions">
          <button
            type="button"
            disabled={current === 0}
            onClick={() => setSheet(current - 1)}
          >
            Previous marks
          </button>
          <span role="status">
            Sheet {current + 1} of {sheets}
          </span>
          <button
            type="button"
            disabled={current === sheets - 1}
            onClick={() => setSheet(current + 1)}
          >
            More marks
          </button>
        </div>
      )}
      {shots.some((s) => s.estimated) && (
        <p>Estimated locations are included in the totals below.</p>
      )}
      <Scroller label="Shot totals">
        <table aria-label="All attempts by shooting spot">
          <thead>
            <tr>
              <th>Spot</th>
              <th>Made / attempted</th>
              <th>Shooting %</th>
            </tr>
          </thead>
          <tbody>
            {results.map((z) => {
              const makes = z.attempts.filter((s) => s.make).length;
              return (
                <tr key={z.spot}>
                  <th scope="row">
                    {z.spot}
                    {z.attempts.some((s) => s.estimated) && (
                      <small>
                        {z.attempts.filter((s) => s.estimated).length} estimated
                      </small>
                    )}
                  </th>
                  <td>{makes}/{z.attempts.length}</td>
                  <td>{shootingPercent(makes, z.attempts.length)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Scroller>
    </section>
  );
}
