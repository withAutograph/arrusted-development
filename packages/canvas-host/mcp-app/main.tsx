// The canvas in a chat (MCP Apps): connect to the host, read the injected
// config, pair if needed, then mount the one canvas over the HTTP canvas
// client with the person's token. The canvas never calls tools through the
// host: those would run on the agent's connection. The frame keeps the design
// system's palette and takes only the host's fonts. Inline, the frame is as
// tall as its content (the App reports each size change to the host with
// `ui/notifications/size-changed`) and shows a compact canvas: title, as-of,
// unsaved changes and Save; Review, Comments and the other controls are in Full
// screen, where the frame fills the host's height. The person's selection and
// actions reach the model with `updateModelContext` (never a token or a code).
import { todayEffectiveDate } from "@autograph/generated-app-runtime/calendar";
import "./styles.css";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { App, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { Button } from "@autograph/components";
import {
  Canvas,
  DataImporter,
  type DataImporterPreviewPayload,
  type DataImporterPreviewResult,
  type DataImporterSavePayload,
  type DataImporterSaveResult,
  type DataImporterSource,
} from "@autograph/canvas";
import type { ImportMapping } from "@autograph/work-session-tools/import";
import { bootstrapBasicGrid } from "@modules/editable-grid/grid-basic";

import { createCanvasHttpClient } from "../client";
import type { CanvasActionResult } from "../protocol";
import { createFrameSession, type FrameSession } from "./client";
import { loadViewer, type Viewer } from "./viewer";
import { readFrameConfig, type CanvasFrameConfig } from "./config";
import { createModelContext, observedClient } from "./context";
import { PairingPanel } from "./pairing";
import { applyHostTheme } from "./theme";

type OpenedImportView = {
  kind: "import";
  openSeq: number;
  model: string;
  asOf: string;
  saveMode: "mainline" | "draft";
  initialSource?: DataImporterSource;
  initialMapping?: ImportMapping;
};

type OpenedView = { kind: "canvas"; sessionId: string } | OpenedImportView;

let nextImportOpenSeq = 0;

/** The view the agent's `open_canvas` / `create_session` / `open_importer` named. */
const openedViewOf = (structured: unknown, timeZone?: string): OpenedView | null => {
  if (!structured || typeof structured !== "object") return null;
  const record = structured as Record<string, unknown>;
  if (record.mode === "import" && typeof record.model === "string") {
    const asOf =
      typeof record.as_of === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(record.as_of)
        ? record.as_of
        : todayEffectiveDate(timeZone ?? "UTC");
    const saveMode = record.save_mode === "mainline" ? "mainline" : "draft";
    const rows = Array.isArray(record.rows) ? (record.rows as Record<string, string>[]) : undefined;
    const headers = Array.isArray(record.headers)
      ? record.headers.filter((header): header is string => typeof header === "string")
      : undefined;
    const initialSource =
      rows && rows.length > 0 && headers && headers.length > 0
        ? {
            fileName:
              typeof record.file_name === "string" && record.file_name.trim()
                ? record.file_name
                : "agent-import.csv",
            headers,
            rows,
          }
        : undefined;
    const initialMapping =
      record.mapping && typeof record.mapping === "object" && !Array.isArray(record.mapping)
        ? (record.mapping as ImportMapping)
        : undefined;
    return {
      kind: "import",
      openSeq: ++nextImportOpenSeq,
      model: record.model,
      asOf,
      saveMode,
      ...(initialSource ? { initialSource } : {}),
      ...(initialMapping ? { initialMapping } : {}),
    };
  }
  const id = record.session_id;
  return typeof id === "string" ? { kind: "canvas", sessionId: id } : null;
};

type ModelContext = ReturnType<typeof createModelContext>;

function FrameCanvas(props: {
  app: App;
  config: CanvasFrameConfig;
  session: FrameSession;
  sessionId: string | null;
  context: ModelContext;
  fullscreen: boolean;
}) {
  const { app, config, session, sessionId, context, fullscreen } = props;
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const client = useMemo(
    () =>
      observedClient(
        createCanvasHttpClient(
          {
            url: config.canvasUrl,
            bearer: session.bearer,
            // Streams are shared across tabs only within one signed-in identity.
            identity: () => {
              const who = session.identity();
              return who === null ? null : `${who.personId}:${who.organizationId}`;
            },
          },
          config.definition,
          {
            canApprove: viewer?.canApprove ?? false,
            canDraft: viewer?.canDraft ?? true,
            authors: viewer?.authors ?? false,
            ...(config.moneyDefaults === undefined ? {} : { moneyDefaults: config.moneyDefaults }),
          },
        ),
        (action, sentence) => context.action(action, sentence),
      ),
    [config, session, viewer, context],
  );
  // Loading the viewer: a refused sign-in returns to the sign-in panel; any
  // other failure is an explicit state with Try again, never a stuck Loading.
  const [attempt, setAttempt] = useState(0);
  const [openLinkFallback, setOpenLinkFallback] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    void loadViewer(config, session).then((loaded) => {
      if (cancelled) return;
      if (loaded.kind === "viewer") setViewer(loaded.viewer);
      else if (loaded.kind === "failed") setError(loaded.message);
    });
    return () => {
      cancelled = true;
    };
  }, [config, session, attempt]);
  if (error !== null)
    return (
      <div
        role="alert"
        className="flex flex-col items-start gap-[var(--space-3)] p-[var(--space-6)] text-[length:var(--text-body)] text-[var(--color-text-primary)]"
      >
        <p>{error}</p>
        <Button intent="secondary" size="sm" onClick={() => setAttempt((count) => count + 1)}>
          Try again
        </Button>
      </div>
    );
  if (viewer === null || sessionId === null)
    return (
      <p className="p-[var(--space-6)] text-[length:var(--text-body)] text-[var(--color-text-muted)]">
        {viewer === null ? "Loading…" : "Opening the session…"}
      </p>
    );
  const sessionWebUrl = `${config.webUrl.replace(/\/+$/u, "")}/${encodeURIComponent(sessionId)}`;
  const handleOpenInBrowser = async () => {
    setOpenLinkFallback(false);
    try {
      const result = await app.openLink({ url: sessionWebUrl });
      if (result?.isError) setOpenLinkFallback(true);
    } catch {
      setOpenLinkFallback(true);
    }
  };
  return (
    <Canvas
      client={client}
      compact={!fullscreen}
      headerActions={
        <div className="flex items-center gap-[var(--space-2)]">
          <Button intent="secondary" size="sm" onClick={() => void handleOpenInBrowser()}>
            Open in browser
          </Button>
          {openLinkFallback && (
            <span
              role="status"
              title={sessionWebUrl}
              className="max-w-[200px] truncate text-[length:var(--text-caption)] text-[var(--color-text-muted)]"
            >
              Open: {sessionWebUrl}
            </span>
          )}
          <FullScreenButton app={app} />
        </div>
      }
      sessionId={sessionId}
      onSelectionChange={context.select}
    />
  );
}

