"use client";

import {
  createContext,
  forwardRef,
  useContext,
  useMemo,
  type ComponentType,
  type ForwardRefExoticComponent,
  type ReactNode,
  type RefAttributes,
  type SVGProps,
} from "react";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & {
  title?: string;
  titleId?: string;
};

export type IconComponent = ComponentType<IconProps>;
export type SemanticIconComponent = ForwardRefExoticComponent<
  IconProps & RefAttributes<SVGSVGElement>
>;

export const ICON_NAMES = [
  "Undo",
  "Spinner",
  "Refresh",
  "ArrowRight",
  "ArrowUp",
  "ArrowsPointingIn",
  "Bell",
  "Bolt",
  "Calendar",
  "Comment",
  "Check",
  "CheckCircle",
  "ChevronDown",
  "ChevronLeft",
  "ChevronRight",
  "ChevronUp",
  "ClipboardDocumentList",
  "EllipsisHorizontal",
  "ExclamationCircle",
  "ExclamationTriangle",
  "InformationCircle",
  "CurrencyDollar",
  "FingerPrint",
  "Inbox",
  "ListBullet",
  "Search",
  "Minus",
  "NoSymbol",
  "Plus",
  "Sparkles",
  "Stop",
  "TableCells",
  "Tag",
  "Trash",
  "User",
  "Close",
  "SparklesSolid",
  "CheckCircleSolid",
] as const;

export type IconName = (typeof ICON_NAMES)[number];
export type IconMap = Partial<Record<IconName, IconComponent>>;

const IconContext = createContext<IconMap>({});

export type IconProviderProps = {
  /**
   * Partial map of semantic icon overrides. Any icon omitted from this map
   * falls back to the nearest parent `IconProvider` or the bundled Heroicon.
   */
  icons: IconMap;
  children: ReactNode;
};

/**
 * Overrides one or more semantic icons rendered by design-system components
 * inside its subtree. Nested providers merge with their parent overrides.
 */
export function IconProvider({ icons, children }: IconProviderProps) {
  const parent = useContext(IconContext);
  const merged = useMemo<IconMap>(() => ({ ...parent, ...icons }), [parent, icons]);
  return <IconContext.Provider value={merged}>{children}</IconContext.Provider>;
}

export function useIconMap(): IconMap {
  return useContext(IconContext);
}

export function createIcon(name: IconName, Fallback: IconComponent): SemanticIconComponent {
  const SemanticIcon = forwardRef<SVGSVGElement, IconProps>(function SemanticIcon(props, ref) {
    const overrides = useContext(IconContext);
    const Resolved = overrides[name] ?? Fallback;
    const resolvedProps = ref ? { ...props, ref } : props;
    return <Resolved {...resolvedProps} />;
  });
  SemanticIcon.displayName = `Icons.${name}`;
  return SemanticIcon;
}
