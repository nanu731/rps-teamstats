import { BOX_FIELDS, BOX_SHOTS, POS_FIELDS, count } from "./domain.ts";
import type { Player, Capture } from "./domain.ts";
import { safeValue } from "./server.ts";
import type { StatLine } from "./box-score.ts";
import { chartShooting } from "./chart-box.ts";
import { gameFinishInput, mergeGameFinish, type FinishedGame } from "./game-finish.ts";
export type Results = {
  games: { id: string; opponent: string; date: string; game_roster?: unknown; finish_report?: FinishedGame | null }[];
  versions: {
    id: string;
    game_id: string;
    dataset_type: string;
    records: {
      playerID?: string;
      total?: number | null;
      turnover?: boolean | null;
      number?: number;
      values?: Record<string, number | null>;
    }[];
  }[];
  charts: {
    id: string;
    game_id: string;
    title: string;
    snapshot_id: string;
    box_shooting?: boolean;
    players: Player[];
    events: Capture[];
  }[];
};
// Use the finished sources for every team-facing read, retaining the independent originals inside the report.
export function finishedStatResults(raw: Results): Results {
  if (!raw.games.some(g => g.finish_report?.started)) return raw;
  let versions = [...raw.versions], charts = [...raw.charts];
  for (const game of raw.games) {
    const report = game.finish_report;
    if (!report?.started) continue;
    versions = versions.filter(v => v.game_id !== game.id || v.dataset_type !== "box_scores");
    charts = charts.filter(c => c.game_id !== game.id || c.snapshot_id === report.chart?.snapshot_id);
    const source = report.box?.version_id ?? report.chart?.snapshot_id;
    if (!source) continue;
    const { rows } = mergeGameFinish(gameFinishInput(report));
    versions.push({ id: source, game_id: game.id, dataset_type: "box_scores",
      records: rows.filter(r => r.participation !== "unknown").map(r => ({
        playerID: r.id, values: Object.fromEntries(Object.entries(r.lines[0] ?? {})
          .map(([key, value]) => [key, value == null || value === "" ? null : Number(value)])),
      })),
    });
  }
  return { ...raw, versions, charts };
}
export type Subtotal = {
  value: number | null;
  known: number;
  missing: number;
  missingGames: number;
};
function boxParticipation(results: Results) {
  const status = new Map<string, "played" | "dnp">();
  const historical = new Set(results.games.filter(g => g.game_roster == null).map(g => g.id));
  for (const version of results.versions) {
    if (version.dataset_type !== "box_scores") continue;
    for (const record of version.records) {
      if (!record.playerID) continue;
      const key = version.game_id + ":" + record.playerID.toLowerCase();
      if (Object.values(record.values ?? {}).some(value => value != null)) status.set(key, "played");
      else if (historical.has(version.game_id)) status.set(key, "dnp");
    }
  }
  for (const chart of results.charts) {
    for (const event of chart.events) {
      if (event.team === "ours" && event.playerID && (event.kind === "event" || event.made != null))
        status.set(chart.game_id + ":" + event.playerID.toLowerCase(), "played");
    }
  }
  for (const game of results.games) {
    if (!game.finish_report?.started) continue;
    for (const [player, value] of Object.entries(gameFinishInput(game.finish_report).participation ?? {})) {
      if (value !== "unknown") status.set(game.id + ":" + player.toLowerCase(), value);
    }
  }
  return status;
}

