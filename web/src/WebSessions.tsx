import { rosterLabels } from "./domain.ts";
import { confirmAction } from "./Dialog.tsx";
import { usePageValue, PageSkeleton } from "./PageMemory.tsx";
import { GameEnd } from "./GameEnd.tsx";
import type { GameSeats } from "./GameAssignments.tsx";
import { GameBoxScore } from "./GameBoxScore.tsx";
import { chartShooting } from "./chart-box.ts";
import { PracticeEnd } from "./PracticeEnd.tsx";
import { SharedSpotRecorder, type PracticeFinishStatus } from "./SharedSpotRecorder.tsx";
import { parseShootingHoop, type ShootingOccurrence } from "./practice-shooting.ts";
import { PracticePlans } from "./PracticePlans.tsx";
import { useEffect, useRef, useState } from "react";
import type { Player, Session, Ledger } from "./domain.ts";
import {
  completedActivity,
  currentEvents,
  currentObservations,
  entryError,
  id,
  newSession,
  validateLedger,
  emptyLedger,
} from "./domain.ts";
import { CoreServer, ServerError } from "./server.ts";
import type { Access, Game } from "./server.ts";
import { Practice } from "./Practice.tsx";
import { CaptureEntry, ShotResults } from "./Capture.tsx";
import {
  Empty,
  Notice,
  Tabs,
  download,
  useUnsavedGuard,
} from "./ui.tsx";

import type { NavigationGuard } from "./ui.tsx";
type WebRow = {
  id: string;
  team_id: string;
  kind: "practice" | "game";
  game_id: string | null;
  box_shooting?: boolean;
  title: string;
  practice_ended_at?: string | null;
  session_date: string;
  revision: number;
  status: "draft" | "submitted" | "published" | "rejected";
  recorder_user_id: string;
  clock_user_id: string;
  assignment_revision: number;
  clock_revision: number;
  clock_period: string;
  clock_seconds: number;
  clock_started_at: string | null;
  current_snapshot_id: string;
  accepted_snapshot_id: string | null;
  edit_requested_by: string | null;
  contributors: string[];
};
function practiceDate(date: string, options: Intl.DateTimeFormatOptions = {weekday:"long", month:"long", day:"numeric", year:"numeric"}) {
  return new Date(date + "T12:00:00").toLocaleDateString("en-US", options);
}

// Two iPads creating the same open practice must choose the same primary key.
async function practiceKey(team: string, date: string, ended: string[]) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode([team, date, ...ended.sort()].join("/")));
  const bytes = new Uint8Array(digest, 0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}
type Document = { schema: 1; session: Omit<Session, "manual" | "clock"> };
type Reply = {
  session: WebRow;
  document: Document | null;
  server_time: string;
  document_scope?: "working" | "accepted" | "unavailable";
  practice_finish?: PracticeFinishStatus;
  spot_hoops?: Record<string, boolean>;
  document_snapshot_id?: string;
  document_revision?: number;
  operation_id?: string;
  visibility?: string;
  receivedAt?: number;
};
type Command = {
  id: string;
  action: string;
  session: string;
  revision: number;
  document: Document | null;
  argument: Record<string, unknown>;
  held?: boolean;
  game?: string | null;
};
const isCreate = (action?: string) => action === "create_shared" || action === "create";
const isSave = (action?: string) => action === "save_shared" || action === "save";

export function sessionDocument(session: Session): Document {
  const { manual, clock, ...snapshot } = session;
  void manual;
  void clock;
  return { schema: 1, session: snapshot };
}
function clockFor(r: Reply): Session["clock"] {
  const row = r.session;
  const started = row.clock_started_at
    ? (r.receivedAt ?? Date.now()) -
      (Date.parse(r.server_time) - Date.parse(row.clock_started_at))
    : null;
  return {
    period: row.clock_period,
    seconds: Number(row.clock_seconds),
    startedAt: started,
    configured: row.clock_revision > 0,
    // Shared remaining time is fractional; the local-only period-length field is unused.
    length: 0,
  };
}
function sessionFor(r: Reply): Session | null {
  if (!r.document) return null;
  const s = {
    ...r.document.session,
    clock: clockFor(r),
    manual: { box: {}, paint: {}, ours: [], opponent: [] },
  };
  const db: Ledger = { ...emptyLedger(), sessions: [s] };
  validateLedger(db);
  return s;
}
function RecordedBox({ session, reconciled }: { session: Session; reconciled: boolean }) {
  const shooting = chartShooting(currentEvents(session.changes));
  const rows = session.players.flatMap((player) => {
    const values = shooting[player.id];
    return values ? [{ ...player, lines: [values] }] : [];
  });
  const points = rows.reduce(
    (total, row) => total + Number(row.lines[0].points),
    0,
  );
  return (
    <details>
      <summary>
        Box score from this chart
        {rows.length > 0
          ? ` · ${points} recorded ${points === 1 ? "point" : "points"}`
          : ""}
      </summary>
      <p>
        {reconciled
          ? "These are the shots recorded on this chart. After both stations are finished, the game report uses these shooting totals."
          : "These totals come from recorded shots. A saved box score takes priority in game results."}
      </p>
      {rows.length ? (
        <GameBoxScore rows={rows} />
      ) : (
        <p>No shots recorded for our players yet.</p>
      )}
    </details>
  );
}

