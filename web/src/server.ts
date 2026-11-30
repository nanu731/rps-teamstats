import { createClient } from "@supabase/supabase-js";
import type {
  SupabaseClient,
  Session as AuthSession,
} from "@supabase/supabase-js";
import type { Manual, Player, Possession, Values } from "./domain.ts";
import {
  count,
  validCount,
  BOX_FIELDS,
  POS_FIELDS,
  BOX_SHOTS,
  enteredBoxMisses,
} from "./domain.ts";
export type Applicant = {
  first_name: string;
  last_name: string;
  requested_role: "player" | "coach" | "manager";
};
export type SignupStatus = {
  has_access: boolean;
  configured: boolean;
  request:
    | ({
        id: string;
        status: "pending" | "approved" | "declined";
        confirmed_role: Applicant["requested_role"] | null;
        revision: number;
        notification: string | null;
        notification_error: string | null;
      } & Applicant)
    | null;
};
export function applicantDetails(
  first: string,
  last: string,
  role: string,
): Applicant {
  const first_name = first.trim(),
    last_name = last.trim();
  if (
    !first_name ||
    !last_name ||
    first_name.length > 80 ||
    last_name.length > 80 ||
    /\p{Cc}/u.test(first + last) ||
    !["player", "coach", "manager"].includes(role)
  )
    throw Error(
      "Enter your first and last name (up to 80 characters each), then choose Player, Coach or Manager.",
    );
  return {
    first_name,
    last_name,
    requested_role: role as Applicant["requested_role"],
  };
}
export type Access = {
  team_id: string;
  user_id: string;
  is_owner: boolean;
  can_propose_stats: boolean;
  capabilities: string[];
  access_revision: number;
};
export type Team = { id: string; name: string };
export type Game = {
  id: string;
  team_id: string;
  date: string;
  opponent: string;
  home_away: "home" | "away";
  game_type: "regularSeason" | "playoff";
  publication_generation: number;
  box_user_id?: string | null;
  chart_user_id?: string | null;
  game_roster?: (Player & { available: boolean; selectedAtCreation: boolean })[] | null;
};
export type Kind =
  | "box_scores"
  | "our_possessions"
  | "opponent_possessions"
  | "player_paint_touches";
export type Version = {
  id: string;
  team_id: string;
  game_id: string;
  dataset_id: string;
  dataset_type: Kind;
  author_user_id: string;
  revision: number;
  status:
    | "draft"
    | "completed"
    | "submitted"
    | "published"
    | "rejected"
    | "superseded";
  records: Record<string, unknown>[];
  opponent_box?: Record<string, number> | null;
  covered_roster: { id: string; version: number }[];
  base_published_version_id: string | null;
};
export type EditRequest = {
  id: string;
  team_id: string;
  source_version_id: string;
  requester_user_id: string;
  revision: number;
  status: string;
  working_version_id: string | null;
  reason: string;
};
export const KIND_LABEL: Record<Kind, string> = {
  box_scores: "Player box scores",
  our_possessions: "Our possessions",
  opponent_possessions: "Opponent possessions",
  player_paint_touches: "Player paint touches",
};
export class ServerError extends Error {
  code: string;
  uncertain: boolean;
  constructor(code: string, write = false) {
    super(
      code === "42501" || code === "401" || code === "403"
        ? "Your current sign-in or team access does not allow this action. Check your sign-in or ask the team owner."
        : code === "PT409" || code === "409"
          ? "This was changed elsewhere. Reload the saved version before continuing."
          : code === "PT503"
            ? "Owner approval requests are not configured yet. Your verified account is retained; ask the owner to finish setup."
            : code === "22023"
              ? "These entries could not be accepted. Check the numbers and required confirmations."
              : code === "42883" || code === "PGRST202"
                ? "This team feature is not available on this connection. Nothing was changed."
                : write
                  ? "We could not confirm whether this saved. Check the saved entries before trying again."
                  : "Could not load your team’s entries. Check your connection and try again.",
    );
    this.code = code;
    this.uncertain =
      write &&
      !["42501", "401", "403", "PT409", "409", "40001", "22023", "PT503", "PGRST202", "42883"].includes(code);
  }
}
// Bound the entire approval operation, including sign-in checks and reading the response body.
export async function approvalDeadline<T>(operation: (signal: AbortSignal) => Promise<T>, write = false): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ServerError("timeout", write));
      }, 12000);
    });
    return await Promise.race([timeout, operation(controller.signal)]);
  } finally {
    clearTimeout(timer);
  }
}