/** The host's context, as it changes. */
function useHostContext(app: App): McpUiHostContext | undefined {
  const [context, setContext] = useState(app.getHostContext());
  useEffect(() => hostContexts.subscribe(() => setContext(app.getHostContext())), [app]);
  return context;
}
const hostContexts = (() => {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    changed() {
      for (const listener of [...listeners]) listener();
    },
  };
})();

/** Full screen, or back, where the host offers both. */
function FullScreenButton({ app }: { app: App }) {
  const host = useHostContext(app);
  const modes = host?.availableDisplayModes ?? [];
  if (!modes.includes("fullscreen") || !modes.includes("inline")) return null;
  const full = host?.displayMode === "fullscreen";
  return (
    <Button
      className="shrink-0 whitespace-nowrap"
      data-display-mode-toggle
      intent="secondary"
      size="sm"
      onClick={() => void app.requestDisplayMode({ mode: full ? "inline" : "fullscreen" })}
    >
      {full ? "Exit full screen" : "Full screen"}
    </Button>
  );
}

async function callImportApi<T>(
  config: Pick<CanvasFrameConfig, "canvasUrl">,
  session: Pick<FrameSession, "bearer">,
  call: "import_preview" | "import_save",
  input: unknown,
): Promise<CanvasActionResult<T>> {
  const token = await session.bearer.token();
  if (token === null) {
    throw new Error("Sign in to continue.");
  }
  const response = await globalThis.fetch(config.canvasUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ call, input }),
    credentials: "omit",
  });
  if (response.status === 401) {
    session.bearer.refused(token);
    throw new Error("Session expired. Sign in again to continue.");
  }
  if (response.status >= 500) {
    throw new Error(
      call === "import_save"
        ? "Server error; retry the same save if its result is uncertain."
        : "Server error while checking preview. Try again.",
    );
  }
  const parsed = (await response.json().catch(() => null)) as CanvasActionResult<T> | null;
  if (!parsed || typeof parsed.ok !== "boolean") {
    throw new Error("Unexpected response from server.");
  }
  return parsed;
}

