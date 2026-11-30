import { DialogBack, ActionDialog } from "./Dialog.tsx";
import { PageSkeleton } from "./PageMemory.tsx";
import { useEffect, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { approvalDeadline, type Access, applicantDetails, CoreServer, type SignupStatus } from "./server.ts";
import { entryError } from "./domain.ts";
import { Empty, Notice } from "./ui.tsx";
import { readPreference, rememberPreference } from "./team-tools.ts";
export type ApplicantDraft = {
  first_name: string;
  last_name: string;
  requested_role: string;
};
export function ApplicantFields({
  value,
  onChange,
}: {
  value: ApplicantDraft;
  onChange: (value: ApplicantDraft) => void;
}) {
  return (
    <>
      <div className="field-grid">
        <label className="field">
          First name
          <input
            autoComplete="given-name"
            required
            maxLength={80}
            value={value.first_name}
            onChange={(e) => onChange({ ...value, first_name: e.target.value })}
          />
        </label>
        <label className="field">
          Last name
          <input
            autoComplete="family-name"
            required
            maxLength={80}
            value={value.last_name}
            onChange={(e) => onChange({ ...value, last_name: e.target.value })}
          />
        </label>
      </div>
      <label className="field">
        Requested role
        <select
          required
          value={value.requested_role}
          onChange={(e) =>
            onChange({ ...value, requested_role: e.target.value })
          }
        >
          <option value="">Choose a role</option>
          <option value="player">Player</option>
          <option value="coach">Coach</option>
          <option value="manager">Manager</option>
        </select>
      </label>
      <p className="muted">
        The owner confirms or changes this role before granting team access.
        Coaches and managers have the same plan and statistics tools.
      </p>
    </>
  );
}
const ownDetails = (user: User): ApplicantDraft => ({
  first_name:
    typeof user.user_metadata.first_name === "string"
      ? user.user_metadata.first_name
      : "",
  last_name:
    typeof user.user_metadata.last_name === "string"
      ? user.user_metadata.last_name
      : "",
  requested_role:
    typeof user.user_metadata.requested_role === "string"
      ? user.user_metadata.requested_role
      : "",
});
export function PendingAccess({
  server,
  user,
  initial,
  onApproved,
}: {
  server: CoreServer;
  user: User;
  initial: SignupStatus;
  onApproved: () => void;
}) {
  const preference = `teamstats-approval-notice:${server.namespace}:${user.id}`;
  const [status, setStatus] = useState(initial),
    [details, setDetails] = useState(() => ownDetails(user)),
    [checkReceipt, setCheckReceipt] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    if (status.request?.status === "pending") rememberPreference(preference, "on");
  }, [preference, status.request?.status]);
  const active = useRef(true),
    gate = useRef(false);
  const check = async (action: "submit" | "manual" | "refresh") => {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError("");
    setCheckReceipt("");
    try {
      let next = await server.admission();
      if (action === "submit" && !next.has_access && !next.request && next.configured) {
        next = await server.admission(
          applicantDetails(
            details.first_name,
            details.last_name,
            details.requested_role,
          ),
        );
        if (active.current) setStatus(next);
        if (next.request?.status === "pending") {
          try {
            await server.notifyAccess(next.request.id);
          } catch {
            if (active.current)
              setError(
                "Your access request is saved. Email notification could not be confirmed; the owner can still review it.",
              );
          }
          next = await server.admission();
        }
      }
      if (!active.current) return;
      setStatus(next);
      if (next.has_access) onApproved();
      else if (action === "manual" && next.request?.status === "pending")
        setCheckReceipt("Status checked. Your request is still awaiting owner approval.");
    } catch (e) {
      if (active.current) setError(action === "manual"
        ? "We couldn’t check your approval status. Try again. If this continues, contact the team owner."
        : entryError(e));
    } finally {
      gate.current = false;
      if (active.current) setBusy(false);
    }
  };
  const notify = async () => {
    if (gate.current || !status.request) return;
    gate.current = true;
    setBusy(true);
    setError("");
    try {
      await server.notifyAccess(status.request.id);
      const next = await server.admission();
      if (active.current) setStatus(next);
    } catch {
      if (active.current)
        setError(
          "Notification could not be confirmed. Your request remains saved. Check approval status before retrying; an uncertain email needs owner review.",
        );
    } finally {
      gate.current = false;
      if (active.current) setBusy(false);
    }
  };
  useEffect(() => {
    active.current = true;
    // This one replay-safe request is bound to a verified Auth UUID; the server creates it once.
    if (user.email_confirmed_at && initial.configured && !initial.request) {
      try {
        applicantDetails(
          details.first_name,
          details.last_name,
          details.requested_role,
        );
        void check("submit");
      } catch {
        /* Older verified accounts provide the missing fields below. */
      }
    }
    return () => {
      active.current = false;
    };
  }, [user.id]);
  useEffect(() => {
    if (status.request?.status !== "pending") return;
    const refresh = () => { if (document.visibilityState === "visible") void check("refresh"); };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [server, user.id, status.request?.status]);
  const request = status.request;
  const receiptKey = preference + ":received:" + request?.id;
  const [dismissed, setDismissed] = useState("");
  const closeReceipt = () => { rememberPreference(receiptKey, "seen"); setDismissed(receiptKey); };
  return (
    <section className="pending-access">
      {request?.status === "pending" && dismissed !== receiptKey && readPreference(receiptKey) !== "seen" &&
        <ActionDialog icon="✓" title="Team access request received" onClose={closeReceipt}>
          <p>Your request for <strong>{request.requested_role}</strong> access is with the team owner.</p>
          <p>Sign in with this same email to check your approval status.</p>
          <div className="actions"><DialogBack className="primary">Got it</DialogBack></div>
        </ActionDialog>}
      <div className="section-heading">
        <h2>
          {request?.status === "pending"
            ? "Team access request received"
            : request?.status === "declined"
              ? "Access request declined"
              : request
                ? "Team access needs the owner’s attention"
                : "Request team access"}
        </h2>
        <button type="button" className="primary" disabled={busy} onClick={() => void check("manual")}>
          Check approval status
        </button>
      </div>
      <p>
        {user.email_confirmed_at
          ? "Your email is verified."
          : "Verify an email address before requesting team access."}{" "}
      </p>
      <details><summary>Get help with team approval</summary>
        <p>Contact your coach or the team owner privately. Share only the email address you verified and your requested role. Keep passwords, codes and sign-in links private.</p>
      </details>
      {error && <Notice error>{error}</Notice>}
      <p role="status">{busy ? "Checking your access request…" : checkReceipt}</p>
      {request ? (
        <Notice>
          <strong>
            {request.first_name} {request.last_name}
          </strong>{" "}
          · Requested {request.requested_role}.
          <p>
            {request.status === "pending"
              ? "You’re awaiting owner approval. Use this same account to check back."
              : request.status === "declined"
                ? "The owner declined this access request. No team access was granted. Contact the owner about the decision; submitting another role does not change it."
                : "Your current server-confirmed access does not open the team. Contact the owner; submitting a different role will not restore access."}
          </p>
          {request.status === "pending" && <details>
            <summary>About the owner email</summary>
            <p>{request.notification === "sent"
              ? "An email was sent to the owner."
              : "Your request is saved. The owner can review it even if the email does not arrive."}</p>
          {request.status === "pending" &&
            request.notification_error !== "disabled" && request.notification_error !== "configuration" &&
            !["disabled", "sent", "sending", "manual_review"].includes(
              request.notification ?? "",
            ) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void notify()}
              >
                Retry owner notification
              </button>
            )}
          </details>}
        </Notice>
      ) : status.configured ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void check("submit");
          }}
        >
          <fieldset
            className="entry-fields"
            disabled={busy || !user.email_confirmed_at}
          >
            <ApplicantFields value={details} onChange={setDetails} />
            <button type="submit" className="primary">
              Send access request
            </button>
          </fieldset>
        </form>
      ) : (
        <Empty title="Owner approval setup is not ready">
          Your verified account is retained. Ask the owner to finish configuring
          access requests, then check again.
        </Empty>
      )}
      <section
        className="admission-preview"
        aria-label="Data-free TeamStats preview"
      >
        <h3>Preview — no team data</h3>
        <p>
          After approval, you can see team announcements, the roster, practice
          plans and stats.
        </p>
        {(request?.requested_role ?? details.requested_role) !== "player" && (
          <p>
            Coaches and managers can also plan practices, record games and post
            announcements.
          </p>
        )}
      </section>
    </section>
  );
}

