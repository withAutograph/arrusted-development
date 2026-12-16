import type { CSSProperties } from "react";

import { cx } from "./utils";

export type SkeletonProps = {
  /** `text` is one line of body copy; `block` fills its box; `circle` is an avatar. */
  shape?: "text" | "block" | "circle";
  /** A CSS length, such as `"60%"` or `"var(--size-skeleton-short)"`. */
  width?: string;
  height?: string;
  className?: string;
};

/**
 * A placeholder shaped like the content that will replace it. Skeletons are
 * decorative: mark the loading region with `aria-busy` and give it a label.
 */
export function Skeleton(props: SkeletonProps) {
  const { shape = "text", width, height, className } = props;
  const style: CSSProperties = {};
  if (width) style.width = width;
  if (height) style.height = height;
  return (
    <span
      aria-hidden="true"
      data-skeleton={shape}
      style={style}
      className={cx(
        "ds-skeleton block",
        shape === "text" && "h-[var(--size-skeleton-line)] w-full rounded-[var(--radius-ui-xs)]",
        shape === "block" &&
          "h-full min-h-[var(--size-control-md)] w-full rounded-[var(--radius-control)]",
        shape === "circle" && "size-[var(--size-avatar-md)] shrink-0 rounded-[var(--radius-pill)]",
        className,
      )}
    />
  );
}

const lineWidths = ["100%", "92%", "76%", "84%", "60%"];

/** A paragraph-shaped placeholder. The last line is shorter, like real prose. */
export function SkeletonText(props: { lines?: number; className?: string }) {
  const { lines = 3, className } = props;
  return (
    <span aria-hidden="true" className={cx("grid gap-[var(--space-2)]", className)}>
      {Array.from({ length: Math.max(1, lines) }, (_, index) => (
        <Skeleton
          key={index}
          width={index === lines - 1 && lines > 1 ? "60%" : lineWidths[index % lineWidths.length]}
        />
      ))}
    </span>
  );
}
