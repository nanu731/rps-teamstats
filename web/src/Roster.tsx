import { DialogBack, ActionDialog } from "./Dialog.tsx";
import { usePageValue, PageSkeleton } from "./PageMemory.tsx";
import { useEffect, useRef, useState } from "react";
import { entryError, id } from "./domain.ts";
import { CoreServer, ServerError } from "./server.ts";
import { rosterDuplicate } from "./roster-import.ts";
import { Empty, Notice, useUnsavedGuard } from "./ui.tsx";
import type { NavigationGuard } from "./ui.tsx";

type RosterPlayer = {
  id: string;
  display_name: string;
  account_linked?: boolean;
  number: string;
  version: number;
  first_name: string | null;
  last_name: string | null;
  photo: string | null;
};
type RosterReply = { can_edit: boolean; players: RosterPlayer[] };
type Draft = {
  id: string;
  version: number | null;
  first: string;
  last: string;
  number: string;
  photo: string | null;
};

async function preparePhoto(file: File) {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 8 * 1024 * 1024
  )
    throw Error("Choose a JPEG, PNG or WebP photo under 8 MB.");
  const image = await createImageBitmap(file).catch(() => {
    throw Error("This photo could not be opened. Choose another image.");
  });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 192;
    const context = canvas.getContext("2d");
    if (!context) throw Error("This browser could not prepare the photo.");
    const side = Math.min(image.width, image.height);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, 192, 192);
    context.drawImage(
      image,
      (image.width - side) / 2,
      (image.height - side) / 2,
      side,
      side,
      0,
      0,
      192,
      192,
    );
    const jpeg = canvas.toDataURL("image/jpeg", 0.8);
    const prefix = "data:image/jpeg;base64,";
    if (!jpeg.startsWith(prefix) || jpeg.length - prefix.length > 65536)
      throw Error("This photo could not be prepared. Try a smaller image.");
    return jpeg.slice(prefix.length);
  } finally {
    image.close();
  }
}