function FrameImporter(props: {
  app: App;
  config: CanvasFrameConfig;
  session: FrameSession;
  view: OpenedImportView;
  context: ModelContext;
  onLockChange?: (locked: boolean) => void;
}) {
  const { app, config, session, view, context, onLockChange } = props;
  const models = config.definition.models;
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const [viewerAttempt, setViewerAttempt] = useState(0);
  const [activeView, setActiveView] = useState<OpenedImportView>(view);
  const [modelId, setModelId] = useState(view.model);
  const [asOf, setAsOf] = useState(view.asOf);
  const [mode, setMode] = useState<"mainline" | "draft">(view.saveMode);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    onLockChange?.(locked);
  }, [locked, onLockChange]);

  useEffect(() => {
    return () => {
      onLockChange?.(false);
    };
  }, [onLockChange]);

  useEffect(() => {
    let cancelled = false;
    setViewerError(null);
    void loadViewer(config, session).then((loaded) => {
      if (cancelled) return;
      if (loaded.kind === "viewer") setViewer(loaded.viewer);
      else if (loaded.kind === "failed") setViewerError(loaded.message);
    });
    return () => {
      cancelled = true;
    };
  }, [config, session, viewerAttempt]);

  // Adopt a newer open_importer tool result only when not locked in a preview/save/retry.
  useEffect(() => {
    if (locked || activeView.openSeq === view.openSeq) return;
    setActiveView(view);
    setModelId(view.model);
    setAsOf(view.asOf);
    setMode(view.saveMode);
  }, [view, locked, activeView.openSeq]);

  const canApprove = viewer?.canApprove ?? false;
  const effectiveMode: "mainline" | "draft" = canApprove ? mode : "draft";

  if (viewerError !== null) {
    return (
      <div
        role="alert"
        className="flex flex-col items-start gap-[var(--space-3)] p-[var(--space-6)] text-[length:var(--text-body)] text-[var(--color-text-primary)]"
      >
        <p>{viewerError}</p>
        <Button intent="secondary" size="sm" onClick={() => setViewerAttempt((count) => count + 1)}>
          Try again
        </Button>
      </div>
    );
  }

  if (viewer === null) {
    return (
      <p className="p-[var(--space-6)] text-[length:var(--text-body)] text-[var(--color-text-muted)]">
        Loading…
      </p>
    );
  }

  const model = models.find((candidate) => candidate.id === modelId) ?? models[0];
  if (!model) {
    return (
      <p className="p-[var(--space-6)] text-[length:var(--text-body)] text-[var(--color-text-muted)]">
        No tables are available for import.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-[var(--space-3)] p-[var(--space-4)]" data-frame-importer>
      <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)] border-b border-border-subtle pb-[var(--space-3)]">
        <fieldset
          className="flex flex-wrap items-center gap-[var(--space-3)] text-xs"
          disabled={locked}
        >
          {models.length > 1 ? (
            <label className="flex items-center gap-1.5">
              <span className="font-medium text-text-muted">Table</span>
              <select
                aria-label="Table"
                className="rounded border border-border-strong bg-bg-surface px-2 py-1 text-xs"
                onChange={(event) => setModelId(event.target.value)}
                value={model.id}
              >
                {models.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="font-semibold text-text-primary">{model.name}</span>
          )}
          <label className="flex items-center gap-1.5">
            <span className="font-medium text-text-muted">Effective date</span>
            <input
              aria-label="Effective date"
              className="rounded border border-border-strong bg-bg-surface px-2 py-1 text-xs"
              onChange={(event) => setAsOf(event.target.value)}
              type="date"
              value={asOf}
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="font-medium text-text-muted">Save as</span>
            <select
              aria-label="Save as"
              className="rounded border border-border-strong bg-bg-surface px-2 py-1 text-xs"
              onChange={(event) => setMode(event.target.value as "mainline" | "draft")}
              value={effectiveMode}
            >
              <option value="draft">Drafts for review</option>
              {canApprove ? <option value="mainline">Apply directly</option> : null}
            </select>
          </label>
        </fieldset>
        <FullScreenButton app={app} />
      </div>
      <DataImporter
        asOf={asOf}
        initialMapping={activeView.initialMapping}
        initialSource={activeView.initialSource}
        key={activeView.openSeq}
        mode={effectiveMode}
        model={model}
        models={models}
        onComplete={(result) => {
          const suffix = result.changeSetId === undefined ? "" : ` (change ${result.changeSetId})`;
          context.action(
            "import",
            `Imported ${result.count} ${result.count === 1 ? "row" : "rows"} into ${model.name} (${effectiveMode})${suffix}.`,
          );
        }}
        onPreviewSummary={context.preview}
        onLockChange={setLocked}
        onPreview={async (
          payload: DataImporterPreviewPayload,
        ): Promise<DataImporterPreviewResult> => {
          const res = await callImportApi<DataImporterPreviewResult>(
            config,
            session,
            "import_preview",
            payload,
          );
          if (!res.ok) return { ok: false, error: res.error.message };
          return res.value;
        }}
        onSave={async (payload: DataImporterSavePayload): Promise<DataImporterSaveResult> => {
          const res = await callImportApi<{ count: number; changeSetId?: number | string }>(
            config,
            session,
            "import_save",
            payload,
          );
          if (!res.ok) {
            const stale =
              res.error.code === "version_conflict" || res.error.code === "tombstoned_record";
            return {
              ok: false,
              stale,
              error: stale
                ? "A record changed or was deleted after preview. Preview the rows again before saving."
                : res.error.message,
            };
          }
          if (typeof res.value?.count !== "number") {
            throw new Error("Unexpected response from server.");
          }
          return { ok: true, count: res.value.count, changeSetId: res.value.changeSetId };
        }}
      />
    </div>
  );
}

