import { shootingPlanName } from "./practice-shooting.ts";
import { useEffect, useRef, useState } from "react";
import { CoreServer, ServerError, readFileResponse } from "./server.ts";
import { entryError, id } from "./domain.ts";
import type { PlanItem } from "./domain.ts";
import { Empty, Notice } from "./ui.tsx";
type SharedPlan = {
  id: string;
  revision: number;
  kind: "builder" | "pdf";
  pdf_version_id: string | null;
  builder: {
    title: string;
    date: string;
    protocol: string;
    spots: string[];
    plan: PlanItem[];
  } | null;
  shared_at: string;
  is_current: boolean;
  operation_id?: string | null;
};
type Upload = {
  operation: string;
  resource: string;
  bytes: number;
  title: string;
  base: string | null;
  version?: string;
  teamSave?: { operation: string; revision: number };
};
type Share = { operation: string; revision: number; pdf: string | null };
type FileVersion = {
  id: string;
  revision: number;
  resource_id: string;
  status: string;
  sha256: string | null;
  byte_count: number | null;
};
export function PracticePlans({
  server,
  team,
  actor,
  practice,
  revision,
  editable,
  sessionBlocked,
  staffDraftPlan,
  onCopy,
  recordActivity,
  archiveOnly = false,
  showCurrentBuilder = false,
  onDenied,
}: {
  server: CoreServer;
  team: string;
  actor: string;
  practice: string;
  revision: number;
  editable: boolean;
  sessionBlocked: boolean;
  archiveOnly?: boolean;
  showCurrentBuilder?: boolean;
  staffDraftPlan: boolean;
  recordActivity?: (row: PlanItem) => (() => void) | undefined;
  onCopy?: (plan: NonNullable<SharedPlan["builder"]>) => void;
  onDenied: () => void;
}) {
  const key = `teamstats-plan:${encodeURIComponent(server.namespace)}:${team}:${actor}:${practice}`;
  const [fileDrafts, setFileDrafts] = useState<
      (FileVersion & { title: string })[]
    >([]),
    [plans, setPlans] = useState<SharedPlan[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false),
    [shareReceipt, setShareReceipt] = useState(""),
    [file, setFile] = useState<File | null>(null),
    [title, setTitle] = useState(""),
    [upload, setUpload] = useState<Upload | null>(null),
    [share, setShare] = useState<Share | null>(null),
    [ready, setReady] = useState<FileVersion | null>(null),
    [preview, setPreview] = useState(""),
    [requestedPDF, setRequestedPDF] = useState<SharedPlan | null>(null),
    [readFailed, setReadFailed] = useState(false);
  const active = useRef(true),
    lastRead = useRef(0),
    gate = useRef(false),
    transfer = useRef<AbortController | null>(null),
    previewRef = useRef("");
  const fail = (e: unknown) => {
    if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code)) {
      setPlans([]);
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      setPreview("");
      setRequestedPDF(null);
      setReadFailed(false);
      onDenied();
    }
    setError(entryError(e));
  };
  const remember = (name: "upload" | "share", value: Upload | Share | null) => {
    if (value) sessionStorage.setItem(key + ":" + name, JSON.stringify(value));
    else sessionStorage.removeItem(key + ":" + name);
    if (name === "upload") setUpload(value as Upload | null);
    else setShare(value as Share | null);
  };
  const load = async () => {
    const read = ++lastRead.current;
    const epoch = server.epoch;
    const isCurrent = () => active.current && read === lastRead.current && epoch === server.epoch;
    try {
      const list = await server.command<SharedPlan[]>(team, "web_plan_list", {
        p_practice_id: practice,
      });
      if (!isCurrent()) return;
      if (
        !Array.isArray(list) ||
        list.some(
          (p) =>
            !p.id ||
            !Number.isSafeInteger(p.revision) ||
            !["builder", "pdf"].includes(p.kind),
        )
      )
        throw Error("Shared plans could not be read. Retry before using them.");
      setPlans(list);
      setLoaded(true);
      if (editable) {
        const resources = await server.rows<{ id: string }>(
          "file_resources",
          "id",
          { team_id: team, practice_id: practice, kind: "practice_plan" },
        );
        const versions = resources.length
          ? await server.rows<FileVersion & { title: string }>(
              "file_resource_versions",
              "id,revision,resource_id,status,sha256,byte_count,title",
              {
                team_id: team,
                resource_id: resources[0].id,
                author_user_id: actor,
                status: "ready",
              },
            )
          : [];
        if (isCurrent()) setFileDrafts(versions);
      }
      if (isCurrent() && share && list.some((p) => p.operation_id === share.operation)) {
        remember("share", null);
        setError("");
      }
    } catch (e) {
      if (isCurrent()) fail(e);
    }
  };
  useEffect(() => {
    active.current = true;
    try {
      const u = sessionStorage.getItem(key + ":upload"),
        s = sessionStorage.getItem(key + ":share");
      if (u) {
        const value = JSON.parse(u);
        if (
          !value.operation ||
          !value.resource ||
          !Number.isSafeInteger(value.bytes) ||
          value.bytes < 1 ||
          value.bytes > 5 * 1024 * 1024 ||
          (value.teamSave !== undefined &&
            (!value.teamSave?.operation || !Number.isSafeInteger(value.teamSave.revision)))
        )
          throw Error(
            "Unreadable upload recovery details. Keep this tab and the original PDF, then ask the team owner for help.",
          );
        setUpload(value);
      }
      if (s) {
        const value = JSON.parse(s);
        if (!value.operation || !Number.isSafeInteger(value.revision))
          throw Error(
            "Unreadable plan-sharing recovery details. Keep this tab and ask for help.",
          );
        setShare(value);
      }
    } catch (e) {
      fail(e);
    }
    void load();
    return () => {
      active.current = false;
      transfer.current?.abort();
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    };
  }, [key]);
  useEffect(() => {
    void load();
  }, [revision]);
  const gateway = () => {
    let configured = import.meta.env.VITE_FILES_GATEWAY ?? "";
    if (!configured && ["localhost", "127.0.0.1"].includes(location.hostname)) {
      try {
        configured =
          JSON.parse(
            localStorage.getItem("teamstats-web-public-config") ?? "{}",
          ).filesGateway ?? "";
      } catch {
        /* No alternate endpoint on invalid configuration. */
      }
    }
    const target = new URL(
      configured || server.namespace + "/functions/v1/teamstats-files",
    );
    if (
      target.username ||
      target.password ||
      target.search ||
      target.hash ||
      !(
        target.origin === new URL(server.namespace).origin ||
        (["localhost", "127.0.0.1"].includes(location.hostname) &&
          target.protocol === "http:" &&
          target.hostname === "127.0.0.1")
      )
    )
      throw Error(
        "Private PDF delivery is not configured for this team. The plan builder remains available.",
      );
    return target.href.replace(/\/$/, "");
  };
  const request = async (path: string, body?: File | null) => {
    const epoch = server.epoch;
    const user = await server.identity();
    if (user.id !== actor) throw new ServerError("401");
    const session = await server.client.auth.getSession();
    if (
      session.error ||
      session.data.session?.user.id !== actor ||
      epoch !== server.epoch
    )
      throw new ServerError("401");
    const controller = new AbortController();
    transfer.current = controller;
    const deadline = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(gateway() + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: "Bearer " + session.data.session!.access_token,
          ...(body ? { "Content-Type": "application/pdf" } : {}),
        },
        body: body || undefined,
        signal: controller.signal,
        redirect: "error",
      });
      const bytes = await readFileResponse(
        response,
        body === undefined && response.ok ? 5 * 1024 * 1024 : 16384,
        controller.signal,
      );
      if (!active.current || epoch !== server.epoch)
        throw new ServerError("401");
      if (!response.ok) {
        if ([401, 403].includes(response.status))
          throw new ServerError(String(response.status));
        let code = "";
        try {
          code = JSON.parse(new TextDecoder().decode(bytes)).error ?? "";
        } catch {
          /* Never render a raw service body. */
        }
        if (body !== undefined && code === "upload_not_stored_start_new_operation") {
          // The worker confirmed absence; retain its reservation/history, release only this browser marker.
          remember("upload", null);
          throw Error(
            "This upload is confirmed absent. Keep the original PDF and start a new upload.",
          );
        }
        throw Error(
          response.status === 429
            ? "Too many file requests. Wait before checking this upload again."
            : "The private file service could not finish. Keep the original PDF and check upload status before trying another upload.",
        );
      }
      return { response, bytes };
    } catch (e) {
      if (e instanceof TypeError)
        throw Error(
          "The private file service could not finish. Keep the original PDF and check upload status before trying another upload.",
        );
      throw e;
    } finally {
      clearTimeout(deadline);
      if (transfer.current === controller) transfer.current = null;
    }
  };
  const run = async (action: () => Promise<void>, onError = fail) => {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      if (active.current) onError(e);
    } finally {
      gate.current = false;
      if (active.current) setBusy(false);
    }
  };
  const sharePlan = async (op: Share) => {
    const epoch = server.epoch;
    const user = await server.identity();
    if (!active.current || server.epoch !== epoch || user.id !== actor) throw new ServerError("401");
    remember("share", op);
    setShareReceipt("");
    try {
      await server.command(team, "web_plan_share", {
        p_practice_id: practice,
        p_operation_id: op.operation,
        p_expected_revision: op.revision,
        p_pdf_version_id: op.pdf,
      });
    } catch (e) {
      if (e instanceof ServerError && !e.uncertain) remember("share", null);
      throw e;
    }
    if (!active.current) return;
    remember("share", null);
    if (op.pdf) {
      setReady(null);
      setFileDrafts((versions) => versions.filter((v) => v.id !== op.pdf));
    }
    setShareReceipt("Plan saved to team.");
    await load();
  };
  const savePlan = (pdf: string | null) => run(() => sharePlan({ operation: id(), revision, pdf }));
  const finishUpload = async (ticket: Upload, saved: FileVersion) => {
    if (saved.id !== ticket.version || saved.status !== "ready" || saved.byte_count !== ticket.bytes ||
        !/^[a-f0-9]{64}$/.test(saved.sha256 ?? ""))
      throw Error("PDF validation could not be confirmed. Check upload status.");
    if (!active.current) return;
    setReady(saved);
    setFile(null);
    setTitle("");
    const op = ticket.teamSave ? { ...ticket.teamSave, pdf: saved.id } : null;
    // Persist the original share intent before releasing the upload receipt.
    if (op) remember("share", op);
    remember("upload", null);
    if (op) await sharePlan(op);
    else await load();
  };
  const reserve = async (ticket: Upload) => {
    try {
      return await server.command<FileVersion>(team, "file_reserve", {
        p_resource_id: ticket.resource,
        p_kind: "practice_plan",
        p_target_id: practice,
        p_operation_id: ticket.operation,
        p_declared_bytes: ticket.bytes,
        p_title: ticket.title,
        p_base_published_version_id: ticket.base,
      });
    } catch (e) {
      if (e instanceof ServerError && e.code === "P0001") {
        remember("upload", null);
        throw Error("PDF storage is unavailable. Keep the file or enter the activities in the practice plan.");
      }
      if (e instanceof ServerError && !e.uncertain) remember("upload", null);
      throw e;
    }
  };
  const startUpload = () =>
    run(async () => {
      if (!file || !title.trim() || upload || share || sessionBlocked) return;
      if (
        file.size < 1 ||
        file.size > 5 * 1024 * 1024 ||
        (file.type && file.type !== "application/pdf")
      )
        throw Error(
          "Choose a PDF no larger than 5 MB. The server checks its contents before it can be shared.",
        );
      const resources = await server.rows<{
        id: string;
        published_version_id: string | null;
      }>("file_resources", "id,published_version_id", {
        team_id: team,
        practice_id: practice,
        kind: "practice_plan",
      });
      const ticket: Upload = {
        operation: id(),
        resource: resources[0]?.id ?? id(),
        base: resources[0]?.published_version_id ?? null,
        bytes: file.size,
        title: title.trim(),
        teamSave: { operation: id(), revision },
      };
      remember("upload", ticket);
      const version = await reserve(ticket);
      ticket.version = version.id;
      remember("upload", ticket);
      const result = await request("/uploads/" + ticket.operation, file);
      const saved = JSON.parse(
        new TextDecoder().decode(result.bytes),
      ) as FileVersion;
      await finishUpload(ticket, saved);
    });
  const reconcile = () =>
    run(async () => {
      if (!upload) return;
      let ticket = upload;
      if (!ticket.version) {
        const versions = await server.rows<FileVersion>(
          "file_resource_versions",
          "id,revision,resource_id,status,sha256,byte_count",
          { team_id: team, operation_id: upload.operation },
        );
        if (versions.length !== 1)
          throw Error(
            "The upload reservation could not be found. Check again before starting a new upload.",
          );
        ticket = { ...upload, version: versions[0].id };
        remember("upload", ticket);
      }
      const result = await request(
        "/uploads/" + upload.operation + "/reconcile",
        null,
      );
      const saved = JSON.parse(
        new TextDecoder().decode(result.bytes),
      ) as FileVersion;
      await finishUpload(ticket, saved);
    });
  const openPDF = (plan: SharedPlan) =>
    run(async () => {
      const epoch = server.epoch;
      setRequestedPDF(plan);
      setReadFailed(false);
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = "";
      setPreview("");
      const op = id();
      await server.command(team, "file_delivery", {
        p_version_id: plan.pdf_version_id,
        p_operation_id: op,
      });
      const result = await request(
        "/files/" + plan.pdf_version_id + "?operation=" + op,
      );
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", result.bytes)),
      )
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("");
      if (
        result.response.headers.get("Content-Type")?.split(";")[0] !==
          "application/pdf" ||
        result.response.headers.get("X-TeamStats-SHA256") !== digest
      )
        throw Error(
          "The PDF did not match its saved receipt. It was not opened.",
        );
      if (!active.current || epoch !== server.epoch) return;
      previewRef.current = URL.createObjectURL(
        new Blob([result.bytes], { type: "application/pdf" }),
      );
      setPreview(previewRef.current);
    }, (e) => {
      if (e instanceof ServerError && ["401", "403", "42501"].includes(e.code)) return fail(e);
      setReadFailed(true);
    });
  const show = (plan: SharedPlan) => (
    <section className="shared-plan-version">
      <h4>
        {plan.kind === "pdf"
          ? "PDF plan"
          : (plan.builder?.title ?? "Practice plan")}{" "}
        · Shared version {plan.revision}
      </h4>
      <p>
        {new Date(plan.shared_at).toLocaleString()} ·{" "}
        {plan.is_current ? "Current shared plan" : "Earlier shared plan"}
      </p>
      {plan.kind === "pdf" ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void openPDF(plan)}
        >
          Open PDF version {plan.revision}
        </button>
      ) : (
        <>
          <p>{plan.builder?.date}{plan.builder?.protocol && <> · {plan.builder.protocol}</>}</p>
          <ol className="practice-agenda">
            {plan.builder?.plan.map((row, index) => {
              const name = shootingPlanName(row) || "Untitled activity";
              const record = plan.is_current && recordActivity?.(row);
              return (
                <li key={row.id}>
                  <div className="agenda-line">
                    <strong>{name}</strong>
                    {row.minutes && <span>{row.minutes} min</span>}
                  </div>
                  {row.instructions && <p>{row.instructions}</p>}
                  {record && (
                    <button
                      type="button"
                      aria-label={`Record at this hoop: ${name}, agenda item ${index + 1}`}
                      disabled={busy || sessionBlocked}
                      onClick={record}
                    >
                      Record at this hoop
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
          <button type="button" onClick={event => {
            const selected = event.currentTarget.closest(".shared-plan-version")!;
            selected.setAttribute("data-print-selected", "");
            const clear = () => selected.removeAttribute("data-print-selected");
            window.addEventListener("afterprint", clear, { once: true });
            try { window.print(); } catch (e) { clear(); throw e; }
          }}>
            Print shared plan / Save PDF
          </button>
          {onCopy && plan.builder && <button type="button" disabled={busy || sessionBlocked} onClick={()=>onCopy(plan.builder!)}>Copy plan to a new practice</button>}
        </>
      )}
    </section>
  );
  const historical = plans.filter(p => p.kind === "pdf" || !p.is_current || showCurrentBuilder);
  const recoveringFile = !!(upload || share || ready || fileDrafts.length);
  if (archiveOnly && !historical.length && !recoveringFile && !error) return null;
  const panel = (
    <section
      className="shared-practice-plan"
      id="shared-practice-plan"
      tabIndex={-1}
    >
      <div className="section-heading">
        {!archiveOnly && <h3>Shared practice plan</h3>}
        <button type="button" disabled={busy} onClick={() => void load()}>
          Refresh shared plan
        </button>
      </div>
      {editable && staffDraftPlan && <button type="button" disabled={busy || sessionBlocked || !loaded || !!share}
        onClick={() => void savePlan(null)}>Share saved plan</button>}
      {shareReceipt && <p role="status">{shareReceipt}</p>}
      {error && <Notice error>{error}</Notice>}
      {busy && <p role="status">Working with the practice plan…</p>}
      {!archiveOnly && loaded && !plans.some((plan) => plan.is_current) && (
        <Empty title="No shared plan yet">
          A coach or manager can add activities to the plan or share a practice PDF.
        </Empty>
      )}
      {plans
        .filter((p) => p.is_current && (!archiveOnly || historical.includes(p)))
        .map((p) => (
          <div key={p.id}>{show(p)}</div>
        ))}
      {readFailed && requestedPDF && (
        <Notice error>
          Couldn’t open PDF version {requestedPDF.revision}.{" "}
          <button type="button" disabled={busy} onClick={() => void openPDF(requestedPDF)}>Retry PDF version {requestedPDF.revision}</button>
        </Notice>
      )}
      {preview && requestedPDF && (
        <>
          <iframe
            className="plan-pdf"
            title="Shared practice plan PDF"
            src={preview}
          />
          <a href={preview} download={`teamstats-practice-plan-v${requestedPDF.revision}.pdf`}>
            Download PDF version {requestedPDF.revision}
          </a>
          <p className="muted">
            A downloaded copy remains on this device. Later access changes
            cannot recall it.
          </p>
        </>
      )}
      {editable && (!archiveOnly || recoveringFile) && (
        <>
          {share && (
            <Notice>
              Plan sharing is unconfirmed. Check the shared plan before another
              change.
              <button type="button" disabled={busy} onClick={() => void load()}>
                Check shared plan status
              </button>
              <button
                type="button"
                disabled={busy || sessionBlocked}
                onClick={() => void run(() => sharePlan(share))}
              >
                Retry same plan share
              </button>
            </Notice>
          )}
          <details>
            <summary>Upload a practice plan PDF</summary>
            <p>Choose a PDF up to 5 MB. Once checked, it will open from this practice for the team.</p>
            <label className="field">
              PDF plan title
              <input
                maxLength={120}
                value={title}
                disabled={busy || !!upload}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label className="field">
              Practice plan PDF · maximum 5 MB
              <input
                type="file"
                accept="application/pdf,.pdf"
                disabled={busy || !!upload}
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setReady(null);
                }}
              />
            </label>
            <button
              type="button"
              disabled={busy || sessionBlocked || !!upload || !!share || !file || !title.trim()}
              onClick={startUpload}
            >
              Save PDF to team
            </button>
            {upload && (
              <Notice>
                Upload outcome is not confirmed. Keep the original PDF; the
                selected file itself is not backed up here.
                {!upload.version && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const version = await reserve(upload);
                        remember("upload", { ...upload, version: version.id });
                        await load();
                      })
                    }
                  >
                    Retry same upload reservation
                  </button>
                )}
                <button type="button" disabled={busy || sessionBlocked} onClick={reconcile}>
                  Check PDF upload status
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const versions = await server.rows<FileVersion>(
                        "file_resource_versions",
                        "id,revision,resource_id,status,sha256,byte_count",
                        { team_id: team, operation_id: upload.operation },
                      );
                      if (
                        versions.length !== 1 ||
                        versions[0].status !== "failed"
                      )
                        throw Error(
                          "The previous upload is not confirmed failed. Check its status first.",
                        );
                      remember("upload", null);
                      setReady(null);
                    })
                  }
                >
                  Start another upload after confirmed failure
                </button>
              </Notice>
            )}
            {ready && fileDrafts.every((v) => v.id !== ready.id) && (
              <Notice>
                PDF uploaded and validated. It is not shared yet.
                <button
                  type="button"
                  disabled={busy || sessionBlocked || !!upload || !!share}
                  onClick={() => void savePlan(ready.id)}
                >
                  Save PDF to team
                </button>
              </Notice>
            )}
            {fileDrafts.map((v) => (
              <section key={v.id} aria-label="Validated PDF draft">
                <h4>{v.title || "Untitled PDF draft"}</h4>
                <p>Validated PDF draft · not shared</p>
                <button
                  type="button"
                  disabled={busy || sessionBlocked || !!upload || !!share}
                  onClick={() => void savePlan(v.id)}
                >
                  Save PDF to team
                </button>
              </section>
            ))}
          </details>
        </>
      )}
      {plans.some((plan) => !plan.is_current) && (
        <details>
          <summary>Earlier shared plans</summary>
          {plans
            .filter((p) => !p.is_current)
            .map((p) => (
              <div key={p.id}>{show(p)}</div>
            ))}
        </details>
      )}
    </section>
  );
  return archiveOnly ? <details className="practice-plan-archive">
    <summary>{recoveringFile ? "Recover practice plan" : "Saved plans and attachments"}</summary>
    {panel}
  </details> : panel;
}