export function summarizeResults(results: Results, playerID?: string) {
  const versions = new Map<string, Results["versions"][number]>();
  const gameIDs = new Set(results.games.map((g) => g.id));
  if (gameIDs.size !== results.games.length)
    throw Error(
      "Results contain duplicate games. Reload before using these totals.",
    );
  for (const version of results.versions) {
    const key = version.game_id + ":" + version.dataset_type;
    if (!gameIDs.has(version.game_id) || versions.has(key))
      throw Error(
        "Results contain duplicate or unrelated stat sheets. Reload before using these totals.",
      );
    versions.set(key, version);
  }
  const participation = boxParticipation(results);
  const fields: Record<string, Subtotal> = {};
  const shooting = {
    twos: {
      makes: 0,
      attempts: 0,
      percentage: null as number | null,
      hasEntries: false,
      missing: 0,
    },
    threes: {
      makes: 0,
      attempts: 0,
      percentage: null as number | null,
      hasEntries: false,
      missing: 0,
    },
    freeThrows: {
      makes: 0,
      attempts: 0,
      percentage: null as number | null,
      hasEntries: false,
      missing: 0,
    },
  };
  const add = (a: number, b: number) => {
    const sum = a + b;
    if (!Number.isSafeInteger(sum))
      throw Error(
        "These totals are too large to display safely. Use an individual game view.",
      );
    return sum;
  };
  const numeric = (v: number | null | undefined) => count(safeValue(v));
  for (const field of [
    ...BOX_FIELDS.map(([key]) => key),
    "rebounds",
    "paintTouches",
  ]) {
    const total: Subtotal = {
      value: null,
      known: 0,
      missing: 0,
      missingGames: 0,
    };
    for (const game of results.games) {
      const sheet = versions.get(
        game.id +
          ":" +
          (field === "paintTouches" ? "player_paint_touches" : "box_scores"),
      );
      const rows =
        sheet?.records.filter(
          (r) =>
            !playerID || r.playerID?.toLowerCase() === playerID.toLowerCase(),
        ) ?? [];
      let missingGame = !rows.length;
      if (!rows.length) total.missing++;
      for (const row of rows) {
        if (field !== "paintTouches" && participation.get(game.id + ":" + row.playerID?.toLowerCase()) === "dnp") continue;
        let value: number | null;
        if (field === "paintTouches") value = numeric(row.total);
        else if (field === "rebounds") {
          const offense = numeric(row.values?.offensiveRebounds),
            defense = numeric(row.values?.defensiveRebounds);
          value =
            offense === null || defense === null ? null : add(offense, defense);
        } else value = numeric(row.values?.[field]);
        if (value === null) {
          total.missing++;
          missingGame = true;
        } else {
          total.value = add(total.value ?? 0, value);
          total.known++;
        }
      }
      if (missingGame) total.missingGames++;
    }
    fields[field] = total;
  }
  for (const [prefix, total] of Object.entries(shooting)) {
    for (const game of results.games) {
      const rows =
        versions
          .get(game.id + ":box_scores")
          ?.records.filter(
            (r) =>
              !playerID || r.playerID?.toLowerCase() === playerID.toLowerCase(),
          ) ?? [];
      if (!rows.length) total.missing++;
      for (const row of rows) {
        if (participation.get(game.id + ":" + row.playerID?.toLowerCase()) === "dnp") continue;
        const makes = numeric(row.values?.[prefix + "Made"]),
          misses = numeric(row.values?.[prefix + "Missed"]);
        if (makes === null || misses === null) total.missing++;
        else {
          total.hasEntries = true;
          total.makes = add(total.makes, makes);
          total.attempts = add(total.attempts, add(makes, misses));
        }
      }
    }
    if (total.attempts > 0)
      total.percentage = (total.makes / total.attempts) * 100;
  }
  const possessions = Object.fromEntries(
    (["ours", "opponent"] as const).map((team) => {
      const result = {
        records: 0,
        missingGames: 0,
        realPossessions: {
          value: null,
          known: 0,
          missing: 0,
          missingGames: 0,
        } as Subtotal,
        fields: Object.fromEntries(
          POS_FIELDS.map(([field]) => [
            field,
            { value: null, known: 0, missing: 0, missingGames: 0 } as Subtotal,
          ]),
        ),
        turnovers: { yes: 0, no: 0, unanswered: 0 },
      };
      for (const game of results.games) {
        const sheet = versions.get(
          game.id +
            ":" +
            (team === "ours" ? "our_possessions" : "opponent_possessions"),
        );
        if (!sheet) result.missingGames++;
        const rows = sheet?.records ?? [];
        result.records = add(result.records, rows.length);
        for (const row of rows) {
          if (row.turnover === true) result.turnovers.yes++;
          else if (row.turnover === false) result.turnovers.no++;
          else if (row.turnover === null || row.turnover === undefined)
            result.turnovers.unanswered++;
          else
            throw Error(
              "A saved turnover answer could not be read. Reload the game.",
            );
        }
        const real = result.realPossessions;
        const rebounds = rows.map((r) => numeric(r.values?.offensiveRebounds));
        const unanswered = rows.filter(
          (r) => r.turnover === null || r.turnover === undefined,
        ).length;
        if (!rows.length || rebounds.some((n) => n === null) || unanswered) {
          real.missingGames++;
          real.missing += !rows.length
            ? 1
            : rebounds.filter((n) => n === null).length + unanswered;
        } else {
          const offensive = rebounds.reduce<number>(
            (sum, n) => add(sum, n!),
            0,
          );
          const turnovers = rows.filter((r) => r.turnover === true).length;
          real.value = add(
            real.value ?? 0,
            add(rows.length - turnovers, offensive),
          );
          real.known++;
        }
        for (const [field] of POS_FIELDS) {
          const total = result.fields[field];
          let incomplete = !rows.length;
          if (!rows.length) total.missing++;
          for (const row of rows) {
            const value = numeric(row.values?.[field]);
            if (value === null) {
              total.missing++;
              incomplete = true;
            } else {
              total.value = add(total.value ?? 0, value);
              total.known++;
            }
          }
          if (incomplete) total.missingGames++;
        }
      }
      return [team, result];
    }),
  ) as Record<
    "ours" | "opponent",
    {
      records: number;
      missingGames: number;
      realPossessions: Subtotal;
      fields: Record<string, Subtotal>;
      turnovers: { yes: number; no: number; unanswered: number };
    }
  >;
  return { fields, shooting, possessions };
}
export function selectedCharts(
  results: Results,
  selections: Record<string, string>,
) {
  const charts: Results["charts"] = [],
    ambiguous: string[] = [],
    missing: string[] = [];
  for (const game of results.games) {
    const choices = results.charts.filter((c) => c.game_id === game.id);
    const selected =
      choices.find((c) => c.id === selections[game.id]) ??
      (choices.length === 1 && !selections[game.id] ? choices[0] : null);
    if (selected) charts.push(selected);
    else if (choices.length > 1) ambiguous.push(game.id);
    else missing.push(game.id);
  }
  return { charts, ambiguous, missing };
}

