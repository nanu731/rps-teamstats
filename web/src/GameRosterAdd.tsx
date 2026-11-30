import { useState } from "react";
import { entryError } from "./domain.ts";
import type { CoreServer, Game } from "./server.ts";

export function GameRosterAdd({server, game, onChange}: {
  server: CoreServer; game: Game; onChange: (game: Game) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const waiting = game.game_roster?.filter(player => !player.available) ?? [];
  async function add(id: string) {
    setBusy(true);
    try {
      const updated = await server.command<Game>(game.team_id, "web_add_game_player", {p_game_id: game.id, p_player_id: id});
      if (updated.id !== game.id || updated.team_id !== game.team_id || !updated.game_roster?.some(p => p.id === id && p.available))
        throw Error("Reopen the game to check its players.");
      onChange(updated);
      setMessage("Player added to this game.");
    } catch (e) { setMessage(entryError(e)); }
    finally { setBusy(false); }
  }
  return <>
    {waiting.length > 0 && <details><summary>Add a player who entered the game</summary>
      {waiting.map(p => <button type="button" key={p.id} disabled={busy} onClick={() => void add(p.id)}>Add #{p.number} {p.name}</button>)}
    </details>}
    {message && <p role="status">{message}</p>}
  </>;
}
