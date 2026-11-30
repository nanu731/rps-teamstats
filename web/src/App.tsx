import { confirmAction } from "./Dialog.tsx";
import {
  canStartChartBox,
  chartShooting,
  withCourtShooting,
} from "./chart-box.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Ledger, Session, Template } from "./domain.ts";
import {
  entryError,
  currentEvents,
  demoLedger,
  emptyLedger,
  id,
  newSession,
  readLedger,
  validateLedger,
  saveLedger,
  writeLedger,
} from "./domain.ts";
import { ManualEntry, ManualSummary } from "./Manual.tsx";
import { CaptureEntry, ShotResults } from "./Capture.tsx";
import { PreviewHome } from "./PreviewHome.tsx";
import { Practice } from "./Practice.tsx";
import { readPreference, rememberPreference } from "./team-tools.ts";
import { Connected } from "./Connected.tsx";
import { isProductionSite } from "./server.ts";
import { GameChoices, Empty, Icon, Notice, Tabs, TeamLogo, download, taskLabel } from "./ui.tsx";
const tabletPreview = import.meta.env.MODE === "tablet-preview";
const localTools =
  tabletPreview || ["127.0.0.1", "localhost"].includes(location.hostname);
const LOCAL = "teamstats.web.local.v1",
  DEMO = "teamstats.web.demo.v1";
