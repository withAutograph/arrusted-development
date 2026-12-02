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
  const generation = useRef(0);
  const operationPending = useRef(false);
  const restoreFocus = useRef<"save" | "manage" | null>(null);
  const adapterRef = useRef(props.adapter);
  const saveTriggerRef = useRef<HTMLSpanElement | null>(null);
  const manageTriggerRef = useRef<HTMLSpanElement | null>(null);
  adapterRef.current = props.adapter;

  useEffect(() => {
    const currentGeneration = generation.current + 1;
    const currentAdapter = props.adapter;
    generation.current = currentGeneration;
    operationPending.current = false;
    restoreFocus.current = null;
    let active = true;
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
    loadViews(currentAdapter)
      .then(
        (next) => {
          if (
            active &&
            generation.current === currentGeneration &&
            adapterRef.current === currentAdapter
          ) {
            setViews(next);
          }
        },
        (reason: unknown) => {
          if (
            active &&
            generation.current === currentGeneration &&
            adapterRef.current === currentAdapter
          ) {
            setError(errorMessage(reason));
            setListLoadFailed(true);
          }
        },
      )
      .finally(() => {
        if (
          active &&
          generation.current === currentGeneration &&
          adapterRef.current === currentAdapter
        ) {
          setPending(false);
        }
      });
    return () => {
      active = false;
    };
  }, [props.adapter]);

  useEffect(() => {
    if (pending || saveOpen || manageOpen || !restoreFocus.current) return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    const anchor =
      target === "save"
        ? saveTriggerRef.current
        : (manageTriggerRef.current ?? saveTriggerRef.current);
    anchor?.querySelector("button")?.focus();
  }, [manageOpen, pending, saveOpen]);

  useEffect(() => {
    if (!selectedId) {
      setViewQuery("");
      return;
    }
    setViewQuery(views.find((view) => view.id === selectedId)?.name ?? "");
  }, [selectedId, views]);

  const run = async (operation: () => Promise<void>, success: string) => {
    if (pending || operationPending.current) return false;
    const currentGeneration = generation.current;
    const currentAdapter = props.adapter;
    operationPending.current = true;
    setPending(true);
    setError("");
    setMessage("");
    let loadingViews = false;
    try {
      await operation();
      loadingViews = true;
      const next = await loadViews(currentAdapter);
      if (generation.current !== currentGeneration || adapterRef.current !== currentAdapter) {
        return false;
      }
      setListLoadFailed(false);
      setViews(next);
      setSelectedId((current) => (next.some((view) => view.id === current) ? current : ""));
      setMessage(success);
      return true;
    } catch (reason) {
      if (generation.current === currentGeneration && adapterRef.current === currentAdapter) {
        if (loadingViews) setListLoadFailed(true);
        setError(errorMessage(reason));
      }
      return false;
    } finally {
      if (generation.current === currentGeneration && adapterRef.current === currentAdapter) {
        operationPending.current = false;
        setPending(false);
      }
    }
  };

  const selected = views.find((view) => view.id === selectedId);

  const closeSave = () => {
    restoreFocus.current = "save";
    setSaveOpen(false);
  };

  const closeManage = () => {
    restoreFocus.current = "manage";
    setManageOpen(false);
  };

  const loadSelectedView = async (id: string) => {
    const view = views.find((candidate) => candidate.id === id);
    if (!view || pending || operationPending.current) return;
    const currentGeneration = generation.current;
    const currentAdapter = props.adapter;
    operationPending.current = true;
    setPending(true);
    setError("");
    setMessage("");
    try {
      await props.onStateChange(view.state);
      if (generation.current === currentGeneration && adapterRef.current === currentAdapter) {
        setSelectedId(id);
        setViewQuery(view.name);
        setMessage("View loaded.");
      }
    } catch (reason) {
      if (generation.current === currentGeneration && adapterRef.current === currentAdapter) {
        setError(errorMessage(reason));
      }
    } finally {
      if (generation.current === currentGeneration && adapterRef.current === currentAdapter) {
        operationPending.current = false;
        setPending(false);
      }
    }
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
            <span className="font-[var(--font-weight-regular)] text-[var(--color-text-muted)]">
              Modified
            </span>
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
            void run(
              () =>
                props.adapter.save(
                  validateSavedTableView({
                    id: props.createId(),
                    name: saveName,
                    state: props.state,
                  }),
                ),
              "View saved.",
            ).then((saved) => {
              if (saved) {
                setSaveName("");
                closeSave();
              }
            });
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
            void run(() => {
              const renamed = validateSavedTableView({ ...selected, name: manageName });
              return props.adapter.rename(renamed.id, renamed.name);
            }, "View renamed.").then((renamed) => {
              if (renamed) closeManage();
            });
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
                void run(() => props.adapter.delete(selected.id), "View deleted.").then(
                  (deleted) => {
                    if (deleted) closeManage();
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
        <p role="alert" className="text-[var(--color-status-danger)]">
          {error}
        </p>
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
  return JSON.stringify(left) === JSON.stringify(right);
}