export function boxHasShooting(line: StatLine) {
  return [
    "points",
    ...BOX_SHOTS.flatMap((shot) => [shot.made, shot.missed, shot.attempted]),
  ].some((field) => line[field] != null && line[field] !== "");
}

export function linkedBoxChart(results: Results, game: string) {
  const linked = results.charts.filter(
    (chart) => chart.game_id === game && chart.box_shooting === true,
  );
  return linked.length === 1 ? linked[0] : undefined;
}

export function publishedBoxRows(
  results: Results,
  roster: Player[],
  playerID?: string,
) {
  const official = new Map(
    results.versions
      .filter((version) => version.dataset_type === "box_scores")
      .map((version) => [version.game_id, version]),
  );
  const participation = boxParticipation(results);
  const rows = new Map<
    string,
    { id: string; name: string; number?: string; lines: StatLine[]; gamesPlayed: number; didNotPlay: boolean }
  >();
  const chartGames: string[] = [];
  const target = playerID?.toLowerCase();
  function add(game: string, id: string, line: StatLine, labels: Player[]) {
    id = id.toLowerCase();
    if (target && id !== target) return;
    const saved = roster.find(player => player.id.toLowerCase() === id) ?? labels.find((player) => player.id.toLowerCase() === id);
    const status = participation.get(game + ":" + id);
    const row = rows.get(id) ?? {
      id,
      name: saved?.name ?? "Former roster player",
      number: saved?.number,
      lines: [],
      gamesPlayed: 0,
      didNotPlay: results.games.length === 1 && status === "dnp",
    };
    if (status === "played") row.gamesPlayed++;
    if (status !== "dnp") row.lines.push(line);
    rows.set(id, row);
  }
  for (const game of results.games) {
    const box = official.get(game.id);
    // One source supplies shooting for the game. An explicit official zero counts.
    const chart = box?.records.some((record) =>
      boxHasShooting(record.values ?? {}),
    )
      ? undefined
      : linkedBoxChart(results, game.id);
    const shooting = new Map(
      Object.entries(chart ? chartShooting(chart.events) : {}).map(
        ([id, line]) => [id.toLowerCase(), line],
      ),
    );
    if (shooting.size) chartGames.push(game.id);
    for (const record of box?.records ?? []) {
      if (!record.playerID) continue;
      const id = record.playerID.toLowerCase();
      add(game.id, id, { ...record.values, ...shooting.get(id) }, game.finish_report?.game_roster ?? roster);
      shooting.delete(id);
    }
    for (const [id, line] of shooting) add(game.id, id, line, chart?.players ?? []);
  }
  return {
    rows: [...rows.values()],
    officialGames: [...official.keys()],
    chartGames,
  };
}

// Rule versions stay separate; a clock reading is context, never an additive count.
export function summarizeEvents(events: Capture[]) {
  const groups = new Map<
    string,
    {
      template: NonNullable<Capture["template"]>;
      events: Capture[];
      total: { made: number; attempts: number; missing: number } | null;
    }
  >();
  for (const event of events.filter((e) => e.kind === "event" && e.template)) {
    const template = event.template!,
      key = template.id + ":" + template.version;
    let group = groups.get(key);
    if (!group) {
      group = {
        template,
        events: [],
        total: ["count", "makes"].includes(template.kind)
          ? { made: 0, attempts: 0, missing: 0 }
          : null,
      };
      groups.set(key, group);
    }
    if (JSON.stringify(group.template) !== JSON.stringify(template))
      throw Error(
        "Recorded event rules disagree. Inspect the individual chart before using totals.",
      );
    group.events.push(event);
    if (group.total) {
      const made = count(
          event.values?.[template.kind === "count" ? "count" : "made"] ?? "",
        ),
        attempts =
          template.kind === "count" ? 0 : count(event.values?.attempts ?? "");
      if (made === null || attempts === null) group.total.missing++;
      else {
        if (template.kind === "makes" && made > attempts)
          throw Error(
            "Recorded event makes exceed attempts. Inspect the individual chart.",
          );
        group.total.made += made;
        group.total.attempts += attempts;
        if (
          !Number.isSafeInteger(group.total.made) ||
          !Number.isSafeInteger(group.total.attempts)
        )
          throw Error("Recorded event totals are too large to display safely.");
      }
    }
  }
  return [...groups.values()];
}
