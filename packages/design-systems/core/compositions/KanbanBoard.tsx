import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";

import { Avatar } from "../components/Avatar";
import { IconButton } from "../components/Button";
import { Badge } from "../components/Display";
import { BodyPortalPopover } from "../components/Overlays";
import { cx, focusRing } from "../components/utils";
import { Check, EllipsisHorizontal, ExclamationTriangle } from "../icons";
import type {
  KanbanBoardSpec,
  KanbanCardSpec,
  KanbanColumnSpec,
  KanbanTone,
} from "./KanbanBoard.validation";
import type { CompositionSpec } from "./spec";

export type {
  KanbanBadgeSpec,
  KanbanBoardSpec,
  KanbanCardSpec,
  KanbanColumnSpec,
  KanbanTone,
} from "./KanbanBoard.validation";

/**
 * A move the user asked for. `toIndex` is the index the card takes in the
 * destination column once the host removes it from its source column.
 */
export type KanbanMove = {
  cardId: string;
  fromColumnId: string;
  toColumnId: string;
  toIndex: number;
};

export type KanbanBoardProps = {
  columns: KanbanColumnSpec[];
  /** The host applies the move to its own data. Without it the board is read-only. */
  onMoveCard?: (move: KanbanMove) => void;
  /** Runs when the user clicks a card or presses Enter on it. */
  onCardOpen?: (cardId: string) => void;
  /** The accessible name of the board region. */
  ariaLabel?: string;
  /** The text an empty column shows. */
  emptyLabel?: string;
  className?: string;
};

/** Applies a move to a copy of the columns. Hosts can use it as their reducer. */
export function applyKanbanMove(columns: KanbanColumnSpec[], move: KanbanMove): KanbanColumnSpec[] {
  let moved: KanbanCardSpec | undefined;
  const without = columns.map((column) => {
    if (column.id !== move.fromColumnId) return column;
    const cards = column.cards.filter((card) => {
      if (card.id !== move.cardId) return true;
      moved = card;
      return false;
    });
    return { ...column, cards };
  });
  const card = moved;
  if (!card || !columns.some((column) => column.id === move.toColumnId)) return columns;
  return without.map((column) => {
    if (column.id !== move.toColumnId) return column;
    const cards = [...column.cards];
    cards.splice(clamp(move.toIndex, 0, cards.length), 0, card);
    return { ...column, cards };
  });
}

type CardPosition = { columnIndex: number; index: number };

type Lift = {
  cardId: string;
  fromColumnId: string;
  fromIndex: number;
  columnId: string;
  index: number;
};

type DropTarget = { columnId: string; index: number; lineTop: number | null };

type PointerSession = {
  cardId: string;
  fromColumnId: string;
  fromIndex: number;
  pointerType: string;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  width: number;
  active: boolean;
  holdTimer: ReturnType<typeof setTimeout> | null;
  target: DropTarget | null;
  cleanup: () => void;
};

type DragView = {
  cardId: string;
  fromColumnId: string;
  width: number;
  x: number;
  y: number;
  target: DropTarget | null;
};

const DRAG_THRESHOLD = 4;
const TOUCH_HOLD_MS = 220;
const TOUCH_SLOP = 8;
const AUTOSCROLL_EDGE = 56;
const AUTOSCROLL_STEP = 14;

const toneDotClass: Record<KanbanTone, string> = {
  neutral: "bg-[var(--color-text-disabled)]",
  info: "bg-[var(--color-status-info)]",
  success: "bg-[var(--color-status-success)]",
  warning: "bg-[var(--color-status-warning)]",
  danger: "bg-[var(--color-status-danger)]",
};

/**
 * A board of columns and cards. The host owns the data: the board reports a
 * move through `onMoveCard` and renders whatever columns the host passes back.
 * Pointer drag, a keyboard lift (Space, arrows, Space, Escape) and a "Move to"
 * menu on each card all produce the same move.
 */
