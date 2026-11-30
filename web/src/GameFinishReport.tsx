import { useState } from "react";
import { boxFigures } from "./box-score.ts";
import { CourtDiagram } from "./Capture.tsx";
import { GameBoxScore } from "./GameBoxScore.tsx";
import { mergeGameFinish, type GameFinishInput } from "./game-finish.ts";
import { Scroller } from "./ui.tsx";

export function GameFinishReport(input: GameFinishInput) {
  const [team, setTeam] = useState<"ours" | "opponent">("ours");
  const { rows, totals, opponent, discrepancies } = mergeGameFinish(input);
  if (!input.boxFinished && !input.chartFinished)
    return <p>No finished game stats yet.</p>;
  const both = input.boxFinished && input.chartFinished;
  const shots = input.chartFinished
    ? input.events.filter(
        (e) => e.team === team && e.kind === "shot" && e.made != null,
      )
    : [];
  const unknown = rows.filter((row) => row.participation === "unknown");
  const rawBox = input.boxFinished
    ? input.boxRecords.map((record) => {
        const id = record.playerID!.toLowerCase();
        const player = rows.find((row) => row.id === id)!;
        return {
          id,
          name: player.name,
          number: player.number,
          lines: [record.values ?? {}],
        };
      })
    : [];
  return (
    <section aria-label="Coach game report">
      <h3>{both ? "Finished game report" : "Partial game report"}</h3>
      <p>
        {both
          ? "The shot chart supplies shooting and points. Other stats come from the box score."
          : input.boxFinished
            ? "Box score finished. Waiting for the shot chart."
            : "Shot chart finished. Waiting for the box score."}
      </p>
      {opponent && (
        <p>
          Our team {totals.PTS ?? "–"} · Opponent{" "}
          {boxFigures([opponent]).PTS ?? "–"}
        </p>
      )}
      <GameBoxScore rows={rows} totals={totals} showHeading={false} />
      {unknown.length > 0 && (
        <p>
          Participation unconfirmed for{" "}
          {unknown.map((row) => row.name).join(", ")}.
        </p>
      )}
      {both && (
        <>
          <h4>Shooting comparison</h4>
          {discrepancies.length ? (
            <Scroller label="Shooting differences">
              <table>
                <thead>
                  <tr>
                    {[
                      "Player or team",
                      "Statistic",
                      "Box score",
                      "Shot chart",
                    ].map((label) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {discrepancies.map((d) => (
                    <tr key={d.id + d.field}>
                      <th scope="row">{d.name}</th>
                      <td>{d.label}</td>
                      <td>{d.box ?? "Unrecorded"}</td>
                      <td>{d.chart}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Scroller>
          ) : (
            <p>No differences in comparable shooting entries.</p>
          )}
        </>
      )}
      {both && (
        <details>
          <summary>Box score as recorded</summary>
          <GameBoxScore rows={rawBox} showHeading={false} />
        </details>
      )}
      {input.chartFinished && (
        <section aria-label="Finished shot chart">
          <h4>Shot chart</h4>
          <div className="segmented" role="group" aria-label="Team on court">
            <button
              type="button"
              aria-pressed={team === "ours"}
              onClick={() => setTeam("ours")}
            >
              Our team
            </button>
            <button
              type="button"
              aria-pressed={team === "opponent"}
              onClick={() => setTeam("opponent")}
            >
              Opponent
            </button>
          </div>
          <figure className="published-court">
            <figcaption aria-live="polite">
              {shots.filter((e) => e.made).length} of {shots.length} field goals
              made · ○ Make · × Miss
            </figcaption>
            <CourtDiagram events={shots} team={team} />
          </figure>
          <details>
            <summary>Recorded attempts</summary>
            <ol>
              {input.events
                .filter(
                  (e) =>
                    e.team === team && e.kind !== "event" && e.made != null,
                )
                .map((e) => (
                  <li key={e.id}>
                    {team === "opponent"
                      ? "Opponent"
                      : (rows.find(
                          (row) => row.id === e.playerID?.toLowerCase(),
                        )?.name ?? "Recorded player")}
                    {" · "}
                    {e.value === 1 ? "Free throw" : e.value + "-pointer"} ·{" "}
                    {e.made ? "Make" : "Miss"}
                  </li>
                ))}
            </ol>
          </details>
        </section>
      )}
    </section>
  );
}
