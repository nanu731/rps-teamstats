import { completedActivity, type Observation, type Session } from "./domain.ts";
import { isShootingFinished, parseShootingHoop, shootingFormats, shootingPlanName } from "./practice-shooting.ts";

type Run = NonNullable<ReturnType<typeof parseShootingHoop>>;
export type PracticeActivity = { key: string; name: string; at: string; done?: Observation; run?: Run };

export function practiceActivities(session: Pick<Session, "plan" | "observations">, hoopRecords: Observation[], attemptIDs: Set<string>) {
  const original = new Map<string, Observation>();
  const superseded = new Set<string>();
  for (const row of session.observations) {
    if (row.supersedes) superseded.add(row.supersedes);
    original.set(row.id, row.supersedes ? original.get(row.supersedes) ?? row : row);
  }
  const activities = new Map<string, PracticeActivity>();
  const started = new Set<string>();
  const lastLog = new Map<string, Observation>();
  const planById = new Map(session.plan.map(row => [row.id, row]));
  for (const row of session.observations) {
    if (superseded.has(row.id)) continue;
    const first = original.get(row.id)!;
    if (row.template.id === completedActivity.id) {
      lastLog.set(first.id, row);
      if (!row.withdrawn) {
        activities.set(first.id, { key: first.id, name: row.note, done: row, at: first.at });
      }
    }
  }
  for (const row of hoopRecords) {
    const first = original.get(row.id)!;
    const run = parseShootingHoop(row.note);
    if (!run) continue;
    started.add(run.scope);
    const hoopFinished = row.template.id === "92b0e320-f0e6-44c9-bd56-f9b5e27daa02" &&
      isShootingFinished(row.note, row.values.count);
    if (!attemptIDs.has(row.id) && !hoopFinished) continue;
    const at = hoopFinished ? row.at : first.at;
    const prev = activities.get(run.scope);
    const plan = planById.get(run.scope);
    const name = prev?.name ?? (plan ? shootingPlanName(plan) : shootingFormats[run.drill?.format ?? 12].title);
    activities.set(run.scope, { ...prev, key: run.scope, name, run,
      at: prev && Date.parse(prev.at) < Date.parse(at) ? prev.at : at });
  }
  const actual = [...activities.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { actual, activities, lastLog, started };
}
