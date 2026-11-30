import { useState } from "react";
import type { BoxShot, Manual, Player, Values } from "./domain.ts";
import {
  BOX_SHOTS as shots,
  count,
  enteredBoxMisses,
  rebound,
  scoring,
  shown,
  validCount,
} from "./domain.ts";
import { Count, Empty, Notice, Scroller, Tabs } from "./ui.tsx";

const counts = [
  ["offensiveRebounds", "OREB", "Offensive rebounds"],
  ["defensiveRebounds", "DREB", "Defensive rebounds"],
  ["assists", "AST", "Assists"],
  ["steals", "STL", "Steals"],
  ["blocks", "BLK", "Blocks"],
  ["turnovers", "TOV", "Turnovers"],
  ["fouls", "PF", "Fouls"],
  ["chargesDrawn", "CHG", "Charges drawn"],
] as const;

function attempts(values: Values, shot: BoxShot) {
  if (values[shot.attempted] !== undefined) return values[shot.attempted];
  try {
    const made = count(values[shot.made] ?? "");
    const missed = count(values[shot.missed] ?? "");
    return made === null || missed === null
      ? ""
      : String(BigInt(made) + BigInt(missed));
  } catch {
    return "";
  }
}

function points(values: Values) {
  try {
    let total = 0n;
    let entered = 0;
    for (const shot of shots) {
      const made = count(values[shot.made] ?? "");
      if (made !== null) {
        entered++;
        total += BigInt(made) * BigInt(shot.points);
      }
    }
    return {
      value: entered ? String(total) : "",
      incomplete: entered !== shots.length,
    };
  } catch {
    return null;
  }
}

function editShot(
  values: Values,
  shot: BoxShot,
  field: "attempted" | "made",
  raw: string,
): Values {
  const next = { ...values };
  const total = field === "attempted" ? raw : attempts(values, shot);
  if (field === "made") next[shot.made] = raw;
  delete next[shot.attempted];
  if (total !== "") {
    try {
      const n = count(total);
      const made = count(next[shot.made] ?? "");
      if (n !== null && made !== null && n >= made) {
        next[shot.missed] = String(n - made);
      } else {
        next[shot.attempted] = total;
      }
    } catch {
      // Keep the raw input in the draft buffer until the entry is corrected.
      next[shot.attempted] = total;
    }
  } else if (field === "attempted") {
    next[shot.missed] = "";
  }
  const score = points(next);
  if (field === "made" && score) next.points = score.value;
  return next;
}

function quickShot(
  values: Values,
  shot: BoxShot,
  made: boolean,
): Values | null {
  try {
    let m = count(values[shot.made] ?? "");
    let x = count(values[shot.missed] ?? "");
    const attempted = count(values[shot.attempted] ?? "");
    if (attempted !== null) {
      const derivedMisses = enteredBoxMisses(values, shot);
      if (m === null && x === null && attempted > 0) return null;
      m ??= attempted - (x ?? 0);
      x ??= derivedMisses ?? 0;
    }
    // A first recorded shot has a known outcome. A legacy partial total does not.
    if ((m === null) !== (x === null)) return null;
    const total = BigInt(m ?? 0) + BigInt(x ?? 0) + 1n;
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const next = editShot(
      { ...values, [shot.attempted]: String(total) },
      shot,
      "made",
      String((m ?? 0) + (made ? 1 : 0)),
    );
    const score = points(next);
    if (!score || !validCount(score.value)) return null;
    return next;
  } catch {
    return null;
  }
}

function quickCount(values: Values, field: string): Values | null {
  try {
    const prior = count(values[field] ?? "") ?? 0;
    return prior === Number.MAX_SAFE_INTEGER
      ? null
      : { ...values, [field]: String(prior + 1) };
  } catch {
    return null;
  }
}

function pairMessage(values: Values, shot: BoxShot, shared: boolean) {
  const total = attempts(values, shot);
  const made = values[shot.made] ?? "";
  if (!validCount(total) || !validCount(made)) return "";
  try {
    if (total !== "")
      enteredBoxMisses({ ...values, [shot.attempted]: total }, shot);
  } catch (error) {
    return error instanceof Error
      ? error.message
      : "Check the attempted and made counts.";
  }
  if (total !== "" && made === "" && shared)
    return "Enter makes or clear attempts before saving to the team.";
  if (made === "" && values[shot.missed])
    return `Saved misses: ${values[shot.missed]}. Makes are unentered.`;
  return "";
}