function AccountLink({ server, team, player, onLinked, onDenied }: {
  server: CoreServer; team: string; player: RosterPlayer;
  onLinked: (email: string) => void; onDenied: () => void;
}) {
  const [choices, setChoices] = useState<{revision:number; accounts:{id:string; name:string; email:string}[]} | null>(null);
  const [selected, select] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const account = choices?.accounts.find(a => a.id === selected);
  async function act() {
    if (busy) return;
    setError("");
    setBusy(account ? "Linking…" : "Loading accounts…");
    try {
      if (choices && account) {
        await server.command(team, "team_link_player_account", {
          p_player_id: player.id, p_user_id: account.id, p_expected_access_revision: choices.revision,
        });
        onLinked(account.email);
      } else {
        setChoices(await server.command<NonNullable<typeof choices>>(team, "web_roster_link_candidates", {}));
      }
    } catch (problem) {
      setChoices(null);
      select("");
      if (problem instanceof ServerError && ["401","403","42501","account_changed"].includes(problem.code)) onDenied();
      else setError(problem instanceof ServerError && problem.uncertain
        ? "The link could not be confirmed. Reopen the roster to check." : entryError(problem));
    } finally {
      setBusy("");
    }
  }
  return <section>
    {choices && (choices.accounts.length ? <label className="field">Choose an approved player account
      <select value={selected} disabled={!!busy} onChange={e => select(e.target.value)}>
        <option value="">Choose an account</option>
        {choices.accounts.map(a => <option key={a.id} value={a.id}>{[a.name,a.email].filter(Boolean).join(" · ")}</option>)}
      </select></label> : <p>No approved players are waiting to be linked.</p>)}
    {account && <p>Link {account.email} to #{player.number} {player.display_name}?</p>}
    {error && <Notice error>{error}</Notice>}
    {(!choices || choices.accounts.length > 0) && <button type="button" disabled={!!busy || (!!choices && !account)} onClick={() => void act()}>{busy || "Link account"}</button>}
  </section>;
}

export function Roster({
  accessRevision, isOwner,
  server,
  team,
  onDenied,
  onSaved,
  actor,
  onPersonal,
  navigationGuard,
}: {
  accessRevision: number;
  isOwner: boolean;
  server: CoreServer;
  team: string;
  onDenied: () => void;
  onSaved: () => Promise<void>;
  actor: string;
  onPersonal: () => void;
  navigationGuard: NavigationGuard;
}) {
  const [data, setData] = usePageValue<RosterReply | null>("roster", null);
  const [ownPlayer, setOwnPlayer] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [retiring, setRetiring] = useState<RosterPlayer | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [profileId, setProfileId] = useState("");
  const profile = data?.players.find(player => player.id === profileId);
  const [linkReceipt, setLinkReceipt] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (profile && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [profile]);
  const writing = useRef(false);
  const duplicate = !!draft && !!data && rosterDuplicate(draft, data.players.filter((p) => p.id !== draft.id));
  const original = data?.players.find(player => player.id === draft?.id);
  const changed = !!draft && (draft.first !== (original?.first_name ?? "") ||
    draft.last !== (original?.last_name ?? "") || draft.number !== (original?.number ?? "") ||
    draft.photo !== (original?.photo ?? null));
  useUnsavedGuard(navigationGuard, changed, true);

  const fail = (problem: unknown) => {
    if (
      problem instanceof ServerError &&
      ["401", "403", "42501"].includes(problem.code)
    ) {
      setData(null);
      setDraft(null);
      setRetiring(null);
      onDenied();
      return;
    }
    setError(entryError(problem));
  };
  const read = async () => {
    const result = await server.command<RosterReply>(team, "web_roster", {});
    if (typeof result?.can_edit !== "boolean" || !Array.isArray(result.players))
      throw Error("The roster could not be read. Try again.");
    setData(result);
    if (!result.can_edit) {
      setDraft(null);
      setRetiring(null);
    }
    return result;
  };
  const reload = async () => {
    setBusy("Loading roster…");
    setError("");
    try {
      await read();
    } catch (problem) {
      fail(problem);
    } finally {
      setBusy("");
    }
  };
  useEffect(() => {
    let current = true;
    void reload();
    void server.rows<{player_id: string}>("team_player_accounts","player_id",{team_id:team,user_id:actor},"user_id")
      .then(rows=>{if(current)setOwnPlayer(rows[0]?.player_id??"");}).catch(()=>{if(current)setOwnPlayer("");});
    return ()=>{current=false;};
  }, [team, server, actor, accessRevision]);

  const edit = (player?: RosterPlayer) => {
    setDiscarding(false);
    setError("");
    setMessage("");
    setDraft({
      id: player?.id ?? id(),
      version: player?.version ?? null,
      first: player?.first_name ?? "",
      last: player?.last_name ?? "",
      number: player?.number ?? "",
      photo: player?.photo ?? null,
    });
  };
  const save = async () => {
    if (!draft || !data?.can_edit || busy || writing.current) return;
    const first = draft.first.trim(),
      last = draft.last.trim(),
      number = draft.number.trim();
    if (!first || !last || !/^[0-9]{1,10}$/.test(number)) {
      setError("Enter a first name, last name and jersey number.");
      return;
    }
    writing.current = true;
    setBusy("Saving player…");
    setError("");
    setMessage("");
    try {
      const access = await server.access(team);
      try {
        const saved = await server.command<string>(
          team,
          "web_save_roster_player",
          {
            p_roster_id: draft.id,
            p_expected_version: draft.version,
            p_expected_access_revision: access.access_revision,
            p_first_name: first,
            p_last_name: last,
            p_jersey_number: number,
            p_photo: draft.photo,
          },
        );
        if (saved !== draft.id) throw new ServerError("response", true);
      } catch (problem) {
        if (!(problem instanceof ServerError && problem.uncertain))
          throw problem;
        const result = await read();
        if (
          !result.players.some(
            (p) =>
              p.id === draft.id &&
              p.version === (draft.version ?? 0) + 1 &&
              p.first_name === first &&
              p.last_name === last &&
              p.number === number &&
              p.photo === draft.photo,
          )
        )
          throw Error(
            "We could not confirm the save. Check the roster before trying again.",
          );
      }
      setDraft(null);
      setMessage(`${first} ${last} saved.`);
      await Promise.all([read(), onSaved()]);
    } catch (problem) {
      fail(problem);
    } finally {
      writing.current = false;
      setBusy("");
    }
  };

  async function retirePlayer() {
    if (!retiring || !data?.can_edit || writing.current || busy) return;
    writing.current = true;
    setBusy("Retiring player…");
    setError("");
    setMessage("");
    try {
      const access = await server.access(team);
      try {
        await server.command(team, "team_archive_roster", {
          p_roster_id: retiring.id, p_expected_version: retiring.version,
          p_expected_access_revision: access.access_revision,
        });
      } catch (problem) {
        if (!(problem instanceof ServerError && problem.uncertain)) throw problem;
        setRetiring(null);
        const result = await read();
        if (!result.can_edit || result.players.some((player) => player.id === retiring.id))
          throw Error("Retirement could not be confirmed. Refresh the roster before trying again.");
      }
      setRetiring(null);
      setDraft(null);
      setMessage(`${retiring.display_name} retired from the current roster. Past records are preserved.`);
      await Promise.all([read(), onSaved()]);
    } catch (problem) {
      fail(problem);
    } finally {
      writing.current = false;
      setBusy("");
    }
  }
  const editor = draft && data?.can_edit && (
        <form
          className="create-form roster-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h3>{draft.version === null ? "Add player" : "Edit player"}</h3>
          {!!draft.version &&
            data.players.some(
              (p) => p.id === draft.id && p.first_name === null,
            ) && (
              <p>
                Saved name:{" "}
                {data.players.find((p) => p.id === draft.id)?.display_name}
              </p>
            )}
          <fieldset disabled={!!busy} className="entry-fields">
            <div className="field-grid">
              <label className="field">
                First name
                <input
                  required
                  maxLength={49}
                  value={draft.first}
                  onChange={(event) =>
                    setDraft({ ...draft, first: event.target.value })
                  }
                />
              </label>
              <label className="field">
                Last name
                <input
                  required
                  maxLength={50}
                  value={draft.last}
                  onChange={(event) =>
                    setDraft({ ...draft, last: event.target.value })
                  }
                />
              </label>
              <label className="field">
                Jersey number
                <input
                  required
                  inputMode="numeric"
                  pattern="[0-9]{1,10}"
                  maxLength={10}
                  value={draft.number}
                  onChange={(event) =>
                    setDraft({ ...draft, number: event.target.value })
                  }
                />
              </label>
            </div>
            <label className="field">
              Profile photo (optional)
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  setBusy("Preparing photo…");
                  setError("");
                  try {
                    setDraft({ ...draft, photo: await preparePhoto(file) });
                  } catch (problem) {
                    fail(problem);
                  } finally {
                    setBusy("");
                  }
                }}
              />
            </label>
            {draft.photo && (
              <div className="actions roster-photo-preview">
                <img
                  className="roster-avatar"
                  src={`data:image/jpeg;base64,${draft.photo}`}
                  alt="Selected profile photo"
                />
                <button
                  type="button"
                  onClick={() => setDraft({ ...draft, photo: null })}
                >
                  Remove photo
                </button>
              </div>
            )}
            {duplicate && <Notice>A player already has this name or jersey number. Check the roster before saving.</Notice>}
            <div className="actions">
              <button type="submit" className="primary">
                {busy === "Saving player…" ? busy : duplicate ? "Save player anyway" : "Save player"}
              </button>
              <button type="button" onClick={() => {
                if (changed) setDiscarding(true);
                else { setDraft(null); setError(""); }
              }}>Cancel</button>
              {discarding && changed && <ActionDialog icon="↶" title="Discard unsaved roster edits?" body={`Changes to ${[draft.first, draft.last].filter(Boolean).join(" ") || "this player"} will be lost.`} onClose={() => setDiscarding(false)}>
                <div className="actions">
                  <DialogBack>Keep editing</DialogBack>
                  <button type="button" className="primary" onClick={() => { setDiscarding(false); setDraft(null); setError(""); }}>Discard changes</button>
                </div>
              </ActionDialog>}
              {draft.version !== null && <button type="button" className="quiet-action" onClick={() => {
                const player = data.players.find(player => player.id === draft.id);
                if (player) { setRetiring(player); setError(""); setMessage(""); }
              }}>Remove from current roster</button>}
            </div>
          </fieldset>
        </form>
      );
  return (
    <section aria-labelledby="team-roster-heading">
      <div className="section-heading">
        <h2 id="team-roster-heading">Roster</h2>
        {data?.can_edit && (
          <button
            type="button"
            className="primary"
            disabled={!!busy || !!draft || !!retiring}
            onClick={() => edit()}
          >
            Add player
          </button>
        )}
      </div>
      {error && (
        <Notice error>
          {error}
          <button type="button" disabled={!!busy} onClick={() => void reload()}>
            Refresh roster
          </button>
        </Notice>
      )}
      {!data && !error && <PageSkeleton label="Loading roster" />}
      {busy !== "Loading roster…" && (busy || message) && (
        <p role="status" className={busy ? "muted" : "receipt"}>
          {busy || message}
        </p>
      )}
      {retiring && data?.can_edit && <ActionDialog title={`Remove ${retiring.display_name} from the current roster?`}
        body="The player will leave the current roster. Saved games and practices keep their original player records."
        onClose={() => { if (!busy) setRetiring(null); }}>
        {error && <Notice error>{error}</Notice>}
        <div className="actions">
          <button type="button" className="primary" disabled={!!busy} onClick={() => void retirePlayer()}>Remove from current roster</button>
          <DialogBack disabled={!!busy}>Cancel</DialogBack>
        </div>
      </ActionDialog>}
      {draft?.version === null && editor}
      {data &&
        (data.players.length === 0 ? (
          <Empty title="No players yet">
            {data.can_edit
              ? "Use Add player to start the roster."
              : "Players will appear here when a coach adds them."}
          </Empty>
        ) : (
          <ul className="ledger-rows roster-list">
            {data.players.map((player) => (
              <li className="roster-row" key={player.id}>
                <button type="button" className="roster-profile-link" aria-label={`Open profile for ${player.display_name}`} onClick={() => setProfileId(player.id)}>
                <span className="roster-number">#{player.number}</span>
                {player.photo ? (
                  <img
                    className="roster-avatar"
                    src={`data:image/jpeg;base64,${player.photo}`}
                    alt=""
                    loading="lazy"
                  />
                ) : (
                  <span className="roster-avatar" aria-hidden="true">
                    {player.display_name.trim()[0]?.toUpperCase()}
                  </span>
                )}
                <strong>{player.display_name}</strong>
                <span aria-hidden="true">›</span>
                </button>
                {player.id===ownPlayer && <button type="button" onClick={onPersonal}>My stats</button>}
                {data.can_edit && (
                  <div className="actions"><button
                    type="button"
                    aria-label={`Edit ${player.display_name}`}
                    disabled={!!busy || !!draft || !!retiring}
                    onClick={() => edit(player)}
                  >
                    Edit
                  </button></div>
                )}
                {draft?.id === player.id && draft.version !== null && editor}
              </li>
            ))}
          </ul>
        ))}
      {profile && <dialog ref={dialog} className="roster-profile-dialog" aria-labelledby="roster-profile-name" onClose={() => { setProfileId(""); setLinkReceipt(""); }}>
        <h2 id="roster-profile-name">{profile.display_name}</h2>
        <dl><dt>Jersey number</dt><dd>#{profile.number}</dd>
          <dt>Account</dt><dd>{profile.account_linked === undefined ? "Status unavailable" : profile.account_linked ? "Linked" : "Not linked"}</dd></dl>
        {isOwner && linkReceipt && <p role="status">{linkReceipt}</p>}
        {isOwner && profile.account_linked === false && !linkReceipt && <AccountLink key={profile.id} server={server} team={team}
          player={profile} onDenied={onDenied} onLinked={email => {
            setLinkReceipt("Account linked · " + email);
            setData(current => current && {...current, players: current.players.map(p => p.id === profile.id ? {...p, account_linked:true} : p)});
            void onSaved();
          }} />}
        <button type="button" onClick={() => dialog.current?.close()}>Done</button>
      </dialog>}
    </section>
  );
}
