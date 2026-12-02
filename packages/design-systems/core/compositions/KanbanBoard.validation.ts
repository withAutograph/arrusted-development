import type { BadgeTone } from "../components/Display";
import { isSafeHref } from "./ContentBlocks.validation";
import { optionalString, requireArray, requireEnum, requireObject, requireString } from "./spec";

export type KanbanTone = BadgeTone;

export type KanbanBadgeSpec = { label: string; tone: KanbanTone };

export type KanbanCardSpec = {
  id: string;
  title: string;
  subtitle?: string;
  badges?: KanbanBadgeSpec[];
  /** The person who owns the card. The board shows initials and names them to screen readers. */
  avatarName?: string;
  /** Short secondary lines, such as a due date or an amount. */
  meta?: string[];
  /** A relative path or an https URL that opens the record. */
  href?: string;
};

export type KanbanColumnSpec = {
  id: string;
  title: string;
  tone?: KanbanTone;
  /** A work limit. The column header warns when the card count passes it. */
  limit?: number;
  cards: KanbanCardSpec[];
};

export type KanbanBoardSpec = {
  columns: KanbanColumnSpec[];
  /** The text an empty column shows. Defaults to "No cards". */
  emptyLabel?: string;
};

export const kanbanTones: readonly KanbanTone[] = [
  "neutral",
  "info",
  "success",
  "warning",
  "danger",
];

export function validateKanbanBoardSpec(value: unknown): KanbanBoardSpec {
  const object = requireObject(value, "kanban_board.config");
  const columnIds = new Set<string>();
  const cardIds = new Set<string>();
  const columns = requireArray(object.columns, "kanban_board.columns", (item, index) => {
    const name = `kanban_board.columns[${index}]`;
    const column = requireObject(item, name);
    const id = requireString(column.id, `${name}.id`);
    if (columnIds.has(id)) throw new Error(`kanban_board.columns contains duplicate id: ${id}`);
    columnIds.add(id);
    const cards = requireArray(column.cards ?? [], `${name}.cards`, (cardValue, cardIndex) => {
      const card = validateCard(cardValue, `${name}.cards[${cardIndex}]`);
      if (cardIds.has(card.id)) {
        throw new Error(`kanban_board contains duplicate card id: ${card.id}`);
      }
      cardIds.add(card.id);
      return card;
    });
    return {
      id,
      title: requireString(column.title, `${name}.title`),
      tone: optionalTone(column.tone, `${name}.tone`),
      limit: optionalLimit(column.limit, `${name}.limit`),
      cards,
    };
  });
  if (columns.length === 0) throw new Error("kanban_board.columns must contain a column");
  return { columns, emptyLabel: optionalString(object.emptyLabel, "kanban_board.emptyLabel") };
}

function validateCard(value: unknown, name: string): KanbanCardSpec {
  const card = requireObject(value, name);
  const href = optionalString(card.href, `${name}.href`);
  if (href !== undefined && !isSafeHref(href)) {
    throw new Error(`${name}.href must be a relative path or an https URL`);
  }
  return {
    id: requireString(card.id, `${name}.id`),
    title: requireString(card.title, `${name}.title`),
    subtitle: optionalString(card.subtitle, `${name}.subtitle`),
    badges:
      card.badges === undefined || card.badges === null
        ? undefined
        : requireArray(card.badges, `${name}.badges`, (badgeValue, index) => {
            const badgeName = `${name}.badges[${index}]`;
            const badge = requireObject(badgeValue, badgeName);
            return {
              label: requireString(badge.label, `${badgeName}.label`),
              tone: requireEnum(badge.tone ?? "neutral", kanbanTones, `${badgeName}.tone`),
            };
          }),
    avatarName: optionalString(card.avatarName, `${name}.avatarName`),
    meta:
      card.meta === undefined || card.meta === null
        ? undefined
        : requireArray(card.meta, `${name}.meta`, (line, index) =>
            requireString(line, `${name}.meta[${index}]`),
          ),
    href,
  };
}

function optionalTone(value: unknown, name: string): KanbanTone | undefined {
  if (value === undefined || value === null) return undefined;
  return requireEnum(value, kanbanTones, name);
}

function optionalLimit(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}