function quickShotTotals(values: Values, shot: BoxShot) {
  const made = values[shot.made];
  const total = attempts(values, shot);
  if (made && total) return `${made} made · ${total} attempted`;
  if (total) return `${total} attempted`;
  if (made) return `${made} made`;
  if (values[shot.missed]) return `${values[shot.missed]} missed`;
  return "Not entered";
}

function MissingShotCount({ values, shot, onApply }: {
  values: Values; shot: BoxShot; onApply: (values: Values) => void;
}) {
  const [raw, setRaw] = useState("");
  const total = attempts(values, shot);
  const missingMakes = !values[shot.made];
  const label = missingMakes ? "How many were made?" : "How many were attempted?";
  const withinRange = missingMakes
    ? !total || Number(raw) <= Number(total)
    : Number(raw) >= Number(values[shot.made]);
  const valid = raw !== "" && validCount(raw) && withinRange;
  return <div className="actions">
    <label className="field">{label}
      <input inputMode="numeric" value={raw} onChange={e => setRaw(e.target.value)}
        aria-label={shot.label + ": " + label} aria-invalid={raw !== "" && !valid}/>
    </label>
    <button type="button" disabled={!valid}
      onClick={() => onApply(editShot(values, shot, missingMakes ? "made" : "attempted", raw))}>
      {missingMakes ? "Set makes" : "Set attempts"}
    </button>
    {raw !== "" && !valid && <small role="status">{missingMakes && total
      ? `Enter a whole number from 0 to ${total}.`
      : missingMakes ? "Enter zero or a positive whole number." : `Enter a whole number of at least ${values[shot.made]}.`}</small>}
  </div>;
}

function Points({
  values,
  label = "Points",
}: {
  values: Values;
  label?: string;
}) {
  const score = points(values);
  const overflow =
    score?.value && BigInt(score.value) > BigInt(Number.MAX_SAFE_INTEGER);
  const current = !score
    ? "Unavailable (invalid makes)"
    : overflow
      ? "Unavailable (overflow)"
      : shown(score.value);
  return (
    <>
      <output aria-live="off" aria-label={label}>
        <strong>{current}</strong>
      </output>
      {score?.value && score.incomplete && !overflow && (
        <small className="muted">Subtotal from entered makes</small>
      )}
      {values.points && values.points !== score?.value && (
        <small className="muted">
          Previously entered points: {values.points}. Editing makes recalculates
          points.
        </small>
      )}
    </>
  );
}