export default function App() {
  const [demo, setDemo] = useState(tabletPreview),
    [screen, setScreen] = useState(tabletPreview ? "Team home" : "Shared team"),
    [db, setDB] = useState<Ledger>(emptyLedger),
    [work, setWork] = useState<Ledger>(emptyLedger),
    [loaded, setLoaded] = useState(false),
    [loadError, setLoadError] = useState(""),
    [error, setError] = useState(""),
    [storageFailure, setStorageFailure] = useState(false),
    [busy, setBusy] = useState(false),
    [receipt, setReceipt] = useState(""),
    [selected, setSelected] = useState<string | null>(null),
    [tab, setTab] = useState("Plan"),
    [adding, setAdding] = useState<"practice" | "game" | null>(null),
    [theme, setTheme] = useState(() => {
      const saved = readPreference("teamstats-appearance");
      return saved === "light" || saved === "dark" ? saved : "system";
    });
  const sharedGuard = useRef(async () => true);
  const busyRef = useRef(false),
    file = useRef<HTMLInputElement>(null),
    dock = useRef<HTMLDivElement>(null),
    retryRef = useRef<{ candidate: Ledger; retain?: Ledger } | null>(null);
  const key = demo ? DEMO : LOCAL,
    dirty = useMemo(() => localTools && db !== work && JSON.stringify(db) !== JSON.stringify(work), [db, work]),
    session = work.sessions.find((s) => s.id === selected);
  const courtRows = session?.courtBox
    ? chartShooting(currentEvents(session.changes), session.players)
    : undefined;
  const load = (mode = demo) => {
    try {
      const store = tabletPreview ? sessionStorage : localStorage;
      const key = mode ? DEMO : LOCAL;
      // The tablet sample is tab-scoped, so saves need no cross-tab lock.
      const next =
        tabletPreview && store.getItem(key) === null
          ? writeLedger(store, key, demoLedger(), 0)
          : readLedger(store, key);
      setDB(next);
      setWork(next);
      setLoadError("");
      setLoaded(true);
      setStorageFailure(false);
      setError("");
    } catch (e) {
      setLoadError(entryError(e));
      setLoaded(false);
    }
  };
  useEffect(() => {
    if (localTools) load(tabletPreview);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    rememberPreference("teamstats-appearance", theme);
  }, [theme]);
  useEffect(() => {
    const node = dock.current;
    if (!node) return;
    const resize = new ResizeObserver(() =>
      document.documentElement.style.setProperty(
        "--dock-height",
        node.offsetHeight + "px",
      ),
    );
    resize.observe(node);
    const focus = (event: FocusEvent) => {
      const field = event.target;
      if (
        !(field instanceof HTMLElement) ||
        !field.matches("input,select,textarea")
      )
        return;
      requestAnimationFrame(() => {
        const rect = field.getBoundingClientRect(),
          bar = node.getBoundingClientRect();
        if (rect.bottom > bar.top - 14 || rect.top < 12)
          field.scrollIntoView({ block: "center", behavior: "instant" });
      });
    };
    document.addEventListener("focusin", focus);
    return () => {
      resize.disconnect();
      document.removeEventListener("focusin", focus);
    };
  }, [loaded, screen]);

  useEffect(() => {
    if (!dirty) return;
    const unload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [dirty]);
  useEffect(() => {
    if (!localTools) return;
    const storage = (e: StorageEvent) => {
      if (e.key === key) {
        setError(
          "Your drafts changed in another tab. Download unsaved entries, then reload the saved drafts.",
        );
        setStorageFailure(true);
      }
    };
    window.addEventListener("storage", storage);
    return () => window.removeEventListener("storage", storage);
  }, [key]);
  const change = (s: Session) => {
    setWork((w) => ({
      ...w,
      sessions: w.sessions.map((x) => (x.id === s.id ? s : x)),
    }));
    setReceipt("");
  };
  const save = async (candidate = work, retain?: Ledger): Promise<boolean> => {
    if (busyRef.current || !loaded) return false;
    try {
      validateLedger(candidate);
    } catch (e) {
      setError(entryError(e));
      return false;
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    setReceipt("");
    setWork(retain ?? candidate);
    retryRef.current = { candidate, retain };
    try {
      const next = tabletPreview
        ? writeLedger(sessionStorage, key, candidate, db.revision)
        : await saveLedger(
            localStorage,
            key,
            candidate,
            db.revision,
            navigator.locks,
          );
      setDB(next);
      setWork(retain ? { ...retain, revision: next.revision } : next);
      retryRef.current = null;
      setStorageFailure(false);
      setReceipt(
        retain
          ? "Shot chart saved in this browser. Other entries still need saving."
          : demo
            ? "Sample data saved in this browser only."
            : "Saved in this browser only. Not sent to your team.",
      );
      return true;
    } catch (e) {
      setError(entryError(e));
      setStorageFailure(true);
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const saveCapture = (s: Session) => {
    const base = db.sessions.find((v) => v.id === s.id);
    const draft = work.sessions.find((v) => v.id === s.id);
    const last = s.changes.at(-1);
    const firstShot =
      last?.after && last.after.team === "ours" && last.after.kind !== "event";
    const link =
      base?.courtBox ||
      (firstShot &&
        base &&
        draft &&
        canStartChartBox(base) &&
        canStartChartBox(draft));
    const capture = {
      quarter: s.quarter,
      changes: s.changes,
      ...(link ? { courtBox: true as const } : {}),
    };

    const retained = {
      ...work,
      sessions: work.sessions.map((v) =>
        v.id === s.id ? { ...v, ...capture } : v,
      ),
    };
    const candidate = {
      ...db,
      sessions: db.sessions.map((v) =>
        v.id === s.id
          ? {
              ...v,
              ...capture,
              savedAt: new Date().toISOString(),
            }
          : v,
      ),
    };
    return save(
      candidate,
      JSON.stringify(work) === JSON.stringify(db) ? undefined : retained,
    );
  };
  const switchMode = async () => {
    if (dirty) {
      setError(
        "Save or download your entries before switching between your drafts and the demo.",
      );
      return;
    }
    if (screen === "Shared team" && !(await sharedGuard.current())) return;
    const nextMode = !demo;
    if (nextMode && localStorage.getItem(DEMO) === null) {
      try {
        await saveLedger(localStorage, DEMO, demoLedger(), 0, navigator.locks);
      } catch (e) {
        setError(entryError(e));
        return;
      }
    }
    setDemo(nextMode);
    setSelected(null);
    setScreen("Workspace");
    setAdding(null);
    setReceipt("");
    load(nextMode);
  };
  const recovery = () =>
    download(
      "teamstats-browser-draft.json",
      JSON.stringify(
        {
          format: "teamstats-web-recovery-v1",
          mode: demo ? "demo" : "local",
          ledger: work,
        },
        null,
        2,
      ),
    );
  const importRecovery = async (f: File) => {
    try {
      if (f.size > 4_000_000) throw Error("Recovery file exceeds 4 MB.");
      let raw;
      try {
        raw = JSON.parse(await f.text());
      } catch {
        throw Error(
          "This backup could not be read. Choose a TeamStats backup file; your drafts have not changed.",
        );
      }
      if (
        raw.format !== "teamstats-web-recovery-v1" ||
        raw.mode !== (demo ? "demo" : "local")
      )
        throw Error(
          "Choose a backup for this workspace. Sample data and your own drafts stay separate.",
        );
      const restored = validateLedger(raw.ledger);
      const merged = {
        ...work,
        players: [...work.players],
        templates: [...work.templates],
        sessions: [...work.sessions],
      };
      for (const p of restored.players)
        if (!merged.players.some((x) => x.id === p.id)) merged.players.push(p);
      for (const t of restored.templates)
        if (!merged.templates.some((x) => x.id === t.id))
          merged.templates.push(t);
      for (const s of restored.sessions) {
        const old = merged.sessions.find((x) => x.id === s.id);
        if (old && JSON.stringify(old) !== JSON.stringify(s))
          throw Error(
            "This practice or game already has different entries. Keep both backups; nothing was overwritten.",
          );
        if (!old) merged.sessions.push(s);
      }
      await save(merged);
    } catch (e) {
      setError(entryError(e));
    }
  };
  const homePractice = work.sessions.find((s) => s.kind === "practice");
  const open = (s: Session) => {
    setSelected(s.id);
    setTab(s.kind === "practice" ? "Plan" : "Court");
    setAdding(null);
  };
  return (
    <div className="app">
      <a className="skip" href="#main" onClick={(event) => {
        const content = document.getElementById("team-content");
        if (content) { event.preventDefault(); content.focus(); }
      }}>
        Skip to main content
      </a>
      <header className="brand-header">
        <a
          href="#"
          onClick={async (e) => {
            e.preventDefault();
            if (screen === "Shared team" && !(await sharedGuard.current())) return;
            setSelected(null);
            setScreen(
              tabletPreview
                ? "Team home"
                : localTools
                  ? "Workspace"
                  : "Shared team",
            );
          }}
          className="wordmark"
          aria-label="Rutgers Prep Basketball home"
        >
          <TeamLogo />
          <strong>Rutgers Prep</strong>
          <span>Basketball</span>
        </a>
        <div className="header-actions">
          <button
            type="button"
            onClick={() =>
              setTheme(
                theme === "dark"
                  ? "light"
                  : theme === "light"
                    ? "system"
                    : "dark",
              )
            }
            aria-label={`Appearance: ${theme}. Change appearance`}
          >
            <Icon name="sun" />
            {theme}
          </button>
          {!tabletPreview && screen !== "Shared team" && (
            <button
              type="button"
              className={demo ? "demo-active" : ""}
              onClick={() => void switchMode()}
            >
              {demo ? "Exit sample demo" : "Try sample demo"}
            </button>
          )}
        </div>
      </header>
      <div
        className={localTools ? "workspace" : "workspace workspace-team-only"}
      >
        {localTools && (
          <aside className="sidebar">
            <nav aria-label="Workspace navigation">
              {[
                ...(tabletPreview ? [["Team home", "court"]] : []),
                ["Workspace", "calendar"],
                ...(!tabletPreview ? [["Shared team", "user"]] : []),
                ["Setup", "list"],
              ].map(([name, icon]) => (
                <button
                  type="button"
                  key={name}
                  aria-current={screen === name ? "page" : undefined}
                  onClick={async () => {
                    if (
                      screen === "Shared team" &&
                      name !== screen &&
                      !(await sharedGuard.current())
                    )
                      return;
                    setScreen(name);
                    setSelected(null);
                    setAdding(null);
                  }}
                >
                  <Icon name={icon} />
                  {taskLabel(name)}
                </button>
              ))}
            </nav>
            <input
              hidden
              type="file"
              accept="application/json,.json"
              ref={file}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importRecovery(f);
                e.target.value = "";
              }}
            />
          </aside>
        )}
        <main id="main">
          {(demo || screen !== "Shared team") && (
            <div className={`context-bar ${demo ? "demo" : ""}`}>
              <span>
                {demo ? "SAMPLE DEMO · TEST ONLY" : "ONLY IN THIS BROWSER"}
              </span>
              <span>
                {dirty ? "Unsaved draft changes" : "Not sent to your team"}
              </span>
            </div>
          )}
          {demo && (
            <p className="demo-note muted">
              {tabletPreview
                ? "Sample practice and game. Saved entries stay in this tab."
                : "TEST ONLY sample data. Demo entries stay separate from your drafts and team."}
            </p>
          )}
          {loadError && screen !== "Shared team" ? (
            <>
              <Notice error>{loadError}</Notice>
              <div className="actions">
                <button type="button" onClick={() => load()}>
                  Retry load
                </button>
                <button
                  type="button"
                  onClick={() =>
                    download(
                      "teamstats-original-ledger.json",
                      (tabletPreview ? sessionStorage : localStorage).getItem(
                        key,
                      ) ?? "",
                    )
                  }
                >
                  Download unreadable backup
                </button>
                <button type="button" onClick={() => file.current?.click()}>
                  Import backup
                </button>
              </div>
            </>
          ) : (
            <>
              {error && (
                <Notice error>
                  {error}
                  <div className="actions">
                    {storageFailure && (
                      <button
                        type="button"
                        onClick={() =>
                          void save(
                            retryRef.current?.candidate ?? work,
                            retryRef.current?.retain,
                          )
                        }
                      >
                        Try saving again
                      </button>
                    )}
                    <button type="button" onClick={recovery}>
                      Download unsaved entries
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (
                          !dirty ||
                          await confirmAction(
                            "Replace unsaved entries?",
                            "Download a backup first to keep a copy of your unsaved entries. Reloading replaces them with the last saved drafts.",
                            "Reload saved drafts",
                            "Keep editing",
                          )
                        )
                          load();
                      }}
                    >
                      Reload saved drafts
                    </button>
                  </div>
                </Notice>
              )}
              {receipt && (
                <p className="receipt" role="status">
                  <Icon name="check" />
                  {receipt}
                </p>
              )}
              {tabletPreview && screen === "Team home" ? (
                <PreviewHome
                  practice={homePractice}
                  openPractice={(shooting) => {
                    if (homePractice) {
                      setScreen("Workspace");
                      open(homePractice);
                      if (shooting) setTab("Shooting");
                    }
                  }}
                />
              ) : screen === "Shared team" ? (
                demo ? (
                  <Empty title="Leave the demo to use your team">
                    Exit the sample demo, then sign in from Team. Sample players
                    and stats stay here.
                  </Empty>
                ) : (
                  <Connected navigationGuard={sharedGuard} theme={theme} setTheme={setTheme}
                    openDrafts={localTools ? () => setScreen("Workspace") : undefined} />
                )
              ) : screen === "Setup" ? (
                <>
                  <Setup
                    db={work}
                    change={(next) => {
                      setWork(next);
                      setReceipt("");
                    }}
                  />
                  <details className="draft-setting">
                    <summary>Backups</summary>
                    <p>
                      Keep downloaded files private. They contain the players
                      and stats in your drafts.
                    </p>
                    <div className="actions">
                      <button type="button" onClick={recovery}>
                        Download backup
                      </button>
                      <button
                        type="button"
                        onClick={() => file.current?.click()}
                      >
                        Import backup
                      </button>
                    </div>
                  </details>
                </>
              ) : session ? (
                <>
                  <button
                    type="button"
                    className="back"
                    onClick={() => setSelected(null)}
                  >
                    <Icon name="back" />
                    All practices & games
                  </button>
                  <div className="session-banner">
                    <div>
                      <h1>{session.title}</h1>
                      <p>
                        {session.date} ·{" "}
                        {session.kind === "practice"
                          ? "Practice"
                          : `${session.venue === "home" ? "Home" : "Away"} · ${session.season === "playoff" ? "Playoff" : "Regular season"}`}
                      </p>
                    </div>
                    <span>Draft on this device</span>
                  </div>
                  {session.players.length === 0 && (
                    <Notice>
                      No players are included. Add players in Settings, then{" "}
                      <button
                        type="button"
                        disabled={!work.players.length}
                        onClick={() =>
                          change({
                            ...session,
                            players: structuredClone(work.players),
                          })
                        }
                      >
                        Include my players
                      </button>
                      .
                    </Notice>
                  )}
                  <Tabs
                    items={
                      session.kind === "practice"
                        ? [
                            "Plan",
                            "Shooting",
                            ...(Object.keys(session.ft).length ||
                            session.plan.some((p) =>
                              /free.throw conditioning/i.test(p.name),
                            )
                              ? ["FT conditioning"]
                              : []),
                            "Collection",
                            "Results",
                          ]
                        : ["Court", "Manual entry", "Summary"]
                    }
                    value={tab}
                    onChange={setTab}
                    labels={
                      session.kind === "game"
                        ? {
                            "Manual entry": "Record box score",
                            Summary: "Game results",
                          }
                        : undefined
                    }
                    label="Practice or game section"
                  />
                  {session.kind === "practice" ? (
                    <Practice
                      key={session.id}
                      startWithSpotShooting={tabletPreview}
                      session={session}
                      onChange={change}
                      templates={work.templates}
                      tab={tab}
                    />
                  ) : (
                    <>
                      <div hidden={tab !== "Court"}>
                        <CaptureEntry
                          key={session.id}
                          session={session}
                          boxFeedback={
                            session.courtBox || canStartChartBox(session)
                              ? "linked"
                              : "separate"
                          }
                          save={saveCapture}
                          blocked={busy || storageFailure}
                          templates={work.templates}
                        />
                      </div>
                      <div hidden={tab !== "Manual entry"}>
                        <fieldset
                          className="entry-fields"
                          disabled={busy || storageFailure}
                        >
                          <ManualEntry
                            key={session.id}
                            courtShooting={courtRows}
                            onOpenChart={() => setTab("Court")}
                            manual={session.manual}
                            players={session.players}
                            onChange={(manual) =>
                              change({ ...session, manual })
                            }
                          />
                        </fieldset>
                      </div>
                      {tab === "Summary" && (
                        <>
                          <ManualSummary
                            provenance={
                              courtRows
                                ? "Draft · shooting from recorded court attempts"
                                : undefined
                            }
                            manual={
                              courtRows
                                ? withCourtShooting(session.manual, courtRows)
                                : session.manual
                            }
                            players={session.players}
                          />
                          <ShotResults session={session} />
                        </>
                      )}
                    </>
                  )}
                </>
              ) : (
                <>
                  <h1>My drafts</h1>
                  {(["practice", "game"] as const).map((kind) => (
                    <section
                      className="draft-group"
                      key={kind}
                      aria-label={kind === "practice" ? "Practices" : "Games"}
                    >
                      <div className="section-heading">
                        <h2>{kind === "practice" ? "Practices" : "Games"}</h2>
                        <button type="button" onClick={() => setAdding(kind)}>
                          <Icon name="plus" />
                          {kind === "practice" ? "Add practice" : "Add game"}
                        </button>
                      </div>
                      {adding === kind && (
                        <CreateSession
                          kind={adding}
                          cancel={() => setAdding(null)}
                          create={async (title, date, venue, season) => {
                            try {
                              const s = {
                                ...newSession(
                                  adding,
                                  title,
                                  date,
                                  work.players,
                                ),
                                venue,
                                season,
                              };
                              if (
                                await save({
                                  ...work,
                                  sessions: [s, ...work.sessions],
                                })
                              )
                                open(s);
                            } catch (e) {
                              setError(entryError(e));
                            }
                          }}
                        />
                      )}
                      {work.sessions.some((s) => s.kind === kind) ? (
                        <div className="session-list">
                          <div className="list-head">
                            <span>
                              {kind === "practice" ? "Practice" : "Game"}
                            </span>
                            <span>Players</span>
                            <span>Status</span>
                          </div>
                          {work.sessions
                            .filter((s) => s.kind === kind)
                            .map((s) => (
                              <div className="session-row" key={s.id}>
                                <span className="session-date">
                                  <strong>{s.date.slice(8)}</strong>
                                  <small>
                                    {new Date(
                                      s.date + "T12:00:00",
                                    ).toLocaleDateString(undefined, {
                                      month: "short",
                                    })}
                                  </small>
                                </span>
                                <button
                                  type="button"
                                  className="session-title session-open"
                                  onClick={() => open(s)}
                                >
                                  <strong>{s.title}</strong>
                                  <small>
                                    {s.kind === "practice"
                                      ? "Practice plan & stats"
                                      : "Shot chart & box score"}
                                  </small>
                                  <span>
                                    {s.kind === "practice"
                                      ? "Open practice"
                                      : "Open game"}
                                  </span>
                                </button>
                                <span className="session-collection">
                                  {s.players.length} players included
                                </span>
                                <span className="badge">
                                  Draft on this device
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelected(s.id);
                                    setTab(
                                      s.kind === "practice"
                                        ? "Results"
                                        : "Summary",
                                    );
                                    setAdding(null);
                                  }}
                                >
                                  View results
                                  <Icon name="arrow" />
                                </button>
                              </div>
                            ))}
                        </div>
                      ) : (
                        <p className="muted">
                          {kind === "practice"
                            ? "No practices yet"
                            : "No games yet"}
                        </p>
                      )}
                    </section>
                  ))}
                </>
              )}
              {screen !== "Shared team" && screen !== "Team home" && loaded && (
                <div className="save-dock" ref={dock}>
                  <span>
                    {busy
                      ? "Saving in this browser…"
                      : dirty
                        ? "Unsaved changes — keep this tab open until saved."
                        : "Only in this browser · not sent to your team"}
                  </span>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !dirty}
                    onClick={() => void save()}
                  >
                    {busy ? "Saving…" : "Save in this browser"}
                  </button>
                </div>
              )}
            </>
          )}
        </main>
      </div>
      <footer className="app-footer">{isProductionSite() ? "TeamStats" : "TeamStats · Test version"}</footer>
    </div>
  );
}
function CreateSession({
  kind,
  cancel,
  create,
}: {
  kind: "practice" | "game";
  cancel: () => void;
  create: (
    title: string,
    date: string,
    venue: "home" | "away",
    season: "regularSeason" | "playoff",
  ) => Promise<void>;
}) {
  const [title, setTitle] = useState(""),
    [date, setDate] = useState(new Date().toLocaleDateString("en-CA")),
    [venue, setVenue] = useState<"home" | "away">("home"),
    [season, setSeason] = useState<"regularSeason" | "playoff">(
      "regularSeason",
    ),
    [pending, setPending] = useState(false);
  return (
    <form
      className="create-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (pending) return;
        setPending(true);
        await create(title.trim() || (kind === "practice" ? "Practice" : ""), date, venue, season);
        setPending(false);
      }}
    >
      <h2>Add {kind}</h2>
      <div className="field-grid">
        <label className="field">
          {kind === "practice" ? "Practice name (optional)" : "Opponent"}
          <input
            autoFocus
            required={kind === "game"}
            placeholder={kind === "practice" ? "Practice" : undefined}
            value={title}
            maxLength={100}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="field">
          Date
          <input
            required
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        {kind === "game" && (
          <GameChoices venue={venue} setVenue={setVenue} gameType={season} setGameType={setSeason} />
        )}
      </div>
      <div className="actions">
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "Creating…" : `Create ${kind} draft`}
        </button>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
