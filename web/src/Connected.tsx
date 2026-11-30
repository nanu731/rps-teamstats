import { rosterLabels } from "./domain.ts";
import { DialogBack, ActionDialog as ReceiptDialog } from "./Dialog.tsx";
import { confirmAction } from "./Dialog.tsx";
import { PageMemory, PageSkeleton } from "./PageMemory.tsx";
import { OpponentShootingEntry } from "./OpponentShootingEntry.tsx";
import { encodeOpponentBox } from "./server.ts";
import { CreateGameAssignments, GameAssignments, type GameSeats } from "./GameAssignments.tsx";
import { GameEnd } from "./GameEnd.tsx";
import { GameRosterAdd } from "./GameRosterAdd.tsx";
import { shootingHoopLabel } from "./practice-shooting.ts";
import { readPreference, rememberPreference, readTeamLink, teamLink, uuidPattern } from "./team-tools.ts";
import { Announcements } from "./Announcements.tsx";
import {
  ApplicantFields,
  PendingAccess,
  OwnerApplications,
  type ApplicantDraft,
} from "./Admission.tsx";
import { ProfileStatsShortcut, Stats } from "./Stats.tsx";
import { GameSeasons, Results } from "./Results.tsx";
import { GameBoxScore } from "./GameBoxScore.tsx";
import { chartShooting } from "./chart-box.ts";
import {
  finishedStatResults, publishedBoxRows,
  boxHasShooting,
  linkedBoxChart,
  type Results as PublishedResults,
} from "./results.ts";
import { Roster } from "./Roster.tsx";
import { WebSessions } from "./WebSessions.tsx";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Manual, Player } from "./domain.ts";
import { id, entryError, validateBoxValues } from "./domain.ts";
import {
  approvalDeadline,
  clientFor,
  applicantDetails,
  CoreServer,
  ServerError,
  KIND_LABEL,
  validateVersion,
  decodeManual,
  encodeRecords,
  operationConfirmed,
  recordChanges,
  recoveryIdentity,
} from "./server.ts";
import type {
  Access,
  SignupStatus,
  EditRequest,
  Game,
  Kind,
  Team,
  Version,
  PendingOperation,
  RecoveryIdentity,
} from "./server.ts";
import { ManualEntry, ManualSummary } from "./Manual.tsx";
import {
  Empty,
  Icon,
  CopyTeamLink,
  GameChoices,
  TeamLogo,
  Notice,
  Tabs,
  download,
  useUnsavedGuard,
  Scroller,
  statusLabel,
} from "./ui.tsx";
import type { NavigationGuard } from "./ui.tsx";
const CONFIG = "teamstats-web-public-config";
type TeamWork = { kind: "box" | "chart" | "practice" | "review"; target: string; title: string; date: string;
  reason: "assigned" | "clock" | "review" | "correction"; hoop: string | null; saved_at: string; session: string | null };
const isAssignment = (work: TeamWork) => work.reason === "assigned";
const workAction = (work: TeamWork) => work.reason === "review" ? "Review saved entries" :
  work.reason === "correction" ? "Review correction request"
    : work.kind === "box" ? "Open assigned box score stats"
    : work.hoop ? "Open assigned " + shootingHoopLabel(work.hoop).toLowerCase() : "Open assigned game chart";
const kinds = Object.keys(KIND_LABEL) as Kind[];
const capabilityLabel = (cap: string) =>
  ({
    "stats.record": "Enter after-game stats",
    "plans.manage": "Create and share practice plans",
    "stats.review": "Verify after-game stats",
    "stats.publish": "Publish own after-game stats",
    "datasets.reopen": "Allow stat corrections",
    "roster.manage": "Legacy roster grant",
    "members.manage": "Manage members",
    "sessions.manage": "Plan sessions and assign recorders",
    "sessions.record": "Record assigned sessions",
    "sessions.clock": "Control assigned game clock",
    "sessions.review": "Verify practice and shot-chart entries",
    "sessions.publish": "Publish own session entries",
    "sessions.reopen": "Allow session corrections",
  })[cap] ?? "Unknown access";
const resetWaitKey = "teamstats-reset-retry-after";
const resetWaitMs = 60_000;
const signupReceipt = "Verification email requested. Check your inbox or spam folder for the link. Keep using this email address. If you already verified it, sign in to check your team access.";
const signupReceiptKey = (origin: string) => "teamstats-signup-receipt:" + origin;
function saveSignupReceipt(origin: string, receipt?: {email: string; retryAt: number}) {
  try {
    if (receipt) sessionStorage.setItem(signupReceiptKey(origin), JSON.stringify(receipt));
    else sessionStorage.removeItem(signupReceiptKey(origin));
  } catch { /* The current screen still works without tab storage. */ }
}

const authProgress = {
  send: "Requesting sign-in email…",
  verify: "Checking code…",
  out: "Signing out…",
  google: "Opening Google…",
  signin: "Signing in…",
  signup: "Creating account…",
  resend: "Requesting verification email…",
  reset: "Sending reset link…",
  update: "Saving password…",
};

const destinations = [
  ["Announcements", "Announcements", "bulletin"],
  ["Published results", "Games", "court"],
  ["Practices & shots", "Practices", "calendar"],
  ["Stats", "Stats", "stats"],
  ["Roster", "Roster", "players"],
];

type HubPreferences = { theme: string; setTheme: (theme: string) => void; openDrafts?: () => void };

