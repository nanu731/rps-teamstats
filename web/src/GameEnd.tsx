import { rosterLabels } from "./domain.ts";
import { DialogBack, ActionDialog } from "./Dialog.tsx";
import { useEffect, useRef, useState } from "react";
import { entryError, type Player } from "./domain.ts";
import { type CoreServer, type Game, ServerError } from "./server.ts";
import { GameFinishReport } from "./GameFinishReport.tsx";
import {
  gameFinishInput,
  mergeGameFinish,
  type FinishedGame,
} from "./game-finish.ts";

type Role = "box" | "chart";
type Review = {
  source_id: string | null;
  seat_revision: number;
  review_token: string;
  zero_player_ids: string[];
  game_roster: Player[];
};
type Props = {
  server: CoreServer;
  team: string;
  game: Game | string;
  roster?: Player[];
  role: Role | null;
  disabled?: boolean;
  onDenied?: () => void;
};
const roleTitle = { box: "Box score", chart: "Shot chart" } as const;
const timeLabel = (at: string) => new Date(at).toLocaleString();

export function GameEnd(props: Props) {
  const id = typeof props.game === "string" ? props.game : props.game.id;
  return (
    <GameEndPanel
      key={props.team + ":" + id + ":" + props.role}
      {...props}
      id={id}
    />
  );
}
function GameEndPanel({
  server,
  team,
  id,
  role,
  disabled,
  roster = [],
  onDenied,
}: Props & { id: string }) {
  const [report, setReport] = useState<FinishedGame | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [choices, setChoices] = useState<Record<string, "played" | "dnp">>({});
  const [receipt, setReceipt] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false),
    action = useRef(false),
    generation = useRef(0);
  const lastReport = useRef<FinishedGame | null>(null);
  const deny = useRef(onDenied);
  deny.current = onDenied;
  function receive(next: FinishedGame) {
    if (
      role &&
      lastReport.current?.status === "partial" &&
      next.status === "final"
    )
      setReceipt(true);
    if (role && next[role]) setReview(null);
    lastReport.current = next;
    setReport(next);
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    async function load() {
      if (action.current || document.visibilityState === "hidden") return;
      const seq = ++generation.current,
        epoch = server.epoch;
      try {
        const next = await server.command<FinishedGame>(
          team,
          "web_game_report",
          { p_game_id: id },
        );
        if (active && seq === generation.current && epoch === server.epoch) {
          setLoadError("");
          receive(next);
        }
      } catch (e) {
        if (!active || seq !== generation.current) return;
        setReport(null);
        setReview(null);
        setReceipt(false);
        setLoadError(entryError(e));
        if (
          e instanceof ServerError &&
          ["401", "403", "42501"].includes(e.code)
        )
          deny.current?.();
      }
    }
    void load();
    const timer = window.setInterval(load, 15000);
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [server, team, id, refresh]);
  async function end(confirm: boolean) {
    if (!role || disabled || action.current) return;
    const epoch = server.epoch;
    action.current = true;
    generation.current++;
    setBusy(true);
    setError("");
    const current = () => mounted.current && epoch === server.epoch;
    try {
      if (confirm && review?.source_id) {
        const next = await server.command<FinishedGame>(team, "web_end_game", {
          p_game_id: id,
          p_role: role,
          p_expected_source: review.source_id,
          p_expected_seat_revision: review.seat_revision,
          p_expected_review_token: review.review_token,
          p_participation: choices,
        });
        if (current()) {
          receive(next);
          setReview(null);
          setReceipt(true);
        }
      } else {
        const next = await server.command<Review>(team, "web_game_end_review", {
          p_game_id: id,
          p_role: role,
        });
        if (current()) {
          if (!next.source_id)
            setError(
              "Save your " +
                roleTitle[role].toLowerCase() +
                " before ending the game.",
            );
          else {
            setChoices({});
            setReview(next);
          }
        }
      }
    } catch (e) {
      if (current()) {
        setReview(null);
        setReceipt(false);
        setError(entryError(e));
        setRefresh((n) => n + 1);
      }
    } finally {
      action.current = false;
      if (current()) setBusy(false);
    }
  }
  const input = report && gameFinishInput(report, roster);
  const firstToFinish = [
    report?.box && { name: "Box score", ...report.box },
    report?.chart && { name: "Shot chart", ...report.chart },
  ]
    .filter((r): r is NonNullable<typeof r> => !!r)
    .sort((a, b) => Date.parse(a.confirmed_at) - Date.parse(b.confirmed_at));
  const latest = firstToFinish.at(-1),
    comparison = receipt && input ? mergeGameFinish(input) : null;
  const differences = comparison?.discrepancies ?? [];
  function close() {
    setReview(null);
    setReceipt(false);
  }
  return (
    <section aria-label="End game and report">
      {(error || loadError) && (
        <p className="error" role="alert">
          {error || loadError}{" "}
          <button
            type="button"
            onClick={() => {
              setError("");
              setRefresh((n) => n + 1);
            }}
          >
            Check again
          </button>
        </p>
      )}
      {role && report && !report[role] && (
        <button
          type="button"
          disabled={disabled} aria-disabled={busy || disabled}
          onClick={() => void end(false)}
        >
          End game
        </button>
      )}
      {input && report && <GameFinishReport {...input} />}
      {latest && (
        <div className="muted">
          <p>
            Report as of{" "}
            <time dateTime={latest.confirmed_at}>
              {timeLabel(latest.confirmed_at)}
            </time>
            .
          </p>
          <ol>
            {firstToFinish.map((r, i) => (
              <li key={r.name}>
                {r.name} finished
                {firstToFinish.length === 2 &&
                firstToFinish[0].confirmed_at !==
                  firstToFinish[1].confirmed_at &&
                i === 0
                  ? " first"
                  : ""}
                {r.actor_name ? " by " + r.actor_name : ""} ·{" "}
                <time dateTime={r.confirmed_at}>
                  {timeLabel(r.confirmed_at)}
                </time>
              </li>
            ))}
          </ol>
        </div>
      )}
      {review && role && (
        <ActionDialog title="Confirm end game" onClose={() => { if (!busy) close(); }}>
          <h3>Finish your {roleTitle[role].toLowerCase()}?</h3>
          <p>Your saved version will be available in the coach report.</p>
          {review.zero_player_ids.length > 0 && (
            <p>
              Confirm participation for each player with no recorded stats.
            </p>
          )}
          {review.zero_player_ids.map((id) => (
            <fieldset key={id} className="game-options participation-choice" disabled={busy}>
              <legend>{rosterLabels(review.game_roster, roster).find(
                (p) => p.id.toLowerCase() === id.toLowerCase(),
              )?.name ?? "Roster player"}</legend>
              {(["played", "dnp"] as const).map((answer) => (
                <label key={answer}>
                  <input type="radio" name={`participation-${id}`} value={answer}
                    checked={choices[id] === answer}
                    onChange={() => setChoices((current) => ({ ...current, [id]: answer }))} />
                  {answer === "played" ? "Played" : "Did not play (DNP)"}
                </label>
              ))}
            </fieldset>
          ))}
          <div className="actions">
            <DialogBack disabled={busy}>Keep recording</DialogBack>
            <button
              type="button"
              className="primary"
              disabled={
                busy ||
                disabled ||
                !review.zero_player_ids.every((id) => choices[id])
              }
              onClick={() => void end(true)}
            >
              Confirm end game
            </button>
          </div>
        </ActionDialog>
      )}
      {receipt && report && !review && (
        <ActionDialog key={report.status} title={report.status === "final"
          ? differences.length ? "Shooting differences found"
            : comparison?.comparedFields ? "Shooting entries agree" : "No comparable shooting entries"
          : "Your stats are finished"} onClose={close}>
          <p>
            {report.status === "final"
              ? differences.length
                ? "The report uses the shot chart for shooting and points."
                : "Both stations are finished."
              : "The partial report is available. The other station is still open."}
          </p>
          {differences.length > 0 && (
            <ul>
              {differences.map((d) => (
                <li key={d.id + d.field}>
                  {d.name} · {d.label} · Box {d.box ?? "unrecorded"} · Chart{" "}
                  {d.chart}
                </li>
              ))}
            </ul>
          )}
          <DialogBack>View report</DialogBack>
        </ActionDialog>
      )}
    </section>
  );
}
