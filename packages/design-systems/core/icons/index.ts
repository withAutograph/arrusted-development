/*
 * Core design-system icon barrel.
 *
 * Components inside this design system import icons FROM HERE only — never
 * directly from @heroicons/react. The barrel is the single point where the
 * icon-library binding lives, and every exported icon reads `IconProvider`
 * context so host apps can swap any subset of icons (e.g. Lucide, Phosphor,
 * or custom SVGs) without touching component code.
 *
 * Curate as needed: only export icons that have an actual consumer. The
 * frontend boundary scanner enforces the no-direct-import rule.
 */

import {
  ArrowPathIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUturnLeftIcon,
  ArrowsPointingInIcon,
  BellIcon,
  BoltIcon,
  CalendarDaysIcon,
  ChatBubbleLeftIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClipboardDocumentListIcon,
  CurrencyDollarIcon,
  EllipsisHorizontalIcon,
  ExclamationCircleIcon,
  ExclamationTriangleIcon,
  FingerPrintIcon,
  InboxIcon,
  InformationCircleIcon,
  ListBulletIcon,
  MagnifyingGlassIcon,
  MinusIcon,
  NoSymbolIcon,
  PlusIcon,
  SparklesIcon,
  StopIcon,
  TableCellsIcon,
  TagIcon,
  TrashIcon,
  UserIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import {
  CheckCircleIcon as CheckCircleSolidIcon,
  SparklesIcon as SparklesSolidIcon,
} from "@heroicons/react/24/solid";
import { createIcon } from "./provider";

export {
  ICON_NAMES,
  IconProvider,
  useIconMap,
  type IconComponent,
  type IconMap,
  type IconName,
  type IconProps,
  type IconProviderProps,
} from "./provider";

export const Undo = createIcon("Undo", ArrowUturnLeftIcon);
export const Spinner = createIcon("Spinner", ArrowPathIcon);
// Same glyph as Spinner, exported again under the name that is honest where
// it does not spin: a "re-run" affordance at rest. Two names cost nothing and
// keep both call sites readable.
export const Refresh = createIcon("Refresh", ArrowPathIcon);
export const ArrowRight = createIcon("ArrowRight", ArrowRightIcon);
export const ArrowUp = createIcon("ArrowUp", ArrowUpIcon);
export const ArrowsPointingIn = createIcon("ArrowsPointingIn", ArrowsPointingInIcon);
// Pending items that want attention (the canvas's drafts-to-review button).
export const Bell = createIcon("Bell", BellIcon);
export const Bolt = createIcon("Bolt", BoltIcon);
export const Calendar = createIcon("Calendar", CalendarDaysIcon);
// A comment or side thread pinned to something (comp canvas thread pins).
export const Comment = createIcon("Comment", ChatBubbleLeftIcon);
export const Check = createIcon("Check", CheckIcon);
export const CheckCircle = createIcon("CheckCircle", CheckCircleIcon);
export const ChevronDown = createIcon("ChevronDown", ChevronDownIcon);
export const ChevronLeft = createIcon("ChevronLeft", ChevronLeftIcon);
export const ChevronRight = createIcon("ChevronRight", ChevronRightIcon);
export const ChevronUp = createIcon("ChevronUp", ChevronUpIcon);
export const ClipboardDocumentList = createIcon("ClipboardDocumentList", ClipboardDocumentListIcon);
export const EllipsisHorizontal = createIcon("EllipsisHorizontal", EllipsisHorizontalIcon);
export const ExclamationCircle = createIcon("ExclamationCircle", ExclamationCircleIcon);
export const ExclamationTriangle = createIcon("ExclamationTriangle", ExclamationTriangleIcon);
export const InformationCircle = createIcon("InformationCircle", InformationCircleIcon);
export const CurrencyDollar = createIcon("CurrencyDollar", CurrencyDollarIcon);
export const FingerPrint = createIcon("FingerPrint", FingerPrintIcon);
export const Inbox = createIcon("Inbox", InboxIcon);
export const ListBullet = createIcon("ListBullet", ListBulletIcon);
export const Search = createIcon("Search", MagnifyingGlassIcon);
export const Minus = createIcon("Minus", MinusIcon);
export const NoSymbol = createIcon("NoSymbol", NoSymbolIcon);
export const Plus = createIcon("Plus", PlusIcon);
export const Sparkles = createIcon("Sparkles", SparklesIcon);
export const Stop = createIcon("Stop", StopIcon);
export const TableCells = createIcon("TableCells", TableCellsIcon);
export const Tag = createIcon("Tag", TagIcon);
export const Trash = createIcon("Trash", TrashIcon);
export const User = createIcon("User", UserIcon);
export const Close = createIcon("Close", XMarkIcon);

// Solid variants: used where a filled glyph reads as a status token rather
// than an outline affordance (e.g. the agent avatar mark, a settled success
// check inside a confirmation banner).
export const SparklesSolid = createIcon("SparklesSolid", SparklesSolidIcon);
export const CheckCircleSolid = createIcon("CheckCircleSolid", CheckCircleSolidIcon);