export function Connected({
  navigationGuard, theme, setTheme, openDrafts,
}: HubPreferences & {
  navigationGuard: NavigationGuard;
}) {
  const emailEnabled = import.meta.env.VITE_EMAIL_SIGN_IN_ENABLED === "true";
  const googleEnabled = import.meta.env.VITE_GOOGLE_SIGN_IN_ENABLED === "true";
  const [url, setUrl] = useState(""),
    [publicKey, setPublicKey] = useState(""),
    [client, setClient] = useState<SupabaseClient | null>(null),
    [error, setError] = useState(""),
    [user, setUser] = useState<User | null>(null),
    [checkingSession, setCheckingSession] = useState(true),
    [email, setEmail] = useState(""),
    [otp, setOTP] = useState(""),
    [pending, setPending] = useState(false),
    [authAction, setAuthAction] = useState<keyof typeof authProgress | null>(
      null,
    ),
    [sent, setSent] = useState(false),
    [authMode, setAuthMode] = useState("signin"),
    [resetUntil, setResetUntil] = useState(() => {
      const saved = Number(readPreference(resetWaitKey));
      return saved > Date.now() && saved <= Date.now() + resetWaitMs ? saved : 0;
    }),
    [emailPopup, setEmailPopup] = useState(false),
    [verificationSent, setVerificationSent] = useState(false),
    [resendUntil, setResendUntil] = useState(0),
    [expiredLink, setExpiredLink] = useState(() =>
      [location.search.slice(1), location.hash.slice(1)].some(
        (params) =>
          new URLSearchParams(params).get("error_code") === "otp_expired",
      ),
    ),
    [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [applicant, setApplicant] = useState<ApplicantDraft>({
      first_name: "",
      last_name: "",
      requested_role: "",
    }),
    [admission, setAdmission] = useState<SignupStatus | null>(null),
    [showPassword, setShowPassword] = useState(false),
    [recovering, setRecovering] = useState(false),
    [failedEmailLink, setFailedEmailLink] = useState(false),
    [passwordReceiptUser, setPasswordReceiptUser] = useState(""),
    [teams, setTeams] = useState<Team[]>([]),
    [team, setTeam] = useState(""),
    [message, setMessage] = useState(""),
    [approvalNotice, setApprovalNotice] = useState("");
  const resetCooldown = resetUntil > Date.now();
  useEffect(() => {
    if (!resetUntil) return;
    const timer = window.setTimeout(() => setResetUntil(0), Math.max(0, resetUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [resetUntil]);
  useEffect(() => {
    if (!resendUntil) return;
    const timer = window.setTimeout(() => setResendUntil(0), Math.max(0, resendUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [resendUntil]);
  const authGate = useRef(false);
  const browserClient = useRef<SupabaseClient | null>(null);
  const server = useMemo(
      () => (client ? new CoreServer(client, url, publicKey) : null),
      [client],
    ),
    generation = useRef(0),
    actorRef = useRef<string | null>(null),
    recoveryRef = useRef<RecoveryIdentity | null>(null);
  const forgetRecovery = (origin: string) => {
    recoveryRef.current = null;
    setRecovering(false);
    try { sessionStorage.removeItem("teamstats-password-recovery:" + origin); } catch { /* Tab storage is optional. */ }
  };
  useEffect(() => {
    try {
      const saved = ["127.0.0.1", "localhost"].includes(location.hostname)
        ? localStorage.getItem(CONFIG)
        : null;
      const config = saved ? JSON.parse(saved) : null;
      const u = import.meta.env.VITE_SUPABASE_URL ?? config?.url ?? "",
        k = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? config?.key ?? "";
      setUrl(u);
      setPublicKey(k);
      if (u && k) {
        // Only one client may exchange the recovery link when effects run twice.
        browserClient.current ??= clientFor(u, k);
        const authClient = browserClient.current;
        const search = new URLSearchParams(location.search);
        const fragment = new URLSearchParams(location.hash.slice(1));
        let callback = search.has("code") || fragment.get("type") === "recovery";
        const hasLinkError = search.has("error") || fragment.has("error") || search.has("error_code") || fragment.has("error_code");
        const key = "teamstats-password-recovery:" + u;
        let disposed = false;
        // Subscribe before React renders the team client. Only the email tab owns recovery.
        const { data } = authClient.auth.onAuthStateChange((event, session) => {
          if (disposed) return;
          if (session || event === "SIGNED_OUT" || callback || hasLinkError) {
            saveSignupReceipt(u);
            setVerificationSent(false);
            setAuthMode(mode => mode === "signup" ? "signin" : mode);
            setMessage(current => current === signupReceipt ? "" : current);
            if (event === "SIGNED_OUT") setEmail("");
          } else if (event === "INITIAL_SESSION" && emailEnabled) {
            try {
              const saved = JSON.parse(sessionStorage.getItem(signupReceiptKey(u)) ?? "null");
              if (typeof saved?.email === "string" && Number.isFinite(saved.retryAt)) {
                setEmail(saved.email);
                setResendUntil(saved.retryAt > Date.now() ? Math.min(saved.retryAt, Date.now() + resetWaitMs) : 0);
                setVerificationSent(true);
                setAuthMode("signup");
                setMessage(signupReceipt);
              }
            } catch { /* Optional tab storage. */ }
          }
          const incoming = recoveryIdentity(session);
          let resume = false;
          if (event === "INITIAL_SESSION" && !callback && !hasLinkError && incoming) {
            try { resume = sessionStorage.getItem(key) === JSON.stringify(incoming); } catch { /* Tab storage is optional. */ }
          }
          if (incoming && ((callback && event === "PASSWORD_RECOVERY") || resume)) {
            callback = false;
            recoveryRef.current = incoming;
            try { sessionStorage.setItem(key, JSON.stringify(incoming)); } catch { /* Continue in memory. */ }
            setEmail(session?.user.email ?? "");
            setResetUntil(0);
            rememberPreference(resetWaitKey, "");
            setFailedEmailLink(false);
            setRecovering(true);
            setAuthMode("update");
            setPassword("");
            setConfirmation("");
            setShowPassword(false);
          } else if (callback && event === "SIGNED_IN" && !new URLSearchParams(location.search).has("code")) {
            callback = false;
          } else if (event === "SIGNED_OUT" || (recoveryRef.current &&
              (incoming?.userID !== recoveryRef.current.userID || incoming?.sessionID !== recoveryRef.current.sessionID))) {
            forgetRecovery(u);
            setAuthMode("signin");
            setPassword("");
            setConfirmation("");
          } else if (event === "INITIAL_SESSION" && !resume && !recoveryRef.current) {
            try { sessionStorage.removeItem(key); } catch { /* No saved step. */ }
          }
        });
        void authClient.auth.initialize().then(result => {
          if (disposed) return;
          // A code left in the URL was never exchanged, e.g. mail opened in a different browser.
          if (hasLinkError || (callback && (result.error || new URLSearchParams(location.search).has("code")))) {
            callback = false;
            setFailedEmailLink(true);
            const clean = new URL(location.href);
            for (const param of ["code", "error", "error_description", "error_code"]) clean.searchParams.delete(param);
            if (fragment.has("error") || fragment.has("error_code")) clean.hash = "";
            history.replaceState(history.state, "", clean);
          }
        });
        setClient(authClient);
        return () => { disposed = true; data.subscription.unsubscribe(); };
      }
      else setCheckingSession(false);
    } catch {
      setCheckingSession(false);
      setError(
        "The team connection could not be opened. Ask the team owner to check connection settings.",
      );
    }
  }, []);
  const verify = async (keep = false) => {
    if (!client || !server) return;
    const g = ++generation.current;
    if (!keep) {
      server.epoch++;
      setUser(null);
      setAdmission(null);
      setTeams([]);
      setTeam("");
    }
    setError("");
    setPending(true);
    try {
      const local = await client.auth.getSession();
      if (g !== generation.current) return;
      if (local.error) throw new ServerError("session");
      if (!local.data.session) {
        actorRef.current = null;
        setUser(null);
        setAdmission(null);
        setTeams([]);
        setTeam("");
        server.epoch++;
        return;
      }
      const u = await server.identity();
      const status = await server.admission();
      if (g !== generation.current) return;
      setAdmission(status);
      if (!status.has_access) {
        actorRef.current = u.id;
        setUser(u);
        setTeams([]);
        setTeam("");
        setMessage(
          "Email verified. Team access requires the owner's approval.",
        );
        return;
      }
      const rows = await server.rows<Team>("teams", "id,name");
      if (g !== generation.current) return;
      if (actorRef.current !== null && actorRef.current !== u.id) {
        server.epoch++;
        setTeam("");
      }
      actorRef.current = u.id;
      setUser(u);
      setTeams(rows);
      const approval = `teamstats-approval-notice:${server.namespace}:${u.id}`;
      if (rows.length && status.request?.status === "approved" && readPreference(approval) === "on") {
        setApprovalNotice(u.id);
        rememberPreference(approval, "shown");
      }
      const link = readTeamLink(location.hash);
      const preferred = readPreference(`teamstats-team:${url}:${u.id}`);
      setTeam((current) => {
        const requested = link?.team ?? (location.hash === "#access-requests" ? new URLSearchParams(location.search).get("reviewTeam") : null);
        return [requested, current, preferred].find((candidate) => rows.some((t) => t.id === candidate))
          ?? (rows.length === 1 ? rows[0].id : "");
      });
      if (link && !rows.some(t=>t.id===link.team)) {
        setError("The linked team is unavailable for this account. Confirm access with your team owner.");
      }
      setMessage("");
    } catch (e) {
      if (g === generation.current) {
        if (
          e instanceof ServerError &&
          ["401", "403", "42501"].includes(e.code)
        ) {
          actorRef.current = null;
          setUser(null);
          setAdmission(null);
          setTeams([]);
          setTeam("");
          server.epoch++;
        }
        setError(entryError(e));
      }
    } finally {
      if (g === generation.current) {
        setPending(false);
        setCheckingSession(false);
      }
    }
  };
  useEffect(() => {
    if (!server || !user) return;
    const follow = async () => {
      const target = readTeamLink(location.hash);
      if (target && target.team !== team && await navigationGuard.current()) void verify(true);
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [server, user?.id, team]);
  useEffect(() => {
    if (!client) return;
    let disposed = false;
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      if (disposed) return;
      const same =
        actorRef.current !== null && actorRef.current === session?.user.id;
      if (!same) {
        setPasswordReceiptUser((id) => id === session?.user.id ? id : "");
        setCheckingSession(Boolean(session));
        if (_event === "SIGNED_OUT" || actorRef.current !== null)
          setApplicant({ first_name: "", last_name: "", requested_role: "" });
        generation.current++;
        server!.epoch++;
        setUser(null);
        setAdmission(null);
        setTeams([]);
        setTeam("");
        actorRef.current = null;
      }
      setTimeout(() => {
        if (!disposed) void verify(same);
      }, 0);
    });
    void verify();
    return () => {
      disposed = true;
      generation.current++;
      server!.epoch++;
      data.subscription.unsubscribe();
    };
  }, [client]);
  const auth = async (action: keyof typeof authProgress) => {
    if (!client || pending || authGate.current || (action === "reset" && resetCooldown) ||
        (action === "resend" && ((!verificationSent && !(authMode === "signin" && expiredLink)) ||
          resendUntil > Date.now()))) return;
    authGate.current = true;
    setAuthAction(action);
    setPending(true);
    setError("");
    setMessage("");
    try {
      if (action === "out") {
        if (!(await navigationGuard.current())) return;
        forgetRecovery(url);
        generation.current++;
        server!.epoch++;
        setUser(null);
        setAdmission(null);
        setTeams([]);
        setTeam("");
        setApplicant({ first_name: "", last_name: "", requested_role: "" });
        const { error } = await client.auth.signOut({ scope: "local" });
        if (error)
          throw Error(
            "Team entries are hidden, but sign-out could not be confirmed. Check your sign-in before continuing.",
          );
        setMessage("Signed out.");
      } else if (action === "signin") {
        setFailedEmailLink(false);
        setExpiredLink(false);
        const { error } = await client.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error)
          throw Error(
            "Sign-in failed. Check your email and password. Verify your email first, or use Reset password.",
          );
        setPassword("");
      } else if (action === "signup") {
        if (password !== confirmation)
          throw Error(
            "The passwords do not match. Enter the same password in both fields.",
          );
        const { data, error } = await client.auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: location.origin,
            data: applicantDetails(
              applicant.first_name,
              applicant.last_name,
              applicant.requested_role,
            ),
          },
        });
        if (error)
          throw Error(
            "The account request could not finish. Check your email address and password, then try again. If you already have an account, sign in or reset your password.",
          );
        setPassword("");
        setConfirmation("");
        if (!data.session) {
          const retryAt = Date.now() + resetWaitMs;
          saveSignupReceipt(url, { email: email.trim(), retryAt });
          setEmailPopup(true);
          setVerificationSent(true);
          setResendUntil(retryAt);
          setMessage(signupReceipt);
        }
      } else if (action === "resend") {
        const retryAt = Date.now() + resetWaitMs;
        setResendUntil(retryAt);
        if (verificationSent) saveSignupReceipt(url, { email: email.trim(), retryAt });
        const { error: resendError } = await client.auth.resend({type: "signup", email: email.trim(), options: {emailRedirectTo: location.origin}});
        if (resendError) {
          setError(resendError.status === 429
            ? "Too many email requests. Wait a minute before trying again."
            : "We couldn’t request a verification email. Wait a minute and try again.");
        } else {
          setMessage("If this address still needs verification, check your inbox and Spam for a new link.");
        }
      } else if (action === "reset") {
        const { error } = await client.auth.resetPasswordForEmail(
          email.trim(),
          { redirectTo: location.origin },
        );
        const limited = error?.status === 429 || error?.code === "over_email_send_rate_limit";
        if (!error || limited) {
          const retryAt = Date.now() + resetWaitMs;
          setResetUntil(retryAt);
          rememberPreference(resetWaitKey, String(retryAt));
        }
        if (limited)
          throw Error("Too many reset requests. Wait at least a minute before trying again. If you already requested a link, check your inbox and spam folder.");
        if (error)
          throw Error("We couldn’t request a reset email. Check your connection and try again. If it keeps happening, contact the team owner.");
        setEmailPopup(true);
        setAuthMode("resetSent");
        setMessage(
          "If this email has an account, open the newest reset link in the same browser you used here. Then choose and save a new password.",
        );
      } else if (action === "update") {
        if (!recovering || password !== confirmation)
          throw Error(
            "Enter matching passwords from your password-reset link.",
          );
        const binding = recoveryRef.current;
        if (!binding || !server)
          throw Error(
            "Open a new password-reset link before changing your password.",
          );
        await server.changeRecoveryPassword(
          password,
          binding,
          publicKey,
          () => recoveryRef.current === binding,
        );
        if (recoveryRef.current !== binding) return;
        forgetRecovery(url);
        setPassword("");
        setConfirmation("");
        setAuthMode("signin");
        setPasswordReceiptUser(binding.userID);
      } else if (action === "google") {
        const { error } = await client.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: location.origin },
        });
        if (error)
          throw Error(
            "Google sign-in could not start. Try again or ask the team owner.",
          );
      } else if (action === "send") {
        const { error } = await client.auth.signInWithOtp({
          email: email.trim(),
          options: {
            shouldCreateUser: true,
            emailRedirectTo: location.origin,
          },
        });
        if (error)
          throw Error(
            "The sign-in email could not be requested. Check your address or ask the team owner for help.",
          );
        setSent(true);
        setMessage(
          "Email requested. Check your inbox and Spam. Open the sign-in link in this browser.",
        );
      } else {
        const { error } = await client.auth.verifyOtp({
          email: email.trim(),
          token: otp,
          type: "email",
        });
        if (error)
          throw Error(
            "The code could not be verified. Check the code or request a new email.",
          );
      }
    } catch (e) {
      if (action === "resend") setError("We couldn’t request a verification email. Wait a minute and try again.");
      else setError(entryError(e));
    } finally {
      authGate.current = false;
      setAuthAction(null);
      setPending(false);
    }
  };
  if (authAction === "out") return <p role="status">{authProgress.out}</p>;
  if (checkingSession && !recovering)
    return <PageSkeleton label="Checking sign-in" />;
  const startReset = () => {
    setFailedEmailLink(false);
    setExpiredLink(false);
    setAuthMode("reset");
    setMessage("");
    setError("");
    setPassword("");
    setConfirmation("");
    setShowPassword(false);
  };
  if (failedEmailLink && !recovering && (user || !expiredLink)) return (
    <section className="sign-in-page"><div className="sign-in-form">
      <h1>This email link couldn’t be opened</h1>
      <p>Open the newest link in the browser where you requested it. If it has expired, request a new one.</p>
      <button type="button" className="primary" onClick={startReset}>Request a new password reset</button>
      <button type="button" onClick={() => { setFailedEmailLink(false); setAuthMode("signin"); }}>
        {user ? "Continue to TeamStats" : "Back to sign in"}
      </button>
    </div></section>
  );
  if (!client || !user || recovering || authMode.startsWith("reset"))
    return (
      <section className="sign-in-page" aria-label="TeamStats account access">
        {emailPopup && ((authMode === "signup" && verificationSent) || authMode === "resetSent") && <ReceiptDialog icon="✉" title="Check your email" onClose={() => setEmailPopup(false)}>
          <p>{authMode === "signup" ? <>Verification link requested for <strong>{email.trim()}</strong>.</> : "If this address has an account, check your inbox or spam folder for the reset link."}</p>
          {authMode === "signup" && <p>Open the link in your inbox or spam folder to send your team access request. Keep using this email address.</p>}
          <div className="actions"><DialogBack className="primary">Got it</DialogBack></div>
        </ReceiptDialog>}
        <div className="sign-in-form">
          <h1>
            {authMode === "signup"
              ? verificationSent ? "Verify your email" : "Create your account"
              : authMode === "resetSent"
                ? "Check your inbox"
                : authMode === "reset"
                  ? "Reset your password"
                  : authMode === "update"
                    ? "Choose a new password"
                    : authMode === "email"
                      ? "Sign in with an email link"
                      : "Sign in to TeamStats"}
          </h1>
          {recovering && <p>Choose a new TeamStats password for <strong>{email}</strong>.</p>}
          {authMode === "signup" && !verificationSent && (
            <p>After you tap Create account, check your inbox or spam folder for a verification link. Open it to send your team access request to the owner.</p>
          )}
          {!client || (!emailEnabled && !googleEnabled && !recovering) ? (
            <Empty title="Team sign-in is not ready">
              Ask the team owner to finish setting up team sign-in.
            </Empty>
          ) : (
            <>
              {!recovering && emailEnabled && !authMode.startsWith("reset") && (
                <Tabs
                  items={["Sign in", "Create account"]}
                  value={
                    authMode === "signup"
                      ? "Create account"
                      : "Sign in"
                  }
                  onChange={(v) => {
                    setAuthMode(
                      v === "Create account"
                        ? "signup"
                        : "signin",
                    );
                    setSent(false);
                    saveSignupReceipt(url);
                    setVerificationSent(false);
                    setOTP("");
                    setError("");
                    setMessage("");
                    setPassword("");
                    setConfirmation("");
                  }}
                  disabled={pending}
                  label="Account action"
                />
              )}
              {error && <Notice error>{error}</Notice>}
              <p
                role="status"
                className={message && !pending ? "receipt" : "muted"}
              >
                {pending
                  ? authAction
                    ? authProgress[authAction]
                    : "Checking sign-in…"
                  : message}
              </p>
              {expiredLink && !recovering && authMode === "signin" && (
                <Notice error>
                  This email link has expired or was already used.
                  <details>
                    <summary>Verification and password help</summary>
                    <p>Verifying a new account? Check for a newer verification email or enter your email below and choose Resend verification email.</p>
                    <p>Resetting a password? Choose Forgot password? for a new reset link.</p>
                  </details>
                </Notice>
              )}
              {authMode === "signup" && verificationSent ? (
                <>
                  <p>Address entered: <strong>{email.trim()}</strong></p>
                  <div className="actions">
                    <button type="button" className="primary" disabled={pending || !!resendUntil} onClick={() => void auth("resend")}>
                      {resendUntil ? "Resend available in a minute" : "Resend verification email"}
                    </button>
                    <button type="button" disabled={pending} onClick={() => {
                      saveSignupReceipt(url);
                      setVerificationSent(false); setPassword(""); setConfirmation(""); setMessage(""); setError("");
                    }}>Correct email address</button>
                  </div>
                  <details><summary>Need help with the verification link?</summary>
                    <p>Check Spam and the typed address. If you entered the wrong address, start again with the correct one. Contact your coach or team owner privately if you still need help. Keep your password and verification link private.</p>
                  </details>
                </>
              ) : authMode === "resetSent" ? (
                <div className="actions">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      setAuthMode("reset");
                      setMessage("");
                      setError("");
                    }}
                  >
                    Change email
                  </button>
                  <button
                    type="button"
                    disabled={pending || resetCooldown}
                    onClick={() => void auth("reset")}
                  >
                    {resetCooldown
                      ? "Resend available in a minute"
                      : "Send another link"}
                  </button>
                </div>
              ) : emailEnabled || recovering ? (
                <form
                  aria-busy={pending}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void auth(
                      authMode === "email"
                        ? sent
                          ? "verify"
                          : "send"
                        : (authMode as
                            "signin" | "signup" | "reset" | "update"),
                    );
                  }}
                >
                  <fieldset disabled={pending} className="entry-fields">
                    {authMode === "signup" && !verificationSent && (
                      <ApplicantFields
                        value={applicant}
                        onChange={setApplicant}
                      />
                    )}
                    {authMode !== "update" && (
                      <label className="field">
                        Email
                        <input
                          type="email"
                          name="email"
                          spellCheck={false}
                          autoCapitalize="none"
                          autoComplete="username"
                          required
                          value={email}
                          readOnly={authMode === "email" && sent}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </label>
                    )}
                    {authMode === "signin" && expiredLink && (
                      <button type="button" disabled={!!resendUntil} onClick={(event) => {
                        const emailField = event.currentTarget.form?.querySelector<HTMLInputElement>('input[type="email"]');
                        if (emailField?.reportValidity()) void auth("resend");
                      }}>
                        {resendUntil ? "Resend available in a minute" : "Resend verification email"}
                      </button>
                    )}
                    {["signin", "signup", "update"].includes(authMode) && (
                      <>
                        <label className="field">
                          {authMode === "update" ? "New password" : "Password"}
                          <input
                            type={showPassword ? "text" : "password"}
                            name="password"
                            autoComplete={
                              authMode === "signin"
                                ? "current-password"
                                : "new-password"
                            }
                            required
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                          />
                        </label>
                        {authMode === "signin" && (
                          <button
                            type="button"
                            className="back"
                            onClick={startReset}
                          >
                            Forgot password?
                          </button>
                        )}
                        {authMode !== "signin" && (
                          <label className="field">
                            Confirm password
                            <input
                              type={showPassword ? "text" : "password"}
                              name="confirm-password"
                              autoComplete="new-password"
                              required
                              value={confirmation}
                              onChange={(e) => setConfirmation(e.target.value)}
                            />
                          </label>
                        )}
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={showPassword}
                            onChange={(e) => setShowPassword(e.target.checked)}
                          />
                          Show password
                        </label>
                      </>
                    )}
                    {authMode === "email" && sent ? (
                      <details>
                        <summary>Use a code instead</summary>
                        <label className="field">
                          Email code
                          <input
                            value={otp}
                            onChange={(e) => setOTP(e.target.value)}
                            autoComplete="one-time-code"
                            inputMode="numeric"
                            required
                          />
                        </label>
                        <button className="primary" type="submit">
                          {authAction === "verify"
                            ? authProgress.verify
                            : "Verify code"}
                        </button>
                      </details>
                    ) : (
                      <button
                        className="primary"
                        type="submit"
                        disabled={authMode === "reset" && resetCooldown}
                      >
                        {pending
                          ? authAction && authAction !== "google"
                            ? authProgress[authAction]
                            : "Please wait…"
                          : authMode === "signup"
                            ? "Create account"
                            : authMode === "reset"
                              ? resetCooldown
                                ? "Try again in a minute"
                                : "Send reset link"
                              : authMode === "update"
                                ? "Save new password"
                                : authMode === "email"
                                  ? "Email me a sign-in link"
                                  : "Sign in"}
                      </button>
                    )}
                  </fieldset>
                  {authMode === "email" && sent && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        setSent(false);
                        setOTP("");
                        setMessage("");
                        setError("");
                      }}
                    >
                      Change email or try again
                    </button>
                  )}
                </form>
              ) : null}
              {!recovering && (
                <div className="sign-in-options">
                  {emailEnabled && authMode.startsWith("reset") && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        setAuthMode("signin");
                        setError("");
                        setMessage("");
                      }}
                    >
                      {user ? "Back to TeamStats" : "Back to sign in"}
                    </button>
                  )}
                  {authMode === "signin" && <details open={!emailEnabled || undefined}>
                    <summary>Other sign-in options</summary>
                    {emailEnabled && <button type="button" disabled={pending} onClick={() => {
                      setAuthMode("email"); setSent(false); setOTP(""); setMessage(""); setError(""); setPassword("");
                    }}>Sign in by email link</button>}
                  {googleEnabled && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => void auth("google")}
                    >
                      {authAction === "google"
                        ? authProgress.google
                        : "Continue with Google"}
                    </button>
                  )}</details>}
                </div>
              )}
            </>
          )}
        </div>
      </section>
    );
  const awaitingAccess = admission?.has_access === false;
  const accountControls = (profile: boolean) => (<>
    {!profile && team && client && (
      <button
        type="button"
        disabled={pending}
        onClick={() => void verify(true)}
      >
        Check sign-in
      </button>
    )}
    {message && (
      <p className="receipt" role="status">
        {message}
      </p>
    )}
    <div className="account-strip">
      {!profile && <><strong>Account verified</strong><span>{user.email ?? "Verified account"}</span></>}
      {emailEnabled && <button type="button" disabled={pending} onClick={() => {
        setEmail(user.email ?? "");
        startReset();
      }}>Reset password</button>}
      <button
        type="button"
        disabled={pending}
        onClick={() => void auth("out")}
      >
        Sign out of this browser
      </button>
    </div>
    {teams.length > 1 && (
      <label className="field">
        Team
        <select
          value={team}
          onChange={async (e) => {
            const nextTeam = e.target.value;
            if (await navigationGuard.current()) {
              if (readTeamLink(location.hash)) history.replaceState(null, "", location.pathname + location.search);
              setTeam(nextTeam);
              if (user) rememberPreference(`teamstats-team:${url}:${user.id}`, nextTeam);
            }
          }}
        >
          <option value="">Choose a team</option>
          {teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
    )}
  </>);
  return (
    <>
      {!team && !awaitingAccess && (
        <div className="page-heading">
          <div>
            <h1>Team</h1>
          </div>
          {client && !team && (
            <button
              type="button"
              disabled={pending}
              onClick={() => void verify(true)}
            >
              {pending ? "Checking…" : "Check sign-in"}
            </button>
          )}
        </div>
      )}
      {error && (
        <Notice error>
          {error}
          <button
            type="button"
            disabled={pending}
            onClick={() => void verify(true)}
          >
            Retry connection
          </button>
        </Notice>
      )}
      {user && passwordReceiptUser === user.id && (
        <p className="receipt" role="status">Password updated.</p>
      )}
      {(!team || !admission?.has_access) && <details className="account-details" open={!team && !awaitingAccess}>
        <summary>Account and team · verified</summary>
        {accountControls(false)}
      </details>}
      {user && server && admission && !admission.has_access && (
        <PendingAccess
          key={user.id}
          server={server}
          user={user}
          initial={admission}
          onApproved={() => void verify(true)}
        />
      )}
      {user && team && server && admission?.has_access && approvalNotice === user.id && (
        <Notice><p role="status">The team server confirmed your access request was approved.</p>
          <button type="button" onClick={() => setApprovalNotice("")}>Dismiss approval notice</button>
        </Notice>
      )}
      {user && team && server && admission?.has_access && (
        <SharedTeam
          key={user.id + ":" + team}
          server={server}
          team={teams.find((t) => t.id === team)!}
          actor={user.id}
          theme={theme} setTheme={setTheme} openDrafts={openDrafts}
          accountControls={accountControls} email={user.email}
          applicant={admission.request}
          navigationGuard={navigationGuard}
        />
      )}
    </>
  );
}
function SharedTeam({
  navigationGuard,
  server,
  team,
  actor, theme, setTheme, openDrafts, accountControls, email, applicant,
}: HubPreferences & {
  accountControls: (profile: boolean) => React.ReactNode;
  email?: string;
  applicant: SignupStatus["request"];
  server: CoreServer;
  team: Team;
  actor: string;
  navigationGuard: NavigationGuard;
}) {
  const adminKey = `teamstats-web-admin-pending:${encodeURIComponent(server.namespace)}:${team.id}:${actor}`;
  type AdminAttempt = { name: string; args: Record<string, unknown>; person?: string };
  const [adminAttempt, setAdminAttempt] = useState<AdminAttempt | null>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(adminKey) ?? "null");
    } catch {
      return { name: "unreadable", args: {} };
    }
  });
  const pendingReview = adminAttempt?.name === "web_review_join_request" || adminAttempt?.name === "web_approve_linked_player";
  const [showDecisionRecovery, setShowDecisionRecovery] = useState(false);
  const [reviewCheck, setReviewCheck] = useState(0);
  const [adminChecked, setAdminChecked] = useState(false);
  const [access, setAccess] = useState<Access | null>(null),
    [games, setGames] = useState<Game[]>([]),
    [roster, setRoster] = useState<Player[]>([]),
    [revisions, setRevisions] = useState<Player[]>([]),
    [game, setGame] = useState<Game | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [creatingGame, setCreatingGame] = useState(false),
    [showSeasons, setShowSeasons] = useState(false),
    [manage, setManage] = useState(false),
    [showRequests, setShowRequests] = useState(false),
    [members, setMembers] = useState<{ status: string; user_id: string }[]>([]),
    [requestedApplicants, setRequestedApplicants] = useState<string[] | null>(
      null,
    ),
    [identities, setIdentities] = useState<
      { user_id: string; email: string | null; phone: string | null }[]
    >([]),
    [opponent, setOpponent] = useState(""),
    [date, setDate] = useState(new Date().toLocaleDateString("en-CA")),
    [venue, setVenue] = useState("home"),
    [type, setType] = useState("regularSeason"),
    [newID, setNewID] = useState(id),
    [boxUser, setBoxUser] = useState(""),
    [chartUser, setChartUser] = useState(""),
    [unavailable, setUnavailable] = useState<string[]>([]),
    [uncertain, setUncertain] = useState(false),
    [section, setSection] = useState("Announcements"),
    [chartGame, setChartGame] = useState<Game | null>(null),
    [chartShortcut, setChartShortcut] = useState(""),
    [practiceLink, setPracticeLink] = useState(""),
    [hoopLink, setHoopLink] = useState<{ practice: string; name: string; recover?: boolean }>(),
    [work, setWork] = useState<TeamWork[] | null>(null),
    [workIssue, setWorkIssue] = useState(false),
    [workRefresh, refreshWork] = useState(0),
    [gameShortcut, setGameShortcut] = useState<"box" | "review" | null>(null),
    [gameSearch, setGameSearch] = useState(""),
    [adminTarget, setAdminTarget] = useState(""),
    [adminCap, setAdminCap] = useState(""),
    [adminRole, setAdminRole] = useState(""),
    [linkedPlayer, setLinkedPlayer] = useState(""),
    [adminLocked, setAdminLocked] = useState(!!adminAttempt),
    [adminReceipt, setAdminReceipt] = useState("");
  const playing = roster.map(player => player.id).filter(id => !unavailable.includes(id));
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const mainContent = useRef<HTMLDivElement>(null);
  const followedLink = useRef("");
  const assignmentKey = `teamstats-assignment-notices:${server.namespace}:${actor}:${team.id}`;
  const [assignmentNotices, setAssignmentNotices] = useState(() => readPreference(assignmentKey) === "on");
  const buffer = `teamstats-web-session-buffer:${encodeURIComponent(server.namespace)}:${team.id}:${actor}`;
  const retainedWrite = (listed = games): { game?: Game; session: boolean; practice?: string; hoop?: string } | null => {
    try {
      const manual = `teamstats-manual-pending:${encodeURIComponent(server.namespace)}:${actor}:${team.id}:`;
      const game = listed.find((entry) => sessionStorage.getItem(manual + entry.id));
      if (game) return { game, session: false };
      const raw = sessionStorage.getItem(buffer + ":pending");
      if (raw) {
        try {
          const saved = JSON.parse(raw);
          const game = listed.find((entry) => entry.id === saved.operation?.game);
          return { game, session: true };
        } catch { return { session: true }; }
      }
      for (const key of Object.keys(sessionStorage)) {
        if (!key.startsWith(buffer + ":") || !key.endsWith(":hoop")) continue;
        const practice = key.slice(buffer.length + 1, -":hoop".length);
        if (!uuidPattern.test(practice)) continue;
        const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
        if (saved?.operation) return { session: true, practice, hoop: saved.hoop };
      }
    } catch { /* The editor reports unavailable recovery storage. */ }
    return null;
  };
  const retained = retainedWrite();
  async function loadWork() {
    const result = await server.command<TeamWork[]>(team.id, "web_team_work", {});
    if (!Array.isArray(result)) return [];
    // Staff save straight to the team. Legacy reviewers may still have assignments.
    return result.filter((item) => item.reason !== "clock" && (isAssignment(item) || !(access?.is_owner ||
      access?.capabilities.includes(item.kind === "review" ? "stats.publish" : "sessions.publish"))));
  }
  const accessRevision = access?.access_revision;
  useEffect(() => {
    if (accessRevision === undefined) return;
    let current = true;
    setWorkIssue(false);
    loadWork().then((result) => { if (current) setWork(result); }).catch((problem) => {
      if (!current) return;
      setWork(null);
      if (problem instanceof ServerError && ["401", "403", "42501", "account_changed"].includes(problem.code)) conceal();
      else if (!(problem instanceof ServerError && ["PGRST202", "42883"].includes(problem.code))) setWorkIssue(true);
    });
    return () => { current = false; };
  }, [accessRevision, section, chartGame, game, workRefresh]);

  function workKey(item: TeamWork) {
    // A rostered chart seat keeps its identity when the first chart is created.
    const chartSeat = item.kind === "chart" && item.reason === "assigned" &&
      games.some((g) => g.id === item.target && g.game_roster);
    return [item.kind, item.target, item.reason, item.hoop, chartSeat ? null : item.session].join(":");
  }
  async function openWork(selectedWork: TeamWork) {
    if (!(await navigationGuard.current())) return;
    setWorkIssue(false);
    try {
      const current = await loadWork();
      setWork(current);
      const selectedKey = workKey(selectedWork);
      const item = current.find((entry) => workKey(entry) === selectedKey);
      if (!item) {
        setError("This assignment or review is no longer available. Choose from the current team work.");
        return;
      }
      if (item.kind === "practice") {
        setGame(null);
        setChartGame(null);
        setPracticeLink(item.target);
        setHoopLink(item.hoop ? { practice: item.target, name: item.hoop } : undefined);
        setSection("Practices & shots");
        return;
      }
      const selected = games.find((candidate) => candidate.id === item.target);
      if (!selected) throw Error("This game is no longer available.");
      setGame(selected);
      setGameShortcut(item.kind === "review" || item.kind === "box" ? item.kind : null);
      setChartGame(item.kind === "chart" ? selected : null);
      setChartShortcut(item.kind === "chart" ? item.session ?? "" : "");
      setSection(item.kind === "chart" ? "Published results" : "Game stats");
    } catch (problem) {
      if (problem instanceof ServerError && ["401", "403", "42501", "account_changed"].includes(problem.code)) conceal();
      else setError(entryError(problem));
    }
  }
  const followTeamLink = (list: Game[], a: Access) => {
    const hash = location.hash;
    if (hash === followedLink.current || retainedWrite(list)) return;
    const link = readTeamLink(hash);
    if (!link || link.team !== team.id) return;
    followedLink.current = hash;
    if (link.kind === "practice") {
      setPracticeLink(link.target);
      setHoopLink(undefined);
      setChartGame(null);
      setSection("Practices & shots");
      return;
    }
    const match = list.find((g) => g.id === link.target);
    if (!match) {
      setError("This linked game is unavailable. Choose an authorized game from the list.");
      return;
    }
    const review = link.kind === "review";
    if (review && !a.is_owner && !["stats.review", "datasets.reopen", "stats.publish"].some((cap) => a.capabilities.includes(cap))) {
      setError("Review access is unavailable for this account.");
      return;
    }
    setGame(match);
    setGameShortcut(review ? "review" : null);
    setChartGame(link.kind === "chart" ? match : null);
    setChartShortcut("");
    setSection(review ? "Game stats" : "Published results");
  };
  const generation = useRef(0),
    busyRef = useRef(false);
  const conceal = () => {
    generation.current++;
    server.epoch++;
    setAccess(null);
    setGames([]);
    setRoster([]);
    setRevisions([]);
    setGame(null);
    setChartGame(null);
    setWork(null);
    setManage(false); setShowRequests(false);
    setMembers([]);
    setIdentities([]);
    setRequestedApplicants(null);
    setError(
      "You no longer have access to this team. Check your sign-in or ask the team owner.",
    );
  };
  const load = async () => {
    const g = ++generation.current;
    setBusy(true);
    setError("");
    try {
      const a = await server.access(team.id);
      const [list, players, history] = await Promise.all([
        server.rows<Game>(
          "games",
          "id,team_id,date,opponent,home_away,game_type,publication_generation,game_roster,box_user_id,chart_user_id",
          { team_id: team.id },
        ),
        server.rows<{
          id: string;
          display_name: string;
          jersey_number: string;
          version: number;
          archived_at: string | null;
        }>(
          "roster_entries",
          "id,display_name,jersey_number,version,archived_at",
          { team_id: team.id },
        ),
        server.rows<{
          roster_id: string;
          display_name: string;
          jersey_number: string;
          version: number;
        }>(
          "roster_entry_revisions",
          "roster_id,display_name,jersey_number,version",
          { team_id: team.id },
          "roster_id,version",
        ),
      ]);
      if (g !== generation.current) return;
      setAccess(a);
      const labels = players.map(p => ({id:p.id, name:p.display_name, number:p.jersey_number, version:p.version}));
      for (const game of list) if (game.game_roster) game.game_roster = rosterLabels(game.game_roster, labels);
      setGames(list);
      setGame(previous => previous && (list.find(item => item.id === previous.id) ?? previous));
      setChartGame(previous => previous && (list.find(item => item.id === previous.id) ?? previous));
      followTeamLink(list, a);
      setRoster(
        players
          .filter((p) => !p.archived_at)
          .map((p) => ({
            id: p.id,
            name: p.display_name,
            number: p.jersey_number,
            version: p.version,
          })),
      );
      setRevisions(
        history.map((p) => ({
          id: p.roster_id,
          name: p.display_name,
          number: p.jersey_number,
          version: p.version,
        })),
      );
      if (uncertain) {
        const saved = list.find((x) => x.id === newID);
        if (saved) {
          setGame(saved);
          setCreatingGame(false);
          setBoxUser("");
          setChartUser("");
          setNewID(id());
          setUnavailable([]);
          setOpponent("");
        }
        setUncertain(false);
      }
    } catch (e) {
      if (g !== generation.current) return;
      if (
        e instanceof ServerError &&
        ["42501", "401", "403"].includes(e.code)
      ) {
        setAccess(null);
        setGames([]);
        setRoster([]);
        setRevisions([]);
        setGame(null);
      }
      setError(entryError(e));
    } finally {
      if (g === generation.current) setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    const focus = () => {
      void load();
    };
    const link = async () => {
      if (readTeamLink(location.hash)?.team === team.id && await navigationGuard.current()) void load();
    };
    window.addEventListener("focus", focus);
    window.addEventListener("hashchange", link);
    return () => {
      generation.current++;
      window.removeEventListener("focus", focus);
      window.removeEventListener("hashchange", link);
    };
  }, [team.id]);
  const openManage = async (open: boolean) => {
    setManage(open);
    if (!open) return;
    setSection("Settings");
    const g = generation.current,
      epoch = server.epoch;
    try {
      const fresh = await server.access(team.id);
      const [identities, members] = await Promise.all([
        server.command<
          { user_id: string; email: string | null; phone: string | null }[]
        >(team.id, "team_administrator_identities", {}),
        server.rows<{ status: string; user_id: string }>(
          "team_memberships",
          "status,user_id",
          { team_id: team.id },
          "user_id",
        ),
      ]);
      if (g !== generation.current || epoch !== server.epoch) return;
      setAccess(fresh);
      setIdentities(identities);
      setMembers(members);
    } catch (e) {
      if (g !== generation.current || epoch !== server.epoch) return;
      if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code))
        conceal();
      setError(entryError(e));
      setMembers([]);
    }
  };
  useEffect(() => {
    if (location.hash === "#access-requests" && access?.is_owner) {
      setSection("Settings");
      setShowRequests(true);
    }
  }, [team.id, access?.is_owner]);
  const create = async () => {
    if (busyRef.current || uncertain) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (!opponent.trim()) throw Error("Enter an opponent.");
      if (!playing.length) throw Error("Select the players available for this game.");
      const row = await server.command<Game>(team.id, "web_create_assigned_game", {
        p_box_user_id: boxUser || null, p_chart_user_id: chartUser || null,
        p_player_ids: playing,
        p_game_id: newID,
        p_date: date,
        p_opponent: opponent.trim(),
        p_home_away: venue,
        p_game_type: type,
      });
      if (row.team_id !== team.id || row.id !== newID)
        throw new ServerError("invalid", true);
      setGame(row);
      setCreatingGame(false);
      setNewID(id());
      setUnavailable([]);
      setBoxUser("");
      setChartUser("");
      setOpponent("");
      await load();
    } catch (e) {
      if (e instanceof ServerError && e.uncertain) setUncertain(true);
      if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code))
        conceal();
      setError(entryError(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const adminCommand = async (name: string, args: Record<string, unknown>, receipt = "Team access updated.", person?: string) => {
    if (busyRef.current || adminLocked || !access) return false;
    busyRef.current = true;
    setBusy(true);
    setAdminReceipt("");
    const attempt = { name, args, person };
    try {
      sessionStorage.setItem(adminKey, JSON.stringify(attempt));
      setAdminAttempt(attempt);
      setAdminChecked(false);
      const payload = { ...args, p_expected_access_revision: access.access_revision };
      if (person) {
        const row = await approvalDeadline(signal => server.command<NonNullable<SignupStatus["request"]>>(
          team.id, name, payload, {signal},
        ), true);
        if (row?.id !== args.p_request_id || row.status !== (args.p_approve ? "approved" : "declined") ||
            (args.p_approve && row.confirmed_role !== args.p_role)) throw new ServerError("unconfirmed", true);
      } else await server.command(team.id, name, payload);
      sessionStorage.removeItem(adminKey);
      setAdminAttempt(null);
      setAdminReceipt(receipt);
      if (person) return true;
      await load();
      setMembers(
        await server.rows(
          "team_memberships",
          "status,user_id",
          {
            team_id: team.id,
          },
          "user_id",
        ),
      );
      return true;
    } catch (e) {
      if (e instanceof ServerError && e.uncertain) {
        setAdminLocked(true);
        if (person) setShowDecisionRecovery(true);
      } else {
        sessionStorage.removeItem(adminKey);
        setAdminAttempt(null);
      }
      if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code))
        conceal();
      setError(entryError(e));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const reconcileAdmin = async () => {
    if (!adminAttempt || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setAdminChecked(false);
    setError("");
    try {
      if (pendingReview) {
        const args = adminAttempt.args;
        const epoch = server.epoch;
        const {row, linked, authority} = await approvalDeadline(async signal => {
          const requests = await server.command<(NonNullable<SignupStatus["request"]> & {user_id: string})[]>(
            team.id, "web_list_join_requests", {}, {signal});
          const row = requests.find(item => item.id === args.p_request_id);
          if (!row) throw Error("The request could not be found. Check the team and try again.");
          const linked = args.p_player_id && row.status === "approved"
            ? (await server.rows("team_player_accounts", "player_id", {
                team_id: team.id, player_id: String(args.p_player_id), user_id: row.user_id,
              }, "user_id")).length > 0 : undefined;
          const authority = await server.access(team.id);
          return {row, linked, authority};
        });
        if (server.epoch !== epoch || !authority.is_owner) throw new ServerError("403");
        setAccess(authority);
        const person = row.first_name + " " + row.last_name;
        const outcome = row.status === "approved" ? person + " approved as " + row.confirmed_role + "." :
          row.status === "declined" ? person + "’s request was declined." : person + "’s request is still pending.";
        setAdminReceipt(outcome + (linked === undefined ? "" : linked ? " Roster link confirmed." : " The selected roster link was not found."));
        sessionStorage.removeItem(adminKey);
        setAdminAttempt(null);
        setAdminLocked(false);
        setReviewCheck(value => value + 1);
        return;
      }
      const before = await server.access(team.id);
      let description: string;
      if (adminAttempt.name === "team_set_capability") {
        const grants = await server.rows<{
          revoked_at: string | null;
          expires_at: string | null;
        }>("capability_grants", "id,revoked_at,expires_at", {
          team_id: team.id,
          user_id: String(adminAttempt.args.p_user_id),
          capability: String(adminAttempt.args.p_capability),
        });
        const current = grants.find((g) => g.revoked_at === null);
        description = current
          ? `This permission was granted${current.expires_at ? " with an end date and may have expired" : ""}. Check the member’s current access.`
          : "This permission is not currently assigned.";
      } else if (
        adminAttempt.name === "web_retry_join_notice"
      ) {
        const requests = await server.command<
          {
            id: string;
            user_id: string;
            status: string;
            confirmed_role: string | null;
            notification: string;
          }[]
        >(team.id, "web_list_join_requests", {});
        const row = requests.find(
          (r) => r.id === adminAttempt.args.p_request_id,
        );
        description = `Current notification state: ${row?.notification ?? "unavailable"}. Inspect the saved request before another retry.`;
      } else if (adminAttempt.name === "team_apply_staff_preset") {
        const grants = await server.rows<{
          capability: string;
          revoked_at: string | null;
        }>("capability_grants", "capability,revoked_at", {
          team_id: team.id,
          user_id: String(adminAttempt.args.p_user_id),
        });
        description =
          "Recorded permission assignments: " +
          (grants
            .filter((g) => !g.revoked_at)
            .map((g) => capabilityLabel(g.capability))
            .join(", ") || "none") +
          ". These records alone do not confirm current access or the earlier change.";
      } else if (adminAttempt.name === "team_save_roster") {
        const list = await server.rows<{
          display_name: string;
          jersey_number: string;
        }>("roster_entries", "display_name,jersey_number", {
          team_id: team.id,
        });
        const matches = list.filter(
          (p) =>
            p.display_name === adminAttempt.args.p_display_name &&
            p.jersey_number === adminAttempt.args.p_jersey_number,
        ).length;
        description = `The roster contains ${matches} players with the entered name and number. This does not identify which request created them; inspect the team roster before another addition.`;
        await load();
      } else if (adminAttempt.name === "team_link_player_account") {
        const links = await server.rows<{ player_id: string }>(
          "team_player_accounts",
          "player_id",
          { team_id: team.id, user_id: String(adminAttempt.args.p_user_id) },
          "user_id",
        );
        description = links.some(
          (l) => l.player_id === adminAttempt.args.p_player_id,
        )
          ? "The selected account/player link is recorded."
          : "The selected account/player link was not found.";
      } else if (adminAttempt.name === "team_set_membership") {
        const found = await server.rows<{ status: string }>(
          "team_memberships",
          "status,user_id",
          { team_id: team.id, user_id: String(adminAttempt.args.p_user_id) },
          "user_id",
        );
        description = `Current membership: ${found[0]?.status ?? "not visible"}.`;
      } else
        throw Error(
          "This access change could not be checked. Keep your recovery information and ask for help.",
        );
      const after = await server.access(team.id);
      if (before.access_revision !== after.access_revision)
        throw Error("Team access changed while checking. Check again.");
      setAccess(after);
      setAdminReceipt(
        description +
          " The earlier change is still unconfirmed. Check this access before allowing another change.",
      );
      setAdminChecked(true);
    } catch (e) {
      if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code))
        conceal();
      setError(entryError(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const gameTools =
    access &&
    (access.is_owner ||
      access.can_propose_stats ||
      access.capabilities.some(
        (c) =>
          c.startsWith("sessions.") ||
          c === "datasets.reopen" ||
          c === "stats.review" ||
          c === "stats.publish",
      ));
  const gameWork = new Map<string, TeamWork[]>();
  const otherWork: TeamWork[] = [];
  for (const item of work ?? []) {
    if (!isAssignment(item)) { otherWork.push(item); continue; }
    if (item.kind === "practice") continue;
    const rows = gameWork.get(item.target);
    if (rows) rows.push(item);
    else gameWork.set(item.target, [item]);
  }
  const duplicateGame = games.find((g) => g.date === date && g.opponent.trim().toLowerCase() === opponent.trim().toLowerCase());
  const activeAdminTarget = members.some(m => m.user_id === adminTarget && m.status === "active");
  const targetIdentity = identities.find(person => person.user_id === adminTarget);
  const targetLabel = targetIdentity?.email ?? targetIdentity?.phone ?? ("Account " + adminTarget);
  const rosterLabel = roster.find(player => player.id === linkedPlayer)?.name;
  const gameMatches = games.filter((g) => (g.opponent + " " + g.date).toLowerCase().includes(gameSearch.trim().toLowerCase()));
  const scrollPositions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    window.scrollTo(0, scrollPositions.current.get(section) ?? 0);
  }, [section]);
  const navigate = async (next: string) => {
    if (section !== next) {
      if (!(await navigationGuard.current())) return;
      setChartGame(null);
      setShowSeasons(false);
      setCreatingGame(false);
      setManage(false); setShowRequests(false);
      scrollPositions.current.set(section, window.scrollY);
      if (next === "Game stats") { setGame(null); setGameShortcut(null); }
      setSection(next);
      if (readTeamLink(location.hash) || location.hash === "#access-requests") {
        const url = new URL(location.href);
        if (url.hash === "#access-requests") url.searchParams.delete("reviewTeam");
        url.hash = "";
        history.replaceState(null, "", url);
      }
      followedLink.current = "";
    }
    setMenuOpen(false);
    requestAnimationFrame(() => mainContent.current?.focus({preventScroll:true}));
  };
  const pageMemory = useMemo(() => new Map(), [server, team.id, actor, access?.access_revision]);
  const currentPage = section === "Game stats" ? "Published results" : section;
  const openPersonalStats = () => {
    for (const key of ["stats-view", "stats-scope", "stats-category"]) pageMemory.delete(key);
    navigate("Stats");
  };
  const navButton = (value: string, label: string, icon: string) => (
    <button key={value} type="button" aria-current={currentPage === value ? "page" : undefined}
      onClick={() => navigate(value)}><Icon name={icon} /><span>{label}</span></button>
  );
  return (
    <PageMemory.Provider value={pageMemory}><section className={access ? "shared-team team-hub" : "shared-team"}>
      {access && <aside className="team-rail" onKeyDown={(event) => {
        if (event.key === "Escape" && menuOpen) { setMenuOpen(false); menuButton.current?.focus(); }
      }}>
        <div className="rail-head"><div className="rail-brand">
          <TeamLogo />
          <span><strong>Rutgers Prep</strong><small>Basketball</small></span>
        </div>
        <button ref={menuButton} type="button" className="rail-toggle" aria-expanded={menuOpen}
          aria-controls="team-menu" onClick={() => setMenuOpen(!menuOpen)}><Icon name="menu" />Menu</button></div>
        <div id="team-menu" className={"rail-menu" + (menuOpen ? " is-open" : "")}>
          <nav aria-label="Team section">{destinations.map(([value,label,icon]) => navButton(value,label,icon))}</nav>
          <nav aria-label="Team preferences">{navButton("Settings","Settings","settings")}</nav>
          <div className="rail-profile">{navButton("My profile","My profile","user")}</div>
        </div>
      </aside>}
      <div id="team-content" className="hub-content" role="group" aria-label={destinations.find(([value]) => value === currentPage)?.[1] ?? section} tabIndex={-1} ref={mainContent}>
      {access && <div className="hub-context">{team.name}</div>}
      {access && section === "Settings" && <section className="hub-utility">
        <h1>Settings</h1>
        <fieldset className="game-options"><legend>Appearance</legend>
          {[["system", "Use device setting"], ["light", "Light"], ["dark", "Dark"]].map(([value, label]) =>
            <label key={value}><input type="radio" name="appearance" value={value} checked={theme === value}
              onChange={() => setTheme(value)} />{label}</label>)}
        </fieldset>
        {gameTools && <label><input type="checkbox" checked={assignmentNotices} onChange={(event) => {
          setAssignmentNotices(event.target.checked);
          rememberPreference(assignmentKey, event.target.checked ? "on" : "off");
        }} /> Show my assignments shortcut on Announcements</label>}
        {openDrafts && <button type="button" onClick={async () => { if (await navigationGuard.current()) openDrafts(); }}>Drafts on this device</button>}
      </section>}
      {access && section === "My profile" && <section className="hub-utility personal-profile">
        <h1>My profile</h1>
        <div className="profile-identity">
        {applicant && <h2>{applicant.first_name} {applicant.last_name}</h2>}
        {(access.is_owner || applicant?.confirmed_role) && <p className="profile-role">{access.is_owner ? "Team owner" : applicant?.confirmed_role}</p>}
        <p className="muted">{email && <>{email} · </>}<span>Account verified</span></p></div>
        {!access.is_owner && <ProfileStatsShortcut key={access.access_revision} server={server} team={team.id} actor={actor}
          onOpen={openPersonalStats} onDenied={conceal} />}
        {accountControls(true)}
      </section>}
      {error && <Notice error>{error}</Notice>}
      {error && !access && <details className="account-details">
        <summary>Account and team · verified</summary>{accountControls(false)}
      </details>}
      {error && !access && (
        <button type="button" disabled={busy} onClick={() => void load()}>
          Retry
        </button>
      )}
      {!access && !error && <PageSkeleton label="Loading your team" />}
      {section === "Settings" && access &&
          (access.is_owner ||
            access.capabilities.includes("members.manage") ||
            access.capabilities.includes("roster.manage")) && (
        <section className="team-administration settings-management">
          <h2>Team management</h2>

          {adminReceipt && (
            <p className="receipt" role="status">
              {adminReceipt}
            </p>
          )}
          {access.is_owner && <button className="settings-section" aria-expanded={showRequests} onClick={() => {
            const url = new URL(location.href);
            if (showRequests) url.searchParams.delete("reviewTeam");
            else url.searchParams.set("reviewTeam", team.id);
            url.hash = showRequests ? "" : "access-requests";
            history.replaceState(null, "", url);
            setShowRequests(!showRequests);
          }}>Signup requests</button>}
          {access.is_owner && pendingReview && adminLocked && (
            <>
              <Notice>
                <p>Decision not yet confirmed{adminAttempt?.person ? " for " + adminAttempt.person : ""}. Check its saved status.</p>
                <button type="button" disabled={busy} onClick={() => void reconcileAdmin()}>Check approval status</button>
              </Notice>
              {showDecisionRecovery && <ReceiptDialog title="Decision not yet confirmed"
                body={`Check whether the decision${adminAttempt?.person ? " for " + adminAttempt.person : ""} was saved.`}
                onClose={() => setShowDecisionRecovery(false)}>
                <div className="actions">
                  <DialogBack>Check later</DialogBack>
                  <button type="button" className="primary" disabled={busy} onClick={() => {
                    setShowDecisionRecovery(false);
                    void reconcileAdmin();
                  }}>Check approval status</button>
                </div>
              </ReceiptDialog>}
            </>
          )}
          {access.is_owner && (showRequests || manage) && <div hidden={!showRequests}>
            <OwnerApplications
              server={server}
              team={team.id}
              revision={access.access_revision}
              checkCount={reviewCheck}
              onAuthority={setAccess}
              locked={busy || adminLocked}
              roster={roster}
              onReview={(args, person) =>
                adminCommand(args.p_player_id ? "web_approve_linked_player" : "web_review_join_request", args,
                  args.p_approve ? `${person} approved as ${args.p_role}.` : `${person}’s request was declined.`, person)
              }
              onRetry={(args) => adminCommand("web_retry_join_notice", args)}
              onDenied={conceal}
              onKnown={setRequestedApplicants}
            />
          </div>}
          <button className="settings-section" aria-expanded={manage} onClick={() => void openManage(!manage)}>Team members</button>
          {manage && <div className="settings-members">
            {members
              .filter((m) => m.user_id !== actor)
              .map((m) => (
                <div className="observation" key={m.user_id}>
                  <div>
                    <strong>
                      {identities.find((p) => p.user_id === m.user_id)?.email ??
                        identities.find((p) => p.user_id === m.user_id)
                          ?.phone ??
                        "Verified contact unavailable"}
                    </strong>
                    <small>{statusLabel(m.status)}</small>
                  </div>
                  {m.status === "pending" &&
                    (!access.is_owner ||
                      (requestedApplicants !== null &&
                        !requestedApplicants.includes(m.user_id))) &&
                    (access.is_owner ||
                      access.capabilities.includes("members.manage")) && (
                      <button
                        type="button"
                        disabled={busy || adminLocked}
                        onClick={() =>
                          void adminCommand("team_set_membership", {
                            p_user_id: m.user_id,
                            p_status: "active",
                          })
                        }
                      >
                        Admit member
                      </button>
                    )}
                </div>
              ))}
            {access.is_owner && (
              <>
                <label className="field">
                  Existing active member
                  <select
                    value={adminTarget}
                    disabled={busy || adminLocked}
                    onChange={(e) => {
                      setAdminTarget(e.target.value);
                      setAdminRole("");
                      setLinkedPlayer("");
                      setAdminCap("");
                      setAdminReceipt("");
                    }}
                  >
                    <option value="">Choose an account</option>
                    {members
                      .filter(
                        (m) => m.user_id !== actor && m.status === "active",
                      )
                      .map((m) => (
                        <option key={m.user_id} value={m.user_id}>
                          {identities.find((p) => p.user_id === m.user_id)
                            ?.email ??
                            identities.find((p) => p.user_id === m.user_id)
                              ?.phone ??
                            "Account code " + m.user_id}
                        </option>
                      ))}
                  </select>
                </label>
                <section>
                  <h4>Team role permissions</h4>
                  <p>
                    Coaches and managers can plan practices, upload plans,
                    record and correct stats, and verify their own entries.
                    Players can only view published results and shared plans.
                    Recorder assignments still apply.
                  </p>
                  <label className="field">
                    Permission preset
                    <select
                      value={adminRole}
                      onChange={(e) => setAdminRole(e.target.value)}
                    >
                      <option value="">Choose a role</option>
                      <option value="player">Player — view only</option>
                      <option value="coach">Coach</option>
                      <option value="manager">Manager</option>
                    </select>
                  </label>
                  <p className="muted">
                    Before changing someone to Player, separately remove any
                    administration, delegation or other content-editing access.
                    This preset never changes the team owner.
                  </p>
                  <button
                    type="button"
                    disabled={busy || adminLocked || !activeAdminTarget || !adminRole}
                    onClick={async () => {
                      if (
                        await confirmAction(
                          `Apply ${adminRole} permissions to ${targetLabel}?`,
                          "Existing permission history will be kept.",
                          "Apply permissions",
                        )
                      )
                        void adminCommand("team_apply_staff_preset", {
                          p_user_id: adminTarget,
                          p_role: adminRole,
                        }, `${targetLabel} now has the ${adminRole} role.`);
                    }}
                  >
                    Apply role permissions
                  </button>
                </section>
                <details>
                  <summary>Link a player to this account</summary>
                  <p>
                    This lets the member find their own stats. It does not give
                    any editing access or change earlier player identities.
                  </p>
                  <label className="field">
                    Roster player
                    <select
                      value={linkedPlayer}
                      onChange={(e) => setLinkedPlayer(e.target.value)}
                    >
                      <option value="">Choose a player</option>
                      {roster.map((p) => (
                        <option key={p.id} value={p.id}>
                          #{p.number} {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={
                      busy || adminLocked || !activeAdminTarget || !rosterLabel
                    }
                    onClick={async () => {
                      if (
                        await confirmAction(
                          "Link player account?",
                          `Link ${targetLabel} to the roster player ${rosterLabel}.`,
                          "Link account",
                        )
                      )
                        void adminCommand("team_link_player_account", {
                          p_user_id: adminTarget,
                          p_player_id: linkedPlayer,
                        }, `${targetLabel} linked to ${rosterLabel}.`);
                    }}
                  >
                    Link player account
                  </button>
                </details>
                <details><summary>Advanced permissions</summary>
                <label className="field">
                  Access to give or remove
                  <select
                    value={adminCap}
                    onChange={(e) => setAdminCap(e.target.value)}
                  >
                    <option value="">Choose access</option>
                    {[
                      "stats.record",
                      "plans.manage",
                      "stats.review",
                      "stats.publish",
                      "datasets.reopen",
                      "roster.manage",
                      "members.manage",
                      "sessions.manage",
                      "sessions.record",
                      "sessions.clock",
                      "sessions.review",
                      "sessions.publish",
                      "sessions.reopen",
                    ].map((cap) => (
                      <option key={cap} value={cap}>
                        {capabilityLabel(cap)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="actions">
                  <button
                    type="button"
                    disabled={busy || adminLocked || !activeAdminTarget || !adminCap}
                    onClick={async () => {
                      if (
                        await confirmAction(
                          "Allow access?",
                          `Give ${targetLabel} the “${capabilityLabel(adminCap)}” permission.`,
                          "Allow access",
                        )
                      )
                        void adminCommand("team_set_capability", {
                          p_user_id: adminTarget,
                          p_capability: adminCap,
                          p_enabled: true,
                        }, `${capabilityLabel(adminCap)} enabled for ${targetLabel}.`);
                    }}
                  >
                    Allow selected access
                  </button>
                  <button
                    type="button"
                    disabled={busy || adminLocked || !activeAdminTarget || !adminCap}
                    onClick={async () => {
                      if (
                        await confirmAction(
                          "Remove access?",
                          `Remove the “${capabilityLabel(adminCap)}” permission from ${targetLabel}.`,
                          "Remove access",
                        )
                      )
                        void adminCommand("team_set_capability", {
                          p_user_id: adminTarget,
                          p_capability: adminCap,
                          p_enabled: false,
                        }, `${capabilityLabel(adminCap)} removed from ${targetLabel}.`);
                    }}
                  >
                    Remove selected access
                  </button>
                </div>
                <p className="muted">
                  Recording access allows assignment to a practice or game. It
                  does not change who owns the team.
                </p>
                </details>
              </>
            )}
          </div>}
          {access.is_owner && <>
            <button className="settings-section" aria-expanded={showSeasons} onClick={() => setShowSeasons(!showSeasons)}>Game seasons</button>
            {showSeasons && <GameSeasons server={server} team={team.id} access={access} games={games} onDenied={conceal} />}
          </>}
          {adminLocked && !pendingReview && (
            <Notice error>
              This access change could not be confirmed. Check the current access before making another change.
              <div className="actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void reconcileAdmin()}
                >
                  Check current access
                </button>
                {adminChecked && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      try {
                        sessionStorage.removeItem(adminKey);
                        setAdminAttempt(null);
                        setAdminLocked(false);
                        setAdminChecked(false);
                        setError("");
                      } catch {
                        setError(
                          "Recovery could not finish. Check current access again before making another change.",
                        );
                      }
                    }}
                  >
                    I checked access; allow another change
                  </button>
                )}
              </div>
            </Notice>
          )}
        </section>
      )}
      {section === "Announcements" && !retained && assignmentNotices && work?.some(isAssignment) &&
        <button onClick={() => navigate("Game stats")}>View my assignments</button>}
      {gameTools && !creatingGame && !chartGame && !(game && section === "Game stats") && (section === "Published results" || section === "Game stats") && (
        <header className="games-page-heading"><h1>Games</h1><nav className="actions" aria-label="Game workspace">
          {access.can_propose_stats && <button type="button" className="primary" onClick={async () => {
            if (!(await navigationGuard.current())) return;
            setGame(null); setGameShortcut(null); setSection("Game stats"); setUnavailable([]); setCreatingGame(true);
          }}><Icon name="plus" />Add game</button>}
          <button type="button" onClick={async () => {
            if (!(await navigationGuard.current())) return;
            setGameShortcut(null);
            setSection(section === "Game stats" ? "Published results" : "Game stats");
          }}>{section === "Game stats" ? "View results" : "Record stats"}</button>
        </nav></header>
      )}
      {access && !manage && !creatingGame && !chartGame && !game && ((section === "Announcements" && retained) || section === "Published results" || section === "Game stats") &&
        (retained || gameWork.size || otherWork.length || workIssue) ? (
        <section aria-label="Team work">
          {retained ? <>
            <h2>Check an unconfirmed save</h2>
            <p>Check the saved version before recording again.</p>
            <button type="button" onClick={async () => {
              if (!(await navigationGuard.current())) return;
              if (!retained.session && retained.game) {
                setGameShortcut(null);
                setGame(retained.game);
                setSection("Game stats");
              } else {
                setChartShortcut("");
                setChartGame(retained.game ?? null);
                if (retained.practice && retained.hoop) {
                  setPracticeLink(retained.practice);
                  setHoopLink({ practice: retained.practice, name: retained.hoop, recover: true });
                }
                setSection("Practices & shots");
              }
            }}>Recover saved entries</button>
          </> : <>
            <div className="section-heading">
              <h2>Your assignments</h2>
              <button type="button" onClick={() => void loadWork().then(setWork).then(() => setWorkIssue(false))
                .catch((problem) => {
                  if (problem instanceof ServerError && ["401", "403", "42501"].includes(problem.code)) conceal();
                  else setWorkIssue(true);
                })}>Refresh</button>
            </div>
            {workIssue && <Notice error>Team work could not be checked. Tap Refresh to try again.</Notice>}
            <ul className="game-assignment-list">{Array.from(gameWork, ([id, items]) => {
              const first = items[0];
              const date = new Date(first.date + "T12:00:00");
              return <li key={id}><time dateTime={first.date}>
                {date.toLocaleDateString("en-US", { month: "short" })}<b>{date.getDate()}</b>
              </time><div><strong>vs. {first.title}</strong><small>{date.toLocaleDateString("en-US", { weekday: "long" })}</small></div>
                <div className="actions">{items.map(item => <button key={workKey(item)} onClick={() => void openWork(item)}>
                  {item.kind === "box" ? "Box score" : "Shot chart"}
                </button>)}</div></li>;
            })}</ul>
            {otherWork.length > 0 && <details><summary>Other team work</summary>{otherWork.map(item =>
              <button key={workKey(item)} onClick={() => void openWork(item)}>{item.title} · {workAction(item)}</button>)}</details>}

          </>}
        </section>
      ) : null}
      {section === "Settings" || section === "My profile" ? null : section === "Announcements" && access ? (
        <Announcements
          actor={actor}
          server={server}
          team={team.id}
          onDenied={conceal}
          navigationGuard={navigationGuard}
        />
      ) : section === "Stats" && access ? (
        <Stats key={access.access_revision} server={server} team={team.id} actor={actor}
          isOwner={access.is_owner} games={games} activeRoster={roster}
          roster={Array.from(new Map([...revisions, ...roster].map(p => [p.id, p])).values())} onDenied={conceal} />
      ) : section === "Roster" && access ? (
        <Roster
          accessRevision={access.access_revision}
          isOwner={access.is_owner}
          server={server}
          team={team.id}
          onDenied={conceal}
          onSaved={load}
          actor={actor}
          onPersonal={openPersonalStats}
          navigationGuard={navigationGuard}
        />
      ) : section === "Published results" && !chartGame && access ? (
        <Results
          server={server}
          team={team.id}
          access={access}
          roster={Array.from(
            new Map([...revisions, ...roster].map((p) => [p.id, p])).values(),
          )}
          games={games}
          initialGame={game?.id}
          onOpenGameCharts={
            (selectedGame) => {
                  setGame(selectedGame);
                  setChartShortcut("");
                  setChartGame(selectedGame);
                }
          }
          onDenied={conceal}
        />
      ) : (section === "Practices & shots" || chartGame) && access ? (
        <WebSessions
          key={chartGame?.id ?? "practices"}
          server={server}
          team={team.id}
          actor={actor}
          access={access}
          displayRoster={Array.from(new Map([...revisions, ...roster].map(p => [p.id,p])).values())}
          roster={chartGame?.game_roster ?? roster}
          onDenied={conceal}
          navigationGuard={navigationGuard}
          chartGame={chartGame}
          initialPractice={practiceLink}
          initialChartSession={chartShortcut}
          initialHoop={hoopLink}
          onPracticeList={(returning) => {
            if (returning) {
              setPracticeLink("");
              setHoopLink(undefined);
            }
            refreshWork((revision) => revision + 1);
          }}
          practiceWork={work?.some((item) => item.kind === "practice" && isAssignment(item)) ? (
            <div className="actions">
              {work.filter((item) => item.kind === "practice" && isAssignment(item)).map((item) => (
                <button type="button" key={[item.target, item.hoop].join(":")} onClick={() => void openWork(item)}>
                  {workAction(item)} · {item.title} · {item.date}
                </button>
              ))}
            </div>
          ) : null}
          onBackToGame={async () => {
            if (!(await navigationGuard.current())) return;
            setChartGame(null);
            setSection(gameTools ? "Game stats" : "Published results");
          }}
        />
      ) : game && access ? (
        <>
          <button
            type="button"
            className="back"
            onClick={async () => {
              if (await navigationGuard.current()) setGame(null);
            }}
          >
            {gameShortcut === "review" ? "Back to game reviews" : "Back to team games"}
          </button>
          <SharedGame
            key={`${actor}:${game.id}`}
            server={server}
            game={game}
            initialShortcut={gameShortcut}
            actor={actor}
            access={access}
            roster={game.game_roster?.filter(player => player.available) ?? roster}
            onRosterChange={(updated) => { setGame(updated); setGames(list => list.map(g => g.id === updated.id ? updated : g)); }}
            rosterHistory={revisions}
            onOpenCharts={async () => {
              if (!(await navigationGuard.current())) return;
              setChartShortcut("");
              setChartGame(game);
            }}
            onDenied={conceal}
            navigationGuard={navigationGuard}
          />
        </>
      ) : (
        access && (
          <>
            {access.can_propose_stats && creatingGame && (
              <section className="game-create">
                <h2>Add game</h2>
                <form
                  className="create-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!duplicateGame || await confirmAction(
                      "Create a second game?",
                      `A game against ${duplicateGame.opponent} already exists on ${date}.`,
                      "Create second game",
                    )) void create();
                  }}
                >
                  <div className="field-grid">
                    <label className="field">
                      Opponent
                      <input
                        required
                        maxLength={100}
                        value={opponent}
                        onChange={(e) => setOpponent(e.target.value)}
                      />
                    </label>
                    <label className="field">
                      Date
                      <input
                        type="date"
                        required
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                      />
                    </label>
                    <GameChoices venue={venue} setVenue={setVenue} gameType={type} setGameType={setType} />
                  </div>
                  <fieldset disabled={busy || uncertain}>
                    <legend>Players available for this game</legend>
                    {roster.length > 0 ? <>
                      <button type="button" onClick={() => setUnavailable([])}>Select all</button>
                      {roster.map(player => <label className="checkbox" key={player.id}>
                        <input type="checkbox" checked={playing.includes(player.id)} onChange={event =>
                          setUnavailable(event.target.checked ? unavailable.filter(id => id !== player.id) : [...unavailable, player.id])} />
                        #{player.number} {player.name}
                      </label>)}
                    </> : <p>A coach or the team owner needs to add players to the roster first.</p>}
                  </fieldset>
                  {access.is_owner && <details><summary>Assign managers (optional)</summary><CreateGameAssignments ownerId={actor} server={server} team={team.id} box={boxUser} chart={chartUser} onBox={setBoxUser} onChart={setChartUser}/></details>}
                  {duplicateGame && <Notice>
                    {duplicateGame.opponent} is already on the schedule for {duplicateGame.date}.
                    <button type="button" disabled={busy || uncertain} onClick={() => {setCreatingGame(false); setGameShortcut(null); setGame(duplicateGame);}}>Open existing game</button>
                  </Notice>}
                  <div className="actions">
                    <button
                      type="submit"
                      className="primary"
                      disabled={busy || uncertain || !playing.length}
                    >
                      {duplicateGame ? "Create another game anyway" : "Create team game"}
                    </button>
                    <button type="button" disabled={busy || uncertain} onClick={() => setCreatingGame(false)}>Back to games</button>
                  </div>
                  {uncertain && (
                    <p>
                      Couldn’t confirm the save.{" "}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void load()}
                      >
                        Check for saved game
                      </button>
                    </p>
                  )}
                </form>
              </section>
            )}
            {!creatingGame && <>
            <label className="field">Search games by date or opponent
              <input type="search" value={gameSearch} onChange={(e) => setGameSearch(e.target.value)} />
            </label>
            <div className="ledger-rows">
              {gameMatches.map((g) => (
                <button
                  type="button"
                  className="session-row"
                  key={g.id}
                  onClick={() => {setGameShortcut(null);setGame(g);}}
                >
                  <span className="session-title">
                    <strong>{g.opponent}</strong>
                    {g.box_user_id === actor && <small>Your assignment · Box score stats</small>}
                    {g.chart_user_id === actor && <small>Your assignment · Shot chart</small>}
                    <small>
                      {g.date} · {g.home_away === "home" ? "Home" : "Away"}
                    </small>
                  </span>
                  <span className="badge">Team game</span>
                </button>
              ))}
            </div>
            {gameMatches.length === 0 && <p>{games.length ? "No games match this search." : "No games yet."}</p>}
            </>}
          </>
        )
      )}
      </div>
    </section></PageMemory.Provider>
  );
}
function SharedGame({
  navigationGuard,
  server,
  game,
  initialShortcut,
  actor,
  access,
  roster,
  rosterHistory,
  onRosterChange,
  onOpenCharts,
  onDenied,
}: {
  server: CoreServer;
  game: Game;
  initialShortcut: "box" | "review" | null;
  actor: string;
  access: Access;
  roster: Player[];
  rosterHistory: Player[];
  onRosterChange: (game: Game) => void;
  onOpenCharts: () => void;
  onDenied: () => void;
  navigationGuard: NavigationGuard;
}) {
  const directSave = access.can_propose_stats && (access.is_owner || access.capabilities.includes("stats.publish"));
  const [seats, setSeats] = useState<GameSeats | null>(null);
  const [boxEpoch, setBoxEpoch] = useState<number | null>(null);
  const rostered = !!game.game_roster;
  const boxAllowed = !rostered || (seats?.box.user_id === actor && seats.box.eligible);
  const pendingKey = `teamstats-manual-pending:${encodeURIComponent(server.namespace)}:${actor}:${game.team_id}:${game.id}`;
  const [retainedOperation] = useState<PendingOperation | null>(() => {
    try {
      const raw = sessionStorage.getItem(pendingKey);
      if (!raw) return null;
      const op = JSON.parse(raw);
      if (op.actor !== actor || typeof op.name !== "string" || !op.args)
        throw Error();
      return op;
    } catch {
      return { actor, name: "unreadable", args: {} };
    }
  });
  const [versions, setVersions] = useState<Version[]>([]),
    [pointers, setPointers] = useState<
      { dataset_type: Kind; published_version_id: string | null }[]
    >([]),
    [requests, setRequests] = useState<EditRequest[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [view, setView] = useState(initialShortcut === "review" ? "Review & history" : "Accepted summary"),
    [kind, setKind] = useState<Kind>("box_scores"),
    [editing, setEditing] = useState<Version | null>(null),
    [manual, setManual] = useState<Manual>({
      box: {},
      paint: {},
      ours: [],
      opponent: [],
    }),
    [dirty, setDirty] = useState(false),
    [uncertain, setUncertain] = useState(!!retainedOperation),
    [confirmRoster, setConfirmRoster] = useState(false),
    [confirmZeros, setConfirmZeros] = useState(false),
    [paired, setPaired] = useState<Version[]>([]),
    [loaded, setLoaded] = useState(false),
    [published, setPublished] = useState<PublishedResults | null>(null),
    [chartError, setChartError] = useState(""),
    [manualShooting, setManualShooting] = useState(false),
    [reconciled, setReconciled] = useState(false);
  useUnsavedGuard(navigationGuard, dirty);
  const busyRef = useRef(false),
    generation = useRef(0),
    recoveryKey = `teamstats-shared-buffer:${actor}:${game.team_id}:${game.id}`,
    pendingOp = useRef<PendingOperation | null>(retainedOperation);
  const load = async (reportExternalChange = true) => {
    const g = ++generation.current;
    setBusy(true);
    setError("");
    try {
      await server.access(game.team_id);
      const [v, p, r, chartRead] = await Promise.all([
        server.rows<Version>("stat_versions", "*", {
          team_id: game.team_id,
          game_id: game.id,
        }, "updated_at,id"),
        server.rows<{
          dataset_type: Kind;
          published_version_id: string | null;
        }>("stat_datasets", "dataset_type,published_version_id", {
          team_id: game.team_id,
          game_id: game.id,
        }),
        server.rows<EditRequest>(
          "stat_edit_requests",
          "*,source:stat_versions!stat_edit_requests_source_version_id_fkey!inner(game_id)",
          { team_id: game.team_id, "source.game_id": game.id },
        ),
        server
          .command<PublishedResults>(game.team_id, "web_results", {
            p_game_id: game.id,
          })
          .then((result) => {
            if (
              result?.games?.length !== 1 ||
              result.games[0].id !== game.id ||
              !Array.isArray(result.versions) ||
              result.versions.some((v) => v.game_id !== game.id) ||
              !Array.isArray(result.charts) ||
              result.charts.some((c) => c.game_id !== game.id)
            )
              throw Error(
                "The published charts could not be matched to this game.",
              );
            publishedBoxRows(result, roster);
            return { result: finishedStatResults(result), failure: "" };
          })
          .catch((reason) => {
            if (
              reason instanceof ServerError &&
              ["42501", "401", "403"].includes(reason.code)
            )
              throw reason;
            return { result: null, failure: entryError(reason) };
          }),
      ]);
      v.forEach((x) => {
        validateVersion(x, game.team_id, game.id);
        for (const c of x.covered_roster) {
          if (
            !rosterHistory.some(
              (p) =>
                p.id.toLowerCase() === c.id.toLowerCase() &&
                p.version === c.version,
            )
          )
            throw Error(
              "A player’s saved roster details are unavailable. Names have not been replaced.",
            );
        }
      });
      if (g !== generation.current) return;
      setVersions(v);
      setPointers(p);
      setRequests(r);
      setPublished(chartRead.result);
      setChartError(chartRead.failure);
      setLoaded(true);
      if (editing && reportExternalChange) {
        const latest = v.find((x) => x.id === editing.id);
        if (latest && latest.revision > editing.revision)
          setMessage(
            "Newer entries were saved elsewhere. Compare them with your unsaved entries before continuing.",
          );
      }
    } catch (e) {
      if (g !== generation.current) return;
      if (
        e instanceof ServerError &&
        ["42501", "401", "403"].includes(e.code)
      ) {
        setVersions([]);
        setPointers([]);
        setRequests([]);
        setPublished(null);
        setChartError("");
        setView("Accepted summary");
        setEditing(null);
        onDenied();
      }
      setError(entryError(e));
    } finally {
      if (g === generation.current) setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [game.id]);
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);
  const mutate = async <T,>(
    name: string,
    args: Record<string, unknown>,
    onSuccess?: (value: T) => void,
  ) => {
    if (busyRef.current || uncertain) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    pendingOp.current = { name, args: structuredClone(args), actor };
    setReconciled(false);
    try {
      sessionStorage.setItem(pendingKey, JSON.stringify(pendingOp.current));
      const value = await server.command<T>(game.team_id, name, args);
      onSuccess?.(value);
      sessionStorage.removeItem(pendingKey);
      pendingOp.current = null;
      setMessage(
        name === "web_save_game_stats" ? "Saved. The team can see these stats." :
        name === "stats_save_drafts" || name === "stats_save_draft"
          ? "Saved to team. Not published yet."
          : name === "stats_complete"
            ? "Entry complete. Send it for review when ready."
            : name === "stats_submit"
              ? "Waiting for review."
              : name === "stats_publish" ||
                  (name === "stats_review" && args.p_approve === true)
                ? "Published to team."
                : name === "stats_review"
                  ? "Not approved. Saved entries are kept in history."
                  : name === "stats_request_edit"
                    ? "Correction request sent."
                    : name === "stats_review_edit"
                      ? "Correction approved. The requester can now edit."
                      : "Your change was saved.",
      );
      await load(false);
    } catch (e) {
      if (!(e instanceof ServerError) || e.uncertain) setUncertain(true);
      else {
        sessionStorage.removeItem(pendingKey);
        pendingOp.current = null;
      }
      if (
        e instanceof ServerError &&
        ["401", "403", "42501"].includes(e.code)
      ) {
        setVersions([]);
        setEditing(null);
        setPointers([]);
        setRequests([]);
        onDenied();
      }
      setError(entryError(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const labelsFor = (v: Version): Player[] =>
    v.covered_roster.map((c) => {
      const p = rosterHistory.find(
        (p) =>
          p.id.toLowerCase() === c.id.toLowerCase() && p.version === c.version,
      );
      if (!p)
        throw Error(
          "A player’s saved roster details are unavailable. Names have not been replaced.",
        );
      return rosterLabels([p], roster)[0];
    });
  const begin = (v: Version, companions: Version[] = paired) => {
    try {
      validateVersion(v, game.team_id, game.id);
      decodeManual([v], game.id);
      labelsFor(v);
      const both =
        v.dataset_type === "our_possessions" ||
        v.dataset_type === "opponent_possessions"
          ? [v, ...companions.filter((x) => x.id !== v.id)]
          : [];
      setPaired(both);
      setEditing(v);
      setBoxEpoch(seats?.box.revision ?? null);
      setKind(v.dataset_type);
      setManual(decodeManual(both.length ? both : [v], game.id));
      setDirty(false);
      setConfirmRoster(false);
      setConfirmZeros(false);
      setView("Draft entry");
    } catch (e) {
      setError(entryError(e));
    }
  };
  const players =
    !rostered && editing && (kind === "box_scores" || kind === "player_paint_touches")
      ? editing.covered_roster.length
        ? labelsFor(editing)
        : roster
      : roster;
  const buffer = (m: Manual) => {
    setManual(m);
    setMessage("");
    setDirty(true);
    try {
      sessionStorage.setItem(
        recoveryKey,
        JSON.stringify({
          actor,
          game: game.id,
          team: game.team_id,
          version: editing,
          seatRevision: boxEpoch,
          manual: m,
        }),
      );
    } catch {
      setError(
        "This browser could not back up your unsaved entries. Keep this tab open and download them before leaving.",
      );
    }
  };
  const accepted = versions.filter(
    (v) =>
      pointers.some((p) => p.published_version_id === v.id) &&
      v.status === "published",
  );
  let acceptedManual: Manual = { box: {}, paint: {}, ours: [], opponent: [] },
    acceptedPlayers: Player[] = [];
  try {
    acceptedManual = decodeManual(accepted, game.id);
    acceptedPlayers = accepted
      .flatMap(labelsFor)
      .filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i);
  } catch {
    /* The visible error below prevents fabricated labels. */
  }
  const officialBox = accepted.find((v) => v.dataset_type === "box_scores");
  const latestOfficialBox = published?.versions.find(
    (v) => v.dataset_type === "box_scores",
  );
  const officialShooting = (latestOfficialBox ?? officialBox)?.records.some(
    (record) =>
      boxHasShooting((record.values ?? {}) as Record<string, number | null>),
  );
  const combinedBox = published
    ? publishedBoxRows(published, [...acceptedPlayers, ...roster])
    : null;
  const hasChartShooting = !!combinedBox?.chartGames.length;
  const showCombinedBox =
    !!combinedBox?.rows.length && (hasChartShooting || !officialBox);
  const visibleSheets = showCombinedBox
    ? accepted.filter((v) => v.dataset_type !== "box_scores")
    : accepted;
  const linkedChart =
    !officialShooting && published
      ? linkedBoxChart(published, game.id)
      : undefined;
  const canUseChartShooting =
    !rostered && linkedChart && !Object.values(manual.box).some(boxHasShooting);
  const draftChartShooting =
    canUseChartShooting && !manualShooting
      ? chartShooting(linkedChart.events)
      : undefined;
  const reconcile = async () => {
    try {
      await server.access(game.team_id);
      const v = await server.rows<Version>("stat_versions", "*", {
        team_id: game.team_id,
        game_id: game.id,
      });
      const r = await server.rows<EditRequest>(
        "stat_edit_requests",
        "*,source:stat_versions!stat_edit_requests_source_version_id_fkey!inner(game_id)",
        { team_id: game.team_id, "source.game_id": game.id },
      );
      v.forEach((x) => validateVersion(x, game.team_id, game.id));
      setVersions(v);
      setRequests(r);
      setReconciled(true);
      if (pendingOp.current && operationConfirmed(pendingOp.current, v, r)) {
        const args = pendingOp.current.args;
        const directItems = pendingOp.current.name === "web_save_game_stats" && Array.isArray(args.p_items) ? args.p_items : [];
        const target = directItems.find((i) => i.version_id === editing?.id)?.result_id ?? directItems[0]?.result_id ??
          editing?.id ??
          args.p_version_id ??
          (Array.isArray(args.p_items)
            ? args.p_items[0]?.version_id
            : undefined);
        const current =
          v.find((x) => x.id === target) ??
          (pendingOp.current.name === "stats_open_draft"
            ? v.find(
                (x) =>
                  x.author_user_id === actor &&
                  x.dataset_type === args.p_dataset_type &&
                  x.status === "draft",
              )
            : undefined);
        if (current)
          begin(
            current,
            directItems.length ? v.filter((x) => directItems.some((i) => i.result_id === x.id)) : v.filter(
              (x) =>
                x.author_user_id === actor &&
                ["our_possessions", "opponent_possessions"].includes(
                  x.dataset_type,
                ) &&
                ["draft", "completed", "submitted"].includes(x.status),
            ),
          );
        sessionStorage.removeItem(pendingKey);
        setUncertain(false);
        pendingOp.current = null;
        setMessage("The expected change was saved. It was not sent again.");
      } else
        setMessage(
          "We still cannot confirm this change. Keep this tab open and download your unsaved entries. Check Review & history before continuing.",
        );
    } catch (e) {
      if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code))
        onDenied();
      setError(entryError(e));
    }
  };
  const openWorking = async (target: Kind = kind) => {
    if (busyRef.current || uncertain || (target === "box_scores" && !boxAllowed)) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const chosen: Kind[] =
        target === "our_possessions" || target === "opponent_possessions"
          ? kinds.filter(
              (k) =>
                (k === "our_possessions" || k === "opponent_possessions") &&
                (k === target || versions.some((v) => v.dataset_type === k)),
            )
          : [target];
      const found: Version[] = [];
      for (const k of chosen) {
        const current = accepted.find((v) => v.dataset_type === k);
        const existing = directSave
          ? [...versions].reverse().find((v) => v.dataset_type === k && v.author_user_id === actor &&
              ["draft", "completed", "submitted", "rejected"].includes(v.status) &&
              v.base_published_version_id === (current?.id ?? null)) ?? current
          : versions.find((v) => v.author_user_id === actor && v.dataset_type === k &&
              ["draft", "completed", "submitted"].includes(v.status));
        if (existing) {
          found.push(existing);
          continue;
        }
        const args = { p_game_id: game.id, p_dataset_type: k };
        pendingOp.current = { name: "stats_open_draft", args, actor };
        sessionStorage.setItem(pendingKey, JSON.stringify(pendingOp.current));
        const v = await server.command<Version>(
          game.team_id,
          "stats_open_draft",
          args,
        );
        found.push(validateVersion(v, game.team_id, game.id));
        sessionStorage.removeItem(pendingKey);
        pendingOp.current = null;
      }
      begin(
        found.find((v) => v.dataset_type === target)!,
        found,
      );
      await load();
    } catch (e) {
      if (!(e instanceof ServerError) || e.uncertain) setUncertain(true);
      else {
        sessionStorage.removeItem(pendingKey);
        pendingOp.current = null;
      }
      if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code))
        onDenied();
      setError(entryError(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const enterAssignedBox = useRef(initialShortcut === "box");
  useEffect(() => {
    if (!enterAssignedBox.current || !loaded || !seats || busy) return;
    enterAssignedBox.current = false;
    if (!uncertain && boxAllowed) void openWorking("box_scores");
  }, [loaded, seats, busy, uncertain, boxAllowed]);

  const saveWorking = () => {
    if (!editing) return;
    try {
      if (directSave) {
        const selected = paired.length ? paired : [editing];
        const items = selected.map((v) => ({
          result_id: id(), version_id: v.id, expected_revision: v.revision,
          ...(rostered && v.dataset_type === "box_scores" ? {
            seat_revision: boxEpoch,
            ...(manual.opponentBox !== undefined ? {opponent_box: encodeOpponentBox(manual.opponentBox)} : {}),
          } : {}),
          records: encodeRecords(manual, v.dataset_type, game.id, players),
          covered_roster: paired.length ? [] : players.map((p) => ({ id: p.id, version: p.version })),
        })).filter((_, i) => selected.length === 1 ||
          (selected[i].status !== "published" && selected[i].records.length > 0) ||
          JSON.stringify(decodeManual([selected[i]], game.id)[selected[i].dataset_type === "our_possessions" ? "ours" : "opponent"]) !==
          JSON.stringify(manual[selected[i].dataset_type === "our_possessions" ? "ours" : "opponent"]));
        if (!items.length) { setDirty(false); return; }
        void mutate<Version[]>("web_save_game_stats", {p_game_id: game.id, p_items: items}, (saved) => {
          const latest = selected.map((v) => saved.find((s) => s.dataset_type === v.dataset_type) ?? v);
          begin(latest.find((v) => v.dataset_type === kind)!, latest);
        });
        return;
      }
      if (kind === "our_possessions" || kind === "opponent_possessions") {
        const editable = paired.filter((v) => v.status === "draft");
        const items = editable.map((v) => ({
          version_id: v.id,
          expected_revision: v.revision,
          records: encodeRecords(manual, v.dataset_type, game.id, players),
          covered_roster: [],
        }));
        void mutate<Version[]>(
          "stats_save_drafts",
          { p_items: items },
          (saved) => {
            saved.forEach((v) => validateVersion(v, game.team_id, game.id));
            const all = [
              ...saved,
              ...paired.filter((v) => v.status !== "draft"),
            ];
            begin(
              all.find((v) => v.id === editing.id)!,
              all,
            );
          },
        );
      } else {
        const records = encodeRecords(manual, kind, game.id, players);
        void mutate<Version>(
          "stats_save_draft",
          {
            p_version_id: editing.id,
            p_expected_revision: editing.revision,
            p_records: records,
            p_covered_roster: players.map((p) => ({
              id: p.id,
              version: p.version,
            })),
          },
          begin,
        );
      }
    } catch (e) {
      setError(entryError(e));
    }
  };
  const canReview = access.is_owner || access.capabilities.includes("stats.review");
  const canPublish = access.is_owner || access.capabilities.includes("stats.publish");
  function advanceSheet(version: Version, inline = false) {
    const args = { p_version_id: version.id, p_expected_revision: version.revision };
    const author = version.author_user_id === actor;
    const update = inline ? begin : undefined;
    if (version.status === "submitted" && canReview) return (
      <button type="button" className={inline ? "primary" : undefined} disabled={busy || uncertain}
        onClick={async () => {
          if (await confirmAction(
            "Approve and publish these stats?",
            "The team will see these saved stats. Earlier published results will be kept.",
            "Approve and publish",
          ))
            void mutate<Version>("stats_review", { ...args, p_approve: true, p_reason: "" }, update);
        }}>Approve &amp; publish</button>
    );
    if (inline && author && canPublish && !canReview && ["completed", "submitted"].includes(version.status)) return (
      <button type="button" className="primary" disabled={busy || uncertain} onClick={async () => {
        if (await confirmAction(
          "Publish these saved stats?",
          "Your access lets you publish to the team without another reviewer.",
          "Publish stats",
        ))
          void mutate<Version>("stats_publish", args, begin);
      }}>Publish my saved stats</button>
    );
    if (author && version.status === "completed") return (
      <button type="button" className={inline ? "primary" : undefined} disabled={busy || uncertain}
        onClick={() => void mutate<Version>("stats_submit", args, update)}>Send for review</button>
    );
    return null;
  }
  return (
    <>
      <div className="session-banner">
        <div>
          <h2>{game.opponent}</h2>
          <p>
            {game.date} · {game.home_away === "home" ? "Home" : "Away"}
          </p>
        </div>
        <CopyTeamLink subject={view === "Review & history" ? "game review" : "game"} href={teamLink(game.team_id, view === "Review & history" ? "review" : "game", game.id)} />
        {!rostered && <button type="button" onClick={onOpenCharts}>Game shot recording</button>}
      </div>
      {rostered && <>
        {access.can_propose_stats && <GameAssignments server={server} team={game.team_id} game={game.id} actor={actor}
          onOpenBox={async () => {
            if (editing && kind === "box_scores" && boxEpoch === seats?.box.revision) setView("Draft entry");
            else if (await navigationGuard.current()) void openWorking("box_scores");
          }} onOpenChart={onOpenCharts} onChange={setSeats}/>}
        {access.can_propose_stats && <GameRosterAdd server={server} game={game} onChange={onRosterChange}/>}
        <GameEnd roster={roster} server={server} team={game.team_id} game={game} role={boxAllowed ? "box" : null}
          disabled={busy || dirty || uncertain} onDenied={onDenied}/>
      </>}
      {access.can_propose_stats && !directSave && <details>
        <summary>Save, finish and publish</summary>
        <ol>
          <li>Save your draft and confirm the save before leaving.</li>
          <li>Finish each stat sheet you intend to submit.</li>
          <li>Use the next action on the finished sheet. A confirmed publication makes the sheet visible to the team.</li>
        </ol>
        <p>{uncertain ? "Next: Check save status before continuing." :
          editing?.status === "draft" ? "Next: Save this draft, then finish the sheet." :
          editing?.status === "completed" ? "Next: Use the review or publish action on this sheet." :
          "Next: Open Draft entry to record, or Review & history to check waiting sheets."}</p>
      </details>}
      <Tabs
        items={[
          "Accepted summary",
          ...(access.can_propose_stats || view === "Draft entry"
            ? ["Draft entry"]
            : []),
          "Review & history",
        ]}
        value={view}
        onChange={setView}
        labels={directSave || (!access.can_propose_stats && !canReview) ? { "Draft entry": "Enter stats", "Review & history": "History", "Accepted summary": "Results" } : undefined}
        label="Team game section"
      />
      {busy && !loaded && <PageSkeleton label="Loading team stats" />}
      {error && (
        <Notice error>
          {error}
          <button type="button" disabled={busy} onClick={() => void load()}>
            Reload saved stats
          </button>
        </Notice>
      )}
      {message && (
        <p role="status" className="receipt">
          {message}
        </p>
      )}
      {uncertain && (
        <Notice error>
          We could not confirm whether this saved. Keep this tab open. Check
          before saving again.
          <button
            type="button"
            disabled={busy}
            onClick={() => void reconcile()}
          >
            Check save status
          </button>
          {reconciled && (
            <button
              type="button"
              onClick={() => {
                try {
                  sessionStorage.removeItem(pendingKey);
                } catch {
                  setError(
                    "Recovery could not finish. Keep your backup and check save status again before editing.",
                  );
                  return;
                }
                setUncertain(false);
                pendingOp.current = null;
                setEditing(null);
                setDirty(false);
                setView("Review & history");
                setMessage(
                  "Latest saved stats loaded. Nothing was sent again. Open your draft to recover unsaved entries.",
                );
              }}
            >
              Continue from latest saved stats
            </button>
          )}
        </Notice>
      )}
      {view === "Accepted summary" && loaded && !published?.games[0]?.finish_report?.started && (
        <>
          {showCombinedBox && combinedBox && (
            <>
              {hasChartShooting && (
                <p>
                  Recorded shooting from the linked published chart. Attempts
                  may be incomplete.
                </p>
              )}
              <GameBoxScore rows={combinedBox.rows} />
            </>
          )}
          {visibleSheets.length > 0 && (
            <>
              <p>
                {accepted.length} saved {accepted.length === 1 ? "sheet" : "sheets"} available to the team.
              </p>
              <ManualSummary
                manual={
                  showCombinedBox
                    ? { ...acceptedManual, box: {} }
                    : acceptedManual
                }
                players={acceptedPlayers}
                provenance="Published to team · missing sheets not included"
              />
            </>
          )}
          {chartError && !officialShooting && (
            <Notice error>
              <p>
                Published shot-chart results could not be loaded. {chartError}
              </p>
              <button type="button" disabled={busy} onClick={() => void load()}>
                Retry published results
              </button>
            </Notice>
          )}
          {!visibleSheets.length && !showCombinedBox && !chartError && (
            <Empty title="No game stats yet">
              The box score will appear here when staff save stats or a linked shot chart.
            </Empty>
          )}
        </>
      )}
      {view === "Draft entry" && (
        <>
          {versions.some((v) => v.dataset_type !== "box_scores") && (
            <label className="field">
              Stat sheet
              <select
                value={kind}
                disabled={dirty || busy}
                onChange={(e) => {
                  const k = e.target.value as Kind;
                  setKind(k);
                  const v = paired.find((v) => v.dataset_type === k);
                  setEditing(v ?? null);
                }}
              >
                {kinds
                  .filter(
                    (k) =>
                      k === "box_scores" ||
                      versions.some((v) => v.dataset_type === k),
                  )
                  .map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {!editing ? (
            <>
              <p>
                {directSave ? "Save your changes when you’re ready for the team to see them." :
                  "Open your draft to enter stats. Finished entries are locked. Request a correction from Review & history."}
              </p>
              <button
                type="button"
                disabled={busy || uncertain || !access.can_propose_stats || (kind === "box_scores" && !boxAllowed)}
                onClick={() => void openWorking()}
              >
                {directSave ? "Open stat sheet" : "Open my draft"}
              </button>
              {!directSave && versions
                .filter(
                  (v) =>
                    v.author_user_id === actor &&
                    v.dataset_type === kind &&
                    v.status === "draft",
                )
                .map((v) => (
                  <button
                    type="button"
                    key={v.id}
                    onClick={() => {
                      void openWorking(v.dataset_type);
                    }}
                  >
                    Continue saved draft
                  </button>
                ))}
            </>
          ) : (
            <>
              <p className="badge">
                {directSave
                  ? dirty ? "Unsaved changes" : editing.status === "published" ? "Saved to team" : "Ready to enter stats"
                  : statusLabel(editing.status) + (dirty ? " · unsaved changes" : "")}
              </p>
              {directSave || editing.status === "draft" ? (
                <>
                  <fieldset
                    disabled={busy || uncertain || (rostered && kind === "box_scores" && (!boxAllowed || boxEpoch !== seats?.box.revision))}
                    className="entry-fields"
                  >
                    {kind === "box_scores" && canUseChartShooting && (
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={manualShooting}
                          onChange={(e) => setManualShooting(e.target.checked)}
                        />
                        Enter official shooting manually
                      </label>
                    )}
                    <ManualEntry
                      shared
                      onOpenChart={onOpenCharts}
                      courtShooting={
                        kind === "box_scores" ? draftChartShooting : undefined
                      }
                      only={
                        kind === "box_scores"
                          ? "Box scores"
                          : kind === "player_paint_touches"
                            ? "Paint touches"
                            : "Possessions"
                      }
                      manual={manual}
                      players={players}
                      onChange={buffer}
                      disabledTeams={directSave ? [] : paired
                        .filter((v) => v.status !== "draft")
                        .map((v) =>
                          v.dataset_type === "our_possessions"
                            ? "ours"
                            : "opponent",
                        )}
                    />
                    {rostered && kind === "box_scores" && <details><summary>Opponent team shooting</summary>
                      <OpponentShootingEntry values={manual.opponentBox ?? {}} onChange={opponentBox => buffer({...manual,opponentBox})}/>
                    </details>}
                  </fieldset>
                  <div className="shared-save">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || uncertain || (rostered && kind === "box_scores" && (!boxAllowed || boxEpoch !== seats?.box.revision)) || (!dirty && !(directSave && editing.status !== "published" && editing.records.length))}
                      onClick={saveWorking}
                    >
                      {directSave ? "Save" : "Save team draft"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        download(
                          "teamstats-shared-unsaved-draft.json",
                          JSON.stringify(
                            {
                              actor,
                              game: game.id,
                              team: game.team_id,
                              version: editing,
                              manual,
                            },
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
                      disabled={busy}
                      onClick={() => {
                        try {
                          const raw = sessionStorage.getItem(recoveryKey);
                          if (!raw)
                            throw Error(
                              "No unsaved entries were found for this account and game.",
                            );
                          const b = JSON.parse(raw);
                          if (
                            b.actor !== actor ||
                            b.team !== game.team_id ||
                            b.game !== game.id ||
                            b.version?.id !== editing.id || b.version?.revision !== editing.revision ||
                            (rostered && kind === "box_scores" && (b.seatRevision !== boxEpoch || !boxAllowed || boxEpoch !== seats?.box.revision))
                          )
                            throw Error(
                              "These unsaved entries belong to a different draft. Nothing was imported.",
                            );
                          if (kind === "box_scores")
                            for (const player of players)
                              validateBoxValues(b.manual.box[player.id] ?? {});
                          else encodeRecords(b.manual, kind, game.id, players);
                          buffer(b.manual);
                          setMessage(
                            "Unsaved entries restored. Save them to your team when ready.",
                          );
                        } catch (e) {
                          setError(entryError(e));
                        }
                      }}
                    >
                      Restore my unsaved entries
                    </button>
                  </div>
                  {!directSave && <details>
                    <summary>Finish this stat sheet</summary>
                    <p>
                      Save first. Finishing locks this sheet until a correction
                      is approved. You can then send it for review. Check
                      scoring differences before finishing; drafts can still be
                      saved.
                    </p>
                    {kind === "box_scores" ||
                    kind === "player_paint_touches" ? (
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={confirmRoster}
                          disabled={busy || uncertain}
                          onChange={(e) => setConfirmRoster(e.target.checked)}
                        />
                        I checked the game and the players included.
                      </label>
                    ) : (
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={confirmZeros}
                          disabled={busy || uncertain}
                          onChange={(e) => setConfirmZeros(e.target.checked)}
                        />
                        Blank counts in rows I added will be saved as 0. Every
                        turnover still needs Yes or No.
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={
                        dirty ||
                        busy ||
                        uncertain ||
                        !(kind === "box_scores" ||
                        kind === "player_paint_touches"
                          ? confirmRoster
                          : confirmZeros)
                      }
                      onClick={() =>
                        void mutate<Version>(
                          "stats_complete",
                          {
                            p_version_id: editing.id,
                            p_expected_revision: editing.revision,
                            p_confirm_roster: confirmRoster,
                            p_confirm_numeric_zeros: confirmZeros,
                            p_suppress_numeric_warning: false,
                          },
                          (v) => begin(v),
                        )
                      }
                    >
                      Complete {KIND_LABEL[kind].toLowerCase()}
                    </button>
                  </details>}
                </>
              ) : (
                <Notice>
                  <p>{statusLabel(editing.status)} · {KIND_LABEL[editing.dataset_type]}. Saved entries are locked.</p>
                  {advanceSheet(editing, true)}
                  <button type="button" onClick={() => setView("Review & history")}>View review and history</button>
                </Notice>
              )}
            </>
          )}
        </>
      )}
      {view === "Review & history" && (
        <>
          {versions.length === 0 && (
            <p>No saved stat sheets are available to you.</p>
          )}
          <div className="version-list">
            {versions.map((v) => (
              <section key={v.id}>
                <div className="section-heading">
                  <h3>{KIND_LABEL[v.dataset_type]}</h3>
                  <span className="badge">{statusLabel(v.status)}</span>
                </div>
                <p>
                  {v.records.length} entries ·{" "}
                  {v.base_published_version_id
                    ? "Correction · earlier results kept"
                    : "First submission"}
                </p>
                <div className="actions">
                  {directSave && (accepted.some((a) => a.id === v.id) ||
                    (v.author_user_id === actor || (v.status === "submitted" && canReview)) &&
                    !["published","superseded"].includes(v.status) &&
                    v.base_published_version_id === (accepted.find((a) => a.dataset_type === v.dataset_type)?.id ?? null)) && (
                    <button type="button" disabled={busy || uncertain} onClick={() => begin(v, [])}>Edit stats</button>
                  )}
                  {!directSave && access.can_propose_stats &&
                    v.author_user_id === actor &&
                    v.status === "draft" && (
                      <button
                        type="button"
                        onClick={() => void openWorking(v.dataset_type)}
                      >
                        Edit this draft
                      </button>
                    )}
                  {!directSave && advanceSheet(v)}
                  {!directSave && v.status === "submitted" && canReview && (
                        <button
                          type="button"
                          disabled={busy || uncertain}
                          onClick={() =>
                            void mutate("stats_review", {
                              p_version_id: v.id,
                              p_expected_revision: v.revision,
                              p_approve: false,
                              p_reason: "Rejected through reviewed web action",
                            })
                          }
                        >
                          Do not approve
                        </button>
                  )}
                  {!directSave && v.author_user_id === actor &&
                    ["completed", "submitted"].includes(v.status) &&
                    (access.is_owner ||
                      access.capabilities.includes("stats.publish")) && (
                      <button
                        type="button"
                        disabled={busy || uncertain}
                        onClick={async () => {
                          if (
                            await confirmAction(
                              "Publish these saved stats?",
                              "Your access lets you publish to the team without another reviewer.",
                              "Publish stats",
                            )
                          )
                            void mutate("stats_publish", {
                              p_version_id: v.id,
                              p_expected_revision: v.revision,
                            });
                        }}
                      >
                        Publish my saved stats
                      </button>
                    )}
                  {!directSave && access.can_propose_stats &&
                    [
                      "published",
                      "completed",
                      "submitted",
                      "rejected",
                    ].includes(v.status) && (
                      <button
                        type="button"
                        disabled={busy || uncertain}
                        onClick={() => {
                          const reason = window.prompt(
                            "Why do these entries need a correction?",
                          );
                          if (reason?.trim())
                            void mutate("stats_request_edit", {
                              p_source_version_id: v.id,
                              p_expected_revision: v.revision,
                              p_reason: reason.trim(),
                            });
                        }}
                      >
                        Request a correction
                      </button>
                    )}
                </div>
                <details>
                  <summary>View saved stats and changes</summary>
                  {v.base_published_version_id ? (
                    (() => {
                      const base = versions.find(
                        (b) => b.id === v.base_published_version_id,
                      );
                      if (!base)
                        return (
                          <p>
                            The earlier published stats are not available to
                            you, so changes cannot be compared.
                          </p>
                        );
                      const changes = recordChanges(base, v);
                      return (
                        <section>
                          <h4>Changes from published stats</h4>
                          {changes.length === 0 ? (
                            <p>No saved field changes.</p>
                          ) : (
                            <Scroller label="Correction changes">
                              <table>
                                <thead>
                                  <tr>
                                    <th>Player / record</th>
                                    <th>Field</th>
                                    <th>Previous</th>
                                    <th>Proposed</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {changes.map((c, i) => (
                                    <tr key={i}>
                                      <th scope="row">
                                        {roster.find(p => p.id.toLowerCase() === c.record)?.name ?? rosterHistory.find(
                                          (p) =>
                                            p.id.toLowerCase() === c.record,
                                        )?.name ??
                                          "Possession " +
                                            String(
                                              [
                                                ...v.records,
                                                ...base.records,
                                              ].find(
                                                (r) =>
                                                  String(r.id).toLowerCase() ===
                                                  c.record,
                                              )?.number ?? "unavailable",
                                            )}
                                      </th>
                                      <td>{c.field}</td>
                                      <td>{c.previous}</td>
                                      <td>{c.proposed}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </Scroller>
                          )}
                        </section>
                      );
                    })()
                  ) : (
                    <p>
                      First submission — no earlier published stats to compare.
                    </p>
                  )}
                  <ManualSummary
                    manual={decodeManual([v], game.id)}
                    players={labelsFor(v)}
                    provenance={statusLabel(v.status)}
                  />
                </details>
              </section>
            ))}
          </div>
          {!directSave && requests.map((r) => (
            <section className="request-row" key={r.id}>
              <h3>Correction request · {statusLabel(r.status)}</h3>
              <p>{r.reason}</p>
              {r.status === "pending" &&
                (access.is_owner ||
                  access.capabilities.includes("datasets.reopen")) &&
                (access.is_owner || r.requester_user_id !== actor) && (
                  <button
                    type="button"
                    disabled={busy || uncertain}
                    onClick={async () => {
                      if (
                        await confirmAction(
                          "Allow a correction draft?",
                          "Published history will be kept.",
                          "Allow correction",
                        )
                      )
                        void mutate("stats_review_edit", {
                          p_request_id: r.id,
                          p_expected_revision: r.revision,
                          p_approve: true,
                          p_reason: "",
                        });
                    }}
                  >
                    Allow correction
                  </button>
                )}
            </section>
          ))}
        </>
      )}
    </>
  );
}