export function BoxEntry({
  manual,
  players,
  onChange,
  shared,
  courtShooting,
  onOpenChart,
}: {
  manual: Manual;
  players: Player[];
  onChange: (m: Manual) => void;
  shared: boolean;
  courtShooting?: Record<string, Values>;
  onOpenChart: () => void;
}) {
  const [mode, setMode] = useState(() =>
    Object.values(manual.box).some((row) =>
      Object.values(row).some((value) => value !== ""),
    )
      ? "Single player"
      : "Quick entry",
  );
  const [selected, setSelected] = useState(players[0]?.id ?? "");
  const [last, setLast] = useState<{
    player: string;
    before: Values | undefined;
    after: Values;
    description: string;
  } | null>(null);
  const [action, setAction] = useState("");
  const player = players.find((p) => p.id === selected) ?? players[0];
  const values = player ? (manual.box[player.id] ?? {}) : {};
  const visiblePlayers =
    mode === "Roster table" ? players : player ? [player] : [];
  const discrepancies = visiblePlayers.flatMap((p) => {
    const check = scoring(manual.box[p.id] ?? {});
    return check.kind === "discrepancy"
      ? [{ name: p.name, id: p.id, detail: check.detail }]
      : [];
  });

  function setValues(playerID: string, next: Values | undefined) {
    const box = { ...manual.box };
    if (next) box[playerID] = next;
    else delete box[playerID];
    onChange({ ...manual, box });
  }

  function record(p: Player, next: Values | null, description: string) {
    if (!next) return;
    setLast({
      player: p.id,
      before: manual.box[p.id],
      after: next,
      description,
    });
    setAction(`${p.name}: ${description}`);
    setValues(p.id, next);
  }

  const undoable = last && manual.box[last.player] === last.after;
  function undo() {
    if (!last || !undoable) return;
    setValues(last.player, last.before);
    setAction(
      `Undid ${last.description.toLowerCase()} for ${players.find((p) => p.id === last.player)?.name ?? "the selected player"}.`,
    );
    setLast(null);
  }

  function shootingField(
    p: Player,
    shot: BoxShot,
    field: "attempted" | "made",
    compact = false,
  ) {
    const row = manual.box[p.id] ?? {};
    const label = `${compact ? p.name + " " : ""}${shot.label} ${field}`;
    if (courtShooting) {
      const captured = courtShooting[p.id] ?? {};
      return (
        <span aria-label={label}>
          {shown(
            field === "attempted"
              ? attempts(captured, shot)
              : captured[shot.made],
          )}
        </span>
      );
    }
    return (
      <Count
        compact={compact}
        label={label}
        value={
          field === "attempted" ? attempts(row, shot) : (row[shot.made] ?? "")
        }
        onChange={(raw) => setValues(p.id, editShot(row, shot, field, raw))}
      />
    );
  }

  function countField(p: Player, field: string, name: string, compact = false) {
    const row = manual.box[p.id] ?? {};
    return (
      <Count
        compact={compact}
        key={field}
        label={compact ? `${p.name} ${name}` : name}
        value={row[field] ?? ""}
        onChange={(raw) => setValues(p.id, { ...row, [field]: raw })}
      />
    );
  }

  return (
    <>
      {discrepancies.length > 0 && (
        <Notice>
          <strong>Check scoring</strong>
          <ul>
            {discrepancies.map(({ name, id, detail }) => (
              <li key={id}>
                {name}: {detail}
              </li>
            ))}
          </ul>
          <span>
            Earlier points stay as entered until you change a made-shot count.
          </span>
        </Notice>
      )}
      <Tabs
        items={["Quick entry", "Shot chart", "Roster table", "Single player"]}
        value={mode}
        onChange={(next) => next === "Shot chart" ? onOpenChart() : setMode(next)}
        label="Box-score entry mode"
      />
      {!player ? (
        <Empty title="No players included">
          {shared
            ? "No team players are available. Ask the team owner to check the team roster."
            : "Add players in Settings, then include them in this game."}
        </Empty>
      ) : mode === "Roster table" ? (
        <>
          <Scroller label="Box-score roster">
            <table className="entry-table">
              <thead>
                <tr>
                  <th scope="col">Player</th>
                  {shots.flatMap((shot) => [
                    <th
                      key={shot.attempted}
                      scope="col"
                      title={`${shot.label} attempted`}
                    >
                      {shot.short}A
                    </th>,
                    <th
                      key={shot.made}
                      scope="col"
                      title={`${shot.label} made`}
                    >
                      {shot.short}M
                    </th>,
                  ])}
                  <th scope="col">PTS</th>
                  {counts.map(([field, abbr, label]) => (
                    <th key={field} scope="col" title={label}>
                      {abbr}
                    </th>
                  ))}
                  <th scope="col">REB</th>
                </tr>
              </thead>
              <tbody>
                {players.map((p) => {
                  const row = manual.box[p.id] ?? {};
                  return (
                    <tr key={p.id}>
                      <th scope="row">
                        {p.name}
                        <small>#{p.number}</small>
                      </th>
                      {shots.flatMap((shot) => [
                        <td key={shot.attempted}>
                          {shootingField(p, shot, "attempted", true)}
                          {pairMessage(row, shot, shared) && (
                            <small className="muted">
                              {pairMessage(row, shot, shared)}
                            </small>
                          )}
                        </td>,
                        <td key={shot.made}>
                          {shootingField(p, shot, "made", true)}
                        </td>,
                      ])}
                      <td>
                        <Points
                          values={courtShooting?.[p.id] ?? row}
                          label={`${p.name} points`}
                        />
                      </td>
                      {counts.map(([field, , label]) => (
                        <td key={field}>{countField(p, field, label, true)}</td>
                      ))}
                      <td>{rebound(row)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Scroller>
        </>
      ) : (
        <>
          {mode === "Quick entry" ? (
            <div
              className="player-quick"
              role="group"
              aria-label="Quick box-score player selection"
            >
              {players.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={p.id === player.id}
                  onClick={() => setSelected(p.id)}
                >
                  <strong>#{p.number}</strong>
                  <small>{p.name}</small>
                </button>
              ))}
            </div>
          ) : (
            <label className="field">
              Player
              <select
                aria-label="Player"
                value={player.id}
                onChange={(e) => setSelected(e.target.value)}
              >
                {players.map((p) => (
                  <option value={p.id} key={p.id}>
                    #{p.number} {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p>
            Points: <Points values={courtShooting?.[player.id] ?? values} />
          </p>
          {mode === "Quick entry" ? (
            <section aria-label="Quick box-score entry">
              <h3>Record for {player.name}</h3>
              {!courtShooting &&
                shots.map((shot) => {
                  const make = quickShot(values, shot, true);
                  const miss = quickShot(values, shot, false);
                  const made = values[shot.made] ?? "";
                  const attempted = attempts(values, shot);
                  const missed = values[shot.missed] ?? "";
                  const missingCount = validCount(made) && validCount(attempted) && validCount(missed)
                    && ((!made && (!!attempted || !!missed)) || (!!made && !attempted));
                  return (
                    <div key={shot.made} className="section-heading">
                      <div>
                        <h4>{shot.label}</h4>
                        <small className="muted">
                          {quickShotTotals(values, shot)}
                        </small>
                      </div>
                      {!make && !miss && missingCount ? (
                        <MissingShotCount key={player.id + quickShotTotals(values, shot)} values={values} shot={shot}
                          onApply={next => record(player, next, `${shot.label} totals updated`)} />
                      ) : !make && !miss ? (
                        <button type="button" onClick={() => setMode("Single player")}>Edit {shot.label.toLowerCase()} totals</button>
                      ) : <div className="actions">
                        <button
                          type="button"
                          className="primary"
                          aria-label={`Record ${shot.short} make`}
                          disabled={!make}
                          onClick={() =>
                            record(player, make, `${shot.short} make`)
                          }
                        >
                          Make
                        </button>
                        <button
                          type="button"
                          aria-label={`Record ${shot.short} miss`}
                          disabled={!miss}
                          onClick={() =>
                            record(player, miss, `${shot.short} miss`)
                          }
                        >
                          Miss
                        </button>
                      </div>}
                    </div>
                  );
                })}
              <h4>Other stats</h4>
              <div className="actions">
                {counts.map(([field, abbr, label]) => {
                  const next = quickCount(values, field);
                  return (
                    <button
                      key={field}
                      type="button"
                      aria-label={`Record ${label}: ${shown(values[field])}`}
                      disabled={!next}
                      onClick={() => record(player, next, label)}
                    >
                      {abbr} · {values[field] || "—"}
                    </button>
                  );
                })}
              </div>
              <p role="status">{action}</p>
              <button type="button" disabled={!undoable} onClick={undo}>
                Undo last action
              </button>
            </section>
          ) : (
            <>
              {shots.map((shot) => (
                <section key={shot.made} aria-label={shot.label}>
                  <h3>{shot.label}</h3>
                  <div className="field-grid">
                    {shootingField(player, shot, "attempted")}
                    {shootingField(player, shot, "made")}
                  </div>
                  {pairMessage(values, shot, shared) && (
                    <p className="muted">{pairMessage(values, shot, shared)}</p>
                  )}
                </section>
              ))}
              <h3>Other stats</h3>
              <div className="field-grid">
                {counts.map(([field, , label]) =>
                  countField(player, field, label),
                )}
              </div>
              <p>
                Total rebounds: <strong>{rebound(values)}</strong>
              </p>
            </>
          )}
        </>
      )}
    </>
  );
}