export function isProductionSite(site = globalThis.location?.hostname) {
  return site === "rps-teamstats.pages.dev" || site?.endsWith(".rps-teamstats.pages.dev");
}

export function publicConfiguration(url: string, key: string, site = globalThis.location?.hostname) {
  const u = new URL(url);
  if (isProductionSite(site) &&
      u.origin !== "https://avtntkxbcualgivlkeyx.supabase.co") {
    throw Error("The team site is connected to the wrong database.");
  }
  if (
    !(
      (u.protocol === "https:" && u.hostname.endsWith(".supabase.co")) ||
      (u.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(u.hostname))
    ) ||
    u.pathname !== "/" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw Error(
      "Use the Supabase project HTTPS URL, or an isolated loopback runtime.",
    );
  if (key.startsWith("sb_publishable_") && key.length > 25)
    return { url: u.origin, key };
  try {
    const part = key.split(".")[1];
    const payload = JSON.parse(
      atob(part.replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (payload.role === "anon") return { url: u.origin, key };
  } catch {
    /* Reject secrets and unsupported keys. */
  }
  throw Error(
    "Use a browser publishable key or legacy anon key. Privileged keys are forbidden.",
  );
}
export function clientFor(url: string, key: string) {
  const c = publicConfiguration(url, key);
  return createClient(c.url, c.key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: "pkce",
      storageKey: "teamstats-web-auth:" + c.url,
    },
    global: {
      fetch: async (input, init) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 20000);
        const signal = init?.signal
          ? AbortSignal.any([controller.signal, init.signal])
          : controller.signal;
        try {
          return await fetch(input, { ...init, signal, redirect: "error" });
        } finally {
          clearTimeout(timer);
        }
      },
    },
  });
}
export function safeValue(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    throw Error(
      "A saved count cannot be represented safely in this browser. No values were rounded.",
    );
  return String(v);
}
export function encodeOpponentBox(values: Values) {
  const fields = new Set<string>(BOX_SHOTS.flatMap(shot => [shot.made, shot.attempted]));
  const line: Record<string, number> = {};
  for (const [key, raw] of Object.entries(values)) {
    if (!fields.has(key)) throw Error("Unknown opponent shooting field.");
    const n = count(raw);
    if (n !== null) line[key] = n;
  }
  for (const shot of BOX_SHOTS) {
    if (line[shot.made] > line[shot.attempted]) {
      throw Error(`Opponent ${shot.label.toLowerCase()} made cannot exceed attempts.`);
    }
  }
  return Object.keys(line).length ? line : null;
}
export function decodeManual(versions: Version[], game: string): Manual {
  const m: Manual = { box: {}, paint: {}, ours: [], opponent: [] };
  for (const v of versions) {
    if (v.opponent_box != null) {
      if (v.dataset_type !== "box_scores" || v.game_id.toLowerCase() !== game.toLowerCase() ||
          typeof v.opponent_box !== "object" || Array.isArray(v.opponent_box)) {
        throw Error("Opponent shooting could not be matched to this box score.");
      }
      m.opponentBox = Object.fromEntries(Object.entries(v.opponent_box).map(([k,n]) => [k,safeValue(n)]));
      encodeOpponentBox(m.opponentBox);
    }
    for (const r of v.records) {
      if (String(r.gameID).toLowerCase() !== game.toLowerCase())
        throw Error(
          "These saved entries belong to another game. Nothing was loaded.",
        );
      if (v.dataset_type === "box_scores") {
        if (
          typeof r.playerID !== "string" ||
          !r.values ||
          typeof r.values !== "object"
        )
          throw Error(
            "The saved box score could not be read. Ask the team owner for help.",
          );
        m.box[r.playerID.toLowerCase()] = Object.fromEntries(
          Object.entries(r.values).map(([k, v]) => [k, safeValue(v)]),
        );
      } else if (v.dataset_type === "player_paint_touches") {
        if (typeof r.playerID !== "string")
          throw Error(
            "The player for these saved entries could not be verified.",
          );
        m.paint[r.playerID.toLowerCase()] = safeValue(r.total);
      } else {
        if (
          typeof r.id !== "string" ||
          !Number.isSafeInteger(r.number) ||
          typeof r.values !== "object" ||
          r.values === null ||
          ![null, undefined, true, false].includes(r.turnover as never)
        )
          throw Error(
            "The saved possession could not be read. Ask the team owner for help.",
          );
        const team = v.dataset_type === "our_possessions" ? "ours" : "opponent";
        m[team].push({
          id: r.id,
          number: Number(r.number),
          values: Object.fromEntries(
            Object.entries(r.values).map(([k, n]) => [k, safeValue(n)]),
          ),
          turnover: typeof r.turnover === "boolean" ? r.turnover : null,
        });
      }
    }
  }
  return m;
}
export function encodeRecords(
  m: Manual,
  kind: Kind,
  game: string,
  players: Player[],
) {
  const values = (v: Values) =>
    Object.fromEntries(
      Object.entries(v)
        .filter(([, n]) => n !== "")
        .map(([f, n]) => {
          if (!validCount(n)) throw Error("Fix invalid counts before saving.");
          return [f, count(n)];
        }),
    );
  if (kind === "box_scores")
    return players.map((p) => {
      const box = { ...m.box[p.id] };
      for (const shot of BOX_SHOTS) {
        if (box[shot.attempted]) {
          const missed = enteredBoxMisses(box, shot);
          if (missed === null)
            throw Error(
              `Enter ${shot.label.toLowerCase()} made or clear attempts before saving to the team.`,
            );
          box[shot.missed] = String(missed);
        }
        delete box[shot.attempted];
      }
      return { gameID: game, playerID: p.id, values: values(box) };
    });
  if (kind === "player_paint_touches")
    return players.map((p) => ({
      gameID: game,
      playerID: p.id,
      total: count(m.paint[p.id] ?? ""),
    }));
  const team = kind === "our_possessions" ? "ours" : "opponent";
  return m[team].map((r: Possession) => ({
    id: r.id,
    gameID: game,
    team,
    number: r.number,
    values: values(r.values),
    turnover: r.turnover,
  }));
}
export function validateVersion(
  v: Version,
  team: string,
  game: string,
): Version {
  if (
    !v ||
    v.team_id !== team ||
    v.game_id !== game ||
    !KIND_LABEL[v.dataset_type] ||
    !v.id ||
    !Number.isSafeInteger(v.revision) ||
    v.revision < 1 ||
    !Array.isArray(v.records) ||
    !Array.isArray(v.covered_roster) ||
    ![
      "draft",
      "completed",
      "submitted",
      "published",
      "rejected",
      "superseded",
    ].includes(v.status)
  )
    throw Error(
      "These saved stats could not be read. Ask the team owner to check the app connection.",
    );
  decodeManual([v], game);
  return v;
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
export type RecoveryIdentity = { userID: string; sessionID: string };
export function recoveryIdentity(
  session: Pick<AuthSession, "user" | "access_token"> | null,
): RecoveryIdentity | null {
  if (!session) return null;
  try {
    const part = session.access_token.split(".")[1];
    const claims = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof claims.session_id === "string" && claims.session_id
      ? { userID: session.user.id, sessionID: claims.session_id }
      : null;
  } catch {
    return null;
  }
}
export class CoreServer {
  client: SupabaseClient;
  namespace: string;
  epoch = 0;
  publicKey: string;
  constructor(
    client: SupabaseClient,
    namespace = "unconfigured",
    publicKey = "",
  ) {
    this.client = client;
    this.namespace = namespace;
    this.publicKey = publicKey;
  }
  // A captured token prevents a cross-tab account switch from redirecting this request.
  private async accountRequest(
    path: string,
    body: Record<string, unknown>,
    write: boolean,
  ) {
    const config = publicConfiguration(this.namespace, this.publicKey),
      epoch = this.epoch;
    const local = await this.client.auth.getSession(),
      session = local.data.session;
    if (local.error || !session) throw new ServerError("401");
    const verified = await this.client.auth.getUser(session.access_token);
    if (
      verified.error ||
      verified.data.user?.id !== session.user.id ||
      epoch !== this.epoch
    )
      throw new ServerError("401");
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 20000);
    let response: Response, bytes: Uint8Array;
    try {
      response = await fetch(config.url + path, {
        method: "POST",
        headers: {
          apikey: config.key,
          Authorization: "Bearer " + session.access_token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      });
      bytes = await readFileResponse(response, 16384, controller.signal);
    } catch {
      throw new ServerError("network", write);
    } finally {
      clearTimeout(timer);
    }
    if (epoch !== this.epoch)
      throw new ServerError(write ? "account_changed" : "401", write);
    let result;
    try {
      result = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new ServerError("response", write);
    }
    if (!response.ok)
      throw new ServerError(
        typeof result?.code === "string"
          ? result.code
          : String(response.status),
        write,
      );
    return result;
  }
  async admission(details?: Applicant): Promise<SignupStatus> {
    const result = await this.accountRequest(
      "/rest/v1/rpc/" + (details ? "web_request_access" : "web_signup_status"),
      details
        ? {
            p_first_name: details.first_name,
            p_last_name: details.last_name,
            p_requested_role: details.requested_role,
          }
        : {},
      !!details,
    );
    if (
      typeof result?.has_access !== "boolean" ||
      typeof result.configured !== "boolean" ||
      (result.request !== null &&
        (!result.request?.id ||
          !["pending", "approved", "declined"].includes(
            result.request.status,
          ) ||
          !Number.isSafeInteger(result.request.revision)))
    )
      throw new ServerError("response", !!details);
    return result;
  }
  async notifyAccess(requestID: string): Promise<string> {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        requestID,
      )
    )
      throw new ServerError("invalid");
    const result = await this.accountRequest(
      "/functions/v1/teamstats-access-notice",
      { request_id: requestID },
      true,
    );
    if (
      ![
        "sent",
        "retry",
        "retry_wait",
        "busy",
        "manual_review",
        "disabled",
        "cancelled",
        "stale",
      ].includes(result?.state)
    )
      throw new ServerError("response", true);
    return result.state;
  }
  async changeRecoveryPassword(
    password: string,
    expected: RecoveryIdentity,
    key: string,
    stillCurrent: () => boolean,
  ) {
    const config = publicConfiguration(this.namespace, key);
    const local = await this.client.auth.getSession();
    const session = local.data.session;
    const identity = recoveryIdentity(session);
    const changed = () =>
      Error(
        "The sign-in changed. Request a new password-reset link for the intended account.",
      );
    if (
      local.error ||
      !session ||
      !identity ||
      identity.userID !== expected.userID ||
      identity.sessionID !== expected.sessionID ||
      !stillCurrent()
    )
      throw changed();
    const checked = await this.client.auth.getUser(session.access_token);
    if (
      checked.error ||
      checked.data.user?.id !== expected.userID ||
      !checked.data.user.email_confirmed_at ||
      !stillCurrent()
    )
      throw changed();
    // Bind the write to this verified token: SDK updateUser otherwise reads a possibly switched session.
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 20000);
    try {
      const result = await fetch(config.url + "/auth/v1/user", {
        method: "PUT",
        headers: {
          apikey: config.key,
          Authorization: "Bearer " + session.access_token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password }),
        signal: controller.signal,
        redirect: "error",
      });
      await result.body?.cancel();
      if (!result.ok)
        throw Error(
          "The password could not be changed. Check its requirements or request a new reset link.",
        );
    } catch (error) {
      if (controller.signal.aborted || error instanceof TypeError)
        throw Error(
          "The password change could not be confirmed. Check sign-in before trying again.",
        );
      throw error;
    } finally {
      clearTimeout(deadline);
    }
  }
  async identity() {
    const { data, error } = await this.client.auth.getUser();
    if (error || !data.user || data.user.is_anonymous)
      throw new ServerError("401");
    return data.user;
  }
  async access(team: string) {
    await this.identity();
    const { data, error } = await this.client.rpc("team_access", {
      p_team_id: team,
    });
    if (error) throw new ServerError(error.code);
    if (
      !data ||
      data.team_id !== team ||
      !Array.isArray(data.capabilities) ||
      !Number.isSafeInteger(data.access_revision)
    )
      throw Error(
        "Your team access could not be verified. Try checking your sign-in again.",
      );
    return data as Access;
  }
  async rows<T>(
    table: string,
    columns: string,
    filters: Record<string, string> = {},
    order = "id",
  ): Promise<T[]> {
    const all: T[] = [];
    for (let offset = 0; offset < 10000; offset += 200) {
      let q = this.client
        .from(table)
        .select(columns)
        .range(offset, offset + 199);
      for (const column of order.split(",")) q = q.order(column);
      for (const [k, v] of Object.entries(filters)) q = q.eq(k, v);
      const { data, error } = await q;
      if (error) throw new ServerError(error.code);
      if (!data)
        throw Error(
          "No reply was received. Check the saved entries before trying again.",
        );
      all.push(...(data as unknown as T[]));
      if (data.length < 200) return all;
    }
    throw Error(
      "There are too many entries to load safely here. Ask the team owner for help; no partial results are shown.",
    );
  }
  async command<T>(
    team: string,
    name: string,
    args: Record<string, unknown>,
    options?: { signal: AbortSignal; onAuthority?: (access: Access) => void },
  ): Promise<T> {
    const readOnly = [
      "web_results", "web_stats_export_access", "web_stats_export",
      "web_game_seats", "web_game_seat_candidates", "web_game_end_review", "web_game_report",
      "web_announcements",
      "web_roster", "web_roster_link_candidates",
      "web_plan_list", "web_practice_finish_status",
      "web_session_state",
      "web_session_receipt",
      "web_announcement_change_receipt",
      "web_session_staff",
      "web_team_work",
      "team_administrator_identities",
      "web_list_join_requests",
    ].includes(name);
    const epoch = this.epoch;
    const authority = await this.access(team);
    if (epoch !== this.epoch) throw new ServerError("401");
    let result;
    try {
      options?.signal.throwIfAborted();
      const request = this.client.rpc(name, {
        ...args,
        ...(name === "web_session_command"
          ? { p_expected_access_revision: authority.access_revision }
          : {}),
        p_team_id: team,
      });
      result = await (options ? request.abortSignal(options.signal) : request);
    } catch {
      throw new ServerError("network", !readOnly);
    }
    // A dispatched write may have committed even after this account/view detached.
    if (epoch !== this.epoch)
      throw new ServerError(readOnly ? "401" : "account_changed", !readOnly);
    if (result.error) throw new ServerError(result.error.code, !readOnly);
    if (!options?.signal.aborted) options?.onAuthority?.(authority);
    return result.data as T;
  }
}
export type PendingOperation = {
  name: string;
  args: Record<string, unknown>;
  actor: string;
};
function normalizedRecords(records: unknown) {
  if (!Array.isArray(records)) return records;
  return records.map((r) => {
    const v = { ...r };
    for (const key of ["id", "gameID", "playerID"])
      if (typeof v[key] === "string") v[key] = v[key].toLowerCase();
    return v;
  });
}
export function operationConfirmed(
  op: PendingOperation,
  versions: Version[],
  requests: EditRequest[],
): boolean {
  const a = op.args;
  const saved = (
    versionID: unknown,
    revision: unknown,
    records: unknown,
    coverage: unknown,
  ) => {
    const v = versions.find((v) => v.id === versionID);
    return (
      !!v &&
      v.status === "draft" &&
      v.revision === Number(revision) + 1 &&
      canonical(normalizedRecords(v.records)) ===
        canonical(normalizedRecords(records)) &&
      canonical(v.covered_roster) === canonical(coverage ?? [])
    );
  };
  if (op.name === "web_save_game_stats")
    return Array.isArray(a.p_items) && a.p_items.length > 0 && a.p_items.every((item) =>
      versions.some((v) => v.id === item.result_id && v.game_id === a.p_game_id &&
        v.author_user_id === op.actor && v.status === "published" &&
        canonical(normalizedRecords(v.records)) === canonical(normalizedRecords(item.records)) &&
        canonical(v.covered_roster) === canonical(item.covered_roster) &&
        (!("opponent_box" in item) || canonical(v.opponent_box ?? null) === canonical(item.opponent_box))));
  if (op.name === "stats_save_draft")
    return saved(
      a.p_version_id,
      a.p_expected_revision,
      a.p_records,
      a.p_covered_roster,
    );
  if (op.name === "stats_save_drafts")
    return (
      Array.isArray(a.p_items) &&
      a.p_items.every((i) =>
        saved(i.version_id, i.expected_revision, i.records, i.covered_roster),
      )
    );
  const status: Record<string, string> = {
    stats_complete: "completed",
    stats_submit: "submitted",
    stats_publish: "published",
    stats_review: a.p_approve ? "published" : "rejected",
  };
  if (status[op.name])
    return versions.some(
      (v) =>
        v.id === a.p_version_id &&
        v.revision === Number(a.p_expected_revision) + 1 &&
        v.status === status[op.name],
    );
  if (op.name === "stats_open_draft")
    return versions.some(
      (v) =>
        v.game_id === a.p_game_id &&
        v.author_user_id === op.actor &&
        v.dataset_type === a.p_dataset_type &&
        v.status === "draft",
    );
  if (op.name === "stats_request_edit")
    return requests.some(
      (r) =>
        r.source_version_id === a.p_source_version_id &&
        r.requester_user_id === op.actor &&
        r.status === "pending",
    );
  if (op.name === "stats_review_edit")
    return requests.some(
      (r) =>
        r.id === a.p_request_id &&
        r.revision === Number(a.p_expected_revision) + 1 &&
        r.status === (a.p_approve ? "approved" : "rejected") &&
        (!a.p_approve ||
          versions.some(
            (v) => v.id === r.working_version_id && v.status === "draft",
          )),
    );
  return false;
}