export function WebSessions({
  navigationGuard,
  server,
  team,
  actor,
  access,
  roster,
  displayRoster = roster,
  onDenied,
  chartGame,
  initialPractice,
  initialChartSession,
  initialHoop,
  practiceWork,
  onPracticeList,
  onBackToGame,
}: {
  server: CoreServer;
  team: string;
  actor: string;
  access: Access;
  roster: Player[];
  displayRoster?: Player[];
  onDenied: () => void;
  navigationGuard: NavigationGuard;
  chartGame: Game | null;
  initialPractice?: string;
  initialChartSession?: string;
  initialHoop?: { practice: string; name: string; recover?: boolean };
  practiceWork?: React.ReactNode;
  onPracticeList: (returning: boolean) => void;
  onBackToGame: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const followedSession=useRef("");
  const [chartSeat, setChartSeat] = useState<GameSeats["chart"] | null>(null);
  useEffect(() => {
    let active = true;
    if (!chartGame?.game_roster) return;
    function refresh() {
      server.command<GameSeats>(team, "web_game_seats", {p_game_id: chartGame!.id})
        .then(s => { if (active) setChartSeat(s.chart); })
        .catch(() => { if (active) setChartSeat(null); });
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [server, team, chartGame?.id, actor]);
  const chartAllowed = !chartGame?.game_roster || (chartSeat?.user_id === actor && chartSeat.eligible);
  const [useBoxShooting, setUseBoxShooting] = useState(true);
  const [station, setStation] = useState<{ practice: string; occurrence?: ShootingOccurrence; assignedHoop?: string } | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  const bufferKey = `teamstats-web-session-buffer:${encodeURIComponent(server.namespace)}:${team}:${actor}`;
  const [rows, setRows] = usePageValue<WebRow[]>("practice-list", []),
    [reply, setReply] = useState<Reply | null>(null),
    [base, setBase] = useState<WebRow | null>(null),
    [draft, setDraft] = useState<Session | null>(null),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [receipt, setReceipt] = useState(""),
    [tab, setTab] = useState("Plan"),
    [selected, setSelected] = useState<string | null>(null),
    [title, setTitle] = useState(chartGame?.opponent ?? ""),
    [date, setDate] = useState(
      chartGame?.date ?? new Date().toLocaleDateString("en-CA"),
    ),
    [pending, setPending] = useState<Command | null>(() => {
      try {
        const raw = sessionStorage.getItem(bufferKey + ":pending");
        if (!raw) return null;
        const saved = JSON.parse(raw);
        if (
          saved.actor !== actor ||
          saved.team !== team ||
          !saved.operation?.id ||
          !saved.operation?.session ||
          !Number.isSafeInteger(saved.operation.revision) ||
          !saved.operation.argument || typeof saved.operation.argument !== "object"
        )
          throw Error("Invalid pending marker");
        return saved.operation;
      } catch {
        return {
          id: "unreadable",
          action: "recovery_required",
          session: "",
          revision: 0,
          document: null,
          argument: {},
        };
      }
    }),
    [practicePlayer, setPracticePlayer] = useState(""),
    [assignmentStaff, setAssignmentStaff] = useState<{id: string; label: string; record: boolean}[] | null>(null),
    [assignmentIssue, setAssignmentIssue] = useState(""),
    [recorder, setRecorder] = useState(""),
    [available, setAvailable] = usePageValue("practice-available", false),
    [receiptMissing, setReceiptMissing] = useState(false);
  useUnsavedGuard(navigationGuard, dirty);
  const gate = useRef(false),
    generation = useRef(0),
    dirtyRef = useRef(false),
    rowRef = useRef<WebRow | null>(null);
  const can = (cap: string) =>
    access.is_owner || access.capabilities.includes(cap);
  const shareOnSave = can("sessions.publish");
  const saveAction = shareOnSave ? "save_shared" : "save";
  const fail = (e: unknown) => {
    if (e instanceof ServerError && ["401", "403", "42501", "account_changed"].includes(e.code)) {
      setReply(null);
      setBase(null);
      setDraft(null);
      setRows([]);
      generation.current++;
      onDenied();
    }
    setError(entryError(e));
  };
  const loadList = async () => {
    try {
      await server.access(team);
      const r = await server.rows<WebRow>(
        "web_sessions",
        "*",
        { team_id: team },
        "session_date,id",
      );
      setRows(r);
      setAvailable(true);
    } catch (e) {
      setAvailable(false);
      if (
        e instanceof ServerError &&
        ["42P01", "PGRST205", "42883", "PGRST202"].includes(e.code)
      )
        setError(
          "Team practices and shot charts could not be opened. Try reloading, or ask the team owner for help.",
        );
      else fail(e);
    }
  };
  const state = async (
    sessionID: string,
    replace = true,
    requireReadback = false,
  ) => {
    const gen = ++generation.current;
    if (replace) {
      gate.current = true;
      setBusy(true);
    }
    try {
      await server.access(team);
      const { data, error } = await server.client.rpc("web_session_state", {
        p_team_id: team,
        p_session_id: sessionID,
      });
      if (error) throw new ServerError(error.code);
      const r = data as Reply;
      if (gen !== generation.current) {
        if (requireReadback)
          throw Error(
            "The practice changed during reload. Retry to confirm the saved entries.",
          );
        return;
      }
      validateReply(r);
      if (r.session.id !== sessionID)
        throw Error("These entries belong to a different session. Nothing was loaded.");
      const alreadyOpen = rowRef.current?.id === r.session.id;
      setReply(r);
      rowRef.current = r.session;
      if (replace) {
        const s = sessionFor(r);
        setDraft(s);
        setBase(r.session);
        setDirty(false);
        dirtyRef.current = false;
        if (!alreadyOpen) setTab(s?.kind === "game" ? "Court" : "Plan");
      } else if (r.document_scope === "unavailable") {
        setDraft(null);
        setBase(null);
        setDirty(false);
        dirtyRef.current = false;
      } else if (
        r.document_scope === "accepted" || (!shareOnSave && r.session.status !== "draft") ||
        !dirtyRef.current
      ) {
        if (dirtyRef.current)
          setError((previous) =>
            [
              previous,
              "The view has changed. Only entries available to your account are shown. Check Saved and unsaved entries for a backup before reopening your draft.",
            ]
              .filter(Boolean)
              .join(" "),
          );
        setDraft(sessionFor(r));
        setBase(r.session);
        setDirty(false);
        dirtyRef.current = false;
      }
      if (requireReadback && (!r.document || r.document_scope === "unavailable"))
        throw Error("The team’s saved entries could not be confirmed. Try reloading.");
      return r;
    } catch (e) {
      if (gen === generation.current) fail(e);
      if (requireReadback) throw e;
    } finally {
      if (replace && gen === generation.current) {
        gate.current = false;
        setBusy(false);
      }
    }
  };
  const validateReply = (r: Reply) => {
    if (
      !r ||
      r.session.team_id !== team ||
      !Number.isSafeInteger(r.session.revision) ||
      !Number.isSafeInteger(r.session.clock_revision) ||
      !Number.isSafeInteger(r.session.assignment_revision) ||
      !Number.isFinite(Number(r.session.clock_seconds)) ||
      Number(r.session.clock_seconds) < 0 ||
      !Number.isFinite(Date.parse(r.server_time))
    )
      throw Error(
        "The saved session or clock could not be read. Nothing was displayed. Try reloading.",
      );
    r.receivedAt ??= Date.now();
    if (r.document && r.document.session.id !== r.session.id)
      throw Error(
        "These entries belong to a different session. Nothing was loaded.",
      );
    if (r.document) sessionFor(r);
  };
  useEffect(() => {
    void loadList();
    if (pending?.session) {
      setSelected(pending.session);
      if (!isCreate(pending.action)) void state(pending.session);
    }
    if (pending?.action === "recovery_required")
      setError(
        "Your pending change could not be read. Keep your backup and ask for help before making another change.",
      );
    return () => {
      generation.current++;
    };
  }, [team]);
  useEffect(() => {
    if (!selected || isCreate(pending?.action)) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine && !gate.current)
        void state(selected, false);
    }, 5000);
    return () => clearInterval(timer);
  }, [selected, pending?.id]);
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);
  const change = (s: Session) => {
    setDraft(s);
    setDirty(true);
    dirtyRef.current = true;
    setReceipt("");
    try {
      sessionStorage.setItem(
        bufferKey,
        JSON.stringify({ actor, team, base, session: s }),
      );
    } catch {
      setError(
        "This browser could not back up your unsaved entries. Keep this tab open and download them before leaving.",
      );
    }
  };
  const resetCreateForm = (session: WebRow, action: string) => {
    if (!isCreate(action)) return;
    setCreating(false);
    if (session.kind !== "practice") return;
    setTitle((current) => current.trim() === session.title ? "" : current);
  };
  const apply = (r: Reply, action: string) => {
    validateReply(r);
    setReply(r);
    rowRef.current = r.session;
    if (!action.startsWith("clock_") && action !== "assign") setBase(r.session);
    if (action.startsWith("clock_") || action === "assign") {
      setDraft((old) => (old ? { ...old, clock: clockFor(r) } : old));
    } else {
      setDraft(sessionFor(r));
      setDirty(false);
      dirtyRef.current = false;
    }
    setSelected(r.session.id);
    if (isCreate(action)) setTab(r.session.kind === "game" ? "Court" : "Plan");
    resetCreateForm(r.session, action);
    setPending(null);
    setReceiptMissing(false);
    try {
      sessionStorage.setItem(
        bufferKey + ":last-confirmed",
        JSON.stringify({
          operation: r.operation_id,
          session: r.session.id,
          revision: r.session.revision,
        }),
      );
      sessionStorage.removeItem(bufferKey + ":pending");
    } catch {
      setError(
        "Your change was saved, but this browser could not finish updating its recovery status. Check change status if asked after reopening.",
      );
    }
    setReceipt(
      isCreate(action)
        ? `${r.session.kind === "practice" ? "Practice" : "Shot chart"} created.`
        : isSave(action)
          ? r.session.accepted_snapshot_id && r.session.accepted_snapshot_id === r.session.current_snapshot_id
            ? "Saved to team." : "Staff draft saved."
          : action === "assign"
            ? "Recorder assigned."
            : action.startsWith("clock") ? "Team clock updated." : "Your change was saved.",
    );
  };
  const clearPending = () => {
    sessionStorage.removeItem(bufferKey + ":pending");
    setPending(null);
    setReceiptMissing(false);
  };
  const command = async (
    action: string,
    document: Document | null = null,
    argument: Record<string, unknown> = {},
    sessionID = base?.id,
    revision = base?.revision,
  ): Promise<boolean> => {
    if (gate.current || pending || !sessionID || revision === undefined)
      return false;
    gate.current = true;
    setBusy(true);
    setError("");
    setReceipt("");
    const op: Command = {
      id: id(),
      action,
      session: sessionID,
      revision,
      document,
      argument,
      game: rowRef.current?.game_id,
    };
    setPending(op);
    try {
      sessionStorage.setItem(
        bufferKey + ":pending",
        JSON.stringify({ actor, team, operation: op }),
      );
      const r = await server.command<Reply>(team, "web_session_command", {
        p_operation_id: op.id,
        p_action: action,
        p_session_id: sessionID,
        p_expected_revision: revision,
        p_document: document,
        p_argument: argument,
      });
      if (r.operation_id !== op.id || r.session.id !== sessionID)
        throw Error(
          "The reply could not be matched to this change. Check change status before trying again.",
        );
      apply(r, action);
      await loadList();
      return true;
    } catch (e) {
      if (e instanceof ServerError && !e.uncertain) {
        clearPending();
      }
      if (isCreate(action) && document?.session.kind === "practice" && e instanceof ServerError &&
          !e.uncertain && ["23505","PT409"].includes(e.code)) {
        try {
          const matches = await server.rows<WebRow>("web_sessions", "*", {team_id:team, id:sessionID});
          if (matches.some(row => row.kind === "practice" && row.session_date === document.session.date && !row.practice_ended_at)) {
            setCreating(false);
            setSelected(sessionID);
            await state(sessionID);
            return true;
          }
        } catch (readError) { fail(readError); return false; }
      }
      fail(e);
      return false;
    } finally {
      gate.current = false;
      setBusy(false);
    }
  };
  const recover = async () => {
    if (!pending || gate.current) return;
    gate.current = true;
    setBusy(true);
    try {
      const r = await server.command<Reply | null>(
        team,
        "web_session_receipt",
        { p_operation_id: pending.id },
      );
      if (!r) {
        setReceiptMissing(true);
        setReceipt(
          "This change has not been confirmed. Check again or retry this same change; no new copy will be added.",
        );
        return;
      }
      if (r.operation_id !== pending.id || r.session?.id !== pending.session || r.session.team_id !== team)
        throw Error(
          "The saved result could not be matched to this change. Keep your backup and check again.",
        );
      if (r.visibility === "metadata_only") {
        resetCreateForm(r.session, pending.action);
        clearPending();
        setDraft(null);
        setBase(null);
        setReceipt(
          "The change was saved, but your account no longer has access to those entries.",
        );
        return;
      }
      apply(r, pending.action);
      await loadList();
    } catch (e) {
      fail(e);
    } finally {
      gate.current = false;
      setBusy(false);
    }
  };
  const save = async (s: Session) => {
    try {
      const db = { ...emptyLedger(), sessions: [s] };
      validateLedger(db);
      return await command(saveAction, sessionDocument(s), {
        assignment_revision: rowRef.current?.assignment_revision,
      });
    } catch (e) {
      fail(e);
      return false;
    }
  };
  const captureSave = async (s: Session) => {
    if (!reply || !draft || gate.current) return false;
    const prior = pending?.held ? pending.document?.session : draft;
    if (s.quarter !== prior?.quarter || JSON.stringify(s.changes) !== JSON.stringify(prior?.changes)) {
      if (!navigator.onLine) {
        const row = rowRef.current;
        if (!row || row.kind !== "game" || (!shareOnSave && row.status !== "draft") || row.recorder_user_id !== actor ||
            !can("sessions.record") || (pending && (!pending.held || pending.session !== row.id ||
              pending.revision !== row.revision || pending.argument.assignment_revision !== row.assignment_revision))) return false;
        const doc = sessionDocument(s);
        if (s.changes.length - (reply.document?.session.changes.length ?? 0) > 100 ||
            new TextEncoder().encode(JSON.stringify(doc)).length > 1_500_000) {
          setError("The held entries reached this tab’s limit. Reconnect and check the draft before recording more.");
          return false;
        }
        const op = pending ? { ...pending, document: doc } : {
          id: id(), action: saveAction, session: row.id, revision: row.revision, document: doc,
          argument: { assignment_revision: row.assignment_revision }, held: true, game: row.game_id,
        };
        try {
          sessionStorage.setItem(bufferKey + ":pending", JSON.stringify({ actor, team, operation: op }));
          setPending(op);
          change(s);
          setReceipt("Offline. Entries held for this account on this tab.");
          return "held" as const;
        } catch (problem) { fail(problem); return false; }
      }
      change(s);
      return save(s);
    }
    return false;
  };
  const retryFrozen = async () => {
    if (
      !pending ||
      !receiptMissing ||
      gate.current ||
      pending.action === "recovery_required"
    )
      return;
    gate.current = true;
    setBusy(true);
    try {
      if (!navigator.onLine) { setError("Reconnect before checking this change."); return; }
      if (isSave(pending.action) && pending.document?.session.kind === "game") {
        const currentReceipt = await server.command<Reply | null>(team, "web_session_receipt", { p_operation_id: pending.id });
        if (currentReceipt) {
          if (currentReceipt.operation_id !== pending.id || currentReceipt.session.id !== pending.session)
            throw new ServerError("response", true);
          if (currentReceipt.visibility === "metadata_only") {
            clearPending(); setDraft(null); setBase(null);
            setReceipt("The change was saved, but your account no longer has access to those entries.");
            return;
          }
          apply(currentReceipt, pending.action);
          await loadList();
          return;
        }
        const check = await server.command<Reply>(team, "web_session_state", { p_session_id: pending.session });
        if (check.document_scope !== "working" || check.session.id !== pending.session ||
            (pending.action === "save" && check.session.status !== "draft") ||
            check.session.recorder_user_id !== actor ||
            check.session.revision !== pending.revision || check.session.assignment_revision !== pending.argument.assignment_revision) {
          setError("This chart or its assignment changed. Your held entries are still in recovery for this account.");
          setReceiptMissing(false);
          return;
        }
      }
      const sending = { ...pending, held: false };
      setPending(sending);
      sessionStorage.setItem(
        bufferKey + ":pending",
        JSON.stringify({ actor, team, operation: sending }),
      );
      const r = await server.command<Reply>(team, "web_session_command", {
        p_operation_id: pending.id,
        p_action: pending.action,
        p_session_id: pending.session,
        p_expected_revision: pending.revision,
        p_document: pending.document,
        p_argument: pending.argument,
      });
      if (r.operation_id !== pending.id || r.session.id !== pending.session)
        throw Error(
          "The saved result could not be matched to this change. Keep your backup and check again.",
        );
      apply(r, pending.action);
      await loadList();
    } catch (e) {
      fail(e);
    } finally {
      gate.current = false;
      setBusy(false);
    }
  };
  const current = reply?.session,
    isWorking =
      reply?.document_scope !== "accepted" &&
      reply?.document_scope !== "unavailable",
    editableSession = isWorking && (shareOnSave || current?.status === "draft"),
    canRecord =
      !!current &&
      current.recorder_user_id === actor && chartAllowed &&
      can("sessions.record") &&
      editableSession;
  // Only the owner of a retained edit should see recovery on an otherwise clean page.
  let savedDraft: { session: Session; base?: WebRow } | null = null;
  const mayRecover = can("sessions.record") || can("sessions.manage");
  if (mayRecover) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(bufferKey) ?? "null");
      if (selected && saved?.actor === actor && saved?.team === team && saved.session?.id === selected) savedDraft = saved;
    } catch { /* A live edit can still be downloaded when browser storage fails. */ }
  }
  const showRecovery = mayRecover && (dirty || pending?.session === selected || savedDraft !== null);
  const entriesLabel = reply?.document_scope === "accepted" ||
    (current?.accepted_snapshot_id && current.current_snapshot_id === current.accepted_snapshot_id)
    ? "Shared with team" : "Staff draft";
  const templates =
    draft?.plan.flatMap((p) => (p.template ? [p.template] : [])) ?? [];
  const heldDocument = canRecord && pending?.held && pending.session === current?.id &&
    pending.revision === current.revision && pending.argument.assignment_revision === current.assignment_revision
    ? pending.document?.session : null;
  const withClock =
    draft && reply ? { ...draft, ...(heldDocument ?? {}), clock: clockFor(reply) } : draft;
  const displayed = withClock && {...withClock, players: rosterLabels(withClock.players, displayRoster)};
  const recordedLabels = (s: Session) => withClock ? {...s, players:rosterLabels(s.players,withClock.players)} : s;
  const listedRows = chartGame
    ? rows.filter((row) => row.kind === "game" && row.game_id === chartGame.id)
    : rows.filter((row) => row.kind === "practice");
  const samePractice = listedRows.find(row => row.kind === "practice" && row.session_date === date && !row.practice_ended_at);
  const openPractice = (row: WebRow) => {
    setCreating(false);
    setSelected(row.id);
    void state(row.id);
  };
  useEffect(()=>{
    const target = chartGame ? initialChartSession : initialPractice;
    if (!target || !available || pending || followedSession.current === target) return;
    followedSession.current = target;
    const match = rows.find((row) => row.id === target && (chartGame ?
      row.kind === "game" && row.game_id === chartGame.id : row.kind === "practice"));
    if (match) { setSelected(match.id); void state(match.id); }
    else setError("This linked session is unavailable. Choose a session from the list.");
  }, [initialPractice, initialChartSession, initialHoop, available, rows, pending, chartGame]);
  const existingBoxChart = rows.some(
    (row) => row.game_id === chartGame?.id && row.box_shooting === true,
  );
  const canUseHoop =
    withClock?.kind === "practice" &&
    editableSession &&
    can("sessions.record");
  const scope = bufferKey + ":" + selected;
  const playerOperationKey = scope + ":add-player";
  const [playerPending, setPlayerPending] = useState(false);
  useEffect(() => {
    setPracticePlayer("");
    try { setPlayerPending(!!sessionStorage.getItem(playerOperationKey)); }
    catch { setPlayerPending(false); }
  }, [playerOperationKey]);
  const missingPlayers = roster.filter((p) => !withClock?.players.some((q) => p.id === q.id));

  async function addPracticePlayer() {
    if (!selected || !current || !can("sessions.manage") || gate.current || pending || dirty) return;
    gate.current = true;
    setBusy(true);
    setError("");
    try {
      const raw = sessionStorage.getItem(playerOperationKey);
      const operation = raw ? JSON.parse(raw) as { id: string; player: string; revision: number; shareOnSave?: boolean }
        : { id: id(), player: practicePlayer, revision: current.revision, shareOnSave };
      if (!operation.player) return;
      sessionStorage.setItem(playerOperationKey, JSON.stringify(operation));
      setPlayerPending(true);
      try {
        let saved = raw ? await server.command<{ operation_id: string; session_id: string } | null>(
          team, "web_session_receipt", { p_operation_id: operation.id }) : null;
        if (!saved) saved = await server.command(team, operation.shareOnSave === true ? "web_add_shared_practice_player" : "web_add_practice_player", {
          p_session_id: selected, p_player_id: operation.player,
          p_expected_revision: operation.revision, p_operation_id: operation.id,
        });
        if (saved?.operation_id !== operation.id || saved.session_id !== selected)
          throw new ServerError("response", true);
      } catch (problem) {
        if (problem instanceof ServerError && !problem.uncertain) {
          sessionStorage.removeItem(playerOperationKey);
          setPlayerPending(false);
          if (["PT409", "409", "40001"].includes(problem.code)) await state(selected, false, true);
        }
        throw problem;
      }
      await state(selected, false, true);
      sessionStorage.removeItem(playerOperationKey);
      setPlayerPending(false);
      setPracticePlayer("");
      setReceipt("Player added to practice.");
    } catch (problem) {
      fail(problem);
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  async function appendActivity(name: string, planItemID?: string) {
    if (
      !selected ||
      !current ||
      !can("sessions.manage") ||
      gate.current ||
      pending ||
      dirty
    ) {
      setError("Save your other changes before adding an activity.");
      return false;
    }
    gate.current = true;
    setBusy(true);
    const key = scope + ":activity";
    try {
      const stored = sessionStorage.getItem(key);
      const cmd = stored
        ? (JSON.parse(stored) as { name: string; operation: string; shareOnSave?: boolean })
        : { name, operation: planItemID ?? id(), shareOnSave };
      if (cmd.name !== name || (planItemID && cmd.operation !== planItemID))
        throw Error("Retry the previous activity first: " + cmd.name);
      sessionStorage.setItem(key, JSON.stringify(cmd));
      const receipt = await server.command<{
        session_id: string;
        operation_id: string;
      }>(team, cmd.shareOnSave === true ? "web_append_shared_practice_activity" : "web_append_practice_activity", {
        p_session_id: selected,
        p_command_id: cmd.operation,
        p_name: name,
      });
      if (
        receipt?.session_id !== selected ||
        receipt.operation_id !== cmd.operation
      )
        throw Error("The activity could not be confirmed. Try again.");
      await state(selected, false, true);
      sessionStorage.removeItem(key);
      setReceipt("Activity added to practice.");
      setError("");
      return true;
    } catch (e) {
      if (e instanceof ServerError && !e.uncertain) {
        sessionStorage.removeItem(key);
        if (["PT409", "409"].includes(e.code) && planItemID) {
          const latest = await state(selected, false, true).catch(() => undefined);
          if (latest?.document && currentObservations(latest.document.session.observations).some(row =>
            row.id === planItemID && row.template.id === completedActivity.id && row.note === name)) {
            setReceipt("Activity was already logged.");
            setError("");
            return true;
          }
        }
      }
      fail(e);
      return false;
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  const openedHoop = useRef("");
  useEffect(() => {
    if (!initialHoop || initialHoop.practice !== selected || openedHoop.current === selected ||
        !canUseHoop || busy || pending || dirty || !reply?.spot_hoops) return;
    openedHoop.current = selected;
    if (initialHoop.recover || reply.spot_hoops[initialHoop.name] === true)
      setStation({ practice: selected, assignedHoop: initialHoop.name });
    else setError("This hoop is no longer assigned to you. Confirm your assignment before recording.");
  }, [initialHoop, selected, canUseHoop, reply, busy, pending, dirty]);

  async function loadAssignmentStaff() {
    setAssignmentIssue("");
    try {
      const options = await server.command<NonNullable<typeof assignmentStaff>>(team, "web_session_staff", {});
      setAssignmentStaff(options);
    } catch (problem) {
      if (problem instanceof ServerError && ["401", "403", "42501", "account_changed"].includes(problem.code)) fail(problem);
      else setAssignmentIssue("Eligible recording staff could not be loaded.");
    }
  }

  const [checkingPending, setCheckingPending] = useState(false);
  const returnFocus = useRef(false);
  const recoveryStatus = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pending && returnFocus.current) {
      if (document.activeElement === document.body) recoveryStatus.current?.focus({ preventScroll: true });
      returnFocus.current = false;
    }
  }, [pending]);
  const courtStatus = !!(canRecord && withClock?.kind === "game" && tab === "Court");
  const lastSaved = reply?.document?.session.savedAt;
  const recovery = pending && (
    <div className={courtStatus ? "capture-recovery" : "notice"}>
      <p role="status">{busy ? (checkingPending ? "Checking save status…" : "Saving…") : pending.held
        ? `Entries held on this tab for your account${pending.document && reply?.document
          ? ` · ${Math.max(0, pending.document.session.changes.length - reply.document.session.changes.length)} changes` : ""}.`
        : "Save unconfirmed."}</p>
      <div className="actions">
        <button type="button" className="primary"
          aria-disabled={busy || !online || pending.action === "recovery_required"}
          onClick={() => {
            if (busy || !online || pending.action === "recovery_required") return;
            returnFocus.current = courtStatus && document.activeElement !== document.body;
            setCheckingPending(true);
            void (receiptMissing ? retryFrozen() : recover()).finally(() => setCheckingPending(false));
          }}>
          {receiptMissing ? (pending.held ? "Send held entries" : "Retry this same change") : "Check change status"}
        </button>
        <details>
          <summary>Recovery options</summary>
          {receiptMissing && <button type="button" disabled={busy || !online} onClick={() => void recover()}>
            Check change status again
          </button>}
          <button type="button" onClick={() => download("teamstats-pending-web-command.json",
            JSON.stringify({ actor, team, operation: pending, draft }, null, 2))}>
            Download a backup of these entries
          </button>
        </details>
      </div>
    </div>
  );
  const openHoop = (occurrence?: ShootingOccurrence) => {
    if (selected) setStation({ practice: selected, occurrence });
  };
  const ended = Boolean(current?.practice_ended_at);
  const finishStatus = reply?.practice_finish;
  const canManagePractice = editableSession && can("sessions.manage");
  const unsharedPractice = current?.kind === "practice" && shareOnSave && current.current_snapshot_id !== current.accepted_snapshot_id;
  const hasLegacyHoop = Object.keys(reply?.spot_hoops ?? {}).some(key => !parseShootingHoop(key)?.drill);
  const resumeStation = (key: string) => {
    if (selected) setStation({ practice: selected, assignedHoop: key, occurrence: parseShootingHoop(key)?.drill });
  };
  if (selected && station?.practice === selected && canUseHoop && displayed)
    return (
      <SharedSpotRecorder
        key={scope}
        session={displayed}
        actor={actor}
        claims={reply?.spot_hoops}
        finishStatus={finishStatus}
        canManage={can("sessions.manage")}
        shareOnSave={shareOnSave}
        revision={current!.revision}
        server={server}
        team={team}
        storageKey={scope + ":hoop"}
        initialHoop={station.assignedHoop}
        occurrence={station.occurrence}
        refresh={async () => { await state(selected, false, true); }}
        back={() => setStation(null)}
      />
    );
  const canCreate = available && can("sessions.manage") && chartAllowed && !(chartGame?.game_roster && existingBoxChart);
  const showCreate = canCreate && (creating || (!!chartGame && !listedRows.length));
  function cancelCreate() {
    if (gate.current || pending) return;
    if (!chartGame) setTitle("");
    setCreating(false);
    requestAnimationFrame(() => addButton.current?.focus());
  }
  const refreshList = () => { void loadList(); if (!chartGame) onPracticeList(false); };
  const endPractice = current && withClock?.kind === "practice" && (
    <PracticeEnd key={scope} server={server} team={team} practice={current.id} date={practiceDate(current.session_date)} status={finishStatus}
                        plan={withClock.plan} canEnd={canManagePractice && shareOnSave} disabled={busy || dirty || unsharedPractice || !!pending}
                        openStation={canUseHoop ? resumeStation : undefined} refresh={async () => { await state(current.id, false, true); }} denied={onDenied} />
  );
  return (
    <section className="web-sessions">
      {chartGame && !selected && (
        <button type="button" className="back" onClick={onBackToGame}>
          Back to game
        </button>
      )}
      {!selected && (
        <div className="section-heading">
          <h2>
            {chartGame ? `Shot recording · ${chartGame.opponent}` : showCreate ? "New practice" : "Practices"}
          </h2>
          {canCreate && !showCreate && <button type="button" className="primary" ref={addButton}
            disabled={busy || !!pending} onClick={() => setCreating(true)}>
            {chartGame ? "Add another shot chart" : "Add practice"}
          </button>}
        </div>
      )}
      {error && <Notice error>{error}</Notice>}
      {receipt && !courtStatus && (
        <p role="status" className="receipt">
          {receipt}
        </p>
      )}
      {!available && !error && !selected && <PageSkeleton label="Loading sessions" />}
      {!courtStatus && recovery}
      {!selected ? (
        <>
          {showCreate && (
            <section aria-label={chartGame ? "Set up shot recording" : "New practice"}>
              <form
                className="create-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    if (gate.current || pending) return;
                    let practiceID: string | undefined;
                    if (!chartGame) {
                      gate.current = true;
                      setBusy(true);
                      try {
                        const day = await server.rows<WebRow>("web_sessions", "*", {team_id: team, kind: "practice", session_date: date}, "id");
                        const existing = day.find(row => row.kind === "practice" && row.session_date === date && !row.practice_ended_at);
                        if (existing) {
                          setCreating(false);
                          setSelected(existing.id);
                          await state(existing.id);
                          return;
                        }
                        practiceID = await practiceKey(team, date, day.filter(row => row.practice_ended_at).map(row => row.id));
                      } finally {
                        gate.current = false;
                        setBusy(false);
                      }
                    }
                    const s = newSession(
                      chartGame ? "game" : "practice",
                      chartGame ? title.trim() || chartGame.opponent : practiceDate(date),
                      chartGame?.date ?? date,
                      roster.map(({id,name,version,number}) => ({id,name,version,number})),
                    );
                    if (practiceID) s.id = practiceID;
                    if (chartGame) { s.venue = chartGame.home_away; s.season = chartGame.game_type; }

                    if (chartGame && (chartGame.game_roster || useBoxShooting) && !existingBoxChart)
                      s.courtBox = true;
                    void command(
                      shareOnSave ? "create_shared" : "create",
                      sessionDocument(s),
                      chartGame ? { game_id: chartGame.id, ...(chartGame.game_roster ? {seat_revision:chartSeat?.revision} : {}) } : {},
                      s.id,
                      0,
                    );
                  } catch (e) {
                    fail(e);
                  }
                }}
              >
                <div className="field-grid">
                  {!chartGame && (
                    <label className="field">
                      Date
                      <input
                        required
                        type="date"
                        autoFocus
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                      />
                    </label>
                  )}
                  {chartGame && <label className="field">
                    Chart name
                    <input
                      placeholder={chartGame ? chartGame.opponent : "Practice"}
                      maxLength={100}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </label>}
                </div>
                {chartGame && !chartGame.game_roster &&
                  (existingBoxChart ? (
                    <p className="muted">
                      This game already has a chart for box-score shooting.
                    </p>
                  ) : (
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={useBoxShooting}
                        onChange={(e) => setUseBoxShooting(e.target.checked)}
                      />
                      Use this chart for box-score shooting
                    </label>
                  ))}
                <div className="actions">
                  <button type="submit" className="primary" disabled={busy || !!pending}>
                    {chartGame ? "Create team shot chart" : samePractice ? "Open practice" : "Create practice"}
                  </button>
                  {(!chartGame || listedRows.length > 0) && <button type="button" disabled={busy || !!pending} onClick={cancelCreate}>
                    Cancel
                  </button>}
                </div>
              </form>
            </section>
          )}
          {!chartGame && available && !showCreate && <>
            {!pending && practiceWork}

          </>}
          {available && !showCreate && (
            <section
              aria-label={chartGame ? "Game shot charts" : "Team practices"}
            >
              {!listedRows.length && <p>{chartGame ? "No shot charts for this game yet." : "No practices yet."}</p>}
              {(chartGame ? [{heading:"", list:listedRows}] : [
                {heading:"Open practices", list:listedRows.filter(row => !row.practice_ended_at)},
                {heading:"Practice reports", list:listedRows.filter(row => row.practice_ended_at).reverse()},
              ]).filter(group => group.list.length).map(group => <div key={group.heading}>
                {group.heading && <h3>{group.heading}</h3>}
                {group.list.map(row => <button key={row.id} type="button" className={chartGame ? "session-row" : "session-row practice-date-row"} onClick={() => openPractice(row)}>
                  {chartGame ? <span className="session-title"><strong>{row.title}</strong><small>{row.session_date} · Game</small></span> :
                    <span className="practice-date-name"><time dateTime={row.session_date}>{practiceDate(row.session_date,{month:"short"})}<b>{Number(row.session_date.slice(-2))}</b></time>
                      <strong>{practiceDate(row.session_date,{weekday:"long"})} · {row.session_date.slice(0,4)}</strong></span>}
                  <span>{chartGame ? (row.recorder_user_id === actor && can("sessions.record") ? "Record shots" : "Open game") :
                    row.practice_ended_at ? "View report" : "Open practice"}</span>
                  {chartGame && row.accepted_snapshot_id && <span className="badge">Shared with team</span>}
                </button>)}
              </div>)}

            </section>
          )}
          {!showCreate && (chartGame || !available || error) && <button type="button" disabled={busy} onClick={refreshList}>
            {chartGame ? "Refresh shot charts" : "Refresh practices"}
          </button>}
        </>
      ) : (
        <>
          <button
            type="button"
            className="back"
            disabled={busy}
            onClick={() => {
              if (dirty) {
                setError(
                  "Save or download your unsaved entries before leaving.",
                );
                return;
              }
              setSelected(null);
              setReply(null);
              setDraft(null);
              setBase(null);
              if (!chartGame) {
                void loadList();
                followedSession.current = "";
                openedHoop.current = "";
                onPracticeList(true);
              }
            }}
          >
            {chartGame ? "Back to game shot charts" : "Back to practices"}
          </button>
          {reply && (
            <>
              <div className={chartGame ? "session-banner" : "practice-date-heading"}>
                <div>
                  <h2>{chartGame ? current!.title : practiceDate(current!.session_date)}</h2>
                  {chartGame && <p>{current!.session_date} · {current!.kind}</p>}
                </div>
                {current!.accepted_snapshot_id && <span>Shared with team</span>}
              </div>
              {current!.kind === "game" && editableSession && (canRecord || can("sessions.manage")) && (
                <details>
                  <summary>Pregame setup</summary>
                  <ul>
                    <li>{withClock?.players.length ? `${withClock.players.length} players in this roster snapshot` : "No players in this session roster"}</li>
                    <li>{canRecord ? "You are the assigned recorder" : "Confirm the recorder assignment"}</li>
                    <li>{shareOnSave ? "Saving makes your changes visible to the team." : "Your saves are visible to staff."}</li>
                  </ul>
                </details>
              )}
              {current!.kind === "game" &&
                !canRecord &&
                can("sessions.record") && (
                  <p>
                    Only the assigned manager can record shots for this game.
                  </p>
                )}

              {showRecovery && <details className="recovery-controls">
                <summary>Saved and unsaved entries</summary>
                <p>
                  Reload the last saved version, or restore your unsaved entries
                  from this browser.
                </p>
                <div className="actions">
                  <button
                    type="button"
                    disabled={busy || !!pending}
                    onClick={async () => {
                      if (
                        dirty &&
                        !(await confirmAction(
                          "Replace unsaved entries?",
                          "Download a copy first to keep your unsaved entries. Reloading replaces them with the last saved entries.",
                          "Reload saved entries",
                          "Keep editing",
                        ))
                      )
                        return;
                      void state(selected);
                    }}
                  >
                    Reload saved entries
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      download(
                        "teamstats-shared-session-recovery.json",
                        JSON.stringify(
                          { actor, team, base: savedDraft?.base ?? base, draft: dirty ? draft : savedDraft?.session ?? draft, pending },
                          null,
                          2,
                        ),
                      )
                    }
                  >
                    Download unsaved entries
                  </button>
                  <button
                    type="button"
                    disabled={busy || !editableSession || (!canRecord && !can("sessions.manage"))}
                    onClick={() => {
                      try {
                        const raw = sessionStorage.getItem(bufferKey);
                        if (!raw)
                          throw Error(
                            "No unsaved entries were found for this account.",
                          );
                        const saved = JSON.parse(raw);
                        if (
                          saved.actor !== actor ||
                          saved.team !== team ||
                          saved.session.id !== selected
                        )
                          throw Error(
                            "These unsaved entries belong to a different practice, game or account. Nothing was restored.",
                          );
                        const candidate = {
                          ...emptyLedger(),
                          sessions: [saved.session],
                        };
                        validateLedger(candidate);
                        change({ ...saved.session, clock: clockFor(reply) });
                        setReceipt(
                          "Unsaved entries restored. Save them to your team when ready.",
                        );
                      } catch (e) {
                        fail(e);
                      }
                    }}
                  >
                    Restore my unsaved entries
                  </button>
                </div>
              </details>}
              {withClock && displayed ? (
                <>
                  {withClock.kind === "practice" ? (
                    <>
                      {ended && endPractice}
                      <fieldset className="entry-fields" disabled={busy || !!pending}>
                        <Practice key={scope} shared ended={ended}
                          session={displayed} onChange={s => change(recordedLabels(s))} templates={templates}
                          canEditPlan={canManagePractice && !ended} canRecord={!!canUseHoop && !ended}
                          tab={ended ? "Results" : "Plan"} provenance={entriesLabel}
                          onOpenHoop={canUseHoop && !ended ? openHoop : undefined}
                          onAddPlannedActivity={canManagePractice && !ended ? row => save({ ...withClock, plan: [...withClock.plan, row] }) : undefined}
                          onSavePractice={canManagePractice && !ended ? s => save(recordedLabels(s)) : undefined}
                          onAddActivity={canManagePractice && !ended ? appendActivity : undefined} />
                          {!ended && canManagePractice && (missingPlayers.length > 0 || playerPending) &&
                            <details>
                              <summary>Add a roster player to this practice</summary>
                              <p>Save any changes before adding a player.</p>
                              <label className="field">Roster player
                                <select value={practicePlayer} disabled={playerPending}
                                  onChange={(event) => setPracticePlayer(event.target.value)}>
                                  <option value="">Choose a player</option>
                                  {missingPlayers.map((p) => <option key={p.id} value={p.id}>#{p.number} {p.name}</option>)}
                                </select>
                              </label>
                              <button type="button" disabled={dirty || (!practicePlayer && !playerPending)}
                                onClick={() => void addPracticePlayer()}>
                                {playerPending ? "Check player addition" : "Add player to practice"}
                              </button>
                            </details>}

                      </fieldset>
                      {canUseHoop && !ended && hasLegacyHoop && <button disabled={busy || !!pending} onClick={() => openHoop()}>Resume earlier hoop run</button>}
                      {!ended && canManagePractice && (dirty || unsharedPractice) && <>
                        {unsharedPractice && <p>Save this practice to the team before ending it.</p>}
                        <button onClick={() => void save(withClock)} disabled={busy || !!pending}>Save to team</button>
                      </>}
                      {!ended && endPractice}
                    </>
                  ) : editableSession && (canRecord || can("sessions.manage")) ? (
                    <>
                      <Tabs items={["Court", "Results"]} value={tab} onChange={setTab}
                        label="Game shot-chart section" labels={canRecord ? { Court: "Record shots" } : undefined} />
                      <>
                          {tab === "Court" ? (
                            <CaptureEntry
                              key={scope}
                              shared
                              scratchKey={scope + ":scratch"}
                              saveAttention={courtStatus && !!pending}
                              saveStatus={courtStatus && (
                                <div className="capture-save" id="chart-save-status" ref={recoveryStatus} tabIndex={-1}>
                                  {recovery || <p role="status">{receipt || (dirty ? "Unsaved changes" : "Team entries loaded")}</p>}
                                  {lastSaved && <small>Last saved version · <time dateTime={lastSaved}>
                                    {new Date(lastSaved).toLocaleTimeString()}
                                  </time></small>}
                                </div>
                              )}
                              session={displayed}
                              eligiblePlayers={chartGame?.game_roster?.filter(p => p.available)}
                              confirmedChanges={reply.document?.session.changes}
                              save={s => captureSave(recordedLabels(s))}
                              templates={templates}
                              blocked={busy || (!!pending && (!pending.held || online)) || !canRecord}
                            />
                          ) : (
                            <ShotResults
                              session={displayed}
                              provenance={dirty ? "Unsaved changes" : entriesLabel}
                            />
                          )}
                          {withClock.courtBox && (
                            <RecordedBox session={displayed} reconciled={!!chartGame?.game_roster} />
                          )}
                      </>
                      <div className="shared-save">
                        {!courtStatus && reply.document?.session.savedAt && Number.isFinite(Date.parse(reply.document.session.savedAt)) &&
                          <small>Last saved version · <time dateTime={reply.document.session.savedAt}>
                            {new Date(reply.document.session.savedAt).toLocaleTimeString()}
                          </time></small>}
                        <span>
                          {busy && isSave(pending?.action)
                            ? "Saving…"
                            : dirty
                              ? "Unsaved changes"
                              : "Up to date"}
                        </span>
                        <button
                          type="button"
                          className="primary"
                          disabled={
                            (!dirty && (!shareOnSave || current!.current_snapshot_id === current!.accepted_snapshot_id)) ||
                            busy ||
                            !!pending ||
                            (!canRecord && !can("sessions.manage"))
                          }
                          onClick={() => void save(draft!)}
                        >
                          {busy && isSave(pending?.action)
                            ? "Saving…"
                            : shareOnSave ? "Save to team" : "Save staff draft"}
                        </button>
                      </div>
                    </>
                  ) : (
                    <ShotResults
                      session={displayed}
                      provenance={entriesLabel}
                    />
                  )}
                </>
              ) : (
                <Empty title="No entries available to you">
                  Your access lets you view this practice or game,
                  but not these entries.
                </Empty>
              )}
              {current!.kind === "practice" && <PracticePlans key={current!.id} archiveOnly showCurrentBuilder={!withClock}
                server={server} team={team} actor={actor} practice={current!.id} revision={current!.revision}
                editable={can("plans.manage")} staffDraftPlan={false} sessionBlocked={busy || !!pending || dirty} onDenied={onDenied} />}
              {chartGame?.game_roster && current?.box_shooting && <GameEnd roster={displayRoster} server={server} team={team} game={chartGame}
                role={canRecord ? "chart" : null} disabled={busy || dirty || !!pending} onDenied={onDenied}/>}
              {current!.kind === "game" && isWorking && can("sessions.manage") && !chartGame?.game_roster && current!.status === "draft" && (
                <details onToggle={(event) => { if (event.currentTarget.open) {
                  setRecorder(current!.recorder_user_id);
                  void loadAssignmentStaff();
                } }}>
                  <summary>Assign recording staff</summary>
                  <label className="field">
                    Recorder
                    <select value={recorder} disabled={!assignmentStaff || busy} onChange={(e) => setRecorder(e.target.value)}>
                      <option value="">Choose a recorder</option>
                      {assignmentStaff?.filter((staff) => staff.record).map((staff) => <option key={staff.id} value={staff.id}>{staff.label}</option>)}
                    </select>
                  </label>
                  {assignmentIssue ? <p role="status">{assignmentIssue} <button type="button" onClick={() => void loadAssignmentStaff()}>Try again</button></p> :
                    !assignmentStaff && <PageSkeleton label="Loading eligible staff" />}
                  <button
                    type="button"
                    disabled={busy || !!pending || dirty || !assignmentStaff?.some((staff) => staff.id === recorder && staff.record)}
                    onClick={() =>
                      void command("assign", null, {
                        recorder_user_id: recorder,
                        clock_user_id: current!.clock_user_id,
                        assignment_revision: current!.assignment_revision,
                      })
                    }
                  >
                    Assign recorder
                  </button>
                </details>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