type ApplicantReview = NonNullable<SignupStatus["request"]> & {
  user_id: string;
  verified_email: string;
  current_verified_email: string | null;
  notification_attempts: number;
  created_at: string;
};
export function OwnerApplications({
  server,
  team,
  revision,
  checkCount,
  onAuthority,
  roster,
  locked,
  onReview,
  onRetry,
  onDenied,
  onKnown,
}: {
  server: CoreServer;
  team: string;
  revision: number;
  checkCount: number;
  onAuthority: (access: Access) => void;
  roster: {id: string; name: string; number: string}[];
  locked: boolean;
  onReview: (args: Record<string, unknown>, person: string) => Promise<boolean>;
  onRetry: (args: Record<string, unknown>) => Promise<boolean>;
  onDenied: () => void;
  onKnown: (users: string[]) => void;
}) {
  const [rows, setRows] = useState<ApplicantReview[] | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [links, setLinks] = useState<Record<string, string>>({}),
    [roles, setRoles] = useState<Record<string, string>>({}),
    [confirmed, setConfirmed] = useState<Record<string, boolean>>({}),
    [decision, setDecision] = useState<{ id: string; revision: number; approve: boolean } | null>(null),
    [acknowledged, setAcknowledged] = useState<Record<string, boolean>>({}),
    [noticeMessage, setNoticeMessage] = useState("");
  const active = useRef(true),
    generation = useRef(0),
    section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (location.hash === "#access-requests") {
      section.current?.focus({ preventScroll: true });
      section.current?.scrollIntoView({ behavior: "instant", block: "start" });
    }
  }, []);
  const load = async () => {
    const n = ++generation.current,
      epoch = server.epoch;
    setBusy(true);
    setError("");
    try {
      let authority: Access | undefined;
      const data = await approvalDeadline(signal => server.command<ApplicantReview[]>(
        team, "web_list_join_requests", {}, {signal, onAuthority: value => { authority = value; }},
      ));
      if (!active.current || n !== generation.current) return;
      if (epoch !== server.epoch) throw Error("Your session changed. Refresh signup requests.");
      if (
        !Array.isArray(data) ||
        data.some(
          (r) => !r.id || !r.user_id || !Number.isSafeInteger(r.revision),
        )
      )
        throw Error(
          "Applicant requests could not be read. Retry before approving anyone.",
        );
      if (authority) onAuthority(authority);
      setRows(data);
      onKnown(data.filter((r) => r.status === "pending").map((r) => r.user_id));
    } catch (e) {
      if (active.current && n === generation.current) {
        setError(entryError(e));
        if (
          e instanceof Error &&
          "code" in e &&
          ["401", "403", "42501"].includes(String(e.code))
        ) {
          setRows([]);
          onDenied();
        }
      }
    } finally {
      if (active.current && n === generation.current) setBusy(false);
    }
  };
  useEffect(() => {
    active.current = true;
    setConfirmed({});
    setDecision(null);
    void load();
    return () => {
      active.current = false;
      generation.current++;
    };
  }, [team, revision, checkCount]);
  const review = async (row: ApplicantReview, approve: boolean) => {
    if (busy || locked) return;
    setBusy(true);
    setError("");
    try {
      const saved = await onReview({
        p_request_id: row.id,
        p_expected_revision: row.revision,
        p_confirm_identity: !!confirmed[row.id],
        p_role: roles[row.id] ?? row.requested_role,
        p_approve: approve,
        ...(approve && (roles[row.id] ?? row.requested_role) === "player" && links[row.id] ? { p_player_id: links[row.id] } : {}),
      }, row.first_name + " " + row.last_name);
      if (active.current && saved) {
        setRows(current => current?.map(item => item.id === row.id ? {
          ...item, status: approve ? "approved" : "declined",
          confirmed_role: approve ? (roles[row.id] ?? row.requested_role) as ApplicantReview["confirmed_role"] : null,
        } : item) ?? null);
        await load();
      }

    } catch (e) {
      if (active.current) setError(entryError(e));
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const notify = async (row: ApplicantReview, retry = false) => {
    if (busy || locked) return;
    setBusy(true);
    setError("");
    setNoticeMessage("");
    try {
      if (
        retry &&
        !(await onRetry({
          p_request_id: row.id,
          p_expected_revision: row.revision,
          p_acknowledge_possible_duplicate: !!acknowledged[row.id],
        }))
      )
        return;
      const state = await server.notifyAccess(row.id);
      if (active.current)
        setNoticeMessage(
          state === "sent"
            ? "Notification accepted by the mail server; inbox delivery is unverified."
            : state === "retry_wait"
              ? "The saved retry deadline has not arrived. Check later."
              : "Notification status: " +
                state +
                ". The saved request can still be reviewed.",
        );
    } catch (e) {
      if (active.current)
        setError(
          "Email notification could not be confirmed. Refresh signup requests before retrying. The request remains available for review.",
        );
    } finally {
      if (active.current) {
        await load();
        setBusy(false);
      }
    }
  };
  return (
    <section
      ref={section}
      tabIndex={-1}
      id="access-requests"
      aria-label="Owner access requests"
    >
      <div className="section-heading">
        <h3>Verified signup requests</h3>
        <button type="button" disabled={busy} onClick={() => void load()}>
          {error ? "Retry loading signup requests" : "Refresh signup requests"}
        </button>
      </div>
      <p>
        Check the person and their role using their verified email before approving access.
      </p>
      {error && <Notice error>{error}</Notice>}
      {noticeMessage && <p role="status">{noticeMessage}</p>}
      {!rows && !error && <PageSkeleton label="Loading signup requests" />}
      {!error && rows?.length === 0 && (
        <Empty title="No signup requests">
          New requests appear here after email verification.
        </Empty>
      )}
      {rows?.map((row) => (
        <article className="create-form" key={row.id}>
          <h4>
            {row.first_name} {row.last_name}
          </h4>
          <p>
            Requested <span className="request-value">{row.requested_role}</span> · <span className="request-value">{row.status}</span>
          </p>
          <p>Verified email: {row.verified_email}</p>
          {row.current_verified_email !== row.verified_email && (
            <p>
              Current verified contact:{" "}
              {row.current_verified_email ?? "No verified email available"}.
              Check the identity change before approval.
            </p>
          )}
          <p>
            {row.notification === "sent"
              ? "Owner notification sent."
              : row.notification_error
                ? `Notification unavailable (${row.notification_error}). The request is still saved.`
                : "Email notification pending or unconfirmed. Review does not depend on email."}
          </p>
          {row.status === "pending" ? (
            <fieldset className="entry-fields" disabled={busy || locked || !!error}>
              {row.notification !== "sent" && (
                <div>
                  {row.notification_error === "uncertain" && (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={!!acknowledged[row.id]}
                        onChange={(e) =>
                          setAcknowledged({
                            ...acknowledged,
                            [row.id]: e.target.checked,
                          })
                        }
                      />
                      A prior email may have arrived. I accept that retrying
                      could send a duplicate notification.
                    </label>
                  )}
                  <button
                    type="button"
                    disabled={
                      row.notification_error === "uncertain" &&
                      !acknowledged[row.id]
                    }
                    onClick={() =>
                      void notify(row, row.notification === "manual_review")
                    }
                  >
                    {row.notification === "manual_review"
                      ? "Allow notification retry"
                      : "Check/send owner notification"}
                  </button>
                </div>
              )}
              <hr className="decision-rule" />
              <label className="field">
                Role to approve
                <select
                  value={roles[row.id] ?? row.requested_role}
                  onChange={(e) => {
                    setRoles({ ...roles, [row.id]: e.target.value });
                    setConfirmed({ ...confirmed, [row.id]: false });
                  }}
                >
                  <option value="player">Player — view only</option>
                  <option value="coach">Coach</option>
                  <option value="manager">Manager</option>
                </select>
              </label>
              {(roles[row.id] ?? row.requested_role) === "player" && roster.length > 0 && (
                <label className="field">
                  Match this account to a roster player (optional)
                  <select value={links[row.id] ?? ""} onChange={e => setLinks({...links, [row.id]: e.target.value})}>
                    <option value="">Leave unlinked</option>
                    {roster.map(p => <option key={p.id} value={p.id}>#{p.number} {p.name}</option>)}
                  </select>
                </label>
              )}
              <p>
                Coaches and managers receive the same plan/statistics
                permissions. Player access is read-only. Owner authority is
                unchanged.
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!confirmed[row.id]}
                  onChange={(e) =>
                    setConfirmed({ ...confirmed, [row.id]: e.target.checked })
                  }
                />
                I verified this applicant’s identity and the selected role.
              </label>
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!confirmed[row.id] || !row.current_verified_email}
                  onClick={() => setDecision({ id: row.id, revision: row.revision, approve: true })}
                >
                  Approve selected role
                </button>
                <button type="button" onClick={() => setDecision({ id: row.id, revision: row.revision, approve: false })}>
                  Decline request
                </button>
                {decision?.id === row.id && decision.revision === row.revision && <ActionDialog
                  title={`${decision.approve ? "Approve" : "Decline"} ${row.first_name} ${row.last_name}?`}
                  onClose={() => setDecision(null)}>
                  <p>{row.current_verified_email ?? row.verified_email} · Requested {row.requested_role} access.</p>
                  {decision.approve && <p>Grant {roles[row.id] ?? row.requested_role} access
                    {(roles[row.id] ?? row.requested_role) === "player" && links[row.id] &&
                      ` and link this account to ${roster.find(p => p.id === links[row.id])?.name ?? "the selected player"}`}.</p>}
                  <div className="actions">
                    <DialogBack>Keep pending</DialogBack>
                    <button type="button" className="primary" disabled={busy || locked || !!error || (decision.approve && (!confirmed[row.id] || !row.current_verified_email))}
                      onClick={() => { setDecision(null); void review(row, decision.approve); }}>
                      {decision.approve ? "Confirm approval" : "Decline this request"}
                    </button>
                  </div>
                </ActionDialog>}
              </div>
            </fieldset>
          ) : (
            <p>
              {row.confirmed_role
                ? `Confirmed role: ${row.confirmed_role}. Current permissions remain server-controlled.`
                : "Request declined. No team permission was granted."}
            </p>
          )}
        </article>
      ))}
    </section>
  );
}
