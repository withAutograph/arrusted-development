import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Spinner } from "../icons";
import { cx, focusRing, type Intent, type Size } from "./utils";

/*
 * `slim` is button-only, which is why it is not in the shared `Size`: it keeps
 * body-sized text so a card action reads at the same weight as the card's own
 * copy, and only loses height and padding so it can sit on the baseline of a
 * pill row without dominating it. A slim select or input would just be short.
 */
export type ButtonSize = Size | "slim";
export type ButtonIntent = Intent | "primary-strong";

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  intent?: ButtonIntent;
  size?: ButtonSize;
  leading?: ReactNode;
  trailing?: ReactNode;
  loading?: boolean;
  children: ReactNode;
};

const intentClass: Record<ButtonIntent, string> = {
  primary:
    "border-transparent bg-[var(--color-action-primary)] text-[var(--color-text-inverse)] shadow-[var(--shadow-control-raised)] transition-colors hover:bg-[var(--color-action-primary-hover)]",
  "primary-strong":
    "border-transparent bg-[var(--color-action-primary-ink)] text-[var(--color-text-inverse)] shadow-[var(--shadow-control-raised)] transition-[color,background-color,border-color,box-shadow] hover:shadow-[var(--shadow-raised)]",
  secondary:
    "border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-[var(--shadow-subtle)] transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--duration-fast)] hover:bg-[var(--color-bg-subtle)]",
  danger:
    "border-[var(--color-status-danger)] bg-[var(--color-bg-surface)] text-[var(--color-status-danger-ink)] transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--duration-fast)] hover:bg-[var(--color-status-danger-bg)]",
  ghost:
    "border-transparent bg-transparent text-[var(--color-text-secondary)] transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--duration-fast)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]",
};

const sizeClass: Record<ButtonSize, string> = {
  xs: "h-[var(--size-control-xs)] gap-[var(--space-1)] px-[var(--space-2)] text-[length:var(--text-control-xs)]",
  sm: "h-[var(--size-control-sm)] gap-[var(--space-1-5)] px-[var(--space-3)] text-[length:var(--text-control-sm)]",
  // Same weight and text size as `md` on purpose: only the height and padding
  // change. A button that is also a different weight stops reading as the same
  // control at a smaller size and starts reading as a different kind of thing.
  slim: "h-[var(--size-control-sm)] gap-[var(--space-1)] px-[var(--space-3)] text-[length:var(--text-control-md)]",
  md: "h-[var(--size-control-md)] gap-[var(--space-2)] px-[var(--space-4)] text-[length:var(--text-control-md)]",
  lg: "h-[var(--size-control-lg)] gap-[var(--space-2)] px-[var(--space-5)] text-[length:var(--text-control-lg)]",
};

/*
 * The class list on its own, so a link can be given a button's appearance
 * without a <button> inside an <a>. A card action that navigates should be a
 * real anchor -- middle-click, copy-link, and "open in new tab" all have to
 * work, and a click handler on a <button> gives up all three.
 */
export function buttonClassName(options?: {
  intent?: ButtonIntent;
  size?: ButtonSize;
  disabled?: boolean;
  loading?: boolean;
  className?: string;
}): string {
  const { intent = "secondary", size = "md", disabled, loading, className } = options ?? {};
  return cx(
    baseButtonClass(intent, disabled, loading),
    sizeClass[size],
    bareIconClass[size],
    className,
  );
}

function baseButtonClass(
  intent: ButtonIntent,
  disabled: boolean | undefined,
  loading?: boolean,
): string {
  return cx(
    // Family, weight, and line-height are stated here rather than left to
    // inherit: `button` elements do not inherit type from the page the way an
    // anchor does, so a link-shaped action and a real button only look alike if
    // both are told the same thing.
    //
    // `family-name:` is load-bearing. Without the hint Tailwind cannot tell a
    // family from a weight and resolves the arbitrary value to `font-weight` --
    // so the family silently became an invalid weight and clobbered the medium
    // beside it. (Written without the offending class spelled out: Tailwind
    // scans comments too, and would emit the broken rule from this very note.)
    "inline-flex select-none items-center justify-center rounded-[var(--radius-control)] border font-[family-name:var(--font-ui)] font-[var(--font-weight-medium)] leading-[var(--leading-body)] tracking-[var(--tracking-ui-tight)] enabled:active:translate-y-px",
    focusRing,
    intentClass[intent],
    loading ? "cursor-wait opacity-85" : disabled && "cursor-not-allowed opacity-50",
  );
}

/*
 * A loading button keeps its label. Swapping the label for "Loading..." made the
 * button change width mid-click and told a screen reader that a different
 * control had appeared. The spinner replaces the leading icon instead, and
 * `aria-busy` announces the pending state.
 */
export function Button(props: ButtonProps) {
  const {
    intent = "secondary",
    size = "md",
    leading,
    trailing,
    loading,
    disabled,
    className,
    children,
    ...rest
  } = props;
  return (
    <button
      type="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
      className={buttonClassName({
        intent,
        size,
        disabled,
        loading,
        className,
      })}
      {...rest}
    >
      {loading ? (
        <Spinner
          aria-hidden="true"
          data-button-spinner
          className={cx(iconSizeClass[size], "motion-safe:animate-spin")}
        />
      ) : (
        leading
      )}
      <span>{children}</span>
      {trailing}
    </button>
  );
}

// Sizes a bare icon passed as `leading` or `trailing`. An icon with its own
// class keeps its own size.
const bareIconClass: Record<ButtonSize, string> = {
  xs: "[&>svg:not([class])]:size-[var(--size-icon-xs)] [&>svg]:shrink-0",
  sm: "[&>svg:not([class])]:size-[var(--size-icon-sm)] [&>svg]:shrink-0",
  slim: "[&>svg:not([class])]:size-[var(--size-icon-md)] [&>svg]:shrink-0",
  md: "[&>svg:not([class])]:size-[var(--size-icon-md)] [&>svg]:shrink-0",
  lg: "[&>svg:not([class])]:size-[var(--size-icon-lg)] [&>svg]:shrink-0",
};

const iconSizeClass: Record<ButtonSize, string> = {
  xs: "size-[var(--size-icon-xs)]",
  sm: "size-[var(--size-icon-sm)]",
  slim: "size-[var(--size-icon-md)]",
  md: "size-[var(--size-icon-md)]",
  lg: "size-[var(--size-icon-lg)]",
};

const iconButtonSizeClass: Record<Size, string> = {
  xs: "size-[var(--size-control-xs)]",
  sm: "size-[var(--size-control-sm)]",
  md: "size-[var(--size-control-md)]",
  lg: "size-[var(--size-control-lg)]",
};

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** The accessible name. An icon alone never names a control. */
  label: string;
  icon: ReactNode;
  intent?: ButtonIntent;
  size?: Size;
  loading?: boolean;
};

/** A square button for a single glyph, such as close, more, or refresh. */
export function IconButton(props: IconButtonProps) {
  const {
    label,
    icon,
    intent = "ghost",
    size = "sm",
    loading,
    disabled,
    className,
    title,
    ...rest
  } = props;
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        baseButtonClass(intent, disabled, loading),
        iconButtonSizeClass[size],
        size === "xs" ? "[&>svg]:size-[var(--size-icon-sm)]" : "[&>svg]:size-[var(--size-icon-md)]",
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner aria-hidden="true" className="motion-safe:animate-spin" /> : icon}
    </button>
  );
}
