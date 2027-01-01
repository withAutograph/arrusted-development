"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { ConfirmButton } from "../components/ConfirmButton";
import { TextField } from "../components/FormControls";
import { BodyPortalPopover } from "../components/Overlays";
import { SearchableListbox } from "../components/searchable-listbox";
import {
  validateSavedTableView,
  type SavedTableView,
  type TableViewAdapter,
  type TableViewState,
} from "./TableView";

export type TableViewManagerProps = {
  adapter: TableViewAdapter;
  state: TableViewState;
  onStateChange: (state: TableViewState) => void | Promise<void>;
  createId: () => string;
};

export function TableViewManager(props: TableViewManagerProps) {
  const [views, setViews] = useState<SavedTableView[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [viewQuery, setViewQuery] = useState("");
  const [saveName, setSaveName] = useState("");
  const [manageName, setManageName] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [listLoadFailed, setListLoadFailed] = useState(false);
  const [pending, setPending] = useState(true);

  const sessionRef = useRef(0);
  const busyRef = useRef(false);
  const restoreFocusRef = useRef<"save" | "manage" | null>(null);
  const saveTriggerRef = useRef<HTMLSpanElement | null>(null);
  const manageTriggerRef = useRef<HTMLSpanElement | null>(null);

  const isCurrent = (session: number) => sessionRef.current === session;

  const startBusy = (): number | null => {
    if (pending || busyRef.current) return null;
    busyRef.current = true;
    setPending(true);
    setError("");
    setMessage("");
    return sessionRef.current;
  };

  const endBusy = (session: number) => {
    if (!isCurrent(session)) return;
    busyRef.current = false;
    setPending(false);
  };

  useEffect(() => {
    const session = sessionRef.current + 1;
    sessionRef.current = session;
    busyRef.current = false;
    restoreFocusRef.current = null;
    setViews([]);
    setSelectedId("");
    setViewQuery("");
    setSaveName("");
    setManageName("");
    setSaveOpen(false);
    setManageOpen(false);
    setMessage("");
    setError("");
    setListLoadFailed(false);
    setPending(true);

    void loadViews(props.adapter)
      .then(
        (next) => {
          if (isCurrent(session)) setViews(next);
        },
        (reason: unknown) => {
          if (isCurrent(session)) {
            setError(errorMessage(reason));
            setListLoadFailed(true);
          }
        },
      )
      .finally(() => {
        if (isCurrent(session)) setPending(false);
      });

    return () => {
      sessionRef.current += 1;
    };
  }, [props.adapter]);

  useEffect(() => {
    if (pending || saveOpen || manageOpen || !restoreFocusRef.current) return;
    const target = restoreFocusRef.current;
    restoreFocusRef.current = null;
    const anchor =
      target === "save"
        ? saveTriggerRef.current
        : (manageTriggerRef.current ?? saveTriggerRef.current);
    anchor?.querySelector("button")?.focus();
  }, [manageOpen, pending, saveOpen]);

  useEffect(() => {
    setViewQuery(selectedId ? (views.find((view) => view.id === selectedId)?.name ?? "") : "");
  }, [selectedId, views]);

  const applyLoadedViews = (next: SavedTableView[]) => {
    setListLoadFailed(false);
    setViews(next);
    setSelectedId((current) => (next.some((view) => view.id === current) ? current : ""));
  };

  const refreshViews = async () => {
    const session = startBusy();
    if (session === null) return;
    try {
      const next = await loadViews(props.adapter);
      if (isCurrent(session)) applyLoadedViews(next);
    } catch (reason) {
      if (isCurrent(session)) {
        setListLoadFailed(true);
        setError(errorMessage(reason));
      }
    } finally {
      endBusy(session);
    }
  };

  const runMutation = async (
    operation: () => Promise<void>,
    success: string,
    onMutated?: () => void,
  ) => {
    const session = startBusy();
    if (session === null) return;
    try {
      await operation();
    } catch (reason) {
      if (isCurrent(session)) setError(errorMessage(reason));
      endBusy(session);
      return;
    }
    if (!isCurrent(session)) return;

    // Mutation succeeded: close/reset mutation UI before refreshing so a refresh
    // error cannot trick the user into re-submitting a completed write.
    onMutated?.();

    try {
      const next = await loadViews(props.adapter);
      if (!isCurrent(session)) return;
      applyLoadedViews(next);
      setMessage(success);
    } catch (reason) {
      if (isCurrent(session)) {
        setListLoadFailed(true);
        setMessage(success);
        setError(`Saved views could not be refreshed: ${errorMessage(reason)}`);
      }
    } finally {
      endBusy(session);
    }
  };

  const loadSelectedView = async (id: string) => {
    const view = views.find((candidate) => candidate.id === id);
    if (!view) return;
    const session = startBusy();
    if (session === null) return;
    try {
      await props.onStateChange(view.state);
      if (isCurrent(session)) {
        setSelectedId(id);
        setViewQuery(view.name);
        setMessage("View loaded.");
      }
    } catch (reason) {
      if (isCurrent(session)) setError(errorMessage(reason));
    } finally {
      endBusy(session);
    }
  };

  const selected = views.find((view) => view.id === selectedId);

  const closeSave = () => {
    restoreFocusRef.current = "save";
    setSaveOpen(false);
  };

  const closeManage = () => {
    restoreFocusRef.current = "manage";
    setManageOpen(false);
  };

  return (
    <section
      aria-label="Saved table views"
      className="flex flex-wrap items-end gap-[var(--space-2)] rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] p-[var(--space-3)]"
    >
      <div className="flex w-64 max-w-full flex-col gap-[var(--space-1)] text-[length:var(--text-caption)] font-[var(--font-weight-semibold)]">
        <span className="flex items-center gap-[var(--space-2)]">
          Saved view
          {selected && !tableViewStatesEqual(selected.state, props.state) ? (
            <span className="font-normal text-[var(--color-text-muted)]">Modified</span>
          ) : null}
        </span>
        <SearchableListbox
          ariaLabel="Saved view"
          value={selected ?? null}
          query={viewQuery}
          disabled={pending}
          loading={pending}
          options={views.map((view) => ({
            value: view,
            label: view.name,
            searchText: view.name,
          }))}
          getOptionKey={(view) => view.id}
          placeholder="Search saved views"
          emptyMessage={
            listLoadFailed
              ? "Unable to load saved views."
              : views.length === 0
                ? "No saved views yet. Use Save view to create one."
                : "No saved views match your search."
          }
          onQueryChange={setViewQuery}
          onValueChange={(view) => void loadSelectedView(view.id)}
        />
      </div>
      <span ref={saveTriggerRef} className="inline-flex">
        <Button
          size="sm"
          disabled={pending}
          aria-expanded={saveOpen}
          onClick={() => {
            setManageOpen(false);
            setSaveOpen(true);
            setError("");
            setMessage("");
          }}
        >
          Save view
        </Button>
      </span>
      {selected ? (
        <span ref={manageTriggerRef} className="inline-flex">
          <Button
            size="sm"
            disabled={pending}
            aria-expanded={manageOpen}
            onClick={() => {
              setSaveOpen(false);
              setManageName(selected.name);
              setManageOpen(true);
              setError("");
              setMessage("");
            }}
          >
            Manage view
          </Button>
        </span>
      ) : null}
      <BodyPortalPopover
        anchorRef={saveTriggerRef}
        open={saveOpen}
        onClose={closeSave}
        ariaLabel="Save view"
        align="start"
      >
        <form
          className="flex w-[min(22rem,calc(100vw-1rem))] flex-col gap-[var(--space-3)] p-[var(--space-3)]"
          onSubmit={(event) => {
            event.preventDefault();
            void runMutation(
              () =>
                props.adapter.save(
                  validateSavedTableView({
                    id: props.createId(),
                    name: saveName,
                    state: props.state,
                  }),
                ),
              "View saved.",
              () => {
                setSaveName("");
                closeSave();
              },
            );
          }}
        >
          <label className="flex flex-col gap-[var(--space-1)] text-[length:var(--text-caption)] font-[var(--font-weight-semibold)]">
            View name
            <TextField
              autoFocus
              size="sm"
              value={saveName}
              disabled={pending}
              onValueChange={setSaveName}
            />
          </label>
          <div className="flex justify-end gap-[var(--space-2)]">
            <Button size="sm" disabled={pending} onClick={closeSave}>
              Cancel
            </Button>
            <Button size="sm" intent="primary" type="submit" disabled={pending}>
              Save
            </Button>
          </div>
        </form>
      </BodyPortalPopover>
      <BodyPortalPopover
        anchorRef={manageTriggerRef}
        open={manageOpen}
        onClose={closeManage}
        ariaLabel="Manage view"
        align="start"
      >
        <form
          className="flex w-[min(22rem,calc(100vw-1rem))] flex-col gap-[var(--space-3)] p-[var(--space-3)]"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selected) return;
            void runMutation(
              () => {
                const renamed = validateSavedTableView({ ...selected, name: manageName });
                return props.adapter.rename(renamed.id, renamed.name);
              },
              "View renamed.",
              closeManage,
            );
          }}
        >
          <label className="flex flex-col gap-[var(--space-1)] text-[length:var(--text-caption)] font-[var(--font-weight-semibold)]">
            View name
            <TextField
              autoFocus
              size="sm"
              value={manageName}
              disabled={pending}
              onValueChange={setManageName}
            />
          </label>
          <div className="flex flex-wrap justify-end gap-[var(--space-2)]">
            <ConfirmButton
              size="sm"
              intent="danger"
              disabled={pending || !selected}
              idleLabel="Delete"
              confirmLabel="Confirm delete?"
              onConfirm={() => {
                if (!selected) return;
                const deletedId = selected.id;
                void runMutation(
                  () => props.adapter.delete(deletedId),
                  "View deleted.",
                  () => {
                    setViews((current) => current.filter((view) => view.id !== deletedId));
                    setSelectedId("");
                    setViewQuery("");
                    closeManage();
                  },
                );
              }}
            />
            <Button size="sm" disabled={pending} onClick={closeManage}>
              Cancel
            </Button>
            <Button size="sm" intent="primary" type="submit" disabled={pending || !selected}>
              Rename
            </Button>
          </div>
        </form>
      </BodyPortalPopover>
      {message ? <p role="status">{message}</p> : null}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-[var(--space-2)]">
          <p className="m-0 text-[var(--color-status-danger)]">{error}</p>
          {listLoadFailed ? (
            <Button size="xs" disabled={pending} onClick={() => void refreshViews()}>
              Refresh views
            </Button>
          ) : null}
        </div>
      ) : null}
      {!pending && !error && !listLoadFailed && views.length === 0 ? (
        <p className="basis-full text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
          No saved views yet. Use Save view to create one.
        </p>
      ) : null}
      <p className="basis-full text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
        Browser adapters save UI preferences on this device. The host controls other storage.
      </p>
    </section>
  );
}

function errorMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

async function loadViews(adapter: TableViewAdapter) {
  return (await adapter.list()).map((view) => validateSavedTableView(view));
}

function tableViewStatesEqual(left: TableViewState, right: TableViewState) {
  const parts = (view: TableViewState) => [
    view.filters,
    view.filterMatch ?? "all",
    view.sort,
    view.visibleColumnIds,
  ];
  return JSON.stringify(parts(left)) === JSON.stringify(parts(right));
}
