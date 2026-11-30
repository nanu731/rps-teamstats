import { useEffect, useId, useRef, useState } from "react";
import { confirmAction } from "./Dialog.tsx";
import type { ReactNode } from "react";
import { count, validCount } from "./domain.ts";
import teamLogo from "./rutgers-prep-helmet.png";

export function CopyTeamLink({href, subject}: {href: string; subject: string}) {
  // The shared address opens the normal team page with its usual sign-in checks.
  const address = window.location.origin + window.location.pathname + href;
  return <CopyAddress key={address} address={address} subject={subject} />;
}

function CopyAddress({address, subject}: {address: string; subject: string}) {
  const [result, setResult] = useState<"copied" | "manual" | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (result === "manual") { field.current?.focus(); field.current?.select(); }
  }, [result]);
  return <div className="copy-team-link">
    <button type="button" onClick={async () => {
      try {
        await navigator.clipboard.writeText(address);
        setResult("copied");
      } catch { setResult("manual"); }
    }}>Copy {subject} link</button>
    <span role="status">{result === "copied" ? "Link copied. Paste it in a team message." : ""}</span>
    {result === "manual" && <label className="field">Copy this address to share with a teammate
      <input ref={field} readOnly value={address} onFocus={e => e.target.select()} />
    </label>}
  </div>;
}

export function TeamLogo() {
  return <img className="team-logo" src={teamLogo} width={600} height={569} alt="" />;
}

export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, string> = {
    bulletin: "M4 10v5h4l9 4V5l-9 5H4zM6 15l2 5h3l-2-5M20 9v6",
    players: "M15 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0M5 20v-2a7 7 0 0 1 14 0v2M18 6a3 3 0 0 1 0 6M20 15l2 3",
    settings: "M3 7h7m4 0h7M3 17h11m4 0h3M10 4v6m4 4v6",
    menu: "M3 5h18M3 12h18M3 19h18",
    plus: "M12 5v14M5 12h14",
    minus: "M5 12h14",
    arrow: "m9 5 7 7-7 7",
    back: "m15 5-7 7 7 7",
    check: "m5 12 4 4L19 6",
    info: "M12 11v6M12 7h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
    stats: "M3 3v18h18M7 17v-5M12 17V7M17 17v-8",
    court: "M4 3h16v18H4zM4 12h16M9 3v4h6V3M9 21v-4h6v4",
    calendar: "M5 5h14v16H5zM8 3v4M16 3v4M5 10h14",
    sun: "M12 3v2M12 19v2M3 12h2M19 12h2M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
    undo: "M4 10h9a6 6 0 0 1 0 12M4 10l5-5M4 10l5 5",
    download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
    user: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-3a8 8 0 0 1 16 0v3",
    list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] ?? paths.list} />
    </svg>
  );
}
export function Count({
  label,
  value,
  onChange,
  compact = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  compact?: boolean;
}) {
  const control = useId();
  const invalid = !validCount(value);
  const n = invalid ? null : count(value);
  return (
    <div className={`count ${compact ? "compact" : ""}`}>
      <label htmlFor={control}>{label}</label>
      <div className="stepper">
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          disabled={invalid || n === null || n === 0}
          onClick={() => onChange(String((n ?? 0) - 1))}
        >
          <Icon name="minus" size={16} />
        </button>
        <input
          id={control}
          aria-invalid={invalid}
          value={value}
          inputMode="numeric"
          autoComplete="off"
          placeholder="Not entered"
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          aria-label={`Increase ${label}`}
          disabled={invalid || n === Number.MAX_SAFE_INTEGER}
          onClick={() => onChange(String((n ?? 0) + 1))}
        >
          <Icon name="plus" size={16} />
        </button>
      </div>
      {invalid && (
        <small className="error">
          Enter 0 or a positive whole number, or leave blank. Very large numbers
          are not supported.
        </small>
      )}
    </div>
  );
}
export const taskLabel = (value: string) =>
  ({
    Workspace: "My drafts",
    "Shared team": "Team",
    Setup: "Settings",
    "FT conditioning": "Free throws",
    Collection: "Activity stats",
    "Manual entry": "After-game stats",
    "Accepted summary": "Team results",
    "Draft entry": "Enter stats",
  })[value] ?? value;