function Setup({ db, change }: { db: Ledger; change: (s: Ledger) => void }) {
  const [name, setName] = useState(""),
    [number, setNumber] = useState(""),
    [title, setTitle] = useState(""),
    [kind, setKind] = useState<Template["kind"]>("count"),
    [definition, setDefinition] = useState(""),
    [issue, setIssue] = useState("");
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Draft settings</h1>
          <p>These settings apply to drafts on this device.</p>
        </div>
      </div>
      <details className="draft-setting">
        <summary>Players</summary>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || !number.trim()) {
              setIssue("Enter a player name and jersey number.");
              return;
            }
            change({
              ...db,
              players: [
                ...db.players,
                {
                  id: id(),
                  name: name.trim(),
                  number: number.trim(),
                  version: 1,
                },
              ],
            });
            setName("");
            setNumber("");
            setIssue("");
          }}
        >
          <label className="field">
            Player name
            <input
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            Jersey number
            <input
              required
              maxLength={10}
              value={number}
              onChange={(e) => setNumber(e.target.value)}
            />
          </label>
          <button type="submit">Add player</button>
        </form>
        <div className="ledger-rows">
          {db.players.map((p) => (
            <div className="roster-row" key={p.id}>
              <strong>{p.name}</strong>
              <span>#{p.number}</span>
            </div>
          ))}
        </div>
        {!db.players.length && (
          <p className="muted">
            No players added yet. Add only names you have permission to use.
          </p>
        )}
      </details>
      <details className="draft-setting">
        <summary>Tracking templates</summary>
        <p>Save a counting rule to reuse in future practices or games.</p>
        <form
          className="create-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim() || !definition.trim()) {
              setIssue("Enter the template name and counting rule.");
              return;
            }
            change({
              ...db,
              templates: [
                ...db.templates,
                {
                  id: id(),
                  name: title.trim(),
                  kind,
                  definition: definition.trim(),
                  version: 1,
                },
              ],
            });
            setTitle("");
            setDefinition("");
            setIssue("");
          }}
        >
          <div className="field-grid">
            <label className="field">
              Template name
              <input
                required
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Coach’s name"
              />
            </label>
            <label className="field">
              What to record
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as Template["kind"])}
              >
                <option value="count">Simple count</option>
                <option value="makes">Makes / attempts</option>
                <option value="timed">Timed event (seconds)</option>
                <option value="note">Note</option>
              </select>
            </label>
          </div>
          <label className="field">
            What counts?
            <textarea
              required
              value={definition}
              maxLength={4000}
              onChange={(e) => setDefinition(e.target.value)}
              placeholder="Enter your coach’s instructions and what counts"
            />
          </label>
          <button type="submit">Add template</button>
        </form>
        {db.templates.map((t) => (
          <div className="template-row" key={t.id}>
            <div>
              <h3>{t.name}</h3>
              <p>{t.definition}</p>
              <small>
                {t.kind === "count"
                  ? "Count"
                  : t.kind === "makes"
                    ? "Makes / attempts"
                    : t.kind === "timed"
                      ? "Timed event"
                      : "Note"}
              </small>
            </div>
            <button
              type="button"
              onClick={() => {
                const rule = window.prompt(
                  "What counts in future practices and games? Earlier entries will keep their original rule.",
                  t.definition,
                );
                if (rule?.trim())
                  change({
                    ...db,
                    templates: db.templates.map((x) =>
                      x.id === t.id
                        ? {
                            ...x,
                            definition: rule.trim(),
                            version: x.version + 1,
                          }
                        : x,
                    ),
                  });
              }}
            >
              Change future rule
            </button>
          </div>
        ))}
      </details>
      {issue && <Notice error>{issue}</Notice>}
    </>
  );
}