/** Compare only saved fields from two visible versions of the same dataset. */
export function recordChanges(base: Version, proposal: Version) {
  if (
    base.team_id !== proposal.team_id ||
    base.game_id !== proposal.game_id ||
    base.dataset_type !== proposal.dataset_type
  )
    throw Error("Comparison requires the same game and dataset.");
  const player =
    proposal.dataset_type === "box_scores" ||
    proposal.dataset_type === "player_paint_touches";
  const records = (version: Version) => {
    const map = new Map<string, Record<string, unknown>>();
    for (const row of version.records) {
      const key = String(row[player ? "playerID" : "id"] ?? "").toLowerCase();
      if (!key || map.has(key))
        throw Error("Comparison has missing or duplicate record identities.");
      map.set(key, row);
    }
    return map;
  };
  const before = records(base),
    after = records(proposal);
  const fields =
    proposal.dataset_type === "box_scores"
      ? BOX_FIELDS.map(([key, , label]) => [key, label])
      : proposal.dataset_type === "player_paint_touches"
        ? [["total", "Paint touches"]]
        : [
            ...POS_FIELDS.map(([key, , label]) => [key, label]),
            ["turnover", "Turnover"],
            ["number", "Possession number"],
          ];
  const changes: {
    record: string;
    field: string;
    previous: string;
    proposed: string;
  }[] = [];
  const display = (v: unknown, field: string) =>
    v === null || v === undefined
      ? field === "turnover"
        ? "Not answered"
        : "Not entered"
      : typeof v === "boolean"
        ? v
          ? "Yes"
          : "No"
        : safeValue(v);
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key),
      next = after.get(key);
    if (!old || !next)
      changes.push({
        record: key,
        field: "Record",
        previous: old ? "Present" : "Not present",
        proposed: next ? "Present" : "Not present",
      });
    for (const [field, label] of fields) {
      const value = (row: Record<string, unknown> | undefined) =>
        field === "total" || field === "turnover" || field === "number"
          ? row?.[field]
          : (row?.values as Record<string, unknown> | undefined)?.[field];
      const a = value(old),
        b = value(next);
      if ((a ?? null) !== (b ?? null))
        changes.push({
          record: key,
          field: label,
          previous: display(a, field),
          proposed: display(b, field),
        });
    }
  }
  return changes;
}

/** Bound private-file/receipt reads even when a proxy omits Content-Length. */
export async function readFileResponse(
  response: Response,
  maximum: number,
  signal?: AbortSignal,
) {
  const declared = response.headers.get("Content-Length");
  if (
    declared &&
    (!/^\d+$/.test(declared) ||
      !Number.isSafeInteger(Number(declared)) ||
      Number(declared) > maximum)
  ) {
    await response.body?.cancel();
    throw Error("The file-service response exceeds the supported size.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error("The file service returned no data.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const next = await reader.read();
      signal?.throwIfAborted();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maximum)
        throw Error("The file-service response exceeds the supported size.");
      chunks.push(next.value);
    }
    if (declared && size !== Number(declared))
      throw Error(
        "The file-service response was incomplete. Check its status before retrying.",
      );
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } finally {
    signal?.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