export const statusLabel = (value: string) =>
  ({
    draft: "Draft · not reviewed",
    completed: "Entry complete",
    submitted: "Waiting for review",
    published: "Published to team",
    rejected: "Not approved",
    superseded: "Earlier draft",
    pending: "Waiting for approval",
    active: "Active",
    approved: "Approved",
  })[value] ?? "Status unavailable";
export function Tabs({
  items,
  value,
  onChange,
  label,
  labels,
  disabled = false,
}: {
  items: string[];
  value: string;
  onChange: (v: string) => void;
  label: string;
  labels?: Record<string, string>;
  disabled?: boolean;
}) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((v) => (
        <button
          key={v}
          type="button"
          disabled={disabled}
          aria-current={value === v ? "page" : undefined}
          onClick={() => onChange(v)}
        >
          {labels?.[v] ?? taskLabel(v)}
        </button>
      ))}
    </nav>
  );
}
export function Notice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div
      className={error ? "notice error" : "notice"}
      role={error ? "alert" : undefined}
    >
      <Icon name="info" />
      <div>{children}</div>
    </div>
  );
}
export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}
export function Scroller({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const measure = () =>
      setOverflow(scroller.scrollWidth > scroller.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    if (scroller.firstElementChild)
      observer.observe(scroller.firstElementChild);
    measure();
    return () => observer.disconnect();
  }, []);
  return (
    <>
      {overflow && (
        <div className="scroll-guidance">
          <span>Swipe or use the arrows to see more stats.</span>
          <span>
            <button
              type="button"
              aria-label={`Scroll ${label} left`}
              onClick={() =>
                ref.current?.scrollBy({ left: -300, behavior: "instant" })
              }
            >
              ← Previous
            </button>
            <button
              type="button"
              aria-label={`Scroll ${label} right`}
              onClick={() =>
                ref.current?.scrollBy({ left: 300, behavior: "instant" })
              }
            >
              Next →
            </button>
          </span>
        </div>
      )}
      <div
        ref={ref}
        className="table-scroll"
        tabIndex={0}
        role="region"
        aria-label={label}
      >
        {children}
      </div>
    </>
  );
}
export function download(
  name: string,
  content: string,
  type = "application/json",
) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export type NavigationGuard = { current: () => Promise<boolean> };
export function useUnsavedGuard(guard: NavigationGuard, dirty: boolean, warnOnReload = false) {
  useEffect(() => {
    const check = async () => !dirty || confirmAction(
      "Leave without saving?",
      "Your latest changes have not been saved.",
      "Leave without saving",
      "Keep editing",
    );
    guard.current = check;
    const beforeReload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    if (dirty && warnOnReload) window.addEventListener("beforeunload", beforeReload);
    return () => {
      if (warnOnReload) window.removeEventListener("beforeunload", beforeReload);
      if (guard.current === check) guard.current = async () => true;
    };
  }, [guard, dirty, warnOnReload]);
}

export function GameChoices({venue, setVenue, gameType, setGameType}: {
  venue: string; setVenue: (venue: "home" | "away") => void;
  gameType: string; setGameType: (type: "regularSeason" | "playoff") => void;
}) {
  return <>
    <fieldset className="game-options">
      <legend>Where are we playing?</legend>
      <label><input type="radio" name="venue" checked={venue === "home"} onChange={() => setVenue("home")} /> Home</label>
      <label><input type="radio" name="venue" checked={venue === "away"} onChange={() => setVenue("away")} /> Away</label>
    </fieldset>
    <fieldset className="game-options">
      <legend>Game type</legend>
      <label><input type="radio" name="game-type" checked={gameType === "regularSeason"} onChange={() => setGameType("regularSeason")} /> Regular season</label>
      <label><input type="radio" name="game-type" checked={gameType === "playoff"} onChange={() => setGameType("playoff")} /> Playoff</label>
    </fieldset>
  </>;
}
