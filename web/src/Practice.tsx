import { parseShootingHoop, shootingFormats, shootingOccurrence, shootingPlanName, type ShootingOccurrence } from "./practice-shooting.ts";
import { PracticeDay } from "./PracticeDay.tsx";
import { SpotShooting, isSpotObservation } from "./SpotShooting.tsx";
import { useId, useState } from "react";
import type { Pair, PlanItem, Session, Template, Values } from "./domain.ts";
import {
  completedActivity,
  spotShootingDrill,
  longShootingDrill,
  entryError,
  count,
  id,
  currentObservations,
  percentage,
  shown,
  validatePair,
} from "./domain.ts";
import { Count, Empty, Notice, Scroller } from "./ui.tsx";
type PracticeProps = {
  session: Session;
  onChange: (s: Session) => void;
  templates: Template[];
  tab: string;
  shared?: boolean;
  ended?: boolean;
  onAddPlannedActivity?: (row: PlanItem) => Promise<boolean>;
  onSavePractice?: (session: Session) => Promise<boolean>;
  canRecord?: boolean;
  canEditPlan?: boolean;
  startWithSpotShooting?: boolean;
  onAddActivity?: (name: string, planItemID?: string) => Promise<boolean>;
  onOpenHoop?: (occurrence?: ShootingOccurrence) => void;
  hoopNeedsSave?: boolean;
  provenance?: string;
};

export function Practice(props: PracticeProps) {
  if (props.shared && (props.tab === "Plan" || props.tab === "Results")) {
    const s = props.session;
    const historical = Object.keys(s.shooting).length > 0 || Object.keys(s.ft).length > 0 ||
      currentObservations(s.observations).some(o => !isSpotObservation(o) && o.template.id !== completedActivity.id);
    return <PracticeDay key={s.id} {...props}>
      {historical && <details>
        <summary>Earlier activity stats</summary>
        <PracticeEditor {...props} tab="Results" historicalOnly />
      </details>}
    </PracticeDay>;
  }
  return <PracticeEditor {...props} />;
}