/** The view to show: the latest `open_canvas` / `create_session` / `open_importer` result. Heard from before `connect`. */
function createOpenedView(app: App, timeZone?: string) {
  let current: OpenedView | null = null;
  const listeners = new Set<() => void>();
  app.ontoolresult = (result) => {
    const next = openedViewOf(result.structuredContent, timeZone);
    if (next === null) return;
    if (
      next.kind === "canvas" &&
      current?.kind === "canvas" &&
      next.sessionId === current.sessionId
    )
      return;
    current = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => current,
  };
}

function FrameRoot(props: {
  app: App;
  config: CanvasFrameConfig;
  session: FrameSession;
  opened: ReturnType<typeof createOpenedView>;
  context: ModelContext;
}) {
  const { app, config, session, opened, context } = props;
  const [signedIn, setSignedIn] = useState(session.hasStoredSignIn());
  const view = useSyncExternalStore(opened.subscribe, opened.get);
  const [importerLocked, setImporterLocked] = useState(false);
  const [activeView, setActiveView] = useState<OpenedView | null>(view);

  useEffect(() => {
    if (importerLocked) return;
    setActiveView(view);
  }, [view, importerLocked]);
  // Token loss, or pairing again, shows the sign-in panel; the canvas, its
  // stream and what the model heard of this person's work are cleared.
  useEffect(
    () =>
      session.onChange((next) => {
        if (!next) {
          context.reset();
          setImporterLocked(false);
        }
        setSignedIn(next);
      }),
    [session, context],
  );
  const host = useHostContext(app);
  const fullscreen = host?.displayMode === "fullscreen";
  // Full screen fills the host's height; inline, the document is as tall as
  // its content and the App's auto-resize reports that height to the host.
  useEffect(() => {
    document.documentElement.dataset.displayMode = fullscreen ? "fullscreen" : "inline";
  }, [fullscreen]);
  if (!signedIn)
    return (
      <PairingPanel
        title={config.title}
        session={session}
        openLink={(url) => app.openLink({ url })}
      />
    );
  return (
    <div
      className={
        fullscreen
          ? "flex h-screen flex-col"
          : "flex min-h-[var(--size-editor-popover-md)] flex-col"
      }
      data-frame-canvas
    >
      {activeView?.kind === "import" ? (
        <FrameImporter
          app={app}
          config={config}
          context={context}
          onLockChange={setImporterLocked}
          session={session}
          view={activeView}
        />
      ) : (
        <FrameCanvas
          app={app}
          config={config}
          context={context}
          fullscreen={fullscreen}
          session={session}
          sessionId={activeView?.kind === "canvas" ? activeView.sessionId : null}
        />
      )}
    </div>
  );
}

async function main() {
  const config = readFrameConfig(document);
  const root = createRoot(document.getElementById("root")!);
  if (config === null) {
    root.render(
      <p className="p-[var(--space-6)] text-[length:var(--text-body)] text-[var(--color-text-muted)]">
        This canvas was served without its config.
      </p>,
    );
    return;
  }
  // Register MIT community AG Grid once; MIT AG Charts registers lazily on first chart render.
  bootstrapBasicGrid();
  // `autoResize` (the default, spelled out) sends `ui/notifications/size-changed`
  // whenever the document's content height changes.
  const app = new App(
    { name: "Autograph canvas", version: "1.0.0" },
    { availableDisplayModes: ["inline", "fullscreen"] },
    { autoResize: true },
  );
  app.onhostcontextchanged = (change) => {
    applyHostTheme(change);
    hostContexts.changed();
  };
  const opened = createOpenedView(app, config.definition.defaultTimeZone);
  const session = createFrameSession(config);
  const context = createModelContext({
    definition: config.definition,
    send: (update) => app.updateModelContext(update),
  });
  root.render(
    <FrameRoot app={app} config={config} context={context} opened={opened} session={session} />,
  );
  await app.connect();
  const host = app.getHostContext();
  if (host !== undefined) applyHostTheme(host);
  hostContexts.changed();
}

void main();
