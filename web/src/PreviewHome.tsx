import { useState } from "react";
import type { Session } from "./domain.ts";

type Post = { title: string; message: string; date: string };
const key = "teamstats.tablet.announcements.v1";
const example: Post = {
  title: "Meet in the upper gym",
  message: "Head to your hoop for 12 minute shooting before team practice.",
  date: "Sample coach",
};

function readPosts(): Post[] {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return [example];
  const posts: unknown = JSON.parse(raw);
  if (
    !Array.isArray(posts) ||
    !posts.every(
      (p) =>
        p &&
        ["title", "message", "date"].every((k) => typeof p[k] === "string"),
    )
  )
    throw Error("Invalid posts");
  return posts;
}

export function PreviewHome({
  practice,
  openPractice,
}: {
  practice?: Session;
  openPractice: (shooting: boolean) => void;
}) {
  const [posts, setPosts] = useState<Post[] | null>(() => {
    try {
      return readPosts();
    } catch {
      return null;
    }
  });
  const [composing, setComposing] = useState(false),
    [all, setAll] = useState(false);
  const [title, setTitle] = useState(""),
    [message, setMessage] = useState(""),
    [status, setStatus] = useState("");
  return (
    <section className="preview-home">
      <div className="page-heading">
        <h1>Team home</h1>
      </div>
      <div className="bulletin-spread">
        <section aria-label="Announcements">
          <h2>Announcements</h2>
          {posts === null ? (
            <p role="alert">
              Your announcements couldn’t be opened. Reload to try again.
            </p>
          ) : (
            <>
              {(all ? posts : posts.slice(0, 1)).map((p, i) => (
                <article key={i}>
                  <h3>{p.title}</h3>
                  <p>{p.message}</p>
                  <small>{p.date}</small>
                </article>
              ))}
              {composing ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!title.trim() || !message.trim()) {
                      setStatus("Enter a title and a message.");
                      return;
                    }
                    try {
                      const updated = [
                        {
                          title: title.trim(),
                          message: message.trim(),
                          date:
                            "Sample manager · " +
                            new Date().toLocaleDateString(),
                        },
                        ...readPosts(),
                      ];
                      sessionStorage.setItem(key, JSON.stringify(updated));
                      setPosts(updated);
                      setTitle("");
                      setMessage("");
                      setComposing(false);
                      setStatus("Announcement posted in this preview.");
                    } catch {
                      setStatus(
                        "Couldn’t post. Your message is here. Try again.",
                      );
                    }
                  }}
                >
                  <label className="field">
                    Title
                    <input
                      autoFocus
                      required
                      maxLength={120}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    Message
                    <textarea
                      required
                      maxLength={3000}
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                    />
                  </label>
                  <div className="actions">
                    <button className="primary">Post in preview</button>
                    <button type="button" onClick={() => setComposing(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <div className="actions">
                  <button
                    className="primary"
                    onClick={() => {
                      setStatus("");
                      setComposing(true);
                    }}
                  >
                    Post announcement
                  </button>
                  {posts.length > 1 && (
                    <button onClick={() => setAll(!all)}>
                      {all ? "Show latest" : "All announcements"}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          <p role="status">{status}</p>
        </section>
        <section className="bulletin-practice">
          <h2>Practice</h2>
          {practice ? (
            <>
              <h3>{practice.title}</h3>
              <p>{practice.date}</p>
              <div className="actions">
                <button onClick={() => openPractice(true)}>
                  Record 12 minute shooting
                </button>
                <button onClick={() => openPractice(false)}>
                  Open practice
                </button>
              </div>
            </>
          ) : (
            <p>No practices yet.</p>
          )}
        </section>
      </div>
    </section>
  );
}
