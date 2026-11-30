import { DialogBack, ActionDialog } from "./Dialog.tsx";
import { useRef, useState } from "react";
import { entryError, type PlanItem } from "./domain.ts";
import { parseShootingHoop, shootingHoopLabel } from "./practice-shooting.ts";
import { CoreServer, ServerError } from "./server.ts";
import type { PracticeFinishStatus } from "./SharedSpotRecorder.tsx";

export function PracticeEnd({ server, team, practice, date, status, canEnd, disabled, plan, openStation, refresh, denied }: {
  server: CoreServer;
  team: string;
  practice: string;
  date: string;
  status?: PracticeFinishStatus;
  canEnd: boolean;
  disabled: boolean;
  plan: PlanItem[];
  openStation?: (key: string) => void;
  refresh: () => Promise<void>;
  denied: () => void;
}) {
  const [review, setReview] = useState<PracticeFinishStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const gate = useRef(false);

  async function end(approved?: PracticeFinishStatus) {
    if (disabled || gate.current) return;
    gate.current = true;
    setBusy(true);
    setError("");
    try {
      const latest = approved ?? await server.command<PracticeFinishStatus>(team, "web_practice_finish_status", { p_session_id: practice });
      if (latest.ended_at) {
        setReview(null);
      } else if (!approved) {
        setReview(latest);
        return;
      } else {
        await server.command(team, "web_end_practice", {
          p_session_id: practice, p_expected_revision: latest.revision, p_allow_pending: latest.pending_hoops.length > 0,
          p_expected_pending: approved?.pending_hoops ?? [],
        });
        setReview(null);
      }
      await refresh();
    } catch (e) {
      setReview(null);
      if (e instanceof ServerError && ["401", "403", "42501", "account_changed"].includes(e.code)) denied();
      else {
        setError(e instanceof ServerError && e.code === "PT409"
          ? "The practice changed. Tap End practice again to check the latest hoop saves."
          : entryError(e));
        await refresh().catch(() => {});
      }
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }

  const ended = Boolean(status?.ended_at);
  const waiting = ended ? status?.pending_hoops ?? [] : review?.pending_hoops ?? [];
  if (!canEnd && !ended) return null;
  if (ended && !waiting.length) return null;
  const hoopStatus = !!waiting.length && <div role="status">
      <h3>Waiting for hoop saves</h3>
      <p>{ended ? "This report shows the shots saved so far. It updates as each hoop checks in." :
        "These hoops may have shots waiting to save on another iPad. You can wait or end practice with the saved shots."}</p>
      <ul>{waiting.map(key => {
        const drill = parseShootingHoop(key)?.drill;
        const index = drill ? plan.findIndex(row => row.id === drill.id) : -1;
        return <li key={key}>{shootingHoopLabel(key)}{index >= 0 && " · Activity " + (index + 1)}
          {ended && openStation && <button type="button" disabled={disabled} onClick={() => openStation(key)}>Open hoop</button>}
        </li>;
      })}</ul>
    </div>;
  return <section aria-label={ended ? "Hoop saves" : "Finish practice"} className="practice-end">
    {ended && hoopStatus}
    {error && <p role="alert">{error}</p>}
    {!ended && canEnd && <button type="button" className="primary" disabled={disabled} aria-disabled={busy || disabled} onClick={() => void end()}>
      {busy && !review ? "Checking hoop saves…" : "End practice"}
    </button>}
    {review && !ended && <ActionDialog title={`End practice for ${date}?`} onClose={() => { if (!busy) setReview(null); }}>
      {hoopStatus || <p>The team will see the practice report.</p>}
      <div className="actions">
        <DialogBack disabled={busy}>Keep practice open</DialogBack>
        <button type="button" className="primary" disabled={disabled || busy} onClick={() => void end(review)}>
          {busy ? "Ending practice…" : waiting.length ? "End with saved shots" : "Confirm end practice"}
        </button>
      </div>
    </ActionDialog>}
  </section>;
}