function PracticeEditor({
  session: s,
  onChange,
  templates,
  tab,
  shared = false,
  historicalOnly = false,
  canRecord = true,
  canEditPlan = true,
  onAddActivity,
  onOpenHoop,
  hoopNeedsSave = false,
  provenance = "Draft on this device · not reviewed",
}: PracticeProps & { historicalOnly?: boolean }) {
  const planNamesID = useId();
  const suggestedNamesID = useId();
  const [lastPlannedID, setLastPlannedID] = useState("");
  const [plannedName, setPlannedName] = useState("");
  const [spotMode, setSpotMode] = useState(true);
  const [activity, setActivity] = useState("");
  const [addingActivity, setAddingActivity] = useState(false);
  const [activityIssue, setActivityIssue] = useState("");
  const [openedPlanRow, setOpenedPlanRow] = useState<string | null>(null);
  const [viewRun, setViewRun] = useState<string | null>(null);
  const activityName = activity.trim();
  const rows = currentObservations(s.observations);
  const runs = new Map<string, NonNullable<ReturnType<typeof parseShootingHoop>>>();
  const plannedDrills = s.plan.filter(shootingOccurrence);
  // Hoop batches can arrive after a later activity was recorded at another station.
  const timeline = [
    ...rows.filter((o) => o.template.id === completedActivity.id),
    ...s.observations.filter(
      (o) => isSpotObservation(o) && !o.supersedes && !o.withdrawn,
    ),
  ]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .flatMap((o): { id: string; name: string; scope?: string }[] => {
      if (o.template.id === completedActivity.id)
        return [{ id: o.id, name: o.note }];
      const recorded = parseShootingHoop(o.note);
      if (!recorded || runs.has(recorded.scope)) return [];
      runs.set(recorded.scope, recorded);
      const position = recorded.drill ? s.plan.findIndex((row) => row.id === recorded.drill?.id) + 1 : 0;
      const title = shootingFormats[recorded.drill?.format ?? 12].title;
      return [{ id: recorded.scope, scope: recorded.scope,
        name: position > 0 ? title + " · Activity " + position : recorded.run === 1 ? title : title + " · Run " + recorded.run }];
    });
  const focusedRun = viewRun === null ? undefined : runs.get(viewRun);
  const dailyRun = focusedRun ?? runs.values().next().value;
  const hasLegacyRun = [...runs.values()].some((run) => !run.drill);
  const legacyShooting = Object.keys(s.shooting).length > 0 ||
    s.spots.some((name, index) => name.trim() && name !== `Spot ${index + 1}`);
  const legacyFT =
    Object.keys(s.ft).length > 0 ||
    s.plan.some(
      (p) => p.name.trim().toLowerCase() === "free-throw conditioning",
    );
  const activityTemplates = [spotShootingDrill, longShootingDrill, ...templates];
  const suggestedNames = [...new Set(activityTemplates.map(template => template.name))];
  const lastAdded = s.plan.find(row => row.id === lastPlannedID);
  function appendActivity() {
    const name = plannedName.trim();
    if (!name) return;
    const template = activityTemplates.find(item => item.name.toLowerCase() === name.toLowerCase());
    const row = {
      id: id(), name: template?.name ?? name,
      minutes: template?.id === spotShootingDrill.id ? "12" : template?.id === longShootingDrill.id ? "25" : "",
      instructions: template?.definition ?? "",
      template: template && structuredClone(template),
    };
    onChange({ ...s, plan: [...s.plan, row] });
    setLastPlannedID(row.id);
    setPlannedName("");
  }
  const addActivity = async () => {
    if (!activityName || addingActivity) return;
    setAddingActivity(true);
    setActivityIssue("");
    try {
      if (shared) {
        if (!onAddActivity || !(await onAddActivity(activityName))) return;
      } else {
        onChange({
          ...s,
          observations: [
            ...s.observations,
            {
              id: id(),
              at: new Date().toISOString(),
              template: { ...completedActivity },
              playerID: null,
              values: {},
              note: activityName,
            },
          ],
        });
      }
      setActivity("");
    } catch (e) {
      setActivityIssue(entryError(e));
    } finally {
      setAddingActivity(false);
    }
  };
  const generalObservations = s.observations.filter(
    (o) => !isSpotObservation(o) && o.template.id !== completedActivity.id,
  );
  const [resultPlayer, setResultPlayer] = useState("all");
  const resultPlayers = s.players.filter(
    (p) => resultPlayer === "all" || p.id === resultPlayer,
  );
  const resultObservations = currentObservations(generalObservations).filter(
    (o) =>
      resultPlayer === "all" ||
      o.playerID === resultPlayer ||
      o.playerID === null,
  );
  const [player, setPlayer] = useState(s.players[0]?.id ?? ""),
    [chosen, setChosen] = useState(""),
    [values, setValues] = useState<Values>({}),
    [note, setNote] = useState(""),
    [issue, setIssue] = useState(""),
    [editing, setEditing] = useState<string | null>(null);
  const visibleObservations = currentObservations(generalObservations);
  const selected = s.players.find((p) => p.id === player) ?? s.players[0];
  const pair = (spot: string): Pair =>
    selected
      ? (s.shooting[selected.id]?.[spot] ?? { made: "", attempts: "" })
      : { made: "", attempts: "" };
  const changePair = (spot: string, next: Pair) => {
    if (selected)
      onChange({
        ...s,
        shooting: {
          ...s.shooting,
          [selected.id]: { ...s.shooting[selected.id], [spot]: next },
        },
      });
  };
  const percent = (p: Pair) => {
    try {
      return percentage(p.made, p.attempts);
    } catch {
      return "Invalid — makes exceed attempts";
    }
  };
  const addObservation = () => {
    try {
      const t =
        (editing
          ? s.observations.find((o) => o.id === editing)?.template
          : undefined) ?? templates.find((t) => t.id === chosen);
      if (!t) throw Error("Choose a stat-tracking template.");
      if (!t.definition.trim())
        throw Error("Add what counts for this template in Settings first.");
      if (t.kind === "makes")
        validatePair({
          made: values.made ?? "",
          attempts: values.attempts ?? "",
        });
      if (t.kind === "count" || t.kind === "timed") count(values.count ?? "");
      if (t.kind === "note" && !note.trim()) throw Error("Enter a note.");
      const original = s.observations.find((o) => o.id === editing);
      const observation = {
        id: id(),
        playerID: original?.playerID ?? selected?.id ?? null,
        template: structuredClone(original?.template ?? t),
        values: { ...values },
        note,
        at: original?.at ?? new Date().toISOString(),
        ...(original
          ? { supersedes: original.id, correctedAt: new Date().toISOString() }
          : {}),
      };
      onChange({ ...s, observations: [...s.observations, observation] });
      setEditing(null);
      setValues({});
      setNote("");
      setIssue("");
    } catch (e) {
      setIssue(entryError(e));
    }
  };
  const t =
    (editing
      ? s.observations.find((o) => o.id === editing)?.template
      : undefined) ?? templates.find((t) => t.id === chosen);
  function recordDrill(row: PlanItem) {
    const drill = shootingOccurrence(row);
    if (!drill) return null;
    const label = "Record " + shootingFormats[drill.format].title;
    if (!canRecord) return null;
    const open = openedPlanRow === row.id;
    return <>
      <button type="button" aria-expanded={open} onClick={() => setOpenedPlanRow(open ? null : row.id)}>
        {open ? "Close recorder" : label}
      </button>
      {open && <SpotShooting key={row.id} session={s} onChange={onChange} occurrence={drill} />}
    </>;
  }
  return (
    <>
      {tab === "Plan" && (
        <>
          <div className="section-heading">
            <h2>Practice plan</h2>
            <button type="button" onClick={() => window.print()}>
              Print / Save PDF
            </button>
          </div>
          {canEditPlan && <form className="actions" onSubmit={event => {
            event.preventDefault();
            appendActivity();
            event.currentTarget.querySelector("input")?.focus();
          }}>
            <label className="field">Activity name
              <input list={suggestedNamesID} maxLength={100} value={plannedName}
                placeholder="e.g. Warm-up" onChange={event => setPlannedName(event.target.value)} />
            </label>
            <datalist id={suggestedNamesID}>
              {suggestedNames.map(name => <option key={name} value={name} />)}
            </datalist>
            <button className="primary" type="submit" disabled={!plannedName.trim()}>Add activity</button>
            <span role="status">{lastAdded && `${shootingPlanName(lastAdded)} added to the plan.`}</span>
          </form>}
          <div className="print-plan">
            <div className="print-heading">
              <h2>{s.title}</h2>
              <p>{s.date} · Practice plan</p>
            </div>
            {s.plan.length === 0 && (
              <p className="muted">No activities planned yet.</p>
            )}
            {s.plan.map((row, i) => (
              <section className="plan-row" key={row.id}>
                <div className="plan-number">{i + 1}</div>
                <div>
                  <fieldset disabled={!canEditPlan} className="entry-fields">
                    <label className="field">
                      Activity {i + 1}
                      <input
                        value={shootingPlanName(row)}
                        maxLength={100}
                        onChange={(e) =>
                          onChange({
                            ...s,
                            plan: s.plan.map((r) =>
                              r.id === row.id
                                ? { ...r, name: e.target.value }
                                : r,
                            ),
                          })
                        }
                      />
                    </label>
                    <details className="plan-item-options">
                      <summary>{row.minutes ? row.minutes + " min · " : ""}Edit details</summary>
                      <div className="plan-meta">
                        <label className="field">
                          Minutes
                          <input
                            value={row.minutes}
                            inputMode="numeric"
                            onChange={(e) =>
                              onChange({
                                ...s,
                                plan: s.plan.map((r) =>
                                  r.id === row.id
                                    ? { ...r, minutes: e.target.value }
                                    : r,
                                ),
                              })
                            }
                          />
                        </label>
                        {s.plan.length > 1 && <>
                        <button
                          type="button"
                          disabled={i === 0}
                          onClick={() => {
                            const plan = [...s.plan];
                            [plan[i - 1], plan[i]] = [plan[i], plan[i - 1]];
                            onChange({ ...s, plan });
                          }}
                        >
                          Move earlier
                        </button>
                        <button
                          type="button"
                          disabled={i === s.plan.length - 1}
                          onClick={() => {
                            const plan = [...s.plan];
                            [plan[i + 1], plan[i]] = [plan[i], plan[i + 1]];
                            onChange({ ...s, plan });
                          }}
                        >
                          Move later
                        </button>
                        </>}
                      </div>
                      <label className="field">
                        Coach’s instructions
                        <textarea
                          rows={3}
                          value={row.instructions}
                          maxLength={4000}
                          placeholder="Instructions not supplied"
                          onChange={(e) =>
                            onChange({
                              ...s,
                              plan: s.plan.map((r) =>
                                r.id === row.id
                                  ? { ...r, instructions: e.target.value }
                                  : r,
                              ),
                            })
                          }
                        />
                      </label>
                    </details>
                    <div className="print-item-details">
                      {row.minutes && <p>{row.minutes} min</p>}
                      {row.instructions && <p>{row.instructions}</p>}
                    </div>
                  </fieldset>
                  {!shared && recordDrill(row)}
                </div>
              </section>
            ))}
          </div>
          <fieldset disabled={!canEditPlan} className="entry-fields">
            <details>
              <summary>Practice notes</summary>
              <label className="field">
                Practice instructions (optional)
                <textarea
                  value={s.protocol}
                  maxLength={4000}
                  onChange={(e) => onChange({ ...s, protocol: e.target.value })}
                />
              </label>
            </details>
          </fieldset>
        </>
      )}
      {!historicalOnly && (tab === "Plan" || tab === "Results") && (
        <section className="practice-timeline" aria-label="Practice timeline">
          <h2>Practice timeline</h2>
          {timeline.length > 0 ? (
            <ol className="ledger-rows">
              {timeline.map((item) => (
                <li key={item.id} className="observation">
                  <strong>{item.name}</strong>
                  {item.scope !== undefined && (
                    <button
                      type="button"
                      aria-expanded={viewRun === item.scope}
                      onClick={() =>
                        setViewRun(viewRun === item.scope ? null : item.scope!)
                      }
                    >
                      {viewRun === item.scope
                        ? "Close shooting results"
                        : "View shooting results"}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">Completed activities appear here as practice happens.</p>
          )}
          {tab === "Plan" && focusedRun && (
            <SpotShooting key={focusedRun.scope} session={s} startRun={focusedRun.run} occurrence={focusedRun.drill} />
          )}
          {tab === "Plan" && (!shared || !!onAddActivity) && (
            <details>
              <summary>Log a completed activity</summary>
              <form
                className="actions"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addActivity();
                }}
              >
                <label className="field">
                  Completed activity
                  <input
                    list={planNamesID}
                    maxLength={100}
                    value={activity}
                    disabled={addingActivity}
                    onChange={(e) => setActivity(e.target.value)}
                    placeholder="e.g. Stretches"
                  />
                </label>
                <datalist id={planNamesID}>
                  {[
                    ...new Set(
                      s.plan
                        .filter((p) => !shootingOccurrence(p))
                        .map((p) => p.name.trim())
                        .filter(Boolean),
                    ),
                  ].map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                <button disabled={!activityName || addingActivity}>
                  {addingActivity ? "Logging…" : "Log completed activity"}
                </button>
                {activityIssue && <Notice error>{activityIssue}</Notice>}
              </form>
            </details>
          )}
        </section>
      )}
      {tab === "Shooting" && legacyShooting && (
        <div className="actions" role="group" aria-label="Shooting drill">
          <button
            type="button"
            aria-pressed={!spotMode}
            onClick={() => setSpotMode(false)}
          >
            Nine-spot shooting
          </button>
          <button
            type="button"
            aria-pressed={spotMode}
            onClick={() => setSpotMode(true)}
          >
            Shooting drills
          </button>
        </div>
      )}
      {tab === "Shooting" && spotMode && (
        <>
          {!shared && plannedDrills.map((row) => <div className="actions" key={row.id}>
            <span>Activity {s.plan.indexOf(row) + 1} · {shootingPlanName(row)}</span>
            {recordDrill(row)}
          </div>)}
          {(!plannedDrills.length || hasLegacyRun) && (
            shared && onOpenHoop ? (
              <button className="primary" type="button" onClick={() => onOpenHoop()}>
                {plannedDrills.length ? "Resume earlier hoop run" : "Record 12 minute shooting"}
              </button>
            ) : !shared && canRecord ? <SpotShooting key={s.id} session={s} onChange={onChange} /> : null
          )}
          {shared && !onOpenHoop && <p>{hoopNeedsSave
            ? "Save the practice to start recording."
            : "A coach or manager can record shooting."}</p>}
        </>
      )}
      {((tab === "Shooting" && !spotMode) ||
        tab === "FT conditioning" ||
        tab === "Collection") && (
        <>
          {!selected ? (
            <Empty title="Include your players first">
              {shared
                ? "No team players are available. Ask the team owner to check the team roster."
                : "Add players in Settings, then include them in this practice."}
            </Empty>
          ) : (
            <>
              <label className="field player-select">
                Player
                <select
                  value={selected.id}
                  onChange={(e) => setPlayer(e.target.value)}
                >
                  {s.players.map((p) => (
                    <option key={p.id} value={p.id}>
                      #{p.number} {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {tab === "Shooting" && (
                <>
                  <div className="section-heading">
                    <h2>Nine-spot shooting</h2>
                    <span className="badge">Player-attributed</span>
                  </div>
                  <p>
                    Enter observed makes and attempts at each coach-defined
                    spot. Blank is unentered; 0 is an observation.
                  </p>
                  {!s.protocol && (
                    <Notice>
                      This practice used the earlier nine-spot drill.
                    </Notice>
                  )}
                  <div className="nine-spots">
                    {s.spots.map((name, i) => (
                      <section key={i}>
                        <div className="station-title">
                          <span>{String(i + 1).padStart(2, "0")}</span>
                          <h3>{name || "Spot name not entered"}</h3>
                        </div>
                        <Count
                          label={`${name} makes`}
                          value={pair(String(i)).made}
                          onChange={(v) =>
                            changePair(String(i), {
                              ...pair(String(i)),
                              made: v,
                            })
                          }
                        />
                        <Count
                          label={`${name} attempts`}
                          value={pair(String(i)).attempts}
                          onChange={(v) =>
                            changePair(String(i), {
                              ...pair(String(i)),
                              attempts: v,
                            })
                          }
                        />
                        <p className="muted">{percent(pair(String(i)))}</p>
                      </section>
                    ))}
                  </div>
                </>
              )}
              {tab === "FT conditioning" && (
                <>
                  <h2>Free-throw conditioning</h2>
                  <p>
                    Observed makes and attempts for {selected.name}. Follow the
                    coach’s conditioning instructions in Plan.
                  </p>
                  <div className="field-grid">
                    <Count
                      label="Free-throw makes"
                      value={s.ft[selected.id]?.made ?? ""}
                      onChange={(v) =>
                        onChange({
                          ...s,
                          ft: {
                            ...s.ft,
                            [selected.id]: {
                              ...(s.ft[selected.id] ?? {
                                made: "",
                                attempts: "",
                              }),
                              made: v,
                            },
                          },
                        })
                      }
                    />
                    <Count
                      label="Free-throw attempts"
                      value={s.ft[selected.id]?.attempts ?? ""}
                      onChange={(v) =>
                        onChange({
                          ...s,
                          ft: {
                            ...s.ft,
                            [selected.id]: {
                              ...(s.ft[selected.id] ?? {
                                made: "",
                                attempts: "",
                              }),
                              attempts: v,
                            },
                          },
                        })
                      }
                    />
                  </div>
                  <p>
                    {percent(s.ft[selected.id] ?? { made: "", attempts: "" })}
                  </p>
                </>
              )}
              {tab === "Collection" && (
                <>
                  <h2>Record activity stats</h2>
                  <label className="field">
                    Template
                    <select
                      value={chosen}
                      onChange={(e) => {
                        setChosen(e.target.value);
                        setValues({});
                        setNote("");
                      }}
                    >
                      <option value="" disabled>Choose an activity</option>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {t && (
                    <>
                      <Notice>
                        {t.definition ||
                          "Add what counts for this template in Settings."}{" "}
                      </Notice>
                      {t.kind === "count" || t.kind === "timed" ? (
                        <Count
                          label={
                            t.kind === "timed"
                              ? "Event time (seconds)"
                              : "Count"
                          }
                          value={values.count ?? ""}
                          onChange={(v) => setValues({ ...values, count: v })}
                        />
                      ) : t.kind === "makes" ? (
                        <div className="field-grid">
                          <Count
                            label="Makes"
                            value={values.made ?? ""}
                            onChange={(v) => setValues({ ...values, made: v })}
                          />
                          <Count
                            label="Attempts"
                            value={values.attempts ?? ""}
                            onChange={(v) =>
                              setValues({ ...values, attempts: v })
                            }
                          />
                        </div>
                      ) : null}
                      <label className="field">
                        Observation note
                        <textarea
                          value={note}
                          maxLength={4000}
                          onChange={(e) => setNote(e.target.value)}
                        />
                      </label>
                      <button
                        type="button"
                        className="primary"
                        onClick={addObservation}
                      >
                        {editing
                          ? "Save observation correction"
                          : "Add observation"}
                      </button>
                    </>
                  )}
                  {issue && <Notice error>{issue}</Notice>}
                  <div className="actions">
                    <button
                      type="button"
                      disabled={!generalObservations.length}
                      onClick={() => {
                        const last = generalObservations.at(-1);
                        if (!last) return;
                        const before = s.observations.find(
                          (o) => o.id === last.supersedes,
                        );
                        onChange({
                          ...s,
                          observations: [
                            ...s.observations,
                            {
                              ...(before ?? last),
                              id: id(),
                              supersedes: last.id,
                              withdrawn: before ? !!before.withdrawn : true,
                              correctedAt: new Date().toISOString(),
                            },
                          ],
                        });
                      }}
                    >
                      Undo last observation change
                    </button>
                    <span className="muted">
                      {generalObservations.length} changes, including
                      corrections
                    </span>
                  </div>
                  <div className="ledger-rows">
                    {visibleObservations.map((o) => (
                      <div className="observation" key={o.id}>
                        <div>
                          <strong>{o.template.name}</strong>
                          <small>
                            {s.players.find((p) => p.id === o.playerID)?.name ??
                              "Team"}{" "}
                            ·{" "}
                            {Object.entries(o.values)
                              .map(
                                ([k, v]) =>
                                  `${k === "made" ? "Makes" : k === "attempts" ? "Attempts" : o.template.kind === "timed" ? "Time (seconds)" : "Count"}: ${shown(v)}`,
                              )
                              .join(" / ")}{" "}
                            · {o.note}
                          </small>
                          <details>
                            <summary>Rule used</summary>
                            <p>
                              {o.template.definition} · Rule version{" "}
                              {o.template.version}
                            </p>
                          </details>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setChosen(o.template.id);
                            setValues(o.values);
                            setNote(o.note);
                            setPlayer(o.playerID ?? "");
                            setEditing(o.id);
                          }}
                        >
                          Correct observation
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onChange({
                              ...s,
                              observations: [
                                ...s.observations,
                                {
                                  ...o,
                                  id: id(),
                                  supersedes: o.id,
                                  withdrawn: true,
                                  correctedAt: new Date().toISOString(),
                                },
                              ],
                            })
                          }
                        >
                          Withdraw with history
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
      {tab === "Results" && (
        <>
          <div className="section-heading">
            <h2>Practice observations</h2>
            <label className="field">
              Player
              <select
                value={resultPlayer}
                onChange={(e) => setResultPlayer(e.target.value)}
              >
                <option value="all">All included players</option>
                {s.players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · #{p.number}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Notice>
            {provenance} Percentages use the makes and attempts entered.
          </Notice>
          {dailyRun && !historicalOnly && (
            <SpotShooting key={dailyRun.scope} session={s} playerFilter={resultPlayer}
              startRun={dailyRun.run} occurrence={dailyRun.drill} />
          )}
          {(legacyShooting || legacyFT) && (
            <Scroller label="Practice shooting results">
              <table>
                <thead>
                  <tr>
                    <th>Player</th>
                    {legacyShooting &&
                      s.spots.map((spot, i) => (
                        <th key={i}>
                          {spot || `Spot ${i + 1}`}
                          <small>Made / attempted</small>
                        </th>
                      ))}
                    {legacyFT && <th>FT made / attempted</th>}
                  </tr>
                </thead>
                <tbody>
                  {resultPlayers.map((p) => (
                    <tr key={p.id}>
                      <th scope="row">
                        {p.name}
                        <small>#{p.number}</small>
                      </th>
                      {legacyShooting &&
                        s.spots.map((_, i) => {
                          const a = s.shooting[p.id]?.[String(i)];
                          return (
                            <td key={i}>
                              {shown(a?.made)} / {shown(a?.attempts)}
                              <small>
                                {percent(a ?? { made: "", attempts: "" })}
                              </small>
                            </td>
                          );
                        })}
                      {legacyFT && (
                        <td>
                          {shown(s.ft[p.id]?.made)} /{" "}
                          {shown(s.ft[p.id]?.attempts)}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </Scroller>
          )}
          {(!historicalOnly || resultObservations.length > 0) && <h3>Other activity results</h3>}
          {resultObservations.length === 0 ? (
            historicalOnly ? null : <p className="muted">No observations entered.</p>
          ) : (
            resultObservations.map((o) => (
              <p key={o.id}>
                {o.template.name} ·{" "}
                {s.players.find((p) => p.id === o.playerID)?.name ?? "Team"} ·{" "}
                {Object.entries(o.values)
                  .map(
                    ([k, v]) =>
                      `${k === "made" ? "Makes" : k === "attempts" ? "Attempts" : o.template.kind === "timed" ? "Time (seconds)" : "Count"}: ${shown(v)}`,
                  )
                  .join(", ")}{" "}
                · {o.note || "No note"} · Rule used: {o.template.definition}
              </p>
            ))
          )}
        </>
      )}
    </>
  );
}
