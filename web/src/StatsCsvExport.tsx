import { rosterLabels } from "./domain.ts";
import { useEffect, useRef, useState } from "react";
import type { Player } from "./domain.ts";
import { entryError } from "./domain.ts";
import { CoreServer, ServerError } from "./server.ts";
import { statsCsv, type StatsExport } from "./stats-csv.ts";
import { download, Notice } from "./ui.tsx";

export function StatsCsvExport({ server, team, scope, roster, player, onDenied }: {
  server: CoreServer; team: string; scope: string; roster: Player[]; player?: string; onDenied: () => void;
}) {
  const [allowed, setAllowed] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [selectedPlayer, choosePlayer] = useState("");
  const [retry, checkAgain] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    const token = ++generation.current;
    setAllowed(false); setBusy(false); setError("");
    server.command<{ allowed: boolean }>(team, "web_stats_export_access", {}).then(access => {
      if (token === generation.current) setAllowed(access.allowed === true);
    }).catch(e => {
      if (token !== generation.current) return;
      if (e instanceof ServerError && ["401", "403", "42501", "account_changed"].includes(e.code)) onDenied();
      else setError(entryError(e));
    });
    return () => { generation.current++; };
  }, [server, team, scope, player, retry]);
  async function exportCsv() {
    if (busy) return;
    const token = generation.current, epoch = server.epoch;
    setBusy(true); setError("");
    try {
      if (scope !== "all" && !/^(game|season):.+$/.test(scope)) throw Error("Choose a game or season before exporting.");
      const chosen = player || selectedPlayer || null;
      const result = await server.command<StatsExport>(team, "web_stats_export", {
        p_game_id: scope.startsWith("game:") ? scope.slice(5) : null,
        p_season_id: scope.startsWith("season:") ? scope.slice(7) : null,
        p_player_id: chosen,
      });
      if (token !== generation.current || epoch !== server.epoch) return;
      if (result.player_id !== chosen) throw Error("The export did not match the selected player. Try again.");
      const csv = statsCsv({...result, roster:rosterLabels(result.roster, roster)}, scope);
      download("teamstats-" + (chosen ? "player-" : "") + (scope.startsWith("game:") ? "game" : scope.startsWith("season:") ? "season" : "all-games") + ".csv", csv, "text/csv;charset=utf-8");
    } catch (e) {
      if (token !== generation.current || epoch !== server.epoch) return;
      if (e instanceof ServerError && ["401", "403", "account_changed"].includes(e.code)) onDenied();
      else if (e instanceof ServerError && e.code === "42501") {
        setAllowed(false); setError("CSV export is available only to the team owner and active coaches. Your access may have changed.");
      } else setError(entryError(e));
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  return <>
    {allowed && <div className="actions">
      {!player && <label className="field">Export player
        <select value={selectedPlayer} disabled={busy} onChange={e => choosePlayer(e.target.value)}>
          <option value="">All players</option>
          {roster.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>}
      <button type="button" disabled={busy} onClick={() => void exportCsv()}>{busy ? "Preparing CSV…" : "Download stats (CSV)"}</button>
    </div>}
    {error && <Notice error>{error} <button type="button" onClick={() => checkAgain(n => n + 1)}>Check export access</button></Notice>}
    {allowed && <p className="muted">Exports include game rows and labeled totals. Blank values are unavailable. Keep downloaded team records private.</p>}
  </>;
}
