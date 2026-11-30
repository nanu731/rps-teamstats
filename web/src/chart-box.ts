import {
  BOX_SHOTS,
  type Capture,
  type Manual,
  type Session,
  type Values,
} from "./domain.ts";

const emptyShooting = () =>
  Object.fromEntries(
    ["points", ...BOX_SHOTS.flatMap((s) => [s.made, s.missed])].map((k) => [
      k,
      "0",
    ]),
  );
/** Use currentEvents(journal) or one accepted snapshot, never journal revisions. */
export function chartShooting(
  events: Capture[],
  roster: { id: string }[] = [],
): Record<string, Values> {
  const rows: Record<string, Values> = Object.create(null);
  const seen = new Set<string>();
  for (const e of events) {
    if (seen.has(e.id))
      throw Error(
        "A shot appears twice. Reload the chart before using its totals.",
      );
    seen.add(e.id);
    if (
      e.team !== "ours" ||
      !e.playerID ||
      e.kind === "event" ||
      e.made === null
    )
      continue;
    const shot = BOX_SHOTS.find((s) => s.points === e.value);
    if (!shot || (e.kind === "freeThrow") !== (e.value === 1))
      throw Error("This shot has an invalid point value.");
    const row = (rows[e.playerID] ??= emptyShooting());
    const field = e.made ? shot.made : shot.missed;
    row[field] = String(Number(row[field]) + 1);
    if (e.made) row.points = String(Number(row.points) + e.value);
  }
  if (Object.keys(rows).length)
    for (const p of roster) rows[p.id] ??= emptyShooting();
  return rows;
}

export function canStartChartBox(s: Session) {
  const fields = [
    "points",
    ...BOX_SHOTS.flatMap((shot) => [shot.made, shot.missed, shot.attempted]),
  ];
  return (
    s.kind === "game" &&
    !s.changes.some((c) =>
      [c.before, c.after].some(
        (e) => e && e.team === "ours" && e.kind !== "event",
      ),
    ) &&
    !Object.values(s.manual.box).some((v) => fields.some((f) => !!v[f]))
  );
}

export function withCourtShooting(
  manual: Manual,
  rows: Record<string, Values>,
): Manual {
  const box = { ...manual.box };
  for (const [id, values] of Object.entries(rows))
    box[id] = { ...box[id], ...values };
  return { ...manual, box };
}