export function KanbanBoard(props: KanbanBoardProps) {
  const {
    columns,
    onMoveCard,
    onCardOpen,
    ariaLabel = "Board",
    emptyLabel = "No cards",
    className,
  } = props;
  const movable = Boolean(onMoveCard);
  const baseId = useId();
  const instructionsId = `${baseId}-instructions`;

  const [lift, setLift] = useState<Lift | null>(null);
  const [dragView, setDragView] = useState<DragView | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const surfaces = useRef(new Map<string, HTMLElement>());
  const columnElements = useRef(new Map<string, HTMLElement>());
  const listElements = useRef(new Map<string, HTMLElement>());
  const session = useRef<PointerSession | null>(null);
  const suppressClick = useRef(false);
  const restoreFocusId = useRef<string | null>(null);
  const latest = useRef({ columns });
  useEffect(() => {
    latest.current = { columns };
  });

  // A lift ends when the host removes the card or makes the board read-only.
  const activeLift = lift && movable && findCard(columns, lift.cardId) ? lift : null;
  const displayColumns = activeLift
    ? applyKanbanMove(columns, {
        cardId: activeLift.cardId,
        fromColumnId: activeLift.fromColumnId,
        toColumnId: activeLift.columnId,
        toIndex: activeLift.index,
      })
    : columns;

  // The lifted card remounts when it crosses columns. Keep focus on it, and
  // find it again after the host re-renders a moved card.
  useLayoutEffect(() => {
    const id = activeLift?.cardId ?? restoreFocusId.current;
    if (!id) return;
    const element = surfaces.current.get(id);
    if (!element) return;
    const active = document.activeElement;
    if (activeLift) {
      if (active !== element) element.focus({ preventScroll: true });
      // Bring the whole destination column into view. Focus alone scrolls only
      // far enough to show an edge, and the phone snap points then pull back.
      columnElements.current
        .get(activeLift.columnId)
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      element.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return;
    }
    // One attempt per move, so a later click elsewhere keeps its focus.
    restoreFocusId.current = null;
    if (active !== element && (!active || active === document.body)) element.focus();
  });

  useEffect(() => {
    if (!activeLift) return;
    function cancelOnOutsidePointer(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && surfaces.current.get(activeLift!.cardId)?.contains(target)) {
        return;
      }
      setLift(null);
      setAnnouncement("Move cancelled.");
    }
    document.addEventListener("pointerdown", cancelOnOutsidePointer, true);
    return () => document.removeEventListener("pointerdown", cancelOnOutsidePointer, true);
  }, [activeLift]);

  useEffect(() => () => session.current?.cleanup(), []);

  function cardTitle(cardId: string) {
    const position = findCard(columns, cardId);
    if (!position) return cardId;
    return columns[position.columnIndex]?.cards[position.index]?.title ?? cardId;
  }

  function positionText(source: KanbanColumnSpec[], columnId: string, index: number) {
    const column = source.find((item) => item.id === columnId);
    const total = column?.cards.length ?? 0;
    return `position ${index + 1} of ${total} in ${column?.title ?? columnId}`;
  }

  function commitMove(move: KanbanMove, verb: "Dropped" | "Moved") {
    const title = cardTitle(move.cardId);
    const from = findCard(columns, move.cardId);
    const unchanged =
      from && columns[from.columnIndex]?.id === move.toColumnId && from.index === move.toIndex;
    restoreFocusId.current = move.cardId;
    if (unchanged) {
      setAnnouncement(
        `${verb} ${title}. It stays in ${positionText(columns, move.toColumnId, move.toIndex)}.`,
      );
      return;
    }
    const after = applyKanbanMove(columns, move);
    setAnnouncement(`${verb} ${title} to ${positionText(after, move.toColumnId, move.toIndex)}.`);
    onMoveCard?.(move);
  }

  // Keyboard ------------------------------------------------------------------

  function focusNeighbour(cardId: string, key: string) {
    const position = findCard(displayColumns, cardId);
    if (!position) return false;
    const { columnIndex, index } = position;
    let next: KanbanCardSpec | undefined;
    if (key === "ArrowUp") next = displayColumns[columnIndex]?.cards[index - 1];
    if (key === "ArrowDown") next = displayColumns[columnIndex]?.cards[index + 1];
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const step = key === "ArrowLeft" ? -1 : 1;
      for (let c = columnIndex + step; c >= 0 && c < displayColumns.length; c += step) {
        const cards = displayColumns[c]?.cards ?? [];
        if (cards.length === 0) continue;
        next = cards[Math.min(index, cards.length - 1)];
        break;
      }
    }
    if (!next) return false;
    surfaces.current.get(next.id)?.focus();
    return true;
  }

  function onSurfaceKeyDown(event: ReactKeyboardEvent<HTMLElement>, card: KanbanCardSpec) {
    if (activeLift && activeLift.cardId === card.id) {
      handleLiftedKey(event, activeLift);
      return;
    }
    if (event.key === " " && movable) {
      event.preventDefault();
      const position = findCard(columns, card.id);
      const column = position ? columns[position.columnIndex] : undefined;
      if (!position || !column) return;
      setLift({
        cardId: card.id,
        fromColumnId: column.id,
        fromIndex: position.index,
        columnId: column.id,
        index: position.index,
      });
      setAnnouncement(
        `Picked up ${card.title}. It is in ${positionText(columns, column.id, position.index)}. Use the arrow keys to move it, Space to drop it, or Escape to cancel.`,
      );
      return;
    }
    if (event.key === "Enter" && event.currentTarget.tagName !== "A") {
      if (onCardOpen) {
        event.preventDefault();
        onCardOpen(card.id);
      }
      return;
    }
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
      if (focusNeighbour(card.id, event.key)) event.preventDefault();
    }
  }

  function handleLiftedKey(event: ReactKeyboardEvent<HTMLElement>, current: Lift) {
    const key = event.key;
    if (key === "Tab") {
      setLift(null);
      setAnnouncement(
        `Move cancelled. ${cardTitle(current.cardId)} returned to ${positionText(columns, current.fromColumnId, current.fromIndex)}.`,
      );
      return;
    }
    event.preventDefault();
    if (key === "Escape") {
      setLift(null);
      restoreFocusId.current = current.cardId;
      setAnnouncement(
        `Move cancelled. ${cardTitle(current.cardId)} returned to ${positionText(columns, current.fromColumnId, current.fromIndex)}.`,
      );
      return;
    }
    if (key === " " || key === "Enter") {
      setLift(null);
      commitMove(
        {
          cardId: current.cardId,
          fromColumnId: current.fromColumnId,
          toColumnId: current.columnId,
          toIndex: current.index,
        },
        "Dropped",
      );
      return;
    }
    const columnIndex = columns.findIndex((column) => column.id === current.columnId);
    const lengthWithout = (column: KanbanColumnSpec | undefined) =>
      (column?.cards ?? []).filter((card) => card.id !== current.cardId).length;
    let next: Lift | null = null;
    if (key === "ArrowUp" && current.index > 0) {
      next = { ...current, index: current.index - 1 };
    }
    if (key === "ArrowDown" && current.index < lengthWithout(columns[columnIndex])) {
      next = { ...current, index: current.index + 1 };
    }
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const target = columns[columnIndex + (key === "ArrowLeft" ? -1 : 1)];
      if (target) {
        next = {
          ...current,
          columnId: target.id,
          index: Math.min(current.index, lengthWithout(target)),
        };
      }
    }
    if (!next) return;
    setLift(next);
    const preview = applyKanbanMove(columns, {
      cardId: next.cardId,
      fromColumnId: next.fromColumnId,
      toColumnId: next.columnId,
      toIndex: next.index,
    });
    setAnnouncement(
      `${cardTitle(next.cardId)} is now in ${positionText(preview, next.columnId, next.index)}.`,
    );
  }

  // Pointer -------------------------------------------------------------------

  function computeTarget(clientX: number, clientY: number, cardId: string): DropTarget | null {
    let best: { id: string; distance: number } | null = null;
    for (const column of latest.current.columns) {
      const element = columnElements.current.get(column.id);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      const distance =
        clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
      if (!best || distance < best.distance) best = { id: column.id, distance };
    }
    if (!best) return null;
    const list = listElements.current.get(best.id);
    if (!list) return { columnId: best.id, index: 0, lineTop: null };
    const cards = Array.from(list.querySelectorAll<HTMLElement>("[data-kanban-card]")).filter(
      (element) => element.dataset.kanbanCard !== cardId,
    );
    const rects = cards.map((element) => element.getBoundingClientRect());
    let index = rects.findIndex((rect) => clientY < rect.top + rect.height / 2);
    if (index === -1) index = rects.length;
    const listTop = list.getBoundingClientRect().top;
    const gap = 4;
    let line: number | null = null;
    if (rects.length > 0) {
      if (index === 0) line = rects[0]!.top - gap;
      else if (index === rects.length) line = rects[rects.length - 1]!.bottom + gap;
      else line = (rects[index - 1]!.bottom + rects[index]!.top) / 2;
    }
    return { columnId: best.id, index, lineTop: line === null ? null : line - listTop };
  }

  function endSession() {
    const current = session.current;
    if (!current) return;
    current.cleanup();
    session.current = null;
    setDragView(null);
  }

  function onSurfacePointerDown(event: ReactPointerEvent<HTMLElement>, card: KanbanCardSpec) {
    if (!movable || activeLift || event.button !== 0 || session.current) return;
    const position = findCard(columns, card.id);
    const column = position ? columns[position.columnIndex] : undefined;
    if (!position || !column) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const body = document.body;
    const previousCursor = body.style.cursor;
    const previousSelect = body.style.userSelect;

    const activate = (x: number, y: number) => {
      const current = session.current;
      if (!current || current.active) return;
      current.active = true;
      body.style.cursor = "grabbing";
      body.style.userSelect = "none";
      setDragView({
        cardId: current.cardId,
        fromColumnId: current.fromColumnId,
        width: current.width,
        x: x - current.offsetX,
        y: y - current.offsetY,
        target: null,
      });
      setAnnouncement(`Picked up ${card.title}.`);
    };

    const onMove = (moveEvent: PointerEvent) => {
      const current = session.current;
      if (!current) return;
      const dx = moveEvent.clientX - current.startX;
      const dy = moveEvent.clientY - current.startY;
      if (!current.active) {
        if (current.pointerType === "touch") {
          if (Math.hypot(dx, dy) > TOUCH_SLOP) endSession();
          return;
        }
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        activate(moveEvent.clientX, moveEvent.clientY);
      }
      const overlay = overlayRef.current;
      if (overlay) {
        overlay.style.transform = `translate3d(${moveEvent.clientX - current.offsetX}px, ${moveEvent.clientY - current.offsetY}px, 0)`;
      }
      autoscroll(moveEvent.clientX);
      const target = computeTarget(moveEvent.clientX, moveEvent.clientY, current.cardId);
      const previous = current.target;
      if (
        previous?.columnId === target?.columnId &&
        previous?.index === target?.index &&
        previous?.lineTop === target?.lineTop
      ) {
        return;
      }
      current.target = target;
      setDragView((view) => (view ? { ...view, target } : view));
    };

    const onUp = () => {
      const current = session.current;
      if (!current) return;
      if (current.active) {
        suppressClick.current = true;
        setTimeout(() => {
          suppressClick.current = false;
        }, 0);
        const target = current.target;
        if (target) {
          commitMove(
            {
              cardId: current.cardId,
              fromColumnId: current.fromColumnId,
              toColumnId: target.columnId,
              toIndex: target.index,
            },
            "Dropped",
          );
        }
      }
      endSession();
    };

    const onCancel = () => {
      const current = session.current;
      if (current?.active) setAnnouncement(`Move cancelled. ${card.title} returned to its place.`);
      endSession();
    };

    const onKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape" || !session.current?.active) return;
      keyEvent.preventDefault();
      onCancel();
    };

    // A touch drag has to stop the page from scrolling under the finger.
    const onTouchMove = (touchEvent: TouchEvent) => {
      if (session.current?.active) touchEvent.preventDefault();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("touchmove", onTouchMove, { passive: false });

    session.current = {
      cardId: card.id,
      fromColumnId: column.id,
      fromIndex: position.index,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      active: false,
      target: null,
      holdTimer:
        event.pointerType === "touch"
          ? setTimeout(() => activate(event.clientX, event.clientY), TOUCH_HOLD_MS)
          : null,
      cleanup: () => {
        const current = session.current;
        if (current?.holdTimer) clearTimeout(current.holdTimer);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("touchmove", onTouchMove);
        body.style.cursor = previousCursor;
        body.style.userSelect = previousSelect;
      },
    };
  }

  function autoscroll(clientX: number) {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    if (clientX < rect.left + AUTOSCROLL_EDGE) scroller.scrollLeft -= AUTOSCROLL_STEP;
    else if (clientX > rect.right - AUTOSCROLL_EDGE) scroller.scrollLeft += AUTOSCROLL_STEP;
  }

  function onSurfaceClick(event: ReactMouseEvent<HTMLElement>, card: KanbanCardSpec) {
    if (suppressClick.current) {
      event.preventDefault();
      return;
    }
    if (activeLift) return;
    onCardOpen?.(card.id);
  }

  function onMenuMove(move: KanbanMove) {
    setLift(null);
    commitMove(move, "Moved");
  }

  const hasFocusableCards =
    movable ||
    Boolean(onCardOpen) ||
    columns.some((column) => column.cards.some((card) => card.href));
  const dragged = dragView ? findCardSpec(columns, dragView.cardId) : undefined;
  const dragTarget = dragView?.target ?? null;
  const dragIsNoop =
    dragView && dragTarget
      ? dragView.fromColumnId === dragTarget.columnId &&
        findCard(columns, dragView.cardId)?.index === dragTarget.index
      : true;

  return (
    <div className={cx("min-w-0", className)} data-kanban-board>
      <div
        ref={scrollerRef}
        role="region"
        aria-label={ariaLabel}
        tabIndex={hasFocusableCards ? undefined : 0}
        className={cx(
          "flex min-w-0 items-stretch gap-[var(--space-3)] overflow-x-auto pb-[var(--space-2)]",
          "max-sm:snap-x max-sm:snap-mandatory max-sm:scroll-px-[var(--space-1)]",
          !hasFocusableCards && focusRing,
          "rounded-[var(--radius-panel)]",
        )}
      >
        {displayColumns.map((column, columnIndex) => {
          const sourceColumn = columns[columnIndex] ?? column;
          const count = sourceColumn.cards.length;
          const over = column.limit !== undefined && count > column.limit;
          const headingId = `${baseId}-column-${columnIndex}`;
          const isDropColumn = Boolean(dragView && dragTarget?.columnId === column.id);
          const showLine =
            isDropColumn && !dragIsNoop && dragTarget?.lineTop !== null && dragTarget !== null;
          return (
            <section
              key={column.id}
              aria-labelledby={headingId}
              data-kanban-column={column.id}
              data-over-limit={over || undefined}
              ref={(element) => {
                if (element) columnElements.current.set(column.id, element);
                else columnElements.current.delete(column.id);
              }}
              className={cx(
                "relative flex w-[var(--size-kanban-column)] flex-none flex-col rounded-[var(--radius-panel)] max-sm:w-[var(--size-kanban-column-narrow)] max-sm:snap-start",
                "bg-[var(--color-bg-kanban-column)] transition-colors duration-[var(--duration-fast)]",
                isDropColumn && !dragIsNoop && "bg-[var(--color-bg-kanban-column-drop)]",
              )}
            >
              {over ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-[var(--space-3)] top-0 h-[var(--size-kanban-limit-bar)] rounded-b-[var(--radius-pill)] bg-[var(--color-status-warning)]"
                />
              ) : null}
              <header className="flex min-h-[var(--size-control-md)] items-center gap-[var(--space-2)] px-[var(--space-3)] pt-[var(--space-2)]">
                <span
                  aria-hidden="true"
                  className={cx(
                    "size-[var(--size-status-dot)] shrink-0 rounded-[var(--radius-pill)]",
                    toneDotClass[column.tone ?? "neutral"],
                  )}
                />
                <h3
                  id={headingId}
                  className="m-0 min-w-0 truncate text-[length:var(--text-control-sm)] font-[var(--font-weight-semibold)] leading-[var(--leading-body)] text-[var(--color-text-primary)]"
                >
                  {column.title}
                </h3>
                <ColumnCount count={count} limit={column.limit} over={over} />
              </header>
              <div
                ref={(element) => {
                  if (element) listElements.current.set(column.id, element);
                  else listElements.current.delete(column.id);
                }}
                className="relative flex min-h-[var(--size-kanban-empty)] flex-1 flex-col px-[var(--space-2)] pb-[var(--space-2)]"
              >
                {column.cards.length > 0 ? (
                  <ul role="list" className="m-0 grid list-none gap-[var(--space-2)] p-0">
                    {column.cards.map((card, index) => (
                      <li key={card.id} className="group/card relative" data-kanban-card={card.id}>
                        <CardSurface
                          card={card}
                          movable={movable}
                          openable={Boolean(onCardOpen)}
                          lifted={activeLift?.cardId === card.id}
                          ghost={dragView?.cardId === card.id}
                          instructionsId={movable ? instructionsId : undefined}
                          idPrefix={`${baseId}-card-${columnIndex}-${index}`}
                          surfaceRef={(element) => {
                            if (element) surfaces.current.set(card.id, element);
                            else if (surfaces.current.get(card.id)?.isConnected === false) {
                              surfaces.current.delete(card.id);
                            }
                          }}
                          onKeyDown={(event) => onSurfaceKeyDown(event, card)}
                          onPointerDown={(event) => onSurfacePointerDown(event, card)}
                          onClick={(event) => onSurfaceClick(event, card)}
                        />
                        {movable && !activeLift && !dragView ? (
                          <MoveMenu
                            card={card}
                            columnId={column.id}
                            index={index}
                            columns={columns}
                            onMove={onMenuMove}
                          />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p
                    className={cx(
                      "m-0 grid flex-1 place-items-center rounded-[var(--radius-control)] border border-dashed px-[var(--space-3)] py-[var(--space-6)] text-center text-[length:var(--text-caption)] leading-[var(--leading-caption)]",
                      isDropColumn
                        ? "border-[var(--color-action-primary)] text-[var(--color-action-primary-ink)]"
                        : "border-[var(--color-border-strong)] text-[var(--color-text-muted)]",
                    )}
                  >
                    {isDropColumn ? "Drop here" : emptyLabel}
                  </p>
                )}
                {showLine ? (
                  <span
                    aria-hidden="true"
                    data-kanban-drop-indicator
                    style={{ top: dragTarget!.lineTop! }}
                    className="pointer-events-none absolute inset-x-[var(--space-1)] z-[1] -mt-[calc(var(--size-kanban-drop-indicator)/2)] h-[var(--size-kanban-drop-indicator)] rounded-[var(--radius-pill)] bg-[var(--color-action-primary)] before:absolute before:-left-[var(--space-0-5)] before:top-1/2 before:size-[var(--space-2)] before:-translate-y-1/2 before:rounded-[var(--radius-pill)] before:border-2 before:border-[var(--color-action-primary)] before:bg-[var(--color-bg-surface)]"
                  />
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
      {movable ? (
        <p id={instructionsId} className="sr-only">
          Press Space to pick up the card. Use the arrow keys to move it. Press Space again to drop
          it, or Escape to cancel.
        </p>
      ) : null}
      <div role="status" aria-live="assertive" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
      {dragView && dragged && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={overlayRef}
              aria-hidden="true"
              data-kanban-drag-overlay
              style={{
                position: "fixed",
                left: 0,
                top: 0,
                width: dragView.width,
                transform: `translate3d(${dragView.x}px, ${dragView.y}px, 0)`,
                zIndex: "var(--z-overlay)",
              }}
              className="pointer-events-none"
            >
              <div
                className={cx(
                  cardSurfaceClass,
                  "motion-safe:rotate-[2deg] border-[var(--color-border-strong)] shadow-[var(--shadow-kanban-lifted)]",
                )}
              >
                <CardContent card={dragged} />
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/** The spec renderer. Agent specs carry no callbacks, so this board is read-only. */
export function KanbanBoardComposition(props: {
  spec: CompositionSpec<"kanban_board", KanbanBoardSpec>;
}) {
  const { spec } = props;
  const board = (
    <KanbanBoard
      columns={spec.config.columns}
      emptyLabel={spec.config.emptyLabel}
      ariaLabel={spec.title ?? "Board"}
    />
  );
  if (!spec.title) return board;
  return (
    <section className="grid min-w-0 gap-[var(--space-3)]">
      <header className="grid gap-[var(--space-0-5)]">
        <h2 className="m-0 text-[length:var(--text-title)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)] text-[var(--color-text-primary)]">
          {spec.title}
        </h2>
        {spec.description ? (
          <p className="m-0 text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-muted)]">
            {spec.description}
          </p>
        ) : null}
      </header>
      {board}
    </section>
  );
}

// Parts ------------------------------------------------------------------------

function ColumnCount(props: { count: number; limit?: number; over: boolean }) {
  const { count, limit, over } = props;
  const visible = limit === undefined ? String(count) : `${count} / ${limit}`;
  const spoken =
    `${count} ${count === 1 ? "card" : "cards"}` +
    (limit === undefined ? "" : `, limit ${limit}`) +
    (over ? ", over limit" : "");
  return (
    <span
      data-kanban-count
      className={cx(
        "ml-auto inline-flex shrink-0 items-center gap-[var(--space-1)] rounded-[var(--radius-pill)] px-[var(--space-1-5)] text-[length:var(--text-caption)] font-[var(--font-weight-medium)] leading-[var(--leading-caption)] tabular-nums",
        over
          ? "bg-[var(--color-status-warning-bg)] text-[var(--color-status-warning-ink)]"
          : "text-[var(--color-text-muted)]",
      )}
    >
      {over ? (
        <ExclamationTriangle aria-hidden="true" className="size-[var(--size-icon-xs)]" />
      ) : null}
      <span aria-hidden="true">{visible}</span>
      <span className="sr-only">{spoken}</span>
    </span>
  );
}

const cardSurfaceClass = cx(
  "block w-full rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] p-[var(--space-3)] text-left no-underline shadow-[var(--shadow-subtle)]",
);

function CardSurface(props: {
  card: KanbanCardSpec;
  movable: boolean;
  openable: boolean;
  lifted: boolean;
  ghost: boolean;
  instructionsId?: string;
  idPrefix: string;
  surfaceRef: (element: HTMLElement | null) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onClick: (event: ReactMouseEvent<HTMLElement>) => void;
}) {
  const { card, movable, openable, lifted, ghost, instructionsId, idPrefix } = props;
  const titleId = `${idPrefix}-title`;
  const detailId = `${idPrefix}-detail`;
  const interactive = movable || openable || Boolean(card.href);
  const describedBy = [detailId, instructionsId].filter(Boolean).join(" ");
  const className = cx(
    cardSurfaceClass,
    "relative transition-[box-shadow,border-color,opacity,transform] duration-[var(--duration-fast)]",
    interactive && "hover:border-[var(--color-border-strong)]",
    interactive && focusRing,
    movable && "cursor-grab touch-manipulation select-none",
    !movable && interactive && "cursor-pointer",
    lifted &&
      "z-[1] border-[var(--color-action-primary)] shadow-[var(--shadow-kanban-lifted)] ring-2 ring-[var(--color-action-primary)]/30 motion-safe:-translate-y-[var(--space-0-5)]",
    ghost && "opacity-40",
  );
  const shared = {
    ref: props.surfaceRef,
    "data-kanban-surface": card.id,
    "data-lifted": lifted || undefined,
    "aria-labelledby": titleId,
    "aria-describedby": describedBy || undefined,
    onKeyDown: interactive ? props.onKeyDown : undefined,
    onPointerDown: movable ? props.onPointerDown : undefined,
    onClick: interactive ? props.onClick : undefined,
    className,
  };
  const content = <CardContent card={card} titleId={titleId} detailId={detailId} />;

  if (card.href) {
    return (
      <a
        {...shared}
        href={card.href}
        draggable={false}
        aria-roledescription={movable ? "movable card" : undefined}
      >
        {content}
      </a>
    );
  }
  if (interactive) {
    return (
      <div
        {...shared}
        role="button"
        tabIndex={0}
        aria-pressed={movable ? lifted : undefined}
        aria-roledescription={movable ? "movable card" : undefined}
      >
        {content}
      </div>
    );
  }
  return (
    <div {...shared} aria-labelledby={undefined} aria-describedby={undefined}>
      {content}
    </div>
  );
}

function CardContent(props: { card: KanbanCardSpec; titleId?: string; detailId?: string }) {
  const { card, titleId, detailId } = props;
  const meta = card.meta ?? [];
  const badges = card.badges ?? [];
  return (
    <>
      <span
        id={titleId}
        className="block break-words pr-[var(--space-6)] text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] leading-[var(--leading-body)] text-[var(--color-text-primary)] [overflow-wrap:anywhere] line-clamp-3"
      >
        {card.title}
      </span>
      <span id={detailId} className="block">
        {card.subtitle ? (
          <span className="mt-[var(--space-0-5)] block truncate pr-[var(--space-6)] text-[length:var(--text-caption)] leading-[var(--leading-micro)] text-[var(--color-text-muted)]">
            {card.subtitle}
          </span>
        ) : null}
        {badges.length > 0 ? (
          <span className="mt-[var(--space-2-5)] flex flex-wrap gap-[var(--space-1)]">
            {badges.map((badge, index) => (
              <Badge key={`${badge.label}-${index}`} size="xs" tone={badge.tone}>
                {badge.label}
              </Badge>
            ))}
          </span>
        ) : null}
        {meta.length > 0 || card.avatarName ? (
          <span className="mt-[var(--space-2-5)] flex items-end justify-between gap-[var(--space-2)]">
            <span className="grid min-w-0 gap-[var(--space-0-5)]">
              {meta.map((line, index) => (
                <span
                  key={`${line}-${index}`}
                  className="block truncate text-[length:var(--text-caption)] leading-[var(--leading-micro)] text-[var(--color-text-muted)] tabular-nums"
                >
                  {line}
                </span>
              ))}
            </span>
            {card.avatarName ? <Avatar name={card.avatarName} size="xs" /> : null}
          </span>
        ) : null}
      </span>
    </>
  );
}

type MenuEntry = {
  id: string;
  label: string;
  current?: boolean;
  disabled?: boolean;
  move: KanbanMove;
};

function MoveMenu(props: {
  card: KanbanCardSpec;
  columnId: string;
  index: number;
  columns: KanbanColumnSpec[];
  onMove: (move: KanbanMove) => void;
}) {
  const { card, columnId, index, columns, onMove } = props;
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();
  const columnLength = columns.find((column) => column.id === columnId)?.cards.length ?? 0;
  const base = { cardId: card.id, fromColumnId: columnId };

  const positionEntries: MenuEntry[] = [
    {
      id: "up",
      label: "Move up",
      disabled: index === 0,
      move: { ...base, toColumnId: columnId, toIndex: index - 1 },
    },
    {
      id: "down",
      label: "Move down",
      disabled: index >= columnLength - 1,
      move: { ...base, toColumnId: columnId, toIndex: index + 1 },
    },
  ];
  const columnEntries: MenuEntry[] = columns.map((column) => ({
    id: `column-${column.id}`,
    label: column.title,
    current: column.id === columnId,
    disabled: column.id === columnId,
    move: { ...base, toColumnId: column.id, toIndex: column.cards.length },
  }));

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  function focusTrigger() {
    anchorRef.current?.querySelector("button")?.focus();
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [],
    );
    const current = items.indexOf(document.activeElement as HTMLElement);
    const last = items.length - 1;
    let next: number | null = null;
    if (event.key === "ArrowDown") next = current >= last ? 0 : current + 1;
    if (event.key === "ArrowUp") next = current <= 0 ? last : current - 1;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = last;
    if (next !== null) {
      event.preventDefault();
      items[next]?.focus();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      focusTrigger();
      return;
    }
    if (event.key === "Tab") setOpen(false);
  }

  function renderEntry(entry: MenuEntry) {
    return (
      <button
        key={entry.id}
        type="button"
        role="menuitem"
        disabled={entry.disabled}
        aria-current={entry.current ? "true" : undefined}
        onClick={() => {
          setOpen(false);
          onMove(entry.move);
        }}
        className={cx(
          "flex w-full items-center justify-between gap-[var(--space-3)] rounded-[calc(var(--radius-control)-2px)] px-[var(--space-2)] py-[var(--space-1-5)] text-left text-[length:var(--text-control-sm)] leading-[var(--leading-body)] text-[var(--color-text-secondary)]",
          "hover:bg-[var(--color-bg-hover)] focus-visible:bg-[var(--color-bg-hover)] disabled:cursor-default disabled:hover:bg-transparent",
          focusRing,
          entry.current
            ? "disabled:text-[var(--color-text-primary)]"
            : "disabled:text-[var(--color-text-disabled)]",
        )}
      >
        <span className="truncate">{entry.label}</span>
        {entry.current ? (
          <Check
            aria-hidden="true"
            className="size-[var(--size-icon-sm)] shrink-0 text-[var(--color-action-primary-ink)]"
          />
        ) : null}
      </button>
    );
  }

  return (
    <span
      ref={anchorRef}
      className={cx(
        "absolute right-[var(--space-1-5)] top-[var(--space-1-5)] z-[2]",
        "opacity-0 transition-opacity duration-[var(--duration-fast)] focus-within:opacity-100 group-hover/card:opacity-100 [@media(hover:none)]:opacity-100",
        open && "opacity-100",
      )}
    >
      <IconButton
        label={`Move ${card.title}`}
        icon={<EllipsisHorizontal aria-hidden="true" />}
        size="xs"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      />
      <BodyPortalPopover
        anchorRef={anchorRef}
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={`Move ${card.title}`}
      >
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`Move ${card.title}`}
          onKeyDown={onMenuKeyDown}
          className="grid min-w-[var(--size-kanban-menu)] gap-[var(--space-0-5)] p-[var(--space-1)]"
        >
          {positionEntries.map(renderEntry)}
          <div
            role="separator"
            className="my-[var(--space-1)] h-[var(--size-divider)] bg-[var(--color-border-subtle)]"
          />
          <div
            role="presentation"
            className="px-[var(--space-2)] pb-[var(--space-0-5)] pt-[var(--space-1)] text-[length:var(--text-micro)] font-[var(--font-weight-medium)] uppercase leading-[var(--leading-micro)] tracking-[var(--tracking-label)] text-[var(--color-text-muted)]"
          >
            Move to
          </div>
          {columnEntries.map(renderEntry)}
        </div>
      </BodyPortalPopover>
    </span>
  );
}

// Helpers ----------------------------------------------------------------------

function findCard(columns: KanbanColumnSpec[], cardId: string): CardPosition | null {
  for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
    const index = columns[columnIndex]?.cards.findIndex((card) => card.id === cardId) ?? -1;
    if (index !== -1) return { columnIndex, index };
  }
  return null;
}

function findCardSpec(columns: KanbanColumnSpec[], cardId: string) {
  const position = findCard(columns, cardId);
  return position ? columns[position.columnIndex]?.cards[position.index] : undefined;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
