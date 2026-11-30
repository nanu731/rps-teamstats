import { GameBoxScore } from "./GameBoxScore.tsx";
import { useState } from "react";
import type { Manual, Player, Values, Possession } from "./domain.ts";
import { POS_FIELDS, id, scoring, shown } from "./domain.ts";
import { Count, Empty, Notice, Scroller, Tabs } from "./ui.tsx";
import { BoxEntry } from "./BoxEntry.tsx";
export function ManualEntry({
  manual,
  players,
  onChange,
  only,
  disabledTeams = [],
  shared = false,
  courtShooting,
  onOpenChart,
}: {
  manual: Manual;
  players: Player[];
  onChange: (m: Manual) => void;
  only?: string;
  shared?: boolean;
  courtShooting?: Record<string, Values>;
  onOpenChart: () => void;
  disabledTeams?: ("ours" | "opponent")[];
}) {
  const [tab, setTab] = useState("Box scores");
  const sheets = [
    "Box scores",
    ...(manual.ours.length || manual.opponent.length ? ["Possessions"] : []),
    ...(Object.keys(manual.paint).length ? ["Paint touches"] : []),
  ];
  const active = only ?? (sheets.includes(tab) ? tab : "Box scores");
  const poss = (team: "ours" | "opponent", row: Possession) =>
    onChange({
      ...manual,
      [team]: manual[team].map((r) => (r.id === row.id ? row : r)),
    });
  return (
    <div className="manual">
      {!only && sheets.length > 1 && (
        <Tabs
          items={sheets}
          value={tab}
          onChange={setTab}
          label="After-game stat sheet"
        />
      )}
      {active === "Box scores" && (
        <>
          <p className="muted">
            {courtShooting
              ? "Shooting updates from the court. Record rebounds, assists and other stats here."
              : "Enter shooting here when recording without the court."}
          </p>
          <BoxEntry
            manual={manual}
            players={players}
            onChange={onChange}
            courtShooting={courtShooting}
            onOpenChart={onOpenChart}
            shared={shared}
          />
        </>
      )}
      {active === "Possessions" && (
        <>
          <Notice>
            Each side has its own nth possession. Rows do not imply
            chronological alignment. A possession ends when the opponent legally
            possesses the ball; offensive rebounds and free throws stay within
            it. Period-ending actions count; no-action holds do not.
          </Notice>
          <Scroller label="Independent possession sheets">
            <div className="paired">
              {(["ours", "opponent"] as const).map((team) => (
                <section key={team}>
                  <fieldset
                    disabled={disabledTeams.includes(team)}
                    className="entry-fields"
                  >
                    <h3>
                      {team === "ours" ? "Our team" : "Opponent"}{" "}
                      <span className="badge">
                        {manual[team].length} records entered
                      </span>
                    </h3>
                    {manual[team].map((row) => (
                      <fieldset className="possession" key={row.id}>
                        <legend>Possession {row.number}</legend>
                        <div className="field-grid">
                          {POS_FIELDS.map(([f, , label]) => (
                            <Count
                              key={f}
                              label={label}
                              value={row.values[f] ?? ""}
                              onChange={(v) =>
                                poss(team, {
                                  ...row,
                                  values: { ...row.values, [f]: v },
                                })
                              }
                            />
                          ))}
                        </div>
                        <label className="field">
                          Turnover
                          <select
                            value={
                              row.turnover === null
                                ? ""
                                : row.turnover
                                  ? "yes"
                                  : "no"
                            }
                            onChange={(e) =>
                              poss(team, {
                                ...row,
                                turnover:
                                  e.target.value === ""
                                    ? null
                                    : e.target.value === "yes",
                              })
                            }
                          >
                            <option value="">Not answered</option>
                            <option value="no">No</option>
                            <option value="yes">Yes</option>
                          </select>
                        </label>
                      </fieldset>
                    ))}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        onChange({
                          ...manual,
                          [team]: [
                            ...manual[team],
                            {
                              id: id(),
                              number: manual[team].length + 1,
                              values: {},
                              turnover: false,
                            },
                          ],
                        })
                      }
                    >
                      Add next {team === "ours" ? "our-team" : "opponent"}{" "}
                      possession
                    </button>
                    {manual[team].length === 0 && (
                      <p className="muted">
                        No records entered. The opposite sheet does not add
                        records here.
                      </p>
                    )}
                  </fieldset>
                </section>
              ))}
            </div>
          </Scroller>
        </>
      )}
      {active === "Paint touches" && (
        <>
          <h3>Player paint touches · game totals</h3>
          <p>
            A player intentionally establishes two feet in the paint with the
            ball. Enter each player’s total separately from possessions.
          </p>
          {players.length === 0 ? (
            <Empty title="No players included">
              {shared
                ? "No team players are available. Ask the team owner to check the team roster."
                : "Add players in Settings, then include them in this game."}
            </Empty>
          ) : (
            <div className="ledger-rows">
              {players.map((p) => (
                <div className="paint-row" key={p.id}>
                  <div>
                    <strong>{p.name}</strong>
                    <small>#{p.number}</small>
                  </div>
                  <Count
                    label={`${p.name} paint touches`}
                    value={manual.paint[p.id] ?? ""}
                    onChange={(v) =>
                      onChange({
                        ...manual,
                        paint: { ...manual.paint, [p.id]: v },
                      })
                    }
                  />
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
export function ManualSummary({
  manual,
  players,
  provenance = "Draft on this device · not reviewed",
}: {
  manual: Manual;
  players: Player[];
  provenance?: string;
}) {
  const hasBox = players.some(
    (p) => Object.keys(manual.box[p.id] ?? {}).length,
  );
  return (
    <>
      <p>{provenance}</p>
      {!hasBox &&
        !Object.keys(manual.paint).length &&
        !manual.ours.length &&
        !manual.opponent.length && <p>No box score entered yet.</p>}
      {hasBox && (
        <GameBoxScore
          rows={players.map((p) => ({ ...p, lines: [manual.box[p.id] ?? {}] }))}
        />
      )}
      {players.map((p) => {
        const check = scoring(manual.box[p.id] ?? {});
        return check.kind === "discrepancy" ? (
          <p key={p.id}>
            Check scoring · {p.name}: {check.detail}
          </p>
        ) : null;
      })}
      {Object.values(manual.paint).some((v) => v !== "") && (
        <section>
          <h3>Recorded paint touches</h3>
          {players.map((p) =>
            manual.paint[p.id] ? (
              <p key={p.id}>
                {p.name} · {manual.paint[p.id]}
              </p>
            ) : null,
          )}
        </section>
      )}
      {(["ours", "opponent"] as const)
        .filter((team) => manual[team].length > 0)
        .map((team) => (
          <section key={team}>
            <h3>
              {team === "ours" ? "Our team" : "Opponent"} —{" "}
              {manual[team].length} possession records entered
            </h3>
            <p className="muted">
              Entered records only, not a final possession count.
            </p>
            <Scroller
              label={`${team === "ours" ? "Our team" : "Opponent"} possession records`}
            >
              <table>
                <thead>
                  <tr>
                    <th>Record</th>
                    {POS_FIELDS.map(([f, , label]) => (
                      <th key={f}>{label}</th>
                    ))}
                    <th>Turnover</th>
                  </tr>
                </thead>
                <tbody>
                  {manual[team].map((r) => (
                    <tr key={r.id}>
                      <th scope="row">{r.number}</th>
                      {POS_FIELDS.map(([f]) => (
                        <td key={f}>{shown(r.values[f])}</td>
                      ))}
                      <td>
                        {r.turnover === null
                          ? "Not answered"
                          : r.turnover
                            ? "Yes"
                            : "No"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Scroller>
          </section>
        ))}
    </>
  );
}
export function valuesToNumbers(v: Values) {
  return Object.fromEntries(
    Object.entries(v)
      .filter(([, v]) => v !== "")
      .map(([k, v]) => [k, Number(v)]),
  );
}
