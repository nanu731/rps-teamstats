import { useEffect, useRef, useState } from "react";
import type { CoreServer } from "./server.ts";

type Seat = "box" | "chart";
type Candidate = { id: string; label: string; box: boolean; chart: boolean };
type Assignment = { user_id: string | null; label: string | null; revision: number; eligible: boolean };
export type GameSeats = { box: Assignment; chart: Assignment; owner: boolean; candidates: Candidate[] };
const seats = ["box", "chart"] as const;
const labels = { box: "Box score stats", chart: "Shot chart" };

function ManagerPicker({ seat, candidates, value, other, ownerId, change }: {
  seat: Seat; candidates: Candidate[]; value: string; other: string; ownerId: string; change: (id: string) => void;
}) {
  return <label className="field">{labels[seat]} manager
    <select value={value} onChange={e => change(e.target.value)}>
      <option value="">Unassigned</option>
      {candidates.filter(c => c[seat] && (c.id !== other || c.id === ownerId)).map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
    </select>
  </label>;
}

export function CreateGameAssignments({ server, team, ownerId, box, chart, onBox, onChart }: {
  server: CoreServer; team: string; ownerId: string; box: string; chart: string;
  onBox: (id: string) => void; onChart: (id: string) => void;
}) {
  const [choices, setChoices] = useState<Candidate[]>([]);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    setChoices([]); setError("");
    server.command<Candidate[]>(team, "web_game_seat_candidates", {})
      .then(list => { if (current) setChoices(list); })
      .catch((e: Error) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [server, team, reload]);
  return <fieldset><legend>Recording assignments (optional)</legend>
    <ManagerPicker seat="box" ownerId={ownerId} candidates={choices} value={box} other={chart} change={onBox} />
    <ManagerPicker seat="chart" ownerId={ownerId} candidates={choices} value={chart} other={box} change={onChart} />
    {error && <p role="alert">{error} <button type="button" onClick={() => setReload(n => n + 1)}>Reload managers</button></p>}
  </fieldset>;
}

export function GameAssignments({ server, team, game, actor, onOpenBox, onOpenChart, onChange }: {
  server: CoreServer; team: string; game: string; actor: string;
  onOpenBox: () => void; onOpenChart: () => void; onChange?: (state: GameSeats | null) => void;
}) {
  const [state, setState] = useState<GameSeats | null>(null);
  const [selection, setSelection] = useState({ box: "", chart: "" });
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const notify = useRef(onChange);
  notify.current = onChange;
  function show(next: GameSeats | null) {
    setState(next);
    setSelection({box: next?.box.user_id ?? "", chart: next?.chart.user_id ?? ""});
    notify.current?.(next);
  }
  useEffect(() => {
    const request = ++generation.current;
    setBusy(true); setError(""); show(null);
    server.command<GameSeats>(team, "web_game_seats", { p_game_id: game })
      .then(next => { if (request === generation.current) show(next); })
      .catch((e: Error) => { if (request === generation.current) setError(e.message); })
      .finally(() => { if (request === generation.current) setBusy(false); });
    return () => { generation.current++; };
  }, [server, team, game, actor, reload]);

  async function assign(seat: Seat, user: string | null) {
    if (!state || busy) return;
    const request = generation.current;
    setBusy(true); setError("");
    try {
      const next = await server.command<GameSeats>(team, "web_assign_game_seat", {
        p_game_id: game, p_seat: seat, p_user_id: user, p_expected_revision: state[seat].revision,
      });
      if (request === generation.current) show(next);
    } catch (e) {
      if (request === generation.current) { show(null); setError((e as Error).message); }
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }

  return <section aria-label="Game recording assignments">
    <h3>Recording assignments</h3>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Checking assignments…</p>}
    {state && seats.map(seat => {
      const assignment = state[seat];
      const other = state[seat === "box" ? "chart" : "box"].user_id;
      return <fieldset key={seat} disabled={busy}>
        <legend>{labels[seat]}</legend>
        <p>{assignment.label ?? "Unassigned"}{assignment.user_id === actor ? " (you)" : ""}</p>
        {assignment.user_id === actor && assignment.eligible
          ? <button type="button" onClick={seat === "box" ? onOpenBox : onOpenChart}>Open assigned {labels[seat].toLowerCase()}</button>
          : !assignment.user_id && assignment.eligible && (other !== actor || state.owner) &&
            <button type="button" aria-label={`Take this assignment: ${labels[seat]}`} onClick={() => void assign(seat, actor)}>Take this assignment</button>}
        {state.owner && <details><summary>Change {labels[seat].toLowerCase()} manager</summary>
          <ManagerPicker seat={seat} ownerId={actor} candidates={state.candidates} value={selection[seat]} other={other ?? ""}
            change={id => setSelection(prev => ({ ...prev, [seat]: id }))}/>
          <button type="button" disabled={(selection[seat] || null) === assignment.user_id}
            onClick={() => void assign(seat, selection[seat] || null)}>Save assignment</button>
        </details>}
      </fieldset>;
    })}
    <button type="button" disabled={busy} onClick={() => setReload(n => n + 1)}>Refresh assignments</button>
  </section>;
}
