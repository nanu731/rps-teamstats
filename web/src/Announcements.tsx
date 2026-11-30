import { DialogBack, ActionDialog } from "./Dialog.tsx";
import { usePageValue, PageSkeleton } from "./PageMemory.tsx";
import { useEffect, useRef, useState } from "react";
import { id } from "./domain.ts";
import { CoreServer, ServerError } from "./server.ts";
import { readPreference, rememberPreference } from "./team-tools.ts";

import { useUnsavedGuard, type NavigationGuard } from "./ui.tsx";

type Post = { id: string; title: string; message: string; posted_at: string; revision?: number;
  author_name?: string | null; pinned?: boolean; remind_on?: string | null; can_edit?: boolean };
type Change = { post: Post; action: "edit" | "pin" | "unpin" | "withdraw"; operation: string };
const stamp = (post: Post) => post.id + ":" + (post.revision ?? 1);
type Feed = { can_post: boolean; posts: Post[] };
type Props = {
  server: CoreServer;
  team: string;
  actor: string;
  navigationGuard: NavigationGuard;
  onDenied: () => void;
};

function denied(error: unknown) {
  return (
    error instanceof ServerError &&
    ["401", "403", "42501", "account_changed"].includes(error.code)
  );
}

export function Announcements({
  server,
  team,
  actor,
  navigationGuard,
  onDenied,
}: Props) {
  const [feed, setFeed] = usePageValue<Feed | null>("announcements", null);
  const [refresh, setRefresh] = useState({ manual: false });
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [composing, setComposing] = useState(false);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [pendingID, setPendingID] = useState("");
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState("");
  const [receipt, setReceipt] = useState("");
  const onDeniedRef = useRef(onDenied);
  onDeniedRef.current = onDenied;
  const [remindOn, setRemindOn] = useState("");
  const [editing, setEditing] = useState<Change | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const changeForm = useRef<HTMLFormElement>(null);
  useEffect(() => { if (editing) changeForm.current?.focus(); }, [editing?.operation]);
  const key = `teamstats-announcements:${server.namespace}:${actor}:${team}`;
  const [seen, setSeen] = useState(() => readPreference(key + ":read").split(","));
  const posts = feed?.posts ?? [];
  const pinned = posts.filter((post) => post.pinned);
  const latest = posts.reduce<Post | undefined>((newest, post) =>
    !post.pinned && (!newest || Date.parse(post.posted_at) > Date.parse(newest.posted_at)) ? post : newest, undefined);
  const earlier = posts.filter((post) => !post.pinned && post.id !== latest?.id);
  const unread = posts.filter((post) => !seen.includes(stamp(post)));
  const today = new Date().toLocaleDateString("en-CA");

  useUnsavedGuard(navigationGuard, Boolean(title || message || pendingID || editing), true);
  const writing = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setIssue("");
    server
      .command<Feed>(team, "web_announcements", {})
      .then((next) => {
        if (!current) return;
        setFeed(next);
        if (refresh.manual) setReceipt("Announcements are up to date.");
      })
      .catch((error) => {
        if (!current) return;
        if (denied(error)) { setFeed(null); onDeniedRef.current(); }
        else
          setIssue("Announcements couldn’t be loaded. Refresh to try again.");
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [server, team, refresh]);

  async function post() {
    if (writing.current) return;
    if (!title.trim() || !message.trim()) {
      setIssue("Enter a title and message.");
      return;
    }
    const postID = pendingID || id();
    writing.current = true;
    setSaving(true);
    setPendingID(postID);
    setIssue("");
    try {
      await server.command(team, "web_post_announcement", {
        p_id: postID,
        p_title: title.trim(),
        p_message: message.trim(),
      });
      if (!mounted.current) return;
      setTitle("");
      setMessage("");
      setPendingID("");
      setComposing(false);
      setReceipt("Announcement posted to the team.");
      setRefresh({ manual: false });
    } catch (error) {
      if (!mounted.current) return;
      if (denied(error)) {
        setFeed(null);
        onDeniedRef.current();
      } else if (error instanceof ServerError && !error.uncertain) {
        setPendingID("");
        setIssue(error.message);
      } else {
        setIssue(
          "We couldn’t confirm the post. Retry this same announcement to check and finish posting.",
        );
      }
    } finally {
      writing.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function beginChange(post: Post, action: Change["action"]) {
    setIssue("");
    setReceipt("");
    setTitle(action === "edit" ? post.title : "");
    setMessage(action === "edit" ? post.message : "");
    setRemindOn(action === "edit" ? post.remind_on ?? "" : "");
    setEditing({ post, action, operation: id() });
  }

  function cancelChange() {
    setEditing(null);
    setTitle("");
    setMessage("");
    setRemindOn("");
    setIssue("");
  }

  async function saveChange() {
    if (!editing || writing.current) return;
    const { post, action, operation } = editing;
    if (action === "edit" && (!title.trim() || !message.trim())) {
      setIssue("Enter a title and message.");
      return;
    }
    writing.current = true;
    setSaving(true);
    setIssue("");
    try {
      let revision = unconfirmed ? await server.command<number | null>(team,
        "web_announcement_change_receipt", { p_operation_id: operation }) : null;
      if (revision === null) revision = await server.command<number>(team, "web_change_announcement", {
        p_post_id: post.id, p_operation_id: operation, p_expected_revision: post.revision,
        p_action: action, p_title: action === "edit" ? title.trim() : null,
        p_message: action === "edit" ? message.trim() : null, p_remind_on: action === "edit" ? remindOn || null : null,
      });
      if (revision !== (post.revision ?? 1) + 1) throw new ServerError("response", true);
      if (!mounted.current) return;
      setEditing(null);
      setTitle("");
      setMessage("");
      setRemindOn("");
      setUnconfirmed(false);
      setReceipt(action === "edit" ? "Announcement updated." : action === "withdraw" ? "Announcement withdrawn."
        : action === "pin" ? "Announcement pinned." : "Announcement unpinned.");
      setRefresh({ manual: false });
    } catch (problem) {
      if (!mounted.current) return;
      if (denied(problem)) {
        setFeed(null);
        onDeniedRef.current();
      } else if (problem instanceof ServerError && !problem.uncertain) {
        setUnconfirmed(false);
        if (["PT409", "409", "40001"].includes(problem.code)) {
          try {
            const next = await server.command<Feed>(team, "web_announcements", {});
            if (!mounted.current) return;
            setFeed(next);
            const current = next.posts.find((entry) => entry.id === post.id && entry.can_edit);
            setEditing(current ? { post: current, action, operation: id() } : null);
            if (!current) { setTitle(""); setMessage(""); setRemindOn(""); }
            setIssue(current ? "The announcement changed. The current version is above. Review it before saving your changes."
              : "The announcement is no longer editable.");
          } catch (readError) {
            if (denied(readError)) onDeniedRef.current();
            else setIssue("The announcement changed. Close this action and refresh the announcements before retrying.");
          }
        } else setIssue(action === "pin" && problem.code === "22023" ?
          "Only five announcements can be pinned. Unpin one before pinning another." : problem.message);
      } else {
        setUnconfirmed(true);
        setIssue("The change is unconfirmed. Check whether your change was saved before trying again.");
      }
    } finally {
      writing.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function renderPost(p: Post, lead = false) {
    return (
      <article key={p.id} className={lead ? "bulletin-post bulletin-lead" : "bulletin-post"}>
        <header className="post-heading">
          <h3>{p.title}</h3>
          <div className="post-byline">
            {p.author_name && <span>{p.author_name} · </span>}
            <time dateTime={p.posted_at}>{new Date(p.posted_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
          </div>
        </header>
        <p className="post-body">{p.message}</p>
        {p.remind_on && <p>{p.remind_on <= today && unread.includes(p) ? "Reminder due" : "Reminder"} · <time dateTime={p.remind_on}>{p.remind_on}</time></p>}
        <div className="actions bulletin-post-actions">
          {unread.includes(p) && <button type="button" onClick={() => {
            const updated = [stamp(p), ...seen].slice(0, 60);
            setSeen(updated);
            rememberPreference(key + ":read", updated.join(","));
          }}>Mark as read</button>}
          {p.can_edit && !composing && editing?.action !== "edit" && !unconfirmed && <details>
            <summary>Manage announcement</summary>
            <button type="button" onClick={() => beginChange(p, "edit")}>Edit announcement</button>
            <button type="button" onClick={() => beginChange(p, p.pinned ? "unpin" : "pin")}>{p.pinned ? "Unpin" : "Pin"}</button>
            <button type="button" onClick={() => beginChange(p, "withdraw")}>Remove from team feed</button>
          </details>}
        </div>
      </article>
    );
  }

  return (
    <section className="team-bulletin" aria-labelledby="announcements-heading">
      <header className="bulletin-masthead">
        <h1 id="announcements-heading">Announcements</h1>
        <div className="actions">
          {feed?.can_post && !composing && !editing && (
            <button type="button" className="primary" onClick={() => {
              setReceipt("");
              setComposing(true);
            }}>Post announcement</button>
          )}
          <button type="button" className="quiet-action" aria-label="Refresh announcements"
            disabled={loading || saving} onClick={() => { setReceipt(""); setRefresh({ manual: true }); }}>
            {loading && refresh.manual ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>
      {loading && !feed && <PageSkeleton label="Loading announcements" />}
      {issue && (!editing || editing.action === "edit" || unconfirmed) && <p role="alert">{issue}</p>}
      {receipt && <p role="status">{receipt}</p>}
      {feed && (
        <>
          {feed.can_post && !editing && composing && (
            <form className="announcement-composer"
              onSubmit={(e) => {
                e.preventDefault();
                void post();
              }}
            >
              <label className="field">
                Title
                <input
                  autoFocus
                  required
                  maxLength={120}
                  readOnly={!!pendingID}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label className="field">
                Message
                <textarea
                  required
                  maxLength={3000}
                  readOnly={!!pendingID}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </label>
              <div className="actions">
                <button className="primary" disabled={saving}>
                  {saving
                    ? "Posting…"
                    : pendingID
                      ? "Retry this post"
                      : "Post to team"}
                </button>
                {!pendingID && (
                  <button
                    type="button"
                    onClick={() => {
                      setTitle("");
                      setMessage("");
                      setIssue("");
                      setComposing(false);
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}
          {posts.length === 0 && !loading && (
            <div className="bulletin-empty">
              <h2>No team announcements yet.</h2>
              <p>Updates from team staff will appear here.</p>
            </div>
          )}
          {unread.length > 0 && <p className="bulletin-unread" role="status">{unread.length} unread</p>}
          {pinned.length > 0 && (
            <section className="bulletin-group" aria-labelledby="bulletin-pinned">
              <h2 id="bulletin-pinned">Pinned</h2>
              {pinned.map((post) => renderPost(post))}
            </section>
          )}
          {latest && (
            <section className="bulletin-group" aria-labelledby="bulletin-latest">
              <h2 id="bulletin-latest">Latest</h2>
              {renderPost(latest, true)}
            </section>
          )}
          {earlier.length > 0 && (
            <div className="bulletin-earlier">
              <button
                type="button"
                aria-controls="earlier-team-announcements"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "Show latest" : "Earlier announcements"}
              </button>
              <div id="earlier-team-announcements" hidden={!expanded}>
                {expanded && earlier.map((post) => renderPost(post))}
              </div>
            </div>
          )}
          {editing && editing.action !== "edit" && unconfirmed &&
            <button type="button" disabled={saving} onClick={() => void saveChange()}>Check announcement change</button>}
          {editing && editing.action !== "edit" && !unconfirmed && <ActionDialog
            title={editing.action === "withdraw" ? `Remove ${editing.post.title}?` : `${editing.action === "pin" ? "Pin" : "Unpin"} ${editing.post.title}?`}
            onClose={() => { if (!saving) cancelChange(); }}>
            <p>{editing.post.message}</p>
            {editing.action === "withdraw" && <p>This announcement will leave the team feed.</p>}
            {issue && <p role="alert">{issue}</p>}
            <div className="actions">
              <DialogBack disabled={saving}>Cancel</DialogBack>
              <button type="button" className="primary" disabled={saving} onClick={() => void saveChange()}>
                {editing.action === "withdraw" ? "Confirm removal" : "Confirm " + editing.action}
              </button>
            </div>
          </ActionDialog>}
          {editing?.action === "edit" && <form ref={changeForm} tabIndex={-1} className="create-form" onSubmit={(e) => { e.preventDefault(); void saveChange(); }}>
            <h3>Edit announcement</h3>
            <fieldset className="entry-fields" disabled={saving}>
                <label className="field">Title<input maxLength={120} required readOnly={unconfirmed}
                  value={title} onChange={(e) => setTitle(e.target.value)} /></label>
                <label className="field">Message<textarea maxLength={3000} required readOnly={unconfirmed}
                  value={message} onChange={(e) => setMessage(e.target.value)} /></label>
                <label className="field">Reminder date (optional)<input type="date" readOnly={unconfirmed}
                  value={remindOn} onChange={(e) => setRemindOn(e.target.value)} /></label>
              <div className="actions">
                <button className="primary">{unconfirmed ? "Check announcement change" : "Save announcement"}</button>
                {!unconfirmed && <button type="button" onClick={cancelChange}>Cancel</button>}
              </div>
            </fieldset>
          </form>}
        </>
      )}
    </section>
  );
}
