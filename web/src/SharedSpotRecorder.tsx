import { confirmAction } from "./Dialog.tsx";
import { useEffect, useRef, useState } from "react";
import {
  emptyLedger,
  entryError,
  id,
  validateLedger,
  type Observation,
  type Session,
} from "./domain.ts";
import { CoreServer, ServerError } from "./server.ts";
import { SpotShooting, isSpotObservation } from "./SpotShooting.tsx";
import { download } from "./ui.tsx";
import { isShootingFinished, parseShootingHoop, shootingFormats, shootingHoop, shootingHoopLabel, type ShootingOccurrence } from "./practice-shooting.ts";

export type PracticeFinishStatus = {
  ended_at: string | null;
  revision: number;
  pending_hoops: string[];
  legacy_hoops?: string[];
  confirmed_hoops: string[];
  hoop_versions: Record<string, string>;
};

type Batch = {
  hoop: string;
  expected: number;
  rows: Observation[];
  operation: string;
  sent: boolean;
  shareOnSave?: boolean;
  finish?: boolean;
  hoopVersion?: string;
};

export function SharedSpotRecorder({
  session,
  server,
  team,
  canManage,
  shareOnSave,
  finishStatus,
  claims,
  actor,
  revision,
  initialHoop,
  occurrence,
  storageKey,
  back,
  refresh,
}: {
  session: Session;
  server: CoreServer;
  team: string;
  canManage: boolean;
  shareOnSave: boolean;
  finishStatus?: PracticeFinishStatus | null;
  claims?: Record<string, boolean>;
  actor: string;
  revision: number;
  initialHoop?: string;
  occurrence?: ShootingOccurrence;
  storageKey: string;
  back: () => void;
  refresh: () => Promise<void>;
}) {
  const [deviceID] = useState(() => {
    try {
      const item = storageKey + ":device";
      const saved = sessionStorage.getItem(item);
      if (saved) return saved;
      const created = id();
      sessionStorage.setItem(item, created);
      return created;
    } catch { return ""; }
  });
  const [batch, setBatch] = useState<Batch | null>(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return null;
      const value = JSON.parse(raw) as Batch;
      if (
        !value ||
        typeof value.hoop !== "string" ||
        parseShootingHoop(value.hoop)?.key !== value.hoop ||
        typeof value.operation !== "string" ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
          value.operation,
        ) ||
        !Number.isSafeInteger(value.expected) ||
        value.expected < 0 ||
        typeof value.sent !== "boolean" ||
        (value.shareOnSave !== undefined && typeof value.shareOnSave !== "boolean") ||
        (value.finish !== undefined && typeof value.finish !== "boolean") ||
        (value.hoopVersion !== undefined && typeof value.hoopVersion !== "string") ||
        !Array.isArray(value.rows) ||
        !value.rows.length || value.rows.length > 100 ||
        value.rows.some(
          (row) =>
            !row ||
            !row.template ||
            !isSpotObservation(row) ||
            typeof row.note !== "string" ||
            row.note.split(" · ")[0] !== value.hoop ||
            !row.values ||
            typeof row.values !== "object" ||
            Array.isArray(row.values),
        )
      )
        throw Error();
      const known = new Set(session.observations.map((o) => o.id));
      validateLedger({
        ...emptyLedger(),
        sessions: [
          {
            ...session,
            observations: [
              ...session.observations,
              ...value.rows.filter((o) => !known.has(o.id)),
            ],
          },
        ],
      });
      return value;
    } catch {
      return { hoop: "", expected: 0, rows: [], operation: "", sent: true };
    }
  });
  const hasHeldChanges = !!batch;
  useEffect(() => {
    if (!hasHeldChanges) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasHeldChanges]);
  const requested = initialHoop ?? shootingHoop("Hoop 1", 1, occurrence);
  const [opened] = useState(() => parseShootingHoop(batch?.hoop || requested));
  const [resume, setResume] = useState(() =>
    batch?.operation && batch.hoop !== requested ? parseShootingHoop(requested) : undefined,
  );
  const [drill, setDrill] = useState(opened?.drill);
  const [backupStarted, setBackupStarted] = useState(false);
  const focusStation = useRef(false);
  const [hoop, setHoop] = useState(opened?.hoop ?? "Hoop 1");
  const [run, setRun] = useState(opened?.run ?? 1);
  const [busy, setBusy] = useState(false),
    gate = useRef(false);
  const [notice, setNotice] = useState("");
  const key = shootingHoop(hoop, run, drill);
  const stationLabel = shootingHoopLabel(key);
  const anotherRecorder = claims?.[key] === false;
  const confirmed = session.observations.filter(
    (o) => isSpotObservation(o) && o.note.split(" · ")[0] === key,
  );
  const signedOff = !!finishStatus?.confirmed_hoops.includes(key);
  const waitingForClaim = !!batch && confirmed.length === 0;
  const epoch = finishStatus?.hoop_versions[key];
  const owned = claims?.[key] === true;
  const [boundTo, setBoundTo] = useState("");
  const [deviceError, setDeviceError] = useState("");
  const [retryDevice, setRetryDevice] = useState(0);
  const [adopt, setAdopt] = useState("");
  const binding = key + "/" + (epoch ?? "");
  const needsAdoption = !!finishStatus?.legacy_hoops?.includes(key) && adopt !== binding;
  const needsDevice = owned && !signedOff && !!epoch && boundTo !== binding;
  useEffect(() => {
    if (!needsDevice || needsAdoption || !deviceID) return;
    let active = true;
    setDeviceError("");
    server.command<PracticeFinishStatus>(team, "web_claim_practice_device", {
      p_session_id: session.id, p_hoop: key, p_device_id: deviceID,
    }).then(state => {
      if (!active) return;
      if (!state.pending_hoops.includes(key) || state.hoop_versions[key] !== epoch)
        throw Error("This hoop changed. Return to the practice and reopen it.");
      setBoundTo(binding);
    }).catch(error => {
      if (active) setDeviceError(error instanceof ServerError && ["PT409", "409"].includes(error.code)
        ? "Another iPad is recording this hoop. Save and finish on that iPad first."
        : "Couldn’t verify this iPad for recording. Reconnect and try again.");
    });
    return () => { active = false; };
  }, [needsDevice, needsAdoption, deviceID, server, team, session.id, key, epoch, binding, retryDevice]);
  const practiceEnded = !!finishStatus?.ended_at;
  const closedForNewHoops = practiceEnded && confirmed.length === 0;
  const cannotEdit = !deviceID || needsDevice || busy || batch?.sent || batch?.finish || anotherRecorder || waitingForClaim ||
    (shareOnSave && (!finishStatus || closedForNewHoops));
  async function backToPractice() {
    if (!batch || await confirmAction(
      "Leave with changes waiting to save?",
      "Keep this tab open. Return here to save your changes so the team can see them.",
      "Leave practice recorder",
      "Keep recording",
    )) back();
  }
  const known = new Set(session.observations.map((o) => o.id));
  const local = batch?.rows.filter((o) => !known.has(o.id)) ?? [];
  const displayed = {
    ...session,
    observations: [...session.observations, ...local],
  };
  function keep(value: Batch | null) {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
    setBatch(value);
  }
  function record(next: Session): string | void {
    if (gate.current || cannotEdit || signedOff || practiceEnded)
      return "Check the hoop’s save or assignment before recording more changes.";
    const added = next.observations.slice(displayed.observations.length);
    if (!added.length) return;
    try {
      if (shareOnSave && !confirmed.length && !navigator.onLine)
        throw Error("Connect to the internet to start this hoop. Once it is ready, you can record offline.");
      const sharedBatch = batch ? batch.shareOnSave === true : shareOnSave;
      const finishing = sharedBatch && added.some(row => row.template.id.endsWith("daa02") && isShootingFinished(row.note, row.values.count));
      const pending: Batch = {
        finish: finishing,
        hoopVersion: batch?.hoopVersion ?? finishStatus?.hoop_versions[key],
        hoop: key,
        expected: batch?.expected ?? confirmed.length,
        operation: batch?.operation ?? id(),
        shareOnSave: sharedBatch,
        sent: false,
        rows: [...(batch?.rows ?? []), ...added],
      };
      if (pending.rows.length > 100) throw Error("This hoop has 100 held entries. Save them before recording more.");
      keep(pending);
      setNotice(navigator.onLine ? "" : "Offline. Entries held for this account on this tab.");
      if (navigator.onLine && ((!batch && !confirmed.length) || finishing)) void save(pending);
    } catch (e) {
      const message = entryError(e);
      setNotice(message);
      return message;
    }
  }
  function continueToRequested() {
    if (!resume) return "";
    focusStation.current = true;
    setDrill(resume.drill);
    setHoop(resume.hoop);
    setRun(resume.run);
    setResume(undefined);
    return " Continuing to " + shootingHoopLabel(resume.key) + ".";
  }
  async function useSavedHoop() {
    if (gate.current || !(await confirmAction(
      "Use the team’s saved hoop?",
      "Once the team’s saved hoop loads, the entries on this tab will be cleared.",
      "Use saved hoop",
      "Keep local entries",
    ))) return;
    gate.current = true;
    setBusy(true);
    try {
      await refresh();
      keep(null);
      focusStation.current = true;
      setNotice("Team’s saved hoop loaded." + continueToRequested());
    } catch (error) {
      setNotice(entryError(error));
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  async function changeSignoff(reopen: boolean, hoopKey: string, expectedCount: number, version?: string) {
    if (!version) throw Error("Refresh this hoop before confirming its shots.");
    const result = await server.command<PracticeFinishStatus>(team, reopen ? "web_reopen_practice_hoop" : "web_confirm_practice_hoop", {
      p_session_id: session.id, p_hoop: hoopKey, p_expected_count: expectedCount, p_expected_version: version, p_device_id: deviceID,
    });
    if (!(reopen ? result.pending_hoops : result.confirmed_hoops).includes(hoopKey))
      throw Error("The team could not confirm this hoop. Check its status again.");
  }
  async function confirmOrReopen(reopen: boolean) {
    if (gate.current || !deviceID || needsDevice || !finishStatus || anotherRecorder) return;
    if (batch && !reopen) {
      const pending = { ...batch, finish: true };
      try { keep(pending); } catch (error) { setNotice(entryError(error)); return; }
      await save(pending);
      return;
    }
    gate.current = true;
    setBusy(true);
    try {
      await changeSignoff(reopen, key, confirmed.length, finishStatus.hoop_versions[key]);
      await refresh();
      setNotice(reopen ? "Hoop reopened for changes." : "");
    } catch (error) {
      setNotice(entryError(error));
      try { await refresh(); } catch { /* Keep the last confirmed view. */ }
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  async function save(pending: Batch) {
    if (gate.current || !deviceID || (needsDevice && !pending.sent)) return;
    gate.current = true;
    setBusy(true);
    try {
      if (!navigator.onLine) {
        setNotice("Offline. Entries are held here. Reconnect and check this hoop before sending.");
        return;
      }
      type Receipt = { operation_id: string; session: { id: string; updated_at?: string }; count: number };
      let receipt = pending.sent ? await server.command<Receipt | null>(team, "web_session_receipt", {
        p_operation_id: pending.operation,
      }) : null;
      if (!receipt) {
        const state = await server.command<{
          session: { id: string; status: string }; document_scope: string;
          document: { session: Session } | null; spot_hoops?: Record<string, boolean>; practice_finish?: PracticeFinishStatus;
        }>(team, "web_session_state", { p_session_id: session.id });
        const count = state.document?.session.observations.filter(
          (row) => isSpotObservation(row) && row.note.split(" · ")[0] === pending.hoop).length;
        const owner = state.spot_hoops?.[pending.hoop];
        if (state.session.id !== session.id || (!pending.shareOnSave && state.session.status !== "draft") ||
            state.document_scope !== "working" || count !== pending.expected ||
            (pending.hoopVersion && pending.hoopVersion !== state.practice_finish?.hoop_versions[pending.hoop]) ||
            (pending.expected === 0 ? owner === false : owner !== true))
          throw Error("This hoop changed or is no longer yours. Entries remain on this tab for recovery.");
        keep({ ...pending, sent: true });
        receipt = await server.command<Receipt>(team, "web_save_practice_station", {
          p_session_id: session.id, p_hoop: pending.hoop, p_expected_count: pending.expected,
          p_observations: pending.rows, p_command_id: pending.operation, p_device_id: deviceID, p_share: pending.shareOnSave === true,
        });
      }
      if (
        receipt?.operation_id !== pending.operation ||
        receipt.session?.id !== session.id ||
        receipt.count !== pending.expected + pending.rows.length
      )
        throw Error("Save could not be confirmed. Try saving again.");
      if (pending.finish)
        await changeSignoff(false, pending.hoop, receipt.count, pending.hoopVersion ?? finishStatus?.hoop_versions[pending.hoop]);
      await refresh();
      keep(null);
      const savedAt = receipt.session.updated_at ? Date.parse(receipt.session.updated_at) : NaN;
      const when = Number.isFinite(savedAt) ? " · " + new Date(savedAt).toLocaleTimeString() : "";
      const saved = pending.finish ? ""
        : pending.expected === 0 && !resume
        ? stationLabel + " is ready. Record shots on the coach’s call."
        : stationLabel + (pending.shareOnSave ? " saved to practice" : " saved to staff draft") + when + ".";
      setNotice(saved + continueToRequested());
    } catch (e) {
      if (e instanceof ServerError && ["401", "403", "42501", "account_changed"].includes(e.code)) {
        try { await refresh(); } catch { /* The practice loader handles denied access. */ }
      }
      if (
        pending.expected === 0 &&
        e instanceof ServerError &&
        ["42501", "PT409", "409"].includes(e.code)
      ) {
        setNotice(
          "This hoop could not be claimed. Your group selection is still on this tab. Open Recover hoop entries to download it or clear the local copy and reload the team’s hoop." +
            (canManage
              ? " For a handoff, choose Change hoop recorder after reloading."
              : ""),
        );
      } else if (e instanceof ServerError && e.code === "PGRST202") {
        setNotice("Shared hoop recording is unavailable. Your entries are kept in this tab. Retry saving once recording is available.");
      } else setNotice(entryError(e));
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  async function takeOver() {
    if (
      !canManage ||
      gate.current ||
      batch ||
      !confirmed.length ||
      !(await confirmAction(
        `Take over ${key}?`,
        "Ask the other manager to save their shots first. Only you will be able to save new entries at this hoop.",
        "Take over hoop",
      ))
    )
      return;
    setBusy(true);
    gate.current = true;
    try {
      const receipt = await server.command<{
        session_id: string;
        hoop: string;
        recorder_user_id: string;
      }>(team, "web_take_over_spot_hoop", {
        p_session_id: session.id,
        p_hoop: key,
        p_expected_revision: revision,
      });
      if (
        receipt?.session_id !== session.id ||
        receipt.hoop !== key ||
        receipt.recorder_user_id !== actor
      )
        throw Error(
          "Handoff could not be confirmed. Reload the practice before continuing.",
        );
      await refresh();
      setNotice("You’re recording at " + stationLabel + ".");
    } catch (e) {
      if (e instanceof ServerError && ["PT409", "409"].includes(e.code)) {
        try {
          await refresh();
          setNotice(
            "This practice changed. Check the latest entries, then try the handoff again.",
          );
        } catch (refreshError) {
          setNotice(entryError(refreshError));
        }
      } else setNotice(entryError(e));
    } finally {
      setBusy(false);
      gate.current = false;
    }
  }
  if (batch && !batch.operation)
    return (
      <section>
        <h2>Hoop draft needs recovery</h2>
        <p>The saved copy in this tab could not be opened.</p>
        <button disabled={busy} onClick={() => {
          try {
            const raw = sessionStorage.getItem(storageKey);
            if (raw === null) throw Error("No local copy could be read.");
            download("hoop-draft.json", raw);
            setBackupStarted(true);
            setNotice("Keep the downloaded copy before using the team’s saved hoop.");
          } catch (error) {
            setNotice(entryError(error));
          }
        }}>
          Download saved copy
        </button>
        {backupStarted && <button disabled={busy} onClick={() => void useSavedHoop()}>
          Use team’s saved hoop
        </button>}
        <button disabled={busy} onClick={backToPractice}>Back to practice</button>
        <p role="status">{busy ? "Loading the team’s saved hoop…" : notice}</p>
      </section>
    );
  const stations = session.observations.filter(isSpotObservation)
    .flatMap((o) => {
      const parsed = parseShootingHoop(o.note);
      return parsed && (drill ? parsed.drill?.id === drill.id : !parsed.drill) ? [parsed] : [];
    });
  const runs = [...new Set([1, run, ...stations.map((station) => station.run)])].sort((a, b) => a - b);
  const highest = Math.min(99, Math.max(3, Number(hoop.slice(5)), ...stations.map((station) => Number(station.hoop.slice(5)))));
  const latest = runs.at(-1)!;
  const completed = session.observations.some(
    (o) => o.template.id.endsWith("daa02") &&
      o.note === shootingHoop(hoop, latest, drill) && isShootingFinished(o.note, o.values.count),
  );
  const stationStarted = displayed.observations.some((o) => isSpotObservation(o) && o.note === key);
  return (
    <section className="shared-shooting">
      <button type="button" className="back" disabled={busy} onClick={backToPractice}>
        Back to practice
      </button>
      <header className="station-heading"><h2 tabIndex={-1} ref={(heading) => {
        if (heading && focusStation.current) {
          focusStation.current = false;
          heading.focus();
        }
      }}>{session.title}</h2>
      {drill && <p>{shootingFormats[drill.format].title} · Activity {session.plan.findIndex((row) => row.id === drill.id) + 1}</p>}
      </header>
      {resume && <p>
        Check {stationLabel} before opening {shootingHoopLabel(resume.key)}.
        Your held changes stay with {stationLabel}.
      </p>}
      <details className="station-setup" open={!stationStarted || anotherRecorder || Boolean(batch?.sent)}>
        <summary>Recording station · {stationLabel}</summary>
        <fieldset className="entry-fields" disabled={!!batch || busy}>
          <label>
            Hoop{" "}
            <select
              value={hoop}
              onChange={(e) => {
                setHoop(e.target.value);
                setNotice("");
              }}
            >
              {Array.from(
                { length: Math.min(99, highest + 1) },
                (_, i) => "Hoop " + (i + 1),
              ).map((h) => (
                <option key={h}>{h}</option>
              ))}
            </select>
          </label>
          {!drill && (runs.length > 1 || completed) && (
            <label>
              Drill run{" "}
              <select
                value={run}
                onChange={(e) => {
                  setRun(Number(e.target.value));
                  setNotice("");
                }}
              >
                {runs.map((n) => (
                  <option key={n} value={n}>
                    Run {n}
                  </option>
                ))}
                {completed && <option value={latest + 1}>Repeat drill</option>}
              </select>
            </label>
          )}
        </fieldset>
        {canManage && claims?.[key] !== true && confirmed.length > 0 && (
          <details>
            <summary>Change hoop recorder</summary>
            <button
              type="button"
              disabled={busy || !!batch}
              onClick={() => void takeOver()}
            >
              Take over this hoop
            </button>
          </details>
        )}
        {batch && !busy && (
          <details>
            <summary>Recover hoop entries</summary>
            <button
              onClick={() =>
                download("hoop-entries.json", JSON.stringify(batch, null, 2))
              }
            >
              Download entries
            </button>
            <button onClick={() => void useSavedHoop()}>
              Clear local copy and reload
            </button>
          </details>
        )}
      </details>
      {anotherRecorder && (
        <p>
          Another manager is recording at this hoop.
          {canManage
            ? " To switch recorders, use Change hoop recorder."
            : " Choose your hoop to record."}
        </p>
      )}
      <fieldset
        disabled={cannotEdit}
        className="entry-fields"
      >
        <SpotShooting
          key={key}
          hoopKey={key}
          session={displayed}
          onChange={record}
          hoopConfirmed={signedOff || (practiceEnded && stationStarted)}
        />
      </fieldset>
      {shareOnSave && !finishStatus && <p role="status">Hoop status unavailable. <button type="button" disabled={busy} onClick={() => void refresh().catch(e => setNotice(entryError(e)))}>Check hoop status</button></p>}
      {!deviceID && <p role="alert">Turn on browser storage to record safely on this iPad.</p>}
      {needsDevice && <p role="status">{needsAdoption
        ? <>This hoop started in an older version. Save shots on the original iPad before choosing this one. <button type="button" onClick={() => setAdopt(binding)}>Use this iPad</button></>
        : deviceError
          ? <>{deviceError} <button type="button" onClick={() => setRetryDevice(n => n + 1)}>Check again</button></>
          : "Checking this iPad’s hoop…"}
      </p>}
      {practiceEnded && !signedOff && <p role="status">{closedForNewHoops
        ? "Practice has ended. Only hoops that started during practice can finish saving."
        : "Practice has ended. Confirm this hoop’s saved shots for the report."}</p>}
      <div className="capture-save capture-recovery">
      <p role="status">
        {busy ? "Checking the hoop with the team…" : notice || (signedOff && !batch ? "This hoop’s shots are confirmed for the practice report." :
          batch?.sent ? "Confirm the last save before recording more shots." :
          confirmed.length ? `Last confirmed hoop activity ${new Date(confirmed.at(-1)!.at).toLocaleString()}.` : "")}
      </p>
        {batch && <p>{shootingHoopLabel(batch.hoop)} · {batch.rows.length} {batch.rows.length === 1 ? "change" : "changes"} held on this tab.</p>}
      {batch && shareOnSave && <p>The report includes these changes once this hoop saves.</p>}
      {(!signedOff || batch) && <button
        type="button"
        className="primary"
        aria-disabled={!batch || busy || !deviceID || (needsDevice && !batch.sent)}
        onClick={() => { if (batch && !busy) void save(batch); }}
      >
        {busy ? "Saving…" : batch?.sent ? "Check hoop save" : "Save hoop to practice"}
      </button>}
      {finishStatus && claims?.[key] && (!batch || batch.shareOnSave) && (!practiceEnded || !signedOff) && (
        <details key={signedOff ? "correct" : "finish"} open={(!!finishStatus.ended_at && !signedOff) || undefined}>
          <summary>{signedOff ? "Correct this hoop" : finishStatus.ended_at ? "Finish this hoop for the report" : "Finished before the last rotation?"}</summary>
          <button type="button" disabled={!deviceID || needsDevice || busy || !!batch?.sent} onClick={() => void confirmOrReopen(signedOff)}>
            {signedOff ? "Reopen this hoop" : "Save and finish this hoop"}
          </button>
        </details>
      )}
      </div>
    </section>
  );
}
