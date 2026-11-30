import { useRef, useState, type ReactNode } from "react";
import {
  currentObservations, entryError, id, longShootingDrill,
  spotShootingDrill, type Observation, type PlanItem, type Session,
} from "./domain.ts";
import {
  shootingOccurrence, shootingPlanName,
  type ShootingOccurrence,
} from "./practice-shooting.ts";
import { isSpotObservation, readShots, SpotShooting } from "./SpotShooting.tsx";
import { practiceActivities, type PracticeActivity as Activity } from "./practice-report.ts";
import "./practice-day.css";
import { Notice } from "./ui.tsx";

export function PracticeDay({ session, ended = false, onAddPlannedActivity, onAddActivity, onSavePractice,
  onOpenHoop, hoopNeedsSave, children }: {
  session: Session;
  ended?: boolean;
  onAddPlannedActivity?: (row: PlanItem) => Promise<boolean>;
  onAddActivity?: (name: string, planItemID?: string) => Promise<boolean>;
  onSavePractice?: (next: Session) => Promise<boolean>;
  onOpenHoop?: (occurrence?: ShootingOccurrence) => void;
  hoopNeedsSave?: boolean;
  children?: ReactNode;
}) {
  const effective = currentObservations(session.observations);
  const { actual, activities, lastLog, started } = practiceActivities(session, effective.filter(isSpotObservation),
    new Set(readShots(effective, session.observations).map(shot => shot.id)));
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [receipt, setReceipt] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState("");
  const [editedName, setEditedName] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  async function action(work: () => Promise<boolean>, message: string, clearName = false, closeForm = false) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setReceipt("");
    setError("");
    try {
      if (await work()) {
        setReceipt(message);
        if (closeForm) setAdding(false);
        setEditing("");
        if (clearName) setName("");
      } else setError("The change hasn’t been confirmed. Check the save message before trying again.");
    } catch (e) {
      setError(entryError(e));
    } finally {
      lock.current = false;
      setBusy(false);
      if (clearName) requestAnimationFrame(() => input.current?.focus());
    }
  }
  function planRow(text: string) {
    const template = [spotShootingDrill, longShootingDrill].find(t => t.name.toLowerCase() === text.trim().toLowerCase());
    const row: PlanItem = { id: id(), name: template?.name ?? text.trim(), minutes: "", instructions: "" };
    if (template) {
      row.template = { ...template };
      row.minutes = template.id === spotShootingDrill.id ? "12" : "25";
    }
    return row;
  }
  function addPlan(text: string) {
    if (!onAddPlannedActivity || !text.trim()) return;
    const row = planRow(text);
    void action(() => onAddPlannedActivity(row), row.name + " added to the plan.", text === name, text !== name);
  }
  function revise(log: Observation, newName: string, withdrawn: boolean) {
    if (!onSavePractice) return Promise.resolve(false);
    const change = { ...log, id: id(), supersedes: log.id, correctedAt: new Date().toISOString(),
      note: newName, withdrawn };
    return onSavePractice({ ...session, observations: [...session.observations, change] });
  }
  function markDone(row: PlanItem) {
    if (!onAddActivity) return;
    const previous = lastLog.get(row.id);
    const label = shootingPlanName(row);
    void action(() => previous?.withdrawn ? revise(previous, label, false) : onAddActivity(label, row.id),
      label + " marked done.");
  }
  function logNow() {
    if (!onAddActivity || !name.trim()) return;
    const text = name.trim();
    const matches = session.plan.filter(row =>
      shootingPlanName(row).toLowerCase() === text.toLowerCase() && !activities.has(row.id));
    if (matches.length > 1) {
      setError("This activity is on the plan more than once. Mark the matching row done.");
      return;
    }
    const existing = matches[0];
    const row = existing ?? planRow(text);
    void action(async () => {
      if (!existing && row.template && !(await onAddPlannedActivity?.(row))) return false;
      const previous = lastLog.get(row.id);
      if (previous?.withdrawn) return revise(previous, text, false);
      return onAddActivity(text, existing || row.template ? row.id : undefined);
    }, text + " logged.", true);
  }
  function edit(key: string, text: string) { setEditing(key); setEditedName(text); }
  function editForm(key: string, save: () => Promise<boolean>) {
    if (editing !== key) return null;
    return <form className="actions" onSubmit={e => {
      e.preventDefault();
      if (editedName.trim()) void action(save, "Activity updated.");
    }}>
      <label className="field">Activity name<input value={editedName} maxLength={100}
        onChange={e => setEditedName(e.target.value)} /></label>
      <button type="submit" disabled={busy || !editedName.trim()}>Save change</button>
      <button type="button" disabled={busy} onClick={() => setEditing("")}>Cancel</button>
    </form>;
  }
  function results(item: Activity) {
    if (!item.run) return null;
    const open = expanded === item.key;
    return <>
      <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? null : item.key)}>
        {open ? "Close shooting results" : "View shooting results"}
      </button>
      {open && <SpotShooting embeddedResults key={item.key} session={session}
        startRun={item.run.run} occurrence={item.run.drill} />}
    </>;
  }
  function correctLog(item: Activity) {
    const log = item.done;
    if (!log || !onSavePractice || ended) return null;
    return <details><summary>Edit completed activity</summary>
      <div className="actions">
        {!item.run && <button type="button" onClick={() => edit("log-" + item.key, log.note)}>Rename</button>}
        <button type="button" disabled={busy} onClick={() =>
          void action(() => revise(log, log.note, true), "Completion undone.")}>Undo completion</button>
      </div>
      {editForm("log-" + item.key, () => revise(log, editedName.trim(), false))}
    </details>;
  }
  const labels = new Map<string, number>();
  for (const item of actual) labels.set(item.name, (labels.get(item.name) ?? 0) + 1);
  const sequence = new Map<string, number>();
  return <section className="practice-day" aria-label={ended ? "Practice report" : "Practice activities"}>
    <div className="section-heading"><h2>{ended ? "Practice report" : "Activities"}</h2>
      {!ended && onAddPlannedActivity && <button type="button" aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? "Close" : "Add activity"}</button>}
    </div>
    {!ended && adding && onAddPlannedActivity && <section aria-label="Add an activity">
      <form className="actions" onSubmit={e => { e.preventDefault(); addPlan(name); }}>
        <label className="field">Activity name<input ref={input} value={name} maxLength={100}
          placeholder="e.g. Stretches" onChange={e => setName(e.target.value)} /></label>
        <button type="submit" className="primary" disabled={busy || !name.trim()}>Add to plan</button>
        {onAddActivity && <button type="button" disabled={busy || !name.trim()} onClick={logNow}>Log as done</button>}
      </form>
      <div className="actions" role="group" aria-label="Add a shooting activity">
        {[spotShootingDrill, longShootingDrill].map(t =>
          <button key={t.id} type="button" disabled={busy} onClick={() => addPlan(t.name)}>Add {t.name}</button>)}
      </div>
    </section>}
    {receipt && <p role="status">{receipt}</p>}
    {error && <Notice error>{error}</Notice>}
    {!ended && <>
      {!session.plan.length && !actual.length && <p>No activities yet.</p>}
      <ol className="ledger-rows">
        {session.plan.map((row, index) => {
          const item = activities.get(row.id);
          const drill = shootingOccurrence(row);
          const label = item?.done?.note ?? shootingPlanName(row);
          return <li className="observation" key={row.id}>
            <div className="section-heading">
              <strong><span className="practice-step">{index + 1}</span>{label}</strong>
              <div className="actions">
                {drill && (onOpenHoop || hoopNeedsSave) && <button type="button" disabled={busy || !onOpenHoop}
                  onClick={() => onOpenHoop?.(drill)}>{started.has(row.id) ? "Resume at a hoop" : "Record at a hoop"}</button>}
                {item?.done ? <span>Done</span> : onAddActivity && !item?.run && !drill &&
                  <button type="button" disabled={busy || hoopNeedsSave} onClick={() => markDone(row)}>Mark done</button>}
              </div>
            </div>
            {row.instructions && <p>{row.instructions}</p>}
            {row.minutes && !drill && <small>{row.minutes} min</small>}
            {item && results(item)}
            {onSavePractice && !item && <details><summary>Activity options</summary>
              <div className="actions">
                {!drill && <button type="button" onClick={() => edit(row.id, label)}>Rename</button>}
                {drill && onAddActivity && <button type="button" disabled={busy || hoopNeedsSave} onClick={() =>
                  markDone(row)}>Mark done without recording</button>}
                {session.plan.length > 1 && [-1, 1].map(offset => <button type="button" key={offset}
                  disabled={busy || !session.plan[index + offset]} onClick={() => {
                    const plan = [...session.plan];
                    [plan[index], plan[index + offset]] = [plan[index + offset], plan[index]];
                    void action(() => onSavePractice({ ...session, plan }), "Plan order updated.");
                  }}>{offset < 0 ? "Move earlier" : "Move later"}</button>)}
              </div>
              {editForm(row.id, () => onSavePractice({ ...session, plan: session.plan.map(p =>
                p.id === row.id ? { ...p, name: editedName.trim() } : p) }))}
            </details>}
            {item && correctLog(item)}
          </li>;
        })}
      </ol>
      {session.protocol && <details><summary>Coach’s notes</summary><p>{session.protocol}</p></details>}
    </>}
    {ended && !actual.length && <p>No activities were recorded for this practice.</p>}
    <ol className="ledger-rows">
      {actual.filter(item => ended || !session.plan.some(row => row.id === item.key)).map(item => {
        const number = (sequence.get(item.name) ?? 0) + 1;
        sequence.set(item.name, number);
        return <li key={item.key} className="observation">
          <strong>{item.name}{ended && (labels.get(item.name) ?? 0) > 1 ? " · " + number : ""}</strong>
          {ended && item.run
            ? <SpotShooting embeddedResults session={session} startRun={item.run.run} occurrence={item.run.drill} />
            : results(item)}
          {!item.run && (item.done && session.plan.some(p => p.id === item.key && shootingOccurrence(p))) &&
            <small>No attempts recorded.</small>}
          {!ended && <small>Done</small>}
          {correctLog(item)}
        </li>;
      })}
    </ol>
    {children}
  </section>;
}
