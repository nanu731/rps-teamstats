import { confirmAction } from "./Dialog.tsx";
import { usePageValue, PageSkeleton } from "./PageMemory.tsx";
import { StatsCsvExport } from "./StatsCsvExport.tsx";
import { GameFinishReport } from "./GameFinishReport.tsx";
import { gameFinishInput } from "./game-finish.ts";
import { readPreference, rememberPreference, teamLink } from "./team-tools.ts";
import { boxFigures } from "./box-score.ts";
import { BoxScoreHeading, GameBoxScore } from "./GameBoxScore.tsx";
import { useEffect, useRef, useState } from "react";
import type { Player, Capture } from "./domain.ts";
import { BOX_FIELDS, POS_FIELDS, entryError, id } from "./domain.ts";
import { CoreServer, ServerError } from "./server.ts";
import type { Access, Game } from "./server.ts";
import {
  summarizeResults,
  selectedCharts,
  finishedStatResults, publishedBoxRows,
  summarizeEvents,
} from "./results.ts";
import type { Results as ResultData, Subtotal } from "./results.ts";
import { CourtDiagram } from "./Capture.tsx";
import { CopyTeamLink, Empty, Notice, Scroller, Tabs } from "./ui.tsx";
type Season = { id: string; name: string };
type Assignment = { game_id: string; season_id: string };
type SetupAttempt = { name: string; args: Record<string, unknown> };
export function Results({
  server,
  team,
  access,
  roster,
  games,
  initialGame,
  initialPersonal,
  onOpenGameCharts,
  onDenied,
}: {
  server: CoreServer;
  team: string;
  access: Access;
  roster: Player[];
  games: Game[];
  initialGame?: string;
  initialPersonal?: boolean;
  onOpenGameCharts?: (game: Game) => void;
  onDenied: () => void;
}) {
  const prefs = `teamstats-results:${server.namespace}:${team}:${access.user_id}`;
  const [comparisonID, setComparisonID] = useState("");
  const [comparison, setComparison] = useState<ResultData | null>(null);
  const [comparisonNotice, setComparisonNotice] = useState("");
  const [ownPlayer, setOwnPlayer] = usePageValue("results-linked-player", ""),
    [seasons, setSeasons] = usePageValue<Season[]>("results-seasons", []),
    [preferredScope, setScope] = useState(initialGame ? "Game" : readPreference(prefs+":scope") === "Season" ? "Season" : "Game"),
    [setupLoaded, setSetupLoaded] = usePageValue("results-setup", false),
    [seasonID, setSeasonID] = usePageValue("results-season", readPreference(prefs + ":season")),
    [gameID, setGameID] = usePageValue("results-game", games.find(game => game.id === (initialGame || readPreference(prefs + ":game")))?.id ?? "", initialGame),
    [selectedPlayer, setPlayer] = useState(() => {
      const saved = readPreference(prefs + ":player");
      return roster.find(player => player.id === saved)?.id ?? "";
    }),
    [personal, setPersonal] = usePageValue("results-personal", !!initialPersonal),
    [side, setSide] = useState<"ours" | "opponent">("ours"),
    [choices, setChoices] = useState<Record<string, string>>({}),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const myStats = personal && !!ownPlayer;
  const player = myStats ? ownPlayer : selectedPlayer;
  const scope = setupLoaded && !seasons.length ? "Game" :
    !games.length && seasons.length ? "Season" : preferredScope;
  const [data, setData] = usePageValue<ResultData | null>("game-results", null, scope + ":" + (scope === "Game" ? gameID : seasonID));
  const gamesByDate = [...games].sort((a, b) => b.date.localeCompare(a.date));
  const generation = useRef(0),
    active = useRef(true);
  const fail = (e: unknown) => {
    if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code)) {
      setData(null);
      onDenied();
    }
    setError(entryError(e));
  };
  const loadSetup = async () => {
    const epoch = server.epoch;
    try {
      await server.access(team);
      const [s, links, charts] = await Promise.all([
        server.rows<Season>("web_seasons", "id,name", { team_id: team }),
        server.rows<{ player_id: string }>(
          "team_player_accounts",
          "player_id",
          { team_id: team, user_id: access.user_id },
          "user_id",
        ),
        games.length
          ? server.rows<{
              game_id: string;
              accepted_snapshot_id: string | null;
            }>("web_sessions", "game_id,accepted_snapshot_id", {
              team_id: team,
              kind: "game",
            })
          : [],
      ]);
      if (!active.current || epoch !== server.epoch) return false;
      const publishedCharts = new Set(
        charts
          .filter((chart) => chart.accepted_snapshot_id)
          .map((chart) => chart.game_id),
      );
      const latest = gamesByDate.find(
        (game) =>
          game.publication_generation > 0 || publishedCharts.has(game.id),
      );
      setGameID(current => games.some(game => game.id === current) ? current : latest?.id ?? gamesByDate[0]?.id ?? "");
      const savedSeason = readPreference(prefs + ":season");
      setSeasonID(current => s.find(season => season.id === current)?.id ??
        s.find(season => season.id === savedSeason)?.id ?? (s.length === 1 ? s[0].id : ""));
      setSetupLoaded(true);
      setSeasons(s);
      setOwnPlayer(links[0]?.player_id ?? "");
      return true;
    } catch (e) {
      if (active.current && epoch === server.epoch) {
        setOwnPlayer("");
        setPersonal(false);
        fail(e);
      }
      return false;
    }
  };
  const load = async () => {
    const n = ++generation.current;
    setError("");
    const selected = scope === "Game" ? gameID : seasonID;
    if (!selected) {
      setBusy(false);
      return;
    }
    setBusy(true);
    try {
      const result = await server.command<ResultData>(team, "web_results", {
        p_game_id: scope === "Game" ? gameID : null,
        p_season_id: scope === "Season" ? seasonID : null,
      });
      if (n !== generation.current || !active.current) return;
      if (
        !Array.isArray(result?.games) ||
        !Array.isArray(result.versions) ||
        !Array.isArray(result.charts) ||
        result.games.some((g) => !games.some((known) => known.id === g.id)) ||
        (scope === "Game" && result.games.some((g) => g.id !== gameID))
      )
        throw Error(
          "These results could not be matched to your team. Reload before using them.",
        );
      summarizeResults(result);
      setData(finishedStatResults(result));
    } catch (e) {
      if (n === generation.current && active.current) fail(e);
    } finally {
      if (n === generation.current && active.current) setBusy(false);
    }
  };
  useEffect(() => {
    active.current = true;
    void loadSetup();
    return () => {
      active.current = false;
      generation.current++;
    };
  }, [team]);
  useEffect(() => {
    void load();
    const focus = () => { void loadSetup(); void load(); };
    window.addEventListener("focus", focus);
    return () => {
      generation.current++;
      window.removeEventListener("focus", focus);
    };
  }, [team, scope, gameID, seasonID]);
  useEffect(() => {
    let current = true;
    setComparison(null);
    setComparisonNotice("");
    const selected = games.find(g=>g.id===gameID);
    if (myStats && scope==="Game" && selected && games.some(g=>g.id===comparisonID && g.date<selected.date)) {
      setComparisonNotice("Loading earlier published results…");
      server.command<ResultData>(team,"web_results",{p_game_id:comparisonID,p_season_id:null})
        .then(result=>{
          if(!current) return;
          if(result.games.length!==1 || result.games[0].id!==comparisonID)
            throw Error("The earlier game could not be verified.");
          summarizeResults(result,player);
          setComparison(finishedStatResults(result));setComparisonNotice("");
        }).catch(reason=>{if(current){setComparisonNotice(entryError(reason)); if(reason instanceof ServerError && ["401","403","42501"].includes(reason.code)) onDenied();}});
    }
    return ()=>{current=false;};
  }, [team, player, myStats, scope, gameID, comparisonID]);
  let totals: ReturnType<typeof summarizeResults> | null = null,
    box: ReturnType<typeof publishedBoxRows> | null = null,
    calculationError = "";
  try {
    if (data) {
      totals = summarizeResults(data, player || undefined);
      box = publishedBoxRows(data, roster, player || undefined);
    }
  } catch (e) {
    calculationError = entryError(e);
  }
  const hasBoxScores = data?.versions.some(
    (v) => v.dataset_type === "box_scores",
  );
  const hasPaintTouches = data?.versions.some(
    (v) => v.dataset_type === "player_paint_touches",
  );
  const hasPossessions = !myStats && data?.versions.some(
    (v) =>
      v.dataset_type === "our_possessions" ||
      v.dataset_type === "opponent_possessions",
  );
  const charts = data ? selectedCharts(data, choices) : null;
  const events =
    charts?.charts.flatMap((chart) =>
      chart.events
        .filter(
          (e) =>
            e.team === side &&
            (side === "opponent" || !player || e.playerID?.toLowerCase() === player.toLowerCase()),
        )
        .map((event) => ({ ...event, id: chart.game_id + ":" + event.id })),
    ) ?? [];
  let eventGroups: ReturnType<typeof summarizeEvents> = [];
  try {
    eventGroups = summarizeEvents(events);
  } catch (e) {
    calculationError = entryError(e);
  }
  const attempts = events.filter((e) => e.kind !== "event");
  const chartPlayerName = player && side === "ours" ? box?.rows.find(row => row.id.toLowerCase() === player.toLowerCase())?.name
    ?? roster.find(row => row.id.toLowerCase() === player.toLowerCase())?.name : undefined;
  const courtShots = attempts.filter(e => e.kind === "shot");
  const display = (s: Subtotal) =>
    s.value === null ? "Not entered" : String(s.value);
  const missing = (s: Subtotal) =>
    `${s.missingGames} of ${data?.games.length ?? 0} games missing this stat; ${s.missing} unentered inputs`;
  const row = (key: string, label: string) =>
    totals && (
      <tr key={key}>
        <th scope="row">{label}</th>
        <td>{display(totals.fields[key])}</td>
        <td>
          {totals.fields[key].missing
            ? "Entered-data subtotal"
            : "Published total"}
          <small>{missing(totals.fields[key])}</small>
        </td>
      </tr>
    );
  const selectedGame = games.find(g => g.id === gameID);
  const earlierGames = selectedGame ? gamesByDate.filter(g=>g.date<selectedGame.date) : [];
  const compareEarlier = myStats && scope === "Game" && earlierGames.length > 0;
  const noPersonalRows = myStats && data && (data.versions.length > 0 || data.charts.length > 0) &&
    !data.versions.some((version) => version.records.some((row) => row.playerID?.toLowerCase() === ownPlayer.toLowerCase())) &&
    !data.charts.some((chart) => chart.events.some((event) => event.playerID?.toLowerCase() === ownPlayer.toLowerCase()));
  const compareRows = comparison && myStats ? publishedBoxRows(comparison,roster,player).rows : [];
  const nowFigures = box?.rows.length ? boxFigures(box.rows.flatMap(r => r.lines)) : undefined;
  const earlierFigures = compareRows.length ? boxFigures(compareRows.flatMap(r => r.lines)) : null;
  const printScorebook = async () => {
    const epoch = server.epoch;
    const table = document.querySelector("#published-box-score table")?.cloneNode(true);
    if (!table || busy || error) return;
    try {
      await server.access(team);
      if (epoch !== server.epoch || !active.current) return;
      const print = document.createElement("section");
      print.id = "teamstats-scorebook-print";
      const heading = document.createElement("h1");
      heading.textContent = scope === "Game" && selectedGame ? `Published scorebook · ${selectedGame.date} · ${selectedGame.opponent}` :
        "Published scorebook · " + (seasons.find((s) => s.id === seasonID)?.name ?? "Selected season");
      print.append(heading, table);
      document.body.append(print);
      try { window.print(); } finally { print.remove(); }
    } catch (e) { if (active.current && epoch === server.epoch) fail(e); }
  };
  return (
    <section className="published-results">
      <div className="section-heading">
        <h2>{myStats ? "My stats" : "Game results"}</h2>
        {ownPlayer && <button type="button" className={myStats ? undefined : "primary"} onClick={() => {setPersonal(!myStats); setSide("ours"); setPlayer("");}}>
          {myStats ? "Back to team results" : "My stats"}
        </button>}

      </div>
      {!error && data && nowFigures && (
        <BoxScoreHeading points={nowFigures.PTS} player={!!player} matchup={scope === "Game" ? data.games[0] : undefined} />
      )}
      {setupLoaded && !error && !ownPlayer && !access.is_owner && !access.can_propose_stats && (
        <details>
          <summary>Looking for My stats?</summary>
          <p>
            Ask the team owner privately to link your account to your roster
            entry. Share the email you use to sign in and your jersey number.
            You can still choose your name under Player when results
            are available.
          </p>
        </details>
      )}
      {games.length > 0 && seasons.length > 0 && (
        <Tabs
          items={["Game", "Season"]}
          value={scope}
          onChange={(v)=>{setScope(v);rememberPreference(prefs+":scope",v);}}
          label="Results scope"
        />
      )}
      <div className="field-grid">
        {scope === "Game" && games.length > 0 && (
          <label className="field">
            Game
            <select value={gameID} onChange={(e) => {setGameID(e.target.value);setComparisonID("");rememberPreference(prefs+":game",e.target.value);}}>
              <option value="">Choose a game</option>
              {gamesByDate.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.opponent} · {g.date}
                </option>
              ))}
            </select>
          </label>
        )}
        {scope === "Season" && seasons.length > 0 && (
          <label className="field">
            Season
            <select
              value={seasonID}
              onChange={(e) => {setSeasonID(e.target.value);rememberPreference(prefs+":season",e.target.value);}}
            >
              <option value="">Choose a season</option>
              {seasons.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!myStats && data &&
          (data.versions.length > 0 || data.charts.length > 0) &&
          roster.length > 0 && (
            <>
              <label className="field">
                Player
                <select
                  value={player}
                  onChange={(e) => {setPlayer(e.target.value);rememberPreference(prefs+":player",e.target.value);}}
                >
                  <option value="">Our team — all players</option>
                  {roster.map((p) => (
                    <option key={p.id} value={p.id}>
                      #{p.number} {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
      </div>
      {compareEarlier && (
        <section aria-label="Personal game comparison">
          <label className="field">Compare with an earlier game
            <select value={comparisonID} onChange={e=>setComparisonID(e.target.value)}>
              <option value="">Choose an earlier game</option>
              {earlierGames.map(g=><option key={g.id} value={g.id}>{g.date} · {g.opponent}</option>)}
            </select>
          </label>
          {comparisonNotice && <p role="status">{comparisonNotice}</p>}
          {comparison && (!compareRows.length ? <p>No published personal stats for that game.</p> :
            <table><thead><tr><th>Statistic</th><th>This game</th><th>Earlier game</th></tr></thead>
              <tbody>{(["PTS","REB","AST","FG","3PT","FT"] as const).map(k=><tr key={k}><th scope="row">{k}</th><td>{nowFigures?.[k]??"Not entered"}</td><td>{earlierFigures?.[k]??"Not entered"}</td></tr>)}</tbody>
            </table>)}
        </section>
      )}
      {!error && (!!box?.rows.length || !!data?.charts.length) && (
        <div className="result-jumps">
          {!!box?.rows.length && <a href="#published-box-score">View box score</a>}
          {!!data?.charts.length && <a href="#published-shot-charts">View shot chart</a>}
        </div>
      )}
      {error && (
        <Notice error>
          {error}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void loadSetup();
              void load();
            }}
          >
            Retry results
          </button>
        </Notice>
      )}
      {calculationError && <Notice error>{calculationError}</Notice>}
      {!error && noPersonalRows && <Empty title="No personal stats published for this selection">
        Your roster link is active. Published team results do not contain an entry for your player here.
      </Empty>}
      {!data && !error && (busy || !setupLoaded) && (
        <PageSkeleton label="Loading game results" />
      )}
      {!busy && !error && setupLoaded && !games.length && !seasons.length && (
        <Empty title={myStats ? "No personal stats published yet" : "No published results yet"}>
          Game and season stats will appear here when shared with the team.
        </Empty>
      )}
      {data && !data.games.length ? (
        scope === "Season" ? (
          <Empty title="No games in this season yet">
            Games will appear here when the team owner adds them to the season.
          </Empty>
        ) : (
          <Empty title="No results for this game">
            Choose another game above.
          </Empty>
        )
      ) : data && !data.versions.length && !data.charts.length ? (
        <Empty title={myStats ? "No personal stats published yet" : "No results published yet"}>
          Stat sheets and shot charts will appear here once shared with the
          team.
        </Empty>
      ) : (
        totals &&
        data && (
          <>
            {scope === "Game" && !player && data.games[0]?.finish_report?.started && (
              <details><summary>{data.games[0].finish_report.status === "final" ? "Coach report and shooting comparison" : "Partial coach report"}</summary>
                <GameFinishReport {...gameFinishInput(data.games[0].finish_report, roster)} />
              </details>
            )}
            {scope === "Season" && <p>{data.games.length} {data.games.length === 1 ? "game" : "games"} included.</p>}
            {box && box.rows.length > 0 && (
              <>
                <div id="published-box-score"><GameBoxScore
                  rows={box.rows}
                  showHeading={false}
                  totals={nowFigures}
                  teamLabel={player ? "Player total" : "Team"}
                /></div>
                {!error && <div className="actions">
                  <StatsCsvExport server={server} team={team} roster={roster} player={player || undefined}
                    scope={scope === "Game" ? "game:" + gameID : "season:" + seasonID} onDenied={onDenied} />
                  <button type="button" onClick={() => void printScorebook()}>Print scorebook</button>
                </div>}
                <p className="muted">
                  {box.officialGames.length > 0 && (
                    <>
                      Official box scores for {box.officialGames.length} of{" "}
                      {data.games.length} games.{" "}
                    </>
                  )}
                  {box.chartGames.length > 0 && (
                    <>
                      Recorded shooting from published shot charts for{" "}
                      {box.chartGames.length} of {data.games.length} games.
                      Chart coverage may be incomplete.{" "}
                    </>
                  )}
                  {new Set([...box.officialGames, ...box.chartGames]).size <
                    data.games.length && (
                    <>Other games have no included box-score data.</>
                  )}
                </p>
              </>
            )}
            {!box?.rows.length && !noPersonalRows && <p>{myStats ? "No personal box score has been published for this selection." :
              "No box-score data for this selection."}</p>}
            {(hasBoxScores || hasPaintTouches) && (
              <details>
                <summary>Which stats are included?</summary>
                {hasBoxScores || hasPaintTouches ? (
                  <Scroller label="Published game and season totals">
                    <table>
                      <thead>
                        <tr>
                          <th>Statistic</th>
                          <th>Entered total</th>
                          <th>Coverage</th>
                        </tr>
                      </thead>
                      <tbody>
                        {hasBoxScores &&
                          BOX_FIELDS.map(([key, , label]) => row(key, label))}
                        {hasBoxScores && row("rebounds", "Total rebounds")}
                        {hasPaintTouches &&
                          row("paintTouches", "Player paint touches")}
                      </tbody>
                    </table>
                  </Scroller>
                ) : null}
                <h3>Shooting from box scores</h3>
                {hasBoxScores ? (
                  <>
                    <p>
                      Each percentage uses only records with both makes and
                      misses entered. It is not an average of player or game
                      percentages.
                    </p>
                    <Scroller label="Published shooting percentages">
                      <table>
                        <thead>
                          <tr>
                            <th>Shot</th>
                            <th>Makes / attempts</th>
                            <th>Percentage</th>
                            <th>Coverage</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(totals.shooting).map(([type, s]) => (
                            <tr key={type}>
                              <th>
                                {type === "twos"
                                  ? "Twos"
                                  : type === "threes"
                                    ? "Threes"
                                    : "Free throws"}
                              </th>
                              <td>
                                {!s.hasEntries
                                  ? "Not entered"
                                  : `${s.makes} / ${s.attempts}`}
                              </td>
                              <td>
                                {s.percentage === null
                                  ? "Unavailable"
                                  : s.percentage.toFixed(1) + "%"}
                              </td>
                              <td>
                                {s.missing
                                  ? `Entered-data percentage · ${s.missing} incomplete or missing records`
                                  : "Published records"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </Scroller>
                  </>
                ) : null}
              </details>
            )}
            {hasPossessions && <h3>Possession sheets</h3>}
            {hasPossessions ? (
              <>
                <p>
                  Each team’s entered records are independent. These counts do
                  not establish complete game coverage or chronological
                  alignment between teams.
                </p>
                {(["ours", "opponent"] as const).map((team) => {
                  const p = totals.possessions[team];
                  if (p.missingGames === data.games.length)
                    return (
                      <p key={team}>
                        No {team === "ours" ? "team" : "opponent"} possession
                        sheets published yet.
                      </p>
                    );
                  return (
                    <section key={team}>
                      <h4>
                        {team === "ours" ? "Our team" : "Opponent"} ·{" "}
                        {p.records} published possession records
                      </h4>
                      <p>
                        {p.missingGames} games have no published sheet.
                        Turnovers: {p.turnovers.yes} Yes · {p.turnovers.no} No ·{" "}
                        {p.turnovers.unanswered} Not answered.
                      </p>
                      <p>
                        Real Possessions:{" "}
                        <strong>{display(p.realPossessions)}</strong> ·{" "}
                        {p.realPossessions.missing
                          ? "Entered-data subtotal"
                          : "Published entered-data calculation"}
                        . {missing(p.realPossessions)}. Formula: possession
                        records − Yes turnovers + offensive rebounds; only games
                        with all required inputs contribute.
                      </p>
                      <Scroller
                        label={`${team === "ours" ? "Our team" : "Opponent"} possession totals`}
                      >
                        <table>
                          <thead>
                            <tr>
                              <th>Statistic</th>
                              <th>Entered-data subtotal</th>
                              <th>Missing inputs</th>
                            </tr>
                          </thead>
                          <tbody>
                            {Object.entries(p.fields).map(([key, s]) => (
                              <tr key={key}>
                                <th>
                                  {POS_FIELDS.find(
                                    ([field]) => field === key,
                                  )?.[2] ?? "Statistic"}
                                </th>
                                <td>{display(s)}</td>
                                <td>{missing(s)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </Scroller>
                    </section>
                  );
                })}
              </>
            ) : null}
            <h3 id="published-shot-charts" tabIndex={-1}>Shot charts</h3>
      {!myStats && scope === "Game" && data?.charts.length && onOpenGameCharts ? (
        <button
          type="button"
          onClick={() => {
            const selected = games.find((g) => g.id === gameID);
            if (selected) onOpenGameCharts(selected);
          }}
        >
          Browse game chart history
        </button>
      ) : null}

            {data.charts.length ? (
              <>
                {charts &&
                  (charts.missing.length > 0 ||
                    charts.ambiguous.length > 0) && (
                    <Notice>
                      {charts.missing.length} games have no included published
                      chart. {charts.ambiguous.length} games need an explicit
                      chart choice and are excluded until selected.
                    </Notice>
                  )}
                {data.games
                  .filter(
                    (g) =>
                      data.charts.filter((c) => c.game_id === g.id).length > 1,
                  )
                  .map((g) => (
                    <label className="field" key={g.id}>
                      Shot chart for {g.opponent}
                      <select
                        value={choices[g.id] ?? ""}
                        onChange={(e) =>
                          setChoices({ ...choices, [g.id]: e.target.value })
                        }
                      >
                        <option value="">Choose one published chart</option>
                        {data.charts
                          .filter((c) => c.game_id === g.id)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.title}
                            </option>
                          ))}
                      </select>
                    </label>
                  ))}
                {charts?.charts.length ? (
                  <>
                    {!myStats && <div className="segmented">
                      <button
                        type="button"
                        aria-pressed={side === "ours"}
                        onClick={() => setSide("ours")}
                      >
                        Our team
                      </button>
                      <button
                        type="button"
                        aria-pressed={side === "opponent"}
                        onClick={() => setSide("opponent")}
                      >
                        Opponent
                      </button>
                    </div>}
                    {courtShots.length ? (
                      <figure className="published-court">
                        <figcaption>
                          <strong>{chartPlayerName && <>{chartPlayerName} · </>}{courtShots.filter(shot => shot.made).length} of {courtShots.length} field goals made</strong>
                          <span><b aria-hidden="true">●</b> Make · <b aria-hidden="true">×</b> Miss</span>
                        </figcaption>
                        <CourtDiagram events={events as Capture[]} team={side} />
                      </figure>
                    ) : (
                      <p>No court shots recorded for this selection.</p>
                    )}
                    <details>
                      <summary>Which shots count?</summary>
                      <p>Each mark is a recorded two- or three-point attempt. Free throws have no court location.</p>
                    </details>
                    {!!attempts.length && <details>
                      <summary>Read recorded shots ({attempts.length})</summary>
                      <ol>{[...attempts].sort((a,b)=>(a.at ?? "").localeCompare(b.at ?? "")).map(e=><li key={e.id}>
                        {e.kind==="freeThrow" ? "Free throw" : `${e.value}-point shot`} · {e.made ? "Made" : "Missed"} · {
                          e.team==="opponent" ? "Opponent" : roster.find(p=>p.id.toLowerCase()===e.playerID?.toLowerCase())?.name ?? "Recorded player"
                        } · {e.period}{e.clock != null && `, ${e.clock} seconds remaining`}
                      </li>)}</ol>
                    </details>}
                    <h4>Other recorded game stats</h4>
                    <p>
                      Only selected published charts are included. Rules and
                      versions stay separate; event times and game-clock
                      readings are not summed.
                    </p>
                    {!eventGroups.length && (
                      <p>No other events recorded in these selected charts.</p>
                    )}
                    {eventGroups.map((group) => (
                      <details
                        key={group.template.id + ":" + group.template.version}
                      >
                        <summary>
                          {group.template.name} · rule {group.template.version}{" "}
                          · {group.events.length} observations
                        </summary>
                        <p>{group.template.definition}</p>
                        {group.total && (
                          <p>
                            {group.template.kind === "count"
                              ? `${group.total.made} entered count`
                              : `${group.total.made} makes / ${group.total.attempts} paired attempts${group.total.attempts ? ` · ${((100 * group.total.made) / group.total.attempts).toFixed(1)}%` : " · Percentage unavailable"}`}{" "}
                            · {group.total.missing} incomplete observations.
                            Entered-data subtotal; coverage may be incomplete.
                          </p>
                        )}
                        <ol>
                          {group.events.map((event) => (
                            <li key={event.id}>
                              {event.playerID
                                ? (roster.find((p) => p.id.toLowerCase() === event.playerID?.toLowerCase())
                                    ?.name ?? "Player not in current roster")
                                : "Team"}{" "}
                              · {event.period}{event.clock != null && `, ${event.clock} seconds remaining`}.
                              {Object.entries(event.values ?? {}).map(
                                ([key, value]) => (
                                  <span key={key}>
                                    {" "}
                                    {key === "count" &&
                                    group.template.kind === "timed"
                                      ? "Event time (seconds)"
                                      : key === "made"
                                        ? "Makes"
                                        : key === "attempts"
                                          ? "Attempts"
                                          : "Count"}
                                    : {value === "" ? "Not entered" : value}.
                                  </span>
                                ),
                              )}
                              {event.note && <p>{event.note}</p>}
                            </li>
                          ))}
                        </ol>
                      </details>
                    ))}
                    {attempts.length > 0 && (
                      <p>
                        {(["shot", "freeThrow"] as const).map((kind) => {
                          const recorded = attempts.filter(
                            (event) => event.kind === kind,
                          );
                          return recorded.length > 0 ? (
                            <span key={kind}>
                              {kind === "shot" ? "Court" : "Free throws"}:{" "}
                              {recorded.filter((event) => event.made).length} of{" "}
                              {recorded.length} made.{" "}
                            </span>
                          ) : null;
                        })}
                        Coverage may be incomplete.
                      </p>
                    )}
                  </>
                ) : (
                  <p>Choose a published chart above to see its results.</p>
                )}
              </>
            ) : (
              <p>No shot charts published yet.</p>
            )}
          </>
        )
      )}

      <div className="actions result-tools">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            void loadSetup();
            void load();
          }}
        >
          Refresh results
        </button>
        {selectedGame && scope === "Game" && <CopyTeamLink subject="game" href={teamLink(team, "game", selectedGame.id)} />}
      </div>
    </section>
  );
}

export function GameSeasons({server, team, access, games, onDenied}: {
  server: CoreServer; team: string; access: Access; games: Game[]; onDenied: () => void;
}) {
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [seasonName, setSeasonName] = useState("");
  const [newID, setNewID] = useState<string>(id);
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const active = useRef(true);
  const setupAttempt = useRef<SetupAttempt | null>(null);
  const selectedSeason = seasons.find(s => s.id === chosen) ?? (seasons.length === 1 ? seasons[0] : undefined);
  const setupKey = `teamstats-season-setup:${encodeURIComponent(server.namespace)}:${team}:${access.user_id}`;
  const rememberSetup = (value: SetupAttempt | null) => {
    if (value) sessionStorage.setItem(setupKey, JSON.stringify(value));
    else sessionStorage.removeItem(setupKey);
    setupAttempt.current = value;
    setUncertain(value !== null);
  };
  const fail = (e: unknown) => {
    if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code)) onDenied();
    setError(entryError(e));
  };
  const loadSetup = async () => {
    const epoch = server.epoch;
    try {
      await server.access(team);
      const [s, a] = await Promise.all([
        server.rows<Season>("web_seasons", "id,name", { team_id: team }),
        server.rows<Assignment>("web_season_games", "game_id,season_id", { team_id: team }, "game_id"),
      ]);
      if (!active.current || epoch !== server.epoch) return false;
      setSeasons(s);
      setAssignments(a);
      setLoaded(true);
      if (setupAttempt.current || !sessionStorage.getItem(setupKey)) setError("");
      const attempt = setupAttempt.current;
      if (attempt) {
        const confirmed =
          attempt.name === "team_save_season"
            ? s.some((row) => row.id === attempt.args.p_season_id)
            : a.some(
                (row) =>
                  row.game_id === attempt.args.p_game_id &&
                  row.season_id === attempt.args.p_season_id,
              );
        if (confirmed) {
          rememberSetup(null);
          setNewID(id());
          setSeasonName("");
          setError("");
        }
      }
      return true;
    } catch (e) {
      if (active.current && epoch === server.epoch) {setLoaded(false); fail(e);}
      return false;
    }
  };
  useEffect(() => {
    active.current = true;
    try {
      const raw = sessionStorage.getItem(setupKey);
      if (raw) {
        const value = JSON.parse(raw) as SetupAttempt;
        if (
          !["team_save_season", "team_assign_season_game"].includes(
            value.name,
          ) ||
          !value.args ||
          typeof value.args.p_season_id !== "string" ||
          !Number.isSafeInteger(value.args.p_expected_access_revision)
        )
          throw Error(
            "Unreadable season recovery details. Keep this tab and ask for help before another change.",
          );
        setupAttempt.current = value;
        setUncertain(true);
        if (value.name === "team_save_season") {
          setNewID(String(value.args.p_season_id));
          setSeasonName(String(value.args.p_name ?? ""));
        }
      }
    } catch (e) {
      setUncertain(true);
      fail(e);
    }
    void loadSetup();
    return () => { active.current = false; };
  }, [team]);
  const command = async (
    name: string,
    args: Record<string, unknown>,
    frozen?: SetupAttempt,
  ) => {
    if (busy || (uncertain && !frozen)) return;
    setBusy(true);
    setError("");
    try {
      let attempt = frozen;
      if (!attempt) {
        const current = await server.access(team);
        attempt = {
          name,
          args: {
            ...args,
            p_expected_access_revision: current.access_revision,
          },
        };
        rememberSetup(attempt);
      }
      await server.command(team, attempt.name, attempt.args);
      if (!active.current) return;
      rememberSetup(null);
      if (name === "team_save_season") {
        setChosen(String(attempt.args.p_season_id));
        setSeasonName("");
        setNewID(id());
      }
      await loadSetup();
    } catch (e) {
      if (active.current) {
        try {
          if (e instanceof ServerError && !e.uncertain && !frozen)
            rememberSetup(null);
          if (
            frozen &&
            e instanceof ServerError &&
            ["PT409", "409"].includes(e.code)
          ) {
            const readback = await loadSetup();
            if (readback && setupAttempt.current) {
              const current = await server.access(team);
              if (
                current.access_revision !==
                frozen.args.p_expected_access_revision
              )
                rememberSetup(null);
            }
          }
        } catch (recoveryError) {
          fail(recoveryError);
          return;
        }
        fail(e);
      }
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const duplicateName = seasons.some(season => season.name.toLowerCase() === seasonName.trim().toLowerCase());
  const canCreate = loaded && !busy && !uncertain && !!seasonName.trim() && !duplicateName;
  const createForm = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!canCreate) return;
        void command("team_save_season", {
          p_season_id: newID,
          p_name: seasonName.trim(),
        });
      }}
    >
      <label className="field">
        Season name
        <input
          required
          maxLength={100}
          value={seasonName}
          onChange={(e) => setSeasonName(e.target.value)}
        />
      </label>
      {duplicateName && <p>This season already exists.</p>}
      <button
        type="submit"
        disabled={!canCreate}
      >
        Create season
      </button>
    </form>
  );
  return (
    <section aria-label="Game seasons">
      <p>Choose which games count toward each season’s totals. You can add games here after they’re played.</p>
      {error && <Notice error>{error} <button type="button" disabled={busy} onClick={() => void loadSetup()}>Reload seasons</button></Notice>}
      {uncertain && (
        <Notice error>
          This setup change is unconfirmed. Reload and inspect the current
          season/game assignments before another change.
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadSetup()}
          >
            Check whether the season change was saved
          </button>
          {setupAttempt.current && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void command(
                  setupAttempt.current!.name,
                  setupAttempt.current!.args,
                  setupAttempt.current!,
                )
              }
            >
              Retry same setup request
            </button>
          )}
        </Notice>
      )}

      {!loaded && !error && !uncertain && <PageSkeleton label="Loading seasons" />}
      {!seasons.length && (loaded || uncertain) && createForm}
      {seasons.length > 0 && <details open={uncertain && setupAttempt.current?.name === "team_save_season" || undefined}>
        <summary>New season</summary>
        {createForm}
      </details>}
      {seasons.length > 1 && <label className="field">Season
        <select value={selectedSeason?.id ?? ""} onChange={event => setChosen(event.target.value)}>
          <option value="">Choose a season</option>
          {seasons.map(season => <option key={season.id} value={season.id}>{season.name}</option>)}
        </select>
      </label>}
      {selectedSeason && <>
        <h3>Choose games for {selectedSeason.name}</h3>
        {!games.length && <p>Games you create will appear here.</p>}
        <ul className="ledger-rows">{games.map(game => {
          const previous = assignments.find(a => a.game_id === game.id)?.season_id ?? null;
          const previousName = seasons.find(s => s.id === previous)?.name;
          return <li key={game.id} className="observation">
            <span><strong>{game.opponent}</strong> · {game.date}</span>
            {previous === selectedSeason.id ? <span>In this season</span> : <button type="button"
              aria-label={`${previous ? "Move" : "Add"} ${game.opponent} on ${game.date} to ${selectedSeason.name}`}
              disabled={busy || uncertain || !loaded} onClick={async () => {
                if (previous && !(await confirmAction(
                  "Move game to another season?",
                  `Move ${game.opponent} on ${game.date} from ${previousName ?? "its current season"} to ${selectedSeason.name}.`,
                  "Move game",
                ))) return;
                void command("team_assign_season_game", {
                  p_game_id: game.id, p_season_id: selectedSeason.id, p_expected_season_id: previous,
                });
              }}>{previous ? `Move from ${previousName ?? "another season"}` : "Add to season"}</button>}
          </li>;
        })}</ul>
      </>}
    </section>
  );
}
